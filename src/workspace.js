import { webhookSettings } from "./webhooks.js";
import { integrationKeys } from "./integration-keys.js";
import { collaborationInvite, collaborators } from "./collaborators.js";
import { sandbox } from "./sandbox.js";

const methodNotAllowed = json => json({ error: "method_not_allowed" }, 405);
const forbidden = json => json({ error: "not_found" }, 404);

export async function workspace(request, env, url, user, json, helpers) {
  const db = env.TC;
  if (url.pathname === "/api/collaborator-invites") return collaborationInvite(request, db, user, json);
  if (url.pathname === "/api/directory") {
    if (request.method !== "GET") return methodNotAllowed(json);
    const query = (url.searchParams.get("q") || "").trim().slice(0, 80);
    const rows = await db.prepare(
      "SELECT c.client_id,c.name,d.description,COALESCE(m.app_type,'application') AS app_type,COALESCE(m.verified,0) AS verified FROM tcdev_app_directory d JOIN oauth_clients c ON c.client_id=d.client_id LEFT JOIN oauth_client_metadata m ON m.client_id=c.client_id WHERE instr(lower(c.name),lower(?))>0 OR instr(lower(d.description),lower(?))>0 ORDER BY c.name COLLATE NOCASE LIMIT 100"
    ).bind(query, query).all();
    return json({ apps: rows.results || [] });
  }

  const match = /^\/api\/apps\/([A-Za-z0-9_-]{1,100})\/(directory|changelog|environments|analytics|sandbox|collaborators|keys|webhooks)$/.exec(url.pathname);
  if (!match) return null;
  const [, id, feature] = match;
  if (id === helpers.portalClientId) return forbidden(json);
  const app = await db.prepare(
    "SELECT c.name,c.owner_user_id,e.stage,m.role FROM oauth_clients c LEFT JOIN tcdev_environments e ON e.client_id=c.client_id LEFT JOIN tcdev_collaborators m ON m.client_id=c.client_id AND m.user_id=? WHERE c.client_id=? AND (c.owner_user_id=? OR m.user_id IS NOT NULL)"
  ).bind(user.id, id, user.id).first();
  if (!app) return forbidden(json);
  const owner = String(app.owner_user_id) === user.id;
  if (!owner && !(feature === "analytics" && request.method === "GET") && !(feature === "changelog" && (request.method === "GET" || app.role === "release_editor" && request.method === "POST"))) return forbidden(json);
  if (feature === "webhooks") return webhookSettings(request,env,id,json,helpers.random);
  if (feature === "keys") return integrationKeys(request,db,id,json,helpers.random);
  if (feature === "collaborators") return collaborators(request,db,id,json,helpers.random);

  if (feature === "sandbox") return sandbox(request,db,id,json,helpers.random);

  if (feature === "analytics") {
    if(request.method !== "GET") return methodNotAllowed(json);
    const rows = await db.prepare(
      "SELECT endpoint,SUM(request_count) AS requests,SUM(CASE WHEN status BETWEEN 200 AND 299 THEN request_count ELSE 0 END) AS successes,SUM(CASE WHEN status>=400 THEN request_count ELSE 0 END) AS errors,ROUND(1.0*SUM(elapsed_ms)/SUM(request_count),1) AS average_ms FROM tcdev_api_usage WHERE client_id=? AND day>=date('now','-29 days') GROUP BY endpoint ORDER BY endpoint"
    ).bind(id).all();
    return json({ endpoints: rows.results || [] });
  }
  if (feature === "directory") {
    if (app.stage) return json({ error: "production_only" }, 400);
    if (request.method === "GET") {
      const listing = await db.prepare("SELECT description FROM tcdev_app_directory WHERE client_id=?").bind(id).first();
      return json({ listing });
    }
    if (request.method === "DELETE") {
      await db.prepare("DELETE FROM tcdev_app_directory WHERE client_id=?").bind(id).run();
      return json({ listing: null });
    }
    if (request.method !== "PUT") return methodNotAllowed(json);
  } else if (feature === "changelog" && request.method === "GET") {
    const releases = await db.prepare("SELECT version,notes,created_at FROM tcdev_app_releases WHERE client_id=? ORDER BY created_at DESC LIMIT 100").bind(id).all();
    return json({ releases: releases.results || [] });
  } else if (feature === "environments" && request.method === "GET") {
    if (app.stage) return json({ error: "production_only" }, 400);
    const rows = await db.prepare("SELECT stage,client_id FROM tcdev_environments WHERE parent_client_id=? ORDER BY stage").bind(id).all();
    return json({ environments: [{ stage:"production", client_id:id }, ...(rows.results || [])] });
  } else if (request.method !== "POST") {
    return methodNotAllowed(json);
  }

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "invalid_json" }, 400);
  if (feature === "directory") {
    const description = typeof body.description === "string" ? body.description.trim() : "";
    if (!description || description.length > 400) return json({ error: "invalid_description", message: "Enter a public description between 1 and 400 characters." }, 400);
    await db.prepare("INSERT INTO tcdev_app_directory(client_id,description) VALUES(?,?) ON CONFLICT(client_id) DO UPDATE SET description=excluded.description").bind(id, description).run();
    return json({ listing: { description } });
  }
  if (feature === "changelog") {
    const version = typeof body.version === "string" ? body.version.trim() : "";
    const notes = typeof body.notes === "string" ? body.notes.trim() : "";
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,39}$/.test(version) || !notes || notes.length > 4000) return json({ error: "invalid_release", message: "Enter a valid version and release notes of up to 4,000 characters." }, 400);
    const createdAt = new Date().toISOString();
    const result = await db.prepare("INSERT OR IGNORE INTO tcdev_app_releases(client_id,version,notes,created_at) VALUES(?,?,?,?)").bind(id, version, notes, createdAt).run();
    if (!result.meta.changes) return json({ error: "duplicate_release", message: "That version already has a changelog entry." }, 409);
    return json({ release: { version, notes, created_at: createdAt } }, 201);
  }
  if (app.stage || !["development","testing"].includes(body.stage)) return json({ error: "invalid_environment", message: "Choose development or testing for a production application." }, 400);
  const proposed = helpers.validateBody(body);
  if (proposed.error) return json({ error: "invalid_application", message: proposed.error }, 400);
  const { name, redirects, scopes, app_type } = proposed.value;
  const childId = "tc_" + helpers.random(24);
  const existing = await db.prepare("SELECT client_id FROM tcdev_environments WHERE parent_client_id=? AND stage=?").bind(id, body.stage).first();
  if (existing) return json({ error: "environment_exists", message: "This environment already has an OAuth application." }, 409);
  await db.batch([
    db.prepare("INSERT INTO oauth_clients(client_id,owner_user_id,name,redirect_uris_json,scopes_json,created_at) VALUES(?,?,?,?,?,?)").bind(childId,user.id,name,JSON.stringify(redirects),JSON.stringify(scopes),new Date().toISOString()),
    db.prepare("INSERT INTO oauth_client_metadata(client_id,app_type) VALUES(?,?)").bind(childId,app_type),
    db.prepare("INSERT INTO tcdev_environments(parent_client_id,stage,client_id) VALUES(?,?,?)").bind(id,body.stage,childId)
  ]);
  return json({ environment: { stage: body.stage, client_id: childId } }, 201);
}
