// GET  /status  -> the last JSON CT 100 pushed (public: the phone widgets read it).
// PUT  /status  -> replace it. Needs "Authorization: Bearer <PUSH_TOKEN>".
//
// The Worker never talks to GitHub or the box. CT 100 builds the summary
// (scripts/phone-status.sh) and already strips private repo titles, so what is
// stored here is only what is safe for anyone who knows the address.
const MAX = 32 * 1024;
const json = (body, status = 200) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

// Same length and every byte compared, so the time taken says nothing about the token.
const same = (a, b) => {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  if (x.length !== y.length) return false;
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0;
};

export default {
  async fetch(req, env) {
    const { pathname } = new URL(req.url);
    if (pathname !== "/status") return json({ error: "not found" }, 404);
    if (req.method === "GET") return json((await env.STATUS.get("status")) ?? JSON.stringify({ at: null }));
    if (req.method !== "PUT") return json({ error: "method not allowed" }, 405);

    const auth = req.headers.get("authorization") ?? "";
    if (!env.PUSH_TOKEN || !same(auth, "Bearer " + env.PUSH_TOKEN)) return json({ error: "unauthorized" }, 401);
    const text = await req.text();
    if (text.length > MAX) return json({ error: "too large" }, 413);
    let body;
    try { body = JSON.parse(text); } catch { return json({ error: "not JSON" }, 400); }
    if (!body || typeof body.at !== "string") return json({ error: "missing at" }, 400);
    await env.STATUS.put("status", text);
    return json({ ok: true });
  },
};
