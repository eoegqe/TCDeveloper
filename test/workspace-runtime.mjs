import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/worker.js';
const sqlite = new DatabaseSync(':memory:');
sqlite.exec(`
CREATE TABLE users(id INTEGER PRIMARY KEY,username TEXT,status TEXT,role INT);
CREATE TABLE oauth_clients(client_id TEXT PRIMARY KEY,owner_user_id TEXT,name TEXT,redirect_uris_json TEXT,scopes_json TEXT,created_at TEXT,FOREIGN KEY(owner_user_id) REFERENCES users(id) ON DELETE CASCADE);
CREATE TABLE oauth_tokens(token_hash TEXT PRIMARY KEY,client_id TEXT,user_id TEXT,scope TEXT,expires_at TEXT,revoked_at TEXT);
CREATE TABLE oauth_client_metadata(client_id TEXT PRIMARY KEY REFERENCES oauth_clients(client_id) ON DELETE CASCADE,app_type TEXT,verified INT,verified_at TEXT,verified_by TEXT);
INSERT INTO users VALUES(1,'owner','active',1),(2,'collab','active',1),(3,'outsider','active',1);
`);
sqlite.exec(readFileSync(new URL('../migrations/0001_dev_workspace.sql',import.meta.url),'utf8'));
for (const file of ['0002_api_keys.sql','0003_webhooks.sql']) sqlite.exec(readFileSync(new URL('../migrations/'+file,import.meta.url),'utf8'));
const hash = value => createHash('sha256').update(value).digest('base64url');
const portal = 'tc_xq5ek4egujLE8Xsnt-MF03iQvxSIaWfc';
for(const [name,uid,client] of [['owner',1,portal],['collab',2,portal],['outsider',3,portal],['wrong-audience',1,'external']]){
  sqlite.prepare('INSERT INTO oauth_tokens VALUES(?,?,?,?,?,NULL)').run(hash(name),client,String(uid),'profile',new Date(Date.now()+60000).toISOString());
}
const db = {
  prepare(sql) {
    return {bind(...values) {
      const stmt = sqlite.prepare(sql);
      return {first: async ()=>stmt.get(...values) ?? null, all: async()=>({results:stmt.all(...values)}), run:async()=>({meta:stmt.run(...values)})};
    }};
  },
  async batch(actions) {sqlite.exec('BEGIN');try {const result=[];for(const action of actions)result.push(await action.run());sqlite.exec('COMMIT');return result;}catch(error){sqlite.exec('ROLLBACK');throw error;}}
};
async function call(path,method='GET',token='owner',body,status=200) {
  const r = await worker.fetch(new Request('https://dev.theegget.com'+path,{method,headers:token?{authorization:'Bearer '+token}:{},body:body===undefined?undefined:JSON.stringify(body)}),{TC:db,TCDEV_WEBHOOK_SECRET:'unit-signing-key'});
  assert.equal(r.status,status,await r.clone().text());
  return r.json();
}
const app = {name:'Tester',redirect_uris:['https://example.org/callback'],scopes:['profile']};
const reg = await call('/api/apps','POST','owner',app,201);
const route = '/api/apps/'+reg.app.client_id;
await call('/api/apps','GET','wrong-audience',undefined,401);
await call(route+'/directory','PUT','outsider',{description:'Not mine'},404);
await call(route+'/directory','PUT','owner',{description:'A public listing'});
const publicList=await call('/api/directory?q=public','GET',null);
assert.deepEqual(Object.keys(publicList.apps[0]).sort(),['app_type','client_id','description','name','verified']);
await call(route+'/changelog','POST','owner',{version:'1.0.0',notes:'Shipped'},201);
await call(route+'/changelog','POST','owner',{version:'1.0.0',notes:'Duplicated'},409);
const env = await call(route+'/environments','POST','owner',{...app,name:'Tester QA',stage:'testing'},201);
assert.ok((await call('/api/apps')).apps.some(row=>row.client_id===env.environment.client_id&&row.stage==='testing'));
const invite = await call(route+'/collaborators','POST','owner',{role:'viewer'},201);
await call('/api/collaborator-invites','POST','collab',{token:invite.token});
await call('/api/collaborator-invites','POST','outsider',{token:invite.token},409);
const shared = (await call('/api/apps','GET','collab')).apps[0];
assert.deepEqual(shared.redirect_uris,[]);
assert.deepEqual(shared.scopes,[]);
await call(route+'/changelog','GET','collab');
await call(route+'/changelog','POST','collab',{version:'1.0.1',notes:'Unauthorized'},404);
const test = await call(route+'/sandbox','POST','owner',{action:'create',username:'test_person'},201);
const verifier = 'V'.repeat(50);
const scenario = {action:'authorize',account_id:test.account.id,challenge:hash(verifier)};
await call(route+'/sandbox','POST','owner',{...scenario,outcome:'denied'},403);
const stale = await call(route+'/sandbox','POST','owner',{...scenario,outcome:'expired'});
await call(route+'/sandbox','POST','owner',{action:'exchange',code:stale.code,verifier},400);
const {code} = await call(route+'/sandbox','POST','owner',scenario);
await call(route+'/sandbox','POST','owner',{action:'exchange',code,verifier:'B'.repeat(50)},400);
assert.equal((await call(route+'/sandbox','POST','owner',{action:'exchange',code,verifier})).profile.preferred_username,'test_person');
await call(route+'/sandbox','POST','owner',{action:'exchange',code,verifier},400);
await call(route+'/analytics','GET','collab');
const {token:firstKey} = await call(route+'/keys','POST','owner',undefined,201);
const {token:secondKey,previous_expires_at:grace} = await call(route+'/keys','POST','owner',undefined,201);
assert.ok(grace);
assert.equal((await call('/api/v1/releases','GET',firstKey)).releases.length,1);
assert.equal((await call('/api/v1/releases','GET',secondKey)).releases.length,1);
assert.equal((await call(route+'/analytics','GET','owner')).endpoints[0].requests,2);
await call(route+'/keys','DELETE','owner');
await call('/api/v1/releases','GET',firstKey,undefined,401);
await call('/api/v1/releases','GET',secondKey,undefined,401);
await call(route+'/webhooks','POST','owner',{action:'register',url:'https://127.0.0.1/private'},400);
const {webhook} = await call(route+'/webhooks','POST','owner',{action:'register',url:'https://receiver.example.org/hooks'},201);
const originalFetch = globalThis.fetch;
let outgoing;
let webhookStatus = 503;
globalThis.fetch=async (input,options)=>{
  const url = new URL(input);
  if (url.hostname === 'cloudflare-dns.com') {
    const type = url.searchParams.get('type');
    const answer = type === 'TXT' ? [{type:16,data:'"'+webhook.challenge+'"'}] : type === 'A' ? [{type:1,data:'104.16.1.2'}] : [];
    return Response.json({Status:0,Answer:answer});
  }
  outgoing = options;
  return new Response(null,{status:webhookStatus});
};
try {
  const {secret} = await call(route+'/webhooks','POST','owner',{action:'verify',id:webhook.id});
  await call(route+'/changelog','POST','owner',{version:'1.0.2',notes:'Private release notes'},201);
  let wait;
  worker.scheduled(null,{TC:db,TCDEV_WEBHOOK_SECRET:'unit-signing-key'},{waitUntil:p=>wait=p});
  await wait;
  const pending = (await call(route+'/webhooks')).deliveries[0];
  assert.equal(pending.status,'pending');
  assert.equal(pending.attempts,1);
  assert.equal(pending.last_status,503);
  const event = JSON.parse(outgoing.body);
  assert.equal(event.id,outgoing.headers['tc-webhook-id']);
  assert.deepEqual(event.data,{client_id:reg.app.client_id,version:'1.0.2'});
  const {createHmac}=await import('node:crypto');
  const expected=createHmac('sha256',secret).update(outgoing.headers['tc-webhook-timestamp']+'.'+outgoing.body).digest('hex');
  assert.equal(outgoing.headers['tc-webhook-signature'],'v1='+expected);
  webhookStatus = 202;
  sqlite.prepare('UPDATE tcdev_webhook_deliveries SET next_attempt=0').run();
  worker.scheduled(null,{TC:db,TCDEV_WEBHOOK_SECRET:'unit-signing-key'},{waitUntil:p=>wait=p});
  await wait;
  const delivered = (await call(route+'/webhooks')).deliveries[0];
  assert.equal(delivered.status,'delivered');
  assert.equal(delivered.attempts,2);
} finally {globalThis.fetch=originalFetch;}
await call(route+'/collaborators','DELETE','owner',{user_id:2});
await call(route+'/changelog','GET','collab',undefined,404);
await call(route,'DELETE');
assert.equal((await call('/api/apps')).apps.length,0);
assert.equal((await call('/api/directory','GET',null)).apps.length,0);
console.log('Workspace routes passed: portal audience, directory, changelog, environments, collaborator restrictions and revocation, PKCE sandbox key rotation, signed webhook retry, and cascade cleanup');
