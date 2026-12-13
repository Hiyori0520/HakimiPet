import type { ActionDef } from '../types';

export const DEFAULT_ANIMATION_SPEED = 1.0;
export const MIN_ANIMATION_SPEED = 0.5;
export const MAX_ANIMATION_SPEED = 1.5;

export const DEFAULT_SPRITE_NATURAL_FPS = 15;
export const LIVE2D_DURATION_SCALE = 1.25;

export interface AnimationSpeedPreset {
  label: string;
  shortLabel: string;
  value: number;
}

export const ANIMATION_SPEED_PRESETS: readonly AnimationSpeedPreset[] = [
  { label: '舒缓 (0.75x)', shortLabel: '0.75x', value: 0.75 },
  { label: '轻柔 (0.85x)', shortLabel: '0.85x', value: 0.85 },
  { label: '自然 (1.0x)', shortLabel: '1.0x', value: 1.0 },
  { label: '轻快 (1.2x)', shortLabel: '1.2x', value: 1.2 },
  { label: '活力 (1.4x)', shortLabel: '1.4x', value: 1.4 },
];

/**
 * Calibrated natural playback FPS per sprite action.
 *
 * The 100 source sprite sheets are 8x15 = 120 frames captured from ~8s clips
 * (native ~15fps), but originally exported with a hardcoded 24fps (30fps for
 * land_squash) in manifest.json — causing a ~1.6x fast-forward feel across
 * nearly every action. Using explicit per-action target FPS ensures identical
 * natural pacing for both fresh full packages and incremental updates (whose
 * existing local manifest.json may still carry legacy 24/30fps values).
 */
export const SPRITE_NATURAL_FPS: Readonly<Record<string, number>> = {
  // === Ultra-calm / Sleepy (13 fps, ~9.2s) ===
  routine_nap: 13,
  routine_yawn: 13,

  // === Calm / Graceful / Leisurely (14 fps, ~8.6s) ===
  idle_breathe: 14,
  showcase_spin360: 14,
  showcase_outfit: 14,
  click_curtsy: 14,
  click_shy: 14,
  drag_hover: 14,
  patrol_float: 14,
  interact_knock_desk: 14,
  work_thinking: 14,
  work_deep_think: 14,
  work_archiving: 14,
  work_note: 14,
  work_pacing: 14,
  mutter_daydream: 14,
  mutter_screen: 14,
  mutter_wipe: 14,
  quota_normal: 14,
  quota_low: 14,
  quota_critical: 14,
  quota_empty: 14,
  routine_stretch: 14,
  routine_mirror: 14,
  routine_brush_teeth: 14,
  meal_what_to_eat: 14,
  meal_breakfast: 14,
  meal_lunch: 14,
  meal_dinner: 14,
  meal_rice: 14,
  meal_hotpot: 14,
  meal_crab: 14,
  meal_icecream: 14,
  fest_spring_fu: 14,
  fest_niangao: 14,
  fest_tangyuan: 14,
  fest_zongzi: 14,
  fest_laba: 14,
  fest_chongyang_cake: 14,
  fest_birthday_noodle: 14,
  fest_qingtuan: 14,
  fest_dumpling: 14,
  fest_chongyang_flower: 14,
  fest_sky_lantern: 14,
  fest_sky_lantern_v2: 14,
  fest_river_lantern_v2: 14,
  fest_river_lantern_v3: 14,
  fest_kite: 14,
  fest_qixi: 14,
  fest_christmas_tree: 14,
  season_summer_fan: 14,
  season_winter_snowman: 14,
  talent_dance_elegant: 14,
  talent_violin: 14,
  talent_hum: 14,
  talent_gomoku: 14,
  talent_rubik: 14,
  talent_toy_car: 14,
  talent_balloon: 14,
  talent_swing: 14,
  talent_rocking_horse: 14,
  talent_butterflies: 14,
  talent_animals: 14,
  talent_bubbles: 14,

  // === Standard Natural / Expressive (15 fps, 8.0s) ===
  click_wave: 15,
  click_tsundere: 15,
  click_tail_slap: 15,
  patrol_run: 15,
  patrol_crab: 15,
  react_startled: 15,
  work_coding: 15,
  work_busy: 15,
  work_eat_token: 15,
  quota_full: 15,
  quota_high: 15,
  routine_doze_wake: 15,
  meal_snack: 15,
  meal_sneak_snack: 15,
  meal_tanghulu: 15,
  meal_watermelon: 15,
  fest_spring_redpacket: 15,
  fest_gift: 15,
  fest_halloween_pumpkin: 15,
  fest_halloween_ghost: 15,
  season_summer_watergun: 15,
  season_autumn_leaves: 15,
  talent_dance_cute: 15,
  talent_dance_swing: 15,
  talent_top: 15,
  talent_magic_dove: 15,
  talent_magic_cards: 15,
  talent_magic_flower: 15,
  talent_star_spirit: 15,

  // === Energetic / Lively Bursts (16 fps, 7.5s) ===
  click_happy: 16,
  work_celebrate: 16,
  game_rage: 16,
  interact_jump_grab: 16,
  fest_fireworks: 16,
  fest_spring_lion: 16,

  // === Elastic Landing Rebound (18 fps, down from 30 fps) ===
  land_squash: 18,
};

/**
 * Refined seamless loop ranges for sustained hold playback.
 * Fixes patrol_run so sustained running loops purely on the active stride frames
 * [39, 55] instead of looping back through the idle/turn-around frames.
 */
export const SPRITE_NATURAL_LOOP_RANGES: Readonly<Record<string, readonly [number, number]>> = {
  patrol_run: [39, 55],
};

export function clampAnimationSpeed(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num <= 0) return DEFAULT_ANIMATION_SPEED;
  return Math.round(Math.max(MIN_ANIMATION_SPEED, Math.min(MAX_ANIMATION_SPEED, num)) * 100) / 100;
}

export function resolveNaturalSpriteFps(action: Pick<ActionDef, 'id' | 'fps' | 'kind'>): number {
  if (action.kind === 'live2d') return action.fps || 60;
  const calibrated = SPRITE_NATURAL_FPS[action.id];
  if (calibrated !== undefined) return calibrated;
  // Fallback for any future custom sprite action: normalize legacy 24/30fps down to natural 15fps
  if (action.fps >= 28) return 18;
  if (action.fps >= 22) return DEFAULT_SPRITE_NATURAL_FPS;
  return Math.max(8, action.fps || DEFAULT_SPRITE_NATURAL_FPS);
}

export function resolveNaturalLoopRange(
  action: Pick<ActionDef, 'id' | 'loopRange' | 'frameCount' | 'kind'>,
): [number, number] | null {
  if (action.kind === 'live2d') return null;
  const override = SPRITE_NATURAL_LOOP_RANGES[action.id];
  if (override && override[1] <= action.frameCount) {
    return [override[0], override[1]];
  }
  return action.loopRange;
}

export function resolveNaturalPuppetDurationMs(baseDurationMs: number): number {
  return Math.round(baseDurationMs * LIVE2D_DURATION_SCALE);
}

export function normalizeSpriteAction(action: ActionDef): ActionDef {
  if (action.kind === 'live2d') return action;
  return {
    ...action,
    kind: 'sprite',
    fps: resolveNaturalSpriteFps(action),
    loopRange: resolveNaturalLoopRange(action),
  };
}
