import type { HostToPanelMessage, HostToUiMessage, PanelToHostMessage, UiToHostMessage } from '../types';

declare global {
  interface Window {
    chrome?: {
      webview?: {
        postMessage(message: unknown): void;
        addEventListener(type: 'message', listener: (ev: { data: unknown }) => void): void;
        removeEventListener(type: 'message', listener: (ev: { data: unknown }) => void): void;
      };
    };
  }
}

const isWebView2 = Boolean(window.chrome?.webview);

export function assetUrl(relativePath: string): string {
  const clean = relativePath.replace(/^\/+/, '');
  return isWebView2 ? `https://assets.hakimipet.local/${clean}` : `/assets-optimized/${clean}`;
}

export function uiAssetUrl(relativePath: string): string {
  const clean = relativePath.replace(/^\/+/, '');
  return isWebView2 ? `https://uiassets.hakimipet.local/${clean}` : `/assets-ui/${clean}`;
}

export function postToHost(msg: UiToHostMessage): void {
  window.chrome?.webview?.postMessage(msg);
}

export function postPanelMessage(msg: PanelToHostMessage): void {
  window.chrome?.webview?.postMessage(msg);
}

function subscribeWebMessage<T extends { type: string }>(handler: (msg: T) => void): () => void {
  const wv = window.chrome?.webview;
  if (!wv) return () => {};
  const listener = (ev: { data: unknown }) => {
    const data = typeof ev.data === 'string' ? safeParse(ev.data) : ev.data;
    if (data && typeof data === 'object' && 'type' in data) {
      handler(data as T);
    }
  };
  wv.addEventListener('message', listener);
  return () => wv.removeEventListener('message', listener);
}

export function subscribeHostMessages(handler: (msg: HostToUiMessage) => void): () => void {
  return subscribeWebMessage(handler);
}

export function subscribePanelMessages(handler: (msg: HostToPanelMessage) => void): () => void {
  return subscribeWebMessage(handler);
}

function safeParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
