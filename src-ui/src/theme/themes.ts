export type ThemeId =
  | 'starlight_purple'
  | 'lavender_mist'
  | 'sakura_pink'
  | 'cyber_cyan'
  | 'emerald_mint'
  | 'sunset_amber'
  | 'cloud_snow'
  | 'rose_cream';

interface ThemePreset {
  id: ThemeId;
  name: string;
  mode: 'dark' | 'light';
  accent: string;
  accentSecondary: string;
  previewBg: string;
}

export const THEME_PRESETS: ThemePreset[] = [
  {
    id: 'starlight_purple',
    name: '星光紫夜',
    mode: 'dark',
    accent: '#a855f7',
    accentSecondary: '#7c3aed',
    previewBg: '#141122',
  },
  {
    id: 'lavender_mist',
    name: '薰衣草浅紫',
    mode: 'light',
    accent: '#7c3aed',
    accentSecondary: '#9333ea',
    previewBg: '#f5f2ff',
  },
  {
    id: 'sakura_pink',
    name: '樱花粉夜',
    mode: 'dark',
    accent: '#f472b6',
    accentSecondary: '#db2777',
    previewBg: '#1f1220',
  },
  {
    id: 'cyber_cyan',
    name: '极光青蓝',
    mode: 'dark',
    accent: '#38bdf8',
    accentSecondary: '#0284c7',
    previewBg: '#0d1926',
  },
  {
    id: 'emerald_mint',
    name: '森系薄荷',
    mode: 'dark',
    accent: '#10b981',
    accentSecondary: '#059669',
    previewBg: '#0d1d1a',
  },
  {
    id: 'sunset_amber',
    name: '落日琥珀',
    mode: 'dark',
    accent: '#f59e0b',
    accentSecondary: '#ea580c',
    previewBg: '#1f160e',
  },
  {
    id: 'cloud_snow',
    name: '晴空浅白',
    mode: 'light',
    accent: '#2563eb',
    accentSecondary: '#0ea5e9',
    previewBg: '#f3f7ff',
  },
  {
    id: 'rose_cream',
    name: '草莓奶油',
    mode: 'light',
    accent: '#e11d48',
    accentSecondary: '#f43f5e',
    previewBg: '#fff5f7',
  },
];

export function getThemePreset(id?: string | null): ThemePreset {
  return THEME_PRESETS.find((t) => t.id === id) ?? THEME_PRESETS[0];
}

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean.padEnd(6, 'a').slice(0, 6);
  const n = Number.parseInt(full, 16);
  if (Number.isNaN(n)) return [168, 85, 247];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function mixRgb(a: [number, number, number], b: [number, number, number], t: number): string {
  const r = Math.round(a[0] + (b[0] - a[0]) * t);
  const g = Math.round(a[1] + (b[1] - a[1]) * t);
  const bl = Math.round(a[2] + (b[2] - a[2]) * t);
  return `rgb(${r}, ${g}, ${bl})`;
}

export function applyThemeToDocument(themeId?: string | null, customColor?: string | null): void {
  const preset = getThemePreset(themeId);
  const validCustom = customColor && /^#[0-9a-fA-F]{6}$/.test(customColor.trim()) ? customColor.trim() : '';
  const accentHex = validCustom || preset.accent;
  const rgb = parseHexRgb(accentHex);
  const [r, g, b] = rgb;
  const isLight = preset.mode === 'light';

  const root = document.documentElement;
  root.dataset.themeMode = preset.mode;
  root.dataset.themeId = preset.id;

  // Accent tokens
  root.style.setProperty('--accent', accentHex);
  root.style.setProperty('--accent-rgb', `${r}, ${g}, ${b}`);
  root.style.setProperty(
    '--accent-strong',
    validCustom ? mixRgb(rgb, [0, 0, 0], 0.16) : preset.accentSecondary,
  );
  root.style.setProperty(
    '--accent-light',
    isLight ? mixRgb(rgb, [0, 0, 0], 0.12) : mixRgb(rgb, [255, 255, 255], 0.42),
  );
  root.style.setProperty('--accent-soft', `rgba(${r}, ${g}, ${b}, ${isLight ? 0.13 : 0.22})`);
  root.style.setProperty('--accent-soft-hover', `rgba(${r}, ${g}, ${b}, ${isLight ? 0.22 : 0.34})`);
  root.style.setProperty('--accent-border', `rgba(${r}, ${g}, ${b}, ${isLight ? 0.36 : 0.46})`);
  root.style.setProperty('--accent-glow', `rgba(${r}, ${g}, ${b}, ${isLight ? 0.18 : 0.28})`);
  root.style.setProperty('--accent-tint-bg', `rgba(${r}, ${g}, ${b}, ${isLight ? 0.08 : 0.15})`);

  if (isLight) {
    // Crisp frosted lavender/snow light surfaces (matches Reference Image 3 & 4!)
    root.style.setProperty('--hud-pill-bg', 'rgba(252, 250, 255, 0.92)');
    root.style.setProperty('--hud-pill-hover', 'rgba(255, 255, 255, 0.98)');
    root.style.setProperty('--hud-card-bg', 'rgba(250, 248, 255, 0.95)');
    root.style.setProperty('--hud-box-bg', 'rgba(255, 255, 255, 0.78)');
    root.style.setProperty('--hud-box-hover', 'rgba(255, 255, 255, 0.96)');
    root.style.setProperty('--hud-seg-bg', `rgba(${r}, ${g}, ${b}, 0.08)`);
    root.style.setProperty('--hud-border', `rgba(${r}, ${g}, ${b}, 0.18)`);
    root.style.setProperty('--hud-border-subtle', 'rgba(30, 27, 58, 0.08)');
    root.style.setProperty('--hud-track-bg', `rgba(${r}, ${g}, ${b}, 0.14)`);
    root.style.setProperty('--hud-shadow', '0 14px 34px rgba(30, 20, 60, 0.16)');
    root.style.setProperty('--hud-pill-shadow', '0 6px 16px rgba(30, 20, 60, 0.15)');

    root.style.setProperty('--text-primary', '#1e1633');
    root.style.setProperty('--text-secondary', '#433860');
    root.style.setProperty('--text-muted', '#746890');
    root.style.setProperty('--bubble-bg', 'rgba(252, 250, 255, 0.95)');
    root.style.setProperty('--bubble-text', '#1e1633');

    // Control Panel light surface tokens
    root.style.setProperty('--panel-bg', preset.previewBg);
    root.style.setProperty('--panel-sidebar-bg', 'rgba(255, 255, 255, 0.78)');
    root.style.setProperty('--panel-card-bg', 'rgba(255, 255, 255, 0.84)');
    root.style.setProperty('--panel-input-bg', 'rgba(255, 255, 255, 0.95)');
    root.style.setProperty('--panel-code-bg', '#f1eefb');
    root.style.setProperty('--panel-code-text', '#2d234a');
    root.style.setProperty('--panel-btn-ghost-bg', 'rgba(30, 22, 51, 0.05)');
    root.style.setProperty('--panel-btn-ghost-border', 'rgba(30, 22, 51, 0.12)');
    root.style.setProperty('--panel-subtle-bg', 'rgba(30, 22, 51, 0.04)');
    root.style.setProperty('--panel-assistant-bg', 'rgba(255, 255, 255, 0.92)');
    root.style.setProperty('--panel-warn-bg', 'rgba(245, 158, 11, 0.12)');
    root.style.setProperty('--panel-warn-text', '#92400e');
    root.style.setProperty('--panel-err-bg', 'rgba(239, 68, 68, 0.1)');
    root.style.setProperty('--panel-err-text', '#b91c1c');
    root.style.setProperty('--panel-ok-bg', 'rgba(16, 185, 129, 0.12)');
    root.style.setProperty('--panel-ok-text', '#065f46');
  } else {
    // Rich deep dark glass surfaces tinted gently by theme previewBg
    const bgRgb = parseHexRgb(preset.previewBg);
    root.style.setProperty('--hud-pill-bg', `rgba(${bgRgb[0] + 6}, ${bgRgb[1] + 6}, ${bgRgb[2] + 10}, 0.9)`);
    root.style.setProperty('--hud-pill-hover', `rgba(${bgRgb[0] + 14}, ${bgRgb[1] + 12}, ${bgRgb[2] + 18}, 0.96)`);
    root.style.setProperty('--hud-card-bg', `rgba(${bgRgb[0]}, ${bgRgb[1]}, ${bgRgb[2]}, 0.93)`);
    root.style.setProperty('--hud-box-bg', 'rgba(255, 255, 255, 0.048)');
    root.style.setProperty('--hud-box-hover', 'rgba(255, 255, 255, 0.09)');
    root.style.setProperty('--hud-seg-bg', 'rgba(255, 255, 255, 0.05)');
    root.style.setProperty('--hud-border', `rgba(${r}, ${g}, ${b}, 0.28)`);
    root.style.setProperty('--hud-border-subtle', 'rgba(255, 255, 255, 0.085)');
    root.style.setProperty('--hud-track-bg', 'rgba(255, 255, 255, 0.11)');
    root.style.setProperty('--hud-shadow', '0 18px 44px rgba(5, 3, 14, 0.58)');
    root.style.setProperty('--hud-pill-shadow', '0 6px 18px rgba(0, 0, 0, 0.38)');

    root.style.setProperty('--text-primary', '#f8f6ff');
    root.style.setProperty('--text-secondary', '#e2daf5');
    root.style.setProperty('--text-muted', 'rgba(203, 194, 228, 0.72)');
    root.style.setProperty('--bubble-bg', `rgba(${bgRgb[0] + 4}, ${bgRgb[1] + 4}, ${bgRgb[2] + 8}, 0.92)`);
    root.style.setProperty('--bubble-text', '#f8f6ff');

    // Control Panel dark surface tokens
    root.style.setProperty('--panel-bg', preset.previewBg);
    root.style.setProperty('--panel-sidebar-bg', `rgba(${bgRgb[0]}, ${bgRgb[1]}, ${bgRgb[2]}, 0.88)`);
    root.style.setProperty('--panel-card-bg', `rgba(${bgRgb[0] + 10}, ${bgRgb[1] + 8}, ${bgRgb[2] + 14}, 0.76)`);
    root.style.setProperty('--panel-input-bg', 'rgba(10, 8, 20, 0.82)');
    root.style.setProperty('--panel-code-bg', 'rgba(9, 7, 18, 0.9)');
    root.style.setProperty('--panel-code-text', '#cbd5e1');
    root.style.setProperty('--panel-btn-ghost-bg', 'rgba(255, 255, 255, 0.055)');
    root.style.setProperty('--panel-btn-ghost-border', 'rgba(255, 255, 255, 0.14)');
    root.style.setProperty('--panel-subtle-bg', 'rgba(255, 255, 255, 0.045)');
    root.style.setProperty('--panel-assistant-bg', `rgba(${bgRgb[0] + 14}, ${bgRgb[1] + 11}, ${bgRgb[2] + 18}, 0.88)`);
    root.style.setProperty('--panel-warn-bg', 'rgba(245, 158, 11, 0.14)');
    root.style.setProperty('--panel-warn-text', '#fde68a');
    root.style.setProperty('--panel-err-bg', 'rgba(239, 68, 68, 0.16)');
    root.style.setProperty('--panel-err-text', '#fecaca');
    root.style.setProperty('--panel-ok-bg', 'rgba(16, 185, 129, 0.16)');
    root.style.setProperty('--panel-ok-text', '#a7f3d0');
  }
}
