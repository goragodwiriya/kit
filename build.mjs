import fs from 'node:fs';
import {build} from 'esbuild';

fs.rmSync('dist', {recursive: true, force: true});
const common = {bundle: true, logLevel: 'warning', sourcemap: true, target: 'es2024'};
await Promise.all([
  build({...common, entryPoints: {main: 'src/main/main.ts'}, outdir: 'dist', platform: 'node', format: 'esm', packages: 'external', external: ['electron']}),
  build({...common, entryPoints: {preload: 'src/main/preload.ts'}, outdir: 'dist', platform: 'node', format: 'cjs', outExtension: {'.js': '.cjs'}, external: ['electron']}),
  build({...common, entryPoints: {ui: 'src/ui/app.ts'}, outdir: 'dist/ui', platform: 'browser', format: 'esm', loader: {'.svg': 'text'}})
]);
for (const file of ['index.html', 'style.css', 'icon.svg']) fs.copyFileSync('src/ui/' + file, 'dist/ui/' + file);
