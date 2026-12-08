import React from 'react';
import type {
  ChatterMode,
  ChatterSceneId,
  MultiEngineHubSnapshot,
  PanelSettingsDto,
  PomodoroSnapshot,
  SystemSenseEvent,
  SystemSenseSnapshot,
} from '../types';
import { describeLiveScene } from '../director/chatterEngine';

interface FocusTabProps {
  settings: PanelSettingsDto;
  monitor: MultiEngineHubSnapshot | null;
  pomodoro: PomodoroSnapshot;
  systemSense: SystemSenseSnapshot;
  onUpdateSettings: (patch: Partial<PanelSettingsDto>) => void;
  onPomoStart: (phase?: 'focus' | 'break' | 'long_break') => void;
  onPomoPause: () => void;
  onPomoResume: () => void;
  onPomoReset: () => void;
  onPomoSkip: () => void;
  onResetHealthTimers: () => void;
  onTestSystemEvent: (eventType: SystemSenseEvent['type']) => void;
  onTriggerChatter: (mode: ChatterMode, scene?: ChatterSceneId | null) => void;
}

function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function phaseLabel(p: PomodoroSnapshot): string {
  if (!p.running && p.phase === 'idle') return '准备专注';
  if (p.paused) return '已暂停';
  if (p.phase === 'focus') return '专注伴码中';
  if (p.phase === 'long_break') return '长休息放松中';
  if (p.phase === 'break') return '短休息放松中';
  return '准备专注';
}

function categoryLabel(cat: SystemSenseSnapshot['foregroundCategory']): string {
  switch (cat) {
    case 'desktop':
      return 'Windows 桌面（随机玩耍）';
    case 'ide':
      return '编程开发 IDE';
    case 'office':
      return '文档办公 / 阅读';
    case 'design':
      return '设计创作 / 剪辑';
    case 'browser':
      return '浏览器查资料';
    case 'chat':
      return '聊天沟通 / 会议';
    case 'game':
      return '游戏娱乐';
    case 'media':
      return '影音音乐放松';
    default:
      return '常规应用';
  }
}

export const FocusTab: React.FC<FocusTabProps> = ({
  settings,
  monitor,
  pomodoro,
  systemSense,
  onUpdateSettings,
  onPomoStart,
  onPomoPause,
  onPomoResume,
  onPomoReset,
  onPomoSkip,
  onResetHealthTimers,
  onTestSystemEvent,
  onTriggerChatter,
}) => {
  const liveScene = describeLiveScene({
    persona: settings.persona,
    monitor,
    systemSense,
    pomodoro,
    roastMode: settings.chatterRoastMode,
  });
  const aiReady = settings.aiProvider === 'ollama' || Boolean(settings.aiApiKey.trim());
  const progress =
    pomodoro.totalSeconds > 0
      ? Math.max(0, Math.min(1, 1 - pomodoro.remainingSeconds / pomodoro.totalSeconds))
      : 0;
  const radius = 58;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - progress);

  return (
    <div className="panel-tab-scroll">
      <div className="tab-header">
        <div>
          <h2 className="tab-title">番茄钟与系统感知搭子</h2>
          <div className="tab-subtitle">纯本机 Win32 感知（零截图、零键盘记录、零隐私上传）</div>
        </div>
        <span className="stat-chip">
          🍅 今日专注 {pomodoro.todayCompleted} 轮 · {pomodoro.todayFocusMinutes} 分钟
        </span>
      </div>

      {/* Pomodoro Hero */}
      <div className="pomo-hero">
        <div className="pomo-ring-wrap">
          <svg className="pomo-svg" viewBox="0 0 140 140">
            <circle className="pomo-ring-bg" cx="70" cy="70" r={radius} />
            <circle
              className={`pomo-ring-fg phase-${pomodoro.phase}`}
              cx="70"
              cy="70"
              r={radius}
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
            />
          </svg>
          <div className="pomo-clock-overlay">
            <div className="pomo-time">{formatClock(pomodoro.remainingSeconds)}</div>
            <div className="pomo-phase">{phaseLabel(pomodoro)}</div>
          </div>
        </div>

        <div className="pomo-controls-col">
          <div className="pomo-mode-pills">
            <button
              type="button"
              className={`filter-pill${pomodoro.phase === 'focus' || pomodoro.phase === 'idle' ? ' active' : ''}`}
              onClick={() => onPomoStart('focus')}
            >
              🍅 专注 {settings.pomoFocusMinutes}m
            </button>
            <button
              type="button"
              className={`filter-pill${pomodoro.phase === 'break' ? ' active' : ''}`}
              onClick={() => onPomoStart('break')}
            >
              ☕ 短休 {settings.pomoBreakMinutes}m
            </button>
            <button
              type="button"
              className={`filter-pill${pomodoro.phase === 'long_break' ? ' active' : ''}`}
              onClick={() => onPomoStart('long_break')}
            >
              🌿 长休 {settings.pomoLongBreakMinutes}m
            </button>
          </div>

          <div className="pomo-action-btns">
            {!pomodoro.running ? (
              <button type="button" className="btn-primary" onClick={() => onPomoStart()}>
                ▶ 开始{pomodoro.phase === 'break' || pomodoro.phase === 'long_break' ? '休息' : '专注'}
              </button>
            ) : pomodoro.paused ? (
              <button type="button" className="btn-primary" onClick={onPomoResume}>
                ▶ 继续计时
              </button>
            ) : (
              <button type="button" className="btn-ghost" onClick={onPomoPause}>
                ⏸ 暂停
              </button>
            )}
            <button type="button" className="btn-ghost" onClick={onPomoReset}>
              ↺ 重置
            </button>
            {pomodoro.running && (
              <button type="button" className="btn-ghost" onClick={onPomoSkip}>
                ⏭ 跳过本段
              </button>
            )}
          </div>

          <div className="pomo-settings-row">
            <label className="field-inline">
              <span>专注(分)</span>
              <input
                type="number"
                className="text-input num-sm"
                min={1}
                max={120}
                value={settings.pomoFocusMinutes}
                onChange={(e) => onUpdateSettings({ pomoFocusMinutes: Number(e.target.value) || 25 })}
              />
            </label>
            <label className="field-inline">
              <span>短休</span>
              <input
                type="number"
                className="text-input num-sm"
                min={1}
                max={30}
                value={settings.pomoBreakMinutes}
                onChange={(e) => onUpdateSettings({ pomoBreakMinutes: Number(e.target.value) || 5 })}
              />
            </label>
            <label className="field-inline">
              <span>长休</span>
              <input
                type="number"
                className="text-input num-sm"
                min={5}
                max={60}
                value={settings.pomoLongBreakMinutes}
                onChange={(e) => onUpdateSettings({ pomoLongBreakMinutes: Number(e.target.value) || 15 })}
              />
            </label>
            <label className="switch-label">
              <input
                type="checkbox"
                checked={settings.pomoAutoStartBreak}
                onChange={(e) => onUpdateSettings({ pomoAutoStartBreak: e.target.checked })}
              />
              <span>自动进休息</span>
            </label>
          </div>
        </div>
      </div>

      {/* Live System Awareness Status */}
      <div className="panel-card">
        <div className="card-header-row">
          <div className="card-title">实时系统感知与健康守护</div>
          <div className="tab-header-actions">
            <label className="switch-label">
              <input
                type="checkbox"
                checked={settings.systemSenseEnabled}
                onChange={(e) => onUpdateSettings({ systemSenseEnabled: e.target.checked })}
              />
              <span>系统感知总开关</span>
            </label>
            <button type="button" className="btn-ghost btn-sm" onClick={onResetHealthTimers}>
              重置久坐计时
            </button>
          </div>
        </div>

        <div className="sense-stats-grid">
          <div className="sense-stat-box">
            <div className="sense-stat-label">当前前台进程</div>
            <div className="sense-stat-val">{systemSense.foregroundApp || '未采集'}</div>
            <div className="sense-stat-sub">{categoryLabel(systemSense.foregroundCategory)}</div>
          </div>
          <div className="sense-stat-box">
            <div className="sense-stat-label">全屏免打扰状态</div>
            <div className="sense-stat-val">{systemSense.fullscreenDnd ? '免打扰隐身中' : '正常陪伴中'}</div>
            <div className="sense-stat-sub">{systemSense.dndReason || '全屏游戏/视频自动隐身降 0 占用'}</div>
          </div>
          <div className="sense-stat-box">
            <div className="sense-stat-label">连续活跃时长</div>
            <div className="sense-stat-val">{systemSense.activeStreakMinutes} 分钟</div>
            <div className="sense-stat-sub">离开 {settings.afkMinutes} 分钟自动计入休息</div>
          </div>
          <div className="sense-stat-box">
            <div className="sense-stat-label">键鼠空闲状态</div>
            <div className="sense-stat-val">
              {systemSense.isAfk ? '离开小憩中' : `${systemSense.idleSeconds} 秒`}
            </div>
            <div className="sense-stat-sub">归来触发打瞌睡惊醒 / 偷吃零食彩蛋</div>
          </div>
        </div>

        <div className="sense-toggles-grid">
          <label className="switch-label">
            <input
              type="checkbox"
              checked={settings.fullscreenDndEnabled}
              onChange={(e) => onUpdateSettings({ fullscreenDndEnabled: e.target.checked })}
            />
            <span>全屏游戏 / 看剧自动免打扰隐藏（0% 渲染占用）</span>
          </label>
          <label className="switch-label">
            <input
              type="checkbox"
              checked={settings.appSenseEnabled}
              onChange={(e) => onUpdateSettings({ appSenseEnabled: e.target.checked })}
            />
            <span>按前台工作场景自适应伴随动作（桌面 / 编程 / 办公 / 设计 / 影音 / 游戏）</span>
          </label>
          <div className="sense-inline-setting">
            <label className="switch-label">
              <input
                type="checkbox"
                checked={settings.afkDetectEnabled}
                onChange={(e) => onUpdateSettings({ afkDetectEnabled: e.target.checked })}
              />
              <span>键鼠离开进入沉眠，归来触发惊醒彩蛋</span>
            </label>
            <span className="inline-num-wrap">
              阈值
              <input
                type="number"
                className="text-input num-sm"
                min={1}
                max={60}
                value={settings.afkMinutes}
                onChange={(e) => onUpdateSettings({ afkMinutes: Number(e.target.value) || 5 })}
              />
              分钟
            </span>
          </div>
          <div className="sense-inline-setting">
            <label className="switch-label">
              <input
                type="checkbox"
                checked={settings.sedentaryReminderEnabled}
                onChange={(e) => onUpdateSettings({ sedentaryReminderEnabled: e.target.checked })}
              />
              <span>久坐伸懒腰提醒</span>
            </label>
            <span className="inline-num-wrap">
              每
              <input
                type="number"
                className="text-input num-sm"
                min={15}
                max={180}
                value={settings.sedentaryMinutes}
                onChange={(e) => onUpdateSettings({ sedentaryMinutes: Number(e.target.value) || 50 })}
              />
              分钟
            </span>
          </div>
          <div className="sense-inline-setting">
            <label className="switch-label">
              <input
                type="checkbox"
                checked={settings.hydrationReminderEnabled}
                onChange={(e) => onUpdateSettings({ hydrationReminderEnabled: e.target.checked })}
              />
              <span>温和喝水提醒</span>
            </label>
            <span className="inline-num-wrap">
              每
              <input
                type="number"
                className="text-input num-sm"
                min={15}
                max={180}
                value={settings.hydrationMinutes}
                onChange={(e) => onUpdateSettings({ hydrationMinutes: Number(e.target.value) || 45 })}
              />
              分钟
            </span>
          </div>
        </div>

        <div className="hook-tester">
          <span className="tester-label">彩蛋与提醒试播：</span>
          <button
            type="button"
            className="btn-ghost btn-sm"
            onClick={() => onTestSystemEvent('afk_return')}
          >
            😴 离开归来惊醒彩蛋
          </button>
          <button
            type="button"
            className="btn-ghost btn-sm"
            onClick={() => onTestSystemEvent('sedentary_remind')}
          >
            🙆 久坐伸懒腰
          </button>
          <button
            type="button"
            className="btn-ghost btn-sm"
            onClick={() => onTestSystemEvent('hydration_remind')}
          >
            💧 喝水提醒
          </button>
          <button
            type="button"
            className="btn-ghost btn-sm"
            onClick={() => onTestSystemEvent('ide_coding')}
          >
            💻 IDE 伴码互动
          </button>
        </div>
      </div>

      {/* Contextual Random Speech & Roast Engine */}
      <div className="panel-card">
        <div className="card-header-row">
          <div>
            <div className="card-title">💬 场景随机说话与趣味吐槽</div>
            <div className="card-desc">
              结合前台软件、AI 运行状态、额度余粮、连续活跃时长与时段自动随机发言或吐槽（番茄钟专注期保持安静）
            </div>
          </div>
          <div className="tab-header-actions">
            <span className="pill-inline highlight">{liveScene.badge}</span>
            <label className="switch-label">
              <input
                type="checkbox"
                checked={settings.chatterEnabled}
                onChange={(e) => onUpdateSettings({ chatterEnabled: e.target.checked })}
              />
              <span>自动随机说话</span>
            </label>
          </div>
        </div>

        <div className="sense-toggles-grid">
          <div className="sense-inline-setting">
            <label className="switch-label">
              <input
                type="checkbox"
                checked={settings.chatterRoastMode}
                onChange={(e) => onUpdateSettings({ chatterRoastMode: e.target.checked })}
              />
              <span>开启趣味吐槽模式（对写代码、摸鱼、熬夜、烧额度加大调侃权重）</span>
            </label>
            <span className="inline-num-wrap">
              约每
              <input
                type="number"
                className="text-input num-sm"
                min={1}
                max={60}
                value={settings.chatterIntervalMinutes}
                onChange={(e) =>
                  onUpdateSettings({
                    chatterIntervalMinutes: Math.max(1, Math.min(60, Number(e.target.value) || 4)),
                  })
                }
              />
              分钟
            </span>
          </div>

          <label className="switch-label">
            <input
              type="checkbox"
              checked={settings.chatterUseAi}
              onChange={(e) => onUpdateSettings({ chatterUseAi: e.target.checked })}
            />
            <span>
              使用已配置的 AI 模型现场即兴生成场景吐槽
              {!aiReady ? '（未配置 API Key 时自动无缝回退离线词库）' : '（当前模型已就绪）'}
            </span>
          </label>
        </div>

        <div className="hook-tester">
          <span className="tester-label">立刻说一句 / 场景试播：</span>
          <button
            type="button"
            className="btn-primary btn-sm"
            onClick={() => onTriggerChatter('auto')}
          >
            💬 随当前场景说一句
          </button>
          <button
            type="button"
            className="btn-ghost btn-sm"
            onClick={() => onTriggerChatter('roast')}
          >
            🔥 立刻吐槽一下
          </button>
          <button
            type="button"
            className="btn-ghost btn-sm"
            onClick={() => onTriggerChatter('roast', 'ide')}
          >
            💻 写代码吐槽
          </button>
          <button
            type="button"
            className="btn-ghost btn-sm"
            onClick={() => onTriggerChatter('roast', 'browser_chat')}
          >
            🌐 摸鱼抓包吐槽
          </button>
          <button
            type="button"
            className="btn-ghost btn-sm"
            onClick={() => onTriggerChatter('roast', 'late_night')}
          >
            🌙 深夜修仙吐槽
          </button>
        </div>
      </div>

      {/* Editable App Process Lists */}
      <div className="panel-card">
        <div className="card-title">进程分类白名单与免打扰黑名单（逗号分隔，不含 .exe 亦可）</div>
        <div className="settings-form-grid">
          <label className="field-group span-2">
            <span>编程软件列表（IDE 写代码陪伴）</span>
            <input
              type="text"
              className="text-input"
              value={settings.ideApps}
              onChange={(e) => onUpdateSettings({ ideApps: e.target.value })}
            />
          </label>
          <label className="field-group span-2">
            <span>游戏进程列表（识别娱乐窗口）</span>
            <input
              type="text"
              className="text-input"
              value={settings.gameApps}
              onChange={(e) => onUpdateSettings({ gameApps: e.target.value })}
            />
          </label>
          <label className="field-group span-2">
            <span>免打扰黑名单（这些软件在前台时自动隐藏桌宠）</span>
            <input
              type="text"
              className="text-input"
              placeholder="例如 obs64, POWERPNT, Zoom"
              value={settings.dndApps}
              onChange={(e) => onUpdateSettings({ dndApps: e.target.value })}
            />
          </label>
        </div>
      </div>
    </div>
  );
};
