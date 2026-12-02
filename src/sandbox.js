const encode = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,"");
const digest = async value => encode(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value)));

export async function sandbox(request, db, appId, json, random) {
  if (request.method === "GET") {
    const rows = await db.prepare("SELECT id,username FROM tcdev_sandbox_accounts WHERE client_id=? ORDER BY username LIMIT 50").bind(appId).all();
    return json({ accounts: rows.results || [] });
  }
  if (request.method !== "POST") return json({error:"method_not_allowed"},405);
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return json({ error: "invalid_json" }, 400);

  if (body.action === "create") {
    const username = typeof body.username === "string" ? body.username.trim().toLowerCase() : "";
    if (!/^[a-z0-9][a-z0-9_-]{1,31}$/.test(username)) return json({error:"invalid_username",message:"Use 2–32 letters, numbers, dashes, or underscores."},400);
    const id = "test_" + random(18);
    const result = await db.prepare("INSERT OR IGNORE INTO tcdev_sandbox_accounts(id,client_id,username) SELECT ?,?,? WHERE (SELECT count(*) FROM tcdev_sandbox_accounts WHERE client_id=?)<50").bind(id,appId,username,appId).run();
    return result.meta.changes ? json({ account: {id,username} },201) : json({error:"account_conflict",message:"That username is taken or the 50-account limit was reached."},409);
  }
  if (body.action === "delete") {
    if (typeof body.account_id !== "string") return json({error:"invalid_account"},400);
    const result = await db.prepare("DELETE FROM tcdev_sandbox_accounts WHERE id=? AND client_id=?").bind(body.account_id,appId).run();
    return result.meta.changes ? json({ success: true }) : json({error:"not_found"},404);
  }
  if (body.action === "authorize") {
    if (typeof body.account_id !== "string" || typeof body.challenge !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(body.challenge)) return json({error:"invalid_request"},400);
    const account = await db.prepare("SELECT id FROM tcdev_sandbox_accounts WHERE id=? AND client_id=?").bind(body.account_id,appId).first();
    if (!account) return json({error:"not_found"},404);
    if (body.outcome === "denied") return json({error:"access_denied"},403);
    const code = "test_" + random(32);
    const now = Date.now();
    await db.batch([
      db.prepare("DELETE FROM tcdev_sandbox_grants WHERE account_id=? AND expires_at<=?").bind(account.id,now),
      db.prepare("INSERT INTO tcdev_sandbox_grants(code_hash,account_id,challenge,expires_at) VALUES(?,?,?,?)").bind(await digest(code),account.id,body.challenge,now+(body.outcome==="expired"?0:120000))
    ]);
    return json({ code });
  }
  if (body.action === "exchange") {
    if (typeof body.code !== "string" || !/^test_[A-Za-z0-9_-]{43}$/.test(body.code) || typeof body.verifier !== "string" || !/^[A-Za-z0-9._~-]{43,128}$/.test(body.verifier)) return json({error:"invalid_grant"},400);
    const codeHash = await digest(body.code);
    const challenge = await digest(body.verifier);
    const grant = await db.prepare("DELETE FROM tcdev_sandbox_grants WHERE code_hash=? AND challenge=? AND expires_at>? AND account_id IN(SELECT id FROM tcdev_sandbox_accounts WHERE client_id=?) RETURNING account_id").bind(codeHash,challenge,Date.now(),appId).first();
    if (!grant) return json({error:"invalid_grant"},400);
    const account = await db.prepare("SELECT id,username FROM tcdev_sandbox_accounts WHERE id=? AND client_id=?").bind(grant.account_id,appId).first();
    if (!account) return json({error:"invalid_grant"},400);
    return json({ sandbox:true, profile:{sub:account.id,preferred_username:account.username} });
  }
  return json({error:"invalid_action"},400);
}
