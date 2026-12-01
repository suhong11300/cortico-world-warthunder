import type { BattleSnapshot, MapZone } from './battle.ts';
import { battleTheaterLabel, lengthLimit, type BroadcastLength, type Lang } from './copy.ts';
import { captureZones, momentumLine, tacticalDeployment, tacticalZones } from './battle-picture.ts';

export type TacticalReadout = { facts: string; text: string };
export type TacticalPurpose = { kind: 'periodic' } | { kind: 'change'; headline: string; zones: readonly string[] } | { kind: 'momentum' };
const sep = (lang: Lang): string => lang === 'zh' ? '。' : '. ';

function complete(parts: string[], lang: Lang, limit = 0): string {
  const join = (items: string[]) => items.join(sep(lang));
  if (!limit) return join(parts);
  const result: string[] = [];
  for (const p of parts) if (join([...result,p]).length <= limit) result.push(p);
  return result.length ? join(result) : lang === 'zh' ? '字数不足，战况可手动查询' : 'Ask for the full update';
}

function distanceToSelf(s: BattleSnapshot, z: MapZone): number {
  if (s.selfX === undefined || s.selfY === undefined || !s.mapSizeM) return Infinity;
  return Math.hypot((z.x - s.selfX) * s.mapSizeM.width, (z.y - s.selfY) * s.mapSizeM.height);
}

/** Event selection is separate. The length profile selects complete facts from the same snapshot. */
export function tacticalReadout(
  s: BattleSnapshot, lang: Lang, depth: BroadcastLength, maxChars: number, includeMomentum: boolean,
  purpose: TacticalPurpose = {kind: 'periodic'},
): TacticalReadout {
  const zh = lang === 'zh';
  const noMap = zh ? '地图暂时不可用' : 'Map currently unavailable';
  if (s.readings?.mapKnown !== true) return {facts:noMap, text:noMap};
  const fronts = purpose.kind === 'change' ? [] : tacticalDeployment(s, lang).split(zh ? '；' : '; ');
  const phase = purpose.kind !== 'change' && s.theater && s.theater.mode !== 'unknown' ? battleTheaterLabel(s,lang) : '';
  const scopes = purpose.kind === 'change' ? new Set(purpose.zones) : null;
  const zones = captureZones(s).filter(z=>!scopes || scopes.has(z.label));
  const labels = zones.map(z=>tacticalZones({...s,zones:[z]},lang,false));
  const closest = [...zones].sort((a,b)=>distanceToSelf(s,a)-distanceToSelf(s,b))[0];
  const nearPoint = closest ? tacticalZones({...s,zones:[closest]},lang,false) : '';
  const tasks = purpose.kind === 'periodic' && s.theater?.mode === 'air' ? (s.objectives ?? []).slice(0,2).map(x=>(zh?'任务：':'Objective: ')+x) : [];
  const trend = includeMomentum ? momentumLine(s, lang) : '';
  const headline = purpose.kind === 'change' ? purpose.headline : purpose.kind === 'momentum' ? trend : '';
  const combine = (...groups: (string|string[])[])=>[...new Set(groups.flat().filter(Boolean))];
  const all = combine(headline,phase,fronts,labels,trend,tasks);
  const key = combine(headline,fronts,nearPoint,trend,tasks.slice(0,1));
  const brief = combine(headline || fronts[0]);
  const custom = combine(headline,fronts,nearPoint,trend,labels,tasks,phase);
  const selected = depth === 'full' ? all : depth === 'key' ? key : depth === 'brief' ? brief : custom;
  return {facts:complete(all,lang), text:complete(selected,lang,lengthLimit(depth,maxChars))};
}
