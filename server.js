// Teach Me Agom: servidor do site e ponte com a IA. Sem dependências (Node 18+).
const http = require("http"), fs = require("fs"), path = require("path");

try { // lê o .env, se existir
  for (const l of fs.readFileSync(path.join(__dirname, ".env"), "utf8").split("\n")) {
    const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && m[2] && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
} catch {}

// Todos usam o formato de chat da OpenAI. Para outro provedor, acrescente uma linha.
const PROVIDERS = {
  gemini: { url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", key: "GEMINI_API_KEY", model: "gemini-flash-latest" },
  groq: { url: "https://api.groq.com/openai/v1/chat/completions", key: "GROQ_API_KEY", model: "openai/gpt-oss-120b" },
  openrouter: { url: "https://openrouter.ai/api/v1/chat/completions", key: "OPENROUTER_API_KEY", model: "openrouter/free" },
};
const env = process.env;
const PORT = env.PORT || 3000;
const LIMIT = Number(env.RATE_PER_MINUTE) || 20;
const MAX_TOKENS = Number(env.MAX_TOKENS) || 6000;

function parseJSON(t) {
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  return JSON.parse(t.slice(a, b + 1));
}

async function askAI(prompt) {
  const name = env.AI_PROVIDER || "gemini", p = PROVIDERS[name];
  if (!p || !env[p.key]) throw { status: 503, msg: `Provedor "${name}" sem chave configurada` };
  const body = { model: env.AI_MODEL || p.model, max_tokens: MAX_TOKENS,
    messages: [{ role: "user", content: prompt }], response_format: { type: "json_object" } };
  let last;
  for (let i = 0; i < 2; i++) {
    const r = await fetch(env.AI_BASE_URL || p.url, {
      method: "POST", signal: AbortSignal.timeout(90000),
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + env[p.key] },
      body: JSON.stringify(body),
    });
    if (!r.ok) {
      const detail = (await r.text()).slice(0, 300);
      last = { status: r.status === 429 ? 429 : 502, msg: `${name} ${r.status}: ${detail}` };
      if (r.status === 400) { delete body.response_format; continue; } // modelo sem modo JSON
      throw last;
    }
    const d = await r.json();
    try { return parseJSON(d.choices[0].message.content); }
    catch { last = { status: 502, msg: "A IA não devolveu um JSON válido" }; }
  }
  throw last;
}

// Firebase: o AI Studio cria firebase-applet-config.json ao ativar o Firebase.
function firebaseConfig() {
  try { return JSON.parse(env.FIREBASE_CONFIG || fs.readFileSync(path.join(__dirname, "firebase-applet-config.json"), "utf8")); }
  catch { return null; }
}
const known = new Map();
// Confere o token direto no Google. Qualquer pessoa cadastrada pode usar.
async function who(req) {
  const token = String(req.headers["x-token"] || ""), cfg = firebaseConfig();
  if (!token || !cfg) return { status: 401 };
  let k = known.get(token);
  if (!k || k.until < Date.now()) {
    const r = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=" + cfg.apiKey, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ idToken: token }) });
    if (!r.ok) return { status: 401 };
    const u = (await r.json()).users?.[0];
    if (!u?.localId) return { status: 401 };
    if (known.size > 500) known.clear();
    known.set(token, k = { uid: u.localId, until: Date.now() + 300000 });
  }
  return { status: 200, id: k.uid };
}

// limites diários: protegem a chave, já que o cadastro é aberto
const DAY_USER = Number(env.DAILY_PER_USER) || 100, DAY_ALL = Number(env.DAILY_TOTAL) || 500;
let day = "", used = new Map(), total = 0;
function overDay(id) {
  const d = new Date().toISOString().slice(0, 10);
  if (d !== day) { day = d; used = new Map(); total = 0; }
  const n = used.get(id) || 0;
  if (n >= DAY_USER || total >= DAY_ALL) return true;
  used.set(id, n + 1); total++;
  return false;
}
const hits = new Map();
setInterval(() => hits.clear(), 60000).unref();
const send = (res, status, obj) => {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(obj));
};

function body(req, max, cb) {
  const parts = []; let n = 0;
  req.on("data", c => { n += c.length; if (n > max) req.destroy(); else parts.push(c); });
  req.on("end", () => { let v; try { v = JSON.parse(Buffer.concat(parts).toString()); } catch {} cb(v || {}); });
}

http.createServer(async (req, res) => {
  const limited = (key, max) => { hits.set(key, (hits.get(key) || 0) + 1); return hits.get(key) > max; };
  if (req.method === "GET" && req.url === "/api/config") return send(res, 200, firebaseConfig() || {});
  if (req.url === "/api/me" || (req.method === "POST" && req.url === "/api/ai")) {
    const u = await who(req).catch(() => ({ status: 502 }));
    if (u.status !== 200) return send(res, u.status, { error: "Sem acesso" });
    if (req.url === "/api/me") return send(res, 200, { ok: true });
    if (limited(u.id, LIMIT) || overDay(u.id)) return send(res, 429, { error: "Muitos pedidos" });
    return body(req, 100000, async ({ prompt }) => {
      if (typeof prompt !== "string" || !prompt) return send(res, 400, { error: "Pedido inválido" });
      try { send(res, 200, { data: await askAI(prompt) }); }
      catch (e) { console.error(e.msg || e.message); send(res, e.status || 502, { error: "Falha na IA" }); }
    });
  }
  if (req.method === "GET" && req.url === "/login.js") {
    res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" });
    return fs.createReadStream(path.join(__dirname, "public", "login.js")).pipe(res);
  }
  if (req.method === "GET" && ["/", "/index.html"].includes(req.url.split("?")[0])) {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return fs.createReadStream(path.join(__dirname, "public", "index.html")).pipe(res);
  }
  res.writeHead(404); res.end("Não encontrado");
}).listen(PORT, () => {
  console.log(`Teach Me Agom em http://localhost:${PORT}`);
  if (!firebaseConfig()) console.warn("Aviso: configuração do Firebase não encontrada.");
});
