// Login com Google (Firebase Authentication) e progresso no Firestore.
(async () => {
  const KEYS = ["agom-es-v1", "agom-en-v1", "agom-ru-v1", "agom-lang"], L = localStorage;
  const box = document.createElement("div");
  box.style.cssText = "position:fixed;inset:0;z-index:50;background:var(--bg);color:var(--tx);padding:60px 20px;text-align:center";
  box.innerHTML = '<div style="max-width:320px;margin:auto;display:flex;flex-direction:column;gap:10px"><h1>Teach Me Agom</h1><div id="form" hidden style="display:flex;flex-direction:column;gap:10px"><input type="text" name="email" inputmode="email" autocapitalize="off" autocomplete="email" placeholder="Seu e-mail"><input type="password" name="pass" autocomplete="current-password" placeholder="Senha (6 ou mais caracteres)" style="padding:11px"><button class="pri" data-a="in">Entrar</button><button class="link" data-a="new">Criar conta</button><button class="link" data-a="google">Entrar com Google</button><button class="link" data-a="reset">Esqueci a senha</button></div><p class="hint">Carregando…</p></div>';
  document.body.append(box);
  const form = box.querySelector("#form"), msg = box.querySelector("p");
  const show = text => { msg.textContent = text; form.style.display = "flex"; form.hidden = false; box.hidden = false; };
  window.agomLogin = () => show("Entre de novo para continuar.");
  try {
    const cfg = await (await fetch("/api/config")).json();
    if (!cfg.apiKey) { msg.textContent = "Falta configurar o Firebase."; return; }
    const V = "https://www.gstatic.com/firebasejs/12.0.0/firebase-";
    const [A, U, F] = await Promise.all([import(V + "app.js"), import(V + "auth.js"), import(V + "firestore.js")]);
    const app = A.initializeApp(cfg), auth = U.getAuth(app), db = F.getFirestore(app, cfg.firestoreDatabaseId || "(default)");
    const ref = k => F.doc(db, "users", auth.currentUser.uid, "data", k);
    const local = () => KEYS.filter(k => L.getItem(k));
    const wipe = () => [...KEYS, "agom-rev", "agom-dirty", "agom-user", "agom-token"].forEach(k => L.removeItem(k));
    let timer, queue = Promise.resolve(), ready = false;

    // uma gravação ou leitura por vez
    const run = f => (queue = queue.then(f).catch(e => { console.error(e); }));
    async function push() {
      const rev = +L.getItem("agom-rev") || 0, keys = local();
      const data = Object.fromEntries(keys.map(k => [k, L.getItem(k)]));
      L.removeItem("agom-dirty");
      try {
        await F.runTransaction(db, async t => {
          const cur = (await t.get(ref("meta"))).data()?.rev || 0;
          if (cur !== rev) throw new Error("old");
          keys.forEach(k => t.set(ref(k), { v: data[k] }));
          t.set(ref("meta"), { rev: rev + 1, keys });
        });
        L.setItem("agom-rev", rev + 1);
      } catch (e) {
        if (e.message === "old") return pull();
        L.setItem("agom-dirty", "1"); throw e;
      }
    }
    async function pull() {
      const meta = (await F.getDocFromServer(ref("meta"))).data();
      if (!meta) { if (local().length) await push(); return; } // conta nova: aproveita o progresso deste aparelho
      if (meta.rev === (+L.getItem("agom-rev") || 0)) { if (L.getItem("agom-dirty")) await push(); return; }
      const docs = await Promise.all(meta.keys.map(k => F.getDocFromServer(ref(k))));
      KEYS.forEach(k => L.removeItem(k));
      docs.forEach((d, i) => L.setItem(meta.keys[i], d.data().v));
      L.setItem("agom-rev", meta.rev); L.removeItem("agom-dirty");
      location.reload();
    }
    window.agomSync = () => { if (!ready) return; L.setItem("agom-dirty", "1"); clearTimeout(timer); timer = setTimeout(() => run(push), 1500); };
    document.addEventListener("visibilitychange", () => { if (ready) run(document.hidden ? () => L.getItem("agom-dirty") && push() : pull); });

    const out = document.createElement("button");
    out.className = "link"; out.style.cssText = "display:block;margin:16px auto"; out.hidden = true;
    out.onclick = async () => {
      await run(push);
      if (L.getItem("agom-dirty")) return alert("Não consegui salvar. Tente sair de novo.");
      wipe(); await U.signOut(auth); location.reload();
    };
    document.body.append(out);
    const ERR = { "auth/invalid-credential": "E-mail ou senha errados.", "auth/email-already-in-use": "Esse e-mail já tem conta. Toque em Entrar.",
      "auth/weak-password": "A senha precisa de 6 ou mais caracteres.", "auth/invalid-email": "E-mail inválido.", "auth/missing-password": "Digite a senha." };
    box.querySelectorAll("button").forEach(b => b.onclick = async () => {
      const email = box.querySelector("[name=email]").value.trim(), pass = box.querySelector("[name=pass]").value, a = b.dataset.a;
      try {
        if (a === "google") await U.signInWithPopup(auth, new U.GoogleAuthProvider());
        else if (a === "new") await U.createUserWithEmailAndPassword(auth, email, pass);
        else if (a === "in") await U.signInWithEmailAndPassword(auth, email, pass);
        else { await U.sendPasswordResetEmail(auth, email); show("Se houver conta com esse e-mail, o link para trocar a senha chega em instantes."); }
      } catch (e) { show(ERR[e.code] || "Não deu certo (" + e.code + ")."); }
    });

    U.onIdTokenChanged(auth, async user => {
      if (!user) { ready = false; return show(""); }
      const token = await user.getIdToken();
      L.setItem("agom-token", token);
      if (ready) return;
      try {
        const r = await fetch("/api/me", { headers: { "x-token": token } });
        if (!r.ok) throw new Error("me " + r.status);
        const owner = L.getItem("agom-user");
        if (owner && owner !== user.uid) wipe(); // progresso de outra pessoa não passa para esta conta
        L.setItem("agom-user", user.uid); L.setItem("agom-token", token);
        ready = true;
        await pull();
        box.hidden = true; out.hidden = false; out.textContent = "Sair (" + user.email + ")";
      } catch (e) { console.error(e); ready = false; show("Não consegui carregar seu progresso. Recarregue a página."); }
    });
  } catch (e) { console.error(e); msg.textContent = "Não consegui conectar. Recarregue a página."; }
})();
