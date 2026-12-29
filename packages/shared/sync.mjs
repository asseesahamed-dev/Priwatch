import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../..');
const targets = ['server', 'client'];

for (const name of targets) {
  const targetDir = path.join(root, name, 'node_modules', '@privateroom', 'shared');
  fs.rmSync(targetDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(targetDir, 'dist'), { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'package.json'), path.join(targetDir, 'package.json'));
  fs.cpSync(path.join(__dirname, 'dist'), path.join(targetDir, 'dist'), { recursive: true });
  console.log(`[shared] Synced @privateroom/shared -> ${name}/node_modules/@privateroom/shared`);
}
