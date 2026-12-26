import React, { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ChatterSettings,
  CustomPersonaConfig,
  EdgeDock,
  MultiEngineHubSnapshot,
  PersonaId,
  PomodoroSnapshot,
  ThemeId,
  UpdateAvailableInfo,
  WindowGeometry,
} from '../types';
import { SpriteEngine, type PetHitZone } from '../engine/SpriteEngine';
import { clampAnimationSpeed, DEFAULT_ANIMATION_SPEED } from '../engine/animationTiming';
import { PetDirector } from '../director/PetDirector';
import { DEFAULT_CUSTOM_PERSONA } from '../director/personas';
import { postToHost, subscribeHostMessages, uiAssetUrl } from '../bridge/hostBridge';
import { applyThemeToDocument, getThemePreset } from '../theme/themes';
import { computeEdgeMetrics, computeHeadHudTop, StatusHud } from './StatusHud';
import { PetContextMenu } from './PetContextMenu';
import './pet.css';

const CANVAS_OFFSET_X = 300;
const CANVAS_W = 520;
const CANVAS_H = 460;
const WEBGL_RECOVERY_STORAGE_KEY = 'hakimi_webgl_recovery_ts';
const WEBGL_RECOVERY_WINDOW_MS = 90_000;
const MAX_WEBGL_RELOADS_BEFORE_2D = 2;

function recordWebglRecoveryAndChooseFallback(): 'reload' | 'fallback2d' {
  const now = Date.now();
  let recent: number[] = [];
  try {
    const raw = window.sessionStorage.getItem(WEBGL_RECOVERY_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        recent = parsed.filter((t): t is number => typeof t === 'number' && now - t < WEBGL_RECOVERY_WINDOW_MS);
      }
    }
    recent.push(now);
    window.sessionStorage.setItem(WEBGL_RECOVERY_STORAGE_KEY, JSON.stringify(recent));
  } catch {
    return 'reload';
  }
  return recent.length > MAX_WEBGL_RELOADS_BEFORE_2D ? 'fallback2d' : 'reload';
}

interface PetParticle {
  id: number;
  symbol: string;
  x: number;
  y: number;
  dx: number;
  delayMs: number;
  size: number;
}

export const PetApp: React.FC = () => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<SpriteEngine | null>(null);
  const directorRef = useRef<PetDirector | null>(null);
  const geometryRef = useRef<WindowGeometry | null>(null);

  const [ready, setReady] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [bubble, setBubble] = useState<string | null>(null);
  const [edgeDock, setEdgeDock] = useState<EdgeDock>('none');
  const [edgeHover, setEdgeHover] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [hudVisible, setHudVisible] = useState(true);
  const [scale, setScale] = useState(0.82);
  const [animationSpeed, setAnimationSpeed] = useState(DEFAULT_ANIMATION_SPEED);
  const [persona, setPersona] = useState<PersonaId>('genki_default');
  const [customPersona, setCustomPersona] = useState<CustomPersonaConfig>(DEFAULT_CUSTOM_PERSONA);
  const [chatterSettings, setChatterSettings] = useState<ChatterSettings>({
    enabled: true,
    intervalMinutes: 4,
    roastMode: true,
    useAi: false,
  });
  const [themeId, setThemeId] = useState<ThemeId>('starlight_purple');
  const [customThemeColor, setCustomThemeColor] = useState('');
  const [gravityEnabled, setGravityEnabled] = useState(true);
  const [paused, setPaused] = useState(false);
  const [fullscreenDndEnabled, setFullscreenDndEnabled] = useState(true);
  const [autoStart, setAutoStart] = useState(false);
  const [followAntigravity, setFollowAntigravity] = useState(false);
  const [actionName, setActionName] = useState('待机呼吸');
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const [hoverZone, setHoverZone] = useState<PetHitZone>('none');
  const [petParticles, setPetParticles] = useState<PetParticle[]>([]);
  const [closeCardSignal, setCloseCardSignal] = useState(0);
  const [monitorSnapshot, setMonitorSnapshot] = useState<MultiEngineHubSnapshot | null>(null);
  const [pomodoroSnapshot, setPomodoroSnapshot] = useState<PomodoroSnapshot | null>(null);
  const [geometry, setGeometry] = useState<WindowGeometry | null>(null);
  const [updateAvailable, setUpdateAvailable] = useState<UpdateAvailableInfo>({
    hasUpdate: false,
    latestVersion: null,
  });

  const bubbleTimerRef = useRef<number | null>(null);
  const lastHitRef = useRef<boolean | null>(null);
  const draggingRef = useRef(false);
  const scaleRef = useRef(0.82);
  const contextMenuOpenRef = useRef(false);
  const hoverZoneRef = useRef<PetHitZone>('none');
  const lastGrabZoneRef = useRef<PetHitZone | 'edge' | null>(null);
  const particleSeqRef = useRef(0);
  const particleTimersRef = useRef<number[]>([]);
  const petStrokeRef = useRef({
    lastX: 0,
    lastY: 0,
    lastHeadTs: 0,
    dist: 0,
    dir: 0 as -1 | 0 | 1,
    segDx: 0,
    reversals: 0,
    lastTriggerTs: 0,
    lastPulseTs: 0,
  });

  const updateHoverZone = (next: PetHitZone) => {
    if (hoverZoneRef.current !== next) {
      hoverZoneRef.current = next;
      setHoverZone(next);
    }
  };

  const resetPetStroke = () => {
    const s = petStrokeRef.current;
    s.lastHeadTs = 0;
    s.dist = 0;
    s.dir = 0;
    s.segDx = 0;
    s.reversals = 0;
  };

  const spawnPetParticles = (tier: number, coaxed: boolean) => {
    const symbols = coaxed
      ? ['♡', '✦', '♪', '✿']
      : tier >= 3
        ? ['♥', '✦', '♡', '♪']
        : ['♡', '✦', '♪'];
    const count = coaxed || tier >= 3 ? 4 : 3;
    const baseTop = computeHeadHudTop(scaleRef.current) + 36;
    const batch: PetParticle[] = [];
    for (let i = 0; i < count; i += 1) {
      const id = ++particleSeqRef.current;
      const spread = (i - (count - 1) / 2) * 28 + (Math.random() - 0.5) * 14;
      batch.push({
        id,
        symbol: symbols[i % symbols.length],
        x: 560 + spread,
        y: baseTop + (Math.random() - 0.5) * 18,
        dx: (Math.random() - 0.5) * 22,
        delayMs: i * 85,
        size: 13 + Math.round(Math.random() * 5),
      });
    }
    const batchIds = new Set(batch.map((p) => p.id));
    setPetParticles((prev) => [...prev.slice(-10), ...batch]);
    const tid = window.setTimeout(() => {
      particleTimersRef.current = particleTimersRef.current.filter((t) => t !== tid);
      setPetParticles((prev) => prev.filter((p) => !batchIds.has(p.id)));
    }, 1250);
    particleTimersRef.current.push(tid);
  };

  const showBubble = (text: string | null, durationMs = 3000) => {
    if (bubbleTimerRef.current !== null) {
      window.clearTimeout(bubbleTimerRef.current);
      bubbleTimerRef.current = null;
    }
    setBubble(text);
    if (text && durationMs > 0) {
      bubbleTimerRef.current = window.setTimeout(() => {
        setBubble(null);
        bubbleTimerRef.current = null;
      }, durationMs);
    }
  };

  const isOverUiElement = (cssX: number, cssY: number): boolean => {
    const hitEls = document.querySelectorAll<HTMLElement>('[data-hit="true"]');
    for (const el of hitEls) {
      const r = el.getBoundingClientRect();
      if (cssX >= r.left && cssX <= r.right && cssY >= r.top && cssY <= r.bottom) {
        return true;
      }
    }
    return false;
  };

  const evaluateHit = (cssX: number, cssY: number): boolean => {
    if (draggingRef.current) return true;
    if (isOverUiElement(cssX, cssY)) return true;
    return engineRef.current?.isOpaqueAt(cssX - CANVAS_OFFSET_X, cssY) ?? false;
  };

  const trackHeadHover = (cssX: number, cssY: number, insideWindow: boolean) => {
    if (
      !insideWindow ||
      draggingRef.current ||
      contextMenuOpenRef.current ||
      directorRef.current?.isFlying() ||
      directorRef.current?.getEdgeDock() !== 'none' ||
      isOverUiElement(cssX, cssY)
    ) {
      updateHoverZone('none');
      resetPetStroke();
      return;
    }

    const zone = engineRef.current?.getHitZoneAt(cssX - CANVAS_OFFSET_X, cssY) ?? 'none';
    updateHoverZone(zone);

    const now = performance.now();
    const s = petStrokeRef.current;

    if (zone !== 'head') {
      // Allow a brief grace gap when sweeping across the valley between both cat ears
      if (s.lastHeadTs > 0 && now - s.lastHeadTs > 260) {
        resetPetStroke();
      }
      return;
    }

    if (s.lastHeadTs === 0 || now - s.lastHeadTs > 700) {
      s.lastX = cssX;
      s.lastY = cssY;
      s.lastHeadTs = now;
      s.dist = 0;
      s.dir = 0;
      s.segDx = 0;
      s.reversals = 0;
      return;
    }

    const dx = cssX - s.lastX;
    const dy = cssY - s.lastY;
    const step = Math.hypot(dx, dy);
    if (step < 2.2) {
      s.lastHeadTs = now;
      return;
    }
    if (step > 180) {
      s.lastX = cssX;
      s.lastY = cssY;
      s.lastHeadTs = now;
      return;
    }

    s.lastX = cssX;
    s.lastY = cssY;
    s.lastHeadTs = now;

    const sc = Math.max(0.55, Math.min(1.3, scaleRef.current || 0.82));
    const flipThreshold = 10 * sc;
    const triggerDist = 78 * sc;
    const singleFlipDist = 140 * sc;

    s.dist += Math.abs(dx) + Math.abs(dy) * 0.45;
    if (Math.abs(dx) >= 1.5) {
      const stepDir: -1 | 1 = dx > 0 ? 1 : -1;
      if (s.dir === 0) {
        s.segDx += dx;
        if (Math.abs(s.segDx) >= flipThreshold) {
          s.dir = s.segDx > 0 ? 1 : -1;
          s.segDx = 0;
        }
      } else if (stepDir === s.dir) {
        s.segDx = 0;
      } else {
        s.segDx += dx;
        if (Math.abs(s.segDx) >= flipThreshold) {
          s.dir = stepDir;
          s.segDx = 0;
          s.reversals += 1;
        }
      }
    }

    const readyToTrigger =
      (s.reversals >= 2 && s.dist >= triggerDist) ||
      (s.reversals >= 1 && s.dist >= singleFlipDist);
    if (!readyToTrigger) return;

    if (now - s.lastTriggerTs >= 1550) {
      s.lastTriggerTs = now;
      s.lastPulseTs = now;
      s.dist = 0;
      s.reversals = 0;
      s.dir = 0;
      s.segDx = 0;
      directorRef.current?.handlePet('stroke');
    } else if (now - s.lastPulseTs >= 480) {
      s.lastPulseTs = now;
      s.dist = 0;
      s.reversals = 0;
      directorRef.current?.pulsePetReaction();
    }
  };

  const reportHit = (hit: boolean) => {
    if (lastHitRef.current !== hit) {
      lastHitRef.current = hit;
      postToHost({ type: 'hitTest', hit });
    }
  };

  useEffect(() => {
    applyThemeToDocument(themeId, customThemeColor);
  }, [themeId, customThemeColor]);

  useEffect(() => {
    contextMenuOpenRef.current = contextMenuOpen;
    if (contextMenuOpen) {
      updateHoverZone('none');
      resetPetStroke();
    }
  }, [contextMenuOpen]);

  useEffect(() => {
    if (!contextMenuOpen) return;
    const onBlur = () => {
      // Keep menu open while the native OS <input type="color"> dialog is active
      if (document.activeElement instanceof HTMLInputElement && document.activeElement.type === 'color') {
        return;
      }
      setContextMenuOpen(false);
    };
    window.addEventListener('blur', onBlur);
    return () => window.removeEventListener('blur', onBlur);
  }, [contextMenuOpen]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const params = new URLSearchParams(window.location.search);
    const force2d = params.get('renderer') === '2d';
    let recoveryReloadTriggered = false;

    const engine = new SpriteEngine(canvas, {
      force2d,
      onContextEvent: (evt) => {
        if (evt.kind === 'lost') {
          reportHit(false);
          postToHost({
            type: 'rendererLog',
            level: 'warn',
            message: `WebGL2 context lost (${evt.detail ?? 'unknown'}); canvas hidden, awaiting restore`,
          });
          return;
        }
        if (evt.kind === 'restored') {
          postToHost({
            type: 'rendererLog',
            level: 'info',
            message: `WebGL2 context restored in-place (resumed: ${evt.detail ?? 'idle'})`,
          });
          return;
        }
        if (evt.kind === 'recoveryFailed' && !recoveryReloadTriggered) {
          recoveryReloadTriggered = true;
          const strategy = recordWebglRecoveryAndChooseFallback();
          postToHost({
            type: 'rendererLog',
            level: 'error',
            message: `WebGL2 restore failed (${evt.detail ?? 'unknown'}); escalating via ${strategy}`,
          });
          if (strategy === 'fallback2d') {
            const url = new URL(window.location.href);
            url.searchParams.set('renderer', '2d');
            window.location.replace(url.toString());
          } else {
            window.location.reload();
          }
        }
      },
    });
    engineRef.current = engine;
    if (force2d) {
      postToHost({
        type: 'rendererLog',
        level: 'warn',
        message: 'Running in 2D Canvas fallback mode after repeated WebGL2 context loss',
      });
    }
    const director = new PetDirector(engine, {
      onBubble: showBubble,
      onEdgeDockChange: (side) => {
        setEdgeDock(side);
        setEdgeHover(false);
      },
      onActionChange: (name) => setActionName(name),
      onPhysicsTransform: (transform) => {
        if (canvasRef.current) {
          canvasRef.current.style.transform = transform;
        }
      },
      onPetVisual: spawnPetParticles,
    });
    directorRef.current = director;

    const syncSize = () => {
      engine.resize(CANVAS_W, CANVAS_H);
    };
    syncSize();
    window.addEventListener('resize', syncSize);

    engine
      .init()
      .then(() => {
        setReady(true);
        postToHost({ type: 'ready' });
        director.start();
      })
      .catch((err: unknown) => {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      });

    const unsub = subscribeHostMessages((msg) => {
      switch (msg.type) {
        case 'init':
          geometryRef.current = msg.geometry;
          setGeometry(msg.geometry);
          director.setGeometry(msg.geometry);
          engine.setScale(msg.scale);
          scaleRef.current = msg.scale;
          setScale(msg.scale);
          {
            const speed = clampAnimationSpeed(msg.animationSpeed ?? DEFAULT_ANIMATION_SPEED);
            engine.setPlaybackSpeed(speed);
            setAnimationSpeed(speed);
          }
          setGravityEnabled(msg.gravityEnabled);
          director.setGravity(msg.gravityEnabled);
          setPaused(msg.paused);
          director.setPaused(msg.paused);
          if (msg.customPersona) {
            setCustomPersona({ ...DEFAULT_CUSTOM_PERSONA, ...msg.customPersona });
            director.setCustomPersona(msg.customPersona);
          }
          if (msg.chatterSettings) {
            setChatterSettings(msg.chatterSettings);
            director.setChatterSettings(msg.chatterSettings);
          }
          if (msg.persona) {
            setPersona(msg.persona);
            director.setPersona(msg.persona, false);
          }
          if (msg.themeId) {
            setThemeId(msg.themeId);
          }
          if (typeof msg.customThemeColor === 'string') {
            setCustomThemeColor(msg.customThemeColor);
          }
          if (typeof msg.hudVisible === 'boolean') {
            setHudVisible(msg.hudVisible);
          }
          if (typeof msg.fullscreenDndEnabled === 'boolean') {
            setFullscreenDndEnabled(msg.fullscreenDndEnabled);
          }
          if (typeof msg.autoStart === 'boolean') {
            setAutoStart(msg.autoStart);
          }
          if (typeof msg.followAntigravity === 'boolean') {
            setFollowAntigravity(msg.followAntigravity);
          }
          if (msg.calendarSettings) {
            director.setCalendarSettings(msg.calendarSettings);
          }
          if (msg.pomodoro) {
            setPomodoroSnapshot(msg.pomodoro);
            director.handlePomodoro(msg.pomodoro, null);
          }
          if (msg.systemSense) {
            director.handleSystemSense(msg.systemSense);
          }
          if (msg.updateAvailable) {
            setUpdateAvailable(msg.updateAvailable);
          }
          break;
        case 'geometry':
          geometryRef.current = msg.geometry;
          setGeometry(msg.geometry);
          director.setGeometry(msg.geometry);
          break;
        case 'cursor': {
          if (!msg.insideWindow) {
            engine.setCursor(-1, -1, false);
            reportHit(false);
            trackHeadHover(-1, -1, false);
            if (director.getEdgeDock() !== 'none') setEdgeHover(false);
            break;
          }
          engine.setCursor(msg.x - CANVAS_OFFSET_X, msg.y, true);
          const hit = evaluateHit(msg.x, msg.y);
          reportHit(hit);
          trackHeadHover(msg.x, msg.y, true);
          if (director.getEdgeDock() !== 'none') {
            setEdgeHover(hit);
          }
          break;
        }
        case 'playAction':
          void director.playManual(msg.actionId, msg.bubble);
          break;
        case 'setScale':
          engine.setScale(msg.scale);
          scaleRef.current = msg.scale;
          setScale(msg.scale);
          break;
        case 'setAnimationSpeed': {
          const speed = clampAnimationSpeed(msg.speed);
          engine.setPlaybackSpeed(speed);
          setAnimationSpeed(speed);
          break;
        }
        case 'setGravity':
          setGravityEnabled(msg.enabled);
          director.setGravity(msg.enabled);
          break;
        case 'setPaused':
          setPaused(msg.paused);
          director.setPaused(msg.paused);
          break;
        case 'setEdgeDock':
          draggingRef.current = false;
          setDragging(false);
          director.setEdgeDock(msg.side);
          break;
        case 'triggerPatrol':
          director.startPatrol(true);
          break;
        case 'resetPosition':
          draggingRef.current = false;
          setDragging(false);
          director.setEdgeDock('none');
          break;
        case 'nativePhysics':
          switch (msg.phase) {
            case 'click': {
              draggingRef.current = false;
              setDragging(false);
              const grabZone = lastGrabZoneRef.current;
              lastGrabZoneRef.current = null;
              resetPetStroke();
              if (grabZone === 'head') {
                director.handlePet('click');
              } else {
                director.handleClick();
              }
              break;
            }
            case 'dragStart':
              draggingRef.current = true;
              setDragging(true);
              lastGrabZoneRef.current = null;
              updateHoverZone('none');
              resetPetStroke();
              director.handleNativeDragStart();
              break;
            case 'dragSway':
              director.updateDragVelocity(msg.vx ?? 0, msg.dpiScale);
              break;
            case 'dragDrop':
              draggingRef.current = false;
              setDragging(false);
              lastHitRef.current = null;
              lastGrabZoneRef.current = null;
              resetPetStroke();
              director.handleNativeDragDrop();
              break;
            case 'dragCancel':
              draggingRef.current = false;
              setDragging(false);
              lastHitRef.current = null;
              lastGrabZoneRef.current = null;
              resetPetStroke();
              director.handleNativeDragCancel();
              break;
            case 'throwStart':
              draggingRef.current = false;
              setDragging(false);
              lastHitRef.current = null;
              lastGrabZoneRef.current = null;
              updateHoverZone('none');
              resetPetStroke();
              director.handleNativeThrowStart(
                msg.vx ?? 0,
                msg.dpiScale ?? geometryRef.current?.dpiScale ?? 1,
                Boolean(msg.gravityEnabled),
              );
              break;
            case 'throwBounce':
              director.handleNativeThrowBounce(
                msg.axis ?? 'x',
                msg.intensity ?? 0.4,
                msg.vx ?? 0,
                msg.dpiScale ?? geometryRef.current?.dpiScale ?? 1,
              );
              break;
            case 'throwEnd':
              draggingRef.current = false;
              setDragging(false);
              lastHitRef.current = null;
              director.handleNativeThrowEnd(
                msg.totalBounces ?? 0,
                msg.strongBounces ?? 0,
                Boolean(msg.gravityEnabled),
              );
              break;
          }
          break;
        case 'monitorUpdate':
          setMonitorSnapshot(msg.snapshot);
          director.handleMonitorSnapshot(msg.snapshot);
          break;
        case 'setPersona':
          setPersona(msg.persona);
          director.setPersona(msg.persona, true);
          break;
        case 'setCustomPersona':
          setCustomPersona({ ...DEFAULT_CUSTOM_PERSONA, ...msg.customPersona });
          director.setCustomPersona(msg.customPersona);
          break;
        case 'setChatterSettings':
          setChatterSettings(msg.settings);
          director.setChatterSettings(msg.settings);
          break;
        case 'triggerChatter':
          director.triggerChatter(msg.mode ?? 'auto', msg.scene ?? null);
          break;
        case 'aiChatterResult':
          director.handleAiChatterResult(msg.requestId, msg.text);
          break;
        case 'setTheme': {
          setThemeId(msg.themeId);
          setCustomThemeColor(msg.customThemeColor ?? '');
          if (!msg.customThemeColor) {
            director.playThemeSwitch(getThemePreset(msg.themeId).name);
          }
          break;
        }
        case 'setPrefs':
          setFullscreenDndEnabled(msg.fullscreenDndEnabled);
          setAutoStart(msg.autoStart);
          if (typeof msg.followAntigravity === 'boolean') {
            setFollowAntigravity(msg.followAntigravity);
          }
          break;
        case 'setHudVisible':
          setHudVisible(msg.visible);
          break;
        case 'triggerQuotaCheck':
          director.triggerQuotaCheck(msg.engineId);
          break;
        case 'showBubble':
          showBubble(msg.text, msg.durationMs ?? 3500);
          break;
        case 'calendarSettings':
          director.setCalendarSettings(msg.settings);
          break;
        case 'chatSync':
          director.handleChatSync(msg.phase, msg.bubble);
          break;
        case 'setDndHidden':
          director.setDndHidden(msg.hidden);
          break;
        case 'systemSenseUpdate':
          director.handleSystemSense(msg.snapshot, msg.events);
          break;
        case 'pomodoroUpdate':
          setPomodoroSnapshot(msg.snapshot);
          director.handlePomodoro(msg.snapshot, msg.eventType);
          break;
        case 'updateAvailable':
          setUpdateAvailable({ hasUpdate: msg.hasUpdate, latestVersion: msg.latestVersion });
          break;
      }
    });

    return () => {
      unsub();
      window.removeEventListener('resize', syncSize);
      if (bubbleTimerRef.current !== null) window.clearTimeout(bubbleTimerRef.current);
      for (const tid of particleTimersRef.current) window.clearTimeout(tid);
      particleTimersRef.current = [];
      director.destroy();
      engine.destroy();
    };
  }, []);

  const startPointerTracking = (e: React.PointerEvent, fromEdge: boolean) => {
    if (e.button !== 0) return;

    if (contextMenuOpen) {
      setContextMenuOpen(false);
    }

    const flying = Boolean(directorRef.current?.isFlying());
    if (fromEdge) {
      lastGrabZoneRef.current = 'edge';
    } else if (flying) {
      lastGrabZoneRef.current = null;
    } else {
      const zone = engineRef.current?.getHitZoneAt(e.clientX - CANVAS_OFFSET_X, e.clientY) ?? 'none';
      if (zone === 'none') return;
      lastGrabZoneRef.current = zone;
    }
    resetPetStroke();

    // Hand off grab/drag/release/throw entirely to the native C# Win32 cursor loop
    // (GetCursorPos + GetAsyncKeyState) so fast flicks never lose capture or drop pointerup.
    reportHit(true);
    postToHost({ type: 'pointerGrab', fromEdge });
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    if (edgeDock !== 'none') return;
    startPointerTracking(e, false);
  };

  const handleEdgePointerDown = (e: React.PointerEvent) => {
    e.stopPropagation();
    startPointerTracking(e, true);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    engineRef.current?.setCursor(e.clientX - CANVAS_OFFSET_X, e.clientY, true);
    if (!draggingRef.current && !directorRef.current?.isFlying()) {
      reportHit(evaluateHit(e.clientX, e.clientY));
      trackHeadHover(e.clientX, e.clientY, true);
    }
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    setCloseCardSignal((n) => n + 1);
    setContextMenuOpen((open) => !open);
  };

  const handleCloseContextMenu = useCallback(() => {
    setContextMenuOpen(false);
  }, []);

  const handleChangePersona = (next: PersonaId) => {
    setPersona(next);
    directorRef.current?.setPersona(next, true);
    postToHost({ type: 'setPersona', persona: next });
  };

  const handleChangeTheme = (nextThemeId: ThemeId, nextCustomColor: string) => {
    const presetChanged = nextThemeId !== themeId || (!nextCustomColor && Boolean(customThemeColor));
    setThemeId(nextThemeId);
    setCustomThemeColor(nextCustomColor);
    postToHost({ type: 'setTheme', themeId: nextThemeId, customThemeColor: nextCustomColor });
    if (presetChanged && !nextCustomColor) {
      directorRef.current?.playThemeSwitch(getThemePreset(nextThemeId).name);
    }
  };

  const handleSetScale = (nextScale: number) => {
    scaleRef.current = nextScale;
    setScale(nextScale);
    engineRef.current?.setScale(nextScale);
    postToHost({ type: 'setScale', scale: nextScale });
  };

  const handleSetAnimationSpeed = (nextSpeed: number) => {
    const clamped = clampAnimationSpeed(nextSpeed);
    setAnimationSpeed(clamped);
    engineRef.current?.setPlaybackSpeed(clamped);
    postToHost({ type: 'setAnimationSpeed', speed: clamped });
  };

  const handleToggleHud = () => {
    const next = !hudVisible;
    setHudVisible(next);
    postToHost({ type: 'setHudVisible', visible: next });
  };

  const handleToggleGravity = () => {
    const next = !gravityEnabled;
    setGravityEnabled(next);
    directorRef.current?.setGravity(next);
    postToHost({ type: 'setGravity', enabled: next });
  };

  const handleTogglePaused = () => {
    const next = !paused;
    setPaused(next);
    directorRef.current?.setPaused(next);
    postToHost({ type: 'setPaused', paused: next });
  };

  const handleToggleDnd = () => {
    const next = !fullscreenDndEnabled;
    setFullscreenDndEnabled(next);
    postToHost({ type: 'setFullscreenDnd', enabled: next });
  };

  const handleToggleAutoStart = () => {
    const next = !autoStart;
    setAutoStart(next);
    postToHost({ type: 'setAutoStart', enabled: next });
  };

  const handleToggleFollowAgy = () => {
    const next = !followAntigravity;
    setFollowAntigravity(next);
    postToHost({ type: 'setFollowAntigravity', enabled: next });
  };

  const handleToggleChatter = () => {
    const next = !chatterSettings.enabled;
    const updated = { ...chatterSettings, enabled: next };
    setChatterSettings(updated);
    directorRef.current?.setChatterSettings(updated);
    postToHost({ type: 'setChatterEnabled', enabled: next });
  };

  const handleHideHud = () => {
    setHudVisible(false);
    postToHost({ type: 'setHudVisible', visible: false });
  };

  const edgeMetrics = computeEdgeMetrics(scale);
  const edgeAnchorTop = hudVisible ? edgeMetrics.hudVisualTop : edgeMetrics.imgTop;
  const edgeBubbleSide = edgeDock !== 'none' && edgeAnchorTop < 56;
  const edgeBubbleStyle: React.CSSProperties =
    edgeDock === 'none'
      ? {
          top: `${hudVisible ? Math.max(8, computeHeadHudTop(scale) - 52) : Math.max(12, computeHeadHudTop(scale))}px`,
        }
      : edgeBubbleSide
        ? {
            top: '14px',
            bottom: 'auto',
            ...(edgeDock === 'left'
              ? {
                  left: `${Math.max(edgeMetrics.peekWidth + 14, hudVisible ? 208 : edgeMetrics.peekWidth + 14)}px`,
                  right: 'auto',
                }
              : {
                  right: `${Math.max(edgeMetrics.peekWidth + 14, hudVisible ? 208 : edgeMetrics.peekWidth + 14)}px`,
                  left: 'auto',
                }),
          }
        : {
            top: 'auto',
            bottom: `${460 - edgeAnchorTop + 10}px`,
          };

  const edgeSrc =
    edgeDock === 'left'
      ? uiAssetUrl(edgeHover ? 'edge/edge_left_peek.webp' : 'edge/edge_left.webp')
      : edgeDock === 'right'
        ? uiAssetUrl(edgeHover ? 'edge/edge_right_peek.webp' : 'edge/edge_right.webp')
        : null;

  return (
    <div
      ref={stageRef}
      className={`pet-stage${dragging ? ' dragging' : ''}`}
      onContextMenu={handleContextMenu}
      onPointerMove={handlePointerMove}
    >
      <canvas
        ref={canvasRef}
        className={`pet-canvas${hoverZone === 'head' ? ' hover-head' : ''}${dragging ? ' dragging' : ''}`}
        onPointerDown={handlePointerDown}
      />

      {petParticles.length > 0 && edgeDock === 'none' && (
        <div className="pet-hearts-layer" aria-hidden="true">
          {petParticles.map((p) => (
            <span
              key={p.id}
              className="pet-heart-particle"
              style={
                {
                  left: `${p.x}px`,
                  top: `${p.y}px`,
                  fontSize: `${p.size}px`,
                  animationDelay: `${p.delayMs}ms`,
                  '--heart-dx': `${p.dx}px`,
                } as React.CSSProperties
              }
            >
              {p.symbol}
            </span>
          ))}
        </div>
      )}

      {edgeDock !== 'none' && edgeSrc && (
        <div
          className={`edge-peek-wrap ${edgeDock}`}
          data-hit="true"
          onMouseEnter={() => setEdgeHover(true)}
          onMouseLeave={() => setEdgeHover(false)}
          onPointerDown={handleEdgePointerDown}
          title="用鼠标拖出来，或点击出来玩~"
        >
          <img
            className="edge-peek-img"
            src={edgeSrc}
            alt="Hakimi Peek"
            draggable={false}
            style={{ height: `${edgeMetrics.imgHeight}px` }}
          />
        </div>
      )}

      {ready && (
        <StatusHud
          snapshot={monitorSnapshot}
          pomodoro={pomodoroSnapshot}
          geometry={geometry}
          scale={scale}
          edgeDock={edgeDock}
          visible={hudVisible}
          persona={persona}
          customPersona={customPersona}
          themeId={themeId}
          customThemeColor={customThemeColor}
          closeCardSignal={closeCardSignal}
          onCardOpen={handleCloseContextMenu}
          onPinEngine={(engineId) => postToHost({ type: 'pinEngine', engineId })}
          onClearPending={(taskId) => postToHost({ type: 'clearPendingTasks', taskId })}
          onRefresh={() => postToHost({ type: 'refreshMonitors' })}
          onTriggerQuotaAction={(engineId) => directorRef.current?.triggerQuotaCheck(engineId)}
          onChangePersona={handleChangePersona}
          onChangeTheme={handleChangeTheme}
          onCopyClaudeHook={() => postToHost({ type: 'copyClaudeHook' })}
          onHideHud={handleHideHud}
          onOpenPanel={(tab) => postToHost({ type: 'openPanel', tab })}
        />
      )}

      {ready && (
        <PetContextMenu
          open={contextMenuOpen}
          geometry={geometry}
          actionName={actionName}
          monitor={monitorSnapshot}
          persona={persona}
          customPersona={customPersona}
          themeId={themeId}
          customThemeColor={customThemeColor}
          scale={scale}
          animationSpeed={animationSpeed}
          hudVisible={hudVisible}
          gravityEnabled={gravityEnabled}
          paused={paused}
          fullscreenDndEnabled={fullscreenDndEnabled}
          autoStart={autoStart}
          followAntigravity={followAntigravity}
          chatterEnabled={chatterSettings.enabled}
          edgeDock={edgeDock}
          updateAvailable={updateAvailable}
          onClose={handleCloseContextMenu}
          onOpenPanel={(tab) => postToHost({ type: 'openPanel', tab })}
          onPlayAction={(actionId, msgBubble) => {
            void directorRef.current?.playManual(actionId, msgBubble);
          }}
          onTriggerQuotaCheck={() => directorRef.current?.triggerQuotaCheck()}
          onTriggerPatrol={() => directorRef.current?.startPatrol(true)}
          onResetPosition={() => postToHost({ type: 'resetPosition' })}
          onSetEdgeDock={(side) => directorRef.current?.setEdgeDock(side)}
          onChangePersona={handleChangePersona}
          onChangeTheme={handleChangeTheme}
          onSetScale={handleSetScale}
          onSetAnimationSpeed={handleSetAnimationSpeed}
          onToggleHud={handleToggleHud}
          onToggleGravity={handleToggleGravity}
          onTogglePaused={handleTogglePaused}
          onToggleDnd={handleToggleDnd}
          onToggleAutoStart={handleToggleAutoStart}
          onToggleFollowAgy={handleToggleFollowAgy}
          onToggleChatter={handleToggleChatter}
          onTriggerChatter={(mode) => directorRef.current?.triggerChatter(mode)}
          onClearPending={(taskId) => postToHost({ type: 'clearPendingTasks', taskId })}
          onRefreshMonitors={() => postToHost({ type: 'refreshMonitors' })}
          onExit={() => postToHost({ type: 'exitApp' })}
        />
      )}

      {bubble && (
        <div
          className={`speech-bubble${edgeDock === 'left' ? ' edge-left' : edgeDock === 'right' ? ' edge-right' : ''}${edgeBubbleSide ? ' edge-side' : ''}`}
          style={edgeBubbleStyle}
          data-hit="true"
          onClick={() => showBubble(null)}
        >
          {bubble}
        </div>
      )}

      {!ready && !errorMsg && <div className="loading-pill">哈基米加载中...</div>}
      {errorMsg && (
        <div className="loading-pill" data-hit="true">
          加载失败: {errorMsg}
        </div>
      )}
    </div>
  );
};
