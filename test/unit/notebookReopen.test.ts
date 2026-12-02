import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  claimFirstStartInContainer,
  countNotebooks,
  type GroupSnapshot,
  JUPYTER_NOTEBOOK_TYPE,
  planNotebookReopen,
  type TabSnapshot,
} from '../../src/notebookReopen';

const LAB = 'file:///foss/designs/modules/ad101/labs/lab-01-signal-explorer/lab-01.ipynb';
const LAB2 = 'file:///foss/designs/modules/ad101/labs/lab-02-harmonic-builder/lab-02.ipynb';

function notebook(uri: string, extra: Partial<TabSnapshot> = {}): TabSnapshot {
  return {
    notebookUri: uri,
    notebookType: JUPYTER_NOTEBOOK_TYPE,
    isDirty: false,
    isPreview: false,
    isActive: false,
    ...extra,
  };
}

function textTab(extra: Partial<TabSnapshot> = {}): TabSnapshot {
  return { isDirty: false, isPreview: false, isActive: false, ...extra };
}

describe('claimFirstStartInContainer', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
      dir = undefined;
    }
  });

  it('is the first start once, and not after that', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uoftasic-reopen-'));
    const marker = path.join(dir, 'globalStorage', 'first-start-in-container');
    expect(claimFirstStartInContainer(marker)).toEqual({ first: true });
    expect(fs.existsSync(marker)).toBe(true);
    expect(claimFirstStartInContainer(marker)).toEqual({ first: false });
  });

  it('reports a marker it cannot write, and is not a first start then', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uoftasic-reopen-'));
    const file = path.join(dir, 'a-file');
    fs.writeFileSync(file, '');
    const claim = claimFirstStartInContainer(path.join(file, 'first-start-in-container'));
    expect(claim.first).toBe(false);
    expect(claim.error).toBeTruthy();
  });
});

describe('planNotebookReopen', () => {
  it('has nothing to do without notebook tabs', () => {
    const plan = planNotebookReopen([
      { viewColumn: 1, isActive: true, tabs: [textTab({ isActive: true })] },
    ]);
    expect(plan.groups).toEqual([]);
    expect(countNotebooks(plan)).toBe(0);
    expect(plan.focusViewColumn).toBeUndefined();
  });

  it('reopens the lab notebook restored after a rebuild, as the active tab of the focused group', () => {
    const plan = planNotebookReopen([
      {
        viewColumn: 1,
        isActive: true,
        tabs: [textTab(), notebook(LAB, { isActive: true })],
      },
    ]);
    expect(plan.groups).toEqual([
      { viewColumn: 1, notebooks: [{ uri: LAB, preview: false, dirty: false }], active: LAB },
    ]);
    expect(plan.focusViewColumn).toBe(1);
    expect(plan.reloadInstead).toBeUndefined();
  });

  it('keeps tab order, preview and unsaved changes, and lists the last group first', () => {
    const groups: GroupSnapshot[] = [
      {
        viewColumn: 1,
        isActive: false,
        tabs: [notebook(LAB, { isDirty: true }), textTab({ isActive: true })],
      },
      {
        viewColumn: 2,
        isActive: true,
        tabs: [notebook(LAB2, { isPreview: true, isActive: true })],
      },
    ];
    const plan = planNotebookReopen(groups);
    expect(plan.groups.map((g) => g.viewColumn)).toEqual([2, 1]);
    expect(plan.groups[1]).toEqual({
      viewColumn: 1,
      notebooks: [{ uri: LAB, preview: false, dirty: true }],
      active: undefined,
    });
    expect(plan.groups[0].notebooks).toEqual([{ uri: LAB2, preview: true, dirty: false }]);
    expect(plan.focusViewColumn).toBe(2);
    expect(countNotebooks(plan)).toBe(2);
  });

  it('leaves other notebook types and untitled notebooks alone', () => {
    const plan = planNotebookReopen([
      {
        viewColumn: 1,
        isActive: true,
        tabs: [
          notebook('file:///tmp/session.interactive', { notebookType: 'interactive' }),
          notebook('untitled:Untitled-1.ipynb', { isActive: true }),
        ],
      },
    ]);
    expect(plan.groups).toEqual([]);
    expect(plan.skipped).toEqual([
      {
        uri: 'untitled:Untitled-1.ipynb',
        reason: 'an untitled notebook can not be opened again once its tab is closed',
      },
    ]);
  });

  it('reloads instead when a group of notebook tabs only has groups after it', () => {
    const plan = planNotebookReopen([
      { viewColumn: 1, isActive: true, tabs: [notebook(LAB, { isActive: true })] },
      { viewColumn: 2, isActive: false, tabs: [textTab({ isActive: true })] },
    ]);
    expect(plan.reloadInstead).toMatch(/editor group 1 has only notebook tabs/);
  });

  it('does not reload for a group of notebook tabs only when it is the last group', () => {
    const plan = planNotebookReopen([
      { viewColumn: 1, isActive: false, tabs: [textTab({ isActive: true })] },
      { viewColumn: 2, isActive: true, tabs: [notebook(LAB, { isActive: true })] },
    ]);
    expect(plan.reloadInstead).toBeUndefined();
    expect(countNotebooks(plan)).toBe(1);
  });
});
