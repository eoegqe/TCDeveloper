import { webhookCron } from "./webhooks.js";
import { readIntegrationReleases } from "./integration-keys.js";
import { workspace } from "./workspace.js";

const json = (data, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
const CHATGPT_PLUGIN_REDIRECT="https://chatgpt.com/connector_platform_oauth_redirect";
const inferType=(redirects,declared)=>redirects.includes(CHATGPT_PLUGIN_REDIRECT)||declared==="plugin"?"plugin":"application";
const PORTAL_CLIENT_ID = "tc_xq5ek4egujLE8Xsnt-MF03iQvxSIaWfc";
const random = (length = 24) => {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
};

async function authenticate(request, env) {
  const header = request.headers.get("Authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token || token.length > 2048) return { response: json({ error: "not_authenticated", message: "Sign in with TC to continue." }, 401) };
  try {
    const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token)));
    const tokenHash = btoa(String.fromCharCode(...bytes)).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,"");
    const identity = await env.TC.prepare("SELECT u.id,u.username FROM oauth_tokens t JOIN users u ON u.id=t.user_id WHERE t.token_hash=? AND t.client_id=? AND t.revoked_at IS NULL AND t.expires_at>? AND u.status='active'").bind(tokenHash,PORTAL_CLIENT_ID,new Date().toISOString()).first();
    if (!identity) return { response: json({ error: "invalid_session", message: "Sign in to TC Developer again." }, 401) };
    return { user: { id: String(identity.id), username: identity.username } };
  } catch {
    return { response: json({ error: "accounts_unavailable", message: "TC Accounts could not be reached. Try again shortly." }, 503) };
  }
}

function validateRedirects(values) {
  if (!Array.isArray(values) || values.length < 1 || values.length > 10) return null;
  const unique = [...new Set(values.map(value => typeof value === "string" ? value.trim() : ""))];
  if (unique.some(value => !value || value.length > 2048)) return null;
  for (const value of unique) {
    try {
      const url = new URL(value);
      const local = ["http:", "https:"].includes(url.protocol) && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
      const web = url.protocol === "https:" && !url.username && !url.password;
      const tac = url.protocol === "tac:" && url.hostname === "oauth" && url.pathname === "/callback" && !url.search;
      const eggs = url.protocol === "eggsys:" && url.hostname === "spotify-callback" && !url.pathname;
      const tc = url.protocol === "tc:" && url.hostname === "oauth" && url.pathname === "/callback" && !url.search;
      if ((!local && !web && !tac && !eggs && !tc) || url.username || url.password || url.hash) return null;
    } catch { return null; }
  }
  return unique;
}

function validateBody(body) {
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const redirects = validateRedirects(body?.redirect_uris);
  const scopes = Array.isArray(body?.scopes) ? [...new Set(body.scopes)] : [];
  if (name.length < 2 || name.length > 80) return { error: "Application name must be between 2 and 80 characters." };
  if (!redirects) return { error: "Add 1–10 valid redirect URIs. Production URLs must use HTTPS." };
  const allowedScopes = ["profile","email","profile.read","profile.write","profile.bio.read","profile.avatar.read","profile.banner.read","profile.display_name.read","profile.username.read","account.id.read","account.created_at.read","account.status.read","account.verified.read","account.email.read","account.locale.read","account.preferences.read","account.preferences.write"];
  if (!scopes.length || scopes.some(scope => typeof scope !== "string" || !allowedScopes.includes(scope))) return { error: "Select at least one supported permission." };
  return { value: { name, redirects, scopes, app_type: inferType(redirects,body?.app_type) } };
}

async function apps(request, env, user) {
  if (request.method === "GET") {
    const result = await env.TC.prepare(
      "SELECT c.client_id,c.name,c.redirect_uris_json,c.scopes_json,c.created_at,e.stage,CASE WHEN c.owner_user_id=? THEN NULL ELSE member.role END AS collaborator_role,COALESCE(m.app_type,'application') AS app_type,COALESCE(m.verified,0) AS verified FROM oauth_clients c LEFT JOIN oauth_client_metadata m ON m.client_id=c.client_id LEFT JOIN tcdev_environments e ON e.client_id=c.client_id LEFT JOIN tcdev_collaborators member ON member.client_id=c.client_id AND member.user_id=? WHERE (c.owner_user_id=? OR member.user_id IS NOT NULL) AND c.client_id!=? ORDER BY c.created_at DESC"
    ).bind(user.id, user.id, user.id, PORTAL_CLIENT_ID).all();
    return json({ apps: (result.results || []).map(row => ({
      client_id: row.client_id,
      name: row.name,
      redirect_uris: row.collaborator_role ? [] : JSON.parse(row.redirect_uris_json || "[]"),
      scopes: row.collaborator_role ? [] : JSON.parse(row.scopes_json || '["profile"]'),
      app_type: row.app_type, verified: Number(row.verified)===1,
      created_at: row.created_at, stage: row.stage, collaborator_role: row.collaborator_role
    })) });
  }
  if (request.method === "POST") {
    let body;
    try { body = await request.json(); } catch { return json({ error: "invalid_json" }, 400); }
    const parsed = validateBody(body);
    if (parsed.error) return json({ error: "invalid_application", message: parsed.error }, 400);
    const clientId = "tc_" + random(24);
    const createdAt = new Date().toISOString();
    try {
      await env.TC.prepare(
        "INSERT INTO oauth_clients (client_id, owner_user_id, name, redirect_uris_json, scopes_json, created_at) VALUES (?, ?, ?, ?, ?, ?)"
      ).bind(clientId, user.id, parsed.value.name, JSON.stringify(parsed.value.redirects), JSON.stringify(parsed.value.scopes), createdAt).run();
      await env.TC.prepare("INSERT INTO oauth_client_metadata(client_id,app_type) VALUES(?,?)").bind(clientId,parsed.value.app_type).run();
      return json({ app: { client_id: clientId, name: parsed.value.name, redirect_uris: parsed.value.redirects, scopes: parsed.value.scopes,app_type:parsed.value.app_type,verified:false, created_at: createdAt } }, 201);
    } catch (error) {
      console.error("TC Developer app registration failed:", String(error?.message || error));
      return json({ error: "registration_failed", message: "The application could not be registered. Confirm the TC Accounts OAuth migration is applied." }, 503);
    }
  }
  return json({ error: "method_not_allowed" }, 405);
}

async function appDetail(request, env, user, clientId) {
  if (!clientId || clientId === PORTAL_CLIENT_ID) return json({ error: "not_found" }, 404);
  if (request.method === "DELETE") {
    const result = await env.TC.prepare("DELETE FROM oauth_clients WHERE client_id = ? AND owner_user_id = ?").bind(clientId, user.id).run();
    return result.meta?.changes ? json({ success: true }) : json({ error: "not_found", message: "Application not found in your workspace." }, 404);
  }
  if (request.method === "PUT") {
    let body;
    try { body = await request.json(); } catch { return json({ error: "invalid_json" }, 400); }
    const parsed = validateBody(body);
    if (parsed.error) return json({ error: "invalid_application", message: parsed.error }, 400);
    const result = await env.TC.prepare(
      "UPDATE oauth_clients SET name = ?, redirect_uris_json = ?, scopes_json = ? WHERE client_id = ? AND owner_user_id = ?"
    ).bind(parsed.value.name, JSON.stringify(parsed.value.redirects), JSON.stringify(parsed.value.scopes), clientId, user.id).run();
    if (!result.meta?.changes) return json({ error: "not_found", message: "Application not found in your workspace." }, 404);
    // Changing an app resets verification for staff re-review.
    await env.TC.prepare("INSERT INTO oauth_client_metadata(client_id,app_type,verified,verified_by,verified_at) VALUES(?,?,0,NULL,NULL) ON CONFLICT(client_id) DO UPDATE SET app_type=excluded.app_type,verified=0,verified_by=NULL,verified_at=NULL").bind(clientId,parsed.value.app_type).run();
    const row = await env.TC.prepare("SELECT c.created_at,e.stage FROM oauth_clients c LEFT JOIN tcdev_environments e ON e.client_id=c.client_id WHERE c.client_id = ? AND c.owner_user_id = ?").bind(clientId, user.id).first();
    return json({ app: { client_id: clientId, name: parsed.value.name, redirect_uris: parsed.value.redirects, scopes: parsed.value.scopes,app_type:parsed.value.app_type,verified:false, created_at: row?.created_at || null, stage: row?.stage || null } });
  }
  return json({ error: "method_not_allowed" }, 405);
}

async function verifyApps(request,env,user,clientId){
  const actor=await env.TC.prepare("SELECT role,status FROM users WHERE id=?").bind(user.id).first();
  if(!actor||actor.status!=="active"||Number(actor.role)<3)return json({error:"staff_only",message:"TC Admin role or higher is required."},403);
  if(!clientId && request.method==="GET"){
    const rows=await env.TC.prepare("SELECT c.client_id,c.name,c.owner_user_id,c.redirect_uris_json,COALESCE(m.app_type,'application') AS app_type,COALESCE(m.verified,0) AS verified,m.verified_by,m.verified_at FROM oauth_clients c LEFT JOIN oauth_client_metadata m ON m.client_id=c.client_id ORDER BY c.created_at DESC LIMIT 100").all();
    return json({apps:(rows.results||[]).map(a=>({...a,verified:Number(a.verified)===1,redirect_uris:JSON.parse(a.redirect_uris_json||"[]")}))});
  }
  if(clientId && request.method==="PATCH"){
    let b;try{b=await request.json()}catch{return json({error:"invalid_json"},400)}
    if(typeof b?.verified!=="boolean")return json({error:"invalid_verification_value"},400);
    const app=await env.TC.prepare("SELECT client_id,redirect_uris_json FROM oauth_clients WHERE client_id=?").bind(clientId).first();
    if(!app)return json({error:"not_found"},404);
    const redirects=JSON.parse(app.redirect_uris_json||"[]"),type=inferType(redirects,null),now=new Date().toISOString();
    await env.TC.prepare("INSERT INTO oauth_client_metadata(client_id,app_type,verified,verified_by,verified_at) VALUES(?,?,?,?,?) ON CONFLICT(client_id) DO UPDATE SET verified=excluded.verified,verified_by=excluded.verified_by,verified_at=excluded.verified_at").bind(clientId,type,b.verified?1:0,b.verified?user.id:null,b.verified?now:null).run();
    return json({success:true,client_id:clientId,verified:b.verified});
  }
  return json({error:"method_not_allowed"},405);
}

export default {
  scheduled(controller,env,ctx) {
    if (controller?.cron === "0 3 * * *") {
      const now = Date.now();
      ctx.waitUntil(env.TC.batch([
        env.TC.prepare("DELETE FROM tcdev_webhook_deliveries WHERE created_at<? AND status!='pending'").bind(now-30*86400000),
        env.TC.prepare("DELETE FROM tcdev_api_usage WHERE day<date('now','-90 days')"),
        env.TC.prepare("DELETE FROM tcdev_sandbox_grants WHERE expires_at<=?").bind(now),
        env.TC.prepare("DELETE FROM tcdev_collaborator_invites WHERE expires_at<=?").bind(now)
      ]));
    } else {
      ctx.waitUntil(webhookCron(env));
    }
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/api/health" && request.method === "GET") return json({ status: "ok", service: "tcdeveloper" });
    if (url.pathname.startsWith("/api/")) {
      if (url.pathname === "/api/v1/releases") {
        try { return await readIntegrationReleases(request,env,json,ctx); }
        catch (error) { console.error("TC Developer releases error:", error?.name || "Error"); return json({error:"internal_error"},500); }
      }
      const auth = url.pathname === "/api/directory" ? {} : await authenticate(request, env);
      if (auth.response) return auth.response;
      try {
        const managed = await workspace(request, env, url, auth.user, json, { portalClientId: PORTAL_CLIENT_ID, validateBody, random });
        if (managed) return managed;
        if (url.pathname === "/api/verification") return await verifyApps(request,env,auth.user,null);
        if (url.pathname.startsWith("/api/verification/")) return await verifyApps(request,env,auth.user,decodeURIComponent(url.pathname.slice("/api/verification/".length)));
        if (url.pathname === "/api/apps") return await apps(request, env, auth.user);
        if (url.pathname.startsWith("/api/apps/")) {
          const clientId = decodeURIComponent(url.pathname.slice("/api/apps/".length));
          return await appDetail(request, env, auth.user, clientId);
        }
        return json({ error: "not_found" }, 404);
      } catch (error) {
        console.error("TC Developer API error:", String(error?.message || error));
        return json({ error: "internal_error", message: "The request could not be completed." }, 500);
      }
    }
    return env.ASSETS.fetch(request);
  }
};

