import * as path from 'node:path';
import * as vscode from 'vscode';
import { CONTAINER_DESIGNS_DIR } from './config';
import type { ContainerManager } from './containerManager';
import type { DesktopPanelManager } from './desktopPanel';
import { hostToContainerPath } from './pathMapping';
import { missingToolMessage } from './pdk';
import { openContainerTerminal } from './terminalProfile';
import {
  buildKlayoutCommand,
  buildMagicCommand,
  buildNgspiceCommand,
  buildRunScriptCommand,
  buildSurferContainerCommand,
  buildXschemCommand,
  resolveSurferCustomEditorViewType,
  SURFER_EXTENSION_ID,
} from './toolCommands';

export {
  buildKlayoutCommand,
  buildMagicCommand,
  buildNgspiceCommand,
  buildRunScriptCommand,
  buildSurferContainerCommand,
  buildXschemCommand,
  resolveSurferCustomEditorViewType,
  SURFER_EXTENSION_ID,
} from './toolCommands';

export class ToolLauncher {
  constructor(
    private readonly manager: ContainerManager,
    private readonly desktopPanel: DesktopPanelManager,
    private readonly ensureRunning: () => Promise<boolean>,
    private readonly log: (line: string) => void
  ) {}

  private resolveContainerPath(uri?: vscode.Uri): string | undefined {
    if (!uri) {
      return undefined;
    }
    const workspaceRoot = this.manager.getWorkspacePath();
    if (!workspaceRoot) {
      return undefined;
    }
    const mapped = hostToContainerPath(uri.fsPath, workspaceRoot);
    if (!mapped) {
      void vscode.window.showWarningMessage(
        `File "${path.basename(uri.fsPath)}" is outside the mounted workspace folder (${workspaceRoot}) and cannot be accessed at ${CONTAINER_DESIGNS_DIR}.`
      );
      return undefined;
    }
    return mapped;
  }

  private async launchGuiTool(
    label: string,
    buildCmd: (pdk: string, containerFile?: string) => string,
    uri?: vscode.Uri
  ): Promise<void> {
    let containerFile: string | undefined;
    if (uri) {
      containerFile = this.resolveContainerPath(uri);
      if (!containerFile) {
        return;
      }
    }

    const ok = await this.ensureRunning();
    if (!ok) {
      return;
    }

    const status = this.manager.getStatus();
    const cmd = buildCmd(status.activePdk, containerFile);
    this.log(
      `[Tool] Launching ${label} (PDK=${status.activePdk})${containerFile ? ` on ${containerFile}` : ''}`
    );

    await this.desktopPanel.openOrReveal(vscode.ViewColumn.Beside);
    const res = await this.manager.execDetachedInContainer(cmd);
    if (res.exitCode !== 0) {
      void vscode.window.showErrorMessage(
        `Failed to launch ${label}: ${res.stderr.trim() || res.stdout.trim()}`
      );
      return;
    }
    this.desktopPanel.notifyToast(
      `Launching ${label} (${status.activePdk})...`
    );
  }

  /** Says why the active PDK can't use `tool`; true when it can. */
  private pdkHasTool(tool: 'xschem' | 'magic'): boolean {
    const message = missingToolMessage(this.manager.getStatus().activePdk, tool);
    if (message) {
      this.log(`[Tool] Not launching ${tool}: ${message}`);
      void vscode.window.showWarningMessage(message);
      return false;
    }
    return true;
  }

  async launchXschem(uri?: vscode.Uri): Promise<void> {
    if (!this.pdkHasTool('xschem')) {
      return;
    }
    await this.launchGuiTool('XSchem', buildXschemCommand, uri);
  }

  async launchKlayout(uri?: vscode.Uri): Promise<void> {
    await this.launchGuiTool('KLayout', buildKlayoutCommand, uri);
  }

  async launchMagic(uri?: vscode.Uri): Promise<void> {
    if (!this.pdkHasTool('magic')) {
      return;
    }
    await this.launchGuiTool('Magic', buildMagicCommand, uri);
  }

  /**
   * Open a waveform (.vcd/.fst/.ghw) using host-side Surfer VS Code extension when installed
   * and preferred (faster native WASM rendering without VNC latency), with seamless fallback
   * to in-container Surfer.
   */
  async openInSurfer(uri?: vscode.Uri): Promise<void> {
    const targetUri = uri ?? vscode.window.activeTextEditor?.document.uri;
    const settings = this.manager.getSettings();

    if (targetUri && settings.preferHostSurfer) {
      const surferExt = vscode.extensions.getExtension(SURFER_EXTENSION_ID);
      if (surferExt) {
        this.log(`[Tool] Opening ${targetUri.fsPath} in host-side Surfer extension.`);
        const viewType = resolveSurferCustomEditorViewType(surferExt.packageJSON);
        if (viewType) {
          await vscode.commands.executeCommand(
            'vscode.openWith',
            targetUri,
            viewType
          );
        } else {
          await vscode.commands.executeCommand('vscode.open', targetUri);
        }
        return;
      }

      const choice = await vscode.window.showInformationMessage(
        'The host-side Surfer VS Code extension is not installed yet. Install it for fast native waveform viewing, or open in container Surfer?',
        'Open in Container Surfer',
        'Install Surfer Extension'
      );
      if (choice === 'Install Surfer Extension') {
        await vscode.commands.executeCommand(
          'workbench.extensions.installExtension',
          SURFER_EXTENSION_ID
        );
        return;
      }
      if (choice !== 'Open in Container Surfer') {
        return;
      }
    }

    await this.launchGuiTool(
      'Surfer',
      (_pdk, cFile) => buildSurferContainerCommand(cFile),
      targetUri
    );
  }

  async simulateNgspice(uri?: vscode.Uri): Promise<void> {
    const targetUri = uri ?? vscode.window.activeTextEditor?.document.uri;
    if (!targetUri) {
      void vscode.window.showWarningMessage(
        'Select or open a SPICE netlist (.spice, .sp, .cir, .ckt) first.'
      );
      return;
    }
    const containerFile = this.resolveContainerPath(targetUri);
    if (!containerFile) {
      return;
    }
    const dir = path.posix.dirname(containerFile);
    await openContainerTerminal(this.manager, this.ensureRunning, {
      name: `ngspice: ${path.posix.basename(containerFile)}`,
      containerCwd: dir,
      initialCommand: buildNgspiceCommand(containerFile),
    });
  }

  async runScriptInContainer(uri?: vscode.Uri): Promise<void> {
    const targetUri = uri ?? vscode.window.activeTextEditor?.document.uri;
    if (!targetUri) {
      void vscode.window.showWarningMessage(
        'Select or open a Python (.py) or Shell (.sh) script first.'
      );
      return;
    }
    const containerFile = this.resolveContainerPath(targetUri);
    if (!containerFile) {
      return;
    }
    const dir = path.posix.dirname(containerFile);
    await openContainerTerminal(this.manager, this.ensureRunning, {
      name: `Run: ${path.posix.basename(containerFile)}`,
      containerCwd: dir,
      initialCommand: buildRunScriptCommand(containerFile),
    });
  }
}
