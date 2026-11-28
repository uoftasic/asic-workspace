import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildIsolatedContainerName,
  DEFAULT_IMAGE_TAG,
  detectWorkspaceKind,
  normalizeSettings,
  parseVolareLockContent,
  readVolareLock,
  resolveImageRef,
  resolveImageTag,
  sanitizeVncResolution,
} from '../../src/config';

const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uoftasic-cfg-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('config', () => {
  it('parses volare.lock comments, values, and quotes', () => {
    const sample = `
      # SKY130 PDK pin
      PDK=sky130A
      VOLARE_BUILD="026824c7969ce6f4fc9678e6ca04b0a06a596c4b"
      IMAGE_TAG=2026.11
    `;
    expect(parseVolareLockContent(sample)).toEqual({
      pdk: 'sky130A',
      volareBuild: '026824c7969ce6f4fc9678e6ca04b0a06a596c4b',
      imageTag: '2026.11',
    });
  });

  it('reads real uoftasic/workspace volare.lock when present', () => {
    const realWs = '/Users/vraj/Documents/uoftasic/edu/workspace';
    if (fs.existsSync(realWs)) {
      const lock = readVolareLock(realWs);
      expect(lock.pdk).toBe('sky130A');
      expect(lock.imageTag).toBe('2026.08');
      expect(detectWorkspaceKind(realWs)).toBe('uoftasic');
    }
  });

  it('distinguishes uoftasic workspace from generic ASIC folder and empty', () => {
    expect(detectWorkspaceKind(undefined)).toBe('none');

    const genericDir = makeTmpDir();
    fs.writeFileSync(path.join(genericDir, 'inverter.sch'), 'v {xschem}');
    expect(detectWorkspaceKind(genericDir)).toBe('generic');

    const uoftDir = makeTmpDir();
    fs.mkdirSync(path.join(uoftDir, 'common'), { recursive: true });
    fs.mkdirSync(path.join(uoftDir, 'pdk'), { recursive: true });
    fs.writeFileSync(path.join(uoftDir, 'common', '.designinit'), '');
    fs.writeFileSync(path.join(uoftDir, 'pdk', 'volare.lock'), 'IMAGE_TAG=2026.11\n');
    expect(detectWorkspaceKind(uoftDir)).toBe('uoftasic');
  });

  it('resolves image tag with precedence: user override > volare.lock > default', () => {
    expect(resolveImageTag({ imageTag: '2026.11' }, { imageTag: '2026.08' })).toBe('2026.11');
    expect(resolveImageTag({ imageTag: '' }, { imageTag: '2026.11' })).toBe('2026.11');
    expect(resolveImageTag({ imageTag: '' }, {})).toBe(DEFAULT_IMAGE_TAG);
  });

  it('qualifies Docker Hub image with docker.io/ for Apple container runtime', () => {
    expect(resolveImageRef('hpretl/iic-osic-tools', '2026.08', 'container')).toBe(
      'docker.io/hpretl/iic-osic-tools:2026.08'
    );
    expect(resolveImageRef('hpretl/iic-osic-tools', '2026.08', 'docker')).toBe(
      'hpretl/iic-osic-tools:2026.08'
    );
    expect(resolveImageRef('ghcr.io/uoftasic/custom-eda', '1.0', 'container')).toBe(
      'ghcr.io/uoftasic/custom-eda:1.0'
    );
    expect(
      resolveImageRef('hpretl/iic-osic-tools:2026.11', '2026.08', 'podman')
    ).toBe('hpretl/iic-osic-tools:2026.11');
  });

  it('builds deterministic OCI-safe isolated container names per workspace path', () => {
    const a1 = buildIsolatedContainerName('asic-edu-osic', '/tmp/proj-a');
    const a2 = buildIsolatedContainerName('asic-edu-osic', '/tmp/proj-a');
    const b1 = buildIsolatedContainerName('asic-edu-osic', '/tmp/proj-b');
    expect(a1).toBe(a2);
    expect(a1).not.toBe(b1);
    expect(a1).toMatch(/^asic-edu-osic-[0-9a-f]{8}$/);
  });

  it('sanitizes VNC resolutions and normalizes invalid settings safely', () => {
    expect(sanitizeVncResolution('1920x1080')).toBe('1920x1080');
    expect(sanitizeVncResolution('100x100')).toBe('1280x800');
    expect(sanitizeVncResolution('bogus')).toBe('1280x800');

    const norm = normalizeSettings({
      runtime: 'invalid' as never,
      resizeMode: 'weird' as never,
      hostPort: -5,
      appleCpus: 9999,
      vncResolution: 'bad',
    });
    expect(norm.runtime).toBe('auto');
    expect(norm.resizeMode).toBe('remote');
    expect(norm.hostPort).toBe(0);
    expect(norm.appleCpus).toBe(0);
    expect(norm.vncResolution).toBe('1280x800');
  });
});
