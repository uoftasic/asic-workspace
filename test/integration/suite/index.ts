import * as path from 'node:path';
import Mocha from 'mocha';

export async function run(): Promise<void> {
  const mocha = new Mocha({
    ui: 'bdd',
    color: true,
    timeout: 30000,
  });

  const testFile = path.resolve(__dirname, 'extension.test.js');
  mocha.addFile(testFile);

  return new Promise<void>((resolve, reject) => {
    mocha.run((failures) => {
      if (failures > 0) {
        reject(new Error(`${failures} VS Code integration test(s) failed.`));
      } else {
        resolve();
      }
    });
  });
}
