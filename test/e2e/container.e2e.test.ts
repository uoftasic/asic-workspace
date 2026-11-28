/// <reference lib="dom" />
import * as fs from 'node:fs';

declare global {
  interface Window {
    __uoftasicDesktop?: {
      getState(): {
        connected: boolean;
        resizeMode: string;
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
    };
  }
}
import * as http from 'node:http';
import * as path from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/config';
import { ContainerManager } from '../../src/containerManager';
import { findCrlfFiles, fixCrlfInFiles } from '../../src/lineEndings';
import { buildPdkInitSnippet, DEFAULT_2026_08_PDKS } from '../../src/pdk';
import { AppleContainerRuntime } from '../../src/runtimes/appleContainerRuntime';
import { NodeCommandRunner } from '../../src/runtimes/execUtil';
import { runSmokeTest } from '../../src/smokeTest';
import {
  buildKlayoutCommand,
  buildMagicCommand,
  buildXschemCommand,
} from '../../src/toolCommands';

const TEST_CONTAINER_NAME = 'asic-edu-osic-e2e-test';
const EXT_ROOT = path.resolve(__dirname, '../..');
const WORKSPACE_ROOT =
  process.env.UOFTASIC_WORKSPACE_PATH || path.resolve(__dirname, '../../../workspace');

/**
 * Tiny local HTTP harness that serves the EXACT bundled Webview client (`dist/webview/desktop.js`)
 * and `media/desktop.css` so Playwright can exercise real RFB, live resize, and clipboard sync.
 */
function startWebviewHarnessServer(): Promise<{
  server: http.Server;
  port: number;
}> {
  return new Promise((resolve, reject) => {
    const css = fs.readFileSync(path.join(EXT_ROOT, 'media', 'desktop.css'), 'utf8');
    const js = fs.readFileSync(path.join(EXT_ROOT, 'dist', 'webview', 'desktop.js'), 'utf8');
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>E2E noVNC Harness</title>
  <link rel="stylesheet" href="/desktop.css" />
</head>
<body>
  <div id="app">
    <div id="toolbar">
      <div class="toolbar-group">
        <span class="status-pill"><span id="status-dot" class="status-dot"></span><span id="status-text">Waiting</span></span>
        <span id="pdk-badge" class="badge">PDK: sky130A</span>
        <button class="tb-btn" data-launch="xschem">XSchem</button>
        <button class="tb-btn" data-launch="klayout">KLayout</button>
        <button class="tb-btn" data-launch="magic">Magic</button>
        <button class="tb-btn" data-launch="terminal">Shell</button>
      </div>
      <div class="toolbar-group">
        <select id="resize-mode" class="tb-select">
          <option value="remote">Live Resize</option>
          <option value="scale">Scale to Fit</option>
          <option value="none">1:1 Native</option>
        </select>
        <button id="btn-sync-clipboard" class="tb-btn">Sync Clipboard</button>
        <button id="btn-auto-clipboard" class="tb-btn active">Clipboard: Auto</button>
        <button id="btn-mac-cmd" class="tb-btn active">Cmd→Ctrl: On</button>
        <button id="btn-reconnect" class="tb-btn">Reconnect</button>
      </div>
    </div>
    <div id="viewport-wrapper">
      <div id="screen" tabindex="0"></div>
      <div id="overlay">
        <div class="overlay-card">
          <h2 id="overlay-title">Waiting</h2>
          <p id="overlay-desc"></p>
          <div class="overlay-actions">
            <button id="overlay-start" class="tb-btn primary">Start</button>
            <button id="overlay-reconnect" class="tb-btn">Reconnect</button>
          </div>
        </div>
      </div>
      <div id="toast"></div>
    </div>
  </div>
  <script>
    window.__uoftasicInit = {
      isMac: true,
      resizeMode: 'remote',
      clipboardAutoSync: true,
      macCmdToCtrl: true,
      pdk: 'sky130A',
      phase: 'running'
    };
    window.__e2eMessages = [];
    window.addEventListener('uoftasic:toHost', (ev) => {
      window.__e2eMessages.push(ev.detail);
    });
  </script>
  <script type="module" src="/desktop.js"></script>
</body>
</html>`;

    const srv = http.createServer((req, res) => {
      if (req.url === '/desktop.css') {
        res.writeHead(200, { 'Content-Type': 'text/css' });
        res.end(css);
      } else if (req.url === '/desktop.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript' });
        res.end(js);
      } else {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(html);
      }
    });
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Harness listen failed'));
        return;
      }
      resolve({ server: srv, port: addr.port });
    });
  });
}

async function waitForCondition(
  fn: () => Promise<boolean>,
  timeoutMs: number = 20000,
  pollMs: number = 500
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) {
      return true;
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
  return false;
}

describe('Live E2E: Real IIC-OSIC-TOOLS 2026.08 Container + Real noVNC Webview', () => {
  const runner = new NodeCommandRunner();
  const runtime = new AppleContainerRuntime(runner);
  let manager: ContainerManager;
  let harness: { server: http.Server; port: number } | undefined;
  let browser: Browser | undefined;

  const testSettings = {
    ...DEFAULT_SETTINGS,
    runtime: 'container' as const,
    containerName: TEST_CONTAINER_NAME,
    hostPort: 0,
    vncPassword: 'e2epassword',
    vncResolution: '1280x800',
    appleMemory: '4g',
    appleCpus: 4,
  };

  beforeAll(async () => {
    // Clean up any leftover test container from a previous aborted run
    await runtime.removeContainer(TEST_CONTAINER_NAME).catch(() => undefined);
    manager = new ContainerManager(testSettings, WORKSPACE_ROOT, {
      runner,
      healthIntervalMs: 0,
      readinessTimeoutMs: 90000,
      log: (line) => console.log(`[E2E] ${line}`),
    });
  });

  afterAll(async () => {
    if (browser) {
      await browser.close().catch(() => undefined);
    }
    if (harness) {
      harness.server.close();
    }
    manager?.dispose();
    await runtime.removeContainer(TEST_CONTAINER_NAME).catch(() => undefined);
  });

  it('starts real hpretl/iic-osic-tools:2026.08 container, waits for X11/noVNC, and disables SendPrimary (workspace#7)', async () => {
    const status = await manager.ensureRunning();
    expect(status.phase).toBe('running');
    expect(status.runtime).toBe('container');
    expect(status.noVncPort).toBeGreaterThan(1024);
    expect(status.mountMismatch).toBe(false);
    expect(status.availablePdks).toEqual(
      expect.arrayContaining(DEFAULT_2026_08_PDKS)
    );

    // Verify TigerVNC SendPrimary=0 was applied cleanly with NO autocutsel / vncconfig GUI daemon
    const sp = await manager.execInContainer([
      'vncconfig',
      '-display',
      ':1',
      '-get',
      'SendPrimary',
    ]);
    expect(sp.exitCode).toBe(0);
    expect(sp.stdout.trim()).toBe('0');

    const procs = await manager.execInContainer([
      'bash',
      '-c',
      'pgrep -a "autocutsel|vncconfig" || true',
    ]);
    expect(procs.stdout.trim()).toBe('');
  });

  it('attaches to running container from a second manager and detects mount mismatch on a different folder', async () => {
    const sameWsMgr = new ContainerManager(testSettings, WORKSPACE_ROOT, {
      runner,
      healthIntervalMs: 0,
    });
    try {
      const st = await sameWsMgr.refresh();
      expect(st.phase).toBe('running');
      expect(st.mountMismatch).toBe(false);
      expect(st.vncPassword).toBe('e2epassword');
    } finally {
      sameWsMgr.dispose();
    }

    const otherWsMgr = new ContainerManager(testSettings, EXT_ROOT, {
      runner,
      healthIntervalMs: 0,
    });
    try {
      const st = await otherWsMgr.refresh();
      expect(st.phase).toBe('running');
      expect(st.mountMismatch).toBe(true);
      expect(st.mountedSource).toBe(WORKSPACE_ROOT);
    } finally {
      otherWsMgr.dispose();
    }
  });

  it('passes the complete UofT ASIC workspace smoke_test.sh (tools, SKY130A, KLayout Magic PCells, mod)', async () => {
    const report = await runSmokeTest(manager);
    console.log(report.rawOutput);
    expect(report.exitCode).toBe(0);
    expect(report.passed).toBe(true);
    expect(report.items.some((i) => i.status === 'ok' && i.label.includes('ngspice'))).toBe(true);
    expect(report.items.some((i) => i.status === 'ok' && i.label.includes('klayout-magic-pcells doctor'))).toBe(true);
    expect(report.items.some((i) => i.status === 'ok' && i.label.includes('mod ic101_setup'))).toBe(true);
  });

  it('initializes ALL 4 open PDKs in 2026.08 cleanly under strict set -euo pipefail', async () => {
    const expected: Array<{
      pdk: string;
      stdCell: string;
      gfOpt?: string;
    }> = [
      { pdk: 'sky130A', stdCell: 'sky130_fd_sc_hd' },
      { pdk: 'ihp-sg13g2', stdCell: 'sg13g2_stdcell' },
      { pdk: 'ihp-sg13cmos5l', stdCell: 'sg13cmos5l_stdcell' },
      { pdk: 'gf180mcuD', stdCell: 'gf180mcu_fd_sc_mcu7t5v0', gfOpt: 'D' },
    ];

    for (const tc of expected) {
      const snippet = buildPdkInitSnippet(tc.pdk, { quiet: true });
      const checkScript = [
        'set -euo pipefail',
        snippet,
        'echo "OUT_PDK=$PDK"',
        'echo "OUT_PDKPATH=$PDKPATH"',
        'echo "OUT_STDCELL=$STD_CELL_LIBRARY"',
        'echo "OUT_KLAYOUT=$KLAYOUT_PATH"',
        'echo "OUT_KMP=$KMP_PDKS"',
        'echo "OUT_GF=${GF_PDK_OPTION:-}"',
        'test -d "$PDKPATH"',
      ].join('\n');

      const res = await manager.execInContainer(['bash', '-lc', checkScript]);
      expect(res.exitCode, `PDK ${tc.pdk} init failed: ${res.stderr}`).toBe(0);
      expect(res.stdout).toContain(`OUT_PDK=${tc.pdk}`);
      expect(res.stdout).toContain(`OUT_PDKPATH=/foss/pdks/${tc.pdk}`);
      expect(res.stdout).toContain(`OUT_STDCELL=${tc.stdCell}`);
      expect(res.stdout).toContain('/foss/designs/klayout');
      expect(res.stdout).toContain(`OUT_KMP=${tc.pdk}`);
      if (tc.gfOpt) {
        expect(res.stdout).toContain(`OUT_GF=${tc.gfOpt}`);
      }
    }
  });

  it('launches real XSchem, KLayout, and Magic GUI windows on DISPLAY=:1', async () => {
    const hasWindow = async (pattern: RegExp): Promise<boolean> => {
      const res = await manager.execInContainer([
        'bash',
        '-c',
        'DISPLAY=:1 xwininfo -root -tree 2>/dev/null || true',
      ]);
      return pattern.test(res.stdout);
    };

    // Launch XSchem
    await manager.execDetachedInContainer(buildXschemCommand('sky130A'));
    expect(await waitForCondition(() => hasWindow(/xschem/i), 20000)).toBe(true);

    // Launch Magic
    await manager.execDetachedInContainer(buildMagicCommand('sky130A'));
    expect(await waitForCondition(() => hasWindow(/magic/i), 20000)).toBe(true);

    // Launch KLayout (with sky130A + klayout-magic-pcells)
    await manager.execDetachedInContainer(buildKlayoutCommand('sky130A'));
    expect(await waitForCondition(() => hasWindow(/klayout/i), 25000)).toBe(true);

    // Cleanly close launched EDA windows so desktop is tidy for noVNC test
    await manager.execInContainer([
      'bash',
      '-c',
      'pkill -x xschem 2>/dev/null || true; pkill -x magic 2>/dev/null || true; pkill -x klayout 2>/dev/null || true',
    ]);
  });

  it('detects and fixes Windows CRLF files and executes them cleanly across host <-> container bind mount', async () => {
    const testShHost = path.join(
      WORKSPACE_ROOT,
      'modules',
      'ic101_setup',
      '.e2e_crlf_check.sh'
    );
    const testShContainer = '/foss/designs/modules/ic101_setup/.e2e_crlf_check.sh';

    try {
      fs.writeFileSync(
        testShHost,
        '#!/usr/bin/env bash\r\necho "BIND_MOUNT_LF_OK"\r\n'
      );
      fs.chmodSync(testShHost, 0o755);

      const hits = findCrlfFiles(path.dirname(testShHost));
      expect(hits).toContain(testShHost);

      const fixed = fixCrlfInFiles(hits);
      expect(fixed).toContain(testShHost);

      const res = await manager.execInContainer([testShContainer]);
      expect(res.exitCode).toBe(0);
      expect(res.stdout.trim()).toBe('BIND_MOUNT_LF_OK');
    } finally {
      fs.rmSync(testShHost, { force: true });
    }
  });

  it('renders live noVNC desktop pixels, dynamically resizes X11, round-trips clipboard bidirectionally, and reconnects after external stop', async () => {
    harness = await startWebviewHarnessServer();
    const proxyPort = await manager.ensureProxyPort();
    const status = manager.getStatus();
    expect(status.noVncPort).toBeGreaterThan(0);

    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
      viewport: { width: 1120, height: 720 },
    });
    const page: Page = await context.newPage();

    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto(`http://127.0.0.1:${harness.port}/`, {
      waitUntil: 'load',
    });
    // Wait for ESM desktopClient module to initialize (mirrors DesktopPanelManager waiting for 'ready')
    await page.waitForFunction(() => Boolean(window.__uoftasicDesktop), undefined, {
      timeout: 10000,
    });

    // Drive the exact HostToWebviewMessage 'connect' contract
    await page.evaluate(
      ({ wsUrl, password }) => {
        window.postMessage(
          {
            type: 'connect',
            wsUrl,
            password,
            phase: 'running',
            pdk: 'sky130A',
            resizeMode: 'remote',
            clipboardAutoSync: true,
            macCmdToCtrl: true,
          },
          '*'
        );
      },
      {
        wsUrl: `ws://127.0.0.1:${proxyPort}/websockify`,
        password: status.vncPassword,
      }
    );

    // 1. Verify RFB connection succeeds cleanly
    await page.waitForFunction(
      () => window.__uoftasicDesktop?.getState().connected === true,
      undefined,
      { timeout: 25000 }
    );
    expect(pageErrors).toEqual([]);

    // 2. Verify real desktop pixels are painted on the VNC canvas (non-blank!)
    await page.waitForFunction(
      () => {
        const c = document.querySelector('#screen canvas') as HTMLCanvasElement | null;
        if (!c || c.width < 200 || c.height < 200) {
          return false;
        }
        const ctx = c.getContext('2d');
        if (!ctx) {
          return false;
        }
        const data = ctx.getImageData(0, 0, Math.min(c.width, 400), Math.min(c.height, 300)).data;
        const colors = new Set<number>();
        for (let i = 0; i < data.length; i += 64) {
          colors.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
          if (colors.size > 10) {
            return true;
          }
        }
        return false;
      },
      undefined,
      { timeout: 20000 }
    );

    // 3. Verify LIVE DYNAMIC RESIZING: resize viewport -> X11 screen geometry changes live!
    const getX11Dims = async (): Promise<string> => {
      const r = await manager.execInContainer([
        'bash',
        '-c',
        "DISPLAY=:1 xdpyinfo | awk '/dimensions:/ {print $2; exit}'",
      ]);
      return r.stdout.trim();
    };

    // Wait for initial remote resize to settle near 1120x684 (720 - 36 toolbar)
    const initialSettled = await waitForCondition(async () => {
      const dims = await getX11Dims();
      const [w] = dims.split('x').map(Number);
      return w >= 1000 && w <= 1200;
    }, 15000);
    expect(initialSettled).toBe(true);
    const dimsBefore = await getX11Dims();

    await page.setViewportSize({ width: 1480, height: 880 });
    const resized = await waitForCondition(async () => {
      const dims = await getX11Dims();
      const [w] = dims.split('x').map(Number);
      return dims !== dimsBefore && w >= 1350;
    }, 15000);
    const dimsAfter = await getX11Dims();
    console.log(`[E2E] Live resize verified: ${dimsBefore} -> ${dimsAfter}`);
    expect(resized).toBe(true);

    // 4. Verify BIDIRECTIONAL CLIPBOARD SYNC
    // 4a. Host (Webview) -> Container X11 CLIPBOARD
    const hostPayload = 'UOFT_ASIC_HOST_TO_DESKTOP_42';
    await page.evaluate((txt) => {
      window.__uoftasicDesktop?.sendClipboard(txt);
    }, hostPayload);

    const reachedX11 = await waitForCondition(async () => {
      const r = await manager.execInContainer([
        'bash',
        '-c',
        'DISPLAY=:1 xclip -o -selection clipboard 2>/dev/null || DISPLAY=:1 xsel -ob 2>/dev/null || true',
      ]);
      return r.stdout.trim() === hostPayload;
    }, 10000);
    expect(reachedX11).toBe(true);

    // 4b. Container X11 CLIPBOARD -> Host (Webview emits clipboardFromDesktop)
    const desktopPayload = 'UOFT_ASIC_DESKTOP_TO_HOST_99';
    // xsel -ib sets X11 CLIPBOARD selection (xsel is shipped in iic-osic-tools:2026.08)
    const setClipRes = await manager.execInContainer([
      'bash',
      '-c',
      `printf '%s' '${desktopPayload}' | DISPLAY=:1 xsel -ib`,
    ]);
    expect(setClipRes.exitCode).toBe(0);

    await page.waitForFunction(
      (expectedText) =>
        window.__uoftasicDesktop?.getState().lastClipboardReceived === expectedText,
      desktopPayload,
      { timeout: 12000 }
    );

    // 4c. Verify SendPrimary=0: writing to PRIMARY selection does NOT overwrite host clipboard!
    const primaryPayload = 'SHOULD_NOT_OVERWRITE_HOST_PRIMARY';
    const setPrimaryRes = await manager.execInContainer([
      'bash',
      '-c',
      `printf '%s' '${primaryPayload}' | DISPLAY=:1 xsel -ip`,
    ]);
    expect(setPrimaryRes.exitCode).toBe(0);
    await new Promise((r) => setTimeout(r, 1200));
    const latestClip = await page.evaluate(
      () => window.__uoftasicDesktop?.getState().lastClipboardReceived
    );
    expect(latestClip).toBe(desktopPayload);

    // 5. Verify EXTERNAL CONTAINER STOP detection + transparent reconnect via LocalPortProxy!
    let externalStopFired = false;
    manager.once('externalStop', () => {
      externalStopFired = true;
    });
    await runtime.stopContainer(TEST_CONTAINER_NAME);

    const healthy = await manager.checkHealthOnce();
    expect(healthy).toBe(false);
    expect(externalStopFired).toBe(true);
    expect(manager.getStatus().phase).toBe('stopped');

    // Restart workbench -> proxy transparently forwards to the new container port & Webview reconnects!
    const restarted = await manager.ensureRunning({ forceRecreate: true });
    expect(restarted.phase).toBe('running');

    await page.evaluate(
      ({ wsUrl, password }) => {
        window.postMessage(
          {
            type: 'connect',
            wsUrl,
            password,
            phase: 'running',
            pdk: 'sky130A',
            resizeMode: 'remote',
          },
          '*'
        );
      },
      {
        wsUrl: `ws://127.0.0.1:${proxyPort}/websockify`,
        password: restarted.vncPassword,
      }
    );

    await page.waitForFunction(
      () => window.__uoftasicDesktop?.getState().connected === true,
      undefined,
      { timeout: 25000 }
    );
  });
});
