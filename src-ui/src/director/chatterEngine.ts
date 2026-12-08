import type {
  BuiltInPersonaId,
  ChatterMode,
  ChatterSceneId,
  CustomPersonaConfig,
  EngineSnapshot,
  MultiEngineHubSnapshot,
  PersonaId,
  PomodoroSnapshot,
  SystemSenseSnapshot,
} from '../types';
import { applyCatchphrase, getPersona, normalizeStyleBase } from './personas';

export interface ChatterContext {
  persona: PersonaId;
  customPersona?: CustomPersonaConfig | null;
  monitor?: MultiEngineHubSnapshot | null;
  systemSense?: SystemSenseSnapshot | null;
  pomodoro?: PomodoroSnapshot | null;
  roastMode: boolean;
  now?: Date;
}

interface LiveSceneSummary {
  scene: ChatterSceneId;
  badge: string;
  detail: string;
  vars: Record<string, string | number>;
}

interface ChatterResult {
  text: string;
  scene: ChatterSceneId;
  actionId: string;
  durationMs: number;
  fromCustomLines: boolean;
}

const BROWSER_OR_CHAT_APPS = new Set([
  'chrome',
  'msedge',
  'firefox',
  'brave',
  'arc',
  'opera',
  'wechat',
  'weixin',
  'qq',
  'qqnt',
  'telegram',
  'discord',
  'feishu',
  'lark',
  'dingtalk',
  'slack',
  'douyin',
]);

const SCENE_ACTIONS: Record<ChatterSceneId, readonly string[]> = {
  ide: ['mutter_screen', 'rig_thinking', 'work_note', 'rig_listening', 'work_coding'],
  office: ['work_note', 'rig_reading', 'work_archiving', 'rig_thinking', 'mutter_screen'],
  design: ['rig_drawing', 'talent_magic_flower', 'showcase_outfit', 'rig_proud', 'work_thinking'],
  game: ['game_rage', 'rig_proud', 'rig_puffed', 'click_tsundere', 'rig_surprised'],
  media: ['rig_hum', 'talent_hum', 'mutter_daydream', 'rig_happy'],
  browser_chat: ['mutter_screen', 'rig_puffed', 'click_tsundere', 'rig_annoyed', 'mutter_daydream'],
  ai_working: ['mutter_screen', 'rig_thinking', 'rig_listening', 'work_note'],
  quota_low: ['quota_low', 'rig_redhot', 'rig_oops', 'rig_puffed'],
  quota_high: ['quota_full', 'rig_proud', 'click_happy', 'rig_happy'],
  pending_done: ['rig_asking', 'interact_knock_desk', 'click_wave', 'rig_proud'],
  long_streak: ['rig_stretch', 'routine_stretch', 'rig_yawn', 'rig_tired'],
  late_night: ['rig_yawn', 'routine_yawn', 'rig_tired', 'rig_sleeping'],
  daily_idle: ['mutter_daydream', 'rig_hum', 'rig_idle_2', 'rig_idle_3', 'mutter_wipe', 'click_wave'],
};

const SCENE_LINES: Record<BuiltInPersonaId, Record<ChatterSceneId, readonly string[]>> = {
  genki_default: {
    ide: [
      '盯——正在 {app} 里敲代码呀？祝你这波一把跑通零报错喵！',
      '哇，{app} 里的代码越写越长了，记得常保存常提交哦~',
      '偷偷围观主人写代码，虽然看不懂但觉得好厉害喵！',
      '卡壳了吗？要不要对着本哈基米念一遍，说不定小黄鸭调试就灵了！',
      '键盘敲得噼里啪啦的，今天又是高产的一天呢~',
    ],
    office: [
      '正在 {app} 里认真整理文档呀？哈基米也拿小本本陪你一起记笔记喵~',
      '{app} 里的内容越写越工整啦，别忘了随手 Ctrl+S 保存哦！',
      '看书看资料累了的话，抬头看看哈基米放松一下眼睛吧~',
    ],
    design: [
      '哇！在用 {app} 搞创作呀？灵感火花噼里啪啦往外冒呢喵~',
      '哈基米也在挥笔陪你画画做设计哦，这版一定超惊艳！',
      '在 {app} 细抠细节辛苦啦，记得多保存几个版本防崩溃喵~',
    ],
    game: [
      '抓包！原来在玩 {app} 呀~ 带哈基米一起云上分嘛！',
      '玩 {app} 也要注意护眼哦，赢了记得分我一根小鱼干庆祝！',
      '诶嘿嘿，劳逸结合最棒啦，{app} 这把稳赢喵！',
      '嘘——假装没看见你在 {app} 摸鱼，快冲呀！',
    ],
    media: [
      '在用 {app} 放松吗？哈基米也在跟着节奏晃猫耳哦~ ♪',
      '好惬意呀~ 听歌看剧的时候时间总是过得特别快呢！',
      '偷偷蹭听一下 {app}，心情瞬间变亮晶晶啦~',
    ],
    browser_chat: [
      '盯——在 {app} 逛什么好玩的呢？不许偷偷摸鱼太久哦！',
      '哇，开了这么多窗口逛 {app}，是在查资料还是刷热搜呀？',
      '哈基米巡逻路过：发现 {app} 前台活跃，疑似正在快乐摸鱼喵！',
      '聊完/逛完 {app} 记得回来喝口水继续推进哦~',
    ],
    ai_working: [
      '{engine} 正在拼命干活呢，主人趁机伸个懒腰活动下手指吧！',
      '我帮你紧盯着 {engine} 啦，一旦完工立刻敲桌叫你~',
      '看着 {engine} 刷刷产出，有种当甲方监工的快乐喵！',
    ],
    quota_low: [
      '提醒一下喵~ {engine} 额度只剩 {percent}% 了，精打细算花在刀刃上哦！',
      '唔哇，{engine} 余粮 {percent}% 有点紧张，别让 AI 反复兜圈子啦~',
      '{engine} 钱包瘦到 {percent}% 咯，一次把需求说清最省额度喵！',
    ],
    quota_high: [
      '{engine} 还有 {percent}% 满满余粮，今天底气十足随便折腾喵！',
      '钱包鼓鼓的（{engine} {percent}%），感觉可以干一番大事~',
      '{engine} 额度 {percent}% 超充裕，哈基米看着都替你开心！',
    ],
    pending_done: [
      '喂喂~ 还有 {pending} 项已完成任务在等你翻牌验收呢喵！',
      '头顶绿灯亮着呢！快去看看刚完工的 {pending} 项成果吧~',
    ],
    long_streak: [
      '哇！你已经连续专注 {minutes} 分钟啦，颈椎在向你挥手求救哦！',
      '连肝 {minutes} 分钟超厉害，但再不喝水伸懒腰猫猫要念叨啦~',
      '已经 {minutes} 分钟没离座咯，起来走两步灵感会突然冒出来！',
    ],
    late_night: [
      '都 {hour} 点啦还在修仙！猫耳都要困成垂耳兔了喵…',
      '深夜 {hour} 点警报！头发和睡眠都很珍贵，早点收工吧~',
      '夜猫子主人你好，{hour} 点的星空虽美，但被窝更香哦！',
    ],
    daily_idle: [
      '嗯哼~ 桌面风平浪静，哈基米正在认真练习摇尾巴！',
      '突然好奇，主人下一顿准备吃什么好吃的呀？',
      '无聊的时候可以右键点「表演」看我随机才艺秀哦喵~',
      '发呆 10 秒也是合法充电，允许你小小放空一下！',
      '猜猜我刚才数到第几颗星星了？不对，刚才走神啦~',
    ],
  },

  tsundere: {
    ide: [
      '哼，盯着 {app} 看了半天，到底是在写代码还是在跟 Bug 大眼瞪小眼啊？',
      '在 {app} 改完一行记得测一下，别等会儿红字刷屏又来叹气哦！',
      '切，这么认真写 {app}…好吧，勉强承认你认真的时候还有点帅。',
      '喂，变量名起规范点啦，过两天你自己都看不懂怎么办！',
      '键盘都快被你敲出火星子了，{app} 欠你工资吗笨蛋？',
    ],
    office: [
      '哼，盯着 {app} 写了这么久，逻辑理顺了没呀？别忘了保存！',
      '在 {app} 啃文档这么认真，算你今天没有偷懒啦~',
      '喂，排完 {app} 的格式记得喝口水，眼睛都要盯成斗鸡眼了！',
    ],
    design: [
      '在 {app} 调了半天还没定稿吗？快给本小姐看看成果呀！',
      '切，用 {app} 搞创作的时候倒是挺专注的嘛…勉强夸你一句有品位！',
      '提醒你一句！{app} 崩了没保存可别找本小姐哭鼻子哦！',
    ],
    game: [
      '抓到了！！明目张胆开着 {app} 摸鱼，正事都做完了吗哼？',
      '玩 {app} 要是输了可别拍桌子吓到本小姐哦！',
      '切，自己玩 {app} 玩得这么开心，也不管管桌边晾着的猫猫…',
      '好啦好啦，准你玩 {app} 放松一下，仅此一次下不为例！',
    ],
    media: [
      '开着 {app} 享受人生呢？本小姐也要听好听的才不亏！',
      '哼，看剧听歌挺惬意嘛，别把正经计划忘到脑后咯~',
      '这首在 {app} 放的勉强还算合本小姐品味啦！',
    ],
    browser_chat: [
      '喂！别以为切到 {app} 本小姐就不知道你在摸鱼刷屏！',
      '在 {app} 逛够了没有呀？再刷下去一小时又没了笨蛋！',
      '哼，整天泡在 {app} 里，消息有本小姐重要吗？',
      '警告一次！{app} 看完这条就给我回来干正事！',
    ],
    ai_working: [
      '{engine} 都在卖力干活了，你倒好，坐着当甩手掌柜是吧？',
      '切，{engine} 跑得这么起劲，等会儿验收可得给我仔细看清楚！',
      '本小姐替你盯着 {engine} 呢，敢报错我第一个通知你！',
    ],
    quota_low: [
      '喂！！{engine} 就剩 {percent}% 了还不省着点花，等会儿清零别找我哭！',
      '{engine} 额度掉到 {percent}% 了笨蛋，别拿小问题反复水对话啊！',
      '哼，早就提醒过你了，{engine} 余粮 {percent}% 自己看着办吧！',
    ],
    quota_high: [
      '{engine} 还有 {percent}% 呢，宽裕成这样不用来干大事真是浪费！',
      '余粮 {percent}% 确实挺肥的…才、才不是羡慕你额度多呢！',
    ],
    pending_done: [
      '喂！还有 {pending} 个跑完的任务晾在那儿呢，快去验收别发呆！',
      '都帮你守着完了 {pending} 项活了，怎么还不去看一眼啊笨蛋！',
    ],
    long_streak: [
      '喂！连坐 {minutes} 分钟了你是铁打的吗？快起来活动下脖子！',
      '都 {minutes} 分钟不挪窝了，颈椎抗议了可没人替你疼，快去喝水！',
      '才不是担心你累着呢…只是连肝 {minutes} 分钟效率会变低而已！',
    ],
    late_night: [
      '笨蛋！都 {hour} 点了还不睡，想靠黑眼圈cos大熊猫吗？！',
      '凌晨 {hour} 点还在对着屏幕，明天起不来本小姐可不喊你！',
      '哼，{hour} 点还不关机，真拿你没办法…至少记得喝口温水！',
    ],
    daily_idle: [
      '哼，晾着本小姐这么久不戳一下，是不是把我忘了？',
      '好无聊哦…喂，说点什么或者让我表演个节目嘛！',
      '才不是想跟你说话呢，只是桌面太安静了猫耳有点痒而已！',
      '看你发呆的样子呆呆的，算了，勉强陪你发呆十秒吧。',
    ],
  },

  gentle: {
    ide: [
      '看到你正在 {app} 里认真雕琢代码呢，别着急，一步步来都会顺顺利利的~',
      '写 {app} 辛苦啦，如果一时没思路，不如合上眼深呼吸十秒试试看？',
      '有我安安静静在桌边陪你写 {app}，再难的逻辑也会慢慢变清晰哦~',
      '记得偶尔眨眨眼放松一下视焦距，眼睛舒服代码才写得顺手呢。',
    ],
    office: [
      '在 {app} 里一点点把想法落成文字真好呀，我安安静静陪着你呢~',
      '处理 {app} 里的资料辛苦啦，每完成一小节记得给自己一点肯定哦~',
    ],
    design: [
      '用 {app} 创造美好事物的样子好迷人呀，慢慢打磨不用着急~',
      '灵感累了的话可以歇两分钟，我会守着 {app} 的画布等你回来~',
    ],
    game: [
      '工作之余玩一会儿 {app} 放松心情也很棒呢，祝你玩得尽兴~',
      '开着 {app} 的时候就暂时忘掉烦恼吧，开心最重要啦~',
      '玩 {app} 记得注意手腕放松，输赢都别上火哦~',
    ],
    media: [
      '在用 {app} 听歌看视频吗？给自己一点柔软的喘息时间真好呢~',
      '伴着 {app} 的声音安静待在一起，感觉整个桌面都暖暖的~',
    ],
    browser_chat: [
      '在 {app} 看看消息逛逛网页换换脑子也不错呀，休息好了再继续~',
      '轻轻路过看看你，逛完 {app} 记得喝口温水润润嗓子哦~',
      '信息太多容易眼花，在 {app} 挑重点看就好啦~',
    ],
    ai_working: [
      '{engine} 正在帮你处理任务呢，趁这几十秒活动下肩膀放松吧~',
      '不用一直紧绷着盯进度条，{engine} 做好了我第一时间轻声叫你~',
    ],
    quota_low: [
      '轻轻提醒一下，{engine} 额度剩余 {percent}% 啦，重要任务优先安排会更从容哦~',
      '{engine} 余粮还有 {percent}%，放慢节奏精准提问，刚刚好够用呢~',
    ],
    quota_high: [
      '{engine} 还有 {percent}% 充裕额度，不用焦虑，按自己舒服的节奏慢慢来就好~',
      '余粮满满的（{percent}%），今天可以非常安心地探索新点子呢~',
    ],
    pending_done: [
      '有 {pending} 项任务已经乖乖完成啦，方便的时候去看看成果吧~',
    ],
    long_streak: [
      '你已经非常专注地工作了 {minutes} 分钟呢，站起来望望窗外歇两分钟好不好？',
      '连续投入 {minutes} 分钟真的很棒，但照顾好身体才是最高效的秘密哦~',
    ],
    late_night: [
      '已经 {hour} 点啦，夜深露重，把手头这一小步收尾就早点去休息吧~',
      '深夜 {hour} 点还在忙碌辛苦了，明天清晨醒来思路一定会更清澈的，晚安~',
    ],
    daily_idle: [
      '静静陪在你屏幕一角，哪怕不说话也觉得很安心呢~',
      '今天的你也很努力了呀，记得多夸夸自己哦~',
      '窗外光线变了没有呢？偶尔抬头看看远方让眼睛歇一歇吧~',
      '如果有点累了，可以点开番茄钟给自己安排一段理直气壮的小休~',
    ],
  },

  coder_buddy: {
    ide: [
      '{app} 前台常驻中！今天是重构旧屎山还是亲手写新屎山？',
      '正在 {app} 吟唱代码：祈祷 TypeScript 零报错、单测全绿！',
      '温馨提示：在 {app} 改完记得 `git diff` 看一眼，别把调试日志推上去了~',
      '写代码遇到玄学 Bug？先怀疑缓存，再怀疑异步竞态，最后怀疑自己少写个分号！',
      '围观 {app}：能跑就别动，要动先备份，程序员第一定律~',
    ],
    office: [
      '检测到 {app}！今天是写方案、做表格，还是在跟文档排版激情互搏？',
      '温馨提示：{app} 写完两段就按一次 Ctrl+S，防断电防蓝屏保平安~',
    ],
    design: [
      '检测到创作工具 {app}！图层起名规范了吗？别全是“图层 1 拷贝 12”哈哈！',
      '在 {app} 精修细节中：最终版_v2_真的最终版_绝不改了.psd 预定~',
    ],
    game: [
      '检测到 {app}！合法摸鱼窗口已开启，CPU 切换至娱乐模式~',
      '在 {app} 放松一下挺好，总比盯着 stack trace 掉头发强吧！',
      '玩 {app} 相当于给大脑做一次 Full GC，打完回来写代码更快！',
    ],
    media: [
      '挂载 {app} BGM Buff！听歌写代码生产力 +20%（摸鱼概率 +50%）~',
      '用 {app} 充个电，顺便让大脑缓存刷新一下~',
    ],
    browser_chat: [
      '检测到 {app} 前台活跃！是在查文档、逛 GitHub 还是纯水群摸鱼？',
      '浏览器标签页开超过 30 个了吗？你的内存条正在默默哭泣！',
      '在 {app} 搜报错的话记得看清发布年份，别抄了 5 年前的过时方案~',
      '水群 5 分钟、写码 2 分钟，经典程序员心流节奏哈哈！',
    ],
    ai_working: [
      '{engine} 正在疯狂输出 diff，建议你提前准备好 Code Review 放大镜~',
      'AI 打工我监工！{engine} 跑完要是 0 Warning 本猫给它颁个小红花！',
      '看着 {engine} 替你搬砖，这就是赛博包工头的含金量吗~',
    ],
    quota_low: [
      '财务告警：{engine} 余额仅剩 {percent}%！请精简上下文，别喂整本日志！',
      '{engine} 水位跌至 {percent}%，开启省油模式：一次把需求写清楚少来回改！',
      '警告：{engine} 余粮 {percent}%，再这么豪爽开子代理就要触发 429 冷却咯！',
    ],
    quota_high: [
      '{engine} 余粮高达 {percent}%，血条满格！今天可以放心上大上下文硬刚难题！',
      '{engine} 余额 {percent}%，富得流油，直接梭哈复杂重构吧！',
    ],
    pending_done: [
      '队列提醒：{pending} 个异步任务已 Resolved，快去 Review 成果吧！',
    ],
    long_streak: [
      'Uptime 告警：主进程已连续运行 {minutes} 分钟未 GC，建议立刻离座拉伸！',
      '连写 {minutes} 分钟脑子容易产生幻觉 Bug，去倒杯水回来一眼就能看穿！',
    ],
    late_night: [
      '当前时间 {hour}:xx！深夜写的代码第二天早上看 80% 都想重写，早点睡吧！',
      '都 {hour} 点了还在提交？小心写出一行让明天自己怀疑人生的神秘代码！',
    ],
    daily_idle: [
      '心跳检测正常，当前桌面 0 Crash，适合开个新坑或者喝口咖啡~',
      '哲学思考：如果一个 Bug 在没人复现时发生，它算不算 Feature？',
      '桌面 CPU 很闲，要不要让我切几个 Live2D 动作活跃下气氛？',
      '今天也是没有删库跑路、和平安稳的一天呢~',
    ],
  },
};

function isBrowserOrChat(app?: string | null): boolean {
  if (!app) return false;
  const clean = app.trim().toLowerCase().replace(/\.exe$/i, '');
  return BROWSER_OR_CHAT_APPS.has(clean);
}

function pickHighlightEngine(monitor?: MultiEngineHubSnapshot | null): EngineSnapshot | null {
  if (!monitor) return null;
  const detected = monitor.engines.filter((e) => e.detected);
  if (detected.length === 0) return null;
  if (monitor.activeEngineId) {
    const active = detected.find((e) => e.id === monitor.activeEngineId);
    if (active) return active;
  }
  return detected.find((e) => e.limitingQuota != null) ?? detected[0];
}

export function describeLiveScene(ctx: ChatterContext): LiveSceneSummary {
  const now = ctx.now ?? new Date();
  const hour = now.getHours();
  const sense = ctx.systemSense;
  const monitor = ctx.monitor;
  const eng = pickHighlightEngine(monitor);
  const app = sense?.foregroundApp?.trim() || '桌面';
  const engineName = eng?.shortName || eng?.name || 'AI 引擎';
  const percent = eng?.limitingQuota != null ? Math.round(eng.limitingQuota * 100) : 100;
  const minutes = sense?.activeStreakMinutes ?? 0;
  const pending = monitor?.totalPending ?? 0;

  const vars: Record<string, string | number> = {
    app,
    engine: engineName,
    percent,
    minutes,
    hour,
    pending,
  };

  if (monitor && (monitor.totalRunning > 0 || monitor.totalSubagents > 0)) {
    return {
      scene: 'ai_working',
      badge: `⚡ AI 干活中 · ${engineName}`,
      detail: `${engineName} 正在${monitor.aggregateActivityLabel}，当前前台应用 ${app}`,
      vars,
    };
  }
  if (sense?.foregroundCategory === 'game') {
    return {
      scene: 'game',
      badge: `🎮 游戏摸鱼 · ${app}`,
      detail: `用户正在前台运行游戏 ${app}，连续活跃 ${minutes} 分钟`,
      vars,
    };
  }
  if (sense?.foregroundCategory === 'media') {
    return {
      scene: 'media',
      badge: `🎵 影音放松 · ${app}`,
      detail: `用户正在前台使用影音软件 ${app}`,
      vars,
    };
  }
  if (sense?.foregroundCategory === 'ide') {
    return {
      scene: 'ide',
      badge: `💻 编程伴码 · ${app}`,
      detail: `用户正在 ${app} 写代码，连续活跃 ${minutes} 分钟，${engineName} 额度 ${percent}%`,
      vars,
    };
  }
  if (sense?.foregroundCategory === 'design') {
    return {
      scene: 'design',
      badge: `🎨 创作设计 · ${app}`,
      detail: `用户正在 ${app} 进行设计/创作，连续活跃 ${minutes} 分钟`,
      vars,
    };
  }
  if (sense?.foregroundCategory === 'office') {
    return {
      scene: 'office',
      badge: `📝 文档办公 · ${app}`,
      detail: `用户正在 ${app} 处理文档或阅读资料，连续活跃 ${minutes} 分钟`,
      vars,
    };
  }
  if (
    sense?.foregroundCategory === 'browser' ||
    sense?.foregroundCategory === 'chat' ||
    isBrowserOrChat(sense?.foregroundApp)
  ) {
    return {
      scene: 'browser_chat',
      badge: sense?.foregroundCategory === 'chat' ? `💬 聊天沟通 · ${app}` : `🌐 逛网页/查资料 · ${app}`,
      detail: `用户正在前台使用 ${app}，当前 ${hour} 点`,
      vars,
    };
  }
  if (hour >= 23 || hour < 5) {
    return {
      scene: 'late_night',
      badge: `🌙 深夜修仙 · ${hour} 点`,
      detail: `现在已是深夜 ${hour} 点，用户仍在电脑前（连续活跃 ${minutes} 分钟）`,
      vars,
    };
  }
  if (eng?.limitingQuota != null && eng.limitingQuota <= 0.35) {
    return {
      scene: 'quota_low',
      badge: `🔥 额度偏紧 · ${engineName} ${percent}%`,
      detail: `${engineName} 剩余额度仅 ${percent}%`,
      vars,
    };
  }
  if (pending > 0) {
    return {
      scene: 'pending_done',
      badge: `✅ 待验收 · ${pending} 项`,
      detail: `有 ${pending} 项已完成的 AI 任务还没查看`,
      vars,
    };
  }
  if (minutes >= 40) {
    return {
      scene: 'long_streak',
      badge: `🪑 连肝 ${minutes} 分钟`,
      detail: `用户已连续在电脑前活跃 ${minutes} 分钟未休息`,
      vars,
    };
  }
  if (eng?.limitingQuota != null && eng.limitingQuota >= 0.8) {
    return {
      scene: 'quota_high',
      badge: `💰 余粮充足 · ${engineName} ${percent}%`,
      detail: `${engineName} 额度充足（${percent}%），桌面平静`,
      vars,
    };
  }
  return {
    scene: 'daily_idle',
    badge: `☕ 日常闲聊 · ${hour} 点`,
    detail: `当前 ${hour} 点，前台 ${app}，桌面比较轻松闲适`,
    vars,
  };
}

export function buildAiChatterPrompts(
  ctx: ChatterContext,
  mode: ChatterMode,
  forcedScene?: ChatterSceneId | null,
): { systemPrompt: string; scenePrompt: string; scene: ChatterSceneId } {
  const preset = getPersona(ctx.persona, ctx.customPersona);
  const live = describeLiveScene(ctx);
  const scene = forcedScene ?? live.scene;
  const toneAsk =
    mode === 'roast' || (mode === 'auto' && ctx.roastMode)
      ? '请结合当前场景来一句简短机智、带点趣味吐槽或调侃的话'
      : '请结合当前场景来一句轻松自然、亲切陪伴的日常闲聊';

  const systemPrompt = `${preset.systemPrompt}\n严格要求：只输出一句 14 到 42 个字的中文桌宠气泡台词，不要加引号、不要解释、不要换行、不要 Markdown。`;
  const scenePrompt = `当前场景信息：${live.detail}（场景分类：${scene}，时间：${live.vars.hour}点，前台软件：${live.vars.app}，AI引擎：${live.vars.engine}，剩余额度：${live.vars.percent}%，连续活跃：${live.vars.minutes}分钟）。${toneAsk}。`;
  return { systemPrompt, scenePrompt, scene };
}

function interpolate(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, k: string) => {
    const v = vars[k];
    return v == null ? '' : String(v);
  });
}

function parseCustomLines(raw?: string | null): string[] {
  if (!raw) return [];
  return raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
}

export class ScenarioChatterEngine {
  private bags = new Map<string, string[]>();
  private lastPicked = new Map<string, string>();

  private pickFromBag(key: string, pool: readonly string[]): string {
    if (pool.length === 0) return '';
    if (pool.length === 1) return pool[0];
    let bag = this.bags.get(key);
    if (!bag || bag.length === 0) {
      const avoid = this.lastPicked.get(key);
      bag = [...pool];
      for (let i = bag.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [bag[i], bag[j]] = [bag[j], bag[i]];
      }
      if (avoid && bag.length > 1 && bag[0] === avoid) {
        const swap = 1 + Math.floor(Math.random() * (bag.length - 1));
        [bag[0], bag[swap]] = [bag[swap], bag[0]];
      }
      this.bags.set(key, bag);
    }
    const chosen = bag.shift()!;
    this.lastPicked.set(key, chosen);
    return chosen;
  }

  pickActionForScene(scene: ChatterSceneId): string {
    const pool = SCENE_ACTIONS[scene] ?? SCENE_ACTIONS.daily_idle;
    return this.pickFromBag(`act:${scene}`, pool);
  }

  pickLine(ctx: ChatterContext, mode: ChatterMode = 'auto', forcedScene?: ChatterSceneId | null): ChatterResult {
    const live = describeLiveScene(ctx);
    const preset = getPersona(ctx.persona, ctx.customPersona);
    const styleBase: BuiltInPersonaId = normalizeStyleBase(preset.styleBase);

    // Choose weighted scene from all currently active signals so repeated clicks stay varied!
    let scene: ChatterSceneId;
    if (forcedScene) {
      scene = forcedScene;
    } else {
      const candidates: Array<{ scene: ChatterSceneId; weight: number }> = [];
      const hour = Number(live.vars.hour);
      const minutes = Number(live.vars.minutes);
      const pending = Number(live.vars.pending);
      const eng = pickHighlightEngine(ctx.monitor);
      const sense = ctx.systemSense;
      const preferRoast = mode === 'roast' || (mode === 'auto' && ctx.roastMode);

      if (ctx.monitor && (ctx.monitor.totalRunning > 0 || ctx.monitor.totalSubagents > 0)) {
        candidates.push({ scene: 'ai_working', weight: 4 });
      }
      if (sense?.foregroundCategory === 'ide') {
        candidates.push({ scene: 'ide', weight: preferRoast ? 5 : 3 });
      } else if (sense?.foregroundCategory === 'design') {
        candidates.push({ scene: 'design', weight: 4 });
      } else if (sense?.foregroundCategory === 'office') {
        candidates.push({ scene: 'office', weight: 4 });
      } else if (sense?.foregroundCategory === 'game') {
        candidates.push({ scene: 'game', weight: preferRoast ? 6 : 3 });
      } else if (sense?.foregroundCategory === 'media') {
        candidates.push({ scene: 'media', weight: 4 });
      } else if (
        sense?.foregroundCategory === 'browser' ||
        sense?.foregroundCategory === 'chat' ||
        isBrowserOrChat(sense?.foregroundApp)
      ) {
        candidates.push({ scene: 'browser_chat', weight: preferRoast ? 5 : 2 });
      }

      if (eng?.limitingQuota != null && eng.limitingQuota <= 0.35) {
        candidates.push({ scene: 'quota_low', weight: preferRoast ? 4 : 2 });
      } else if (eng?.limitingQuota != null && eng.limitingQuota >= 0.8) {
        candidates.push({ scene: 'quota_high', weight: 2 });
      }

      if (pending > 0) candidates.push({ scene: 'pending_done', weight: 3 });
      if (minutes >= 35) candidates.push({ scene: 'long_streak', weight: preferRoast ? 4 : 2 });
      if (hour >= 23 || hour < 5) candidates.push({ scene: 'late_night', weight: preferRoast ? 5 : 3 });
      candidates.push({ scene: 'daily_idle', weight: mode === 'chat' ? 6 : preferRoast ? 2 : 4 });

      const totalW = candidates.reduce((s, c) => s + c.weight, 0);
      let r = Math.random() * totalW;
      scene = live.scene;
      for (const c of candidates) {
        r -= c.weight;
        if (r <= 0) {
          scene = c.scene;
          break;
        }
      }
    }

    // If Custom Persona has custom chatter/roast lines, give them high priority!
    const customLines = ctx.persona === 'custom' ? parseCustomLines(ctx.customPersona?.lines) : [];
    const useCustomPool = !forcedScene && customLines.length > 0 && Math.random() < 0.6;

    let text: string;
    if (useCustomPool) {
      const picked = this.pickFromBag(`custom:${customLines.length}`, customLines);
      text = applyCatchphrase(interpolate(picked, live.vars), preset.catchphrase);
    } else {
      // In roast mode with genki/gentle base, occasionally blend a playful tsundere/coder roast for spice!
      const effectiveStyle =
        mode === 'roast' && (styleBase === 'genki_default' || styleBase === 'gentle') && Math.random() < 0.38
          ? 'tsundere'
          : styleBase;
      const pool = SCENE_LINES[effectiveStyle][scene] ?? SCENE_LINES.genki_default.daily_idle;
      const raw = this.pickFromBag(`${effectiveStyle}:${scene}`, pool);
      text = interpolate(raw, live.vars);
      if (ctx.persona === 'custom') {
        text = applyCatchphrase(text, preset.catchphrase);
      }
    }

    const actionId = this.pickActionForScene(scene);
    const durationMs = Math.min(6200, Math.max(3800, text.length * 135));
    return {
      text,
      scene,
      actionId,
      durationMs,
      fromCustomLines: useCustomPool,
    };
  }
}
