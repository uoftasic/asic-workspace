import { spawn } from 'node:child_process';

export interface ExecOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  stdin?: string | Buffer;
  onStdoutLine?: (line: string) => void;
  onStderrLine?: (line: string) => void;
}

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
}

export interface CommandRunner {
  exec(
    command: string,
    args: string[],
    options?: ExecOptions
  ): Promise<ExecResult>;
}

/**
 * Real Node.js child_process CommandRunner using spawn (no shell injection).
 */
export class NodeCommandRunner implements CommandRunner {
  async exec(
    command: string,
    args: string[],
    options: ExecOptions = {}
  ): Promise<ExecResult> {
    return new Promise<ExecResult>((resolve) => {
      let stdout = '';
      let stderr = '';
      let stdoutBuf = '';
      let stderrBuf = '';
      let timedOut = false;
      let settled = false;

      const finish = (result: ExecResult): void => {
        if (!settled) {
          settled = true;
          resolve(result);
        }
      };

      let child;
      try {
        child = spawn(command, args, {
          cwd: options.cwd,
          env: options.env ? { ...process.env, ...options.env } : process.env,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });
      } catch (err) {
        finish({
          exitCode: 127,
          stdout: '',
          stderr: err instanceof Error ? err.message : String(err),
        });
        return;
      }

      let timer: NodeJS.Timeout | undefined;
      if (options.timeoutMs && options.timeoutMs > 0) {
        timer = setTimeout(() => {
          timedOut = true;
          try {
            child.kill('SIGTERM');
          } catch {
            // ignore
          }
          setTimeout(() => {
            try {
              child.kill('SIGKILL');
            } catch {
              // ignore
            }
          }, 1500);
        }, options.timeoutMs);
      }

      const emitLines = (
        chunk: string,
        buf: string,
        cb?: (line: string) => void
      ): string => {
        if (!cb) {
          return '';
        }
        const combined = buf + chunk;
        const parts = combined.split(/\r?\n/);
        const rem = parts.pop() ?? '';
        for (const line of parts) {
          cb(line);
        }
        return rem;
      };

      child.stdout?.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        stdout += text;
        stdoutBuf = emitLines(text, stdoutBuf, options.onStdoutLine);
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        stderr += text;
        stderrBuf = emitLines(text, stderrBuf, options.onStderrLine);
      });

      child.on('error', (err) => {
        if (timer) {
          clearTimeout(timer);
        }
        finish({
          exitCode: (err as NodeJS.ErrnoException).code === 'ENOENT' ? 127 : 1,
          stdout,
          stderr: stderr ? `${stderr}\n${err.message}` : err.message,
          timedOut,
        });
      });

      child.on('close', (code) => {
        if (timer) {
          clearTimeout(timer);
        }
        if (stdoutBuf && options.onStdoutLine) {
          options.onStdoutLine(stdoutBuf);
        }
        if (stderrBuf && options.onStderrLine) {
          options.onStderrLine(stderrBuf);
        }
        finish({
          exitCode: code ?? (timedOut ? 124 : 1),
          stdout,
          stderr,
          timedOut,
        });
      });

      if (options.stdin !== undefined) {
        child.stdin?.write(options.stdin);
        child.stdin?.end();
      } else {
        child.stdin?.end();
      }
    });
  }
}
