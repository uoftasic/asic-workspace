import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runTests } from '@vscode/test-electron';

async function main(): Promise<void> {
  const extensionDevelopmentPath = path.resolve(__dirname, '../..');
  const extensionTestsPath = path.resolve(
    extensionDevelopmentPath,
    'out/test/integration/suite/index.js'
  );
  const workspaceToOpen =
    process.env.UOFTASIC_WORKSPACE_PATH || path.resolve(extensionDevelopmentPath, '../workspace');

  // Prefer locally installed VS Code on macOS if available (VS Code 1.147+ uses `Code`, older uses `Electron`)
  const localCandidates = [
    '/Applications/Visual Studio Code.app/Contents/MacOS/Code',
    '/Applications/Visual Studio Code.app/Contents/MacOS/Electron',
  ];
  const vscodeExecutablePath =
    process.env.VSCODE_EXECUTABLE_PATH ||
    localCandidates.find((p) => fs.existsSync(p));

  // Isolated user-data & extensions dirs so tests never pollute user's real VS Code profile
  const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'uoftasic-vscode-test-'));
  try {
    await runTests({
      vscodeExecutablePath,
      extensionDevelopmentPath,
      extensionTestsPath,
      launchArgs: [
        workspaceToOpen,
        `--user-data-dir=${path.join(tmpProfile, 'user-data')}`,
        `--extensions-dir=${path.join(tmpProfile, 'extensions')}`,
        '--disable-workspace-trust',
        '--skip-welcome',
        '--skip-release-notes',
      ],
    });
  } finally {
    fs.rmSync(tmpProfile, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('Failed to run VS Code integration tests:', err);
  process.exit(1);
});
