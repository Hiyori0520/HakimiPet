import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { ActionDef, ActionManifest } from '../types';
import { assetUrl } from '../bridge/hostBridge';
import { getPuppetSpec, PUPPET_ACTION_DEFS } from '../engine/puppetCatalog';
import { clampAnimationSpeed, normalizeSpriteAction } from '../engine/animationTiming';
import { PuppetRenderer } from '../engine/PuppetRenderer';

interface GalleryTabProps {
  animationSpeed?: number;
  onPlayOnPet: (actionId: string, bubble?: string) => void;
}

const CATEGORY_LABELS: Record<string, string> = {
  all: '全部动作',
  live2d: 'Live2D 立绘',
  core: '核心展示',
  click: '点击互动',
  physics: '物理巡逻',
  work: 'AI 工作',
  quota: '6 档余额',
  routine: '日常作息',
  meal: '三餐零食',
  festival: '传统节日',
  season: '四季限定',
  talent: '才艺魔法',
};

const CATEGORY_ORDER = [
  'all',
  'live2d',
  'work',
  'quota',
  'click',
  'physics',
  'talent',
  'festival',
  'meal',
  'routine',
  'season',
  'core',
];

export const GalleryTab: React.FC<GalleryTabProps> = ({ animationSpeed = 1, onPlayOnPet }) => {
  const [manifest, setManifest] = useState<ActionManifest | null>(null);
  const [loading, setLoading] = useState(true);
  const [category, setCategory] = useState('all');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<ActionDef | null>(null);
  const [playing, setPlaying] = useState(true);
  const [flipped, setFlipped] = useState(false);
  const [frameIdx, setFrameIdx] = useState(0);
  const [previewBusy, setPreviewBusy] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const glCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const puppetRef = useRef<PuppetRenderer | null>(null);
  const bitmapsRef = useRef<ImageBitmap[]>([]);
  const frameFloatRef = useRef(0);
  const playingRef = useRef(true);
  const flippedRef = useRef(false);
  const animationSpeedRef = useRef(clampAnimationSpeed(animationSpeed));

  playingRef.current = playing;
  flippedRef.current = flipped;
  animationSpeedRef.current = clampAnimationSpeed(animationSpeed);

  useEffect(() => {
    let cancelled = false;
    fetch(assetUrl(`manifest.json?t=${Date.now()}`))
      .then((r) => r.json() as Promise<ActionManifest>)
      .then((m) => {
        if (cancelled) return;
        const merged: ActionManifest = {
          ...m,
          actions: [
            ...m.actions.map((a) => normalizeSpriteAction(a)),
            ...PUPPET_ACTION_DEFS,
          ],
        };
        setManifest(merged);
        setSelected(merged.actions.find((a) => a.id === 'talent_dance_cute') ?? merged.actions[0] ?? null);
        setLoading(false);
      })
      .catch(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Clean up WebGL2 PuppetRenderer on unmount
  useEffect(() => {
    return () => {
      puppetRef.current?.destroy();
      puppetRef.current = null;
    };
  }, []);

  // Load and animate strictly ONE action in the mini preview stage (either 2D Sprite or WebGL2 Live2D)
  useEffect(() => {
    if (!selected) return;
    let cancelled = false;
    let rafId = 0;

    const releaseBitmaps = () => {
      for (const b of bitmapsRef.current) {
        try {
          b.close();
        } catch {
          /* ignore */
        }
      }
      bitmapsRef.current = [];
    };

    if (selected.kind === 'live2d') {
      releaseBitmaps();
      const spec = getPuppetSpec(selected.id);
      const glCanvas = glCanvasRef.current;
      if (!spec || !glCanvas) return;

      const runLive2d = async () => {
        setPreviewBusy(true);
        try {
          const dpr = window.devicePixelRatio || 1;
          const cssW = 240;
          const cssH = 240;
          glCanvas.width = Math.round(cssW * dpr);
          glCanvas.height = Math.round(cssH * dpr);

          if (!puppetRef.current) {
            const gl = glCanvas.getContext('webgl2', {
              alpha: true,
              premultipliedAlpha: true,
              antialias: true,
              depth: false,
              stencil: false,
            });
            if (!gl) throw new Error('WebGL2 unavailable');
            puppetRef.current = new PuppetRenderer(gl);
          }

          await puppetRef.current.init();
          const ok = await puppetRef.current.activate(spec);
          if (cancelled || !ok) return;
          setPreviewBusy(false);

          let lastTs = performance.now();
          puppetRef.current.stepAndDraw(0.016, cssW / 2, cssH - 12, 0.68, dpr, flippedRef.current, 0.5);

          const tick = (now: number) => {
            if (cancelled || !puppetRef.current) return;
            rafId = requestAnimationFrame(tick);
            const dt = playingRef.current ? Math.min(0.08, (now - lastTs) / 1000) * animationSpeedRef.current : 0;
            lastTs = now;
            puppetRef.current.stepAndDraw(dt, cssW / 2, cssH - 12, 0.68, dpr, flippedRef.current, 0.5);
          };
          rafId = requestAnimationFrame(tick);
        } catch {
          if (!cancelled) setPreviewBusy(false);
        }
      };

      void runLive2d();
      return () => {
        cancelled = true;
        if (rafId) cancelAnimationFrame(rafId);
      };
    }

    const drawFrame = (act: ActionDef, idx: number, bitmaps: ImageBitmap[]) => {
      const canvas = canvasRef.current;
      if (!canvas || bitmaps.length === 0) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const dpr = window.devicePixelRatio || 1;
      const cssW = 240;
      const cssH = 240;
      if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
        canvas.width = Math.round(cssW * dpr);
        canvas.height = Math.round(cssH * dpr);
      }

      let pageIdx = 0;
      for (let i = 0; i < act.sheets.length; i++) {
        const s = act.sheets[i];
        if (idx >= s.startFrame && idx < s.startFrame + s.count) {
          pageIdx = i;
          break;
        }
      }
      const sh = act.sheets[pageIdx];
      const bmp = bitmaps[pageIdx];
      if (!sh || !bmp) return;

      const local = idx - sh.startFrame;
      const col = local % sh.cols;
      const row = Math.floor(local / sh.cols);
      const sx = col * act.frameWidth;
      const sy = row * act.frameHeight;

      const maxDim = Math.max(act.frameWidth, act.frameHeight);
      const fitScale = Math.min((cssW - 20) / act.frameWidth, (cssH - 20) / act.frameHeight, 210 / maxDim);
      const dw = act.frameWidth * fitScale;
      const dh = act.frameHeight * fitScale;

      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.scale(dpr, dpr);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.translate(cssW / 2, cssH / 2);
      if (flippedRef.current) ctx.scale(-1, 1);
      ctx.drawImage(bmp, sx, sy, act.frameWidth, act.frameHeight, -dw / 2, -dh / 2, dw, dh);
      ctx.restore();
    };

    const run = async () => {
      releaseBitmaps();
      setPreviewBusy(true);
      frameFloatRef.current = 0;
      setFrameIdx(0);

      try {
        const loaded: ImageBitmap[] = [];
        for (const sh of selected.sheets) {
          const resp = await fetch(assetUrl(sh.file));
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const blob = await resp.blob();
          const bmp = await createImageBitmap(blob);
          if (cancelled) {
            bmp.close();
            for (const prev of loaded) prev.close();
            return;
          }
          loaded.push(bmp);
        }
        bitmapsRef.current = loaded;
        setPreviewBusy(false);

        let lastTs = performance.now();
        let lastUiFrame = -1;
        drawFrame(selected, 0, loaded);

        const tick = (now: number) => {
          if (cancelled) return;
          rafId = requestAnimationFrame(tick);
          const dt = Math.min(0.1, (now - lastTs) / 1000);
          lastTs = now;
          if (playingRef.current) {
            frameFloatRef.current =
              (frameFloatRef.current + dt * selected.fps * animationSpeedRef.current) % selected.frameCount;
          }
          const idx = Math.floor(frameFloatRef.current);
          drawFrame(selected, idx, loaded);
          if (idx !== lastUiFrame && idx % 3 === 0) {
            lastUiFrame = idx;
            setFrameIdx(idx);
          }
        };
        rafId = requestAnimationFrame(tick);
      } catch {
        if (!cancelled) setPreviewBusy(false);
      }
    };

    void run();

    return () => {
      cancelled = true;
      if (rafId) cancelAnimationFrame(rafId);
      releaseBitmaps();
    };
  }, [selected]);

  const countsByCategory = useMemo(() => {
    const map: Record<string, number> = { all: manifest?.actions.length ?? 0, live2d: 0 };
    for (const a of manifest?.actions ?? []) {
      map[a.category] = (map[a.category] ?? 0) + 1;
      if (a.kind === 'live2d') map.live2d += 1;
    }
    return map;
  }, [manifest]);

  const spriteCount = useMemo(
    () => (manifest?.actions ?? []).filter((a) => a.kind !== 'live2d').length,
    [manifest],
  );

  const hdCount = useMemo(
    () => (manifest?.actions ?? []).filter((a) => a.kind !== 'live2d' && (a.pixelRatio ?? 1) >= 2).length,
    [manifest],
  );

  const filtered = useMemo(() => {
    if (!manifest) return [];
    const q = query.trim().toLowerCase();
    return manifest.actions.filter((a) => {
      if (category === 'live2d') {
        if (a.kind !== 'live2d') return false;
      } else if (category !== 'all' && a.category !== category) {
        return false;
      }
      if (!q) return true;
      return (
        a.name.toLowerCase().includes(q) ||
        a.id.toLowerCase().includes(q) ||
        a.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [manifest, category, query]);

  const isSelectedLive2d = selected?.kind === 'live2d';

  const handleStageMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isSelectedLive2d || !puppetRef.current) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = ((e.clientX - rect.left) / rect.width - 0.5) * 2.2;
    const ny = ((e.clientY - rect.top) / rect.height - 0.42) * 2.2;
    puppetRef.current.setCursorLook(nx, ny, true);
  };

  const handleStageMouseLeave = () => {
    puppetRef.current?.setCursorLook(0, 0, false);
  };

  return (
    <div className="panel-tab-col gallery-tab">
      <div className="tab-header">
        <div>
          <h2 className="tab-title">151 动作图鉴与预览器</h2>
          <div className="tab-subtitle">
            {spriteCount} 套 2x HD 雪碧图（已超分{' '}
            <strong className="accent-text">
              {hdCount}/{spriteCount}
            </strong>
            ）+ <strong className="accent-text">{countsByCategory.live2d ?? 0}</strong> 套 Live2D 动态立绘（支持眨眼/摆尾/跟眼）
          </div>
        </div>
        <div className="tab-header-actions">
          <input
            type="text"
            className="search-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索动作名称、ID 或标签…"
          />
        </div>
      </div>

      <div className="filter-pills">
        {CATEGORY_ORDER.map((cat) => (
          <button
            key={cat}
            type="button"
            className={`filter-pill${category === cat ? ' active' : ''}`}
            onClick={() => setCategory(cat)}
          >
            <span>{CATEGORY_LABELS[cat] ?? cat}</span>
            <span className="pill-count">{countsByCategory[cat] ?? 0}</span>
          </button>
        ))}
      </div>

      {loading ? (
        <div className="panel-empty">正在读取动作清单…</div>
      ) : (
        <div className="gallery-split">
          <div className="gallery-grid-wrap">
            <div className="gallery-grid">
              {filtered.map((act) => {
                const isSelected = selected?.id === act.id;
                const isLive2d = act.kind === 'live2d';
                const isHd = !isLive2d && (act.pixelRatio ?? 1) >= 2;
                return (
                  <div
                    key={act.id}
                    className={`action-card${isSelected ? ' selected' : ''}`}
                    onClick={() => setSelected(act)}
                  >
                    <div className="action-card-top">
                      <span className="action-card-name">{act.name}</span>
                      <span className={`hd-badge${isLive2d ? ' live2d' : isHd ? ' hd' : ''}`}>
                        {isLive2d ? 'Live2D' : isHd ? '2x HD' : '1x'}
                      </span>
                    </div>
                    <div className="action-card-meta">
                      <span>{CATEGORY_LABELS[act.category] ?? act.category}</span>
                      <span>{isLive2d ? '骨骼跟眼' : `${act.frameWidth}×${act.frameHeight}`}</span>
                    </div>
                    <div className="action-card-tags">
                      {isLive2d && <span className="mini-tag">眨眼·摆尾</span>}
                      {act.loopRange && <span className="mini-tag loop">中段循环</span>}
                      {act.workState && <span className="mini-tag work">{act.workState}</span>}
                      {act.quotaTier != null && <span className="mini-tag quota">余额 T{act.quotaTier}</span>}
                      {act.festivalKey && <span className="mini-tag fest">{act.festivalKey}</span>}
                    </div>
                    <button
                      type="button"
                      className="action-play-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelected(act);
                        onPlayOnPet(act.id, `表演：${act.name}~`);
                      }}
                    >
                      ▶ 桌宠播放
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="gallery-preview-pane">
            {selected ? (
              <>
                <div
                  className="preview-stage"
                  onMouseMove={handleStageMouseMove}
                  onMouseLeave={handleStageMouseLeave}
                  title={isSelectedLive2d ? '移动鼠标可实时互动跟眼喵~' : undefined}
                >
                  <canvas
                    ref={canvasRef}
                    className="preview-canvas"
                    width={240}
                    height={240}
                    style={{ display: isSelectedLive2d ? 'none' : 'block' }}
                  />
                  <canvas
                    ref={glCanvasRef}
                    className="preview-canvas"
                    width={240}
                    height={240}
                    style={{ display: isSelectedLive2d ? 'block' : 'none' }}
                  />
                  {previewBusy && <div className="preview-loading">解码纹理中…</div>}
                </div>
                <div className="preview-info">
                  <div className="preview-title-row">
                    <strong>{selected.name}</strong>
                    <span
                      className={`hd-badge${
                        isSelectedLive2d ? ' live2d' : (selected.pixelRatio ?? 1) >= 2 ? ' hd' : ''
                      }`}
                    >
                      {isSelectedLive2d ? 'Live2D' : (selected.pixelRatio ?? 1) >= 2 ? '2x HD' : 'Native'}
                    </span>
                  </div>
                  <div className="preview-id">{selected.id}</div>
                  {isSelectedLive2d ? (
                    <div className="preview-specs">
                      <span>引擎：WebGL2 网格形变 (60fps)</span>
                      <span>交互：鼠标移入画面可实时跟眼、自动眨眼与摆尾</span>
                    </div>
                  ) : (
                    <>
                      <div className="preview-specs">
                        <span>
                          帧数：{frameIdx + 1}/{selected.frameCount} (
                          {Math.round(selected.fps * clampAnimationSpeed(animationSpeed) * 10) / 10}fps)
                        </span>
                        <span>
                          单帧：{selected.frameWidth}×{selected.frameHeight} ({selected.sheets.length} 页)
                        </span>
                      </div>
                      <input
                        type="range"
                        className="frame-scrubber"
                        min={0}
                        max={Math.max(1, selected.frameCount - 1)}
                        value={frameIdx}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          setPlaying(false);
                          frameFloatRef.current = v;
                          setFrameIdx(v);
                        }}
                      />
                    </>
                  )}
                  <div className="preview-controls">
                    <button type="button" className="btn-ghost btn-sm" onClick={() => setPlaying((p) => !p)}>
                      {playing ? '⏸ 暂停' : '▶ 播放'}
                    </button>
                    {isSelectedLive2d && (
                      <button
                        type="button"
                        className="btn-ghost btn-sm"
                        onClick={() => {
                          const spec = getPuppetSpec(selected.id);
                          puppetRef.current?.triggerGesture(spec?.motion.entryGesture ?? 'hop');
                        }}
                      >
                        ✨ 动一下
                      </button>
                    )}
                    <button type="button" className="btn-ghost btn-sm" onClick={() => setFlipped((f) => !f)}>
                      ⇄ {flipped ? '已镜像' : '镜像'}
                    </button>
                  </div>
                  <button
                    type="button"
                    className="btn-primary preview-send-btn"
                    onClick={() => onPlayOnPet(selected.id, `来欣赏「${selected.name}」喵~`)}
                  >
                    ✨ 发送到桌面宠物表演
                  </button>
                </div>
              </>
            ) : (
              <div className="panel-empty">选择任意动作查看预览</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
