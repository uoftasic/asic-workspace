import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { ExtensionApi } from '../../../src/extension';
import { ContainerTerminalLinkProvider } from '../../../src/terminalProfile';

describe('UofT ASIC Workbench — Real VS Code Extension Host Tests', () => {
  let api: ExtensionApi;

  before(async () => {
    const ext = vscode.extensions.getExtension<ExtensionApi>(
      'uoftasic.uoft-asic-workbench'
    );
    assert.ok(ext, 'Extension uoftasic.uoft-asic-workbench should be discovered by VS Code');
    api = await ext.activate();
    assert.ok(api, 'Extension activation should return ExtensionApi');
  });

  it('registers all expected workbench, tool, PDK, and course module commands', async () => {
    const allCommands = await vscode.commands.getCommands(true);
    const expected = [
      'uoftasic.startWorkbench',
      'uoftasic.stopWorkbench',
      'uoftasic.restartWorkbench',
      'uoftasic.openDesktop',
      'uoftasic.openTerminal',
      'uoftasic.switchPdk',
      'uoftasic.selectRuntime',
      'uoftasic.runSmokeTest',
      'uoftasic.fixLineEndings',
      'uoftasic.cloneWorkspace',
      'uoftasic.showLogs',
      'uoftasic.refresh',
      'uoftasic.launchXschem',
      'uoftasic.launchKlayout',
      'uoftasic.launchMagic',
      'uoftasic.launchSurfer',
      'uoftasic.openInXschem',
      'uoftasic.openInKlayout',
      'uoftasic.openInMagic',
      'uoftasic.openInSurfer',
      'uoftasic.simulateNgspice',
      'uoftasic.runInContainer',
      'uoftasic.addModule',
      'uoftasic.openModuleTerminal',
      'uoftasic.revealModule',
      'uoftasic.openCourseDocs',
    ];
    for (const cmd of expected) {
      assert.ok(
        allCommands.includes(cmd),
        `Expected command "${cmd}" to be registered in VS Code`
      );
    }
  });

  it('detects the uoftasic/workspace folder and pins image tag from pdk/volare.lock', () => {
    const status = api.getStatus();
    assert.strictEqual(status.workspaceKind, 'uoftasic');
    assert.ok(
      status.imageRef.includes('2026.11'),
      `Expected imageRef to include 2026.11 from volare.lock, got ${status.imageRef}`
    );
    assert.strictEqual(status.activePdk, 'sky130A');
  });

  it('switches active PDK across all 2026.11 open PDKs and restores sky130A', async () => {
    for (const pdk of ['ihp-sg13g2', 'ihp-sg13cmos5l', 'gf180mcuD', 'asap7', 'ics55', 'sky130A']) {
      await vscode.commands.executeCommand('uoftasic.switchPdk', pdk);
      assert.strictEqual(
        api.getStatus().activePdk,
        pdk,
        `Active PDK should switch to ${pdk}`
      );
    }
  });

  it('creates and disposes the EDA Desktop Webview Panel with an active loopback proxy port', async () => {
    assert.strictEqual(api.desktopPanel.isOpen(), false);
    await api.desktopPanel.openOrReveal(vscode.ViewColumn.Beside);
    assert.strictEqual(api.desktopPanel.isOpen(), true);
    const proxyPort = api.manager.getProxyPort();
    assert.ok(
      proxyPort && proxyPort > 1024,
      `Expected active proxy port > 1024, got ${proxyPort}`
    );

    // Triggering showLogs and fixLineEndings should execute cleanly
    await vscode.commands.executeCommand('uoftasic.showLogs');
    await vscode.commands.executeCommand('uoftasic.fixLineEndings');

    // Close Webview editor cleanly
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
  });

  it('resolves /foss/designs terminal links to real files in the open workspace', () => {
    const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    assert.ok(wsRoot, 'Expected workspace folder to be open');
    assert.ok(fs.existsSync(path.join(wsRoot, 'README.md')));

    const provider = new ContainerTerminalLinkProvider(() => wsRoot);
    const links = provider.provideTerminalLinks({
      line: 'Check /foss/designs/README.md:5:2 for details',
      terminal: {} as vscode.Terminal,
    });
    assert.strictEqual(links.length, 1);
    assert.strictEqual(links[0].hostPath, path.join(wsRoot, 'README.md'));
    assert.strictEqual(links[0].line, 5);
    assert.strictEqual(links[0].column, 2);
  });
});
