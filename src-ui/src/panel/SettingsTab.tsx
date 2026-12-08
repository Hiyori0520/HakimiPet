import React, { useState } from 'react';
import type {
  AiProviderId,
  BuiltInPersonaId,
  ChatterMode,
  EdgeDock,
  PanelSettingsDto,
  UpdateStateSnapshot,
} from '../types';
import {
  BUILTIN_PERSONA_ORDER,
  BUILTIN_PERSONAS,
  CUSTOM_PERSONA_TEMPLATES,
  buildCustomPersonaPreset,
} from '../director/personas';
import { getThemePreset, THEME_PRESETS } from '../theme/themes';
import { uiAssetUrl } from '../bridge/hostBridge';

interface SettingsTabProps {
  settings: PanelSettingsDto;
  aiTestStatus: { testing: boolean; ok?: boolean; message?: string; latencyMs?: number };
  updateState: UpdateStateSnapshot | null;
  onUpdateSettings: (patch: Partial<PanelSettingsDto>) => void;
  onTestAiConnection: () => void;
  onTriggerChatter: (mode: ChatterMode) => void;
  onSetEdgeDock: (side: EdgeDock) => void;
  onResetPosition: () => void;
  onCheckForUpdates: () => void;
  onStartUpdate: () => void;
  onCancelUpdate: () => void;
  onOpenReleasePage: (url?: string) => void;
}

function formatByteSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

function formatTimeShort(tsMs: number): string {
  if (!tsMs) return '';
  try {
    return new Date(tsMs).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '';
  }
}

interface AiPresetTemplate {
  id: string;
  label: string;
  provider: AiProviderId;
  baseUrl: string;
  model: string;
  hint: string;
}

const AI_PRESETS: AiPresetTemplate[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    provider: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    hint: '标准 OpenAI 协议，填 sk-... 密钥',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    provider: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    hint: '兼容 OpenAI 协议，支持 deepseek-chat / deepseek-reasoner 思考过程',
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    provider: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    model: 'gemini-2.5-flash',
    hint: '原生 Gemini SSE 流式协议，填 AIza... 密钥',
  },
  {
    id: 'ollama',
    label: 'Ollama 本地',
    provider: 'ollama',
    baseUrl: 'http://127.0.0.1:11434',
    model: 'qwen2.5:7b',
    hint: '100% 本地离线零密钥，需本机运行 ollama serve',
  },
  {
    id: 'custom',
    label: '自定义 OpenAI 兼容',
    provider: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'anthropic/claude-3.5-sonnet',
    hint: '适配 OpenRouter / SiliconFlow / Moonshot / 智谱 / OneAPI',
  },
];

export const SettingsTab: React.FC<SettingsTabProps> = ({
  settings,
  aiTestStatus,
  updateState,
  onUpdateSettings,
  onTestAiConnection,
  onTriggerChatter,
  onSetEdgeDock,
  onResetPosition,
  onCheckForUpdates,
  onStartUpdate,
  onCancelUpdate,
  onOpenReleasePage,
}) => {
  const [showKey, setShowKey] = useState(false);
  const [customEditorOpen, setCustomEditorOpen] = useState(settings.persona === 'custom');
  const [notesExpanded, setNotesExpanded] = useState(false);

  const currentVersion = updateState?.currentVersion ?? '1.0.0';
  const updateStatus = updateState?.status ?? 'idle';
  const isIncrementalUpdate = Boolean(
    updateState?.isIncrementalPackage || updateState?.assetName?.toLowerCase().endsWith('-update.zip'),
  );
  const isUpdateBusy =
    updateStatus === 'checking' ||
    updateStatus === 'downloading' ||
    updateStatus === 'verifying' ||
    updateStatus === 'applying';

  const customPreset = buildCustomPersonaPreset({
    name: settings.customPersonaName,
    shortName: settings.customPersonaShortName,
    tagline: settings.customPersonaTagline,
    systemPrompt: settings.customPersonaPrompt,
    styleBase: settings.customPersonaStyleBase,
    catchphrase: settings.customPersonaCatchphrase,
    lines: settings.customPersonaLines,
  });
  const customLineCount = settings.customPersonaLines
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean).length;

  const currentTheme = getThemePreset(settings.themeId);
  const effectiveAccent =
    settings.customThemeColor && /^#[0-9a-fA-F]{6}$/.test(settings.customThemeColor)
      ? settings.customThemeColor
      : currentTheme.accent;

  const applyPreset = (p: AiPresetTemplate) => {
    onUpdateSettings({
      aiProvider: p.provider,
      aiBaseUrl: p.baseUrl,
      aiModel: p.model,
    });
  };

  return (
    <div className="panel-tab-scroll">
      <div className="tab-header">
        <div>
          <h2 className="tab-title">偏好设置与关于 HakimiPet</h2>
          <div className="tab-subtitle">所有密钥与配置仅保存在本机 %LOCALAPPDATA%\HakimiPet\settings.json</div>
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
                <div
                  className="theme-preview-swatch"
                  style={{ background: t.previewBg }}
                >
                  <span
                    className="theme-preview-pill"
                    style={{ background: t.accent }}
                  />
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

      {/* Persona Presets & Custom Persona Builder */}
      <div className="panel-card">
        <div className="card-header-row">
          <div>
            <div className="card-title">性格人设预设与自定义（气泡台词、随机吐槽 & AI 对话同步生效）</div>
            <div className="card-desc">选择 4 套内置人格，或自由定制专属名称、口癖、人设提示词与自定义吐槽词库</div>
          </div>
          <button
            type="button"
            className="btn-ghost btn-sm"
            onClick={() => onTriggerChatter('roast')}
            title="按当前人设和桌面场景让哈基米立刻说一句"
          >
            💬 试说一句
          </button>
        </div>

        <div className="persona-grid">
          {BUILTIN_PERSONA_ORDER.map((pid: BuiltInPersonaId) => {
            const p = BUILTIN_PERSONAS[pid];
            const active = settings.persona === pid;
            return (
              <button
                key={pid}
                type="button"
                className={`persona-card${active ? ' active' : ''}`}
                onClick={() => onUpdateSettings({ persona: pid })}
              >
                <div className="persona-card-head">
                  <strong>{p.name}</strong>
                  {active && <span className="pill-inline highlight">当前使用</span>}
                </div>
                <div className="persona-tagline">{p.tagline}</div>
                <div className="persona-prompt-preview">{p.systemPrompt}</div>
              </button>
            );
          })}

          <button
            type="button"
            className={`persona-card span-2 custom-persona-card${settings.persona === 'custom' ? ' active' : ''}`}
            onClick={() => {
              onUpdateSettings({ persona: 'custom' });
              setCustomEditorOpen(true);
            }}
          >
            <div className="persona-card-head">
              <strong>✨ {customPreset.name}</strong>
              <span className="persona-card-badges">
                {customLineCount > 0 && <span className="pill-inline">词库 {customLineCount} 条</span>}
                {settings.persona === 'custom' ? (
                  <span className="pill-inline highlight">当前使用</span>
                ) : (
                  <span className="pill-inline">点击启用并自定义</span>
                )}
              </span>
            </div>
            <div className="persona-tagline">
              {customPreset.tagline}
              {customPreset.catchphrase ? ` · 口癖「${customPreset.catchphrase}」` : ''}
            </div>
            <div className="persona-prompt-preview">{customPreset.systemPrompt}</div>
          </button>
        </div>

        <div className="custom-persona-bar">
          <button
            type="button"
            className="btn-ghost btn-sm"
            onClick={() => setCustomEditorOpen((v) => !v)}
          >
            {customEditorOpen ? '▾ 收起自定义人设编辑器' : '▸ 展开自定义人设编辑器'}
          </button>
          {settings.persona !== 'custom' && customEditorOpen && (
            <button
              type="button"
              className="btn-primary btn-sm"
              onClick={() => onUpdateSettings({ persona: 'custom' })}
            >
              启用自定义人设
            </button>
          )}
        </div>

        {customEditorOpen && (
          <div className="custom-persona-editor">
            <div className="preset-row">
              <span className="preset-label">一键套用灵感模板：</span>
              {CUSTOM_PERSONA_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  className="btn-ghost btn-xs"
                  onClick={() =>
                    onUpdateSettings({
                      persona: 'custom',
                      customPersonaName: tpl.config.name,
                      customPersonaShortName: tpl.config.shortName,
                      customPersonaTagline: tpl.config.tagline,
                      customPersonaPrompt: tpl.config.systemPrompt,
                      customPersonaStyleBase: tpl.config.styleBase,
                      customPersonaCatchphrase: tpl.config.catchphrase,
                      customPersonaLines: tpl.config.lines,
                    })
                  }
                >
                  {tpl.label}
                </button>
              ))}
            </div>

            <div className="settings-form-grid">
              <label className="field-group">
                <span>自定义人设名称</span>
                <input
                  type="text"
                  className="text-input"
                  maxLength={24}
                  value={settings.customPersonaName}
                  placeholder="例如：毒舌效率监工 / 慵懒猫猫"
                  onChange={(e) => onUpdateSettings({ customPersonaName: e.target.value })}
                />
              </label>

              <label className="field-group">
                <span>短名徽章（2-4 字，显示在右键菜单）</span>
                <input
                  type="text"
                  className="text-input"
                  maxLength={6}
                  value={settings.customPersonaShortName}
                  placeholder="例如：监工 / 懒猫"
                  onChange={(e) => onUpdateSettings({ customPersonaShortName: e.target.value })}
                />
              </label>

              <label className="field-group">
                <span>基础事件语调底板（兜底台词风格）</span>
                <select
                  className="select-input"
                  value={settings.customPersonaStyleBase}
                  onChange={(e) =>
                    onUpdateSettings({ customPersonaStyleBase: e.target.value as BuiltInPersonaId })
                  }
                >
                  {BUILTIN_PERSONA_ORDER.map((bid) => (
                    <option key={bid} value={bid}>
                      {BUILTIN_PERSONAS[bid].name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="field-group">
                <span>专属口癖尾缀（可选）</span>
                <input
                  type="text"
                  className="text-input"
                  maxLength={16}
                  value={settings.customPersonaCatchphrase}
                  placeholder="例如：喵~ / 哼！ / 懂？"
                  onChange={(e) => onUpdateSettings({ customPersonaCatchphrase: e.target.value })}
                />
              </label>

              <label className="field-group span-2">
                <span>性格简介 / 标签</span>
                <input
                  type="text"
                  className="text-input"
                  maxLength={60}
                  value={settings.customPersonaTagline}
                  placeholder="一句话概括这个人设的性格特点"
                  onChange={(e) => onUpdateSettings({ customPersonaTagline: e.target.value })}
                />
              </label>

              <label className="field-group span-2">
                <span>人设 System Prompt（驱动 AI 对话与 AI 现场场景吐槽）</span>
                <textarea
                  className="text-area"
                  rows={3}
                  value={settings.customPersonaPrompt}
                  placeholder="描述你的哈基米性格、称呼方式、语气和擅长的话题…"
                  onChange={(e) => onUpdateSettings({ customPersonaPrompt: e.target.value })}
                />
              </label>

              <label className="field-group span-2">
                <span>专属随机说话 / 吐槽词库（一行一句，留空则自动使用底板场景词库）</span>
                <textarea
                  className="text-area"
                  rows={4}
                  value={settings.customPersonaLines}
                  placeholder={'每行写一句，启用自定义人设后会优先随机抽取，例如：\n正在用 {app} 干嘛呢？不许偷偷摸鱼哦~\n{engine} 额度还剩 {percent}%，且用且珍惜！'}
                  onChange={(e) => onUpdateSettings({ customPersonaLines: e.target.value })}
                />
                <span className="custom-vars-hint">
                  可用动态变量：<code>{'{app}'}</code> 当前前台软件 · <code>{'{engine}'}</code> 当前 AI 引擎 ·{' '}
                  <code>{'{percent}'}</code> 剩余额度 · <code>{'{minutes}'}</code> 连续活跃分钟 ·{' '}
                  <code>{'{hour}'}</code> 当前小时
                </span>
              </label>
            </div>
          </div>
        )}
      </div>

      {/* Universal AI Provider Config */}
      <div className="panel-card">
        <div className="card-header-row">
          <div className="card-title">通用 AI 对话接口配置</div>
          <button
            type="button"
            className="btn-primary btn-sm"
            disabled={aiTestStatus.testing}
            onClick={onTestAiConnection}
          >
            {aiTestStatus.testing ? '测试连接中…' : '测试连通性'}
          </button>
        </div>

        <div className="preset-row">
          <span className="preset-label">一键填充模板：</span>
          {AI_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              className="btn-ghost btn-xs"
              title={p.hint}
              onClick={() => applyPreset(p)}
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="settings-form-grid">
          <label className="field-group">
            <span>接口协议</span>
            <select
              className="select-input"
              value={settings.aiProvider}
              onChange={(e) => onUpdateSettings({ aiProvider: e.target.value as AiProviderId })}
            >
              <option value="openai">OpenAI 兼容（OpenAI / DeepSeek / OpenRouter 等）</option>
              <option value="gemini">Google Gemini 原生协议</option>
              <option value="ollama">Ollama 本地模型</option>
            </select>
          </label>

          <label className="field-group">
            <span>模型名称 (Model)</span>
            <input
              type="text"
              className="text-input"
              value={settings.aiModel}
              placeholder="例如 gpt-4o-mini / deepseek-chat / gemini-2.5-flash"
              onChange={(e) => onUpdateSettings({ aiModel: e.target.value })}
            />
          </label>

          <label className="field-group span-2">
            <span>API Base URL</span>
            <input
              type="text"
              className="text-input"
              value={settings.aiBaseUrl}
              placeholder="https://api.openai.com/v1"
              onChange={(e) => onUpdateSettings({ aiBaseUrl: e.target.value })}
            />
          </label>

          {settings.aiProvider !== 'ollama' && (
            <label className="field-group span-2">
              <span>API Key（仅存本机，不上传）</span>
              <div className="key-input-row">
                <input
                  type={showKey ? 'text' : 'password'}
                  className="text-input"
                  value={settings.aiApiKey}
                  placeholder="sk-..."
                  onChange={(e) => onUpdateSettings({ aiApiKey: e.target.value })}
                />
                <button type="button" className="btn-ghost btn-sm" onClick={() => setShowKey((s) => !s)}>
                  {showKey ? '隐藏' : '显示'}
                </button>
              </div>
            </label>
          )}

          <label className="field-group">
            <span>创造力 Temperature ({settings.aiTemperature.toFixed(2)})</span>
            <input
              type="range"
              min={0}
              max={1.5}
              step={0.05}
              value={settings.aiTemperature}
              onChange={(e) => onUpdateSettings({ aiTemperature: Number(e.target.value) })}
            />
          </label>

          <label className="field-group span-2">
            <span>自定义补充 System Prompt（可选，会拼接在所选人设之后）</span>
            <textarea
              className="text-area"
              rows={2}
              value={settings.aiCustomSystemPrompt}
              placeholder="例如：回答尽量控制在 3 句话以内；我主要写 TypeScript 和 C#。"
              onChange={(e) => onUpdateSettings({ aiCustomSystemPrompt: e.target.value })}
            />
          </label>
        </div>

        {aiTestStatus.message && (
          <div className={`test-result-box ${aiTestStatus.ok ? 'ok' : 'err'}`}>
            {aiTestStatus.ok ? '✓' : '✕'} {aiTestStatus.message}
            {aiTestStatus.latencyMs ? ` (${aiTestStatus.latencyMs}ms)` : ''}
          </div>
        )}
      </div>

      {/* Appearance & Behavior */}
      <div className="panel-card">
        <div className="card-title">桌宠外观与窗口行为</div>
        <div className="behavior-grid">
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

      {/* About & Auto Update */}
      <div className="panel-card">
        <div className="update-card-top">
          <div className="about-head">
            <img className="about-logo" src={uiAssetUrl('logo.png')} alt="HakimiPet Logo" />
            <div>
              <div className="about-title-row">
                <h3>HakimiPet · 哈基米高品质 Windows 桌宠</h3>
                <span className="update-version-pill">v{currentVersion}</span>
                {updateState?.hasUpdate && updateState.latestVersion && (
                  <span className="update-version-pill new">发现 v{updateState.latestVersion}</span>
                )}
              </div>
              <p className="about-sub">
                .NET 11 + WebView2 + WebGL2 + React 19 · 100 套高清雪碧图 + 51 套 Live2D 动态立绘 · 多 AI 引擎实时监控
              </p>
            </div>
          </div>

          <div className="update-head-actions">
            <button
              type="button"
              className="btn-primary btn-sm"
              disabled={isUpdateBusy}
              onClick={onCheckForUpdates}
            >
              {updateStatus === 'checking' ? '检查中…' : '🔄 检查更新'}
            </button>
            <button
              type="button"
              className="btn-ghost btn-sm"
              onClick={() => onOpenReleasePage(updateState?.releaseUrl)}
            >
              发布页
            </button>
          </div>
        </div>

        <div className="update-pref-row">
          <label className="switch-label">
            <input
              type="checkbox"
              checked={settings.autoCheckUpdates}
              onChange={(e) => onUpdateSettings({ autoCheckUpdates: e.target.checked })}
            />
            <span>每次启动自动静默检查更新（发现新版时礼盒气泡与红点提醒）</span>
          </label>
          {updateState && updateState.lastCheckedAtMs > 0 && (
            <span className="update-checked-time">上次检查：{formatTimeShort(updateState.lastCheckedAtMs)}</span>
          )}
        </div>

        {updateStatus === 'up_to_date' && (
          <div className="test-result-box ok">
            ✓ 当前 v{currentVersion} 已是最新版本，无需更新
          </div>
        )}

        {updateStatus === 'available' && updateState && (
          <div className="update-box">
            <div className="update-box-head">
              <div>
                <strong>🎉 新版本可用：{updateState.releaseName || `v${updateState.latestVersion}`}</strong>
                <div className="update-hint">
                  {updateState.canInAppUpdate
                    ? isIncrementalUpdate
                      ? `轻量增量更新包 ${updateState.assetName ?? ''}（约 ${formatByteSize(updateState.assetSizeBytes)}）· 自动保留本地 2x 图集与全部个人配置，无需手动重下完整包`
                      : `完整便携包 ${updateState.assetName ?? ''}（约 ${formatByteSize(updateState.assetSizeBytes)}）· 升级过程完整保留个人配置与聊天记录`
                    : updateState.isDevWorkspace
                      ? '当前运行于源码开发目录，已启用防覆盖保护，请使用 git pull 或前往 GitHub 发布页查看。'
                      : '该版本未附带可下载的便携版压缩包，请点击右侧前往 GitHub 发布页查看。'}
                </div>
              </div>
              {updateState.releaseNotes && (
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  onClick={() => setNotesExpanded((v) => !v)}
                >
                  {notesExpanded ? '收起日志' : '更新日志'}
                </button>
              )}
            </div>

            {notesExpanded && updateState.releaseNotes && (
              <pre className="update-notes">{updateState.releaseNotes}</pre>
            )}

            <div className="update-actions-row">
              {updateState.canInAppUpdate && (
                <button type="button" className="btn-primary btn-sm" onClick={onStartUpdate}>
                  {isIncrementalUpdate
                    ? `⚡ 应用内一键更新（仅 ${formatByteSize(updateState.assetSizeBytes)}）`
                    : `⬇ 一键下载并更新（${formatByteSize(updateState.assetSizeBytes)}）`}
                </button>
              )}
              <button
                type="button"
                className="btn-ghost btn-sm"
                onClick={() => onOpenReleasePage(updateState.releaseUrl)}
              >
                前往 GitHub 发布页
              </button>
            </div>
          </div>
        )}

        {updateStatus === 'downloading' && updateState && (
          <div className="update-box">
            <div className="update-box-head">
              <strong>
                {isIncrementalUpdate
                  ? `⚡ 正在下载 v${updateState.latestVersion} 轻量更新包… ${updateState.percent}%`
                  : `⬇ 正在下载 v${updateState.latestVersion} 完整包… ${updateState.percent}%`}
              </strong>
              <button type="button" className="btn-ghost btn-sm" onClick={onCancelUpdate}>
                取消下载
              </button>
            </div>
            <div className="update-progress-track">
              <div className="update-progress-fill" style={{ width: `${Math.max(2, updateState.percent)}%` }} />
            </div>
            <div className="update-hint">
              {formatByteSize(updateState.downloadedBytes)} / {formatByteSize(updateState.totalBytes)}
              {updateState.speedBytesPerSec > 0 ? ` · ${formatByteSize(updateState.speedBytesPerSec)}/s` : ''}
            </div>
          </div>
        )}

        {updateStatus === 'verifying' && (
          <div className="update-box">
            <strong>
              {isIncrementalUpdate ? '🔒 正在校验 SHA-256 并解压轻量更新包…' : '🔒 正在校验 SHA-256 并解压新版完整包…'}
            </strong>
            <div className="update-hint">
              {isIncrementalUpdate
                ? '即将自动热替换程序与界面文件并重启，本地 2x 图集与全部个人配置保持不变。'
                : '完整包体积较大，解压可能需要数秒；完成后将自动替换并重启，全部个人配置保持不变。'}
            </div>
          </div>
        )}

        {updateStatus === 'applying' && (
          <div className="update-box">
            <strong>🚀 校验通过！正在退出并替换新版本，稍候自动重新启动…</strong>
          </div>
        )}

        {updateStatus === 'error' && updateState?.errorMessage && (
          <div className="test-result-box err">
            <div>✕ {updateState.errorMessage}</div>
            <div className="update-actions-row" style={{ marginTop: 8 }}>
              <button type="button" className="btn-ghost btn-sm" onClick={onCheckForUpdates}>
                重试检查
              </button>
              <button
                type="button"
                className="btn-ghost btn-sm"
                onClick={() => onOpenReleasePage(updateState.releaseUrl)}
              >
                前往手动下载
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
