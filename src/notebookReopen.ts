import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * Notebook tabs after Dev Containers: Rebuild Container.
 *
 * After a rebuild, VS Code restores the window's tabs before Dev Containers
 * has installed the Jupyter extension in the new container. The webview of a
 * notebook tab restored that early never gets the Jupyter extension's widget
 * code (its notebook preload), so once a cell shows a widget, such as an
 * ipympl plot, the extension holds every later cell for a webview handshake
 * that never comes: the next cell stays queued and the kernel sits idle. A
 * notebook tab opened after the extension is installed works. So on its first
 * start in a new container, the extension closes the notebook tabs and opens
 * them again (reopenRestoredNotebooks in extension.ts). This file has the
 * parts of that which don't need VS Code.
 */

/** The Jupyter extension, which the extension pack installs with the workbench. */
export const JUPYTER_EXTENSION_ID = 'ms-toolsai.jupyter';
/** The notebook type of an .ipynb file in VS Code. */
export const JUPYTER_NOTEBOOK_TYPE = 'jupyter-notebook';

export interface FirstStartClaim {
  /** This is the extension's first start in this container. */
  first: boolean;
  /** Why the marker couldn't be checked or written, if it couldn't. */
  error?: string;
}

/**
 * Records that the extension has started in this container, by creating the
 * file `markerPath` if it doesn't exist yet. Keep the marker inside the
 * container (the extension's global storage there), not in the mounted
 * workspace, so that a rebuilt container counts as new.
 */
export function claimFirstStartInContainer(markerPath: string): FirstStartClaim {
  const failed = (err: unknown): FirstStartClaim => ({
    first: false,
    error: err instanceof Error ? err.message : String(err),
  });
  try {
    fs.mkdirSync(path.dirname(markerPath), { recursive: true });
  } catch (err) {
    return failed(err);
  }
  try {
    fs.writeFileSync(markerPath, `${new Date().toISOString()}\n`, { flag: 'wx' });
    return { first: true };
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EEXIST' ? { first: false } : failed(err);
  }
}

/** One tab, as vscode.window.tabGroups shows it. */
export interface TabSnapshot {
  /** The notebook's URI, for a notebook tab; undefined for any other tab. */
  notebookUri?: string;
  notebookType?: string;
  isDirty: boolean;
  isPreview: boolean;
  isActive: boolean;
}

/** One editor group, as vscode.window.tabGroups shows it. */
export interface GroupSnapshot {
  viewColumn: number;
  isActive: boolean;
  tabs: TabSnapshot[];
}

export interface NotebookToReopen {
  uri: string;
  preview: boolean;
  dirty: boolean;
}

export interface GroupToReopen {
  viewColumn: number;
  /** The group's Jupyter notebook tabs, in tab order. */
  notebooks: NotebookToReopen[];
  /** The notebook that was the group's active tab, if one was. */
  active?: string;
}

export interface ReopenPlan {
  /** Groups with notebook tabs to close and open again, last group first. */
  groups: GroupToReopen[];
  /** The group to focus at the end: the one that had focus, if it is in `groups`. */
  focusViewColumn?: number;
  /** Notebook tabs left alone, and why. */
  skipped: { uri: string; reason: string }[];
  /**
   * Why closing and reopening can't keep the tab layout, if it can't. Closing
   * every tab of a group closes the group, and the groups after it move one
   * column left, so a group of notebook tabs only, with groups after it, can't
   * be put back where it was. Reloading the window is the fallback then.
   */
  reloadInstead?: string;
}

/** Which Jupyter notebook tabs to close and open again, and in which order. */
export function planNotebookReopen(groups: GroupSnapshot[]): ReopenPlan {
  const plan: ReopenPlan = { groups: [], skipped: [] };
  const ordered = [...groups].sort((a, b) => a.viewColumn - b.viewColumn);
  ordered.forEach((group, index) => {
    const notebooks: NotebookToReopen[] = [];
    let active: string | undefined;
    for (const tab of group.tabs) {
      if (!tab.notebookUri || tab.notebookType !== JUPYTER_NOTEBOOK_TYPE) {
        continue;
      }
      if (tab.notebookUri.startsWith('untitled:')) {
        plan.skipped.push({
          uri: tab.notebookUri,
          reason: 'an untitled notebook can not be opened again once its tab is closed',
        });
        continue;
      }
      notebooks.push({ uri: tab.notebookUri, preview: tab.isPreview, dirty: tab.isDirty });
      if (tab.isActive) {
        active = tab.notebookUri;
      }
    }
    if (notebooks.length === 0) {
      return;
    }
    if (notebooks.length === group.tabs.length && index < ordered.length - 1 && !plan.reloadInstead) {
      plan.reloadInstead = `editor group ${group.viewColumn} has only notebook tabs and groups after it, so closing them would move those groups`;
    }
    plan.groups.push({ viewColumn: group.viewColumn, notebooks, active });
    if (group.isActive) {
      plan.focusViewColumn = group.viewColumn;
    }
  });
  plan.groups.reverse();
  return plan;
}

/** The number of notebook tabs a plan closes and opens again. */
export function countNotebooks(plan: ReopenPlan): number {
  return plan.groups.reduce((n, g) => n + g.notebooks.length, 0);
}
