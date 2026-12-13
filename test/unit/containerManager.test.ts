import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/config';
import { ContainerManager } from '../../src/containerManager';
import type { OciRuntime } from '../../src/runtimes';
import type { ExecResult } from '../../src/runtimes/execUtil';
import type {
  ContainerInspection,
  RuntimeInfo,
  RuntimeKind,
  StartContainerOptions,
  WorkbenchSettings,
} from '../../src/types';

function createFakeRuntime(
  kind: RuntimeKind,
  opts: {
    available?: boolean;
    daemonRunning?: boolean;
    hasImage?: boolean;
    inspection?: ContainerInspection;
    pdksStdout?: string;
  } = {}
): {
  runtime: OciRuntime;
  calls: string[];
  setInspection: (next: ContainerInspection) => void;
} {
  const calls: string[] = [];
  let inspection: ContainerInspection = opts.inspection ?? {
    exists: false,
    running: false,
    id: 'asic-edu-osic',
    state: 'missing',
    mounts: [],
    publishedPorts: [],
    env: {},
  };

  const runtime: OciRuntime = {
    kind,
    binary: kind,
    async probe(): Promise<RuntimeInfo> {
      return {
        kind,
        binary: kind,
        version: `${kind} 1.0`,
        available: opts.available ?? true,
        daemonRunning: opts.daemonRunning ?? true,
      };
    },
    async ensureReady() {
      calls.push('ensureReady');
    },
    async hasImage(ref: string) {
      calls.push(`hasImage:${ref}`);
      return opts.hasImage ?? true;
    },
    async pullImage(ref: string) {
      calls.push(`pullImage:${ref}`);
    },
    async inspectContainer(name: string) {
      calls.push(`inspect:${name}`);
      return inspection;
    },
    buildRunArgs() {
      return [];
    },
    async startContainer(startOpts: StartContainerOptions) {
      calls.push(`start:${startOpts.containerName}:${startOpts.hostNoVncPort}`);
      inspection = {
        exists: true,
        running: true,
        id: startOpts.containerName,
        state: 'running',
        image: startOpts.imageRef,
        mounts: [{ source: startOpts.workspacePath, destination: '/foss/designs' }],
        publishedPorts: [
          {
            hostAddress: '127.0.0.1',
            hostPort: startOpts.hostNoVncPort,
            containerPort: startOpts.containerNoVncPort,
            proto: 'tcp',
          },
        ],
        env: { VNC_PW: startOpts.vncPassword, NO_VNC_PORT: String(startOpts.containerNoVncPort) },
      };
    },
    async stopContainer(name: string) {
      calls.push(`stop:${name}`);
      inspection = { ...inspection, running: false, state: 'stopped' };
    },
    async removeContainer(name: string) {
      calls.push(`remove:${name}`);
      inspection = { ...inspection, exists: false, running: false, state: 'missing' };
    },
    async exec(_name: string, cmd: string[]): Promise<ExecResult> {
      calls.push(`exec:${cmd.join(' ')}`);
      if (cmd.join(' ').includes('/foss/pdks')) {
        return {
          exitCode: 0,
          // The PDK folders of hpretl/iic-osic-tools:2026.11, as the
          // extension lists them (ls -1d */ | basename).
          stdout:
            opts.pdksStdout ??
            'asap7\nciel\ngf180mcuD\nics55\nihp-sg13cmos5l\nihp-sg13g2\nsky130A\n',
          stderr: '',
        };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    },
    async execDetached(_name: string, cmd: string): Promise<ExecResult> {
      calls.push(`execDetached:${cmd}`);
      return { exitCode: 0, stdout: '', stderr: '' };
    },
    buildInteractiveShellArgs(name: string, cmd: string) {
      return { binary: kind, args: ['exec', '-it', name, 'bash', '-lc', cmd] };
    },
  };

  return {
    runtime,
    calls,
    setInspection: (next) => {
      inspection = next;
    },
  };
}

describe('ContainerManager', () => {
  it('skips container startup and connects directly in in-container mode', async () => {
    const docker = createFakeRuntime('docker');
    const podman = createFakeRuntime('podman', { available: false, daemonRunning: false });
    const apple = createFakeRuntime('container', { available: false, daemonRunning: false });

    const local: string[] = [];
    const mgr = new ContainerManager(DEFAULT_SETTINGS, '/foss/designs', {
      runtimes: { docker: docker.runtime, podman: podman.runtime, container: apple.runtime },
      runner: {
        exec: async (cmd: string, args: string[]) => {
          local.push([cmd, ...args].join(' '));
          return { exitCode: 0, stdout: '', stderr: '' };
        },
      },
      inContainerOverride: true,
      checkHttpReady: async (p) => p === 8080,
      healthIntervalMs: 0,
      inContainerPollMs: 0,
    });

    const st = await mgr.ensureRunning();
    expect(st.phase).toBe('in-container');
    expect(st.inContainer).toBe(true);
    expect(st.noVncPort).toBe(8080);
    expect(docker.calls).toHaveLength(0);
    expect(mgr.buildInteractiveTerminalSpec('echo hi')).toEqual({
      binary: 'bash',
      args: ['-c', 'echo hi'],
    });
    // SendPrimary=0 is set once for the desktop it found, not on every refresh.
    await mgr.refresh();
    expect(local.filter((c) => c === 'vncconfig -display :1 -set SendPrimary=0')).toHaveLength(1);
    mgr.dispose();
  });

  it('in a container, lists PDK folders that are symlinks, as sky130A and gf180mcuD are in 2026.11', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uoftasic-pdks-'));
    const saved = process.env.PDK_ROOT;
    try {
      fs.mkdirSync(path.join(root, 'ciel', 'sky130', 'sky130A'), { recursive: true });
      fs.mkdirSync(path.join(root, 'ciel', 'gf180mcu', 'gf180mcuD'), { recursive: true });
      fs.mkdirSync(path.join(root, 'ihp-sg13g2'));
      fs.symlinkSync(path.join('ciel', 'sky130', 'sky130A'), path.join(root, 'sky130A'));
      fs.symlinkSync(path.join('ciel', 'gf180mcu', 'gf180mcuD'), path.join(root, 'gf180mcuD'));
      fs.writeFileSync(path.join(root, 'versions.txt'), '');
      process.env.PDK_ROOT = root;
      const mgr = new ContainerManager(DEFAULT_SETTINGS, '/foss/designs', {
        runner: { exec: async () => ({ exitCode: 0, stdout: '', stderr: '' }) },
        inContainerOverride: true,
        checkHttpReady: async () => false,
        healthIntervalMs: 0,
        inContainerPollMs: 0,
      });
      const st = await mgr.refresh();
      expect(st.availablePdks).toEqual(['sky130A', 'gf180mcuD', 'ihp-sg13g2']);
      mgr.dispose();
    } finally {
      if (saved === undefined) delete process.env.PDK_ROOT;
      else process.env.PDK_ROOT = saved;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  describe('a course that sets allowedPdks', () => {
    // A Dev Container's /foss/pdks with sky130A and IHP SG13G2.
    async function inContainer(
      settings: Partial<WorkbenchSettings>,
      body: (mgr: ContainerManager) => Promise<void>
    ): Promise<void> {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uoftasic-pdks-'));
      const saved = process.env.PDK_ROOT;
      fs.mkdirSync(path.join(root, 'sky130A'));
      fs.mkdirSync(path.join(root, 'ihp-sg13g2'));
      process.env.PDK_ROOT = root;
      const mgr = new ContainerManager({ ...DEFAULT_SETTINGS, ...settings }, '/foss/designs', {
        runner: { exec: async () => ({ exitCode: 0, stdout: '', stderr: '' }) },
        inContainerOverride: true,
        checkHttpReady: async () => false,
        healthIntervalMs: 0,
        inContainerPollMs: 0,
      });
      try {
        await body(mgr);
      } finally {
        mgr.dispose();
        if (saved === undefined) delete process.env.PDK_ROOT;
        else process.env.PDK_ROOT = saved;
        fs.rmSync(root, { recursive: true, force: true });
      }
    }

    it('stays on its one PDK, whatever defaultPdk an earlier switch saved', async () => {
      await inContainer({ defaultPdk: 'ihp-sg13g2', allowedPdks: ['sky130A'] }, async (mgr) => {
        expect(mgr.getStatus()).toMatchObject({ activePdk: 'sky130A', pdkPinned: true });
        const st = await mgr.refresh();
        expect(st).toMatchObject({
          availablePdks: ['sky130A'],
          activePdk: 'sky130A',
          pdkPinned: true,
        });
        expect(mgr.setActivePdk('ihp-sg13g2')).toBe(false);
        expect(mgr.setActivePdk('sky130A')).toBe(true);
        expect(mgr.getStatus().activePdk).toBe('sky130A');
      });
    });

    it('switches among its PDKs only, and lets go when the setting is removed', async () => {
      await inContainer({ allowedPdks: ['ihp-sg13g2', 'sky130A'] }, async (mgr) => {
        const st = await mgr.refresh();
        expect(st).toMatchObject({
          availablePdks: ['ihp-sg13g2', 'sky130A'],
          activePdk: 'sky130A',
          pdkPinned: false,
        });
        expect(mgr.setActivePdk('ihp-sg13g2')).toBe(true);
        expect(mgr.setActivePdk('gf180mcuD')).toBe(false);
        expect(mgr.getStatus().activePdk).toBe('ihp-sg13g2');
        mgr.updateContext({ ...DEFAULT_SETTINGS, allowedPdks: ['sky130A'] }, '/foss/designs');
        expect(mgr.getStatus()).toMatchObject({ availablePdks: ['sky130A'], activePdk: 'sky130A' });
        mgr.updateContext(DEFAULT_SETTINGS, '/foss/designs');
        expect(mgr.getStatus()).toMatchObject({
          availablePdks: ['sky130A', 'ihp-sg13g2'],
          pdkPinned: false,
        });
      });
    });

    it('without the setting, offers every PDK and keeps the saved default, as 0.2.3 did', async () => {
      await inContainer({ defaultPdk: 'ihp-sg13g2' }, async (mgr) => {
        const st = await mgr.refresh();
        expect(st).toMatchObject({
          availablePdks: ['sky130A', 'ihp-sg13g2'],
          activePdk: 'ihp-sg13g2',
          pdkPinned: false,
        });
        expect(mgr.setActivePdk('gf180mcuD')).toBe(true);
      });
    });

    it('applies to a container the extension attaches to, after it lists the PDKs', async () => {
      const docker = createFakeRuntime('docker', {
        inspection: {
          exists: true,
          running: true,
          id: 'asic-edu-osic',
          state: 'running',
          mounts: [{ source: '/tmp/my-course', destination: '/foss/designs' }],
          publishedPorts: [
            { hostAddress: '127.0.0.1', hostPort: 8080, containerPort: 80, proto: 'tcp' },
          ],
          env: {},
        },
      });
      const podman = createFakeRuntime('podman', { available: false, daemonRunning: false });
      const apple = createFakeRuntime('container', { available: false, daemonRunning: false });
      const mgr = new ContainerManager(
        { ...DEFAULT_SETTINGS, defaultPdk: 'gf180mcuD', allowedPdks: ['sky130B', 'sky130A'] },
        '/tmp/my-course',
        {
          runtimes: { docker: docker.runtime, podman: podman.runtime, container: apple.runtime },
          inContainerOverride: false,
          platform: 'linux',
          arch: 'x64',
          healthIntervalMs: 0,
        }
      );
      const st = await mgr.refresh();
      expect(st.phase).toBe('running');
      expect(st).toMatchObject({ availablePdks: ['sky130A'], activePdk: 'sky130A', pdkPinned: true });
      mgr.dispose();
    });
  });

  it('in a Dev Container, keeps looking for the desktop until noVNC answers', async () => {
    let desktopUp = false;
    const local: string[] = [];
    const statuses: Array<number | undefined> = [];
    const mgr = new ContainerManager(DEFAULT_SETTINGS, '/foss/designs', {
      runner: {
        exec: async (cmd: string, args: string[]) => {
          local.push([cmd, ...args].join(' '));
          return { exitCode: 0, stdout: '', stderr: '' };
        },
      },
      inContainerOverride: true,
      checkHttpReady: async (p) => desktopUp && p === 8080,
      healthIntervalMs: 0,
      inContainerPollMs: 20,
    });
    mgr.on('status', (s: { noVncPort?: number }) => statuses.push(s.noVncPort));

    const first = await mgr.refresh();
    expect(first.phase).toBe('in-container');
    expect(first.noVncPort).toBeUndefined();
    expect(local).toHaveLength(0);

    desktopUp = true;
    const end = Date.now() + 2000;
    while (mgr.getStatus().noVncPort === undefined && Date.now() < end) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(mgr.getStatus().noVncPort).toBe(8080);
    expect(statuses.at(-1)).toBe(8080);
    expect(local).toContain('vncconfig -display :1 -set SendPrimary=0');
    mgr.dispose();
  });

  it('attaches seamlessly to an already-running container started externally via CLI', async () => {
    const existing: ContainerInspection = {
      exists: true,
      running: true,
      id: 'asic-edu-osic',
      state: 'running',
      image: 'hpretl/iic-osic-tools:2026.11',
      mounts: [{ source: '/tmp/my-asic', destination: '/foss/designs' }],
      publishedPorts: [
        { hostAddress: '127.0.0.1', hostPort: 80, containerPort: 80, proto: 'tcp' },
      ],
      env: { VNC_PW: 'custompw' },
    };
    const docker = createFakeRuntime('docker', { inspection: existing });
    const podman = createFakeRuntime('podman', { available: false, daemonRunning: false });
    const apple = createFakeRuntime('container', { available: false, daemonRunning: false });

    const mgr = new ContainerManager(DEFAULT_SETTINGS, '/tmp/my-asic', {
      runtimes: { docker: docker.runtime, podman: podman.runtime, container: apple.runtime },
      inContainerOverride: false,
      platform: 'linux',
      arch: 'x64',
      healthIntervalMs: 0,
    });

    const st = await mgr.ensureRunning();
    expect(st.phase).toBe('running');
    expect(st.noVncPort).toBe(80);
    expect(st.vncPassword).toBe('custompw');
    expect(st.mountMismatch).toBe(false);
    // Must NOT recreate or pull!
    expect(docker.calls.some((c) => c.startsWith('start:'))).toBe(false);
    // Must apply SendPrimary=0 even on attach
    expect(docker.calls.some((c) => c.includes('SendPrimary=0'))).toBe(true);
    mgr.dispose();
  });

  it('detects workspace mount mismatch (multi-window) and supports recreate/attach/cancel', async () => {
    const existing: ContainerInspection = {
      exists: true,
      running: true,
      id: 'asic-edu-osic',
      state: 'running',
      mounts: [{ source: '/tmp/other-workspace', destination: '/foss/designs' }],
      publishedPorts: [
        { hostAddress: '127.0.0.1', hostPort: 8080, containerPort: 8080, proto: 'tcp' },
      ],
      env: { VNC_PW: 'abc123', NO_VNC_PORT: '8080' },
    };
    const docker = createFakeRuntime('docker', { inspection: existing });
    const podman = createFakeRuntime('podman', { available: false, daemonRunning: false });
    const apple = createFakeRuntime('container', { available: false, daemonRunning: false });

    const mgr = new ContainerManager(DEFAULT_SETTINGS, '/tmp/current-workspace', {
      runtimes: { docker: docker.runtime, podman: podman.runtime, container: apple.runtime },
      inContainerOverride: false,
      platform: 'linux',
      arch: 'x64',
      checkHttpReady: async () => true,
      allocatePort: async () => 8085,
      sleep: async () => undefined,
      healthIntervalMs: 0,
    });

    const mismatchSpy = vi.fn().mockResolvedValueOnce('attach').mockResolvedValueOnce('recreate');

    const attached = await mgr.ensureRunning({ onMountMismatch: mismatchSpy });
    expect(mismatchSpy).toHaveBeenCalledWith('/tmp/other-workspace', '/tmp/current-workspace');
    expect(attached.mountMismatch).toBe(true);
    expect(attached.noVncPort).toBe(8080);

    const recreated = await mgr.ensureRunning({ onMountMismatch: mismatchSpy });
    expect(recreated.mountMismatch).toBe(false);
    expect(recreated.noVncPort).toBe(8085);
    expect(docker.calls.some((c) => c === 'start:asic-edu-osic:8085')).toBe(true);
    mgr.dispose();
  });

  it('pulls missing image, starts container, runs SendPrimary=0, discovers PDKs, and detects external kill', async () => {
    const apple = createFakeRuntime('container', { hasImage: false });
    const docker = createFakeRuntime('docker', { available: false, daemonRunning: false });
    const podman = createFakeRuntime('podman', { available: false, daemonRunning: false });

    const mgr = new ContainerManager(DEFAULT_SETTINGS, '/tmp/generic-asic-design', {
      runtimes: { docker: docker.runtime, podman: podman.runtime, container: apple.runtime },
      inContainerOverride: false,
      platform: 'darwin',
      arch: 'arm64',
      checkHttpReady: async () => true,
      allocatePort: async () => 8091,
      sleep: async () => undefined,
      healthIntervalMs: 0,
    });

    const st = await mgr.ensureRunning();
    expect(st.phase).toBe('running');
    expect(st.runtime).toBe('container');
    expect(st.noVncPort).toBe(8091);
    expect(st.availablePdks).toEqual([
      'sky130A',
      'asap7',
      'gf180mcuD',
      'ics55',
      'ihp-sg13cmos5l',
      'ihp-sg13g2',
    ]);
    expect(apple.calls).toContain('pullImage:docker.io/hpretl/iic-osic-tools:2026.11');
    expect(apple.calls).toContain('exec:vncconfig -display :1 -set SendPrimary=0');

    // Simulate external container kill while running
    const externalStopSpy = vi.fn();
    mgr.on('externalStop', externalStopSpy);
    apple.setInspection({
      exists: false,
      running: false,
      id: 'asic-edu-osic',
      state: 'missing',
      mounts: [],
      publishedPorts: [],
      env: {},
    });

    const healthy = await mgr.checkHealthOnce();
    expect(healthy).toBe(false);
    expect(mgr.getStatus().phase).toBe('stopped');
    expect(externalStopSpy).toHaveBeenCalledWith('asic-edu-osic');
    mgr.dispose();
  });
});
