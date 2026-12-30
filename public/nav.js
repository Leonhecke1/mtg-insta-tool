// Gemeinsame Tab-Leiste unten + Service-Worker-Registrierung fuer alle Seiten.
(function () {
  const TABS = [
    { href: "/queue.html", label: "Freigabe", icon: '<path d="M5 12l4 4L19 6"/>' },
    { href: "/plan.html", label: "Plan", icon: '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M3 9h18M8 2v4M16 2v4"/>' },
    { href: "/news.html", label: "News", icon: '<path d="M4 5h13v14H6a2 2 0 0 1-2-2V5z"/><path d="M17 9h3v8a2 2 0 0 1-2 2"/><path d="M8 9h5M8 13h5"/>' },
    { href: "/", label: "Erstellen", icon: '<path d="M12 5v14M5 12h14"/>' },
    { href: "/profile.html", label: "Profil", icon: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/>' },
    { href: "/settings.html", label: "Optionen", icon: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>' },
  ];

  const style = document.createElement("style");
  // Farben/Groessen kommen aus den Tokens in style.css (Fallbacks fuer Seiten ohne style.css).
  // Die Tab-Leiste ist volle Breite, ihr Inhalt aber wie die Seiten auf 720px zentriert.
  style.textContent = `
    .tabbar { position: fixed; left: 0; right: 0; bottom: 0; z-index: 50;
      display: grid; grid-template-columns: repeat(${TABS.length}, minmax(0, 1fr));
      background: rgba(255,255,255,.94); backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px);
      border-top: 1px solid var(--line, #E2D9C6);
      padding-bottom: env(safe-area-inset-bottom, 0px);
      padding-left: max(env(safe-area-inset-left, 0px), calc((100% - var(--max-w, 720px)) / 2));
      padding-right: max(env(safe-area-inset-right, 0px), calc((100% - var(--max-w, 720px)) / 2)); }
    .tabbar a { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px;
      min-height: var(--tabbar-h, 56px); color: var(--muted, #7A7263); text-decoration: none;
      font-size: 11px; font-weight: 500; position: relative; -webkit-tap-highlight-color: transparent; }
    .tabbar a span:not(.badge) { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .tabbar a.active { color: var(--ink, #1F1D18); font-weight: 600; }
    .tabbar a:focus-visible { outline: 2px solid var(--ink, #1F1D18); outline-offset: -4px; border-radius: 12px; }
    .tabbar svg { width: 24px; height: 24px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
    .tabbar .badge[hidden] { display: none; }
    .tabbar .badge { position: absolute; top: 6px; left: calc(50% + 6px); min-width: 18px; height: 18px; padding: 0 5px;
      border-radius: 9px; background: var(--danger, #A23B2A); color: #fff; font-size: 11px; font-weight: 600; line-height: 18px; text-align: center; }
    /* Platz fuer Tab-Leiste + Fortschritts-Toasts. --toast-h setzt pollTasks().
       !important, weil einzelne Seiten body{padding-bottom} selbst setzen. */
    body { padding-bottom: calc(var(--tabbar-h, 56px) + 8px + var(--toast-h, 0px) + env(safe-area-inset-bottom, 0px)) !important; }
    /* Tastatur offen (Textfeld fokussiert, nur Touch): Leiste + Toasts weg, sonst verdecken sie das Feld */
    html.kb-open .tabbar, html.kb-open .tasks { display: none; }
  `;
  document.head.appendChild(style);

  const here = location.pathname === "/index.html" ? "/" : location.pathname;
  const nav = document.createElement("nav");
  nav.className = "tabbar";
  nav.innerHTML = TABS.map(
    (t) => `<a href="${t.href}" class="${t.href === here ? "active" : ""}" aria-label="${t.label}">
      <svg viewBox="0 0 24 24" aria-hidden="true">${t.icon}</svg><span>${t.label}</span>
      ${t.href === "/queue.html" ? '<span class="badge" id="navBadge" hidden></span>' : ""}</a>`
  ).join("");
  document.body.appendChild(nav);

  // Bildschirmtastatur: solange ein Textfeld fokussiert ist, Tab-Leiste ausblenden (nur Touch-Geraete)
  const touch = window.matchMedia && window.matchMedia("(hover: none) and (pointer: coarse)").matches;
  const NO_KB = /^(checkbox|radio|range|color|file|button|submit|reset|image)$/;
  const isTextField = (el) => !!el && (el.isContentEditable || el.tagName === "TEXTAREA" || el.tagName === "SELECT" ||
    (el.tagName === "INPUT" && !NO_KB.test(el.type)));
  if (touch) {
    document.addEventListener("focusin", (e) => {
      if (isTextField(e.target)) document.documentElement.classList.add("kb-open");
    });
    document.addEventListener("focusout", () => {
      // Fokuswechsel von Feld zu Feld nicht flackern lassen
      setTimeout(() => {
        if (!isTextField(document.activeElement)) document.documentElement.classList.remove("kb-open");
      }, 50);
    });
  }

  // Anzahl offener Entwuerfe als Badge (Tab + App-Icon, wo unterstuetzt)
  async function updateBadge() {
    try {
      const r = await fetch("/api/queue");
      if (!r.ok) return;
      const n = (await r.json()).filter((i) => i.status === "draft").length;
      const b = document.getElementById("navBadge");
      if (b) { b.textContent = String(n); b.hidden = n === 0; }
      if ("setAppBadge" in navigator) n ? navigator.setAppBadge(n).catch(() => {}) : navigator.clearAppBadge().catch(() => {});
    } catch {}
  }
  updateBadge();
  setInterval(updateBadge, 60000);
  window.updateNavBadge = updateBadge;

  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});

  // ---------------------------------------------------------------------
  // Hintergrund-Auftraege: Fortschritt auf jeder Seite ueber der Tab-Leiste.
  // Der Server arbeitet unabhaengig von der Seite weiter.
  // ---------------------------------------------------------------------
  const tstyle = document.createElement("style");
  tstyle.textContent = `
    .tasks { position: fixed; z-index: 49;
      left: max(8px, env(safe-area-inset-left, 0px)); right: max(8px, env(safe-area-inset-right, 0px));
      bottom: calc(var(--tabbar-h, 56px) + 8px + env(safe-area-inset-bottom, 0px));
      display: flex; flex-direction: column; gap: 6px; pointer-events: none; }
    .tasks .task { pointer-events: auto; background: var(--ink, #1F1D18); color: var(--on-ink, #F4EFE4); border-radius: 14px;
      padding: 10px 12px; box-shadow: var(--shadow-toast, 0 8px 24px rgba(0,0,0,.25)); font-size: 13px; line-height: 1.3;
      max-width: calc(var(--max-w, 720px) - 16px); margin: 0 auto; width: 100%; }
    .task .top { display: flex; justify-content: space-between; gap: 8px; align-items: center; }
    .task b { font-size: 14px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
    .task .pct { font-variant-numeric: tabular-nums; opacity: .8; flex: none; display: flex; align-items: center; gap: 6px; }
    .task .step { opacity: .8; margin: 2px 0 7px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .task .bar { height: 6px; border-radius: 3px; background: rgba(255,255,255,.18); overflow: hidden; }
    .task .bar i { display: block; height: 100%; background: #C2D8CB; transition: width .6s ease; }
    .task.indet .bar i { width: 35% !important; animation: tslide 1.2s infinite ease-in-out; }
    @keyframes tslide { 0% { margin-left: -35%; } 100% { margin-left: 100%; } }
    .tasks .task.done { background: var(--success, #2F6B3A); }
    .tasks .task.failed { background: var(--danger, #A23B2A); }
    .tasks .task.cancelled { background: #4A463E; }
    /* Seiten-Regeln (button{min-height…}, .err{color…}) duerfen hier nicht durchschlagen */
    .tasks .task a, .tasks .task button { all: unset; box-sizing: border-box; color: inherit; font: inherit; font-weight: 600;
      text-decoration: underline; cursor: pointer; -webkit-tap-highlight-color: transparent; }
    .tasks .task button:focus-visible, .tasks .task a:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; border-radius: 6px; }
    .tasks .task .pill-btn { text-decoration: none; font-size: 12px; font-weight: 600; line-height: 1; padding: 6px 10px;
      border: 1px solid rgba(255,255,255,.35); border-radius: 999px; white-space: nowrap; display: inline-flex; align-items: center; }
    .tasks .task .pill-btn:disabled { opacity: .6; cursor: default; }
    /* 26px sichtbar, ~44px Trefferflaeche */
    .tasks .task .pill-btn { position: relative; }
    .tasks .task .pill-btn::after { content: ""; position: absolute; inset: -9px -3px; }
    .tasks .task .x { text-decoration: none; font-size: 20px; line-height: 1; width: 40px; height: 40px; margin: -10px -8px -10px -4px;
      display: inline-flex; align-items: center; justify-content: center; flex: none; }
    .tasks .task .err, .tasks .task small { color: inherit; display: block; font-weight: 400; opacity: .85; font-size: 12px;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin: 0; }
    .task.slim { display: flex; align-items: center; gap: 10px; padding: 8px 12px; }
    .task.slim .lbl { flex: 1; min-width: 0; }
    .task.slim .lbl b { display: block; font-size: 13px; }
    .task.slim .ic { flex: none; }
  `;
  document.head.appendChild(tstyle);
  const box = document.createElement("div");
  box.className = "tasks";
  document.body.appendChild(box);

  const DISMISS_KEY = "fm-dismissed-tasks";
  const dismissed = new Set((() => { try { return JSON.parse(localStorage.getItem(DISMISS_KEY) || "[]"); } catch { return []; } })());
  const saveDismissed = () => { try { localStorage.setItem(DISMISS_KEY, JSON.stringify([...dismissed].slice(-50))); } catch {} };
  const lastStatus = {};
  let timer = null;
  let lastList = [];
  let expanded = false; // "+N" angetippt: alle zeigen
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  // Zeigt eingeklappt hoechstens 1 laufenden + 1 fertigen Auftrag; der Rest steckt hinter "+N".
  function renderTasks() {
    const recentMs = 10 * 60_000;
    const candidates = lastList.filter((t) => !dismissed.has(t.id) &&
      (t.status === "running" || Date.now() - new Date(t.finishedAt).getTime() < recentMs));
    const running = candidates.filter((t) => t.status === "running");
    const finished = candidates.filter((t) => t.status !== "running");
    if (running.length <= 1 && finished.length <= 1) expanded = false;
    const shownRunning = expanded ? running : running.slice(0, 1);
    const shownFinished = expanded ? finished.slice(0, 5) : finished.slice(0, 1);
    // Ein einziger "+N"/"Weniger"-Knopf am obersten Eintrag (statt je einer pro Gruppe)
    const hidden = running.length - shownRunning.length + (finished.length - shownFinished.length);
    const canCollapse = running.length > 1 || finished.length > 1;
    let toggleUsed = false;
    const toggle = () => {
      if (toggleUsed) return "";
      toggleUsed = true;
      return more(hidden, canCollapse);
    };
    const more = (n, showLess) => expanded
      ? (showLess ? `<button class="pill-btn" data-expand aria-expanded="true">Weniger</button>` : "")
      : n > 0 ? `<button class="pill-btn" data-expand aria-expanded="false" aria-label="${n} weitere anzeigen">+${n}</button>` : "";

    const html = [];
    shownRunning.forEach((t, i) => {
      const pct = t.progress == null ? null : Math.round(t.progress * 100);
      html.push(`<div class="task ${pct == null ? "indet" : ""}"><div class="top"><b>${esc(t.label)}</b><span class="pct">${pct == null ? "" : pct + " %"}
        ${i === 0 ? toggle() : ""}<button class="pill-btn" data-cancel="${t.id}">Abbrechen</button></span></div>
        <div class="step">${esc(t.step)}</div><div class="bar"><i style="width:${pct ?? 0}%"></i></div></div>`);
    });
    shownFinished.forEach((t, i) => {
      const extra = i === 0 ? toggle() : "";
      const x = `<button class="x" data-dismiss="${t.id}" aria-label="Ausblenden">×</button>`;
      if (t.status === "cancelled") {
        html.push(`<div class="task slim cancelled"><span class="ic" aria-hidden="true">■</span><span class="lbl"><b>${esc(t.label)}</b><small>Abgebrochen</small></span>${extra}${x}</div>`);
        return;
      }
      const ok = t.status === "done";
      // Fertig/Fehler als kompakte Zeile, damit nichts verdeckt wird
      const sub = ok ? (t.summary ? `<small>${esc(t.summary)}</small>` : "") : (t.error ? `<span class="err" title="${esc(t.error)}">${esc(t.error)}</span>` : "");
      const link = ok && location.pathname !== "/queue.html" ? '<a href="/queue.html">Ansehen</a>' : "";
      html.push(`<div class="task slim ${ok ? "done" : "failed"}"><span class="ic" aria-hidden="true">${ok ? "✓" : "✕"}</span>
        <span class="lbl"><b>${esc(t.label)}</b>${sub}</span>${link}${extra}${x}</div>`);
    });
    box.innerHTML = html.join("");
    measureTasks();
  }
  // Platz unten im body freihalten (Regel in style oben nutzt --toast-h)
  function measureTasks() {
    const h = box.childElementCount ? box.offsetHeight + 6 : 0;
    document.documentElement.style.setProperty("--toast-h", h + "px");
  }

  async function pollTasks() {
    clearTimeout(timer);
    let list = [];
    try {
      const r = await fetch("/api/tasks");
      if (r.ok) list = await r.json();
    } catch {}
    lastList = Array.isArray(list) ? list : [];

    let anyFinished = false;
    for (const t of list) {
      if (lastStatus[t.id] === "running" && t.status !== "running") anyFinished = true;
      lastStatus[t.id] = t.status;
    }
    if (anyFinished) {
      window.dispatchEvent(new CustomEvent("tasks-done"));
      updateBadge();
    }

    renderTasks();

    const running = lastList.some((t) => t.status === "running");
    timer = setTimeout(pollTasks, running ? 1500 : 15000);
  }
  box.addEventListener("click", async (e) => {
    const btn = e.target.closest("button");
    if (!btn) return;
    if (btn.hasAttribute("data-expand")) { expanded = !expanded; renderTasks(); return; }
    const cancelId = btn.dataset.cancel;
    if (cancelId) {
      btn.disabled = true;
      btn.textContent = "Bricht ab …";
      try { await fetch(`/api/tasks/${cancelId}/cancel`, { method: "POST" }); } catch {}
      pollTasks();
      return;
    }
    const id = btn.dataset.dismiss;
    if (!id) return;
    dismissed.add(id); saveDismissed(); renderTasks();
  });
  // Hoehe neu messen, wenn sich die Breite aendert (Umbruch)
  window.addEventListener("resize", measureTasks);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) pollTasks(); });
  // Seiten rufen das nach dem Start eines Auftrags auf, damit sofort angezeigt wird
  window.trackTasks = pollTasks;
  pollTasks();
})();
