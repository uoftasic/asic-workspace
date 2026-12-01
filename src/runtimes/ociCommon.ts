import * as http from 'node:http';
import * as net from 'node:net';
import * as os from 'node:os';
import type { ContainerInspection, MountInfo, PublishedPort } from '../types';

export function emptyInspection(name: string): ContainerInspection {
  return {
    exists: false,
    running: false,
    id: name,
    state: 'missing',
    mounts: [],
    publishedPorts: [],
    env: {},
  };
}

export function parseEnvArray(items: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!Array.isArray(items)) {
    return out;
  }
  for (const item of items) {
    if (typeof item !== 'string') {
      continue;
    }
    const idx = item.indexOf('=');
    if (idx > 0) {
      out[item.slice(0, idx)] = item.slice(idx + 1);
    }
  }
  return out;
}

/**
 * Parse JSON output from `docker inspect <name>` or `podman inspect <name>`.
 */
export function parseDockerOrPodmanInspectJson(
  rawJson: string,
  fallbackName: string
): ContainerInspection {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return emptyInspection(fallbackName);
  }
  const entry = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!entry || typeof entry !== 'object') {
    return emptyInspection(fallbackName);
  }
  const obj = entry as Record<string, unknown>;
  const stateObj = (obj.State ?? {}) as Record<string, unknown>;
  const configObj = (obj.Config ?? {}) as Record<string, unknown>;
  const netObj = (obj.NetworkSettings ?? {}) as Record<string, unknown>;
  const hostObj = (obj.HostConfig ?? {}) as Record<string, unknown>;

  const statusStr = String(stateObj.Status ?? (stateObj.Running ? 'running' : 'stopped')).toLowerCase();
  const running = Boolean(stateObj.Running) || statusStr === 'running';

  const mounts: MountInfo[] = [];
  if (Array.isArray(obj.Mounts)) {
    for (const m of obj.Mounts) {
      if (m && typeof m === 'object') {
        const rec = m as Record<string, unknown>;
        const source = String(rec.Source ?? '');
        const destination = String(rec.Destination ?? '');
        if (source && destination) {
          mounts.push({ source, destination });
        }
      }
    }
  }

  const publishedPorts: PublishedPort[] = [];
  const portsMap =
    (netObj.Ports as Record<string, unknown> | undefined) ??
    (hostObj.PortBindings as Record<string, unknown> | undefined) ??
    {};
  if (portsMap && typeof portsMap === 'object') {
    for (const [containerSpec, bindings] of Object.entries(portsMap)) {
      const [cPortStr, protoRaw] = containerSpec.split('/');
      const containerPort = Number(cPortStr);
      if (!Number.isInteger(containerPort) || !Array.isArray(bindings)) {
        continue;
      }
      for (const b of bindings) {
        if (!b || typeof b !== 'object') {
          continue;
        }
        const rec = b as Record<string, unknown>;
        const hostPort = Number(rec.HostPort);
        if (!Number.isInteger(hostPort) || hostPort <= 0) {
          continue;
        }
        publishedPorts.push({
          hostAddress: String(rec.HostIp || '127.0.0.1'),
          hostPort,
          containerPort,
          proto: protoRaw || 'tcp',
        });
      }
    }
  }

  return {
    exists: true,
    running,
    id: String(obj.Name ?? obj.Id ?? fallbackName).replace(/^\//, ''),
    state: statusStr,
    image:
      typeof configObj.Image === 'string'
        ? configObj.Image
        : typeof obj.ImageName === 'string'
          ? obj.ImageName
          : undefined,
    mounts,
    publishedPorts,
    env: parseEnvArray(configObj.Env),
  };
}

/**
 * Parse JSON output from Apple `container inspect <name>` (Apple container CLI 1.x).
 */
export function parseAppleContainerInspectJson(
  rawJson: string,
  fallbackName: string
): ContainerInspection {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return emptyInspection(fallbackName);
  }
  const entry = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!entry || typeof entry !== 'object') {
    return emptyInspection(fallbackName);
  }
  const obj = entry as Record<string, unknown>;
  const cfg = (obj.configuration ?? {}) as Record<string, unknown>;
  const statusObj = (obj.status ?? {}) as Record<string, unknown>;
  const initProc = (cfg.initProcess ?? {}) as Record<string, unknown>;
  const imgObj = (cfg.image ?? {}) as Record<string, unknown>;

  const stateStr = String(statusObj.state ?? 'unknown').toLowerCase();
  const running = stateStr === 'running';

  const mounts: MountInfo[] = [];
  if (Array.isArray(cfg.mounts)) {
    for (const m of cfg.mounts) {
      if (m && typeof m === 'object') {
        const rec = m as Record<string, unknown>;
        const source = String(rec.source ?? '');
        const destination = String(rec.destination ?? '');
        if (source && destination) {
          mounts.push({ source, destination });
        }
      }
    }
  }

  const publishedPorts: PublishedPort[] = [];
  if (Array.isArray(cfg.publishedPorts)) {
    for (const p of cfg.publishedPorts) {
      if (!p || typeof p !== 'object') {
        continue;
      }
      const rec = p as Record<string, unknown>;
      const hostPort = Number(rec.hostPort);
      const containerPort = Number(rec.containerPort);
      if (Number.isInteger(hostPort) && Number.isInteger(containerPort)) {
        publishedPorts.push({
          hostAddress: String(rec.hostAddress || '127.0.0.1'),
          hostPort,
          containerPort,
          proto: String(rec.proto || 'tcp'),
        });
      }
    }
  }

  return {
    exists: true,
    running,
    id: String(obj.id ?? cfg.id ?? fallbackName),
    state: stateStr,
    image: typeof imgObj.reference === 'string' ? imgObj.reference : undefined,
    mounts,
    publishedPorts,
    env: parseEnvArray(initProc.environment),
  };
}

/**
 * Extract the published host noVNC port from a ContainerInspection.
 * Checks NO_VNC_PORT env var first, then standard container ports 8080 and 80.
 */
export function extractNoVncHostPort(
  inspection: ContainerInspection
): number | undefined {
  const envPort = Number(inspection.env.NO_VNC_PORT);
  const candidateContainerPorts: number[] = [];
  if (Number.isInteger(envPort) && envPort > 0) {
    candidateContainerPorts.push(envPort);
  }
  for (const p of [8080, 80, 6080]) {
    if (!candidateContainerPorts.includes(p)) {
      candidateContainerPorts.push(p);
    }
  }
  for (const cp of candidateContainerPorts) {
    const match = inspection.publishedPorts.find((p) => p.containerPort === cp);
    if (match) {
      return match.hostPort;
    }
  }
  return undefined;
}

/**
 * Compute VM memory and CPU sizing for Apple `container` matching `scripts/start_vnc_apple.sh`:
 * half of host RAM clamped to [4, 16] GiB; host CPUs - 2 clamped to >= 2.
 */
export function computeAppleVmSize(
  totalMemBytes: number = os.totalmem(),
  hostCpus: number = os.cpus().length,
  memoryOverride?: string,
  cpusOverride?: number
): { memory: string; cpus: number } {
  const hostMemGib = Math.floor(totalMemBytes / 1024 / 1024 / 1024);
  let memGib = Math.floor(hostMemGib / 2);
  if (memGib < 4) {
    memGib = 4;
  }
  if (memGib > 16) {
    memGib = 16;
  }
  const memory =
    memoryOverride && memoryOverride.trim() ? memoryOverride.trim() : `${memGib}g`;

  let cpus = hostCpus - 2;
  if (cpus < 2) {
    cpus = 2;
  }
  if (cpusOverride && Number.isInteger(cpusOverride) && cpusOverride > 0) {
    cpus = cpusOverride;
  }
  return { memory, cpus };
}

/**
 * Probe whether a loopback TCP port is currently free.
 */
export async function isPortAvailable(
  port: number,
  host: string = '127.0.0.1'
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => {
      srv.close(() => resolve(true));
    });
    srv.listen(port, host);
  });
}

/**
 * Find an available loopback TCP port.
 * If `preferredPort > 0`, tries it first, then sequential offsets, then OS-assigned ephemeral port.
 */
export async function findFreePort(
  preferredPort: number = 8080,
  host: string = '127.0.0.1'
): Promise<number> {
  if (preferredPort > 0) {
    for (let offset = 0; offset < 10; offset++) {
      const candidate = preferredPort + offset;
      if (candidate > 65535) {
        break;
      }
      if (await isPortAvailable(candidate, host)) {
        return candidate;
      }
    }
  }
  return new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', reject);
    srv.listen(0, host, () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Unable to allocate ephemeral port')));
        return;
      }
      const assigned = addr.port;
      srv.close(() => resolve(assigned));
    });
  });
}

/**
 * Verify that the container's noVNC HTTP server is answering (not just TCP-forwarded).
 */
export async function checkNoVncHttpReady(
  port: number,
  timeoutMs: number = 2000
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const req = http.get(
      {
        host: '127.0.0.1',
        port,
        path: '/vnc.html',
        timeout: timeoutMs,
      },
      (res) => {
        res.resume();
        resolve((res.statusCode ?? 500) >= 200 && (res.statusCode ?? 500) < 400);
      }
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

/**
 * Lightweight local TCP relay on a fixed loopback port forwarding to a dynamically updated target port.
 * Allows VS Code Webview `portMapping` to stay valid across container restarts even if host port changes.
 */
export class LocalPortProxy {
  private server: net.Server | undefined;
  private listenPort: number | undefined;
  private targetPort: number | undefined;
  private readonly sockets = new Set<net.Socket>();

  /**
   * Start listening on 127.0.0.1, on `preferredPort` if it is free and on a
   * port the OS picks otherwise (or when `preferredPort` is 0).
   */
  async ensureStarted(preferredPort = 0): Promise<number> {
    if (this.server && this.listenPort) {
      return this.listenPort;
    }
    if (preferredPort > 0) {
      try {
        return await this.listenOn(preferredPort);
      } catch {
        // taken: fall through to a port the OS picks
      }
    }
    return this.listenOn(0);
  }

  private listenOn(port: number): Promise<number> {
    return new Promise<number>((resolve, reject) => {
      const srv = net.createServer((clientSocket) => {
        const destPort = this.targetPort;
        if (!destPort) {
          clientSocket.destroy();
          return;
        }
        this.sockets.add(clientSocket);
        const upstream = net.createConnection({
          host: '127.0.0.1',
          port: destPort,
        });
        this.sockets.add(upstream);

        clientSocket.pipe(upstream);
        upstream.pipe(clientSocket);

        const cleanup = (): void => {
          this.sockets.delete(clientSocket);
          this.sockets.delete(upstream);
          if (!clientSocket.destroyed) {
            clientSocket.destroy();
          }
          if (!upstream.destroyed) {
            upstream.destroy();
          }
        };
        clientSocket.on('error', cleanup);
        clientSocket.on('close', cleanup);
        upstream.on('error', cleanup);
        upstream.on('close', cleanup);
      });
      srv.on('error', reject);
      srv.listen(port, '127.0.0.1', () => {
        const addr = srv.address();
        if (!addr || typeof addr === 'string') {
          srv.close(() => reject(new Error('Failed to bind local WebSocket proxy')));
          return;
        }
        this.server = srv;
        this.listenPort = addr.port;
        resolve(addr.port);
      });
    });
  }

  setTargetPort(port: number | undefined): void {
    if (this.targetPort !== port) {
      this.targetPort = port;
      // Close stale upstream sockets so the Webview cleanly reconnects to the new target
      for (const s of this.sockets) {
        try {
          s.destroy();
        } catch {
          // ignore
        }
      }
      this.sockets.clear();
    }
  }

  getListenPort(): number | undefined {
    return this.listenPort;
  }

  getTargetPort(): number | undefined {
    return this.targetPort;
  }

  dispose(): void {
    this.targetPort = undefined;
    for (const s of this.sockets) {
      try {
        s.destroy();
      } catch {
        // ignore
      }
    }
    this.sockets.clear();
    if (this.server) {
      this.server.close();
      this.server = undefined;
      this.listenPort = undefined;
    }
  }
}
