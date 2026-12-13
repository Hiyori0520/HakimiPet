import React from 'react';
import type { EdgeDock, PanelSettingsDto } from '../types';
import { getThemePreset, THEME_PRESETS } from '../theme/themes';
import { ANIMATION_SPEED_PRESETS, MAX_ANIMATION_SPEED, MIN_ANIMATION_SPEED } from '../engine/animationTiming';

interface AppearanceTabProps {
  settings: PanelSettingsDto;
  onUpdateSettings: (patch: Partial<PanelSettingsDto>) => void;
  onSetEdgeDock: (side: EdgeDock) => void;
  onResetPosition: () => void;
}

export const AppearanceTab: React.FC<AppearanceTabProps> = ({
  settings,
  onUpdateSettings,
  onSetEdgeDock,
  onResetPosition,
}) => {
  const currentTheme = getThemePreset(settings.themeId);
  const effectiveAccent =
    settings.customThemeColor && /^#[0-9a-fA-F]{6}$/.test(settings.customThemeColor)
      ? settings.customThemeColor
      : currentTheme.accent;

  return (
    <div className="panel-tab-scroll">
      <div className="tab-header">
        <div>
          <h2 className="tab-title">外观与行为</h2>
          <div className="tab-subtitle">
            主题配色实时同步全局界面，配置仅保存在本机 %LOCALAPPDATA%\HakimiPet\settings.json
          </div>
        </div>
      </div>

      {/* Global Theme Color & Custom Accent */}
      <div className="panel-card">
        <div className="card-header-row">
          <div>
            <div className="card-title">🎨 全局主题配色与自定义颜色</div>
            <div className="card-desc">
              实时同步至桌宠状态胶囊、左侧看板、自定义右键面板、控制中心窗口与系统托盘菜单
            </div>
          </div>
          <span className="pill-inline highlight">
            {currentTheme.name} · {currentTheme.mode === 'light' ? '浅色' : '深色'}
          </span>
        </div>

        <div className="theme-preset-grid">
          {THEME_PRESETS.map((t) => {
            const active = settings.themeId === t.id;
            return (
              <button
                key={t.id}
                type="button"
                className={`theme-preset-card${active ? ' active' : ''}`}
                onClick={() => onUpdateSettings({ themeId: t.id, customThemeColor: '' })}
              >
                <div className="theme-preview-swatch" style={{ background: t.previewBg }}>
                  <span className="theme-preview-pill" style={{ background: t.accent }} />
                  <span
                    className="theme-preview-bar"
                    style={{
                      background:
                        t.mode === 'light' ? 'rgba(30, 22, 51, 0.16)' : 'rgba(255, 255, 255, 0.2)',
                    }}
                  />
                </div>
                <div className="theme-preset-info">
                  <strong>{t.name}</strong>
                  <span>{t.mode === 'light' ? '浅色磨砂' : '深色暗夜'}</span>
                </div>
              </button>
            );
          })}
        </div>

        <div className="theme-custom-bar">
          <div className="theme-custom-left">
            <label className="theme-color-picker-btn" title="点击自由选择任意主题强调色">
              <span className="theme-color-dot" style={{ background: effectiveAccent }} />
              <span>自定义主色调</span>
              <input
                type="color"
                className="theme-native-color"
                value={effectiveAccent}
                onChange={(e) => onUpdateSettings({ customThemeColor: e.target.value })}
              />
            </label>
            <code className="theme-hex-chip">{effectiveAccent.toUpperCase()}</code>
            <span className="card-desc">可叠加在任意深色或浅色底色预设之上</span>
          </div>

          {settings.customThemeColor && (
            <button
              type="button"
              className="btn-ghost btn-sm"
              onClick={() => onUpdateSettings({ customThemeColor: '' })}
            >
              恢复预设默认色
            </button>
          )}
        </div>
      </div>

      {/* Appearance & Behavior */}
      <div className="panel-card">
        <div className="card-title">桌宠外观与窗口行为</div>
        <div className="behavior-grid">
          <div className="sliders-col">
            <label className="field-group">
              <span>角色缩放比例：{Math.round(settings.scale * 100)}%</span>
              <input
                type="range"
                min={0.55}
                max={1.25}
                step={0.02}
                value={settings.scale}
                onChange={(e) => onUpdateSettings({ scale: Number(e.target.value) })}
              />
            </label>

            <div className="field-group">
              <label className="field-group">
                <span>动作播放速度：{Number((settings.animationSpeed ?? 1).toFixed(2))}x</span>
                <input
                  type="range"
                  min={MIN_ANIMATION_SPEED}
                  max={MAX_ANIMATION_SPEED}
                  step={0.05}
                  value={settings.animationSpeed ?? 1}
                  onChange={(e) => onUpdateSettings({ animationSpeed: Number(e.target.value) })}
                />
              </label>
              <div className="speed-preset-row">
                {ANIMATION_SPEED_PRESETS.map((sp) => (
                  <button
                    key={sp.shortLabel}
                    type="button"
                    className={`speed-preset-btn${Math.abs((settings.animationSpeed ?? 1) - sp.value) < 0.03 ? ' active' : ''}`}
                    onClick={() => onUpdateSettings({ animationSpeed: sp.value })}
                  >
                    {sp.label}
                  </button>
                ))}
              </div>
              <div className="card-desc">
                已按原始动作节奏校准至自然帧率（默认 1.0x），可按个人喜好微调舒缓或轻快
              </div>
            </div>
          </div>

          <div className="toggles-col">
            <label className="switch-label">
              <input
                type="checkbox"
                checked={settings.gravityEnabled}
                onChange={(e) => onUpdateSettings({ gravityEnabled: e.target.checked })}
              />
              <span>重力吸附任务栏</span>
            </label>
            <label className="switch-label">
              <input
                type="checkbox"
                checked={settings.hudVisible}
                onChange={(e) => onUpdateSettings({ hudVisible: e.target.checked })}
              />
              <span>显示头顶悬浮状态胶囊 HUD</span>
            </label>
            <label className="switch-label">
              <input
                type="checkbox"
                checked={settings.hotkeyEnabled}
                onChange={(e) => onUpdateSettings({ hotkeyEnabled: e.target.checked })}
              />
              <span>启用全局热键 Alt+Space 唤出面板</span>
            </label>
            <label className="switch-label">
              <input
                type="checkbox"
                checked={settings.fullscreenDndEnabled}
                onChange={(e) => onUpdateSettings({ fullscreenDndEnabled: e.target.checked })}
              />
              <span>全屏游戏/视频自动免打扰隐藏</span>
            </label>
            <label className="switch-label">
              <input
                type="checkbox"
                checked={settings.autoStart}
                onChange={(e) => onUpdateSettings({ autoStart: e.target.checked })}
              />
              <span>Windows 开机自动启动 HakimiPet</span>
            </label>
            <label className="switch-label">
              <input
                type="checkbox"
                checked={settings.followAntigravity}
                onChange={(e) => onUpdateSettings({ followAntigravity: e.target.checked })}
              />
              <span>跟随 Antigravity 自动启停（打开 AGY 自动出现，关闭后自动休眠）</span>
            </label>
            <label className="switch-label">
              <input
                type="checkbox"
                checked={settings.paused}
                onChange={(e) => onUpdateSettings({ paused: e.target.checked })}
              />
              <span>暂停桌宠动画</span>
            </label>
          </div>
        </div>

        <div className="quick-window-btns">
          <button type="button" className="btn-ghost btn-sm" onClick={() => onSetEdgeDock('right')}>
            右侧贴边探头
          </button>
          <button type="button" className="btn-ghost btn-sm" onClick={() => onSetEdgeDock('left')}>
            左侧贴边探头
          </button>
          <button type="button" className="btn-ghost btn-sm" onClick={onResetPosition}>
            回到右下角任务栏
          </button>
        </div>
      </div>
    </div>
  );
};
