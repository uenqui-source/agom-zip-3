// Login com Google (Firebase Authentication) e progresso no Firestore.
(async () => {
  const KEYS = ["agom-es-v1", "agom-en-v1", "agom-ru-v1", "agom-lang", "agom-tour"], L = localStorage;
  const box = document.createElement("div");
  box.style.cssText = "position:fixed;inset:0;z-index:50;background:var(--bg);color:var(--tx);padding:60px 20px;text-align:center";
  box.innerHTML = '<div style="max-width:320px;margin:auto;display:flex;flex-direction:column;gap:10px"><h1>Teach Me Agom</h1><div id="form" hidden style="display:flex;flex-direction:column;gap:10px"><input type="text" name="email" inputmode="email" autocapitalize="off" autocomplete="email" placeholder="Seu e-mail"><input type="password" name="pass" autocomplete="current-password" placeholder="Senha (6 ou mais caracteres)" style="padding:11px"><button class="pri" data-a="in">Entrar</button><button class="link" data-a="new">Criar conta</button><button class="link" data-a="google">Entrar com Google</button><button class="link" data-a="reset">Esqueci a senha</button></div><p class="hint">Carregando…</p></div>';
  document.body.append(box);
  const form = box.querySelector("#form"), msg = box.querySelector("p");
  const show = text => { msg.textContent = text; form.style.display = "flex"; form.hidden = false; box.hidden = false; };
  let activeAuth = null;
  window.agomLogin = () => show("Entre de novo para continuar.");
  window.agomGetToken = async (force = false) => {
    if (!activeAuth?.currentUser) return "";
    return activeAuth.currentUser.getIdToken(!!force);
  };
  try {
    let res;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        res = await fetch("/api/config", { cache: "no-store" });
        if (res.ok || ![502, 503, 504].includes(res.status)) break;
      } catch (err) {
        if (attempt === 2) throw err;
      }
      await new Promise(r => setTimeout(r, 800 * (attempt + 1)));
    }
    if (!res || !res.ok) throw new Error("config " + (res ? res.status : "offline"));
    const cfg = await res.json();
    if (!cfg.apiKey) { msg.textContent = "Falta configurar o Firebase."; return; }
    const V = "https://www.gstatic.com/firebasejs/12.0.0/firebase-";
    const [A, U, F] = await Promise.all([import(V + "app.js"), import(V + "auth.js"), import(V + "firestore.js")]);
    const app = A.initializeApp(cfg);
    const auth = activeAuth = U.getAuth(app);
    const db = cfg.firestoreDatabaseId ? F.getFirestore(app, cfg.firestoreDatabaseId) : F.getFirestore(app);
    const ref = k => F.doc(db, "users", auth.currentUser.uid, "data", k);
    const local = () => KEYS.filter(k => L.getItem(k) !== null);
    const wipe = () => [...KEYS, "agom-rev", "agom-dirty", "agom-user", "agom-token"].forEach(k => L.removeItem(k));
    let timer, queue = Promise.resolve(), ready = false;

    // uma gravação ou leitura por vez
    const run = f => (queue = queue.then(f).catch(e => { console.error(e); }));
    async function push() {
      if (!auth.currentUser) return;
      const rev = +L.getItem("agom-rev") || 0, keys = local();
      const data = Object.fromEntries(keys.map(k => [k, L.getItem(k)]));
      try {
        await F.runTransaction(db, async t => {
          const cur = (await t.get(ref("meta"))).data()?.rev || 0;
          if (cur !== rev) throw new Error("old");
          keys.forEach(k => t.set(ref(k), { v: data[k] }));
          t.set(ref("meta"), { rev: rev + 1, keys });
        });
        L.setItem("agom-rev", rev + 1);
        L.removeItem("agom-dirty");
      } catch (e) {
        if (e.message === "old") return pull();
        L.setItem("agom-dirty", "1");
        throw e;
      }
    }
    async function pull() {
      if (!auth.currentUser) return;
      const meta = (await F.getDocFromServer(ref("meta"))).data();
      if (!meta) { if (local().length) await push(); return; } // conta nova: aproveita o progresso deste aparelho
      if (meta.rev === (+L.getItem("agom-rev") || 0)) { if (L.getItem("agom-dirty")) await push(); return; }
      const keys = Array.isArray(meta.keys) ? meta.keys.filter(k => KEYS.includes(k)) : [];
      const docs = await Promise.all(keys.map(k => F.getDocFromServer(ref(k))));
      KEYS.forEach(k => L.removeItem(k));
      docs.forEach((d, i) => {
        const val = d.data()?.v;
        if (typeof val === "string") L.setItem(keys[i], val);
      });
      L.setItem("agom-rev", meta.rev);
      L.removeItem("agom-dirty");
      location.reload();
    }
    window.agomSync = () => { if (!ready) return; L.setItem("agom-dirty", "1"); clearTimeout(timer); timer = setTimeout(() => run(push), 1500); };
    document.addEventListener("visibilitychange", () => { if (ready) run(document.hidden ? () => L.getItem("agom-dirty") && push() : pull); });

    const outWrap = document.createElement("div");
    outWrap.style.cssText = "text-align:center;margin:16px auto";
    outWrap.hidden = true;
    const out = document.createElement("button");
    out.className = "link";
    const outMsg = document.createElement("p");
    outMsg.className = "hint";
    outMsg.hidden = true;
    outWrap.append(out, outMsg);
    out.onclick = async () => {
      outMsg.hidden = true;
      if (L.getItem("agom-dirty")) {
        await run(push);
        if (L.getItem("agom-dirty")) {
          outMsg.textContent = "Não consegui salvar. Tente sair de novo.";
          outMsg.hidden = false;
          return;
        }
      }
      wipe();
      await U.signOut(auth);
      location.reload();
    };
    document.body.append(outWrap);

    const ERR = {
      "auth/invalid-credential": "E-mail ou senha errados.",
      "auth/email-already-in-use": "Esse e-mail já tem conta. Toque em Entrar.",
      "auth/account-exists-with-different-credential": "Já existe uma conta com esse e-mail usando senha. Entre com e-mail e senha.",
      "auth/weak-password": "A senha precisa de 6 ou mais caracteres.",
      "auth/invalid-email": "E-mail inválido.",
      "auth/missing-password": "Digite a senha.",
      "auth/popup-closed-by-user": "Janela de login fechada.",
      "auth/cancelled-popup-request": "Já existe uma janela de login aberta.",
      "auth/popup-blocked": "O navegador bloqueou a janela do Google. Permita pop-ups para este site e tente de novo.",
      "auth/unauthorized-domain": "Domínio não autorizado no Firebase Authentication: adicione \"" + location.hostname + "\" em Authentication > Settings > Authorized domains.",
      "auth/operation-not-allowed": "Este método de login não está ativado no Firebase Authentication.",
      "auth/network-request-failed": "Sem conexão. Verifique sua internet e tente de novo.",
      "auth/too-many-requests": "Muitas tentativas. Aguarde um pouco e tente de novo."
    };
    const submitAuth = async a => {
      const email = box.querySelector("[name=email]").value.trim();
      const pass = box.querySelector("[name=pass]").value;
      try {
        if (a === "google") {
          const provider = new U.GoogleAuthProvider();
          provider.setCustomParameters({ prompt: "select_account" });
          await U.signInWithPopup(auth, provider);
        } else if (a === "new") {
          await U.createUserWithEmailAndPassword(auth, email, pass);
        } else if (a === "in") {
          await U.signInWithEmailAndPassword(auth, email, pass);
        } else {
          if (!email) { show("Digite seu e-mail primeiro."); return; }
          await U.sendPasswordResetEmail(auth, email);
          show("Se houver conta com esse e-mail, o link para trocar a senha chega em instantes.");
        }
      } catch (e) {
        show(ERR[e.code] || "Não deu certo (" + (e.code || "erro") + ").");
      }
    };
    box.querySelectorAll("button").forEach(b => b.onclick = () => submitAuth(b.dataset.a));
    box.querySelectorAll("input").forEach(inp => inp.addEventListener("keydown", e => {
      if (e.key === "Enter") { e.preventDefault(); submitAuth("in"); }
    }));

    U.onIdTokenChanged(auth, async user => {
      if (!user) {
        ready = false;
        outWrap.hidden = true;
        return show("");
      }
      L.removeItem("agom-token");
      if (ready) return;
      try {
        let token = await user.getIdToken();
        let r = await fetch("/api/me", { headers: { "x-token": token } });
        if (r.status === 401) {
          token = await user.getIdToken(true);
          r = await fetch("/api/me", { headers: { "x-token": token } });
        }
        if (!r.ok) throw new Error("me " + r.status);
        const owner = L.getItem("agom-user");
        if (owner && owner !== user.uid) wipe(); // progresso de outra pessoa não passa para esta conta
        L.setItem("agom-user", user.uid);
        ready = true;
        await pull();
        box.hidden = true; window.agomReady && window.agomReady();
        outWrap.hidden = false;
        outMsg.hidden = true;
        out.textContent = "Sair (" + (user.email || user.displayName || "conta") + ")";
      } catch (e) {
        console.error(e);
        ready = false;
        show("Não consegui carregar seu progresso. Recarregue a página.");
      }
    });
  } catch (e) {
    console.error(e);
    msg.textContent = "Não consegui conectar. Recarregue a página.";
  }
})();
