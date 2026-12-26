import type {
  ChatterMode,
  ChatterSceneId,
  ChatterSettings,
  CustomPersonaConfig,
  EdgeDock,
  EngineSnapshot,
  MonitorEvent,
  MultiEngineHubSnapshot,
  PersonaId,
  PomodoroSnapshot,
  SystemSenseEvent,
  SystemSenseSnapshot,
  WindowGeometry,
  WorkActivity,
} from '../types';
import { SpriteEngine } from '../engine/SpriteEngine';
import { postToHost } from '../bridge/hostBridge';
import { DEFAULT_CUSTOM_PERSONA, formatDurationZh, pickPersonaLine, type LineCategory } from './personas';
import { buildAiChatterPrompts, ScenarioChatterEngine, type ChatterContext } from './chatterEngine';
import { CalendarScheduler, type CalendarSettings } from './calendarEngine';
import {
  AFK_HOLD_POOL,
  AFK_INTERLUDE_POOL,
  EVENT_ACTION_POOLS,
  WORKING_ACTIVITIES,
  buildAmbientPool,
  buildWorkActionPool,
  getAmbientTiming,
  isWorkAmbientContext,
  resolveAmbientContext,
  type AmbientContext,
} from './actionPools';

interface DirectorCallbacks {
  onBubble: (text: string | null, durationMs?: number) => void;
  onEdgeDockChange: (side: EdgeDock) => void;
  onActionChange?: (actionName: string) => void;
  onPhysicsTransform?: (transform: string) => void;
  onPetVisual?: (tier: number, coaxed: boolean) => void;
}

type BusyState =
  | 'idle'
  | 'click'
  | 'pet'
  | 'drag'
  | 'fall'
  | 'land'
  | 'patrol'
  | 'ambient'
  | 'manual'
  | 'ai_working'
  | 'ai_event';

const QUOTA_ACTIONS: Record<number, string> = {
  5: 'quota_full',
  4: 'quota_high',
  3: 'quota_normal',
  2: 'quota_low',
  1: 'quota_critical',
  0: 'quota_empty',
};

const QUOTA_LINE_CAT: Record<number, LineCategory> = {
  5: 'quota_5',
  4: 'quota_4',
  3: 'quota_3',
  2: 'quota_2',
  1: 'quota_1',
  0: 'quota_0',
};

const MIN_WORK_ACTION_DWELL_MS = 3_800;
const CONTEXT_REACT_COOLDOWN_MS = 12_000;

export class PetDirector {
  private engine: SpriteEngine;
  private cb: DirectorCallbacks;
  private geometry: WindowGeometry | null = null;

  private persona: PersonaId = 'genki_default';
  private customPersona: CustomPersonaConfig = DEFAULT_CUSTOM_PERSONA;
  private chatterSettings: ChatterSettings = {
    enabled: true,
    intervalMinutes: 4,
    roastMode: true,
    useAi: false,
  };
  private chatterEngine = new ScenarioChatterEngine();
  private chatterTimer: number | null = null;
  private pendingAiChatter: {
    requestId: string;
    mode: ChatterMode;
    forcedScene?: ChatterSceneId | null;
    scene: ChatterSceneId;
    fallbackTimer: number;
  } | null = null;
  private latestSystemSense: SystemSenseSnapshot | null = null;
  private latestPomodoro: PomodoroSnapshot | null = null;
  private gravityEnabled = true;
  private paused = false;
  private dndHidden = false;
  private edgeDock: EdgeDock = 'none';
  private busyState: BusyState = 'idle';

  private latestHub: MultiEngineHubSnapshot | null = null;
  private currentWorkActivity: WorkActivity | null = null;
  private currentWorkActionId: string | null = null;
  private workRotateTimer: number | null = null;
  private workPlaySeq = 0;
  private workActionStartedAt = 0;
  private pendingWorkActivity: WorkActivity | null = null;
  private workDwellTimer: number | null = null;
  private chatPhase: 'idle' | 'thinking' | 'writing' | 'eating_token' = 'idle';
  private pomoFocusActive = false;
  private isAfkSleeping = false;

  private calendar = new CalendarScheduler();
  private calendarUserBirthday = '';
  private calendarTimer: number | null = null;
  private calendarInitTimer: number | null = null;

  private clickTimes: number[] = [];
  private petTimes: number[] = [];
  private lastPokeAngryAt = 0;
  private lastPlayedAmbientId: string | null = null;
  private poolBags = new Map<string, string[]>();
  private lastPoolPick = new Map<string, string>();
  private ambientTimer: number | null = null;
  private ambientHoldTimer: number | null = null;
  private ambientSeq = 0;
  private activeAmbientContext: AmbientContext | null = null;
  private contextDwellTimer: number | null = null;
  private lastContextReactAt = 0;
  private afkRotateTimer: number | null = null;
  private fallRaf = 0;
  private patrolRaf = 0;
  private patrolPauseTimer: number | null = null;
  private patrolSeq = 0;
  private dragTiltRaf = 0;
  private dragTiltDeg = 0;
  private dragTiltTargetDeg = 0;
  private dragLastMoveTs = 0;
  private throwVisualRaf = 0;
  private throwVisualVx = 0;
  private throwVisualDpi = 1;
  private throwSquashX = 1;
  private throwSquashY = 1;
  private lastBounceBubbleTs = 0;
  private manualSeq = 0;

  constructor(engine: SpriteEngine, callbacks: DirectorCallbacks) {
    this.engine = engine;
    this.cb = callbacks;
  }

  start(): void {
    this.scheduleNextAmbient();
    this.scheduleNextChatter();
    setTimeout(() => {
      if (this.busyState === 'idle' && this.edgeDock === 'none' && !this.paused) {
        const hr = new Date().getHours();
        const timeGreet =
          hr >= 5 && hr < 7
            ? 'rig_greet_dawn'
            : hr >= 7 && hr < 11
              ? 'rig_greet_morning'
              : hr >= 11 && hr < 14
                ? 'rig_greet_noon'
                : hr >= 14 && hr < 18
                  ? 'rig_greet_afternoon'
                  : hr >= 18 && hr < 22
                    ? 'rig_greet_evening'
                    : 'rig_greet_night';
        const greetAction =
          this.hasAction(timeGreet) && Math.random() < 0.55
            ? timeGreet
            : this.pickPool('greeting', EVENT_ACTION_POOLS.greeting);
        void this.playOnce(greetAction, this.line('greeting'), 4000);
      }
    }, 650);

    // Offline lunar festival & daily routine scheduler (initial check after greeting + every 60s)
    this.calendarInitTimer = window.setTimeout(() => {
      this.calendarInitTimer = null;
      this.checkCalendarSchedule();
    }, 11_000);
    this.calendarTimer = window.setInterval(() => this.checkCalendarSchedule(), 60_000);
  }

  destroy(): void {
    this.clearTimers();
    this.clearChatterTimer();
    this.clearPendingAiChatter();
    if (this.calendarInitTimer !== null) {
      window.clearTimeout(this.calendarInitTimer);
      this.calendarInitTimer = null;
    }
    if (this.calendarTimer !== null) {
      window.clearInterval(this.calendarTimer);
      this.calendarTimer = null;
    }
  }

  private line(category: LineCategory, vars: Record<string, string | number | null | undefined> = {}): string {
    return pickPersonaLine(this.persona, category, vars, this.customPersona);
  }

  setCustomPersona(cfg: CustomPersonaConfig): void {
    this.customPersona = { ...DEFAULT_CUSTOM_PERSONA, ...cfg };
  }

  setChatterSettings(settings: ChatterSettings): void {
    this.chatterSettings = {
      enabled: Boolean(settings.enabled),
      intervalMinutes: Math.max(1, Math.min(60, Number(settings.intervalMinutes) || 4)),
      roastMode: Boolean(settings.roastMode),
      useAi: Boolean(settings.useAi),
    };
    this.scheduleNextChatter();
  }

  triggerChatter(mode: ChatterMode = 'auto', forcedScene?: ChatterSceneId | null): void {
    if (this.dndHidden) return;
    const ctx = this.buildChatterContext();

    if (this.chatterSettings.useAi) {
      this.clearPendingAiChatter();
      const requestId = `ch-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const { systemPrompt, scenePrompt, scene } = buildAiChatterPrompts(ctx, mode, forcedScene);
      const fallbackTimer = window.setTimeout(() => {
        if (this.pendingAiChatter?.requestId === requestId) {
          this.pendingAiChatter = null;
          this.deliverLocalChatter(this.buildChatterContext(), mode, forcedScene);
        }
      }, 9500);
      this.pendingAiChatter = { requestId, mode, forcedScene, scene, fallbackTimer };
      postToHost({ type: 'requestAiChatter', requestId, systemPrompt, scenePrompt });
      return;
    }

    this.deliverLocalChatter(ctx, mode, forcedScene);
  }

  handleAiChatterResult(requestId: string, text: string | null): void {
    const pending = this.pendingAiChatter;
    if (!pending || pending.requestId !== requestId) return;
    this.clearPendingAiChatter();

    const clean = text?.trim();
    if (!clean) {
      this.deliverLocalChatter(this.buildChatterContext(), pending.mode, pending.forcedScene);
      return;
    }

    const durationMs = Math.min(6400, Math.max(4000, clean.length * 135));
    const actionId = this.chatterEngine.pickActionForScene(pending.scene);
    this.presentChatter(clean, actionId, durationMs);
  }

  private buildChatterContext(): ChatterContext {
    return {
      persona: this.persona,
      customPersona: this.customPersona,
      monitor: this.latestHub,
      systemSense: this.latestSystemSense,
      pomodoro: this.latestPomodoro,
      roastMode: this.chatterSettings.roastMode,
      now: new Date(),
    };
  }

  private deliverLocalChatter(ctx: ChatterContext, mode: ChatterMode, forcedScene?: ChatterSceneId | null): void {
    const result = this.chatterEngine.pickLine(ctx, mode, forcedScene);
    if (!result.text) return;
    this.presentChatter(result.text, result.actionId, result.durationMs);
  }

  private presentChatter(text: string, actionId: string, durationMs: number): void {
    const canAnimate =
      !this.paused &&
      !this.dndHidden &&
      this.edgeDock === 'none' &&
      this.busyState === 'idle' &&
      !this.hasLiveWork() &&
      !this.isAfkSleeping;

    if (canAnimate) {
      this.stopMotion();
      void this.playOnce(actionId, text, durationMs);
    } else {
      this.cb.onBubble(text, durationMs);
    }
  }

  private scheduleNextChatter(): void {
    this.clearChatterTimer();
    if (!this.chatterSettings.enabled || this.paused || this.dndHidden) return;

    const baseMs = Math.max(1, this.chatterSettings.intervalMinutes) * 60_000;
    const delayMs = Math.round(baseMs * (0.78 + Math.random() * 0.52));
    this.chatterTimer = window.setTimeout(() => {
      this.chatterTimer = null;
      if (!this.chatterSettings.enabled || this.paused || this.dndHidden) return;
      const busyPhysics = this.busyState === 'drag' || this.busyState === 'fall' || this.busyState === 'land';
      if (!this.isAfkSleeping && !this.pomoFocusActive && !busyPhysics) {
        this.triggerChatter('auto');
      }
      this.scheduleNextChatter();
    }, delayMs);
  }

  private clearChatterTimer(): void {
    if (this.chatterTimer !== null) {
      window.clearTimeout(this.chatterTimer);
      this.chatterTimer = null;
    }
  }

  private clearPendingAiChatter(): void {
    if (this.pendingAiChatter) {
      window.clearTimeout(this.pendingAiChatter.fallbackTimer);
      this.pendingAiChatter = null;
    }
  }

  setCalendarSettings(settings: CalendarSettings): void {
    this.calendarUserBirthday = settings.userBirthday ?? '';
    this.calendar.updateSettings(settings);
  }

  /** Synchronize built-in Panel AI streaming chat phases directly with pet animations (P1). */
  handleChatSync(
    phase: 'thinking' | 'writing' | 'eating_token' | 'celebrate' | 'error' | 'idle',
    bubble?: string | null,
  ): void {
    const canAnimate =
      !this.paused &&
      !this.dndHidden &&
      this.edgeDock === 'none' &&
      this.busyState !== 'drag' &&
      this.busyState !== 'fall' &&
      this.busyState !== 'land';

    if (phase === 'thinking' || phase === 'writing' || phase === 'eating_token') {
      const phaseChanged = this.chatPhase !== phase;
      this.chatPhase = phase;
      if (!canAnimate) return;
      if (this.busyState !== 'ai_working' || phaseChanged || !this.currentWorkActionId) {
        if (this.busyState !== 'ai_working') {
          this.stopMotion();
          this.busyState = 'ai_working';
        }
        this.startWorkAction(phase);
      }
      return;
    }

    this.chatPhase = 'idle';
    if (phase === 'celebrate') {
      const text = bubble || this.line('turn_complete', { engine: '哈基米' });
      if (canAnimate) {
        this.playAiEvent(this.pickPool('turn_complete', EVENT_ACTION_POOLS.turn_complete), text, 4200);
      } else {
        this.cb.onBubble(text, 4200);
      }
      return;
    }

    if (phase === 'error') {
      const text = bubble || this.line('turn_error', { engine: 'AI 对话' });
      if (canAnimate) {
        this.playAiEvent(this.pickPool('turn_error', EVENT_ACTION_POOLS.turn_error), text, 3600);
      } else {
        this.cb.onBubble(text, 3600);
      }
      return;
    }

    // Cancelled / idle
    if (this.busyState === 'ai_working' && !this.hasLiveWork()) {
      this.clearWorkRotateTimer();
      this.workPlaySeq += 1;
      this.currentWorkActionId = null;
      this.currentWorkActivity = null;
      this.engine.releaseHold(() => this.returnToIdleOrWork());
    }
  }

  private checkCalendarSchedule(): void {
    if (this.paused || this.dndHidden) return;
    if (this.busyState === 'drag' || this.busyState === 'fall' || this.busyState === 'land') return;
    if (this.busyState === 'ai_working' || this.busyState === 'ai_event' || this.chatPhase !== 'idle') return;

    const due = this.calendar.checkDueEvent(new Date());
    if (!due) return;

    if (this.edgeDock !== 'none') {
      this.cb.onBubble(due.bubble, 4500);
      return;
    }

    this.stopMotion();
    void this.playOnce(due.actionId, due.bubble, 4800);
  }

  setGeometry(g: WindowGeometry): void {
    this.geometry = g;
  }

  setPersona(persona: PersonaId, announce = false): void {
    this.persona = persona;
    if (announce) {
      this.cb.onBubble(this.line('persona_switch'), 3000);
      if (this.busyState === 'idle' && this.edgeDock === 'none' && !this.paused) {
        void this.playOnce(this.pickPool('persona_switch', EVENT_ACTION_POOLS.persona_switch));
      }
    }
  }

  setGravity(enabled: boolean): void {
    this.gravityEnabled = enabled;
    if (enabled && this.busyState === 'idle' && this.edgeDock === 'none') {
      this.startFallIfAboveTaskbar();
    }
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    this.engine.setPaused(paused || this.dndHidden);
    if (paused) {
      this.stopMotion();
      this.clearChatterTimer();
    } else if (!this.dndHidden) {
      this.resumeAutonomousBehavior();
      this.scheduleNextChatter();
    }
  }

  /** Called by Win32 SystemSenseService on fullscreen DND / lock screen to drop render CPU to 0%. */
  setDndHidden(hidden: boolean): void {
    if (this.dndHidden === hidden) return;
    this.dndHidden = hidden;
    this.engine.setPaused(this.paused || hidden);
    if (hidden) {
      this.stopMotion();
      this.clearChatterTimer();
      this.cb.onBubble(null);
    } else if (!this.paused) {
      this.resumeAutonomousBehavior();
      this.scheduleNextChatter();
    }
  }

  /** Handle Win32 SystemSense snapshots and discrete AFK / Sedentary / Hydration / IDE events. */
  handleSystemSense(snapshot: SystemSenseSnapshot, events?: SystemSenseEvent[]): void {
    const prevContext = this.getCurrentAmbientContext();
    const wasAfkSleeping = this.isAfkSleeping;
    this.latestSystemSense = snapshot;

    const canAnimate =
      !this.dndHidden &&
      !this.paused &&
      this.edgeDock === 'none' &&
      this.busyState !== 'drag' &&
      this.busyState !== 'fall' &&
      this.busyState !== 'land';

    let eventAnimated = false;
    let handledAfkReturn = false;

    if (events && events.length > 0 && !this.dndHidden && !this.paused) {
      for (const evt of events) {
        switch (evt.type) {
          case 'afk_enter': {
            if (!this.hasLiveWork() && !this.pomoFocusActive) {
              this.isAfkSleeping = true;
              const text = this.line('afk_enter');
              if (canAnimate && (this.busyState === 'idle' || this.busyState === 'ambient')) {
                this.enterAfkIdlePose(true, text);
                eventAnimated = true;
              } else {
                this.cb.onBubble(text, 3500);
              }
            }
            break;
          }

          case 'afk_return': {
            this.isAfkSleeping = false;
            handledAfkReturn = true;
            this.clearAfkRotateTimer();
            const text = this.line('afk_return', { minutes: evt.minutes });
            if (canAnimate && !this.hasLiveWork()) {
              this.playAiEvent(this.pickPool('afk_return', EVENT_ACTION_POOLS.afk_return), text, 4000);
              eventAnimated = true;
            } else {
              this.cb.onBubble(text, 3600);
            }
            break;
          }

          case 'sedentary_remind': {
            const text = this.line('sedentary_remind', { minutes: evt.minutes });
            if (canAnimate && this.busyState !== 'ai_working') {
              this.playAiEvent(this.pickPool('sedentary_remind', EVENT_ACTION_POOLS.sedentary_remind), text, 5000);
              eventAnimated = true;
            } else {
              this.cb.onBubble(text, 5000);
            }
            break;
          }

          case 'hydration_remind': {
            const text = this.line('hydration_remind', { minutes: evt.minutes });
            if (canAnimate && this.busyState === 'idle') {
              this.playAiEvent(this.pickPool('hydration_remind', EVENT_ACTION_POOLS.hydration_remind), text, 4500);
              eventAnimated = true;
            } else {
              this.cb.onBubble(text, 4500);
            }
            break;
          }

          case 'ide_coding': {
            if (this.busyState === 'idle' && !this.hasLiveWork() && !this.pomoFocusActive) {
              const text = this.line('ide_coding', { app: evt.app ?? 'IDE' });
              if (canAnimate) {
                void this.playOnce(this.pickPool('ide_coding', EVENT_ACTION_POOLS.ide_coding), text, 3600);
                eventAnimated = true;
              } else {
                this.cb.onBubble(text, 3600);
              }
            }
            break;
          }

          case 'game_detected': {
            if (this.busyState === 'idle' && !this.hasLiveWork() && !this.pomoFocusActive) {
              const text = this.line('game_detected', { app: evt.app ?? '游戏' });
              if (canAnimate) {
                void this.playOnce(this.pickPool('game_detected', EVENT_ACTION_POOLS.game_detected), text, 3400);
                eventAnimated = true;
              } else {
                this.cb.onBubble(text, 3400);
              }
            }
            break;
          }
        }
      }
    }

    // Reconcile AFK wake-up even if afk_return event fired while DND/paused or was skipped
    if (wasAfkSleeping && !snapshot.isAfk && !handledAfkReturn) {
      this.isAfkSleeping = false;
      this.clearAfkRotateTimer();
      if (canAnimate && !this.hasLiveWork() && this.busyState === 'ambient' && this.activeAmbientContext === 'afk_sleep') {
        const seq = this.ambientSeq;
        this.engine.releaseHold(() => {
          if (seq === this.ambientSeq && this.busyState === 'ambient') {
            this.returnToIdleOrWork();
          }
        });
        return;
      }
    }

    if (!canAnimate || this.hasLiveWork()) return;

    const nextContext = this.getCurrentAmbientContext();
    if (eventAnimated) {
      this.lastContextReactAt = Date.now();
      return;
    }

    if (nextContext === 'afk_sleep') {
      if (this.busyState === 'idle') {
        this.enterAfkIdlePose(false);
      }
      return;
    }

    if (prevContext !== nextContext) {
      if (this.busyState === 'idle') {
        this.onAmbientContextChanged(nextContext);
      } else if (
        this.busyState === 'ambient' &&
        this.ambientHoldTimer !== null &&
        this.activeAmbientContext !== nextContext
      ) {
        // User left the previous work app while we are holding a work pose — smoothly wind down after a short dwell
        this.scheduleContextDwell(nextContext, true);
      }
    }
  }

  /** Handle Host Pomodoro state & focus/break completion celebrations (P2). */
  handlePomodoro(snapshot: PomodoroSnapshot, eventType?: string | null): void {
    const prevContext = this.getCurrentAmbientContext();
    this.latestPomodoro = snapshot;
    this.pomoFocusActive = snapshot.running && !snapshot.paused && snapshot.phase === 'focus';
    if (this.dndHidden || this.paused) return;

    const canAnimate =
      this.edgeDock === 'none' &&
      this.busyState !== 'drag' &&
      this.busyState !== 'fall' &&
      this.busyState !== 'land';

    let eventAnimated = false;
    if (eventType === 'focus_start') {
      const text = this.line('pomo_focus_start');
      if (canAnimate && !this.hasLiveWork()) {
        void this.playOnce(this.pickPool('pomo_focus_start', EVENT_ACTION_POOLS.pomo_focus_start), text, 3800);
        eventAnimated = true;
      } else {
        this.cb.onBubble(text, 3800);
      }
    } else if (eventType === 'focus_done') {
      const text = this.line('pomo_focus_done');
      if (canAnimate) {
        this.playAiEvent(this.pickPool('pomo_focus_done', EVENT_ACTION_POOLS.pomo_focus_done), text, 5000);
        eventAnimated = true;
      } else {
        this.cb.onBubble(text, 5000);
      }
    } else if (eventType === 'break_done') {
      const text = this.line('pomo_break_done');
      if (canAnimate && !this.hasLiveWork()) {
        this.playAiEvent(this.pickPool('pomo_break_done', EVENT_ACTION_POOLS.pomo_break_done), text, 4200);
        eventAnimated = true;
      } else {
        this.cb.onBubble(text, 4200);
      }
    }

    const nextContext = this.getCurrentAmbientContext();
    if (!eventAnimated && canAnimate && !this.hasLiveWork() && prevContext !== nextContext && this.busyState === 'idle') {
      this.scheduleNextAmbient();
    }
  }

  getEdgeDock(): EdgeDock {
    return this.edgeDock;
  }

  setEdgeDock(side: EdgeDock): void {
    if (this.edgeDock === side) return;
    this.stopMotion();
    this.edgeDock = side;
    this.cb.onEdgeDockChange(side);
    postToHost({ type: 'dockEdge', side });

    if (side === 'none') {
      this.engine.setHidden(false);
      this.busyState = 'idle';
      this.currentWorkActionId = null;
      this.currentWorkActivity = null;
      if (this.hasLiveWork()) {
        this.syncLiveWorkAnimation();
      } else {
        void this.playOnce(
          this.pickPool('edge_return', EVENT_ACTION_POOLS.edge_return),
          this.line('edge_return'),
          2400,
        );
      }
    } else {
      this.engine.setHidden(true);
      this.busyState = 'idle';
      this.currentWorkActionId = null;
      this.currentWorkActivity = null;
      this.cb.onBubble(this.line('edge_dock'), 2600);
    }
    this.reportStatus();
  }

  /** Receive multi-engine monitor snapshots and discrete transition events from C# host. */
  handleMonitorSnapshot(snapshot: MultiEngineHubSnapshot): void {
    this.latestHub = snapshot;

    // 1. Process discrete high-priority edge events (P1)
    if (snapshot.events && snapshot.events.length > 0) {
      this.handleMonitorEvents(snapshot.events);
    }

    // 2. Continuously sync work animation when not preempted by P0 physics / click / pet / manual / event
    if (this.paused || this.edgeDock !== 'none') return;
    if (this.busyState === 'drag' || this.busyState === 'fall' || this.busyState === 'land') return;
    if (this.busyState === 'click' || this.busyState === 'pet' || this.busyState === 'manual' || this.busyState === 'ai_event') return;

    this.syncLiveWorkAnimation();
  }

  /** On-demand 6-tier quota purse performance (from HUD click or tray menu). */
  triggerQuotaCheck(engineId?: string): void {
    const eng = this.pickQuotaEngine(engineId);
    if (!eng || eng.quotaTier == null || eng.limitingQuota == null) {
      this.cb.onBubble('当前还没有检测到带剩余百分比的配额桶（可查看各引擎 Token 与状态）~', 3400);
      return;
    }

    const tier = Math.max(0, Math.min(5, eng.quotaTier));
    const actionId = QUOTA_ACTIONS[tier] ?? 'quota_normal';
    const pct = Math.round(eng.limitingQuota * 100);
    const bubble = this.line(QUOTA_LINE_CAT[tier], {
      engine: eng.shortName,
      percent: pct,
    });

    if (this.edgeDock !== 'none') {
      this.cb.onBubble(bubble, 3600);
      return;
    }
    if (this.busyState === 'drag' || this.busyState === 'fall') {
      this.cb.onBubble(bubble, 3600);
      return;
    }

    this.playAiEvent(actionId, bubble, 3800);
  }

  /** User poked the pet body (without dragging). */
  handleClick(): void {
    if (this.edgeDock !== 'none') {
      this.setEdgeDock('none');
      return;
    }
    if (this.busyState === 'drag' || this.busyState === 'fall') return;

    this.clearAfkStateOnInteraction();
    this.petTimes = [];
    this.stopMotion();
    this.currentWorkActionId = null;
    const now = Date.now();
    this.clickTimes = this.clickTimes.filter((t) => now - t < 4500);
    this.clickTimes.push(now);
    const tier = Math.min(4, this.clickTimes.length);
    if (tier >= 3) {
      this.lastPokeAngryAt = now;
    }

    let actionId: string;
    if (tier === 1) {
      actionId = this.pickPool('click_1', EVENT_ACTION_POOLS.click_1);
    } else if (tier === 2) {
      actionId = this.pickPool('click_2', EVENT_ACTION_POOLS.click_2);
    } else if (tier === 3) {
      actionId = this.pickPool('click_3', EVENT_ACTION_POOLS.click_3);
    } else {
      actionId = this.pickPool('click_4', EVENT_ACTION_POOLS.click_4);
    }

    const cat = `click_${tier}` as LineCategory;
    this.busyState = 'click';
    this.cb.onBubble(this.line(cat), 2800);
    void this.engine.play(actionId, {
      mode: 'once',
      flipped: false,
      onComplete: () => this.returnToIdleOrWork(),
    });
    this.reportStatus();
  }

  /** User petted Hakimi (via head click, head hover-stroke, or quick action). */
  handlePet(source: 'click' | 'stroke' | 'menu' = 'click'): void {
    if (this.edgeDock !== 'none') {
      if (source === 'click') {
        this.setEdgeDock('none');
      }
      return;
    }
    if (this.dndHidden) return;
    if (this.busyState === 'drag' || this.busyState === 'fall') return;
    if (
      source === 'stroke' &&
      (this.paused ||
        this.busyState === 'patrol' ||
        this.busyState === 'manual' ||
        this.busyState === 'ai_event' ||
        this.busyState === 'land')
    ) {
      return;
    }

    this.clearAfkStateOnInteraction();
    const now = Date.now();
    const wasUpset = this.clickTimes.length >= 3 && now - this.lastPokeAngryAt < 10_000;
    this.clickTimes = [];
    this.lastPokeAngryAt = 0;

    this.petTimes = this.petTimes.filter((t) => now - t < 7500);
    this.petTimes.push(now);
    const petCount = this.petTimes.length;

    let tier: 1 | 2 | 3;
    let cat: LineCategory;
    let actionId: string;
    if (wasUpset) {
      tier = 1;
      cat = 'pet_coax';
      actionId = this.pickPool('pet_coax', EVENT_ACTION_POOLS.pet_coax);
    } else if (petCount <= 1) {
      tier = 1;
      cat = 'pet_1';
      actionId = this.pickPool('pet_1', EVENT_ACTION_POOLS.pet_1);
    } else if (petCount <= 3) {
      tier = 2;
      cat = 'pet_2';
      actionId = this.pickPool('pet_2', EVENT_ACTION_POOLS.pet_2);
    } else {
      tier = 3;
      cat = 'pet_3';
      actionId = this.pickPool('pet_3', EVENT_ACTION_POOLS.pet_3);
    }

    this.cb.onBubble(this.line(cat), 3200);
    this.cb.onPetVisual?.(tier, wasUpset);

    if (this.paused) {
      return;
    }

    // If already playing the same Live2D pet pose, refresh its duration & trigger a tactile micro-gesture
    if (this.busyState === 'pet' && this.engine.getCurrentActionId() === actionId && actionId.startsWith('rig_')) {
      this.engine.refreshPuppetDuration();
      const gestures = ['squish', 'earFlick', 'earFlickL', 'tailSwish'] as const;
      this.engine.triggerPuppetGesture(gestures[Math.floor(Math.random() * gestures.length)]);
      return;
    }

    this.stopMotion();
    this.currentWorkActionId = null;
    this.busyState = 'pet';
    void this.engine.play(actionId, {
      mode: 'once',
      flipped: false,
      onComplete: () => this.returnToIdleOrWork(),
    });
    this.reportStatus();
  }

  /** Subtle Live2D tactile micro-reaction while user keeps stroking during cooldown. */
  pulsePetReaction(): void {
    if (this.paused || this.dndHidden || this.edgeDock !== 'none') return;
    if (this.busyState !== 'pet') return;
    const gestures = ['earFlick', 'earFlickL', 'squish'] as const;
    if (this.engine.triggerPuppetGesture(gestures[Math.floor(Math.random() * gestures.length)])) {
      this.engine.refreshPuppetDuration();
    }
  }

  /** Whether the pet is currently mid-air in a throw/bounce or gravity fall. */
  isFlying(): boolean {
    return this.busyState === 'fall';
  }

  /** Called when the native Win32 drag controller crosses the move threshold or catches mid-flight. */
  handleNativeDragStart(): void {
    if (this.edgeDock !== 'none') {
      this.edgeDock = 'none';
      this.cb.onEdgeDockChange('none');
      this.engine.setHidden(false);
    }
    this.stopMotion();
    this.currentWorkActionId = null;
    this.busyState = 'drag';
    this.cb.onBubble(null);
    void this.engine.play('drag_hover', { mode: 'hold', flipped: false });
    this.reportStatus();
  }

  /** Drive subtle pendulum sway on the pet canvas while dragging horizontally. */
  updateDragVelocity(vxPhysical: number, dpiOverride?: number): void {
    if (this.busyState !== 'drag') return;
    const dpi = Math.max(0.5, dpiOverride || this.geometry?.dpiScale || 1);
    const vxCss = vxPhysical / dpi;
    this.dragTiltTargetDeg = Math.max(-16, Math.min(16, vxCss * 0.011));
    this.dragLastMoveTs = performance.now();

    if (!this.dragTiltRaf) {
      let lastTs = this.dragLastMoveTs;
      const tick = (now: number) => {
        if (this.busyState !== 'drag') {
          this.dragTiltRaf = 0;
          return;
        }
        const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
        lastTs = now;
        if (now - this.dragLastMoveTs > 90) {
          this.dragTiltTargetDeg = 0;
        }
        const lerp = 1 - Math.exp(-14 * dt);
        this.dragTiltDeg += (this.dragTiltTargetDeg - this.dragTiltDeg) * lerp;
        if (Math.abs(this.dragTiltDeg) < 0.08 && Math.abs(this.dragTiltTargetDeg) < 0.08) {
          this.dragTiltDeg = 0;
          this.dragTiltRaf = 0;
          this.cb.onPhysicsTransform?.('');
          return;
        }
        this.applyPhysicsTransform(this.dragTiltDeg, 1, 1);
        this.dragTiltRaf = requestAnimationFrame(tick);
      };
      this.dragTiltRaf = requestAnimationFrame(tick);
    }
  }

  /** Calm drop released from native drag (no fling velocity and not docked to edge). */
  handleNativeDragDrop(): void {
    if (this.busyState !== 'drag' && this.busyState !== 'fall') return;
    this.stopMotion();
    if (this.gravityEnabled && this.startFallIfAboveTaskbar()) {
      return;
    }
    this.engine.releaseHold(() => this.returnToIdleOrWork());
  }

  /** Native drag or throw aborted (e.g., Esc, fullscreen DND, resetPosition). */
  handleNativeDragCancel(): void {
    if (this.busyState !== 'drag' && this.busyState !== 'fall') return;
    this.stopMotion();
    if (this.edgeDock === 'none') {
      this.engine.releaseHold(() => this.returnToIdleOrWork());
    }
  }

  /** Native C# host started high-fps Win32 throw & bounce simulation; drive visual tilt/squash only. */
  handleNativeThrowStart(vxPhysical: number, dpiScale: number, gravityEnabled: boolean): void {
    if (this.dragTiltRaf) {
      cancelAnimationFrame(this.dragTiltRaf);
      this.dragTiltRaf = 0;
    }
    if (this.fallRaf) {
      cancelAnimationFrame(this.fallRaf);
      this.fallRaf = 0;
    }
    this.gravityEnabled = gravityEnabled;
    this.busyState = 'fall';
    this.currentWorkActionId = null;
    this.throwVisualVx = vxPhysical;
    this.throwVisualDpi = Math.max(0.5, dpiScale || this.geometry?.dpiScale || 1);
    this.throwSquashX = 1;
    this.throwSquashY = 1;
    this.lastBounceBubbleTs = 0;

    void this.engine.preload('land_squash');
    void this.engine.preload('react_startled');
    void this.engine.preload('rig_dizzy');

    this.cb.onBubble(this.line('throw_launch'), 2200);
    this.reportStatus();
    this.ensureThrowVisualLoop();
  }

  /** Native host hit a monitor work-area boundary; apply elastic squash-and-stretch & bounce reaction. */
  handleNativeThrowBounce(axis: 'x' | 'y', intensity: number, vxPhysical: number, dpiScale: number): void {
    if (this.busyState !== 'fall') return;
    this.throwVisualVx = vxPhysical;
    this.throwVisualDpi = Math.max(0.5, dpiScale || this.throwVisualDpi);

    const clampedIntensity = Math.max(0, Math.min(1, intensity));
    if (axis === 'x') {
      const amp = 0.08 + 0.14 * clampedIntensity;
      this.throwSquashX = Math.min(this.throwSquashX, 1 - amp);
      this.throwSquashY = Math.max(this.throwSquashY, 1 + amp * 0.85);
    } else {
      const amp = 0.08 + 0.15 * clampedIntensity;
      this.throwSquashX = Math.max(this.throwSquashX, 1 + amp * 0.85);
      this.throwSquashY = Math.min(this.throwSquashY, 1 - amp);
    }

    const now = performance.now();
    if (clampedIntensity >= 0.2 && now - this.lastBounceBubbleTs >= 600) {
      this.lastBounceBubbleTs = now;
      this.cb.onBubble(this.line('throw_bounce'), 1700);
    }
    this.ensureThrowVisualLoop();
  }

  /** Native host finished throw/bounce simulation and synced final geometry. */
  handleNativeThrowEnd(totalBounceCount: number, strongBounceCount: number, gravityEnabled: boolean): void {
    if (this.throwVisualRaf) {
      cancelAnimationFrame(this.throwVisualRaf);
      this.throwVisualRaf = 0;
    }
    this.resetPhysicsTransform();
    this.gravityEnabled = gravityEnabled;
    if (this.busyState !== 'fall') return;
    this.finishThrow(totalBounceCount, strongBounceCount);
  }

  /** Play outfit/showcase rotation when switching theme color (if idle). */
  playThemeSwitch(themeLabel: string): void {
    const line = `换上「${themeLabel}」配色啦，好看吗喵~`;
    if (this.busyState === 'idle' && !this.paused && this.edgeDock === 'none') {
      void this.playOnce(this.pickPool('theme_switch', EVENT_ACTION_POOLS.theme_switch), line, 3200);
    } else {
      this.cb.onBubble(line, 2600);
    }
  }

  /** Play any specific action on demand (from tray menu, context panel, or preview). */
  async playManual(actionId: string, bubble?: string): Promise<void> {
    if (this.edgeDock !== 'none') {
      this.setEdgeDock('none');
    }
    if (this.busyState === 'fall' || this.busyState === 'drag') {
      postToHost({ type: 'cancelPhysics' });
    }
    this.stopMotion();
    this.currentWorkActionId = null;
    this.busyState = 'manual';
    const seq = ++this.manualSeq;
    if (bubble) this.cb.onBubble(bubble, 3200);
    const ok = await this.engine.play(actionId, {
      mode: 'once',
      flipped: false,
      onComplete: () => {
        if (seq === this.manualSeq) this.returnToIdleOrWork();
      },
    });
    if (seq !== this.manualSeq) return;
    if (!ok) {
      this.returnToIdleOrWork();
    } else {
      this.reportStatus();
    }
  }

  /**
   * Start a desktop stroll/float patrol.
   * - Ambient patrols (`manual = false`) quietly yield to live work, clicks, Pomodoro focus, AFK, or edge dock.
   * - User-triggered patrols (`manual = true`) give clear feedback if paused, auto-undock from edge peek,
   *   await sprite decode before sliding (no frozen idle-frame glide), scale speed/distance by DPI,
   *   never silently fail near corners, and stroll a lively 2-leg loop when screen width allows.
   */
  startPatrol(manual = false): void {
    if (this.dndHidden || !this.geometry) return;
    if (this.paused) {
      if (manual) {
        this.cb.onBubble('动画已暂停，先取消暂停才能出去逛逛喵~', 2600);
      }
      return;
    }
    if (this.busyState === 'drag') return;

    if (!manual) {
      if (this.edgeDock !== 'none') return;
      if (this.busyState !== 'idle' && this.busyState !== 'ambient') return;
      if (this.hasLiveWork() || this.pomoFocusActive || this.isAfkSleeping) return;
    } else {
      if (this.busyState === 'fall') {
        postToHost({ type: 'cancelPhysics' });
      }
      if (this.edgeDock !== 'none') {
        this.stopMotion();
        const seq = ++this.patrolSeq;
        this.edgeDock = 'none';
        this.cb.onEdgeDockChange('none');
        this.engine.setHidden(false);
        postToHost({ type: 'dockEdge', side: 'none' });
        this.patrolPauseTimer = window.setTimeout(() => {
          this.patrolPauseTimer = null;
          if (seq !== this.patrolSeq || this.edgeDock !== 'none' || this.paused || this.dndHidden) return;
          this.beginPatrolRoute(true, seq);
        }, 90);
        return;
      }
    }

    this.beginPatrolRoute(manual);
  }

  private beginPatrolRoute(manual: boolean, existingSeq?: number): void {
    const baseG = this.geometry;
    if (!baseG) return;

    const dpi = Math.max(0.5, baseG.dpiScale || 1);
    const scale = Math.max(0.4, Math.min(1.4, this.engine.getScale() || 0.82));
    const petCenterOffset = Math.round(560 * dpi);
    const margin = Math.max(Math.round(56 * dpi), Math.round(98 * scale * dpi));
    const minX = baseG.workLeft - petCenterOffset + margin;
    const maxX = baseG.workRight - petCenterOffset - margin;
    const spanX = maxX - minX;
    if (spanX < Math.round(60 * dpi)) {
      if (manual) {
        this.cb.onBubble('当前屏幕空间太窄啦，施展不开腿脚喵~', 2400);
      }
      return;
    }

    if (existingSeq === undefined) {
      this.stopMotion();
    }
    const seq = existingSeq ?? ++this.patrolSeq;
    this.currentWorkActionId = null;
    this.busyState = 'patrol';

    const footOffset = Math.round(this.engine.getAnchor().y * dpi);
    const bodyHeight = Math.max(Math.round(135 * dpi), Math.round(308 * scale * dpi));
    const minY = baseG.workTop - (footOffset - bodyHeight);
    const maxY = baseG.workBottom - footOffset;
    const totalLegs = manual && spanX >= Math.round(420 * dpi) ? 2 : 1;

    if (manual) {
      this.cb.onBubble(this.line('patrol_start'), 2600);
    }

    const runLeg = async (legIdx: number, preferredDir: 1 | -1 | null): Promise<void> => {
      if (seq !== this.patrolSeq || this.busyState !== 'patrol') return;
      const g = this.geometry ?? baseG;
      const startX = g.winX;
      const clampedStartX = Math.max(minX, Math.min(maxX, startX));
      const roomLeft = Math.max(0, clampedStartX - minX);
      const roomRight = Math.max(0, maxX - clampedStartX);
      const minStep = Math.min(spanX * 0.42, 110 * dpi);

      let dir: 1 | -1;
      if (preferredDir !== null && (preferredDir > 0 ? roomRight : roomLeft) >= minStep) {
        dir = preferredDir;
      } else if (roomRight >= minStep && roomLeft >= minStep) {
        const goRight = roomRight > roomLeft ? Math.random() < 0.72 : Math.random() < 0.28;
        dir = goRight ? 1 : -1;
      } else {
        dir = roomRight >= roomLeft ? 1 : -1;
      }

      const avail = dir > 0 ? Math.max(0, maxX - startX) : Math.max(0, startX - minX);
      if (avail < 28 * dpi) {
        this.finishPatrol(seq, manual, legIdx > 0);
        return;
      }

      const desiredDist =
        legIdx === 0
          ? (manual ? 280 + Math.random() * 280 : 190 + Math.random() * 210) * dpi
          : (210 + Math.random() * 260) * dpi;
      const dist = Math.min(avail, Math.max(minStep, desiredDist));
      const targetX = Math.max(minX, Math.min(maxX, Math.round(startX + dir * dist)));
      const totalDx = Math.abs(targetX - startX);
      if (totalDx < 16) {
        this.finishPatrol(seq, manual, legIdx > 0);
        return;
      }

      const patrolAction = this.pickPool('patrol', EVENT_ACTION_POOLS.patrol);
      const flip = dir > 0;
      const baseSpeedPxPerSec =
        (patrolAction === 'patrol_run' ? 124 : patrolAction === 'patrol_float' ? 82 : 74) * dpi;

      // Wait for sprite sheet decode before sliding the window so the pet never glides in an idle pose
      const ok = await this.engine.play(patrolAction, { mode: 'hold', flipped: flip });
      if (seq !== this.patrolSeq || this.busyState !== 'patrol') return;
      if (!ok) {
        this.returnToIdleOrWork();
        return;
      }
      this.reportStatus();

      let posX = startX;
      let baseY = Math.max(minY, Math.min(maxY, g.winY));
      const safeMinY = minY + Math.min(16 * dpi, Math.max(0, (maxY - minY) * 0.15));
      const safeMaxY = maxY - Math.min(16 * dpi, Math.max(0, (maxY - minY) * 0.15));
      const floatTargetY =
        !this.gravityEnabled && manual && safeMaxY > safeMinY
          ? Math.max(safeMinY, Math.min(safeMaxY, baseY + (Math.random() - 0.5) * 140 * dpi))
          : baseY;
      const startBaseY = baseY;
      const bobAmp = patrolAction === 'patrol_float' ? 13 * dpi : 0;
      let elapsedSec = 0;
      let lastSentX = Math.round(posX);
      let lastSentY = Math.round(baseY);
      let lastTs = performance.now();

      const step = (now: number) => {
        if (seq !== this.patrolSeq || this.busyState !== 'patrol') return;
        const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
        lastTs = now;
        const speedScale = this.engine.getPlaybackSpeed();
        elapsedSec += dt * speedScale;

        posX += dir * baseSpeedPxPerSec * speedScale * dt;
        const arrived = dir > 0 ? posX >= targetX : posX <= targetX;
        const clampedX = Math.max(minX, Math.min(maxX, Math.round(arrived ? targetX : posX)));
        const progress = Math.max(0, Math.min(1, Math.abs(clampedX - startX) / totalDx));

        let nextY: number;
        if (this.gravityEnabled) {
          // Smoothly descend to taskbar if starting slightly airborne (no instant snap)
          if (baseY < maxY) {
            baseY = Math.min(maxY, baseY + 520 * dpi * dt);
          } else {
            baseY = maxY;
          }
          nextY = Math.round(baseY);
        } else {
          const smoothT = progress * progress * (3 - 2 * progress);
          baseY = startBaseY + (floatTargetY - startBaseY) * smoothT;
          const bob = bobAmp > 0 ? Math.sin(elapsedSec * 2.8) * bobAmp * Math.sin(progress * Math.PI) : 0;
          nextY = Math.max(minY, Math.min(maxY, Math.round(baseY + bob)));
        }

        if (this.geometry) {
          this.geometry = { ...this.geometry, winX: clampedX, winY: nextY };
        }

        if (arrived) {
          this.patrolRaf = 0;
          postToHost({ type: 'moveWindow', x: clampedX, y: nextY });
          if (legIdx + 1 < totalLegs) {
            this.patrolPauseTimer = window.setTimeout(() => {
              this.patrolPauseTimer = null;
              void runLeg(legIdx + 1, (dir > 0 ? -1 : 1) as 1 | -1);
            }, 460);
          } else {
            this.finishPatrol(seq, manual, true);
          }
          return;
        }

        if (clampedX !== lastSentX || nextY !== lastSentY) {
          lastSentX = clampedX;
          lastSentY = nextY;
          postToHost({ type: 'moveWindow', x: clampedX, y: nextY, silent: true });
        }
        this.patrolRaf = requestAnimationFrame(step);
      };

      this.patrolRaf = requestAnimationFrame(step);
    };

    void runLeg(0, null);
  }

  private finishPatrol(seq: number, manual: boolean, moved: boolean): void {
    if (seq !== this.patrolSeq || this.busyState !== 'patrol') return;
    if (manual && moved && Math.random() < 0.7) {
      this.cb.onBubble(this.line('patrol_done'), 2400);
    }
    this.engine.releaseHold(() => {
      if (seq === this.patrolSeq && this.busyState === 'patrol') {
        this.returnToIdleOrWork();
      }
    });
  }

  private handleMonitorEvents(events: MonitorEvent[]): void {
    // Prioritize most impactful event in batch
    const priorityOf = (t: MonitorEvent['type']): number => {
      switch (t) {
        case 'waiting_user':
          return 100;
        case 'turn_error':
          return 95;
        case 'turn_complete':
          return 90;
        case 'quota_drop':
          return 85;
        case 'quota_refilled':
          return 80;
        case 'high_token':
          return 75;
        case 'compacting':
          return 70;
        case 'quota_reset_soon':
          return 65;
        case 'turn_start':
          return 50;
        default:
          return 10;
      }
    };

    const top = [...events].sort((a, b) => priorityOf(b.type) - priorityOf(a.type))[0];
    if (!top) return;

    const canAnimate =
      !this.paused &&
      this.edgeDock === 'none' &&
      this.busyState !== 'drag' &&
      this.busyState !== 'fall' &&
      this.busyState !== 'land';

    const pct = top.remaining != null ? Math.round(top.remaining * 100) : null;

    switch (top.type) {
      case 'waiting_user': {
        const text =
          top.bubble || this.line('waiting_user', { engine: top.engineName, title: top.title });
        if (canAnimate) {
          this.playAiEvent(this.pickPool('waiting_user', EVENT_ACTION_POOLS.waiting_user), text, 4200);
        } else {
          this.cb.onBubble(text, 4200);
        }
        break;
      }

      case 'turn_complete': {
        const text =
          top.bubble || this.line('turn_complete', { engine: top.engineName, title: top.title });
        if (canAnimate) {
          this.playAiEvent(this.pickPool('turn_complete', EVENT_ACTION_POOLS.turn_complete), text, 4200);
        } else {
          this.cb.onBubble(text, 4200);
        }
        break;
      }

      case 'turn_error': {
        const text =
          top.bubble || this.line('turn_error', { engine: top.engineName, title: top.title });
        if (canAnimate) {
          this.playAiEvent(this.pickPool('turn_error', EVENT_ACTION_POOLS.turn_error), text, 4200);
        } else {
          this.cb.onBubble(text, 4200);
        }
        break;
      }

      case 'quota_drop': {
        const tier = Math.max(0, Math.min(5, top.quotaTier ?? 2));
        const text = this.line(QUOTA_LINE_CAT[tier], {
          engine: top.engineName,
          percent: pct ?? '',
        });
        const actionId = QUOTA_ACTIONS[tier] ?? 'quota_low';
        if (canAnimate && this.busyState !== 'ai_working') {
          this.playAiEvent(actionId, text, 4200);
        } else {
          this.cb.onBubble(text, 4200);
        }
        break;
      }

      case 'quota_refilled': {
        const text = this.line('quota_refilled', {
          engine: top.engineName,
          percent: pct ?? 100,
        });
        if (canAnimate && this.busyState !== 'ai_working') {
          this.playAiEvent(this.pickPool('quota_refilled', EVENT_ACTION_POOLS.quota_refilled), text, 4200);
        } else {
          this.cb.onBubble(text, 4200);
        }
        break;
      }

      case 'quota_reset_soon': {
        const text = this.line('quota_reset_soon', {
          engine: top.engineName,
          reset: formatDurationZh(top.resetInMs),
        });
        this.cb.onBubble(text, 4500);
        break;
      }

      case 'high_token': {
        const text = this.line('high_token', {
          engine: top.engineName,
          tokens: top.tokens ?? '',
        });
        if (canAnimate) {
          this.playAiEvent(this.pickPool('high_token', EVENT_ACTION_POOLS.high_token), text, 3800);
        } else {
          this.cb.onBubble(text, 3800);
        }
        break;
      }

      case 'compacting': {
        const text = this.line('compacting', { engine: top.engineName });
        if (canAnimate) {
          this.playAiEvent(this.pickPool('compacting', EVENT_ACTION_POOLS.compacting), text, 3600);
        } else {
          this.cb.onBubble(text, 3600);
        }
        break;
      }

      case 'turn_start': {
        const text = this.line('turn_start', { engine: top.engineName, title: top.title });
        this.cb.onBubble(text, 2800);
        break;
      }
    }
  }

  private playAiEvent(actionId: string, bubble: string, bubbleMs = 3800): void {
    this.stopMotion();
    this.currentWorkActionId = null;
    this.busyState = 'ai_event';
    this.cb.onBubble(bubble, bubbleMs);
    void this.engine.play(actionId, {
      mode: 'once',
      flipped: false,
      onComplete: () => this.returnToIdleOrWork(),
    });
    this.reportStatus();
  }

  private hasLiveWork(): boolean {
    if (this.chatPhase !== 'idle') return true;
    if (!this.latestHub) return false;
    return WORKING_ACTIVITIES.has(this.latestHub.aggregateActivity);
  }

  private syncLiveWorkAnimation(): void {
    if (this.chatPhase !== 'idle') return;
    const hub = this.latestHub;
    if (!hub || !WORKING_ACTIVITIES.has(hub.aggregateActivity)) {
      // Transition cleanly out of held AI work animation via natural outro
      if (this.busyState === 'ai_working') {
        this.clearWorkRotateTimer();
        this.workPlaySeq += 1;
        this.currentWorkActivity = null;
        this.currentWorkActionId = null;
        this.engine.releaseHold(() => this.returnToIdleOrWork());
      }
      return;
    }

    const activity = hub.aggregateActivity;
    const enteringWork = this.busyState !== 'ai_working';
    if (enteringWork) {
      this.stopMotion();
      this.busyState = 'ai_working';
      this.startWorkAction(activity);
      return;
    }

    // Same sustained activity: keep current animation running and ensure hold rotation timer is armed
    if (this.currentWorkActivity === activity && this.currentWorkActionId) {
      this.clearWorkDwellTimer();
      if (this.workRotateTimer === null && this.supportsSmoothHold(this.currentWorkActionId)) {
        this.scheduleWorkRotate();
      }
      return;
    }

    // Urgent states switch immediately; non-urgent rapid tool hops respect minimum dwell to prevent flickering
    const elapsed = Date.now() - this.workActionStartedAt;
    if (this.isUrgentWorkActivity(activity) || elapsed >= MIN_WORK_ACTION_DWELL_MS) {
      this.startWorkAction(activity);
      return;
    }

    this.pendingWorkActivity = activity;
    if (this.workDwellTimer === null) {
      const waitMs = Math.max(180, MIN_WORK_ACTION_DWELL_MS - elapsed);
      this.workDwellTimer = window.setTimeout(() => {
        this.workDwellTimer = null;
        if (this.paused || this.dndHidden || this.edgeDock !== 'none') return;
        if (this.busyState !== 'ai_working' || this.chatPhase !== 'idle') return;
        const target = this.pendingWorkActivity ?? this.latestHub?.aggregateActivity ?? null;
        this.pendingWorkActivity = null;
        if (target && WORKING_ACTIVITIES.has(target) && target !== this.currentWorkActivity) {
          this.startWorkAction(target);
        }
      }, waitMs);
    }
  }

  private startWorkAction(activity: WorkActivity): void {
    this.clearWorkRotateTimer();
    this.clearWorkDwellTimer();
    const desiredAction = this.pickWorkAction(activity);
    const seq = ++this.workPlaySeq;
    const smoothHold = this.supportsSmoothHold(desiredAction);

    this.currentWorkActivity = activity;
    this.currentWorkActionId = desiredAction;
    this.workActionStartedAt = Date.now();

    if (smoothHold) {
      void this.engine
        .play(desiredAction, {
          mode: 'hold',
          flipped: false,
        })
        .then((ok) => {
          if (seq !== this.workPlaySeq || this.busyState !== 'ai_working') return;
          if (!ok) {
            this.returnToIdleOrWork();
            return;
          }
          this.reportStatus();
          this.scheduleWorkRotate();
        });
      return;
    }

    // One-shot work sprites (without loopRange) play one full smooth cycle then chain directly to the next work action
    void this.engine
      .play(desiredAction, {
        mode: 'once',
        flipped: false,
        onComplete: () => {
          if (seq !== this.workPlaySeq || this.busyState !== 'ai_working') return;
          if (this.paused || this.dndHidden || this.edgeDock !== 'none') return;
          const nextAct =
            this.chatPhase !== 'idle'
              ? this.chatPhase
              : (this.pendingWorkActivity ?? this.latestHub?.aggregateActivity ?? this.currentWorkActivity);
          if (nextAct && WORKING_ACTIVITIES.has(nextAct)) {
            this.startWorkAction(nextAct);
          } else {
            this.returnToIdleOrWork();
          }
        },
      })
      .then((ok) => {
        if (seq !== this.workPlaySeq || this.busyState !== 'ai_working') return;
        if (!ok) {
          this.returnToIdleOrWork();
          return;
        }
        this.reportStatus();
      });
  }

  /** Rotate to another fitting action inside the active work state's pool during long sessions. */
  private scheduleWorkRotate(): void {
    this.clearWorkRotateTimer();
    if (this.paused || this.dndHidden || this.edgeDock !== 'none') return;
    const delayMs = 11_500 + Math.random() * 6_500;
    this.workRotateTimer = window.setTimeout(() => {
      this.workRotateTimer = null;
      if (this.paused || this.dndHidden || this.edgeDock !== 'none') return;
      if (this.busyState !== 'ai_working' || !this.currentWorkActivity) return;

      const activity =
        this.chatPhase !== 'idle'
          ? this.chatPhase
          : (this.pendingWorkActivity ?? this.latestHub?.aggregateActivity ?? this.currentWorkActivity);
      if (!WORKING_ACTIVITIES.has(activity)) {
        this.returnToIdleOrWork();
        return;
      }

      const pool = buildWorkActionPool(activity, this.latestHub, this.hasAction);
      if (pool.length <= 1) return;

      this.startWorkAction(activity);
    }, delayMs);
  }

  private clearWorkRotateTimer(): void {
    if (this.workRotateTimer !== null) {
      window.clearTimeout(this.workRotateTimer);
      this.workRotateTimer = null;
    }
    this.clearWorkDwellTimer();
  }

  private clearWorkDwellTimer(): void {
    this.pendingWorkActivity = null;
    if (this.workDwellTimer !== null) {
      window.clearTimeout(this.workDwellTimer);
      this.workDwellTimer = null;
    }
  }

  private isUrgentWorkActivity(activity: WorkActivity): boolean {
    return activity === 'waiting' || activity === 'eating_token';
  }

  private hasAction = (id: string): boolean => Boolean(this.engine.getAction(id));

  private supportsSmoothHold(actionId: string): boolean {
    const act = this.engine.getAction(actionId);
    if (!act) return false;
    return act.kind === 'live2d' || Boolean(act.loop || act.loopRange);
  }

  private pickWorkAction(activity: WorkActivity): string {
    const pool = buildWorkActionPool(activity, this.latestHub, this.hasAction);
    return this.pickPool(`work:${activity}`, pool, this.currentWorkActionId ?? undefined);
  }

  /** Non-repeating bag-shuffle picker so consecutive entries in any state never duplicate. */
  private pickPool(key: string, pool: readonly string[], extraAvoid?: string): string {
    const available = this.engine.getManifest() ? pool.filter(this.hasAction) : [...pool];
    const effective = available.length > 0 ? available : pool;
    if (effective.length === 0) return 'idle_breathe';
    if (effective.length === 1) return effective[0];

    const validSet = new Set(effective);
    let bag = this.poolBags.get(key);
    if (bag) {
      bag = bag.filter((id) => validSet.has(id));
      this.poolBags.set(key, bag);
    }

    if (!bag || bag.length === 0) {
      const avoid = extraAvoid ?? this.lastPoolPick.get(key) ?? this.currentWorkActionId ?? undefined;
      bag = [...effective];
      for (let i = bag.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [bag[i], bag[j]] = [bag[j], bag[i]];
      }
      if (avoid && bag.length > 1 && bag[0] === avoid) {
        const swap = 1 + Math.floor(Math.random() * (bag.length - 1));
        [bag[0], bag[swap]] = [bag[swap], bag[0]];
      }
      this.poolBags.set(key, bag);
    }

    const chosen = bag.shift()!;
    this.lastPoolPick.set(key, chosen);
    return chosen;
  }

  private pickQuotaEngine(engineId?: string): EngineSnapshot | null {
    const hub = this.latestHub;
    if (!hub) return null;
    if (engineId) {
      const target = hub.engines.find((e) => e.id === engineId && e.quotaTier != null);
      if (target) return target;
    }
    if (hub.activeEngineId) {
      const active = hub.engines.find((e) => e.id === hub.activeEngineId && e.quotaTier != null);
      if (active) return active;
    }
    return (
      hub.engines
        .filter((e) => e.detected && e.quotaTier != null && e.limitingQuota != null)
        .sort((a, b) => (a.limitingQuota ?? 1) - (b.limitingQuota ?? 1))[0] ?? null
    );
  }

  private async playOnce(actionId: string, bubble?: string, bubbleMs = 3000): Promise<void> {
    this.clearAmbientHoldTimer();
    this.clearAfkRotateTimer();
    const seq = ++this.ambientSeq;
    this.busyState = 'ambient';
    this.activeAmbientContext = null;
    if (bubble) this.cb.onBubble(bubble, bubbleMs);
    const ok = await this.engine.play(actionId, {
      mode: 'once',
      flipped: false,
      onComplete: () => {
        if (seq === this.ambientSeq && this.busyState === 'ambient') {
          this.returnToIdleOrWork();
        }
      },
    });
    if (seq !== this.ambientSeq || this.busyState !== 'ambient') return;
    if (!ok) {
      this.returnToIdleOrWork();
      return;
    }
    this.reportStatus();
  }

  private async playAmbientAction(actionId: string, ctx: AmbientContext, holdMs: number): Promise<void> {
    this.clearAmbientHoldTimer();
    this.clearContextDwellTimer();
    const seq = ++this.ambientSeq;
    this.busyState = 'ambient';
    this.activeAmbientContext = ctx;

    if (holdMs > 0 && this.supportsSmoothHold(actionId)) {
      const ok = await this.engine.play(actionId, {
        mode: 'hold',
        flipped: false,
      });
      if (seq !== this.ambientSeq || this.busyState !== 'ambient') return;
      if (!ok) {
        this.returnToIdleOrWork();
        return;
      }
      this.reportStatus();
      this.ambientHoldTimer = window.setTimeout(() => {
        this.ambientHoldTimer = null;
        if (seq !== this.ambientSeq || this.busyState !== 'ambient') return;
        this.engine.releaseHold(() => {
          if (seq === this.ambientSeq && this.busyState === 'ambient') {
            this.returnToIdleOrWork();
          }
        });
      }, holdMs);
      return;
    }

    const ok = await this.engine.play(actionId, {
      mode: 'once',
      flipped: false,
      onComplete: () => {
        if (seq === this.ambientSeq && this.busyState === 'ambient') {
          this.returnToIdleOrWork();
        }
      },
    });
    if (seq !== this.ambientSeq || this.busyState !== 'ambient') return;
    if (!ok) {
      this.returnToIdleOrWork();
      return;
    }
    this.reportStatus();
  }

  private ensureThrowVisualLoop(): void {
    if (this.throwVisualRaf) return;
    let lastTs = performance.now();
    const step = (now: number) => {
      if (this.busyState !== 'fall') {
        this.throwVisualRaf = 0;
        return;
      }
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;

      const airDrag = this.gravityEnabled ? 0.32 : 0.92;
      this.throwVisualVx *= Math.exp(-airDrag * dt);
      const targetTilt = Math.max(-22, Math.min(22, (this.throwVisualVx / this.throwVisualDpi) * 0.009));
      this.dragTiltDeg += (targetTilt - this.dragTiltDeg) * (1 - Math.exp(-11 * dt));

      const squashDecay = Math.exp(-13 * dt);
      this.throwSquashX = 1 + (this.throwSquashX - 1) * squashDecay;
      this.throwSquashY = 1 + (this.throwSquashY - 1) * squashDecay;

      this.applyPhysicsTransform(this.dragTiltDeg, this.throwSquashX, this.throwSquashY);
      this.throwVisualRaf = requestAnimationFrame(step);
    };
    this.throwVisualRaf = requestAnimationFrame(step);
  }

  private finishThrow(totalBounceCount: number, strongBounceCount: number): void {
    if (strongBounceCount >= 2 || totalBounceCount >= 3) {
      this.busyState = 'land';
      this.cb.onBubble(this.line('throw_dizzy'), 2800);
      const dizzyAction = this.hasAction('rig_dizzy') ? 'rig_dizzy' : 'react_startled';
      void this.engine.play(dizzyAction, {
        mode: 'once',
        flipped: false,
        onComplete: () => this.returnToIdleOrWork(),
      });
      this.reportStatus();
      return;
    }

    if (this.gravityEnabled) {
      this.busyState = 'land';
      if (totalBounceCount > 0 || Math.random() < 0.6) {
        this.cb.onBubble(this.line('land'), 2200);
      }
      void this.engine.play('land_squash', {
        mode: 'once',
        flipped: false,
        onComplete: () => this.returnToIdleOrWork(),
      });
      this.reportStatus();
      return;
    }

    if (totalBounceCount >= 1) {
      this.busyState = 'land';
      void this.engine.play('react_startled', {
        mode: 'once',
        flipped: false,
        onComplete: () => this.returnToIdleOrWork(),
      });
      this.reportStatus();
      return;
    }

    this.engine.releaseHold(() => this.returnToIdleOrWork());
  }

  private applyPhysicsTransform(tiltDeg: number, scaleX: number, scaleY: number): void {
    if (Math.abs(tiltDeg) < 0.05 && Math.abs(scaleX - 1) < 0.002 && Math.abs(scaleY - 1) < 0.002) {
      this.cb.onPhysicsTransform?.('');
      return;
    }
    this.cb.onPhysicsTransform?.(
      `rotate(${tiltDeg.toFixed(2)}deg) scale(${scaleX.toFixed(3)}, ${scaleY.toFixed(3)})`,
    );
  }

  private resetPhysicsTransform(): void {
    this.dragTiltDeg = 0;
    this.dragTiltTargetDeg = 0;
    this.cb.onPhysicsTransform?.('');
  }

  private startFallIfAboveTaskbar(): boolean {
    const g = this.geometry;
    if (!g) return false;
    const groundY = this.computeGroundY(g);
    if (g.winY >= groundY - 4) {
      if (g.winY !== groundY) {
        postToHost({ type: 'moveWindow', x: g.winX, y: groundY });
      }
      return false;
    }

    this.busyState = 'fall';
    void this.engine.preload('land_squash');
    let curY = g.winY;
    let vy = 120;
    let lastTs = performance.now();

    const step = (now: number) => {
      if (this.busyState !== 'fall') return;
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;
      vy = Math.min(2200, vy + 2800 * dt);
      curY += vy * dt;

      if (curY >= groundY) {
        this.fallRaf = 0;
        postToHost({ type: 'moveWindow', x: this.geometry?.winX ?? g.winX, y: groundY });
        this.busyState = 'land';
        if (Math.random() < 0.45) {
          this.cb.onBubble(this.line('land'), 2000);
        }
        void this.engine.play('land_squash', {
          mode: 'once',
          flipped: false,
          onComplete: () => this.returnToIdleOrWork(),
        });
        this.reportStatus();
        return;
      }

      postToHost({ type: 'moveWindow', x: this.geometry?.winX ?? g.winX, y: Math.round(curY), silent: true });
      this.fallRaf = requestAnimationFrame(step);
    };
    this.fallRaf = requestAnimationFrame(step);
    return true;
  }

  private computeGroundY(g: WindowGeometry): number {
    const footOffsetPx = Math.round(this.engine.getAnchor().y * g.dpiScale);
    return g.workBottom - footOffsetPx;
  }

  private returnToIdleOrWork(): void {
    if (this.edgeDock !== 'none') return;
    if (!this.paused && !this.dndHidden && this.hasLiveWork()) {
      this.busyState = 'idle';
      this.activeAmbientContext = null;
      this.currentWorkActionId = null;
      if (this.chatPhase !== 'idle') {
        this.busyState = 'ai_working';
        this.startWorkAction(this.chatPhase);
      } else {
        this.syncLiveWorkAnimation();
      }
      return;
    }
    if (!this.paused && !this.dndHidden && !this.pomoFocusActive && (this.isAfkSleeping || this.latestSystemSense?.isAfk)) {
      this.isAfkSleeping = true;
      this.enterAfkIdlePose(false);
      return;
    }
    this.busyState = 'idle';
    this.activeAmbientContext = null;
    this.currentWorkActionId = null;
    this.currentWorkActivity = null;
    void this.engine.play('idle_breathe', { mode: 'loop', flipped: false });
    this.reportStatus();
    this.scheduleNextAmbient();
  }

  private resumeAutonomousBehavior(): void {
    if (this.edgeDock !== 'none') return;
    if (this.hasLiveWork()) {
      if (this.chatPhase !== 'idle') {
        this.busyState = 'ai_working';
        this.startWorkAction(this.chatPhase);
      } else {
        this.syncLiveWorkAnimation();
      }
      return;
    }
    if (!this.pomoFocusActive && (this.isAfkSleeping || this.latestSystemSense?.isAfk)) {
      this.isAfkSleeping = true;
      this.enterAfkIdlePose(false);
      return;
    }
    if (this.busyState === 'idle') {
      this.scheduleNextAmbient();
    }
  }

  private clearAfkStateOnInteraction(): void {
    this.isAfkSleeping = false;
    this.clearAfkRotateTimer();
    if (this.latestSystemSense?.isAfk) {
      this.latestSystemSense = { ...this.latestSystemSense, isAfk: false, idleSeconds: 0 };
    }
  }

  private getCurrentAmbientContext(): AmbientContext {
    return resolveAmbientContext({
      systemSense: this.latestSystemSense,
      pomodoro: this.latestPomodoro,
      isAfkSleeping: this.isAfkSleeping,
    });
  }

  private enterAfkIdlePose(showBubble: boolean, bubbleText?: string): void {
    this.stopMotion();
    this.isAfkSleeping = true;
    this.busyState = 'ambient';
    this.activeAmbientContext = 'afk_sleep';
    const seq = ++this.ambientSeq;

    const actionId = this.pickPool('afk_hold', AFK_HOLD_POOL, this.lastPlayedAmbientId ?? undefined);
    this.lastPlayedAmbientId = actionId;
    if (showBubble && bubbleText) {
      this.cb.onBubble(bubbleText, 3500);
    }

    void this.engine
      .play(actionId, { mode: 'hold', flipped: false })
      .then((ok) => {
        if (seq !== this.ambientSeq || this.busyState !== 'ambient' || !this.isAfkSleeping) return;
        if (!ok) {
          this.isAfkSleeping = false;
          this.returnToIdleOrWork();
          return;
        }
        this.reportStatus();
        this.scheduleNextAfkRotate(seq);
      });
  }

  private scheduleNextAfkRotate(seq: number): void {
    this.clearAfkRotateTimer();
    if (this.paused || this.dndHidden || this.edgeDock !== 'none' || !this.isAfkSleeping || this.hasLiveWork()) return;

    const timing = getAmbientTiming('afk_sleep');
    const delayMs = timing.minDelayMs + Math.random() * (timing.maxDelayMs - timing.minDelayMs);
    this.afkRotateTimer = window.setTimeout(() => {
      this.afkRotateTimer = null;
      if (
        this.paused ||
        this.dndHidden ||
        this.edgeDock !== 'none' ||
        !this.isAfkSleeping ||
        this.hasLiveWork() ||
        this.pomoFocusActive ||
        seq !== this.ambientSeq ||
        this.busyState !== 'ambient'
      ) {
        return;
      }

      // Alternate between subtle sleepy/bored one-shot interludes and switching restful nap poses
      if (Math.random() < 0.55) {
        this.playAfkInterlude();
      } else {
        this.enterAfkIdlePose(false);
      }
    }, delayMs);
  }

  private playAfkInterlude(): void {
    const seq = ++this.ambientSeq;
    this.busyState = 'ambient';
    this.activeAmbientContext = 'afk_sleep';
    const actionId = this.pickPool('afk_interlude', AFK_INTERLUDE_POOL, this.lastPlayedAmbientId ?? undefined);
    this.lastPlayedAmbientId = actionId;

    void this.engine
      .play(actionId, {
        mode: 'once',
        flipped: false,
        onComplete: () => {
          if (seq !== this.ambientSeq || this.busyState !== 'ambient') return;
          if (!this.paused && !this.dndHidden && !this.hasLiveWork() && !this.pomoFocusActive && this.isAfkSleeping) {
            this.enterAfkIdlePose(false);
          } else {
            this.returnToIdleOrWork();
          }
        },
      })
      .then((ok) => {
        if (seq !== this.ambientSeq || this.busyState !== 'ambient') return;
        if (!ok) {
          this.enterAfkIdlePose(false);
          return;
        }
        this.reportStatus();
      });
  }

  private onAmbientContextChanged(nextContext: AmbientContext): void {
    const canReactSoon = Date.now() - this.lastContextReactAt >= CONTEXT_REACT_COOLDOWN_MS;
    if (
      canReactSoon &&
      (isWorkAmbientContext(nextContext) ||
        nextContext === 'desktop' ||
        nextContext === 'light_idle' ||
        nextContext === 'pomo_break')
    ) {
      this.scheduleContextDwell(nextContext, false);
      return;
    }
    this.scheduleNextAmbient();
  }

  private scheduleContextDwell(targetContext: AmbientContext, releaseExistingHold: boolean): void {
    this.clearContextDwellTimer();
    const dwellMs = releaseExistingHold ? 2_400 : 2_800 + Math.random() * 1_200;
    this.contextDwellTimer = window.setTimeout(() => {
      this.contextDwellTimer = null;
      if (this.paused || this.dndHidden || this.edgeDock !== 'none' || this.hasLiveWork() || this.isAfkSleeping) {
        return;
      }
      if (this.getCurrentAmbientContext() !== targetContext) {
        return;
      }

      if (releaseExistingHold) {
        if (
          this.busyState === 'ambient' &&
          this.ambientHoldTimer !== null &&
          this.activeAmbientContext !== targetContext
        ) {
          this.clearAmbientHoldTimer();
          const seq = this.ambientSeq;
          this.engine.releaseHold(() => {
            if (seq === this.ambientSeq && this.busyState === 'ambient') {
              this.returnToIdleOrWork();
            }
          });
        }
        return;
      }

      if (this.busyState !== 'idle') return;
      this.lastContextReactAt = Date.now();
      if (this.ambientTimer !== null) {
        window.clearTimeout(this.ambientTimer);
        this.ambientTimer = null;
      }
      this.runAmbientForContext(targetContext, false);
    }, dwellMs);
  }

  private scheduleNextAmbient(): void {
    if (this.ambientTimer !== null) {
      window.clearTimeout(this.ambientTimer);
      this.ambientTimer = null;
    }
    if (this.paused || this.dndHidden || this.edgeDock !== 'none' || this.hasLiveWork()) return;

    const ctx = this.getCurrentAmbientContext();
    if (ctx === 'afk_sleep') {
      if (this.busyState === 'idle') this.enterAfkIdlePose(false);
      return;
    }

    const timing = getAmbientTiming(ctx);
    const delayMs = timing.minDelayMs + Math.random() * (timing.maxDelayMs - timing.minDelayMs);
    this.ambientTimer = window.setTimeout(() => {
      this.ambientTimer = null;
      if (
        this.paused ||
        this.dndHidden ||
        this.busyState !== 'idle' ||
        this.edgeDock !== 'none' ||
        this.hasLiveWork()
      ) {
        return;
      }

      const liveCtx = this.getCurrentAmbientContext();
      if (liveCtx === 'afk_sleep') {
        this.enterAfkIdlePose(false);
        return;
      }

      this.runAmbientForContext(liveCtx, true);
    }, delayMs);
  }

  private runAmbientForContext(ctx: AmbientContext, allowPatrol: boolean): void {
    const timing = getAmbientTiming(ctx);
    if (allowPatrol && timing.patrolChance > 0 && Math.random() < timing.patrolChance && this.geometry) {
      this.startPatrol();
      return;
    }

    const pool = buildAmbientPool(ctx, {
      now: new Date(),
      userBirthday: this.calendarUserBirthday,
      systemSense: this.latestSystemSense,
      hub: this.latestHub,
      hasAction: this.hasAction,
    });

    const nextId = this.pickPool(`ambient:${ctx}`, pool, this.lastPlayedAmbientId ?? undefined);
    this.lastPlayedAmbientId = nextId;

    let holdMs = 0;
    if (timing.holdSmoothMs && this.supportsSmoothHold(nextId)) {
      const [minHold, maxHold] = timing.holdSmoothMs;
      holdMs = minHold + Math.random() * (maxHold - minHold);
    }

    void this.playAmbientAction(nextId, ctx, holdMs);
  }

  private clearAmbientHoldTimer(): void {
    if (this.ambientHoldTimer !== null) {
      window.clearTimeout(this.ambientHoldTimer);
      this.ambientHoldTimer = null;
    }
  }

  private clearContextDwellTimer(): void {
    if (this.contextDwellTimer !== null) {
      window.clearTimeout(this.contextDwellTimer);
      this.contextDwellTimer = null;
    }
  }

  private clearAfkRotateTimer(): void {
    if (this.afkRotateTimer !== null) {
      window.clearTimeout(this.afkRotateTimer);
      this.afkRotateTimer = null;
    }
  }

  private stopMotion(): void {
    if (this.fallRaf) {
      cancelAnimationFrame(this.fallRaf);
      this.fallRaf = 0;
    }
    this.patrolSeq += 1;
    this.ambientSeq += 1;
    this.workPlaySeq += 1;
    this.activeAmbientContext = null;
    if (this.patrolRaf) {
      cancelAnimationFrame(this.patrolRaf);
      this.patrolRaf = 0;
    }
    if (this.patrolPauseTimer !== null) {
      window.clearTimeout(this.patrolPauseTimer);
      this.patrolPauseTimer = null;
    }
    if (this.dragTiltRaf) {
      cancelAnimationFrame(this.dragTiltRaf);
      this.dragTiltRaf = 0;
    }
    if (this.throwVisualRaf) {
      cancelAnimationFrame(this.throwVisualRaf);
      this.throwVisualRaf = 0;
    }
    this.throwVisualVx = 0;
    this.throwSquashX = 1;
    this.throwSquashY = 1;
    this.resetPhysicsTransform();
    if (this.ambientTimer !== null) {
      window.clearTimeout(this.ambientTimer);
      this.ambientTimer = null;
    }
    this.clearAmbientHoldTimer();
    this.clearContextDwellTimer();
    this.clearAfkRotateTimer();
    this.clearWorkRotateTimer();
  }

  private clearTimers(): void {
    this.stopMotion();
  }

  private reportStatus(): void {
    const id = this.engine.getCurrentActionId();
    const act = this.engine.getAction(id);
    this.cb.onActionChange?.(act?.name ?? id);
    postToHost({
      type: 'statusReport',
      actionId: id,
      actionName: act?.name ?? id,
      edgeDock: this.edgeDock,
      cachedCount: this.engine.getCachedCount(),
    });
  }
}
