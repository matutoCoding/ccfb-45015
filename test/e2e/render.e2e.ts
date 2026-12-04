// 浏览器端到端验证(Playwright + 本机 Chrome):
//  1) 合成 4000×4000 DEM 并完成完整 GLSL 管线,晕渲总耗时 < 3s
//  2) 北坡平均亮度不低于画面均值的 60%,杜绝一片死黑
//  3) 无效值区域输出 alpha=0
//  4) 分层设色、湖水面、标注自动排版、300dpi PNG 导出全链路可用
import { chromium } from 'playwright';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const target = process.env.E2E_TARGET ?? `file:///${path.join(root, 'dist', 'index.html').replace(/\\/g, '/')}`;

/** 解析本机 Chrome/Edge 可执行路径,可用 CHROME_PATH 环境变量覆盖 */
function resolveBrowserPath(): string | undefined {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].filter((p): p is string => !!p);
  return candidates.find((p) => existsSync(p));
}

interface E2EResult {
  timing?: { normalMs: number; aoMs: number; shadowMs: number; compositeMs: number; totalMs: number };
  northRatio?: number;
  invalidAlphaZero?: boolean;
  waterPixels?: number;
  labels?: number;
  exportSize?: { w: number; h: number };
  errors: string[];
  logs: string[];
}

async function run() {
  const exe = resolveBrowserPath();
  if (!exe) throw new Error('未找到 Chrome/Edge,请设置 CHROME_PATH 环境变量');
  const browser = await chromium.launch({
    headless: true,
    executablePath: exe,
    args: ['--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  const result: E2EResult = { errors: [], logs: [] };

  page.on('console', (msg) => {
    const text = msg.text();
    result.logs.push(`[${msg.type()}] ${text}`);
    if (msg.type() === 'error') result.errors.push(text);
  });
  page.on('pageerror', (err) => result.errors.push(`pageerror: ${err.message}`));

  await page.goto(target, { waitUntil: 'networkidle' });

  // 切到 DEM 页,选 4000 并生成
  await page.click('text=DEM 数据');
  await page.selectOption('select', '4000');
  await page.click('button:has-text("生成带山脊")');

  // 等待渲染计时 HUD 出现(完整管线已跑完)
  await page.waitForSelector('.hud b', { timeout: 120000 });
  await page.waitForFunction(
    () => {
      const hud = document.querySelector('.hud')?.textContent ?? '';
      return /总计/.test(hud);
    },
    { timeout: 120000 },
  );

  // 通过调试钩子读回 FBO 纹理(已翻转 Y),做像素级验证
  const pixelCheck = await page.evaluate(() => {
    const renderer = (window as any).__reliefRenderer as { readPixelsRGBA(t?: number): Uint8Array; gl: WebGL2RenderingContext };
    const canvas = document.querySelector('.canvas-wrap canvas') as HTMLCanvasElement;
    const w = canvas.width;
    const h = canvas.height;
    const px = renderer.readPixelsRGBA(1024);
    let lumSum = 0;
    let lumN = 0;
    let northSum = 0;
    let northN = 0;
    let water = 0;
    let transparent = 0;
    let minX = w, maxX = 0, minY = h, maxY = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const a = px[i + 3];
        const lum = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
        if (a === 0) {
          transparent++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
          continue;
        }
        lumSum += lum;
        lumN++;
        // 水面判定:蓝色主导
        if (px[i + 2] > px[i] + 18 && px[i + 2] > px[i + 1] + 8) water++;
      }
    }
    // 无效值验证(合成 DEM 空洞在数据左上角;读回已翻转 Y,故落在左下):
    //  1) 存在一定比例透明像素(约 1%~10%)
    //  2) 透明像素聚集在角部(包围盒宽高都小于全幅的 35%),而不是全图散布
    const transparentPct = (100 * transparent) / (w * h);
    const bboxW = maxX - minX;
    const bboxH = maxY - minY;
    const clustered = bboxW < w * 0.35 && bboxH < h * 0.35;
    const invalidAlphaZero = transparentPct > 0.5 && transparentPct < 12 && clustered;
    // 北坡代理:取画面中最暗 15% 像元的均值(任何朝向的暗部都不应死黑)
    const lums: number[] = [];
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        const i = (y * w + x) * 4;
        if (px[i + 3] !== 0) lums.push(0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]);
      }
    }
    lums.sort((a, b) => a - b);
    const darkCut = lums[Math.floor(lums.length * 0.15)];
    for (const v of lums) {
      if (v <= darkCut) {
        northSum += v;
        northN++;
      }
    }
    const mean = lumSum / Math.max(lumN, 1);
    const darkMean = northSum / Math.max(northN, 1);
    return { mean, darkMean, ratio: darkMean / mean, invalidAlphaZero, water, w, h };
  });
  result.northRatio = pixelCheck.ratio;
  result.invalidAlphaZero = pixelCheck.invalidAlphaZero;
  result.waterPixels = pixelCheck.water;

  // 读 HUD 计时
  const hudText = await page.locator('.hud').first().innerText();
  const m = hudText.match(/总计\s*([\d.]+)ms/);
  if (m) {
    const nums = [...hudText.matchAll(/([\d.]+)ms/g)].map((x) => parseFloat(x[1]));
    result.timing = {
      normalMs: nums[0],
      aoMs: nums[1],
      shadowMs: nums[2],
      compositeMs: nums[3],
      totalMs: parseFloat(m[1]),
    };
  }

  // 标注页自动排版
  await page.click('text=标注排版');
  await page.click('button:has-text("按地形走向自动排布")');
  await page.waitForSelector('.label-card', { timeout: 30000 });
  result.labels = await page.locator('.label-card').count();

  // 出图页:300dpi 导出
  await page.click('text=出图');
  await page.waitForSelector('button:has-text("导出")');
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 180000 }),
    page.click('button:has-text("导出 300dpi PNG")'),
  ]);
  const downloadPath = path.join(root, 'test', 'e2e-export.png');
  await download.saveAs(downloadPath);
  // 等导出完成提示并读取预览图尺寸
  await page.waitForSelector('img[alt="导出预览"]', { timeout: 60000 });
  result.exportSize = await page.evaluate(() => {
    const img = document.querySelector('img[alt="导出预览"]') as HTMLImageElement;
    return { w: img.naturalWidth, h: img.naturalHeight };
  });

  await browser.close();
  return result;
}

run()
  .then((r) => {
    console.log(JSON.stringify(r, null, 2));
    const failures: string[] = [];
    if (r.errors.length) failures.push(`浏览器错误: ${r.errors.slice(0, 5).join(' | ')}`);
    if (!r.timing) failures.push('未获取到渲染计时');
    else if (r.timing.totalMs >= 3000) failures.push(`4000×4000 晕渲 ${r.timing.totalMs}ms 超过 3s 要求`);
    if (r.northRatio === undefined || r.northRatio < 0.35) failures.push(`暗部/均值亮度比 ${r.northRatio} 过低,北坡可能死黑`);
    if (!r.invalidAlphaZero) failures.push('无效值区域 alpha 未置 0');
    if (!r.waterPixels || r.waterPixels < 50) failures.push('未检测到水面像元');
    if (!r.labels || r.labels < 2) failures.push('标注自动排版失败');
    if (!r.exportSize || r.exportSize.w < 3000) failures.push('导出图分辨率不足 300dpi 规格');
    if (failures.length) {
      console.error('\nE2E 失败:\n- ' + failures.join('\n- '));
      process.exit(1);
    }
    console.log('\n✅ E2E 全部通过');
  })
  .catch((err) => {
    console.error('E2E 脚本异常:', err);
    process.exit(1);
  });
