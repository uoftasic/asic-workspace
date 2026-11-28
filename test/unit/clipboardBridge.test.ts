import { describe, expect, it, vi } from 'vitest';
import { ClipboardBridge } from '../../src/clipboardBridge';

describe('ClipboardBridge', () => {
  it('syncs host clipboard to desktop and deduplicates repeats unless forced', async () => {
    let hostText = 'ngspice top.spice';
    const sent: string[] = [];
    let clock = 1000;

    const bridge = new ClipboardBridge(
      {
        readText: async () => hostText,
        writeText: async (t) => {
          hostText = t;
        },
      },
      (t) => sent.push(t),
      true,
      { now: () => clock }
    );

    expect((await bridge.syncHostToDesktop(false)).reason).toBe('sent');
    expect(sent).toEqual(['ngspice top.spice']);

    // Duplicate automatic push is skipped
    expect((await bridge.syncHostToDesktop(false)).reason).toBe('duplicate');
    expect(sent).toHaveLength(1);

    // Manual fallback button forces push even for identical text
    expect((await bridge.syncHostToDesktop(true)).reason).toBe('sent');
    expect(sent).toHaveLength(2);

    // New text pushes automatically
    hostText = 'klayout -e -n sky130A inv.gds';
    expect((await bridge.syncHostToDesktop(false)).reason).toBe('sent');
    expect(sent[2]).toBe('klayout -e -n sky130A inv.gds');
  });

  it('prevents bidirectional echo loops between host and desktop', async () => {
    let hostText = 'copied on laptop';
    const sent: string[] = [];
    const writeSpy = vi.fn(async (t: string) => {
      hostText = t;
    });
    let clock = 5000;

    const bridge = new ClipboardBridge(
      {
        readText: async () => hostText,
        writeText: writeSpy,
      },
      (t) => sent.push(t),
      true,
      { echoWindowMs: 1500, now: () => clock }
    );

    // Laptop -> Desktop
    await bridge.syncHostToDesktop(false);
    expect(sent).toEqual(['copied on laptop']);

    // Xvnc echoes same text back within echo window -> MUST NOT write back to host
    clock += 200;
    const echoRes = await bridge.handleDesktopClipboard('copied on laptop');
    expect(echoRes).toEqual({ written: false, reason: 'echo' });
    expect(writeSpy).not.toHaveBeenCalled();

    // User genuinely copies different text inside Linux desktop -> writes to host
    clock += 200;
    const desktopRes = await bridge.handleDesktopClipboard('copied in xschem');
    expect(desktopRes).toEqual({ written: true, reason: 'written' });
    expect(hostText).toBe('copied in xschem');

    // Focus returns to desktop -> MUST NOT immediately echo 'copied in xschem' back to VNC
    clock += 100;
    expect((await bridge.syncHostToDesktop(false)).reason).toBe('duplicate');
    expect(sent).toHaveLength(1);
  });

  it('respects autoSync toggle and enforces payload size guard', async () => {
    let hostText = 'hello';
    const sent: string[] = [];
    const bridge = new ClipboardBridge(
      {
        readText: async () => hostText,
        writeText: async (t) => {
          hostText = t;
        },
      },
      (t) => sent.push(t),
      false,
      { maxBytes: 16 }
    );

    // Auto disabled -> blocked for auto, allowed for manual fallback force=true
    expect((await bridge.syncHostToDesktop(false)).reason).toBe('disabled');
    expect((await bridge.handleDesktopClipboard('from linux')).reason).toBe('disabled');
    expect((await bridge.syncHostToDesktop(true)).reason).toBe('sent');

    // Oversized text rejected safely
    bridge.setAutoSyncEnabled(true);
    hostText = 'x'.repeat(100);
    expect((await bridge.syncHostToDesktop(true)).reason).toBe('too-large');
    expect((await bridge.handleDesktopClipboard('y'.repeat(100))).reason).toBe('too-large');
  });
});
