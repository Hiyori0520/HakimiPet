import React, { useEffect, useRef, useState } from 'react';
import type {
  ChatterMode,
  CustomPersonaConfig,
  EdgeDock,
  MultiEngineHubSnapshot,
  PanelTabId,
  PersonaId,
  ThemeId,
  UpdateAvailableInfo,
  WindowGeometry,
} from '../types';
import { getAllPersonas, getPersona } from '../director/personas';
import { getThemePreset, THEME_PRESETS } from '../theme/themes';
import { PUPPET_ACTIONS } from '../engine/puppetCatalog';
import { ANIMATION_SPEED_PRESETS } from '../engine/animationTiming';
import { moodStickerUrl, resolveMoodSticker } from '../utils/moodSticker';
import { computeEdgeMetrics } from './StatusHud';

interface PetContextMenuProps {
  open: boolean;
  geometry: WindowGeometry | null;
  actionName: string;
  monitor: MultiEngineHubSnapshot | null;
  persona: PersonaId;
  customPersona: CustomPersonaConfig;
  themeId: ThemeId;
  customThemeColor: string;
  scale: number;
  animationSpeed: number;
  hudVisible: boolean;
  gravityEnabled: boolean;
  paused: boolean;
  fullscreenDndEnabled: boolean;
  autoStart: boolean;
  followAntigravity: boolean;
  chatterEnabled: boolean;
  edgeDock: EdgeDock;
  updateAvailable?: UpdateAvailableInfo;
  onClose: () => void;
  onOpenPanel: (tab: PanelTabId) => void;
  onPlayAction: (actionId: string, bubble?: string) => void;
  onTriggerQuotaCheck: () => void;
  onTriggerPatrol: () => void;
  onResetPosition: () => void;
  onSetEdgeDock: (side: EdgeDock) => void;
  onChangePersona: (persona: PersonaId) => void;
  onChangeTheme: (themeId: ThemeId, customColor: string) => void;
  onSetScale: (scale: number) => void;
  onSetAnimationSpeed: (speed: number) => void;
  onToggleHud: () => void;
  onToggleGravity: () => void;
  onTogglePaused: () => void;
  onToggleDnd: () => void;
  onToggleAutoStart: () => void;
  onToggleFollowAgy: () => void;
  onToggleChatter: () => void;
  onTriggerChatter: (mode: ChatterMode) => void;
  onClearPending: (taskId?: string) => void;
  onRefreshMonitors: () => void;
  onExit: () => void;
}

type DrawerKey = 'none' | 'showcase' | 'persona' | 'scale';

interface ActionPoolItem {
  id: string;
  name: string;
  bubble?: string;
}

interface ActionGroupDef {
  key: string;
  icon: string;
  label: string;
  actions: ActionPoolItem[];
}

const BASE_ACTION_GROUPS: ActionGroupDef[] = [
  {
    key: 'dance',
    icon: '💃',
    label: '唱跳音乐',
    actions: [
      { id: 'talent_dance_cute', name: '可爱宅舞', bubble: '来一段元气宅舞喵~' },
      { id: 'talent_dance_elegant', name: '优雅猫耳舞', bubble: '请欣赏本小姐的舞姿~' },
      { id: 'talent_dance_swing', name: '轻快摇摆舞', bubble: '跟着节拍一起摇摆吧！' },
      { id: 'talent_violin', name: '小提琴演奏', bubble: '给你拉一首舒缓的小提琴曲~' },
      { id: 'talent_hum', name: '悠闲哼歌', bubble: '啦啦啦~心情真不错喵~' },
      { id: 'rig_hum', name: '闭眼陶醉哼歌', bubble: '哼哼~♪ 今天也是好听的旋律~' },
    ],
  },
  {
    key: 'magic',
    icon: '🪄',
    label: '魔法奇幻',
    actions: [
      { id: 'talent_magic_flower', name: '凭空生花', bubble: '变！送你一朵魔法小花~' },
      { id: 'talent_magic_dove', name: '变鸽子', bubble: '咕咕！见证奇迹的时刻！' },
      { id: 'talent_magic_cards', name: '扑克魔术', bubble: '猜猜你抽的是哪张牌？' },
      { id: 'talent_star_spirit', name: '星星精灵现世', bubble: '星辰之力显现！' },
      { id: 'talent_animals', name: '动物环绕', bubble: '小动物们都来贴贴啦~' },
      { id: 'talent_butterflies', name: '蝴蝶环绕开花', bubble: '头顶开花，蝴蝶飞来咯~' },
      { id: 'talent_bubbles', name: '嘟嘴吹泡泡', bubble: '咕噜咕噜，满屏七彩泡泡~' },
      { id: 'rig_float', name: '星光失重漂浮', bubble: '轻飘飘~星辰引力失重中~' },
      { id: 'rig_update', name: '抱起惊喜礼盒', bubble: '叮咚！送你一份神秘小惊喜~' },
    ],
  },
  {
    key: 'toy',
    icon: '🎮',
    label: '玩具玩耍',
    actions: [
      { id: 'talent_gomoku', name: '下五子棋', bubble: '来一局五子棋，我不会放水哦！' },
      { id: 'talent_rubik', name: '专心玩魔方', bubble: '咔哒咔哒，马上复原魔方！' },
      { id: 'talent_toy_car', name: '玩玩具汽车', bubble: '嘟嘟——小车发车咯！' },
      { id: 'talent_balloon', name: '吹气球', bubble: '呼——气球越来越大啦！' },
      { id: 'talent_top', name: '抽陀螺', bubble: '看我的陀螺转得多稳~' },
      { id: 'talent_swing', name: '荡秋千', bubble: '荡呀荡，飞高高喵~' },
      { id: 'talent_rocking_horse', name: '骑木马', bubble: '驾驾！小木马冲呀~' },
      { id: 'game_rage', name: '玩游戏气急败坏', bubble: '可恶！怎么又差一点点！！' },
    ],
  },
  {
    key: 'meal',
    icon: '🍽',
    label: '美食干饭',
    actions: [
      { id: 'meal_hotpot', name: '涮火锅', bubble: '咕嘟咕嘟，涮火锅最幸福啦！' },
      { id: 'meal_icecream', name: '吃冰淇淋', bubble: '冰冰凉凉，快融化啦快吃！' },
      { id: 'meal_crab', name: '吃大闸蟹', bubble: '金秋蟹黄真香喵~' },
      { id: 'meal_tanghulu', name: '吃糖葫芦', bubble: '酸酸甜甜冰糖葫芦！' },
      { id: 'meal_watermelon', name: '吃西瓜', bubble: '咔嚓一口冰镇大西瓜~' },
      { id: 'meal_snack', name: '大口吃零食', bubble: '咔哧咔哧，快乐补给中！' },
      { id: 'meal_sneak_snack', name: '偷吃零食被抓', bubble: '呜哇！被你发现偷吃啦！' },
      { id: 'meal_breakfast', name: '吃早餐', bubble: '元气满满的早餐时间~' },
      { id: 'meal_lunch', name: '吃午餐', bubble: '午饭要吃饱饱的哦！' },
      { id: 'meal_dinner', name: '吃晚餐', bubble: '辛苦一天，好好吃晚饭~' },
      { id: 'meal_rice', name: '吃白饭', bubble: '干饭人干饭魂！' },
      { id: 'meal_what_to_eat', name: '吃什么呢', bubble: '嗯…今天到底吃什么好呢？' },
    ],
  },
  {
    key: 'work',
    icon: '💻',
    label: '打工搬砖',
    actions: [
      { id: 'work_coding', name: '写代码', bubble: '噼里啪啦，Bug 退散！' },
      { id: 'work_eat_token', name: '吃 Token', bubble: '啊呜啊呜，Token 真好吃！' },
      { id: 'work_thinking', name: '思考冒泡', bubble: '让我好好动动小脑瓜…' },
      { id: 'work_busy', name: '忙碌点按', bubble: '十指如飞，全力推进中！' },
      { id: 'work_pacing', name: '原地踱步', bubble: '来回踱步寻找灵感中…' },
      { id: 'work_archiving', name: '清点归档', bubble: '把成果整理得井井有条~' },
      { id: 'work_celebrate', name: '雀跃庆祝', bubble: '耶！任务圆满完成！' },
      { id: 'work_deep_think', name: '深度思考', bubble: '这个问题值得深思熟虑…' },
      { id: 'work_note', name: '轻快记录', bubble: '唰唰记进小本本里~' },
      { id: 'mutter_daydream', name: '发呆碎碎念', bubble: '唔…稍微摸鱼放空一下…' },
      { id: 'mutter_screen', name: '对屏碎碎念', bubble: '这行代码怎么看都有点怪…' },
      { id: 'mutter_wipe', name: '擦桌碎碎念', bubble: '把桌面擦得干干净净~' },
      { id: 'rig_delegating', name: '牵小分身协同', bubble: '带上迷你哈基米和小紫猫一起分头干活喵~' },
      { id: 'rig_drawing', name: '挥笔画图创作', bubble: '灵感来了，刷刷画一张美图~' },
      { id: 'rig_asking', name: '举手待确认', bubble: '喂喂，这里需要你拍板确认一下喵~' },
      { id: 'rig_compact', name: '整理压缩上下文', bubble: '把记忆打包压紧，腾出满满空间！' },
      { id: 'rig_thinking', name: '托腮灵动思考', bubble: '唔…让我仔细推演一下最优方案…' },
      { id: 'rig_reading', name: '捧书专注阅读', bubble: '正在逐行细读资料与代码喵~' },
      { id: 'rig_writing', name: '敲键盘写代码', bubble: '手指噼里啪啦飞舞，代码产出中！' },
      { id: 'rig_running', name: '全速执行奔跑', bubble: '命令全速运转中，冲鸭！' },
      { id: 'rig_searching', name: '举镜搜寻线索', bubble: '放大镜启动，精准定位目标！' },
      { id: 'rig_busy_left', name: '左顾忙碌处理', bubble: '左边也有任务，两手一起忙！' },
      { id: 'rig_busy_right', name: '右盼忙碌处理', bubble: '右边也安排上，效率拉满！' },
      { id: 'rig_swamped_left', name: '焦头烂额·左', bubble: '好多并行任务，手忙脚乱啦！' },
      { id: 'rig_swamped_right', name: '焦头烂额·右', bubble: '连轴转中，撑住撑住喵！' },
      { id: 'rig_redhot', name: '红温过载冒烟', bubble: 'CPU 都要红温冒烟啦！Token 燃烧中！' },
    ],
  },
  {
    key: 'quota',
    icon: '💰',
    label: '钱袋余额',
    actions: [
      { id: 'quota_full', name: '钱袋满溢', bubble: '钱包鼓鼓的，今天随便花！' },
      { id: 'quota_high', name: '金袋叮当', bubble: '叮叮当当，余额很充裕哦~' },
      { id: 'quota_normal', name: '钱袋如常', bubble: '收支平稳，安心干活吧！' },
      { id: 'quota_low', name: '数金皱眉', bubble: '唔…得省着点用了喵…' },
      { id: 'quota_critical', name: '袋空如洗', bubble: '警报！钱包快见底啦！' },
      { id: 'quota_empty', name: '分文不剩', bubble: '呜呜…一分钱都不剩啦…' },
    ],
  },
  {
    key: 'festival',
    icon: '🏮',
    label: '节日庆典',
    actions: [
      { id: 'fest_fireworks', name: '放烟花', bubble: '砰砰！烟花好看吗~' },
      { id: 'fest_spring_lion', name: '舞狮头', bubble: '咚咚锵！舞狮纳福来啦！' },
      { id: 'fest_spring_fu', name: '写福字', bubble: '提笔写个大大的福字~' },
      { id: 'fest_spring_redpacket', name: '收红包', bubble: '谢谢老板红包，恭喜发财！' },
      { id: 'fest_sky_lantern', name: '放孔明灯', bubble: '愿心愿随灯火升空~' },
      { id: 'fest_sky_lantern_v2', name: '放孔明灯 v2', bubble: '点亮一盏祈福天灯~' },
      { id: 'fest_river_lantern_v2', name: '放河灯 v2', bubble: '河灯顺水漂远啦~' },
      { id: 'fest_river_lantern_v3', name: '放河灯 v3', bubble: '星河映灯，岁岁平安~' },
      { id: 'fest_kite', name: '放风筝', bubble: '风筝乘风飞起来咯！' },
      { id: 'fest_qixi', name: '穿针乞巧', bubble: '乞巧穿针，手巧心细~' },
      { id: 'fest_gift', name: '拆礼物', bubble: '哇！快看看里面是什么！' },
      { id: 'fest_christmas_tree', name: '装点圣诞树', bubble: '挂上星星和铃铛，叮叮当~' },
      { id: 'fest_halloween_ghost', name: '萌化小幽灵', bubble: '呜——不给糖就捣蛋喵！' },
      { id: 'fest_halloween_pumpkin', name: '讨糖南瓜灯', bubble: '提着南瓜灯来要糖果啦！' },
      { id: 'fest_chongyang_flower', name: '插茱萸赏菊', bubble: '秋高气爽，赏菊登高~' },
      { id: 'fest_niangao', name: '吃年糕', bubble: '吃年糕，年年步步高~' },
      { id: 'fest_tangyuan', name: '吃汤圆', bubble: '软糯汤圆，团团圆圆！' },
      { id: 'fest_zongzi', name: '吃粽子', bubble: '端午粽香，你喜欢甜的还是咸的？' },
      { id: 'fest_laba', name: '吃腊八粥', bubble: '热腾腾的腊八粥暖心又暖胃~' },
      { id: 'fest_chongyang_cake', name: '吃重阳糕', bubble: '香甜软糯重阳糕~' },
      { id: 'fest_birthday_noodle', name: '吃长寿面', bubble: '祝你生日快乐，岁岁无忧！' },
      { id: 'fest_qingtuan', name: '吃青团', bubble: '青团一口咬出春天的味道~' },
      { id: 'fest_dumpling', name: '吃饺子', bubble: '热气腾腾的饺子出锅啦！' },
      { id: 'rig_fest_midautumn', name: '举月饼庆中秋', bubble: '中秋快乐！分你一块金灿灿的大月饼喵~' },
      { id: 'rig_fest_national', name: '欢度国庆佳节', bubble: '国庆快乐！山河锦绣，假期玩得开心！' },
      { id: 'rig_fest_spring', name: '新春贺岁拜年', bubble: '新年快乐！恭喜发财，万事如意喵~' },
      { id: 'rig_fest_newyear', name: '元旦跨年迎新', bubble: '元旦快乐！新的一年也要一起闪耀！' },
      { id: 'rig_fest_lantern', name: '提灯闹元宵', bubble: '元宵节快乐！提上花灯去猜灯谜吧~' },
      { id: 'rig_fest_dragonboat', name: '端阳安康祈福', bubble: '端午安康！佩香囊吃粽子啦~' },
      { id: 'rig_fest_halloween', name: '万圣小魔女捣蛋', bubble: 'Trick or Treat！不给糖就捣蛋喵~' },
      { id: 'rig_fest_christmas', name: '圣诞麋鹿铃铛', bubble: 'Merry Christmas！圣诞老人送礼来咯~' },
    ],
  },
  {
    key: 'season',
    icon: '🌸',
    label: '四季作息',
    actions: [
      { id: 'season_winter_snowman', name: '堆雪人', bubble: '堆个圆滚滚的小雪人！' },
      { id: 'season_summer_fan', name: '摇扇纳凉', bubble: '呼呼~摇把小扇子好凉快~' },
      { id: 'season_summer_watergun', name: '玩水枪', bubble: 'biu biu！夏天就要打水仗！' },
      { id: 'season_autumn_leaves', name: '被落叶淹没', bubble: '沙沙沙，掉进秋叶堆里啦~' },
      { id: 'routine_stretch', name: '超大伸懒腰', bubble: '唔啊——伸个懒腰真舒服！' },
      { id: 'routine_yawn', name: '哈欠连天', bubble: '哈啊…稍微有点困了呢…' },
      { id: 'routine_nap', name: '原地小憩', bubble: 'Zzz…先打个小盹…' },
      { id: 'routine_doze_wake', name: '打瞌睡惊醒', bubble: '哇！我没睡着，我在闭目养神！' },
      { id: 'routine_brush_teeth', name: '晨间刷牙', bubble: '刷刷刷，牙齿亮晶晶~' },
      { id: 'routine_mirror', name: '照镜子', bubble: '嗯哼，今天的猫耳也超完美！' },
      { id: 'rig_sleeping', name: '蜷缩甜美安睡', bubble: 'Zzz…梦到好多小鱼干和星星…' },
      { id: 'rig_stretch', name: '舒展活力懒腰', bubble: '伸个大懒腰，活动一下肩颈吧！' },
      { id: 'rig_yawn', name: '揉眼困倦打哈欠', bubble: '哈啊…有点犯困了呢…' },
      { id: 'rig_tired', name: '没电耷拉猫耳', bubble: '电量见底啦…猫耳和呆毛都垂下来了…' },
      { id: 'rig_idle', name: '灵动待机·标准', bubble: '眨眨眼、摇摇尾巴陪着你喵~' },
      { id: 'rig_idle_2', name: '灵动待机·俏皮', bubble: '换个俏皮站姿，随时听候差遣~' },
      { id: 'rig_idle_3', name: '灵动待机·悠闲', bubble: '悠闲晃晃尾巴，看看你在忙什么~' },
    ],
  },
  {
    key: 'interact',
    icon: '🐾',
    label: '萌态互动',
    actions: [
      { id: 'click_wave', name: '元气挥手', bubble: '嗨嗨！哈基米来打招呼啦~' },
      { id: 'click_happy', name: '开心跃动', bubble: '好开心呀，蹦蹦跳跳！' },
      { id: 'click_shy', name: '害羞惊讶', bubble: '诶？！突然点人家干嘛啦…' },
      { id: 'click_tsundere', name: '傲娇生气', bubble: '哼！才不是为了你才表演的！' },
      { id: 'click_curtsy', name: '优雅屈膝礼', bubble: '请允许我致以猫耳娘的礼仪~' },
      { id: 'click_tail_slap', name: '猫尾拍地', bubble: '啪啪！看我蓬松大尾巴！' },
      { id: 'showcase_outfit', name: '整体换装试色', bubble: '转个圈展示一下穿搭~' },
      { id: 'showcase_spin360', name: '360° 旋转展示', bubble: '全方位无死角可爱展示！' },
      { id: 'interact_knock_desk', name: '敲击桌面互动', bubble: '咚咚咚！看我看我~' },
      { id: 'interact_jump_grab', name: '跳跃抓取', bubble: '嘿呀！跳起来一把抓住！' },
      { id: 'patrol_crab', name: '螃蟹横着走', bubble: '咔嚓咔嚓，横行霸道喵~' },
      { id: 'patrol_float', name: '漂浮踏步', bubble: '轻飘飘，悬浮巡航中~' },
      { id: 'patrol_run', name: '元气奔跑', bubble: '哒哒哒，原地起跑热身！' },
      { id: 'react_startled', name: '被吓一跳', bubble: '喵哇！！吓人家一跳！' },
      { id: 'rig_happy', name: '元气绽放微笑', bubble: '好开心呀，今天也要元气满满！' },
      { id: 'rig_proud', name: '叉腰得意洋洋', bubble: '哼哼，这点小事本小姐轻松搞定！' },
      { id: 'rig_pat', name: '眯眼享受摸摸', bubble: '呼噜呼噜…再多摸摸猫耳嘛~' },
      { id: 'rig_coaxed', name: '脸红被哄开心', bubble: '唔…好吧，看在你诚意满满的份上~' },
      { id: 'rig_forgiven', name: '雨过天晴原谅', bubble: '原谅你啦，拉钩不许反悔哦！' },
      { id: 'rig_surprised', name: '睁大眼睛惊讶', bubble: '诶诶？！吓我一跳喵！' },
      { id: 'rig_oops', name: '糟糕出错捂脸', bubble: '哎呀！好像哪里出了点小状况…' },
      { id: 'rig_dizzy', name: '头晕目眩转圈', bubble: '呜哇…转得眼睛都要变成蚊香圈啦…' },
      { id: 'rig_annoyed', name: '皱眉略微不爽', bubble: '喂，一直戳我是想干嘛啦！' },
      { id: 'rig_puffed', name: '鼓起包子脸生气', bubble: '哼！气成河豚了，快哄我！' },
      { id: 'rig_sulk', name: '委屈撇嘴生闷气', bubble: '哼…不理你了，除非给我小鱼干…' },
      { id: 'rig_listening', name: '竖耳认真倾听', bubble: '猫耳竖起来啦，你说我在听哦~' },
    ],
  },
  {
    key: 'greeting',
    icon: '👋',
    label: '时段问候',
    actions: [
      { id: 'rig_greet_dawn', name: '破晓微光问候', bubble: '天刚蒙蒙亮就醒啦，早起的鸟儿有鱼干！' },
      { id: 'rig_greet_morning', name: '元气早安问候', bubble: '早上好呀！新的一天一起元气开工吧！' },
      { id: 'rig_greet_noon', name: '暖阳午安问候', bubble: '中午好喵~记得按时吃午饭小憩一会儿！' },
      { id: 'rig_greet_afternoon', name: '惬意下午茶问候', bubble: '下午好~来杯热茶提提神吧！' },
      { id: 'rig_greet_evening', name: '晚霞傍晚问候', bubble: '傍晚好呀，辛苦了一天快去吃晚饭吧~' },
      { id: 'rig_greet_night', name: '星夜晚安问候', bubble: '夜深星河亮起来啦，别熬太晚哦晚安~' },
      { id: 'rig_bye', name: '挥手依依道别', bubble: '拜拜啦，下次见我还会在这里等你喵~' },
    ],
  },
];

const ALL_ACTIONS: ActionPoolItem[] = BASE_ACTION_GROUPS.flatMap((g) => g.actions);

const LIVE2D_POOL_ITEMS: ActionPoolItem[] = PUPPET_ACTIONS.map((p) => ({
  id: p.id,
  name: p.name,
  bubble: p.bubble,
}));

const ACTION_GROUPS: ActionGroupDef[] = [
  ...BASE_ACTION_GROUPS,
  {
    key: 'live2d',
    icon: '🌟',
    label: 'Live2D立绘',
    actions: LIVE2D_POOL_ITEMS,
  },
  {
    key: 'all',
    icon: '🎲',
    label: '全部随机',
    actions: ALL_ACTIONS,
  },
];

const SCALES: Array<{ label: string; value: number }> = [
  { label: '60%', value: 0.6 },
  { label: '72%', value: 0.72 },
  { label: '82%', value: 0.82 },
  { label: '100%', value: 1.0 },
  { label: '125%', value: 1.25 },
];

function shufflePool(items: ActionPoolItem[], avoidFirstId?: string): ActionPoolItem[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  if (avoidFirstId && arr.length > 1 && arr[0].id === avoidFirstId) {
    const swapIdx = 1 + Math.floor(Math.random() * (arr.length - 1));
    [arr[0], arr[swapIdx]] = [arr[swapIdx], arr[0]];
  }
  return arr;
}

export const PetContextMenu: React.FC<PetContextMenuProps> = ({
  open,
  geometry,
  actionName,
  monitor,
  persona,
  customPersona,
  themeId,
  customThemeColor,
  scale,
  animationSpeed,
  hudVisible,
  gravityEnabled,
  paused,
  fullscreenDndEnabled,
  autoStart,
  followAntigravity,
  chatterEnabled,
  edgeDock,
  onClose,
  onOpenPanel,
  onPlayAction,
  onTriggerQuotaCheck,
  onTriggerPatrol,
  onResetPosition,
  onSetEdgeDock,
  onChangePersona,
  onChangeTheme,
  onSetScale,
  onSetAnimationSpeed,
  onToggleHud,
  onToggleGravity,
  onTogglePaused,
  onToggleDnd,
  onToggleAutoStart,
  onToggleFollowAgy,
  onToggleChatter,
  onTriggerChatter,
  onClearPending,
  onRefreshMonitors,
  onExit,
  updateAvailable,
}) => {
  const [drawer, setDrawer] = useState<DrawerKey>('none');
  const [activeGroupKey, setActiveGroupKey] = useState<string | null>(null);
  const [lastPickedText, setLastPickedText] = useState<string | null>(null);

  // Per-group Fisher-Yates shuffle bags so repeated clicks cycle cleanly without duplicates
  const bagsRef = useRef<Record<string, ActionPoolItem[]>>({});
  const lastIdByGroupRef = useRef<Record<string, string>>({});

  useEffect(() => {
    if (!open) {
      setDrawer('none');
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const stopProp = (e: React.SyntheticEvent) => {
    e.stopPropagation();
  };

  const preset = getThemePreset(themeId);
  const effectiveAccent =
    customThemeColor && /^#[0-9a-fA-F]{6}$/.test(customThemeColor) ? customThemeColor : preset.accent;

  const detected = (monitor?.engines ?? []).filter((e) => e.detected);
  const summaryParts = detected
    .slice(0, 2)
    .map((e) =>
      e.limitingQuota != null
        ? `${e.shortName} ${Math.round(e.limitingQuota * 100)}%`
        : `${e.shortName} ${e.activityLabel}`,
    );
  const engineSummary =
    summaryParts.length > 0
      ? `${summaryParts.join(' · ')} (${detected.length}引擎)`
      : detected.length > 0
        ? `已检出 ${detected.length} 引擎`
        : '多引擎待命';

  // Position cleanly beside Hakimi inside the 820x460 stage (clamped to screen work area)
  const menuW = 290;
  const edgeClearance = computeEdgeMetrics(scale).peekWidth + 14;
  let leftPx = 438 - menuW;
  if (edgeDock === 'left') {
    leftPx = Math.min(820 - menuW - 12, edgeClearance);
  } else if (edgeDock === 'right') {
    leftPx = Math.max(12, 820 - edgeClearance - menuW);
  } else if (geometry && geometry.dpiScale > 0) {
    const minVisibleLeft = Math.max(12, Math.round((geometry.workLeft - geometry.winX) / geometry.dpiScale) + 12);
    leftPx = Math.min(420, Math.max(leftPx, minVisibleLeft));
  }

  const toggleDrawer = (key: DrawerKey) => {
    setDrawer((prev) => (prev === key ? 'none' : key));
  };

  const handlePlayRandomInGroup = (group: ActionGroupDef) => {
    if (group.actions.length === 0) return;
    let bag = bagsRef.current[group.key];
    if (!bag || bag.length === 0) {
      bag = shufflePool(group.actions, lastIdByGroupRef.current[group.key]);
      bagsRef.current[group.key] = bag;
    }
    const picked = bag.shift()!;
    lastIdByGroupRef.current[group.key] = picked.id;
    setActiveGroupKey(group.key);
    setLastPickedText(`${group.icon} ${picked.name}`);
    onPlayAction(picked.id, picked.bubble ?? `来表演「${picked.name}」喵~`);
  };

  return (
    <div
      className="ctx-menu-anchor"
      style={{ left: `${leftPx}px` }}
      onPointerDown={stopProp}
      onPointerUp={stopProp}
      onClick={stopProp}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <div className="ctx-menu-card" data-hit="true">
        {/* Header */}
        <div className="ctx-header">
          <img
            className="ctx-avatar"
            src={moodStickerUrl(
              resolveMoodSticker({
                monitor,
                actionName,
                persona,
                customStyleBase: customPersona.styleBase,
                paused,
              }),
            )}
            alt="HakimiPet"
            draggable={false}
          />
          <div className="ctx-header-info">
            <div className="ctx-header-top">
              <span className="ctx-title">HakimiPet</span>
              <span className="ctx-action-pill" title={actionName}>
                {actionName || '待机中'}
              </span>
            </div>
            <div className="ctx-sub-row">
              <button
                type="button"
                className="ctx-sub-link"
                onClick={() => {
                  onOpenPanel('monitors');
                  onClose();
                }}
                title="点击打开多引擎监控面板"
              >
                {engineSummary} ›
              </button>
              {monitor && monitor.totalPending > 0 && (
                <button
                  type="button"
                  className="ctx-mini-read"
                  onClick={() => onClearPending()}
                  title={`${monitor.totalPending} 项已完成待看 · 点击全部已读`}
                >
                  ✓ {monitor.totalPending}
                </button>
              )}
              <button
                type="button"
                className="ctx-mini-refresh"
                onClick={onRefreshMonitors}
                title="立即刷新多引擎状态"
              >
                ↻
              </button>
            </div>
          </div>
          <button type="button" className="ctx-close-btn" onClick={onClose} title="关闭菜单 (Esc)">
            ×
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="ctx-body">
          {updateAvailable?.hasUpdate && updateAvailable.latestVersion && (
            <button
              type="button"
              className="ctx-update-banner"
              onClick={() => {
                onOpenPanel('about');
                onClose();
              }}
              title={`点击前往控制中心升级至 v${updateAvailable.latestVersion}`}
            >
              <span>🎁 发现新版本 v{updateAvailable.latestVersion}</span>
              <span className="ctx-update-go">一键更新 ›</span>
            </button>
          )}
          {/* 2x2 Primary Quick Tiles */}
          <div className="ctx-tile-grid">
            <button
              type="button"
              className="ctx-tile primary"
              onClick={() => {
                onOpenPanel('chat');
                onClose();
              }}
            >
              <span className="ctx-tile-ico">💬</span>
              <span className="ctx-tile-txt">
                <strong>AI 对话</strong>
                <small>Alt+Space</small>
              </span>
            </button>

            <button
              type="button"
              className="ctx-tile"
              onClick={() => {
                onOpenPanel('gallery');
                onClose();
              }}
            >
              <span className="ctx-tile-ico">🎬</span>
              <span className="ctx-tile-txt">
                <strong>动作图鉴</strong>
                <small>151 组动画</small>
              </span>
            </button>

            <button
              type="button"
              className="ctx-tile"
              onClick={() => {
                onOpenPanel('focus');
                onClose();
              }}
            >
              <span className="ctx-tile-ico">🍅</span>
              <span className="ctx-tile-txt">
                <strong>专注番茄</strong>
                <small>感知与提醒</small>
              </span>
            </button>

            <button
              type="button"
              className="ctx-tile"
              onClick={onTriggerQuotaCheck}
            >
              <span className="ctx-tile-ico">💰</span>
              <span className="ctx-tile-txt">
                <strong>钱袋动画</strong>
                <small>余额表现</small>
              </span>
            </button>
          </div>

          {/* Theme Color Picker Strip */}
          <div className="ctx-section">
            <div className="ctx-section-head">
              <span className="ctx-section-label">🎨 主题配色</span>
              <span className="ctx-theme-meta">
                {preset.name}
                {customThemeColor ? (
                  <button
                    type="button"
                    className="ctx-reset-color"
                    onClick={() => onChangeTheme(themeId, '')}
                    title="恢复预设主色"
                  >
                    还原
                  </button>
                ) : (
                  <span className="ctx-mode-tag">{preset.mode === 'light' ? '浅色' : '深色'}</span>
                )}
              </span>
            </div>

            <div className="ctx-swatch-row">
              {THEME_PRESETS.map((t) => {
                const isSelected = t.id === themeId && !customThemeColor;
                const isBase = t.id === themeId;
                return (
                  <button
                    key={t.id}
                    type="button"
                    className={`ctx-swatch${isSelected ? ' active' : isBase ? ' base' : ''}`}
                    style={{
                      background: `linear-gradient(135deg, ${t.previewBg} 44%, ${t.accent} 44%)`,
                    }}
                    title={`${t.name}（${t.mode === 'light' ? '浅色' : '深色'}）`}
                    onClick={() => onChangeTheme(t.id, '')}
                  />
                );
              })}

              <label
                className={`ctx-swatch ctx-swatch-custom${customThemeColor ? ' active' : ''}`}
                title="自由选择任意主题强调色"
                style={customThemeColor ? { background: effectiveAccent } : undefined}
              >
                <span className="ctx-swatch-plus">{customThemeColor ? '✓' : '+'}</span>
                <input
                  type="color"
                  className="ctx-color-input"
                  value={effectiveAccent}
                  onChange={(e) => onChangeTheme(themeId, e.target.value)}
                />
              </label>
            </div>
          </div>

          {/* 2x3 Compact Toggle Chips */}
          <div className="ctx-toggle-grid">
            <button
              type="button"
              className={`ctx-toggle-chip${hudVisible ? ' on' : ''}`}
              onClick={onToggleHud}
            >
              <span>状态胶囊</span>
              <span className="ctx-switch-dot" />
            </button>
            <button
              type="button"
              className={`ctx-toggle-chip${gravityEnabled ? ' on' : ''}`}
              onClick={onToggleGravity}
            >
              <span>重力吸附</span>
              <span className="ctx-switch-dot" />
            </button>
            <button
              type="button"
              className={`ctx-toggle-chip${fullscreenDndEnabled ? ' on' : ''}`}
              onClick={onToggleDnd}
            >
              <span>全屏免打扰</span>
              <span className="ctx-switch-dot" />
            </button>
            <button
              type="button"
              className={`ctx-toggle-chip${paused ? ' on' : ''}`}
              onClick={onTogglePaused}
            >
              <span>暂停动画</span>
              <span className="ctx-switch-dot" />
            </button>
            <button
              type="button"
              className={`ctx-toggle-chip${edgeDock !== 'none' ? ' on' : ''}`}
              onClick={() => {
                onSetEdgeDock(edgeDock === 'none' ? 'right' : 'none');
                onClose();
              }}
            >
              <span>{edgeDock === 'none' ? '贴边探头' : '退出贴边'}</span>
              <span className="ctx-switch-dot" />
            </button>
            <button
              type="button"
              className={`ctx-toggle-chip${autoStart ? ' on' : ''}`}
              onClick={onToggleAutoStart}
            >
              <span>开机自启</span>
              <span className="ctx-switch-dot" />
            </button>
            <button
              type="button"
              className={`ctx-toggle-chip${chatterEnabled ? ' on' : ''}`}
              onClick={onToggleChatter}
              title="开启后，哈基米会根据当前场景自动随机说话与吐槽"
            >
              <span>随机吐槽</span>
              <span className="ctx-switch-dot" />
            </button>
            <button
              type="button"
              className={`ctx-toggle-chip${followAntigravity ? ' on' : ''}`}
              onClick={onToggleFollowAgy}
              title="开启后：打开 Antigravity 自动启动哈基米，关闭 Antigravity 后自动休眠退出"
            >
              <span>随 AGY 启停</span>
              <span className="ctx-switch-dot" />
            </button>
          </div>

          {/* Accordion Drawers Bar + Instant Roast Button */}
          <div className="ctx-drawer-tabs ctx-drawer-tabs-4">
            <button
              type="button"
              className={`ctx-drawer-tab${drawer === 'showcase' ? ' open' : ''}`}
              onClick={() => toggleDrawer('showcase')}
            >
              ✨ 表演
            </button>
            <button
              type="button"
              className="ctx-drawer-tab"
              onClick={() => onTriggerChatter('roast')}
              title="立刻根据当前场景随机说一句或吐槽（可连续点击）"
            >
              💬 吐槽
            </button>
            <button
              type="button"
              className={`ctx-drawer-tab${drawer === 'persona' ? ' open' : ''}`}
              onClick={() => toggleDrawer('persona')}
            >
              🎭 {getPersona(persona, customPersona).shortName}
            </button>
            <button
              type="button"
              className={`ctx-drawer-tab${drawer === 'scale' ? ' open' : ''}`}
              onClick={() => toggleDrawer('scale')}
            >
              📐 {Math.round(scale * 100)}%
            </button>
          </div>

          {drawer === 'showcase' && (
            <div className="ctx-drawer-panel ctx-showcase-wrap">
              <div className="ctx-drawer-hint">
                {lastPickedText ? (
                  <>
                    <span className="ctx-hint-now">{lastPickedText}</span>
                    <span className="ctx-hint-sub">可继续连点切换</span>
                  </>
                ) : (
                  <span className="ctx-hint-sub">点分组随机播组内动作，不关闭面板</span>
                )}
              </div>
              <div className="ctx-showcase-grid">
                {ACTION_GROUPS.map((g) => (
                  <button
                    key={g.key}
                    type="button"
                    className={`ctx-mini-chip ctx-group-chip${activeGroupKey === g.key ? ' active' : ''}`}
                    title={`${g.label}（共 ${g.actions.length} 个动作，点击随机播放下一个）`}
                    onClick={() => handlePlayRandomInGroup(g)}
                  >
                    <span className="ctx-group-label">
                      {g.icon} {g.label}
                    </span>
                    <span className="ctx-group-count">{g.actions.length}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {drawer === 'persona' && (
            <div className="ctx-drawer-panel ctx-persona-grid">
              {getAllPersonas(customPersona).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`ctx-mini-chip${p.id === 'custom' ? ' span-2' : ''}${persona === p.id ? ' active' : ''}`}
                  onClick={() => onChangePersona(p.id)}
                >
                  <strong>
                    {p.id === 'custom' ? `✨ ${p.shortName}` : p.shortName}
                  </strong>
                  <span>{p.name}</span>
                </button>
              ))}
              <button
                type="button"
                className="ctx-mini-chip span-2 ctx-edit-persona-link"
                onClick={() => {
                  onOpenPanel('persona');
                  onClose();
                }}
              >
                ✏ 去「性格人设」页编辑自定义人设与专属吐槽词库
              </button>
            </div>
          )}

          {drawer === 'scale' && (
            <div className="ctx-drawer-panel ctx-scale-panel">
              <div className="ctx-drawer-sublabel">
                <span>角色缩放</span>
                <span>{Math.round(scale * 100)}%</span>
              </div>
              <div className="ctx-scale-row">
                {SCALES.map((s) => (
                  <button
                    key={s.label}
                    type="button"
                    className={`ctx-mini-chip${Math.abs(scale - s.value) < 0.03 ? ' active' : ''}`}
                    onClick={() => onSetScale(s.value)}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
              <div className="ctx-drawer-sublabel">
                <span>动作速度</span>
                <span>{Number(animationSpeed.toFixed(2))}x</span>
              </div>
              <div className="ctx-scale-row">
                {ANIMATION_SPEED_PRESETS.map((sp) => (
                  <button
                    key={sp.shortLabel}
                    type="button"
                    className={`ctx-mini-chip${Math.abs(animationSpeed - sp.value) < 0.03 ? ' active' : ''}`}
                    title={sp.label}
                    onClick={() => onSetAnimationSpeed(sp.value)}
                  >
                    {sp.shortLabel}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Footer Quick Bar */}
        <div className="ctx-footer">
          <button
            type="button"
            className="ctx-foot-btn"
            onClick={() => {
              onTriggerPatrol();
              onClose();
            }}
            title="让哈基米在桌面上自由逛一圈"
          >
            🐾 逛逛
          </button>
          <button
            type="button"
            className="ctx-foot-btn"
            onClick={() => {
              onResetPosition();
              onClose();
            }}
            title="回到屏幕右下角"
          >
            📍 归位
          </button>
          <button
            type="button"
            className="ctx-foot-btn"
            onClick={() => {
              onOpenPanel('calendar');
              onClose();
            }}
            title="农历节日与作息"
          >
            🏮 节日
          </button>
          <button
            type="button"
            className="ctx-foot-btn"
            onClick={() => {
              onOpenPanel(updateAvailable?.hasUpdate ? 'about' : 'appearance');
              onClose();
            }}
            title={
              updateAvailable?.hasUpdate && updateAvailable.latestVersion
                ? `发现新版本 v${updateAvailable.latestVersion} · 点击前往更新`
                : '外观与行为设置'
            }
          >
            🎨 外观
            {updateAvailable?.hasUpdate && <span className="ctx-update-dot" aria-label="有可用更新" />}
          </button>
          <button
            type="button"
            className="ctx-foot-btn danger"
            onClick={onExit}
            title="退出 HakimiPet"
          >
            退出
          </button>
        </div>
      </div>
    </div>
  );
};
