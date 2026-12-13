import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyAllowedPdks,
  buildPdkInitSnippet,
  DEFAULT_IMAGE_PDKS,
  getPdkDefinition,
  missingToolMessage,
  parseDiscoveredPdks,
  pdkPickerDetail,
} from '../../src/pdk';

describe('pdk', () => {
  it('defines accurate stdcell, KLayout tech, and Magic tech for all 2026.11 open PDKs', () => {
    expect(DEFAULT_IMAGE_PDKS).toEqual([
      'sky130A',
      'asap7',
      'gf180mcuD',
      'ics55',
      'ihp-sg13cmos5l',
      'ihp-sg13g2',
    ]);

    expect(getPdkDefinition('sky130A')).toMatchObject({
      stdCellLibrary: 'sky130_fd_sc_hd',
      klayoutTech: 'sky130A',
      magicTech: 'sky130A',
    });
    expect(getPdkDefinition('ihp-sg13g2')).toMatchObject({
      stdCellLibrary: 'sg13g2_stdcell',
      klayoutTech: 'sg13g2',
      magicTech: 'ihp-sg13g2',
    });
    expect(getPdkDefinition('ihp-sg13cmos5l')).toMatchObject({
      stdCellLibrary: 'sg13cmos5l_stdcell',
      klayoutTech: 'sg13cmos5l',
      magicTech: 'ihp-sg13cmos5l',
    });
    expect(getPdkDefinition('gf180mcuD')).toMatchObject({
      stdCellLibrary: 'gf180mcu_fd_sc_mcu7t5v0',
      klayoutTech: 'gf180mcu',
      magicTech: 'gf180mcuD',
      gfPdkOption: 'D',
    });
    expect(getPdkDefinition('asap7')).toMatchObject({
      stdCellLibrary: 'asap7sc7p5t',
      klayoutTech: 'asap7',
      supportsKlayoutMagicPcells: false,
    });
    expect(getPdkDefinition('ics55')).toMatchObject({
      stdCellLibrary: 'ICsprout55_SC9T_BASIC_SVT',
      klayoutTech: 'ics55',
      supportsKlayoutMagicPcells: false,
    });
    expect(getPdkDefinition('asap7').gfPdkOption).toBeUndefined();
  });

  it('says what asap7 and ics55 support, and what they lack, in 2026.11', () => {
    // Checked in the 2026.11 image: asap7 has libs.tech/xschem and
    // libs.tech/ngspice but no magic or netgen folder; ics55 has none of the four.
    expect(getPdkDefinition('asap7')).toMatchObject({ hasMagic: false, hasXschem: true });
    expect(getPdkDefinition('ics55')).toMatchObject({ hasMagic: false, hasXschem: false });
    for (const pdk of ['sky130A', 'gf180mcuD', 'ihp-sg13g2', 'ihp-sg13cmos5l']) {
      expect(getPdkDefinition(pdk)).toMatchObject({ hasMagic: true, hasXschem: true, limits: '' });
      expect(missingToolMessage(pdk, 'magic')).toBeUndefined();
      expect(missingToolMessage(pdk, 'xschem')).toBeUndefined();
    }
    expect(getPdkDefinition('asap7').limits).toBe(
      'asap7 has no Magic technology or netgen setup; use KLayout for layout, DRC and LVS.'
    );
    expect(getPdkDefinition('ics55').limits).toBe(
      'ics55 is digital only: no SPICE models, XSchem symbols, Magic or netgen.'
    );

    expect(missingToolMessage('asap7', 'magic')).toContain('asap7 has no Magic technology');
    expect(missingToolMessage('asap7', 'xschem')).toBeUndefined();
    expect(missingToolMessage('ics55', 'magic')).toContain('ics55 has no Magic technology');
    expect(missingToolMessage('ics55', 'xschem')).toContain('digital design only');
    // A custom PDK isn't stopped: the extension can't know what it has.
    expect(missingToolMessage('my-open-pdk', 'magic')).toBeUndefined();

    expect(pdkPickerDetail(getPdkDefinition('asap7'))).toBe(
      'XSchem, ngspice, KLayout (PCells, DRC, LVS), LibreLane. No Magic or netgen • STD_CELL_LIBRARY=asap7sc7p5t'
    );
    expect(pdkPickerDetail(getPdkDefinition('ics55'))).toBe(
      'Digital only: LibreLane, KLayout (DRC, LVS). No SPICE models, XSchem, Magic or netgen • STD_CELL_LIBRARY=ICsprout55_SC9T_BASIC_SVT'
    );
    expect(pdkPickerDetail(getPdkDefinition('my-open-pdk'))).toBe('my-open-pdk (Custom PDK)');
  });

  it('handles unknown custom PDKs gracefully', () => {
    const custom = getPdkDefinition('my-open-pdk');
    expect(custom.id).toBe('my-open-pdk');
    expect(custom.klayoutTech).toBe('my-open-pdk');
  });

  it('parses discovered /foss/pdks directories, filtering ciel and putting sky130A first', () => {
    // ls -1 /foss/pdks in hpretl/iic-osic-tools:2026.11.
    const raw = `
asap7
ciel
gf180mcuD
ics55
ihp-sg13cmos5l
ihp-sg13g2
sky130A
versions.txt
[INFO] ignored banner
`;
    expect(parseDiscoveredPdks(raw)).toEqual(DEFAULT_IMAGE_PDKS);
  });

  describe('a course\'s allowedPdks', () => {
    const found = ['sky130A', 'gf180mcuD', 'ihp-sg13cmos5l', 'ihp-sg13g2'];

    it('changes nothing without a course list', () => {
      expect(applyAllowedPdks(found, 'ihp-sg13g2', [])).toEqual({
        available: found,
        active: 'ihp-sg13g2',
        pinned: false,
      });
      // Not even an active PDK the image lacks, as 0.2.3 left it.
      expect(applyAllowedPdks(found, 'sky130B', []).active).toBe('sky130B');
      expect(applyAllowedPdks(['sky130A'], 'sky130A', []).pinned).toBe(false);
    });

    it('pins one PDK, over an IHP default left by an earlier switch', () => {
      expect(applyAllowedPdks(found, 'ihp-sg13g2', ['sky130A'])).toEqual({
        available: ['sky130A'],
        active: 'sky130A',
        pinned: true,
      });
    });

    it('offers several in the course\'s order, without those the image lacks', () => {
      expect(applyAllowedPdks(found, 'sky130A', ['ihp-sg13g2', 'sky130B', 'sky130A'])).toEqual({
        available: ['ihp-sg13g2', 'sky130A'],
        active: 'sky130A',
        pinned: false,
      });
      expect(applyAllowedPdks(found, 'gf180mcuD', ['ihp-sg13g2', 'sky130A']).active).toBe(
        'ihp-sg13g2'
      );
      // One of the course's PDKs is in the image: nothing to switch to.
      expect(applyAllowedPdks(found, 'sky130A', ['sky130A', 'sky130B'])).toMatchObject({
        available: ['sky130A'],
        pinned: true,
      });
    });

    it('keeps to the course\'s list when the image has none of it', () => {
      expect(applyAllowedPdks(found, 'sky130A', ['my-pdk'])).toEqual({
        available: ['my-pdk'],
        active: 'my-pdk',
        pinned: true,
      });
    });
  });

  it('hands the PDK to common/.designinit through ASIC_EDU_PDK and keeps its own switch as a fallback', () => {
    const snippet = buildPdkInitSnippet('gf180mcuD', { quiet: true });
    const lines = snippet.split('\n');
    expect(lines[0]).toBe("export DESIGNS='/foss/designs'");
    expect(lines[1]).toBe("export ASIC_EDU_PDK='gf180mcuD'");
    expect(lines[2]).toBe(
      "if [ -f '/foss/designs/common/.designinit' ]; then . '/foss/designs/common/.designinit' >/dev/null 2>&1; fi"
    );
    // The fallback runs without .designinit, or when .designinit left another PDK
    // although the requested one exists in the image.
    expect(lines[3]).toBe(
      `if [ ! -f '/foss/designs/common/.designinit' ] || { [ "\${PDK:-}" != 'gf180mcuD' ] && [ -d "\${PDK_ROOT:-/foss/pdks}/"'gf180mcuD' ]; }; then`
    );
    expect(snippet).toContain('sak-pdk-script.sh');
    expect(snippet).toContain('set +eu');
    expect(snippet).toContain("export PDK='gf180mcuD'");
    expect(snippet).toContain("export STD_CELL_LIBRARY='gf180mcu_fd_sc_mcu7t5v0'");
    expect(snippet).toContain("export GF_PDK_OPTION='D'");
    expect(snippet).toContain("export KMP_PDKS='gf180mcuD'");
    // KLAYOUT_PATH append MUST come after sak-pdk-script.sh
    expect(snippet.indexOf('KLAYOUT_PATH')).toBeGreaterThan(
      snippet.indexOf('sak-pdk-script.sh')
    );
    expect(snippet).toContain('qt.qpa.theme.gnome=false');
  });

  it('leaves klayout-magic-pcells off KLAYOUT_PATH for a PDK it does not support', () => {
    for (const pdk of ['asap7', 'ics55']) {
      const snippet = buildPdkInitSnippet(pdk);
      expect(snippet).toContain('unset KMP_PDKS');
      expect(snippet).not.toContain("'/foss/designs/klayout'");
    }
    expect(buildPdkInitSnippet('sky130A')).toContain("'/foss/designs/klayout'");
  });

  it('unsets variables the fallback cannot fill for PDKs the tables do not know', () => {
    const sky130b = buildPdkInitSnippet('sky130B');
    expect(sky130b).toContain('unset KMP_PDKS');
    expect(sky130b).toContain('unset GF_PDK_OPTION');
    const custom = buildPdkInitSnippet("odd'pdk");
    expect(custom).toContain('unset STD_CELL_LIBRARY');
    expect(custom).toContain("export ASIC_EDU_PDK='odd'\\''pdk'");
    expect(custom).not.toContain("odd'pdk");
  });

  describe.skipIf(process.platform === 'win32')('running the snippet in bash', () => {
    const tmpDirs: string[] = [];
    afterEach(() => {
      while (tmpDirs.length > 0) {
        fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
      }
    });

    // A stand-in for the image and a workspace: PDK folders under PDK_ROOT,
    // and a common/.designinit that either reads ASIC_EDU_PDK or, like a clone
    // from before it existed, always loads sky130A. No sak-pdk-script.sh.
    function run(
      pdk: string,
      designinit: 'new' | 'old' | 'none'
    ): Record<string, string> {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uoftasic-pdk-'));
      tmpDirs.push(root);
      const pdkRoot = path.join(root, 'pdks');
      for (const p of ['sky130A', 'ihp-sg13g2']) {
        fs.mkdirSync(path.join(pdkRoot, p, 'libs.tech'), { recursive: true });
      }
      const designs = path.join(root, 'designs');
      fs.mkdirSync(path.join(designs, 'common'), { recursive: true });
      fs.mkdirSync(path.join(designs, 'klayout'));
      if (designinit !== 'none') {
        const pick =
          designinit === 'new'
            ? 'p=sky130A; if [ -n "${ASIC_EDU_PDK:-}" ] && [ -d "$PDK_ROOT/$ASIC_EDU_PDK" ]; then p=$ASIC_EDU_PDK; fi'
            : 'p=sky130A';
        fs.writeFileSync(
          path.join(designs, 'common', '.designinit'),
          `${pick}\nexport PDK=$p PDKPATH="$PDK_ROOT/$p" FROM_DESIGNINIT=1\n`
        );
      }
      const script = [
        'set -euo pipefail',
        buildPdkInitSnippet(pdk, { designsDir: designs, quiet: true }),
        'for v in PDK PDKPATH ASIC_EDU_PDK KMP_PDKS FROM_DESIGNINIT; do echo "$v=${!v:-}"; done',
      ].join('\n');
      const out = execFileSync('bash', ['-c', script], {
        env: { PATH: process.env.PATH, PDK_ROOT: pdkRoot },
        encoding: 'utf8',
      });
      const vars: Record<string, string> = {};
      for (const line of out.trim().split('\n')) {
        const eq = line.indexOf('=');
        vars[line.slice(0, eq)] = line.slice(eq + 1).replace(pdkRoot, '$PDK_ROOT');
      }
      return vars;
    }

    it('leaves the switch to a .designinit that reads ASIC_EDU_PDK', () => {
      expect(run('ihp-sg13g2', 'new')).toEqual({
        PDK: 'ihp-sg13g2',
        PDKPATH: '$PDK_ROOT/ihp-sg13g2',
        ASIC_EDU_PDK: 'ihp-sg13g2',
        KMP_PDKS: '',
        FROM_DESIGNINIT: '1',
      });
    });

    it('switches itself after an older .designinit that loaded sky130A', () => {
      expect(run('ihp-sg13g2', 'old')).toMatchObject({
        PDK: 'ihp-sg13g2',
        PDKPATH: '$PDK_ROOT/ihp-sg13g2',
        KMP_PDKS: 'ihp-sg13g2',
      });
      // sky130A needs no fallback after either .designinit.
      expect(run('sky130A', 'old')).toMatchObject({ PDK: 'sky130A', KMP_PDKS: '' });
    });

    it('switches itself in a folder with no common/.designinit', () => {
      expect(run('ihp-sg13g2', 'none')).toMatchObject({
        PDK: 'ihp-sg13g2',
        KMP_PDKS: 'ihp-sg13g2',
        FROM_DESIGNINIT: '',
      });
    });

    it('keeps the sky130A that .designinit loaded when the PDK is not in the image', () => {
      expect(run('gf180mcuD', 'new')).toMatchObject({ PDK: 'sky130A', KMP_PDKS: '' });
      expect(run('gf180mcuD', 'old')).toMatchObject({ PDK: 'sky130A', KMP_PDKS: '' });
    });
  });
});
