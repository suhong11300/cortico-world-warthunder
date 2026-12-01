import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { isSelfKill, parseKillLine, type BattleSnapshot } from '../src/battle.ts';
import { WT_DEFAULTS } from '../src/config.ts';
import { WtWorld } from '../src/world.ts';
import { FakeHost } from './helpers/fake-host.ts';
import type { KbEntry } from '../src/kb-types.ts';

const zone=(id:number,label:string,x:number,side:'ally'|'enemy')=>({id,label,type:'capture_zone',icon:'none',color:'',x,y:.55,side});
const snap={ vehicle:'p-51', mode:'', army:'tank', speed:0, altitude:0, enemies:7, allies:9,
  theater:{mode:'ground',source:'opening-vehicle',platform:'ground',vehicle:'tank'}, mapSizeM:{width:2800,height:2600},
  selfX:.50,selfY:.4, readings:{mapKnown:true},
  mapUnits:[{side:'ally',x:.22,y:.55},{side:'ally',x:.24,y:.58},{side:'ally',x:.23,y:.53},
    {side:'enemy',x:.77,y:.55},{side:'enemy',x:.79,y:.58},{side:'enemy',x:.81,y:.52}],
  zones:[zone(1,'A',.22,'ally'),zone(2,'B',.52,'ally'),zone(3,'C',.80,'enemy')],
  friendlyAdvance:'advancing',
} as unknown as BattleSnapshot;

function rig(style:'模板'|'人格'='模板'){
  const dir=mkdtempSync(join(tmpdir(),'wt-feed-detail-'));
  const cfg = { ...WT_DEFAULTS, speechStyle:style, chatterLevel:'commentary' as const, kbUrl:'' };
  const world=new WtWorld({cfg,dataDir:dir,timezone:'Asia/Shanghai'});
  const host=new FakeHost();
  const cleanup=async()=>{await world.stop();rmSync(dir,{recursive:true,force:true});};
  return {world,host,cfg,cleanup};
}

it('实战 BMPT-72：同一战报的昵称和目标车型不能被百科模糊匹配换掉', async()=>{
  const r=rig(); try{
    const kb: KbEntry[] = [
      {id:'wiki-cn_is_2_1943_no402',kind:'vehicle',name:'IS-2 No.402',aliases:['终结者','2'],summary:'相似词，不是同车。'},
      {id:'wiki-ussr_bmpt_72',kind:'vehicle',name:'BMPT-72',aliases:[],summary:'原始战报型号。'},
    ];
    (r.world as any).view = {entries:kb};
    await r.world.start(r.host);
    for(const victim of ['^JLHzz^ 蓝翔老司机#2','Player (次号)']){
      const detail='Ace (半人马 RGO) 击毁了 '+victim+' (BMPT-72 “终结者-2”)';
      const parsed=parseKillLine(detail)!;
      expect.soft(parsed.victim).toBe(victim);
      expect.soft(isSelfKill(parsed, 'Ace')).toBe(true);
      expect.soft(isSelfKill(parsed, 'Ace (次号)')).toBe(false);
      await (r.world as any).handleBattleEvent({kind:'kill',total:3,streak:1,detail,victim:parsed.victim,victimRaw:parsed.victimRaw,snapshot:snap});
      const e=r.host.events.filter(e=>e.type==='wt.kill').at(-1)!;
      expect.soft(e.text).toContain(victim);
      expect.soft(e.text).toContain('BMPT-72 “终结者-2”');
      expect.soft(e.text).not.toContain('IS-2 No.402');
      expect.soft(e.meta?.feedText).toBe(detail);
    }
  }finally{await r.cleanup();}
});

it('车型括号按整段识别，比较同一行冲突时不拼接另一个对手',async()=>{
  const r=rig(); try{
    await r.world.start(r.host);
    const detail='Ace (半人马 RGO) 击毁了 Pilot#2 (Type 90 (B) “Fuji”)';
    await (r.world as any).handleBattleEvent({kind:'kill',total:1,streak:1,detail,victim:'Pilot#2',victimRaw:'Pilot#2 (Type 90 (B) “Fuji”)',snapshot:snap});
    expect.soft(r.host.events.filter(e=>e.type==='wt.kill').at(-1)?.text).toContain('Type 90 (B) “Fuji”');
    await (r.world as any).handleBattleEvent({kind:'kill',total:2,streak:1,detail,victim:'Another Joe',victimRaw:'Another Joe (T-80U-E1)',snapshot:snap});
    const e=r.host.events.filter(e=>e.type==='wt.kill').at(-1)!;
    expect.soft(e.text).not.toMatch(/Pilot#2|Another Joe|T-80U/);
    expect.soft(e.meta?.feedText).toBe(detail);
  }finally{await r.cleanup();}
});

it.each(['模板','人格'] as const)('同一地图由 %s 档按文案详略选内容，保留未知与完整句子',async(style)=>{
  const r=rig(style);try{
    await r.world.start(r.host);
    const v=r.world as any;
    const watcher={refresh:async()=>snap,online_now:true,observedBattleKnown:true,observedInBattleNow:true,matchEpoch:7};
    v.ensureBattle=()=>({watcher});v.isCurrentBattle=()=>true;
    const result:Record<string,string>={};
    for(const mode of ['full','key','brief','custom'] as const){
      r.cfg.broadcastLength=mode; r.cfg.broadcastMaxChars=mode==='custom'?45:0;
      await v.commentaryOnce();
      const e=r.host.events.filter(e=>e.type==='wt.commentary').at(-1)!;
      result[mode]=String(e.meta?.displayText);
    }
    expect.soft(result.full).toContain('按控点暂占优');
    expect.soft(result.full).toContain('A 点');
    expect.soft(result.full).toContain('C 点');
    expect.soft(result.full.length).toBeGreaterThan(result.key.length);
    expect.soft(result.key.length).toBeGreaterThan(result.brief.length);
    expect.soft(result.custom.length).toBeLessThanOrEqual(45);
    expect.soft(result.full).not.toMatch(/\d+\s*敌|\d+\s*友/);
  }finally{await r.cleanup();}
});
