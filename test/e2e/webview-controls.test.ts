/// <reference lib="dom" />
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const EXT_ROOT = '/Users/vraj/Documents/uoftasic/edu/vscode-workbench';

interface RecordedMessage {
  type: string;
  [k: string]: unknown;
}

declare global {
  interface Window {
    __e2eMessages?: RecordedMessage[];
  }
}

describe('Webview Toolbar, Controls, and macOS Cmd->Ctrl Ergonomics (Playwright)', () => {
  let server: http.Server;
  let port: number;
  let browser: Browser;

  beforeAll(async () => {
    const css = fs.readFileSync(path.join(EXT_ROOT, 'media', 'desktop.css'), 'utf8');
    const js = fs.readFileSync(path.join(EXT_ROOT, 'dist', 'webview', 'desktop.js'), 'utf8');
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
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
      phase: 'stopped'
    };
    window.__e2eMessages = [];
    window.addEventListener('uoftasic:toHost', (ev) => {
      window.__e2eMessages.push(ev.detail);
    });
  </script>
  <script type="module" src="/desktop.js"></script>
</body>
</html>`;

    server = http.createServer((req, res) => {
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
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    port = (server.address() as { port: number }).port;
    browser = await chromium.launch({ headless: true });
  });

  afterAll(async () => {
    await browser?.close();
    server?.close();
  });

  it('emits exact host messages for tool launches, resize mode, clipboard toggles, macOS toggle, and overlay actions', async () => {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
    await page.waitForFunction(() => (window.__e2eMessages?.length ?? 0) >= 1);

    // First message must be 'ready'
    const first = await page.evaluate(() => window.__e2eMessages?.[0]);
    expect(first).toEqual({ type: 'ready' });

    // Click toolbar buttons
    await page.click('[data-launch="xschem"]');
    await page.click('[data-launch="klayout"]');
    await page.click('[data-launch="magic"]');
    await page.click('[data-launch="terminal"]');
    await page.selectOption('#resize-mode', 'scale');
    await page.click('#btn-sync-clipboard');
    await page.click('#btn-auto-clipboard');
    await page.click('#btn-mac-cmd');
    await page.click('#overlay-start');

    const msgs = await page.evaluate(() => window.__e2eMessages ?? []);
    expect(msgs).toContainEqual({ type: 'launchTool', tool: 'xschem' });
    expect(msgs).toContainEqual({ type: 'launchTool', tool: 'klayout' });
    expect(msgs).toContainEqual({ type: 'launchTool', tool: 'magic' });
    expect(msgs).toContainEqual({ type: 'openTerminal' });
    expect(msgs).toContainEqual({ type: 'resizeModeChanged', resizeMode: 'scale' });
    expect(msgs).toContainEqual({ type: 'requestHostClipboard', enabled: true });
    expect(msgs).toContainEqual({ type: 'clipboardAutoSyncChanged', enabled: false });
    expect(msgs).toContainEqual({ type: 'macCmdToCtrlChanged', enabled: false });
    expect(msgs).toContainEqual({ type: 'requestStartContainer' });

    // Verify no pop-out-to-browser button exists in toolbar (per user decision #5)
    expect(await page.locator('button:has-text("Browser")').count()).toBe(0);
    expect(await page.locator('button:has-text("Pop")').count()).toBe(0);

    // Verify status message updates PDK badge live
    await page.evaluate(() => {
      window.postMessage(
        { type: 'status', phase: 'configuring', pdk: 'ihp-sg13g2', message: 'Configuring...' },
        '*'
      );
    });
    await page.waitForFunction(
      () => document.getElementById('pdk-badge')?.textContent === 'PDK: ihp-sg13g2'
    );
    expect(await page.textContent('#overlay-title')).toContain('Configuring');
  });
});
