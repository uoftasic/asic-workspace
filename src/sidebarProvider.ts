import * as vscode from 'vscode';
import type { ContainerManager } from './containerManager';
import type { StartRoute } from './devContainer';
import { hasCourseModules, listInstalledModules } from './modulesManager';
import { getPdkDefinition, PDK_SWITCH_SCOPE } from './pdk';
import type { CourseModule, SmokeTestReport } from './types';

class WorkbenchNode extends vscode.TreeItem {
  constructor(
    label: string,
    description?: string,
    icon?: vscode.ThemeIcon,
    command?: vscode.Command,
    collapsibleState: vscode.TreeItemCollapsibleState = vscode.TreeItemCollapsibleState.None,
    public readonly children?: WorkbenchNode[],
    contextValue?: string
  ) {
    super(label, collapsibleState);
    this.description = description;
    this.iconPath = icon;
    this.command = command;
    this.contextValue = contextValue;
  }
}

/** The course's manuals (uoftasic.courseManualUrl), with the site's host name. */
function courseManualsNode(manualUrl: string): WorkbenchNode {
  const node = new WorkbenchNode(
    'Course Manuals',
    new URL(manualUrl).host,
    new vscode.ThemeIcon('link-external'),
    { command: 'uoftasic.openCourseDocs', title: 'Open Course Manuals' }
  );
  node.tooltip = manualUrl;
  return node;
}

export class WorkbenchTreeProvider
  implements vscode.TreeDataProvider<WorkbenchNode>
{
  private readonly emitter = new vscode.EventEmitter<WorkbenchNode | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  private lastSmokeReport: SmokeTestReport | undefined;

  constructor(
    private readonly manager: ContainerManager,
    private readonly getStartRoute: () => StartRoute
  ) {}

  setSmokeReport(report: SmokeTestReport | undefined): void {
    this.lastSmokeReport = report;
    this.refresh();
  }

  refresh(): void {
    this.emitter.fire(undefined);
  }

  getTreeItem(element: WorkbenchNode): vscode.TreeItem {
    return element;
  }

  getChildren(element?: WorkbenchNode): WorkbenchNode[] {
    if (element?.children) {
      return element.children;
    }

    const s = this.manager.getStatus();
    const settings = this.manager.getSettings();
    const nodes: WorkbenchNode[] = [];

    const phaseIcon =
      s.phase === 'running' || s.phase === 'in-container'
        ? new vscode.ThemeIcon('pass-filled', new vscode.ThemeColor('testing.iconPassed'))
        : s.phase === 'error'
          ? new vscode.ThemeIcon('error', new vscode.ThemeColor('testing.iconFailed'))
          : s.phase === 'stopped'
            ? new vscode.ThemeIcon('circle-outline')
            : new vscode.ThemeIcon('loading~spin');

    const phaseLabel =
      s.phase === 'in-container'
        ? 'Connected (In Container)'
        : s.phase.charAt(0).toUpperCase() + s.phase.slice(1);

    nodes.push(
      new WorkbenchNode(
        'Status',
        phaseLabel,
        phaseIcon
      )
    );

    // The runtime and image rows describe the extension's own docker run.
    // Before reopening in the Dev Container, and inside it, they don't apply.
    const route = this.getStartRoute();
    const devContainerRoute =
      route === 'reopen-in-container' || route === 'install-dev-containers';

    if (!s.inContainer && !devContainerRoute) {
      nodes.push(
        new WorkbenchNode(
          'Runtime',
          s.runtime ? s.runtime : 'None detected',
          new vscode.ThemeIcon('server-environment'),
          {
            command: 'uoftasic.selectRuntime',
            title: 'Select Container Runtime',
          }
        )
      );
    }

    if (!s.inContainer && !devContainerRoute) {
      nodes.push(
        new WorkbenchNode(
          'Image',
          s.imageRef,
          new vscode.ThemeIcon('package')
        )
      );
    }

    // A course folder that isn't uoftasic/workspace shows its own name.
    const wsDesc =
      s.workspaceKind === 'none'
        ? 'No folder open'
        : settings.courseName ||
          (s.workspaceKind === 'uoftasic' ? 'UofT ASIC Workspace' : 'Generic ASIC Folder');
    nodes.push(
      new WorkbenchNode(
        'Workspace',
        wsDesc,
        new vscode.ThemeIcon(s.workspaceKind === 'uoftasic' ? 'verified' : 'folder')
      )
    );
    // The Course Modules view, which has the manuals link, shows only where
    // course modules work. Elsewhere the link is here.
    if (!hasCourseModules(s.workspacePath)) {
      nodes.push(courseManualsNode(settings.courseManualUrl));
    }

    if (s.mountMismatch && s.mountedSource) {
      const warnNode = new WorkbenchNode(
        'Mount Mismatch',
        `Mounted: ${s.mountedSource}`,
        new vscode.ThemeIcon('warning', new vscode.ThemeColor('problemsWarningIcon.foreground')),
        {
          command: 'uoftasic.restartWorkbench',
          title: 'Recreate container for current workspace',
        }
      );
      warnNode.tooltip = `Running container is mounted to ${s.mountedSource} instead of ${s.workspacePath}. Click to recreate for this folder.`;
      nodes.push(warnNode);
    }

    if (s.noVncUrl) {
      const urlNode = new WorkbenchNode(
        'noVNC Endpoint',
        s.noVncUrl,
        new vscode.ThemeIcon('globe')
      );
      urlNode.tooltip = `Container noVNC is served locally at ${s.noVncUrl}`;
      nodes.push(urlNode);
    }

    // Action items
    if (s.workspaceKind === 'none') {
      nodes.push(
        new WorkbenchNode(
          'Clone UofT ASIC Workspace...',
          'Get started',
          new vscode.ThemeIcon('repo-clone'),
          {
            command: 'uoftasic.cloneWorkspace',
            title: 'Clone UofT ASIC Workspace',
          }
        )
      );
    }

    if (s.phase === 'running' || s.phase === 'in-container') {
      nodes.push(
        new WorkbenchNode(
          'Open EDA Desktop',
          'noVNC tab',
          new vscode.ThemeIcon('vm-active'),
          { command: 'uoftasic.openDesktop', title: 'Open EDA Desktop' }
        ),
        new WorkbenchNode(
          'Open Container Shell',
          s.activePdk,
          new vscode.ThemeIcon('terminal'),
          { command: 'uoftasic.openTerminal', title: 'Open Container Terminal' }
        )
      );
      if (!s.inContainer) {
        nodes.push(
          new WorkbenchNode(
            'Restart Container',
            undefined,
            new vscode.ThemeIcon('debug-restart'),
            { command: 'uoftasic.restartWorkbench', title: 'Restart Workbench' }
          ),
          new WorkbenchNode(
            'Stop Container',
            undefined,
            new vscode.ThemeIcon('debug-stop'),
            { command: 'uoftasic.stopWorkbench', title: 'Stop Workbench' }
          )
        );
      }
    } else if (!s.inContainer && s.workspaceKind !== 'none') {
      // One start action. In a folder with a Dev Container it reopens the
      // folder in that container; the docker run start stays in the view's
      // "..." menu and the Command Palette.
      if (route === 'reopen-in-container') {
        const node = new WorkbenchNode(
          'Reopen in Container',
          'Dev Container',
          new vscode.ThemeIcon('remote'),
          { command: 'uoftasic.startWorkbench', title: 'Reopen in Container' }
        );
        node.tooltip =
          "Reopen this folder in its Dev Container (.devcontainer/devcontainer.json). VS Code then runs inside the workbench container, with the EDA desktop.";
        nodes.push(node);
      } else if (route === 'install-dev-containers') {
        const node = new WorkbenchNode(
          'Install Dev Containers & Reopen',
          'needed for this folder',
          new vscode.ThemeIcon('remote'),
          { command: 'uoftasic.startWorkbench', title: 'Install Dev Containers' }
        );
        node.tooltip =
          "This folder opens in a Dev Container, which needs Microsoft's Dev Containers extension (ms-vscode-remote.remote-containers).";
        nodes.push(node);
      } else {
        nodes.push(
          new WorkbenchNode(
            'Start Workbench & Desktop',
            undefined,
            new vscode.ThemeIcon('play'),
            { command: 'uoftasic.startWorkbench', title: 'Start Workbench' }
          )
        );
      }
    }

    nodes.push(
      new WorkbenchNode(
        'Run Smoke Test',
        this.lastSmokeReport
          ? this.lastSmokeReport.passed
            ? 'Passed'
            : 'Failed'
          : undefined,
        new vscode.ThemeIcon('beaker'),
        { command: 'uoftasic.runSmokeTest', title: 'Run Smoke Test' }
      ),
      new WorkbenchNode(
        'Fix Line Endings (CRLF → LF)',
        undefined,
        new vscode.ThemeIcon('wrench'),
        { command: 'uoftasic.fixLineEndings', title: 'Fix Line Endings' }
      ),
      new WorkbenchNode(
        'Show Workbench Logs',
        undefined,
        new vscode.ThemeIcon('output'),
        { command: 'uoftasic.showLogs', title: 'Show Logs' }
      )
    );

    if (this.lastSmokeReport) {
      const checkChildren = this.lastSmokeReport.items.map((item) => {
        const icon =
          item.status === 'ok'
            ? new vscode.ThemeIcon('pass', new vscode.ThemeColor('testing.iconPassed'))
            : item.status === 'warn'
              ? new vscode.ThemeIcon('warning', new vscode.ThemeColor('problemsWarningIcon.foreground'))
              : item.status === 'info'
                ? new vscode.ThemeIcon('info')
                : new vscode.ThemeIcon('error', new vscode.ThemeColor('testing.iconFailed'));
        const n = new WorkbenchNode(item.label, item.section, icon);
        if (item.detail) {
          n.tooltip = item.detail;
        }
        return n;
      });
      nodes.push(
        new WorkbenchNode(
          'Last Smoke Test Results',
          this.lastSmokeReport.passed ? 'All checks passed' : 'Issues found',
          new vscode.ThemeIcon(this.lastSmokeReport.passed ? 'pass-filled' : 'error'),
          undefined,
          vscode.TreeItemCollapsibleState.Expanded,
          checkChildren
        )
      );
    }

    return nodes;
  }
}

export class ToolsAndPdkTreeProvider
  implements vscode.TreeDataProvider<WorkbenchNode>
{
  private readonly emitter = new vscode.EventEmitter<WorkbenchNode | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;

  constructor(private readonly manager: ContainerManager) {}

  refresh(): void {
    this.emitter.fire(undefined);
  }

  getTreeItem(element: WorkbenchNode): vscode.TreeItem {
    return element;
  }

  getChildren(element?: WorkbenchNode): WorkbenchNode[] {
    if (element?.children) {
      return element.children;
    }

    const s = this.manager.getStatus();
    const activeDef = getPdkDefinition(s.activePdk);

    let activeNode: WorkbenchNode;
    if (s.pdkPinned) {
      // A course that allows one PDK: show it, with nothing to switch to.
      activeNode = new WorkbenchNode(
        `PDK: ${s.activePdk}`,
        activeDef.stdCellLibrary || activeDef.foundry,
        new vscode.ThemeIcon('layers')
      );
      activeNode.tooltip = [`This course uses ${s.activePdk}.`, activeDef.supports]
        .filter(Boolean)
        .join('\n');
    } else {
      const pdkChildren = s.availablePdks.map((pdkId) => {
        const def = getPdkDefinition(pdkId);
        const isActive = pdkId === s.activePdk;
        const node = new WorkbenchNode(
          pdkId,
          isActive ? `${def.foundry} (active)` : def.foundry,
          new vscode.ThemeIcon(isActive ? 'check' : 'layers'),
          {
            command: 'uoftasic.switchPdk',
            title: `Switch PDK to ${pdkId}`,
            arguments: [pdkId],
          }
        );
        if (def.supports) {
          node.tooltip = def.supports;
        }
        return node;
      });
      activeNode = new WorkbenchNode(
        `Active PDK: ${s.activePdk}`,
        activeDef.stdCellLibrary || activeDef.foundry,
        new vscode.ThemeIcon('layers'),
        undefined,
        vscode.TreeItemCollapsibleState.Expanded,
        pdkChildren
      );
      activeNode.tooltip = PDK_SWITCH_SCOPE;
    }

    return [
      activeNode,
      new WorkbenchNode(
        'XSchem',
        activeDef.hasXschem
          ? 'Schematic capture & SPICE netlist'
          : `No SPICE models or symbols for ${s.activePdk}`,
        new vscode.ThemeIcon('circuit-board'),
        { command: 'uoftasic.launchXschem', title: 'Launch XSchem' }
      ),
      new WorkbenchNode(
        'KLayout',
        `Layout viewer/editor (${activeDef.klayoutTech})`,
        new vscode.ThemeIcon('layout'),
        { command: 'uoftasic.launchKlayout', title: 'Launch KLayout' }
      ),
      new WorkbenchNode(
        'Magic',
        activeDef.hasMagic
          ? `Full-custom layout & DRC/LVS (${activeDef.magicTech})`
          : `No Magic technology for ${s.activePdk}`,
        new vscode.ThemeIcon('wand'),
        { command: 'uoftasic.launchMagic', title: 'Launch Magic' }
      ),
      new WorkbenchNode(
        'Surfer',
        'Waveform viewer (host VS Code / desktop)',
        new vscode.ThemeIcon('pulse'),
        { command: 'uoftasic.launchSurfer', title: 'Launch Surfer' }
      ),
      new WorkbenchNode(
        'Container Terminal',
        `bash (${s.activePdk})`,
        new vscode.ThemeIcon('terminal'),
        { command: 'uoftasic.openTerminal', title: 'Open Container Terminal' }
      ),
    ];
  }
}

export class ModuleTreeItem extends vscode.TreeItem {
  constructor(public readonly mod: CourseModule) {
    super(mod.name, vscode.TreeItemCollapsibleState.None);
    this.description = mod.containerPath;
    this.iconPath = new vscode.ThemeIcon('book');
    this.contextValue = 'module';
    this.tooltip = `${mod.name}\nHost: ${mod.hostPath}\nContainer: ${mod.containerPath}`;
    this.command = {
      command: 'uoftasic.openModuleTerminal',
      title: `Open Terminal in ${mod.name}`,
      arguments: [this],
    };
  }
}

export class ModulesTreeProvider
  implements vscode.TreeDataProvider<vscode.TreeItem>
{
  private readonly emitter = new vscode.EventEmitter<vscode.TreeItem | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;

  constructor(private readonly manager: ContainerManager) {}

  refresh(): void {
    this.emitter.fire(undefined);
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(): vscode.TreeItem[] {
    const s = this.manager.getStatus();
    const items: vscode.TreeItem[] = [];

    // The view shows only in a folder with scripts/add_module.sh (the
    // uoftasic.noCourseModules context key).
    if (hasCourseModules(s.workspacePath)) {
      const mods = listInstalledModules(s.workspacePath);
      for (const mod of mods) {
        items.push(new ModuleTreeItem(mod));
      }
      items.push(
        new WorkbenchNode(
          'Add Course Module...',
          'mod add <course>',
          new vscode.ThemeIcon('add'),
          { command: 'uoftasic.addModule', title: 'Add Course Module' }
        )
      );
    }

    items.push(courseManualsNode(this.manager.getSettings().courseManualUrl));

    return items;
  }
}
