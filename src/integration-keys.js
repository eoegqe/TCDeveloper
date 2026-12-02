import { recordDeveloperApiRequest } from "./api-usage.js";
const sha256 = async value => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value))),byte=>byte.toString(16).padStart(2,"0")).join("");
const endpoint = "/api/v1/releases";

export async function readIntegrationReleases(request,env,json,ctx) {
  if (request.method !== "GET") return json({error:"method_not_allowed"},405);
  const startedAt = performance.now();
  const header = request.headers.get("authorization") || "";
  const match = /^Bearer (tcapi_[A-Za-z0-9_-]{43})$/.exec(header);
  if (!match) return json({error:"invalid_key"},401);
  const key = await env.TC.prepare("SELECT client_id FROM tcdev_api_keys WHERE key_hash=? AND (expires_at IS NULL OR expires_at>?)").bind(await sha256(match[1]),new Date().toISOString()).first();
  if (!key) return json({error:"invalid_key"},401);
  const releases = await env.TC.prepare("SELECT version,notes,created_at FROM tcdev_app_releases WHERE client_id=? ORDER BY created_at DESC LIMIT 100").bind(key.client_id).all();
  const response = json({releases:releases.results || []});
  const metric = recordDeveloperApiRequest(env,key.client_id,endpoint,response,startedAt);
  if (ctx) ctx.waitUntil(metric);
  else await metric;
  return response;
}

export async function integrationKeys(request,db,clientId,json,random) {
  if (request.method === "GET") {
    const current = await db.prepare("SELECT created_at FROM tcdev_api_keys WHERE client_id=? AND expires_at IS NULL").bind(clientId).first();
    return json({current});
  }
  if (request.method === "DELETE") {
    await db.prepare("DELETE FROM tcdev_api_keys WHERE client_id=?").bind(clientId).run();
    return json({success:true});
  }
  if (request.method !== "POST") return json({error:"method_not_allowed"},405);
  const token = "tcapi_" + random(32);
  const now = new Date();
  const createdAt = now.toISOString();
  const graceUntil = new Date(now.getTime()+10*60*1000).toISOString();
  const results = await db.batch([
    db.prepare("DELETE FROM tcdev_api_keys WHERE client_id=? AND expires_at IS NOT NULL").bind(clientId),
    db.prepare("UPDATE tcdev_api_keys SET expires_at=? WHERE client_id=? AND expires_at IS NULL").bind(graceUntil,clientId),
    db.prepare("INSERT INTO tcdev_api_keys(client_id,key_hash,created_at) VALUES(?,?,?)").bind(clientId,await sha256(token),createdAt)
  ]);
  return json({token,created_at:createdAt,previous_expires_at:results[1].meta.changes ? graceUntil : null},201);
}
