import { describe, expect, it } from 'vitest';
import type { BattleSnapshot } from '../src/battle.ts';
import { situationLine, zonesLine } from '../src/copy.ts';
import { MapChangeTracker } from '../src/map-changes.ts';
const zone = (id: number, label: string, x: number, y: number, side: 'ally' | 'enemy' | '') => ({ id, label, x, y, side, type: 'capture_zone', icon: 'none', color: '' });
const base: BattleSnapshot = {vehicle:'fixture', mode:'', army:'', speed:0, altitude:0, allies:3, enemies:2,
  theater:{mode:'ground',platform:'ground',vehicle:'fixture',source:'opening-vehicle'},
  mapSizeM:{width:2000,height:3000}, selfX:0.50, selfY:0.50,
  zones:[zone(1,'B',0.30,0.5,'ally'), zone(2,'C',0.72,0.5,'enemy')],
  readings:{mapKnown:true, observedAt:0, speed:{value:null,unit:'unconfirmed',source:'fixture',kind:'raw'},
    altitude:{value:null,unit:'unconfirmed',source:'fixture'}, load:{value:null,source:'fixture'}}};
function units(...n: [string,number,number][]) { return n.map(([side,x,y])=>({side,x,y})); }

describe('战局和占点：用方位与可见分布，不念标记数', () => {
  it('说聚集点和约距，不念坐标、数量', () => {
    const snap = { ...base, mapUnits:units(['ally',.29,.51],['ally',.31,.49],['ally',.30,.55],['enemy',.65,.18],['enemy',.71,.19]) } as BattleSnapshot;
    expect(situationLine(snap,'zh')).toContain('我方可见部署集中在 B 点附近');
    expect(situationLine(snap,'zh')).toContain('地图右翼');
    expect(situationLine(snap,'zh')).not.toMatch(/\d+\s*敌\s*\/|\d+\s*友/);
    expect(zonesLine(snap,'zh')).toContain('B 点');
    expect(zonesLine(snap,'zh')).toContain('左方约 400 m');
    expect(zonesLine(snap,'zh')).toContain('我方控制');
    expect(zonesLine(snap,'zh')).not.toMatch(/X .*Y|占领点 \d+ 个/);
  });
  it('空战忽略误混入的占领点及旧 OCR', () => {
    const snap = {...base, theater:{mode:'air',platform:'fixed-wing',vehicle:'fixture',source:'opening-vehicle'}, zoneHints:['B 点画面线索']} as BattleSnapshot;
    expect(zonesLine(snap,'zh')).toContain('空战不分析占领点');
    expect(situationLine(snap,'zh')).not.toContain('B 点');
  });
  it('单个目标只说可见位置，不称主力；空图不说安全', () => {
    const single = {...base, mapUnits:units(['enemy',.2,.5])} as BattleSnapshot;
    expect(situationLine(single,'zh')).not.toMatch(/主力|聚集/);
    expect(situationLine(single,'zh')).toContain('可见敌方标记在地图左翼');
    expect(situationLine({...base,mapUnits:[]} as BattleSnapshot,'zh')).not.toMatch(/安全|0 敌/);
  });
  it('仅标记数变化不触发主动播报，持续的点位易手才触发', () => {
    const tr = new MapChangeTracker();
    expect(tr.sample(5,base,0)).toEqual([]);
    expect(tr.sample(5,{...base,enemies:9},10000)).toEqual([]);
    expect(tr.sample(5,{...base,enemies:9},11000)).toEqual([]);
    const swapped={...base,zones:[zone(1,'B',.3,.5,'enemy'),base.zones![1]]};
    expect(tr.sample(5,swapped,12000)).toEqual([]);
    expect(tr.sample(5,swapped,13000)).toEqual([{kind:'zone',label:'B',from:'ally',to:'enemy'}]);
  });
});

describe('趋势与按需票数：不拿个人战果或标记缺失当全局结论', () => {
  it('同局相同控点轴上，持续可见的我方阵线推进才作为线索', async () => {
    const { FrontTracker, momentum, momentumLine } = await import('../src/battle-picture.ts');
    const front = new FrontTracker();
    const snap = { ...base, zones:[...base.zones!,zone(3,'A',.35,.35,'ally')],
      mapUnits:units(['ally',.30,.53],['ally',.34,.51],['ally',.31,.56]) } as BattleSnapshot;
    expect(front.sample(5,snap,10000)).toBeUndefined();
    const moved = { ...snap, mapUnits:units(['ally',.39,.53],['ally',.43,.51],['ally',.40,.56]) } as BattleSnapshot;
    expect(front.sample(5,moved,12000)).toBeUndefined();
    const forward = front.sample(5,moved,15000);
    expect(forward).toBe('advancing');
    const shown = { ...moved, friendlyAdvance: forward };
    expect(momentum(shown)).toBe('ahead');
    expect(momentumLine(shown,'zh')).toContain('可见我方阵线在推进');
    expect(momentum({ ...shown, friendlyAdvance:'receding' })).toBe('unclear');
    expect(momentum({ ...shown, zones:[zone(1,'B',.2,.2,''),zone(2,'C',.7,.7,'enemy')] })).toBe('unclear');
    expect(front.sample(6,moved,20000)).toBeUndefined();
    const lost = { ...moved, mapUnits:[] };
    expect(front.sample(6,lost,25000)).toBeUndefined();
  });

  it('必须同一 OCR 结果有双方明确剩余票数才估计；无标签、冲突、零样本均未知', async () => {
    const { extractTeamTickets, teamTicketLine } = await import('../src/battle-picture.ts');
    const score = extractTeamTickets('我方剩余票数：２０００\nEnemy remaining tickets: 1000');
    expect(score).toEqual({ friendly:2000, enemy:1000 });
    expect(teamTicketLine(score,'zh')).toBe('画面估计我方剩余票数较多');
    for (const bad of ['2000 1000','得分 2000\n击毁 4','我方剩余票数 2000','我方剩余票数 500\n敌方剩余票数 500\n敌方剩余票数 800','我方剩余票数 0\n敌方剩余票数 0']) {
      expect(extractTeamTickets(bad)).toBeUndefined();
    }
    expect(teamTicketLine(extractTeamTickets('我方剩余票数 980\n敌方剩余票数 1000'),'zh')).toContain('接近');
  });
});
