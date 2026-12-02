import * as path from 'node:path';
import * as vscode from 'vscode';
import {
  buildIsolatedContainerName,
  CONTAINER_DESIGNS_DIR,
  normalizeSettings,
} from './config';
import {
  ContainerManager,
  type MountMismatchAction,
} from './containerManager';
import { DesktopPanelManager } from './desktopPanel';
import {
  canInstallDevContainers,
  chooseStartRoute,
  DEV_CONTAINERS_EXTENSION_ID,
  findDevContainerConfig,
  REOPEN_IN_CONTAINER_COMMAND,
  type StartRoute,
} from './devContainer';
import { findCrlfFiles, fixCrlfInFiles } from './lineEndings';
import {
  addCourseModule,
  hasCourseModules,
  listInstalledModules,
  UOFTASIC_COURSE_CATALOG,
} from './modulesManager';
import {
  claimFirstStartInContainer,
  countNotebooks,
  type GroupSnapshot,
  JUPYTER_EXTENSION_ID,
  planNotebookReopen,
} from './notebookReopen';
import { getPdkDefinition } from './pdk';
import { NodeCommandRunner } from './runtimes/execUtil';
import {
  ModulesTreeProvider,
  ModuleTreeItem,
  ToolsAndPdkTreeProvider,
  WorkbenchTreeProvider,
} from './sidebarProvider';
import { runSmokeTest } from './smokeTest';
import { WorkbenchStatusBar } from './statusBar';
import {
  ContainerTerminalLinkProvider,
  ContainerTerminalProfileProvider,
  openContainerTerminal,
} from './terminalProfile';
import { ToolLauncher } from './toolLauncher';
import type { WorkbenchSettings } from './types';

export interface ExtensionApi {
  manager: ContainerManager;
  desktopPanel: DesktopPanelManager;
  toolLauncher: ToolLauncher;
  getStatus: () => ReturnType<ContainerManager['getStatus']>;
}

function readVsCodeSettings(): WorkbenchSettings {
  const cfg = vscode.workspace.getConfiguration('uoftasic');
  return normalizeSettings({
    runtime: cfg.get('runtime'),
    image: cfg.get('image'),
    imageTag: cfg.get('imageTag'),
    containerName: cfg.get('containerName'),
    defaultPdk: cfg.get('defaultPdk'),
    vncPassword: cfg.get('vncPassword'),
    hostPort: cfg.get('hostPort'),
    vncResolution: cfg.get('vncResolution'),
    resizeMode: cfg.get('resizeMode'),
    clipboardAutoSync: cfg.get('clipboardAutoSync'),
    macCmdToCtrl: cfg.get('macCmdToCtrl'),
    appleMemory: cfg.get('appleMemory'),
    appleCpus: cfg.get('appleCpus'),
    preferHostSurfer: cfg.get('preferHostSurfer'),
    autoStart: cfg.get('autoStart'),
    checkLineEndings: cfg.get('checkLineEndings'),
    useDevContainer: cfg.get('useDevContainer'),
    courseName: cfg.get('courseName'),
    courseManualUrl: cfg.get('courseManualUrl'),
    allowedPdks: cfg.get('allowedPdks'),
  });
}

function getPrimaryWorkspacePath(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

/** The window's editor groups and tabs, for planNotebookReopen. */
function snapshotTabGroups(): GroupSnapshot[] {
  return vscode.window.tabGroups.all.map((group) => ({
    viewColumn: group.viewColumn,
    isActive: group.isActive,
    tabs: group.tabs.map((tab) => {
      const notebook = tab.input instanceof vscode.TabInputNotebook ? tab.input : undefined;
      return {
        notebookUri: notebook?.uri.toString(),
        notebookType: notebook?.notebookType,
        isDirty: tab.isDirty,
        isPreview: tab.isPreview,
        isActive: tab.isActive,
      };
    }),
  }));
}

async function waitForExtension(
  id: string,
  timeoutMs: number
): Promise<vscode.Extension<unknown> | undefined> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const extension = vscode.extensions.getExtension(id);
    if (extension || Date.now() >= end) {
      return extension;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/**
 * On the extension's first start in a new container, such as after Dev
 * Containers: Rebuild Container, closes the Jupyter notebook tabs VS Code
 * restored and opens them again in the same groups, once the Jupyter extension
 * is ready, so that their plots and sliders work (notebookReopen.ts says why).
 * Saves a changed notebook first and leaves one alone that can't be saved.
 * Does nothing when no notebook tab is open, or after the first start.
 */
async function reopenRestoredNotebooks(
  context: vscode.ExtensionContext,
  log: (line: string) => void
): Promise<void> {
  const marker = path.join(context.globalStorageUri.fsPath, 'first-start-in-container');
  const claim = claimFirstStartInContainer(marker);
  if (claim.error) {
    log(`Notebook tabs: could not check ${marker} (${claim.error}); leaving them as they are.`);
    return;
  }
  if (!claim.first) {
    return;
  }
  const open = countNotebooks(planNotebookReopen(snapshotTabGroups()));
  if (open === 0) {
    log('First start in this container: no notebook tabs to reopen.');
    return;
  }
  log(
    `First start in this container, with ${open} notebook tab(s) open: reopening them once the Jupyter extension is ready, so that their plots and sliders work.`
  );
  const jupyter = await waitForExtension(JUPYTER_EXTENSION_ID, 120_000);
  if (!jupyter) {
    log(`Notebook tabs: ${JUPYTER_EXTENSION_ID} is not installed after 2 minutes; leaving them as they are.`);
    return;
  }
  if (!jupyter.isActive) {
    await jupyter.activate();
  }
  const label = (uri: string): string => vscode.workspace.asRelativePath(vscode.Uri.parse(uri));
  // Plan again: the tabs may have changed while the Jupyter extension was installed.
  const plan = planNotebookReopen(snapshotTabGroups());
  for (const skipped of plan.skipped) {
    log(`Notebook tabs: left ${label(skipped.uri)} as it is: ${skipped.reason}.`);
  }
  // Never lose an edit: save each changed notebook first, and leave alone one that can't be saved.
  let unsaved = 0;
  for (const group of plan.groups) {
    for (const notebook of [...group.notebooks]) {
      if (!notebook.dirty) {
        continue;
      }
      const document = vscode.workspace.notebookDocuments.find(
        (d) => d.uri.toString() === notebook.uri
      );
      let saved = false;
      try {
        saved = Boolean(await document?.save());
      } catch (err) {
        log(`Notebook tabs: saving ${label(notebook.uri)} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (saved) {
        log(`Notebook tabs: saved ${label(notebook.uri)} before reopening it.`);
      } else {
        unsaved++;
        group.notebooks = group.notebooks.filter((n) => n !== notebook);
        if (group.active === notebook.uri) {
          group.active = undefined;
        }
        log(`Notebook tabs: left ${label(notebook.uri)} as it is: it has changes that could not be saved.`);
      }
    }
  }
  if (plan.reloadInstead) {
    if (unsaved > 0) {
      log(`Notebook tabs: not reloading the window (${plan.reloadInstead}), because a notebook has unsaved changes.`);
      return;
    }
    log(`Notebook tabs: reloading the window instead of reopening them: ${plan.reloadInstead}.`);
    await vscode.commands.executeCommand('workbench.action.reloadWindow');
    return;
  }
  const reopened: string[] = [];
  // Last group first, so that a group that closes with its last tab moves no other group.
  for (const group of plan.groups) {
    if (group.notebooks.length === 0) {
      continue;
    }
    const uris = new Set(group.notebooks.map((n) => n.uri));
    const tabGroup = vscode.window.tabGroups.all.find((g) => g.viewColumn === group.viewColumn);
    const previousActive = tabGroup?.activeTab;
    const tabs = (tabGroup?.tabs ?? []).filter(
      (tab) => tab.input instanceof vscode.TabInputNotebook && uris.has(tab.input.uri.toString())
    );
    await vscode.window.tabGroups.close(tabs, true);
    for (const notebook of group.notebooks) {
      const document = await vscode.workspace.openNotebookDocument(vscode.Uri.parse(notebook.uri));
      await vscode.window.showNotebookDocument(document, {
        viewColumn: group.viewColumn,
        preserveFocus: true,
        preview: notebook.preview,
      });
      reopened.push(label(notebook.uri));
    }
    // Put the group's active tab back.
    if (group.active) {
      const document = await vscode.workspace.openNotebookDocument(vscode.Uri.parse(group.active));
      await vscode.window.showNotebookDocument(document, {
        viewColumn: group.viewColumn,
        preserveFocus: group.viewColumn !== plan.focusViewColumn,
      });
    } else if (previousActive?.input instanceof vscode.TabInputText) {
      await vscode.window.showTextDocument(previousActive.input.uri, {
        viewColumn: group.viewColumn,
        preserveFocus: group.viewColumn !== plan.focusViewColumn,
        preview: previousActive.isPreview,
      });
    }
  }
  log(`Notebook tabs: closed and reopened ${reopened.join(', ')}.`);
}

export async function activate(
  context: vscode.ExtensionContext
): Promise<ExtensionApi> {
  const output = vscode.window.createOutputChannel('UofT ASIC Workbench');
  const log = (line: string): void => {
    const ts = new Date().toISOString().slice(11, 19);
    output.appendLine(`[${ts}] ${line}`);
  };
  context.subscriptions.push(output);

  const settings = readVsCodeSettings();
  const workspacePath = getPrimaryWorkspacePath();
  const runner = new NodeCommandRunner();

  const manager = new ContainerManager(settings, workspacePath, {
    runner,
    log,
  });
  context.subscriptions.push({ dispose: () => manager.dispose() });

  const workbenchTree = new WorkbenchTreeProvider(manager, () => getStartRoute());
  const toolsTree = new ToolsAndPdkTreeProvider(manager);
  const modulesTree = new ModulesTreeProvider(manager);

  const refreshAllTrees = (): void => {
    workbenchTree.refresh();
    toolsTree.refresh();
    modulesTree.refresh();
  };

  // Context keys for package.json's "when" clauses. Both are false (or
  // unset, before the extension starts) in a uoftasic/workspace clone, so the
  // Course Modules view and the PDK switch show there.
  const contextKeys = new Map<string, boolean>();
  const setContextKey = (key: string, value: boolean): void => {
    if (contextKeys.get(key) !== value) {
      contextKeys.set(key, value);
      void vscode.commands.executeCommand('setContext', key, value);
    }
  };
  const updateContextKeys = (): void => {
    const s = manager.getStatus();
    setContextKey('uoftasic.noCourseModules', !hasCourseModules(s.workspacePath));
    setContextKey('uoftasic.pdkPinned', s.pdkPinned);
  };
  updateContextKeys();

  manager.on('status', () => {
    updateContextKeys();
    refreshAllTrees();
  });

  manager.on('externalStop', (containerName: string) => {
    void vscode.window
      .showWarningMessage(
        `Workbench container "${containerName}" stopped externally.`,
        'Restart Workbench'
      )
      .then((choice) => {
        if (choice === 'Restart Workbench') {
          void vscode.commands.executeCommand('uoftasic.startWorkbench');
        }
      });
  });

  const handleMountMismatch = async (
    mountedSource: string,
    currentWorkspace: string
  ): Promise<MountMismatchAction> => {
    const pick = await vscode.window.showWarningMessage(
      `Container "${manager.getStatus().containerName}" is already running and mounted to "${mountedSource}" instead of "${currentWorkspace}".`,
      { modal: true },
      'Recreate for This Folder',
      'Start Isolated Container',
      'Attach Anyway'
    );
    if (pick === 'Recreate for This Folder') {
      return 'recreate';
    }
    if (pick === 'Start Isolated Container') {
      const isolatedName = buildIsolatedContainerName(
        manager.getSettings().containerName,
        currentWorkspace
      );
      manager.setContainerName(isolatedName);
      log(`Using isolated container name "${isolatedName}" for ${currentWorkspace}`);
      return 'isolate';
    }
    if (pick === 'Attach Anyway') {
      return 'attach';
    }
    return 'cancel';
  };

  /** What starting the workbench does in this window; see devContainer.ts. */
  const getStartRoute = (): StartRoute => {
    const status = manager.getStatus();
    return chooseStartRoute({
      inContainer: status.inContainer,
      remoteName: vscode.env.remoteName,
      hasDevContainerConfig: Boolean(findDevContainerConfig(manager.getWorkspacePath())),
      useDevContainer: manager.getSettings().useDevContainer,
      containerRunning: status.phase === 'running',
      devContainersInstalled: Boolean(
        vscode.extensions.getExtension(DEV_CONTAINERS_EXTENSION_ID)
      ),
      devContainersInstallable: canInstallDevContainers(vscode.env.appName),
    });
  };

  const reopenInContainer = async (): Promise<void> => {
    log('Reopening the folder in its Dev Container...');
    await vscode.commands.executeCommand(REOPEN_IN_CONTAINER_COMMAND);
  };

  /** Install Dev Containers, wait for VS Code to load it, then reopen in the container. */
  const installDevContainersAndReopen = async (): Promise<void> => {
    try {
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: 'Installing Dev Containers...',
        },
        async () => {
          await vscode.commands.executeCommand(
            'workbench.extensions.installExtension',
            DEV_CONTAINERS_EXTENSION_ID
          );
          for (let i = 0; i < 60; i++) {
            const commands = await vscode.commands.getCommands(true);
            if (commands.includes(REOPEN_IN_CONTAINER_COMMAND)) {
              return;
            }
            await new Promise((resolve) => setTimeout(resolve, 500));
          }
        }
      );
    } catch (err) {
      void vscode.window.showErrorMessage(
        `Could not install Dev Containers: ${err instanceof Error ? err.message : String(err)}`
      );
      return;
    }
    const commands = await vscode.commands.getCommands(true);
    if (commands.includes(REOPEN_IN_CONTAINER_COMMAND)) {
      await reopenInContainer();
    } else {
      void vscode.window.showInformationMessage(
        'Dev Containers is installed. Run "Dev Containers: Reopen in Container" from the Command Palette to open this folder in its container.'
      );
    }
  };

  /**
   * Start or attach to the workbench container.
   *
   * In a folder with a Dev Container (a uoftasic/workspace clone), on the
   * laptop, starting means reopening the folder in that container, which
   * reloads the window; this returns false then. `explicit` is set for the
   * Start command, which reopens at once. Any other command that needs the
   * container (a tool, a terminal, the smoke test) asks first.
   * `forceStandalone` starts the container with docker run, as the
   * "without Dev Containers" command does.
   */
  const ensureWorkbenchRunning = async (options?: {
    explicit?: boolean;
    forceStandalone?: boolean;
  }): Promise<boolean> => {
    const status = manager.getStatus();
    if (status.phase === 'running') {
      return true;
    }
    if (status.phase === 'in-container') {
      if (!status.noVncPort) {
        // Look for the desktop again; it may have come up since.
        await manager.ensureRunning();
      }
      return true;
    }
    if (!manager.getWorkspacePath()) {
      const choice = await vscode.window.showWarningMessage(
        'Open a workspace or ASIC design folder first to start the UofT ASIC Workbench.',
        'Clone UofT ASIC Workspace',
        'Open Folder'
      );
      if (choice === 'Clone UofT ASIC Workspace') {
        await vscode.commands.executeCommand('uoftasic.cloneWorkspace');
      } else if (choice === 'Open Folder') {
        await vscode.commands.executeCommand('vscode.openFolder');
      }
      return false;
    }

    if (!options?.forceStandalone) {
      // A container from start_vnc.sh may be running; refresh() finds it.
      await manager.refresh();
      if (manager.getStatus().phase === 'running') {
        return true;
      }
      const route = getStartRoute();
      if (route === 'reopen-in-container') {
        if (options?.explicit) {
          await reopenInContainer();
          return false;
        }
        const choice = await vscode.window.showInformationMessage(
          'The UofT ASIC workbench runs in this folder\'s Dev Container. Reopen the folder in the container, then try again.',
          'Reopen in Container'
        );
        if (choice === 'Reopen in Container') {
          await reopenInContainer();
        }
        return false;
      }
      if (route === 'install-dev-containers') {
        const choice = await vscode.window.showInformationMessage(
          "This folder opens in a Dev Container, which needs Microsoft's Dev Containers extension. Install it and reopen the folder in the container?",
          'Install and Reopen',
          'Start Without Dev Containers'
        );
        if (choice === 'Install and Reopen') {
          await installDevContainersAndReopen();
          return false;
        }
        if (choice !== 'Start Without Dev Containers') {
          return false;
        }
      }
    }

    try {
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: 'UofT ASIC Workbench',
          cancellable: false,
        },
        async (progress) => {
          await manager.ensureRunning({
            onMountMismatch: handleMountMismatch,
            onProgress: (msg) => progress.report({ message: msg }),
          });
        }
      );
      const after = manager.getStatus();
      return after.phase === 'running' || after.phase === 'in-container';
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const choice = await vscode.window.showErrorMessage(
        `Could not start UofT ASIC Workbench: ${msg}`,
        'Show Logs'
      );
      if (choice === 'Show Logs') {
        output.show(true);
      }
      return false;
    }
  };

  let toolLauncher!: ToolLauncher;

  const desktopPanel = new DesktopPanelManager(
    context.extensionUri,
    manager,
    {
      onRequestStartContainer: async () => {
        await ensureWorkbenchRunning({ explicit: true });
      },
      onOpenTerminal: async () => {
        await openContainerTerminal(manager, ensureWorkbenchRunning);
      },
      onLaunchTool: async (tool) => {
        if (tool === 'xschem') {
          await toolLauncher.launchXschem();
        } else if (tool === 'klayout') {
          await toolLauncher.launchKlayout();
        } else if (tool === 'magic') {
          await toolLauncher.launchMagic();
        } else if (tool === 'surfer') {
          await toolLauncher.openInSurfer();
        }
      },
      onSettingsChanged: (patch) => {
        const cfg = vscode.workspace.getConfiguration('uoftasic');
        if (patch.resizeMode !== undefined) {
          void cfg.update(
            'resizeMode',
            patch.resizeMode,
            vscode.ConfigurationTarget.Global
          );
        }
        if (patch.clipboardAutoSync !== undefined) {
          void cfg.update(
            'clipboardAutoSync',
            patch.clipboardAutoSync,
            vscode.ConfigurationTarget.Global
          );
        }
        if (patch.macCmdToCtrl !== undefined) {
          void cfg.update(
            'macCmdToCtrl',
            patch.macCmdToCtrl,
            vscode.ConfigurationTarget.Global
          );
        }
      },
    },
    log
  );
  context.subscriptions.push(desktopPanel);

  toolLauncher = new ToolLauncher(
    manager,
    desktopPanel,
    ensureWorkbenchRunning,
    log
  );

  // Register Activity Bar views
  context.subscriptions.push(
    vscode.window.registerTreeDataProvider('uoftasic.workbenchView', workbenchTree),
    vscode.window.registerTreeDataProvider('uoftasic.toolsView', toolsTree),
    vscode.window.registerTreeDataProvider('uoftasic.modulesView', modulesTree),
    new WorkbenchStatusBar(manager, () => getStartRoute()),
    vscode.window.registerTerminalProfileProvider(
      'uoftasic.containerShell',
      new ContainerTerminalProfileProvider(manager, ensureWorkbenchRunning)
    ),
    vscode.window.registerTerminalLinkProvider(
      new ContainerTerminalLinkProvider(() => manager.getWorkspacePath())
    )
  );

  // Register commands
  context.subscriptions.push(
    vscode.commands.registerCommand('uoftasic.startWorkbench', async () => {
      const ok = await ensureWorkbenchRunning({ explicit: true });
      if (ok) {
        await desktopPanel.openOrReveal(vscode.ViewColumn.Beside);
      }
    }),

    vscode.commands.registerCommand('uoftasic.startWithoutDevContainer', async () => {
      const ok = await ensureWorkbenchRunning({ forceStandalone: true });
      if (ok) {
        await desktopPanel.openOrReveal(vscode.ViewColumn.Beside);
      }
    }),

    vscode.commands.registerCommand('uoftasic.stopWorkbench', async () => {
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: 'Stopping UofT ASIC Workbench...',
        },
        async () => {
          await manager.stop();
        }
      );
      void vscode.window.showInformationMessage('UofT ASIC Workbench stopped.');
    }),

    vscode.commands.registerCommand('uoftasic.restartWorkbench', async () => {
      const phase = manager.getStatus().phase;
      if (phase !== 'running' && phase !== 'in-container') {
        // Nothing to restart: start it the usual way (in a folder with a Dev
        // Container, that reopens the folder in it).
        await vscode.commands.executeCommand('uoftasic.startWorkbench');
        return;
      }
      try {
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: 'Restarting UofT ASIC Workbench...',
          },
          async (progress) => {
            await manager.restart({
              onProgress: (msg) => progress.report({ message: msg }),
            });
          }
        );
        if (desktopPanel.isOpen()) {
          await desktopPanel.openOrReveal(vscode.ViewColumn.Beside);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        void vscode.window.showErrorMessage(`Restart failed: ${msg}`);
      }
    }),

    vscode.commands.registerCommand('uoftasic.openDesktop', async () => {
      const ok = await ensureWorkbenchRunning();
      if (ok) {
        await desktopPanel.openOrReveal(vscode.ViewColumn.Beside);
      }
    }),

    vscode.commands.registerCommand('uoftasic.openTerminal', async () => {
      await openContainerTerminal(manager, ensureWorkbenchRunning);
    }),

    vscode.commands.registerCommand(
      'uoftasic.switchPdk',
      async (directPdk?: string) => {
        const status = manager.getStatus();
        if (status.pdkPinned) {
          void vscode.window.showInformationMessage(
            `This course uses ${status.activePdk}. It has no other PDK to switch to.`
          );
          return;
        }
        let chosen = directPdk;
        if (!chosen) {
          const picks = status.availablePdks.map((id) => {
            const def = getPdkDefinition(id);
            return {
              label: id,
              description: id === status.activePdk ? 'Active' : def.foundry,
              detail: def.stdCellLibrary
                ? `STD_CELL_LIBRARY=${def.stdCellLibrary} • KLayout tech=${def.klayoutTech}`
                : def.label,
            };
          });
          const sel = await vscode.window.showQuickPick(picks, {
            title: 'Switch Active PDK',
            placeHolder:
              "PDK for ASIC Shell terminals and tools started from VS Code, not the EDA desktop's own terminal or icons",
          });
          chosen = sel?.label;
        }
        if (chosen) {
          if (!manager.setActivePdk(chosen)) {
            void vscode.window.showWarningMessage(
              `${chosen} isn't one of this course's PDKs: ${status.availablePdks.join(', ')}.`
            );
            return;
          }
          await vscode.workspace
            .getConfiguration('uoftasic')
            .update('defaultPdk', chosen, vscode.ConfigurationTarget.Workspace);
          log(`Switched active PDK to ${chosen}`);
          desktopPanel.notifyToast(`Active PDK: ${chosen}`);
          void vscode.window.showInformationMessage(
            `New ASIC Shell terminals and XSchem, KLayout and Magic started from VS Code will use ${chosen}. The EDA desktop's own terminal and icons stay on their PDK (sky130A in a UofT ASIC workspace).`
          );
        }
      }
    ),

    vscode.commands.registerCommand('uoftasic.selectRuntime', async () => {
      await manager.refresh();
      const infos = manager.getRuntimeInfos();
      const picks: vscode.QuickPickItem[] = [
        {
          label: 'auto',
          description: 'Recommended',
          detail: 'Automatically pick the best available OCI runtime',
        },
        ...infos.map((info) => ({
          label: info.kind,
          description: info.available
            ? info.daemonRunning
              ? 'Running'
              : 'Installed (stopped)'
            : 'Not installed',
          detail: info.detail || info.version,
        })),
      ];
      const sel = await vscode.window.showQuickPick(picks, {
        placeHolder: 'Select container runtime (Apple container, Docker, or Podman)',
      });
      if (sel) {
        await vscode.workspace
          .getConfiguration('uoftasic')
          .update('runtime', sel.label, vscode.ConfigurationTarget.Global);
        manager.updateContext(readVsCodeSettings(), getPrimaryWorkspacePath());
        await manager.refresh();
      }
    }),

    vscode.commands.registerCommand('uoftasic.runSmokeTest', async () => {
      const ok = await ensureWorkbenchRunning();
      if (!ok) {
        return;
      }
      output.show(true);
      log('Running workspace smoke test...');
      const report = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: 'Running UofT ASIC smoke test...',
        },
        async () => runSmokeTest(manager, (line) => output.appendLine(line))
      );
      workbenchTree.setSmokeReport(report);
      if (report.passed) {
        void vscode.window.showInformationMessage(
          `Smoke test passed (${report.items.filter((i) => i.status === 'ok').length} checks OK).`
        );
      } else {
        const failedCount = report.items.filter((i) => i.status === 'fail').length;
        void vscode.window.showErrorMessage(
          `Smoke test failed (${failedCount} check(s) failed). See the UofT ASIC Workbench sidebar or logs.`
        );
      }
    }),

    vscode.commands.registerCommand('uoftasic.fixLineEndings', async () => {
      const ws = getPrimaryWorkspacePath();
      if (!ws) {
        void vscode.window.showWarningMessage('Open a workspace folder first.');
        return;
      }
      const crlfFiles = findCrlfFiles(ws);
      if (crlfFiles.length === 0) {
        void vscode.window.showInformationMessage(
          'All shell scripts and EDA config files already use Linux (LF) line endings.'
        );
        return;
      }
      const fixed = fixCrlfInFiles(crlfFiles);
      log(`Converted ${fixed.length} file(s) from CRLF to LF.`);
      void vscode.window.showInformationMessage(
        `Converted ${fixed.length} file(s) from Windows CRLF to Linux LF.`
      );
    }),

    vscode.commands.registerCommand('uoftasic.cloneWorkspace', async () => {
      const folders = await vscode.window.showOpenDialog({
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
        openLabel: 'Select parent folder for workspace clone',
      });
      if (!folders || folders.length === 0) {
        return;
      }
      const targetDir = path.join(folders[0].fsPath, 'workspace');
      output.show(true);
      try {
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: 'Cloning uoftasic/workspace...',
          },
          async () => {
            const res = await runner.exec(
              'git',
              ['clone', 'https://github.com/uoftasic/workspace.git', targetDir],
              {
                env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
                onStdoutLine: (l) => output.appendLine(l),
                onStderrLine: (l) => output.appendLine(l),
                timeoutMs: 120000,
              }
            );
            if (res.exitCode !== 0) {
              throw new Error(res.stderr.trim() || `git clone exited with ${res.exitCode}`);
            }
          }
        );
        await vscode.commands.executeCommand(
          'vscode.openFolder',
          vscode.Uri.file(targetDir),
          false
        );
      } catch (err) {
        void vscode.window.showErrorMessage(
          `Failed to clone uoftasic/workspace: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }),

    vscode.commands.registerCommand('uoftasic.showLogs', () => {
      output.show(true);
    }),

    vscode.commands.registerCommand('uoftasic.refresh', async () => {
      await manager.refresh();
      refreshAllTrees();
    }),

    // EDA Tool Launchers
    vscode.commands.registerCommand('uoftasic.launchXschem', () =>
      toolLauncher.launchXschem()
    ),
    vscode.commands.registerCommand('uoftasic.launchKlayout', () =>
      toolLauncher.launchKlayout()
    ),
    vscode.commands.registerCommand('uoftasic.launchMagic', () =>
      toolLauncher.launchMagic()
    ),
    vscode.commands.registerCommand('uoftasic.launchSurfer', () =>
      toolLauncher.openInSurfer()
    ),
    vscode.commands.registerCommand(
      'uoftasic.openInXschem',
      (uri?: vscode.Uri) =>
        toolLauncher.launchXschem(
          uri ?? vscode.window.activeTextEditor?.document.uri
        )
    ),
    vscode.commands.registerCommand(
      'uoftasic.openInKlayout',
      (uri?: vscode.Uri) =>
        toolLauncher.launchKlayout(
          uri ?? vscode.window.activeTextEditor?.document.uri
        )
    ),
    vscode.commands.registerCommand(
      'uoftasic.openInMagic',
      (uri?: vscode.Uri) =>
        toolLauncher.launchMagic(
          uri ?? vscode.window.activeTextEditor?.document.uri
        )
    ),
    vscode.commands.registerCommand(
      'uoftasic.openInSurfer',
      (uri?: vscode.Uri) =>
        toolLauncher.openInSurfer(
          uri ?? vscode.window.activeTextEditor?.document.uri
        )
    ),
    vscode.commands.registerCommand(
      'uoftasic.simulateNgspice',
      (uri?: vscode.Uri) => toolLauncher.simulateNgspice(uri)
    ),
    vscode.commands.registerCommand(
      'uoftasic.runInContainer',
      (uri?: vscode.Uri) => toolLauncher.runScriptInContainer(uri)
    ),

    // Course Module Commands
    vscode.commands.registerCommand('uoftasic.addModule', async () => {
      const ws = getPrimaryWorkspacePath();
      if (!ws) {
        void vscode.window.showWarningMessage('Open your workspace folder first.');
        return;
      }
      if (!hasCourseModules(ws)) {
        void vscode.window.showWarningMessage(
          'Course modules need a clone of uoftasic/workspace. This folder has no scripts/add_module.sh.'
        );
        return;
      }
      const installed = new Set(listInstalledModules(ws).map((m) => m.name));
      const picks: vscode.QuickPickItem[] = [
        ...UOFTASIC_COURSE_CATALOG.filter((c) => !installed.has(c.id)).map(
          (c) => ({
            label: c.id,
            description: c.track,
            detail: c.title,
          })
        ),
        {
          label: '$(edit) Enter custom course name...',
          description: 'Custom uoftasic repo',
        },
      ];
      const chosen = await vscode.window.showQuickPick(picks, {
        placeHolder: 'Select a UofT ASIC course module to clone (mod add)',
      });
      if (!chosen) {
        return;
      }
      let modName = chosen.label;
      if (modName.startsWith('$(edit)')) {
        const input = await vscode.window.showInputBox({
          prompt: 'Enter course module name (from github.com/uoftasic/<name>)',
          placeHolder: 'e.g. ad101, dd103, ad104-k',
        });
        if (!input) {
          return;
        }
        modName = input.trim();
      }

      // add_module.sh runs in the container, so start or attach to it first.
      if (!(await ensureWorkbenchRunning())) {
        return;
      }
      const running = manager.getStatus();
      if (running.mountMismatch) {
        void vscode.window.showErrorMessage(
          `The running container has ${running.mountedSource ?? 'another folder'} at ${CONTAINER_DESIGNS_DIR}, not this folder, so the module would be cloned there. Recreate the container for this folder, then add the module.`
        );
        return;
      }

      try {
        output.show(true);
        log(`Running mod add ${modName} in the container...`);
        const name = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `Adding course module "${modName}"...`,
          },
          async () =>
            addCourseModule(
              (command, options) => manager.execInContainer(command, options),
              modName,
              (l) => output.appendLine(l)
            )
        );
        modulesTree.refresh();
        if (listInstalledModules(ws).some((m) => m.name === name)) {
          void vscode.window.showInformationMessage(
            `Course module "${name}" added at modules/${name}.`
          );
        } else {
          void vscode.window.showWarningMessage(
            `add_module.sh finished, but there is no modules/${name} folder. The UofT ASIC Workbench output shows what it printed.`
          );
        }
      } catch (err) {
        void vscode.window.showErrorMessage(
          err instanceof Error ? err.message : String(err)
        );
      }
    }),

    vscode.commands.registerCommand(
      'uoftasic.openModuleTerminal',
      async (item?: ModuleTreeItem) => {
        if (!item?.mod) {
          return;
        }
        await openContainerTerminal(manager, ensureWorkbenchRunning, {
          name: `ASIC: ${item.mod.name}`,
          containerCwd: item.mod.containerPath,
        });
      }
    ),

    vscode.commands.registerCommand(
      'uoftasic.revealModule',
      async (item?: ModuleTreeItem) => {
        if (!item?.mod) {
          return;
        }
        await vscode.commands.executeCommand(
          'revealInExplorer',
          vscode.Uri.file(item.mod.hostPath)
        );
      }
    ),

    vscode.commands.registerCommand('uoftasic.openCourseDocs', async () => {
      await vscode.env.openExternal(
        vscode.Uri.parse(manager.getSettings().courseManualUrl, true)
      );
    })
  );

  void vscode.commands.executeCommand(
    'setContext',
    'uoftasic.inContainer',
    manager.getStatus().inContainer
  );

  // React to settings & workspace folder changes
  context.subscriptions.push(
    // Installing or removing Dev Containers changes the sidebar's start action.
    vscode.extensions.onDidChange(() => refreshAllTrees()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('uoftasic')) {
        manager.updateContext(readVsCodeSettings(), getPrimaryWorkspacePath());
        desktopPanel.applySettings();
        refreshAllTrees();
      }
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      manager.updateContext(readVsCodeSettings(), getPrimaryWorkspacePath());
      void manager.refresh();
    })
  );

  // Initial discovery (non-blocking feel, fast refresh)
  const initialStatus = await manager.refresh();
  log(
    `Activated UofT ASIC Workbench (workspace=${initialStatus.workspaceKind}, phase=${initialStatus.phase}, runtime=${initialStatus.runtime ?? 'none'}, pdk=${initialStatus.activePdk})`
  );

  // After Rebuild Container, reopen the notebook tabs VS Code restored too
  // early. Once per container; see notebookReopen.ts.
  if (initialStatus.inContainer) {
    void reopenRestoredNotebooks(context, log).catch((err) =>
      log(`Notebook tabs: ${err instanceof Error ? err.message : String(err)}`)
    );
  }

  // Beginner guardrail: detect Windows CRLF in .sh / .designinit / xschemrc / .magicrc
  if (settings.checkLineEndings && workspacePath) {
    const crlfHits = findCrlfFiles(workspacePath);
    if (crlfHits.length > 0) {
      void vscode.window
        .showWarningMessage(
          `Found ${crlfHits.length} shell/EDA config file(s) with Windows (CRLF) line endings, which can break tools inside the Linux container.`,
          'Fix Now (Convert to LF)',
          'Ignore'
        )
        .then((choice) => {
          if (choice === 'Fix Now (Convert to LF)') {
            const fixed = fixCrlfInFiles(crlfHits);
            void vscode.window.showInformationMessage(
              `Converted ${fixed.length} file(s) to LF.`
            );
          }
        });
    }
  }

  // Optional auto-start when configured in settings
  // (Not in a folder that opens in a Dev Container: reopening is the
  // student's choice, which Dev Containers offers itself.)
  if (
    settings.autoStart &&
    initialStatus.phase === 'stopped' &&
    initialStatus.workspaceKind === 'uoftasic' &&
    getStartRoute() === 'standalone'
  ) {
    void ensureWorkbenchRunning();
  }

  return {
    manager,
    desktopPanel,
    toolLauncher,
    getStatus: () => manager.getStatus(),
  };
}

export function deactivate(): void {
  // All resources are cleaned up via context.subscriptions
}
