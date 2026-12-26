import type { CalendarSettings } from './director/calendarEngine';
import type { ThemeId } from './theme/themes';

export type { ThemeId };

interface SheetPage {
  file: string;
  cols: number;
  rows: number;
  startFrame: number;
  count: number;
  width: number;
  height: number;
}

export interface ActionDef {
  id: string;
  name: string;
  sourceFile: string;
  category: string;
  tags: string[];
  fps: number;
  frameCount: number;
  frameWidth: number;
  frameHeight: number;
  pixelRatio?: number;
  pivotX: number;
  pivotY: number;
  loop: boolean;
  loopRange: [number, number] | null;
  canFlip: boolean;
  defaultFacing: 'left' | 'right' | null;
  weight: number;
  workState: string | null;
  quotaTier: number | null;
  festivalKey: string | null;
  season: string | null;
  timeSlot: string | null;
  kind?: 'sprite' | 'live2d';
  rigPose?: string;
  sheets: SheetPage[];
}

export interface ActionManifest {
  version: number;
  defaultTier: string;
  generatedAt: string;
  canonical: {
    cellW: number;
    cellH: number;
    footX: number;
    footY: number;
  };
  tiers: Record<
    string,
    {
      actionCount: number;
      totalDiskMB?: number;
      avgDecodedMB?: number;
      multiPageActions?: number;
      totalActions?: number;
      model?: string;
    }
  >;
  actions: ActionDef[];
}

export type EdgeDock = 'none' | 'left' | 'right';

export type BuiltInPersonaId = 'genki_default' | 'tsundere' | 'gentle' | 'coder_buddy';
export type PersonaId = BuiltInPersonaId | 'custom';

export interface CustomPersonaConfig {
  name: string;
  shortName: string;
  tagline: string;
  systemPrompt: string;
  styleBase: BuiltInPersonaId;
  catchphrase: string;
  lines: string;
}

export interface ChatterSettings {
  enabled: boolean;
  intervalMinutes: number;
  roastMode: boolean;
  useAi: boolean;
}

export type ChatterMode = 'auto' | 'roast' | 'chat';

export type ChatterSceneId =
  | 'ide'
  | 'office'
  | 'design'
  | 'game'
  | 'media'
  | 'browser_chat'
  | 'ai_working'
  | 'quota_low'
  | 'quota_high'
  | 'pending_done'
  | 'long_streak'
  | 'late_night'
  | 'daily_idle';

export type PanelTabId =
  | 'chat'
  | 'appearance'
  | 'persona'
  | 'focus'
  | 'gallery'
  | 'calendar'
  | 'monitors'
  | 'ai'
  | 'about';

export type AiProviderId = 'openai' | 'gemini' | 'ollama';

export type WorkActivity =
  | 'offline'
  | 'idle'
  | 'thinking'
  | 'reading'
  | 'writing'
  | 'running'
  | 'searching'
  | 'archiving'
  | 'delegating'
  | 'eating_token'
  | 'waiting'
  | 'celebrate'
  | 'error';

export interface QuotaBucketSnapshot {
  id: string;
  group: string;
  window: string;
  label: string;
  remaining: number | null;
  resetAtMs: number | null;
  burnPerHour?: number | null;
  etaMs?: number | null;
}

interface PendingTaskItem {
  id: string;
  engineId: string;
  engineName: string;
  title: string;
  completedAtMs: number;
  ok: boolean;
}

interface TokenBreakdownSnapshot {
  input: number;
  cache: number;
  output: number;
  calls: number;
  hourly?: number[] | null;
}

export interface EngineSnapshot {
  id: string;
  name: string;
  shortName: string;
  accentColor: string;
  detected: boolean;
  connected: boolean;
  activity: WorkActivity;
  activityLabel: string;
  runningCount: number;
  subagentCount: number;
  waitingForUser: boolean;
  currentTool?: string | null;
  currentTitle?: string | null;
  model?: string | null;
  plan?: string | null;
  todayTokens: number;
  tokenBreakdown?: TokenBreakdownSnapshot | null;
  lastTurnTokens: number;
  contextUsed?: number | null;
  contextWindow?: number | null;
  primaryQuota?: QuotaBucketSnapshot | null;
  secondaryQuota?: QuotaBucketSnapshot | null;
  limitingQuota?: number | null;
  quotaTier?: number | null;
  buckets: QuotaBucketSnapshot[];
  pendingTasks: PendingTaskItem[];
  lastActivityAtMs: number;
  updatedAtMs: number;
  quotaUpdatedAtMs?: number | null;
  sourceDetail: string;
}

export interface MonitorEvent {
  type:
    | 'turn_start'
    | 'turn_complete'
    | 'turn_error'
    | 'waiting_user'
    | 'quota_drop'
    | 'quota_refilled'
    | 'quota_reset_soon'
    | 'high_token'
    | 'compacting';
  engineId: string;
  engineName: string;
  title?: string | null;
  quotaTier?: number | null;
  remaining?: number | null;
  resetInMs?: number | null;
  tokens?: number | null;
  bubble?: string | null;
  ok: boolean;
}

export interface MultiEngineHubSnapshot {
  updatedAtMs: number;
  activeEngineId: string | null;
  pinnedEngineId: string | null;
  aggregateActivity: WorkActivity;
  aggregateActivityLabel: string;
  totalRunning: number;
  totalSubagents: number;
  totalPending: number;
  lowestQuota: number | null;
  lowestQuotaTier: number | null;
  hookPort: number;
  hookRunning: boolean;
  engines: EngineSnapshot[];
  pendingTasks: PendingTaskItem[];
  events: MonitorEvent[];
}

export interface WindowGeometry {
  winX: number;
  winY: number;
  winWidth: number;
  winHeight: number;
  workLeft: number;
  workTop: number;
  workRight: number;
  workBottom: number;
  dpiScale: number;
}

export interface ChatMessageRecord {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  reasoning?: string | null;
  model?: string | null;
  tokens?: number | null;
  timestampMs: number;
}

export interface ChatStoreData {
  messages: ChatMessageRecord[];
  todayDay: string;
  todayCalls: number;
  todayTokens: number;
}

export interface PomodoroSnapshot {
  phase: 'idle' | 'focus' | 'break' | 'long_break';
  running: boolean;
  paused: boolean;
  remainingSeconds: number;
  totalSeconds: number;
  cycleCount: number;
  todayCompleted: number;
  todayFocusMinutes: number;
}

export type ForegroundCategory =
  | 'desktop'
  | 'ide'
  | 'office'
  | 'design'
  | 'browser'
  | 'chat'
  | 'media'
  | 'game'
  | 'other';

export interface SystemSenseSnapshot {
  enabled: boolean;
  fullscreenDnd: boolean;
  dndReason?: string | null;
  foregroundApp?: string | null;
  foregroundCategory: ForegroundCategory;
  idleSeconds: number;
  isAfk: boolean;
  activeStreakMinutes: number;
  sessionLocked: boolean;
}

export interface SystemSenseEvent {
  type: 'afk_enter' | 'afk_return' | 'sedentary_remind' | 'hydration_remind' | 'ide_coding' | 'game_detected';
  app?: string | null;
  minutes: number;
}

type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'up_to_date'
  | 'available'
  | 'downloading'
  | 'verifying'
  | 'ready'
  | 'applying'
  | 'error';

export interface UpdateStateSnapshot {
  currentVersion: string;
  latestVersion: string | null;
  hasUpdate: boolean;
  canInAppUpdate: boolean;
  status: UpdateStatus;
  releaseName?: string | null;
  releaseNotes?: string | null;
  releaseUrl: string;
  publishedAt?: string | null;
  assetName?: string | null;
  assetSizeBytes: number;
  isIncrementalPackage?: boolean;
  isFilePatch?: boolean;
  expectedSha256?: string | null;
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  speedBytesPerSec: number;
  errorMessage?: string | null;
  lastCheckedAtMs: number;
}

export interface UpdateAvailableInfo {
  hasUpdate: boolean;
  latestVersion: string | null;
}

export interface PanelSettingsDto {
  scale: number;
  animationSpeed: number;
  gravityEnabled: boolean;
  paused: boolean;
  persona: PersonaId;
  customPersonaName: string;
  customPersonaShortName: string;
  customPersonaTagline: string;
  customPersonaPrompt: string;
  customPersonaStyleBase: BuiltInPersonaId;
  customPersonaCatchphrase: string;
  customPersonaLines: string;
  chatterEnabled: boolean;
  chatterIntervalMinutes: number;
  chatterRoastMode: boolean;
  chatterUseAi: boolean;
  themeId: ThemeId;
  customThemeColor: string;
  hudVisible: boolean;
  pinnedEngineId: string | null;
  hookPort: number;
  hotkeyEnabled: boolean;
  calendarEnabled: boolean;
  userBirthday: string;
  breakfastHour: number;
  lunchHour: number;
  dinnerHour: number;
  lateNightHour: number;
  aiProvider: AiProviderId;
  aiBaseUrl: string;
  aiApiKey: string;
  aiModel: string;
  aiCustomSystemPrompt: string;
  aiTemperature: number;
  autoStart: boolean;
  followAntigravity: boolean;
  autoCheckUpdates: boolean;
  systemSenseEnabled: boolean;
  fullscreenDndEnabled: boolean;
  appSenseEnabled: boolean;
  afkDetectEnabled: boolean;
  afkMinutes: number;
  sedentaryReminderEnabled: boolean;
  sedentaryMinutes: number;
  hydrationReminderEnabled: boolean;
  hydrationMinutes: number;
  ideApps: string;
  gameApps: string;
  dndApps: string;
  pomoFocusMinutes: number;
  pomoBreakMinutes: number;
  pomoLongBreakMinutes: number;
  pomoAutoStartBreak: boolean;
}

export type HostToUiMessage =
  | {
      type: 'init';
      geometry: WindowGeometry;
      scale: number;
      animationSpeed?: number;
      gravityEnabled: boolean;
      paused: boolean;
      persona?: PersonaId;
      customPersona?: CustomPersonaConfig;
      chatterSettings?: ChatterSettings;
      themeId?: ThemeId;
      customThemeColor?: string;
      hudVisible?: boolean;
      fullscreenDndEnabled?: boolean;
      autoStart?: boolean;
      followAntigravity?: boolean;
      pinnedEngineId?: string | null;
      hookPort?: number;
      calendarSettings?: CalendarSettings;
      pomodoro?: PomodoroSnapshot;
      systemSense?: SystemSenseSnapshot;
      updateAvailable?: UpdateAvailableInfo;
    }
  | { type: 'geometry'; geometry: WindowGeometry }
  | { type: 'cursor'; x: number; y: number; insideWindow: boolean }
  | { type: 'playAction'; actionId: string; bubble?: string }
  | { type: 'setScale'; scale: number }
  | { type: 'setAnimationSpeed'; speed: number }
  | { type: 'setGravity'; enabled: boolean }
  | { type: 'setPaused'; paused: boolean }
  | { type: 'setEdgeDock'; side: EdgeDock }
  | { type: 'triggerPatrol' }
  | { type: 'resetPosition' }
  | { type: 'monitorUpdate'; snapshot: MultiEngineHubSnapshot }
  | { type: 'setPersona'; persona: PersonaId }
  | { type: 'setCustomPersona'; customPersona: CustomPersonaConfig }
  | { type: 'setChatterSettings'; settings: ChatterSettings }
  | { type: 'triggerChatter'; mode?: ChatterMode; scene?: ChatterSceneId | null }
  | { type: 'aiChatterResult'; requestId: string; text: string | null }
  | { type: 'setTheme'; themeId: ThemeId; customThemeColor: string }
  | { type: 'setPrefs'; fullscreenDndEnabled: boolean; autoStart: boolean; followAntigravity?: boolean }
  | { type: 'setHudVisible'; visible: boolean }
  | { type: 'triggerQuotaCheck'; engineId?: string }
  | { type: 'showBubble'; text: string; durationMs?: number }
  | { type: 'calendarSettings'; settings: CalendarSettings }
  | { type: 'chatSync'; phase: 'thinking' | 'writing' | 'eating_token' | 'celebrate' | 'error' | 'idle'; bubble?: string | null }
  | { type: 'setDndHidden'; hidden: boolean; reason?: string | null }
  | { type: 'systemSenseUpdate'; snapshot: SystemSenseSnapshot; events?: SystemSenseEvent[] }
  | { type: 'pomodoroUpdate'; snapshot: PomodoroSnapshot; eventType?: string | null }
  | { type: 'updateAvailable'; hasUpdate: boolean; latestVersion: string | null }
  | {
      type: 'nativePhysics';
      phase: 'click' | 'dragStart' | 'dragSway' | 'dragDrop' | 'dragCancel' | 'throwStart' | 'throwBounce' | 'throwEnd';
      vx?: number;
      vy?: number;
      dpiScale?: number;
      axis?: 'x' | 'y';
      side?: 'left' | 'right' | 'top' | 'bottom';
      intensity?: number;
      totalBounces?: number;
      strongBounces?: number;
      gravityEnabled?: boolean;
    };

export type UiToHostMessage =
  | { type: 'ready' }
  | { type: 'hitTest'; hit: boolean }
  | { type: 'pointerGrab'; fromEdge: boolean }
  | { type: 'cancelPhysics' }
  | { type: 'moveWindow'; x: number; y: number; silent?: boolean }
  | { type: 'dragActive'; active: boolean }
  | { type: 'dockEdge'; side: EdgeDock }
  | { type: 'statusReport'; actionId: string; actionName: string; edgeDock: EdgeDock; cachedCount: number }
  | { type: 'pinEngine'; engineId: string | null }
  | { type: 'clearPendingTasks'; taskId?: string }
  | { type: 'refreshMonitors' }
  | { type: 'setPersona'; persona: PersonaId }
  | { type: 'setCustomPersona'; customPersona: CustomPersonaConfig }
  | { type: 'setChatterSettings'; settings: ChatterSettings }
  | { type: 'triggerChatter'; mode?: ChatterMode; scene?: ChatterSceneId | null }
  | { type: 'aiChatterResult'; requestId: string; text: string | null }
  | { type: 'setTheme'; themeId: ThemeId; customThemeColor: string }
  | { type: 'setScale'; scale: number }
  | { type: 'setAnimationSpeed'; speed: number }
  | { type: 'setGravity'; enabled: boolean }
  | { type: 'setPaused'; paused: boolean }
  | { type: 'setFullscreenDnd'; enabled: boolean }
  | { type: 'setAutoStart'; enabled: boolean }
  | { type: 'setFollowAntigravity'; enabled: boolean }
  | { type: 'setChatterEnabled'; enabled: boolean }
  | { type: 'requestAiChatter'; requestId: string; systemPrompt: string; scenePrompt: string }
  | { type: 'resetPosition' }
  | { type: 'exitApp' }
  | { type: 'setHudVisible'; visible: boolean }
  | { type: 'copyClaudeHook' }
  | { type: 'openPanel'; tab?: PanelTabId }
  | { type: 'rendererLog'; level: 'info' | 'warn' | 'error'; message: string };

export type HostToPanelMessage =
  | {
      type: 'panelInit';
      tab: PanelTabId;
      settings: PanelSettingsDto;
      monitor: MultiEngineHubSnapshot | null;
      chatStore: ChatStoreData | null;
      pomodoro?: PomodoroSnapshot | null;
      systemSense?: SystemSenseSnapshot | null;
      updateState?: UpdateStateSnapshot | null;
    }
  | { type: 'panelSelectTab'; tab: PanelTabId }
  | { type: 'panelSettings'; settings: PanelSettingsDto }
  | { type: 'monitorUpdate'; snapshot: MultiEngineHubSnapshot }
  | { type: 'pomodoroUpdate'; snapshot: PomodoroSnapshot }
  | { type: 'systemSenseUpdate'; snapshot: SystemSenseSnapshot }
  | { type: 'chatDelta'; id: string; contentDelta: string; reasoningDelta: string }
  | { type: 'chatDone'; message: ChatMessageRecord; store: ChatStoreData }
  | { type: 'chatError'; id: string; error: string }
  | { type: 'chatStore'; store: ChatStoreData }
  | { type: 'aiTestResult'; ok: boolean; message: string; latencyMs: number }
  | { type: 'updateState'; state: UpdateStateSnapshot };

export type PanelToHostMessage =
  | { type: 'panelReady' }
  | { type: 'playAction'; actionId: string; bubble?: string }
  | { type: 'triggerQuotaCheck'; engineId?: string }
  | { type: 'triggerChatter'; mode?: ChatterMode; scene?: ChatterSceneId | null }
  | { type: 'triggerPatrol' }
  | { type: 'setEdgeDock'; side: EdgeDock }
  | { type: 'resetPosition' }
  | { type: 'pinEngine'; engineId: string | null }
  | { type: 'clearPendingTasks'; taskId?: string }
  | { type: 'refreshMonitors' }
  | { type: 'copyClaudeHook' }
  | { type: 'sendTestHook'; engineId: string; activity: WorkActivity; title: string; bubble?: string }
  | { type: 'chatSend'; text: string; systemPrompt: string }
  | { type: 'chatCancel' }
  | { type: 'chatClear' }
  | { type: 'testAiConnection' }
  | { type: 'updateSettings'; patch: Partial<PanelSettingsDto> }
  | { type: 'pomoStart'; phase?: 'focus' | 'break' | 'long_break' }
  | { type: 'pomoPause' }
  | { type: 'pomoResume' }
  | { type: 'pomoReset' }
  | { type: 'pomoSkip' }
  | { type: 'resetHealthTimers' }
  | { type: 'testSystemEvent'; eventType: SystemSenseEvent['type'] }
  | { type: 'checkForUpdates' }
  | { type: 'startUpdate' }
  | { type: 'applyUpdate' }
  | { type: 'cancelUpdate' }
  | { type: 'openReleasePage'; url?: string };
