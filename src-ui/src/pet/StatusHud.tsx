import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  CustomPersonaConfig,
  EdgeDock,
  EngineSnapshot,
  MultiEngineHubSnapshot,
  PanelTabId,
  PersonaId,
  PomodoroSnapshot,
  QuotaBucketSnapshot,
  ThemeId,
  WindowGeometry,
  WorkActivity,
} from '../types';
import { getAllPersonas } from '../director/personas';
import { getThemePreset, THEME_PRESETS } from '../theme/themes';
import { formatTokens } from '../utils/format';

interface StatusHudProps {
  snapshot: MultiEngineHubSnapshot | null;
  pomodoro?: PomodoroSnapshot | null;
  geometry: WindowGeometry | null;
  scale: number;
  edgeDock: EdgeDock;
  visible: boolean;
  persona: PersonaId;
  customPersona: CustomPersonaConfig;
  themeId: ThemeId;
  customThemeColor: string;
  closeCardSignal?: number;
  onCardOpen?: () => void;
  onPinEngine: (engineId: string | null) => void;
  onClearPending: (taskId?: string) => void;
  onRefresh: () => void;
  onTriggerQuotaAction: (engineId?: string) => void;
  onChangePersona: (persona: PersonaId) => void;
  onChangeTheme: (themeId: ThemeId, customColor: string) => void;
  onCopyClaudeHook: () => void;
  onHideHud: () => void;
  onOpenPanel: (tab: PanelTabId) => void;
}

type CardMode = 'closed' | 'compact' | 'expanded';
type MainTab = 'status' | 'engines' | 'quick';
type DetailSubTab = 'quota' | 'tokens' | 'done';

const WORKING_SET = new Set<WorkActivity>([
  'thinking',
  'reading',
  'writing',
  'running',
  'searching',
  'archiving',
  'delegating',
  'eating_token',
  'waiting',
]);

function shortActivityLabel(activity: WorkActivity): string {
  switch (activity) {
    case 'thinking':
      return '思考中';
    case 'writing':
      return '写代码';
    case 'running':
      return '进行中';
    case 'reading':
      return '阅读中';
    case 'searching':
      return '检索中';
    case 'archiving':
      return '归档中';
    case 'delegating':
      return '协同中';
    case 'eating_token':
      return '吃Token';
    case 'waiting':
      return '待确认';
    case 'celebrate':
      return '已完成';
    case 'error':
      return '有异常';
    case 'idle':
      return '空闲';
    default:
      return '未运行';
  }
}

function formatCountdownCompact(targetMs: number | null | undefined, nowMs: number): string {
  if (!targetMs) return '';
  const diff = targetMs - nowMs;
  if (diff <= 0) return '即将重置';
  const totalMin = Math.max(1, Math.round(diff / 60_000));
  if (totalMin < 60) return `${totalMin}分`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h < 24) return m > 0 ? `${h}时${m}分` : `${h}时`;
  const d = Math.floor(h / 24);
  const rh = h % 24;
  return rh > 0 ? `${d}天${rh}时` : `${d}天`;
}

function formatDurationHero(ms: number | null | undefined): string {
  if (!ms || ms <= 0) return '平稳';
  const totalMin = Math.max(1, Math.round(ms / 60_000));
  if (totalMin < 60) return `${totalMin}分钟`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h < 48) return m > 0 ? `${h}时${m}分` : `${h}小时`;
  return `${Math.round(h / 24)}天`;
}

function formatClockStamp(epochMs: number): string {
  const d = new Date(epochMs);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}/${dd} ${hh}:${mi}`;
}

function formatMonthDay(epochMs: number | null | undefined): string {
  if (!epochMs) return '周剩余';
  const d = new Date(epochMs);
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
}

function formatAgo(tsMs: number, nowMs: number): string {
  const sec = Math.max(0, Math.floor((nowMs - tsMs) / 1000));
  if (sec < 60) return '刚刚';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}分钟前`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}小时前`;
  return `${Math.floor(h / 24)}天前`;
}

function quotaTone(rem: number | null | undefined): 'high' | 'mid' | 'low' | 'crit' {
  if (rem == null) return 'high';
  if (rem >= 0.6) return 'high';
  if (rem >= 0.35) return 'mid';
  if (rem >= 0.15) return 'low';
  return 'crit';
}

function formatClockHms(epochMs: number | null | undefined): string {
  if (!epochMs) return '';
  const d = new Date(epochMs);
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mi}:${ss}`;
}

function isQuotaFull(rem: number | null | undefined): boolean {
  return rem != null && rem >= 0.995;
}

function activityDotClass(activity: WorkActivity): string {
  switch (activity) {
    case 'waiting':
      return 'dot-waiting';
    case 'error':
      return 'dot-error';
    case 'writing':
    case 'running':
    case 'eating_token':
      return 'dot-busy';
    case 'thinking':
    case 'reading':
    case 'searching':
    case 'archiving':
    case 'delegating':
      return 'dot-thinking';
    case 'celebrate':
      return 'dot-celebrate';
    case 'idle':
      return 'dot-idle';
    default:
      return 'dot-offline';
  }
}

const STAGE_WIDTH_CSS = 820;
const STAGE_HEIGHT_CSS = 460;
const FOOT_MARGIN_BOTTOM_CSS = 14;
const DESKTOP_VISIBLE_HEIGHT_1X = 301; // measured opaque height of idle_breathe at scale=1 (300.5px)
const EDGE_PEEK_MAX_ASPECT = 0.567; // widest hover peek sprite (363 / 640)

interface EdgeLayoutMetrics {
  imgHeight: number;
  imgTop: number;
  peekWidth: number;
  hudUnscaledTop: number;
  hudVisualTop: number;
}

export function computeHeadHudTop(scale: number): number {
  return Math.max(8, Math.min(225, Math.round(446 - 312 * scale - 46)));
}

export function computeEdgeMetrics(scale: number): EdgeLayoutMetrics {
  const s = Math.max(0.4, Math.min(1.4, scale));
  const maxHeight = STAGE_HEIGHT_CSS - FOOT_MARGIN_BOTTOM_CSS - 10;
  const imgHeight = Math.min(maxHeight, Math.round(DESKTOP_VISIBLE_HEIGHT_1X * s));
  const imgTop = STAGE_HEIGHT_CSS - FOOT_MARGIN_BOTTOM_CSS - imgHeight;
  const peekWidth = Math.round(imgHeight * EDGE_PEEK_MAX_ASPECT);
  // .hud-head-anchor is 42px tall unscaled; scale(0.88) anchored at bottom yields ~37px visual height (+5px top offset)
  const hudUnscaledTop = Math.max(8, imgTop - 52);
  const hudVisualTop = hudUnscaledTop + 5;
  return { imgHeight, imgTop, peekWidth, hudUnscaledTop, hudVisualTop };
}

export const StatusHud: React.FC<StatusHudProps> = ({
  snapshot,
  pomodoro,
  geometry,
  scale,
  edgeDock,
  visible,
  persona,
  customPersona,
  themeId,
  customThemeColor,
  closeCardSignal,
  onCardOpen,
  onPinEngine,
  onClearPending,
  onRefresh,
  onTriggerQuotaAction,
  onChangePersona,
  onChangeTheme,
  onCopyClaudeHook,
  onHideHud,
  onOpenPanel,
}) => {
  const [cardMode, setCardMode] = useState<CardMode>('closed');
  const [mainTab, setMainTab] = useState<MainTab>('status');
  const [subTab, setSubTab] = useState<DetailSubTab>('quota');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [refreshing, setRefreshing] = useState(false);
  const refreshTimerRef = useRef<number | null>(null);
  const refreshBaselineRef = useRef<number>(0);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => {
      window.clearInterval(id);
      if (refreshTimerRef.current !== null) window.clearTimeout(refreshTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (closeCardSignal) {
      setCardMode('closed');
    }
  }, [closeCardSignal]);

  useEffect(() => {
    setCardMode('closed');
  }, [edgeDock]);

  const setCardModeSafe = (next: CardMode | ((prev: CardMode) => CardMode)) => {
    setCardMode((prev) => {
      const resolved = typeof next === 'function' ? next(prev) : next;
      if (prev === 'closed' && resolved !== 'closed') {
        onCardOpen?.();
      }
      return resolved;
    });
  };

  const detectedEngines = useMemo(
    () => (snapshot?.engines ?? []).filter((e) => e.detected),
    [snapshot],
  );

  const activeEngine: EngineSnapshot | null = useMemo(() => {
    if (!snapshot || detectedEngines.length === 0) return null;
    if (snapshot.activeEngineId) {
      const found = detectedEngines.find((e) => e.id === snapshot.activeEngineId);
      if (found) return found;
    }
    return detectedEngines[0] ?? null;
  }, [snapshot, detectedEngines]);

  const activeQuotaStamp = activeEngine?.quotaUpdatedAtMs ?? 0;

  useEffect(() => {
    if (!refreshing) return;
    if (activeQuotaStamp > refreshBaselineRef.current) {
      setRefreshing(false);
      if (refreshTimerRef.current !== null) {
        window.clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
    }
  }, [refreshing, activeQuotaStamp]);

  const triggerLiveRefresh = () => {
    refreshBaselineRef.current = activeQuotaStamp;
    setRefreshing(true);
    if (refreshTimerRef.current !== null) window.clearTimeout(refreshTimerRef.current);
    refreshTimerRef.current = window.setTimeout(() => {
      setRefreshing(false);
      refreshTimerRef.current = null;
    }, 4000);
    onRefresh();
  };

  if (!visible) return null;

  const stopProp = (e: React.SyntheticEvent) => {
    e.stopPropagation();
  };

  const groupedBuckets = (buckets: QuotaBucketSnapshot[]) => {
    const map = new Map<string, QuotaBucketSnapshot[]>();
    for (const b of buckets) {
      const key = b.group || '配额';
      const arr = map.get(key) ?? [];
      arr.push(b);
      map.set(key, arr);
    }
    return [...map.entries()];
  };

  const hudTop = computeHeadHudTop(scale);
  const edgeMetrics = computeEdgeMetrics(scale);
  const aggregateAct = snapshot?.aggregateActivity ?? 'idle';
  const liveAct: WorkActivity =
    activeEngine && WORKING_SET.has(activeEngine.activity) ? activeEngine.activity : aggregateAct;
  const statusText =
    pomodoro && pomodoro.running
      ? `${pomodoro.phase === 'focus' ? '🍅' : '☕'} ${String(Math.floor(pomodoro.remainingSeconds / 60)).padStart(2, '0')}:${String(pomodoro.remainingSeconds % 60).padStart(2, '0')}`
      : shortActivityLabel(liveAct);

  const primaryB = activeEngine?.primaryQuota ?? null;
  const secondaryB = activeEngine?.secondaryQuota ?? null;
  const weeklyDepleted =
    secondaryB?.remaining != null && Math.round(secondaryB.remaining * 100) <= 0;

  // Quota ring values for head cluster:
  // Prefer 5h quota; only switch to 7d (0) when 7d/weekly quota is depleted to 0.
  const ringWindowLabel = weeklyDepleted
    ? '7d '
    : primaryB?.remaining != null
      ? `${primaryB.label || '5h'} `
      : '';
  const ringFraction = weeklyDepleted
    ? 0
    : primaryB?.remaining != null
      ? primaryB.remaining
      : secondaryB?.remaining ??
        activeEngine?.limitingQuota ??
        (activeEngine?.contextUsed != null && activeEngine.contextWindow && activeEngine.contextWindow > 0
          ? Math.max(0, Math.min(1, 1 - activeEngine.contextUsed / activeEngine.contextWindow))
          : null);
  const ringPct = ringFraction != null ? Math.round(ringFraction * 100) : null;
  const ringR = 17;
  const ringCirc = 2 * Math.PI * ringR;
  const ringFull = isQuotaFull(ringFraction);
  const ringLabelText = ringPct != null ? String(ringPct) : activeEngine?.shortName ?? 'AI';
  const ringLabelClass =
    ringPct != null
      ? ringLabelText.length >= 3
        ? 'hud-ring-label wide'
        : 'hud-ring-label'
      : ringLabelText.length >= 4
        ? 'hud-ring-label text-long'
        : ringLabelText.length >= 3
          ? 'hud-ring-label text'
          : 'hud-ring-label';
  const quotaUpdatedClock = formatClockHms(activeEngine?.quotaUpdatedAtMs ?? activeEngine?.updatedAtMs);
  const currentPreset = getThemePreset(themeId);
  const effectiveAccent =
    customThemeColor && /^#[0-9a-fA-F]{6}$/.test(customThemeColor)
      ? customThemeColor
      : currentPreset.accent;

  // Pick forecast ETA from secondary (weekly) or primary (5h) bucket just like Image 3/4
  const forecastBucket =
    (secondaryB?.etaMs ? secondaryB : null) ??
    (primaryB?.etaMs ? primaryB : null) ??
    activeEngine?.buckets.find((b) => b.etaMs && b.etaMs > 0) ??
    null;
  const etaHeroText = forecastBucket?.etaMs
    ? formatDurationHero(forecastBucket.etaMs)
    : primaryB?.resetAtMs
      ? formatCountdownCompact(primaryB.resetAtMs, nowMs)
      : secondaryB?.resetAtMs
        ? formatCountdownCompact(secondaryB.resetAtMs, nowMs)
        : activeEngine?.model || '待命';
  const etaSubtitle = forecastBucket?.etaMs
    ? '预计最晚还有'
    : primaryB?.resetAtMs || secondaryB?.resetAtMs
      ? '距离下次重置'
      : '当前模型';
  const etaFooter = forecastBucket?.etaMs
    ? formatClockStamp(nowMs + forecastBucket.etaMs)
    : activeEngine?.plan
      ? `${activeEngine.shortName} · ${activeEngine.plan}`
      : activeEngine?.sourceDetail ?? '';

  const breakdown = activeEngine?.tokenBreakdown ?? null;
  const cacheDenom = (breakdown?.input ?? 0) + (breakdown?.cache ?? 0);
  const cacheHitPct = cacheDenom > 0 ? (((breakdown?.cache ?? 0) / cacheDenom) * 100).toFixed(1) : null;
  const hourly = breakdown?.hourly ?? null;
  const maxHourly = hourly ? Math.max(1, ...hourly) : 1;
  const currentHour = new Date(nowMs).getHours();

  // Place Bento card beside Hakimi without covering her or the floating capsule bar.
  const cardWidth = cardMode === 'expanded' ? 392 : 382;
  let cardLeftPx: number;
  if (edgeDock === 'left' || edgeDock === 'right') {
    const clearsCapsule = cardMode === 'expanded' || edgeMetrics.hudUnscaledTop + 46 > 190;
    const sideClearance = clearsCapsule
      ? Math.max(edgeMetrics.peekWidth + 14, 208)
      : edgeMetrics.peekWidth + 14;
    cardLeftPx =
      edgeDock === 'left'
        ? Math.min(STAGE_WIDTH_CSS - cardWidth - 12, sideClearance)
        : Math.max(12, STAGE_WIDTH_CSS - sideClearance - cardWidth);
  } else {
    const desiredCardLeft = Math.max(16, 438 - cardWidth);
    const minVisibleLeft =
      geometry && geometry.dpiScale > 0
        ? Math.max(12, Math.round((geometry.workLeft - geometry.winX) / geometry.dpiScale) + 12)
        : 16;
    cardLeftPx = Math.min(416, Math.max(desiredCardLeft, minVisibleLeft));
  }

  const renderBentoOverview = () => (
    <>
      {/* Current Task Strip */}
      <div className="bento-session-pill">
        <span className="bento-session-text" title={activeEngine?.currentTitle ?? undefined}>
          {activeEngine?.currentTitle || `${activeEngine?.name ?? 'HakimiPet'} · 暂无进行中任务`}
        </span>
        <span className="bento-session-sep" />
        <span className="bento-session-state">{shortActivityLabel(liveAct)}</span>
      </div>

      {/* Quick Unread Completed Tasks Strip (1-click mark-read or jump to list) */}
      {snapshot &&
        snapshot.totalPending > 0 &&
        !(cardMode === 'expanded' && mainTab === 'status' && subTab === 'done') && (
          <div className="bento-pending-banner">
            <button
              type="button"
              className="bento-pending-open"
              onClick={() => {
                setCardModeSafe('expanded');
                setMainTab('status');
                setSubTab('done');
              }}
              title="展开查看全部未读已完成任务"
            >
              <span className="hud-dot-xs dot-celebrate" />
              <span>{snapshot.totalPending} 项已完成待查看</span>
              <span className="bento-pending-arrow" aria-hidden="true">›</span>
            </button>
            <button
              type="button"
              className="bento-pending-read-btn"
              onClick={() => onClearPending()}
              title="将全部已完成任务标记为已读"
            >
              ✓ 全部已读
            </button>
          </div>
        )}

      {/* 2-Column Bento Core Cards (Image 3 & Image 4 layout) */}
      <div className="bento-grid-2">
        {/* Left Card: 5h + Weekly Quota (or Context/Status fallback) */}
        <div className="bento-box bento-quota-box">
          {primaryB || secondaryB ? (
            <>
              <div className="bento-q-half">
                <div className="bento-q-head">
                  <span className="bento-muted">{primaryB ? `${primaryB.label}剩余` : '短期剩余'}</span>
                  {primaryB?.resetAtMs && (
                    <span className="bento-reset-mini">↻ {formatCountdownCompact(primaryB.resetAtMs, nowMs)}</span>
                  )}
                </div>
                <div className="bento-q-val-row">
                  <span className={`bento-big-num tone-text-${quotaTone(primaryB?.remaining)}`}>
                    {primaryB?.remaining != null ? `${Math.round(primaryB.remaining * 100)}%` : '—'}
                  </span>
                </div>
                <div className="bento-bar-track">
                  <div
                    className={`bento-bar-fill tone-${quotaTone(primaryB?.remaining)}`}
                    style={{ width: `${Math.round((primaryB?.remaining ?? 0) * 100)}%` }}
                  />
                </div>
              </div>

              <div className="bento-hairline" />

              <div className="bento-q-half">
                <div className="bento-q-head">
                  <span className="bento-muted">
                    {secondaryB?.resetAtMs ? `周 · ${formatMonthDay(secondaryB.resetAtMs)}` : '周剩余'}
                  </span>
                  <span className="bento-using-pill">使用中</span>
                </div>
                <div className="bento-q-val-row">
                  <span className={`bento-big-num tone-text-${quotaTone(secondaryB?.remaining)}`}>
                    {secondaryB?.remaining != null ? `${Math.round(secondaryB.remaining * 100)}%` : '—'}
                  </span>
                  {secondaryB?.resetAtMs && (
                    <span className="bento-reset-mini">↻ {formatCountdownCompact(secondaryB.resetAtMs, nowMs)}</span>
                  )}
                </div>
                <div className="bento-bar-track">
                  <div
                    className={`bento-bar-fill tone-${quotaTone(secondaryB?.remaining)}`}
                    style={{ width: `${Math.round((secondaryB?.remaining ?? 0) * 100)}%` }}
                  />
                </div>
              </div>
            </>
          ) : (
            <div className="bento-q-fallback">
              <div className="bento-muted">{activeEngine?.name ?? '引擎状态'}</div>
              <div className="bento-big-num">
                {ringPct != null ? `${ringPct}%` : activeEngine?.connected ? '在线' : '就绪'}
              </div>
              <div className="bento-reset-mini">
                {ringPct != null ? '上下文余量' : '本地只读监控中'}
              </div>
              {ringPct != null && (
                <div className="bento-bar-track">
                  <div className="bento-bar-fill tone-ctx" style={{ width: `${ringPct}%` }} />
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right Card: Forecast ETA / Purse Action */}
        <div className="bento-box bento-eta-box">
          <div className="bento-eta-top">
            <span className="bento-eta-tag">{activeEngine?.shortName ?? 'Token'}</span>
            {activeEngine?.quotaTier != null ? (
              <button
                type="button"
                className="bento-pill-action"
                onClick={() => onTriggerQuotaAction(activeEngine.id)}
                title="点击触发当前档位钱袋表现动画"
              >
                💰 钱袋
              </button>
            ) : (
              <button
                type="button"
                className="bento-pill-action"
                onClick={onCopyClaudeHook}
                title="复制 Hook 配置"
              >
                Hook
              </button>
            )}
          </div>
          <div className="bento-eta-mid">
            <div className="bento-muted">{etaSubtitle}</div>
            <div className="bento-hero-val" title={etaHeroText}>
              {etaHeroText}
            </div>
          </div>
          <div className="bento-eta-foot">
            <span className="bento-reset-mini">{etaFooter}</span>
            <button
              type="button"
              className="bento-mini-ext"
              onClick={() => onOpenPanel('monitors')}
              title="在控制中心打开完整监控"
            >
              ↗
            </button>
          </div>
        </div>
      </div>

      {/* Bottom 2-Column Mini Summary Pills */}
      <div className="bento-grid-2">
        <button
          type="button"
          className="bento-mini-pill"
          onClick={() => {
            setCardMode('expanded');
            setMainTab('engines');
          }}
          title="查看并切换全部已检测引擎"
        >
          <span className="bento-muted">引擎</span>
          <span className="bento-mini-strong">
            {detectedEngines.length} 已检出 · {activeEngine?.shortName ?? '自动'} ›
          </span>
        </button>

        <button
          type="button"
          className="bento-mini-pill"
          onClick={() => {
            setCardMode('expanded');
            setMainTab('status');
            setSubTab('tokens');
          }}
          title="展开查看今日 Token 明细与 24h 分时用量"
        >
          <span className="bento-muted">今日</span>
          <span className="bento-mini-strong">
            {activeEngine && activeEngine.todayTokens > 0
              ? `${formatTokens(activeEngine.todayTokens)}`
              : activeEngine && activeEngine.lastTurnTokens > 0
                ? `${formatTokens(activeEngine.lastTurnTokens)}`
                : '—'}{' '}
            <span className="bento-muted">24h ›</span>
          </span>
        </button>
      </div>
    </>
  );

  return (
    <>
      {/* Always-accessible 3-Piece Floating Cluster above Hakimi (also compactly docked on screen edge) */}
      <div
        className={`hud-head-anchor${edgeDock === 'left' ? ' edge-left' : edgeDock === 'right' ? ' edge-right' : ''}`}
        style={{ top: `${edgeDock === 'none' ? hudTop : edgeMetrics.hudUnscaledTop}px` }}
        onPointerDown={stopProp}
        onPointerUp={stopProp}
        onClick={stopProp}
      >
        <div className="hud-head-bar">
          <button
            type="button"
            className={`hud-circle-btn${refreshing ? ' refreshing' : ''}`}
            data-hit="true"
            onClick={triggerLiveRefresh}
            title={
              refreshing
                ? '正在获取最新实时额度…'
                : `立即刷新实时额度${quotaUpdatedClock ? `（上次更新 ${quotaUpdatedClock}）` : ''}`
            }
          >
            <svg
              className={`hud-svg-icon${refreshing ? ' hud-spin' : ''}`}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M21 12a9 9 0 1 1-2.64-6.36L21 8" />
              <path d="M21 3v5h-5" />
            </svg>
          </button>

          <div
            className={`hud-status-pill${cardMode !== 'closed' ? ' expanded' : ''}${WORKING_SET.has(liveAct) ? ' active-work' : ''}${snapshot && snapshot.totalPending > 0 ? ' has-pending' : ''}`}
            data-hit="true"
          >
            <button
              type="button"
              className="hud-status-main"
              onClick={() => setCardModeSafe((m) => (m === 'closed' ? 'compact' : 'closed'))}
              title={
                cardMode === 'closed'
                  ? edgeDock === 'left'
                    ? '点击在人物右侧打开看板'
                    : '点击在人物左侧打开看板'
                  : edgeDock === 'left'
                    ? '点击收起右侧看板'
                    : '点击收起左侧看板'
              }
            >
              <span className={`hud-dot ${activityDotClass(liveAct)}`} />
              <span className="hud-status-txt">{statusText}</span>
            </button>
            {snapshot && snapshot.totalPending > 0 && (
              <button
                type="button"
                className="hud-pending-badge-sm"
                onClick={(e) => {
                  e.stopPropagation();
                  onClearPending();
                }}
                aria-label={`将 ${snapshot.totalPending} 项已完成任务全部标为已读`}
                title={`${snapshot.totalPending} 项已完成待看 · 点击一键全部已读`}
              >
                <span className="hud-badge-count">{snapshot.totalPending}</span>
                <span className="hud-badge-check" aria-hidden="true">✓</span>
              </button>
            )}
          </div>

          <button
            type="button"
            className={`hud-ring-btn${ringFull ? ' full' : ''}`}
            data-hit="true"
            onClick={() => {
              if (activeEngine?.quotaTier != null) onTriggerQuotaAction(activeEngine.id);
              else setCardModeSafe((m) => (m === 'closed' ? 'compact' : 'closed'));
            }}
            title={
              activeEngine?.quotaTier != null
                ? `${activeEngine.name} ${ringWindowLabel}剩余 ${ringPct}%${quotaUpdatedClock ? `（更新于 ${quotaUpdatedClock}）` : ''} · 点击触发钱袋动画`
                : '点击查看多引擎状态'
            }
          >
            <svg className="hud-ring-svg" viewBox="0 0 42 42">
              <circle className="hud-ring-track" cx="21" cy="21" r={ringR} />
              <circle
                className={`hud-ring-arc ${ringFull ? 'full' : 'normal'}`}
                cx="21"
                cy="21"
                r={ringR}
                style={{
                  strokeDasharray: ringCirc,
                  strokeDashoffset: ringCirc * (1 - (ringFraction ?? 1)),
                }}
              />
            </svg>
            <span className={ringLabelClass}>
              {ringLabelText}
            </span>
          </button>
        </div>
      </div>

      {/* Left-Side Bento Card (opens cleanly to the LEFT of Hakimi without covering her!) */}
      {cardMode !== 'closed' && (
        <div
          className={`bento-anchor ${cardMode}`}
          style={{ left: `${cardLeftPx}px` }}
          onPointerDown={stopProp}
          onPointerUp={stopProp}
          onClick={stopProp}
        >
          <div className={`bento-card ${cardMode}`} data-hit="true">
          {/* Clean Single-Line Header (Zero Wrapping!) */}
          <div className="bento-header">
            <div className="bento-header-left">
              <span className={`bento-accent-bar ${activityDotClass(liveAct)}`} />
              <span className="bento-header-status">{shortActivityLabel(liveAct)}</span>
              {activeEngine && (
                <span
                  className="bento-eng-badge"
                  style={{ borderColor: `${activeEngine.accentColor}77`, color: activeEngine.accentColor }}
                >
                  {activeEngine.shortName}
                </span>
              )}
              {(refreshing || quotaUpdatedClock) && (
                <span className="bento-fresh-tag" title="最近一次实时额度拉取时间">
                  {refreshing ? '刷新中…' : quotaUpdatedClock}
                </span>
              )}
            </div>

            <div className="bento-header-icons">
              <button
                type="button"
                className={`bento-icon-btn${refreshing ? ' active' : ''}`}
                onClick={triggerLiveRefresh}
                title="立即刷新实时额度与全部引擎"
              >
                <svg
                  className={refreshing ? 'hud-spin' : undefined}
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M21 12a9 9 0 1 1-2.64-6.36L21 8" />
                  <path d="M21 3v5h-5" />
                </svg>
              </button>

              <button
                type="button"
                className={`bento-icon-btn${cardMode === 'expanded' ? ' active' : ''}`}
                onClick={() => setCardMode((m) => (m === 'compact' ? 'expanded' : 'compact'))}
                title={cardMode === 'compact' ? '展开详细数据与多引擎' : '收起至简洁卡片'}
              >
                {cardMode === 'compact' ? (
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="3" y="3" width="18" height="18" rx="3" />
                    <path d="M8 15v-4M12 15V9M16 15v-2" />
                  </svg>
                ) : (
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="m18 15-6-6-6 6" />
                  </svg>
                )}
              </button>

              <button
                type="button"
                className="bento-icon-btn"
                onClick={() => onOpenPanel('chat')}
                title="打开 AI 对话与控制中心 (Alt+Space)"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 12a8.5 8.5 0 0 1-8.5 8.5 8.4 8.4 0 0 1-3.8-.9L3 21l1.4-5.2A8.5 8.5 0 1 1 21 12Z" />
                </svg>
              </button>

              <button
                type="button"
                className="bento-icon-btn"
                onClick={() => setCardMode('closed')}
                title="收起为头顶迷你胶囊"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M18 6 6 18M6 6l12 12" />
                </svg>
              </button>
            </div>
          </div>

          {/* Expanded Mode Top Segmented Tabs (状态 | 引擎 | 快捷) */}
          {cardMode === 'expanded' && (
            <div className="bento-seg-bar">
              <button
                type="button"
                className={`bento-seg-btn${mainTab === 'status' ? ' active' : ''}`}
                onClick={() => setMainTab('status')}
              >
                状态
              </button>
              <button
                type="button"
                className={`bento-seg-btn${mainTab === 'engines' ? ' active' : ''}`}
                onClick={() => setMainTab('engines')}
              >
                引擎 ({detectedEngines.length})
              </button>
              <button
                type="button"
                className={`bento-seg-btn${mainTab === 'quick' ? ' active' : ''}`}
                onClick={() => setMainTab('quick')}
              >
                快捷
              </button>
            </div>
          )}

          {/* Body Area */}
          <div className="bento-body">
            {/* Compact Mode = Clean Image 3 Bento Overview */}
            {cardMode === 'compact' && renderBentoOverview()}

            {/* Expanded Mode -> Tab 1: 状态 (Image 4 layout!) */}
            {cardMode === 'expanded' && mainTab === 'status' && (
              <>
                {renderBentoOverview()}

                {/* Sub-tabs: 额度详情 | Token明细 | 已完成 */}
                <div className="bento-sub-tabs">
                  <button
                    type="button"
                    className={`bento-sub-btn${subTab === 'quota' ? ' active' : ''}`}
                    onClick={() => setSubTab('quota')}
                  >
                    额度详情
                  </button>
                  <button
                    type="button"
                    className={`bento-sub-btn${subTab === 'tokens' ? ' active' : ''}`}
                    onClick={() => setSubTab('tokens')}
                  >
                    Token明细
                  </button>
                  <button
                    type="button"
                    className={`bento-sub-btn${subTab === 'done' ? ' active' : ''}`}
                    onClick={() => setSubTab('done')}
                  >
                    已完成{snapshot && snapshot.totalPending > 0 ? ` (${snapshot.totalPending})` : ''}
                  </button>
                </div>

                {subTab === 'quota' && (
                  <div className="bento-sub-panel">
                    {activeEngine && activeEngine.buckets.length > 0 ? (
                      groupedBuckets(activeEngine.buckets).map(([groupName, list]) => (
                        <div key={groupName} className="bento-group-box">
                          <div className="bento-group-title">{groupName}</div>
                          {list.map((b) => {
                            const pct = Math.round((b.remaining ?? 0) * 100);
                            const tone = b.window === 'context' ? 'ctx' : quotaTone(b.remaining);
                            const resetStr = formatCountdownCompact(b.resetAtMs, nowMs);
                            return (
                              <div key={b.id} className="bento-bucket-line">
                                <div className="bento-q-head">
                                  <span>{b.label}</span>
                                  <span className="bento-num-inline">
                                    <strong className={b.window === 'context' ? 'tone-text-ctx' : `tone-text-${quotaTone(b.remaining)}`}>
                                      {pct}%
                                    </strong>
                                    {resetStr ? <span className="bento-reset-mini"> · {resetStr}后重置</span> : null}
                                  </span>
                                </div>
                                <div className="bento-bar-track">
                                  <div className={`bento-bar-fill tone-${tone}`} style={{ width: `${pct}%` }} />
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ))
                    ) : (
                      <div className="bento-empty-tip">
                        当前引擎为活动与 Token 监控，切换至「引擎」页可查看 Codex / Antigravity 额度桶。
                      </div>
                    )}
                  </div>
                )}

                {subTab === 'tokens' && (
                  <div className="bento-sub-panel">
                    <div className="bento-grid-2">
                      <div className="bento-metric-card">
                        <span className="bento-muted">今日处理</span>
                        <strong>{formatTokens(activeEngine?.todayTokens)}</strong>
                      </div>
                      <div className="bento-metric-card">
                        <span className="bento-muted">新输入</span>
                        <strong>{breakdown ? formatTokens(breakdown.input) : '—'}</strong>
                      </div>
                      <div className="bento-metric-card">
                        <span className="bento-muted">缓存读取</span>
                        <strong>{breakdown ? formatTokens(breakdown.cache) : '—'}</strong>
                      </div>
                      <div className="bento-metric-card">
                        <span className="bento-muted">输出</span>
                        <strong>{breakdown ? formatTokens(breakdown.output) : '—'}</strong>
                      </div>
                    </div>

                    {cacheHitPct && (
                      <div className="bento-hit-row">
                        <span className="bento-muted">
                          缓存命中率{breakdown?.calls ? ` · ${breakdown.calls} 次模型调用` : ''}
                        </span>
                        <strong>{cacheHitPct}%</strong>
                      </div>
                    )}

                    {hourly && (
                      <div className="bento-hourly-box">
                        <div className="bento-muted">今日分时用量 (0–23h)</div>
                        <div className="bento-hourly-bars">
                          {hourly.map((v, hr) => {
                            const hPct = v > 0 ? Math.max(10, Math.round((v / maxHourly) * 100)) : 4;
                            return (
                              <div
                                key={hr}
                                className={`bento-hbar${hr === currentHour ? ' now' : ''}${v > 0 ? ' has' : ''}`}
                                style={{ height: `${hPct}%` }}
                                title={`${hr}:00 · ${formatTokens(v)} tok`}
                              />
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {subTab === 'done' && (
                  <div className="bento-sub-panel">
                    {snapshot && snapshot.pendingTasks.length > 0 ? (
                      <>
                        <div className="bento-q-head">
                          <span className="bento-muted">待查看任务 ({snapshot.totalPending})</span>
                          <button type="button" className="bento-link" onClick={() => onClearPending()}>
                            全部已读
                          </button>
                        </div>
                        {snapshot.pendingTasks.slice(0, 10).map((t) => (
                          <div key={t.id} className="bento-done-row">
                            <span className="bento-done-tag">{t.engineName}</span>
                            <span className="bento-done-title" title={t.title}>
                              {t.title}
                            </span>
                            <span className="bento-reset-mini">{formatAgo(t.completedAtMs, nowMs)}</span>
                            <button
                              type="button"
                              className="bento-done-x"
                              onClick={() => onClearPending(t.id)}
                              title="标记为已读"
                              aria-label="标记为已读"
                            >
                              ×
                            </button>
                          </div>
                        ))}
                      </>
                    ) : (
                      <div className="bento-empty-tip">暂无未读已完成任务</div>
                    )}
                  </div>
                )}
              </>
            )}

            {/* Expanded Mode -> Tab 2: 多引擎列表 */}
            {cardMode === 'expanded' && mainTab === 'engines' && (
              <div className="bento-sub-panel">
                <div className="bento-q-head">
                  <span className="bento-muted">选择要在看板展示的引擎</span>
                  <button
                    type="button"
                    className={`bento-pill-action${!snapshot?.pinnedEngineId ? ' active' : ''}`}
                    onClick={() => onPinEngine(null)}
                  >
                    自动跟随
                  </button>
                </div>

                {detectedEngines.map((eng) => {
                  const selected = snapshot?.pinnedEngineId
                    ? snapshot.pinnedEngineId === eng.id
                    : activeEngine?.id === eng.id;
                  return (
                    <button
                      key={eng.id}
                      type="button"
                      className={`bento-engine-row${selected ? ' selected' : ''}`}
                      onClick={() => {
                        onPinEngine(eng.id);
                        setMainTab('status');
                      }}
                    >
                      <div className="bento-eng-row-left">
                        <span className={`hud-dot-xs ${activityDotClass(eng.activity)}`} />
                        <div>
                          <div className="bento-eng-row-name" style={{ color: eng.accentColor }}>
                            {eng.name}
                          </div>
                          <div className="bento-reset-mini">
                            {eng.model || eng.sourceDetail}
                          </div>
                        </div>
                      </div>
                      <div className="bento-eng-row-right">
                        <div className="bento-eng-row-val">
                          {eng.primaryQuota?.remaining != null
                            ? `5h ${Math.round(eng.primaryQuota.remaining * 100)}%`
                            : eng.todayTokens > 0
                              ? `${formatTokens(eng.todayTokens)} tok`
                              : eng.lastTurnTokens > 0
                                ? `${formatTokens(eng.lastTurnTokens)} tok`
                                : shortActivityLabel(eng.activity)}
                        </div>
                        {eng.secondaryQuota?.remaining != null && (
                          <div className="bento-reset-mini">
                            周 {Math.round(eng.secondaryQuota.remaining * 100)}%
                          </div>
                        )}
                      </div>
                    </button>
                  );
                })}

                <div className="bento-hook-bar">
                  <span className="bento-muted">
                    Hook 127.0.0.1:{snapshot?.hookPort ?? 27182} ({snapshot?.hookRunning ? '在线' : '关闭'})
                  </span>
                  <button type="button" className="bento-pill-action" onClick={onCopyClaudeHook}>
                    复制 Claude Hook
                  </button>
                </div>
              </div>
            )}

            {/* Expanded Mode -> Tab 3: 快捷入口、主题与人设 */}
            {cardMode === 'expanded' && mainTab === 'quick' && (
              <div className="bento-sub-panel">
                <div className="bento-group-box">
                  <div className="bento-q-head">
                    <span className="bento-group-title">🎨 主题配色 · {currentPreset.name}</span>
                    {customThemeColor && (
                      <button
                        type="button"
                        className="bento-link"
                        onClick={() => onChangeTheme(themeId, '')}
                      >
                        还原默认
                      </button>
                    )}
                  </div>
                  <div className="ctx-swatch-row">
                    {THEME_PRESETS.map((t) => {
                      const isSelected = t.id === themeId && !customThemeColor;
                      const isBase = t.id === themeId;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          className={`ctx-swatch${isSelected ? ' active' : isBase ? ' base' : ''}`}
                          style={{
                            background: `linear-gradient(135deg, ${t.previewBg} 44%, ${t.accent} 44%)`,
                          }}
                          title={`${t.name}（${t.mode === 'light' ? '浅色' : '深色'}）`}
                          onClick={() => onChangeTheme(t.id, '')}
                        />
                      );
                    })}
                    <label
                      className={`ctx-swatch ctx-swatch-custom${customThemeColor ? ' active' : ''}`}
                      title="自由选择任意强调色"
                      style={customThemeColor ? { background: effectiveAccent } : undefined}
                    >
                      <span className="ctx-swatch-plus">{customThemeColor ? '✓' : '+'}</span>
                      <input
                        type="color"
                        className="ctx-color-input"
                        value={effectiveAccent}
                        onChange={(e) => onChangeTheme(themeId, e.target.value)}
                      />
                    </label>
                  </div>
                </div>

                <div className="bento-group-box">
                  <div className="bento-group-title">性格人设切换</div>
                  <div className="bento-persona-grid">
                    {getAllPersonas(customPersona).map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        className={`bento-persona-btn${p.id === 'custom' ? ' span-2' : ''}${persona === p.id ? ' active' : ''}`}
                        onClick={() => onChangePersona(p.id)}
                      >
                        <strong>{p.id === 'custom' ? `✨ ${p.shortName}` : p.shortName}</strong>
                        <span>{p.name}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="bento-group-box">
                  <div className="bento-group-title">控制中心快捷直达 (Alt+Space)</div>
                  <div className="bento-quick-grid">
                    <button type="button" className="bento-quick-btn" onClick={() => onOpenPanel('chat')}>
                      💬 AI 对话
                    </button>
                    <button type="button" className="bento-quick-btn" onClick={() => onOpenPanel('appearance')}>
                      🎨 外观与行为
                    </button>
                    <button type="button" className="bento-quick-btn" onClick={() => onOpenPanel('persona')}>
                      🎭 性格人设
                    </button>
                    <button type="button" className="bento-quick-btn" onClick={() => onOpenPanel('focus')}>
                      🍅 专注与感知
                    </button>
                    <button type="button" className="bento-quick-btn" onClick={() => onOpenPanel('gallery')}>
                      🎬 151 动作图鉴
                    </button>
                    <button type="button" className="bento-quick-btn" onClick={() => onOpenPanel('calendar')}>
                      🏮 节日与作息
                    </button>
                    <button type="button" className="bento-quick-btn" onClick={() => onOpenPanel('monitors')}>
                      ⚡ 多引擎 & Hook
                    </button>
                    <button type="button" className="bento-quick-btn" onClick={() => onOpenPanel('ai')}>
                      🤖 AI 接口
                    </button>
                    <button type="button" className="bento-quick-btn span-2" onClick={() => onOpenPanel('about')}>
                      ℹ 关于与更新
                    </button>
                  </div>
                </div>

                <button
                  type="button"
                  className="bento-hide-btn"
                  onClick={() => {
                    setCardMode('closed');
                    onHideHud();
                  }}
                >
                  隐藏头顶悬浮状态栏（可从系统托盘重新开启）
                </button>
              </div>
            )}
          </div>
        </div>
        </div>
      )}
    </>
  );
};
