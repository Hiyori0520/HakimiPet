import React, { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ChatterSettings,
  CustomPersonaConfig,
  EdgeDock,
  MultiEngineHubSnapshot,
  PersonaId,
  PomodoroSnapshot,
  ThemeId,
  WindowGeometry,
} from '../types';
import { SpriteEngine } from '../engine/SpriteEngine';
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
  const [closeCardSignal, setCloseCardSignal] = useState(0);
  const [monitorSnapshot, setMonitorSnapshot] = useState<MultiEngineHubSnapshot | null>(null);
  const [pomodoroSnapshot, setPomodoroSnapshot] = useState<PomodoroSnapshot | null>(null);
  const [geometry, setGeometry] = useState<WindowGeometry | null>(null);

  const bubbleTimerRef = useRef<number | null>(null);
  const lastHitRef = useRef<boolean | null>(null);
  const draggingRef = useRef(false);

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

  const evaluateHit = (cssX: number, cssY: number): boolean => {
    if (draggingRef.current) return true;
    const hitEls = document.querySelectorAll<HTMLElement>('[data-hit="true"]');
    for (const el of hitEls) {
      const r = el.getBoundingClientRect();
      if (cssX >= r.left && cssX <= r.right && cssY >= r.top && cssY <= r.bottom) {
        return true;
      }
    }
    return engineRef.current?.isOpaqueAt(cssX - CANVAS_OFFSET_X, cssY) ?? false;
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

    const engine = new SpriteEngine(canvas);
    engineRef.current = engine;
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
          setScale(msg.scale);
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
            if (director.getEdgeDock() !== 'none') setEdgeHover(false);
            break;
          }
          engine.setCursor(msg.x - CANVAS_OFFSET_X, msg.y, true);
          const hit = evaluateHit(msg.x, msg.y);
          reportHit(hit);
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
          setScale(msg.scale);
          break;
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
            case 'click':
              draggingRef.current = false;
              setDragging(false);
              director.handleClick();
              break;
            case 'dragStart':
              draggingRef.current = true;
              setDragging(true);
              director.handleNativeDragStart();
              break;
            case 'dragSway':
              director.updateDragVelocity(msg.vx ?? 0, msg.dpiScale);
              break;
            case 'dragDrop':
              draggingRef.current = false;
              setDragging(false);
              lastHitRef.current = null;
              director.handleNativeDragDrop();
              break;
            case 'dragCancel':
              draggingRef.current = false;
              setDragging(false);
              lastHitRef.current = null;
              director.handleNativeDragCancel();
              break;
            case 'throwStart':
              draggingRef.current = false;
              setDragging(false);
              lastHitRef.current = null;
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
      }
    });

    return () => {
      unsub();
      window.removeEventListener('resize', syncSize);
      if (bubbleTimerRef.current !== null) window.clearTimeout(bubbleTimerRef.current);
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
    if (!fromEdge && !flying && !engineRef.current?.isOpaqueAt(e.clientX - CANVAS_OFFSET_X, e.clientY)) {
      return;
    }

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
    setScale(nextScale);
    engineRef.current?.setScale(nextScale);
    postToHost({ type: 'setScale', scale: nextScale });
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
        className={`pet-canvas${dragging ? ' dragging' : ''}`}
        onPointerDown={handlePointerDown}
      />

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
          hudVisible={hudVisible}
          gravityEnabled={gravityEnabled}
          paused={paused}
          fullscreenDndEnabled={fullscreenDndEnabled}
          autoStart={autoStart}
          followAntigravity={followAntigravity}
          chatterEnabled={chatterSettings.enabled}
          edgeDock={edgeDock}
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
