/// <reference lib="dom" />
import * as fs from 'node:fs';

declare global {
  interface Window {
    __e2eMessages?: Array<{ type: string; [k: string]: unknown }>;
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
import { buildPdkInitSnippet, DEFAULT_IMAGE_PDKS, getPdkDefinition } from '../../src/pdk';
import { addCourseModule } from '../../src/modulesManager';
import type { OciRuntime } from '../../src/runtimes';
import { AppleContainerRuntime } from '../../src/runtimes/appleContainerRuntime';
import { DockerRuntime } from '../../src/runtimes/dockerRuntime';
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
// Apple's container runtime on Apple silicon Macs, Docker elsewhere;
// UOFTASIC_E2E_RUNTIME=container or docker picks one.
const E2E_RUNTIME: 'container' | 'docker' =
  (process.env.UOFTASIC_E2E_RUNTIME as 'container' | 'docker' | undefined) ??
  (process.platform === 'darwin' && process.arch === 'arm64' ? 'container' : 'docker');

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

describe('Live E2E: Real IIC-OSIC-TOOLS 2026.11 Container + Real noVNC Webview', () => {
  const runner = new NodeCommandRunner();
  const runtime: OciRuntime =
    E2E_RUNTIME === 'container'
      ? new AppleContainerRuntime(runner)
      : new DockerRuntime(runner);
  let manager: ContainerManager;
  let harness: { server: http.Server; port: number } | undefined;
  let browser: Browser | undefined;

  const testSettings = {
    ...DEFAULT_SETTINGS,
    runtime: E2E_RUNTIME,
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

  it('starts real hpretl/iic-osic-tools:2026.11 container, waits for X11/noVNC, and disables SendPrimary (workspace#7)', async () => {
    const status = await manager.ensureRunning();
    expect(status.phase).toBe('running');
    expect(status.runtime).toBe(E2E_RUNTIME);
    expect(status.noVncPort).toBeGreaterThan(1024);
    expect(status.mountMismatch).toBe(false);
    expect(status.imageRef).toBe('hpretl/iic-osic-tools:2026.11');
    expect(status.availablePdks).toEqual(DEFAULT_IMAGE_PDKS);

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

  it('initializes the 4 course PDKs in 2026.11 cleanly under strict set -euo pipefail', async () => {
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
      expect(res.stdout).toContain(`OUT_GF=${tc.gfOpt ?? ''}\n`);

      // A terminal ends in `exec bash -i`, whose ~/.bashrc sources the
      // workspace's .designinit again. The PDK must survive that.
      const interactive = await manager.execInContainer([
        'bash',
        '-lc',
        `${snippet}\nexec bash -i -c 'echo "OUT_PDK=$PDK OUT_KMP=$KMP_PDKS"'`,
      ]);
      expect(interactive.stdout).toContain(`OUT_PDK=${tc.pdk} OUT_KMP=${tc.pdk}`);
    }

    // A PDK that isn't in the image: .designinit warns and stays on sky130A.
    const missing = await manager.execInContainer([
      'bash',
      '-lc',
      ['set -euo pipefail', buildPdkInitSnippet('sky130B'), 'echo "OUT_PDK=$PDK"'].join('\n'),
    ]);
    expect(missing.exitCode).toBe(0);
    expect(missing.stdout).toContain('OUT_PDK=sky130A');
    expect(missing.stderr).toContain('ASIC_EDU_PDK=sky130B is not a PDK');

    // asap7 and ics55, new in 2026.11: .designinit loads them, and leaves the
    // klayout-magic-pcells plugin, which doesn't support them, off
    // KLAYOUT_PATH, with no KMP_PDKS.
    for (const pdk of ['asap7', 'ics55']) {
      const res = await manager.execInContainer([
        'bash',
        '-lc',
        [
          'set -euo pipefail',
          buildPdkInitSnippet(pdk, { quiet: true }),
          'echo "OUT_PDK=$PDK OUT_PDKPATH=$PDKPATH OUT_KMP=${KMP_PDKS:-unset}"',
          'echo "OUT_KLAYOUT=$KLAYOUT_PATH"',
        ].join('\n'),
      ]);
      expect(res.exitCode, `PDK ${pdk} init failed: ${res.stderr}`).toBe(0);
      expect(res.stdout).toContain(`OUT_PDK=${pdk} OUT_PDKPATH=/foss/pdks/${pdk} OUT_KMP=unset`);
      expect(res.stdout).toContain(`/foss/pdks/${pdk}/libs.tech/klayout`);
      expect(res.stdout).not.toContain('/foss/designs/klayout');
    }
  });

  it('passes smoke_test.sh for asap7 and ics55, with INFO lines for the tools they lack', async () => {
    for (const pdk of ['asap7', 'ics55']) {
      const res = await manager.execInContainer(
        ['bash', '-lc', `bash /foss/designs/scripts/smoke_test.sh ${pdk}`],
        { timeoutMs: 90000 }
      );
      expect(res.exitCode, res.stdout).toBe(0);
      expect(res.stdout).toContain(`OK  KLayout technology ${pdk}`);
      expect(res.stdout).toContain(`INFO  ${pdk} has no Magic technology`);
      expect(res.stdout).not.toContain('WARN');
    }
  });

  it("switches every 2026.11 PDK with the extension's own switch in a folder without .designinit", async () => {
    // A generic design folder: the extension sources sak-pdk-script.sh itself
    // and sets STD_CELL_LIBRARY from its own table, which must match the
    // image's, and KLayout must find the technology the extension names.
    for (const pdk of DEFAULT_IMAGE_PDKS) {
      const def = getPdkDefinition(pdk);
      const res = await manager.execInContainer([
        'bash',
        '-lc',
        [
          'set -euo pipefail',
          buildPdkInitSnippet(pdk, { designsDir: '/tmp/e2e-generic-folder', quiet: true }),
          'echo "OUT_PDK=$PDK OUT_STDCELL=$STD_CELL_LIBRARY OUT_GF=${GF_PDK_OPTION:-}"',
          'test -d "$PDKPATH/libs.ref/$STD_CELL_LIBRARY"',
          `grep -q '<name>${def.klayoutTech}</name>' "$PDKPATH"/libs.tech/klayout/tech/*.lyt`,
        ].join('\n'),
      ]);
      expect(res.exitCode, `PDK ${pdk} own switch failed: ${res.stdout}${res.stderr}`).toBe(0);
      expect(res.stdout).toContain(
        `OUT_PDK=${pdk} OUT_STDCELL=${def.stdCellLibrary} OUT_GF=${def.gfPdkOption ?? ''}\n`
      );
    }
  });

  it('runs the smoke test on sky130A while another PDK is active', async () => {
    manager.setActivePdk('ihp-sg13g2');
    try {
      const report = await runSmokeTest(manager);
      expect(report.passed, report.rawOutput).toBe(true);
      expect(report.items.filter((i) => i.status === 'warn')).toEqual([]);
    } finally {
      manager.setActivePdk('sky130A');
    }
  });

  it('adds a course module with add_module.sh inside the container', async () => {
    const target = path.join(WORKSPACE_ROOT, 'modules', 'ic101');
    expect(fs.existsSync(target)).toBe(false);
    const exec = (command: string[], options?: Parameters<ContainerManager['execInContainer']>[1]) =>
      manager.execInContainer(command, options);
    try {
      const lines: string[] = [];
      expect(await addCourseModule(exec, 'ic101', (l) => lines.push(l))).toBe('ic101');
      expect(fs.existsSync(path.join(target, '.git'))).toBe(true);
      expect(lines.join('\n')).toContain('OK  module ready: /foss/designs/modules/ic101');

      // The script refuses a module that is already there.
      await expect(addCourseModule(exec, 'ic101')).rejects.toThrow(
        /add_module: already exists: \/foss\/designs\/modules\/ic101/
      );
    } finally {
      fs.rmSync(target, { recursive: true, force: true });
    }

    // A repo that doesn't exist fails at once instead of asking for a login,
    // and leaves no folder behind.
    await expect(addCourseModule(exec, 'no-such-course-e2e')).rejects.toThrow(
      /add_module: clone failed for no-such-course-e2e/
    );
    expect(fs.existsSync(path.join(WORKSPACE_ROOT, 'modules', 'no-such-course-e2e'))).toBe(false);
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

    // asap7: KLayout opens with its own technology and PCell library, and
    // XSchem with its symbols. (Magic isn't started for asap7 or ics55: the
    // extension shows a message instead.)
    await manager.execInContainer(['bash', '-c', 'pkill -x xschem; pkill -x klayout; true']);
    await manager.execDetachedInContainer(buildKlayoutCommand('asap7'));
    expect(await waitForCondition(() => hasWindow(/"KLayout/), 25000)).toBe(true);
    await manager.execDetachedInContainer(buildXschemCommand('asap7'));
    expect(await waitForCondition(() => hasWindow(/xschem/i), 20000)).toBe(true);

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
    // xsel -ib sets X11 CLIPBOARD selection (xsel is shipped in iic-osic-tools:2026.08 and 2026.11)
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

    // 4d. Paste shortcuts wait for the laptop clipboard. xinput logs the raw
    // key events the X server gets (keycode 37 is Control_L, 55 is v).
    await manager.execDetachedInContainer(
      'DISPLAY=:1 stdbuf -oL timeout 60 xinput test-xi2 --root > /tmp/e2e-xi2.log 2>&1'
    );
    await new Promise((r) => setTimeout(r, 1500));
    const rawKeys = async (): Promise<string[]> => {
      const r = await manager.execInContainer(['cat', '/tmp/e2e-xi2.log']);
      const events: string[] = [];
      for (const block of r.stdout.split('EVENT type').slice(1)) {
        const kind = /\((RawKey(?:Press|Release))\)/.exec(block)?.[1];
        const detail = /detail: (\d+)/.exec(block)?.[1];
        if (kind && detail) {
          events.push(`${kind === 'RawKeyPress' ? '+' : '-'}${detail}`);
        }
      }
      return events;
    };
    const lastPasteRequest = async (): Promise<number | undefined> =>
      page.evaluate(() => {
        const reqs = (window.__e2eMessages ?? []).filter(
          (m) => m.type === 'requestHostClipboard' && typeof m.requestId === 'number'
        );
        return reqs.length ? (reqs[reqs.length - 1].requestId as number) : undefined;
      });
    const answer = async (requestId: number, text: string): Promise<void> => {
      await page.evaluate(
        ({ id, t }) => {
          window.postMessage({ type: 'clipboardFromHost', text: t }, '*');
          window.postMessage({ type: 'hostClipboardDone', requestId: id }, '*');
        },
        { id: requestId, t: text }
      );
    };
    await page.evaluate(() => {
      (document.querySelector('#screen canvas') as HTMLCanvasElement | null)?.focus();
      window.__e2eMessages = [];
    });

    // Ctrl held until the answer: the paste waits, then V goes through once.
    const pastePayload = 'UOFT_ASIC_PASTE_GATE_7';
    await page.keyboard.down('Control');
    await page.keyboard.press('KeyV');
    const firstId = await lastPasteRequest();
    expect(firstId).toBeTypeOf('number');
    await new Promise((r) => setTimeout(r, 150));
    expect((await rawKeys()).filter((k) => k.endsWith('55'))).toEqual([]);
    await answer(firstId!, pastePayload);
    await new Promise((r) => setTimeout(r, 400));
    await page.keyboard.up('Control');
    await new Promise((r) => setTimeout(r, 400));
    const afterHeld = await rawKeys();
    console.log(`[E2E] raw keys, Ctrl held: ${afterHeld.join(' ')}`);
    expect(afterHeld.filter((k) => k.endsWith('55'))).toEqual(['+55', '-55']);
    expect(afterHeld.indexOf('+37')).toBeLessThan(afterHeld.indexOf('+55'));
    expect(afterHeld[afterHeld.length - 1]).toBe('-37');
    const pasted = await manager.execInContainer([
      'bash',
      '-c',
      'DISPLAY=:1 xsel -ob 2>/dev/null || true',
    ]);
    expect(pasted.stdout.trim()).toBe(pastePayload);

    // Ctrl let go before the answer: the desktop still gets Ctrl with the V.
    await manager.execInContainer(['bash', '-c', ': > /tmp/e2e-xi2.log']);
    await page.keyboard.down('Control');
    await page.keyboard.press('KeyV');
    await page.keyboard.up('Control');
    const secondId = await lastPasteRequest();
    expect(secondId).toBeGreaterThan(firstId!);
    await answer(secondId!, pastePayload);
    await new Promise((r) => setTimeout(r, 400));
    const afterReleased = await rawKeys();
    console.log(`[E2E] raw keys, Ctrl released first: ${afterReleased.join(' ')}`);
    expect(afterReleased.slice(-4)).toEqual(['+37', '+55', '-55', '-37']);

    // No answer: the paste goes through after the timeout, once, and a late
    // answer adds nothing.
    await manager.execInContainer(['bash', '-c', ': > /tmp/e2e-xi2.log']);
    await page.keyboard.down('Control');
    await page.keyboard.press('KeyV');
    const thirdId = await lastPasteRequest();
    await new Promise((r) => setTimeout(r, 600));
    await answer(thirdId!, pastePayload);
    await new Promise((r) => setTimeout(r, 300));
    await page.keyboard.up('Control');
    await new Promise((r) => setTimeout(r, 300));
    const afterTimeout = await rawKeys();
    console.log(`[E2E] raw keys, no answer: ${afterTimeout.join(' ')}`);
    expect(afterTimeout.filter((k) => k.endsWith('55'))).toEqual(['+55', '-55']);
    await manager.execInContainer(['bash', '-c', 'pkill -f "xinput test-xi2" || true']);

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
