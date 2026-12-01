import * as vscode from 'vscode';
import type { ContainerManager } from './containerManager';
import { PDK_SWITCH_SCOPE } from './pdk';
import type { WorkbenchStatus } from './types';

export class WorkbenchStatusBar implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem;
  private readonly listener: (status: WorkbenchStatus) => void;

  constructor(private readonly manager: ContainerManager) {
    this.item = vscode.window.createStatusBarItem(
      vscode.StatusBarAlignment.Left,
      100
    );
    this.item.command = 'uoftasic.openDesktop';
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

    if (status.runtime) {
      md.appendMarkdown(`- Runtime: \`${status.runtime}\`\n`);
    }
    md.appendMarkdown(`- Image: \`${status.imageRef}\`\n`);
    md.appendMarkdown(`- Active PDK: \`${status.activePdk}\`. ${PDK_SWITCH_SCOPE}\n`);
    if (status.noVncUrl) {
      md.appendMarkdown(`- Local noVNC URL: \`${status.noVncUrl}\`\n`);
    }
    if (status.mountMismatch && status.mountedSource) {
      md.appendMarkdown(
        `\n$(warning) Running container is mounted to \`${status.mountedSource}\`.\n`
      );
    }
    md.appendMarkdown(`\nClick to open the embedded EDA Desktop.`);
    this.item.tooltip = md;
  }

  dispose(): void {
    this.manager.off('status', this.listener);
    this.item.dispose();
  }
}
