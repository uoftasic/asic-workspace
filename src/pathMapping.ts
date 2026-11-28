import * as fs from 'node:fs';
import * as path from 'node:path';
import { CONTAINER_DESIGNS_DIR } from './config';

/**
 * Normalize a host path for reliable comparison across macOS/Linux/Windows.
 * Resolves symlinks if the path exists on disk.
 */
export function normalizeHostPath(
  p: string,
  platform: NodeJS.Platform = process.platform
): string {
  if (!p) {
    return '';
  }
  const pathMod = platform === 'win32' ? path.win32 : path.posix;
  let resolved = p;
  if (platform === process.platform) {
    try {
      resolved = fs.realpathSync(p);
    } catch {
      resolved = pathMod.resolve(p);
    }
  } else {
    resolved = pathMod.normalize(p);
  }
  // Strip trailing slash except root
  const trimmed =
    resolved.length > 1 ? resolved.replace(/[\\/]+$/, '') : resolved;
  return platform === 'win32' || platform === 'darwin'
    ? trimmed.toLowerCase()
    : trimmed;
}

/**
 * Compare two host paths for mount equality (accounting for symlinks and OS case rules).
 */
export function hostPathsEqual(
  a: string | undefined,
  b: string | undefined,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (!a || !b) {
    return false;
  }
  return normalizeHostPath(a, platform) === normalizeHostPath(b, platform);
}

/**
 * Convert a host file/directory path inside `workspaceRoot` into its container path under `/foss/designs`.
 * Returns `undefined` if `hostPath` is outside `workspaceRoot`.
 */
export function hostToContainerPath(
  hostPath: string,
  workspaceRoot: string,
  containerRoot: string = CONTAINER_DESIGNS_DIR,
  platform: NodeJS.Platform = process.platform
): string | undefined {
  const pathMod = platform === 'win32' ? path.win32 : path.posix;

  let normRoot = pathMod.normalize(workspaceRoot);
  let normHost = pathMod.normalize(hostPath);

  if (platform === process.platform) {
    try {
      normRoot = fs.realpathSync(workspaceRoot);
    } catch {
      normRoot = pathMod.resolve(workspaceRoot);
    }
    try {
      normHost = fs.realpathSync(hostPath);
    } catch {
      normHost = pathMod.resolve(hostPath);
    }
  }

  const rel = pathMod.relative(normRoot, normHost);
  if (rel === '') {
    return containerRoot;
  }
  if (rel.startsWith('..') || pathMod.isAbsolute(rel)) {
    return undefined;
  }
  const posixRel = rel.split(/[\\/]+/).filter(Boolean).join('/');
  return `${containerRoot.replace(/\/+$/, '')}/${posixRel}`;
}

/**
 * Convert a container path under `/foss/designs` back to a host file path inside `workspaceRoot`.
 * Returns `undefined` if `containerPath` is outside `containerRoot`.
 */
export function containerToHostPath(
  containerPath: string,
  workspaceRoot: string,
  containerRoot: string = CONTAINER_DESIGNS_DIR,
  platform: NodeJS.Platform = process.platform
): string | undefined {
  const normContainer = path.posix.normalize(containerPath);
  const normRoot = path.posix.normalize(containerRoot).replace(/\/+$/, '');

  if (normContainer === normRoot) {
    return workspaceRoot;
  }
  if (!normContainer.startsWith(`${normRoot}/`)) {
    return undefined;
  }
  const rel = normContainer.slice(normRoot.length + 1);
  if (rel.split('/').some((seg) => seg === '..')) {
    return undefined;
  }
  const pathMod = platform === 'win32' ? path.win32 : path.posix;
  return pathMod.join(workspaceRoot, ...rel.split('/').filter(Boolean));
}

/**
 * Single-quote a string safely for POSIX sh/bash execution.
 */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Extract container file references like `/foss/designs/modules/ad101/foo.py:42:7` from terminal output lines.
 */
export interface ContainerPathMatch {
  startIndex: number;
  length: number;
  containerPath: string;
  line?: number;
  column?: number;
}

const CONTAINER_PATH_REGEX =
  /(\/foss\/designs(?:\/[A-Za-z0-9._@+\-~]+)+)(?::(\d+)(?::(\d+))?)?/g;

export function findContainerPathsInLine(lineText: string): ContainerPathMatch[] {
  const matches: ContainerPathMatch[] = [];
  CONTAINER_PATH_REGEX.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CONTAINER_PATH_REGEX.exec(lineText)) !== null) {
    // Strip trailing punctuation like '.' or ',' or ')'
    let raw = m[1];
    while (raw.length > '/foss/designs'.length && /[.,;)]$/.test(raw)) {
      raw = raw.slice(0, -1);
    }
    const line = m[2] ? Number(m[2]) : undefined;
    const column = m[3] ? Number(m[3]) : undefined;
    const fullLen =
      raw.length +
      (m[2] ? 1 + m[2].length : 0) +
      (m[3] ? 1 + m[3].length : 0);
    matches.push({
      startIndex: m.index,
      length: fullLen,
      containerPath: raw,
      line,
      column,
    });
  }
  return matches;
}
