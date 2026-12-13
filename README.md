<div align="center">
  <img src="assets-ui/logo.png" width="112" alt="HakimiPet Logo" />

  <h1>HakimiPet</h1>

  <p><strong>基于 .NET 11 + Edge WebView2 + React 19 + WebGL2 的 AI 编程伴侣桌面宠物</strong></p>

  <p>
    <a href="https://github.com/Hiyori0520/HakimiPet/releases/latest"><img src="https://img.shields.io/github/v/release/Hiyori0520/HakimiPet?label=Download%20Release&color=10B981&logo=github" alt="Latest Release" /></a>
    <img src="https://img.shields.io/badge/Platform-Windows%2010%20%2F%2011-0078D6?logo=windows" alt="Windows 10/11" />
    <img src="https://img.shields.io/badge/.NET-11.0-512BD4?logo=dotnet" alt=".NET 11" />
    <img src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black" alt="React 19" />
    <img src="https://img.shields.io/badge/Renderer-WebGL2%20Hybrid-9333EA" alt="WebGL2 Hybrid" />
    <img src="https://img.shields.io/badge/Actions-151%20Animations-EC4899" alt="151 Animations" />
  </p>

  <p>
    <a href="https://github.com/Hiyori0520/HakimiPet/releases/latest"><strong>📥 下载免安装便携版（Windows x64 · 解压即用）</strong></a>
  </p>
</div>

---

> 💡 **普通用户免安装下载**：无需配置 Node.js 或 .NET 环境。首次使用请从 **[GitHub Releases](https://github.com/Hiyori0520/HakimiPet/releases/latest)** 下载完整便携包（`HakimiPet-v*-win-x64.zip`），解压后双击 **`HakimiPet.exe`**。后续在控制中心「关于与更新」检查新版，点击「下载最新版本」并查看进度。发布页有与当前版本匹配的差异包时，桌宠只下载新增或改动的文件。校验完成后选择「立即重启」即可安装并自动启动，也可以稍后再重启。

## 📖 项目简介

**HakimiPet** 是一款专为 AI 辅助开发者与日常桌面陪伴设计的 Windows 原生透明置顶桌宠。项目采用 **「.NET 11 原生宿主 + Edge WebView2 + React 19 + WebGL2 混合渲染引擎」** 架构：

- **高帧率混合动画引擎**：单 WebGL2 上下文无缝融合 **100 套 Real-ESRGAN 2x 超分雪碧图** 与 **51 套 Live2D 风格网格形变立绘（共 151 组动作）**，支持像素级不透明命中检测与透明区域零延迟鼠标穿透。
- **多 AI 编程引擎实时感知**：原生只读监控 **Antigravity、OpenAI Codex CLI、Claude Code、DeepSeek Harness (`dsh`)、GitHub Copilot CLI** 五大工具的工作态、工具调用、5h/周配额余量与 24h Token 消耗，并提供通用本地 HTTP Hook 接口。
- **全功能桌面陪伴中心**：内置多协议流式 AI 对话、4 套性格人设 + 自定义人设编辑器、13 类桌面场景随机吐槽与 9 类前台工作场景伴随动作、专注番茄钟、全屏游戏/影音自动免打扰、离线公农历节日节气与作息提醒。

---

## 🖼️ 界面与功能模块预览

### 桌宠主界面、头顶状态胶囊与快捷右键面板

| 桌宠主视图 + 头顶胶囊 + 左侧 Bento 多引擎看板 | 玻璃拟态快捷右键面板（主题 / 开关 / 表演抽屉） |
| :---: | :---: |
| ![桌宠与 Bento 多引擎看板](docs/screenshots/pet-hud-bento.png) | ![玻璃拟态右键面板](docs/screenshots/pet-context-menu.png) |

### 控制中心功能模块（`Alt + Space` 一键呼出）

| 💬 AI 流式对话（支持思考过程折叠） | ⚡ 五大 AI 引擎监控与本地 HTTP Hook |
| :---: | :---: |
| ![AI 流式对话](docs/screenshots/panel-chat.png) | ![多引擎监控与 Hook](docs/screenshots/panel-monitors.png) |

| 🎬 151 组动作图鉴（2x 超分雪碧图 + Live2D） | 🍅 环形番茄钟、智能免打扰与场景吐槽 |
| :---: | :---: |
| ![151 动作图鉴](docs/screenshots/panel-gallery.png) | ![专注番茄钟与系统感知](docs/screenshots/panel-focus.png) |

| 🏮 全年离线公农历节日与日常作息 | 🎨 8 套深浅主题配色与自定义人设编辑器 |
| :---: | :---: |
| ![离线农历节日与作息](docs/screenshots/panel-calendar.png) | ![主题换肤与人设定制](docs/screenshots/panel-settings.png) |

<p align="center">
  <img src="docs/screenshots/panel-settings-update.png" width="88%" alt="窗口行为与内置自动检查更新" />
  <br />
  <sub>⚙ 桌宠窗口行为（缩放 / 贴边探头 / 开机自启 / 随 Antigravity 启停）与内置自动检查更新</sub>
</p>

---

## ✨ 核心特性

### 1. WebGL2 混合渲染与拟真桌面物理
- **151 组高精动作库**：涵盖日常待机、点击互动、AI 思考/编码/庆祝、6 档额度钱袋演绎、才艺表演、三餐作息与传统佳节专属演出，并可在控制中心「动作图鉴」中检索与实时点播。
- **Live2D 风格网格物理（`PuppetRenderer`）**：基于 9px 加权三角网格，叠加独立眨眼层与尾巴层，实现自然呼吸、猫耳/呆毛/发丝弹性摆动以及平滑鼠标视线追踪。
- **桌面空间交互**：支持像素级透明鼠标穿透、抓取悬空物理反馈、重力落体吸附、沿任务栏自由巡逻散步，以及拖向左右屏幕边缘触发**贴边探头停靠**（可直接用鼠标再次拖出）。

### 2. 五大 AI 引擎监控与本地 HTTP Hook
- **零侵入多引擎遥测**：
  - **Antigravity**：自动拉取实时 5h / 周额度百分比、模型组重置倒计时，并解析会话日志统计当前活跃工具、已完成未读任务与 24h Token 柱状分布。
  - **Codex CLI / Claude Code / DeepSeek Harness / Copilot CLI**：只读扫描本地会话状态、PID 存活锁、活跃工具及配额日志。
- **头顶三件套胶囊 + Bento 看板**：角色头顶悬浮状态胶囊实时展示活跃状态、未读完成计数与最低额度环；点击即可展开左侧玻璃拟态 Bento 监控看板切换或锁定引擎。
- **额度钱袋 6 档演绎**：根据实时剩余配额自动演绎 *钱袋满溢 → 钱袋如常 → 数金皱眉 → 金袋叮当 → 袋空如洗 → 分文不剩* 等状态动作与提醒。
- **通用本地 HTTP Hook（默认 `127.0.0.1:27182`）**：无需修改代码即可接入 Claude Code Hooks、Cursor、Aider、OpenCode 或任意自定义脚本，实时驱动桌宠动作与对话气泡。

### 3. 人设系统、场景吐槽与流式 AI 对话
- **4 套内置人设 + 自由定制**：内置「均衡元气猫耳娘」「傲娇毒舌猫耳娘」「温柔治愈系」「码农吐槽搭子」，并提供可视化自定义人设编辑器（自定义名称、短名、口癖、语调底板、System Prompt、专属吐槽词库与一键灵感模板）。
- **13 类桌面场景随机吐槽与自适应动作伴随**：结合 9 类前台场景（桌面 / IDE 编程 / 办公文档 / 创作设计 / 浏览器 / 聊天 / 影音 / 游戏 / 常规）、轻度/深度空闲状态、AI 忙闲与配额压力、连续工作时长与时段，在桌面自动随机演绎活力动作，工作时自动随机播放对应工作动作，并智能触发防重复趣味吐槽。
- **多协议流式 AI 对话**：原生支持 **OpenAI 兼容接口**（含 DeepSeek `reasoning_content` 思考过程折叠展示）、**Google Gemini 原生 SSE** 与 **Ollama 本地模型**，对话期间自动同步桌宠思考、写作与完成庆祝动画。

### 4. 专注效率、环境感知与节日日历
- **环形番茄钟**：支持专注 / 短休 / 长休循环、暂停/跳过/重置、提示音与每日专注次数/时长持久化统计。
- **智能免打扰与健康提醒**：基于 Win32 实时检测全屏游戏、全屏视频/演示及锁屏并自动隐藏免打扰；键鼠空闲 AFK 自动进入沉眠并在归来时唤醒问候；内置久坐与喝水提醒。
- **全年离线公农历与作息引擎**：基于 `lunar-javascript` 离线识别春节、元宵、清明、端午、七夕、中秋、重阳、冬至、腊八、万圣节、圣诞节、元旦、24 节气、自定义生日及早午晚餐/深夜熬夜提醒。
- **主题、自更新与联动守护**：内置 8 套深色/浅色主题预设 + 任意 Hex 主色派生配色（系统托盘右键菜单同步换肤）；支持普通开机自启、极低占用的**跟随 Antigravity 自动启停守护模式**（`--agy-guard`），以及**启动自动静默检查更新与一键应用内升级**（完整保留个人配置与聊天记录，失败自动回滚）。

---

## 🎮 快捷操作指南

| 交互方式 | 功能说明 |
| --- | --- |
| **左键单击 / 连续戳击** | 触发随机互动动作、视线响应与性格台词 |
| **左键按住拖拽** | 自由移动桌宠位置；拖至屏幕左右边缘可进入贴边探头模式 |
| **右键单击桌宠** | 打开玻璃拟态快捷面板（快捷磁贴、8 色主题切换、8 项常用开关、一键吐槽、表演/人设/缩放抽屉） |
| **点击头顶状态胶囊** | `[↻]` 强制刷新配额；点击中间或右侧胶囊展开/收起左侧多引擎 Bento 监控看板 |
| **`Alt + Space`（全局热键）** | 随时呼出或聚焦独立「控制中心」窗口（可在设置中开关） |
| **系统托盘图标** | 控制桌宠显隐、重置回屏幕默认位置、打开控制中心或完全退出 |

---

## 🚀 快速开始与源码构建

### 环境要求
- **操作系统**：Windows 10（19041+）或 Windows 11（需系统自带或已安装 Microsoft Edge WebView2 Runtime）
- **源码构建依赖**：
  - [Node.js](https://nodejs.org/) 20+（构建 `src-ui` 前端及运行打包脚本）
  - [.NET 11 SDK](https://dotnet.microsoft.com/)（目标框架 `net11.0-windows10.0.19041.0`，启用 WPF + WinForms）

### 编译与运行

```powershell
# 1. 安装前端依赖并执行严格类型检查与生产构建（输出至 src-ui/dist/）
cd src-ui
npm install
npm run build
cd ..

# 2. 编译 .NET 原生宿主 Release 版本
dotnet build src-host/HakimiPet.Host.csproj -c Release

# 3. 生成无黑框直启快捷方式 HakimiPet.lnk（可选加 -AlsoDesktop 同步发到桌面）
powershell -NoProfile -ExecutionPolicy Bypass -File tools/create-shortcut.ps1
```

构建完成后，直接双击根目录生成的 **`HakimiPet.lnk`**（或运行 `src-host\bin\Release\net11.0-windows10.0.19041.0\HakimiPet.exe`）即可启动桌宠。

---

从源码构建启动时，应用内更新会安装到项目的 `.hakimipet-runtime/`。下次通过原快捷方式启动时，会自动使用版本较新的程序。

## 📦 便携版打包与发布

双击根目录 **`一键打包便携版.cmd`**，或直接调用 `tools/package-release.mjs`。完整便携包 `HakimiPet-v<版本号>-win-x64.zip` 用于首次安装，程序和界面更新包 `HakimiPet-v<版本号>-update.zip` 兼容早期客户端。有旧版完整包作为基准时，脚本还会生成 `HakimiPet-v<新版>-patch-from-v<旧版>.zip`，并输出各包的 SHA-256。

```powershell
# 默认用 dist-release 中最近的旧版完整包生成差异包
node tools/package-release.mjs

# 指定多个基准版本，为跳过中间版本的用户提供差异包
node tools/package-release.mjs --patch-from dist-release/HakimiPet-v1.0.6-win-x64.zip --patch-from dist-release/HakimiPet-v1.0.7-win-x64.zip
```

> **卸载说明**：双击根目录或便携包内的 `UninstallHakimiPet.exe`，即可自动停止运行实例与 `--agy-guard` 守护进程、清理注册表自启项与桌面/开始菜单快捷方式，并支持自由选择保留或清除个人配置数据（内置源码目录与共享目录防误删保护）。

---

## 🔌 本地 HTTP Hook 接口

HakimiPet 启动后默认在本地回环地址 `http://127.0.0.1:27182` 开启轻量 HTTP Hook 服务（端口可在控制中心「多引擎监控 & Hook」页调整，亦支持一键复制 Claude Code Hooks 配置）：

| 方法与路径 | 用途说明 |
| --- | --- |
| `GET /api/v1/health` | 健康检查，确认 Hook 服务在线状态 |
| `GET /api/v1/status` | 获取当前聚合的多引擎监控快照 JSON |
| `POST /api/v1/pet/state` | 通用外部 Agent 状态与自定义气泡推送（适用于自定义脚本、Cursor、Aider 等） |
| `POST /api/v1/claude/hook` | 原生兼容 Claude Code Hooks（`PreToolUse` / `PostToolUse` / `Notification` / `Stop` 等） |
| `POST /api/v1/dsh/hook` | 原生兼容 DeepSeek Harness 插件事件推送 |

**PowerShell 调用示例：**

```powershell
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:27182/api/v1/pet/state" `
  -ContentType "application/json; charset=utf-8" `
  -Body '{"engineName":"MyAgent","activity":"writing","tool":"edit_file","bubble":"正在帮你重构核心模块喵~"}'
```

---

## 📂 目录结构概览

```text
HakimiPet/
├── src-host/                 # .NET 11 原生宿主（透明穿透窗口、系统托盘、5 大引擎监控、AI 对话、番茄钟、系统感知）
├── src-ui/                   # React 19 + TypeScript + Vite 前端（WebGL2 混合渲染引擎、桌宠主视图、6 标签控制中心）
├── assets-ui/                # 应用图标、贴边探头立绘、20 张状态表情贴纸与 51 套 Live2D 分层绑骨资源
├── assets-optimized/         # 运行时动作清单 manifest.json 及雪碧图集（native 1x 原画 / hd 2x 超分）
├── docs/screenshots/         # README 功能模块展示截图
├── Character/                # 100 组原始动画 WebP 源素材（供离线重建与切片图集使用）
├── tools/                    # 便携版打包脚本、快捷方式生成脚本、单文件卸载/启动器源码与离线超分工具链
├── UninstallHakimiPet.exe    # 免依赖单文件安全卸载工具
├── 创建快捷方式.cmd           # 一键生成根目录无黑框快捷方式 HakimiPet.lnk
├── 一键打包便携版.cmd         # 一键打包 2x 超分完整免安装便携版（兼作自动更新包）
└── PROJECT_STRUCTURE.md      # 逐目录、逐文件完整架构与职责说明文档
```

更详细的逐模块、逐文件说明请参阅：**[PROJECT_STRUCTURE.md](./PROJECT_STRUCTURE.md)**。

---

## 💾 本地用户数据存储

所有个人配置与运行时缓存均独立保存在 `%LOCALAPPDATA%\HakimiPet\`（即 `C:\Users\<用户名>\AppData\Local\HakimiPet\`），与项目代码目录完全解耦，拉取更新或重新编译不会覆盖个人设置：

- `settings.json`：主题配色、人设与自定义词库、AI 接口配置、窗口缩放与坐标、自启与免打扰偏好等
- `chat-history.json`：控制中心 AI 对话历史与今日 Token 统计
- `focus-stats.json`：番茄钟每日专注完成次数与累计时长
- `WebView2/` & `WebView2-Panel/`：主窗口与控制中心独立的 WebView2 运行时缓存
- `startup.log` / `crash.log`：启动诊断与异常崩溃日志
