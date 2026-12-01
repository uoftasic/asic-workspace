import { CONTAINER_DESIGNS_DIR } from './config';
import { shellQuote } from './pathMapping';
import { buildPdkInitSnippet } from './pdk';

/**
 * Bash lines that load what a login shell loads (/etc/profile, then the first
 * of ~/.bash_profile, ~/.bash_login and ~/.profile), with their output thrown
 * away.
 *
 * In IIC-OSIC-TOOLS, /etc/profile runs the image's setup script, which sources
 * `$DESIGNS/.designinit`. In a uoftasic/workspace clone that prints the
 * `ASIC-EDU:` banner. The ASIC Shell ends in an interactive bash, whose
 * ~/.bashrc runs the same setup script and prints the banner, so it is printed
 * once, there.
 */
export const QUIET_LOGIN_ENVIRONMENT = [
  '{',
  '  if [ -r /etc/profile ]; then . /etc/profile; fi',
  '  for _wb_rc in "$HOME/.bash_profile" "$HOME/.bash_login" "$HOME/.profile"; do',
  '    if [ -r "$_wb_rc" ]; then . "$_wb_rc"; break; fi',
  '  done',
  '  unset _wb_rc',
  '} >/dev/null 2>&1',
].join('\n');

/**
 * Build the bash script an ASIC Shell terminal runs inside the container,
 * with `bash -c` (not `bash -lc`; the script loads the login environment
 * itself, quietly).
 *
 * It loads the login environment and the PDK without printing anything, goes
 * to the folder, runs `initialCommand` if there is one, and replaces itself
 * with an interactive bash. That shell's ~/.bashrc sources the workspace's
 * `.designinit` again, with `ASIC_EDU_PDK` still exported, so it stays on the
 * PDK and prints the `ASIC-EDU:` banner once.
 */
export function buildInteractiveShellScript(options: {
  pdk: string;
  containerCwd?: string;
  initialCommand?: string;
  /** Where the workspace is in the container; /foss/designs unless a test says otherwise. */
  designsDir?: string;
}): string {
  const designsDir = options.designsDir || CONTAINER_DESIGNS_DIR;
  const init = buildPdkInitSnippet(options.pdk, { designsDir, quiet: true });
  const cwd = options.containerCwd || designsDir;
  const lines = [
    QUIET_LOGIN_ENVIRONMENT,
    init,
    `cd ${shellQuote(cwd)} 2>/dev/null || cd ${shellQuote(designsDir)}`,
  ];
  if (options.initialCommand) {
    lines.push(options.initialCommand);
  }
  lines.push('exec bash -i');
  return lines.join('\n');
}
