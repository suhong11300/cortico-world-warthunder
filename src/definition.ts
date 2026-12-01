import { describeTools, type WorldDefinition } from 'cortico/world.ts';
import { WT_DEFAULTS, type WtConfigSection } from './config.ts';
import { WT_TOOL_DECLS, WtWorld } from './world.ts';

export const WT: WorldDefinition<WtConfigSection> = {
  id: 'wt',
  label: 'war thunder安东星助手',
  defaults: () => ({ ...WT_DEFAULTS }),
  // `ctx.cfg` 是 `worlds.wt` 的活引用:热改的键现读即生效。
  create: (ctx) =>
    new WtWorld({
      cfg: ctx.cfg,
      timezone: ctx.timezone,
      dataDir: ctx.dataDir,
      persist: (patch) => ctx.persist(patch as never),
    }),
  describe: {
    tools: describeTools(WT_TOOL_DECLS, {
      wt_status: {
        zh: '自检遥测、战局、归因漏斗、知识库和今日花费；归因诊断只给分类计数。',
        en: 'Self-check: telemetry, battle state, attribution diagnostics, local knowledge and spend.',
      },
      wt_search: {
        zh: '在本地知识库里检索战争雷霆的概念、载具与玩法。',
        en: 'Search the local knowledge base for concepts, vehicles and gameplay.',
      },
      wt_vehicle: {
        zh: '按名称或别名取一台载具的完整词条。',
        en: 'Fetch one vehicle entry by name or alias.',
      },
      wt_kb_status: {
        zh: '看知识库版本、条数分布与更新来源。',
        en: 'Show knowledge base version, counts and update source.',
      },
      wt_kb_update: {
        zh: '从配置的地址拉一次知识库更新。',
        en: 'Pull one knowledge base update from the configured URL.',
      },
      wt_kb_fetch: {
        zh: '把一个网址抓成可读素材：按小标题分节、去掉导航，sitemap 展开前几页；结果交给 wt_kb_ingest 写入。',
        en: 'Fetch a page as readable material: split by headings, strip navigation, expand a sitemap; hand the result to wt_kb_ingest.',
      },
      wt_kb_ingest: {
        zh: '把整理好的词条写入本地知识库；同类型同名覆盖，不产生重复。',
        en: 'Write prepared entries into the local knowledge base; the same kind and name overwrite instead of duplicating.',
      },
      wt_battle_state: {
        zh: '按项查询模式、可见阵线、陆战控点或票数估计；战绩不是官方记分板。',
        en: 'Query mode, visible deployment, ground control or on-demand ticket estimates. Attributed kills are not the official scoreboard.',
      },
      wt_map_calib: {
        zh: '地图坐标标定：原始归一化值、地图范围、格网参数与三种格号并列，用来与小地图对照。',
        en: 'Map coordinate calibration: raw normalized values, map bounds, grid params and three grid-label variants for checking against the minimap.',
      },
      wt_battle_log: {
        zh: '列出最近几把打完的战局复盘：编号、载具、杀、死与时长。',
        en: 'List recent finished battles with index, vehicle, kills, deaths and duration.',
      },
      wt_commentary: {
        zh: '按需讲可见阵线、顺逆风或个人高光；不复用旧数据。',
        en: 'Render current observed facts deterministically; never replay stale readings as current.',
      },
      wt_vision_probe: {
        zh: '按需截图识别剩余票数与画面线索；不当作官方记分板。',
        en: 'Fallback vision probe: screenshot, system OCR, extract battle hints.',
      },
      wt_chat: {
        zh: '读对局聊天并翻译成指定语言;先给原文再给译文。',
        en: 'Read in-battle chat and translate it; original first, then the translation.',
      },
      wt_say: {
        zh: '默认把文本复制到剪贴板；明确配置confirm/auto时可键盘直写。',
        en: 'Copy text to the clipboard by default; optional confirm/auto mode types into game chat.',
      },
      wt_budget: {
        zh: '看今天的文案模型用量与花费,可清零。',
        en: 'Show or reset today usage and spend of the commentary model.',
      },
    }),
    events: [
      { type: 'wt.ready', description: { zh: 'World 挂载完成,附遥测与知识库状态。', en: 'The World was mounted, with telemetry and knowledge base status.' } },
      { type: 'wt.battle_started', description: { zh: '进入战局。附首发载具推断的模式（可能未知）与实际地图范围。', en: 'Battle started, with opening-vehicle theater evidence when available and actual map extent.' } },
      { type: 'wt.kill', description: { zh: 'feed中观测归属于昵称的击毁,非官方记分板。', en: 'An observed feed kill attributed to the configured nickname, not an official scoreboard update.' } },
      { type: 'wt.death', description: { zh: '战果日志确认的本人阵亡。仪表推断只另列，不触发这一事件。', en: 'A personal death confirmed by the battle feed. Indicator-only inferences do not fire this event.' } },
      { type: 'wt.behind', description: { zh: '确认阵亡比观测击毁至少多两次，不代表全局胜负。', en: 'Confirmed losses exceed attributed kills by at least two; no match-result claim.' } },
      { type: 'wt.commentary', description: { zh: '详解档的阵线、控点或顺逆风，以及标为外部的全场战报；手动查询不受播报档位限制。', en: 'Deterministic observations, map changes, or explicitly external raw HUD text.' } },
      { type: 'wt.result', description: { zh: '离开观测战局,带观测累计与时长;官方胜负未知。', en: 'Left the observed battle, with local tally and duration; official result unknown.' } },
    ],
  },
};
