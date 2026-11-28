import * as fs from 'node:fs';
import * as vscode from 'vscode';
import { CONTAINER_DESIGNS_DIR } from './config';
import type { ContainerManager } from './containerManager';
import {
  containerToHostPath,
  findContainerPathsInLine,
  shellQuote,
} from './pathMapping';
import { buildPdkInitSnippet } from './pdk';

export interface OpenTerminalOptions {
  name?: string;
  containerCwd?: string;
  initialCommand?: string;
  pdk?: string;
}

/**
 * Build the bash startup script executed inside an interactive container terminal.
 */
export function buildInteractiveShellScript(options: {
  pdk: string;
  containerCwd?: string;
  initialCommand?: string;
}): string {
  const init = buildPdkInitSnippet(options.pdk, {
    designsDir: CONTAINER_DESIGNS_DIR,
    quiet: false,
  });
  const cwd = options.containerCwd || CONTAINER_DESIGNS_DIR;
  const lines = [
    init,
    `cd ${shellQuote(cwd)} 2>/dev/null || cd ${shellQuote(CONTAINER_DESIGNS_DIR)}`,
  ];
  if (options.initialCommand) {
    lines.push(options.initialCommand);
  }
  lines.push('exec bash -i');
  return lines.join('\n');
}

export async function openContainerTerminal(
  manager: ContainerManager,
  ensureRunning: () => Promise<boolean>,
  options: OpenTerminalOptions = {}
): Promise<vscode.Terminal | undefined> {
  const status = manager.getStatus();
  if (status.phase !== 'running' && status.phase !== 'in-container') {
    const ok = await ensureRunning();
    if (!ok) {
      return undefined;
    }
  }

  const latest = manager.getStatus();
  const pdk = options.pdk || latest.activePdk;
  const script = buildInteractiveShellScript({
    pdk,
    containerCwd: options.containerCwd,
    initialCommand: options.initialCommand,
  });
  const spec = manager.buildInteractiveTerminalSpec(script);

  const term = vscode.window.createTerminal({
    name: options.name || `ASIC Shell (${pdk})`,
    shellPath: spec.binary,
    shellArgs: spec.args,
    iconPath: new vscode.ThemeIcon('circuit-board'),
  });
  term.show(false);
  return term;
}

export class ContainerTerminalProfileProvider
  implements vscode.TerminalProfileProvider
{
  constructor(
    private readonly manager: ContainerManager,
    private readonly ensureRunning: () => Promise<boolean>
  ) {}

  async provideTerminalProfile(): Promise<vscode.TerminalProfile | undefined> {
    const status = this.manager.getStatus();
    if (status.phase !== 'running' && status.phase !== 'in-container') {
      const ok = await this.ensureRunning();
      if (!ok) {
        return undefined;
      }
    }
    const latest = this.manager.getStatus();
    const script = buildInteractiveShellScript({
      pdk: latest.activePdk,
      containerCwd: CONTAINER_DESIGNS_DIR,
    });
    const spec = this.manager.buildInteractiveTerminalSpec(script);

    return new vscode.TerminalProfile({
      name: `ASIC Shell (${latest.activePdk})`,
      shellPath: spec.binary,
      shellArgs: spec.args,
      iconPath: new vscode.ThemeIcon('circuit-board'),
    });
  }
}

interface ContainerTerminalLink extends vscode.TerminalLink {
  hostPath: string;
  line?: number;
  column?: number;
}

/**
 * Maps `/foss/designs/...` paths printed in terminal output to clickable local workspace files.
 */
export class ContainerTerminalLinkProvider
  implements vscode.TerminalLinkProvider<ContainerTerminalLink>
{
  constructor(private readonly getWorkspacePath: () => string | undefined) {}

  provideTerminalLinks(
    context: vscode.TerminalLinkContext
  ): ContainerTerminalLink[] {
    const workspaceRoot = this.getWorkspacePath();
    if (!workspaceRoot) {
      return [];
    }
    const matches = findContainerPathsInLine(context.line);
    const links: ContainerTerminalLink[] = [];
    for (const m of matches) {
      const hostPath = containerToHostPath(m.containerPath, workspaceRoot);
      if (hostPath && fs.existsSync(hostPath)) {
        links.push({
          startIndex: m.startIndex,
          length: m.length,
          tooltip: `Open ${hostPath} in VS Code`,
          hostPath,
          line: m.line,
          column: m.column,
        });
      }
    }
    return links;
  }

  async handleTerminalLink(link: ContainerTerminalLink): Promise<void> {
    const uri = vscode.Uri.file(link.hostPath);
    const stat = fs.statSync(link.hostPath);
    if (stat.isDirectory()) {
      await vscode.commands.executeCommand('revealInExplorer', uri);
      return;
    }
    const doc = await vscode.workspace.openTextDocument(uri);
    const selection = link.line
      ? new vscode.Range(
          Math.max(0, link.line - 1),
          Math.max(0, (link.column ?? 1) - 1),
          Math.max(0, link.line - 1),
          Math.max(0, (link.column ?? 1) - 1)
        )
      : undefined;
    await vscode.window.showTextDocument(doc, { selection });
  }
}
