import * as path from 'node:path';
import { CONTAINER_DESIGNS_DIR } from './config';
import { shellQuote } from './pathMapping';
import { buildPdkInitSnippet, getPdkDefinition } from './pdk';

export const SURFER_EXTENSION_ID = 'surfer-project.surfer';

/**
 * Pure bash command builders for launching EDA GUI tools inside the container on DISPLAY=:1.
 * Kept free of VS Code API imports so unit tests and live container E2E tests execute the exact same commands.
 */
export function buildXschemCommand(
  pdkId: string,
  containerFilePath?: string
): string {
  const init = buildPdkInitSnippet(pdkId, { quiet: true });
  const targetDir = containerFilePath
    ? path.posix.dirname(containerFilePath)
    : CONTAINER_DESIGNS_DIR;
  const fileArg = containerFilePath ? ` ${shellQuote(containerFilePath)}` : '';
  return [
    init,
    'export DISPLAY=":1"',
    `cd ${shellQuote(targetDir)} 2>/dev/null || cd ${shellQuote(CONTAINER_DESIGNS_DIR)}`,
    `if [ -n "\${XSCHEMRC:-}" ] && [ -f "\${XSCHEMRC}" ]; then`,
    `  exec xschem --rcfile "\${XSCHEMRC}"${fileArg}`,
    'else',
    `  exec xschem${fileArg}`,
    'fi',
  ].join('\n');
}

export function buildKlayoutCommand(
  pdkId: string,
  containerFilePath?: string
): string {
  const pdk = getPdkDefinition(pdkId);
  const init = buildPdkInitSnippet(pdkId, { quiet: true });
  const targetDir = containerFilePath
    ? path.posix.dirname(containerFilePath)
    : CONTAINER_DESIGNS_DIR;
  const qTech = shellQuote(pdk.klayoutTech);
  const initPy = `/tmp/uoftasic_klayout_${pdk.klayoutTech.replace(/[^A-Za-z0-9_-]/g, '_')}.py`;
  const qInitPy = shellQuote(initPy);
  const fileArgs = containerFilePath
    ? ` -n ${qTech} ${shellQuote(containerFilePath)}`
    : '';

  return [
    init,
    'export DISPLAY=":1"',
    `cd ${shellQuote(targetDir)} 2>/dev/null || cd ${shellQuote(CONTAINER_DESIGNS_DIR)}`,
    `printf 'import pya\\npya.Application.instance().set_config("initial-technology", %s)\\n' ${shellQuote(JSON.stringify(pdk.klayoutTech))} > ${qInitPy}`,
    `exec klayout -e -rm ${qInitPy}${fileArgs}`,
  ].join('\n');
}

export function buildMagicCommand(
  pdkId: string,
  containerFilePath?: string
): string {
  const pdk = getPdkDefinition(pdkId);
  const init = buildPdkInitSnippet(pdkId, { quiet: true });
  const targetDir = containerFilePath
    ? path.posix.dirname(containerFilePath)
    : CONTAINER_DESIGNS_DIR;
  const qMagicTech = shellQuote(pdk.magicTech);
  const fileArg = containerFilePath ? ` ${shellQuote(containerFilePath)}` : '';

  return [
    init,
    'export DISPLAY=":1"',
    `cd ${shellQuote(targetDir)} 2>/dev/null || cd ${shellQuote(CONTAINER_DESIGNS_DIR)}`,
    `MAGICRC_FILE="\${PDKPATH}/libs.tech/magic/${pdk.magicTech}.magicrc"`,
    'if [ -f "${MAGICRC_FILE}" ]; then',
    `  exec magic -d X11 -rcfile "\${MAGICRC_FILE}"${fileArg}`,
    'else',
    `  exec magic -d X11 -T ${qMagicTech}${fileArg}`,
    'fi',
  ].join('\n');
}

export function buildSurferContainerCommand(containerFilePath?: string): string {
  const targetDir = containerFilePath
    ? path.posix.dirname(containerFilePath)
    : CONTAINER_DESIGNS_DIR;
  const fileArg = containerFilePath ? ` ${shellQuote(containerFilePath)}` : '';
  return [
    'export DISPLAY=":1"',
    `cd ${shellQuote(targetDir)} 2>/dev/null || cd ${shellQuote(CONTAINER_DESIGNS_DIR)}`,
    `exec surfer${fileArg}`,
  ].join('\n');
}

export function buildNgspiceCommand(containerFilePath: string): string {
  return `ngspice ${shellQuote(containerFilePath)}`;
}

export function buildRunScriptCommand(containerFilePath: string): string {
  const ext = path.posix.extname(containerFilePath).toLowerCase();
  if (ext === '.py') {
    return `python3 ${shellQuote(containerFilePath)}`;
  }
  return `bash ${shellQuote(containerFilePath)}`;
}

/**
 * Inspect the installed Surfer VS Code extension to extract its registered custom editor viewType.
 */
export function resolveSurferCustomEditorViewType(
  extPackageJson: unknown
): string | undefined {
  if (!extPackageJson || typeof extPackageJson !== 'object') {
    return undefined;
  }
  const contributes = (extPackageJson as Record<string, unknown>).contributes;
  if (!contributes || typeof contributes !== 'object') {
    return undefined;
  }
  const editors = (contributes as Record<string, unknown>).customEditors;
  if (Array.isArray(editors) && editors.length > 0) {
    const first = editors[0] as Record<string, unknown>;
    if (typeof first?.viewType === 'string' && first.viewType) {
      return first.viewType;
    }
  }
  return undefined;
}
