import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { presentBattleFacts } from '../src/speech.ts';
import { WtWorld } from '../src/world.ts';
import { WT_DEFAULTS } from '../src/config.ts';
import { FakeHost } from './helpers/fake-host.ts';

it('展示按行转成人名词与正常单位，不泄露游戏路径、替换符、私用字或 JSON', () => {
  const input='载具：苏-30MK2 AMV（su_30mk2v_venezuela）\nIAS 780 km/h · H 4200 m · 过载 4.2G\n占\u200b点：\ue001B 点\n坏名\ufffd123\n{"valid":false,"status":"running"}';
  const out = presentBattleFacts(input,'模板','zh');
  expect(out).toContain('苏-30MK2 AMV');
  expect(out).toContain('指示空速 780 km/h');
  expect(out).toContain('高度 4200 m');
  expect(out).toContain('占点：B 点');
  expect(out).not.toMatch(/su_30|IAS|valid|\ufffd|\ue001|坏名123/);
  expect(out).toContain('有文字未能识别');
  expect(presentBattleFacts('{\n  "x": false,\n  "vehicle": "tankModels/demo_id"\n}','模板','zh')).toBe('');
});

it('可读战果和原始战报分开，保留真实昵称与常见载具符号', async () => {
  const dir=mkdtempSync(join(tmpdir(),'wt-display-'));
  const world=new WtWorld({cfg:{...WT_DEFAULTS,speechStyle:'模板',kbUrl:''},dataDir:dir,timezone:'Asia/Shanghai'});
  const host=new FakeHost();
  try {
    await world.start(host);
    const detail='Ace (tankModels/it_centauro_rgo_120) destroyed Blue_Fox (\ue350F/A-18C)';
    await (world as any).handleBattleEvent({kind:'kill',total:1,streak:1,detail,victim:'Blue_Fox',victimRaw:'Blue_Fox (\ue350F/A-18C)',snapshot:{}});
    const event=host.events.find(e=>e.type==='wt.kill')!;
    expect(event.meta?.feedText).toBe(detail);
    expect(event.meta?.displayText).toBe(event.text);
    expect(event.text).toContain('击毁 Blue_Fox（F/A-18C）');
    expect(event.text).toContain('F/A-18C');
    expect(event.text).not.toMatch(/tankModels|destroyed|\ue350/);
  } finally { await world.stop(); rmSync(dir,{recursive:true,force:true}); }
});
