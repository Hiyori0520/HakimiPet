import React, { useState } from 'react';
import type { BuiltInPersonaId, ChatterMode, PanelSettingsDto } from '../types';
import {
  BUILTIN_PERSONA_ORDER,
  BUILTIN_PERSONAS,
  CUSTOM_PERSONA_TEMPLATES,
  buildCustomPersonaPreset,
} from '../director/personas';

interface PersonaTabProps {
  settings: PanelSettingsDto;
  onUpdateSettings: (patch: Partial<PanelSettingsDto>) => void;
  onTriggerChatter: (mode: ChatterMode) => void;
}

export const PersonaTab: React.FC<PersonaTabProps> = ({
  settings,
  onUpdateSettings,
  onTriggerChatter,
}) => {
  const [customEditorOpen, setCustomEditorOpen] = useState(settings.persona === 'custom');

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

  return (
    <div className="panel-tab-scroll">
      <div className="tab-header">
        <div>
          <h2 className="tab-title">性格人设</h2>
          <div className="tab-subtitle">
            气泡台词、随机吐槽与 AI 对话同步生效；支持 4 套内置人格与自由定制专属词库
          </div>
        </div>
      </div>

      {/* Persona Presets & Custom Persona Builder */}
      <div className="panel-card">
        <div className="card-header-row">
          <div>
            <div className="card-title">性格人设预设与自定义</div>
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
    </div>
  );
};
