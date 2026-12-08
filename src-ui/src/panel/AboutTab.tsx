import React, { useState } from 'react';
import type { PanelSettingsDto, UpdateStateSnapshot } from '../types';
import { uiAssetUrl } from '../bridge/hostBridge';

interface AboutTabProps {
  settings: PanelSettingsDto;
  updateState: UpdateStateSnapshot | null;
  onUpdateSettings: (patch: Partial<PanelSettingsDto>) => void;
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

export const AboutTab: React.FC<AboutTabProps> = ({
  settings,
  updateState,
  onUpdateSettings,
  onCheckForUpdates,
  onStartUpdate,
  onCancelUpdate,
  onOpenReleasePage,
}) => {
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
