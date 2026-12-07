import type { BuiltInPersonaId, MultiEngineHubSnapshot, PersonaId, WorkActivity } from '../types';
import { uiAssetUrl } from '../bridge/hostBridge';

const ALL_STICKERS = [
  'annoyed',
  'coaxed',
  'fest_midautumn',
  'fest_national',
  'forgiven',
  'happy',
  'idle',
  'pat',
  'proud',
  'reading',
  'redhot',
  'running',
  'searching',
  'sleeping',
  'stretch',
  'sulk',
  'surprised',
  'thinking',
  'writing',
  'yawn',
] as const;

type MoodStickerName = (typeof ALL_STICKERS)[number];

/**
 * Pick a fitting static sticker from assets-ui/stickers/*.webp based on live AI activity,
 * quota pressure, current action, persona, or calendar date.
 */
export function resolveMoodSticker(opts: {
  monitor?: MultiEngineHubSnapshot | null;
  activity?: WorkActivity | null;
  actionName?: string | null;
  persona?: PersonaId;
  customStyleBase?: BuiltInPersonaId;
  paused?: boolean;
}): MoodStickerName {
  const { monitor, actionName, paused } = opts;
  const persona: BuiltInPersonaId =
    opts.persona === 'custom'
      ? opts.customStyleBase ?? 'genki_default'
      : opts.persona ?? 'genki_default';
  const act = opts.activity ?? monitor?.aggregateActivity ?? 'idle';

  if (paused) return 'sleeping';

  // Special seasonal/festival dates
  const now = new Date();
  const mm = now.getMonth() + 1;
  const dd = now.getDate();
  if (mm === 10 && dd >= 1 && dd <= 7) return 'fest_national';

  // Match active sprite action mood cues first when something expressive is playing
  if (actionName) {
    if (actionName.includes('小憩') || actionName.includes('沉眠')) return 'sleeping';
    if (actionName.includes('哈欠')) return 'yawn';
    if (actionName.includes('伸懒腰')) return 'stretch';
    if (actionName.includes('吓一跳') || actionName.includes('害羞')) return 'surprised';
    if (actionName.includes('生气') || actionName.includes('气急败坏')) return 'annoyed';
    if (actionName.includes('傲娇')) return 'sulk';
    if (actionName.includes('摸摸')) return 'pat';
    if (actionName.includes('哄')) return 'coaxed';
    if (actionName.includes('原谅')) return 'forgiven';
    if (actionName.includes('中秋') || actionName.includes('月饼')) return 'fest_midautumn';
  }

  // Quota very low -> redhot alert sticker
  if (monitor?.lowestQuota != null && monitor.lowestQuota <= 0.15 && act === 'idle') {
    return 'redhot';
  }

  switch (act) {
    case 'thinking':
      return 'thinking';
    case 'reading':
      return 'reading';
    case 'writing':
      return 'writing';
    case 'running':
      return (monitor?.totalRunning ?? 0) >= 2 ? 'redhot' : 'running';
    case 'searching':
      return 'searching';
    case 'archiving':
    case 'delegating':
      return 'running';
    case 'eating_token':
      return 'redhot';
    case 'waiting':
      return 'surprised';
    case 'celebrate':
      return persona === 'tsundere' ? 'proud' : 'happy';
    case 'error':
      return persona === 'tsundere' ? 'annoyed' : 'surprised';
    case 'offline':
      return 'yawn';
    default: {
      if (persona === 'tsundere') return 'sulk';
      if (persona === 'gentle') return 'pat';
      if (persona === 'coder_buddy') return 'proud';
      return 'idle';
    }
  }
}

export function moodStickerUrl(name: MoodStickerName): string {
  return uiAssetUrl(`stickers/${name}.webp`);
}
