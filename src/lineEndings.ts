import * as fs from 'node:fs';
import * as path from 'node:path';

const TARGET_BASENAMES = new Set(['.designinit', '.magicrc', 'xschemrc']);
const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  '.cache',
  'dist',
  'out',
  '.venv',
  'venv',
  '__pycache__',
]);

export function isLineEndingSensitiveFile(filePath: string): boolean {
  const base = path.basename(filePath);
  if (TARGET_BASENAMES.has(base)) {
    return true;
  }
  return base.endsWith('.sh');
}

export function bufferHasCrlf(buf: Buffer): boolean {
  // Check for \r\n (0x0d 0x0a) or bare \r (0x0d) in shell/config files
  return buf.includes(0x0d);
}

/**
 * Recursively scan a workspace directory for shell/EDA config files with CRLF line endings.
 */
export function findCrlfFiles(
  rootDir: string,
  maxFiles: number = 5000
): string[] {
  const hits: string[] = [];
  let visited = 0;

  function walk(dir: string): void {
    if (visited >= maxFiles) {
      return;
    }
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (visited >= maxFiles) {
        return;
      }
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) {
          walk(fullPath);
        }
      } else if (entry.isFile() && isLineEndingSensitiveFile(fullPath)) {
        visited++;
        try {
          const buf = fs.readFileSync(fullPath);
          if (bufferHasCrlf(buf)) {
            hits.push(fullPath);
          }
        } catch {
          // Ignore unreadable files
        }
      }
    }
  }

  if (rootDir && fs.existsSync(rootDir)) {
    walk(rootDir);
  }
  return hits;
}

/**
 * Convert CRLF (\r\n) and stray CR (\r) to LF (\n) in-place, preserving file permissions.
 */
export function fixCrlfInFiles(files: string[]): string[] {
  const fixed: string[] = [];
  for (const filePath of files) {
    try {
      const stat = fs.statSync(filePath);
      const original = fs.readFileSync(filePath);
      if (!bufferHasCrlf(original)) {
        continue;
      }
      const converted = Buffer.from(
        original.toString('utf8').replace(/\r\n/g, '\n').replace(/\r/g, '\n'),
        'utf8'
      );
      fs.writeFileSync(filePath, converted);
      try {
        fs.chmodSync(filePath, stat.mode);
      } catch {
        // chmod can be a no-op on Windows
      }
      fixed.push(filePath);
    } catch {
      // Skip files that cannot be written
    }
  }
  return fixed;
}
