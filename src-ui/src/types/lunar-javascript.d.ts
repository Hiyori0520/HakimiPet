declare module 'lunar-javascript' {
  export interface JieQiObj {
    getName(): string;
    getSolar(): SolarObj;
  }

  export interface LunarObj {
    getYear(): number;
    getMonth(): number;
    getDay(): number;
    getYearInGanZhi(): string;
    getYearShengXiao(): string;
    getMonthInChinese(): string;
    getDayInChinese(): string;
    getJieQi(): string;
    getPrevJieQi(wholeDay?: boolean): JieQiObj;
    getNextJieQi(wholeDay?: boolean): JieQiObj;
    getFestivals(): string[];
    getOtherFestivals(): string[];
  }

  export interface SolarObj {
    getYear(): number;
    getMonth(): number;
    getDay(): number;
    getWeekInChinese(): string;
    toYmd(): string;
    getLunar(): LunarObj;
    getFestivals(): string[];
    getOtherFestivals(): string[];
  }

  export const Solar: {
    fromDate(date: Date): SolarObj;
    fromYmd(year: number, month: number, day: number): SolarObj;
  };

  export const Lunar: {
    fromDate(date: Date): LunarObj;
    fromYmd(year: number, month: number, day: number): LunarObj;
  };
}
