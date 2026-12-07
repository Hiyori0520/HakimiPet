// One-click Windows Portable & Asset-Pack Packager for HakimiPet
// Usage:
//   node tools/package-release.mjs --tier native              (lossless native + bundled .NET runtime, default for sharing)
//   node tools/package-release.mjs --tier compact             (lightweight compact assets + bundled .NET runtime)
//   node tools/package-release.mjs --tier hd                  (2x Real-ESRGAN HD assets + bundled .NET runtime)
//   node tools/package-release.mjs --tier lite                (app + UI + Live2D rigs only; friend downloads clarity via HakimiPetAssetSetup.exe)
//   node tools/package-release.mjs --tier update              (in-app updater bundle ~70MB: bin + ui + assets-ui + tools, excludes 1.25GB assets-optimized)
//   node tools/package-release.mjs --asset-packs [compact,native,hd]  (build standalone clarity pack zips & update asset-sources.json sha256)
//   Add --no-self-contained for a smaller framework-dependent zip (requires .NET 11 Desktop Runtime installed).

import { createReadStream, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);

function readArg(flag, fallback) {
  const idx = args.indexOf(flag);
  if (idx >= 0 && args[idx + 1] && !args[idx + 1].startsWith('--')) return args[idx + 1];
  return fallback;
}

function readAppVersion() {
  const override = readArg('--version', '');
  if (override) return override.replace(/^v/i, '').trim();
  try {
    const csproj = readFileSync(path.join(ROOT, 'src-host', 'HakimiPet.Host.csproj'), 'utf8');
    const m = csproj.match(/<Version>([^<]+)<\/Version>/i);
    if (m && m[1].trim()) return m[1].trim().replace(/^v/i, '');
  } catch { /* fallback */ }
  return '1.0.0';
}

const ASSET_PACKS_MODE = args.includes('--asset-packs');
const ASSET_PACKS_ARG = readArg('--asset-packs', 'compact,native,hd');
const TIER = readArg('--tier', 'native').toLowerCase();
const APP_VERSION = readAppVersion();
const SELF_CONTAINED = !args.includes('--no-self-contained');
const SKIP_BUILD = args.includes('--skip-build');
const NO_RESTORE = args.includes('--no-restore');

if (!ASSET_PACKS_MODE && !['native', 'compact', 'hd', 'lite', 'update'].includes(TIER)) {
  console.error(`Invalid --tier "${TIER}". Use native | compact | hd | lite | update`);
  process.exit(1);
}

const DIST_ROOT = path.join(ROOT, 'dist-release');
const HAS_CUSTOM_NAME = args.includes('--name');
const PKG_NAME = readArg('--name', 'HakimiPet');
const PKG_DIR = path.join(DIST_ROOT, PKG_NAME);
const ZIP_PATH =
  TIER === 'update' && !HAS_CUSTOM_NAME
    ? path.join(DIST_ROOT, `HakimiPet-v${APP_VERSION}-win-x64-update.zip`)
    : path.join(DIST_ROOT, `${PKG_NAME}.zip`);
const SOURCES_PATH = path.join(ROOT, 'asset-sources.json');

function run(cmd, cmdArgs, cwd = ROOT) {
  console.log(`> ${cmd} ${cmdArgs.join(' ')}`);
  execFileSync(cmd, cmdArgs, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
}

async function copyDir(src, dst) {
  await fs.mkdir(dst, { recursive: true });
  const entries = await fs.readdir(src, { withFileTypes: true });
  for (const e of entries) {
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) {
      await copyDir(s, d);
    } else {
      await fs.copyFile(s, d);
    }
  }
}

async function dirSizeBytes(dir) {
  let total = 0;
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += await dirSizeBytes(p);
    else total += (await fs.stat(p)).size;
  }
  return total;
}

function zipDir(srcDir, dstZip, includeBaseDir = false, compression = 'Optimal') {
  // Stream-compress using .NET ZipFile (supports UTF-8 filenames and ZIP64 >2GB archives cleanly)
  execFileSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory($env:HP_SRC, $env:HP_DST, [System.IO.Compression.CompressionLevel]::${compression}, ${includeBaseDir ? '$true' : '$false'}, [System.Text.Encoding]::UTF8)`,
    ],
    {
      cwd: ROOT,
      stdio: 'inherit',
      env: { ...process.env, HP_SRC: srcDir, HP_DST: dstZip },
    },
  );
}

async function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function ensureUtilityExes() {
  const uninstallExe = path.join(ROOT, 'UninstallHakimiPet.exe');
  const assetSetupExe = path.join(ROOT, 'HakimiPetAssetSetup.exe');
  const launcherExe = path.join(ROOT, 'tools', 'utilities', 'HakimiPetLauncher.exe');
  let needBuild = false;
  for (const p of [uninstallExe, assetSetupExe, launcherExe]) {
    try {
      await fs.access(p);
    } catch {
      needBuild = true;
    }
  }
  if (needBuild) {
    const script = path.join(ROOT, 'tools', 'utilities', 'build-tools.ps1');
    execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], {
      cwd: ROOT,
      stdio: 'inherit',
    });
  }
}

async function prepareAssets(pkgAssetsDir, tier) {
  const srcAssets = path.join(ROOT, 'assets-optimized');
  await fs.mkdir(pkgAssetsDir, { recursive: true });

  if (tier === 'compact') {
    const compactManifestPath = path.join(srcAssets, 'manifest-compact.json');
    try {
      await fs.access(compactManifestPath);
    } catch {
      console.log('Compact tier not built yet — generating compact assets now...');
      run('node', [path.join(ROOT, 'tools', 'build-assets', 'build-compact.mjs')]);
    }
    const manifestRaw = await fs.readFile(compactManifestPath, 'utf8');
    await fs.writeFile(path.join(pkgAssetsDir, 'manifest.json'), manifestRaw, 'utf8');
    await copyDir(path.join(srcAssets, 'compact'), path.join(pkgAssetsDir, 'compact'));
    return;
  }

  const liveManifest = JSON.parse(await fs.readFile(path.join(srcAssets, 'manifest.json'), 'utf8'));

  if (tier === 'hd') {
    const hdManifest = { ...liveManifest, defaultTier: 'hd' };
    await fs.writeFile(path.join(pkgAssetsDir, 'manifest.json'), JSON.stringify(hdManifest, null, 2), 'utf8');
    const copied = new Set();
    for (const act of liveManifest.actions) {
      for (const sh of act.sheets) {
        if (copied.has(sh.file)) continue;
        copied.add(sh.file);
        const srcFile = path.join(srcAssets, sh.file);
        const dstFile = path.join(pkgAssetsDir, sh.file);
        await fs.mkdir(path.dirname(dstFile), { recursive: true });
        await fs.copyFile(srcFile, dstFile);
      }
    }
    return;
  }

  // TIER === 'native': assemble clean 1x native package even if live manifest already upgraded some actions to 2x HD
  const nativeDir = path.join(srcAssets, 'native');
  const nativeFiles = new Set(await fs.readdir(nativeDir));
  const sharp = (await import('./build-assets/node_modules/sharp/lib/index.js')).default;
  const nativeOutDir = path.join(pkgAssetsDir, 'native');
  await fs.mkdir(nativeOutDir, { recursive: true });

  const nativeActions = [];
  for (const act of liveManifest.actions) {
    const isHd = (act.pixelRatio ?? 1) === 2;
    const fw = isHd ? Math.round(act.frameWidth / 2) : act.frameWidth;
    const fh = isHd ? Math.round(act.frameHeight / 2) : act.frameHeight;
    const px = isHd ? Math.round(act.pivotX / 2) : act.pivotX;
    const py = isHd ? Math.round(act.pivotY / 2) : act.pivotY;

    let sheets;
    if (!isHd) {
      sheets = act.sheets;
    } else {
      // Recover native sheet layout from native/{id}.webp or native/{id}_p0.webp + _p1.webp
      const single = `${act.id}.webp`;
      const p0 = `${act.id}_p0.webp`;
      const p1 = `${act.id}_p1.webp`;
      sheets = [];
      if (nativeFiles.has(single)) {
        const meta = await sharp(path.join(nativeDir, single)).metadata();
        const cols = Math.max(1, Math.round((meta.width || fw) / fw));
        const rows = Math.max(1, Math.round((meta.height || fh) / fh));
        sheets.push({ file: `native/${single}`, cols, rows, startFrame: 0, count: act.frameCount, width: meta.width, height: meta.height });
      } else {
        const half = Math.ceil(act.frameCount / 2);
        if (nativeFiles.has(p0)) {
          const m0 = await sharp(path.join(nativeDir, p0)).metadata();
          sheets.push({ file: `native/${p0}`, cols: Math.round((m0.width || fw) / fw), rows: Math.round((m0.height || fh) / fh), startFrame: 0, count: half, width: m0.width, height: m0.height });
        }
        if (nativeFiles.has(p1)) {
          const m1 = await sharp(path.join(nativeDir, p1)).metadata();
          sheets.push({ file: `native/${p1}`, cols: Math.round((m1.width || fw) / fw), rows: Math.round((m1.height || fh) / fh), startFrame: half, count: act.frameCount - half, width: m1.width, height: m1.height });
        }
      }
    }

    for (const sh of sheets) {
      await fs.copyFile(path.join(srcAssets, sh.file), path.join(pkgAssetsDir, sh.file));
    }

    nativeActions.push({
      ...act,
      pixelRatio: 1,
      frameWidth: fw,
      frameHeight: fh,
      pivotX: px,
      pivotY: py,
      sheets,
    });
  }

  const nativeManifest = {
    version: 1,
    defaultTier: 'native',
    generatedAt: new Date().toISOString(),
    canonical: liveManifest.canonical,
    tiers: { native: { actionCount: nativeActions.length } },
    actions: nativeActions,
  };
  await fs.writeFile(path.join(pkgAssetsDir, 'manifest.json'), JSON.stringify(nativeManifest, null, 2), 'utf8');
}

async function buildAssetPacks() {
  const tiers = ASSET_PACKS_ARG.split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  for (const t of tiers) {
    if (!['compact', 'native', 'hd'].includes(t)) {
      console.error(`Invalid tier in --asset-packs: "${t}". Use compact, native, hd`);
      process.exit(1);
    }
  }

  const packsRoot = path.join(DIST_ROOT, 'asset-packs');
  await fs.mkdir(packsRoot, { recursive: true });

  let sources = {
    version: 1,
    configUrl: '',
    updatedAt: '',
    note: '为各清晰度填入可公开访问的直链 HTTPS URL（如 GitHub Releases、Cloudflare R2、对象存储或 Alist 直链），也可在 HakimiPetAssetSetup.exe 中直接导入本地 ZIP。',
    tiers: {},
  };
  try {
    sources = JSON.parse(await fs.readFile(SOURCES_PATH, 'utf8'));
  } catch { /* create fresh */ }
  sources.tiers = sources.tiers || {};

  const defaults = {
    compact: {
      name: '轻量精简版 (Compact)',
      badge: '省流量 · 小体积',
      description: '最大帧高 220px，适合 1080p 小尺寸挂机、低显存核显或快速下载',
    },
    native: {
      name: '原画无损版 (Native)',
      badge: '推荐 · 均衡',
      description: '1x 原始无损雪碧图，清晰流畅、体积与显存占用均衡',
    },
    hd: {
      name: '2x 超分旗舰版 (HD)',
      badge: '极致清晰 · 大屏',
      description: 'Real-ESRGAN 2x AI 超分雪碧图，适合 2K / 4K 显示器与放大欣赏',
    },
  };

  const results = [];
  for (const tier of tiers) {
    console.log(`\n=== Building standalone asset pack: ${tier} ===`);
    const stageDir = path.join(packsRoot, `_stage_${tier}`);
    const fileName = `hakimipet-assets-${tier}.zip`;
    const zipPath = path.join(packsRoot, fileName);

    await fs.rm(stageDir, { recursive: true, force: true });
    await fs.rm(zipPath, { force: true });

    await prepareAssets(stageDir, tier);
    zipDir(stageDir, zipPath);
    await fs.rm(stageDir, { recursive: true, force: true });

    const sizeBytes = (await fs.stat(zipPath)).size;
    const sizeMB = Number((sizeBytes / (1024 * 1024)).toFixed(1));
    const sha256 = await sha256File(zipPath);

    const prev = sources.tiers[tier] || {};
    sources.tiers[tier] = {
      ...defaults[tier],
      ...prev,
      sizeMB,
      sha256,
      fileName,
      url: prev.url || '',
    };
    results.push({ tier, zipPath, sizeMB, sha256 });
  }

  sources.updatedAt = new Date().toISOString();
  await fs.writeFile(SOURCES_PATH, JSON.stringify(sources, null, 2) + '\n', 'utf8');

  console.log('\n=== Asset Packs Ready! ===');
  for (const r of results) {
    console.log(`- ${r.tier.padEnd(7)} : ${r.zipPath} (${r.sizeMB} MB)`);
    console.log(`  sha256  : ${r.sha256}`);
  }
  console.log(`\nUpdated checksums & sizes in: ${SOURCES_PATH}`);
  console.log('Next: upload the ZIP(s) to GitHub Releases / R2 / OSS / Alist and paste their direct HTTPS URLs into asset-sources.json (or send a ZIP directly for local import in HakimiPetAssetSetup.exe).');
}

async function main() {
  if (ASSET_PACKS_MODE) {
    await buildAssetPacks();
    return;
  }

  console.log(`\n=== Packaging HakimiPet Portable (${TIER}${SELF_CONTAINED ? ', self-contained' : ''}) ===`);

  await ensureUtilityExes();

  if (!SKIP_BUILD) {
    run('npm', ['run', 'build'], path.join(ROOT, 'src-ui'));
  }

  await fs.rm(PKG_DIR, { recursive: true, force: true });
  await fs.rm(ZIP_PATH, { force: true });
  await fs.mkdir(PKG_DIR, { recursive: true });

  // Publish standard .NET Host into PKG_DIR/bin so WPF mixed-mode DLLs (DirectWriteForwarder.dll)
  // work reliably without single-file extraction issues, while root PKG_DIR stays ultra-clean (9 items).
  const binDir = path.join(PKG_DIR, 'bin');
  await fs.mkdir(binDir, { recursive: true });
  const publishArgs = [
    'publish',
    path.join(ROOT, 'src-host', 'HakimiPet.Host.csproj'),
    '-c',
    'Release',
    '-r',
    'win-x64',
    SELF_CONTAINED ? '--self-contained' : '--no-self-contained',
    ...(NO_RESTORE ? ['--no-restore'] : []),
    '-p:SatelliteResourceLanguages=zh-Hans',
    `-p:Version=${APP_VERSION}`,
    '-p:DebugType=none',
    '-p:DebugSymbols=false',
    '-p:NuGetAudit=false',
    '-o',
    binDir,
  ];
  run('dotnet', publishArgs);

  // Clean any leftover debug symbols & XML docs inside bin/
  for (const f of await fs.readdir(binDir)) {
    if (f.endsWith('.pdb') || f.endsWith('.xml')) await fs.unlink(path.join(binDir, f)).catch(() => {});
  }

  // Place clean root launcher HakimiPet.exe -> bin\HakimiPet.exe
  await fs.copyFile(
    path.join(ROOT, 'tools', 'utilities', 'HakimiPetLauncher.exe'),
    path.join(PKG_DIR, 'HakimiPet.exe'),
  );

  // Copy UI dist, assets-ui, utilities, and selected asset tier (unless lite)
  await copyDir(path.join(ROOT, 'src-ui', 'dist'), path.join(PKG_DIR, 'ui'));
  await copyDir(path.join(ROOT, 'assets-ui'), path.join(PKG_DIR, 'assets-ui'));
  await fs.copyFile(path.join(ROOT, 'UninstallHakimiPet.exe'), path.join(PKG_DIR, 'UninstallHakimiPet.exe'));
  await fs.copyFile(path.join(ROOT, 'HakimiPetAssetSetup.exe'), path.join(PKG_DIR, 'HakimiPetAssetSetup.exe'));
  try {
    await fs.copyFile(SOURCES_PATH, path.join(PKG_DIR, 'asset-sources.json'));
  } catch { /* optional if deleted */ }

  if (TIER !== 'lite' && TIER !== 'update') {
    await prepareAssets(path.join(PKG_DIR, 'assets-optimized'), TIER);
  }

  const tierLabel =
    TIER === 'hd'
      ? '100 套 2x 超分高清雪碧图'
      : TIER === 'compact'
        ? '100 套轻量精简雪碧图'
        : TIER === 'update'
          ? '程序增量更新包（自动保留本机已有高清雪碧图）'
          : TIER === 'lite'
            ? '按需下载 100 套雪碧图（compact / native / hd）'
            : '100 套原画无损雪碧图';

  const liteTip =
    TIER === 'lite'
      ? '\r\n【首次运行必看（纯本体轻装版）】\r\n本包不含 100 套雪碧图以节省传输体积。请先双击「HakimiPetAssetSetup.exe」（或直接双击 HakimiPet.exe 按提示跳转），选择你需要的清晰度（compact / native / hd）在线下载或导入本地 ZIP 资源包，完成后即可启动。\r\n'
      : TIER === 'update'
        ? '\r\n【增量更新包说明】\r\n本压缩包仅供 HakimiPet 应用内自动更新或老用户覆盖升级使用（不含 1.25 GB 的 assets-optimized 高清图集）。如手动更新，请先退出桌宠后将包内文件覆盖解压到原安装目录，已有的高清图集与个人配置会完整保留。\r\n'
        : '';

  const readme = `HakimiPet 哈基米桌宠便携版 (${TIER.toUpperCase()}${SELF_CONTAINED ? ' · 独立免安装' : ' · 需 .NET 11'})
=============================================

【重要提示】
请先将整个 ZIP 压缩包【完整解压】到任意固定文件夹后再运行，切勿在压缩包预览窗口内直接双击！
请保持 HakimiPet.exe 与 bin、ui、assets-ui、assets-optimized 文件夹在同一目录（需要桌面图标请右键 HakimiPet.exe → 创建桌面快捷方式）。
${liteTip}
【快速启动】
直接双击「HakimiPet.exe」即可运行（无黑框）。
系统要求：Windows 10/11 (64位) + Edge WebView2 Runtime（Win11 自带，Win10 如缺失请安装微软官方 Evergreen 版）${SELF_CONTAINED ? '（已内置 .NET 运行时，无需额外安装）' : ' + .NET 11 Desktop Runtime'}。
个人配置与聊天记录自动保存在你的电脑 %LOCALAPPDATA%\\HakimiPet\\ 目录，不包含打包者的任何密钥或隐私数据。

【内置实用工具】
- HakimiPetAssetSetup.exe：清晰度下载与配置工具。可随时在线下载、切换或通过本地 ZIP 导入 compact（轻量）/ native（原画）/ hd（2x 超分）三档素材，支持 SHA-256 校验与旧档位自动清理。
- UninstallHakimiPet.exe：一键卸载工具。自动停止桌宠与后台联动守护进程、移除开机自启/AGY 联动注册表项、清理桌面/开始菜单快捷方式、可选保留或删除个人配置与 AI 密钥，并安全删除便携版目录。

【核心玩法】
1. 桌面互动：单击/连戳情绪反应、左键拖拽悬空与甩飞反弹（撞击屏幕边缘弹性回弹，空中随时可按住接住）、重力落体、「🐾 逛逛」自由散步/悬浮巡航、缓慢拖至屏幕左右边缘触发「贴边探头」隐藏模式。
2. 头顶悬浮状态胶囊：自动检测本机 Antigravity / Codex / Claude Code / DeepSeek Harness (DSH) / GitHub Copilot 状态与实时额度（未安装对应工具不影响其他全部功能）；点 ↻ 刷新额度，点状态胶囊展开看板，点进度环查看钱袋动画。
3. 控制中心（Alt+Space）：
   - AI 流式对话（支持 OpenAI 兼容 / DeepSeek / Google Gemini / Ollama 本地，需在设置中填写你自己的 API Key 或使用本地 Ollama）
   - 番茄钟、系统感知与场景随机吐槽（全屏免打扰、IDE 伴码、离开沉眠、久坐与喝水提醒）
   - 151 组动作图鉴一键预览（${tierLabel} + 51 套 Live2D 动态立绘）
   - 全年离线农历节日与三餐作息引擎
   - 本地 Agent HTTP Hook 接口（http://127.0.0.1:27182/api/v1/pet/state）
4. 右键桌宠或系统托盘图标可快速切换主题配色、性格人设（含自定义人设）、缩放大小、开机自启、随 Antigravity 自动启停与全屏免打扰。
`;
  await fs.writeFile(path.join(PKG_DIR, '使用说明.txt'), readme, 'utf8');

  // Include top-level folder inside ZIP so extracting never scatters loose files;
  // Use Optimal compression for update/lite bundles (DLL-heavy ~70MB) and Fastest for giant already-compressed WebP packs.
  const compression = TIER === 'update' || TIER === 'lite' ? 'Optimal' : 'Fastest';
  zipDir(PKG_DIR, ZIP_PATH, true, compression);

  const folderMB = ((await dirSizeBytes(PKG_DIR)) / (1024 * 1024)).toFixed(1);
  const zipBytes = (await fs.stat(ZIP_PATH)).size;
  const zipMB = (zipBytes / (1024 * 1024)).toFixed(2);
  const sha256 = await sha256File(ZIP_PATH);

  console.log(`\n=== Portable Package Ready! ===`);
  console.log(`Version: v${APP_VERSION}`);
  console.log(`Folder : ${PKG_DIR} (${folderMB} MB)`);
  console.log(`Archive: ${ZIP_PATH} (${zipMB} MB / ${zipBytes} bytes)`);
  console.log(`SHA-256: ${sha256}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
