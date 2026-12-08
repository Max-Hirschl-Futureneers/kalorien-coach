/* Kalorien-Coach – Web-App (läuft auf GitHub Pages, spricht mit dem Cloudflare-Worker) */
(function () {
  "use strict";

  const API = String((window.COACH_CONFIG || {}).API_URL || "").replace(/\/+$/, "");
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch {} },
    del(k) { try { localStorage.removeItem(k); } catch {} },
  };

  let token = store.get("kc_token");
  let S = null;              // Zustand vom Server
  let tab = "coach";
  let busy = false;
  let pendingImg = null;     // {type, data, url}
  let draft = "";
  let pendingUser = null;    // optimistische Nachricht
  let errorMsg = "";
  const ob = { step: 0, p: { geschlecht: "w", alltag: "sitzend", modus: "abnehmen", ernaehrung: "alles", zyklus: true } };

  const root = document.getElementById("app");

  // ------------------------------------------------------------ Helfer
  const pad = n => String(n).padStart(2, "0");
  // "77,6" oder "77.6" -> 77.6 ; leer -> ""
  const toNum = v => { const t = String(v ?? "").trim().replace(",", "."); if (!t) return ""; const n = Number(t); return isNaN(n) ? "" : n; };
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const nowTime = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = (n, d = 0) => n == null || isNaN(n) ? "–" : Number(n).toLocaleString("de-DE", { minimumFractionDigits: d, maximumFractionDigits: d });
  const sign = n => n == null ? "–" : (n > 0 ? "+" : n < 0 ? "−" : "±") + fmt(Math.abs(n));
  const WD = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
  const dLabel = d => { const x = new Date(d + "T12:00:00"); return `${WD[x.getDay()]} ${x.getDate()}.${x.getMonth() + 1}.`; };
  const addDays = (date, n) => { const d = new Date(date + "T12:00:00"); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

  async function api(path, method, body) {
    const sep = path.includes("?") ? "&" : "?";
    let res;
    try {
      res = await fetch(`${API}${path}${sep}datum=${today()}`, {
        method: method || "GET",
        headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new Error("Keine Verbindung zum Server. Bist du online?");
    }
    const data = await res.json().catch(() => ({ error: "Unerwartete Antwort vom Server." }));
    if (res.status === 401 && path !== "/api/login") { logout(); throw new Error(data.error || "Bitte neu anmelden."); }
    if (!res.ok) throw new Error(data.error || "Fehler");
    return data;
  }

  function logout() { token = null; S = null; store.del("kc_token"); render(); }

  // Kleines, sicheres Markdown (fett, Listen, Tabellen, Absätze)
  function md(text) {
    const inline = s => esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/(^|[^*])\*(?!\s)(.+?)\*(?!\*)/g, "$1<i>$2</i>");
    const lines = String(text || "").split("\n");
    let html = "", list = null, table = null;
    const flush = () => {
      if (list) { html += `<${list.t}>${list.items.map(i => `<li>${inline(i)}</li>`).join("")}</${list.t}>`; list = null; }
      if (table) {
        const rows = table.filter(r => !/^\s*\|?\s*:?-{2,}/.test(r));
        html += "<table>" + rows.map((r, i) => {
          const cells = r.replace(/^\s*\|/, "").replace(/\|\s*$/, "").split("|");
          return "<tr>" + cells.map(c => i === 0 ? `<th>${inline(c.trim())}</th>` : `<td>${inline(c.trim())}</td>`).join("") + "</tr>";
        }).join("") + "</table>";
        table = null;
      }
    };
    for (const raw of lines) {
      const l = raw.trimEnd();
      if (/^\s*\|/.test(l)) { if (list) flush(); (table = table || []).push(l); continue; }
      const ul = l.match(/^\s*[-*•]\s+(.*)/), ol = l.match(/^\s*\d+[.)]\s+(.*)/);
      if (ul || ol) {
        if (table) flush();
        const t = ul ? "ul" : "ol";
        if (list && list.t !== t) flush();
        list = list || { t, items: [] };
        list.items.push((ul || ol)[1]);
        continue;
      }
      flush();
      if (!l.trim()) continue;
      const h = l.match(/^#{1,4}\s+(.*)/);
      html += h ? `<p><b>${inline(h[1])}</b></p>` : `<p>${inline(l)}</p>`;
    }
    flush();
    return html;
  }

  // ------------------------------------------------------------ Start
  async function boot() {
    if (token) {
      try { S = await api("/api/state"); } catch (e) { errorMsg = e.message; }
    }
    render();
  }

  function render() {
    if (!token) return renderLogin();
    if (!S) return (root.innerHTML = `<div class="wrap"><div class="card center">${errorMsg ? esc(errorMsg) : "Lädt …"}<br><br><button class="btn ghost" id="retry">Nochmal versuchen</button> <button class="link" id="lo">Abmelden</button></div></div>`,
      root.querySelector("#retry").onclick = () => { errorMsg = ""; boot(); }, root.querySelector("#lo").onclick = logout);
    if (!S.profile || !S.profile.onboarded) return renderOnboarding();
    renderMain();
  }

  // ------------------------------------------------------------ Login
  function renderLogin() {
    root.innerHTML = `<div class="wrap">
      <div class="hero"><div class="logo">🌱</div><h1>Dein Kalorien-Coach</h1><div class="muted">Sanft, ehrlich und ohne Druck.</div></div>
      <form class="card" id="f">
        <label for="u">Dein Name</label>
        <input type="text" id="u" autocomplete="username" autocapitalize="none" placeholder="z. B. nina" required>
        <label for="p">Deine PIN</label>
        <input type="password" id="p" autocomplete="current-password" inputmode="numeric" required>
        <div class="error" id="err">${esc(errorMsg)}</div>
        <br><button class="btn block" id="b">Anmelden</button>
      </form>
      <p class="center small muted">Name und PIN bekommst du von Max.</p></div>`;
    const f = root.querySelector("#f");
    f.onsubmit = async ev => {
      ev.preventDefault();
      const b = root.querySelector("#b"); b.disabled = true; b.textContent = "Moment …";
      try {
        const r = await api("/api/login", "POST", { user: f.u.value, pin: f.p.value });
        token = r.token; store.set("kc_token", token); errorMsg = "";
        S = await api("/api/state");
        if (S.profile && S.profile.name) Object.assign(ob.p, S.profile);
        render();
      } catch (e) { errorMsg = e.message; renderLogin(); }
    };
  }

  // ------------------------------------------------------------ Onboarding
  function bmrPreview(p) {
    const w = Number(p.gewicht), h = Number(p.groesse), a = Number(p.alter);
    if (!w || !h || !a) return null;
    const bmr = 10 * w + 6.25 * h - 5 * a + (p.geschlecht === "m" ? 5 : -161);
    const alltag = bmr * ({ sitzend: 1.2, gemischt: 1.3, aktiv: 1.4 }[p.alltag] || 1.2);
    return { bmr: Math.round(bmr), alltag: Math.round(alltag), eiweiss: [Math.round(w * 1.4 / 5) * 5, Math.round(w * 1.7 / 5) * 5] };
  }

  function renderOnboarding() {
    const p = ob.p, s = ob.step, N = 5;
    const steps = `<div class="steps">${Array.from({ length: N }, (_, i) => `<i class="${i <= s ? "on" : ""}"></i>`).join("")}</div>`;
    let body = "";
    if (s === 0) {
      body = `<h2>Schön, dass du da bist! 🌱</h2>
        <p>Diese App begleitet dich beim Essen-Tracken – mit einem persönlichen Coach, der Kalorien und Eiweiß für dich schätzt. Du schreibst einfach, was du gegessen hast, oder schickst ein Foto.</p>
        <ul class="guide">
          <li><b>Kein Abwiegen nötig:</b> realistische Schätzungen reichen.</li>
          <li><b>Kein Druck:</b> Es zählt der Wochenschnitt, nicht der einzelne Tag.</li>
          <li><b>Ehrlich, aber freundlich:</b> Der Coach sagt dir, wo du stehst – ohne zu urteilen.</li>
        </ul>
        <p class="muted small">Für den Start brauche ich ein paar Angaben. Das dauert ca. 3 Minuten.</p>`;
    } else if (s === 1) {
      body = `<h2>Über dich</h2>
        <label>Wie soll der Coach dich nennen?</label><input type="text" data-k="name" value="${esc(p.name || "")}">
        <label>Geschlecht (für die Grundumsatz-Formel)</label>
        <select data-k="geschlecht"><option value="w" ${p.geschlecht !== "m" ? "selected" : ""}>weiblich</option><option value="m" ${p.geschlecht === "m" ? "selected" : ""}>männlich</option></select>
        <div class="row"><div class="grow"><label>Alter</label><input type="text" data-num inputmode="numeric" data-k="alter" value="${esc(p.alter || "")}"></div>
        <div class="grow"><label>Größe (cm)</label><input type="text" data-num inputmode="numeric" data-k="groesse" value="${esc(p.groesse || "")}"></div></div>
        <label>Gewicht heute (kg)</label><input type="text" data-num inputmode="decimal" data-k="gewicht" value="${esc(p.gewicht ? String(p.gewicht).replace(".", ",") : "")}">
        <div class="hint">Am besten morgens nach dem Aufstehen wiegen, nach der Toilette und vor dem Frühstück. Dann sind die Werte vergleichbar.</div>`;
    } else if (s === 2) {
      const ch = (k, v, t, d) => `<button type="button" class="${p[k] === v ? "on" : ""}" data-ch="${k}" data-v="${v}"><b>${t}</b><span>${d}</span></button>`;
      body = `<h2>Alltag & Bewegung</h2>
        <label>Wie sieht dein Alltag ohne Sport aus?</label>
        <div class="choice">${ch("alltag", "sitzend", "Überwiegend sitzend", "Büro, Schreibtisch, Auto")}${ch("alltag", "gemischt", "Gemischt", "Viel unterwegs, Haushalt, Kinder")}${ch("alltag", "aktiv", "Viel auf den Beinen", "Pflege, Gastro, Handwerk")}</div>
        <label>Welchen Sport machst du, wie oft?</label>
        <textarea data-k="sport" rows="2" placeholder="z. B. 2× Yoga, Spaziergänge, ab und zu Radfahren">${esc(p.sport || "")}</textarea>
        <label>Ernährung</label>
        <select data-k="ernaehrung">${["alles", "vegetarisch", "vegan", "pescetarisch", "andere"].map(o => `<option ${p.ernaehrung === o ? "selected" : ""}>${o}</option>`).join("")}</select>
        <label>Gibt es Besonderheiten? (optional)</label>
        <textarea data-k="besonderheiten" rows="2" placeholder="z. B. Laktoseintoleranz, Schilddrüse, Wechseljahre, Medikamente">${esc(p.besonderheiten || "")}</textarea>
        <label class="row" style="color:var(--ink)"><input type="checkbox" data-k="zyklus" ${p.zyklus ? "checked" : ""}> Zyklus berücksichtigen (Wasser vor der Periode)</label>`;
    } else if (s === 3) {
      const pv = bmrPreview(p);
      const ch = (v, t, d) => `<button type="button" class="${p.modus === v ? "on" : ""}" data-ch="modus" data-v="${v}"><b>${t}</b><span>${d}</span></button>`;
      let info = "";
      if (p.modus !== "halten" && p.zielgewicht && p.gewicht && p.groesse) {
        const bmi = p.zielgewicht / Math.pow(p.groesse / 100, 2);
        const diff = p.gewicht - p.zielgewicht;
        const wochen = Number(p.zielwochen) || 0;
        const tempo = wochen ? diff / wochen : null;
        if (bmi < 20) info += `<div class="hint warm">Dieses Ziel liegt unter einem gesunden Bereich (BMI ${fmt(bmi, 1)}). Der Coach wird dich eher beim Halten und Wohlfühlen begleiten. Magst du ein Ziel von mindestens ${fmt(20 * Math.pow(p.groesse / 100, 2), 1)} kg wählen?</div>`;
        if (diff <= 0) info += `<div class="hint warm">Dein Ziel ist nicht niedriger als dein aktuelles Gewicht – dann passt „Halten“ besser.</div>`;
        else if (tempo && tempo > 0.5) info += `<div class="hint warm">Das wären ${fmt(tempo, 2)} kg pro Woche – ziemlich sportlich. Gesund und nachhaltig sind 0,25–0,5 kg. Vorschlag: ca. ${Math.ceil(diff / 0.4)} Wochen.</div>`;
        else if (tempo) info += `<div class="hint">${fmt(diff, 1)} kg in ${wochen} Wochen = ca. ${fmt(tempo, 2)} kg pro Woche. Gut machbar. 👍</div>`;
      }
      body = `<h2>Dein Ziel</h2>
        <div class="choice">${ch("abnehmen", "Abnehmen", "Langsam und nachhaltig, mit kleinem Defizit")}${ch("halten", "Gewicht halten", "Bewusster essen, Überblick behalten")}</div>
        ${p.modus !== "halten" ? `<div class="row"><div class="grow"><label>Zielgewicht (kg)</label><input type="text" data-num inputmode="decimal" data-k="zielgewicht" value="${esc(p.zielgewicht ? String(p.zielgewicht).replace(".", ",") : "")}"></div>
        <div class="grow"><label>In wie vielen Wochen?</label><input type="text" data-num inputmode="numeric" data-k="zielwochen" value="${esc(p.zielwochen || "")}"></div></div>` : ""}
        ${info}
        ${pv ? `<div class="card" style="margin-top:14px"><div class="kv"><span>Grundumsatz</span><b>${fmt(pv.bmr)} kcal</b></div>
        <div class="kv"><span>Verbrauch im Alltag ohne Sport</span><b>${fmt(pv.alltag)} kcal</b></div>
        <div class="kv"><span>Eiweiß-Ziel</span><b>${pv.eiweiss[0]}–${pv.eiweiss[1]} g</b></div>
        <div class="small muted">Sport kommt an Sporttagen dazu. Eiweiß hilft, satt zu bleiben und Muskeln zu erhalten.</div></div>` : ""}`;
    } else {
      body = `<h2>So funktioniert's</h2>
        <ol class="guide">
          <li><b>Morgens wiegen</b> und dem Coach schicken, z. B. „64,8“. Gern auch Körperfett, wenn deine Waage das misst.</li>
          <li><b>Essen über den Tag schicken</b> – mit Uhrzeit und ungefährer Menge, oder einfach ein Foto. „12:30 Linsensalat, eine große Schüssel“ reicht.</li>
          <li><b>Getränke nicht vergessen:</b> Kaffee mit Milch, Saft, Wein zählen. Wasser und ungesüßten Tee kannst du als Liter angeben.</li>
          <li><b>Bewegung</b> mit Art, Dauer und Intensität: „45 Min. Yoga, ruhig“ oder „1 h spazieren“.</li>
          <li><b>Nicht perfekt sein müssen:</b> Ein Tag mit Kuchen ist kein Problem. Nicht kompensieren, am nächsten Tag ganz normal weiter.</li>
          <li>In der <b>Übersicht</b> siehst du deinen Wochenschnitt und einen sanften <b>Wochenrückblick</b> – auch mit dem, was dein innerer Kritiker gerade so sagt.</li>
        </ol>
        <div class="hint">Vor und während der Periode zeigt die Waage oft 0,5–2 kg mehr. Das ist Wasser, kein Fett – deshalb zählt der Wochenschnitt.</div>`;
    }
    root.innerHTML = `<div class="wrap">${steps}<div class="card">${body}<div class="error" id="err">${esc(errorMsg)}</div></div>
      <div class="row">${s > 0 ? `<button class="btn ghost" id="back">Zurück</button>` : ""}<div class="grow"></div>
      <button class="btn" id="next">${s === N - 1 ? "Los geht's 🌱" : "Weiter"}</button></div></div>`;

    root.querySelectorAll("[data-k]").forEach(el => {
      const upd = () => {
        p[el.dataset.k] = el.type === "checkbox" ? el.checked : ("num" in el.dataset ? toNum(el.value) : el.value);
      };
      el.oninput = upd;
      // Im Ziel-Schritt nach dem Verlassen des Feldes neu rechnen (Tempo, BMI-Hinweis)
      el.onchange = () => { upd(); if (s === 3 && "num" in el.dataset) renderOnboarding(); };
    });
    root.querySelectorAll("[data-ch]").forEach(b => b.onclick = () => { p[b.dataset.ch] = b.dataset.v; renderOnboarding(); });
    if (errorMsg) { const e = root.querySelector("#err"); if (e) e.scrollIntoView({ block: "center", behavior: "smooth" }); }
    const back = root.querySelector("#back"); if (back) back.onclick = () => { ob.step--; errorMsg = ""; renderOnboarding(); };
    root.querySelector("#next").onclick = async () => {
      errorMsg = "";
      if (s === 1) {
        const fehlt = [!p.name && "Name", !p.alter && "Alter", !p.groesse && "Größe", !p.gewicht && "Gewicht"].filter(Boolean);
        if (fehlt.length) { errorMsg = "Bitte noch ausfüllen: " + fehlt.join(", ") + "."; return renderOnboarding(); }
      }
      if (s === 1 && (p.alter < 16 || p.alter > 100 || p.groesse < 120 || p.groesse > 230 || p.gewicht < 35 || p.gewicht > 250)) { errorMsg = "Bitte prüf deine Angaben."; return renderOnboarding(); }
      if (s === 3 && p.modus !== "halten" && (!p.zielgewicht || !p.zielwochen)) { errorMsg = "Bitte Zielgewicht und Wochen angeben – oder „Gewicht halten“ wählen."; return renderOnboarding(); }
      if (s < N - 1) { ob.step++; return renderOnboarding(); }
      const btn = root.querySelector("#next"); btn.disabled = true; btn.textContent = "Speichere …";
      try {
        S = await api("/api/profile", "PUT", { profile: { ...p, onboarded: true } });
        tab = "coach"; render();
      } catch (e) { errorMsg = e.message; renderOnboarding(); }
    };
  }

  // ------------------------------------------------------------ Hauptansicht
  function renderMain() {
    const tabs = [["coach", "💬", "Coach"], ["uebersicht", "📊", "Übersicht"], ["protokoll", "📒", "Protokoll"], ["profil", "🙂", "Profil"]];
    let content = "";
    if (tab === "coach") content = viewCoach();
    else if (tab === "uebersicht") content = viewDashboard();
    else if (tab === "protokoll") content = viewProtokoll();
    else content = viewProfil();
    root.innerHTML = `<div class="wrap">${content}</div>
      ${tab === "coach" ? composerHtml() : ""}
      <nav class="tabs"><div class="inner">${tabs.map(([k, ic, t]) => `<button data-tab="${k}" class="${tab === k ? "on" : ""}"><span class="ic">${ic}</span>${t}</button>`).join("")}</div></nav>`;
    root.querySelectorAll("[data-tab]").forEach(b => b.onclick = () => { tab = b.dataset.tab; errorMsg = ""; renderMain(); if (tab === "coach") scrollDown(); });
    if (tab === "coach") bindCoach();
    if (tab === "uebersicht") bindDashboard();
    if (tab === "protokoll") bindProtokoll();
    if (tab === "profil") bindProfil();
  }

  // ------------------------------------------------------------ Coach
  function welcomeText() {
    const n = S.profile.name || "";
    return `Hallo ${n}! 🌱 Ich bin dein Coach und begleite dich ab heute.\n\n**So startest du:**\n- Morgens wiegen und mir das Gewicht schicken, z. B. „64,8“\n- Über den Tag schreiben, was du gegessen und getrunken hast – gern mit Uhrzeit oder als Foto 📷\n- Bewegung mit Dauer und Intensität, z. B. „1 h spazieren“\n\nIch schätze Kalorien und Eiweiß, trage alles ein und sage dir, was für heute noch übrig ist. Kein Abwiegen nötig, kein Druck – es zählt der Wochenschnitt.\n\nWas hast du heute schon gegessen?`;
  }

  function viewCoach() {
    const msgs = (S.chat || []).slice();
    let html = `<div class="top"><h1>Coach</h1><span class="sub">${dLabel(today())}</span></div><div class="chat" id="chat">`;
    if (!msgs.length) {
      html += `<div class="msg assistant">${md(welcomeText())}</div>`;
    }
    for (const m of msgs) html += `<div class="msg ${m.role === "assistant" ? "assistant" : "user"}">${m.role === "assistant" ? md(m.text) : esc(m.text).replace(/\n/g, "<br>")}${m.ts ? `<span class="ts">${esc(m.ts.slice(11))}</span>` : ""}</div>`;
    if (pendingUser) html += `<div class="msg user">${esc(pendingUser).replace(/\n/g, "<br>")}</div><div class="msg assistant pending">Rechne …</div>`;
    if (errorMsg) html += `<div class="msg assistant"><span class="error">${esc(errorMsg)}</span></div>`;
    html += `</div>`;
    return html;
  }

  function composerHtml() {
    const quick = !(S.chat || []).length ? `<div class="quick">${["Mein Gewicht heute: ", "Frühstück um 8 Uhr: ", "Wie viel ist heute noch übrig?"].map(q => `<button data-q="${esc(q)}">${esc(q.replace(/: $/, ""))}</button>`).join("")}</div>` : "";
    return `<div class="composer">
      ${pendingImg ? `<div class="preview"><img src="${pendingImg.url}" alt=""> Foto angehängt <button class="link" id="rmimg">entfernen</button></div>` : ""}
      <div class="inner" style="flex-direction:column;align-items:stretch">${quick}
      <div class="row" style="align-items:flex-end">
        <label class="icon" style="margin:0;display:flex;align-items:center;justify-content:center" title="Foto">📷<input type="file" accept="image/*" id="img" hidden></label>
        <textarea id="msg" rows="1" placeholder="Was hast du gegessen?">${esc(draft)}</textarea>
        <button class="send" id="send" ${busy ? "disabled" : ""}>➤</button>
      </div></div></div>`;
  }

  function scrollDown() { requestAnimationFrame(() => window.scrollTo(0, document.body.scrollHeight)); }

  function bindCoach() {
    const ta = root.querySelector("#msg");
    const grow = () => { ta.style.height = "auto"; ta.style.height = Math.min(140, ta.scrollHeight) + "px"; };
    ta.oninput = () => { draft = ta.value; grow(); };
    grow();
    root.querySelectorAll("[data-q]").forEach(b => b.onclick = () => {
      const q = b.dataset.q;
      if (q.endsWith(": ")) { draft = q; ta.value = q; ta.focus(); grow(); } else { draft = q; send(); }
    });
    root.querySelector("#send").onclick = send;
    ta.onkeydown = e => { if (e.key === "Enter" && !e.shiftKey && window.matchMedia("(pointer:fine)").matches) { e.preventDefault(); send(); } };
    const img = root.querySelector("#img");
    img.onchange = async () => {
      const f = img.files && img.files[0];
      if (!f) return;
      try { pendingImg = await shrink(f); } catch { errorMsg = "Das Foto konnte nicht gelesen werden."; }
      renderMain(); scrollDown();
    };
    const rm = root.querySelector("#rmimg"); if (rm) rm.onclick = () => { pendingImg = null; renderMain(); };
    scrollDown();
  }

  async function shrink(file) {
    const url = URL.createObjectURL(file);
    const im = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const max = 1280, k = Math.min(1, max / Math.max(im.width, im.height));
    const c = document.createElement("canvas");
    c.width = Math.round(im.width * k); c.height = Math.round(im.height * k);
    c.getContext("2d").drawImage(im, 0, 0, c.width, c.height);
    const dataUrl = c.toDataURL("image/jpeg", 0.82);
    URL.revokeObjectURL(url);
    return { type: "image/jpeg", data: dataUrl.split(",")[1], url: dataUrl };
  }

  async function send() {
    if (busy) return;
    const text = draft.trim();
    if (!text && !pendingImg) return;
    busy = true; errorMsg = "";
    pendingUser = (pendingImg ? "📷 " : "") + (text || "Foto");
    const img = pendingImg;
    draft = ""; pendingImg = null;
    renderMain(); scrollDown();
    try {
      S = await api("/api/chat", "POST", { message: text, image: img ? { type: img.type, data: img.data } : null, zeit: nowTime() });
    } catch (e) {
      errorMsg = e.message; draft = text; pendingImg = img;
    }
    busy = false; pendingUser = null;
    if (token) { renderMain(); scrollDown(); }
  }

  // ------------------------------------------------------------ Übersicht
  function viewDashboard() {
    const h = S.heute, w = S.wochenwerte, p = S.profile, v = S.verlauf || [];
    const lastW = [...v].reverse().find(x => x.gewicht != null);
    const delta = w.schnitt_7 != null && w.schnitt_vorwoche != null ? Math.round((w.schnitt_7 - w.schnitt_vorwoche) * 10) / 10 : null;
    const zielB = h.ziel_bilanz, zielE = h.eiweiss_ziel;
    const eiwPct = Math.min(100, Math.round((h.eiweiss / zielE[0]) * 100));
    const aufPct = Math.min(100, Math.round((h.aufnahme / Math.max(1, h.verbrauch + zielB[1])) * 100));
    const uebrig = h.uebrig_kcal;
    const modusTxt = p.modus === "halten" ? "Gewicht halten" : `Ziel ${fmt(p.zielgewicht, 1)} kg`;

    return `<div class="top"><h1>Übersicht</h1><span class="sub">${esc(modusTxt)}</span></div>
      <div class="tiles">
        <div class="tile"><div class="k">Gewicht zuletzt</div><div class="v">${lastW ? fmt(lastW.gewicht, 1) : "–"}</div><div class="d">${lastW ? dLabel(lastW.datum) : "noch kein Wert"}</div></div>
        <div class="tile"><div class="k">7-Tage-Schnitt</div><div class="v">${fmt(w.schnitt_7, 1)}</div><div class="d ${delta != null && delta <= 0 ? "good" : ""}">${delta != null ? `${delta > 0 ? "+" : delta < 0 ? "−" : "±"}${fmt(Math.abs(delta), 1)} kg zur Vorwoche` : "Vorwoche fehlt noch"}</div></div>
        <div class="tile"><div class="k">Ø Bilanz / Tag</div><div class="v">${sign(w.bilanz_schnitt)}</div><div class="d">Ziel ${sign(zielB[0])} bis ${sign(zielB[1])}</div></div>
        <div class="tile"><div class="k">Ø Eiweiß / Tag</div><div class="v">${w.eiweiss_schnitt != null ? fmt(w.eiweiss_schnitt) + " g" : "–"}</div><div class="d">Ziel ${zielE[0]}–${zielE[1]} g</div></div>
      </div>

      <div class="card"><h2>Heute</h2>
        <div class="kv"><span>Aufnahme</span><b>${fmt(h.aufnahme)} kcal</b></div>
        <div class="bar ${aufPct > 100 ? "warm" : ""}"><i style="width:${aufPct}%"></i></div>
        <div class="kv"><span>Verbrauch${h.sport ? ` (inkl. ${fmt(h.sport)} Sport)` : ""}</span><b>${fmt(h.verbrauch)} kcal</b></div>
        <div class="kv"><span>Bilanz</span><b>${sign(h.bilanz)} kcal</b></div>
        <div class="kv"><span>Eiweiß</span><b>${fmt(h.eiweiss)} / ${zielE[0]} g</b></div>
        <div class="bar"><i style="width:${eiwPct}%"></i></div>
        ${h.wasser_l != null ? `<div class="kv"><span>Wasser</span><b>${fmt(h.wasser_l, 1)} l</b></div>` : ""}
        <div class="hint">${h.hat_essen
          ? (uebrig[1] > 0 ? `Für heute sind noch ca. <b>${fmt(Math.max(0, uebrig[0]))}–${fmt(uebrig[1])} kcal</b> übrig${h.eiweiss_fehlt ? ` und <b>${h.eiweiss_fehlt} g Eiweiß</b>` : ""}.` : `Für heute bist du im Rahmen oder knapp drüber – völlig okay. Morgen einfach normal weiter.`)
          : `Noch nichts eingetragen. Schreib dem Coach einfach, was du gegessen hast.`}</div>
      </div>

      <div class="card"><h2>Gewichtsverlauf</h2>${weightChart(v, p)}
        <div class="legend"><span style="--c:#c9c1b4">Waage</span><span style="--c:var(--accent)">7-Tage-Schnitt</span>${p.modus !== "halten" && p.zielgewicht ? `<span style="--c:var(--warm)">Ziel</span>` : ""}</div>
        <div class="small muted" style="margin-top:8px">Die Waage schwankt täglich um bis zu 1–2 kg (Wasser, Salz, Zyklus). Aussagekräftig ist nur die grüne Linie.</div></div>

      <div class="card"><h2>Tagesbilanz (14 Tage)</h2>${balanceChart(v, zielB)}
        <div class="legend"><span style="--c:var(--accent)">im Ziel / darunter</span><span style="--c:var(--warm)">darüber</span><span style="--c:var(--accent-soft)">Zielbereich</span></div></div>

      <div class="card week"><h2>Deine Woche</h2>${weekHtml()}</div>`;
  }

  function weekHtml() {
    const wk = S.woche;
    let html = "";
    if (wk) {
      html += `<div class="small muted">Erstellt am ${dLabel(wk.erstellt)}</div>
        <div class="block lob"><b>Was gut lief 🌿</b><ul>${(wk.lob || []).map(x => `<li>${esc(x)}</li>`).join("")}</ul></div>
        <div class="block hin"><b>Sanfte Hinweise</b><ul>${(wk.hinweise || []).map(x => `<li>${esc(x)}</li>`).join("")}</ul></div>
        <div class="block krit"><b>Dein innerer Kritiker</b><p class="stimme">„${esc(wk.kritiker_sagt)}“</p><p>${esc(wk.kritiker_antwort)}</p></div>
        <div class="block lob"><b>Fokus für nächste Woche:</b> ${esc(wk.fokus)}</div>`;
    } else {
      html += `<p class="muted">Hier bekommst du einen freundlichen Rückblick: was gut lief, ein, zwei sanfte Hinweise und eine Antwort an deinen inneren Kritiker. Am besten nach ein paar Tagen Tracken.</p>`;
    }
    html += `<button class="btn ghost block" id="wk" ${busy ? "disabled" : ""}>${busy ? "Schreibe Rückblick …" : wk ? "Rückblick aktualisieren" : "Wochenrückblick erstellen"}</button>
      ${errorMsg ? `<div class="error">${esc(errorMsg)}</div>` : ""}`;
    return html;
  }

  function bindDashboard() {
    const b = root.querySelector("#wk");
    if (b) b.onclick = async () => {
      busy = true; errorMsg = ""; renderMain();
      try { S = await api("/api/woche", "POST"); } catch (e) { errorMsg = e.message; }
      busy = false; renderMain();
    };
  }

  function weightChart(v, p) {
    const end = today(), start = addDays(end, -29);
    const pts = v.filter(x => x.datum >= start && x.gewicht != null);
    if (pts.length < 1) return `<p class="muted">Noch keine Gewichtswerte – schick dem Coach morgens dein Gewicht.</p>`;
    const W = 360, H = 190, L = 30, R = 8, T = 10, B = 22;
    const idx = d => Math.round((new Date(d + "T12:00:00") - new Date(start + "T12:00:00")) / 864e5);
    const ws = pts.map(x => x.gewicht);
    let lo = Math.min(...ws), hi = Math.max(...ws);
    const ziel = p.modus !== "halten" ? Number(p.zielgewicht) : null;
    if (ziel && ziel >= lo - 3) lo = Math.min(lo, ziel);
    lo = Math.floor(lo - 0.5); hi = Math.ceil(hi + 0.5);
    const x = i => L + (i / 29) * (W - L - R);
    const y = g => T + (1 - (g - lo) / (hi - lo)) * (H - T - B);
    // 7-Tage-Schnitt
    const all = v.filter(q => q.gewicht != null);
    const avg = [];
    for (let i = 0; i < 30; i++) {
      const d = addDays(start, i), from = addDays(d, -6);
      const win = all.filter(q => q.datum >= from && q.datum <= d);
      if (win.length && pts.some(q => q.datum <= d)) avg.push([i, win.reduce((s, q) => s + q.gewicht, 0) / win.length]);
    }
    let s = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Gewichtsverlauf">`;
    const step = (hi - lo) > 6 ? 2 : 1;
    for (let g = lo; g <= hi; g += step) s += `<line x1="${L}" x2="${W - R}" y1="${y(g)}" y2="${y(g)}" stroke="#eee8df"/><text x="${L - 6}" y="${y(g) + 4}" font-size="10" text-anchor="end" fill="#9a9389">${g}</text>`;
    for (let i = 0; i < 30; i += 7) s += `<text x="${x(i)}" y="${H - 6}" font-size="10" text-anchor="middle" fill="#9a9389">${esc(dLabel(addDays(start, i)).split(" ")[1])}</text>`;
    if (ziel && ziel >= lo && ziel <= hi) s += `<line x1="${L}" x2="${W - R}" y1="${y(ziel)}" y2="${y(ziel)}" stroke="var(--warm)" stroke-dasharray="5 4"/>`;
    if (avg.length > 1) s += `<polyline fill="none" stroke="var(--accent)" stroke-width="3" stroke-linejoin="round" points="${avg.map(([i, g]) => `${x(i)},${y(g)}`).join(" ")}"/>`;
    for (const q of pts) s += `<circle cx="${x(idx(q.datum))}" cy="${y(q.gewicht)}" r="3" fill="#b9b0a2"><title>${esc(dLabel(q.datum))}: ${fmt(q.gewicht, 1)} kg</title></circle>`;
    return s + `</svg>`;
  }

  function balanceChart(v, zielB) {
    const end = today(), start = addDays(end, -13);
    const map = Object.fromEntries(v.map(q => [q.datum, q]));
    const vals = Array.from({ length: 14 }, (_, i) => { const d = addDays(start, i); return { d, b: map[d] ? map[d].bilanz : null }; });
    if (!vals.some(q => q.b != null)) return `<p class="muted">Noch keine Tage mit Essen eingetragen.</p>`;
    const W = 360, H = 170, L = 38, R = 8, T = 8, B = 22;
    const m = Math.max(800, ...vals.filter(q => q.b != null).map(q => Math.abs(q.b))) * 1.1;
    const y = b => T + (1 - (b + m) / (2 * m)) * (H - T - B);
    const bw = (W - L - R) / 14;
    let s = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Tagesbilanz">`;
    s += `<rect x="${L}" width="${W - L - R}" y="${y(zielB[1])}" height="${y(zielB[0]) - y(zielB[1])}" fill="var(--accent-soft)"/>`;
    for (const g of [-Math.round(m / 2 / 100) * 100, 0, Math.round(m / 2 / 100) * 100]) s += `<line x1="${L}" x2="${W - R}" y1="${y(g)}" y2="${y(g)}" stroke="${g === 0 ? "#cfc7ba" : "#eee8df"}"/><text x="${L - 6}" y="${y(g) + 4}" font-size="10" text-anchor="end" fill="#9a9389">${g > 0 ? "+" : ""}${g}</text>`;
    vals.forEach((q, i) => {
      const cx = L + i * bw + bw * 0.15, w = bw * 0.7;
      if (q.b != null) {
        const top = Math.min(y(0), y(q.b)), hgt = Math.abs(y(q.b) - y(0));
        s += `<rect x="${cx}" y="${top}" width="${w}" height="${Math.max(1, hgt)}" rx="3" fill="${q.b > zielB[1] ? "var(--warm)" : "var(--accent)"}"><title>${esc(dLabel(q.d))}: ${sign(q.b)} kcal</title></rect>`;
      }
      if (i % 2 === 0) s += `<text x="${cx + w / 2}" y="${H - 6}" font-size="10" text-anchor="middle" fill="#9a9389">${esc(dLabel(q.d).split(" ")[1])}</text>`;
    });
    return s + `</svg>`;
  }

  // ------------------------------------------------------------ Protokoll
  function viewProtokoll() {
    const days = S.days || {};
    const vmap = Object.fromEntries((S.verlauf || []).map(q => [q.datum, q]));
    const keys = Object.keys(days).sort().reverse().slice(0, 60);
    let html = `<div class="top"><h1>Protokoll</h1><span class="sub">${keys.length} ${keys.length === 1 ? "Tag" : "Tage"}</span></div><div class="card">`;
    if (!keys.length) html += `<p class="muted">Noch keine Einträge.</p>`;
    for (const d of keys) {
      const day = days[d], c = vmap[d] || {};
      const items = (day.eintraege || []).slice().sort((a, b) => String(a.zeit).localeCompare(String(b.zeit)));
      html += `<div class="day"><div class="head"><span>${dLabel(d)}${day.gewicht != null ? `<span class="pill">${fmt(day.gewicht, 1)} kg</span>` : ""}${day.zyklus ? `<span class="pill warm">${esc(day.zyklus)}</span>` : ""}</span>
        <span class="small muted">${c.aufnahme != null ? `${fmt(c.aufnahme)} kcal · ${fmt(c.eiweiss)} g` : ""}</span></div>
        ${c.bilanz != null ? `<div class="small muted">Verbrauch ${fmt(c.verbrauch)} · Bilanz ${sign(c.bilanz)}${day.wasser_l != null ? ` · Wasser ${fmt(day.wasser_l, 1)} l` : ""}</div>` : ""}
        ${day.notiz ? `<div class="small muted">${esc(day.notiz)}</div>` : ""}
        ${items.map(e => `<div class="entry"><span class="t">${esc(e.zeit || "")}</span><span class="grow">${e.typ === "sport" ? "🏃 " : ""}${esc(e.text)}</span>
          <span class="muted" style="white-space:nowrap">${e.typ === "sport" ? `${fmt(Math.round(e.kcal * 0.7))} kcal` : `${fmt(e.kcal)} kcal · ${fmt(e.eiweiss)} g`}</span>
          <button class="x" data-del="${esc(e.id)}" data-d="${d}" title="Löschen">✕</button></div>`).join("")}
        <button class="link small" data-w="${d}">Gewicht ${day.gewicht != null ? "ändern" : "eintragen"}</button></div>`;
    }
    html += `</div><p class="small muted center">Etwas falsch geschätzt? Sag es einfach dem Coach – z. B. „Der Kuchen war nur ein kleines Stück“.</p>`;
    return html;
  }

  function bindProtokoll() {
    root.querySelectorAll("[data-del]").forEach(b => b.onclick = async () => {
      if (!confirm("Diesen Eintrag löschen?")) return;
      try { S = await api("/api/day", "PUT", { datum: b.dataset.d, loeschen_id: b.dataset.del }); renderMain(); } catch (e) { alert(e.message); }
    });
    root.querySelectorAll("[data-w]").forEach(b => b.onclick = async () => {
      const cur = (S.days[b.dataset.w] || {}).gewicht;
      const v = prompt("Gewicht in kg (leer = löschen):", cur != null ? String(cur).replace(".", ",") : "");
      if (v === null) return;
      const n = v.trim() === "" ? null : Number(v.replace(",", "."));
      if (n !== null && (isNaN(n) || n < 30 || n > 250)) return alert("Bitte eine gültige Zahl eingeben.");
      try { S = await api("/api/day", "PUT", { datum: b.dataset.w, gewicht: n }); renderMain(); } catch (e) { alert(e.message); }
    });
  }

  // ------------------------------------------------------------ Profil
  function viewProfil() {
    const p = S.profile, h = S.heute;
    const f = (k, label, type, extra) => `<label>${label}</label><input type="text" ${type === "number" ? 'data-num inputmode="decimal"' : ""} data-p="${k}" value="${esc(type === "number" && p[k] != null && p[k] !== "" ? String(p[k]).replace(".", ",") : (p[k] ?? ""))}" ${extra || ""}>`;
    return `<div class="top"><h1>Profil</h1><span class="sub">${esc(p.name || "")}</span></div>
      <div class="card"><h2>Deine Werte</h2>
        <div class="kv"><span>Grundumsatz</span><b>${fmt(h.bmr)} kcal</b></div>
        <div class="kv"><span>Alltag ohne Sport</span><b>${fmt(h.alltag)} kcal</b></div>
        <div class="kv"><span>Ziel-Bilanz laut Rechnung</span><b>${sign(h.ziel_bilanz[0])} bis ${sign(h.ziel_bilanz[1])}</b></div>
        <div class="kv"><span>Eiweiß-Ziel</span><b>${h.eiweiss_ziel[0]}–${h.eiweiss_ziel[1]} g</b></div>
        <div class="small muted">Sport wird zu 70 % angerechnet, weil Schätzungen meist zu hoch liegen. Deshalb ist das Ziel-Defizit „laut Rechnung“ etwas größer als das echte.</div></div>
      <div class="card"><h2>Angaben</h2>
        ${f("name", "Name")}
        <div class="row"><div class="grow">${f("alter", "Alter", "number")}</div><div class="grow">${f("groesse", "Größe (cm)", "number")}</div></div>
        <label>Ziel</label><select data-p="modus"><option value="abnehmen" ${p.modus !== "halten" ? "selected" : ""}>Abnehmen</option><option value="halten" ${p.modus === "halten" ? "selected" : ""}>Gewicht halten</option></select>
        <div class="row"><div class="grow">${f("zielgewicht", "Zielgewicht (kg)", "number")}</div><div class="grow">${f("zielwochen", "Wochen", "number")}</div></div>
        <label>Alltag</label><select data-p="alltag">${[["sitzend", "Überwiegend sitzend"], ["gemischt", "Gemischt"], ["aktiv", "Viel auf den Beinen"]].map(([v, t]) => `<option value="${v}" ${p.alltag === v ? "selected" : ""}>${t}</option>`).join("")}</select>
        ${f("sport", "Sport")}
        ${f("ernaehrung", "Ernährung")}
        ${f("besonderheiten", "Besonderheiten")}
        <label class="row" style="color:var(--ink)"><input type="checkbox" data-p="zyklus" ${p.zyklus ? "checked" : ""}> Zyklus berücksichtigen</label>
        <br><button class="btn block" id="save">Speichern</button><div class="error" id="perr"></div></div>
      <div class="card"><h2>Daten</h2>
        <button class="btn ghost block" id="export">Meine Daten herunterladen</button><br><br>
        <button class="btn ghost block" id="clearchat">Chatverlauf leeren</button><br><br>
        <button class="btn ghost block" id="logout">Abmelden</button>
        <p class="small muted">Deine Daten liegen geschützt auf dem Server von Max und sind nur mit deinem Namen und deiner PIN erreichbar. Die Nachrichten an den Coach werden zur Auswertung an Claude (Anthropic) geschickt.</p></div>`;
  }

  function bindProfil() {
    root.querySelector("#save").onclick = async () => {
      const upd = {};
      root.querySelectorAll("[data-p]").forEach(el => {
        const k = el.dataset.p;
        upd[k] = el.type === "checkbox" ? el.checked : "num" in el.dataset ? toNum(el.value) : el.value;
      });
      try { S = await api("/api/profile", "PUT", { profile: upd }); renderMain(); }
      catch (e) { root.querySelector("#perr").textContent = e.message; }
    };
    root.querySelector("#export").onclick = () => {
      const blob = new Blob([JSON.stringify({ profile: S.profile, days: S.days }, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob); a.download = `kalorien-coach-${today()}.json`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    };
    root.querySelector("#clearchat").onclick = async () => {
      if (!confirm("Chatverlauf leeren? Deine eingetragenen Werte bleiben erhalten.")) return;
      try { S = await api("/api/chat-leeren", "POST"); renderMain(); } catch (e) { alert(e.message); }
    };
    root.querySelector("#logout").onclick = logout;
  }

  boot();
})();
