import type { BattleSnapshot, MapZone } from './battle.ts';
import type { Lang } from './copy.ts';

export type VisibleUnit = { side: 'ally' | 'enemy'; x: number; y: number; type?: string };
export type TeamTickets = { friendly: number; enemy: number };
export type Advance = 'advancing' | 'receding' | 'steady';
export type Momentum = 'ahead' | 'behind' | 'unclear';

function valid(p: { x: number; y: number }): boolean {
  return Number.isFinite(p.x) && Number.isFinite(p.y) && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1;
}
const xy = (p: { x: number; y: number }, size: NonNullable<BattleSnapshot['mapSizeM']>) => [p.x * size.width, p.y * size.height] as const;
const sizeOf = (s: BattleSnapshot) => s.mapSizeM && Number.isFinite(s.mapSizeM.width) && s.mapSizeM.width > 0
  && Number.isFinite(s.mapSizeM.height) && s.mapSizeM.height > 0 ? s.mapSizeM : undefined;
const pointName = (label: string, zh: boolean) => zh ? label + ' 点' : 'Point ' + label;

export function captureZones(s: BattleSnapshot): readonly MapZone[] {
  // The raw endpoint is not a mode detector; never treat air/naval mission targets or OCR as ground capture points.
  if (s.theater?.mode !== 'ground' && (s.theater?.mode !== 'unknown' || !s.zones?.length)) return [];
  return (s.zones ?? []).filter(z => z.type.toLowerCase() === 'capture_zone' && /^[A-Za-z0-9]{1,8}$/.test(z.label) && valid(z));
}

export function approxDistance(m: number): string {
  if (m < 25) return '';
  if (m < 1000) return (Math.round(m / 50) * 50) + ' m';
  return (Math.round(m / 500) / 2) + ' km';
}

// Map-plane directions, not vehicle-relative headings or compass north.
function direction(dx: number, dy: number, zh: boolean): string {
  const i = (Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) + 8) % 8;
  return (zh ? ['右方','右下方','下方','左下方','左方','左上方','上方','右上方']
    : ['right','lower right','below','lower left','left','upper left','above','upper right'])[i];
}
const flank = (x: number) => x < 0.4 ? 0 : x > 0.6 ? 2 : 1;
const flankName = (n: number, zh: boolean) => (zh ? ['地图左翼','地图中路','地图右翼'] : ['the map’s left flank','the map center','the map’s right flank'])[n];
function position(s: BattleSnapshot, z: MapZone, zh: boolean): string {
  const self = { x: s.selfX ?? NaN, y: s.selfY ?? NaN };
  if (!valid(self)) return flankName(flank(z.x), zh);
  const dx = z.x - self.x, dy = z.y - self.y;
  const size = sizeOf(s);
  if (dx === 0 && dy === 0) return zh ? '在你附近' : 'near you';
  const dist = size ? approxDistance(Math.hypot(dx * size.width, dy * size.height)) : '';
  if (size && !dist) return zh ? '在你附近' : 'near you';
  const label = direction(dx, dy, zh);
  return zh ? '在你地图' + label + (dist ? '约 ' + dist : '') : 'map ' + label + ' of you' + (dist ? ', about ' + dist : '');
}

function screenZoneActivity(s: BattleSnapshot, zh: boolean): string {
  if (s.theater?.mode !== 'ground') return '';
  const points = new Set((s.zoneHints ?? []).flatMap(line => {
    const text = line.normalize('NFKC');
    const hit = /(?:^|\s)([A-Z0-9]{1,4})\s*(?:点|zone)(?=\s|[\u4E00-\u9FFF]|$)/i.exec(text);
    return hit && /占领|争夺|captur|contest|%/i.test(text) ? [hit[1].toUpperCase()] : [];
  }));
  if (!points.size) return '';
  return (zh ? '；画面有争夺或占领进度线索：' : '; screen suggests capture activity: ') + [...points].slice(0,4).map(label => pointName(label,zh)).join('、');
}

export function tacticalZones(s: BattleSnapshot, lang: Lang, includeOcr = true): string {
  const zh = lang !== 'en';
  if (s.theater?.mode === 'air') return zh ? '空战不分析占领点' : 'no ground capture-point analysis in air battles';
  if (s.theater?.mode === 'naval') return zh ? '此处仅分析陆战占领点' : 'ground capture-point analysis only';
  if (s.readings?.mapKnown === false) return zh ? '地图对象未知（未读取或不可用）' : 'map objects unknown (not read or unavailable)';
  const zs = captureZones(s);
  const activity = includeOcr ? screenZoneActivity(s, zh) : '';
  if (zs.length === 0) return (zh ? '端口未给占领点' : 'no capture zones from the port') + activity;
  return zs.map(z => {
    const owner = z.side === 'ally' ? (zh ? '我方控制' : 'friendly-held')
      : z.side === 'enemy' ? (zh ? '敌方控制' : 'enemy-held') : (zh ? '控制方未明' : 'ownership unclear');
    return pointName(z.label, zh) + ' ' + position(s, z, zh) + '，' + owner;
  }).join(zh ? '；' : '; ') + (zh ? '（按地图配色）' : ' (map colors)') + activity;
}

const visible = (s: BattleSnapshot, side: VisibleUnit['side']): VisibleUnit[] =>
  (s.mapUnits ?? []).filter(u => u.side === side && valid(u) && (s.theater?.mode !== 'air' || !u.type || /aircraft|helicopter/i.test(u.type)));

function deployment(s: BattleSnapshot, side: VisibleUnit['side'], zh: boolean): string {
  const units = visible(s, side);
  if (!units.length) return '';
  const who = side === 'ally' ? (zh ? '我方' : 'friendly') : (zh ? '敌方' : 'enemy');
  const size = sizeOf(s);
  const zones = captureZones(s);
  const votes = new Map<string, number>();
  if (size && zones.length >= 1) {
    const radius = Math.min(450, Math.min(size.width, size.height) * 0.14);
    for (const u of units) {
      let closest: MapZone | undefined; let best = Infinity; let second = Infinity;
      for (const z of zones) {
        const dist = Math.hypot((u.x - z.x) * size.width, (u.y - z.y) * size.height);
        if (dist < best) { second = best; best = dist; closest = z; }
        else second = Math.min(second, dist);
      }
      if (closest && best <= radius && second - best >= 25) votes.set(closest.label, (votes.get(closest.label) ?? 0) + 1);
    }
    const lead = [...votes].sort((a,b) => b[1] - a[1])[0];
    if (lead && lead[1] >= 2 && lead[1] / units.length >= 0.6) {
      return zh ? who + '可见部署集中在 ' + pointName(lead[0], true) + '附近'
        : 'visible ' + who + ' deployment clusters near ' + pointName(lead[0], false);
    }
  }
  const bands = [0, 0, 0];
  for (const u of units) bands[flank(u.x)]++;
  const top = Math.max(...bands);
  const name = flankName(bands.indexOf(top), zh);
  if (units.length === 1) return zh ? '可见' + who + '标记在' + name : 'visible ' + who + ' contact on ' + name;
  if (top / units.length >= 0.6) return zh ? who + '可见标记集中在' + name : 'visible ' + who + ' contacts cluster on ' + name;
  return zh ? who + '可见标记较分散' : 'visible ' + who + ' contacts are spread out';
}

export function tacticalDeployment(s: BattleSnapshot, lang: Lang): string {
  const zh = lang !== 'en';
  const lines = (['ally','enemy'] as const).map(side => deployment(s, side, zh)).filter(Boolean);
  return lines.length ? lines.join(zh ? '；' : '; ') : (zh ? '未看到可定位的敌我标记' : 'no locatable friendly or enemy markers');
}

function leadFromZones(s: BattleSnapshot): Momentum {
  if (s.theater?.mode !== 'ground') return 'unclear';
  const zs = captureZones(s);
  const ally = zs.filter(z => z.side === 'ally').length;
  const enemy = zs.filter(z => z.side === 'enemy').length;
  const uncertain = zs.length - ally - enemy;
  if (zs.length < 2 || Math.abs(ally - enemy) <= uncertain) return 'unclear';
  return ally > enemy ? 'ahead' : 'behind';
}

export function momentum(s: BattleSnapshot): Momentum {
  if (s.readings?.mapKnown !== true) return 'unclear';
  const lead = leadFromZones(s);
  if ((lead === 'ahead' && s.friendlyAdvance === 'receding') || (lead === 'behind' && s.friendlyAdvance === 'advancing')) return 'unclear';
  return lead;
}

export function momentumLine(s: BattleSnapshot, lang: Lang): string {
  const zh = lang !== 'en', m = momentum(s);
  const parts = [m === 'ahead' ? (zh ? '按控点暂占优' : 'control favors your team')
    : m === 'behind' ? (zh ? '按控点暂落后' : 'control favors the enemy')
    : (zh ? '顺逆风未明' : 'momentum unclear')];
  if (s.friendlyAdvance === 'advancing') parts.push(zh ? '可见我方阵线在推进' : 'visible friendly line is advancing');
  if (s.friendlyAdvance === 'receding') parts.push(zh ? '可见我方阵线在后移' : 'visible friendly line is receding');
  return parts.join(zh ? '；' : '; ');
}

/** Compare the median of visible allied markers along a stable friendly→enemy control-point axis. */
export class FrontTracker {
  private last: { key: string; at: number; meters: number; count: number } | null = null;
  private reading: Advance | undefined;
  reset(): void { this.last = null; this.reading = undefined; }
  sample(epoch: number, s: BattleSnapshot, at: number): Advance | undefined {
    const size = sizeOf(s), zs = captureZones(s), units = visible(s, 'ally');
    const ally = zs.filter(z => z.side === 'ally');
    const enemy = zs.filter(z => z.side === 'enemy');
    if (s.theater?.mode !== 'ground' || !size || s.readings?.mapKnown !== true || units.length < 2 || !ally.length || !enemy.length) {
      this.reset(); return undefined;
    }
    const center = (items: readonly MapZone[]) => ({
      x: items.reduce((n,z) => n + z.x, 0) / items.length, y: items.reduce((n,z) => n + z.y, 0) / items.length,
    });
    const [ax,ay] = xy(center(ally), size), [ex,ey] = xy(center(enemy), size);
    const dx = ex - ax, dy = ey - ay, axis = Math.hypot(dx, dy);
    if (axis < 100) { this.reset(); return undefined; }
    const projections = units.map(u => {
      const [x,y] = xy(u,size);
      return ((x - ax) * dx + (y - ay) * dy) / axis;
    }).sort((a,b) => a - b);
    const i = Math.floor(projections.length / 2);
    const meters = projections.length % 2 ? projections[i] : (projections[i - 1] + projections[i]) / 2;
    const key = JSON.stringify([epoch,size,zs.map(z => [z.label,z.x,z.y,z.side])]);
    if (!this.last || this.last.key !== key || at < this.last.at || at - this.last.at > 15_000
        || Math.max(units.length, this.last.count) / Math.min(units.length, this.last.count) > 1.25) {
      this.last = { key, at, meters, count: units.length }; this.reading = undefined; return undefined;
    }
    if (at - this.last.at < 5000) return this.reading;
    const delta = meters - this.last.meters, threshold = Math.max(40, axis * 0.08);
    this.reading = delta > threshold ? 'advancing' : delta < -threshold ? 'receding' : 'steady';
    this.last = { key, at, meters, count: units.length };
    return this.reading;
  }
}

/** Accept only explicitly side-labeled remaining tickets from a single OCR crop/frame. */
export function extractTeamTickets(text: string): TeamTickets | undefined {
  const normalized = text.normalize('NFKC').replace(/[\u200b-\u200f\u202a-\u202e]/g, '');
  const read = (side: string): number | undefined => {
    const re = new RegExp('(?:^|\\n|[;；|])\\s*(?:' + side + ')\\s*(?:剩余\\s*(?:票数|分数|积分)|(?:remaining\\s+tickets|tickets\\s+remaining))\\s*[:：]?\\s*(\\d{1,6})(?=\\s*(?:$|\\n|[;；|]))','gim');
    const values = [...new Set([...normalized.matchAll(re)].map(m => Number(m[1])))];
    return values.length === 1 ? values[0] : undefined;
  };
  const friendly = read('我方|友方|our\\s+team|friendly'), enemy = read('敌方|对方|enemy');
  return friendly === undefined || enemy === undefined || friendly + enemy === 0 ? undefined : { friendly, enemy };
}

export function teamTicketLine(t: TeamTickets | undefined, lang: Lang): string {
  const zh = lang !== 'en';
  if (!t) return zh ? '双方剩余票数未识别，可按需截图' : 'team tickets not read; on-demand screenshot available';
  const diff = (t.friendly - t.enemy) / Math.max(t.friendly, t.enemy);
  return zh ? (diff >= .12 ? '画面估计我方剩余票数较多' : diff <= -.12 ? '画面估计敌方剩余票数较多' : '画面估计双方剩余票数接近')
    : (diff >= .12 ? 'screen estimate: friendly tickets higher' : diff <= -.12 ? 'screen estimate: enemy tickets higher' : 'screen estimate: tickets close');
}
