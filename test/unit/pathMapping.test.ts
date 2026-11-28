import { describe, expect, it } from 'vitest';
import {
  containerToHostPath,
  findContainerPathsInLine,
  hostPathsEqual,
  hostToContainerPath,
  shellQuote,
} from '../../src/pathMapping';

describe('pathMapping', () => {
  it('maps POSIX host paths to /foss/designs and back', () => {
    const root = '/Users/alice/workspace';
    expect(
      hostToContainerPath('/Users/alice/workspace/modules/ad101/top.sch', root, '/foss/designs', 'linux')
    ).toBe('/foss/designs/modules/ad101/top.sch');

    expect(
      hostToContainerPath('/Users/alice/workspace', root, '/foss/designs', 'linux')
    ).toBe('/foss/designs');

    expect(
      containerToHostPath('/foss/designs/modules/ad101/top.sch', root, '/foss/designs', 'linux')
    ).toBe('/Users/alice/workspace/modules/ad101/top.sch');
  });

  it('maps Windows paths with backslashes and drive letters to POSIX container paths and back', () => {
    const root = 'C:\\Users\\Student\\uoftasic\\workspace';
    expect(
      hostToContainerPath(
        'C:\\Users\\Student\\uoftasic\\workspace\\modules\\ad101\\lab01\\amp.sch',
        root,
        '/foss/designs',
        'win32'
      )
    ).toBe('/foss/designs/modules/ad101/lab01/amp.sch');

    expect(
      containerToHostPath(
        '/foss/designs/modules/ad101/lab01/amp.sch',
        root,
        '/foss/designs',
        'win32'
      )
    ).toBe('C:\\Users\\Student\\uoftasic\\workspace\\modules\\ad101\\lab01\\amp.sch');
  });

  it('rejects paths outside the mounted workspace or traversal attempts', () => {
    expect(
      hostToContainerPath('/Users/alice/other/foo.sch', '/Users/alice/workspace', '/foss/designs', 'linux')
    ).toBeUndefined();
    expect(
      hostToContainerPath('D:\\other\\foo.sch', 'C:\\workspace', '/foss/designs', 'win32')
    ).toBeUndefined();
    expect(
      containerToHostPath('/foss/designs/../pdks/sky130A/foo', '/Users/alice/workspace', '/foss/designs', 'linux')
    ).toBeUndefined();
    expect(
      containerToHostPath('/etc/passwd', '/Users/alice/workspace', '/foss/designs', 'linux')
    ).toBeUndefined();
  });

  it('compares host paths according to OS case rules', () => {
    expect(hostPathsEqual('C:\\Work\\Space\\', 'c:\\work\\space', 'win32')).toBe(true);
    expect(hostPathsEqual('/Users/Student/Workspace/', '/users/student/workspace', 'darwin')).toBe(true);
    expect(hostPathsEqual('/home/Student/ws', '/home/student/ws', 'linux')).toBe(false);
    expect(hostPathsEqual('/home/student/ws/', '/home/student/ws', 'linux')).toBe(true);
  });

  it('safely shell-quotes spaces, quotes, and shell metacharacters', () => {
    expect(shellQuote("/foss/designs/my lab/o'clock; $(rm -rf /)")).toBe(
      `'/foss/designs/my lab/o'\\''clock; $(rm -rf /)'`
    );
  });

  it('finds clickable /foss/designs paths with line and column numbers in terminal output', () => {
    const line =
      'Error in /foss/designs/modules/dd103/rtl/counter.sv:42:13 and /foss/designs/scripts/smoke_test.sh.';
    const hits = findContainerPathsInLine(line);
    expect(hits).toHaveLength(2);
    expect(hits[0]).toMatchObject({
      containerPath: '/foss/designs/modules/dd103/rtl/counter.sv',
      line: 42,
      column: 13,
    });
    expect(hits[1]).toMatchObject({
      containerPath: '/foss/designs/scripts/smoke_test.sh',
      line: undefined,
      column: undefined,
    });
  });
});
