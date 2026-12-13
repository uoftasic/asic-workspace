import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ADD_MODULE_SCRIPT,
  addCourseModule,
  type ContainerExec,
  hasCourseModules,
  listInstalledModules,
} from '../../src/modulesManager';
import { parseSmokeTestOutput } from '../../src/smokeTest';

const tmpDirs: string[] = [];

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('modulesManager', () => {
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

  it('finds course modules only in a folder with scripts/add_module.sh', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uoftasic-mod-'));
    tmpDirs.push(dir);
    expect(hasCourseModules(undefined)).toBe(false);
    // A course repo such as ECE334's: .designinit and smoke_test.sh, no add_module.sh.
    fs.mkdirSync(path.join(dir, 'scripts'));
    fs.mkdirSync(path.join(dir, 'common'));
    fs.writeFileSync(path.join(dir, 'common', '.designinit'), '');
    fs.writeFileSync(path.join(dir, 'scripts', 'smoke_test.sh'), '');
    expect(hasCourseModules(dir)).toBe(false);
    fs.writeFileSync(path.join(dir, 'scripts', 'add_module.sh'), '');
    expect(hasCourseModules(dir)).toBe(true);
  });

  it('runs add_module.sh in the container with the name as its own argument', async () => {
    const calls: string[][] = [];
    const lines: string[] = [];
    const okExec: ContainerExec = async (command, options) => {
      calls.push(command);
      options?.onStderrLine?.("Cloning into '/foss/designs/modules/ad104-k'...");
      options?.onStdoutLine?.('OK  module ready: /foss/designs/modules/ad104-k');
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    const name = await addCourseModule(okExec, '  ad104-k ', (l) => lines.push(l));
    expect(name).toBe('ad104-k');
    expect(ADD_MODULE_SCRIPT).toBe('/foss/designs/scripts/add_module.sh');
    expect(calls).toEqual([
      ['env', 'GIT_TERMINAL_PROMPT=0', 'bash', '/foss/designs/scripts/add_module.sh', 'ad104-k'],
    ]);
    expect(lines).toEqual([
      "Cloning into '/foss/designs/modules/ad104-k'...",
      'OK  module ready: /foss/designs/modules/ad104-k',
    ]);

    // A name with spaces or quotes is still one argument; add_module.sh rejects it.
    const odd: string[][] = [];
    const rejectExec: ContainerExec = async (command) => {
      odd.push(command);
      return {
        exitCode: 1,
        stdout: '',
        stderr: "add_module: invalid module name: x'; rm -rf ~\n  expected something like: ad101, ic101_setup, dd103_rtl",
      };
    };
    await expect(addCourseModule(rejectExec, "x'; rm -rf ~")).rejects.toThrow(
      "mod add x'; rm -rf ~ failed: add_module: invalid module name: x'; rm -rf ~."
    );
    expect(odd[0][4]).toBe("x'; rm -rf ~");
    expect(odd[0]).toHaveLength(5);
  });

  it('reports a failed clone with the last line add_module.sh printed', async () => {
    const failExec: ContainerExec = async () => ({
      exitCode: 1,
      stdout: 'Cloning https://github.com/uoftasic/nonexistent999.git',
      stderr: "fatal: could not read Username for 'https://github.com': terminal prompts disabled\nadd_module: clone failed for nonexistent999",
    });
    await expect(addCourseModule(failExec, 'nonexistent999')).rejects.toThrow(
      'mod add nonexistent999 failed: add_module: clone failed for nonexistent999.'
    );
    await expect(addCourseModule(failExec, '   ')).rejects.toThrow(/Enter a course module name/);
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

  it('reads INFO lines, which say what a PDK has no setup for, without failing the test', () => {
    const sample = `
OK  PDK asap7 at /foss/pdks/asap7
INFO  asap7 has no Magic technology; use KLayout for its layout, DRC and LVS
--- KLayout ---
OK  KLayout technology asap7
INFO  klayout-magic-pcells doesn't support asap7, so KLayout has no Magic menu for it
=== All checks passed ===
`;
    const report = parseSmokeTestOutput(sample, 0);
    expect(report.passed).toBe(true);
    expect(report.items.map((i) => i.status)).toEqual(['ok', 'info', 'ok', 'info']);
    expect(report.items[3].section).toBe('KLayout');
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
