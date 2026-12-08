import { Solar } from 'lunar-javascript';

type SeasonKey = 'spring' | 'summer' | 'autumn' | 'winter';

export interface CalendarSettings {
  calendarEnabled: boolean;
  userBirthday: string; // "MM-DD" or ""
  breakfastHour: number;
  lunchHour: number;
  dinnerHour: number;
  lateNightHour: number;
}

interface FestivalDef {
  key: string;
  name: string;
  emoji: string;
  ruleDesc: string;
  actions: string[];
  bubbles: string[];
}

interface RoutineDef {
  key: string;
  name: string;
  emoji: string;
  defaultHourDesc: string;
  actions: string[];
  bubbles: string[];
}

interface SeasonDef {
  key: SeasonKey;
  name: string;
  emoji: string;
  monthsDesc: string;
  actions: string[];
  bubbles: string[];
}

interface UpcomingFestival {
  key: string;
  name: string;
  emoji: string;
  dateYmd: string;
  daysLeft: number;
  actions: string[];
}

interface TodayCalendarInfo {
  ymd: string;
  gregorianLabel: string;
  lunarLabel: string;
  zodiac: string;
  todaySolarTerm: string | null;
  nextSolarTermName: string;
  nextSolarTermDate: string;
  nextSolarTermDays: number;
  season: SeasonKey;
  seasonName: string;
  seasonEmoji: string;
  todayFestivals: FestivalDef[];
  upcomingFestivals: UpcomingFestival[];
}

interface CalendarTriggerEvent {
  key: string;
  kind: 'festival' | 'routine' | 'season';
  title: string;
  actionId: string;
  bubble: string;
}

export const FESTIVAL_CATALOG: FestivalDef[] = [
  {
    key: 'spring',
    name: '春节',
    emoji: '🧧',
    ruleDesc: '除夕至正月初七',
    actions: [
      'fest_spring_fu',
      'fest_spring_redpacket',
      'fest_spring_lion',
      'fest_fireworks',
      'fest_dumpling',
      'fest_niangao',
      'rig_fest_spring',
    ],
    bubbles: [
      '新年快乐呀主人！恭喜发财，红包拿来喵~ 🧧',
      '砰砰砰！放烟花贴福字，今年代码永无 Bug！',
      '过年吃饺子吃年糕，祝主人岁岁平安步步高~',
    ],
  },
  {
    key: 'lantern',
    name: '元宵节',
    emoji: '🏮',
    ruleDesc: '农历正月十五',
    actions: ['fest_tangyuan', 'fest_sky_lantern', 'fest_sky_lantern_v2', 'rig_fest_lantern'],
    bubbles: [
      '元宵节快乐！吃碗软糯汤圆，放一盏孔明灯许愿吧~ 🏮',
      '看，孔明灯飘起来啦！主人的愿望一定会实现的喵~',
    ],
  },
  {
    key: 'qingming',
    name: '清明踏青',
    emoji: '🪁',
    ruleDesc: '清明节气',
    actions: ['fest_qingtuan', 'fest_kite'],
    bubbles: [
      '清明时节春风正好，来颗香喷喷的青团，一起放风筝去~ 🪁',
      '春风拂面，休息一下看看窗外的绿色吧喵~',
    ],
  },
  {
    key: 'dragonboat',
    name: '端午节',
    emoji: '🐉',
    ruleDesc: '农历五月初五',
    actions: ['fest_zongzi', 'rig_fest_dragonboat'],
    bubbles: ['端午安康呀！主人是甜粽党还是咸粽党呀喵？ 🐉'],
  },
  {
    key: 'qixi',
    name: '七夕节',
    emoji: '🌌',
    ruleDesc: '农历七月初七',
    actions: ['fest_qixi'],
    bubbles: ['七夕快乐~ 今晚银河好亮，哈基米陪着主人一起乞巧喵~ ✨'],
  },
  {
    key: 'zhongyuan',
    name: '中元河灯',
    emoji: '🕯️',
    ruleDesc: '农历七月十五',
    actions: ['fest_river_lantern_v2', 'fest_river_lantern_v3'],
    bubbles: ['中元放一盏温柔的河灯，愿思念与祝福随水光远行~ 🕯️'],
  },
  {
    key: 'midautumn',
    name: '中秋节',
    emoji: '🥮',
    ruleDesc: '农历八月十五',
    actions: ['rig_fest_midautumn'],
    bubbles: ['中秋快乐呀主人！举起大月饼赏月团圆喵~ 🥮🌕'],
  },
  {
    key: 'national',
    name: '国庆节',
    emoji: '🎉',
    ruleDesc: '公历 10 月 1–7 日',
    actions: ['rig_fest_national', 'fest_fireworks'],
    bubbles: ['国庆快乐！山河锦绣，假期好好放松一下吧喵~ 🎉'],
  },
  {
    key: 'chongyang',
    name: '重阳节',
    emoji: '🌼',
    ruleDesc: '农历九月初九',
    actions: ['fest_chongyang_flower', 'fest_chongyang_cake'],
    bubbles: ['九九重阳，赏菊插茱萸，再来块香甜重阳糕~ 🌼'],
  },
  {
    key: 'laba',
    name: '腊八节',
    emoji: '🥣',
    ruleDesc: '农历腊月初八',
    actions: ['fest_laba'],
    bubbles: ['过了腊八就是年！来碗热腾腾的腊八粥暖暖身子喵~ 🥣'],
  },
  {
    key: 'newyear',
    name: '元旦跨年',
    emoji: '🎆',
    ruleDesc: '公历 1 月 1 日',
    actions: ['fest_fireworks', 'fest_gift', 'rig_fest_newyear'],
    bubbles: ['元旦快乐！新的一年，哈基米继续全天候陪你写代码喵~ 🎆'],
  },
  {
    key: 'halloween',
    name: '万圣节',
    emoji: '🎃',
    ruleDesc: '公历 10 月 31 日',
    actions: ['fest_halloween_pumpkin', 'fest_halloween_ghost', 'rig_fest_halloween'],
    bubbles: ['不给小鱼干就捣蛋！呜哇——萌化小幽灵出没喵！ 🎃'],
  },
  {
    key: 'christmas',
    name: '圣诞节',
    emoji: '🎄',
    ruleDesc: '公历 12 月 24–25 日',
    actions: ['fest_christmas_tree', 'fest_gift', 'rig_fest_christmas'],
    bubbles: ['圣诞快乐呀主人！快看看圣诞树下面有没有你的礼物喵~ 🎄'],
  },
  {
    key: 'birthday',
    name: '主人破壳日',
    emoji: '🎂',
    ruleDesc: '自定义生日日期',
    actions: ['fest_birthday_noodle', 'fest_gift', 'fest_fireworks'],
    bubbles: ['主人祝你生日快乐！！先吃长寿面再拆礼物，今天你最大喵~ 🎂🎉'],
  },
];

export const SEASON_CATALOG: SeasonDef[] = [
  {
    key: 'spring',
    name: '春季限定',
    emoji: '🌸',
    monthsDesc: '3–5 月',
    actions: ['fest_kite', 'talent_butterflies'],
    bubbles: ['春天到了，蝴蝶都飞到头顶开花啦~ 🌸', '风这么舒服，一起放风筝呀！'],
  },
  {
    key: 'summer',
    name: '夏季限定',
    emoji: '🍉',
    monthsDesc: '6–8 月',
    actions: ['season_summer_fan', 'season_summer_watergun', 'meal_watermelon', 'meal_icecream'],
    bubbles: ['好热呀~ 摇摇小扇子啃冰西瓜最幸福了！ 🍉', 'biubiubiu！夏天就是要玩水枪降温喵~'],
  },
  {
    key: 'autumn',
    name: '秋季限定',
    emoji: '🍁',
    monthsDesc: '9–11 月',
    actions: ['season_autumn_leaves', 'meal_crab'],
    bubbles: ['呜哇——落叶把猫猫淹没啦！ 🍁', '秋风起蟹脚痒，主人要不要一起吃大闸蟹呀？'],
  },
  {
    key: 'winter',
    name: '冬季限定',
    emoji: '❄️',
    monthsDesc: '12–2 月',
    actions: ['season_winter_snowman', 'meal_hotpot', 'meal_tanghulu'],
    bubbles: ['天冷就该涮火锅配冰糖葫芦！暖呼呼的喵~ 🍲', '下雪啦！看我堆的大雪人可爱吗~ ⛄'],
  },
];

export const ROUTINE_CATALOG: RoutineDef[] = [
  {
    key: 'morning',
    name: '晨间元气唤醒',
    emoji: '🌅',
    defaultHourDesc: '07:00–09:00',
    actions: ['routine_brush_teeth', 'routine_mirror', 'routine_stretch', 'rig_greet_morning', 'rig_greet_dawn'],
    bubbles: ['早安呀主人~ 刷刷牙照照镜子，今天也要闪闪发光喵！ 🌅', '超大伸懒腰——新的一天开工大吉！'],
  },
  {
    key: 'breakfast',
    name: '元气早餐',
    emoji: '🥐',
    defaultHourDesc: '早餐时刻',
    actions: ['meal_breakfast'],
    bubbles: ['早餐时间到！记得先吃口热乎的再干活哦喵~ 🥐'],
  },
  {
    key: 'pre_lunch',
    name: '干饭灵魂发问',
    emoji: '🤔',
    defaultHourDesc: '午饭前半小时',
    actions: ['meal_what_to_eat'],
    bubbles: ['快到饭点了……是啊，今天中午到底吃什么好呢？ 🤔'],
  },
  {
    key: 'lunch',
    name: '午间干饭',
    emoji: '🍱',
    defaultHourDesc: '午餐时刻',
    actions: ['meal_lunch', 'meal_rice', 'rig_greet_noon'],
    bubbles: ['开饭啦开饭啦！干饭不积极，写代码没力气喵~ 🍱'],
  },
  {
    key: 'afternoon',
    name: '下午茶 / 提神',
    emoji: '🍪',
    defaultHourDesc: '15:00–16:30',
    actions: ['meal_snack', 'routine_yawn', 'routine_stretch', 'rig_greet_afternoon', 'rig_stretch'],
    bubbles: ['下午三点有点犯困了…来点零食补充能量喵~ 🍪', '伸个大懒腰喝口水，防困小能手上线！'],
  },
  {
    key: 'dinner',
    name: '暖心晚餐',
    emoji: '🍲',
    defaultHourDesc: '晚餐时刻',
    actions: ['meal_dinner', 'rig_greet_evening'],
    bubbles: ['晚饭时间到啦！辛苦一整天，好好犒劳一下自己吧喵~ 🍲'],
  },
  {
    key: 'late_night',
    name: '深夜催睡',
    emoji: '🌙',
    defaultHourDesc: '深夜时刻',
    actions: ['routine_yawn', 'routine_nap', 'routine_doze_wake', 'rig_greet_night', 'rig_sleeping', 'rig_yawn'],
    bubbles: ['哈欠……夜深啦主人，早点保存代码去睡觉吧，头发要紧喵~ 🌙', '好困呀……哈基米先眯一小会儿，你也要记得休息哦~'],
  },
];

export function getSeasonForMonth(month1To12: number): SeasonKey {
  if (month1To12 >= 3 && month1To12 <= 5) return 'spring';
  if (month1To12 >= 6 && month1To12 <= 8) return 'summer';
  if (month1To12 >= 9 && month1To12 <= 11) return 'autumn';
  return 'winter';
}

function matchFestivalsOnDate(date: Date, userBirthday?: string | null): FestivalDef[] {
  const solar = Solar.fromDate(date);
  const lunar = solar.getLunar();
  const sm = solar.getMonth();
  const sd = solar.getDay();
  const lm = lunar.getMonth(); // negative for leap month in lunar-javascript
  const ld = lunar.getDay();
  const jieQi = lunar.getJieQi();

  const keys = new Set<string>();

  // Spring Festival Eve (check if tomorrow is lunar 1/1)
  const tomorrow = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
  const tLunar = Solar.fromDate(tomorrow).getLunar();
  if (tLunar.getMonth() === 1 && tLunar.getDay() === 1) keys.add('spring');

  if (lm === 1 && ld >= 1 && ld <= 7) keys.add('spring');
  if (lm === 1 && ld === 15) keys.add('lantern');
  if (jieQi === '清明') keys.add('qingming');
  if (lm === 5 && ld === 5) keys.add('dragonboat');
  if (lm === 7 && ld === 7) keys.add('qixi');
  if (lm === 7 && ld === 15) keys.add('zhongyuan');
  if (lm === 8 && ld === 15) keys.add('midautumn');
  if (lm === 9 && ld === 9) keys.add('chongyang');
  if (lm === 12 && ld === 8) keys.add('laba');

  if (sm === 1 && sd === 1) keys.add('newyear');
  if (sm === 10 && sd >= 1 && sd <= 7) keys.add('national');
  if (sm === 10 && sd === 31) keys.add('halloween');
  if (sm === 12 && (sd === 24 || sd === 25)) keys.add('christmas');

  if (userBirthday && /^\d{1,2}-\d{1,2}$/.test(userBirthday.trim())) {
    const [bm, bd] = userBirthday.trim().split('-').map(Number);
    if (sm === bm && sd === bd) keys.add('birthday');
  }

  return FESTIVAL_CATALOG.filter((f) => keys.has(f.key));
}

export function getTodayFestivalActionIds(now: Date = new Date(), userBirthday?: string | null): string[] {
  const matched = matchFestivalsOnDate(now, userBirthday);
  if (matched.length === 0) return [];
  const ids = new Set<string>();
  for (const fest of matched) {
    for (const id of fest.actions) {
      ids.add(id);
    }
  }
  return [...ids];
}

export function getTodayCalendarInfo(now: Date = new Date(), userBirthday?: string | null): TodayCalendarInfo {
  const solar = Solar.fromDate(now);
  const lunar = solar.getLunar();

  const ymd = solar.toYmd();
  const gregorianLabel = `${solar.getYear()}年${solar.getMonth()}月${solar.getDay()}日 星期${solar.getWeekInChinese()}`;
  const isLeap = lunar.getMonth() < 0;
  const lunarLabel = `${lunar.getYearInGanZhi()}(${lunar.getYearShengXiao()})年 ${isLeap ? '闰' : ''}${lunar.getMonthInChinese()}月${lunar.getDayInChinese()}`;

  const todaySolarTerm = lunar.getJieQi() || null;
  const nextJq = lunar.getNextJieQi(true);
  const nextJqSolar = nextJq.getSolar();
  const todayMid = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const nextJqMid = new Date(nextJqSolar.getYear(), nextJqSolar.getMonth() - 1, nextJqSolar.getDay()).getTime();
  const nextSolarTermDays = Math.max(0, Math.round((nextJqMid - todayMid) / 86_400_000));

  const season = getSeasonForMonth(solar.getMonth());
  const seasonDef = SEASON_CATALOG.find((s) => s.key === season)!;
  const todayFestivals = matchFestivalsOnDate(now, userBirthday);

  // Compute upcoming festivals over the next 365 days (first occurrence of each key)
  const seenKeys = new Set<string>();
  const upcomingFestivals: UpcomingFestival[] = [];
  for (let offset = 0; offset <= 365; offset++) {
    const probe = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
    const matched = matchFestivalsOnDate(probe, userBirthday);
    for (const fest of matched) {
      if (seenKeys.has(fest.key)) continue;
      seenKeys.add(fest.key);
      upcomingFestivals.push({
        key: fest.key,
        name: fest.name,
        emoji: fest.emoji,
        dateYmd: Solar.fromDate(probe).toYmd(),
        daysLeft: offset,
        actions: fest.actions,
      });
    }
    if (seenKeys.size >= FESTIVAL_CATALOG.length) break;
  }

  return {
    ymd,
    gregorianLabel,
    lunarLabel,
    zodiac: lunar.getYearShengXiao(),
    todaySolarTerm,
    nextSolarTermName: nextJq.getName(),
    nextSolarTermDate: nextJqSolar.toYmd(),
    nextSolarTermDays,
    season,
    seasonName: seasonDef.name.replace('限定', ''),
    seasonEmoji: seasonDef.emoji,
    todayFestivals,
    upcomingFestivals: upcomingFestivals.slice(0, 8),
  };
}

export function buildFestivalPreview(festivalKey: string): CalendarTriggerEvent | null {
  const fest = FESTIVAL_CATALOG.find((f) => f.key === festivalKey);
  if (!fest) return null;
  return {
    key: `fest:${fest.key}`,
    kind: 'festival',
    title: fest.name,
    actionId: pick(fest.actions),
    bubble: pick(fest.bubbles),
  };
}

export function buildSeasonPreview(seasonKey: SeasonKey): CalendarTriggerEvent | null {
  const season = SEASON_CATALOG.find((s) => s.key === seasonKey);
  if (!season) return null;
  return {
    key: `season:${season.key}`,
    kind: 'season',
    title: season.name,
    actionId: pick(season.actions),
    bubble: pick(season.bubbles),
  };
}

export function buildRoutinePreview(routineKey: string, now: Date = new Date()): CalendarTriggerEvent | null {
  const routine = ROUTINE_CATALOG.find((r) => r.key === routineKey);
  if (!routine) return null;
  const season = getSeasonForMonth(now.getMonth() + 1);

  // Enrich meals/snacks with seasonal dishes!
  let actions = [...routine.actions];
  let bubbles = [...routine.bubbles];
  if (routineKey === 'dinner' && season === 'winter') {
    actions.push('meal_hotpot');
    bubbles.push('冬天晚饭来顿热气腾腾的涮火锅怎么样喵~ 🍲');
  } else if (routineKey === 'dinner' && season === 'autumn') {
    actions.push('meal_crab');
    bubbles.push('秋天晚餐吃大闸蟹简直绝配喵~ 🦀');
  } else if (routineKey === 'afternoon' && season === 'summer') {
    actions.push('meal_watermelon', 'meal_icecream');
    bubbles.push('下午这么热，来口冰西瓜和冰淇淋降降温吧~ 🍉🍦');
  } else if (routineKey === 'afternoon' && season === 'winter') {
    actions.push('meal_tanghulu');
    bubbles.push('冬天下午来串酸甜脆脆的冰糖葫芦吧喵~ 🍡');
  }

  return {
    key: `routine:${routine.key}`,
    kind: 'routine',
    title: routine.name,
    actionId: pick(actions),
    bubble: pick(bubbles),
  };
}

const STORAGE_KEY = 'hakimipet_calendar_triggered_v1';

export class CalendarScheduler {
  private settings: CalendarSettings = {
    calendarEnabled: true,
    userBirthday: '',
    breakfastHour: 8,
    lunchHour: 12,
    dinnerHour: 18,
    lateNightHour: 23,
  };

  private triggeredDate = '';
  private triggeredKeys = new Set<string>();

  constructor() {
    this.loadState();
  }

  updateSettings(next: Partial<CalendarSettings>): void {
    this.settings = { ...this.settings, ...next };
  }

  /** Check if a festival or daily routine slot is due right now (once per day per key). */
  checkDueEvent(now: Date = new Date()): CalendarTriggerEvent | null {
    if (!this.settings.calendarEnabled) return null;

    const ymd = Solar.fromDate(now).toYmd();
    if (this.triggeredDate !== ymd) {
      this.triggeredDate = ymd;
      this.triggeredKeys.clear();
      this.saveState();
    }

    // 1. Check today's festivals & user birthday first
    const festivals = matchFestivalsOnDate(now, this.settings.userBirthday);
    for (const fest of festivals) {
      const k = `fest:${fest.key}`;
      if (!this.triggeredKeys.has(k)) {
        this.markTriggered(k);
        return buildFestivalPreview(fest.key);
      }
    }

    // 2. Check time-of-day routine & meal windows
    const h = now.getHours();
    const m = now.getMinutes();
    const totalMin = h * 60 + m;

    const slots: Array<{ key: string; startMin: number; endMin: number }> = [
      { key: 'morning', startMin: 7 * 60, endMin: 9 * 60 + 15 },
      {
        key: 'breakfast',
        startMin: this.settings.breakfastHour * 60,
        endMin: this.settings.breakfastHour * 60 + 50,
      },
      {
        key: 'pre_lunch',
        startMin: this.settings.lunchHour * 60 - 30,
        endMin: this.settings.lunchHour * 60 - 5,
      },
      {
        key: 'lunch',
        startMin: this.settings.lunchHour * 60,
        endMin: this.settings.lunchHour * 60 + 50,
      },
      { key: 'afternoon', startMin: 15 * 60, endMin: 16 * 60 + 20 },
      {
        key: 'dinner',
        startMin: this.settings.dinnerHour * 60,
        endMin: this.settings.dinnerHour * 60 + 55,
      },
      {
        key: 'late_night',
        startMin: this.settings.lateNightHour * 60,
        endMin: 24 * 60,
      },
    ];

    for (const slot of slots) {
      if (totalMin >= slot.startMin && totalMin <= slot.endMin) {
        const k = `routine:${slot.key}`;
        if (!this.triggeredKeys.has(k)) {
          this.markTriggered(k);
          return buildRoutinePreview(slot.key, now);
        }
      }
    }

    return null;
  }

  private markTriggered(key: string): void {
    this.triggeredKeys.add(key);
    this.saveState();
  }

  private loadState(): void {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as { date?: string; keys?: string[] };
      if (parsed.date) this.triggeredDate = parsed.date;
      if (Array.isArray(parsed.keys)) {
        this.triggeredKeys = new Set(parsed.keys);
      }
    } catch {
      /* ignore */
    }
  }

  private saveState(): void {
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          date: this.triggeredDate,
          keys: [...this.triggeredKeys],
        }),
      );
    } catch {
      /* ignore */
    }
  }
}

function pick<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}
