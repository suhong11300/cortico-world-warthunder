import type { KbEntry } from './kb-types.ts';

export type OpeningPlatform = 'ground' | 'rotorcraft' | 'fixed-wing' | 'ship';
export type OpeningCatalog = ReadonlyMap<string, OpeningPlatform>;
export type BattleTheater =
  | { mode: 'ground' | 'air' | 'naval'; source: 'opening-vehicle'; platform: OpeningPlatform; vehicle: string }
  | { mode: 'unknown'; reason: 'opening-not-observed' | 'waiting-for-vehicle' | 'unknown-opening-type' | 'inconsistent-opening' };

const fixedWing = new Set(['fighter', 'bomber', 'strike aircraft', 'stormovik', 'aircraft']);
const surface = new Set(['barge', 'battleship', 'battlecruiser', 'boat', 'destroyer', 'frigate', 'gunboat', 'heavy boat', 'heavy cruiser', 'light cruiser']);
const ground = new Set(['spaa', 'tank destroyer', 'heavy tank', 'medium tank', 'light tank', 'lighttank', 'mediumtank']);
const cachedCatalogs = new WeakMap<readonly KbEntry[], OpeningCatalog>();

/** 只使用随包库的精确内部 ID，不用模糊搜索、网页材料或模型判断载具。 */
export function openingCatalog(entries: readonly KbEntry[]): OpeningCatalog {
  const cached = cachedCatalogs.get(entries);
  if (cached) return cached;
  const out = new Map<string, OpeningPlatform>();
  for (const entry of entries) {
    if (entry.kind !== 'vehicle' || !/^wiki-[a-z0-9_-]+$/i.test(entry.id)) continue;
    const c = entry.category?.trim().toLowerCase() ?? '';
    const type = /\bhelicopter\b/.test(c) ? 'rotorcraft'
      : fixedWing.has(c) ? 'fixed-wing' : surface.has(c) ? 'ship' : ground.has(c) ? 'ground' : null;
    if (type) out.set(entry.id.slice(5).toLowerCase(), type);
  }
  cachedCatalogs.set(entries, out);
  return out;
}

function category(raw: string, army: string, catalog?: OpeningCatalog): OpeningPlatform | undefined {
  const path = raw.trim().toLowerCase().replace(/\\/g, '/');
  const id = path.slice(path.lastIndexOf('/') + 1);
  const branch = army.trim().toLowerCase();
  const direct = /^(?:ship|boat|naval)models\//.test(path) || /^(?:ship|boat|naval)$/.test(branch) ? 'ship'
    : /^tankmodels\//.test(path) || /^(?:tank|ground)$/.test(branch) ? 'ground'
      : /^(?:helicopter|rotorcraft)models\//.test(path) || /^(?:heli|helicopter|rotorcraft)$/.test(branch) ? 'rotorcraft'
        : undefined;
  const exact = catalog?.get(id);
  // aircraftModels / army=air 同时可能出现固定翼和直升机，不能作为固定翼的兜底。
  return direct && exact && direct !== exact ? undefined : direct ?? exact;
}

/** 仅从确切观察到的开局尝试锁定。观察两拍是防止入场占位或一拍陈旧读数抢先。 */
export class OpeningMode {
  private first: { id: string; consecutive: boolean } | null = null;
  current: BattleTheater = { mode: 'unknown', reason: 'opening-not-observed' };

  constructor(private readonly catalog?: OpeningCatalog) {}

  reset(observedOpening: boolean): void {
    this.first = null;
    this.current = { mode: 'unknown', reason: observedOpening ? 'waiting-for-vehicle' : 'opening-not-observed' };
  }

  get waiting(): boolean {
    return this.current.mode === 'unknown' && this.current.reason === 'waiting-for-vehicle';
  }

  get waitingOnSample(): boolean { return this.waiting && this.first?.consecutive === true; }

  gap(): void {
    if (this.waiting && this.first) this.first.consecutive = false;
  }

  sample(raw: string, army: string): void {
    if (!this.waiting) return;
    const id = raw.trim().replace(/\\/g, '/').split('/').at(-1)?.toLowerCase() ?? '';
    if (!/^[a-z0-9_-]{1,96}$/.test(id)) { this.gap(); return; }
    if (!this.first) { this.first = { id, consecutive: true }; return; }
    if (this.first.id !== id) {
      this.current = { mode: 'unknown', reason: 'inconsistent-opening' };
      return;
    }
    if (!this.first.consecutive) { this.first.consecutive = true; return; }
    const platform = category(raw, army, this.catalog);
    if (!platform) { this.current = { mode: 'unknown', reason: 'unknown-opening-type' }; return; }
    this.current = {
      mode: platform === 'ship' ? 'naval' : platform === 'fixed-wing' ? 'air' : 'ground',
      source: 'opening-vehicle', platform, vehicle: id,
    };
  }
}
