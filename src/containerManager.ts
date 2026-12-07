import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  CONTAINER_DESIGNS_DIR,
  CONTAINER_NOVNC_PORT,
  detectWorkspaceKind,
  IN_CONTAINER_PROXY_PORT,
  readVolareLock,
  resolveImageRef,
  resolveImageTag,
} from './config';
import { hostPathsEqual, shellQuote } from './pathMapping';
import { applyAllowedPdks, DEFAULT_IMAGE_PDKS, parseDiscoveredPdks } from './pdk';
import {
  createAllRuntimes,
  type OciRuntime,
  probeAllRuntimes,
  selectBestRuntime,
} from './runtimes';
import { type CommandRunner, type ExecResult, NodeCommandRunner } from './runtimes/execUtil';
import {
  checkNoVncHttpReady,
  extractNoVncHostPort,
  findFreePort,
  LocalPortProxy,
} from './runtimes/ociCommon';
import type {
  ContainerInspection,
  RuntimeInfo,
  RuntimeKind,
  WorkbenchSettings,
  WorkbenchStatus,
} from './types';

export interface ContainerManagerDeps {
  runner?: CommandRunner;
  runtimes?: Record<RuntimeKind, OciRuntime>;
  platform?: NodeJS.Platform;
  arch?: string;
  inContainerOverride?: boolean;
  healthIntervalMs?: number;
  /** In a Dev Container: how often to look for noVNC until it answers (0 = don't). */
  inContainerPollMs?: number;
  readinessTimeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  checkHttpReady?: (port: number) => Promise<boolean>;
  allocatePort?: (preferredPort: number) => Promise<number>;
  log?: (line: string) => void;
}

export type MountMismatchAction = 'attach' | 'recreate' | 'isolate' | 'cancel';

/**
 * Detect whether VS Code Extension Host is already running inside the EDA container
 * (e.g. Dev Container, Codespaces, or container-attached VS Code Server).
 */
export function detectRunningInContainer(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  const hasContainerMarker =
    fs.existsSync('/.dockerenv') || fs.existsSync('/run/.containerenv');
  const hasEdaMarker =
    fs.existsSync('/foss/pdks') ||
    Boolean(env.IIC_OSIC_TOOLS_VERSION) ||
    Boolean(env.PDK_ROOT && fs.existsSync(env.PDK_ROOT));
  return hasContainerMarker && hasEdaMarker;
}

export class ContainerManager extends EventEmitter {
  private readonly runner: CommandRunner;
  private readonly runtimes: Record<RuntimeKind, OciRuntime>;
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private readonly inContainer: boolean;
  private readonly healthIntervalMs: number;
  private readonly inContainerPollMs: number;
  private readonly readinessTimeoutMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly checkHttpReady: (port: number) => Promise<boolean>;
  private readonly allocatePort: (preferredPort: number) => Promise<number>;
  private readonly log: (line: string) => void;

  private readonly proxy = new LocalPortProxy();
  private healthTimer: NodeJS.Timeout | undefined;
  private inContainerTimer: NodeJS.Timeout | undefined;
  private inContainerRefresh: Promise<WorkbenchStatus> | undefined;
  /** The noVNC port SendPrimary=0 was last set for, in a Dev Container. */
  private sendPrimaryPort: number | undefined;
  private runtimeInfos: RuntimeInfo[] = [];
  private activeRuntime: OciRuntime | undefined;
  private activeContainerName: string;
  /** The PDKs in the image, before the course's allowedPdks narrows them. */
  private foundPdks: string[] = [...DEFAULT_IMAGE_PDKS];
  private status: WorkbenchStatus;
  private busy = false;

  constructor(
    private settings: WorkbenchSettings,
    private workspacePath: string | undefined,
    deps: ContainerManagerDeps = {}
  ) {
    super();
    this.runner = deps.runner ?? new NodeCommandRunner();
    this.platform = deps.platform ?? process.platform;
    this.arch = deps.arch ?? process.arch;
    this.runtimes =
      deps.runtimes ?? createAllRuntimes(this.runner, this.platform, this.arch);
    this.inContainer = deps.inContainerOverride ?? detectRunningInContainer();
    this.healthIntervalMs = deps.healthIntervalMs ?? 5000;
    this.inContainerPollMs = deps.inContainerPollMs ?? 3000;
    this.readinessTimeoutMs = deps.readinessTimeoutMs ?? 60000;
    this.sleep =
      deps.sleep ??
      ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.checkHttpReady = deps.checkHttpReady ?? checkNoVncHttpReady;
    this.allocatePort = deps.allocatePort ?? findFreePort;
    this.log = deps.log ?? (() => undefined);

    this.activeContainerName = settings.containerName;
    const lock = readVolareLock(workspacePath);
    const tag = resolveImageTag(settings, lock);
    const initialPdk = settings.defaultPdk || lock.pdk || 'sky130A';

    this.status = {
      phase: this.inContainer ? 'in-container' : 'stopped',
      containerName: this.activeContainerName,
      imageRef: resolveImageRef(settings.image, tag),
      workspacePath,
      workspaceKind: detectWorkspaceKind(workspacePath),
      vncPassword: settings.vncPassword,
      activePdk: initialPdk,
      availablePdks: [...DEFAULT_IMAGE_PDKS],
      pdkPinned: false,
      inContainer: this.inContainer,
    };
    this.applyPdks(this.foundPdks);
  }

  getStatus(): WorkbenchStatus {
    return { ...this.status, availablePdks: [...this.status.availablePdks] };
  }

  getRuntimeInfos(): RuntimeInfo[] {
    return [...this.runtimeInfos];
  }

  getActiveRuntime(): OciRuntime | undefined {
    return this.activeRuntime;
  }

  getSettings(): WorkbenchSettings {
    return { ...this.settings };
  }

  getWorkspacePath(): string | undefined {
    return this.workspacePath;
  }

  /**
   * Make `pdk` the PDK for new terminals and tool launches. Returns false, and
   * changes nothing, for a PDK outside the course's allowedPdks.
   */
  setActivePdk(pdk: string): boolean {
    if (
      !pdk ||
      (this.settings.allowedPdks.length > 0 && !this.status.availablePdks.includes(pdk))
    ) {
      return false;
    }
    if (pdk !== this.status.activePdk) {
      this.status.activePdk = pdk;
      this.emitStatus();
    }
    return true;
  }

  setContainerName(name: string): void {
    this.activeContainerName = name;
    this.status.containerName = name;
    this.emitStatus();
  }

  updateContext(settings: WorkbenchSettings, workspacePath: string | undefined): void {
    this.settings = settings;
    this.workspacePath = workspacePath;
    if (
      this.status.phase === 'stopped' ||
      this.status.phase === 'error'
    ) {
      this.activeContainerName = settings.containerName;
    }
    const lock = readVolareLock(workspacePath);
    const tag = resolveImageTag(settings, lock);
    this.status.workspacePath = workspacePath;
    this.status.workspaceKind = detectWorkspaceKind(workspacePath);
    this.status.imageRef = resolveImageRef(
      settings.image,
      tag,
      this.activeRuntime?.kind
    );
    this.status.vncPassword = settings.vncPassword;
    this.applyPdks(this.foundPdks);
    this.emitStatus();
  }

  /** Sets the PDKs found in the image, narrowed to the course's allowedPdks. */
  private applyPdks(found: string[]): void {
    this.foundPdks = [...found];
    const pdks = applyAllowedPdks(found, this.status.activePdk, this.settings.allowedPdks);
    this.status.availablePdks = pdks.available;
    this.status.activePdk = pdks.active;
    this.status.pdkPinned = pdks.pinned;
  }

  async ensureProxyPort(): Promise<number> {
    return this.proxy.ensureStarted(this.inContainer ? IN_CONTAINER_PROXY_PORT : 0);
  }

  getProxyPort(): number | undefined {
    return this.proxy.getListenPort();
  }

  /**
   * Discover runtimes and check whether an existing container is already running
   * (including one started externally via CLI `start_vnc.sh` / `start_vnc_apple.sh`).
   */
  async refresh(): Promise<WorkbenchStatus> {
    if (this.inContainer) {
      return this.refreshInContainer();
    }

    this.runtimeInfos = await probeAllRuntimes(this.runtimes);
    const selected = selectBestRuntime(
      this.settings.runtime,
      this.runtimeInfos,
      this.platform,
      this.arch
    );

    // Check if our container is already running on the selected runtime — or any running runtime in `auto` mode
    const candidates: OciRuntime[] = [];
    if (selected) {
      candidates.push(this.runtimes[selected.kind]);
    }
    if (this.settings.runtime === 'auto') {
      for (const info of this.runtimeInfos) {
        if (info.available && info.daemonRunning && info.kind !== selected?.kind) {
          candidates.push(this.runtimes[info.kind]);
        }
      }
    }

    let foundRuntime: OciRuntime | undefined;
    let foundInspection: ContainerInspection | undefined;

    for (const rt of candidates) {
      const insp = await rt.inspectContainer(this.activeContainerName);
      if (insp.exists && insp.running) {
        foundRuntime = rt;
        foundInspection = insp;
        break;
      }
    }

    const lock = readVolareLock(this.workspacePath);
    const tag = resolveImageTag(this.settings, lock);

    if (foundRuntime && foundInspection) {
      this.activeRuntime = foundRuntime;
      const hostPort = extractNoVncHostPort(foundInspection);
      const designsMount = foundInspection.mounts.find(
        (m) => m.destination === CONTAINER_DESIGNS_DIR
      );
      const mountMismatch =
        Boolean(this.workspacePath && designsMount?.source) &&
        !hostPathsEqual(designsMount?.source, this.workspacePath, this.platform);

      this.status = {
        ...this.status,
        phase: 'running',
        runtime: foundRuntime.kind,
        containerName: this.activeContainerName,
        imageRef: foundInspection.image || resolveImageRef(this.settings.image, tag, foundRuntime.kind),
        noVncPort: hostPort,
        noVncUrl: hostPort ? `http://127.0.0.1:${hostPort}/` : undefined,
        vncPassword: foundInspection.env.VNC_PW || this.settings.vncPassword,
        mountedSource: designsMount?.source,
        mountMismatch,
        lastError: undefined,
      };
      this.proxy.setTargetPort(hostPort);
      await this.discoverPdksSafe();
      this.startHealthMonitor();
      this.emitStatus();
      return this.getStatus();
    }

    // No running container found
    this.activeRuntime = selected ? this.runtimes[selected.kind] : undefined;
    this.proxy.setTargetPort(undefined);
    this.stopHealthMonitor();

    if (!this.busy) {
      this.status = {
        ...this.status,
        phase: 'stopped',
        runtime: selected?.kind,
        containerName: this.activeContainerName,
        imageRef: resolveImageRef(this.settings.image, tag, selected?.kind),
        noVncPort: undefined,
        noVncUrl: undefined,
        mountedSource: undefined,
        mountMismatch: false,
      };
      this.emitStatus();
    }
    return this.getStatus();
  }

  private refreshInContainer(): Promise<WorkbenchStatus> {
    // The poll below and a command can ask at the same time; probe once.
    if (!this.inContainerRefresh) {
      this.inContainerRefresh = this.doRefreshInContainer().finally(() => {
        this.inContainerRefresh = undefined;
      });
    }
    return this.inContainerRefresh;
  }

  private async findLocalNoVncPort(): Promise<number | undefined> {
    const envPort = Number(process.env.NO_VNC_PORT || 0);
    const candidates = envPort > 0 ? [envPort, 8080, 80] : [8080, 80];
    for (const p of candidates) {
      if (await this.checkHttpReady(p)) {
        return p;
      }
    }
    return undefined;
  }

  private async doRefreshInContainer(): Promise<WorkbenchStatus> {
    const port = await this.findLocalNoVncPort();
    const pdks = this.discoverLocalPdks();
    this.status = {
      ...this.status,
      phase: 'in-container',
      inContainer: true,
      noVncPort: port,
      noVncUrl: port ? `http://127.0.0.1:${port}/` : undefined,
      vncPassword: process.env.VNC_PW || this.settings.vncPassword,
      mountMismatch: false,
      lastError: undefined,
    };
    this.applyPdks(pdks.length > 0 ? pdks : [...DEFAULT_IMAGE_PDKS]);
    this.proxy.setTargetPort(port);
    if (port) {
      this.stopInContainerWatch();
      if (this.sendPrimaryPort !== port) {
        this.sendPrimaryPort = port;
        await this.configureClipboardInContainer();
      }
    } else {
      this.startInContainerWatch();
    }
    this.emitStatus();
    return this.getStatus();
  }

  /**
   * In a Dev Container the desktop starts with the container and can still be
   * starting when the extension activates. Until noVNC answers, look for it
   * every few seconds, so that an open EDA Desktop tab connects by itself.
   */
  private startInContainerWatch(): void {
    if (this.inContainerTimer || this.inContainerPollMs <= 0) {
      return;
    }
    this.log('Waiting for the EDA desktop (noVNC) in this container to start...');
    this.inContainerTimer = setInterval(() => {
      void this.findLocalNoVncPort().then((port) => {
        if (port) {
          void this.refreshInContainer();
        }
      });
    }, this.inContainerPollMs);
    this.inContainerTimer.unref?.();
  }

  private stopInContainerWatch(): void {
    if (this.inContainerTimer) {
      clearInterval(this.inContainerTimer);
      this.inContainerTimer = undefined;
    }
  }

  /**
   * SendPrimary=0 in a Dev Container. The workspace's post-start script sets
   * it too; setting it here covers other dev container setups. It only changes
   * a TigerVNC setting, so running it twice does no harm.
   */
  private async configureClipboardInContainer(): Promise<void> {
    const res = await this.runner
      .exec('vncconfig', ['-display', ':1', '-set', 'SendPrimary=0'], { timeoutMs: 5000 })
      .catch((err: unknown) => ({
        exitCode: -1,
        stdout: '',
        stderr: err instanceof Error ? err.message : String(err),
      }));
    if (res.exitCode !== 0) {
      this.log(
        `[WARN] Could not set TigerVNC SendPrimary=0: ${res.stderr.trim() || res.stdout.trim()}`
      );
    }
  }

  private discoverLocalPdks(): string[] {
    const pdkRoot = process.env.PDK_ROOT || '/foss/pdks';
    try {
      // In IIC-OSIC-TOOLS 2026.08 and 2026.11, sky130A and gf180mcuD are
      // symlinks into ciel/, so follow links: a Dirent for a symlink isn't a
      // directory.
      const dirs = fs.readdirSync(pdkRoot).filter((name) => {
        try {
          return fs.statSync(path.join(pdkRoot, name)).isDirectory();
        } catch {
          return false;
        }
      });
      return parseDiscoveredPdks(dirs.join('\n'));
    } catch {
      return [];
    }
  }

  /**
   * Ensure the workbench container is running for the current workspace.
   * Handles: in-container mode, attaching to already-running matching container,
   * resolving mount mismatches, pulling missing image, launching, readiness waiting,
   * and post-start configuration (`SendPrimary=0`, desktop wallpaper/launchers, PDK discovery).
   */
  async ensureRunning(options?: {
    forceRecreate?: boolean;
    onMountMismatch?: (mountedSource: string, workspacePath: string) => Promise<MountMismatchAction>;
    onProgress?: (message: string) => void;
  }): Promise<WorkbenchStatus> {
    if (this.inContainer) {
      return this.refreshInContainer();
    }
    if (!this.workspacePath) {
      throw new Error(
        'Open a workspace or ASIC design folder first before starting the workbench container.'
      );
    }

    if (this.busy) {
      throw new Error('Workbench container operation already in progress.');
    }

    this.busy = true;
    try {
      const report = (msg: string): void => {
        this.log(msg);
        options?.onProgress?.(msg);
      };

      report('Checking container runtimes...');
      this.runtimeInfos = await probeAllRuntimes(this.runtimes);
      const selected = selectBestRuntime(
        this.settings.runtime,
        this.runtimeInfos,
        this.platform,
        this.arch
      );
      if (!selected) {
        throw new Error(
          'No supported container runtime found. Install Apple container (macOS 26+ Apple silicon), Docker Desktop, or Podman.'
        );
      }

      const rt = this.runtimes[selected.kind];
      this.activeRuntime = rt;
      await rt.ensureReady((line) => report(line));

      // Check existing container before creating a new one
      const existing = await rt.inspectContainer(this.activeContainerName);
      if (existing.exists && existing.running && !options?.forceRecreate) {
        const designsMount = existing.mounts.find(
          (m) => m.destination === CONTAINER_DESIGNS_DIR
        );
        const mismatch =
          Boolean(designsMount?.source) &&
          !hostPathsEqual(designsMount?.source, this.workspacePath, this.platform);

        if (!mismatch) {
          report(`Attaching to running container ${this.activeContainerName}...`);
          const port = extractNoVncHostPort(existing);
          await this.configureClipboardSendPrimary(rt, this.activeContainerName);
          this.status = {
            ...this.status,
            phase: 'running',
            runtime: rt.kind,
            noVncPort: port,
            noVncUrl: port ? `http://127.0.0.1:${port}/` : undefined,
            vncPassword: existing.env.VNC_PW || this.settings.vncPassword,
            mountedSource: designsMount?.source,
            mountMismatch: false,
            lastError: undefined,
          };
          this.proxy.setTargetPort(port);
          await this.discoverPdksSafe();
          this.startHealthMonitor();
          this.emitStatus();
          return this.getStatus();
        }

        // Handle mount mismatch (e.g., user opened a second ASIC folder / multiple VS Code windows)
        const action: MountMismatchAction = options?.onMountMismatch
          ? await options.onMountMismatch(
              designsMount?.source || '(unknown)',
              this.workspacePath
            )
          : 'recreate';

        if (action === 'cancel') {
          return this.getStatus();
        }
        if (action === 'attach') {
          const port = extractNoVncHostPort(existing);
          this.status = {
            ...this.status,
            phase: 'running',
            runtime: rt.kind,
            noVncPort: port,
            noVncUrl: port ? `http://127.0.0.1:${port}/` : undefined,
            vncPassword: existing.env.VNC_PW || this.settings.vncPassword,
            mountedSource: designsMount?.source,
            mountMismatch: true,
            lastError: undefined,
          };
          this.proxy.setTargetPort(port);
          await this.discoverPdksSafe();
          this.startHealthMonitor();
          this.emitStatus();
          return this.getStatus();
        }
        // If 'isolate', the caller is expected to have updated containerName or we let recreate proceed below
      }

      // Resolve image tag & ref
      const lock = readVolareLock(this.workspacePath);
      const tag = resolveImageTag(this.settings, lock);
      const imageRef = resolveImageRef(this.settings.image, tag, rt.kind);

      const imagePresent = await rt.hasImage(imageRef);
      if (!imagePresent) {
        this.setPhase('pulling', { runtime: rt.kind, imageRef });
        report(`Pulling image ${imageRef} (first download is ~7 GB)...`);
        await rt.pullImage(imageRef, (line) => report(line));
      }

      // Allocate a free host loopback port for noVNC
      const preferredPort = this.settings.hostPort > 0 ? this.settings.hostPort : 8080;
      const hostNoVncPort = await this.allocatePort(preferredPort);

      this.setPhase('starting', {
        runtime: rt.kind,
        imageRef,
        noVncPort: hostNoVncPort,
        noVncUrl: `http://127.0.0.1:${hostNoVncPort}/`,
      });
      report(
        `Starting ${this.activeContainerName} (${rt.kind}, port ${hostNoVncPort})...`
      );

      const novncIndexPath = path.join(
        this.workspacePath,
        'docker',
        'novnc-index.html'
      );

      await rt.startContainer({
        containerName: this.activeContainerName,
        imageRef,
        workspacePath: this.workspacePath,
        hostNoVncPort,
        containerNoVncPort: CONTAINER_NOVNC_PORT,
        vncPassword: this.settings.vncPassword,
        vncResolution: this.settings.vncResolution,
        novncIndexHtmlPath: fs.existsSync(novncIndexPath)
          ? novncIndexPath
          : undefined,
        appleMemory: this.settings.appleMemory,
        appleCpus: this.settings.appleCpus,
        onOutput: (line) => report(line),
      });

      this.setPhase('configuring');
      report('Waiting for EDA desktop (Xvnc & noVNC) to become ready...');
      await this.waitForContainerAndNoVncReady(
        rt,
        this.activeContainerName,
        hostNoVncPort
      );

      report('Configuring clipboard (SendPrimary=0) and desktop...');
      await this.runPostStartSetup(rt, this.activeContainerName);

      this.status = {
        ...this.status,
        phase: 'running',
        runtime: rt.kind,
        containerName: this.activeContainerName,
        imageRef,
        noVncPort: hostNoVncPort,
        noVncUrl: `http://127.0.0.1:${hostNoVncPort}/`,
        vncPassword: this.settings.vncPassword,
        mountedSource: this.workspacePath,
        mountMismatch: false,
        lastError: undefined,
      };
      this.proxy.setTargetPort(hostNoVncPort);
      await this.discoverPdksSafe();
      this.startHealthMonitor();
      this.emitStatus();
      report(
        `Workbench ready at http://127.0.0.1:${hostNoVncPort}/ (container: ${this.activeContainerName}).`
      );
      return this.getStatus();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(`[ERROR] ${msg}`);
      this.setPhase('error', { lastError: msg });
      throw err;
    } finally {
      this.busy = false;
    }
  }

  async stop(): Promise<WorkbenchStatus> {
    if (this.inContainer) {
      return this.getStatus();
    }
    this.stopHealthMonitor();
    this.proxy.setTargetPort(undefined);
    if (this.activeRuntime) {
      this.log(`Stopping container ${this.activeContainerName}...`);
      await this.activeRuntime.stopContainer(this.activeContainerName).catch(() => undefined);
    }
    this.setPhase('stopped', {
      noVncPort: undefined,
      noVncUrl: undefined,
      mountedSource: undefined,
      mountMismatch: false,
      lastError: undefined,
    });
    return this.getStatus();
  }

  async restart(options?: {
    onProgress?: (message: string) => void;
  }): Promise<WorkbenchStatus> {
    if (this.inContainer) {
      return this.refreshInContainer();
    }
    await this.stop();
    return this.ensureRunning({
      forceRecreate: true,
      onProgress: options?.onProgress,
    });
  }

  /**
   * Execute a command inside the running container (or locally if in-container mode).
   */
  async execInContainer(
    command: string[],
    options?: {
      user?: string;
      timeoutMs?: number;
      onStdoutLine?: (line: string) => void;
      onStderrLine?: (line: string) => void;
    }
  ): Promise<ExecResult> {
    if (this.inContainer) {
      const [bin, ...args] = command;
      return this.runner.exec(bin, args, options);
    }
    if (!this.activeRuntime) {
      throw new Error('Workbench container is not running.');
    }
    return this.activeRuntime.exec(this.activeContainerName, command, options);
  }

  /**
   * Launch a detached GUI process inside the container's X11 display `:1`.
   */
  async execDetachedInContainer(bashCommand: string): Promise<ExecResult> {
    if (this.inContainer) {
      const detached = `nohup bash -lc ${shellQuote(bashCommand)} >/dev/null 2>&1 </dev/null &`;
      return this.runner.exec('bash', ['-c', detached], { timeoutMs: 10000 });
    }
    if (!this.activeRuntime) {
      throw new Error('Workbench container is not running.');
    }
    return this.activeRuntime.execDetached(this.activeContainerName, bashCommand);
  }

  /**
   * Build command + args for spawning an interactive VS Code terminal inside the container.
   */
  buildInteractiveTerminalSpec(bashCommand: string): {
    binary: string;
    args: string[];
  } {
    if (this.inContainer) {
      return { binary: 'bash', args: ['-c', bashCommand] };
    }
    if (!this.activeRuntime) {
      throw new Error('Workbench container is not running.');
    }
    return this.activeRuntime.buildInteractiveShellArgs(
      this.activeContainerName,
      bashCommand
    );
  }

  private async waitForContainerAndNoVncReady(
    rt: OciRuntime,
    containerName: string,
    hostNoVncPort: number
  ): Promise<void> {
    const deadline = Date.now() + this.readinessTimeoutMs;

    // Step 1: Wait for container exec to respond
    let execReady = false;
    while (Date.now() < deadline) {
      const probe = await rt.exec(containerName, ['true'], { timeoutMs: 3000 });
      if (probe.exitCode === 0) {
        execReady = true;
        break;
      }
      await this.sleep(500);
    }
    if (!execReady) {
      throw new Error(
        `Container ${containerName} did not become responsive within ${Math.round(this.readinessTimeoutMs / 1000)}s.`
      );
    }

    // Step 2: Wait for both X11 (:1) and noVNC HTTP endpoint
    let desktopReady = false;
    while (Date.now() < deadline) {
      const [httpOk, xOk] = await Promise.all([
        this.checkHttpReady(hostNoVncPort),
        rt
          .exec(containerName, ['xdpyinfo', '-display', ':1'], { timeoutMs: 3000 })
          .then((r) => r.exitCode === 0)
          .catch(() => false),
      ]);
      if (httpOk && xOk) {
        desktopReady = true;
        break;
      }
      await this.sleep(750);
    }
    if (!desktopReady) {
      throw new Error(
        `EDA desktop (Xvnc/noVNC on port ${hostNoVncPort}) did not become ready within ${Math.round(this.readinessTimeoutMs / 1000)}s.`
      );
    }
  }

  /**
   * Disable TigerVNC SendPrimary so mouse selection in Linux does not clobber host clipboard (workspace#7).
   */
  private async configureClipboardSendPrimary(
    rt: OciRuntime,
    containerName: string
  ): Promise<void> {
    const res = await rt.exec(
      containerName,
      ['vncconfig', '-display', ':1', '-set', 'SendPrimary=0'],
      { timeoutMs: 5000 }
    );
    if (res.exitCode !== 0) {
      this.log(
        `[WARN] Could not set TigerVNC SendPrimary=0: ${res.stderr.trim() || res.stdout.trim()}`
      );
    }
  }

  private async runPostStartSetup(
    rt: OciRuntime,
    containerName: string
  ): Promise<void> {
    await this.configureClipboardSendPrimary(rt, containerName);

    // If this is a UofT ASIC workspace with desktop branding script, install wallpaper & launchers
    if (this.workspacePath) {
      const installDesktop = path.join(
        this.workspacePath,
        'scripts',
        'desktop',
        'install_desktop.sh'
      );
      if (fs.existsSync(installDesktop) && this.platform !== 'win32') {
        const res = await this.runner.exec('bash', [installDesktop], {
          env: {
            ...process.env,
            CONTAINER_CLI: rt.binary,
            CONTAINER_NAME: containerName,
          },
          timeoutMs: 25000,
        });
        if (res.exitCode !== 0) {
          this.log(
            `[WARN] Desktop launcher setup returned ${res.exitCode}: ${res.stderr.trim()}`
          );
        }
      }
    }
  }

  private async discoverPdksSafe(): Promise<void> {
    try {
      const res = await this.execInContainer(
        ['bash', '-c', 'ls -1d "${PDK_ROOT:-/foss/pdks}"/*/ 2>/dev/null | xargs -r -n1 basename'],
        { timeoutMs: 6000 }
      );
      if (res.exitCode === 0) {
        const parsed = parseDiscoveredPdks(res.stdout);
        if (parsed.length > 0) {
          this.applyPdks(parsed);
          if (!this.status.availablePdks.includes(this.status.activePdk)) {
            this.status.activePdk = this.status.availablePdks[0];
          }
        }
      }
    } catch {
      // keep existing PDK list
    }
  }

  /**
   * Poll container health while running so external `stop`/`rm` is caught promptly.
   */
  private startHealthMonitor(): void {
    this.stopHealthMonitor();
    if (this.inContainer || this.healthIntervalMs <= 0) {
      return;
    }
    this.healthTimer = setInterval(() => {
      void this.checkHealthOnce();
    }, this.healthIntervalMs);
    this.healthTimer.unref?.();
  }

  private stopHealthMonitor(): void {
    if (this.healthTimer) {
      clearInterval(this.healthTimer);
      this.healthTimer = undefined;
    }
  }

  async checkHealthOnce(): Promise<boolean> {
    if (this.inContainer) {
      return true;
    }
    if (this.busy || !this.activeRuntime || this.status.phase !== 'running') {
      return this.status.phase === 'running';
    }
    const insp = await this.activeRuntime.inspectContainer(this.activeContainerName);
    if (!insp.exists || !insp.running) {
      this.log(
        `[WARN] Container ${this.activeContainerName} stopped externally (state: ${insp.state}).`
      );
      this.proxy.setTargetPort(undefined);
      this.stopHealthMonitor();
      this.setPhase('stopped', {
        noVncPort: undefined,
        noVncUrl: undefined,
        mountedSource: undefined,
        mountMismatch: false,
      });
      this.emit('externalStop', this.activeContainerName);
      return false;
    }
    return true;
  }

  private setPhase(
    phase: WorkbenchStatus['phase'],
    patch: Partial<WorkbenchStatus> = {}
  ): void {
    this.status = { ...this.status, ...patch, phase };
    this.emitStatus();
  }

  private emitStatus(): void {
    this.emit('status', this.getStatus());
  }

  dispose(): void {
    this.stopHealthMonitor();
    this.stopInContainerWatch();
    this.proxy.dispose();
    this.removeAllListeners();
  }
}
