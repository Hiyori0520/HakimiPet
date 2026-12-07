// Isolated compact-tier asset builder (max frame height 220px).
// Writes ONLY to assets-optimized/compact/ and assets-optimized/manifest-compact.json
// so it never conflicts with a running HD upscale pipeline.

import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { ACTION_META } from './action-catalog.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const SRC_DIR = path.join(ROOT, 'Character');
const OUT_DIR = path.join(ROOT, 'assets-optimized', 'compact');
const COMPACT_MANIFEST_PATH = path.join(ROOT, 'assets-optimized', 'manifest-compact.json');

const SRC_COLS = 8;
const SRC_ROWS = 15;
const TOTAL_FRAMES = SRC_COLS * SRC_ROWS;
const MAX_TEX_DIM = 4096;
const ALPHA_THRESHOLD = 4;
const PADDING = 4;
const COMPACT_MAX_H = 220;
const CONCURRENCY = 4;

function pickGrid(count, fw, fh) {
  let best = null;
  for (let cols = 1; cols <= count; cols++) {
    const rows = Math.ceil(count / cols);
    const w = cols * fw;
    const h = rows * fh;
    if (w > MAX_TEX_DIM || h > MAX_TEX_DIM) continue;
    const score = w * h + Math.abs(w - h) * 0.25;
    if (!best || score < best.score) best = { cols, rows, width: w, height: h, score };
  }
  return best;
}

function planPages(totalFrames, fw, fh) {
  const single = pickGrid(totalFrames, fw, fh);
  if (single) return [{ startFrame: 0, count: totalFrames, ...single }];
  const half = Math.ceil(totalFrames / 2);
  const g1 = pickGrid(half, fw, fh);
  const g2 = pickGrid(totalFrames - half, fw, fh);
  if (!g1 || !g2) throw new Error(`Cannot fit ${fw}x${fh}`);
  return [
    { startFrame: 0, count: half, ...g1 },
    { startFrame: half, count: totalFrames - half, ...g2 },
  ];
}

async function measureCanonicalFoot(idlePath) {
  const { data, info } = await sharp(idlePath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const cellW = Math.floor(info.width / SRC_COLS);
  const cellH = Math.floor(info.height / SRC_ROWS);
  let minX = cellW, maxX = -1, maxY = -1;
  for (let y = 0; y < cellH; y++) {
    const rowOff = y * info.width * 4;
    for (let x = 0; x < cellW; x++) {
      if (data[rowOff + x * 4 + 3] > 16) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  return {
    cellW,
    cellH,
    footX: Math.round((minX + maxX) / 2),
    footY: maxY > 0 ? maxY : cellH - 8,
  };
}

async function processOne(fileName, canonical) {
  const srcPath = path.join(SRC_DIR, fileName);
  const rawName = fileName.replace(/^gemini-/, '').replace(/\.webp$/i, '');
  const meta = ACTION_META[rawName] || {
    id: `action_${Buffer.from(rawName).toString('hex').slice(0, 12)}`,
    category: 'talent',
    tags: ['idle_show'],
    weight: 2,
  };

  const { data, info } = await sharp(srcPath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const srcW = info.width;
  const srcH = info.height;
  const cellW = Math.floor(srcW / SRC_COLS);
  const cellH = Math.floor(srcH / SRC_ROWS);

  let minX = cellW, minY = cellH, maxX = -1, maxY = -1;
  for (let r = 0; r < SRC_ROWS; r++) {
    const baseY = r * cellH;
    for (let c = 0; c < SRC_COLS; c++) {
      const baseX = c * cellW;
      for (let y = 0; y < cellH; y++) {
        const rowOffset = ((baseY + y) * srcW + baseX) * 4;
        for (let x = 0; x < cellW; x++) {
          if (data[rowOffset + x * 4 + 3] > ALPHA_THRESHOLD) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    minX = 0; minY = 0; maxX = cellW - 1; maxY = cellH - 1;
  }

  const cropX = Math.max(0, minX - PADDING);
  const cropY = Math.max(0, minY - PADDING);
  const cropW = Math.min(cellW - cropX, (maxX - minX + 1) + PADDING * 2);
  const cropH = Math.min(cellH - cropY, (maxY - minY + 1) + PADDING * 2);

  const scale = Math.min(1, COMPACT_MAX_H / cropH);
  const outFW = Math.max(2, Math.round((cropW * scale) / 2) * 2);
  const outFH = Math.max(2, Math.round((cropH * scale) / 2) * 2);
  const actualScaleX = outFW / cropW;
  const actualScaleY = outFH / cropH;

  const pivotX = Math.round((canonical.footX - cropX) * actualScaleX);
  const pivotY = Math.round((canonical.footY - cropY) * actualScaleY);
  const pages = planPages(TOTAL_FRAMES, outFW, outFH);
  const sheetEntries = [];
  let outBytes = 0;

  for (let p = 0; p < pages.length; p++) {
    const page = pages[p];
    const pageBuf = Buffer.alloc(page.width * page.height * 4);
    const rowBytes = outFW * 4;

    for (let i = 0; i < page.count; i++) {
      const frameIdx = page.startFrame + i;
      const sr = Math.floor(frameIdx / SRC_COLS);
      const sc = frameIdx % SRC_COLS;
      const fx = sc * cellW + cropX;
      const fy = sr * cellH + cropY;

      // Extract frame raw buffer & resize with Lanczos3
      const frameRaw = Buffer.alloc(cropW * cropH * 4);
      const srcRowBytes = cropW * 4;
      for (let y = 0; y < cropH; y++) {
        const sOff = ((fy + y) * srcW + fx) * 4;
        data.copy(frameRaw, y * srcRowBytes, sOff, sOff + srcRowBytes);
      }

      const resized = await sharp(frameRaw, { raw: { width: cropW, height: cropH, channels: 4 } })
        .resize(outFW, outFH, { kernel: 'lanczos3' })
        .raw()
        .toBuffer();

      const dr = Math.floor(i / page.cols);
      const dc = i % page.cols;
      const dx = dc * outFW;
      const dy = dr * outFH;
      for (let y = 0; y < outFH; y++) {
        const dOff = ((dy + y) * page.width + dx) * 4;
        resized.copy(pageBuf, dOff, y * rowBytes, (y + 1) * rowBytes);
      }
    }

    const fileOut = pages.length === 1 ? `${meta.id}.webp` : `${meta.id}_p${p}.webp`;
    const fullOut = path.join(OUT_DIR, fileOut);
    await sharp(pageBuf, { raw: { width: page.width, height: page.height, channels: 4 } })
      .webp({ quality: 88, alphaQuality: 96, effort: 4 })
      .toFile(fullOut);

    const st = await fs.stat(fullOut);
    outBytes += st.size;
    sheetEntries.push({
      file: `compact/${fileOut}`,
      cols: page.cols,
      rows: page.rows,
      startFrame: page.startFrame,
      count: page.count,
      width: page.width,
      height: page.height,
    });
  }

  return {
    outBytes,
    entry: {
      id: meta.id,
      name: rawName,
      sourceFile: fileName,
      category: meta.category,
      tags: meta.tags || [],
      fps: meta.fps || 24,
      frameCount: TOTAL_FRAMES,
      frameWidth: outFW,
      frameHeight: outFH,
      pixelRatio: Number((outFH / cropH).toFixed(3)),
      pivotX,
      pivotY,
      loop: !!meta.loop,
      loopRange: meta.loopRange || null,
      canFlip: !!meta.canFlip,
      defaultFacing: meta.defaultFacing || null,
      weight: meta.weight ?? 1,
      workState: meta.workState || null,
      quotaTier: meta.quotaTier ?? null,
      festivalKey: meta.festivalKey || null,
      season: meta.season || null,
      timeSlot: meta.timeSlot || null,
      sheets: sheetEntries,
    },
  };
}

async function main() {
  const t0 = Date.now();
  await fs.mkdir(OUT_DIR, { recursive: true });
  const files = (await fs.readdir(SRC_DIR)).filter((f) => f.toLowerCase().endsWith('.webp')).sort();
  const idleFile = files.find((f) => f.includes('待机呼吸休闲')) || files[0];
  const canonical = await measureCanonicalFoot(path.join(SRC_DIR, idleFile));

  console.log(`Building COMPACT tier (${files.length} actions, maxH=${COMPACT_MAX_H}px)...`);
  const results = new Array(files.length);
  let cursor = 0;
  let completed = 0;

  async function worker() {
    while (cursor < files.length) {
      const idx = cursor++;
      results[idx] = await processOne(files[idx], canonical);
      completed++;
      if (completed % 20 === 0 || completed === files.length) {
        console.log(`[compact ${completed}/${files.length}] ${((Date.now() - t0) / 1000).toFixed(1)}s`);
      }
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

  const totalMB = results.reduce((s, r) => s + r.outBytes, 0) / (1024 * 1024);
  const manifest = {
    version: 1,
    defaultTier: 'compact',
    generatedAt: new Date().toISOString(),
    canonical,
    tiers: {
      compact: {
        actionCount: results.length,
        totalDiskMB: Number(totalMB.toFixed(2)),
        maxFrameHeight: COMPACT_MAX_H,
      },
    },
    actions: results.map((r) => r.entry),
  };

  await fs.writeFile(COMPACT_MANIFEST_PATH, JSON.stringify(manifest, null, 2), 'utf8');
  console.log(`Compact tier complete! Disk total: ${totalMB.toFixed(1)} MB -> ${COMPACT_MANIFEST_PATH}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
