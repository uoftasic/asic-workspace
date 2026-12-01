import * as crypto from 'node:crypto';
import * as vscode from 'vscode';
import { ClipboardBridge } from './clipboardBridge';
import type { ContainerManager } from './containerManager';
import {
  connectSrc,
  localWsEndpoint,
  type WsEndpoint,
  wsEndpointFromExternalUri,
  wsUrl,
} from './desktopEndpoint';
import { PDK_SWITCH_SCOPE } from './pdk';
import type {
  DesktopResizeMode,
  HostToWebviewMessage,
  WebviewToHostMessage,
  WorkbenchStatus,
} from './types';

export interface DesktopPanelCallbacks {
  onRequestStartContainer: () => Promise<void>;
  onOpenTerminal: () => Promise<void>;
  onLaunchTool: (tool: 'xschem' | 'klayout' | 'magic' | 'surfer') => Promise<void>;
  onSettingsChanged?: (patch: {
    resizeMode?: DesktopResizeMode;
    clipboardAutoSync?: boolean;
    macCmdToCtrl?: boolean;
  }) => void;
}

export class DesktopPanelManager implements vscode.Disposable {
  public static readonly viewType = 'uoftasic.edaDesktop';

  private panel: vscode.WebviewPanel | undefined;
  private panelReady = false;
  private proxyPort: number | undefined;
  /** Where the webview dials the proxy; see desktopEndpoint.ts. */
  private wsEndpoint: WsEndpoint | undefined;
  private proxyPortOfEndpoint: number | undefined;
  private lastConnectedPort: number | undefined;
  private readonly clipboardBridge: ClipboardBridge;
  private readonly statusListener: (status: WorkbenchStatus) => void;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly manager: ContainerManager,
    private readonly callbacks: DesktopPanelCallbacks,
    private readonly log: (line: string) => void
  ) {
    const settings = manager.getSettings();
    this.clipboardBridge = new ClipboardBridge(
      {
        readText: async () => vscode.env.clipboard.readText(),
        writeText: async (text: string) => vscode.env.clipboard.writeText(text),
      },
      (text: string) => this.postMessage({ type: 'clipboardFromHost', text }),
      settings.clipboardAutoSync
    );

    this.statusListener = (status: WorkbenchStatus) => {
      this.handleStatusUpdate(status);
    };
    this.manager.on('status', this.statusListener);
  }

  isOpen(): boolean {
    return Boolean(this.panel);
  }

  async openOrReveal(column: vscode.ViewColumn = vscode.ViewColumn.Beside): Promise<void> {
    this.proxyPort = await this.manager.ensureProxyPort();
    this.wsEndpoint = await this.resolveWsEndpoint(this.proxyPort);

    if (this.panel) {
      this.panel.reveal(column, false);
      this.syncConnectionState();
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      DesktopPanelManager.viewType,
      'EDA Desktop',
      column,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [
          vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview'),
          vscode.Uri.joinPath(this.extensionUri, 'media'),
        ],
        portMapping: [
          {
            webviewPort: this.proxyPort,
            extensionHostPort: this.proxyPort,
          },
        ],
      }
    );

    panel.iconPath = vscode.Uri.joinPath(this.extensionUri, 'media', 'activity-icon.svg');
    this.panel = panel;
    this.panelReady = false;
    this.lastConnectedPort = undefined;

    panel.webview.html = this.buildHtml(panel.webview, this.wsEndpoint);

    panel.webview.onDidReceiveMessage(
      (msg: WebviewToHostMessage) => {
        void this.handleWebviewMessage(msg);
      },
      undefined,
      this.disposables
    );

    panel.onDidChangeViewState(
      (e) => {
        if (e.webviewPanel.active && this.clipboardBridge.isAutoSyncEnabled()) {
          void this.clipboardBridge.syncHostToDesktop(false);
        }
      },
      undefined,
      this.disposables
    );

    panel.onDidDispose(
      () => {
        this.panel = undefined;
        this.panelReady = false;
        this.lastConnectedPort = undefined;
        this.clipboardBridge.reset();
      },
      undefined,
      this.disposables
    );
  }

  applySettings(): void {
    const s = this.manager.getSettings();
    this.clipboardBridge.setAutoSyncEnabled(s.clipboardAutoSync);
    this.postMessage({ type: 'setResizeMode', resizeMode: s.resizeMode });
    this.postMessage({
      type: 'setClipboardAutoSync',
      clipboardAutoSync: s.clipboardAutoSync,
    });
    this.postMessage({ type: 'setMacCmdToCtrl', macCmdToCtrl: s.macCmdToCtrl });
  }

  notifyToast(message: string): void {
    this.postMessage({ type: 'toast', message });
  }

  private handleStatusUpdate(status: WorkbenchStatus): void {
    if (!this.panel || !this.panelReady) {
      return;
    }

    if (
      (status.phase === 'running' || status.phase === 'in-container') &&
      status.noVncPort &&
      this.proxyPort
    ) {
      if (this.lastConnectedPort !== status.noVncPort) {
        this.lastConnectedPort = status.noVncPort;
        this.postConnect(status);
      } else {
        this.postMessage({
          type: 'status',
          phase: status.phase,
          pdk: status.activePdk,
          runtime: status.runtime,
          noVncUrl: status.noVncUrl,
        });
      }
    } else if (status.phase === 'in-container') {
      // The Dev Container is up but its desktop isn't answering yet; the
      // manager keeps looking and sends a status update when it does.
      this.postMessage({
        type: 'status',
        phase: 'configuring',
        pdk: status.activePdk,
        message: 'Waiting for the EDA desktop in this container to start...',
      });
    } else if (status.phase === 'stopped') {
      this.lastConnectedPort = undefined;
      this.postMessage({
        type: 'disconnect',
        phase: 'stopped',
        pdk: status.activePdk,
        message: 'The workbench container is stopped. Click below to start it.',
      });
    } else {
      this.postMessage({
        type: 'status',
        phase: status.phase,
        pdk: status.activePdk,
        message: status.lastError,
      });
    }
  }

  private syncConnectionState(): void {
    if (!this.panel || !this.panelReady) {
      return;
    }
    const status = this.manager.getStatus();
    if (
      (status.phase === 'running' || status.phase === 'in-container') &&
      status.noVncPort &&
      this.proxyPort
    ) {
      this.lastConnectedPort = status.noVncPort;
      this.postConnect(status);
    } else {
      this.handleStatusUpdate(status);
    }
  }

  private postConnect(status: WorkbenchStatus): void {
    if (!this.proxyPort) {
      return;
    }
    const settings = this.manager.getSettings();
    this.postMessage({
      type: 'connect',
      wsUrl: wsUrl(this.wsEndpoint ?? localWsEndpoint(this.proxyPort)),
      password: status.vncPassword,
      phase: status.phase,
      pdk: status.activePdk,
      resizeMode: settings.resizeMode,
      clipboardAutoSync: this.clipboardBridge.isAutoSyncEnabled(),
      macCmdToCtrl: settings.macCmdToCtrl,
      runtime: status.runtime,
      noVncUrl: status.noVncUrl,
    });
  }

  private async handleWebviewMessage(msg: WebviewToHostMessage): Promise<void> {
    switch (msg.type) {
      case 'ready':
        this.panelReady = true;
        this.syncConnectionState();
        break;

      case 'connected':
        this.log('[Desktop] Connected to noVNC session.');
        break;

      case 'disconnected':
        this.log(`[Desktop] Disconnected (${msg.reason || 'unknown'}).`);
        // Immediately verify container health in case it was stopped/killed externally
        void this.manager.checkHealthOnce();
        break;

      case 'clipboardFromDesktop':
        if (typeof msg.text === 'string') {
          const res = await this.clipboardBridge.handleDesktopClipboard(msg.text);
          if (res.written) {
            this.notifyToast('Copied from EDA desktop to laptop clipboard');
          }
        }
        break;

      case 'requestHostClipboard': {
        const force = Boolean(msg.enabled);
        try {
          await this.clipboardBridge.syncHostToDesktop(force);
        } catch (err) {
          this.log(
            `[Desktop] Could not read the laptop clipboard: ${err instanceof Error ? err.message : String(err)}`
          );
        } finally {
          // A paste in the webview waits for this answer. Send it every time,
          // also when nothing was pushed, and after the clipboard text.
          if (typeof msg.requestId === 'number') {
            this.postMessage({ type: 'hostClipboardDone', requestId: msg.requestId });
          }
        }
        break;
      }

      case 'requestReconnect':
        await this.manager.refresh();
        this.syncConnectionState();
        break;

      case 'requestStartContainer':
        await this.callbacks.onRequestStartContainer();
        break;

      case 'resizeModeChanged':
        if (msg.resizeMode) {
          this.callbacks.onSettingsChanged?.({ resizeMode: msg.resizeMode });
        }
        break;

      case 'clipboardAutoSyncChanged':
        if (typeof msg.enabled === 'boolean') {
          this.clipboardBridge.setAutoSyncEnabled(msg.enabled);
          this.callbacks.onSettingsChanged?.({ clipboardAutoSync: msg.enabled });
        }
        break;

      case 'macCmdToCtrlChanged':
        if (typeof msg.enabled === 'boolean') {
          this.callbacks.onSettingsChanged?.({ macCmdToCtrl: msg.enabled });
        }
        break;

      case 'openTerminal':
        await this.callbacks.onOpenTerminal();
        break;

      case 'launchTool':
        if (msg.tool && msg.tool !== 'terminal') {
          await this.callbacks.onLaunchTool(msg.tool);
        }
        break;

      case 'log':
        if (msg.message) {
          this.log(`[Webview:${msg.level || 'info'}] ${msg.message}`);
        }
        break;
    }
  }

  private postMessage(msg: HostToWebviewMessage): Thenable<boolean> | undefined {
    return this.panel?.webview.postMessage(msg);
  }

  /**
   * The address the webview dials for the proxy. In a remote window
   * asExternalUri forwards the proxy port to the user's computer; see
   * desktopEndpoint.ts. The proxy port doesn't change while the extension
   * runs, so the result is reused.
   */
  private async resolveWsEndpoint(proxyPort: number): Promise<WsEndpoint> {
    const local = localWsEndpoint(proxyPort);
    if (!vscode.env.remoteName) {
      return local;
    }
    if (this.wsEndpoint && this.proxyPortOfEndpoint === proxyPort) {
      return this.wsEndpoint;
    }
    try {
      const external = await vscode.env.asExternalUri(
        vscode.Uri.parse(`http://127.0.0.1:${proxyPort}/`)
      );
      const endpoint = wsEndpointFromExternalUri(external, proxyPort);
      this.proxyPortOfEndpoint = proxyPort;
      this.log(
        `[Desktop] Remote window (${vscode.env.remoteName}): the desktop proxy on port ${proxyPort} is reachable from this computer at ${endpoint.scheme}://${endpoint.authority}`
      );
      return endpoint;
    } catch (err) {
      this.log(
        `[Desktop] Could not forward the desktop proxy port ${proxyPort}: ${err instanceof Error ? err.message : String(err)}`
      );
      return local;
    }
  }

  private buildHtml(webview: vscode.Webview, endpoint: WsEndpoint): string {
    const nonce = crypto.randomBytes(16).toString('base64');
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview', 'desktop.js')
    );
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'media', 'desktop.css')
    );

    const status = this.manager.getStatus();
    const settings = this.manager.getSettings();
    const initJson = JSON.stringify({
      isMac: process.platform === 'darwin',
      resizeMode: settings.resizeMode,
      clipboardAutoSync: settings.clipboardAutoSync,
      macCmdToCtrl: settings.macCmdToCtrl,
      pdk: status.activePdk,
      phase: status.phase,
    }).replace(/</g, '\\u003c');

    const csp = [
      "default-src 'none'",
      `img-src ${webview.cspSource} data: blob:`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `script-src 'nonce-${nonce}'`,
      connectSrc(endpoint, Boolean(vscode.env.remoteName)),
    ].join('; ');

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>UofT ASIC EDA Desktop</title>
  <link rel="stylesheet" href="${styleUri}" />
</head>
<body>
  <div id="app">
    <div id="toolbar">
      <div class="toolbar-group">
        <span class="status-pill">
          <span id="status-dot" class="status-dot disconnected"></span>
          <span id="status-text">Waiting</span>
        </span>
        <span id="pdk-badge" class="badge" title="${PDK_SWITCH_SCOPE}">PDK: ${status.activePdk}</span>
        <button class="tb-btn" data-launch="xschem" title="Launch XSchem schematic editor">XSchem</button>
        <button class="tb-btn" data-launch="klayout" title="Launch KLayout GDS viewer/editor">KLayout</button>
        <button class="tb-btn" data-launch="magic" title="Launch Magic layout editor">Magic</button>
        <button class="tb-btn" data-launch="terminal" title="Open container terminal in VS Code">Shell</button>
      </div>
      <div class="toolbar-group">
        <select id="resize-mode" class="tb-select" title="Desktop sizing mode">
          <option value="remote">Live Resize</option>
          <option value="scale">Scale to Fit</option>
          <option value="none">1:1 Native</option>
        </select>
        <button id="btn-sync-clipboard" class="tb-btn" title="Push laptop clipboard into the EDA desktop immediately">Sync Clipboard</button>
        <button id="btn-auto-clipboard" class="tb-btn active" title="Toggle automatic bidirectional clipboard sync">Clipboard: Auto</button>
        <button id="btn-mac-cmd" class="tb-btn active" title="Map macOS Cmd+C/V/X/Z/A/S to Ctrl inside EDA tools">Cmd→Ctrl: On</button>
        <button id="btn-reconnect" class="tb-btn" title="Reconnect to the EDA desktop">Reconnect</button>
      </div>
    </div>

    <div id="viewport-wrapper">
      <div id="screen" tabindex="0"></div>
      <div id="overlay">
        <div class="overlay-card">
          <h2 id="overlay-title">UofT ASIC EDA Desktop</h2>
          <p id="overlay-desc">Start the workbench container to connect to the embedded Linux EDA desktop.</p>
          <div class="overlay-actions">
            <button id="overlay-start" class="tb-btn primary">Start Workbench</button>
            <button id="overlay-reconnect" class="tb-btn">Reconnect</button>
          </div>
        </div>
      </div>
      <div id="toast" role="status" aria-live="polite"></div>
    </div>
  </div>

  <script nonce="${nonce}">window.__uoftasicInit = ${initJson};</script>
  <script type="module" nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }

  dispose(): void {
    this.manager.off('status', this.statusListener);
    if (this.panel) {
      this.panel.dispose();
      this.panel = undefined;
    }
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables.length = 0;
  }
}
