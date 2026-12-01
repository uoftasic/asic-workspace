import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type KeyEventSpec,
  ModifierTracker,
  PASTE_TIMEOUT_MS,
  type PasteChord,
  PasteGate,
  planPasteKeys,
  XK_CONTROL_L,
  XK_CONTROL_R,
  XK_SHIFT_L,
  XK_v,
  XK_V,
} from '../../src/webview/pasteGate';

const CTRL_DOWN: KeyEventSpec = { keysym: XK_CONTROL_L, code: 'ControlLeft', down: true };
const CTRL_UP: KeyEventSpec = { keysym: XK_CONTROL_L, code: 'ControlLeft', down: false };
const SHIFT_DOWN: KeyEventSpec = { keysym: XK_SHIFT_L, code: 'ShiftLeft', down: true };
const SHIFT_UP: KeyEventSpec = { keysym: XK_SHIFT_L, code: 'ShiftLeft', down: false };
const V_DOWN: KeyEventSpec = { keysym: XK_v, code: 'KeyV', down: true };
const V_UP: KeyEventSpec = { keysym: XK_v, code: 'KeyV', down: false };

describe('PasteGate', () => {
  let requests: number[];
  let fired: PasteChord[];
  let gate: PasteGate;

  beforeEach(() => {
    vi.useFakeTimers();
    requests = [];
    fired = [];
    gate = new PasteGate({
      request: (id) => requests.push(id),
      fire: (chord) => fired.push(chord),
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('fires the chord once when the host answers', () => {
    const id = gate.start({ shift: false, code: 'KeyV' });
    expect(requests).toEqual([id]);
    expect(fired).toEqual([]);

    expect(gate.answer(id)).toBe(true);
    expect(fired).toEqual([{ shift: false, code: 'KeyV' }]);

    // A repeated answer and the timeout both find nothing left to fire.
    expect(gate.answer(id)).toBe(false);
    vi.advanceTimersByTime(PASTE_TIMEOUT_MS * 2);
    expect(fired).toHaveLength(1);
  });

  it('fires the chord once when the host does not answer in time', () => {
    gate.start({ shift: true, code: 'KeyV' });
    vi.advanceTimersByTime(PASTE_TIMEOUT_MS - 1);
    expect(fired).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(fired).toEqual([{ shift: true, code: 'KeyV' }]);
    vi.advanceTimersByTime(PASTE_TIMEOUT_MS * 2);
    expect(fired).toHaveLength(1);
  });

  it('ignores an answer that arrives after the timeout fired the chord', () => {
    const id = gate.start({ shift: false, code: 'KeyV' });
    vi.advanceTimersByTime(PASTE_TIMEOUT_MS);
    expect(fired).toHaveLength(1);
    expect(gate.answer(id)).toBe(false);
    expect(fired).toHaveLength(1);
  });

  it('keeps two pastes apart by request id', () => {
    const first = gate.start({ shift: false, code: 'KeyV' });
    const second = gate.start({ shift: true, code: 'KeyV' });
    expect(second).not.toBe(first);
    expect(gate.waiting).toBe(2);
    gate.answer(second);
    expect(fired).toEqual([{ shift: true, code: 'KeyV' }]);
    gate.answer(first);
    expect(fired).toEqual([
      { shift: true, code: 'KeyV' },
      { shift: false, code: 'KeyV' },
    ]);
  });

  it('drops waiting pastes on cancelAll', () => {
    const id = gate.start({ shift: false, code: 'KeyV' });
    gate.cancelAll();
    vi.advanceTimersByTime(PASTE_TIMEOUT_MS * 2);
    expect(gate.answer(id)).toBe(false);
    expect(fired).toEqual([]);
  });
});

describe('planPasteKeys', () => {
  it('sends the whole Ctrl+V chord when Ctrl was released before it fires', () => {
    expect(planPasteKeys({ shift: false, code: 'KeyV' }, {})).toEqual([
      CTRL_DOWN,
      V_DOWN,
      V_UP,
      CTRL_UP,
    ]);
  });

  it('sends the whole Ctrl+Shift+V chord, with the shifted keysym', () => {
    expect(planPasteKeys({ shift: true, code: 'KeyV' }, {})).toEqual([
      CTRL_DOWN,
      SHIFT_DOWN,
      { keysym: XK_V, code: 'KeyV', down: true },
      { keysym: XK_V, code: 'KeyV', down: false },
      SHIFT_UP,
      CTRL_UP,
    ]);
  });

  it('never releases a Ctrl that is still held', () => {
    const keys = planPasteKeys({ shift: false, code: 'KeyV' }, { ctrl: 'ControlLeft' });
    expect(keys).toEqual([CTRL_DOWN, V_DOWN, V_UP]);
    expect(keys.filter((k) => !k.down && k.code.startsWith('Control'))).toEqual([]);

    // The held key is pressed again with its own keysym and code.
    expect(planPasteKeys({ shift: false, code: 'KeyV' }, { ctrl: 'ControlRight' })).toEqual([
      { keysym: XK_CONTROL_R, code: 'ControlRight', down: true },
      V_DOWN,
      V_UP,
    ]);
  });

  it('leaves a held Shift alone and adds Shift only when the chord has it', () => {
    expect(
      planPasteKeys({ shift: true, code: 'KeyV' }, { ctrl: 'ControlLeft', shift: 'ShiftRight' })
    ).toEqual([
      CTRL_DOWN,
      { keysym: XK_V, code: 'KeyV', down: true },
      { keysym: XK_V, code: 'KeyV', down: false },
    ]);
    expect(planPasteKeys({ shift: true, code: 'KeyV' }, { ctrl: 'ControlLeft' })).toEqual([
      CTRL_DOWN,
      SHIFT_DOWN,
      { keysym: XK_V, code: 'KeyV', down: true },
      { keysym: XK_V, code: 'KeyV', down: false },
      SHIFT_UP,
    ]);
  });

  it('uses the V key code of the event, and KeyV when the event has none', () => {
    expect(planPasteKeys({ shift: false, code: 'Period' }, {})[1]).toEqual({
      keysym: XK_v,
      code: 'Period',
      down: true,
    });
    expect(planPasteKeys({ shift: false, code: '' }, {})[1].code).toBe('KeyV');
  });
});

describe('ModifierTracker', () => {
  it('follows Ctrl and Shift keydown and keyup', () => {
    const m = new ModifierTracker();
    expect(m.held()).toEqual({ ctrl: undefined, shift: undefined });
    m.observe('keydown', 'ControlLeft', true, false);
    m.observe('keydown', 'ShiftRight', true, true);
    expect(m.held()).toEqual({ ctrl: 'ControlLeft', shift: 'ShiftRight' });
    m.observe('keyup', 'ShiftRight', true, false);
    expect(m.held()).toEqual({ ctrl: 'ControlLeft', shift: undefined });
    m.observe('keyup', 'ControlLeft', false, false);
    expect(m.held()).toEqual({ ctrl: undefined, shift: undefined });
  });

  it('forgets a modifier when an event says it is up, and on reset', () => {
    const m = new ModifierTracker();
    m.observe('keydown', 'ControlRight', true, false);
    // A later key event without the Ctrl flag: the Ctrl keyup went elsewhere.
    m.observe('keydown', 'KeyA', false, false);
    expect(m.held().ctrl).toBeUndefined();

    m.observe('keydown', 'ControlLeft', true, false);
    m.reset();
    expect(m.held().ctrl).toBeUndefined();
  });

  it('gives the full chord when Ctrl is let go while the paste waits', () => {
    vi.useFakeTimers();
    try {
      const m = new ModifierTracker();
      const sent: KeyEventSpec[][] = [];
      const gate = new PasteGate({
        request: () => undefined,
        fire: (chord) => sent.push(planPasteKeys(chord, m.held())),
        setTimer: (fn, ms) => setTimeout(fn, ms),
        clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      });

      // Ctrl still held when the answer comes: V only, plus the repeated Ctrl press.
      m.observe('keydown', 'ControlLeft', true, false);
      gate.answer(gate.start({ shift: false, code: 'KeyV' }));
      expect(sent[0]).toEqual([CTRL_DOWN, V_DOWN, V_UP]);

      // Ctrl released before the timeout fires: Ctrl down, V, Ctrl up.
      gate.start({ shift: false, code: 'KeyV' });
      m.observe('keyup', 'ControlLeft', false, false);
      vi.advanceTimersByTime(PASTE_TIMEOUT_MS);
      expect(sent[1]).toEqual([CTRL_DOWN, V_DOWN, V_UP, CTRL_UP]);
    } finally {
      vi.useRealTimers();
    }
  });
});
