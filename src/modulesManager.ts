import * as fs from 'node:fs';
import * as path from 'node:path';
import { CONTAINER_DESIGNS_DIR } from './config';
import type { ExecResult } from './runtimes/execUtil';
import type { CourseModule } from './types';

export const ADD_MODULE_SCRIPT = `${CONTAINER_DESIGNS_DIR}/scripts/add_module.sh`;

export interface CatalogCourse {
  id: string;
  title: string;
  track: 'Core' | 'Analog' | 'Digital' | 'PCB';
}

export const UOFTASIC_COURSE_CATALOG: CatalogCourse[] = [
  { id: 'ad101', title: 'AD101 — Signals', track: 'Analog' },
  { id: 'ad102', title: 'AD102 — Circuits & Simulation', track: 'Analog' },
  { id: 'ad103', title: 'AD103 — Nonlinear & Transistor Design', track: 'Analog' },
  { id: 'ad104', title: 'AD104 — Analog Layout & Capstone', track: 'Analog' },
  { id: 'ad104-m', title: 'AD104-M — Layout (Magic)', track: 'Analog' },
  { id: 'ad104-k', title: 'AD104-K — Layout (KLayout)', track: 'Analog' },
  { id: 'dd101', title: 'DD101 — Intro to Digital Logic', track: 'Digital' },
  { id: 'dd102', title: 'DD102 — FPGA & Open Toolchain', track: 'Digital' },
  { id: 'dd103', title: 'DD103 — RTL to GDSII (LibreLane)', track: 'Digital' },
  { id: 'dd104', title: 'DD104 — Digital Verification', track: 'Digital' },
  { id: 'dd105-a', title: 'DD105-A — SystemVerilog / UVM Verification', track: 'Digital' },
  { id: 'dd105-b', title: 'DD105-B — pyuvm Verification', track: 'Digital' },
  { id: 'ic102-a', title: 'IC102-A — Analog Tapeout Prep', track: 'Core' },
  { id: 'ic102-d', title: 'IC102-D — Digital Tapeout Prep', track: 'Core' },
  { id: 'pcb101', title: 'PCB101 — PCB Design', track: 'PCB' },
];

/**
 * Whether course modules work in this folder: it has `scripts/add_module.sh`,
 * which `mod add` and Add Course Module run, as a uoftasic/workspace clone does.
 */
export function hasCourseModules(workspacePath: string | undefined): boolean {
  if (!workspacePath) {
    return false;
  }
  return fs.existsSync(path.join(workspacePath, 'scripts', 'add_module.sh'));
}

/**
 * List installed course modules under `<workspace>/modules/` matching `common/.designinit`'s `mod()`.
 */
export function listInstalledModules(
  workspacePath: string | undefined
): CourseModule[] {
  if (!workspacePath) {
    return [];
  }
  const modulesDir = path.join(workspacePath, 'modules');
  if (!fs.existsSync(modulesDir)) {
    return [];
  }
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(modulesDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const modules: CourseModule[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) {
      continue;
    }
    const hostPath = path.join(modulesDir, entry.name);
    const slug = entry.name.replace(/_setup$/, '');
    modules.push({
      name: entry.name,
      hostPath,
      containerPath: `${CONTAINER_DESIGNS_DIR}/modules/${entry.name}`,
      hasReadme: fs.existsSync(path.join(hostPath, 'README.md')),
      docsUrl: `https://uoftasic.com/${slug}/`,
    });
  }

  modules.sort((a, b) => a.name.localeCompare(b.name));
  return modules;
}

export type ContainerExec = (
  command: string[],
  options?: {
    timeoutMs?: number;
    onStdoutLine?: (line: string) => void;
    onStderrLine?: (line: string) => void;
  }
) => Promise<ExecResult>;

/**
 * Add a course module the way `mod add <name>` does, by running the
 * workspace's `scripts/add_module.sh` inside the container. The script clones
 * `https://github.com/uoftasic/<name>.git` into `modules/<name>`, so the laptop
 * needs no git. The name is passed as its own argument, so no shell quoting is
 * involved, and the script checks it. `GIT_TERMINAL_PROMPT=0` makes git fail
 * at once on a misspelled name instead of asking for a GitHub login.
 */
export async function addCourseModule(
  exec: ContainerExec,
  rawName: string,
  onOutput?: (line: string) => void
): Promise<string> {
  const name = rawName.trim();
  if (!name) {
    throw new Error('Enter a course module name, for example ad101.');
  }
  const res = await exec(
    ['env', 'GIT_TERMINAL_PROMPT=0', 'bash', ADD_MODULE_SCRIPT, name],
    {
      timeoutMs: 300000,
      onStdoutLine: onOutput,
      onStderrLine: onOutput,
    }
  );
  if (res.exitCode !== 0) {
    // add_module.sh starts each of its own error lines with "add_module:".
    const lines = `${res.stderr}\n${res.stdout}`
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const reason =
      lines.filter((l) => l.startsWith('add_module:')).pop() ?? lines.pop();
    throw new Error(
      `mod add ${name} failed${reason ? `: ${reason}` : ` (exit ${res.exitCode})`}. The UofT ASIC Workbench output has the whole log.`
    );
  }
  return name;
}
