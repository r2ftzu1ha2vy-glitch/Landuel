// Bundles src/ into one self-contained HTML file with the three GLB files embedded.
//   node build.mjs
// Outputs:
//   dist/landmine-duel.html           full document, open it straight from disk
//   index.html                        same file at the repo root, for GitHub Pages
//   dist/landmine-duel.artifact.html  fragment (no doctype/head/body) for the Artifact publisher
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const bundle = await build({
  entryPoints: ['src/main.js'],
  bundle: true,
  minify: true,
  format: 'iife',
  target: 'es2022',
  write: false,
  legalComments: 'none',
  charset: 'utf8',
});
const js = bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');

const b64 = (p) => readFileSync(p).toString('base64');
const assets = `window.__ASSETS=${JSON.stringify({
  map: b64('assets/Map.glb'),
  player: b64('assets/ThePlayer_1.glb'),
  mine: b64('assets/Landmine.glb'),
})};`;

const tpl = readFileSync('src/template.html', 'utf8');
if (!tpl.includes('/*__ASSETS__*/') || !tpl.includes('/*__BUNDLE__*/')) throw new Error('template placeholders missing');
// function replacers so "$&" style sequences inside the payload are never interpreted
const fragment = tpl.replace('/*__ASSETS__*/', () => assets).replace('/*__BUNDLE__*/', () => js);

mkdirSync('dist', { recursive: true });
writeFileSync('dist/landmine-duel.artifact.html', fragment);
const full = `<!doctype html>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n${fragment}`;
writeFileSync('dist/landmine-duel.html', full);
writeFileSync('index.html', full); // committed copy that GitHub Pages serves
console.log('built', (fragment.length / 1024).toFixed(0), 'KB');
