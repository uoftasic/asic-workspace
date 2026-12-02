import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type {
  DesktopResizeMode,
  RuntimeKind,
  RuntimePreference,
  VolareLockInfo,
  WorkbenchSettings,
  WorkspaceKind,
} from './types';

export const DEFAULT_IMAGE = 'hpretl/iic-osic-tools';
export const DEFAULT_IMAGE_TAG = '2026.08';
export const DEFAULT_CONTAINER_NAME = 'asic-edu-osic';
export const DEFAULT_PDK = 'sky130A';
export const DEFAULT_COURSE_MANUAL_URL = 'https://edu.uoftasic.com/';
export const CONTAINER_DESIGNS_DIR = '/foss/designs';
export const CONTAINER_NOVNC_PORT = 8080;
/**
 * Port of the EDA Desktop tab's proxy inside a Dev Container. A fixed port
 * makes VS Code forward the same port each time the window opens, instead of
 * adding one more forwarded port per session to the Ports view. The
 * workspace's devcontainer.json labels it.
 */
export const IN_CONTAINER_PROXY_PORT = 6081;

export const DEFAULT_SETTINGS: WorkbenchSettings = {
  runtime: 'auto',
  image: DEFAULT_IMAGE,
  imageTag: '',
  containerName: DEFAULT_CONTAINER_NAME,
  defaultPdk: DEFAULT_PDK,
  vncPassword: 'abc123',
  hostPort: 0,
  vncResolution: '1280x800',
  resizeMode: 'remote',
  clipboardAutoSync: true,
  macCmdToCtrl: true,
  appleMemory: '',
  appleCpus: 0,
  preferHostSurfer: true,
  autoStart: false,
  checkLineEndings: true,
  useDevContainer: true,
  courseName: '',
  courseManualUrl: DEFAULT_COURSE_MANUAL_URL,
  allowedPdks: [],
};

/**
 * Parse workspace/pdk/volare.lock key=value pins.
 */
export function parseVolareLockContent(content: string): VolareLockInfo {
  const result: VolareLockInfo = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }
    const eq = line.indexOf('=');
    if (eq <= 0) {
      continue;
    }
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (key === 'PDK' && val) {
      result.pdk = val;
    } else if (key === 'VOLARE_BUILD' && val) {
      result.volareBuild = val;
    } else if (key === 'IMAGE_TAG' && val) {
      result.imageTag = val;
    }
  }
  return result;
}

export function readVolareLock(workspacePath: string | undefined): VolareLockInfo {
  if (!workspacePath) {
    return {};
  }
  const lockPath = path.join(workspacePath, 'pdk', 'volare.lock');
  try {
    if (!fs.existsSync(lockPath)) {
      return {};
    }
    return parseVolareLockContent(fs.readFileSync(lockPath, 'utf8'));
  } catch {
    return {};
  }
}

/**
 * Distinguish a UofT ASIC workspace clone from any generic ASIC design folder.
 */
export function detectWorkspaceKind(workspacePath: string | undefined): WorkspaceKind {
  if (!workspacePath) {
    return 'none';
  }
  const markers = [
    path.join(workspacePath, 'common', '.designinit'),
    path.join(workspacePath, 'scripts', 'smoke_test.sh'),
    path.join(workspacePath, 'pdk', 'volare.lock'),
  ];
  const matched = markers.filter((p) => fs.existsSync(p)).length;
  return matched >= 2 ? 'uoftasic' : 'generic';
}

/**
 * Resolve the OCI image tag from user setting > pdk/volare.lock > fallback.
 */
export function resolveImageTag(
  settings: Pick<WorkbenchSettings, 'imageTag'>,
  volareLock: VolareLockInfo
): string {
  const override = settings.imageTag.trim();
  if (override) {
    return override;
  }
  if (volareLock.imageTag) {
    return volareLock.imageTag;
  }
  return DEFAULT_IMAGE_TAG;
}

/**
 * Build a fully-qualified image reference suitable for the selected OCI runtime.
 * Apple's `container` CLI expects explicit registry prefix (`docker.io/`) for Docker Hub images.
 */
export function resolveImageRef(
  imageRepo: string,
  tag: string,
  runtime?: RuntimeKind
): string {
  const repo = imageRepo.trim() || DEFAULT_IMAGE;
  // If user already included a tag or digest in `image`, preserve it unless explicit tag differs.
  const hasExplicitTag = /:[^/]+$/.test(repo) || repo.includes('@sha256:');
  const withTag = hasExplicitTag ? repo : `${repo}:${tag || DEFAULT_IMAGE_TAG}`;

  if (runtime === 'container') {
    const firstSegment = withTag.split('/')[0];
    const hasRegistry =
      firstSegment.includes('.') ||
      firstSegment.includes(':') ||
      firstSegment === 'localhost';
    if (!hasRegistry) {
      return `docker.io/${withTag}`;
    }
  }
  return withTag;
}

/**
 * Generate a deterministic, OCI-safe isolated container name for a specific workspace path
 * when the user runs multiple VS Code windows or projects concurrently.
 */
export function buildIsolatedContainerName(
  baseName: string,
  workspacePath: string
): string {
  const cleanBase = (baseName || DEFAULT_CONTAINER_NAME)
    .toLowerCase()
    .replace(/[^a-z0-9_.-]/g, '-')
    .replace(/^-+/, '') || DEFAULT_CONTAINER_NAME;
  const hash = crypto
    .createHash('sha256')
    .update(path.resolve(workspacePath))
    .digest('hex')
    .slice(0, 8);
  return `${cleanBase}-${hash}`;
}

/**
 * Validate a WxH VNC resolution string; falls back to 1280x800 if invalid.
 */
export function sanitizeVncResolution(raw: string): string {
  const trimmed = (raw || '').trim();
  if (/^\d{3,4}x\d{3,4}$/.test(trimmed)) {
    const [w, h] = trimmed.split('x').map(Number);
    if (w >= 640 && w <= 7680 && h >= 480 && h <= 4320) {
      return `${w}x${h}`;
    }
  }
  return '1280x800';
}

/**
 * The course manual's URL: an http or https URL, or the UofT ASIC manuals.
 */
export function sanitizeCourseManualUrl(raw: unknown): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  try {
    const url = new URL(trimmed);
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      return trimmed;
    }
  } catch {
    // not a URL
  }
  return DEFAULT_COURSE_MANUAL_URL;
}

/**
 * A course's PDK list: PDK names (folder names under /foss/pdks), in the
 * course's order, without blanks or repeats. Anything but an array is no list.
 */
export function sanitizePdkList(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const pdks: string[] = [];
  for (const item of raw) {
    const id = typeof item === 'string' ? item.trim() : '';
    if (/^[A-Za-z0-9._-]+$/.test(id) && !pdks.includes(id)) {
      pdks.push(id);
    }
  }
  return pdks;
}

/**
 * Normalize VS Code raw configuration values into typed WorkbenchSettings.
 */
export function normalizeSettings(raw: Partial<Record<keyof WorkbenchSettings, unknown>>): WorkbenchSettings {
  const runtimeRaw = String(raw.runtime ?? DEFAULT_SETTINGS.runtime);
  const runtime: RuntimePreference =
    runtimeRaw === 'container' || runtimeRaw === 'docker' || runtimeRaw === 'podman'
      ? runtimeRaw
      : 'auto';

  const resizeRaw = String(raw.resizeMode ?? DEFAULT_SETTINGS.resizeMode);
  const resizeMode: DesktopResizeMode =
    resizeRaw === 'remote' || resizeRaw === 'scale' || resizeRaw === 'none'
      ? resizeRaw
      : 'remote';

  const hostPortNum = Number(raw.hostPort ?? DEFAULT_SETTINGS.hostPort);
  const hostPort =
    Number.isInteger(hostPortNum) && hostPortNum >= 0 && hostPortNum <= 65535
      ? hostPortNum
      : 0;

  const appleCpusNum = Number(raw.appleCpus ?? DEFAULT_SETTINGS.appleCpus);
  const appleCpus =
    Number.isInteger(appleCpusNum) && appleCpusNum >= 0 && appleCpusNum <= 256
      ? appleCpusNum
      : 0;

  return {
    runtime,
    image: String(raw.image ?? DEFAULT_SETTINGS.image).trim() || DEFAULT_IMAGE,
    imageTag: String(raw.imageTag ?? DEFAULT_SETTINGS.imageTag).trim(),
    containerName:
      String(raw.containerName ?? DEFAULT_SETTINGS.containerName).trim() ||
      DEFAULT_CONTAINER_NAME,
    defaultPdk:
      String(raw.defaultPdk ?? DEFAULT_SETTINGS.defaultPdk).trim() || DEFAULT_PDK,
    vncPassword: String(raw.vncPassword ?? DEFAULT_SETTINGS.vncPassword) || 'abc123',
    hostPort,
    vncResolution: sanitizeVncResolution(
      String(raw.vncResolution ?? DEFAULT_SETTINGS.vncResolution)
    ),
    resizeMode,
    clipboardAutoSync:
      typeof raw.clipboardAutoSync === 'boolean'
        ? raw.clipboardAutoSync
        : DEFAULT_SETTINGS.clipboardAutoSync,
    macCmdToCtrl:
      typeof raw.macCmdToCtrl === 'boolean'
        ? raw.macCmdToCtrl
        : DEFAULT_SETTINGS.macCmdToCtrl,
    appleMemory: String(raw.appleMemory ?? DEFAULT_SETTINGS.appleMemory).trim(),
    appleCpus,
    preferHostSurfer:
      typeof raw.preferHostSurfer === 'boolean'
        ? raw.preferHostSurfer
        : DEFAULT_SETTINGS.preferHostSurfer,
    autoStart:
      typeof raw.autoStart === 'boolean' ? raw.autoStart : DEFAULT_SETTINGS.autoStart,
    checkLineEndings:
      typeof raw.checkLineEndings === 'boolean'
        ? raw.checkLineEndings
        : DEFAULT_SETTINGS.checkLineEndings,
    useDevContainer:
      typeof raw.useDevContainer === 'boolean'
        ? raw.useDevContainer
        : DEFAULT_SETTINGS.useDevContainer,
    courseName: typeof raw.courseName === 'string' ? raw.courseName.trim() : '',
    courseManualUrl: sanitizeCourseManualUrl(raw.courseManualUrl),
    allowedPdks: sanitizePdkList(raw.allowedPdks),
  };
}
