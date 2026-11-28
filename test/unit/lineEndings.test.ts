import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  bufferHasCrlf,
  findCrlfFiles,
  fixCrlfInFiles,
  isLineEndingSensitiveFile,
} from '../../src/lineEndings';

const tmpDirs: string[] = [];

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('lineEndings', () => {
  it('identifies shell and EDA config files sensitive to CRLF', () => {
    expect(isLineEndingSensitiveFile('/ws/scripts/start.sh')).toBe(true);
    expect(isLineEndingSensitiveFile('/ws/common/.designinit')).toBe(true);
    expect(isLineEndingSensitiveFile('/ws/common/xschemrc')).toBe(true);
    expect(isLineEndingSensitiveFile('/ws/.magicrc')).toBe(true);
    expect(isLineEndingSensitiveFile('/ws/notes.md')).toBe(false);
    expect(isLineEndingSensitiveFile('/ws/sim.py')).toBe(false);
  });

  it('finds CRLF files, ignores .git and node_modules, and preserves executable bits on fix', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uoftasic-eol-'));
    tmpDirs.push(dir);

    fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'common'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'node_modules'), { recursive: true });

    const badSh = path.join(dir, 'scripts', 'run.sh');
    const goodSh = path.join(dir, 'scripts', 'ok.sh');
    const badInit = path.join(dir, 'common', '.designinit');
    const gitHook = path.join(dir, '.git', 'hook.sh');

    fs.writeFileSync(badSh, '#!/usr/bin/env bash\r\necho hi\r\n');
    fs.chmodSync(badSh, 0o755);
    fs.writeFileSync(goodSh, '#!/usr/bin/env bash\necho ok\n');
    fs.writeFileSync(badInit, 'export PDK=sky130A\r\n');
    fs.writeFileSync(gitHook, '#!/bin/sh\r\n');

    const hits = findCrlfFiles(dir);
    expect(hits.sort()).toEqual([badInit, badSh].sort());

    const fixed = fixCrlfInFiles(hits);
    expect(fixed).toHaveLength(2);
    expect(bufferHasCrlf(fs.readFileSync(badSh))).toBe(false);
    expect(bufferHasCrlf(fs.readFileSync(badInit))).toBe(false);
    expect(fs.readFileSync(badSh, 'utf8')).toBe('#!/usr/bin/env bash\necho hi\n');

    // Executable mode must be preserved (important on POSIX / Apple virtiofs)
    const mode = fs.statSync(badSh).mode & 0o777;
    expect(mode).toBe(0o755);

    // Re-running findCrlfFiles returns empty
    expect(findCrlfFiles(dir)).toEqual([]);
  });
});
