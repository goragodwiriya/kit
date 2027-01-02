import fs from 'node:fs';
import {build} from 'esbuild';

fs.rmSync('dist', {recursive: true, force: true});
const common = {bundle: true, logLevel: 'warning', sourcemap: true, target: 'es2024'};
const [, , , ui] = await Promise.all([
  build({...common, entryPoints: {main: 'src/main/main.ts'}, outdir: 'dist', platform: 'node', format: 'esm', packages: 'external', external: ['electron']}),
  // Every answer starts one: as a single file it is there in a third of the time
  build({...common, entryPoints: {worker: 'src/main/engine/kit/worker.ts'}, outdir: 'dist', platform: 'node', format: 'esm', external: ['@anthropic-ai/sandbox-runtime', '@vscode/ripgrep'], banner: {js: "import {createRequire} from 'node:module'; const require = createRequire(import.meta.url);"}}),
  build({...common, entryPoints: {preload: 'src/main/preload.ts'}, outdir: 'dist', platform: 'node', format: 'cjs', outExtension: {'.js': '.cjs'}, external: ['electron']}),
  // What only some people open, such as the editor, is a file of its own
  build({...common, entryPoints: {ui: 'src/ui/app.ts', pdfworker: 'pdfjs-dist/build/pdf.worker.mjs'}, outdir: 'dist/ui', platform: 'browser', format: 'esm', splitting: true, chunkNames: '[name]-[hash]', loader: {'.svg': 'text'}, minify: true, metafile: true})
]);
for (const file of ['index.html', 'style.css', 'print.css', 'icon.svg']) fs.copyFileSync('src/ui/' + file, 'dist/ui/' + file);
fs.copyFileSync('node_modules/@xterm/xterm/css/xterm.css', 'dist/ui/xterm.css');
// The licenses of what is in the window: only its compiled code comes along
const used = [...new Set(Object.keys(ui.metafile.inputs).flatMap(file => /^node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(file)?.[1] || []))].sort();
fs.writeFileSync('dist/ui/THIRD_PARTY.txt', used.map(name => {
  const folder = `node_modules/${name}/`;
  const {version, license} = JSON.parse(fs.readFileSync(folder + 'package.json', 'utf8'));
  const text = fs.readdirSync(folder).filter(f => /^(licen[cs]e|notice)/i.test(f)).map(f => fs.readFileSync(folder + f, 'utf8').trim()).join('\n\n');
  return `${name} ${version} (${license})\n\n${text}`;
}).join('\n\n' + '-'.repeat(80) + '\n\n') + '\n');
// Where this version of Kit gets Claude Code from
const {packages} = JSON.parse(fs.readFileSync('package-lock.json', 'utf8'));
const sdk = 'node_modules/@anthropic-ai/claude-agent-sdk';
fs.writeFileSync('dist/claude.json', JSON.stringify({
  version: packages[sdk].version,
  packages: Object.fromEntries(Object.entries(packages).filter(([name]) => name.startsWith(sdk + '-')).map(([name, p]) => [name.slice(sdk.length + 1), {url: p.resolved, integrity: p.integrity}]))
}));
const wasm = 'node_modules/pdfjs-dist/wasm/';
for (const file of fs.readdirSync(wasm).filter(f => /^(jbig2|openjpeg|qcms)/.test(f))) fs.copyFileSync(wasm + file, 'dist/ui/' + file);
