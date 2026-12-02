export async function recordDeveloperApiRequest(env, clientId, endpoint, response, startedAt) {
  if (!clientId) return;
  try {
    await env.TC.prepare(
      "INSERT INTO tcdev_api_usage(client_id,day,endpoint,status,request_count,elapsed_ms) VALUES(?,?,?,?,1,?) ON CONFLICT(client_id,day,endpoint,status) DO UPDATE SET request_count=request_count+1,elapsed_ms=elapsed_ms+excluded.elapsed_ms"
    ).bind(clientId, new Date().toISOString().slice(0,10), endpoint, response.status, Math.max(0, Math.round(performance.now()-startedAt))).run();
  } catch (error) {
    console.error("TC Developer API aggregation failed", error?.name || "Error");
  }
}
