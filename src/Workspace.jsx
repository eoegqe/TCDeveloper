import { useEffect, useState } from "react";

export function Directory({ api }) {
  const [query, setQuery] = useState("");
  const [apps, setApps] = useState([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    api("/api/directory?q=" + encodeURIComponent(query)).then(data => {
      if (active) { setApps(data.apps); setError(""); }
    }).catch(error => { if (active) setError(error.message); });
    return () => { active = false; };
  }, [api, query]);
  return <section className="panel" style={{ padding: 20 }}>
    <h2>Application directory</h2>
    <label className="field"><span>Search public applications</span><input value={query} onChange={event => setQuery(event.target.value)} maxLength={80} /></label>
    {error ? <p role="alert">{error}</p> : <ul className="recent-list">{apps.map(app => <li key={app.client_id} className="recent-row"><div className="recent-main"><strong>{app.name}{app.verified === 1 && " ✓"}</strong><span>{app.description}</span></div></li>)}</ul>}
    {!error && !apps.length && <p>No public applications found.</p>}
  </section>;
}

export function Workspace({ app, apps, api, token, refresh, scopes }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const base = "/api/apps/" + encodeURIComponent(app.client_id);
  const load = async () => {
    const results = await Promise.all([
      api(base + "/changelog", token),
      app.stage || app.collaborator_role ? null : api(base + "/directory", token),
      app.stage || app.collaborator_role ? null : api(base + "/environments", token),
      api(base + "/analytics", token)
    ]);
    return { releases: results[0].releases, listing: results[1]?.listing, environments: results[2]?.environments || [], analytics: results[3].endpoints };
  };
  useEffect(() => {
    let active = true;
    load().then(value => { if (active) setData(value); }).catch(error => { if (active) setError(error.message); });
    return () => { active = false; };
  }, [base, token]);

  async function submit(event, feature, method, getBody) {
    event.preventDefault();
    const form = event.currentTarget;
    const body = getBody?.(new FormData(form));
    setBusy(true);
    setError("");
    try {
      await api(base + "/" + feature, token, { method, ...(body && { body: JSON.stringify(body) }) });
      if (feature !== "directory") form.reset();
      setData(await load());
      if (feature === "environments") await refresh();
    } catch (error) {
      setError(error.message);
    } finally {
      setBusy(false);
    }
  }

  return <section className="panel" style={{ marginTop: 20, padding: 20 }}>
    <h2>{app.name}</h2>
    {error && <p role="alert">{error}</p>}
    {!data && !error && <p>Loading application settings…</p>}
    {data && <>
      <h3>API analytics</h3>
      <p>Last 30 days of attributable OAuth API requests.</p>
      {data.analytics.length ? <div className="table-wrap"><table><thead><tr><th>Endpoint</th><th>Requests</th><th>Success rate</th><th>Errors</th><th>Average latency</th></tr></thead><tbody>{data.analytics.map(row => <tr key={row.endpoint}><td>{row.endpoint}</td><td>{row.requests}</td><td>{(100 * row.successes / row.requests).toFixed(1)}%</td><td>{row.errors}</td><td>{row.average_ms} ms</td></tr>)}</tbody></table></div> : <p>No requests recorded.</p>}
      {!app.collaborator_role && <><Sandbox endpoint={base + "/sandbox"} api={api} token={token}/><Collaborators endpoint={base + "/collaborators"} api={api} token={token}/><IntegrationKeys endpoint={base + "/keys"} api={api} token={token}/><Webhooks endpoint={base + "/webhooks"} api={api} token={token}/></>}<h3>Application changelog</h3>
      {app.collaborator_role !== "viewer" && <form onSubmit={event => submit(event, "changelog", "POST", form => Object.fromEntries(form))}>
        <label className="field"><span>Version</span><input name="version" required maxLength={40} placeholder="1.0.0" /></label>
        <label className="field"><span>Release notes</span><textarea name="notes" required maxLength={4000} rows={3} /></label>
        <button className="button button-primary" disabled={busy}>Add release</button>
      </form>}
      <ul>{data.releases.map(release => <li key={release.version}><strong>{release.version}</strong> <time dateTime={release.created_at}>{new Date(release.created_at).toLocaleDateString()}</time><p style={{ whiteSpace: "pre-wrap" }}>{release.notes}</p></li>)}</ul>
      {!app.stage && !app.collaborator_role && <>
        <h3>Directory listing</h3>
        <form key={data.listing?.description || ""} onSubmit={event => submit(event, "directory", "PUT", form => Object.fromEntries(form))}>
          <label className="field"><span>Public description</span><textarea name="description" defaultValue={data.listing?.description || ""} required maxLength={400} /></label>
          <button className="button button-primary" disabled={busy}>{data.listing ? "Update listing" : "List application"}</button>
        </form>
        {data.listing && <form onSubmit={event => submit(event, "directory", "DELETE")}><button className="button button-secondary" disabled={busy}>Remove listing</button></form>}
        <h3>OAuth environments</h3>
        <ul>{data.environments.map(environment => <li key={environment.stage}>{environment.stage} <code>{environment.client_id}</code> {apps.find(item => item.client_id === environment.client_id)?.name}</li>)}</ul>
        {data.environments.length < 3 && <form onSubmit={event => submit(event, "environments", "POST", form => ({
          name: form.get("name"),
          stage: form.get("stage"),
          redirect_uris: form.get("redirect_uris").split("\n").map(uri => uri.trim()).filter(Boolean),
          scopes: form.getAll("scopes")
        }))}>
          <label className="field"><span>Environment</span><select name="stage">{["development", "testing"].filter(stage => !data.environments.some(item => item.stage === stage)).map(stage => <option key={stage}>{stage}</option>)}</select></label>
          <label className="field"><span>OAuth application name</span><input name="name" required minLength={2} maxLength={80} /></label>
          <label className="field"><span>Redirect URIs, one per line</span><textarea name="redirect_uris" required rows={3} /></label>
          <fieldset className="field"><legend>OAuth permissions</legend>{scopes.map(scope => <label key={scope.id}><input name="scopes" type="checkbox" value={scope.id} defaultChecked={scope.id === "profile"} /> {scope.label}</label>)}</fieldset>
          <button className="button button-primary" disabled={busy}>Create OAuth environment</button>
        </form>}
      </>}
    </>}
  </section>;
}

function Sandbox({ endpoint, api, token }) {
  const [accounts, setAccounts] = useState([]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("");
  const [outcome, setOutcome] = useState("approved");
  const read = () => api(endpoint,token);
  const post = body => api(endpoint,token,{method:"POST",body:JSON.stringify(body)});
  useEffect(() => {
    let active = true;
    read().then(data => { if(active) setAccounts(data.accounts); }).catch(error => { if(active) setResult(error.message); });
    return () => { active = false; };
  }, [endpoint, token]);
  async function run(operation) {
    setBusy(true);
    setResult("");
    try { await operation(); } catch (error) { setResult(error.message); } finally { setBusy(false); }
  }
  async function scenario(account) {
    const encode = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,"");
    const verifier = encode(crypto.getRandomValues(new Uint8Array(32)));
    const challenge = encode(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(verifier)));
    const { code } = await post({action:"authorize",account_id:account.id,challenge,outcome});
    const response = await post({action:"exchange",code,verifier:outcome==="wrong_verifier" ? encode(crypto.getRandomValues(new Uint8Array(32))) : verifier});
    setResult(JSON.stringify(response,null,2));
  }
  return <section>
    <h3>Developer sandbox</h3>
    <p>Create test identities and exercise approval, denial, expired grants, or a verifier mismatch. The sandbox returns a synthetic profile.</p>
    <form onSubmit={event => {
      event.preventDefault();
      const form = event.currentTarget;
      const username = new FormData(form).get("username");
      run(async () => { await post({action:"create",username}); setAccounts((await read()).accounts); form.reset(); });
    }}>
      <label className="field"><span>Test username</span><input name="username" required minLength={2} maxLength={32} /></label>
      <button className="button button-primary" disabled={busy}>Create test account</button>
    </form>
    <label className="field"><span>OAuth scenario</span><select value={outcome} onChange={event => setOutcome(event.target.value)}><option value="approved">Approved</option><option value="denied">Denied</option><option value="expired">Expired grant</option><option value="wrong_verifier">Verifier mismatch</option></select></label>
    <ul>{accounts.map(account => <li key={account.id}>{account.username} <button className="button button-secondary" disabled={busy} onClick={() => run(() => scenario(account))}>Run scenario</button> <button className="button button-secondary" disabled={busy} onClick={() => run(async () => { await post({action:"delete",account_id:account.id}); setAccounts((await read()).accounts); })}>Remove</button></li>)}</ul>
    {result && <pre role="status">{result}</pre>}
  </section>;
}

export function AcceptInvite({ api, token, refresh }) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  return <details style={{ marginBottom: 16 }}><summary>Accept a collaborator invitation</summary><form onSubmit={async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const invitation = new FormData(form).get("invitation").trim();
    setBusy(true);
    try {
      await api("/api/collaborator-invites", token, {method:"POST",body:JSON.stringify({token:invitation})});
      await refresh();
      form.reset();
      setMessage("Invitation accepted.");
    } catch (error) { setMessage(error.message); } finally { setBusy(false); }
  }}><label className="field"><span>Invitation code</span><input name="invitation" required autoComplete="off" /></label><button disabled={busy} className="button button-secondary">Accept invitation</button>{message && <p role="status">{message}</p>}</form></details>;
}

function Collaborators({ endpoint, api, token }) {
  const [members, setMembers] = useState([]);
  const [busy, setBusy] = useState(false);
  const [invitation, setInvitation] = useState(null);
  const [error, setError] = useState("");
  const read = () => api(endpoint,token);
  useEffect(() => {
    let active = true;
    read().then(data => { if(active) setMembers(data.members); }).catch(error => { if(active) setError(error.message); });
    return () => { active = false; };
  }, [endpoint,token]);
  async function update(method,body) {
    setBusy(true);
    setError("");
    try {
      const result = await api(endpoint,token,{method,body:JSON.stringify(body)});
      if (method==="POST") setInvitation(result);
      else setMembers((await read()).members);
    } catch(error) { setError(error.message); } finally { setBusy(false); }
  }
  return <section>
    <h3>Application collaborators</h3>
    <p>Viewers can read the changelog and analytics. Release editors can also publish changelog entries.</p>
    <form onSubmit={event => { event.preventDefault(); update("POST",Object.fromEntries(new FormData(event.currentTarget))); }}>
      <label className="field"><span>Permissions</span><select name="role"><option value="viewer">Viewer</option><option value="release_editor">Release editor</option></select></label>
      <button className="button button-secondary" disabled={busy}>Create invitation</button>
    </form>
    {invitation && <p>Share this one-time code with your collaborator before {new Date(invitation.expires_at).toLocaleTimeString()}. <code>{invitation.token}</code></p>}
    {error && <p role="alert">{error}</p>}
    <ul>{members.map(member => <li key={member.user_id}>{member.username} · {member.role.replace("_"," ")} <button className="button button-secondary" onClick={() => update("DELETE",{user_id:member.user_id})} disabled={busy}>Remove</button></li>)}</ul>
  </section>;
}

function IntegrationKeys({ endpoint, api, token }) {
  const [current, setCurrent] = useState(null);
  const [generated, setGenerated] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    api(endpoint,token).then(data => { if(active) setCurrent(data.current); }).catch(error => { if(active) setError(error.message); });
    return () => { active = false; };
  }, [endpoint,token]);
  async function update(method) {
    setBusy(true);
    setError("");
    try {
      const result = await api(endpoint,token,{method});
      setGenerated(method === "POST" ? result : null);
      setCurrent(method === "POST" ? result : null);
    } catch(error) { setError(error.message); } finally { setBusy(false); }
  }
  return <section>
    <h3>Integration API key</h3>
    <p>Use this application’s key as a bearer credential for <code>GET /api/v1/releases</code>. The key can only read this application’s changelog.</p>
    {current && <p>Current key created {new Date(current.created_at).toLocaleString()}.</p>}
    <button className="button button-secondary" onClick={() => update("POST")} disabled={busy}>{current ? "Rotate key" : "Create key"}</button>
    {current && <button className="button button-secondary" onClick={() => { if(window.confirm("Revoke all integration keys for this application?")) update("DELETE"); }} disabled={busy}>Revoke all keys</button>}
    {generated && <p>Copy the new integration key. It is shown once. <code>{generated.token}</code>{generated.previous_expires_at && <> The previous key expires at {new Date(generated.previous_expires_at).toLocaleTimeString()}.</>}</p>}
    {error && <p role="alert">{error}</p>}
  </section>;
}

function Webhooks({ endpoint, api, token }) {
  const [data, setData] = useState({webhooks:[],deliveries:[]});
  const [busy, setBusy] = useState(false);
  const [secret, setSecret] = useState("");
  const [message, setMessage] = useState("");
  const refresh = () => api(endpoint,token);
  useEffect(() => {
    let active = true;
    refresh().then(result => { if(active) setData(result); }).catch(error => { if(active) setMessage(error.message); });
    return () => { active = false; };
  }, [endpoint,token]);
  async function update(method,body) {
    setBusy(true);
    setMessage("");
    try {
      const result = await api(endpoint,token,{method,body:JSON.stringify(body)});
      if (result.secret) setSecret(result.secret);
      if (result.queued) setMessage("Delivery queued.");
      setData(await refresh());
    } catch(error) {setMessage(error.message);} finally {setBusy(false);}
  }
  return <section>
    <h3>Webhooks</h3>
    <p>Receive signed <code>release.created</code> events and test deliveries. Verify the <code>TC-Webhook-Signature</code> header with HMAC-SHA256 over the <code>TC-Webhook-Timestamp</code> value, a period, and the raw JSON body. Reject stale timestamps and deduplicate by <code>TC-Webhook-Id</code>.</p>
    <form onSubmit={event => { event.preventDefault(); update("POST",{action:"register",url:new FormData(event.currentTarget).get("url")}); }}>
      <label className="field"><span>Public HTTPS endpoint</span><input name="url" type="url" required maxLength={1000} /></label>
      <button className="button button-secondary" disabled={busy}>Register endpoint</button>
    </form>
    {secret && <p>Copy the signing secret for the endpoint you just verified. <code>{secret}</code> <button className="button button-secondary" onClick={()=>setSecret("")}>Hide key</button></p>}
    {message && <p role="status">{message}</p>}
    <ul>{data.webhooks.map(hook => <li key={hook.id}>
      <code>{hook.url}</code>
      <p>Add TXT record <code>_tcdev-webhook.{new URL(hook.url).hostname}</code> with value <code>{hook.challenge}</code>. Keep the record in place for deliveries.</p>
      <button className="button button-secondary" disabled={busy} onClick={() => update("POST",{action:"verify",id:hook.id})}>{hook.verified_at?"Verify again and show signing key":"Verify endpoint"}</button>
      {hook.verified_at && <button className="button button-secondary" disabled={busy} onClick={() => update("POST",{action:"test",id:hook.id})}>Send test</button>}
      <button className="button button-secondary" disabled={busy} onClick={() => {if(window.confirm("Remove this webhook and its delivery history?")) update("DELETE",{id:hook.id});}}>Remove webhook</button>
    </li>)}</ul>
    <h4>Delivery history</h4>
    <button className="button button-secondary" disabled={busy} onClick={() => refresh().then(setData).catch(error=>setMessage(error.message))}>Refresh deliveries</button>
    <ul>{data.deliveries.map(delivery=><li key={delivery.id}>{delivery.event} · {delivery.status} · {delivery.attempts} attempts {delivery.last_status && '· HTTP '+delivery.last_status} {delivery.status==="failed" && <button className="button button-secondary" disabled={busy} onClick={()=>update("POST",{action:"retry",delivery_id:delivery.id})}>Retry</button>}</li>)}</ul>
  </section>;
}
