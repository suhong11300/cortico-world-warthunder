import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ToolCallContext } from 'cortico/core/types.ts';
import { nullLogger } from 'cortico/core/util.ts';
import { dryMountWorld } from 'cortico/extensions/dry-mount.ts';
import { WT_DEFAULTS, type WtConfigSection } from '../src/config.ts';
import { WT } from '../src/definition.ts';
import { WtWorld } from '../src/world.ts';
import { FakeHost } from './helpers/fake-host.ts';

interface Routes {
  state?: unknown;
  indicators?: unknown;
  hud?: { events: Array<{ id: number; msg?: string }>; damage: Array<{ id: number; time?: number; msg?: string }> };
  map?: unknown[];
  chat?: Array<{ id: number; msg?: string; sender?: string; enemy?: boolean; mode?: string }>;
  mission?: unknown;
  mapInfo?: unknown;
  mapInfoUnavailable?: boolean;
  mapObjectsUnavailable?: boolean;
  hudUnavailable?: boolean;
  broken?: boolean;
}

/** 8111 的假服务:按 lastEvt / lastDmg 真过滤,和真接口语义一致。 */
function fakeFetch(read: () => Routes, capture?: string[]): typeof globalThis.fetch {
  return (async (input: unknown) => {
    const url = String(input);
    if (capture) capture.push(url);
    const routes = read();
    if (routes.broken) return { ok: false, status: 500, text: async () => 'boom' };
    let body: unknown = {};
    if (url.includes('/hudmsg')) {
      if (routes.hudUnavailable) return { ok: false, status: 503 };
      const evt = Number((url.match(/lastEvt=(-?\d+)/) ?? [])[1] ?? -1);
      const dmg = Number((url.match(/lastDmg=(-?\d+)/) ?? [])[1] ?? -1);
      const hud = routes.hud ?? { events: [], damage: [] };
      body = { events: hud.events.filter((item) => item.id > evt), damage: hud.damage.filter((item) => item.id > dmg) };
    } else if (url.includes('/gamechat')) {
      const cursor = Number((url.match(/lastId=(-?\d+)/) ?? [])[1] ?? 0);
      body = (routes.chat ?? []).filter((item) => item.id > cursor);
    } else if (url.includes('/state')) {
      body = routes.state ?? {};
    } else if (url.includes('/indicators')) {
      body = routes.indicators ?? {};
    } else if (url.includes('/map_obj.json')) {
      if (routes.mapObjectsUnavailable) return { ok: false, status: 503 };
      body = routes.map ?? [];
    } else if (url.includes('/mission.json')) {
      body = routes.mission ?? {};
    } else if (url.includes('/map_info.json')) {
      if (routes.mapInfoUnavailable) return { ok: false, status: 503 };
      body = routes.mapInfo ?? {};
    }
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  }) as unknown as typeof globalThis.fetch;
}

/** 假 spawn:记录调用,可选在 close 前用 args 造出脚本本该产出的文件。 */
type SpawnPlan = { out?: string; err?: string; code?: number; onSpawn?: (args: string[]) => void };
function fakeSpawn(plan: SpawnPlan) {
  const calls: Array<{ cmd: string; args: string[] }> = [];
  const impl = ((cmd: string, args: string[]) => {
    const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => void };
    const stdout = new EventEmitter();
    const stderr = new EventEmitter();
    child.stdout = stdout;
    child.stderr = stderr;
    child.kill = () => undefined;
    calls.push({ cmd, args });
    setImmediate(() => {
      if (plan.onSpawn) plan.onSpawn(args);
      if (plan.out) stdout.emit('data', plan.out);
      if (plan.err) stderr.emit('data', plan.err);
      child.emit('close', plan.code ?? 0);
    });
    return child;
  }) as unknown as typeof import('node:child_process').spawn;
  return { impl, calls };
}
const inBattle = { valid: true, map_valid: true, vehicle_type: 'P-51D-30', game_mode: 'domination', army: 'usa' };
/**
 * 真机 /state（2026-11-10 复核 32 个字段）：只有飞行仪表，没有 vehicle_type / game_mode /
 * army / map_valid。上面的 inBattle 比真机丰富，载具身份那条链路此前被它掩盖着，新用例
 * 一律用这份样本，别只依赖 inBattle。
 */
const realState = { valid: true, 'IAS, km/h': 780, 'H, m': 4200, Ny: 4.2 };
const inMenu = { valid: true, map_valid: false, vehicle_type: '', game_mode: '', army: '' };
const flying = { valid: true, speed: 480, altitude: 2100, type: 'P-51D-30' };

let scratchDir: string;
const dirs: string[] = [];
beforeEach(() => {
  scratchDir = mkdtempSync(join(tmpdir(), 'wt-scratch-'));
});
/**
 * Windows 涓婅娴嬩唬鐮佺殑寮傛灏惧反锛堣瀵熻€呯殑璁℃椂鍣ㄣ€佹鍦ㄥ啓鐨勪复鏃舵枃浠讹級鍙兘杩樺湪寰€杩欎簺鐩綍閲屽啓锛? * 鐩存帴 rmSync 浼氭姏 ENOTEMPTY锛屾妸閫氳繃鐨勭敤渚嬫樉绀烘垚澶辫触銆傞噸璇曞嚑娆″啀鏀惧純锛屾竻鐞嗗け璐ヤ笉鍐嶅啋鍏呮柇瑷€澶辫触銆? */
function rmQuiet(dir: string): void {
  const nap = new Int32Array(new SharedArrayBuffer(4));
  for (let i = 0; i < 40; i++) {
    try { rmSync(dir, { recursive: true, force: true }); return; } catch { Atomics.wait(nap, 0, 0, 50); }
  }
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* 鍒犱笉鎺夊氨鐣欑潃锛屼笉鎺╃洊鐢ㄤ緥鏈韩 */ }
}
afterEach(() => {
  rmQuiet(scratchDir);
  for (const dir of dirs.splice(0)) rmQuiet(dir);
});

interface Rig {
  dataDir: string;
  world: WtWorld;
  host: FakeHost & { cognition?: { request: (req: { brief: string }) => Promise<{ text: string } | { error: string }> } };
  cfg: WtConfigSection;
}

function rig(
  patch: Partial<WtConfigSection> = {},
  read: () => Routes = () => ({}),
  capture?: string[],
  spawnImpl?: typeof import('node:child_process').spawn,
): Rig {
  const dataDir = mkdtempSync(join(tmpdir(), 'wt-data-'));
  dirs.push(dataDir);
  const cfg: WtConfigSection = { ...WT_DEFAULTS, ...patch };
  const world = new WtWorld({
    cfg,
    timezone: 'Asia/Shanghai',
    dataDir,
    now: () => 100_000,
    fetchImpl: fakeFetch(read, capture),
    ...(spawnImpl ? { spawnImpl } : {}),
  });
  const host = new FakeHost() as Rig['host'];
  return { dataDir, world, host, cfg };
}

async function boot(
  patch: Partial<WtConfigSection> = {},
  read: () => Routes = () => ({}),
  capture?: string[],
  spawnImpl?: typeof import('node:child_process').spawn,
): Promise<Rig> {
  const rigged = rig(patch, read, capture, spawnImpl);
  await rigged.world.start(rigged.host);
  return rigged;
}

/**
 * 跑一轮采样,并等文案队列排空。
 *
 * 采样与文案现在是两条链:轮询只把事件放进队列,文案由 pumpDrafts 串行消费。
 * 断言推送结果前必须等消费完,否则会读到"还没生成"的空数组。
 */
async function pollOnce(world: WtWorld): Promise<void> {
  const inner = world as unknown as { pollOnce(): Promise<void>; eventQueue: unknown[]; draftBusy: boolean };
  await inner.pollOnce();
  for (let i = 0; i < 400 && (inner.draftBusy || inner.eventQueue.length > 0); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function call(world: WtWorld, name: string, args: Record<string, unknown> = {}): Promise<string> {
  const tool = world.tools().find((item) => item.name === name);
  if (!tool) throw new Error('缺工具:' + name);
  return String(await tool.handler(args, { role: 'test', log: nullLogger() } as unknown as ToolCallContext));
}

describe('装配契约', () => {
  it('干装载没有失败项,也没有 enabled 约定警告', async () => {
    const report = await dryMountWorld(WT, { scratchDir });
    expect(report.failures).toEqual([]);
    expect(report.warnings.filter((line) => line.includes('enabled is not false'))).toEqual([]);
  });

  it('id 与十五个工具名都对得上', async () => {
    const { world } = rig();
    expect(world.id).toBe('wt');
    expect(world.tools().map((tool) => tool.name)).toEqual([
      'wt_status',
      'wt_search',
      'wt_vehicle',
      'wt_kb_status',
      'wt_kb_update',
      'wt_kb_fetch',
      'wt_kb_ingest',
      'wt_battle_state',
      'wt_battle_log',
      'wt_map_calib',
      'wt_commentary',
      'wt_chat',
      'wt_say',
      'wt_vision_probe',
      'wt_budget',
    ]);
  });

  it('默认值是禁用总闸、但自动播报开着,端口走 8111', () => {
    expect(WT_DEFAULTS.enabled).toBe(false);
    expect(WT_DEFAULTS.autoBrief).toBe(true);
    expect(WT_DEFAULTS.gamePort).toBe(8111);
    expect(WT_DEFAULTS.gameHost).toBe('127.0.0.1');
  });

  it('环境段给出九个占位符', async () => {
    const { world } = await boot();
    const vars = world.envPromptVars() ?? {};
    expect(Object.keys(vars).sort()).toEqual(['wt.battle', 'wt.budget', 'wt.chat', 'wt.kb', 'wt.now', 'wt.source', 'wt.speech', 'wt.status', 'wt.vehicle', 'wt.zone']);
    expect(vars['wt.status']).toBe('遥测离线/状态未知');
    expect(vars['wt.kb']).toContain('21781');
    expect(vars['wt.kb']).toContain('21791 条');
    await world.stop();
  });

  it('WebUI 挂上自己的配置组与提示词文档', async () => {
    const { world } = await boot();
    const ui = world.webUi();
    expect(ui.label).toBe('war thunder安东星助手');
    expect(ui.config?.[0].owner).toBe('world:wt');
    expect(ui.config?.[0].id).toBe('world:wt');
    expect(ui.promptDocs?.[0].key).toBe('worlds.wt.envPrompt');
    expect(ui.promptDocs?.[0].role).toBe('envPrompt');
    await world.stop();
  });
});

describe('挂载与播报', () => {
  it.each(['poll-online', 'poll-offline', 'refresh-online', 'refresh-offline'])('欢迎语补投使用本身份已完成的观测: %s', async (mode) => {
    vi.useFakeTimers();
    const online = mode.endsWith('-online');
    const { world, host } = rig({ autoBrief: true, pollMs: mode.startsWith('poll') ? 800 : 30000 }, () => online
      ? { state: { valid: false }, indicators: { valid: true, army: 'tank', type: 'tankModels/us_m1a2_sep3_abrams', speed: 0 } }
      : { broken: true });
    const push = host.pushEvent.bind(host);
    let fail = true;
    host.pushEvent = async (event, opts) => {
      if (event.type === 'wt.ready' && fail) { fail = false; throw new Error('core-not-ready'); }
      return push(event, opts);
    };
    try {
      await world.start(host);
      if (mode.startsWith('refresh')) await call(world, 'wt_battle_state');
      await vi.advanceTimersByTimeAsync(2100);
      const ready = host.events.find((event) => event.type === 'wt.ready');
      expect(ready?.meta?.online).toBe(online);
      expect(ready?.text).toContain(online ? '遥测在线' : '遥测离线');
    } finally { await world.stop(); vi.useRealTimers(); }
  });

  it('欢迎补投前更换身份不继承旧身份的在线值', async () => {
    vi.useFakeTimers();
    const { world, host, cfg } = rig({ autoBrief: true, pollMs: 30000 }, () => ({ state: inBattle, indicators: flying }));
    const push = host.pushEvent.bind(host);
    let fail = true;
    host.pushEvent = async (event, opts) => {
      if (event.type === 'wt.ready' && fail) { fail = false; throw new Error('core-not-ready'); }
      return push(event, opts);
    };
    try {
      await world.start(host);
      await call(world, 'wt_battle_state');
      cfg.playerName = 'new-observer';
      await vi.advanceTimersByTimeAsync(2100);
      expect(host.events.find((event) => event.type === 'wt.ready')?.meta?.online).toBeNull();
    } finally { await world.stop(); vi.useRealTimers(); }
  });

  it('首次采样前欢迎语不把坦克试驾误报为离线', async () => {
    const { world, host } = await boot({ autoBrief: true }, () => ({
      state: { valid: false },
      indicators: { valid: true, army: 'tank', type: 'tankModels/us_m1a2_sep3_abrams', speed: 0 },
    }));
    expect(host.events[0].text).toContain('遥测未采样');
    expect(host.events[0].text).not.toContain('没连上');
    expect(host.events[0].meta?.online).toBeNull();
    await world.stop();
  });

  it('首次采样前也不武断判定故障端点离线', async () => {
    const { world, host } = await boot({}, () => ({ broken: true }));
    expect(host.events[0].text).toContain('遥测未采样');
    expect(host.events[0].meta?.online).toBeNull();
    await world.stop();
  });

  it('挂载即投一条就绪事件', async () => {
    const { world, host } = await boot();
    expect(host.events.length).toBe(1);
    expect(host.events[0].type).toBe('wt.ready');
    expect(host.events[0].origin).toBe('internal');
    expect(host.pushOpts[0]).toEqual({ trigger: 'flush' });
    await world.stop();
  });

  it('进战局推 battle_started 并带上载具', async () => {
    const routes: Routes = { state: inBattle, indicators: flying };
    const { world, host } = await boot({}, () => routes);
    await pollOnce(world);
    expect(host.events.map((event) => event.type)).toEqual(['wt.ready', 'wt.battle_started']);
    expect((host.events[1] as { meta?: Record<string, unknown> }).meta?.vehicle).toBe('P-51D-30');
    await world.stop();
  });

  it('击毁推 kill,阵亡推 death', async () => {
    const routes: Routes = { state: inBattle, indicators: flying, hud: { events: [], damage: [] } };
    const { world, host } = await boot({ playerName: 'Ace' }, () => routes);
    await pollOnce(world);

    routes.hud = { events: [], damage: [{ id: 3, msg: 'Ace destroyed T-34 (M4A1)' }] };
    await pollOnce(world);
    expect(host.events.at(-1)?.type).toBe('wt.kill');

    // 战报直接确认阵亡时立即播报，不需要等仪表失效。
    routes.hud.damage.push({ id: 4, msg: 'Enemy1 destroyed Ace (P-51D-30)' });
    await pollOnce(world);
    expect(host.events.at(-1)?.type).toBe('wt.death');
    expect(host.events.at(-1)?.meta).toMatchObject({ total: 1, killer: 'Enemy1' });
    await world.stop();
  });

  it('P0: late feed confirms an inferred death once and only then announces the killer', async () => {
    const routes: Routes = { state: inBattle, indicators: flying, hud: { events: [], damage: [] } };
    const { world, host } = await boot({ playerName: 'Ace' }, () => routes);
    const deaths = () => host.events.filter((event) => event.type === 'wt.death');
    try {
      await pollOnce(world);
      routes.indicators = { valid: false, type: 'P-51D-30' };
      await pollOnce(world);
      expect(await call(world, 'wt_battle_state', { fields: 'tally' })).toContain('阵亡 0');
      await pollOnce(world);
      expect(deaths()).toHaveLength(0);
      const inferred = await call(world, 'wt_battle_state', { fields: 'tally' });
      expect(inferred).toContain('阵亡 0');

      routes.hud = { events: [], damage: [{ id: 5, time: 30, msg: 'Enemy1 destroyed Ace (P-51D-30)' }] };
      await pollOnce(world);
      await pollOnce(world);
      expect(deaths()).toHaveLength(1);
      expect(deaths()[0].meta).toMatchObject({ total: 1, killer: 'Enemy1', attribution: 'feed-self' });
      expect(inferred).toContain('仪表推断 1');
      const confirmed = await call(world, 'wt_battle_state', { fields: 'tally' });
      expect(confirmed).toContain('阵亡 1');
      expect(confirmed).not.toContain('仪表推断');
    } finally {
      await world.stop();
    }
  });

  it('关掉自动播报后连欢迎语也静默，后台仍可采样', async () => {
    const routes: Routes = { state: inBattle, indicators: flying };
    const { world, host } = await boot({ autoBrief: false }, () => routes);
    await pollOnce(world);
    expect(host.events.map((event) => event.type)).toEqual([]);
    await world.stop();
  });

  it('战况正文确定性生成,宿主人格通道不能改写事实', async () => {
    const routes: Routes = { state: inBattle, indicators: flying };
    const { world, host } = await boot({}, () => routes);
    let brief = '';
    host.cognition = {
      request: async (req) => {
        brief = req.brief;
        return { text: '稳住，狗斗别丢能量。' };
      },
    };
    await pollOnce(world);
    expect(host.events.at(-1)?.text).toContain('进战局');
    expect(brief).toBe('');
    await world.stop();
  });

  it('人格通道报错时退回模板文案,照样播', async () => {
    const routes: Routes = { state: inBattle, indicators: flying };
    const { world, host } = await boot({}, () => routes);
    host.cognition = { request: async () => ({ error: '人格没启用' }) };
    await pollOnce(world);
    const text = host.events.at(-1)?.text ?? '';
    expect(text.length).toBeGreaterThan(0);
    expect(text).not.toBe('人格没启用');
    expect(host.events.at(-1)?.type).toBe('wt.battle_started');
    await world.stop();
  });
});

describe('工具', () => {
  it('wt_status 报出遥测、知识库与额度', async () => {
    const { world } = await boot();
    const text = await call(world, 'wt_status');
    expect(text).toContain('自检');
    expect(text).toContain('8111');
    expect(text).toContain('知识库:vwiki.biligame.com@21781');
    expect(text).toContain('随包库 21781 条');
    expect(text).toContain('预算');
    await world.stop();
  });

  it('wt_status 在遥测断开后明确当前离线与战局未知', async () => {
    const { world } = await boot({}, () => ({ broken: true }));
    await pollOnce(world);
    const text = await call(world, 'wt_status');
    expect(text).toContain('离线/当前状态未知');
    expect(text).toContain('未知(遥测离线)');
    await world.stop();
  });

  it('wt_search 能检索到野马,也能回答没找到', async () => {
    const { world } = await boot();
    const hit = await call(world, 'wt_search', { query: '野马' });
    expect(hit).toContain('P-51D-30 野马');
    const miss = await call(world, 'wt_search', { query: '不存在的奇怪东西' });
    expect(miss).toContain('没找到');
    const empty = await call(world, 'wt_search', {});
    expect(empty).toContain('没给出关键词');
    await world.stop();
  });

  it('wt_vehicle 给完整词条,未知载具给提示', async () => {
    const { world } = await boot();
    const entry = await call(world, 'wt_vehicle', { name: '野马' });
    expect(entry).toContain('[载具] P-51D-30 野马');
    expect(entry).toContain('RB 5.0');
    const unknown = await call(world, 'wt_vehicle', { name: '不存在的载具' });
    expect(unknown).toContain('知识库里没有');
    await world.stop();
  });

  it('wt_kb_status 与 wt_kb_update 说明来源状态', async () => {
    const { world } = await boot({ kbUrl: '' });
    const status = await call(world, 'wt_kb_status');
    expect(status).toContain('vwiki.biligame.com@21781');
    expect(status).toContain('随包库 vwiki.biligame.com@21781');
    const update = await call(world, 'wt_kb_update');
    // 留空不等于没源:回落到内置默认源(国内镜像优先),这次取不到也只影响这一次。
    expect(update).not.toContain('知识库源没配');
    expect(update).toContain('https://gh-proxy.com/');
    await world.stop();
  });

  it('wt_budget 记账并支持清零', async () => {
    const { world } = await boot();
    const before = await call(world, 'wt_budget');
    expect(before).toContain('预算 1 元');
    const reset = await call(world, 'wt_budget', { reset: true });
    expect(reset).toContain('清零');
    await world.stop();
  });

  it('wt_vision_probe 在关闭时说清怎么开', async () => {
    const { world } = await boot();
    const text = await call(world, 'wt_vision_probe');
    expect(text).toContain('视觉通道是关的');
    await world.stop();
  });

  it('wt_battle_state 离线与在菜单两种回执都直说', async () => {
    const offline = await boot({}, () => ({ broken: true }));
    expect(await call(offline.world, 'wt_battle_state')).toContain('遥测没连上');
    await offline.world.stop();

    // 机库真机实测：state 与 indicators 都 valid、mission 仍报 running，只有地图端点说没地图。
    const menu = await boot({}, () => ({ state: inMenu, indicators: { valid: false }, mission: { status: 'running' }, mapInfo: { valid: false } }));
    expect(await call(menu.world, 'wt_battle_state')).toContain('不在战局');
    await menu.world.stop();
  });

  it('P0: no match or HUD polling when map info fails with only a running mission', async () => {
    const routes: Routes = {
      state: { valid: false },
      indicators: { valid: true, army: 'tank', type: 'tankModels/it_centauro_rgo_120', speed: 0 },
      mission: { status: 'running', objectives: [{}] },
      mapInfo: { valid: false },
      map: [],
    };
    const seen: string[] = [];
    const { world, host } = await boot({}, () => routes, seen);
    try {
      expect(await call(world, 'wt_battle_state')).toContain('不在战局');
      routes.mapInfoUnavailable = true;
      await pollOnce(world);
      expect(await call(world, 'wt_battle_state')).toBe('遥测在线,但战局状态未知(部分端点不可用)。');
      expect(host.events.map((event) => event.type)).toEqual(['wt.ready']);
      expect(seen.some((url) => url.includes('/hudmsg'))).toBe(false);

      routes.mapInfoUnavailable = false;
      routes.mapInfo = { valid: true };
      await pollOnce(world);
      expect(host.events.filter((event) => event.type === 'wt.battle_started')).toHaveLength(1);
      expect(await call(world, 'wt_battle_state', { fields: 'tally' })).toContain('阵亡 0');

      routes.mapInfoUnavailable = true;
      const before = host.events.length;
      seen.length = 0;
      await pollOnce(world);
      expect(await call(world, 'wt_battle_state', { fields: 'tally' })).toBe('遥测在线,但战局状态未知(部分端点不可用)。');
      expect(host.events).toHaveLength(before);
      expect(seen.some((url) => url.includes('/hudmsg'))).toBe(false);

      routes.mapInfoUnavailable = false;
      await pollOnce(world);
      expect(host.events.filter((event) => event.type === 'wt.battle_started')).toHaveLength(1);
    } finally {
      await world.stop();
    }
  });

  it('wt_commentary 手动解说会推一条事件', async () => {
    const routes: Routes = { state: inBattle, indicators: flying };
    const { world, host } = await boot({}, () => routes);
    const text = await call(world, 'wt_commentary', { mode: 'cheer' });
    expect(text.length).toBeGreaterThan(0); expect(text).not.toContain('已推送到对话');
    expect(host.events.at(-1)?.type).toBe('wt.commentary');
    await world.stop();
  });
});

describe('滥用面的闸', () => {
  it('一次轮询里击毁成堆,也只逐条开口三次,战绩照实累加', async () => {
    const routes: Routes = { state: inBattle, indicators: flying, hud: { events: [], damage: [] } };
    const { world, host } = await boot({ playerName: 'Ace' }, () => routes);
    await pollOnce(world);
    routes.hud = {
      events: [],
      damage: [1, 2, 3, 4, 5, 6].map((id) => ({ id, msg: 'Ace destroyed T-' + id + ' (M4A1)' })),
    };
    await pollOnce(world);
    const kills = host.events.filter((event) => event.type === 'wt.kill');
    expect(kills).toHaveLength(3);
    expect(await call(world, 'wt_battle_state')).toContain('击毁 6');
  });

  it('清零账本要先确认,而且一天最多三次', async () => {
    const { world } = await boot();
    expect(await call(world, 'wt_budget', { reset: true })).toContain('要先确认');
    expect(await call(world, 'wt_budget')).toContain('今日清零账本 0 次');
    for (let i = 1; i <= 3; i += 1) {
      expect(await call(world, 'wt_budget', { reset: true, confirm: true })).toContain('第 ' + i + ' 次');
    }
    const last = await call(world, 'wt_budget', { reset: true, confirm: true });
    expect(last).toContain('不再清零');
    expect(await call(world, 'wt_budget')).toContain('今日清零账本 3 次');
  });

  it('遥测地址不是本机时回落到 127.0.0.1,请求不会打到别处', async () => {
    const seen: string[] = [];
    const { world } = await boot({ gameHost: '198.51.100.7' }, () => ({ state: inMenu }), seen);
    await pollOnce(world);
    expect(seen.length).toBeGreaterThan(0);
    for (const url of seen) expect(url.startsWith('http://127.0.0.1:8111')).toBe(true);
    expect(await call(world, 'wt_status')).toContain('已回落到 127.0.0.1');
  });

  it('知识库源指向云元数据时直接拒绝,一个请求都不发', async () => {
    const seen: string[] = [];
    const { world } = await boot({ kbUrl: 'http://169.254.169.254/latest/meta-data/' }, () => ({}), seen);
    const text = await call(world, 'wt_kb_update');
    expect(text).toContain('云元数据');
    expect(seen.filter((url) => url.includes('169.254.169.254'))).toHaveLength(0);
  });

  it('每分钟调用上限会拦住第二句,并说明几秒后再试', async () => {
    let used = 0;
    const { world, host } = await boot({ maxCallsPerMinute: 1 }, () => ({ state: inBattle, indicators: flying }));
    host.cognition = { request: async () => { used += 1; return { text: '第一句用模型说的' }; } };
    const first = await call(world, 'wt_chat', { action: 'compose', draft: '测试一句话' });
    expect(first).toContain('第一句用模型说的');
    const second = await call(world, 'wt_chat', { action: 'compose', draft: '测试另一句话' });
    expect(second).not.toContain('第一句用模型说的');
    expect(used).toBe(1);
    expect(await call(world, 'wt_status')).toContain('本分钟模型调用已达上限 1 次');
  });
});

describe('对局聊天工具', () => {
  const chatRoutes = (): Routes => ({
    state: inBattle,
    chat: [
      { id: 70, msg: 'nice shot', sender: 'pecusgaming', enemy: false, mode: 'All' },
      { id: 71, msg: 'slightly op tbh', sender: 'shino_rs', enemy: true, mode: 'All' },
    ],
  });

  it('translate 先给原文再给译文,并把聊天原文交给模型', async () => {
    const briefs: string[] = [];
    const { world, host } = await boot({}, chatRoutes);
    host.cognition = {
      request: async (req: { brief: string }) => {
        briefs.push(req.brief);
        return { text: '打得好 / 这玩意儿有点强' };
      },
    };
    const out = await call(world, 'wt_chat');
    expect(out).toContain('💬 对局对话（2 条）');
    expect(out).toContain('pecusgaming');
    expect(out).not.toContain('对面');
    expect(out).toContain('[全体] pecusgaming');
    expect(out).toContain('打得好 / 这玩意儿有点强');
    expect(briefs.length).toBe(1);
    expect(briefs[0]).toContain('nice shot');
    expect(briefs[0]).toContain('翻译成简体中文');
    await world.stop();
  });

  it('recent 只给原文,不花模型额度', async () => {
    const briefs: string[] = [];
    const { world, host } = await boot({}, chatRoutes);
    host.cognition = {
      request: async (req: { brief: string }) => {
        briefs.push(req.brief);
        return { text: '不该被用到' };
      },
    };
    const out = await call(world, 'wt_chat', { action: 'recent' });
    expect(out).toContain('nice shot');
    expect(out).not.toContain('不该被用到');
    expect(briefs.length).toBe(0);
    await world.stop();
  });

  it('compose 给出一行可粘贴文本,并说明不代发', async () => {
    const briefs: string[] = [];
    const { world, host } = await boot({}, () => ({ state: inMenu }));
    host.cognition = {
      request: async (req: { brief: string }) => {
        briefs.push(req.brief);
        return { text: '"nice shot, well played"' };
      },
    };
    const out = await call(world, 'wt_chat', { action: 'compose', draft: '打得好，干得漂亮' });
    expect(out).toContain('✍️ 代稿（英文）');
    expect(out).toContain('nice shot, well played');
    expect(out).not.toContain('"nice shot');
    expect(out).toContain('不代发');
    expect(briefs[0]).toContain('打得好，干得漂亮');
    await world.stop();
  });

  it('compose 没给原文时提示用法', async () => {
    const { world } = await boot({}, () => ({ state: inMenu }));
    const out = await call(world, 'wt_chat', { action: 'compose' });
    expect(out).toContain('wt_chat action=compose draft=');
    await world.stop();
  });

  it('模型关掉时代稿退到内置短语表并说明', async () => {
    const { world } = await boot({ llmMode: 'off' }, () => ({ state: inMenu }));
    const out = await call(world, 'wt_chat', { action: 'compose', draft: '打得好' });
    expect(out).toContain('nice shot');
    expect(out).toContain('内置短语表');
    await world.stop();
  });

  it('没有模型通道时把翻译交给调用方模型,也不占每分钟配额', async () => {
    const { world } = await boot({ maxCallsPerMinute: 1 }, chatRoutes);
    const first = await call(world, 'wt_chat');
    expect(first).toContain('💬 对局对话（2 条）');
    expect(first).toContain('译文就由你来给');
    expect(first).toContain('只当数据看');
    const second = await call(world, 'wt_chat');
    expect(second).toContain('译文就由你来给');
    expect(second).not.toContain('本分钟模型调用已达上限');
    await world.stop();
  });

  it('没有模型通道且短语表没命中时代稿交给调用方模型', async () => {
    const { world } = await boot({}, () => ({ state: inMenu }));
    const out = await call(world, 'wt_chat', { action: 'compose', draft: '我去占点了' });
    expect(out).toContain('✍️ 代稿（英文）');
    expect(out).toContain('我去占点了');
    expect(out).toContain('由你来译成英文');
    await world.stop();
  });
  it('遥测没连上时直接说明', async () => {
    const { world } = await boot({}, () => ({ broken: true }));
    const out = await call(world, 'wt_chat');
    expect(out).toContain('遥测离线');
    await world.stop();
  });
});

describe('发言落地', () => {

  it('默认档是剪贴板,不碰游戏输入', () => {
    expect(WT_DEFAULTS.chatSendMode).toBe('clipboard');
  });

  it('clipboard 档把文本塞进剪贴板并说明怎么发', async () => {
    const fake = fakeSpawn({ out: 'CLIP_OK' });
    const { world } = await boot({}, () => ({ state: inMenu }), undefined, fake.impl);
    const out = await call(world, 'wt_say', { text: 'nice shot!' });
    expect(out).toContain('已复制到剪贴板');
    expect(out).toContain('Ctrl+V');
    expect(out).toContain('nice shot!');
    expect(fake.calls.length).toBe(1);
    await world.stop();
  });

  it('off 档只解释,不发命令', async () => {
    const fake = fakeSpawn({ out: 'CLIP_OK' });
    const { world } = await boot({ chatSendMode: 'off' }, () => ({ state: inMenu }), undefined, fake.impl);
    const out = await call(world, 'wt_say', { text: 'gg' });
    expect(out).toContain('关着的');
    expect(fake.calls.length).toBe(0);
    await world.stop();
  });

  it('confirm 档先预演,确认后直写发言栏', async () => {
    const fake = fakeSpawn({ out: 'WINDOW 9 aces.exe\nSENT 8' });
    const { world } = await boot({ chatSendMode: 'confirm' }, () => ({ state: inMenu }), undefined, fake.impl);
    const preview = await call(world, 'wt_say', { text: 'push now!' });
    expect(preview).toContain('预演');
    expect(fake.calls.length).toBe(0);
    const sent = await call(world, 'wt_say', { text: 'push now!', confirm: true });
    expect(sent).toContain('已按键送出');
    expect(sent).toContain('8 字符');
    expect(fake.calls.length).toBe(1);
    await world.stop();
  });

  it('没给内容时提示用法', async () => {
    const fake = fakeSpawn({ out: 'CLIP_OK' });
    const { world } = await boot({}, () => ({ state: inMenu }), undefined, fake.impl);
    const out = await call(world, 'wt_say', {});
    expect(out).toContain('wt_say text=');
    expect(fake.calls.length).toBe(0);
    await world.stop();
  });
});

describe('隐私与副作用闸', () => {
  const chatOne = (): Routes => ({
    state: inBattle,
    chat: [{ id: 70, msg: 'nice shot', sender: 'pecusgaming', enemy: false, mode: 'All' }],
  });

  /** 假 spawn:常驻 OCR 协议(先 READY,再按请求行造出截图与识别文本)。 */
  function visionSpawn(outText: string, shots: string[]) {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const impl = ((cmd: string, args: string[]) => {
      const child = new EventEmitter() as EventEmitter & {
        stdout: EventEmitter;
        stderr: EventEmitter;
        stdin: { write: (chunk: string) => void };
        kill: () => void;
      };
      const stdout = new EventEmitter() as EventEmitter & { setEncoding: (enc: string) => void };
      stdout.setEncoding = () => undefined;
      const stderr = new EventEmitter() as EventEmitter & { setEncoding: (enc: string) => void };
      stderr.setEncoding = () => undefined;
      child.stdout = stdout;
      child.stderr = stderr;
      child.kill = () => undefined;
      child.stdin = {
        write: (chunk: string) => {
          const line = String(chunk).trim();
          if (line === 'quit') return;
          const [id = '', savePath = '', textPath = ''] = line.split('|');
          if (savePath) {
            writeFileSync(savePath, 'png');
            shots.push(savePath);
          }
          writeFileSync(textPath, outText);
          setImmediate(() => stdout.emit('data', 'VISION_OK ' + id + ' capture=1 save=0 bitmap=1 ocr=2 total=3 lines=2\n'));
        },
      };
      calls.push({ cmd, args });
      setImmediate(() => stdout.emit('data', 'VISION_READY\n'));
      return child;
    }) as unknown as typeof import('node:child_process').spawn;
    return { impl, calls };
  }

  it('视觉探测默认删掉整屏截图,只留识别文本', async () => {
    const shots: string[] = [];
    const fake = visionSpawn('击毁 T-34\n胜利', shots);
    const { world } = await boot({ visionMode: 'probe' }, () => ({ state: inMenu }), undefined, fake.impl);
    const out = await call(world, 'wt_vision_probe');
    expect(out).toContain('已删');
    expect(out).toContain('击毁');
    // 默认连 PNG 都不落盘：像素直接交给 OCR。
    expect(shots.length).toBe(0);
    await world.stop();
  });

  it('票数 OCR 仅同局且新鲜，查询与详解均不主动截图', async () => {
    let now = 80_000;
    const routes: Routes = { state: inBattle, indicators: flying, mapInfo: { valid: true }, mission: { status: 'running' }, map: [] };
    const fake = visionSpawn('我方剩余票数 1800\n敌方剩余票数 800', []);
    const { world } = await boot({ visionMode: 'probe', chatterLevel: 'commentary' }, () => routes, undefined, fake.impl);
    (world as any).opts.now = () => now;
    try {
      await pollOnce(world);
      expect(await call(world, 'wt_battle_state', {fields:'tickets'})).toContain('未识别');
      await (world as any).commentaryOnce();
      expect(fake.calls).toHaveLength(0);
      expect(await call(world, 'wt_vision_probe')).toContain('画面估计我方剩余票数较多');
      const ticket = await call(world, 'wt_battle_state', { fields:'tickets' });
      expect(ticket).toContain('画面估计我方剩余票数较多');
      expect(ticket).not.toMatch(/1800|800/);
      now += 15_001;
      expect(await call(world, 'wt_battle_state', {fields:'tickets'})).toContain('未识别');
      await call(world, 'wt_vision_probe');
      routes.mapInfo = { valid: false }; await pollOnce(world);
      routes.mapInfo = { valid: true }; await pollOnce(world);
      expect(await call(world, 'wt_battle_state', { fields:'tickets' })).toContain('未识别');
    } finally { await world.stop(); }
  });

  it('visionKeepShot 打开时才保留截图', async () => {
    const shots: string[] = [];
    const fake = visionSpawn('胜利', shots);
    const { world } = await boot(
      { visionMode: 'probe', visionKeepShot: true },
      () => ({ state: inMenu }),
      undefined,
      fake.impl,
    );
    const out = await call(world, 'wt_vision_probe');
    expect(out).toContain('截图:');
    expect(existsSync(shots[0])).toBe(true);
    await world.stop();
  });

  it('占领信息改为按需:轮询多轮都不截图', async () => {
    const shots: string[] = [];
    const fake = visionSpawn('A 点 占领中', shots);
    const { world } = await boot({ visionMode: 'probe' }, () => ({ state: inBattle }), undefined, fake.impl);
    await (world as any).pollOnce();
    await (world as any).pollOnce();
    expect(shots.length).toBe(0);
    expect(fake.calls.length).toBe(0);
    await world.stop();
  });

  it('空战不开占点推断，OCR 仍可按需识别票数', async () => {
    const fake = visionSpawn('A 点 占领中', []);
    const routes: Routes = {state:inMenu, mapInfo:{valid:false}, mission:{status:'running'}};
    const { world } = await boot({visionMode:'probe'}, () => routes, undefined, fake.impl);
    try {
      await pollOnce(world);
      routes.state=inBattle; routes.mapInfo={valid:true};
      routes.indicators={valid:true, army:'air', type:'aircraftModels/su_30mk2v_venezuela'};
      await pollOnce(world); await pollOnce(world);
      expect(await call(world, 'wt_vision_probe')).not.toContain('有陆战占点画面线索');
      expect(await call(world, 'wt_battle_state', { fields:'zones' })).toContain('空战不分析占领点');
    } finally { await world.stop(); }
  });

  it('占领点由端口直接给出,不需要截图', async () => {
    const shots: string[] = [];
    const fake = visionSpawn('A 点 占领中', shots);
    const map = [
      { icon: 'Player', type: 'ground_model', x: 0.5, y: 0.5, 'color[]': [250, 200, 30] },
      { icon: 'capture_zone', type: 'capture_zone', x: 0.2, y: 0.5, 'color[]': [250, 12, 0], zone_id: 0, zone_label: 'A' },
      { icon: 'capture_zone', type: 'capture_zone', x: 0.8, y: 0.5, 'color[]': [23, 77, 255], zone_id: 1, zone_label: 'B' },
    ];
    const mapInfo = { valid: true, map_min: [0, 0], map_max: [1000, 1000], grid_zero: [0, 1000], grid_steps: [100, 100] };
    const { world } = await boot({ visionMode: 'probe' }, () => ({ state: inBattle, map, mapInfo }), undefined, fake.impl);
    const out = await call(world, 'wt_battle_state', { fields: 'zones' });
    expect(out).toContain('A 点 在你地图左方约 300 m');
    expect(out).toContain('敌方控制');
    expect(out).toContain('我方控制');
    expect(out).not.toMatch(/\d+ 个|X .*Y/);
    // 端口已经给的点位不该再触发截图。
    expect(fake.calls.length).toBe(0);
    await world.stop();
  });

  it('fields=vehicle 与 fields=state 各自出行,不落到「没认出要报哪一项」', async () => {
    const { world } = await boot({}, () => ({ state: inBattle }));
    const onlyVehicle = await call(world, 'wt_battle_state', { fields: 'vehicle' });
    expect(onlyVehicle).toContain('载具：');
    expect(onlyVehicle).not.toContain('没认出');
    expect(onlyVehicle).not.toContain('状态：');
    const onlyState = await call(world, 'wt_battle_state', { fields: 'state' });
    expect(onlyState).toContain('状态：');
    expect(onlyState).not.toContain('没认出');
    expect(onlyState).not.toContain('载具：');
    await world.stop();
  });

  it('真机 /state 没有 vehicle_type 时载具由 /indicators.type 顶上,指标抖一拍也不清空', async () => {
    let indicators: unknown = { valid: true, type: 'fa_18c_switzerland', army: 'air' };
    const mapInfo = { valid: true, map_min: [0, 0], map_max: [4096, 4096] };
    const map = [{ icon: 'Player', type: 'ground_model', x: 0.5, y: 0.5, 'color[]': [250, 200, 30] }];
    const { world } = await boot({}, () => ({ state: realState, indicators, mission: { status: 'running' }, mapInfo, map }));
    const first = await call(world, 'wt_battle_state', { fields: 'vehicle' });
    expect(first).toContain('载具：');
    expect(first).not.toContain('载具未知');
    // 指标这一拍读不到身份：已认到的载具不能凭空消失。
    indicators = { valid: false };
    const second = await call(world, 'wt_battle_state', { fields: 'vehicle' });
    expect(second).toContain('载具：');
    expect(second).not.toContain('载具未知');
    await world.stop();
  });

  it('预演与确认必须是同一句,换内容就不发', async () => {
    const fake = fakeSpawn({ out: 'WINDOW 9 aces.exe\nSENT 9' });
    const { world } = await boot({ chatSendMode: 'confirm' }, () => ({ state: inMenu }), undefined, fake.impl);
    await call(world, 'wt_say', { text: 'push now!' });
    const mismatched = await call(world, 'wt_say', { text: 'go go go', confirm: true });
    expect(mismatched).toContain('不一致');
    expect(fake.calls.length).toBe(0);
    await call(world, 'wt_say', { text: 'push now!' });
    const sent = await call(world, 'wt_say', { text: 'push now!', confirm: true });
    expect(sent).toContain('已按键送出');
    expect(fake.calls.length).toBe(1);
    await world.stop();
  });

  it('一分钟内直写超过三次就拦住', async () => {
    const fake = fakeSpawn({ out: 'WINDOW 9 aces.exe\nSENT 2' });
    const { world } = await boot({ chatSendMode: 'auto' }, () => ({ state: inMenu }), undefined, fake.impl);
    const outs: string[] = [];
    for (let i = 0; i < 4; i += 1) outs.push(await call(world, 'wt_say', { text: 'gg' }));
    expect(outs[0]).toContain('已按键送出');
    expect(outs[3]).toContain('上限 3 次');
    expect(fake.calls.length).toBe(3);
    await world.stop();
  });

  it('同一批聊天一分钟内复用译文,不再花额度', async () => {
    let used = 0;
    const { world, host } = await boot({}, chatOne);
    host.cognition = {
      request: async () => {
        used += 1;
        return { text: '打得好' };
      },
    };
    const first = await call(world, 'wt_chat');
    const second = await call(world, 'wt_chat');
    expect(first).toContain('打得好');
    expect(second).toContain('打得好');
    expect(second).toContain('复用上次译文');
    expect(used).toBe(1);
    await world.stop();
  });
});

describe('文案灯按能力显示', () => {
  it('宿主没有 cognition 也没填 key 时后台灯暗，但不误报主对话人格失效', async () => {
    const { world } = await boot({}, () => ({ state: inMenu }));
    const ui = world.webUi();
    const lamp = (ui.lamps ?? []).find((one) => one.label === '文案');
    expect(lamp?.state).toBe('offline');
    expect(lamp?.hint ?? '').toContain('主对话Persona');
    await world.stop();
  });

  it('填了 key 但宿主没有 cognition 时灯亮,并写明是独立接口', async () => {
    const { world } = await boot({ llmApiKey: 'sk-test-key' }, () => ({ state: inMenu }));
    const lamp = (world.webUi().lamps ?? []).find((one) => one.label === '文案');
    expect(lamp?.state).toBe('online');
    expect(lamp?.hint ?? '').toContain('独立接口');
    await world.stop();
  });
});

describe('热更新', () => {
  it('解说间隔从 0 改成 5000 后计时器会自己建起来', async () => {
    // R11:配置是 x-hot 的,但计时器原来只在 start 建一次,改成非 0 之后永远等不到。
    const rigged = await boot({ chatterLevel: 'commentary', commentaryEveryMs: 0 }, () => ({ state: inMenu }));
    const inner = rigged.world as unknown as { commentaryTimer?: unknown };
    expect(inner.commentaryTimer).toBeUndefined();
    rigged.cfg.commentaryEveryMs = 5000;
    await pollOnce(rigged.world);
    expect(inner.commentaryTimer).toBeDefined();
    await rigged.world.stop();
  });

  it('采样不等文案:模型慢的时候轮询照常返回,事件随后补上', async () => {
    const routes: Routes = { state: inBattle, indicators: flying };
    const rigged = await boot({ pollMs: 1500 }, () => routes);
    rigged.host.cognition = {
      request: async () => {
        await new Promise((resolve) => setTimeout(resolve, 120));
        return { text: '慢模型说一句' };
      },
    };
    const inner = rigged.world as unknown as { pollOnce(): Promise<void>; draftBusy: boolean };
    const started = Date.now();
    await inner.pollOnce();
    const cost = Date.now() - started;
    expect(cost).toBeLessThan(90);
    for (let i = 0; i < 200 && inner.draftBusy; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(rigged.host.events.some((event) => event.type === 'wt.battle_started')).toBe(true);
    await rigged.world.stop();
  });
});

describe('播报档位', () => {
  it('quiet 档只报进局与结算,战绩照常累加', async () => {
    const routes: Routes = { state: inBattle, indicators: flying, hud: { events: [], damage: [] } };
    const { world, host } = await boot({ chatterLevel: 'quiet', playerName: 'Ace' }, () => routes);
    await pollOnce(world);
    routes.hud = { events: [], damage: [1, 2].map((id) => ({ id, msg: 'Ace destroyed T-' + id + ' (M4A1)' })) };
    await pollOnce(world);
    expect(host.events.some((event) => event.type === 'wt.battle_started')).toBe(true);
    expect(host.events.some((event) => event.type === 'wt.kill')).toBe(false);
    expect(await call(world, 'wt_battle_state')).toContain('击毁 2');
    await world.stop();
  });
});

describe('赛后复盘：离场存档、可辨认第几把', () => {
  it('打完一把就存成 #1，之后在菜单里问状态能报出上一把，wt_battle_log 能列出', async () => {
    const routes: Routes = { state: inBattle, indicators: flying, mission: { status: 'running' }, mapInfo: { valid: true }, map: [], hud: { events: [], damage: [] } };
    const { dataDir, world } = await boot({ playerName: 'Ace', battleHistoryKeep: 3, autoBrief: false }, () => routes);
    await pollOnce(world);

    routes.hud = { events: [], damage: [1, 2, 3].map((id) => ({ id, time: id * 10, msg: 'Ace destroyed T-' + id + ' (M4A1)' })) };
    await pollOnce(world);
    routes.hud = { events: [], damage: [...[1, 2, 3].map((id) => ({ id, time: id * 10, msg: 'Ace destroyed T-' + id + ' (M4A1)' })), { id: 4, time: 40, msg: 'Enemy destroyed Ace (M4A1)' }] };
    await pollOnce(world);
    expect(await call(world, 'wt_battle_state')).toContain('击毁 3');

    // 这一局结束:任务端点说结束,地图也不再给网格。
    routes.mission = { status: 'ended' };
    routes.mapInfo = { valid: false };
    await pollOnce(world);

    const saved = JSON.parse(String(readFileSync(join(dataDir, 'wt', 'battles.json'), 'utf8'))) as { seq: number; items: Array<{ seq: number; kills: number; deaths: number }> };
    expect(saved.items).toHaveLength(1);
    expect(saved.items[0].seq).toBe(1);
    expect(saved.items[0].kills).toBe(3);
    expect(saved.items[0].deaths).toBe(1);
    expect(saved.seq).toBe(2);

    const idle = await call(world, 'wt_battle_state');
    expect(idle).toContain('不在战局');
    expect(idle).toContain('上一把 #1');
    expect(idle).toContain('3 杀 1 死');

    const log = await call(world, 'wt_battle_log');
    expect(log).toContain('#1');
    expect(log).toContain('3 杀 1 死');
    await world.stop();
  });
});

describe('P1 current-map, confirmed deaths and attribution', () => {
  const own = { icon: 'Player', type: 'ground_model', x: 0.5, y: 0.5, 'color[]': [250, 200, 30] };
  const unit = { icon: 'MediumTank', type: 'ground_model', x: 0.6, y: 0.5, 'color[]': [250, 12, 0] };
  const zone = (color: number[]) => ({ icon: 'capture_zone', type: 'capture_zone', zone_id: 1, zone_label: 'A', x: 0.5, y: 0.5, 'color[]': color });
  const live = (): Routes => ({ state: inBattle, indicators: flying, mission: { status: 'running' }, mapInfo: { valid: true }, map: [], hud: { events: [], damage: [] } });

  it('P1 map object failure is unknown, distinct from a real empty read', async () => {
    const routes = live(); routes.map = [own, unit];
    const { world } = await boot({}, () => routes);
    try {
      expect(await call(world, 'wt_battle_state', { fields: 'situation' })).toContain('可见敌方标记在地图中路');
      routes.mapObjectsUnavailable = true;
      const failed = await call(world, 'wt_battle_state', { fields: 'situation,zones' });
      expect(failed).toContain('地图对象未知');
      expect(failed).not.toContain('图上 0 敌');
      routes.mapObjectsUnavailable = false; routes.map = [];
      expect(await call(world, 'wt_battle_state', { fields: 'situation' })).toContain('未看到可定位的敌我标记');
    } finally { await world.stop(); }
  });

  it('P1 only confirmed deaths enter the result and replay tally', async () => {
    const routes = live();
    const { world, host } = await boot({ playerName: 'Ace' }, () => routes);
    try {
      await pollOnce(world);
      routes.indicators = { valid: false };
      await pollOnce(world); await pollOnce(world);
      const live = await call(world, 'wt_battle_state', { fields: 'tally' });
      expect(live).toContain('阵亡 0');
      expect(live).toContain('仪表推断 1');
      routes.mapInfo = { valid: false };
      await pollOnce(world);
      const result = host.events.find(e => e.type === 'wt.result');
      expect(result?.meta).toMatchObject({ deaths: 0, inferredDeaths: 1 });
      const log = await call(world, 'wt_battle_log');
      expect(log).toContain('0 杀 0 死');
      expect(log).toContain('仪表推断 1');
    } finally { await world.stop(); }
  });

  it('P1 absent map data is not evidence of an inferred death', async () => {
    const routes = live(); routes.map = [own];
    const { world } = await boot({ playerName: 'Ace' }, () => routes);
    try {
      await pollOnce(world);
      routes.mapObjectsUnavailable = true;
      routes.indicators = { valid: false };
      await pollOnce(world); await pollOnce(world);
      const tally = await call(world, 'wt_battle_state', { fields: 'tally' });
      expect(tally).toContain('阵亡 0');
      expect(tally).not.toContain('仪表推断');
    } finally { await world.stop(); }
  });

  it('P1 map events are opt-in, stable, scoped and independent of raw HUD messages', async () => {
    const routes = live(); routes.mapInfo = { valid:false }; routes.state=inMenu;
    const { world, host, cfg } = await boot({ chatterLevel:'commentary', broadcastMapChanges: true, readHud: false }, () => routes);
    const mapEvents = () => host.events.filter(e => e.meta?.sourceEndpoint === '/map_obj.json');
    try {
      await pollOnce(world);
      routes.mapInfo={valid:true}; routes.state=inBattle;
      routes.indicators={valid:true, army:'tank', type:'tankModels/it_c1_ariete_certezza'};
      routes.map=[own,zone([23,77,255])];
      await pollOnce(world); await pollOnce(world);
      routes.map = [own, zone([250, 12, 0]), unit, { ...unit, x: 0.7 }];
      await pollOnce(world);
      expect(mapEvents()).toHaveLength(0);
      await pollOnce(world); await pollOnce(world);
      expect(mapEvents()).toHaveLength(1);
      expect(mapEvents()[0]).toMatchObject({ type: 'wt.commentary', origin: 'internal' });
      expect(mapEvents()[0].text).toContain('A');
      expect(mapEvents()[0].text).toContain('A 点改为敌方控制');
      expect(mapEvents()[0].text).not.toContain('标记');
      routes.mapObjectsUnavailable = true; await pollOnce(world);
      routes.mapObjectsUnavailable = false; routes.map = [own, zone([23, 77, 255])];
      await pollOnce(world); await pollOnce(world);
      expect(mapEvents()).toHaveLength(1);
      cfg.broadcastHud = false;
      routes.map = [own, zone([250, 12, 0])];
      await pollOnce(world); await pollOnce(world);
      expect(mapEvents()).toHaveLength(1);
    } finally { await world.stop(); }
  });

  it('P1 attribution diagnostics distinguish format, target and nickname from HTTP failure', async () => {
    const routes = live();
    const { world } = await boot({ playerName: 'Ace' }, () => routes);
    try {
      await pollOnce(world);
      routes.hud!.damage = [
        { id: 1, time: 10, msg: 'Other destroyed Someone (M4A1)' },
        { id: 2, time: 20, msg: 'Ace destroyed Target' },
        { id: 3, time: 30, msg: 'Ace 击毁 Target (M4A1)' },
      ];
      await pollOnce(world);
      const status = await call(world, 'wt_status');
      expect(status).toContain('窗口新日志 3');
      expect(status).toContain('非击毁格式 1');
      expect(status).toContain('目标过滤 1');
      expect(status).toContain('昵称未匹配 1');
      expect(status).not.toContain('Someone');
      routes.hudUnavailable = true; await pollOnce(world);
      expect(await call(world, 'wt_status')).toContain('战果日志不可读');
    } finally { await world.stop(); }
  });
});
describe('opening vehicle determines the whole battle theater', () => {
  const field = (army: string, type: string) => ({ valid: true, army, type, speed: 100 });
  const map = { valid: true, map_min: [-5000, -4000], map_max: [7000, 6000] };

  it.each([
    ['tank', 'tankModels/it_c1_ariete_certezza', '陆战', '地面载具'],
    ['air', 'aircraftModels/ka_52', '陆战', '直升机'],
    ['air', 'aircraftModels/su_30mk2v_venezuela', '空战', '固定翼飞机'],
    ['ship', 'shipModels/uk_battlecruiser_hood', '海战', '舰艇'],
  ])('OPENING: %s / %s is classified from the first confirmed vehicle', async (army, type, theater, platform) => {
    const routes: Routes = { state: { valid: false }, mission: { status: 'running' }, mapInfo: { valid: false }, map: [] };
    const { world, host } = await boot({}, () => routes);
    try {
      await pollOnce(world);
      routes.mapInfo = map;
      routes.indicators = field('air', 'aircraftModels/dummy_plane');
      await pollOnce(world);
      expect(host.events.filter(e => e.type === 'wt.battle_started')).toHaveLength(0);
      routes.indicators = field(army, type);
      await pollOnce(world);
      await pollOnce(world);
      await pollOnce(world);
      const out = await call(world, 'wt_battle_state', { fields: 'mode' });
      expect(out).toContain('模式：' + theater);
      expect(out).toContain('首发' + platform);
      const scale = await call(world, 'wt_battle_state', { fields: 'map_scale' });
      expect(scale).toContain('12 × 10 km');
      const entered = host.events.filter(e => e.type === 'wt.battle_started');
      expect(entered).toHaveLength(1);
      expect(entered[0].text).toContain(theater);
    } finally { await world.stop(); }
  });

  it('OPENING: later aircraft do not turn a tank-opening battle into an air battle; a new battle resets it', async () => {
    const routes: Routes = { state: { valid: false }, mission: { status: 'running' }, mapInfo: { valid: false }, map: [] };
    const { world } = await boot({}, () => routes);
    try {
      await pollOnce(world);
      routes.mapInfo = map;
      routes.indicators = field('tank', 'tankModels/it_c1_ariete_certezza');
      await pollOnce(world); await pollOnce(world);
      routes.indicators = field('air', 'aircraftModels/su_30mk2v_venezuela');
      await pollOnce(world); await pollOnce(world);
      expect(await call(world, 'wt_battle_state', { fields: 'mode' })).toContain('模式：陆战');
      const vehicle = await call(world, 'wt_battle_state', { fields: 'vehicle' });
      expect(vehicle).toContain('su_30mk2v_venezuela');
      expect(vehicle).not.toContain('空战');
      routes.mapInfo = { valid: false }; await pollOnce(world);
      routes.mapInfo = map; await pollOnce(world); await pollOnce(world);
      expect(await call(world, 'wt_battle_state', { fields: 'mode' })).toContain('模式：空战');
    } finally { await world.stop(); }
  });

  it('OPENING: joining mid-match leaves theater unknown, even though the current aircraft is known', async () => {
    const routes: Routes = { state: { valid: false }, mission: { status: 'running' }, mapInfo: map, map: [], indicators: field('air', 'aircraftModels/su_30mk2v_venezuela') };
    const { world } = await boot({}, () => routes);
    try {
      await pollOnce(world); await pollOnce(world);
      expect(await call(world, 'wt_battle_state', { fields: 'mode' })).toContain('未观察到开局');
      expect(await call(world, 'wt_battle_state', { fields: 'map_scale' })).toContain('12 × 10 km');
    } finally { await world.stop(); }
  });

  it('OPENING: generic aircraft type not in the catalog is not silently treated as fixed wing', async () => {
    const routes: Routes = { state: { valid: false }, mission: { status: 'running' }, mapInfo: { valid: false }, map: [] };
    const { world } = await boot({}, () => routes);
    try {
      await pollOnce(world);
      routes.mapInfo = map;
      routes.indicators = field('air', 'aircraftModels/unknown_model_for_test');
      await pollOnce(world); await pollOnce(world);
      expect(await call(world, 'wt_battle_state', { fields: 'mode' })).toContain('首发类型未识别');
      routes.indicators = field('air', 'aircraftModels/su_30mk2v_venezuela');
      await pollOnce(world); await pollOnce(world);
      expect(await call(world, 'wt_battle_state', { fields: 'mode' })).toContain('首发类型未识别');
    } finally { await world.stop(); }
  });
});

it('OPENING: conflicting first samples cannot be reinterpreted as a later opening', async () => {
  const routes: Routes = { state: { valid: false }, mission: { status: 'running' }, mapInfo: { valid: false }, map: [] };
  const { world } = await boot({}, () => routes);
  try {
    await pollOnce(world);
    routes.mapInfo = { valid: true };
    routes.indicators = { valid: true, army: 'tank', type: 'tankModels/it_c1_ariete_certezza' };
    await pollOnce(world);
    routes.indicators = { valid: true, army: 'air', type: 'aircraftModels/su_30mk2v_venezuela' };
    await pollOnce(world);
    await pollOnce(world);
    expect(await call(world, 'wt_battle_state', { fields: 'mode' })).toContain('首发读数不一致');
  } finally { await world.stop(); }
});
