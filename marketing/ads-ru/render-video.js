// 6-секундные ролики из главного креатива (01-hero) во всех форматах VK Рекламы.
//
// Зависимости не в проекте — ставятся в отдельную папку:
//   npm init -y && npm install playwright@1.61.1 ffmpeg-static
// Запуск (NODE_PATH — node_modules той папки):
//   NODE_PATH=<папка>/node_modules node marketing/ads-ru/render-video.js
//
// Время не «идёт», а выставляется: все CSS-анимации ставятся на паузу и для каждого
// кадра получают currentTime. Поэтому ролик детерминирован и не дёргается от нагрузки.

const path = require('path');
const { spawn } = require('child_process');
const { chromium } = require('playwright');
const ffmpeg = require('ffmpeg-static');

const AD = '01-hero';
const FPS = 30;
const SECONDS = 6;
const FORMATS = [
  { name: '1x1', w: 1080, h: 1080 },
  { name: '4x5', w: 1080, h: 1350 },
  { name: '9x16', w: 1080, h: 1920 },
  { name: '16x9', w: 1920, h: 1080 },
];

const root = __dirname;
const studio = 'file:///' + path.join(root, 'studio.html').replace(/\\/g, '/');

async function renderFormat(browser, fmt) {
  const page = await browser.newPage({ viewport: { width: fmt.w, height: fmt.h }, deviceScaleFactor: 1 });
  await page.goto(`${studio}?ad=${AD}&fmt=${fmt.name}&anim=1`);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.images].map(i => i.decode().catch(() => {})));
    document.getAnimations().forEach(a => a.pause());
  });

  const out = path.join(root, 'video', `${AD}-${fmt.name}-${fmt.w}x${fmt.h}.mp4`);
  const enc = spawn(ffmpeg, [
    '-y', '-loglevel', 'error',
    '-f', 'image2pipe', '-framerate', String(FPS), '-i', '-',
    // Тихая дорожка: часть площадок не принимает ролики без звука вовсе.
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo',
    '-shortest',
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-profile:v', 'high',
    '-pix_fmt', 'yuv420p', '-r', String(FPS),
    '-c:a', 'aac', '-b:a', '128k',
    '-movflags', '+faststart',
    out,
  ], { stdio: ['pipe', 'inherit', 'inherit'] });
  const done = new Promise((res, rej) => enc.on('close', c => (c === 0 ? res() : rej(new Error('ffmpeg ' + c)))));

  for (let i = 0; i < FPS * SECONDS; i++) {
    const t = (i * 1000) / FPS;
    await page.evaluate(t => document.getAnimations().forEach(a => { a.currentTime = t; }), t);
    const png = await page.screenshot({ type: 'png' });
    if (!enc.stdin.write(png)) await new Promise(r => enc.stdin.once('drain', r));
  }
  enc.stdin.end();
  await done;
  await page.close();
  console.log('Rendered', path.relative(root, out));
}

(async () => {
  require('fs').mkdirSync(path.join(root, 'video'), { recursive: true });
  const browser = await chromium.launch();
  try {
    for (const fmt of FORMATS) await renderFormat(browser, fmt);
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
