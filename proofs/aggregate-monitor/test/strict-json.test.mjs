import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const cli = fileURLToPath(new URL('../tools/compare-manual.mjs', import.meta.url));
const observation = {
  schema:'ldw.reputation.public-aggregate.v1', locationKey:'fictional-harbor-market',
  source:'google_business_profile_manual', state:'observed',
  observedAt:'2026-11-12T12:00:00Z', rating:4.33, reviewCount:16, unrepliedCount:null
};
const request = {previous:null,current:observation,asOf:'2026-11-12T13:00:00Z'};
const raw = JSON.stringify(request);
function invoke(input) {
  return spawnSync(process.execPath,[cli],{input,encoding:'utf8',timeout:4000,maxBuffer:65536,env:{PATH:process.env.PATH}});
}
function held(input) {
  const r = invoke(input);
  assert.equal(r.status,2);
  assert.equal(r.stdout,'');
  assert.equal(r.stderr,'AGGREGATE_INPUT_HOLD\n');
}
const source = '"source":"google_business_profile_manual"';
test('reject duplicate source regardless of ordering or equality',()=>{
  const api = '"source":"google_business_profile_official_api"';
  for (const pair of [api+','+source,source+','+api,source+','+source]) held(raw.replace(source,pair));
});
test('reject decoded equivalent member names',()=>{
  held(raw.replace(source,'"s\\u006furce":"google_business_profile_official_api",'+source));
});
test('reject duplicate observation state and duplicate root fields',()=>{
  held(raw.replace('"state":"observed"','"state":"not_authorized","state":"observed"'));
  held(raw.replace('"current":','"current":{},"current":'));
  held(raw.replace('"asOf":','"asOf":"2027-01-01T00:00:00Z","asOf":'));
});
test('reject nested duplicates and ignore structural characters within strings',()=>{
  held(raw.replace('"current":','"current":[{"a":1,"a":2}],"current":'));
  held(raw.replace(source,'"source":"a{[\\\"x\\\":2]}",'+source));
});
test('reject invalid UTF-8 and BOM without echo',()=>{
  const bad = raw.replace(source,'"source":"INVALID",'+source);
  const start = bad.indexOf('INVALID');
  held(Buffer.concat([Buffer.from(bad.slice(0,start)),Buffer.from([0xff]),Buffer.from(bad.slice(start+7))]));
  held(Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),Buffer.from(raw)]));
});
test('unique escaped names and repeated names in distinct objects remain valid',()=>{
  const base = invoke(raw);
  assert.equal(base.status,0,base.stderr);
  const escaped = invoke(raw.replace('"source"','"s\\u006furce"'));
  assert.equal(escaped.status,0,escaped.stderr);
  assert.equal(escaped.stdout,base.stdout);
  const pair = invoke(JSON.stringify({...request,previous:observation}));
  assert.equal(pair.status,0,pair.stderr);
  assert.equal(JSON.parse(pair.stdout).comparison,'IDENTICAL_OBSERVATION');
});
test('preserve API policy hold and redaction',()=>{
  const result = invoke(raw.replace('google_business_profile_manual','google_business_profile_official_api'));
  assert.equal(result.status,0,result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.coverage,'API_CONTENT_POLICY_HOLD');
  assert.equal(report.rating.current,null);
  assert.equal(report.reviewCount.current,null);
  assert.equal(report.currentObservedAt,null);
  assert.equal(report.customerDeliveryAuthorized,false);
});
test('retain exact byte cap',()=>{
  const bytes = Buffer.from(raw);
  const padding = Buffer.alloc(16384-bytes.length,0x20);
  assert.equal(invoke(Buffer.concat([bytes,padding])).status,0);
  held(Buffer.concat([bytes,padding,Buffer.from(' ')]));
});

// Substitute only the downstream comparator in a disposable copy. Production
// schema validation would otherwise reject U+FFFD and mask a nonfatal decoder.
test('strict UTF-8 rejects malformed bytes independently of schema validation', t=>{
  const dir = mkdtempSync(join(tmpdir(),'ldw-strict-utf8-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  mkdirSync(join(dir,'src'));
  mkdirSync(join(dir,'tools'));
  const isolated = join(dir,'tools','compare-manual.mjs');
  copyFileSync(cli,isolated);
  writeFileSync(join(dir,'src','aggregate-monitor.mjs'),
    'export function compareAggregateObservations(previous,current) { return {value:current.locationKey}; }\n');
  const marker = observation.locationKey;
  const offset = raw.indexOf(marker);
  assert.notEqual(offset,-1);
  const prefix = Buffer.from(raw.slice(0,offset));
  const suffix = Buffer.from(raw.slice(offset+marker.length));
  const call = bytes=>spawnSync(process.execPath,[isolated],{
    input:Buffer.concat([prefix,bytes,suffix]),encoding:'utf8',timeout:4000,maxBuffer:65536,
    env:{PATH:process.env.PATH}
  });
  const valid = call(Buffer.from('fictional-é'));
  assert.equal(valid.status,0,valid.stderr);
  assert.deepEqual(JSON.parse(valid.stdout),{value:'fictional-é'});
  for (const bytes of [[0xff],[0xc2],[0xc0,0xaf],[0xed,0xa0,0x80],[0xf4,0x90,0x80,0x80],[0x80]]) {
    const result = call(Buffer.from(bytes));
    assert.equal(result.status,2,`malformed bytes ${bytes.join(',')}`);
    assert.equal(result.stdout,'');
    assert.equal(result.stderr,'AGGREGATE_INPUT_HOLD\n');
  }
});
