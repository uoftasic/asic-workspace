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
  emptyInspection,
  parseDockerOrPodmanInspectJson,
} from './ociCommon';

export class PodmanRuntime implements OciRuntime {
  readonly kind = 'podman' as const;
  readonly binary = 'podman';

  constructor(
    private readonly runner: CommandRunner,
    private readonly platform: NodeJS.Platform = process.platform
  ) {}

  async probe(): Promise<RuntimeInfo> {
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
        detail: 'Podman CLI not installed',
      };
    }
    const version = ver.stdout.trim().split(/\r?\n/)[0] || 'podman';
    const info = await this.runner.exec(
      this.binary,
      ['info', '--format', '{{.Version.Version}}'],
      { timeoutMs: 6000 }
    );
    return {
      kind: this.kind,
      binary: this.binary,
      version,
      available: true,
      daemonRunning: info.exitCode === 0,
      detail:
        info.exitCode === 0
          ? `Podman ${info.stdout.trim() || 'ready'}`
          : 'Podman machine is not running (try: podman machine start)',
    };
  }

  async ensureReady(): Promise<void> {
    const p = await this.probe();
    if (!p.available) {
      throw new Error('Podman CLI is not installed.');
    }
    if (!p.daemonRunning) {
      throw new Error(
        'Podman is not ready. On macOS/Windows run `podman machine start` (or open Podman Desktop).'
      );
    }
  }

  async hasImage(imageRef: string): Promise<boolean> {
    const res = await this.runner.exec(
      this.binary,
      ['image', 'exists', imageRef],
      { timeoutMs: 8000 }
    );
    return res.exitCode === 0;
  }

  async pullImage(
    imageRef: string,
    onOutput?: (line: string) => void
  ): Promise<void> {
    const res = await this.runner.exec(this.binary, ['pull', imageRef], {
      onStdoutLine: onOutput,
      onStderrLine: onOutput,
    });
    if (res.exitCode !== 0) {
      throw new Error(
        `podman pull ${imageRef} failed (exit ${res.exitCode}): ${res.stderr.trim() || res.stdout.trim()}`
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
    return parseDockerOrPodmanInspectJson(res.stdout, name);
  }

  buildRunArgs(opts: StartContainerOptions): string[] {
    const args: string[] = [
      'run',
      '-d',
      '--name',
      opts.containerName,
      '--shm-size=1g',
      '--security-opt',
      'seccomp=unconfined',
      '--label',
      'uoftasic.workbench=true',
    ];

    // On rootless Linux, keep-id preserves host file ownership on the bind mount.
    if (this.platform === 'linux') {
      args.push('--userns=keep-id');
    }

    // Use unprivileged container port 8080 so rootless Podman never requires net.ipv4.ip_unprivileged_port_start=0
    args.push(
      '-p',
      `127.0.0.1:${opts.hostNoVncPort}:${opts.containerNoVncPort}`,
      '-e',
      `NO_VNC_PORT=${opts.containerNoVncPort}`,
      '-e',
      `VNC_PW=${opts.vncPassword}`,
      '-e',
      `VNC_RESOLUTION=${opts.vncResolution}`,
      '-v',
      `${opts.workspacePath}:${CONTAINER_DESIGNS_DIR}`
    );

    if (opts.novncIndexHtmlPath && fs.existsSync(opts.novncIndexHtmlPath)) {
      args.push(
        '-v',
        `${opts.novncIndexHtmlPath}:/usr/share/novnc/index.html:ro`
      );
    }

    args.push(opts.imageRef);
    return args;
  }

  async startContainer(opts: StartContainerOptions): Promise<void> {
    await this.removeContainer(opts.containerName);
    const args = this.buildRunArgs(opts);
    const res = await this.runner.exec(this.binary, args, {
      onStdoutLine: opts.onOutput,
      onStderrLine: opts.onOutput,
      timeoutMs: 60000,
    });
    if (res.exitCode !== 0) {
      throw new Error(
        `podman run failed (exit ${res.exitCode}): ${res.stderr.trim() || res.stdout.trim()}`
      );
    }
  }

  async stopContainer(name: string): Promise<void> {
    await this.runner.exec(this.binary, ['stop', name], { timeoutMs: 30000 });
  }

  async removeContainer(name: string): Promise<void> {
    await this.runner.exec(this.binary, ['rm', '-f', name], { timeoutMs: 20000 });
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
