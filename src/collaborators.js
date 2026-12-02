const allowedRoles = ["viewer","release_editor"];
const digest = async value => {
  const bytes = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,"0")).join("");
};

export async function collaborationInvite(request,db,user,json) {
  if (request.method !== "POST") return json({error:"method_not_allowed"},405);
  const { token } = await request.json().catch(() => null) || {};
  if (typeof token !== "string" || !/^invite_[A-Za-z0-9_-]{43}$/.test(token)) return json({error:"invalid_invitation"},400);
  const hash = await digest(token);
  const now = Date.now();
  const results = await db.batch([
    db.prepare("INSERT OR IGNORE INTO tcdev_collaborators(client_id,user_id,role) SELECT i.client_id,?,i.role FROM tcdev_collaborator_invites i JOIN oauth_clients c ON c.client_id=i.client_id WHERE i.token_hash=? AND i.expires_at>? AND c.owner_user_id!=?").bind(user.id,hash,now,user.id),
    db.prepare("DELETE FROM tcdev_collaborator_invites WHERE token_hash=? AND changes()>0").bind(hash)
  ]);
  return results[0].meta.changes ? json({success:true}) : json({error:"invalid_invitation",message:"The invitation expired, was used, or you already collaborate on this application."},409);
}

export async function collaborators(request,db,clientId,json,random) {
  if (request.method === "GET") {
    const rows = await db.prepare("SELECT u.username, m.user_id, m.role FROM tcdev_collaborators m JOIN users u ON u.id=m.user_id WHERE m.client_id=? ORDER BY u.username").bind(clientId).all();
    return json({members:rows.results || []});
  }
  const body = await request.json().catch(() => null);
  if (request.method === "DELETE") {
    if (!/^\d+$/.test(String(body?.user_id || ""))) return json({error:"invalid_collaborator"},400);
    await db.prepare("DELETE FROM tcdev_collaborators WHERE client_id=? AND user_id=?").bind(clientId,body.user_id).run();
    return json({success:true});
  }
  if (request.method !== "POST") return json({error:"method_not_allowed"},405);
  if (!allowedRoles.includes(body?.role)) return json({ error:"invalid_role" },400);
  const token = "invite_" + random(32);
  const expiresAt = Date.now()+60*60*1000;
  const result = await db.batch([
    db.prepare("DELETE FROM tcdev_collaborator_invites WHERE client_id=? AND expires_at<=?").bind(clientId,Date.now()),
    db.prepare("INSERT INTO tcdev_collaborator_invites(token_hash,client_id,role,expires_at) SELECT ?,?,?,? WHERE (SELECT count(*) FROM tcdev_collaborator_invites WHERE client_id=?)<20").bind(await digest(token),clientId,body.role,expiresAt,clientId)
  ]);
  if (!result[1].meta.changes) return json({error:"invitation_limit",message:"This application has 20 pending invitations."},409);
  return json({token,expires_at:new Date(expiresAt).toISOString()},201);
}
