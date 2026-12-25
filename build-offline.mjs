import { realpathSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { build } from 'vite';
import react from '@vitejs/plugin-react';

const root = realpathSync(process.cwd());
const distDir = path.join(root, 'dist-offline');
const outDir = path.join(root, 'play');

try {
  // Build production bundle via Vite JS API with canonical root so junctions/symlinks resolve cleanly
  await build({
    configFile: false,
    root,
    plugins: [react()],
    base: './',
    build: {
      outDir: 'dist-offline',
      emptyOutDir: true,
      target: 'es2022',
      assetsInlineLimit: 2000000,
    },
  });

  let html = await readFile(path.join(distDir, 'index.html'), 'utf8');
  html = html.replace(/<link[^>]+rel="(?:manifest|apple-touch-icon)"[^>]*>/g, "");
  const fontLicense = await readFile(path.join(root, 'public/Archivo-LICENSE.txt'), 'utf8');
  html = html.replace('</head>', () => `<script type="text/plain" id="archivo-license">\n${fontLicense}\n</script>\n</head>`);

  // Keep the offline recording out of the JS bundle and its startup parser.
  const music = html.match(/(<audio\b[^>]*\bid=["']soundtrack["'][^>]*>\s*<source\b[^>]*\bsrc=["'])([^"']+)(["'])/i);
  if (!music) throw Error('Missing soundtrack in offline build');
  if (!music[2].startsWith('data:')) {
    const src = music[2].replace(/^\.\//, '');
    const recording = await readFile(path.join(distDir, src));
    const dataUri = 'data:audio/mp4;base64,' + recording.toString('base64');
    html = html.replace(music[0], () => `${music[1]}${dataUri}${music[3]}`);
  }

  // Inline all stylesheet <link rel="stylesheet" ...> tags
  const linkRegex = /<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*\/?>/gi;
  for (const match of [...html.matchAll(linkRegex)]) {
    const href = match[1].replace(/^\.\//, '');
    const css = await readFile(path.join(distDir, href), 'utf8');
    const cleanCss = css.replace(/^@import[^\n]+\n?/gm, '').replace(/<\/style>/gi, '<\\/style>');
    html = html.replace(match[0], () => `<style>\n${cleanCss}\n</style>`);
  }

  // Inline all module <script type="module" ... src="..."> tags
  const scriptRegex = /<script\b[^>]*type=["']module["'][^>]*src=["']([^"']+)["'][^>]*><\/script>/gi;
  for (const match of [...html.matchAll(scriptRegex)]) {
    const src = match[1].replace(/^\.\//, '');
    const js = await readFile(path.join(distDir, src), 'utf8');
    const safeJs = js.replace(/<\/(script)/gi, '<\\/$1');
    html = html.replace(match[0], () => `<script type="module">\n${safeJs}\n</script>`);
  }

  await mkdir(outDir, { recursive: true });
  const outFile = path.join(outDir, 'Legends of Jets.html');
  await writeFile(outFile, html, 'utf8');
  console.log(`Offline build written: ${outFile} (${(Buffer.byteLength(html) / 1024).toFixed(1)} kB)`);
} finally {
  await rm(distDir, { recursive: true, force: true });
}
