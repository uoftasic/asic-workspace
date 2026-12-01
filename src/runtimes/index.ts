import type {
  ContainerInspection,
  RuntimeInfo,
  RuntimeKind,
  RuntimePreference,
  StartContainerOptions,
} from '../types';
import { AppleContainerRuntime } from './appleContainerRuntime';
import { DockerRuntime } from './dockerRuntime';
import {
  type CommandRunner,
  type ExecOptions,
  type ExecResult,
  NodeCommandRunner,
} from './execUtil';
import { PodmanRuntime } from './podmanRuntime';

export interface OciRuntime {
  readonly kind: RuntimeKind;
  readonly binary: string;

  probe(): Promise<RuntimeInfo>;
  ensureReady(onOutput?: (line: string) => void): Promise<void>;
  hasImage(imageRef: string): Promise<boolean>;
  pullImage(imageRef: string, onOutput?: (line: string) => void): Promise<void>;
  inspectContainer(name: string): Promise<ContainerInspection>;
  buildRunArgs(opts: StartContainerOptions): string[];
  startContainer(opts: StartContainerOptions): Promise<void>;
  stopContainer(name: string): Promise<void>;
  removeContainer(name: string): Promise<void>;
  exec(
    name: string,
    command: string[],
    options?: ExecOptions & { user?: string }
  ): Promise<ExecResult>;
  execDetached(name: string, bashCommand: string): Promise<ExecResult>;
  /**
   * Command line for an interactive terminal that runs `bashCommand` with
   * `bash -c` in the container. Not `bash -lc`: the ASIC Shell script loads
   * the login environment itself, without the banner it prints
   * (shellScript.ts).
   */
  buildInteractiveShellArgs(
    name: string,
    bashCommand: string
  ): { binary: string; args: string[] };
}

export function createAllRuntimes(
  runner: CommandRunner = new NodeCommandRunner(),
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): Record<RuntimeKind, OciRuntime> {
  return {
    container: new AppleContainerRuntime(runner, platform, arch),
    docker: new DockerRuntime(runner, platform),
    podman: new PodmanRuntime(runner, platform),
  };
}

/**
 * Probe all supported OCI runtimes in parallel.
 */
export async function probeAllRuntimes(
  runtimes: Record<RuntimeKind, OciRuntime>
): Promise<RuntimeInfo[]> {
  return Promise.all([
    runtimes.container.probe(),
    runtimes.docker.probe(),
    runtimes.podman.probe(),
  ]);
}

/**
 * Select the best OCI runtime according to preference and host availability.
 * In `auto` mode: prefers a runtime whose daemon/service is already running,
 * otherwise falls back to the first installed CLI (with Apple `container`
 * prioritized on Apple silicon macOS, Docker first on Linux/Windows/Intel Mac).
 */
export function selectBestRuntime(
  preference: RuntimePreference,
  probed: RuntimeInfo[],
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): RuntimeInfo | undefined {
  if (preference !== 'auto') {
    return probed.find((r) => r.kind === preference);
  }

  const order: RuntimeKind[] =
    platform === 'darwin' && arch === 'arm64'
      ? ['container', 'docker', 'podman']
      : ['docker', 'podman', 'container'];

  const byOrder = order
    .map((k) => probed.find((r) => r.kind === k))
    .filter((r): r is RuntimeInfo => Boolean(r));

  // Prefer an already-running daemon first
  const running = byOrder.find((r) => r.available && r.daemonRunning);
  if (running) {
    return running;
  }
  // Otherwise first available CLI (e.g. Apple container can auto-start its service!)
  return byOrder.find((r) => r.available);
}
