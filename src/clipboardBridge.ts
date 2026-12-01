export interface ClipboardAdapter {
  readText(): Promise<string>;
  writeText(text: string): Promise<void>;
}

export interface ClipboardBridgeOptions {
  maxBytes?: number;
  echoWindowMs?: number;
  now?: () => number;
}

/**
 * Coordinates automatic bidirectional clipboard synchronization between the host
 * VS Code clipboard and the embedded noVNC RFB desktop while preventing echo loops.
 */
export class ClipboardBridge {
  private readonly maxBytes: number;
  private readonly echoWindowMs: number;
  private readonly now: () => number;

  private autoSyncEnabled: boolean;
  private lastSentToDesktop: string | undefined;
  private lastSentAt = 0;
  private lastReceivedFromDesktop: string | undefined;
  private lastReceivedAt = 0;

  constructor(
    private readonly adapter: ClipboardAdapter,
    private readonly sendToDesktop: (text: string) => unknown,
    initialAutoSync: boolean = true,
    options: ClipboardBridgeOptions = {}
  ) {
    this.autoSyncEnabled = initialAutoSync;
    this.maxBytes = options.maxBytes ?? 512 * 1024; // 512 KiB safety guard for RFB
    this.echoWindowMs = options.echoWindowMs ?? 1500;
    this.now = options.now ?? (() => Date.now());
  }

  isAutoSyncEnabled(): boolean {
    return this.autoSyncEnabled;
  }

  setAutoSyncEnabled(enabled: boolean): void {
    this.autoSyncEnabled = enabled;
  }

  reset(): void {
    this.lastSentToDesktop = undefined;
    this.lastSentAt = 0;
    this.lastReceivedFromDesktop = undefined;
    this.lastReceivedAt = 0;
  }

  /**
   * Read the host clipboard and push it into the VNC desktop.
   * When `force` is false, skips if autoSync is off, text is empty, or text was
   * already synced to/from the desktop.
   */
  async syncHostToDesktop(force: boolean = false): Promise<{
    sent: boolean;
    reason: 'sent' | 'disabled' | 'empty' | 'duplicate' | 'too-large' | 'error';
    length?: number;
  }> {
    if (!force && !this.autoSyncEnabled) {
      return { sent: false, reason: 'disabled' };
    }

    let text: string;
    try {
      text = await this.adapter.readText();
    } catch {
      return { sent: false, reason: 'error' };
    }

    if (!text) {
      return { sent: false, reason: 'empty' };
    }

    const bytes = Buffer.byteLength(text, 'utf8');
    if (bytes > this.maxBytes) {
      return { sent: false, reason: 'too-large', length: bytes };
    }

    if (!force) {
      if (text === this.lastSentToDesktop) {
        return { sent: false, reason: 'duplicate' };
      }
      // Do not echo text right back to desktop if we just received it from desktop
      if (
        text === this.lastReceivedFromDesktop &&
        this.now() - this.lastReceivedAt < this.echoWindowMs
      ) {
        return { sent: false, reason: 'duplicate' };
      }
    }

    this.lastSentToDesktop = text;
    this.lastSentAt = this.now();
    // Wait until the text is posted, so a reply sent after this call returns
    // reaches the webview after the text.
    await this.sendToDesktop(text);
    return { sent: true, reason: 'sent', length: text.length };
  }

  /**
   * Handle clipboard text arriving from the VNC desktop (`rfb` clipboard event).
   * Writes it to the host clipboard unless auto-sync is disabled or it is an echo.
   */
  async handleDesktopClipboard(text: string): Promise<{
    written: boolean;
    reason: 'written' | 'disabled' | 'empty' | 'echo' | 'too-large' | 'error';
  }> {
    if (!this.autoSyncEnabled) {
      return { written: false, reason: 'disabled' };
    }
    if (!text) {
      return { written: false, reason: 'empty' };
    }
    if (Buffer.byteLength(text, 'utf8') > this.maxBytes) {
      return { written: false, reason: 'too-large' };
    }

    // Suppress echo if Xvnc immediately bounces back text we just pushed
    if (
      text === this.lastSentToDesktop &&
      this.now() - this.lastSentAt < this.echoWindowMs
    ) {
      return { written: false, reason: 'echo' };
    }

    // Also suppress repeated identical broadcasts from X11
    if (text === this.lastReceivedFromDesktop) {
      return { written: false, reason: 'echo' };
    }

    this.lastReceivedFromDesktop = text;
    this.lastReceivedAt = this.now();
    // Remember this text so focusing the desktop doesn't re-push it immediately
    this.lastSentToDesktop = text;

    try {
      await this.adapter.writeText(text);
      return { written: true, reason: 'written' };
    } catch {
      return { written: false, reason: 'error' };
    }
  }
}
