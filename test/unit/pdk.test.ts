import { describe, expect, it } from 'vitest';
import {
  buildPdkInitSnippet,
  DEFAULT_2026_08_PDKS,
  getPdkDefinition,
  parseDiscoveredPdks,
} from '../../src/pdk';

describe('pdk', () => {
  it('defines accurate stdcell, KLayout tech, and Magic tech for all 2026.08 open PDKs', () => {
    expect(DEFAULT_2026_08_PDKS).toEqual([
      'sky130A',
      'ihp-sg13g2',
      'ihp-sg13cmos5l',
      'gf180mcuD',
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
  });

  it('handles unknown custom PDKs gracefully', () => {
    const custom = getPdkDefinition('my-open-pdk');
    expect(custom.id).toBe('my-open-pdk');
    expect(custom.klayoutTech).toBe('my-open-pdk');
  });

  it('parses discovered /foss/pdks directories, filtering ciel and putting sky130A first', () => {
    const raw = `
ciel
gf180mcuD
ihp-sg13cmos5l
ihp-sg13g2
sky130A
versions.txt
[INFO] ignored banner
`;
    expect(parseDiscoveredPdks(raw)).toEqual([
      'sky130A',
      'gf180mcuD',
      'ihp-sg13cmos5l',
      'ihp-sg13g2',
    ]);
  });

  it('builds safe PDK init snippet preserving set -eu and re-appending klayout-magic-pcells path', () => {
    const snippet = buildPdkInitSnippet('gf180mcuD', { quiet: true });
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
});
