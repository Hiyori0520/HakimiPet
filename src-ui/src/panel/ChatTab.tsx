import React, { useEffect, useRef, useState } from 'react';
import type { ChatMessageRecord, ChatStoreData, MultiEngineHubSnapshot, PanelSettingsDto } from '../types';
import { getPersona } from '../director/personas';
import { moodStickerUrl, resolveMoodSticker } from '../utils/moodSticker';
import { formatTokens } from '../utils/format';

interface ChatTabProps {
  settings: PanelSettingsDto;
  monitor: MultiEngineHubSnapshot | null;
  store: ChatStoreData;
  streaming: boolean;
  streamContent: string;
  streamReasoning: string;
  errorMsg: string | null;
  onSend: (text: string, systemPrompt: string) => void;
  onCancel: () => void;
  onClear: () => void;
  onOpenAiConfig: () => void;
}

const STARTER_PROMPTS = [
  '用现在的人设跟我打个招呼吧~',
  '帮我看看现在各个 AI 引擎的额度和状态怎么样？',
  '今天中午吃什么好？给我 3 个有创意的建议',
  '写一个 TypeScript 通用防抖函数并附简短注释',
];

function buildLiveContextNote(monitor: MultiEngineHubSnapshot | null): string {
  if (!monitor) return '';
  const detected = monitor.engines.filter((e) => e.detected);
  if (detected.length === 0) return '';
  const summary = detected
    .map((e) => {
      const q = e.limitingQuota != null ? `剩余配额${Math.round(e.limitingQuota * 100)}%` : '';
      const p5 = e.primaryQuota?.remaining != null ? `5h:${Math.round(e.primaryQuota.remaining * 100)}%` : '';
      const wk = e.secondaryQuota?.remaining != null ? `周:${Math.round(e.secondaryQuota.remaining * 100)}%` : '';
      const qStr = [p5, wk].filter(Boolean).join('/') || q;
      return `${e.name}(${e.activityLabel}${qStr ? `, ${qStr}` : ''})`;
    })
    .join('；');
  return `\n[当前桌面实时监控上下文：${summary}]`;
}

/** Lightweight safe formatter: code fences + inline code + line breaks */
function renderMessageBody(text: string): React.ReactNode {
  const parts = text.split(/(```[\s\S]*?```)/g);
  return parts.map((segment, idx) => {
    if (segment.startsWith('```') && segment.endsWith('```')) {
      const inner = segment.slice(3, -3);
      const firstNewline = inner.indexOf('\n');
      const lang = firstNewline > -1 ? inner.slice(0, firstNewline).trim() : '';
      const code = firstNewline > -1 ? inner.slice(firstNewline + 1) : inner;
      return (
        <pre key={idx} className="chat-code-block">
          {lang ? <span className="chat-code-lang">{lang}</span> : null}
          <code>{code}</code>
        </pre>
      );
    }

    const inlineParts = segment.split(/(`[^`\n]+`)/g);
    return (
      <span key={idx} className="chat-text-chunk">
        {inlineParts.map((chunk, j) =>
          chunk.startsWith('`') && chunk.endsWith('`') ? (
            <code key={j} className="chat-inline-code">
              {chunk.slice(1, -1)}
            </code>
          ) : (
            chunk
          ),
        )}
      </span>
    );
  });
}

export const ChatTab: React.FC<ChatTabProps> = ({
  settings,
  monitor,
  store,
  streaming,
  streamContent,
  streamReasoning,
  errorMsg,
  onSend,
  onCancel,
  onClear,
  onOpenAiConfig,
}) => {
  const [input, setInput] = useState('');
  const [injectMonitorCtx, setInjectMonitorCtx] = useState(true);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const persona = getPersona(settings.persona, {
    name: settings.customPersonaName,
    shortName: settings.customPersonaShortName,
    tagline: settings.customPersonaTagline,
    systemPrompt: settings.customPersonaPrompt,
    styleBase: settings.customPersonaStyleBase,
    catchphrase: settings.customPersonaCatchphrase,
    lines: settings.customPersonaLines,
  });
  const needsKey = settings.aiProvider !== 'ollama' && !settings.aiApiKey.trim();

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [store.messages.length, streamContent, streamReasoning]);

  const composeSystemPrompt = () => {
    const custom = settings.aiCustomSystemPrompt.trim();
    const monitorNote = injectMonitorCtx ? buildLiveContextNote(monitor) : '';
    return `${persona.systemPrompt}${custom ? `\n${custom}` : ''}${monitorNote}`;
  };

  const handleSubmit = (overrideText?: string) => {
    const text = (overrideText ?? input).trim();
    if (!text || streaming) return;
    if (!overrideText) setInput('');
    onSend(text, composeSystemPrompt());
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const providerLabel =
    settings.aiProvider === 'gemini'
      ? 'Gemini'
      : settings.aiProvider === 'ollama'
        ? 'Ollama 本地'
        : 'OpenAI 兼容';

  return (
    <div className="panel-tab-col chat-tab">
      <div className="tab-header">
        <div>
          <h2 className="tab-title">AI 流式对话</h2>
          <div className="tab-subtitle">
            当前人设：<strong>{persona.name}</strong> · 通道：
            <span className="pill-inline">
              {providerLabel} / {settings.aiModel || '未填模型'}
            </span>
          </div>
        </div>
        <div className="tab-header-actions">
          <span className="stat-chip">
            今日 {store.todayCalls} 次 · {formatTokens(store.todayTokens)} tok
          </span>
          <label className="mini-toggle" title="让哈基米知道当前各 AI 引擎的实时额度与运行状态">
            <input
              type="checkbox"
              checked={injectMonitorCtx}
              onChange={(e) => setInjectMonitorCtx(e.target.checked)}
            />
            <span>同步引擎上下文</span>
          </label>
          <button type="button" className="btn-ghost" onClick={onOpenAiConfig}>
            配置 API
          </button>
          <button
            type="button"
            className="btn-ghost"
            onClick={onClear}
            disabled={store.messages.length === 0 && !streaming}
          >
            清空
          </button>
        </div>
      </div>

      {needsKey && (
        <div className="alert-banner">
          <span>
            尚未配置 <strong>{providerLabel}</strong> 的 API Key（或可切换为免 Key 的本地 Ollama）。
          </span>
          <button type="button" className="btn-primary btn-sm" onClick={onOpenAiConfig}>
            前往填写密钥
          </button>
        </div>
      )}

      <div className="chat-scroll">
        {store.messages.length === 0 && !streaming ? (
          <div className="chat-empty">
            <img
              className="chat-empty-avatar"
              src={moodStickerUrl(
                resolveMoodSticker({
                  monitor,
                  persona: settings.persona,
                  customStyleBase: settings.customPersonaStyleBase,
                  paused: settings.paused,
                }),
              )}
              alt="Hakimi"
            />
            <h3>和哈基米聊点什么吧~</h3>
            <p>对话思考与生成时会实时驱动桌面宠物同步演出，快捷键 Alt+Space 随时唤出或收起。</p>
            <div className="starter-grid">
              {STARTER_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  className="starter-chip"
                  onClick={() => handleSubmit(prompt)}
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="chat-list">
            {store.messages.map((m: ChatMessageRecord) => (
              <div key={m.id} className={`chat-row ${m.role}`}>
                <div className="chat-bubble">
                  {m.role === 'assistant' && m.reasoning && (
                    <details className="chat-reasoning">
                      <summary>思考过程</summary>
                      <div className="chat-reasoning-body">{m.reasoning}</div>
                    </details>
                  )}
                  <div className="chat-body">{renderMessageBody(m.content)}</div>
                  {m.role === 'assistant' && (m.model || m.tokens) && (
                    <div className="chat-meta">
                      {m.model ? <span>{m.model}</span> : null}
                      {m.tokens ? <span>~{formatTokens(m.tokens)} tok</span> : null}
                    </div>
                  )}
                </div>
              </div>
            ))}

            {streaming && (
              <div className="chat-row assistant">
                <div className="chat-bubble streaming">
                  {streamReasoning && (
                    <details className="chat-reasoning" open>
                      <summary>深度思考中…</summary>
                      <div className="chat-reasoning-body">{streamReasoning}</div>
                    </details>
                  )}
                  <div className="chat-body">
                    {streamContent ? (
                      renderMessageBody(streamContent)
                    ) : (
                      <span className="typing-dots">哈基米思考中…</span>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {errorMsg && <div className="chat-error-box">⚠ {errorMsg}</div>}
        <div ref={bottomRef} />
      </div>

      <div className="chat-composer">
        <textarea
          className="chat-input"
          rows={2}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="输入消息…（Enter 发送，Shift+Enter 换行）"
        />
        {streaming ? (
          <button type="button" className="btn-danger" onClick={onCancel}>
            停止
          </button>
        ) : (
          <button
            type="button"
            className="btn-primary"
            onClick={() => handleSubmit()}
            disabled={!input.trim()}
          >
            发送
          </button>
        )}
      </div>
    </div>
  );
};
