import { CONTAINER_DESIGNS_DIR, DEFAULT_PDK } from './config';
import type { ContainerManager } from './containerManager';
import { buildPdkInitSnippet } from './pdk';
import type { SmokeCheckItem, SmokeTestReport } from './types';

/**
 * Parse output from `workspace/scripts/smoke_test.sh` (or generic EDA check) into structured checks.
 */
export function parseSmokeTestOutput(
  rawOutput: string,
  exitCode: number
): SmokeTestReport {
  const items: SmokeCheckItem[] = [];
  let section = 'Core Tools & PDK';
  let sawPassBanner = false;
  let sawFail = false;

  for (const rawLine of rawOutput.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }

    const secMatch = /^---\s+(.+?)\s+---$/.exec(trimmed);
    if (secMatch) {
      section = secMatch[1];
      continue;
    }

    if (trimmed === '=== All checks passed ===') {
      sawPassBanner = true;
      continue;
    }
    if (trimmed === '=== Some checks failed ===') {
      sawFail = true;
      continue;
    }

    const okMatch = /^OK\s{2,}(.+)$/.exec(trimmed);
    if (okMatch) {
      items.push({ status: 'ok', label: okMatch[1].trim(), section });
      continue;
    }

    const failMatch = /^FAIL\s{2,}(.+)$/.exec(trimmed);
    if (failMatch) {
      sawFail = true;
      items.push({ status: 'fail', label: failMatch[1].trim(), section });
      continue;
    }

    const warnMatch = /^WARN\s{2,}(.+)$/.exec(trimmed);
    if (warnMatch) {
      items.push({ status: 'warn', label: warnMatch[1].trim(), section });
      continue;
    }

    // smoke_test.sh's INFO lines say what a PDK has no setup for, such as
    // Magic for asap7. They aren't faults.
    const infoMatch = /^INFO\s{2,}(.+)$/.exec(trimmed);
    if (infoMatch) {
      items.push({ status: 'info', label: infoMatch[1].trim(), section });
      continue;
    }

    // Attach indented detail lines (e.g. ngspice version or remediation hints) to the last item
    if (/^\s{2,}\S/.test(line) && items.length > 0) {
      const prev = items[items.length - 1];
      prev.detail = prev.detail ? `${prev.detail}\n${trimmed}` : trimmed;
    }
  }

  const passed = exitCode === 0 && !sawFail && (sawPassBanner || items.length > 0);
  return {
    passed,
    exitCode,
    timestamp: new Date().toISOString(),
    items,
    rawOutput,
  };
}

/**
 * Run `smoke_test.sh` (in a UofT ASIC workspace) or a generic toolchain check inside the container.
 */
export async function runSmokeTest(
  manager: ContainerManager,
  onOutput?: (line: string) => void
): Promise<SmokeTestReport> {
  const status = manager.getStatus();
  const isWorkspace = status.workspaceKind === 'uoftasic';
  // smoke_test.sh checks sky130A, the PDK the courses use, and warns when the
  // shell that runs it is on another PDK. So its shell starts on sky130A
  // whatever PDK the terminals use; a generic folder checks the active PDK.
  const init = buildPdkInitSnippet(isWorkspace ? DEFAULT_PDK : status.activePdk, {
    designsDir: CONTAINER_DESIGNS_DIR,
    quiet: true,
  });

  const script = isWorkspace
    ? [init, `bash ${CONTAINER_DESIGNS_DIR}/scripts/smoke_test.sh`].join('\n')
    : [
        init,
        'fail=0',
        'for t in ngspice xschem magic netgen yosys klayout verilator surfer; do',
        '  if command -v "$t" >/dev/null 2>&1; then echo "OK  $t"; else echo "FAIL  $t not found"; fail=1; fi',
        'done',
        'if [ -d "${PDKPATH:-}" ]; then echo "OK  PDK ${PDK} at ${PDKPATH}"; else echo "FAIL  PDK ${PDK:-unset} not found"; fail=1; fi',
        'if [ "$fail" -eq 0 ]; then echo "=== All checks passed ==="; else echo "=== Some checks failed ==="; exit 1; fi',
      ].join('\n');

  const res = await manager.execInContainer(['bash', '-lc', script], {
    timeoutMs: 90000,
    onStdoutLine: onOutput,
    onStderrLine: onOutput,
  });

  const combined = [res.stdout, res.stderr].filter(Boolean).join('\n');
  return parseSmokeTestOutput(combined, res.exitCode);
}
