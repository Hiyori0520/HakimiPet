import React, { useState } from 'react';
import type { AiProviderId, PanelSettingsDto } from '../types';

interface AiConfigTabProps {
  settings: PanelSettingsDto;
  aiTestStatus: { testing: boolean; ok?: boolean; message?: string; latencyMs?: number };
  onUpdateSettings: (patch: Partial<PanelSettingsDto>) => void;
  onTestAiConnection: () => void;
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
    model: 'deepseek-flash',
    hint: '兼容 OpenAI 协议，支持 deepseek-flash / deepseek-v4-pro',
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

export const AiConfigTab: React.FC<AiConfigTabProps> = ({
  settings,
  aiTestStatus,
  onUpdateSettings,
  onTestAiConnection,
}) => {
  const [showKey, setShowKey] = useState(false);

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
          <h2 className="tab-title">AI 接口配置</h2>
          <div className="tab-subtitle">
            所有密钥与接口配置仅保存在本机 %LOCALAPPDATA%\HakimiPet\settings.json，绝不上传
          </div>
        </div>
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
              placeholder="例如 gpt-4o-mini / deepseek-flash / gemini-2.5-flash"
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
    </div>
  );
};
