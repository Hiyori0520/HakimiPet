// One-click Windows Portable & In-App Update Packager for HakimiPet
// Usage:
//   node tools/package-release.mjs                  (Builds BOTH full 2x HD zip + lightweight *-update.zip)
//   Optional flags:
//     --version X.Y.Z      Override <Version> read from src-host/HakimiPet.Host.csproj
//     --update-only        Build code/UI updates and omit HD sprite sheets
//     --full-only          Build the full package and matching file patches (use when HD sprite sheets changed)
//     --patch-from <zip>   Build a file patch from this older full package. Repeat for additional versions.
//                          Defaults to the newest older stable full package in the output directory.
//     --dist-dir <path>    Set the package output directory (default: dist-release)
//     --no-self-contained  Build smaller framework-dependent zip (requires .NET 11 Desktop Runtime installed)
//     --skip-build         Skip npm run build in src-ui
//     --no-restore         Pass --no-restore to dotnet publish

import { createReadStream, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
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

const APP_VERSION = readAppVersion();
const SELF_CONTAINED = !args.includes('--no-self-contained');
const SKIP_BUILD = args.includes('--skip-build');
const NO_RESTORE = args.includes('--no-restore');
const UPDATE_ONLY = args.includes('--update-only');
const FULL_ONLY = args.includes('--full-only');
const BUILD_UPDATE = !FULL_ONLY;
const BUILD_FULL = !UPDATE_ONLY;

const DIST_ROOT = path.resolve(ROOT, readArg('--dist-dir', 'dist-release'));
const HAS_CUSTOM_NAME = args.includes('--name');
const PKG_NAME = readArg('--name', 'HakimiPet');
const PKG_DIR = path.join(DIST_ROOT, PKG_NAME);
if (path.dirname(path.resolve(PKG_DIR)) !== DIST_ROOT) throw new Error('--name must name a folder directly inside --dist-dir.');
const ZIP_PATH = HAS_CUSTOM_NAME
  ? path.join(DIST_ROOT, `${PKG_NAME}.zip`)
  : path.join(DIST_ROOT, `HakimiPet-v${APP_VERSION}-win-x64.zip`);
const UPDATE_ZIP_PATH = path.join(DIST_ROOT, `HakimiPet-v${APP_VERSION}-update.zip`);
const FULL_PACKAGE_NAME = /^HakimiPet-v(\d+\.\d+\.\d+)-win-x64\.zip$/i;

async function findPatchBaselines() {
  const requested = args.flatMap((arg, i) => {
    if (arg !== '--patch-from') return [];
    const filename = args[i + 1];
    if (!filename || filename.startsWith('--')) throw new Error('--patch-from requires a full package ZIP.');
    return [path.resolve(filename)];
  });
  const olderBaselines = (await fs.readdir(DIST_ROOT))
    .map((filename) => FULL_PACKAGE_NAME.exec(filename))
    .filter((match) => match && match[1].localeCompare(APP_VERSION.split('-')[0], 'en', { numeric: true }) < 0)
    .sort((a, b) => b[1].localeCompare(a[1], 'en', { numeric: true }));
  const baselinePaths = requested.length
    ? requested
    : olderBaselines.slice(0, 1).map(([filename]) => path.join(DIST_ROOT, filename));
  const baselines = new Map();
  for (const filename of baselinePaths) {
    const version = FULL_PACKAGE_NAME.exec(path.basename(filename))?.[1];
    if (!version || version.localeCompare(APP_VERSION.split('-')[0], 'en', { numeric: true }) >= 0) {
      throw new Error(`Patch base must be an older HakimiPet-vX.Y.Z-win-x64.zip: ${filename}`);
    }
    if (baselines.has(version) && baselines.get(version) !== filename) {
      throw new Error(`More than one patch base was supplied for v${version}.`);
    }
    await fs.access(filename);
    baselines.set(version, filename);
  }
  return baselines;
}

function run(cmd, cmdArgs, cwd = ROOT) {
  console.log(`> ${cmd} ${cmdArgs.join(' ')}`);
  execFileSync(cmd, cmdArgs, { cwd, stdio: 'inherit', shell: cmd === 'npm' && process.platform === 'win32' });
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

async function buildFilePatch(fromVersion, baselineZip) {
  const name = `HakimiPet-v${APP_VERSION}-patch-from-v${fromVersion}.zip`;
  const destination = path.join(DIST_ROOT, name);
  const temporary = `${destination}.${randomUUID()}.part`;
  console.log(`\n> Comparing files with v${fromVersion}: ${name}`);
  try {
    execFileSync('powershell', [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'tools', 'package-file-patch.ps1'),
      '-BaselineZip', baselineZip, '-TargetDirectory', PKG_DIR, '-OutputZip', temporary,
      '-FromVersion', fromVersion, '-ToVersion', APP_VERSION,
    ], { cwd: ROOT, stdio: 'inherit' });
    await fs.rename(temporary, destination);
  } finally {
    await fs.rm(temporary, { force: true });
  }
  const bytes = (await fs.stat(destination)).size;
  return { name, mb: (bytes / (1024 * 1024)).toFixed(2), sha256: await sha256File(destination) };
}

async function ensureUtilityExes() {
  const uninstallExe = path.join(ROOT, 'UninstallHakimiPet.exe');
  const launcherExe = path.join(ROOT, 'tools', 'utilities', 'HakimiPetLauncher.exe');
  let needBuild = false;
  for (const p of [uninstallExe, launcherExe]) {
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

async function prepareHdAssets(pkgAssetsDir) {
  const srcAssets = path.join(ROOT, 'assets-optimized');
  await fs.mkdir(pkgAssetsDir, { recursive: true });

  const liveManifest = JSON.parse(await fs.readFile(path.join(srcAssets, 'manifest.json'), 'utf8'));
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
}

async function main() {
  const modeLabel = UPDATE_ONLY ? 'update-only' : FULL_ONLY ? 'full-only' : 'full + lightweight-update';
  console.log(`\n=== Packaging HakimiPet v${APP_VERSION} (${modeLabel}${SELF_CONTAINED ? ', self-contained' : ''}) ===`);

  await fs.mkdir(DIST_ROOT, { recursive: true });
  const baselines = await findPatchBaselines();
  await ensureUtilityExes();

  if (!SKIP_BUILD) {
    run('npm', ['run', 'build'], path.join(ROOT, 'src-ui'));
  }

  await fs.rm(PKG_DIR, { recursive: true, force: true });
  if (BUILD_FULL) await fs.rm(ZIP_PATH, { force: true });
  if (BUILD_UPDATE) await fs.rm(UPDATE_ZIP_PATH, { force: true });
  await fs.mkdir(PKG_DIR, { recursive: true });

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

  for (const f of await fs.readdir(binDir)) {
    if (f.endsWith('.pdb') || f.endsWith('.xml')) await fs.unlink(path.join(binDir, f)).catch(() => {});
  }

  await fs.copyFile(
    path.join(ROOT, 'tools', 'utilities', 'HakimiPetLauncher.exe'),
    path.join(PKG_DIR, 'HakimiPet.exe'),
  );
  await copyDir(path.join(ROOT, 'src-ui', 'dist'), path.join(PKG_DIR, 'ui'));
  await copyDir(path.join(ROOT, 'assets-ui'), path.join(PKG_DIR, 'assets-ui'));
  await fs.copyFile(path.join(ROOT, 'UninstallHakimiPet.exe'), path.join(PKG_DIR, 'UninstallHakimiPet.exe'));

  const readme = `HakimiPet 哈基米桌宠 v${APP_VERSION} (2x 超分完整免安装版${SELF_CONTAINED ? ' · 内置运行时' : ' · 需 .NET 11'})
=============================================

【重要提示】
请先将整个 ZIP 压缩包【完整解压】到任意固定文件夹后再运行，切勿在压缩包预览窗口内直接双击！
请保持 HakimiPet.exe 与 bin、ui、assets-ui、assets-optimized 文件夹在同一目录（需要桌面图标请右键 HakimiPet.exe → 创建桌面快捷方式）。

【快速启动】
直接双击「HakimiPet.exe」即可运行（无黑框）。
系统要求：Windows 10/11 (64位) + Edge WebView2 Runtime（Win11 自带，Win10 如缺失请安装微软官方 Evergreen 版）${SELF_CONTAINED ? '（已内置 .NET 运行时，无需额外安装）' : ' + .NET 11 Desktop Runtime'}。
个人配置与聊天记录自动保存在你的电脑 %LOCALAPPDATA%\\HakimiPet\\ 目录，不包含打包者的任何密钥或隐私数据。

【内置自动更新与卸载】
- 应用内更新：控制中心（Alt+Space）→「关于与更新」检查新版并点击「下载最新版本」。有匹配当前版本的差异包时，只下载改动的文件。下载和校验完成后可选择立即重启或稍后重启。确认后桌宠安装更新并自动启动，保留个人配置，安装异常时自动回滚。
- UninstallHakimiPet.exe：一键卸载工具。自动停止桌宠与后台守护进程、移除开机自启/AGY 联动注册表项、清理桌面/开始菜单快捷方式，并可选保留或删除个人配置与 AI 密钥。

【核心玩法】
1. 桌面互动：摸头与戳击分区互动、左键拖拽悬空与甩飞反弹、重力落体、「🐾 逛逛」自由散步、拖至屏幕左右边缘触发「贴边探头」隐藏模式。
2. 头顶悬浮状态胶囊：自动检测本机 Antigravity / Codex / Claude Code / DeepSeek Harness (DSH) / GitHub Copilot 状态与实时额度；点 ↻ 刷新额度，点状态胶囊展开看板，点进度环查看钱袋动画。
3. 控制中心（Alt+Space）：AI 流式对话、专注番茄钟与系统感知、151 组动作图鉴一键预览、全年离线农历节日与作息、本地 Agent HTTP Hook（http://127.0.0.1:27182/api/v1/pet/state）。
`;
  await fs.writeFile(path.join(PKG_DIR, '使用说明.txt'), readme, 'utf8');

  let updateInfo = null;
  if (BUILD_UPDATE) {
    console.log(`\n> Creating lightweight in-app update archive: ${path.basename(UPDATE_ZIP_PATH)}`);
    zipDir(PKG_DIR, UPDATE_ZIP_PATH, false, 'Optimal');
    const uBytes = (await fs.stat(UPDATE_ZIP_PATH)).size;
    const uSha = await sha256File(UPDATE_ZIP_PATH);
    updateInfo = {
      path: UPDATE_ZIP_PATH,
      name: path.basename(UPDATE_ZIP_PATH),
      bytes: uBytes,
      mb: (uBytes / (1024 * 1024)).toFixed(2),
      sha256: uSha,
    };
  }

  let fullInfo = null;
  if (BUILD_FULL) {
    console.log(`\n> Copying 2x HD sprite sheets and creating full portable archive: ${path.basename(ZIP_PATH)}`);
    await prepareHdAssets(path.join(PKG_DIR, 'assets-optimized'));
    zipDir(PKG_DIR, ZIP_PATH, true, 'Fastest');
    const folderMB = ((await dirSizeBytes(PKG_DIR)) / (1024 * 1024)).toFixed(1);
    const zipBytes = (await fs.stat(ZIP_PATH)).size;
    const sha256 = await sha256File(ZIP_PATH);
    fullInfo = {
      path: ZIP_PATH,
      name: path.basename(ZIP_PATH),
      folderMB,
      bytes: zipBytes,
      mb: (zipBytes / (1024 * 1024)).toFixed(2),
      sha256,
    };
  }

  const patches = [];
  for (const [fromVersion, baselineZip] of baselines) {
    patches.push(await buildFilePatch(fromVersion, baselineZip));
  }

  console.log(`\n=== Release Package Ready! (v${APP_VERSION}) ===`);
  if (fullInfo) {
    console.log(`Full Folder : ${PKG_DIR} (${fullInfo.folderMB} MB)`);
    console.log(`Full Archive: ${fullInfo.path} (${fullInfo.mb} MB / ${fullInfo.bytes} bytes)`);
    console.log(`Full SHA-256: ${fullInfo.sha256}`);
  }
  if (updateInfo) {
    console.log(`Upd Archive : ${updateInfo.path} (${updateInfo.mb} MB / ${updateInfo.bytes} bytes)`);
    console.log(`Upd SHA-256 : ${updateInfo.sha256}`);
  }
  console.log('\n--- GitHub Release Notes Checksum Lines ---');
  if (fullInfo) {
    console.log(`- **\`${fullInfo.name}\`**（新用户首次下载 · 2x 超分完整免安装版）· SHA-256: \`${fullInfo.sha256}\``);
  }
  if (updateInfo) {
    console.log(`- **\`${updateInfo.name}\`**（老用户控制中心「关于与更新」一键轻量更新包，仅 ${updateInfo.mb} MB）· SHA-256: \`${updateInfo.sha256}\``);
  }
  for (const patch of patches) {
    console.log(`- **\`${patch.name}\`**（仅包含改动文件，${patch.mb} MB）· SHA-256: \`${patch.sha256}\``);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
