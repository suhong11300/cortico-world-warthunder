import type { Lang } from './copy.ts';

const NOISE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]|\p{Co}/gu;
const UNREADABLE = /[\ufffd]|\u951f\u65a4\u62f7/;
const CLIENT_PATH = /\b(?:aircraftModels|tankModels|shipModels|weapons)[\\/][A-Za-z0-9_.\\/-]+/gi;
const RAW_PAREN = /[（(]\s*(?:[a-z][a-z\d]*(?:_[a-z\d]+)+|\s*)\s*[)）]/g;

// One entity fragment: preserve readable identifiers and meaningful punctuation such as F/A-18C.
export function displayName(value: string): string {
  if (UNREADABLE.test(value)) return '';
  return value.replace(NOISE,'').replace(CLIENT_PATH,'').replace(/[\r\n\t]+/g,' ').replace(/\s{2,}/g,' ').trim();
}

export function displayVehicle(id: string, label: string | undefined, lang: Lang): string {
  const zh = lang === 'zh';
  const raw = displayName(id).replace(/^[◄►▴▾◆◇]+\s*/u,'');
  let clean = displayName(label ?? '').replace(RAW_PAREN,'').replace(/^[◄►▴▾◆◇]+\s*/u,'').trim();
  const suffix = /[（(]([^()（）]+)[)）]$/.exec(clean);
  if (suffix && raw && suffix[1].trim().toLowerCase() === raw.toLowerCase()) clean = clean.slice(0,suffix.index).trim();
  const machine = /[\\/]/.test(id) && /[\\/]/.test(clean) && /Models|weapons/i.test(id)
    || /^[a-z][a-z\d]*(?:_[a-z\d]+)+$/.test(clean);
  if (clean && !machine) return clean;
  if (raw && !/[\\/]/.test(id.replace(/F\/A-/i,'FA-')) && !/^[a-z][a-z\d]*(?:_[a-z\d]+)+$/.test(raw)) return raw;
  return zh ? '载具型号未识别' : 'vehicle model not identified';
}

/** Keep readable text/line breaks; never guess at broken encoding or serialize raw telemetry here. */
export function displayFacts(value: string, lang: Lang): string {
  const zh = lang === 'zh';
  const lead = value.trim();
  if (/^[{[]/.test(lead)) {
    try {
      const data: unknown = JSON.parse(lead);
      if (data !== null && typeof data === 'object') return '';
    } catch { /* not a standalone machine payload */ }
  }
  let broken = false;
  const lines: string[] = [];
  for (const before of value.replace(/\r\n?/g,'\n').split('\n')) {
    if (UNREADABLE.test(before)) { broken = true; continue; }
    const plain = before.replace(NOISE, '').trim();
    if (/^(?:\{\s*["}]|\[\s*(?:\{|\]|\d+[,|\]]))/.test(plain)) continue;
    if (/^"[A-Za-z_][A-Za-z_0-9]*"\s*:/.test(plain)) continue;
    const line = plain.replace(CLIENT_PATH,'').replace(RAW_PAREN,'')
      .replace(/\bIAS(?=\s+-?\d)/g, zh ? '指示空速' : 'indicated airspeed')
      .replace(/\bTAS(?=\s+-?\d)/g, zh ? '真空速' : 'true airspeed')
      .replace(/(^|[·；]\s*)H\s+(?=-?\d)/g, '$1' + (zh ? '高度 ' : 'altitude '))
      .replace(/(\d(?:\.\d+)?)G\b/g,'$1 G')
      .replace(/\s{2,}/g,' ').trim();
    if (line) lines.push(line);
  }
  if (broken) lines.push(zh ? '有文字未能识别' : 'some text could not be read');
  return lines.join('\n');
}

export function displayKill(total: number, streak: number, name: string, lang: Lang): string {
  const target = name ? ' ' + name : '';
  if (lang === 'en') return (streak >= 3 ? streak + ' in a row! ' : '') + (target ? 'Destroyed' + target : 'Confirmed kill') + ' (' + total + ' this match).';
  return (streak >= 3 ? '🔥 ' + streak + ' 连！' : '💥 ') + '击毁' + target + '（本局第 ' + total + '）';
}
