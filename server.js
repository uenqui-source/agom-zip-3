// Teach Me Agom: servidor do site e ponte com a IA. Sem dependências (Node 18+).
const http = require("http"), fs = require("fs"), path = require("path"), crypto = require("crypto");

function isPlaceholderKey(val) {
  const v = String(val || "").trim();
  return !v || /^MY_[A-Z_]+_KEY$/i.test(v) || /^YOUR_[A-Z_]+_KEY$/i.test(v) || /^PLACEHOLDER$/i.test(v);
}

try { // lê o .env, se existir (não deixa placeholder sobrescrever uma chave real)
  for (const l of fs.readFileSync(path.join(__dirname, ".env"), "utf8").split("\n")) {
    const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && m[2] && (!process.env[m[1]] || isPlaceholderKey(process.env[m[1]]))) process.env[m[1]] = m[2];
  }
} catch {}

// Endpoint oficial do Google Gemini (compatível com chat JSON).
const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
const DEFAULT_MODEL = "gemini-3.5-flash-lite";
const env = process.env;
const PORT = env.PORT || 3000;
const LIMIT = Number(env.RATE_PER_MINUTE) || 20;
const MAX_TOKENS = Number(env.MAX_TOKENS) || 6000;

function parseJSON(t) {
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  return JSON.parse(t.slice(a, b + 1));
}

function extractUpstreamError(raw) {
  try {
    const parsed = JSON.parse(raw);
    const err = Array.isArray(parsed) ? parsed[0]?.error : parsed?.error;
    if (err && typeof err === "object") {
      return [err.status, err.message].filter(Boolean).join(": ");
    }
  } catch {}
  return String(raw || "").replace(/\s+/g, " ").trim().slice(0, 200);
}

function isInvalidApiKey(status, raw) {
  return status === 401 || /api[\s_-]?key|please pass a valid api key|invalid authentication|missing or invalid authorization/i.test(raw);
}

async function askGeminiNative(prompt, model, key) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const r = await fetch(url, {
    method: "POST", signal: AbortSignal.timeout(90000),
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: "application/json", maxOutputTokens: MAX_TOKENS },
    }),
  });
  if (!r.ok) {
    const raw = await r.text();
    const summary = extractUpstreamError(raw);
    if (isInvalidApiKey(r.status, raw)) {
      throw { status: 503, msg: `gemini native ${r.status}: GEMINI_API_KEY inválida (${summary})` };
    }
    throw { status: r.status === 429 ? 429 : 502, msg: `gemini native ${r.status}: ${summary}` };
  }
  const d = await r.json();
  const text = d.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("") || "";
  if (!text) throw { status: 502, msg: "A IA não devolveu conteúdo" };
  return parseJSON(text);
}

function resolveGeminiKey() {
  const agom = String(env.AGOM_GEMINI_KEY || "").trim();
  if (!isPlaceholderKey(agom)) return { key: agom, source: "AGOM_GEMINI_KEY" };
  const fallback = String(env.GEMINI_API_KEY || "").trim();
  if (!isPlaceholderKey(fallback)) return { key: fallback, source: "GEMINI_API_KEY" };
  return { key: "", source: null };
}

async function askAI(prompt) {
  const { key } = resolveGeminiKey();
  if (!key) {
    const aLen = String(env.AGOM_GEMINI_KEY || "").trim().length;
    const gLen = String(env.GEMINI_API_KEY || "").trim().length;
    throw { status: 503, msg: `Nenhuma chave Gemini válida encontrada (AGOM_GEMINI_KEY len=${aLen}, GEMINI_API_KEY len=${gLen})` };
  }
  let model = (env.AI_MODEL || "").trim() || DEFAULT_MODEL;
  const body = {
    model,
    max_tokens: MAX_TOKENS,
    messages: [{ role: "user", content: prompt }],
    response_format: { type: "json_object" },
  };
  let last;
  for (let i = 0; i < 3; i++) {
    const r = await fetch(GEMINI_URL, {
      method: "POST", signal: AbortSignal.timeout(90000),
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
      body: JSON.stringify(body),
    });
    if (!r.ok) {
      const raw = await r.text();
      const summary = extractUpstreamError(raw);
      if (isInvalidApiKey(r.status, raw)) {
        // Fallback para o endpoint nativo com header x-goog-api-key caso o formato da chave não seja aceito via Bearer
        return await askGeminiNative(prompt, model, key);
      }
      if (r.status === 404 && model !== DEFAULT_MODEL) {
        console.warn(`Modelo "${model}" indisponível (404); usando "${DEFAULT_MODEL}".`);
        model = DEFAULT_MODEL;
        body.model = DEFAULT_MODEL;
        continue;
      }
      last = { status: r.status === 429 ? 429 : 502, msg: `gemini ${r.status}: ${summary}` };
      if (r.status === 400 && body.response_format && /response_format|json_object|json mode/i.test(raw)) {
        delete body.response_format;
        continue; // modelo sem modo JSON
      }
      throw last;
    }
    const d = await r.json();
    try { return parseJSON(d.choices[0].message.content); }
    catch { last = { status: 502, msg: "A IA não devolveu um JSON válido" }; }
  }
  throw last;
}

// Firebase: lê FIREBASE_CONFIG dos Secrets/env ou firebase-applet-config.json e expõe só os campos públicos do SDK web.
const PUB_FB_KEYS = ["apiKey", "authDomain", "projectId", "storageBucket", "messagingSenderId", "appId", "measurementId", "firestoreDatabaseId"];
function firebaseConfig() {
  try {
    const raw = (env.FIREBASE_CONFIG || "").trim();
    const src = raw || fs.readFileSync(path.join(__dirname, "firebase-applet-config.json"), "utf8");
    const parsed = JSON.parse(src);
    if (!parsed || typeof parsed !== "object") return null;
    const out = {};
    for (const k of PUB_FB_KEYS) {
      if (typeof parsed[k] === "string" && parsed[k].trim()) out[k] = parsed[k].trim();
    }
    return out.apiKey ? out : null;
  } catch {
    return null;
  }
}
const known = new Map();
const tokenKey = t => crypto.createHash("sha256").update(t).digest("hex");
// Confere o token direto no Google. Qualquer pessoa cadastrada pode usar.
async function who(req) {
  const token = String(req.headers["x-token"] || "").trim(), cfg = firebaseConfig();
  if (!token || !cfg || !cfg.apiKey) return { status: 401 };
  const key = tokenKey(token);
  let k = known.get(key);
  if (!k || k.until < Date.now()) {
    const r = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=" + encodeURIComponent(cfg.apiKey), {
      method: "POST", signal: AbortSignal.timeout(10000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken: token }),
    });
    if (!r.ok) return { status: 401 };
    const u = (await r.json()).users?.[0];
    if (!u?.localId) return { status: 401 };
    if (known.size > 500) known.clear();
    known.set(key, k = { uid: u.localId, until: Date.now() + 300000 });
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

function body(req, res, max, cb) {
  const parts = []; let n = 0, done = false;
  req.on("data", c => {
    if (done) return;
    n += c.length;
    if (n > max) {
      done = true;
      send(res, 413, { error: "Pedido grande demais" });
      req.resume();
    } else {
      parts.push(c);
    }
  });
  req.on("end", () => {
    if (done) return;
    let v; try { v = JSON.parse(Buffer.concat(parts).toString()); } catch {}
    cb(v || {});
  });
}

http.createServer(async (req, res) => {
  const pathname = new URL(req.url || "/", "http://localhost").pathname;
  const limited = (key, max) => { hits.set(key, (hits.get(key) || 0) + 1); return hits.get(key) > max; };
  if (req.method === "GET" && pathname === "/api/config") return send(res, 200, firebaseConfig() || {});
  if ((req.method === "GET" && pathname === "/api/me") || (req.method === "POST" && pathname === "/api/ai")) {
    const u = await who(req).catch(() => ({ status: 502 }));
    if (u.status !== 200) return send(res, u.status, { error: "Sem acesso" });
    if (pathname === "/api/me") return send(res, 200, { ok: true });
    if (limited(u.id, LIMIT) || overDay(u.id)) return send(res, 429, { error: "Muitos pedidos" });
    return body(req, res, 100000, async ({ prompt }) => {
      if (typeof prompt !== "string" || !prompt) return send(res, 400, { error: "Pedido inválido" });
      try { send(res, 200, { data: await askAI(prompt) }); }
      catch (e) { console.error(e.msg || e.message); send(res, e.status || 502, { error: "Falha na IA" }); }
    });
  }
  if (req.method === "GET" && pathname === "/login.js") {
    res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store" });
    return fs.createReadStream(path.join(__dirname, "public", "login.js")).pipe(res);
  }
  if (req.method === "GET" && (pathname === "/" || pathname === "/index.html")) {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    return fs.createReadStream(path.join(__dirname, "public", "index.html")).pipe(res);
  }
  res.writeHead(404); res.end("Não encontrado");
}).listen(Number(PORT), "0.0.0.0", () => {
  console.log(`Teach Me Agom em http://localhost:${PORT}`);
  if (!firebaseConfig()) console.warn("Aviso: configuração do Firebase não encontrada.");
  const { source } = resolveGeminiKey();
  if (!source) {
    console.warn("Aviso: AGOM_GEMINI_KEY e GEMINI_API_KEY estão vazias ou com placeholder.");
  }
});
