import { describe, expect, it } from 'vitest';
import {
  buildKlayoutCommand,
  buildMagicCommand,
  buildNgspiceCommand,
  buildRunScriptCommand,
  buildSurferContainerCommand,
  buildXschemCommand,
  resolveSurferCustomEditorViewType,
} from '../../src/toolCommands';

describe('toolLauncher command builders', () => {
  it('builds XSchem command with active PDK and target schematic directory', () => {
    const cmd = buildXschemCommand('ihp-sg13g2', '/foss/designs/lab 1/amp.sch');
    expect(cmd).toContain("export PDK='ihp-sg13g2'");
    expect(cmd).toContain('export DISPLAY=":1"');
    expect(cmd).toContain("cd '/foss/designs/lab 1'");
    expect(cmd).toContain("exec xschem --rcfile \"${XSCHEMRC}\" '/foss/designs/lab 1/amp.sch'");
  });

  it('builds KLayout command with correct initial-technology and -n tech for every 2026.11 PDK', () => {
    // The <name> in each PDK's libs.tech/klayout/tech/*.lyt in 2026.11.
    const cases: Array<[string, string]> = [
      ['sky130A', 'sky130A'],
      ['ihp-sg13g2', 'sg13g2'],
      ['ihp-sg13cmos5l', 'sg13cmos5l'],
      ['gf180mcuD', 'gf180mcu'],
      ['asap7', 'asap7'],
      ['ics55', 'ics55'],
    ];
    for (const [pdk, tech] of cases) {
      const cmd = buildKlayoutCommand(pdk, '/foss/designs/chip.gds');
      expect(cmd).toContain(`"initial-technology", %s`);
      expect(cmd).toContain(`-n '${tech}' '/foss/designs/chip.gds'`);
      expect(cmd).toContain('exec klayout -e -rm');
    }
  });

  it('builds Magic command using X11 driver and PDK magicrc / tech', () => {
    const cmd = buildMagicCommand('gf180mcuD', '/foss/designs/inv.mag');
    expect(cmd).toContain('gf180mcuD.magicrc');
    expect(cmd).toContain("exec magic -d X11 -T 'gf180mcuD' '/foss/designs/inv.mag'");
  });

  it('builds ngspice, Python/shell script, and container Surfer commands', () => {
    expect(buildNgspiceCommand('/foss/designs/tb.spice')).toBe(
      "ngspice '/foss/designs/tb.spice'"
    );
    expect(buildRunScriptCommand('/foss/designs/plot.py')).toBe(
      "python3 '/foss/designs/plot.py'"
    );
    expect(buildRunScriptCommand('/foss/designs/flow.sh')).toBe(
      "bash '/foss/designs/flow.sh'"
    );
    expect(buildSurferContainerCommand('/foss/designs/wave.fst')).toContain(
      "exec surfer '/foss/designs/wave.fst'"
    );
  });

  it('extracts custom editor viewType dynamically from surfer-project.surfer packageJSON', () => {
    expect(
      resolveSurferCustomEditorViewType({
        contributes: {
          customEditors: [{ viewType: 'surfer.waveformViewer' }],
        },
      })
    ).toBe('surfer.waveformViewer');
    expect(resolveSurferCustomEditorViewType({})).toBeUndefined();
    expect(resolveSurferCustomEditorViewType(null)).toBeUndefined();
  });
});
