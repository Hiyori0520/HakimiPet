import type {
  ForegroundCategory,
  MultiEngineHubSnapshot,
  PomodoroSnapshot,
  SystemSenseSnapshot,
  WorkActivity,
} from '../types';
import { getSeasonForMonth, getTodayFestivalActionIds } from './calendarEngine';

export type AmbientContext =
  | 'pomo_focus'
  | 'pomo_break'
  | 'afk_sleep'
  | 'light_idle'
  | 'work_ide'
  | 'work_office'
  | 'work_design'
  | 'work_browser'
  | 'work_chat'
  | 'work_media'
  | 'work_game'
  | 'desktop'
  | 'other';

export interface AmbientTimingProfile {
  minDelayMs: number;
  maxDelayMs: number;
  patrolChance: number;
  /** Optional smooth-hold duration range [minMs, maxMs] for loopRange sprites & Live2D poses. */
  holdSmoothMs: readonly [number, number] | null;
}

export const LIGHT_IDLE_SECONDS = 45;

export const WORKING_ACTIVITIES = new Set<WorkActivity>([
  'thinking',
  'reading',
  'writing',
  'running',
  'searching',
  'archiving',
  'delegating',
  'eating_token',
  'waiting',
]);

/** Curated multi-action pools per AI work state — seamlessly mixes 2x HD sprites & Live2D poses! */
export const WORK_ACTION_POOLS: Record<WorkActivity, readonly string[]> = {
  thinking: [
    'work_thinking',
    'rig_thinking',
    'work_deep_think',
    'mutter_daydream',
    'work_pacing',
    'mutter_screen',
    'rig_listening',
  ],
  reading: [
    'rig_reading',
    'work_note',
    'rig_listening',
    'mutter_screen',
    'work_thinking',
    'rig_searching',
    'work_archiving',
  ],
  writing: [
    'work_coding',
    'rig_writing',
    'work_busy',
    'work_note',
    'rig_drawing',
    'mutter_screen',
  ],
  running: [
    'rig_running',
    'work_busy',
    'work_coding',
    'rig_busy_left',
    'rig_busy_right',
    'work_pacing',
    'rig_swamped_left',
    'rig_swamped_right',
  ],
  searching: [
    'rig_searching',
    'work_pacing',
    'work_thinking',
    'rig_reading',
    'mutter_screen',
    'work_note',
  ],
  archiving: [
    'work_archiving',
    'rig_compact',
    'mutter_wipe',
    'work_note',
    'rig_reading',
  ],
  delegating: [
    'rig_delegating',
    'work_pacing',
    'work_busy',
    'talent_star_spirit',
    'work_note',
    'rig_busy_left',
    'rig_busy_right',
  ],
  eating_token: [
    'work_eat_token',
    'rig_redhot',
    'meal_snack',
    'work_busy',
    'rig_swamped_left',
    'rig_swamped_right',
  ],
  waiting: [
    'rig_asking',
    'interact_knock_desk',
    'click_wave',
    'interact_jump_grab',
    'click_tail_slap',
    'rig_listening',
  ],
  celebrate: [
    'work_celebrate',
    'rig_happy',
    'rig_proud',
    'click_happy',
    'talent_dance_cute',
    'talent_dance_swing',
    'talent_butterflies',
  ],
  error: [
    'rig_oops',
    'rig_dizzy',
    'react_startled',
    'game_rage',
    'rig_surprised',
    'click_tsundere',
  ],
  idle: ['idle_breathe', 'rig_idle', 'rig_idle_2', 'rig_idle_3'],
  offline: ['idle_breathe'],
};

/** Safe continuous holds for deep AFK idle (every action either loops via loopRange or is Live2D). */
export const AFK_HOLD_POOL: readonly string[] = [
  'routine_nap',
  'rig_sleeping',
  'rig_tired',
];

/** Periodic gentle one-shot interludes during long AFK idle so the pet stays subtly alive. */
export const AFK_INTERLUDE_POOL: readonly string[] = [
  'routine_yawn',
  'rig_yawn',
  'mutter_daydream',
  'mutter_wipe',
  'talent_rubik',
  'meal_sneak_snack',
  'rig_float',
  'rig_idle_3',
  'routine_doze_wake',
];

/** Curated multi-action pools for discrete life, system, chat, click, and completion events. */
export const EVENT_ACTION_POOLS = {
  greeting: ['click_wave', 'click_curtsy', 'click_happy', 'rig_happy', 'talent_magic_flower'],
  edge_return: ['click_happy', 'rig_happy', 'click_wave', 'interact_jump_grab', 'click_curtsy'],
  theme_switch: ['showcase_outfit', 'showcase_spin360', 'rig_proud', 'click_curtsy', 'talent_magic_flower'],
  persona_switch: ['showcase_outfit', 'showcase_spin360', 'rig_proud', 'click_curtsy', 'click_happy'],
  turn_complete: [
    'work_celebrate',
    'rig_happy',
    'rig_proud',
    'rig_update',
    'click_happy',
    'talent_dance_cute',
    'talent_dance_swing',
    'talent_butterflies',
    'click_curtsy',
  ],
  turn_error: ['rig_oops', 'rig_dizzy', 'react_startled', 'game_rage', 'rig_surprised', 'click_tsundere'],
  waiting_user: ['rig_asking', 'interact_knock_desk', 'click_wave', 'interact_jump_grab', 'click_tail_slap'],
  high_token: ['work_eat_token', 'rig_redhot', 'meal_snack', 'meal_hotpot'],
  compacting: ['rig_compact', 'work_archiving', 'mutter_wipe', 'work_note'],
  quota_refilled: ['quota_full', 'rig_update', 'rig_forgiven', 'work_celebrate', 'fest_spring_redpacket', 'click_happy'],
  afk_enter: AFK_HOLD_POOL,
  afk_return: ['routine_doze_wake', 'rig_surprised', 'meal_sneak_snack', 'react_startled', 'click_shy'],
  sedentary_remind: ['routine_stretch', 'rig_stretch', 'patrol_run', 'talent_dance_swing', 'interact_jump_grab'],
  hydration_remind: ['click_wave', 'rig_asking', 'interact_knock_desk', 'meal_watermelon', 'rig_stretch'],
  ide_coding: ['work_coding', 'rig_writing', 'mutter_screen', 'work_note', 'work_busy'],
  game_detected: ['game_rage', 'rig_redhot', 'click_happy', 'talent_gomoku', 'talent_rubik'],
  pomo_focus_start: ['work_note', 'rig_reading', 'work_coding', 'work_thinking', 'mutter_wipe'],
  pomo_focus_done: ['work_celebrate', 'rig_proud', 'rig_happy', 'talent_dance_cute', 'talent_butterflies'],
  pomo_break_done: ['routine_stretch', 'rig_stretch', 'click_wave', 'talent_dance_swing', 'click_happy'],
  patrol: ['patrol_run', 'patrol_crab', 'patrol_float'],
  click_1: ['click_wave', 'rig_happy', 'click_happy', 'click_curtsy', 'showcase_spin360'],
  click_2: ['click_happy', 'rig_proud', 'talent_dance_swing', 'interact_jump_grab', 'talent_bubbles'],
  click_3: ['click_shy', 'rig_surprised', 'react_startled', 'interact_knock_desk', 'talent_magic_flower'],
  click_4: ['click_tsundere', 'rig_puffed', 'rig_annoyed', 'rig_sulk', 'click_tail_slap', 'game_rage'],
  pet_1: ['rig_pat'],
  pet_2: ['rig_pat', 'rig_coaxed', 'rig_happy', 'rig_hum'],
  pet_3: ['rig_hum', 'rig_pat', 'rig_coaxed', 'talent_butterflies', 'click_happy'],
  pet_coax: ['rig_coaxed', 'rig_forgiven', 'rig_pat'],
} as const;

/** Playful & charming desktop random actions (strictly excludes error/angry/intense AI work/off-festival). */
const DESKTOP_PLAYFUL_POOL: readonly string[] = [
  // Dances & music
  'talent_dance_cute',
  'talent_dance_elegant',
  'talent_dance_swing',
  'talent_violin',
  'talent_hum',
  'rig_hum',
  // Magic & fantasy
  'talent_magic_flower',
  'talent_magic_dove',
  'talent_magic_cards',
  'talent_star_spirit',
  'talent_animals',
  'talent_bubbles',
  'rig_float',
  // Toys & playful games
  'talent_gomoku',
  'talent_rubik',
  'talent_toy_car',
  'talent_balloon',
  'talent_top',
  'talent_swing',
  'talent_rocking_horse',
  // Cute idle poses & lively habits
  'rig_idle',
  'rig_idle_2',
  'rig_idle_3',
  'showcase_spin360',
  'showcase_outfit',
  'click_curtsy',
  'interact_jump_grab',
  'mutter_daydream',
  'mutter_wipe',
  'routine_stretch',
  'rig_stretch',
  'rig_happy',
  'rig_proud',
  'rig_listening',
  'meal_snack',
];

/** Cozy & relaxed pool for light idle (user paused keyboard/mouse >= 45s) or leisurely breaks. */
const LIGHT_IDLE_POOL: readonly string[] = [
  'rig_idle',
  'rig_idle_2',
  'rig_idle_3',
  'mutter_daydream',
  'mutter_wipe',
  'routine_stretch',
  'rig_stretch',
  'routine_yawn',
  'rig_yawn',
  'rig_hum',
  'talent_hum',
  'talent_rubik',
  'talent_gomoku',
  'talent_swing',
  'talent_rocking_horse',
  'talent_bubbles',
  'rig_float',
  'meal_snack',
  'meal_sneak_snack',
  'showcase_spin360',
  'click_curtsy',
];

const POMO_FOCUS_POOL: readonly string[] = [
  'work_note',
  'rig_reading',
  'rig_thinking',
  'work_coding',
  'work_thinking',
  'rig_writing',
  'work_deep_think',
  'work_archiving',
  'mutter_screen',
  'mutter_wipe',
];

const POMO_BREAK_POOL: readonly string[] = [
  'routine_stretch',
  'rig_stretch',
  'rig_hum',
  'talent_hum',
  'talent_violin',
  'meal_snack',
  'talent_swing',
  'rig_float',
  'talent_bubbles',
  'talent_dance_swing',
  'rig_happy',
  'mutter_daydream',
];

const WORK_CONTEXT_POOLS: Record<
  'work_ide' | 'work_office' | 'work_design' | 'work_browser' | 'work_chat' | 'work_media' | 'work_game',
  readonly string[]
> = {
  work_ide: [
    'work_coding',
    'rig_writing',
    'work_thinking',
    'rig_thinking',
    'work_deep_think',
    'work_note',
    'rig_reading',
    'mutter_screen',
    'work_busy',
    'rig_searching',
    'work_pacing',
    'mutter_wipe',
  ],
  work_office: [
    'work_note',
    'rig_reading',
    'rig_writing',
    'work_archiving',
    'rig_compact',
    'work_thinking',
    'rig_thinking',
    'mutter_screen',
    'mutter_wipe',
    'rig_listening',
    'work_pacing',
    'work_deep_think',
  ],
  work_design: [
    'rig_drawing',
    'work_thinking',
    'rig_thinking',
    'work_note',
    'talent_magic_flower',
    'talent_star_spirit',
    'showcase_outfit',
    'showcase_spin360',
    'work_busy',
    'mutter_screen',
    'rig_proud',
    'rig_searching',
  ],
  work_browser: [
    'rig_searching',
    'rig_reading',
    'mutter_screen',
    'work_pacing',
    'work_note',
    'rig_thinking',
    'mutter_daydream',
    'rig_listening',
    'meal_snack',
    'rig_idle_2',
    'rig_idle_3',
    'talent_rubik',
  ],
  work_chat: [
    'rig_listening',
    'rig_asking',
    'click_wave',
    'rig_happy',
    'click_curtsy',
    'mutter_daydream',
    'work_note',
    'rig_proud',
    'rig_idle_2',
    'rig_hum',
  ],
  work_media: [
    'rig_hum',
    'talent_hum',
    'talent_violin',
    'talent_dance_swing',
    'talent_dance_cute',
    'talent_dance_elegant',
    'meal_snack',
    'mutter_daydream',
    'rig_float',
    'rig_happy',
    'talent_bubbles',
    'talent_swing',
  ],
  work_game: [
    'game_rage',
    'rig_redhot',
    'rig_proud',
    'rig_happy',
    'click_happy',
    'talent_gomoku',
    'talent_rubik',
    'talent_top',
    'interact_jump_grab',
    'rig_surprised',
    'talent_dance_swing',
  ],
};

const SEASON_AMBIENT_ACTIONS: Record<'spring' | 'summer' | 'autumn' | 'winter', readonly string[]> = {
  spring: ['talent_butterflies', 'fest_kite'],
  summer: ['season_summer_fan', 'season_summer_watergun', 'meal_watermelon', 'meal_icecream'],
  autumn: ['season_autumn_leaves', 'meal_crab'],
  winter: ['season_winter_snowman', 'meal_hotpot', 'meal_tanghulu'],
};

const AMBIENT_TIMINGS: Record<AmbientContext, AmbientTimingProfile> = {
  desktop: { minDelayMs: 9_000, maxDelayMs: 17_000, patrolChance: 0.3, holdSmoothMs: null },
  other: { minDelayMs: 13_000, maxDelayMs: 22_000, patrolChance: 0.22, holdSmoothMs: null },
  light_idle: { minDelayMs: 13_000, maxDelayMs: 22_000, patrolChance: 0.26, holdSmoothMs: [6_500, 10_500] },
  pomo_break: { minDelayMs: 11_000, maxDelayMs: 19_000, patrolChance: 0.24, holdSmoothMs: [6_500, 10_000] },
  pomo_focus: { minDelayMs: 22_000, maxDelayMs: 36_000, patrolChance: 0, holdSmoothMs: [9_000, 14_000] },
  work_ide: { minDelayMs: 14_000, maxDelayMs: 23_000, patrolChance: 0.05, holdSmoothMs: [8_500, 13_500] },
  work_office: { minDelayMs: 15_000, maxDelayMs: 24_000, patrolChance: 0.05, holdSmoothMs: [8_500, 13_500] },
  work_design: { minDelayMs: 14_000, maxDelayMs: 23_000, patrolChance: 0.08, holdSmoothMs: [8_000, 13_000] },
  work_browser: { minDelayMs: 15_000, maxDelayMs: 25_000, patrolChance: 0.14, holdSmoothMs: [7_000, 11_000] },
  work_chat: { minDelayMs: 15_000, maxDelayMs: 25_000, patrolChance: 0.1, holdSmoothMs: [6_500, 10_500] },
  work_media: { minDelayMs: 13_000, maxDelayMs: 21_000, patrolChance: 0.16, holdSmoothMs: [7_500, 12_000] },
  work_game: { minDelayMs: 14_000, maxDelayMs: 23_000, patrolChance: 0.1, holdSmoothMs: [6_500, 10_000] },
  afk_sleep: { minDelayMs: 26_000, maxDelayMs: 44_000, patrolChance: 0, holdSmoothMs: [26_000, 44_000] },
};

const CATEGORY_TO_CONTEXT: Record<ForegroundCategory, AmbientContext> = {
  desktop: 'desktop',
  ide: 'work_ide',
  office: 'work_office',
  design: 'work_design',
  browser: 'work_browser',
  chat: 'work_chat',
  media: 'work_media',
  game: 'work_game',
  other: 'other',
};

export function isWorkAmbientContext(ctx: AmbientContext): boolean {
  return (
    ctx === 'pomo_focus' ||
    ctx === 'work_ide' ||
    ctx === 'work_office' ||
    ctx === 'work_design' ||
    ctx === 'work_browser' ||
    ctx === 'work_chat' ||
    ctx === 'work_media' ||
    ctx === 'work_game'
  );
}

export function resolveAmbientContext(opts: {
  systemSense: SystemSenseSnapshot | null;
  pomodoro: PomodoroSnapshot | null;
  isAfkSleeping: boolean;
}): AmbientContext {
  const { systemSense, pomodoro, isAfkSleeping } = opts;

  if (pomodoro && pomodoro.running && !pomodoro.paused) {
    if (pomodoro.phase === 'focus') return 'pomo_focus';
    if (pomodoro.phase === 'break' || pomodoro.phase === 'long_break') return 'pomo_break';
  }

  if (isAfkSleeping || systemSense?.isAfk) {
    return 'afk_sleep';
  }

  if (systemSense?.enabled && systemSense.idleSeconds >= LIGHT_IDLE_SECONDS) {
    return 'light_idle';
  }

  if (!systemSense || !systemSense.enabled) {
    return 'desktop';
  }

  return CATEGORY_TO_CONTEXT[systemSense.foregroundCategory] ?? 'other';
}

export function getAmbientTiming(ctx: AmbientContext): AmbientTimingProfile {
  return AMBIENT_TIMINGS[ctx];
}

/** Build the live AI work pool, dynamically reflecting multi-tasking and subagent pressure. */
export function buildWorkActionPool(
  activity: WorkActivity,
  hub: MultiEngineHubSnapshot | null,
  hasAction: (id: string) => boolean,
): string[] {
  const base = WORK_ACTION_POOLS[activity] ?? WORK_ACTION_POOLS.thinking;
  const items = new Set<string>(base);

  if (hub) {
    if (hub.totalSubagents > 0 && activity !== 'waiting' && activity !== 'error') {
      items.add('rig_delegating');
    }
    if (hub.totalRunning >= 2 && (activity === 'running' || activity === 'writing')) {
      items.add('rig_swamped_left');
      items.add('rig_swamped_right');
      items.add('rig_busy_left');
      items.add('rig_busy_right');
    }
  }

  const valid = [...items].filter(hasAction);
  return valid.length > 0 ? valid : ['idle_breathe'];
}

/** Build the curated, non-jarring ambient action pool for the active desktop / idle / user-work context. */
export function buildAmbientPool(
  ctx: AmbientContext,
  opts: {
    now?: Date;
    userBirthday?: string | null;
    systemSense: SystemSenseSnapshot | null;
    hub: MultiEngineHubSnapshot | null;
    hasAction: (id: string) => boolean;
  },
): string[] {
  const now = opts.now ?? new Date();
  const hr = now.getHours();
  const season = getSeasonForMonth(now.getMonth() + 1);
  const seasonActs = SEASON_AMBIENT_ACTIONS[season];
  const streakMin = opts.systemSense?.activeStreakMinutes ?? 0;
  const hasPending = (opts.hub?.totalPending ?? 0) > 0;
  const pool = new Set<string>();

  const addAll = (ids: readonly string[]) => {
    for (const id of ids) pool.add(id);
  };

  switch (ctx) {
    case 'pomo_focus':
      addAll(POMO_FOCUS_POOL);
      break;

    case 'pomo_break':
      addAll(POMO_BREAK_POOL);
      addAll(seasonActs);
      break;

    case 'afk_sleep':
      addAll(AFK_HOLD_POOL);
      break;

    case 'light_idle':
      addAll(LIGHT_IDLE_POOL);
      addAll(seasonActs);
      if (hr >= 22 || hr < 5) {
        addAll(['routine_nap', 'rig_sleeping', 'rig_tired', 'routine_doze_wake']);
      } else if (hr >= 6 && hr <= 9) {
        addAll(['routine_mirror', 'routine_brush_teeth', 'rig_greet_morning']);
      } else if ((hr >= 11 && hr <= 13) || (hr >= 17 && hr <= 19)) {
        addAll(['meal_what_to_eat']);
      }
      if (hasPending) {
        addAll(['rig_proud', 'rig_update', 'click_wave']);
      }
      break;

    case 'work_ide':
    case 'work_office':
    case 'work_design':
    case 'work_browser':
    case 'work_chat':
    case 'work_media':
    case 'work_game':
      addAll(WORK_CONTEXT_POOLS[ctx]);
      if ((ctx === 'work_ide' || ctx === 'work_office' || ctx === 'work_design') && streakMin >= 35) {
        addAll(['routine_stretch', 'rig_stretch']);
      }
      if (ctx === 'work_media' || ctx === 'work_browser') {
        addAll(seasonActs);
      }
      if (hr >= 23 || hr < 5) {
        addAll(['rig_yawn', 'routine_yawn']);
      }
      break;

    case 'desktop':
    case 'other':
    default:
      addAll(DESKTOP_PLAYFUL_POOL);
      addAll(seasonActs);
      for (const festAct of getTodayFestivalActionIds(now, opts.userBirthday)) {
        pool.add(festAct);
      }
      if (hr >= 6 && hr <= 9) {
        addAll(['routine_mirror', 'routine_brush_teeth', 'rig_greet_morning']);
      } else if (hr >= 11 && hr <= 13) {
        addAll(['meal_what_to_eat']);
      } else if (hr >= 14 && hr <= 16) {
        addAll(['routine_yawn', 'routine_doze_wake', 'rig_greet_afternoon']);
      } else if (hr >= 17 && hr <= 19) {
        addAll(['meal_what_to_eat']);
      } else if (hr >= 22 || hr < 5) {
        addAll(['routine_yawn', 'rig_yawn', 'rig_tired', 'routine_nap', 'rig_sleeping']);
      }
      if (hasPending) {
        addAll(['rig_proud', 'rig_update', 'click_wave', 'interact_knock_desk']);
      }
      break;
  }

  const valid = [...pool].filter(opts.hasAction);
  return valid.length > 0 ? valid : ['idle_breathe'];
}
