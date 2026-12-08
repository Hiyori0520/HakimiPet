# HakimiPet 项目目录与文件结构说明

> 本文档说明 `D:\Work\HakimiPet` 中每个文件夹与文件的职责、运行关系及构建命令，方便日常自用维护与二次修改。

---

## 1. 整体架构概览

HakimiPet 采用 **「.NET 11 原生宿主 + Edge WebView2 + React 19 + WebGL2 混合渲染引擎」** 架构：

- **原生宿主 (`src-host/`)**：负责透明无边框置顶桌宠窗口（`WebView2CompositionControl`）、像素级鼠标穿透、全局热键 `Alt+Space`、系统托盘菜单、开机自启与 Antigravity 联动守护、5 大 AI 引擎监控与本地 HTTP Hook、番茄钟、系统全屏免打扰感知、以及流式 AI 对话代理。
- **前端界面与渲染 (`src-ui/`)**：一套 React 19 + TypeScript + Vite 前端同时驱动两个窗口视图：
  - **桌宠主视图 (`PetApp`)**：共享单个 WebGL2 上下文渲染 **100 套 2x 超分雪碧图 + 51 套 Live2D 网格形变立绘（共 151 组动作）**，提供头顶三件套状态胶囊、左侧 Bento 看板、玻璃拟态自定义右键面板、气泡对话与贴边探头交互。
  - **控制中心窗口 (`PanelApp`)**：按需加载的独立窗口，提供 AI 流式对话、专注番茄与系统感知、151 动作图鉴、离线农历节日与作息、多引擎 & Hook 调试、主题与偏好设置 6 大标签页。
- **双端通信**：宿主与前端通过 WebView2 `PostWebMessageAsJson` / `window.chrome.webview.postMessage` 双向通信，所有静态资源经虚拟主机 `ui.hakimipet.local`、`assets.hakimipet.local`、`uiassets.hakimipet.local` 本地零延迟加载。

---

## 2. 顶层目录结构

```text
HakimiPet/
├── HakimiPet.lnk                # 无黑框直启快捷方式（双击直接启动桌宠，由「创建快捷方式.cmd」本地生成，已忽略）
├── 创建快捷方式.cmd             # 一键重新生成 HakimiPet.lnk
├── 一键打包便携版.cmd           # 一键打包 2x 超分完整免安装便携版（单一发布包，兼作应用内更新包）
├── UninstallHakimiPet.exe       # 免依赖一键卸载工具（含源码目录 & 共享目录误删保护）
├── README.md                    # GitHub 仓库主页说明与快速上手文档
├── PROJECT_STRUCTURE.md         # 本文档：项目目录与文件职责说明
├── .gitignore                   # Git 忽略规则（排除编译产物、依赖、快捷方式和打包输出）
├── src-host/                    # .NET 11 (WPF + WinForms + WebView2) 原生宿主源码
├── src-ui/                      # React 19 + TypeScript + Vite + WebGL2 前端源码
├── assets-ui/                   # 运行时 UI 图标、贴边立绘、表情贴纸与 51 套 Live2D 绑骨资源
├── assets-optimized/            # 运行时渲染用的雪碧图集与动作清单（2x HD / 原画 native）
├── docs/screenshots/            # README 使用的功能模块展示截图
├── Character/                   # 100 组原始动画 WebP 源素材（仅用于离线重建图集）
├── tools/                       # 快捷方式脚本、便携打包器、素材切片与 2x 超分工具链
└── dist-release/                # 便携版打包输出目录（运行「一键打包便携版.cmd」生成）
```

---

## 3. 根目录文件详解

| 文件 | 作用说明 |
| --- | --- |
| `HakimiPet.lnk` | 项目内直启快捷方式，直接指向 Release 版 `HakimiPet.exe` 并绑定 `assets-ui\app.ico`，双击启动无黑框闪烁（由 `.gitignore` 排除，本地通过「创建快捷方式.cmd」生成）。 |
| `创建快捷方式.cmd` | 双击调用 `tools\create-shortcut.ps1` 重新生成 `HakimiPet.lnk`（移动目录或重新编译后可用）。 |
| `一键打包便携版.cmd` | 交互选择运行时模式并打包单一 **2x 超分完整免安装便携版**，调用 `tools\package-release.mjs` 输出至 `dist-release/`。 |
| `UninstallHakimiPet.exe` | 独立单文件一键卸载工具（.NET Framework 4.x，无需 .NET 11）：停止桌宠与 `--agy-guard`、清理自启注册表与外部快捷方式、可选保留/删除 `%LOCALAPPDATA%\HakimiPet\`，并自动保护源码目录与桌面/下载等共享目录不被整文件夹误删。打包便携版时自动内置。 |
| `README.md` | GitHub 主页说明文档（功能概览、快捷交互、下载安装与构建打包指南）。 |
| `PROJECT_STRUCTURE.md` | 本项目完整结构、模块与文件说明文档。 |
| `.gitignore` | 忽略 `node_modules/`、`src-ui/dist/`、`src-host/bin/`、`src-host/obj/`、`dist-release/`、`*.lnk` 等生成产物。 |

---

## 4. 原生宿主：`src-host/`

项目构建目标为 `net11.0-windows10.0.19041.0`（WPF + WinForms + 单一 NuGet 依赖 `Microsoft.Web.WebView2`）。

### 4.1 工程配置与程序入口

| 文件 | 作用说明 |
| --- | --- |
| `src-host/HakimiPet.Host.csproj` | `.NET 11` 工程配置（`WinExe`、启用 WPF/WinForms/可空检查/隐式命名空间、绑定 `app.ico`、引用 `Microsoft.Web.WebView2`）。 |
| `src-host/nuget.config` | 锁定官方 `nuget.org` 源并清空本地回退源，确保还原依赖干净一致。 |
| `src-host/Program.cs` | 进程总入口：处理 `--agy-guard` 极简无界面 Antigravity 守护模式、解析 `--panel` / `--launched-by-agy` 参数、设置 WebView2 透明背景环境变量、单实例互斥锁与唤醒事件（`HakimiPet_SingleInstance_Mutex` / `HakimiPet_Activate_Event`）、全局异常记录至 `crash.log`。 |
| `src-host/bin/`、`src-host/obj/` | `.NET` 编译输出与中间缓存目录（`bin/Release/.../HakimiPet.exe` 为实际运行主程序）。 |

### 4.2 窗口层：`src-host/Windows/`

| 文件 | 作用说明 |
| --- | --- |
| `src-host/Windows/PetWindow.cs` | 桌宠透明置顶主窗口（`820×460` 逻辑画布 + `WebView2CompositionControl`）：管理 30ms 光标轮询与透明区域鼠标穿透、窗口拖动与贴边停靠、全局热键 `Alt+Space`、系统托盘右键菜单、Antigravity 退出监听与 6 秒防抖挥手自动休眠、全屏免打扰显隐、以及桌宠前端与控制中心的全部 IPC 消息路由与设置同步。 |
| `src-host/Windows/PanelWindow.cs` | 独立控制中心窗口（标准 `WebView2` + 独立 `WebView2-Panel` 数据目录防冲突）：按需懒创建、关闭时隐藏实现零闪烁秒开、随深浅主题切换 Windows 深色标题栏，并负责将监控快照、番茄钟、系统感知、聊天记录与设置推送给控制中心前端。 |

### 4.3 多 AI 引擎监控：`src-host/Monitors/`

| 文件 | 作用说明 |
| --- | --- |
| `src-host/Monitors/MonitorModels.cs` | 所有监控接口（`IAgentMonitor`）、序列化数据结构（`EngineSnapshot`、`QuotaBucketSnapshot`、`PendingTaskItem`、`TokenBreakdownSnapshot`、`MonitorEvent`、`MultiEngineHubSnapshot`）及工具函数（`MonitorHelpers`：6 档钱袋分级、活动优先级与中文标签、工具分类、共享只读读文件/尾行、进程与 PID 存活检测、JSON 安全解析）。 |
| `src-host/Monitors/AgentMonitorHub.cs` | 多引擎遥测调度中心：定时并行轮询 5 个本地引擎监控器并融合本地 HTTP Hook 状态，统一追踪未读已完成任务、识别离散状态跃迁事件（开始/完成/报错/等待确认/额度跌档/额度回满/即将重置/猛吃 Token），计算当前活跃引擎与最低额度，支持强制即时刷新与对话结束后自动刷新额度。 |
| `src-host/Monitors/AgentHookServer.cs` | 内置本地 HTTP Hook 服务（默认 `http://127.0.0.1:27182`）：提供 `/api/v1/pet/state`、`/api/v1/claude/hook`、`/api/v1/pet/status` 等接口，允许 Claude Code 或任意自定义脚本实时推送任务状态、工具名、额度与自定义气泡。 |
| `src-host/Monitors/AntigravityMonitor.cs` | 独立 Antigravity 监控器（零外部插件依赖）：后台调用官方 `agy -p "/usage" --output-format json`（0 Token）拉取实时 5h / 周额度及模型组重置时间；并读取 `~/.gemini/antigravity/brain/*/.system_generated/logs/transcript.jsonl` 获取实时活跃状态、模型名、当前工具、已完成任务与今日 24 小时 Token 分布。 |
| `src-host/Monitors/CodexMonitor.cs` | OpenAI Codex CLI 监控器：只读扫描 `~/.codex` 会话索引与日志，提取 5h/周限额、重置倒计时、计划类型、实时活跃工具与 Token 消耗。 |
| `src-host/Monitors/ClaudeCodeMonitor.cs` | Claude Code 监控器：只读检测 `~/.claude` 下的 CLI 活跃会话（带 PID 存活校验）、IDE 锁文件、最近对话记录与工具活动。 |
| `src-host/Monitors/DshMonitor.cs` | DeepSeek Harness (`dsh` / `dsh-desktop`) 监控器：解析 `~/.dsh` 下的项目会话缓存与写入活跃度，检测工作状态与进程运行情况。 |
| `src-host/Monitors/CopilotMonitor.cs` | GitHub Copilot CLI 监控器：监控 `~/.copilot` 会话 PID 锁、日志刷新活跃度与进程状态。 |

### 4.4 系统服务层：`src-host/Services/`

| 文件 | 作用说明 |
| --- | --- |
| `src-host/Services/AppPaths.cs` | 路径解析器（自动定位项目根目录、便携版 `ui/` 或开发版 `src-ui/dist/`、`assets-optimized/`、`assets-ui/`、`%LOCALAPPDATA%\HakimiPet` 配置与日志目录）及全局设置模型 `PetSettings`（含 JSON 读写持久化）。 |
| `src-host/Services/AgyLifecycleService.cs` | Antigravity 自动启停联动服务：管理用户级注册表自启项 `HakimiPetAgyGuard` 与零 GUI/零 WebView2 的极简后台守卫循环（`--agy-guard`），在 `Antigravity` 启动边沿自动拉起 HakimiPet；关闭开关时立即停止守卫并清理注册表。 |
| `src-host/Services/AutoStartService.cs` | 普通 Windows 开机自启服务：读写当前用户注册表 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\HakimiPet`（无需管理员权限）。 |
| `src-host/Services/AiChatService.cs` | 通用 AI 流式对话客户端：支持 OpenAI 兼容协议（含 DeepSeek 思考链 `reasoning_content`）、Google Gemini 原生 SSE 协议、Ollama 本地模型，负责本地对话历史持久化（`chat-history.json`）、流式输出取消、连通性测试及桌宠同步思考/写作/庆祝动画阶段回调。 |
| `src-host/Services/PomodoroService.cs` | 番茄钟计时引擎：支持专注 / 短休 / 长休循环、暂停/继续/跳过/重置、系统提示音，并将每日专注完成次数与分钟数持久化到 `focus-stats.json`。 |
| `src-host/Services/SystemSenseService.cs` | 系统环境感知引擎：基于 Win32 检测全屏游戏/视频/演示与锁屏自动免打扰隐藏、9 类前台场景分类（桌面 / IDE / 办公 / 设计 / 浏览器 / 聊天 / 影音 / 游戏 / 常规）、键鼠轻度空闲与 AFK 沉眠归来唤醒、以及久坐/喝水健康提醒。 |
| `src-host/Services/ThemedMenuRenderer.cs` | 系统托盘菜单主题渲染器：自定义扁平圆角 WinForms `ContextMenuStrip` 外观，与前端 8 套深浅主题及自定义强调色实时保持一致。 |
| `src-host/Services/UpdateService.cs` | 应用内自动检查更新与升级引擎：支持启动静默检查 GitHub Releases、SemVer 比对、本地已有 2x 图集时优先匹配轻量增量包（`*-update.zip`，约 80 MB）并在缺失图集或大版本改素材时自动回退完整包（`*-win-x64.zip`）、GitHub 原生 `digest`/SHA-256 校验、按包型动态磁盘空间预检、流式下载进度/取消、Zip-Slip 防护，以及两阶段安全热替换与异常自动回滚（保留个人数据与本地图集）。 |
| `src-host/Services/Win32.cs` | Win32 P/Invoke 封装：透明窗口点击穿透（`WS_EX_TRANSPARENT` / `WS_EX_TOOLWINDOW`）、置顶定位、DPI 获取、全局热键注册、Windows 深色标题栏（`DwmSetWindowAttribute`）、全屏通知状态与窗口覆盖检测、系统键鼠空闲时长（`GetLastInputInfo`）。 |

---

## 5. 前端源码：`src-ui/`

基于 React 19 + TypeScript（严格模式 + 零未使用变量）+ Vite 6 构建；生产依赖仅 `react`、`react-dom`、`lunar-javascript` 三项。

### 5.1 构建配置与入口

| 文件 | 作用说明 |
| --- | --- |
| `src-ui/package.json` | 前端包清单与脚本（`dev` / `build` / `preview`）与全部依赖声明。 |
| `src-ui/package-lock.json` | npm 精确依赖锁文件。 |
| `src-ui/tsconfig.json` | TypeScript 严格编译配置（已开启 `strict`、`noUnusedLocals`、`noUnusedParameters`）。 |
| `src-ui/vite.config.ts` | Vite 构建配置（相对路径 `base: './'`、输出至 `src-ui/dist/`）。 |
| `src-ui/index.html` | 单页 HTML 宿主模板，挂载 `#root`。 |
| `src-ui/src/main.tsx` | 前端总入口：根据 URL 参数 `?view=panel` 决定渲染桌宠主界面 `PetApp` 还是懒加载控制中心 `PanelApp`。 |
| `src-ui/src/types.ts` | 全量 TypeScript 类型定义：动作清单、多引擎监控快照、番茄钟、系统感知、聊天记录、偏好设置及 4 组完整 IPC 消息联合类型。 |
| `src-ui/src/types/lunar-javascript.d.ts` | 离线农历库 `lunar-javascript` 的 TypeScript 类型声明文件。 |
| `src-ui/dist/`、`src-ui/node_modules/` | Vite 构建输出目录（宿主运行时加载此目录）与 npm 依赖目录。 |

### 5.2 通信桥、主题与通用工具

| 文件 | 作用说明 |
| --- | --- |
| `src-ui/src/bridge/hostBridge.ts` | WebView2 桥接封装：区分 WebView2 虚拟域名与本地开发路径（`assetUrl` / `uiAssetUrl`），提供类型安全的 `postToHost` / `postPanelMessage` 及消息订阅函数。 |
| `src-ui/src/theme/themes.ts` | 全局主题引擎：定义 8 套深色/浅色主题预设，支持任意自定义 Hex 主色自动派生亮暗色阶、透明度变量并写入根 CSS 变量与 `data-theme-mode`。 |
| `src-ui/src/utils/format.ts` | 数字格式化工具（`formatTokens`：自动转换为 `K` / `M` 紧凑展示）。 |
| `src-ui/src/utils/moodSticker.ts` | 表情贴纸调度器：根据当前 AI 工作状态、额度压力、动作名称、人设与节日日期，从 `assets-ui/stickers/` 的 20 张贴纸中动态匹配头像贴纸。 |

### 5.3 渲染引擎：`src-ui/src/engine/`

| 文件 | 作用说明 |
| --- | --- |
| `src-ui/src/engine/SpriteEngine.ts` | 核心混合 WebGL2 渲染器：加载 `assets-optimized/manifest.json` 并将 100 套雪碧图与 51 套 Live2D 立绘统一编排为 151 组动作；负责纹理 LRU 缓存、帧播放/循环区间控制、水平镜像、不透明像素级命中检测（`isOpaqueAt`）、以及在播放 Live2D 动作时无缝切换至 `PuppetRenderer` 共享同一 WebGL2 画布。 |
| `src-ui/src/engine/PuppetRenderer.ts` | Live2D 风格 2D 网格形变渲染器：在 WebGL2 中构建 9px 加权三角网格，叠加独立眨眼层与尾巴层，实现自然呼吸、耳部/呆毛/发丝弹性物理、入场动作手势以及平滑鼠标视线追踪。 |
| `src-ui/src/engine/puppetCatalog.ts` | 51 套 Live2D 动态立绘目录与元数据定义：配置每个 `rig_*` 动作对应的姿态图、气泡台词、AI 工作态映射、节日/时段归属、时长与物理运动参数，并自动转换为统一的 `ActionDef` 列表。 |

### 5.4 行为导演、人设与日历：`src-ui/src/director/`

| 文件 | 作用说明 |
| --- | --- |
| `src-ui/src/director/PetDirector.ts` | 桌宠大脑与状态机：调度桌面随机活力动作、轻度空闲与深度 AFK 轮换、9 类前台工作场景伴随演绎、点击/连戳/摸头情绪反应、拖拽悬空与重力落体物理、屏幕左右贴边探头、沿任务栏自由巡逻散步、多引擎 AI 状态池平滑轮换、额度钱袋 6 档演绎、番茄钟联动、系统感知事件与节日作息触发。 |
| `src-ui/src/director/actionPools.ts` | 上下文动作池与节奏调度配置：定义桌面玩耍、轻/深空闲、番茄钟专注/休息、9 类前台工作场景与多引擎 AI 工作态的精选动作池、季节/时段/节日融合规则与平滑持续时长参数。 |
| `src-ui/src/director/personas.ts` | 4 套内置性格人设预设（均衡元气猫耳娘、傲娇毒舌猫耳娘、温柔治愈系、码农吐槽搭子）+ 完整自定义人设解析器与 4 套一键灵感模板（支持自定义名称、短名、口癖、语调底板、System Prompt 与专属台词库），统一驱动气泡台词、随机吐槽与 AI 对话。 |
| `src-ui/src/director/chatterEngine.ts` | 场景随机说话与趣味吐槽引擎：实时综合前台进程分类（IDE / 办公 / 设计 / 游戏 / 影音 / 浏览器聊天）、AI 运行与额度状态、未读任务、连续活跃时长与时段识别 13 类桌面场景，内置洗牌防重复场景词库，支持优先抽取用户自定义词库及生成 AI 即兴吐槽提示词。 |
| `src-ui/src/director/calendarEngine.ts` | 全年离线公历/农历节日与日常作息引擎（基于 `lunar-javascript`）：自动识别春节、元宵、清明、端午、七夕、中秋、国庆、重阳、冬至、腊八、万圣节、圣诞节、元旦、24 节气、用户生日以及早午晚餐/深夜作息，触发专属节日动作与问候。 |

### 5.5 桌宠主窗口 UI：`src-ui/src/pet/`

| 文件 | 作用说明 |
| --- | --- |
| `src-ui/src/pet/PetApp.tsx` | 桌宠主窗口根组件：承载 WebGL2 `<canvas>`、指针拖拽与贴边直接拖出逻辑、透明命中上报、对话气泡、贴边探头立绘、以及挂载 `StatusHud` 与 `PetContextMenu`。 |
| `src-ui/src/pet/StatusHud.tsx` | 头顶三件套悬浮胶囊（`[↻ 刷新]` `[● 状态 + 已完成计数]` `[紫色/满额绿色数字环]`）与左侧可展开 Bento 监控看板（多引擎切换、5h/周额度条、24h Token 柱状图、已完成任务管理、快速进入 AI 对话与图鉴）。 |
| `src-ui/src/pet/PetContextMenu.tsx` | 玻璃拟态自定义右键面板：内置情绪贴纸头像、实时多引擎摘要、4 大快捷磁贴、8 色主题色板 + 自由取色器、2×4 快捷开关网格（状态胶囊/重力吸附/全屏免打扰/暂停动画/贴边探头/开机自启/随机吐槽/随 AGY 启停）、一键「💬 吐槽」按钮以及「表演 / 人设（含自定义）/ 缩放」折叠抽屉。 |
| `src-ui/src/pet/pet.css` | 桌宠窗口全部样式（深浅主题 CSS 变量、头顶三件套胶囊、Bento 看板、自定义右键面板、气泡与贴边探头动效）。 |

### 5.6 控制中心窗口 UI：`src-ui/src/panel/`

| 文件 | 作用说明 |
| --- | --- |
| `src-ui/src/panel/PanelApp.tsx` | 控制中心主框架：左侧导航栏、快捷联动按钮及 9 个功能标签页路由与状态管理。 |
| `src-ui/src/panel/ChatTab.tsx` | AI 流式对话页：支持多轮对话、思考过程（Reasoning）折叠展示、流式中断、清空记录、今日调用统计与自动联动桌宠动画。 |
| `src-ui/src/panel/AppearanceTab.tsx` | 外观与行为页：全局 8 套主题与自定义主色拾取器、角色缩放、重力吸附、HUD、全局热键、全屏免打扰、开机自启、「跟随 Antigravity 自动启停」与贴边/归位快捷操作。 |
| `src-ui/src/panel/PersonaTab.tsx` | 性格人设页：4 套内置人格预设 + 可视化自定义人设编辑器（名称/短名/口癖/System Prompt/自定义吐槽词库/一键灵感模板）与即时试说。 |
| `src-ui/src/panel/FocusTab.tsx` | 专注番茄钟与系统感知页：环形番茄钟控制、今日专注统计、全屏免打扰/IDE/游戏/离开沉眠/久坐喝水阈值配置、场景随机说话与趣味吐槽控制卡（实时显示识别场景、频率、吐槽模式、可选 AI 现场吐槽与多场景试播）及事件一键试演。 |
| `src-ui/src/panel/GalleryTab.tsx` | 151 组动作图鉴页：支持按分类与关键词检索（含 100 套 2x 雪碧图与 51 套 Live2D 立绘），点击即可让桌宠现场表演并实时预览。 |
| `src-ui/src/panel/CalendarTab.tsx` | 农历节日与日常作息页：展示今日公农历/节气/即将到来的节日倒计时、自定义生日与早午晚餐/熬夜提醒时段，支持一键试播节日表演。 |
| `src-ui/src/panel/MonitorsTab.tsx` | 多引擎监控 & Hook 调试页：展示本机 5 大 AI 引擎实时状态与详细配额桶、支持引擎锁定/强制刷新/一键复制 Claude Code Hook 配置及发送测试 Hook 事件。 |
| `src-ui/src/panel/AiConfigTab.tsx` | AI 接口配置页：OpenAI 兼容 / Google Gemini / Ollama 协议切换、一键填充模板（OpenAI / DeepSeek / Gemini / Ollama / 自定义）、密钥本机保存、Temperature 与连通性测试。 |
| `src-ui/src/panel/AboutTab.tsx` | 关于与更新页：应用版本展示、自动静默检查更新开关、更新日志折叠、应用内轻量增量/完整包下载进度与 GitHub 发布页入口。 |
| `src-ui/src/panel/panel.css` | 控制中心全部样式（侧边栏、卡片、聊天流、番茄钟圆环、动作图鉴网格、日历卡片、监控进度条与深浅主题适配）。 |

---

## 6. 美术与资源目录

### 6.1 `assets-ui/`（运行时必需，约 6.5 MB）

| 路径 | 作用说明 |
| --- | --- |
| `assets-ui/app.ico` | 应用主图标（用于 `.exe`、窗口图标、系统托盘图标与 `HakimiPet.lnk`）。 |
| `assets-ui/logo.png` | 圆形徽标头像（用于控制中心关于卡片等 UI）。 |
| `assets-ui/edge/` | 4 张屏幕贴边探头立绘（`edge_left.webp`、`edge_left_peek.webp`、`edge_right.webp`、`edge_right_peek.webp`）。 |
| `assets-ui/stickers/` | 20 张角色表情贴纸（`idle` / `happy` / `thinking` / `writing` / `redhot` / `sleeping` / `fest_midautumn` 等），由 `moodSticker.ts` 根据实时状态动态切换头像。 |
| `assets-ui/rig/` | 51 套 Live2D 动态立绘主图层（`*.webp`）、骨骼关键点清单 `rig.json`，以及 4 个分层子目录：`blink/`（眨眼覆盖层）、`tail/`（独立尾巴层）、`cut/`（去尾主躯干层）、`under/`（身体底层补绘）。 |

### 6.2 `assets-optimized/`（运行时必需）

| 路径 | 作用说明 |
| --- | --- |
| `assets-optimized/manifest.json` | 100 套雪碧图的运行时总清单（动作 ID、中文名、分类、帧率、尺寸、锚点、循环区间、AI/钱袋/节日标签与分片文件列表，当前默认指向 `hd/` 2x 超分档位）。 |
| `assets-optimized/hd/` | 100 套动作经 Real-ESRGAN 2x 超分后的高清水晶雪碧图分页文件（373 个 `.webp`，约 1.25 GB，当前运行默认加载）。 |
| `assets-optimized/native/` | 100 套动作的 1x 原画无损雪碧图分页文件（112 个 `.webp`，约 298 MB，供打包原画便携版使用）。 |

### 6.3 `Character/`（仅离线素材构建使用，运行时不读取）

- 存放 100 个原始中文命名的动画 `.webp` 源文件（例如 `gemini-可爱宅舞.webp`），仅在重新运行 `tools/build-assets/` 重新切片或重制图集时需要。

---

## 7. 工具链与打包产物：`tools/` & `dist-release/`

| 路径 | 作用说明 |
| --- | --- |
| `tools/create-shortcut.ps1` | PowerShell 快捷方式生成器：自动查找 `HakimiPet.exe` 并在项目根目录创建 `HakimiPet.lnk`（支持可选 `-AlsoDesktop`、`-AlsoStartMenu` 参数）。 |
| `tools/package-release.mjs` | 便携版与更新包一键打包脚本：默认同时生成 2x 超分完整免安装版（`HakimiPet-v<版本号>-win-x64.zip`）与应用内轻量增量更新包（`HakimiPet-v<版本号>-update.zip`，仅 ~80 MB），支持 `--update-only` / `--full-only` 参数，自动读取 `.csproj` `<Version>` 并输出双包 SHA-256。 |
| `tools/utilities/` | `UninstallHakimiPet.cs`、`HakimiPetLauncher.cs`、`app.manifest` 与 `build-tools.ps1`（使用系统自带 `csc.exe` 重编译单文件卸载器与启动器）。 |
| `tools/build-assets/package.json` | 离线图集构建工具包配置（仅依赖图像处理库 `sharp`）。 |
| `tools/build-assets/action-catalog.mjs` | 100 组原始动画的语义元数据字典（ID、分类、标签、工作态、钱袋档位、节日与作息映射）。 |
| `tools/build-assets/build.mjs` | 将 `Character/` 中 100 个源动画逐帧裁剪、对齐脚底锚点并打包为 `assets-optimized/native/` 雪碧图与 `manifest.json`。 |
| `tools/build-assets/build-compact.mjs` | 独立构建轻量压缩版图集（最大帧高 220px）输出至 `assets-optimized/compact/` 与 `manifest-compact.json`。 |
| `tools/build-assets/upscale-hd.mjs` | 调用 `tools/realesrgan/` 对雪碧图逐帧执行 GPU 2x AI 超分并重组写入 `assets-optimized/hd/`，同时更新 `manifest.json`。 |
| `tools/realesrgan/` | 离线 Real-ESRGAN NCNN Vulkan 命令行工具与动漫超分模型权重（`realesr-animevideov3` / `realesrgan-x4plus-anime`），仅 `upscale-hd.mjs` 离线超分时使用，运行时不占用任何内存。 |
| `dist-release/` | 运行「一键打包便携版.cmd」后的发布输出目录，随时可清空或重新生成。 |

---

## 8. 运行时用户数据目录（位于系统 `LocalAppData`）

路径：`%LOCALAPPDATA%\HakimiPet\`（通常为 `C:\Users\<用户名>\AppData\Local\HakimiPet\`），与项目代码解耦，更新或重新编译代码不会丢失个人配置：

| 文件 / 目录 | 作用说明 |
| --- | --- |
| `settings.json` | 全部个人偏好设置（缩放、主题配色、人设、AI 接口与密钥、开机自启、随 Antigravity 启停、全屏免打扰、番茄钟与健康提醒阈值、上次窗口坐标等）。 |
| `chat-history.json` | 控制中心 AI 对话历史与今日调用/Token 统计。 |
| `focus-stats.json` | 番茄钟每日专注次数与累计专注时长记录。 |
| `WebView2/` | 桌宠主窗口的 Edge WebView2 运行时用户数据缓存。 |
| `WebView2-Panel/` | 控制中心窗口的独立 WebView2 用户数据目录（避免与主窗口混用冲突）。 |
| `startup.log` / `crash.log` | 启动诊断日志与未捕获异常崩溃日志（排查问题时查看）。 |

---

## 9. 常用开发与构建命令

```powershell
# 1. 构建前端（含严格 TypeScript 类型与未使用代码检查）
cd D:\Work\HakimiPet\src-ui
npm run build

# 2. 构建 C# 宿主 Release 版
dotnet build D:\Work\HakimiPet\src-host\HakimiPet.Host.csproj -c Release

# 3. 重建项目内无黑框快捷方式（如需同时放到桌面可加 -AlsoDesktop）
powershell -NoProfile -ExecutionPolicy Bypass -File D:\Work\HakimiPet\tools\create-shortcut.ps1

# 4. 打包统一完整免安装便携版（自动输出 SHA-256）
node D:\Work\HakimiPet\tools\package-release.mjs
```
