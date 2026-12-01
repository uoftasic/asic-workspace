import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  canInstallDevContainers,
  chooseStartRoute,
  findDevContainerConfig,
  type StartRouteInput,
} from '../../src/devContainer';

// A student's laptop with VS Code, Dev Containers and a uoftasic/workspace clone.
const LAPTOP: StartRouteInput = {
  inContainer: false,
  remoteName: undefined,
  hasDevContainerConfig: true,
  useDevContainer: true,
  containerRunning: false,
  devContainersInstalled: true,
  devContainersInstallable: true,
};

describe('chooseStartRoute', () => {
  it('reopens a folder with a Dev Container in it when Dev Containers is installed', () => {
    expect(chooseStartRoute(LAPTOP)).toBe('reopen-in-container');
  });

  it('offers to install Dev Containers in VS Code when it is missing', () => {
    expect(chooseStartRoute({ ...LAPTOP, devContainersInstalled: false })).toBe(
      'install-dev-containers'
    );
  });

  it('starts the container with docker run where Dev Containers cannot be installed (VSCodium)', () => {
    expect(
      chooseStartRoute({
        ...LAPTOP,
        devContainersInstalled: false,
        devContainersInstallable: false,
      })
    ).toBe('standalone');
  });

  it('starts the container with docker run when the setting is off or the folder has no Dev Container', () => {
    expect(chooseStartRoute({ ...LAPTOP, useDevContainer: false })).toBe('standalone');
    expect(chooseStartRoute({ ...LAPTOP, hasDevContainerConfig: false })).toBe('standalone');
  });

  it('uses a container that start_vnc.sh already started', () => {
    expect(chooseStartRoute({ ...LAPTOP, containerRunning: true })).toBe('standalone');
  });

  it('has nothing to start inside the Dev Container', () => {
    expect(
      chooseStartRoute({ ...LAPTOP, inContainer: true, remoteName: 'dev-container' })
    ).toBe('in-container');
  });

  it('keeps docker run in SSH and WSL windows', () => {
    expect(chooseStartRoute({ ...LAPTOP, remoteName: 'ssh-remote' })).toBe('standalone');
    expect(chooseStartRoute({ ...LAPTOP, remoteName: 'wsl' })).toBe('standalone');
  });
});

describe('findDevContainerConfig', () => {
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length > 0) {
      fs.rmSync(dirs.pop()!, { recursive: true, force: true });
    }
  });
  const tmp = (): string => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'uoftasic-dc-'));
    dirs.push(d);
    return d;
  };

  it('finds .devcontainer/devcontainer.json and .devcontainer.json', () => {
    const a = tmp();
    fs.mkdirSync(path.join(a, '.devcontainer'));
    fs.writeFileSync(path.join(a, '.devcontainer', 'devcontainer.json'), '{}');
    expect(findDevContainerConfig(a)).toBe(path.join(a, '.devcontainer', 'devcontainer.json'));

    const b = tmp();
    fs.writeFileSync(path.join(b, '.devcontainer.json'), '{}');
    expect(findDevContainerConfig(b)).toBe(path.join(b, '.devcontainer.json'));
  });

  it('returns undefined for a folder without one, or no folder', () => {
    expect(findDevContainerConfig(tmp())).toBeUndefined();
    expect(findDevContainerConfig(undefined)).toBeUndefined();
  });
});

describe('canInstallDevContainers', () => {
  it('is true for VS Code and Insiders, false for VSCodium and others', () => {
    expect(canInstallDevContainers('Visual Studio Code')).toBe(true);
    expect(canInstallDevContainers('Visual Studio Code - Insiders')).toBe(true);
    expect(canInstallDevContainers('VSCodium')).toBe(false);
    expect(canInstallDevContainers('Code - OSS')).toBe(false);
  });
});
