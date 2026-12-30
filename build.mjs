import fs from 'node:fs';
import {build} from 'esbuild';

fs.rmSync('dist', {recursive: true, force: true});
const common = {bundle: true, logLevel: 'warning', sourcemap: true, target: 'es2024'};
await Promise.all([
  build({...common, entryPoints: {main: 'src/main/main.ts'}, outdir: 'dist', platform: 'node', format: 'esm', packages: 'external', external: ['electron']}),
  build({...common, entryPoints: {preload: 'src/main/preload.ts'}, outdir: 'dist', platform: 'node', format: 'cjs', outExtension: {'.js': '.cjs'}, external: ['electron']}),
  // What only some people open, such as the editor, is a file of its own
  build({...common, entryPoints: {ui: 'src/ui/app.ts', pdfworker: 'pdfjs-dist/build/pdf.worker.mjs'}, outdir: 'dist/ui', platform: 'browser', format: 'esm', splitting: true, chunkNames: '[name]-[hash]', loader: {'.svg': 'text'}, minify: true})
]);
for (const file of ['index.html', 'style.css', 'print.css', 'icon.svg']) fs.copyFileSync('src/ui/' + file, 'dist/ui/' + file);
fs.copyFileSync('node_modules/@xterm/xterm/css/xterm.css', 'dist/ui/xterm.css');
const wasm = 'node_modules/pdfjs-dist/wasm/';
for (const file of fs.readdirSync(wasm).filter(f => /^(jbig2|openjpeg|qcms)/.test(f))) fs.copyFileSync(wasm + file, 'dist/ui/' + file);
