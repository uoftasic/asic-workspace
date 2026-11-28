import * as fs from 'node:fs';
import { CONTAINER_DESIGNS_DIR } from '../config';
import type {
  ContainerInspection,
  RuntimeInfo,
  StartContainerOptions,
} from '../types';
import type { CommandRunner, ExecOptions, ExecResult } from './execUtil';
import type { OciRuntime } from './index';
import {
  computeAppleVmSize,
  emptyInspection,
  parseAppleContainerInspectJson,
} from './ociCommon';

export class AppleContainerRuntime implements OciRuntime {
  readonly kind = 'container' as const;
  readonly binary = 'container';

  constructor(
    private readonly runner: CommandRunner,
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly arch: string = process.arch,
    private readonly uidGid?: { uid: number; gid: number },
    private readonly hostResources?: { totalMemBytes: number; cpuCount: number }
  ) {}

  async probe(): Promise<RuntimeInfo> {
    if (this.platform !== 'darwin' || this.arch !== 'arm64') {
      return {
        kind: this.kind,
        binary: this.binary,
        version: '',
        available: false,
        daemonRunning: false,
        detail: 'Apple container requires macOS on Apple silicon',
      };
    }

    const ver = await this.runner.exec(this.binary, ['--version'], {
      timeoutMs: 5000,
    });
    if (ver.exitCode !== 0) {
      return {
        kind: this.kind,
        binary: this.binary,
        version: '',
        available: false,
        daemonRunning: false,
        detail: 'Apple container CLI not installed',
      };
    }
    const version = ver.stdout.trim().split(/\r?\n/)[0] || 'container';
    const st = await this.runner.exec(this.binary, ['system', 'status'], {
      timeoutMs: 5000,
    });
    const running = st.exitCode === 0 && /status\s+running/i.test(st.stdout);
    return {
      kind: this.kind,
      binary: this.binary,
      version,
      available: true,
      daemonRunning: running,
      detail: running ? 'Apple container services running' : 'Services stopped (will auto-start)',
    };
  }

  async ensureReady(onOutput?: (line: string) => void): Promise<void> {
    const p = await this.probe();
    if (!p.available) {
      throw new Error(
        'Apple container CLI is not available. Install it from https://github.com/apple/container/releases or use Docker/Podman.'
      );
    }
    if (!p.daemonRunning) {
      onOutput?.('Starting Apple container services...');
      const startRes = await this.runner.exec(
        this.binary,
        ['system', 'start', '--enable-kernel-install'],
        {
          onStdoutLine: onOutput,
          onStderrLine: onOutput,
          timeoutMs: 120000,
        }
      );
      if (startRes.exitCode !== 0) {
        throw new Error(
          `container system start failed (exit ${startRes.exitCode}): ${startRes.stderr.trim() || startRes.stdout.trim()}`
        );
      }
    }
  }

  async hasImage(imageRef: string): Promise<boolean> {
    const res = await this.runner.exec(this.binary, ['image', 'list'], {
      timeoutMs: 8000,
    });
    if (res.exitCode !== 0) {
      return false;
    }
    // Normalize `docker.io/hpretl/iic-osic-tools:2026.08` -> repo=`hpretl/iic-osic-tools`, tag=`2026.08`
    const stripped = imageRef.replace(/^docker\.io\//, '');
    const colonIdx = stripped.lastIndexOf(':');
    const expectedRepo = colonIdx > 0 ? stripped.slice(0, colonIdx) : stripped;
    const expectedTag = colonIdx > 0 ? stripped.slice(colonIdx + 1) : 'latest';

    for (const rawLine of res.stdout.split(/\r?\n/)) {
      const cols = rawLine.trim().split(/\s+/);
      if (cols.length >= 2 && cols[0] === expectedRepo && cols[1] === expectedTag) {
        return true;
      }
    }
    return false;
  }

  async pullImage(
    imageRef: string,
    onOutput?: (line: string) => void
  ): Promise<void> {
    const res = await this.runner.exec(
      this.binary,
      ['image', 'pull', imageRef],
      {
        onStdoutLine: onOutput,
        onStderrLine: onOutput,
      }
    );
    if (res.exitCode !== 0) {
      throw new Error(
        `container image pull ${imageRef} failed (exit ${res.exitCode}): ${res.stderr.trim() || res.stdout.trim()}`
      );
    }
  }

  async inspectContainer(name: string): Promise<ContainerInspection> {
    const res = await this.runner.exec(this.binary, ['inspect', name], {
      timeoutMs: 8000,
    });
    if (res.exitCode !== 0 || !res.stdout.trim()) {
      return emptyInspection(name);
    }
    return parseAppleContainerInspectJson(res.stdout, name);
  }

  buildRunArgs(opts: StartContainerOptions): string[] {
    const vm = computeAppleVmSize(
      this.hostResources?.totalMemBytes,
      this.hostResources?.cpuCount,
      opts.appleMemory,
      opts.appleCpus
    );

    const args: string[] = [
      'run',
      '-d',
      '--name',
      opts.containerName,
      '--cpus',
      String(vm.cpus),
      '--memory',
      vm.memory,
      '--shm-size',
      '1G',
    ];

    const uid = this.uidGid?.uid ?? process.getuid?.();
    const gid = this.uidGid?.gid ?? process.getgid?.();
    if (uid !== undefined && gid !== undefined) {
      args.push('--user', `${uid}:${gid}`);
    }

    args.push(
      '-p',
      `127.0.0.1:${opts.hostNoVncPort}:${opts.containerNoVncPort}`
    );
    if (opts.hostVncPort && opts.hostVncPort > 0) {
      args.push('-p', `127.0.0.1:${opts.hostVncPort}:5901`);
    }

    args.push(
      '-e',
      `VNC_PW=${opts.vncPassword}`,
      '-e',
      `VNC_RESOLUTION=${opts.vncResolution}`,
      '-e',
      `NO_VNC_PORT=${opts.containerNoVncPort}`,
      '-v',
      `${opts.workspacePath}:${CONTAINER_DESIGNS_DIR}`,
      opts.imageRef
    );

    return args;
  }

  async startContainer(opts: StartContainerOptions): Promise<void> {
    await this.removeContainer(opts.containerName);
    const args = this.buildRunArgs(opts);
    const res = await this.runner.exec(this.binary, args, {
      onStdoutLine: opts.onOutput,
      onStderrLine: opts.onOutput,
      timeoutMs: 90000,
    });
    if (res.exitCode !== 0) {
      throw new Error(
        `container run failed (exit ${res.exitCode}): ${res.stderr.trim() || res.stdout.trim()}`
      );
    }

    // Apple container virtiofs only mounts directories, so copy novnc-index.html in if present
    if (opts.novncIndexHtmlPath && fs.existsSync(opts.novncIndexHtmlPath)) {
      const html = fs.readFileSync(opts.novncIndexHtmlPath);
      await this.exec(
        opts.containerName,
        ['sh', '-c', 'cat > /usr/share/novnc/index.html'],
        { user: 'root', stdin: html, timeoutMs: 10000 }
      ).catch(() => undefined);
    }
  }

  async stopContainer(name: string): Promise<void> {
    await this.runner.exec(this.binary, ['stop', name], { timeoutMs: 30000 });
  }

  async removeContainer(name: string): Promise<void> {
    await this.runner.exec(this.binary, ['delete', '--force', name], {
      timeoutMs: 20000,
    });
  }

  async exec(
    name: string,
    command: string[],
    options?: ExecOptions & { user?: string }
  ): Promise<ExecResult> {
    const args: string[] = ['exec'];
    if (options?.stdin !== undefined) {
      args.push('-i');
    }
    if (options?.user) {
      args.push('-u', options.user);
    }
    args.push(name, ...command);
    return this.runner.exec(this.binary, args, options);
  }

  async execDetached(name: string, bashCommand: string): Promise<ExecResult> {
    return this.runner.exec(
      this.binary,
      ['exec', '-d', name, 'bash', '-lc', bashCommand],
      { timeoutMs: 10000 }
    );
  }

  buildInteractiveShellArgs(
    name: string,
    bashCommand: string
  ): { binary: string; args: string[] } {
    return {
      binary: this.binary,
      args: ['exec', '-it', name, 'bash', '-lc', bashCommand],
    };
  }
}
