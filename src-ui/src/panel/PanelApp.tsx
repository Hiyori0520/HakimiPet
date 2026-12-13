import React, { useEffect, useState } from 'react';
import type {
  ChatStoreData,
  MultiEngineHubSnapshot,
  PanelSettingsDto,
  PanelTabId,
  PomodoroSnapshot,
  SystemSenseSnapshot,
  UpdateStateSnapshot,
} from '../types';
import { postPanelMessage, subscribePanelMessages } from '../bridge/hostBridge';
import { applyThemeToDocument } from '../theme/themes';
import { moodStickerUrl, resolveMoodSticker } from '../utils/moodSticker';
import { ChatTab } from './ChatTab';
import { AppearanceTab } from './AppearanceTab';
import { PersonaTab } from './PersonaTab';
import { FocusTab } from './FocusTab';
import { GalleryTab } from './GalleryTab';
import { CalendarTab } from './CalendarTab';
import { MonitorsTab } from './MonitorsTab';
import { AiConfigTab } from './AiConfigTab';
import { AboutTab } from './AboutTab';
import './panel.css';

const DEFAULT_SETTINGS: PanelSettingsDto = {
  scale: 0.82,
  animationSpeed: 1.0,
  gravityEnabled: true,
  paused: false,
  persona: 'genki_default',
  customPersonaName: '自定义人设',
  customPersonaShortName: '自定义',
  customPersonaTagline: '按你的设定自由发挥语气与台词',
  customPersonaPrompt:
    '你是哈基米，一只住在桌面的紫发星光猫耳娘。请用简短生动、带一点小机灵和趣味吐槽的语气陪伴主人工作和摸鱼。',
  customPersonaStyleBase: 'genki_default',
  customPersonaCatchphrase: '',
  customPersonaLines: '',
  chatterEnabled: true,
  chatterIntervalMinutes: 4,
  chatterRoastMode: true,
  chatterUseAi: false,
  themeId: 'starlight_purple',
  customThemeColor: '',
  hudVisible: true,
  pinnedEngineId: null,
  hookPort: 27182,
  hotkeyEnabled: true,
  calendarEnabled: true,
  userBirthday: '',
  breakfastHour: 8,
  lunchHour: 12,
  dinnerHour: 18,
  lateNightHour: 23,
  aiProvider: 'openai',
  aiBaseUrl: 'https://api.openai.com/v1',
  aiApiKey: '',
  aiModel: 'gpt-4o-mini',
  aiCustomSystemPrompt: '',
  aiTemperature: 0.75,
  autoStart: false,
  followAntigravity: false,
  autoCheckUpdates: true,
  systemSenseEnabled: true,
  fullscreenDndEnabled: true,
  appSenseEnabled: true,
  afkDetectEnabled: true,
  afkMinutes: 5,
  sedentaryReminderEnabled: true,
  sedentaryMinutes: 50,
  hydrationReminderEnabled: true,
  hydrationMinutes: 45,
  ideApps: 'Code,Cursor,Antigravity,devenv,idea64,rider64,WindowsTerminal',
  gameApps: 'GenshinImpact,StarRail,VALORANT,cs2,dota2',
  dndApps: '',
  pomoFocusMinutes: 25,
  pomoBreakMinutes: 5,
  pomoLongBreakMinutes: 15,
  pomoAutoStartBreak: false,
};

const DEFAULT_POMODORO: PomodoroSnapshot = {
  phase: 'idle',
  running: false,
  paused: false,
  remainingSeconds: 25 * 60,
  totalSeconds: 25 * 60,
  cycleCount: 0,
  todayCompleted: 0,
  todayFocusMinutes: 0,
};

const DEFAULT_SENSE: SystemSenseSnapshot = {
  enabled: true,
  fullscreenDnd: false,
  dndReason: null,
  foregroundApp: null,
  foregroundCategory: 'desktop',
  idleSeconds: 0,
  isAfk: false,
  activeStreakMinutes: 0,
  sessionLocked: false,
};

const DEFAULT_CHAT_STORE: ChatStoreData = {
  messages: [],
  todayDay: '',
  todayCalls: 0,
  todayTokens: 0,
};

const NAV_ITEMS: Array<{ id: PanelTabId; icon: string; label: string }> = [
  { id: 'chat', icon: '💬', label: 'AI 对话' },
  { id: 'appearance', icon: '🎨', label: '外观与行为' },
  { id: 'persona', icon: '🎭', label: '性格人设' },
  { id: 'focus', icon: '🍅', label: '专注与感知' },
  { id: 'gallery', icon: '🎬', label: '151 动作图鉴' },
  { id: 'calendar', icon: '🏮', label: '节日与作息' },
  { id: 'monitors', icon: '⚡', label: '多引擎 & Hook' },
  { id: 'ai', icon: '🤖', label: 'AI 接口' },
  { id: 'about', icon: 'ℹ', label: '关于与更新' },
];

const VALID_TABS = new Set<PanelTabId>(NAV_ITEMS.map((item) => item.id));

function normalizePanelTab(raw?: string): PanelTabId {
  if (!raw) return 'chat';
  if (raw === 'settings') return 'appearance';
  return VALID_TABS.has(raw as PanelTabId) ? (raw as PanelTabId) : 'chat';
}

export const PanelApp: React.FC = () => {
  const [tab, setTab] = useState<PanelTabId>('chat');
  const [settings, setSettings] = useState<PanelSettingsDto>(DEFAULT_SETTINGS);
  const [monitor, setMonitor] = useState<MultiEngineHubSnapshot | null>(null);
  const [chatStore, setChatStore] = useState<ChatStoreData>(DEFAULT_CHAT_STORE);
  const [pomodoro, setPomodoro] = useState<PomodoroSnapshot>(DEFAULT_POMODORO);
  const [systemSense, setSystemSense] = useState<SystemSenseSnapshot>(DEFAULT_SENSE);
  const [updateState, setUpdateState] = useState<UpdateStateSnapshot | null>(null);

  const [streaming, setStreaming] = useState(false);
  const [streamContent, setStreamContent] = useState('');
  const [streamReasoning, setStreamReasoning] = useState('');
  const [chatError, setChatError] = useState<string | null>(null);

  const [aiTestStatus, setAiTestStatus] = useState<{
    testing: boolean;
    ok?: boolean;
    message?: string;
    latencyMs?: number;
  }>({ testing: false });

  useEffect(() => {
    applyThemeToDocument(settings.themeId, settings.customThemeColor);
  }, [settings.themeId, settings.customThemeColor]);

  useEffect(() => {
    const unsub = subscribePanelMessages((msg) => {
      switch (msg.type) {
        case 'panelInit':
          setTab(normalizePanelTab(msg.tab));
          setSettings((prev) => ({ ...DEFAULT_SETTINGS, ...prev, ...msg.settings }));
          if (msg.monitor) setMonitor(msg.monitor);
          if (msg.chatStore) setChatStore(msg.chatStore);
          if (msg.pomodoro) setPomodoro(msg.pomodoro);
          if (msg.systemSense) setSystemSense(msg.systemSense);
          if (msg.updateState) setUpdateState(msg.updateState);
          break;
        case 'panelSelectTab':
          setTab(normalizePanelTab(msg.tab));
          break;
        case 'panelSettings':
          setSettings((prev) => ({ ...prev, ...msg.settings }));
          break;
        case 'monitorUpdate':
          setMonitor(msg.snapshot);
          break;
        case 'pomodoroUpdate':
          setPomodoro(msg.snapshot);
          break;
        case 'systemSenseUpdate':
          setSystemSense(msg.snapshot);
          break;
        case 'chatDelta':
          setStreaming(true);
          if (msg.contentDelta) setStreamContent((prev) => prev + msg.contentDelta);
          if (msg.reasoningDelta) setStreamReasoning((prev) => prev + msg.reasoningDelta);
          break;
        case 'chatDone':
          setStreaming(false);
          setStreamContent('');
          setStreamReasoning('');
          setChatError(null);
          setChatStore(msg.store);
          break;
        case 'chatError':
          setStreaming(false);
          setStreamContent('');
          setStreamReasoning('');
          setChatError(msg.error);
          break;
        case 'chatStore':
          setChatStore(msg.store);
          break;
        case 'aiTestResult':
          setAiTestStatus({
            testing: false,
            ok: msg.ok,
            message: msg.message,
            latencyMs: msg.latencyMs,
          });
          break;
        case 'updateState':
          setUpdateState(msg.state);
          break;
      }
    });

    postPanelMessage({ type: 'panelReady' });
    return unsub;
  }, []);

  const handleUpdateSettings = (patch: Partial<PanelSettingsDto>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
    postPanelMessage({ type: 'updateSettings', patch });
  };

  const handleSendChat = (text: string, systemPrompt: string) => {
    setChatError(null);
    setStreaming(true);
    setStreamContent('');
    setStreamReasoning('');
    // Optimistically show user's message immediately
    setChatStore((prev) => ({
      ...prev,
      messages: [
        ...prev.messages,
        {
          id: `local-${Date.now()}`,
          role: 'user',
          content: text,
          timestampMs: Date.now(),
        },
      ],
    }));
    postPanelMessage({ type: 'chatSend', text, systemPrompt });
  };

  const detectedCount = (monitor?.engines ?? []).filter((e) => e.detected).length;

  return (
    <div className="panel-shell">
      <aside className="panel-sidebar">
        <div className="sidebar-brand">
          <img
            className="brand-logo"
            src={moodStickerUrl(
              resolveMoodSticker({
                monitor,
                persona: settings.persona,
                customStyleBase: settings.customPersonaStyleBase,
                paused: settings.paused,
              }),
            )}
            alt="HakimiPet"
          />
          <div>
            <div className="brand-name">HakimiPet</div>
            <div className="brand-sub">哈基米控制中心</div>
          </div>
        </div>

        <nav className="sidebar-nav">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`nav-item${tab === item.id ? ' active' : ''}`}
              onClick={() => setTab(item.id)}
            >
              <span className="nav-icon">{item.icon}</span>
              <span className="nav-label">{item.label}</span>
              {item.id === 'monitors' && detectedCount > 0 && (
                <span className="nav-badge">{detectedCount}</span>
              )}
              {item.id === 'focus' && pomodoro.running && (
                <span className="nav-badge">{Math.ceil(pomodoro.remainingSeconds / 60)}m</span>
              )}
              {item.id === 'about' && updateState?.hasUpdate && (
                <span
                  className="nav-badge nav-badge-update"
                  title={`发现新版本 v${updateState.latestVersion ?? ''}`}
                >
                  NEW
                </span>
              )}
            </button>
          ))}
        </nav>

        <div className="sidebar-quick">
          <div className="sidebar-quick-title">快捷联动桌宠</div>
          <button
            type="button"
            className="sidebar-quick-btn"
            onClick={() => postPanelMessage({ type: 'triggerChatter', mode: 'roast' })}
          >
            💬 随机吐槽一句
          </button>
          <button
            type="button"
            className="sidebar-quick-btn"
            onClick={() => postPanelMessage({ type: 'triggerQuotaCheck' })}
          >
            💰 查看钱袋动画
          </button>
          <button
            type="button"
            className="sidebar-quick-btn"
            onClick={() => postPanelMessage({ type: 'triggerPatrol' })}
          >
            🐾 出去逛一圈
          </button>
          <button
            type="button"
            className="sidebar-quick-btn"
            onClick={() => postPanelMessage({ type: 'resetPosition' })}
          >
            📍 回到右下角
          </button>
        </div>
      </aside>

      <main className="panel-main">
        {tab === 'chat' && (
          <ChatTab
            settings={settings}
            monitor={monitor}
            store={chatStore}
            streaming={streaming}
            streamContent={streamContent}
            streamReasoning={streamReasoning}
            errorMsg={chatError}
            onSend={handleSendChat}
            onCancel={() => postPanelMessage({ type: 'chatCancel' })}
            onClear={() => postPanelMessage({ type: 'chatClear' })}
            onOpenAiConfig={() => setTab('ai')}
          />
        )}

        {tab === 'appearance' && (
          <AppearanceTab
            settings={settings}
            onUpdateSettings={handleUpdateSettings}
            onSetEdgeDock={(side) => postPanelMessage({ type: 'setEdgeDock', side })}
            onResetPosition={() => postPanelMessage({ type: 'resetPosition' })}
          />
        )}

        {tab === 'persona' && (
          <PersonaTab
            settings={settings}
            onUpdateSettings={handleUpdateSettings}
            onTriggerChatter={(mode) => postPanelMessage({ type: 'triggerChatter', mode })}
          />
        )}

        {tab === 'focus' && (
          <FocusTab
            settings={settings}
            monitor={monitor}
            pomodoro={pomodoro}
            systemSense={systemSense}
            onUpdateSettings={handleUpdateSettings}
            onPomoStart={(phase) => postPanelMessage({ type: 'pomoStart', phase })}
            onPomoPause={() => postPanelMessage({ type: 'pomoPause' })}
            onPomoResume={() => postPanelMessage({ type: 'pomoResume' })}
            onPomoReset={() => postPanelMessage({ type: 'pomoReset' })}
            onPomoSkip={() => postPanelMessage({ type: 'pomoSkip' })}
            onResetHealthTimers={() => postPanelMessage({ type: 'resetHealthTimers' })}
            onTestSystemEvent={(eventType) => postPanelMessage({ type: 'testSystemEvent', eventType })}
            onTriggerChatter={(mode, scene) => postPanelMessage({ type: 'triggerChatter', mode, scene })}
          />
        )}

        {tab === 'gallery' && (
          <GalleryTab
            animationSpeed={settings.animationSpeed}
            onPlayOnPet={(actionId, bubble) => postPanelMessage({ type: 'playAction', actionId, bubble })}
          />
        )}

        {tab === 'calendar' && (
          <CalendarTab
            settings={settings}
            onUpdateSettings={handleUpdateSettings}
            onPlayOnPet={(actionId, bubble) => postPanelMessage({ type: 'playAction', actionId, bubble })}
          />
        )}

        {tab === 'monitors' && (
          <MonitorsTab
            monitor={monitor}
            onPinEngine={(engineId) => postPanelMessage({ type: 'pinEngine', engineId })}
            onClearPending={(taskId) => postPanelMessage({ type: 'clearPendingTasks', taskId })}
            onRefresh={() => postPanelMessage({ type: 'refreshMonitors' })}
            onTriggerQuotaCheck={(engineId) => postPanelMessage({ type: 'triggerQuotaCheck', engineId })}
            onCopyClaudeHook={() => postPanelMessage({ type: 'copyClaudeHook' })}
            onSendTestHook={(engineId, activity, title, bubble) =>
              postPanelMessage({ type: 'sendTestHook', engineId, activity, title, bubble })
            }
          />
        )}

        {tab === 'ai' && (
          <AiConfigTab
            settings={settings}
            aiTestStatus={aiTestStatus}
            onUpdateSettings={handleUpdateSettings}
            onTestAiConnection={() => {
              setAiTestStatus({ testing: true });
              postPanelMessage({ type: 'testAiConnection' });
            }}
          />
        )}

        {tab === 'about' && (
          <AboutTab
            settings={settings}
            updateState={updateState}
            onUpdateSettings={handleUpdateSettings}
            onCheckForUpdates={() => postPanelMessage({ type: 'checkForUpdates' })}
            onStartUpdate={() => postPanelMessage({ type: 'startUpdate' })}
            onApplyUpdate={() => postPanelMessage({ type: 'applyUpdate' })}
            onCancelUpdate={() => postPanelMessage({ type: 'cancelUpdate' })}
            onOpenReleasePage={(url) => postPanelMessage({ type: 'openReleasePage', url })}
          />
        )}
      </main>
    </div>
  );
};
