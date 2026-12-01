import * as net from 'node:net';
import { describe, expect, it } from 'vitest';
import { AppleContainerRuntime } from '../../src/runtimes/appleContainerRuntime';
import { DockerRuntime } from '../../src/runtimes/dockerRuntime';
import type { CommandRunner, ExecResult } from '../../src/runtimes/execUtil';
import { selectBestRuntime } from '../../src/runtimes/index';
import {
  computeAppleVmSize,
  extractNoVncHostPort,
  findFreePort,
  LocalPortProxy,
  parseAppleContainerInspectJson,
  parseDockerOrPodmanInspectJson,
} from '../../src/runtimes/ociCommon';
import { PodmanRuntime } from '../../src/runtimes/podmanRuntime';
import type { RuntimeInfo, StartContainerOptions } from '../../src/types';

class MockRunner implements CommandRunner {
  calls: Array<{ cmd: string; args: string[] }> = [];
  constructor(
    private readonly handler: (cmd: string, args: string[]) => ExecResult
  ) {}

  async exec(cmd: string, args: string[]): Promise<ExecResult> {
    this.calls.push({ cmd, args });
    return this.handler(cmd, args);
  }
}

const SAMPLE_START_OPTS: StartContainerOptions = {
  containerName: 'asic-edu-osic',
  imageRef: 'hpretl/iic-osic-tools:2026.08',
  workspacePath: '/Users/alice/workspace',
  hostNoVncPort: 8080,
  containerNoVncPort: 8080,
  vncPassword: 'secret',
  vncResolution: '1280x800',
};

describe('OCI runtimes (Docker, Podman, Apple container)', () => {
  it('builds correct Docker run args on Linux/macOS and omits --user on Windows', () => {
    const runner = new MockRunner(() => ({ exitCode: 0, stdout: '', stderr: '' }));
    const posixDocker = new DockerRuntime(runner, 'linux', { uid: 1000, gid: 1000 });
    const args = posixDocker.buildRunArgs(SAMPLE_START_OPTS);
    expect(args).toContain('--user');
    expect(args).toContain('1000:1000');
    expect(args).toContain('--shm-size=1g');
    expect(args).toContain('seccomp=unconfined');
    expect(args).toContain('127.0.0.1:8080:8080');
    expect(args).toContain('NO_VNC_PORT=8080');
    expect(args).toContain('/Users/alice/workspace:/foss/designs');

    const winDocker = new DockerRuntime(runner, 'win32');
    const winArgs = winDocker.buildRunArgs({
      ...SAMPLE_START_OPTS,
      workspacePath: 'C:\\Users\\Alice\\workspace',
    });
    expect(winArgs).not.toContain('--user');
    expect(winArgs).toContain('C:\\Users\\Alice\\workspace:/foss/designs');
  });

  it('builds rootless-friendly Podman run args with --userns=keep-id on Linux', () => {
    const runner = new MockRunner(() => ({ exitCode: 0, stdout: '', stderr: '' }));
    const linuxPodman = new PodmanRuntime(runner, 'linux');
    const args = linuxPodman.buildRunArgs(SAMPLE_START_OPTS);
    expect(args).toContain('--userns=keep-id');
    expect(args).toContain('NO_VNC_PORT=8080');
    expect(args).toContain('127.0.0.1:8080:8080');

    const macPodman = new PodmanRuntime(runner, 'darwin');
    expect(macPodman.buildRunArgs(SAMPLE_START_OPTS)).not.toContain('--userns=keep-id');
  });

  it('builds Apple container run args with auto-sized VM memory/CPUs and handles system auto-start', async () => {
    let statusCalls = 0;
    const runner = new MockRunner((_cmd, args) => {
      if (args[0] === '--version') {
        return { exitCode: 0, stdout: 'container CLI version 1.7.1\n', stderr: '' };
      }
      if (args[0] === 'system' && args[1] === 'status') {
        statusCalls++;
        return {
          exitCode: statusCalls === 1 ? 1 : 0,
          stdout: statusCalls === 1 ? 'status stopped' : 'status running',
          stderr: '',
        };
      }
      if (args[0] === 'system' && args[1] === 'start') {
        return { exitCode: 0, stdout: 'started', stderr: '' };
      }
      if (args[0] === 'image' && args[1] === 'list') {
        return {
          exitCode: 0,
          stdout:
            'NAME                   TAG      DIGEST\nhpretl/iic-osic-tools  2026.08  3c371645b19c\n',
          stderr: '',
        };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    });

    const rt = new AppleContainerRuntime(
      runner,
      'darwin',
      'arm64',
      { uid: 501, gid: 20 },
      { totalMemBytes: 24 * 1024 ** 3, cpuCount: 12 }
    );

    await rt.ensureReady();
    expect(
      runner.calls.some(
        (c) =>
          c.cmd === 'container' &&
          c.args.includes('start') &&
          c.args.includes('--enable-kernel-install')
      )
    ).toBe(true);

    expect(await rt.hasImage('docker.io/hpretl/iic-osic-tools:2026.08')).toBe(true);
    expect(await rt.hasImage('docker.io/hpretl/iic-osic-tools:2026.11')).toBe(false);

    const runArgs = rt.buildRunArgs({
      ...SAMPLE_START_OPTS,
      imageRef: 'docker.io/hpretl/iic-osic-tools:2026.08',
    });
    expect(runArgs).toContain('--cpus');
    expect(runArgs).toContain('10');
    expect(runArgs).toContain('--memory');
    expect(runArgs).toContain('12g');
    expect(runArgs).toContain('--user');
    expect(runArgs).toContain('501:20');

    await rt.execDetached('asic-edu-osic', 'export PDK=sky130A\nexec xschem');
    expect(runner.calls.at(-1)?.args).toEqual([
      'exec',
      '-d',
      'asic-edu-osic',
      'bash',
      '-lc',
      'export PDK=sky130A\nexec xschem',
    ]);

    await rt.removeContainer('asic-edu-osic');
    expect(runner.calls.at(-1)?.args).toEqual(['delete', '--force', 'asic-edu-osic']);
  });

  it('clamps Apple VM sizing properly across small and large Macs', () => {
    expect(computeAppleVmSize(8 * 1024 ** 3, 4)).toEqual({ memory: '4g', cpus: 2 });
    expect(computeAppleVmSize(64 * 1024 ** 3, 16)).toEqual({ memory: '16g', cpus: 14 });
    expect(computeAppleVmSize(16 * 1024 ** 3, 8, '10g', 4)).toEqual({
      memory: '10g',
      cpus: 4,
    });
  });

  it('parses real Apple container inspect JSON and Docker/Podman inspect JSON', () => {
    const appleJson = JSON.stringify([
      {
        id: 'asic-edu-osic',
        configuration: {
          image: { reference: 'docker.io/hpretl/iic-osic-tools:2026.08' },
          initProcess: {
            environment: ['VNC_PW=abc123', 'NO_VNC_PORT=8080'],
          },
          mounts: [
            {
              source: '/Users/student/uoftasic/workspace',
              destination: '/foss/designs',
            },
          ],
          publishedPorts: [
            {
              hostAddress: '127.0.0.1',
              hostPort: 8080,
              containerPort: 8080,
              proto: 'tcp',
            },
          ],
        },
        status: { state: 'running' },
      },
    ]);
    const appleInsp = parseAppleContainerInspectJson(appleJson, 'asic-edu-osic');
    expect(appleInsp.running).toBe(true);
    expect(appleInsp.mounts[0].source).toBe('/Users/student/uoftasic/workspace');
    expect(extractNoVncHostPort(appleInsp)).toBe(8080);
    expect(appleInsp.env.VNC_PW).toBe('abc123');

    const dockerJson = JSON.stringify([
      {
        Name: '/asic-edu-osic',
        State: { Status: 'running', Running: true },
        Config: {
          Image: 'hpretl/iic-osic-tools:2026.08',
          Env: ['VNC_PW=mysecret'],
        },
        Mounts: [{ Source: '/home/dev/workspace', Destination: '/foss/designs' }],
        NetworkSettings: {
          Ports: {
            '80/tcp': [{ HostIp: '0.0.0.0', HostPort: '8088' }],
          },
        },
      },
    ]);
    const dockerInsp = parseDockerOrPodmanInspectJson(dockerJson, 'asic-edu-osic');
    expect(dockerInsp.running).toBe(true);
    expect(dockerInsp.id).toBe('asic-edu-osic');
    expect(extractNoVncHostPort(dockerInsp)).toBe(8088);
    expect(dockerInsp.env.VNC_PW).toBe('mysecret');
  });

  it('selects best runtime honoring preference and running daemon priority', () => {
    const probed: RuntimeInfo[] = [
      { kind: 'container', binary: 'container', version: '1.7', available: true, daemonRunning: false },
      { kind: 'docker', binary: 'docker', version: '27', available: false, daemonRunning: false },
      { kind: 'podman', binary: 'podman', version: '5.2', available: true, daemonRunning: true },
    ];
    // Prefers running podman over stopped container in auto mode
    expect(selectBestRuntime('auto', probed, 'darwin', 'arm64')?.kind).toBe('podman');
    // Explicit override works
    expect(selectBestRuntime('container', probed, 'darwin', 'arm64')?.kind).toBe('container');

    // When both running on Apple silicon, prefers Apple container
    const bothRunning: RuntimeInfo[] = [
      { kind: 'container', binary: 'container', version: '1.7', available: true, daemonRunning: true },
      { kind: 'docker', binary: 'docker', version: '27', available: true, daemonRunning: true },
      { kind: 'podman', binary: 'podman', version: '5.2', available: true, daemonRunning: true },
    ];
    expect(selectBestRuntime('auto', bothRunning, 'darwin', 'arm64')?.kind).toBe('container');
    expect(selectBestRuntime('auto', bothRunning, 'linux', 'x64')?.kind).toBe('docker');
  });

  it('skips occupied host ports cleanly with findFreePort', async () => {
    const blocker = net.createServer();
    await new Promise<void>((res) => blocker.listen(0, '127.0.0.1', () => res()));
    const occupiedPort = (blocker.address() as net.AddressInfo).port;
    try {
      const picked = await findFreePort(occupiedPort);
      expect(picked).not.toBe(occupiedPort);
      expect(picked).toBeGreaterThan(0);
    } finally {
      await new Promise<void>((res) => blocker.close(() => res()));
    }
  });

  it('forwards TCP traffic and seamlessly switches targets on container restart via LocalPortProxy', async () => {
    const echoServer = (tag: string) =>
      new Promise<{ srv: net.Server; port: number }>((resolve) => {
        const srv = net.createServer((sock) => {
          sock.on('data', (d) => sock.write(`${tag}:${d.toString()}`));
        });
        srv.listen(0, '127.0.0.1', () => {
          resolve({ srv, port: (srv.address() as net.AddressInfo).port });
        });
      });

    const roundTrip = (port: number, payload: string) =>
      new Promise<string>((resolve, reject) => {
        const c = net.createConnection({ host: '127.0.0.1', port }, () => {
          c.write(payload);
        });
        c.once('data', (d) => {
          c.end();
          resolve(d.toString());
        });
        c.once('error', reject);
      });

    const s1 = await echoServer('S1');
    const s2 = await echoServer('S2');
    const proxy = new LocalPortProxy();

    try {
      const proxyPort = await proxy.ensureStarted();
      proxy.setTargetPort(s1.port);
      expect(await roundTrip(proxyPort, 'ping')).toBe('S1:ping');

      // Simulate container restarting on a different port
      proxy.setTargetPort(s2.port);
      expect(await roundTrip(proxyPort, 'pong')).toBe('S2:pong');
    } finally {
      proxy.dispose();
      s1.srv.close();
      s2.srv.close();
    }
  });

  it('starts LocalPortProxy on the preferred port when it is free, and on another when it is taken', async () => {
    const free = await findFreePort(0);
    const a = new LocalPortProxy();
    const b = new LocalPortProxy();
    try {
      expect(await a.ensureStarted(free)).toBe(free);
      const other = await b.ensureStarted(free);
      expect(other).toBeGreaterThan(0);
      expect(other).not.toBe(free);
    } finally {
      a.dispose();
      b.dispose();
    }
  });
});
