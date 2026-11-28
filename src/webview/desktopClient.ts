import RFB from '@novnc/novnc';
import type {
  DesktopResizeMode,
  HostToWebviewMessage,
  WebviewToHostMessage,
} from '../types';

interface VsCodeWebviewApi {
  postMessage(message: WebviewToHostMessage): void;
  getState(): unknown;
  setState(state: unknown): void;
}

declare function acquireVsCodeApi(): VsCodeWebviewApi;

declare global {
  interface Window {
    __uoftasicInit?: {
      isMac: boolean;
      resizeMode: DesktopResizeMode;
      clipboardAutoSync: boolean;
      macCmdToCtrl: boolean;
      pdk: string;
      phase: string;
    };
    __uoftasicDesktop?: {
      getState(): {
        connected: boolean;
        resizeMode: DesktopResizeMode;
        clipboardAutoSync: boolean;
        macCmdToCtrl: boolean;
        canvasWidth: number;
        canvasHeight: number;
        desktopName: string;
        lastClipboardSent: string | null;
        lastClipboardReceived: string | null;
        reconnectAttempts: number;
      };
      sendClipboard(text: string): void;
      setResizeMode(mode: DesktopResizeMode): void;
      disconnect(): void;
      reconnect(): void;
    };
  }
}

// Acquire VS Code API when inside VS Code Webview; allow clean test harness fallback in Playwright
const vscode: VsCodeWebviewApi =
  typeof acquireVsCodeApi === 'function'
    ? acquireVsCodeApi()
    : {
        postMessage(msg: WebviewToHostMessage) {
          window.dispatchEvent(new CustomEvent('uoftasic:toHost', { detail: msg }));
        },
        getState() {
          return undefined;
        },
        setState() {
          return undefined;
        },
      };

const init = window.__uoftasicInit ?? {
  isMac: /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent),
  resizeMode: 'remote' as DesktopResizeMode,
  clipboardAutoSync: true,
  macCmdToCtrl: true,
  pdk: 'sky130A',
  phase: 'stopped',
};

const screenEl = document.getElementById('screen') as HTMLDivElement;
const statusDot = document.getElementById('status-dot') as HTMLSpanElement;
const statusText = document.getElementById('status-text') as HTMLSpanElement;
const pdkBadge = document.getElementById('pdk-badge') as HTMLSpanElement;
const resizeSelect = document.getElementById('resize-mode') as HTMLSelectElement;
const pasteBtn = document.getElementById('btn-sync-clipboard') as HTMLButtonElement;
const autoClipBtn = document.getElementById('btn-auto-clipboard') as HTMLButtonElement;
const macKeyBtn = document.getElementById('btn-mac-cmd') as HTMLButtonElement;
const reconnectBtn = document.getElementById('btn-reconnect') as HTMLButtonElement;
const overlayEl = document.getElementById('overlay') as HTMLDivElement;
const overlayTitle = document.getElementById('overlay-title') as HTMLHeadingElement;
const overlayDesc = document.getElementById('overlay-desc') as HTMLParagraphElement;
const overlayStartBtn = document.getElementById('overlay-start') as HTMLButtonElement;
const overlayReconnectBtn = document.getElementById('overlay-reconnect') as HTMLButtonElement;
const toastEl = document.getElementById('toast') as HTMLDivElement;

let rfb: RFB | null = null;
let currentWsUrl: string | null = null;
let currentPassword = 'abc123';
let connected = false;
let currentPhase = init.phase;
let resizeMode: DesktopResizeMode = init.resizeMode;
let clipboardAutoSync = init.clipboardAutoSync;
let macCmdToCtrl = init.macCmdToCtrl;
let desktopName = '';
let lastClipboardSent: string | null = null;
let lastClipboardReceived: string | null = null;
let reconnectTimer: number | null = null;
let reconnectAttempts = 0;
let toastTimer: number | null = null;
let lastClipRequestAt = 0;

// X11 keysyms for macOS Cmd->Ctrl ergonomics
const XK_Control_L = 0xffe3;
const XK_Shift_L = 0xffe1;
const MAC_MAPPED_KEYS: Record<string, number> = {
  a: 0x0061,
  c: 0x0063,
  f: 0x0066,
  s: 0x0073,
  v: 0x0076,
  w: 0x0077,
  x: 0x0078,
  y: 0x0079,
  z: 0x007a,
};

function showToast(msg: string): void {
  toastEl.textContent = msg;
  toastEl.classList.add('visible');
  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
  }
  toastTimer = window.setTimeout(() => {
    toastEl.classList.remove('visible');
    toastTimer = null;
  }, 2000);
}

function setStatusUi(
  state: 'connected' | 'connecting' | 'disconnected',
  label: string
): void {
  statusDot.className = `status-dot ${state}`;
  statusText.textContent = label;
}

function showOverlay(
  title: string,
  description: string,
  options?: { showStart?: boolean; showReconnect?: boolean }
): void {
  overlayTitle.textContent = title;
  overlayDesc.textContent = description;
  overlayStartBtn.style.display = options?.showStart ? 'inline-flex' : 'none';
  overlayReconnectBtn.style.display =
    options?.showReconnect === false ? 'none' : 'inline-flex';
  overlayEl.classList.remove('hidden');
}

function hideOverlay(): void {
  overlayEl.classList.add('hidden');
}

function updateToolbarState(): void {
  resizeSelect.value = resizeMode;
  autoClipBtn.classList.toggle('active', clipboardAutoSync);
  autoClipBtn.textContent = clipboardAutoSync
    ? 'Clipboard: Auto'
    : 'Clipboard: Manual';
  if (init.isMac) {
    macKeyBtn.style.display = 'inline-flex';
    macKeyBtn.classList.toggle('active', macCmdToCtrl);
    macKeyBtn.textContent = macCmdToCtrl ? 'Cmd→Ctrl: On' : 'Cmd→Ctrl: Off';
  } else {
    macKeyBtn.style.display = 'none';
  }
}

function applyResizeMode(mode: DesktopResizeMode): void {
  resizeMode = mode;
  resizeSelect.value = mode;
  if (!rfb) {
    return;
  }
  if (mode === 'remote') {
    rfb.scaleViewport = false;
    rfb.resizeSession = true;
    rfb.clipViewport = false;
  } else if (mode === 'scale') {
    rfb.resizeSession = false;
    rfb.scaleViewport = true;
    rfb.clipViewport = false;
  } else {
    rfb.resizeSession = false;
    rfb.scaleViewport = false;
    rfb.clipViewport = true;
  }
}

function clearReconnectTimer(): void {
  if (reconnectTimer !== null) {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function scheduleReconnect(): void {
  if (!currentWsUrl) {
    return;
  }
  if (currentPhase !== 'running' && currentPhase !== 'in-container') {
    return;
  }
  clearReconnectTimer();
  const delayMs = Math.min(1000 * Math.pow(2, reconnectAttempts), 5000);
  reconnectAttempts++;
  setStatusUi('connecting', `Reconnecting (${reconnectAttempts})...`);
  showOverlay(
    'Reconnecting to EDA Desktop...',
    `Attempt ${reconnectAttempts}. Waiting for noVNC service to respond.`,
    { showStart: false, showReconnect: true }
  );
  reconnectTimer = window.setTimeout(() => {
    reconnectTimer = null;
    if (currentWsUrl) {
      connectTo(currentWsUrl, currentPassword);
    }
  }, delayMs);
}

function teardownRfb(): void {
  if (rfb) {
    try {
      rfb.disconnect();
    } catch {
      // ignore teardown errors
    }
    rfb = null;
  }
  connected = false;
  screenEl.innerHTML = '';
}

function connectTo(wsUrl: string, password: string): void {
  clearReconnectTimer();
  teardownRfb();
  currentWsUrl = wsUrl;
  currentPassword = password;

  setStatusUi('connecting', 'Connecting...');
  showOverlay(
    'Connecting to EDA Desktop...',
    'Establishing VNC session inside VS Code.',
    { showStart: false, showReconnect: true }
  );

  try {
    const client = new RFB(screenEl, wsUrl, {
      shared: true,
      credentials: { password },
    });
    rfb = client;
    client.background = '#0d1117';
    client.focusOnClick = true;
    applyResizeMode(resizeMode);

    client.addEventListener('connect', () => {
      connected = true;
      reconnectAttempts = 0;
      setStatusUi('connected', 'Connected');
      hideOverlay();
      client.focus();
      vscode.postMessage({ type: 'connected' });
      // Immediately push current host clipboard on connect when auto-sync is on
      if (clipboardAutoSync) {
        requestHostClipboard(true);
      }
    });

    client.addEventListener('disconnect', (ev: Event) => {
      const detail = (ev as CustomEvent<{ clean: boolean }>).detail;
      const wasConnected = connected;
      connected = false;
      rfb = null;
      vscode.postMessage({
        type: 'disconnected',
        clean: detail?.clean,
        reason: detail?.clean ? 'Session closed' : 'Connection lost',
      });
      if (currentPhase === 'running' || currentPhase === 'in-container') {
        scheduleReconnect();
      } else {
        setStatusUi('disconnected', 'Stopped');
        showOverlay(
          'EDA Workbench Stopped',
          wasConnected
            ? 'The container stopped. Start it again to resume your EDA desktop.'
            : 'Start the workbench container to open the EDA desktop.',
          { showStart: true, showReconnect: false }
        );
      }
    });

    client.addEventListener('credentialsrequired', () => {
      if (currentPassword) {
        client.sendCredentials({ password: currentPassword });
      }
    });

    client.addEventListener('securityfailure', (ev: Event) => {
      const detail = (ev as CustomEvent<{ status: number; reason?: string }>).detail;
      setStatusUi('disconnected', 'Auth failed');
      showOverlay(
        'VNC Authentication Failed',
        detail?.reason || 'Check uoftasic.vncPassword matches the running container.',
        { showStart: true, showReconnect: true }
      );
    });

    client.addEventListener('desktopname', (ev: Event) => {
      const detail = (ev as CustomEvent<{ name: string }>).detail;
      desktopName = detail?.name ?? '';
    });

    client.addEventListener('clipboard', (ev: Event) => {
      const detail = (ev as CustomEvent<{ text: string }>).detail;
      const text = detail?.text ?? '';
      if (!text) {
        return;
      }
      lastClipboardReceived = text;
      vscode.postMessage({ type: 'clipboardFromDesktop', text });
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setStatusUi('disconnected', 'Error');
    showOverlay('Unable to Connect', msg, {
      showStart: true,
      showReconnect: true,
    });
  }
}

function requestHostClipboard(force: boolean = false): void {
  const now = Date.now();
  if (!force && now - lastClipRequestAt < 250) {
    return;
  }
  lastClipRequestAt = now;
  vscode.postMessage({
    type: 'requestHostClipboard',
    enabled: force,
  });
}

function pushClipboardToRfb(text: string): void {
  if (!rfb || !connected || !text) {
    return;
  }
  lastClipboardSent = text;
  rfb.clipboardPasteFrom(text);
}

// --- Bidirectional clipboard triggers ---
window.addEventListener('focus', () => {
  if (connected && clipboardAutoSync) {
    requestHostClipboard(false);
  }
});

screenEl.addEventListener('pointerdown', () => {
  if (connected && clipboardAutoSync) {
    requestHostClipboard(false);
  }
});

window.addEventListener('paste', (ev: ClipboardEvent) => {
  if (!connected || !rfb) {
    return;
  }
  const text = ev.clipboardData?.getData('text/plain');
  if (text) {
    pushClipboardToRfb(text);
  }
});

// --- macOS Cmd->Ctrl ergonomics & stray Super_L suppression ---
window.addEventListener(
  'keydown',
  (ev: KeyboardEvent) => {
    if (!connected || !rfb) {
      return;
    }
    // Don't hijack typing inside toolbar dropdowns
    const target = ev.target as HTMLElement | null;
    if (target && (target.tagName === 'SELECT' || target.tagName === 'INPUT')) {
      return;
    }

    // Before Ctrl+V or Ctrl+Shift+V reaches X11, ensure latest host clipboard is synced
    if (
      ev.ctrlKey &&
      !ev.metaKey &&
      ev.key.toLowerCase() === 'v' &&
      clipboardAutoSync
    ) {
      requestHostClipboard(false);
    }

    if (!init.isMac || !macCmdToCtrl) {
      return;
    }

    // Suppress bare Meta (Command) press on macOS so Cmd+Tab doesn't trigger XFCE Start menu
    if (ev.key === 'Meta' || ev.code === 'MetaLeft' || ev.code === 'MetaRight') {
      ev.preventDefault();
      ev.stopPropagation();
      return;
    }

    if (ev.metaKey && !ev.ctrlKey && !ev.altKey) {
      const lower = ev.key.toLowerCase();
      const keysym = MAC_MAPPED_KEYS[lower];
      if (keysym !== undefined) {
        ev.preventDefault();
        ev.stopPropagation();

        const fireChord = (): void => {
          if (!rfb || !connected) {
            return;
          }
          rfb.sendKey(XK_Control_L, 'ControlLeft', true);
          if (ev.shiftKey) {
            rfb.sendKey(XK_Shift_L, 'ShiftLeft', true);
          }
          rfb.sendKey(keysym, ev.code, true);
          rfb.sendKey(keysym, ev.code, false);
          if (ev.shiftKey) {
            rfb.sendKey(XK_Shift_L, 'ShiftLeft', false);
          }
          rfb.sendKey(XK_Control_L, 'ControlLeft', false);
        };

        if (lower === 'v' && clipboardAutoSync) {
          // Request fresh clipboard from extension host first, then fire Ctrl+V / Ctrl+Shift+V
          requestHostClipboard(true);
          window.setTimeout(fireChord, 50);
        } else {
          fireChord();
        }
      }
    }
  },
  true
);

window.addEventListener(
  'keyup',
  (ev: KeyboardEvent) => {
    if (!connected || !rfb || !init.isMac || !macCmdToCtrl) {
      return;
    }
    if (ev.key === 'Meta' || ev.code === 'MetaLeft' || ev.code === 'MetaRight') {
      ev.preventDefault();
      ev.stopPropagation();
    }
  },
  true
);

// --- ResizeObserver to ensure smooth live resize when dragging VS Code split panes ---
let resizeDebounce: number | null = null;
const ro = new ResizeObserver(() => {
  if (!connected || !rfb || resizeMode !== 'remote') {
    return;
  }
  if (resizeDebounce !== null) {
    window.clearTimeout(resizeDebounce);
  }
  resizeDebounce = window.setTimeout(() => {
    resizeDebounce = null;
    // Trigger noVNC's internal window resize handler cleanly
    window.dispatchEvent(new Event('resize'));
  }, 120);
});
ro.observe(screenEl);

// --- Toolbar & Overlay Controls ---
resizeSelect.addEventListener('change', () => {
  const mode = resizeSelect.value as DesktopResizeMode;
  applyResizeMode(mode);
  vscode.postMessage({ type: 'resizeModeChanged', resizeMode: mode });
  showToast(
    mode === 'remote'
      ? 'Live desktop resize enabled'
      : mode === 'scale'
        ? 'Scale-to-fit mode enabled'
        : '1:1 native pixel mode enabled'
  );
});

pasteBtn.addEventListener('click', () => {
  requestHostClipboard(true);
  showToast('Pushed laptop clipboard to EDA desktop');
});

autoClipBtn.addEventListener('click', () => {
  clipboardAutoSync = !clipboardAutoSync;
  updateToolbarState();
  vscode.postMessage({
    type: 'clipboardAutoSyncChanged',
    enabled: clipboardAutoSync,
  });
  showToast(
    clipboardAutoSync
      ? 'Automatic clipboard sync enabled'
      : 'Automatic clipboard sync paused'
  );
});

macKeyBtn.addEventListener('click', () => {
  macCmdToCtrl = !macCmdToCtrl;
  updateToolbarState();
  vscode.postMessage({
    type: 'macCmdToCtrlChanged',
    enabled: macCmdToCtrl,
  });
  showToast(
    macCmdToCtrl
      ? 'macOS Cmd→Ctrl shortcuts enabled'
      : 'macOS Cmd→Ctrl shortcuts disabled'
  );
});

reconnectBtn.addEventListener('click', () => {
  reconnectAttempts = 0;
  if (currentWsUrl) {
    connectTo(currentWsUrl, currentPassword);
  } else {
    vscode.postMessage({ type: 'requestReconnect' });
  }
});

overlayReconnectBtn.addEventListener('click', () => {
  reconnectAttempts = 0;
  if (currentWsUrl) {
    connectTo(currentWsUrl, currentPassword);
  } else {
    vscode.postMessage({ type: 'requestReconnect' });
  }
});

overlayStartBtn.addEventListener('click', () => {
  vscode.postMessage({ type: 'requestStartContainer' });
});

document.querySelectorAll<HTMLButtonElement>('[data-launch]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const tool = btn.dataset.launch as
      | 'xschem'
      | 'klayout'
      | 'magic'
      | 'terminal';
    if (tool === 'terminal') {
      vscode.postMessage({ type: 'openTerminal' });
    } else if (tool) {
      vscode.postMessage({ type: 'launchTool', tool });
    }
  });
});

// --- Messages from Extension Host ---
window.addEventListener('message', (event: MessageEvent<HostToWebviewMessage>) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') {
    return;
  }

  switch (msg.type) {
    case 'connect':
      if (msg.pdk) {
        pdkBadge.textContent = `PDK: ${msg.pdk}`;
      }
      if (msg.resizeMode) {
        resizeMode = msg.resizeMode;
      }
      if (typeof msg.clipboardAutoSync === 'boolean') {
        clipboardAutoSync = msg.clipboardAutoSync;
      }
      if (typeof msg.macCmdToCtrl === 'boolean') {
        macCmdToCtrl = msg.macCmdToCtrl;
      }
      currentPhase = msg.phase || 'running';
      updateToolbarState();
      if (msg.wsUrl) {
        reconnectAttempts = 0;
        connectTo(msg.wsUrl, msg.password || currentPassword);
      }
      break;

    case 'disconnect':
      clearReconnectTimer();
      currentPhase = msg.phase || 'stopped';
      currentWsUrl = null;
      teardownRfb();
      setStatusUi('disconnected', 'Stopped');
      showOverlay(
        'EDA Workbench Stopped',
        msg.message || 'Start the workbench container to launch the EDA desktop.',
        { showStart: true, showReconnect: false }
      );
      break;

    case 'status':
      if (msg.pdk) {
        pdkBadge.textContent = `PDK: ${msg.pdk}`;
      }
      if (msg.phase) {
        currentPhase = msg.phase;
        if (
          msg.phase === 'pulling' ||
          msg.phase === 'starting' ||
          msg.phase === 'configuring'
        ) {
          setStatusUi('connecting', msg.phase);
          showOverlay(
            msg.phase === 'pulling'
              ? 'Pulling IIC-OSIC-TOOLS Image...'
              : msg.phase === 'configuring'
                ? 'Configuring EDA Desktop...'
                : 'Starting Workbench Container...',
            msg.message || 'This may take a moment on first launch.',
            { showStart: false, showReconnect: false }
          );
        } else if (msg.phase === 'error') {
          setStatusUi('disconnected', 'Error');
          showOverlay(
            'Workbench Error',
            msg.message || 'Check the UofT ASIC Workbench output log for details.',
            { showStart: true, showReconnect: true }
          );
        }
      }
      break;

    case 'clipboardFromHost':
      if (typeof msg.text === 'string' && msg.text.length > 0) {
        pushClipboardToRfb(msg.text);
      }
      break;

    case 'setResizeMode':
      if (msg.resizeMode) {
        applyResizeMode(msg.resizeMode);
      }
      break;

    case 'setClipboardAutoSync':
      if (typeof msg.clipboardAutoSync === 'boolean') {
        clipboardAutoSync = msg.clipboardAutoSync;
        updateToolbarState();
      }
      break;

    case 'setMacCmdToCtrl':
      if (typeof msg.macCmdToCtrl === 'boolean') {
        macCmdToCtrl = msg.macCmdToCtrl;
        updateToolbarState();
      }
      break;

    case 'toast':
      if (msg.message) {
        showToast(msg.message);
      }
      break;
  }
});

// Expose inspection API for automated E2E tests
window.__uoftasicDesktop = {
  getState() {
    const canvas = screenEl.querySelector('canvas');
    return {
      connected,
      resizeMode,
      clipboardAutoSync,
      macCmdToCtrl,
      canvasWidth: canvas?.width ?? 0,
      canvasHeight: canvas?.height ?? 0,
      desktopName,
      lastClipboardSent,
      lastClipboardReceived,
      reconnectAttempts,
    };
  },
  sendClipboard(text: string) {
    pushClipboardToRfb(text);
  },
  setResizeMode(mode: DesktopResizeMode) {
    applyResizeMode(mode);
  },
  disconnect() {
    teardownRfb();
  },
  reconnect() {
    if (currentWsUrl) {
      connectTo(currentWsUrl, currentPassword);
    }
  },
};

// Initial UI setup
pdkBadge.textContent = `PDK: ${init.pdk}`;
updateToolbarState();
setStatusUi('disconnected', 'Waiting');
vscode.postMessage({ type: 'ready' });
