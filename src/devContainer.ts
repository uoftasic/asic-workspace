import * as fs from 'node:fs';
import * as path from 'node:path';

/** Microsoft's Dev Containers extension. Its extensionKind is "ui": it runs on the laptop. */
export const DEV_CONTAINERS_EXTENSION_ID = 'ms-vscode-remote.remote-containers';
/** Dev Containers' "Reopen in Container" command. */
export const REOPEN_IN_CONTAINER_COMMAND = 'remote-containers.reopenInContainer';

/**
 * The Dev Container configuration of a folder, at one of the two places where
 * Dev Containers looks first, or undefined. A uoftasic/workspace clone has
 * `.devcontainer/devcontainer.json`.
 */
export function findDevContainerConfig(
  workspacePath: string | undefined
): string | undefined {
  if (!workspacePath) {
    return undefined;
  }
  const candidates = [
    path.join(workspacePath, '.devcontainer', 'devcontainer.json'),
    path.join(workspacePath, '.devcontainer.json'),
  ];
  return candidates.find((p) => fs.existsSync(p));
}

/**
 * Whether this editor can install Dev Containers. It is published on the VS
 * Code Marketplace only, so VS Code can install it and VSCodium and other
 * editors that use Open VSX can't.
 */
export function canInstallDevContainers(appName: string): boolean {
  return /^Visual Studio Code\b/.test(appName.trim());
}

/**
 * What starting the workbench does in this window:
 * - `in-container`: VS Code already runs inside the workbench container (the
 *   Dev Container); there is nothing to start.
 * - `reopen-in-container`: reopen the folder in its Dev Container.
 * - `install-dev-containers`: the folder has a Dev Container, but Dev
 *   Containers isn't installed; offer to install it, then reopen.
 * - `standalone`: the extension starts the container itself with Docker,
 *   Podman or Apple `container` (`docker run`), or attaches to one that is
 *   already running, such as one from scripts/start_vnc.sh.
 */
export type StartRoute =
  | 'in-container'
  | 'reopen-in-container'
  | 'install-dev-containers'
  | 'standalone';

export interface StartRouteInput {
  /** The extension host runs inside the workbench container. */
  inContainer: boolean;
  /** `vscode.env.remoteName`: set in any remote window (Dev Container, SSH, WSL). */
  remoteName: string | undefined;
  /** The folder has a Dev Container configuration. */
  hasDevContainerConfig: boolean;
  /** The `uoftasic.useDevContainer` setting. */
  useDevContainer: boolean;
  /** A workbench container started outside VS Code is already running for this folder. */
  containerRunning: boolean;
  devContainersInstalled: boolean;
  devContainersInstallable: boolean;
}

export function chooseStartRoute(input: StartRouteInput): StartRoute {
  if (input.inContainer) {
    return 'in-container';
  }
  // A container from start_vnc.sh is already running: use it rather than
  // starting a second one.
  if (input.containerRunning) {
    return 'standalone';
  }
  // In an SSH or WSL window, or another dev container, the extension keeps
  // starting the container itself, as before.
  if (input.remoteName) {
    return 'standalone';
  }
  if (!input.useDevContainer || !input.hasDevContainerConfig) {
    return 'standalone';
  }
  if (input.devContainersInstalled) {
    return 'reopen-in-container';
  }
  if (input.devContainersInstallable) {
    return 'install-dev-containers';
  }
  return 'standalone';
}
