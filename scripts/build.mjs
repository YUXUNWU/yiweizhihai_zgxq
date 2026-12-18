// 把 src/frontend 打包成 public/ 下的静态资源（Workers Static Assets 目录）
import { build } from 'esbuild';
import { cp, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pub = path.join(root, 'public');
const fe = path.join(root, 'src', 'frontend');

await mkdir(pub, { recursive: true });

await build({
  entryPoints: [path.join(fe, 'app.ts')],
  outfile: path.join(pub, 'app.js'),
  bundle: true,
  format: 'iife',
  target: ['es2020'],
  platform: 'browser',
  minify: true,
  logLevel: 'info',
  define: { 'process.env.NODE_ENV': '"production"' },
});

for (const f of ['index.html', 'style.css', 'favicon.svg']) {
  await cp(path.join(fe, f), path.join(pub, f));
}

console.log('[build] 静态资源已生成到 public/');
