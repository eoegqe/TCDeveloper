const utf8 = new TextEncoder();
const toHex = data => Array.from(new Uint8Array(data), byte => byte.toString(16).padStart(2,"0")).join("");
const hmac = async (secret, data) => {
  const key = await crypto.subtle.importKey("raw",utf8.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  return toHex(await crypto.subtle.sign("HMAC",key,utf8.encode(data)));
};

export function webhookUrl(raw) {
  if (typeof raw !== "string" || raw.length > 1000) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash || url.search) return null;
    if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(url.hostname)) return null;
    if (/\.(?:local|internal|localhost|test|invalid|example|home|lan|onion)$/.test(url.hostname)) return null;
    return url;
  } catch { return null; }
}

function publicAddress({type,data}) {
  if (type === 1) {
    const bytes = data.split(".").map(Number);
    if (bytes.length !== 4 || bytes.some(octet => !Number.isInteger(octet) || octet < 0 || octet > 255)) return false;
    const [a,b,c] = bytes;
    return !(a===0 || a===10 || a===127 || a>=224 || a===100&&b>=64&&b<=127 || a===169&&b===254 || a===172&&b>=16&&b<=31 || a===192&&(b===0||b===168||b===88&&c===99) || a===198&&(b===18||b===19||b===51&&c===100) || a===203&&b===0&&c===113);
  }
  if (type === 28) {
    const first = Number.parseInt(data.split(":")[0],16);
    return first>=0x2000 && first<=0x3fff && !(first===0x2001 || first===0x2002 || first===0x3fff);
  }
  return false;
}

async function dns(name,type) {
  const endpoint = new URL("https://cloudflare-dns.com/dns-query");
  endpoint.search = new URLSearchParams({name,type});
  const response = await fetch(endpoint,{headers:{accept:"application/dns-json"},redirect:"error",signal:AbortSignal.timeout(4000)});
  if (!response.ok) throw new Error("dns_unavailable");
  const parsed = await response.json();
  if (parsed.Status !== 0) return [];
  return parsed.Answer || [];
}

async function publicHost(name) {
  const records = (await Promise.all([dns(name,"A"),dns(name,"AAAA")])).flat().filter(record=>record.type===1||record.type===28);
  return records.length>0 && records.every(publicAddress);
}

export async function webhookSettings(request,env,clientId,json,random) {
  const db = env.TC;
  if (request.method === "GET") {
    const [hooks, history] = await Promise.all([
      db.prepare("SELECT id,url,challenge,verified_at FROM tcdev_webhooks WHERE client_id=? ORDER BY id").bind(clientId).all(),
      db.prepare("SELECT d.id,d.webhook_id,d.event,d.status,d.attempts,d.created_at,d.next_attempt,d.last_status FROM tcdev_webhook_deliveries d JOIN tcdev_webhooks h ON h.id=d.webhook_id WHERE h.client_id=? ORDER BY d.created_at DESC LIMIT 40").bind(clientId).all()
    ]);
    return json({webhooks:hooks.results || [],deliveries:history.results || []});
  }
  if (!env.TCDEV_WEBHOOK_SECRET) return json({error:"webhooks_unavailable",message:"Webhook delivery is temporarily unavailable."},503);
  const body = await request.json().catch(() => null);
  if (request.method === "POST" && body?.action === "register") {
    const endpoint = webhookUrl(body.url);
    if (!endpoint) return json({error:"invalid_webhook_url",message:"Enter a public HTTPS hostname and path on port 443."},400);
    const id = "wh_" + random(18);
    const challenge = "tcdev-webhook=" + random(24);
    const inserted = await db.prepare("INSERT OR IGNORE INTO tcdev_webhooks(id,client_id,url,challenge) SELECT ?,?,?,? WHERE (SELECT count(*) FROM tcdev_webhooks WHERE client_id=?)<3").bind(id,clientId,endpoint.href,challenge,clientId).run();
    return inserted.meta.changes ? json({webhook:{id,url:endpoint.href,challenge}},201) : json({error:"webhook_limit",message:"That endpoint already exists or the application has three webhooks."},409);
  }

  if (request.method === "POST" && body?.action === "retry") {
    if (typeof body.delivery_id !== "string") return json({error:"not_found"},404);
    const result = await db.prepare(
      "UPDATE tcdev_webhook_deliveries SET status='pending',next_attempt=?,attempts=0,claimed_until=0,manual_retries=manual_retries+1 WHERE id=? AND status='failed' AND manual_retries<3 AND webhook_id IN (SELECT id FROM tcdev_webhooks WHERE client_id=? AND verified_at IS NOT NULL)"
    ).bind(Date.now(),body.delivery_id,clientId).run();
    return result.meta.changes ? json({queued:true},202) : json({error:"retry_unavailable",message:"This delivery is unavailable or reached its manual retry limit."},409);
  }

  if (typeof body?.id !== "string") return json({error:"not_found"},404);
  const hook = await db.prepare("SELECT id,url,challenge,verified_at FROM tcdev_webhooks WHERE id=? AND client_id=?").bind(body.id,clientId).first();
  if (!hook) return json({error:"not_found"},404);
  if (request.method === "DELETE") {
    await db.prepare("DELETE FROM tcdev_webhooks WHERE id=? AND client_id=?").bind(hook.id,clientId).run();
    return json({success:true});
  }
  if (request.method !== "POST") return json({error:"method_not_allowed"},405);

  if (body.action === "verify") {
    const { hostname } = new URL(hook.url);
    try {
      const [records,publicDns] = await Promise.all([dns("_tcdev-webhook."+hostname,"TXT"),publicHost(hostname)]);
      if (!publicDns || !records.some(record=>record.type===16 && record.data.replace(/^"|"$/g,"")===hook.challenge)) {
        return json({error:"dns_verification_failed",message:"The public endpoint and required TXT record couldn't be verified."},400);
      }
    } catch {
      return json({error:"dns_unavailable",message:"The DNS check could not be completed. Try again."},503);
    }
    await db.prepare("UPDATE tcdev_webhooks SET verified_at=? WHERE id=? AND client_id=?").bind(new Date().toISOString(),hook.id,clientId).run();
    return json({secret:await hmac(env.TCDEV_WEBHOOK_SECRET,hook.id)});
  }

  if (body.action === "test" && hook.verified_at) {
    const queued = await queueDelivery(db,hook.id,"webhook.test",{client_id:clientId},random);
    return queued ? json({queued:true},202) : json({error:"delivery_limit"},429);
  }
  return json({error:"invalid_webhook_action"},400);
}

async function queueDelivery(db,hook,event,data,random) {
  const now = Date.now();
  const id = "whd_" + random(18);
  const payload = JSON.stringify({id,event,sent_at:new Date(now).toISOString(),data});
  const result = await db.prepare(
    "INSERT INTO tcdev_webhook_deliveries(id,webhook_id,event,payload,created_at,next_attempt) SELECT ?,?,?,?,?,? WHERE (SELECT count(*) FROM tcdev_webhook_deliveries WHERE webhook_id=? AND created_at>=?)<60"
  ).bind(id,hook,event,payload,now,now,hook,now-60*60*1000).run();
  return Boolean(result.meta.changes);
}

export async function webhookCron(env) {
  if (!env.TCDEV_WEBHOOK_SECRET) return;
  const now = Date.now();
  const rows = await env.TC.prepare(
    "SELECT d.id FROM tcdev_webhook_deliveries d JOIN tcdev_webhooks h ON h.id=d.webhook_id WHERE d.status='pending' AND d.next_attempt<=? AND d.claimed_until<=? AND h.verified_at IS NOT NULL ORDER BY d.next_attempt LIMIT 8"
  ).bind(now,now).all();
  await Promise.all((rows.results || []).map(async ({id}) => {
    const claimUntil = now+60000;
    const delivery = await env.TC.prepare("UPDATE tcdev_webhook_deliveries SET claimed_until=? WHERE id=? AND status='pending' AND claimed_until<=? RETURNING webhook_id,event,payload,attempts").bind(claimUntil,id,now).first();
    if (!delivery) return;
    const hook = await env.TC.prepare("SELECT id,url,challenge FROM tcdev_webhooks WHERE id=? AND verified_at IS NOT NULL").bind(delivery.webhook_id).first();
    if (!hook) return;
    const endpoint = webhookUrl(hook.url);
    let status = null;
    try {
      if (endpoint) {
        const [allowed, records] = await Promise.all([publicHost(endpoint.hostname),dns("_tcdev-webhook."+endpoint.hostname,"TXT")]);
        if (allowed && records.some(record=>record.type===16 && record.data.replace(/^"|"$/g,"")===hook.challenge)) {
          const timestamp = Math.floor(Date.now()/1000);
          const signature = await hmac(await hmac(env.TCDEV_WEBHOOK_SECRET,hook.id),timestamp+"."+delivery.payload);
          const response = await fetch(endpoint.href,{
            method:"POST",body:delivery.payload,redirect:"manual",signal:AbortSignal.timeout(6000),
            headers:{"content-type":"application/json","tc-webhook-event":delivery.event,"tc-webhook-id":id,"tc-webhook-timestamp":String(timestamp),"tc-webhook-signature":"v1="+signature}
          });
          status = response.status;
          if (response.body) await response.body.cancel().catch(()=>{});
        }
      }
    } catch { /* Record the failed attempt and retry. */ }
    const attempts = delivery.attempts+1;
    const succeeded = status>=200&&status<300;
    const nextAttempt = now+Math.min(3600000,60000*2**(attempts-1));
    await env.TC.prepare("UPDATE tcdev_webhook_deliveries SET status=?,attempts=?,last_status=?,next_attempt=?,claimed_until=0 WHERE id=? AND claimed_until=?")
      .bind(succeeded?"delivered":attempts>=6?"failed":"pending",attempts,status,nextAttempt,id,claimUntil).run();
  }));

}
