// Renders the concept film to docs/media (MP4, WebM, poster) and the site poster.
// Needs ffmpeg, plus:  npm i --no-save playwright && npx playwright install chromium
// Run from frontend/:  npm run export:concept
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { DURATION, POSTER_TIME } from '../src/concept/scene.js';

const FPS = 30, OUT = new URL('../../docs/media/', import.meta.url).pathname; mkdirSync(OUT, { recursive: true });
const server = await createServer({ server: { port: 5199 }, logLevel: 'error' }); await server.listen();
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
try {
  const page = await browser.newPage(); await page.goto('http://localhost:5199/concept-export.html'); await page.waitForFunction('window.ready');
  const shot = async (t, type, q) => Buffer.from(await page.evaluate(a => window.frame(...a), [t, type, q]), 'base64');
  const color = ['-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-an'];
  const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', FPS, '-i', '-',
    ...color, '-c:v', 'libx264', '-preset', 'slow', '-crf', '19', '-movflags', '+faststart', OUT + 'tmp.mp4',
    ...color, '-c:v', 'libvpx-vp9', '-crf', '31', '-b:v', '0', '-row-mt', '1', '-cpu-used', '2', OUT + 'tmp.webm'], { stdio: ['pipe', 'inherit', 'inherit'] });
  const closed = once(ff, 'close');
  for (let i = 0; i < DURATION * FPS; i++) if (!ff.stdin.write(await shot(i / FPS, 'image/jpeg', .96))) await once(ff.stdin, 'drain');
  ff.stdin.end(); const [code] = await closed; if (code) throw new Error('ffmpeg exited with ' + code);
  for (const e of ['mp4', 'webm']) renameSync(OUT + 'tmp.' + e, OUT + 'peerfile-concept.' + e);
  writeFileSync(OUT + 'peerfile-concept-poster.jpg', await shot(POSTER_TIME, 'image/jpeg', .9));
  writeFileSync(new URL('../src/concept/poster.webp', import.meta.url), await shot(POSTER_TIME, 'image/webp', .8));
  console.log('Written to', OUT);
} finally { await browser.close(); await server.close(); }
