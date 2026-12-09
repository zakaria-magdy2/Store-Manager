import { cp, mkdir, copyFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const output = join(root, 'dist');
await mkdir(join(output, 'public', 'fonts'), { recursive: true });
await Promise.all([
  copyFile(join(root, 'server.mjs'), join(output, 'server.mjs')),
  copyFile(join(root, 'excel-spreadsheet.mjs'), join(output, 'excel-spreadsheet.mjs')),
  copyFile(join(root, 'public', 'index.html'), join(output, 'public', 'index.html')),
  copyFile(join(root, 'public', 'app.js'), join(output, 'public', 'app.js')),
  copyFile(join(root, 'public', 'carton-presets.mjs'), join(output, 'public', 'carton-presets.mjs')),
  copyFile(join(root, 'public', 'support-config.mjs'), join(output, 'public', 'support-config.mjs')),
  copyFile(join(root, 'public', 'styles.css'), join(output, 'public', 'styles.css')),
  copyFile(join(root, 'public', 'favicon.png'), join(output, 'public', 'favicon.png')),
  cp(join(root, 'public', 'fonts'), join(output, 'public', 'fonts'), { recursive: true }),
]);
console.log('RetailOS local app built to apps/web/dist');
