import { CONTAINER_DESIGNS_DIR } from './config';
import { shellQuote } from './pathMapping';
import type { PdkDefinition } from './types';

/**
 * All open PDKs shipped in hpretl/iic-osic-tools:2026.11, plus sky130B and
 * gf180mcuC, which the image's sak-pdk-script.sh also knows, for custom images.
 * The standard cell libraries are the ones sak-pdk-script.sh picks. asap7 and
 * ics55 are new in 2026.11. Neither has a Magic technology, a netgen setup or
 * klayout-magic-pcells support. asap7 has XSchem symbols and ngspice models;
 * ics55 has no SPICE models, so no XSchem setup either. Checked in the
 * 2026.11 image: asap7's inverter testbench netlists in XSchem and simulates in
 * ngspice, and both PDKs run LibreLane's Classic flow (without the Magic and
 * netgen steps) and the KLayout DRC and LVS decks they ship.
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
    hasMagic: true,
    hasXschem: true,
    supports: 'XSchem, ngspice, Magic, netgen, KLayout with Magic PCells, LibreLane',
    limits: '',
  },
  'ihp-sg13g2': {
    id: 'ihp-sg13g2',
    label: 'IHP SG13G2 (130nm BiCMOS)',
    foundry: 'IHP 130nm BiCMOS',
    stdCellLibrary: 'sg13g2_stdcell',
    klayoutTech: 'sg13g2',
    magicTech: 'ihp-sg13g2',
    supportsKlayoutMagicPcells: true,
    hasMagic: true,
    hasXschem: true,
    supports: 'XSchem, ngspice, Magic, netgen, KLayout with Magic PCells, LibreLane',
    limits: '',
  },
  'ihp-sg13cmos5l': {
    id: 'ihp-sg13cmos5l',
    label: 'IHP SG13CMOS5L (130nm CMOS 5-metal)',
    foundry: 'IHP 130nm CMOS',
    stdCellLibrary: 'sg13cmos5l_stdcell',
    klayoutTech: 'sg13cmos5l',
    magicTech: 'ihp-sg13cmos5l',
    supportsKlayoutMagicPcells: true,
    hasMagic: true,
    hasXschem: true,
    supports: 'XSchem, ngspice, Magic, netgen, KLayout with Magic PCells, LibreLane',
    limits: '',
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
    hasMagic: true,
    hasXschem: true,
    supports: 'XSchem, ngspice, Magic, netgen, KLayout with Magic PCells, LibreLane',
    limits: '',
  },
  sky130B: {
    id: 'sky130B',
    label: 'SKY130B (SkyWater 130nm ReRAM variant)',
    foundry: 'SkyWater 130nm',
    stdCellLibrary: 'sky130_fd_sc_hd',
    klayoutTech: 'sky130B',
    magicTech: 'sky130B',
    supportsKlayoutMagicPcells: false,
    hasMagic: true,
    hasXschem: true,
    supports: 'XSchem, ngspice, Magic, netgen, KLayout, LibreLane',
    limits: '',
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
    hasMagic: true,
    hasXschem: true,
    supports: 'XSchem, ngspice, Magic, netgen, KLayout, LibreLane',
    limits: '',
  },
  asap7: {
    id: 'asap7',
    label: 'ASAP7 (7nm predictive FinFET)',
    foundry: 'ASU/ARM 7nm predictive',
    stdCellLibrary: 'asap7sc7p5t',
    klayoutTech: 'asap7',
    magicTech: 'asap7',
    supportsKlayoutMagicPcells: false,
    hasMagic: false,
    hasXschem: true,
    supports: 'XSchem, ngspice, KLayout (PCells, DRC, LVS), LibreLane. No Magic or netgen',
    limits: 'asap7 has no Magic technology or netgen setup; use KLayout for layout, DRC and LVS.',
  },
  ics55: {
    id: 'ics55',
    label: 'ICsprout 55nm (digital only)',
    foundry: 'ICsprout 55nm',
    stdCellLibrary: 'ICsprout55_SC9T_BASIC_SVT',
    klayoutTech: 'ics55',
    magicTech: 'ics55',
    supportsKlayoutMagicPcells: false,
    hasMagic: false,
    hasXschem: false,
    supports: 'Digital only: LibreLane, KLayout (DRC, LVS). No SPICE models, XSchem, Magic or netgen',
    limits: 'ics55 is digital only: no SPICE models, XSchem symbols, Magic or netgen.',
  },
};

/**
 * Tooltip text for the places that show the active PDK, saying which shells
 * it reaches. The extension puts the PDK into the shells it starts. The
 * desktop's terminal and icons start their own shells, which load sky130A,
 * the PDK the courses use, in a uoftasic/workspace clone.
 */
export const PDK_SWITCH_SCOPE =
  "Used by ASIC Shell terminals and by tools started from VS Code. The EDA desktop's own terminal and icons don't use it.";

/**
 * The PDK folders in /foss/pdks of hpretl/iic-osic-tools:2026.11, sky130A
 * first, for the PDK list before the extension has looked in the container.
 */
export const DEFAULT_IMAGE_PDKS = [
  'sky130A',
  'asap7',
  'gf180mcuD',
  'ics55',
  'ihp-sg13cmos5l',
  'ihp-sg13g2',
];

/**
 * The second line of a PDK's entry in the PDK picker: the tools it works with,
 * then its standard cell library. A custom PDK shows its label.
 */
export function pdkPickerDetail(pdk: PdkDefinition): string {
  const parts = [pdk.supports, pdk.stdCellLibrary ? `STD_CELL_LIBRARY=${pdk.stdCellLibrary}` : ''];
  return parts.filter(Boolean).join(' • ') || pdk.label;
}

/**
 * Why XSchem or Magic can't be used with `pdkId`, for a message in place of
 * starting it, or undefined when the PDK has the tool's setup. Without its
 * own technology, Magic opens with its "minimum" technology, which knows no
 * layer of the PDK.
 */
export function missingToolMessage(pdkId: string, tool: 'xschem' | 'magic'): string | undefined {
  const pdk = getPdkDefinition(pdkId);
  if (tool === 'magic' && !pdk.hasMagic) {
    return `${pdk.id} has no Magic technology, so Magic can't open its layouts. Use KLayout for ${pdk.id}'s layout, DRC and LVS, or switch to another PDK for Magic.`;
  }
  if (tool === 'xschem' && !pdk.hasXschem) {
    return `${pdk.id} has no SPICE models or XSchem symbols: it is a PDK for digital design only. Switch to another PDK for XSchem.`;
  }
  return undefined;
}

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
    hasMagic: true,
    hasXschem: true,
    supports: '',
    limits: '',
  };
}

/**
 * The PDKs to offer and the active PDK, for a course that lists its PDKs in
 * `uoftasic.allowedPdks`. `found` is what the image has (or the 2026.11 list
 * before the extension has looked). The course's PDKs come in the course's
 * order, without those the image lacks; if the image has none of them, the
 * course's list as it is, so the extension never falls back to a PDK the
 * course didn't name. The active PDK moves to the first of them when it isn't
 * one, as when an earlier PDK switch left `uoftasic.defaultPdk` on IHP.
 * `pinned`: one PDK, so there is nothing to switch to. With no course list,
 * everything stays as it is.
 */
export function applyAllowedPdks(
  found: readonly string[],
  active: string,
  allowed: readonly string[]
): { available: string[]; active: string; pinned: boolean } {
  if (allowed.length === 0) {
    return { available: [...found], active, pinned: false };
  }
  const inImage = allowed.filter((id) => found.includes(id));
  const available = inImage.length > 0 ? inImage : [...allowed];
  return {
    available,
    active: available.includes(active) ? active : available[0],
    pinned: available.length === 1,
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
 * Build the bash lines that put a container shell on `pdkId`. Terminals, tool
 * launches and the smoke test all start with these lines.
 *
 * In a uoftasic/workspace clone, `common/.designinit` loads the PDK named in
 * `ASIC_EDU_PDK`, so these lines export that variable and source the file. The
 * variable stays exported, so when an interactive shell sources `.designinit`
 * again through `~/.bashrc`, it loads the same PDK.
 *
 * The extension's own switch runs instead when the folder has no
 * `common/.designinit` (a generic design folder), or when sourcing it left
 * `PDK` on another PDK although `$PDK_ROOT/<pdk>` exists, as in a clone from
 * before `ASIC_EDU_PDK`, whose `.designinit` always loads sky130A. When the PDK
 * isn't in the image at all, `.designinit` has already warned and loaded
 * sky130A, and the shell stays on sky130A.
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
  const qPdk = shellQuote(pdk.id);
  const qDesignInit = shellQuote(`${designsDir}/common/.designinit`);
  const pdkDir = `"\${PDK_ROOT:-/foss/pdks}/"${qPdk}`;
  const redir = options?.quiet ? ' >/dev/null 2>&1' : '';

  const lines: string[] = [
    `export DESIGNS=${shellQuote(designsDir)}`,
    `export ASIC_EDU_PDK=${qPdk}`,
    `if [ -f ${qDesignInit} ]; then . ${qDesignInit}${redir}; fi`,
    `if [ ! -f ${qDesignInit} ] || { [ "\${PDK:-}" != ${qPdk} ] && [ -d ${pdkDir} ]; }; then`,
    ...buildPdkSwitchLines(pdk, designsDir).map((line) => `  ${line}`),
    'fi',
  ];
  return lines.join('\n');
}

/**
 * The extension's own PDK switch, for folders without a `common/.designinit`
 * or with one that doesn't read `ASIC_EDU_PDK`. It sources `sak-pdk-script.sh`
 * with `-e` and `-u` cleared (its last lines test unset variables), then sets
 * the variables that `.designinit` sets. For a PDK that klayout-magic-pcells
 * supports, it appends the workspace's `klayout/` folder to `KLAYOUT_PATH`
 * after the switch, because the switch replaces `KLAYOUT_PATH`.
 */
function buildPdkSwitchLines(pdk: PdkDefinition, designsDir: string): string[] {
  const qPdk = shellQuote(pdk.id);
  const pdkDir = `"\${PDK_ROOT:-/foss/pdks}/"${qPdk}`;
  const qKlayoutDir = shellQuote(`${designsDir}/klayout`);

  return [
    `if command -v sak-pdk-script.sh >/dev/null 2>&1 && [ -d ${pdkDir} ]; then`,
    `  _wb_flags=$-; set +eu; . sak-pdk-script.sh ${qPdk} >/dev/null 2>&1 || true; case "$_wb_flags" in *e*) set -e ;; esac; case "$_wb_flags" in *u*) set -u ;; esac; unset _wb_flags`,
    'fi',
    `export PDK=${qPdk}`,
    'export PDK_ROOT="\${PDK_ROOT:-/foss/pdks}"',
    `export PDKPATH="\${PDK_ROOT}/"${qPdk}`,
    pdk.stdCellLibrary
      ? `export STD_CELL_LIBRARY=${shellQuote(pdk.stdCellLibrary)}`
      : 'unset STD_CELL_LIBRARY',
    pdk.gfPdkOption
      ? `export GF_PDK_OPTION=${shellQuote(pdk.gfPdkOption)}`
      : 'unset GF_PDK_OPTION',
    // klayout-magic-pcells only for a PDK it supports, as in .designinit. For
    // another PDK it would add the supported PDKs' libraries and a Magic menu
    // that can't work on that PDK's layouts. It logs an error for a KMP_PDKS
    // name it doesn't support.
    ...(pdk.supportsKlayoutMagicPcells
      ? [
          `if [ -d ${qKlayoutDir} ]; then case ":\${KLAYOUT_PATH:-}:" in *:${qKlayoutDir}:*) ;; *) export KLAYOUT_PATH="\${KLAYOUT_PATH:+\${KLAYOUT_PATH}:}"${qKlayoutDir} ;; esac; fi`,
          `export KMP_PDKS=${qPdk}`,
        ]
      : ['unset KMP_PDKS']),
    `export KMP_CACHE_DIR=${shellQuote(`${designsDir}/.cache/klayout-magic-pcells`)}`,
    'export KMP_DRC_MODE="\${KMP_DRC_MODE:-flat}"',
    // An older workspace's common/xschemrc found none of the PDK's symbols, so
    // use the PDK's own xschemrc here.
    'if [ -f "\${PDKPATH}/libs.tech/xschem/xschemrc" ]; then export XSCHEMRC="\${PDKPATH}/libs.tech/xschem/xschemrc"; else unset XSCHEMRC; fi',
    'case ";\${QT_LOGGING_RULES:-};" in *";qt.qpa.theme.gnome=false;"*) ;; *) export QT_LOGGING_RULES="\${QT_LOGGING_RULES:+\${QT_LOGGING_RULES};}qt.qpa.theme.gnome=false" ;; esac',
  ];
}
