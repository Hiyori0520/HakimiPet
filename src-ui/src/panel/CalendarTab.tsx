import React, { useMemo } from 'react';
import type { PanelSettingsDto } from '../types';
import {
  buildFestivalPreview,
  buildRoutinePreview,
  buildSeasonPreview,
  FESTIVAL_CATALOG,
  getTodayCalendarInfo,
  ROUTINE_CATALOG,
  SEASON_CATALOG,
} from '../director/calendarEngine';

interface CalendarTabProps {
  settings: PanelSettingsDto;
  onUpdateSettings: (patch: Partial<PanelSettingsDto>) => void;
  onPlayOnPet: (actionId: string, bubble?: string) => void;
}

export const CalendarTab: React.FC<CalendarTabProps> = ({
  settings,
  onUpdateSettings,
  onPlayOnPet,
}) => {
  const todayInfo = useMemo(
    () => getTodayCalendarInfo(new Date(), settings.userBirthday),
    [settings.userBirthday],
  );

  const triggerFestival = (key: string) => {
    const evt = buildFestivalPreview(key);
    if (evt) onPlayOnPet(evt.actionId, evt.bubble);
  };

  const triggerSeason = (key: 'spring' | 'summer' | 'autumn' | 'winter') => {
    const evt = buildSeasonPreview(key);
    if (evt) onPlayOnPet(evt.actionId, evt.bubble);
  };

  const triggerRoutine = (key: string) => {
    const evt = buildRoutinePreview(key);
    if (evt) onPlayOnPet(evt.actionId, evt.bubble);
  };

  return (
    <div className="panel-tab-scroll">
      <div className="tab-header">
        <div>
          <h2 className="tab-title">全年农历节日与作息仪式感</h2>
          <div className="tab-subtitle">100% 离线农历 & 二十四节气引擎 · 每日每个仪式自动触发一次不刷屏</div>
        </div>
        <label className="switch-label">
          <input
            type="checkbox"
            checked={settings.calendarEnabled}
            onChange={(e) => onUpdateSettings({ calendarEnabled: e.target.checked })}
          />
          <span>自动仪式触发</span>
        </label>
      </div>

      {/* Today Hero Card */}
      <div className="cal-hero">
        <div className="cal-hero-main">
          <div className="cal-gregorian">{todayInfo.gregorianLabel}</div>
          <div className="cal-lunar">
            <span>{todayInfo.lunarLabel}</span>
            <span className="pill-inline">
              {todayInfo.seasonEmoji} {todayInfo.seasonName}季
            </span>
            {todayInfo.todaySolarTerm ? (
              <span className="pill-inline highlight">今日节气：{todayInfo.todaySolarTerm}</span>
            ) : (
              <span className="pill-inline">
                下个节气：{todayInfo.nextSolarTermName}（{todayInfo.nextSolarTermDays} 天后）
              </span>
            )}
          </div>
          {todayInfo.todayFestivals.length > 0 && (
            <div className="cal-today-fests">
              今日特别节日：
              {todayInfo.todayFestivals.map((f) => (
                <button
                  key={f.key}
                  type="button"
                  className="btn-primary btn-sm"
                  onClick={() => triggerFestival(f.key)}
                >
                  {f.emoji} 播放 {f.name} 庆祝
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="cal-upcoming-strip">
          <div className="section-mini-title">即将到来</div>
          <div className="upcoming-list">
            {todayInfo.upcomingFestivals.slice(0, 4).map((u) => (
              <button
                key={u.key}
                type="button"
                className="upcoming-chip"
                onClick={() => triggerFestival(u.key)}
                title="点击立即在桌宠上预览该节日动画"
              >
                <span>
                  {u.emoji} {u.name}
                </span>
                <span className="upcoming-days">
                  {u.daysLeft === 0 ? '今天！' : `${u.daysLeft} 天后`}
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Schedule & Birthday Preferences */}
      <div className="panel-card">
        <div className="card-title">个人生日与每日作息时段</div>
        <div className="cal-config-grid">
          <label className="field-group">
            <span>我的生日（MM-DD）</span>
            <input
              type="text"
              className="text-input"
              placeholder="例如 05-20"
              value={settings.userBirthday}
              onChange={(e) => onUpdateSettings({ userBirthday: e.target.value })}
            />
          </label>
          <label className="field-group">
            <span>早餐提醒 ({settings.breakfastHour}:00)</span>
            <input
              type="number"
              className="text-input"
              min={5}
              max={11}
              value={settings.breakfastHour}
              onChange={(e) => onUpdateSettings({ breakfastHour: Number(e.target.value) || 8 })}
            />
          </label>
          <label className="field-group">
            <span>午餐提醒 ({settings.lunchHour}:00)</span>
            <input
              type="number"
              className="text-input"
              min={10}
              max={15}
              value={settings.lunchHour}
              onChange={(e) => onUpdateSettings({ lunchHour: Number(e.target.value) || 12 })}
            />
          </label>
          <label className="field-group">
            <span>晚餐提醒 ({settings.dinnerHour}:00)</span>
            <input
              type="number"
              className="text-input"
              min={16}
              max={22}
              value={settings.dinnerHour}
              onChange={(e) => onUpdateSettings({ dinnerHour: Number(e.target.value) || 18 })}
            />
          </label>
          <label className="field-group">
            <span>深夜催睡 ({settings.lateNightHour}:00)</span>
            <input
              type="number"
              className="text-input"
              min={21}
              max={23}
              value={settings.lateNightHour}
              onChange={(e) => onUpdateSettings({ lateNightHour: Number(e.target.value) || 23 })}
            />
          </label>
        </div>
      </div>

      {/* Manual Debug / Preview: Festivals */}
      <div className="panel-card">
        <div className="card-title">全年传统与西方节日（点击立即在桌宠预览）</div>
        <div className="ritual-grid">
          {FESTIVAL_CATALOG.map((f) => (
            <button
              key={f.key}
              type="button"
              className="ritual-card"
              onClick={() => triggerFestival(f.key)}
            >
              <div className="ritual-top">
                <span className="ritual-emoji">{f.emoji}</span>
                <span className="ritual-name">{f.name}</span>
              </div>
              <div className="ritual-sub">
                {f.ruleDesc} · {f.actions.length} 套动作
              </div>
            </button>
          ))}
        </div>
      </div>

      {/* Seasons & Daily Routines */}
      <div className="two-col-cards">
        <div className="panel-card">
          <div className="card-title">四季限定（当季自动混入随机池）</div>
          <div className="ritual-grid compact">
            {SEASON_CATALOG.map((s) => (
              <button
                key={s.key}
                type="button"
                className={`ritual-card${todayInfo.season === s.key ? ' current-season' : ''}`}
                onClick={() => triggerSeason(s.key)}
              >
                <div className="ritual-top">
                  <span className="ritual-emoji">{s.emoji}</span>
                  <span className="ritual-name">{s.name}</span>
                </div>
                <div className="ritual-sub">
                  {s.monthsDesc} · {s.actions.length} 套
                </div>
              </button>
            ))}
          </div>
        </div>

        <div className="panel-card">
          <div className="card-title">每日三餐与作息调试预览</div>
          <div className="ritual-grid compact">
            {ROUTINE_CATALOG.map((r) => (
              <button
                key={r.key}
                type="button"
                className="ritual-card"
                onClick={() => triggerRoutine(r.key)}
              >
                <div className="ritual-top">
                  <span className="ritual-emoji">{r.emoji}</span>
                  <span className="ritual-name">{r.name}</span>
                </div>
                <div className="ritual-sub">{r.defaultHourDesc}</div>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
