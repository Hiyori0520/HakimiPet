import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import sharp from 'sharp';

const execFileAsync = promisify(execFile);

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const OPT_DIR = path.join(ROOT, 'assets-optimized');
const HD_DIR = path.join(OPT_DIR, 'hd');
const TMP_DIR = path.join(OPT_DIR, '.hd-tmp');
const MANIFEST_PATH = path.join(OPT_DIR, 'manifest.json');
const ESRGAN_EXE = path.join(ROOT, 'tools', 'realesrgan', 'realesrgan-ncnn-vulkan.exe');

const MAX_TEX_DIM = 4096;

// Priority tiers so daily-used interactions, work states, and quota actions upgrade first!
const PRIORITY_IDS = [
  'idle_breathe',
  'click_wave',
  'click_happy',
  'click_curtsy',
  'click_shy',
  'click_tsundere',
  'click_tail_slap',
  'drag_hover',
  'land_squash',
  'patrol_run',
  'patrol_crab',
  'patrol_float',
  'interact_knock_desk',
  'react_startled',
  'work_thinking',
  'work_busy',
  'work_eat_token',
  'work_coding',
  'work_archiving',
  'work_celebrate',
  'work_note',
  'work_pacing',
  'work_deep_think',
  'quota_full',
  'quota_high',
  'quota_normal',
  'quota_low',
  'quota_critical',
  'quota_empty',
  'talent_dance_cute',
  'talent_dance_elegant',
  'talent_violin',
  'fest_fireworks',
  'meal_hotpot',
  'talent_star_spirit',
];

function despellEdges(rgbaBuf) {
  for (let i = 0; i < rgbaBuf.length; i += 4) {
    const a = rgbaBuf[i + 3];
    if (a > 0 && a < 215) {
      const r = rgbaBuf[i];
      const g = rgbaBuf[i + 1];
      const b = rgbaBuf[i + 2];
      const maxRB = r > b ? r : b;
      if (g > maxRB) rgbaBuf[i + 1] = maxRB;
    }
  }
}

function pickGridForCount(count, fw, fh) {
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

function planHdPages(totalFrames, fw, fh) {
  const maxCols = Math.max(1, Math.floor(MAX_TEX_DIM / fw));
  const maxRows = Math.max(1, Math.floor(MAX_TEX_DIM / fh));
  const maxPerPage = maxCols * maxRows;
  const pageCount = Math.ceil(totalFrames / maxPerPage);
  const perPage = Math.ceil(totalFrames / pageCount);
  const pages = [];
  for (let p = 0; p < pageCount; p++) {
    const startFrame = p * perPage;
    const count = Math.min(perPage, totalFrames - startFrame);
    if (count <= 0) break;
    const grid = pickGridForCount(count, fw, fh);
    if (!grid) throw new Error(`Cannot fit ${count} frames of ${fw}x${fh} into ${MAX_TEX_DIM}`);
    pages.push({ startFrame, count, ...grid });
  }
  return pages;
}

async function isAlreadyHd(action) {
  if (action.pixelRatio !== 2 || !action.sheets?.length) return false;
  for (const s of action.sheets) {
    try {
      await fs.access(path.join(OPT_DIR, s.file));
    } catch {
      return false;
    }
  }
  return true;
}

async function saveManifestAtomic(manifest) {
  manifest.generatedAt = new Date().toISOString();
  const hdCount = manifest.actions.filter((a) => a.pixelRatio === 2).length;
  manifest.tiers = manifest.tiers || {};
  manifest.tiers.hd = {
    actionCount: hdCount,
    totalActions: manifest.actions.length,
    model: 'realesrgan-x4plus-anime->2x',
  };
  const tmpPath = `${MANIFEST_PATH}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(manifest, null, 2), 'utf8');
  await fs.rename(tmpPath, MANIFEST_PATH);
}

async function upscaleAction(action) {
  const fw1 = action.frameWidth;
  const fh1 = action.frameHeight;
  const fw2 = fw1 * 2;
  const fh2 = fh1 * 2;
  const rowBytes = fw2 * 4;

  // Upscale each native sheet via RTX 4060 x4plus-anime, then Lanczos3 -> exact 2x RGBA buffer
  const srcSheets = [];
  for (let i = 0; i < action.sheets.length; i++) {
    const sh = action.sheets[i];
    const inFile = path.join(OPT_DIR, sh.file);
    const tmpOut = path.join(TMP_DIR, `${action.id}_s${i}_x4.png`);

    await execFileAsync(
      ESRGAN_EXE,
      ['-i', inFile, '-o', tmpOut, '-n', 'realesrgan-x4plus-anime', '-s', '4', '-t', '512', '-f', 'png'],
      { windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
    );

    const w2 = sh.cols * fw2;
    const h2 = sh.rows * fh2;
    const { data } = await sharp(tmpOut, { limitInputPixels: false })
      .ensureAlpha()
      .resize(w2, h2, { kernel: 'lanczos3' })
      .raw()
      .toBuffer({ resolveWithObject: true });

    await fs.unlink(tmpOut).catch(() => {});
    despellEdges(data);
    srcSheets.push({ ...sh, width2: w2, height2: h2, data });
  }

  // Repack all 120 frames at 2x into <=4096x4096 HD pages
  const hdPages = planHdPages(action.frameCount, fw2, fh2);
  const newSheets = [];

  for (let p = 0; p < hdPages.length; p++) {
    const page = hdPages[p];
    const pageBuf = Buffer.alloc(page.width * page.height * 4);

    for (let i = 0; i < page.count; i++) {
      const f = page.startFrame + i;
      const src = srcSheets.find((s) => f >= s.startFrame && f < s.startFrame + s.count);
      const localSrc = f - src.startFrame;
      const sr = Math.floor(localSrc / src.cols);
      const sc = localSrc % src.cols;
      const dr = Math.floor(i / page.cols);
      const dc = i % page.cols;

      const srcX = sc * fw2;
      const srcY = sr * fh2;
      const dstX = dc * fw2;
      const dstY = dr * fh2;

      for (let y = 0; y < fh2; y++) {
        const sOff = ((srcY + y) * src.width2 + srcX) * 4;
        const dOff = ((dstY + y) * page.width + dstX) * 4;
        src.data.copy(pageBuf, dOff, sOff, sOff + rowBytes);
      }
    }

    const outFile = `${action.id}_p${p}.webp`;
    await sharp(pageBuf, { raw: { width: page.width, height: page.height, channels: 4 } })
      .webp({ quality: 96, alphaQuality: 100, effort: 4 })
      .toFile(path.join(HD_DIR, outFile));

    newSheets.push({
      file: `hd/${outFile}`,
      cols: page.cols,
      rows: page.rows,
      startFrame: page.startFrame,
      count: page.count,
      width: page.width,
      height: page.height,
    });
  }

  action.pixelRatio = 2;
  action.frameWidth = fw2;
  action.frameHeight = fh2;
  action.pivotX = action.pivotX * 2;
  action.pivotY = action.pivotY * 2;
  action.sheets = newSheets;
}

async function main() {
  await fs.mkdir(HD_DIR, { recursive: true });
  await fs.mkdir(TMP_DIR, { recursive: true });

  const manifest = JSON.parse(await fs.readFile(MANIFEST_PATH, 'utf8'));
  const priorityOrder = new Map(PRIORITY_IDS.map((id, idx) => [id, idx]));

  const queue = [...manifest.actions].sort((a, b) => {
    const pa = priorityOrder.has(a.id) ? priorityOrder.get(a.id) : 9999;
    const pb = priorityOrder.has(b.id) ? priorityOrder.get(b.id) : 9999;
    if (pa !== pb) return pa - pb;
    return a.id.localeCompare(b.id);
  });

  const tStart = Date.now();
  let done = 0;
  let skipped = 0;

  for (const action of queue) {
    if (await isAlreadyHd(action)) {
      skipped++;
      done++;
      continue;
    }
    const t0 = Date.now();
    await upscaleAction(action);
    await saveManifestAtomic(manifest);
    done++;
    const sec = ((Date.now() - t0) / 1000).toFixed(1);
    const totalMin = ((Date.now() - tStart) / 60000).toFixed(1);
    console.log(
      `[${done}/${queue.length}] ${action.id} (${action.name}) -> 2x HD ${action.frameWidth}x${action.frameHeight} (${action.sheets.length}p) in ${sec}s | elapsed ${totalMin}m`,
    );
  }

  await fs.rm(TMP_DIR, { recursive: true, force: true }).catch(() => {});
  console.log(`\n=== ALL ${done} ACTIONS ARE NOW 2x HD! (skipped ${skipped} already HD) ===`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
