import type { BattleSnapshot } from './battle.ts';
import { captureZones } from './battle-picture.ts';

export type MapChange = { kind: 'zone'; label: string; from: 'enemy' | 'ally'; to: 'enemy' | 'ally' };
type Value = { label: string; value: 'enemy' | 'ally' };
const MIN_BROADCAST_INTERVAL_MS = 10_000;

/** Same-match, sustained changes of clearly colored ground capture points only. */
export class MapChangeTracker {
  private epoch = -1;
  private stable = new Map<string, Value>();
  private pending = new Map<string, Value['value']>();
  private lastSent: number | null = null;

  reset(): void {
    this.epoch = -1;
    this.stable.clear();
    this.pending.clear();
    this.lastSent = null;
  }

  sample(epoch: number, snapshot: BattleSnapshot, now: number): MapChange[] {
    if (snapshot.readings?.mapKnown !== true || snapshot.theater?.mode !== 'ground') { this.reset(); return []; }
    if (epoch !== this.epoch) { this.reset(); this.epoch = epoch; }
    const values = new Map<string, Value>();
    for (const z of captureZones(snapshot)) {
      if (z.side !== 'ally' && z.side !== 'enemy') continue;
      values.set(z.id + ':' + z.label, { label: z.label, value: z.side });
    }
    // Neutral/unreadable data breaks pending confirmation but doesn't erase a known owner.
    for (const key of this.pending.keys()) if (!values.has(key)) this.pending.delete(key);
    const canSend = this.lastSent === null || now - this.lastSent >= MIN_BROADCAST_INTERVAL_MS;
    const changes: MapChange[] = [];
    for (const [key, v] of values) {
      const old = this.stable.get(key);
      if (!old) { this.stable.set(key, v); continue; }
      if (old.value === v.value) { this.pending.delete(key); continue; }
      const confirmed = this.pending.get(key) === v.value;
      this.pending.set(key, v.value);
      if (!confirmed || !canSend || changes.length >= 6) continue;
      changes.push({ kind: 'zone', label: v.label, from: old.value, to: v.value });
      this.stable.set(key, v);
      this.pending.delete(key);
    }
    if (changes.length) this.lastSent = now;
    return changes;
  }
}

export function mapChangeText(changes: readonly MapChange[], lang: 'zh' | 'en'): string {
  return changes.map(c => lang === 'en'
    ? 'Point ' + c.label + (c.to === 'ally' ? ' is now friendly-held' : ' is now enemy-held') + ' (map colors)'
    : c.label + ' 点改为' + (c.to === 'ally' ? '我方' : '敌方') + '控制（按地图配色）',
  ).join(lang === 'en' ? '; ' : '；');
}
