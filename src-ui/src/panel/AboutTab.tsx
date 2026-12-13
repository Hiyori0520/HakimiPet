import React, { useState } from 'react';
import type { PanelSettingsDto, UpdateStateSnapshot } from '../types';
import { uiAssetUrl } from '../bridge/hostBridge';

interface AboutTabProps {
  settings: PanelSettingsDto;
  updateState: UpdateStateSnapshot | null;
  onUpdateSettings: (patch: Partial<PanelSettingsDto>) => void;
  onCheckForUpdates: () => void;
  onStartUpdate: () => void;
  onApplyUpdate: () => void;
  onCancelUpdate: () => void;
  onOpenReleasePage: (url?: string) => void;
}

function RestartPrompt({ state, onApplyUpdate }: {
  state: UpdateStateSnapshot;
  onApplyUpdate: () => void;
}) {
  const [deferred, setDeferred] = useState(false);

  return (
    <div className="update-box">
      <div role="status">
        <strong>v{state.latestVersion} 已准备就绪</strong>
        <div className="update-hint">
          {deferred ? '你可以继续使用桌宠，稍后回来安装更新。' : '更新包已下载并校验完成。现在退出桌宠、安装更新并自动重启吗？'}
        </div>
      </div>
      {state.errorMessage && <div className="test-result-box err" role="alert">{state.errorMessage}</div>}
      <div className="update-actions-row">
        <button type="button" className="btn-primary btn-sm" onClick={onApplyUpdate}>
          {deferred ? '重启并更新' : '立即重启'}
        </button>
        {!deferred && (
          <button type="button" className="btn-ghost btn-sm" onClick={() => setDeferred(true)}>
            稍后重启
          </button>
        )}
      </div>
    </div>
  );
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

export const AboutTab: React.FC<AboutTabProps> = ({
  settings,
  updateState,
  onUpdateSettings,
  onCheckForUpdates,
  onStartUpdate,
  onApplyUpdate,
  onCancelUpdate,
  onOpenReleasePage,
}) => {
  const [notesExpanded, setNotesExpanded] = useState(false);

  const currentVersion = updateState?.currentVersion ?? '1.0.0';
  const updateStatus = updateState?.status ?? 'idle';
  const downloadLabel = updateState?.isFilePatch ? '仅下载改动的文件' : '下载程序和界面文件';
  const isUpdateBusy =
    updateStatus === 'checking' ||
    updateStatus === 'downloading' ||
    updateStatus === 'verifying' ||
    updateStatus === 'applying';
  const canDownload = updateState?.canInAppUpdate;

  return (
    <div className="panel-tab-scroll">
      <div className="tab-header">
        <div>
          <h2 className="tab-title">关于与更新</h2>
          <div className="tab-subtitle">
            查看 HakimiPet 版本信息、应用内轻量增量更新与 GitHub 发布动态
          </div>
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
              disabled={isUpdateBusy || updateStatus === 'ready'}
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

        {updateState && updateStatus === 'available' && (
          <div className="update-box">
            <div className="update-box-head">
              <div>
                <strong>
                  🎉 新版本可用：{updateState.releaseName || `v${updateState.latestVersion}`}
                </strong>
                <div className="update-hint">
                  {canDownload
                    ? `${downloadLabel} · ${formatByteSize(updateState.assetSizeBytes)}`
                    : '这个版本暂时无法在应用内更新。'}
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
              {canDownload && (
                <button type="button" className="btn-primary btn-sm" onClick={onStartUpdate}>
                  下载最新版本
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
                正在下载 v{updateState.latestVersion}{updateState.totalBytes > 0 && ` · ${updateState.percent}%`}
              </strong>
              <button type="button" className="btn-ghost btn-sm" onClick={onCancelUpdate}>
                取消下载
              </button>
            </div>
            <progress
              className="update-progress"
              aria-label="更新下载进度"
              max={100}
              value={updateState.totalBytes > 0 ? updateState.percent : undefined}
            />
            <div className="update-hint">
              {formatByteSize(updateState.downloadedBytes)}
              {updateState.totalBytes > 0 && ` / ${formatByteSize(updateState.totalBytes)}`}
              {updateState.speedBytesPerSec > 0 ? ` · ${formatByteSize(updateState.speedBytesPerSec)}/s` : ''}
            </div>
          </div>
        )}

        {updateStatus === 'verifying' && (
          <div className="update-box" role="status">
            <strong>正在校验下载文件并准备更新…</strong>
          </div>
        )}

        {updateStatus === 'ready' && updateState && (
          <RestartPrompt state={updateState} onApplyUpdate={onApplyUpdate} />
        )}

        {updateStatus === 'applying' && (
          <div className="update-box" role="status">
            <strong>正在退出桌宠，安装完成后将自动重启…</strong>
          </div>
        )}

        {updateStatus === 'error' && updateState?.errorMessage && (
          <div className="test-result-box err">
            <div>✕ {updateState.errorMessage}</div>
            <div className="update-actions-row" style={{ marginTop: 8 }}>
              {canDownload && (
                <button type="button" className="btn-primary btn-sm" onClick={onStartUpdate}>
                  重新下载
                </button>
              )}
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
