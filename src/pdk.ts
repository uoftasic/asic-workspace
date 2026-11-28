import { CONTAINER_DESIGNS_DIR } from './config';
import { shellQuote } from './pathMapping';
import type { PdkDefinition } from './types';

/**
 * All open PDKs shipped in hpretl/iic-osic-tools:2026.08 (plus sky130B/gf180mcuC
 * supported by sak-pdk-script.sh for forward/custom-image compatibility).
 */
export const KNOWN_PDKS: Record<string, PdkDefinition> = {
  sky130A: {
    id: 'sky130A',
    label: 'SKY130A (SkyWater 130nm — UofT ASIC default)',
    foundry: 'SkyWater 130nm',
    stdCellLibrary: 'sky130_fd_sc_hd',
    klayoutTech: 'sky130A',
    magicTech: 'sky130A',
    supportsKlayoutMagicPcells: true,
  },
  'ihp-sg13g2': {
    id: 'ihp-sg13g2',
    label: 'IHP SG13G2 (130nm BiCMOS)',
    foundry: 'IHP 130nm BiCMOS',
    stdCellLibrary: 'sg13g2_stdcell',
    klayoutTech: 'sg13g2',
    magicTech: 'ihp-sg13g2',
    supportsKlayoutMagicPcells: true,
  },
  'ihp-sg13cmos5l': {
    id: 'ihp-sg13cmos5l',
    label: 'IHP SG13CMOS5L (130nm CMOS 5-metal)',
    foundry: 'IHP 130nm CMOS',
    stdCellLibrary: 'sg13cmos5l_stdcell',
    klayoutTech: 'sg13cmos5l',
    magicTech: 'ihp-sg13cmos5l',
    supportsKlayoutMagicPcells: true,
  },
  gf180mcuD: {
    id: 'gf180mcuD',
    label: 'GF180MCU D (GlobalFoundries 180nm)',
    foundry: 'GlobalFoundries 180nm',
    stdCellLibrary: 'gf180mcu_fd_sc_mcu7t5v0',
    klayoutTech: 'gf180mcu',
    magicTech: 'gf180mcuD',
    gfPdkOption: 'D',
    supportsKlayoutMagicPcells: true,
  },
  sky130B: {
    id: 'sky130B',
    label: 'SKY130B (SkyWater 130nm ReRAM variant)',
    foundry: 'SkyWater 130nm',
    stdCellLibrary: 'sky130_fd_sc_hd',
    klayoutTech: 'sky130B',
    magicTech: 'sky130B',
    supportsKlayoutMagicPcells: false,
  },
  gf180mcuC: {
    id: 'gf180mcuC',
    label: 'GF180MCU C (GlobalFoundries 180nm)',
    foundry: 'GlobalFoundries 180nm',
    stdCellLibrary: 'gf180mcu_fd_sc_mcu7t5v0',
    klayoutTech: 'gf180mcu',
    magicTech: 'gf180mcuC',
    gfPdkOption: 'C',
    supportsKlayoutMagicPcells: false,
  },
};

export const DEFAULT_2026_08_PDKS = [
  'sky130A',
  'ihp-sg13g2',
  'ihp-sg13cmos5l',
  'gf180mcuD',
];

export function getPdkDefinition(pdkId: string): PdkDefinition {
  const known = KNOWN_PDKS[pdkId];
  if (known) {
    return known;
  }
  return {
    id: pdkId,
    label: `${pdkId} (Custom PDK)`,
    foundry: 'Open PDK',
    stdCellLibrary: '',
    klayoutTech: pdkId,
    magicTech: pdkId,
    supportsKlayoutMagicPcells: false,
  };
}

/**
 * Parse output of listing `/foss/pdks` directories inside the container,
 * filtering out non-PDK entries such as `ciel` and metadata files.
 */
export function parseDiscoveredPdks(rawOutput: string): string[] {
  const ignored = new Set(['ciel', 'versions.txt', '.', '..']);
  const found: string[] = [];
  for (const rawLine of rawOutput.split(/\r?\n/)) {
    const name = rawLine.trim().replace(/\/+$/, '');
    if (!name || ignored.has(name) || name.startsWith('[')) {
      continue;
    }
    if (!/^[A-Za-z0-9._-]+$/.test(name)) {
      continue;
    }
    if (!found.includes(name)) {
      found.push(name);
    }
  }
  // Keep sky130A first when present for UofT ASIC ergonomics
  found.sort((a, b) => {
    if (a === 'sky130A') {
      return -1;
    }
    if (b === 'sky130A') {
      return 1;
    }
    return a.localeCompare(b);
  });
  return found;
}

/**
 * Build a POSIX bash initialization snippet that cleanly loads workspace `.designinit` (when present),
 * switches to the requested PDK using `sak-pdk-script.sh` safely under `set -eu`, preserves
 * `klayout-magic-pcells` on `KLAYOUT_PATH`, sets `KMP_PDKS` & `XSCHEMRC`, and suppresses Qt GNOME
 * D-Bus portal log noise.
 */
export function buildPdkInitSnippet(
  pdkId: string,
  options?: {
    designsDir?: string;
    quiet?: boolean;
  }
): string {
  const pdk = getPdkDefinition(pdkId);
  const designsDir = options?.designsDir || CONTAINER_DESIGNS_DIR;
  const qDesigns = shellQuote(designsDir);
  const qPdk = shellQuote(pdk.id);
  const qStdCell = shellQuote(pdk.stdCellLibrary);
  const redir = options?.quiet ? ' >/dev/null 2>&1' : '';

  const lines: string[] = [
    `export DESIGNS=${qDesigns}`,
    `if [ -f "${designsDir}/common/.designinit" ]; then . "${designsDir}/common/.designinit"${redir}; fi`,
    `if command -v sak-pdk-script.sh >/dev/null 2>&1 && [ -d "\${PDK_ROOT:-/foss/pdks}/${pdk.id}" ]; then`,
    `  _wb_flags=$-; set +eu; . sak-pdk-script.sh ${qPdk} >/dev/null 2>&1 || true; case "$_wb_flags" in *e*) set -e ;; esac; case "$_wb_flags" in *u*) set -u ;; esac; unset _wb_flags`,
    `fi`,
    `export PDK=${qPdk}`,
    `export PDK_ROOT="\${PDK_ROOT:-/foss/pdks}"`,
    `export PDKPATH="\${PDK_ROOT}/${pdk.id}"`,
  ];

  if (pdk.stdCellLibrary) {
    lines.push(`export STD_CELL_LIBRARY=${qStdCell}`);
  }
  if (pdk.gfPdkOption) {
    lines.push(`export GF_PDK_OPTION=${shellQuote(pdk.gfPdkOption)}`);
  }

  // Re-append workspace klayout salt packages AFTER sak-pdk-script.sh (which overwrites KLAYOUT_PATH)
  lines.push(
    `if [ -d "${designsDir}/klayout" ]; then case ":\${KLAYOUT_PATH:-}:" in *":${designsDir}/klayout:"*) ;; *) export KLAYOUT_PATH="\${KLAYOUT_PATH:+\${KLAYOUT_PATH}:}${designsDir}/klayout" ;; esac; fi`,
    `export KMP_PDKS=${qPdk}`,
    `export KMP_CACHE_DIR="${designsDir}/.cache/klayout-magic-pcells"`,
    `export KMP_DRC_MODE="\${KMP_DRC_MODE:-flat}"`,
    // XSCHEMRC: use workspace's common/xschemrc when present (uses $PDK_ROOT/$PDK dynamically!) else PDK's own xschemrc
    `if [ -f "${designsDir}/common/xschemrc" ]; then export XSCHEMRC="${designsDir}/common/xschemrc"; elif [ -f "\${PDKPATH}/libs.tech/xschem/xschemrc" ]; then export XSCHEMRC="\${PDKPATH}/libs.tech/xschem/xschemrc"; fi`,
    `case ";\${QT_LOGGING_RULES:-};" in *";qt.qpa.theme.gnome=false;"*) ;; *) export QT_LOGGING_RULES="\${QT_LOGGING_RULES:+\${QT_LOGGING_RULES};}qt.qpa.theme.gnome=false" ;; esac`
  );

  return lines.join('\n');
}
