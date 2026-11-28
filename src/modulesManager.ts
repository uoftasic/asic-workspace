import * as fs from 'node:fs';
import * as path from 'node:path';
import { CONTAINER_DESIGNS_DIR } from './config';
import { type CommandRunner, NodeCommandRunner } from './runtimes/execUtil';
import type { CourseModule } from './types';

const MODULE_NAME_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;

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

export function isValidModuleName(name: string): boolean {
  return MODULE_NAME_REGEX.test(name.trim());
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

/**
 * Clone a UofT ASIC course repo (`https://github.com/uoftasic/<name>.git`) into `modules/<name>`.
 * Mirrors `workspace/scripts/add_module.sh` validation and partial-clone cleanup.
 */
export async function addCourseModule(
  workspacePath: string,
  rawName: string,
  runner: CommandRunner = new NodeCommandRunner(),
  onOutput?: (line: string) => void
): Promise<CourseModule> {
  const name = rawName.trim();
  if (!isValidModuleName(name)) {
    throw new Error(
      `Invalid module name "${rawName}". Expected alphanumeric characters, hyphens, or underscores (e.g. ad101, dd103).`
    );
  }

  const modulesDir = path.join(workspacePath, 'modules');
  const target = path.join(modulesDir, name);
  fs.mkdirSync(modulesDir, { recursive: true });

  if (fs.existsSync(target)) {
    const contents = fs.readdirSync(target);
    if (contents.length === 0) {
      fs.rmdirSync(target);
    } else {
      throw new Error(`Module "${name}" already exists at ${target}.`);
    }
  }

  const url = `https://github.com/uoftasic/${name}.git`;
  onOutput?.(`Cloning ${url} into ${target}...`);

  const res = await runner.exec('git', ['clone', url, target], {
    env: {
      ...process.env,
      // Never block waiting for interactive GitHub username prompt on typos / unpublished repos
      GIT_TERMINAL_PROMPT: '0',
    },
    onStdoutLine: onOutput,
    onStderrLine: onOutput,
    timeoutMs: 120000,
  });

  if (res.exitCode !== 0) {
    if (fs.existsSync(target)) {
      fs.rmSync(target, { recursive: true, force: true });
    }
    throw new Error(
      `Failed to clone ${url}. Check the course name spelling or confirm the repo is published (${res.stderr.trim() || `exit ${res.exitCode}`}).`
    );
  }

  return {
    name,
    hostPath: target,
    containerPath: `${CONTAINER_DESIGNS_DIR}/modules/${name}`,
    hasReadme: fs.existsSync(path.join(target, 'README.md')),
    docsUrl: `https://uoftasic.com/${name}/`,
  };
}
