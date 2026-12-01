import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildInteractiveShellScript } from '../../src/shellScript';

describe('ASIC Shell script', () => {
  it('runs with bash -c, loads the PDK quietly and ends in an interactive bash', () => {
    const script = buildInteractiveShellScript({ pdk: 'ihp-sg13g2' });
    const lines = script.split('\n');
    expect(lines[0]).toBe('{');
    expect(script).toContain('. /etc/profile');
    expect(script).toContain("export ASIC_EDU_PDK='ihp-sg13g2'");
    expect(script).toContain(". '/foss/designs/common/.designinit' >/dev/null 2>&1");
    expect(lines.at(-1)).toBe('exec bash -i');
  });

  describe.skipIf(process.platform === 'win32')('running it in bash', () => {
    const dirs: string[] = [];
    afterEach(() => {
      while (dirs.length > 0) {
        fs.rmSync(dirs.pop()!, { recursive: true, force: true });
      }
    });

    // A stand-in for IIC-OSIC-TOOLS: like the image's /etc/profile and
    // ~/.bashrc, the fake HOME's .profile and .bashrc source
    // $DESIGNS/.designinit, which sources common/.designinit, which prints the
    // banner with the PDK it loaded.
    it('prints the ASIC-EDU banner once, with the PDK that was picked', () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uoftasic-shell-'));
      dirs.push(root);
      const home = path.join(root, 'home');
      const designs = path.join(root, 'designs');
      fs.mkdirSync(home);
      fs.mkdirSync(path.join(designs, 'common'), { recursive: true });
      const hook = '[ -f "$DESIGNS/.designinit" ] && . "$DESIGNS/.designinit"\n';
      fs.writeFileSync(path.join(home, '.profile'), hook);
      fs.writeFileSync(path.join(home, '.bashrc'), hook);
      // Keeps Ubuntu's /etc/bash.bashrc from printing its sudo hint.
      fs.writeFileSync(path.join(home, '.hushlogin'), '');
      fs.writeFileSync(path.join(designs, '.designinit'), '. "$DESIGNS/common/.designinit"\n');
      fs.writeFileSync(
        path.join(designs, 'common', '.designinit'),
        'export PDK="${ASIC_EDU_PDK:-sky130A}"\necho "ASIC-EDU: PDK=$PDK"\n'
      );

      const script = buildInteractiveShellScript({ pdk: 'ihp-sg13g2', designsDir: designs });
      // What the user types, from a file. spawnSync's `input` would put a
      // socket on stdin, and Debian's bash then reads ~/.bashrc even for
      // `bash -c`, as it does for a command run over ssh, so the fake
      // ~/.bashrc would print one more banner. A terminal has a tty there.
      const typed = path.join(root, 'typed.txt');
      fs.writeFileSync(typed, 'echo "PDK in the shell: $PDK"\nexit\n');
      const stdin = fs.openSync(typed, 'r');
      const res = spawnSync('bash', ['-c', script], {
        env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, DESIGNS: designs },
        stdio: [stdin, 'pipe', 'pipe'],
        encoding: 'utf8',
        timeout: 20000,
      });
      fs.closeSync(stdin);
      const out = `${res.stdout}\n${res.stderr}`;
      const banners = out.split('\n').filter((l) => l.startsWith('ASIC-EDU:'));
      expect(banners).toEqual(['ASIC-EDU: PDK=ihp-sg13g2']);
      expect(res.stdout).toContain('PDK in the shell: ihp-sg13g2');
    });
  });
});
