// POST /v1/metrics, /v1/logs  <- Claude Code's OTLP/HTTP export and the fleet
//                                plugin's session hook, from cloud sessions.
//                                "Authorization: Bearer <PUSH_TOKEN>".
//                                Each body is stored as-is, bytes and type.
// POST /drain                 <- CT 100 (scripts/claude-relay-pull.sh).
//                                "Authorization: Bearer <PULL_TOKEN>".
//                                Body {"ack":[ids]} deletes what the box
//                                replayed; the reply is the next batches.
//
// Two tokens on purpose: PUSH_TOKEN sits in the cloud environment's variables,
// where anyone using that environment can read it, so it can only add data.
// Only PULL_TOKEN, which never leaves the box, can read anything back.
const MAX_BODY = 1024 * 1024;
const PAGE = 50;
const KEEP_MS = 3 * 24 * 3600 * 1000; // the box down 3+ days loses the oldest

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

// Same length and every byte compared, so the time taken says nothing about the token.
const same = (a, b) => {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  if (x.length !== y.length) return false;
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0;
};
const authed = (req, token) => !!token && same(req.headers.get("authorization") ?? "", "Bearer " + token);

const b64 = (buf) => {
  const u = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};

export default {
  async fetch(req, env) {
    const { pathname } = new URL(req.url);
    if (req.method !== "POST") return json({ error: "method not allowed" }, 405);

    const kind = { "/v1/metrics": "metrics", "/v1/logs": "logs" }[pathname];
    if (kind) {
      if (!authed(req, env.PUSH_TOKEN)) return json({ error: "unauthorized" }, 401);
      const ct = req.headers.get("content-type") ?? "";
      if (!/^application\/(x-protobuf|json)\b/.test(ct)) return json({ error: "unsupported type" }, 415);
      const body = await req.arrayBuffer();
      if (body.byteLength > MAX_BODY) return json({ error: "too large" }, 413);
      await env.DB.prepare("INSERT INTO batches (kind, ct, body, at) VALUES (?, ?, ?, ?)")
        .bind(kind, ct, body, Date.now()).run();
      // OTLP/HTTP success: an empty response of the same type.
      return new Response(ct.includes("json") ? "{}" : null, { status: 200, headers: { "content-type": ct } });
    }

    if (pathname === "/drain") {
      if (!authed(req, env.PULL_TOKEN)) return json({ error: "unauthorized" }, 401);
      let ack = [];
      try { ack = ((await req.json()) ?? {}).ack ?? []; } catch { /* no body: first call */ }
      ack = ack.filter(Number.isInteger).slice(0, 500);
      const del = [env.DB.prepare("DELETE FROM batches WHERE at < ?").bind(Date.now() - KEEP_MS)];
      if (ack.length) del.push(env.DB.prepare(`DELETE FROM batches WHERE id IN (${ack.map(() => "?").join(",")})`).bind(...ack));
      await env.DB.batch(del);
      const { results } = await env.DB.prepare("SELECT id, kind, ct, body FROM batches ORDER BY id LIMIT ?").bind(PAGE).all();
      return json({ batches: results.map((r) => ({ id: r.id, kind: r.kind, ct: r.ct, body: b64(r.body) })) });
    }

    return json({ error: "not found" }, 404);
  },
};
