import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  addCourseModule,
  isValidModuleName,
  listInstalledModules,
} from '../../src/modulesManager';
import type { CommandRunner, ExecOptions, ExecResult } from '../../src/runtimes/execUtil';
import { parseSmokeTestOutput } from '../../src/smokeTest';

const tmpDirs: string[] = [];

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('modulesManager', () => {
  it('validates course module names identically to add_module.sh', () => {
    expect(isValidModuleName('ad101')).toBe(true);
    expect(isValidModuleName('ad104-k')).toBe(true);
    expect(isValidModuleName('ic101_setup')).toBe(true);
    expect(isValidModuleName('../escape')).toBe(false);
    expect(isValidModuleName('bad name')).toBe(false);
    expect(isValidModuleName('')).toBe(false);
  });

  it('lists module directories and ignores README.md / dotfiles', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uoftasic-mod-'));
    tmpDirs.push(dir);
    fs.mkdirSync(path.join(dir, 'modules', 'ic101_setup'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'modules', 'ad101'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'modules', '.hidden'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'modules', 'README.md'), 'readme');
    fs.writeFileSync(path.join(dir, 'modules', '.gitignore'), 'ad101/');

    const mods = listInstalledModules(dir);
    expect(mods.map((m) => m.name)).toEqual(['ad101', 'ic101_setup']);
    expect(mods[0].containerPath).toBe('/foss/designs/modules/ad101');
  });

  it('clones valid course modules with GIT_TERMINAL_PROMPT=0 and cleans up partial dirs on failure', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uoftasic-mod-'));
    tmpDirs.push(dir);

    let capturedEnv: NodeJS.ProcessEnv | undefined;
    const okRunner: CommandRunner = {
      async exec(_cmd: string, args: string[], opts?: ExecOptions): Promise<ExecResult> {
        capturedEnv = opts?.env;
        fs.mkdirSync(args[2], { recursive: true });
        fs.writeFileSync(path.join(args[2], 'README.md'), '# ad101');
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    };

    const mod = await addCourseModule(dir, 'ad101', okRunner);
    expect(mod.name).toBe('ad101');
    expect(mod.hasReadme).toBe(true);
    expect(capturedEnv?.GIT_TERMINAL_PROMPT).toBe('0');

    // Duplicate module rejected
    await expect(addCourseModule(dir, 'ad101', okRunner)).rejects.toThrow(/already exists/i);

    // Failed clone cleans up partial target directory
    const failRunner: CommandRunner = {
      async exec(_cmd: string, args: string[]): Promise<ExecResult> {
        fs.mkdirSync(args[2], { recursive: true });
        return { exitCode: 128, stdout: '', stderr: 'Repository not found' };
      },
    };
    await expect(addCourseModule(dir, 'nonexistent999', failRunner)).rejects.toThrow(
      /Failed to clone/
    );
    expect(fs.existsSync(path.join(dir, 'modules', 'nonexistent999'))).toBe(false);
  });
});

describe('smokeTest parser', () => {
  it('parses passing smoke_test.sh output including KLayout and module helper sections', () => {
    const sample = `
ASIC-EDU: PDK=sky130A  PDK_ROOT=/foss/pdks  designs=/foss/designs
=== ASIC-EDU workspace smoke test ===
OK  ngspice
OK  xschem
OK  magic
OK  netgen
OK  yosys
OK  klayout
OK  PDK sky130A at /foss/pdks/sky130A
    ngspice-47
--- KLayout ---
OK  KLayout technology sky130A
OK  KLayout library sky130_magic (klayout-magic-pcells v0.6.2)
OK  KLayout Magic menu (8 entries)
OK  Magic built a sky130_fd_pr__nfet_01v8 for KLayout
OK  klayout-magic-pcells doctor
--- module helpers ---
OK  mod function loaded
OK  add_module.sh present
OK  mod lists ic101_setup
OK  mod ic101_setup
=== All checks passed ===
`;
    const report = parseSmokeTestOutput(sample, 0);
    expect(report.passed).toBe(true);
    expect(report.items.filter((i) => i.status === 'ok')).toHaveLength(16);
    expect(report.items.find((i) => i.label.includes('PDK sky130A'))?.detail).toContain(
      'ngspice-47'
    );
    expect(report.items.find((i) => i.label.includes('KLayout Magic menu'))?.section).toBe(
      'KLayout'
    );
    expect(report.items.find((i) => i.label === 'mod ic101_setup')?.section).toBe(
      'module helpers'
    );
  });

  it('captures WARN and FAIL statuses accurately', () => {
    const sample = `
OK  ngspice
WARN  your shell started on PDK 'ihp-sg13g2', not sky130A.
      open a new terminal
FAIL  KLayout has no sky130_magic library
=== Some checks failed ===
`;
    const report = parseSmokeTestOutput(sample, 1);
    expect(report.passed).toBe(false);
    expect(report.items.map((i) => i.status)).toEqual(['ok', 'warn', 'fail']);
    expect(report.items[1].detail).toContain('open a new terminal');
  });
});
