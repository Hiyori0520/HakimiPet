import React, { useEffect, useState } from 'react';
import type { EngineSnapshot, MultiEngineHubSnapshot, WorkActivity } from '../types';
import { formatTokens } from '../utils/format';

interface MonitorsTabProps {
  monitor: MultiEngineHubSnapshot | null;
  onPinEngine: (engineId: string | null) => void;
  onClearPending: (taskId?: string) => void;
  onRefresh: () => void;
  onTriggerQuotaCheck: (engineId?: string) => void;
  onCopyClaudeHook: () => void;
  onSendTestHook: (engineId: string, activity: WorkActivity, title: string, bubble?: string) => void;
}

function formatCountdown(targetMs: number | null | undefined, nowMs: number): string {
  if (!targetMs) return '';
  const diff = targetMs - nowMs;
  if (diff <= 0) return '即将重置';
  const min = Math.round(diff / 60_000);
  if (min < 60) return `${min} 分钟后重置`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h < 24) return `${h}h ${m}m 后重置`;
  return `${Math.floor(h / 24)}d ${h % 24}h 后重置`;
}

function barTone(rem: number | null | undefined, window: string): string {
  if (window === 'context') return 'ctx';
  if (rem == null) return 'high';
  if (rem >= 0.6) return 'high';
  if (rem >= 0.35) return 'mid';
  if (rem >= 0.15) return 'low';
  return 'crit';
}

export const MonitorsTab: React.FC<MonitorsTabProps> = ({
  monitor,
  onPinEngine,
  onClearPending,
  onRefresh,
  onTriggerQuotaCheck,
  onCopyClaudeHook,
  onSendTestHook,
}) => {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [testEngine, setTestEngine] = useState('claude');
  const [testActivity, setTestActivity] = useState<WorkActivity>('writing');
  const [copiedGeneric, setCopiedGeneric] = useState(false);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  const port = monitor?.hookPort ?? 27182;
  const detected = (monitor?.engines ?? []).filter((e) => e.detected);

  const genericSnippet = `curl -X POST http://127.0.0.1:${port}/api/v1/pet/state ^
  -H "Content-Type: application/json" ^
  -d "{\\"engineId\\":\\"opencode\\",\\"activity\\":\\"writing\\",\\"title\\":\\"重构核心模块\\",\\"remaining\\":0.78}"`;

  const copyGenericSnippet = () => {
    navigator.clipboard?.writeText(genericSnippet).then(() => {
      setCopiedGeneric(true);
      setTimeout(() => setCopiedGeneric(false), 2000);
    });
  };

  return (
    <div className="panel-tab-scroll">
      <div className="tab-header">
        <div>
          <h2 className="tab-title">多引擎实时监控 & Agent Hook 中心</h2>
          <div className="tab-subtitle">
            已自动检测 <strong>{detected.length}</strong> 个本机引擎（Antigravity / Codex / Claude Code / DSH / Copilot）
          </div>
        </div>
        <div className="tab-header-actions">
          <button type="button" className="btn-ghost" onClick={() => onPinEngine(null)}>
            自动跟随活跃
          </button>
          <button type="button" className="btn-primary btn-sm" onClick={onRefresh}>
            ↻ 立即刷新实时额度
          </button>
        </div>
      </div>

      {/* Engine Cards Grid */}
      <div className="engine-cards-grid">
        {detected.map((eng: EngineSnapshot) => {
          const isPinned = monitor?.pinnedEngineId === eng.id;
          return (
            <div key={eng.id} className={`engine-card${isPinned ? ' pinned' : ''}`}>
              <div className="engine-card-top">
                <div className="engine-card-title">
                  <span className="engine-dot" style={{ backgroundColor: eng.accentColor }} />
                  <strong>{eng.name}</strong>
                  {eng.model && <span className="pill-inline">{eng.model}</span>}
                </div>
                <div className="engine-card-btns">
                  <span className="state-pill">{eng.activityLabel}</span>
                  <button
                    type="button"
                    className="btn-ghost btn-xs"
                    onClick={() => onPinEngine(isPinned ? null : eng.id)}
                  >
                    {isPinned ? '已置顶' : '置顶HUD'}
                  </button>
                  {eng.quotaTier != null && (
                    <button
                      type="button"
                      className="btn-ghost btn-xs"
                      onClick={() => onTriggerQuotaCheck(eng.id)}
                    >
                      💰 钱袋
                    </button>
                  )}
                </div>
              </div>

              <div className="engine-card-meta">
                <span>数据源：{eng.sourceDetail}</span>
                <span>
                  {eng.todayTokens > 0
                    ? `今日 ${formatTokens(eng.todayTokens)} tok`
                    : eng.lastTurnTokens > 0
                      ? `最近回合 ${formatTokens(eng.lastTurnTokens)} tok`
                      : eng.connected
                        ? '在线待命'
                        : '本地已检出'}
                </span>
              </div>

              {eng.currentTitle && <div className="engine-session-note">会话：{eng.currentTitle}</div>}

              {eng.buckets.length > 0 ? (
                <div className="engine-buckets">
                  {eng.buckets.map((b) => {
                    const pct = Math.round((b.remaining ?? 0) * 100);
                    return (
                      <div key={b.id} className="engine-bucket-item">
                        <div className="engine-bucket-row">
                          <span>
                            {b.group ? `${b.group} · ` : ''}
                            {b.label}
                          </span>
                          <span>
                            <strong>{pct}%</strong>
                            {b.resetAtMs ? ` · ${formatCountdown(b.resetAtMs, nowMs)}` : ''}
                          </span>
                        </div>
                        <div className="meter-track">
                          <div className={`meter-fill tone-${barTone(b.remaining, b.window)}`} style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="engine-empty-note">当前仅采集本地进程/会话活动与 Token（可通过下方 Hook 秒级推送状态）</div>
              )}
            </div>
          );
        })}
      </div>

      {/* Pending Completed Tasks */}
      {monitor && monitor.pendingTasks.length > 0 && (
        <div className="panel-card">
          <div className="card-header-row">
            <div className="card-title">已完成待查看任务 ({monitor.pendingTasks.length})</div>
            <button type="button" className="btn-ghost btn-sm" onClick={() => onClearPending()}>
              全部已读
            </button>
          </div>
          <div className="pending-rows">
            {monitor.pendingTasks.map((t) => (
              <div key={t.id} className="pending-row">
                <span className="pill-inline">{t.engineName}</span>
                <span className="pending-row-title">{t.title}</span>
                <button type="button" className="btn-ghost btn-xs" onClick={() => onClearPending(t.id)}>
                  已读
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Local Agent HTTP Hook Studio */}
      <div className="panel-card">
        <div className="card-header-row">
          <div className="card-title">
            本地 Agent HTTP Hook 接口{' '}
            <span className={`pill-inline${monitor?.hookRunning ? ' highlight' : ''}`}>
              {monitor?.hookRunning ? `运行中 127.0.0.1:${port}` : `端口 ${port} 未启动`}
            </span>
          </div>
          <div className="tab-header-actions">
            <button type="button" className="btn-primary btn-sm" onClick={onCopyClaudeHook}>
              一键复制 Claude Code Hook 配置
            </button>
            <button type="button" className="btn-ghost btn-sm" onClick={copyGenericSnippet}>
              {copiedGeneric ? '已复制命令 ✓' : '复制通用推送命令'}
            </button>
          </div>
        </div>

        <p className="card-desc">
          支持任意外部 AI 工具（Claude Code / DeepSeek Harness / OpenCode / Gemini CLI / Cursor / Aider / 自定义脚本）通过本地 HTTP 实时推送工作态、额度与自定义气泡，100% 本机环回零外传。
        </p>

        <pre className="code-snippet">{genericSnippet}</pre>

        <div className="hook-tester">
          <span className="tester-label">在线联动测试：</span>
          <select
            className="select-input"
            value={testEngine}
            onChange={(e) => setTestEngine(e.target.value)}
          >
            <option value="claude">Claude Code</option>
            <option value="dsh">DeepSeek Harness (DSH)</option>
            <option value="opencode">OpenCode</option>
            <option value="gemini">Gemini CLI</option>
            <option value="cursor">Cursor</option>
          </select>
          <select
            className="select-input"
            value={testActivity}
            onChange={(e) => setTestActivity(e.target.value as WorkActivity)}
          >
            <option value="writing">写代码 (work_coding)</option>
            <option value="thinking">思考中 (work_thinking)</option>
            <option value="running">运行命令 (work_busy)</option>
            <option value="eating_token">狂吃 Token (work_eat_token)</option>
            <option value="waiting">等你确认 (敲桌子)</option>
            <option value="celebrate">任务完成 (雀跃庆祝)</option>
            <option value="error">报错异常 (被吓一跳)</option>
          </select>
          <button
            type="button"
            className="btn-primary btn-sm"
            onClick={() =>
              onSendTestHook(
                testEngine,
                testActivity,
                `${testEngine.toUpperCase()} 实时联动测试`,
                `收到 ${testEngine} 的 Hook 推送：${testActivity} 喵~`,
              )
            }
          >
            发送测试事件
          </button>
        </div>
      </div>
    </div>
  );
};
