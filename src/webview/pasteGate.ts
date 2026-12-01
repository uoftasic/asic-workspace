/**
 * Paste into the EDA desktop only after the laptop's clipboard has reached it.
 *
 * A paste shortcut (Ctrl+V, Ctrl+Shift+V, or Cmd+V / Cmd+Shift+V with the
 * macOS Cmd->Ctrl mapping) is held back in the webview. The webview asks the
 * extension host for the laptop clipboard with a request id; the host posts
 * the clipboard text, then answers that id. The paste keys go to the desktop
 * when the answer arrives, or after a timeout if it doesn't.
 *
 * Kept free of DOM and VS Code types so the unit tests can run it in Node.
 */

export const XK_SHIFT_L = 0xffe1;
export const XK_SHIFT_R = 0xffe2;
export const XK_CONTROL_L = 0xffe3;
export const XK_CONTROL_R = 0xffe4;
export const XK_v = 0x0076;
export const XK_V = 0x0056;

export const PASTE_TIMEOUT_MS = 300;

export interface KeyEventSpec {
  keysym: number;
  code: string;
  down: boolean;
}

/** The paste shortcut that was held back. */
export interface PasteChord {
  /** True for Ctrl+Shift+V (the terminal's paste), false for Ctrl+V. */
  shift: boolean;
  /** `KeyboardEvent.code` of the V key, which noVNC sends as the key's position. */
  code: string;
}

/** The Ctrl and Shift keys that noVNC has sent to the desktop as pressed. */
export interface HeldModifiers {
  ctrl?: string;
  shift?: string;
}

const CTRL_CODES = ['ControlLeft', 'ControlRight'];
const SHIFT_CODES = ['ShiftLeft', 'ShiftRight'];

/**
 * Tracks which Ctrl and Shift keys are down, from the key events that reach
 * noVNC. Feed it only events noVNC also receives, and reset it when the window
 * loses focus, since noVNC then releases every key it pressed.
 */
export class ModifierTracker {
  private readonly ctrl = new Set<string>();
  private readonly shift = new Set<string>();

  observe(
    type: 'keydown' | 'keyup',
    code: string,
    ctrlKey: boolean,
    shiftKey: boolean
  ): void {
    for (const [codes, set] of [
      [CTRL_CODES, this.ctrl],
      [SHIFT_CODES, this.shift],
    ] as const) {
      if (codes.includes(code)) {
        if (type === 'keydown') {
          set.add(code);
        } else {
          set.delete(code);
        }
      }
    }
    // A key event with the modifier flag off means no key of that kind is
    // down, even if its own keyup went elsewhere.
    if (!ctrlKey) {
      this.ctrl.clear();
    }
    if (!shiftKey) {
      this.shift.clear();
    }
  }

  reset(): void {
    this.ctrl.clear();
    this.shift.clear();
  }

  held(): HeldModifiers {
    return {
      ctrl: CTRL_CODES.find((c) => this.ctrl.has(c)),
      shift: SHIFT_CODES.find((c) => this.shift.has(c)),
    };
  }
}

/**
 * The key events that make the desktop see the paste chord, given the Ctrl
 * and Shift keys it already has down.
 *
 * - Ctrl released meanwhile (or never sent, as with Cmd+V on a Mac): press
 *   Ctrl, (Shift), V, and release them again, so the desktop never gets a
 *   bare v.
 * - Ctrl still held: the desktop has Ctrl down already, so these keys don't
 *   release it; the user's own keyup does that later. The held Ctrl is pressed once
 *   more, with its own key code, before V. On Windows noVNC holds a Left Ctrl
 *   press back for up to 100 ms, to tell AltGr apart from Ctrl, and sends it
 *   when the next key arrives or the 100 ms run out. The V that this gate
 *   held back never passes through noVNC's keyboard handler, so it doesn't
 *   make noVNC send that Ctrl, and a chord that fires inside those 100 ms
 *   would otherwise reach the desktop before its Ctrl. A second press of a modifier that is
 *   already down changes nothing on the X server.
 * - Shift is pressed and released around V only when the chord has it and
 *   the desktop doesn't have it down already.
 */
export function planPasteKeys(
  chord: PasteChord,
  held: HeldModifiers
): KeyEventSpec[] {
  const before: KeyEventSpec[] = [];
  const after: KeyEventSpec[] = [];

  if (held.ctrl) {
    before.push({
      keysym: held.ctrl === 'ControlRight' ? XK_CONTROL_R : XK_CONTROL_L,
      code: held.ctrl,
      down: true,
    });
  } else {
    before.push({ keysym: XK_CONTROL_L, code: 'ControlLeft', down: true });
    after.unshift({ keysym: XK_CONTROL_L, code: 'ControlLeft', down: false });
  }

  if (chord.shift && !held.shift) {
    before.push({ keysym: XK_SHIFT_L, code: 'ShiftLeft', down: true });
    after.unshift({ keysym: XK_SHIFT_L, code: 'ShiftLeft', down: false });
  }

  // noVNC sends the keysym of the character the key types: V with Shift down.
  const v = chord.shift ? XK_V : XK_v;
  const code = chord.code || 'KeyV';
  return [
    ...before,
    { keysym: v, code, down: true },
    { keysym: v, code, down: false },
    ...after,
  ];
}

export interface PasteGateDeps {
  /** Ask the extension host for the laptop clipboard, tagged with `requestId`. */
  request: (requestId: number) => void;
  /** Send the chord's keys to the desktop. */
  fire: (chord: PasteChord) => void;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  timeoutMs?: number;
}

/**
 * Holds each paste until the host answers its request or the timeout ends,
 * and fires it exactly once. An answer that arrives after the timeout fired
 * the paste does nothing.
 */
export class PasteGate {
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { chord: PasteChord; timer: unknown }
  >();

  constructor(private readonly deps: PasteGateDeps) {}

  /** Hold back `chord` and ask for the clipboard. Returns the request id. */
  start(chord: PasteChord): number {
    const id = this.nextId++;
    const timer = this.deps.setTimer(
      () => this.settle(id),
      this.deps.timeoutMs ?? PASTE_TIMEOUT_MS
    );
    this.pending.set(id, { chord, timer });
    this.deps.request(id);
    return id;
  }

  /** The host answered `requestId`. Returns whether a paste was waiting for it. */
  answer(requestId: number): boolean {
    return this.settle(requestId);
  }

  /** Drop every waiting paste without firing it, for example on disconnect. */
  cancelAll(): void {
    for (const { timer } of this.pending.values()) {
      this.deps.clearTimer(timer);
    }
    this.pending.clear();
  }

  get waiting(): number {
    return this.pending.size;
  }

  private settle(id: number): boolean {
    const entry = this.pending.get(id);
    if (!entry) {
      return false;
    }
    this.pending.delete(id);
    this.deps.clearTimer(entry.timer);
    this.deps.fire(entry.chord);
    return true;
  }
}
