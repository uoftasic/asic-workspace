import * as vscode from 'vscode';
import type { ContainerManager } from './containerManager';
import type { StartRoute } from './devContainer';
import { PDK_SWITCH_SCOPE } from './pdk';
import type { WorkbenchStatus } from './types';

export class WorkbenchStatusBar implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem;
  private readonly listener: (status: WorkbenchStatus) => void;

  constructor(
    private readonly manager: ContainerManager,
    private readonly getStartRoute: () => StartRoute
  ) {
    this.item = vscode.window.createStatusBarItem(
      vscode.StatusBarAlignment.Left,
      100
    );
    // Starts the workbench if needed (in a folder with a Dev Container, by
    // reopening the folder in it), then opens the EDA Desktop.
    this.item.command = 'uoftasic.startWorkbench';
    this.listener = (status) => this.render(status);
    this.manager.on('status', this.listener);
    this.render(this.manager.getStatus());
    this.item.show();
  }

  private render(status: WorkbenchStatus): void {
    const md = new vscode.MarkdownString();
    md.isTrusted = false;

    switch (status.phase) {
      case 'running':
        this.item.text = `$(circuit-board) ASIC: ${status.activePdk}`;
        this.item.backgroundColor = undefined;
        md.appendMarkdown(`**UofT ASIC Workbench — Running**\n\n`);
        break;
      case 'in-container':
        this.item.text = `$(circuit-board) ASIC (Container): ${status.activePdk}`;
        this.item.backgroundColor = undefined;
        md.appendMarkdown(`**UofT ASIC Workbench — In Container**\n\n`);
        break;
      case 'pulling':
        this.item.text = `$(sync~spin) ASIC: Pulling image...`;
        this.item.backgroundColor = undefined;
        md.appendMarkdown(`**UofT ASIC Workbench — Pulling Image**\n\n`);
        break;
      case 'starting':
      case 'configuring':
        this.item.text = `$(sync~spin) ASIC: Starting...`;
        this.item.backgroundColor = undefined;
        md.appendMarkdown(`**UofT ASIC Workbench — ${status.phase}**\n\n`);
        break;
      case 'error':
        this.item.text = `$(error) ASIC: Error`;
        this.item.backgroundColor = new vscode.ThemeColor(
          'statusBarItem.errorBackground'
        );
        md.appendMarkdown(`**UofT ASIC Workbench — Error**\n\n`);
        if (status.lastError) {
          md.appendMarkdown(`${status.lastError}\n\n`);
        }
        break;
      default:
        this.item.text = `$(circuit-board) ASIC: Stopped`;
        this.item.backgroundColor = undefined;
        md.appendMarkdown(`**UofT ASIC Workbench — Stopped**\n\n`);
        break;
    }

    // Runtime and image describe the extension's own docker run, which isn't
    // used inside the Dev Container or when the folder reopens in it.
    const route = this.getStartRoute();
    if (status.phase === 'running' || route === 'standalone') {
      if (status.runtime) {
        md.appendMarkdown(`- Runtime: \`${status.runtime}\`\n`);
      }
      md.appendMarkdown(`- Image: \`${status.imageRef}\`\n`);
    }
    if (status.pdkPinned) {
      md.appendMarkdown(`- PDK: \`${status.activePdk}\`, the course's PDK\n`);
    } else {
      md.appendMarkdown(`- Active PDK: \`${status.activePdk}\`. ${PDK_SWITCH_SCOPE}\n`);
    }
    if (status.noVncUrl) {
      md.appendMarkdown(`- Local noVNC URL: \`${status.noVncUrl}\`\n`);
    }
    if (status.mountMismatch && status.mountedSource) {
      md.appendMarkdown(
        `\n$(warning) Running container is mounted to \`${status.mountedSource}\`.\n`
      );
    }
    if (status.phase === 'running' || status.phase === 'in-container') {
      md.appendMarkdown(`\nClick to open the embedded EDA Desktop.`);
    } else if (route === 'reopen-in-container') {
      md.appendMarkdown(`\nClick to reopen this folder in its Dev Container.`);
    } else if (route === 'install-dev-containers') {
      md.appendMarkdown(
        `\nThis folder opens in a Dev Container. Click to install Dev Containers and reopen the folder in the container.`
      );
    } else {
      md.appendMarkdown(`\nClick to start the workbench container and open the EDA Desktop.`);
    }
    this.item.tooltip = md;
  }

  dispose(): void {
    this.manager.off('status', this.listener);
    this.item.dispose();
  }
}
