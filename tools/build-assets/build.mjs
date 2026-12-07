import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { ACTION_META } from './action-catalog.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const SRC_DIR = path.join(ROOT, 'Character');
const COMPACT = process.argv.includes('--compact');
const TIER = COMPACT ? 'compact' : 'native';
const OUT_DIR = path.join(ROOT, 'assets-optimized', TIER);
const MANIFEST_PATH = path.join(ROOT, 'assets-optimized', 'manifest.json');

const SRC_COLS = 8;
const SRC_ROWS = 15;
const TOTAL_FRAMES = SRC_COLS * SRC_ROWS; // 120
const MAX_TEX_DIM = 4096;
const ALPHA_THRESHOLD = 4;
const PADDING = 4;
const COMPACT_MAX_H = 240;
const CONCURRENCY = 4;

// Choose optimal (cols, rows) layout for `count` frames that stays strictly <= MAX_TEX_DIM.
function pickGrid(count, fw, fh) {
  let best = null;
  for (let cols = 1; cols <= count; cols++) {
    const rows = Math.ceil(count / cols);
    const w = cols * fw;
    const h = rows * fh;
    if (w > MAX_TEX_DIM || h > MAX_TEX_DIM) continue;
    const area = w * h;
    const aspectPenalty = Math.abs(w - h) * 0.25;
    const score = area + aspectPenalty;
    if (!best || score < best.score) {
      best = { cols, rows, width: w, height: h, score };
    }
  }
  return best;
}

// Compute page split so every page strictly obeys <= 4096x4096.
function planPages(totalFrames, fw, fh) {
  const single = pickGrid(totalFrames, fw, fh);
  if (single) {
    return [{ startFrame: 0, count: totalFrames, ...single }];
  }
  // Split into 2 balanced pages of 60 frames (guaranteed <= 4096x4096 for any cell <= 640x360)
  const half = Math.ceil(totalFrames / 2);
  const g1 = pickGrid(half, fw, fh);
  const g2 = pickGrid(totalFrames - half, fw, fh);
  if (!g1 || !g2) {
    throw new Error(`Cannot fit cell ${fw}x${fh} into ${MAX_TEX_DIM}x${MAX_TEX_DIM} even with 2 pages`);
  }
  return [
    { startFrame: 0, count: half, ...g1 },
    { startFrame: half, count: totalFrames - half, ...g2 },
  ];
}

// Measure frame 0 foot Y on idle sprite so every action uses identical global foot anchor.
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

  // Scan union tight bounding box across all 120 frames.
  let minX = cellW, minY = cellH, maxX = -1, maxY = -1;
  for (let r = 0; r < SRC_ROWS; r++) {
    const baseY = r * cellH;
    for (let c = 0; c < SRC_COLS; c++) {
      const baseX = c * cellW;
      for (let y = 0; y < cellH; y++) {
        // Fast skip if this y is already inside [minY..maxY] AND x-extents already full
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
  let cropW = Math.min(cellW - cropX, (maxX - minX + 1) + PADDING * 2);
  let cropH = Math.min(cellH - cropY, (maxY - minY + 1) + PADDING * 2);
  // Make even dimensions for WebP encoder cleanliness
  if (cropW % 2 === 1 && cropX + cropW < cellW) cropW++;
  if (cropH % 2 === 1 && cropY + cropH < cellH) cropH++;

  const scale = COMPACT && cropH > COMPACT_MAX_H ? COMPACT_MAX_H / cropH : 1;
  const outFW = Math.max(2, Math.round((cropW * scale) / 2) * 2);
  const outFH = Math.max(2, Math.round((cropH * scale) / 2) * 2);

  const pages = planPages(TOTAL_FRAMES, outFW, outFH);
  const sheetEntries = [];
  let outBytes = 0;

  for (let p = 0; p < pages.length; p++) {
    const page = pages[p];
    const atlasW = page.cols * cropW;
    const atlasH = page.rows * cropH;
    const atlasBuf = Buffer.alloc(atlasW * atlasH * 4);
    const rowBytes = cropW * 4;

    for (let i = 0; i < page.count; i++) {
      const frameIdx = page.startFrame + i;
      const sr = Math.floor(frameIdx / SRC_COLS);
      const sc = frameIdx % SRC_COLS;
      const dr = Math.floor(i / page.cols);
      const dc = i % page.cols;

      const srcOriginX = sc * cellW + cropX;
      const srcOriginY = sr * cellH + cropY;
      const dstOriginX = dc * cropW;
      const dstOriginY = dr * cropH;

      for (let y = 0; y < cropH; y++) {
        const srcStart = ((srcOriginY + y) * srcW + srcOriginX) * 4;
        const dstStart = ((dstOriginY + y) * atlasW + dstOriginX) * 4;
        data.copy(atlasBuf, dstStart, srcStart, srcStart + rowBytes);
      }
    }

    let pipeline = sharp(atlasBuf, { raw: { width: atlasW, height: atlasH, channels: 4 } });
    let finalW = atlasW;
    let finalH = atlasH;
    if (scale < 1) {
      finalW = page.cols * outFW;
      finalH = page.rows * outFH;
      pipeline = pipeline.resize(finalW, finalH, { kernel: 'lanczos3' });
    }

    const suffix = pages.length > 1 ? `_p${p}` : '';
    const outFile = `${meta.id}${suffix}.webp`;
    const outPath = path.join(OUT_DIR, outFile);
    const result = await pipeline
      .webp({ quality: 92, alphaQuality: 100, effort: 4 })
      .toFile(outPath);

    outBytes += result.size;
    sheetEntries.push({
      file: `${TIER}/${outFile}`,
      cols: page.cols,
      rows: page.rows,
      startFrame: page.startFrame,
      count: page.count,
      width: finalW,
      height: finalH,
    });
  }

  const pivotX = Math.round((canonical.footX - cropX) * scale);
  const pivotY = Math.round((canonical.footY - cropY) * scale);
  const decodedOrigMB = (srcW * srcH * 4) / (1024 * 1024);
  const decodedNewMB = sheetEntries.reduce((s, sh) => s + (sh.width * sh.height * 4) / (1024 * 1024), 0);

  return {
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
    stats: {
      outBytes,
      decodedOrigMB,
      decodedNewMB,
      pages: pages.length,
    },
  };
}

async function main() {
  const t0 = Date.now();
  await fs.mkdir(OUT_DIR, { recursive: true });
  const files = (await fs.readdir(SRC_DIR)).filter(f => f.toLowerCase().endsWith('.webp')).sort();
  if (files.length === 0) {
    throw new Error(`No .webp files found in ${SRC_DIR}`);
  }

  const idleFile = files.find(f => f.includes('待机呼吸休闲')) || files[0];
  const canonical = await measureCanonicalFoot(path.join(SRC_DIR, idleFile));
  console.log(`Source: ${SRC_DIR} (${files.length} sheets), Tier: ${TIER}`);
  console.log(`Canonical foot anchor from ${idleFile}: footX=${canonical.footX}, footY=${canonical.footY} (cell ${canonical.cellW}x${canonical.cellH})`);

  // Verify every catalog entry matches a real file & warn on uncatalogued files
  const uncatalogued = files.filter(f => !ACTION_META[f.replace(/^gemini-/, '').replace(/\.webp$/i, '')]);
  if (uncatalogued.length) {
    console.warn(`Uncatalogued files (${uncatalogued.length}):`, uncatalogued);
  }

  const results = new Array(files.length);
  let cursor = 0;
  let completed = 0;

  async function worker() {
    while (cursor < files.length) {
      const idx = cursor++;
      const file = files[idx];
      results[idx] = await processOne(file, canonical);
      completed++;
      if (completed % 10 === 0 || completed === files.length) {
        const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
        console.log(`[${completed}/${files.length}] ${elapsed}s - last: ${results[idx].entry.id} (${results[idx].entry.frameWidth}x${results[idx].entry.frameHeight}, pages=${results[idx].stats.pages})`);
      }
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

  const actions = results.map(r => r.entry);
  const totalOutMB = results.reduce((s, r) => s + r.stats.outBytes, 0) / (1024 * 1024);
  const avgOrigVramMB = results.reduce((s, r) => s + r.stats.decodedOrigMB, 0) / results.length;
  const avgNewVramMB = results.reduce((s, r) => s + r.stats.decodedNewMB, 0) / results.length;
  const multiPageCount = results.filter(r => r.stats.pages > 1).length;

  // Merge tier into manifest (or create fresh)
  let manifest = { version: 1, defaultTier: 'native', canonical, tiers: {}, actions: [] };
  try {
    const prev = JSON.parse(await fs.readFile(MANIFEST_PATH, 'utf8'));
    if (prev && prev.version === 1) manifest = prev;
  } catch { /* fresh manifest */ }

  manifest.generatedAt = new Date().toISOString();
  manifest.canonical = canonical;
  manifest.tiers[TIER] = {
    actionCount: actions.length,
    totalDiskMB: Number(totalOutMB.toFixed(2)),
    avgDecodedMB: Number(avgNewVramMB.toFixed(2)),
    multiPageActions: multiPageCount,
  };
  if (TIER === 'native' || !manifest.actions.length) {
    manifest.actions = actions;
  }

  await fs.writeFile(MANIFEST_PATH, JSON.stringify(manifest, null, 2), 'utf8');

  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  console.log('\n=== Preprocessing Complete ===');
  console.log(`Processed: ${actions.length} actions in ${elapsed}s`);
  console.log(`Disk total (${TIER}): ${totalOutMB.toFixed(1)} MB (raw ~198 MB)`);
  console.log(`Avg decoded RGBA per action: ${avgOrigVramMB.toFixed(1)} MB -> ${avgNewVramMB.toFixed(1)} MB (${(100 - (avgNewVramMB / avgOrigVramMB) * 100).toFixed(1)}% VRAM saved!)`);
  console.log(`Multi-page (<=4096 split) actions: ${multiPageCount}`);
  console.log(`Manifest written: ${MANIFEST_PATH}`);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
