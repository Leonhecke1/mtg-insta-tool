const state = { kind: "raw" };

const tabs = document.querySelectorAll(".source-tabs [data-kind]");
const rawInput = document.getElementById("raw-input");
const moxfieldInput = document.getElementById("moxfield-input");
const archidektInput = document.getElementById("archidekt-input");

tabs.forEach((tab) => {
  tab.addEventListener("click", () => {
    tabs.forEach((t) => {
      const on = t === tab;
      t.classList.toggle("on", on);
      t.setAttribute("aria-selected", String(on));
    });
    state.kind = tab.dataset.kind;
    rawInput.hidden = state.kind !== "raw";
    moxfieldInput.hidden = state.kind !== "moxfield";
    archidektInput.hidden = state.kind !== "archidekt";
  });
});

const generateBtn = document.getElementById("generate-btn");
const generateStatus = document.getElementById("generate-status");
const jobsList = document.getElementById("jobs-list");
const jobsEmpty = document.getElementById("jobs-empty");
const modalRoot = document.getElementById("edit-modal-root");

generateBtn.addEventListener("click", async () => {
  const useLlm = document.getElementById("use-llm").checked;

  const payload = { kind: state.kind, useLlm };
  if (state.kind === "raw") payload.raw = rawInput.value;
  if (state.kind === "moxfield") payload.moxfieldUrl = moxfieldInput.value;
  if (state.kind === "archidekt") payload.archidektUrl = archidektInput.value;

  generateBtn.disabled = true;
  generateStatus.textContent =
    "Slides werden erstellt … (Puppeteer + Scryfall" + (useLlm ? " + KI" : "") + ", kann etwas dauern)";

  try {
    const res = await fetch("/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Unbekannter Fehler");
    generateStatus.textContent = `Job ${data.id} gestartet: ${statusLabel(data.status)}`;
    await refreshJobs();
  } catch (err) {
    generateStatus.textContent = "Fehler: " + err.message;
  } finally {
    generateBtn.disabled = false;
  }
});

function statusLabel(status) {
  const map = {
    generating: "Läuft …",
    ready: "Fertig",
    failed: "Fehlgeschlagen",
  };
  return map[status] || status;
}

// Welche Slide-Kinds haben bearbeitbaren Text (siehe src/types.ts SlideKind
// und server.ts POST /api/jobs/:id/texts) - "upgrades" zeigt nur noch
// Bild+Preis, kein Freitext mehr, daher nicht mehr editierbar.
const EDITABLE_KINDS = new Set(["cover", "gameplan"]);

// Bumped jedes Mal, wenn eine Job-Karte tatsaechlich neu gebaut wird (siehe
// refreshJobs) - nur dann bekommen ihre Bilder einen frischen Cache-Buster.
// Verhindert, dass unveraenderte Jobs bei jedem 5s-Poll neu geladen werden
// (das Flackern kam vom alten ?t=Date.now() bei JEDEM Refresh).
const jobVersions = new Map();
const renderedJobs = new Map(); // jobId -> { el, snapshot }

// Eingeklappte Jobs bleiben in data/jobs.json erhalten (siehe README) -
// "ausblenden" ist rein clientseitig, ueberlebt aber Reloads via
// localStorage.
const COLLAPSED_KEY = "mtg-insta-tool:collapsedJobs";
const collapsedJobs = new Set(JSON.parse(localStorage.getItem(COLLAPSED_KEY) || "[]"));

function saveCollapsed() {
  localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsedJobs]));
}

const PILL_CLASS = { generating: "generating", ready: "ready", failed: "failed" };

function jobCard(job, version) {
  const el = document.createElement("section");
  const isCollapsed = collapsedJobs.has(job.id);
  el.className = "card job-card" + (isCollapsed ? " collapsed" : "");

  let hasEditable = false;
  const slides = (job.slideUrls || [])
    .map((url, i) => {
      const kind = (job.slideKinds || [])[i];
      const editable = EDITABLE_KINDS.has(kind);
      if (editable) hasEditable = true;
      return `<img src="${url}?v=${version}" alt="Slide ${i + 1}" loading="lazy" ${
        editable ? `class="editable" data-job="${job.id}" data-kind="${kind}" title="Text bearbeiten"` : ""
      } />`;
    })
    .join("");

  const deck = job.deckSummary
    ? `${escapeHtml(job.deckSummary.commander)} · ${job.deckSummary.cardCount} Karten · ${job.deckSummary.colorIdentity.join("")}`
    : "";

  const fallbackNote =
    job.usedFallbackNames && job.usedFallbackNames.length > 0
      ? `<div class="note warn small">Scryfall war für ${job.usedFallbackNames.length} Karte(n) nicht erreichbar – Daten von Moxfield/Archidekt verwendet.</div>`
      : "";

  const actions = [];
  if (job.zipUrl) {
    actions.push(`<a class="btn btn-primary zip-link" href="${job.zipUrl}" download>ZIP herunterladen</a>`);
  }
  if (job.captionUrl) {
    actions.push(`<a class="btn btn-sm" href="${job.captionUrl}" target="_blank" rel="noopener">caption.txt</a>`);
  }
  if (job.status === "ready") {
    actions.push(`<button type="button" class="btn btn-sm" data-edit-caption data-job="${job.id}">Caption bearbeiten</button>`);
  }

  el.innerHTML = `
    <div class="job-header">
      <span class="pill ${PILL_CLASS[job.status] || "neutral"}">${statusLabel(job.status)}</span>
      <span class="job-id">${job.id}</span>
      <span class="deck-line-inline truncate">${deck}</span>
      <button type="button" class="btn btn-ghost btn-icon collapse-toggle" data-toggle-collapse data-job="${job.id}"
        aria-expanded="${!isCollapsed}" aria-label="Job ein-/ausklappen">${isCollapsed ? "▸" : "▾"}</button>
    </div>
    <div class="job-body">
      ${deck ? `<div class="deck-line">${deck}</div>` : ""}
      ${fallbackNote}
      ${job.error ? `<div class="note danger small break">${escapeHtml(job.error)}</div>` : ""}
      ${slides ? `<div class="slides">${slides}</div>` : ""}
      ${hasEditable ? `<p class="small muted slides-hint">Markierte Slides antippen, um den Text zu ändern.</p>` : ""}
      ${actions.length ? `<div class="btn-row job-actions">${actions.join("")}</div>` : ""}
    </div>
  `;

  return el;
}

/**
 * Baut nur Job-Karten neu, deren Daten sich seit dem letzten Poll
 * tatsaechlich geaendert haben (Snapshot-Vergleich) - unveraenderte Karten
 * bleiben unangetastet im DOM (kein Bild-Reload, kein Flackern). Reihenfolge
 * wird ueber appendChild-Verschieben hergestellt, ohne die Knoten neu zu
 * erzeugen.
 */
async function refreshJobs() {
  const res = await fetch("/api/jobs");
  const jobs = await res.json();

  const seenIds = new Set();
  for (const job of jobs) {
    seenIds.add(job.id);
    const snapshot = JSON.stringify(job);
    const existing = renderedJobs.get(job.id);

    if (!existing || existing.snapshot !== snapshot) {
      const version = (jobVersions.get(job.id) || 0) + 1;
      jobVersions.set(job.id, version);
      const el = jobCard(job, version);
      if (existing) {
        existing.el.replaceWith(el);
      }
      renderedJobs.set(job.id, { el, snapshot });
    }
  }

  for (const [id, entry] of renderedJobs) {
    if (!seenIds.has(id)) {
      entry.el.remove();
      renderedJobs.delete(id);
      jobVersions.delete(id);
    }
  }

  // Reihenfolge (Server liefert neueste zuerst) herstellen, ohne
  // unveraenderte Knoten neu zu erzeugen - appendChild verschiebt
  // bestehende Knoten nur, laedt Bilder nicht neu.
  jobs.forEach((job) => {
    const entry = renderedJobs.get(job.id);
    if (entry) jobsList.appendChild(entry.el);
  });

  jobsEmpty.hidden = jobs.length > 0;
}

// --- Text-Editor (Bottom-Sheet) ----------------------------------------

function closeModal() {
  modalRoot.innerHTML = "";
}

// Haelt das Sheet ueber der iOS-Tastatur: die sichtbare Hoehe
// (visualViewport) wird als --vvh an den Scrim gegeben, damit die
// Speichern-Leiste nie verdeckt wird.
function fitSheetToViewport() {
  const scrim = modalRoot.querySelector(".sheet-scrim");
  const vv = window.visualViewport;
  if (!scrim || !vv) return;
  scrim.style.top = vv.offsetTop + "px";
  scrim.style.height = vv.height + "px";
  scrim.style.bottom = "auto";
  scrim.style.setProperty("--vvh", vv.height + "px");
}
if (window.visualViewport) {
  visualViewport.addEventListener("resize", fitSheetToViewport);
  visualViewport.addEventListener("scroll", fitSheetToViewport);
}

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && modalRoot.firstElementChild) closeModal();
});

function modalShell(title, bodyHtml, { canSave = true } = {}) {
  modalRoot.innerHTML = `
    <div class="sheet-scrim">
      <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <div class="sheet-head">
          <h3 id="modal-title">${title}</h3>
          <button type="button" class="btn btn-ghost btn-icon" id="modal-close" aria-label="Schließen">×</button>
        </div>
        <div class="sheet-body">
          ${bodyHtml}
          <p id="modal-status" class="small muted" aria-live="polite"></p>
        </div>
        <div class="sheet-actions">
          <button type="button" class="btn" id="modal-cancel">Abbrechen</button>
          ${canSave ? `<button type="button" id="modal-save" class="btn btn-primary">Speichern</button>` : ""}
        </div>
      </div>
    </div>
  `;
  modalRoot.querySelector(".sheet-scrim").addEventListener("click", (e) => {
    if (e.target.classList.contains("sheet-scrim")) closeModal();
  });
  document.getElementById("modal-cancel").addEventListener("click", closeModal);
  document.getElementById("modal-close").addEventListener("click", closeModal);
  fitSheetToViewport();
}

async function saveTexts(jobId, patch) {
  const statusEl = document.getElementById("modal-status");
  const saveBtn = document.getElementById("modal-save");
  saveBtn.disabled = true;
  saveBtn.textContent = "Rendert …";
  statusEl.textContent = "Slides werden neu gerendert …";
  try {
    const res = await fetch(`/api/jobs/${jobId}/texts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Unbekannter Fehler");
    closeModal();
    await refreshJobs();
  } catch (err) {
    statusEl.textContent = "Fehler: " + err.message;
    saveBtn.disabled = false;
    saveBtn.textContent = "Speichern";
  }
}

function openCoverEditor(jobId, texts) {
  modalShell(
    "Cover bearbeiten",
    `
    <div class="field"><label for="f-flavor">Badge</label><input id="f-flavor" type="text" value="${escapeHtml(texts.flavor)}" /></div>
    <div class="field"><label for="f-tagline">Tagline</label><textarea id="f-tagline" rows="2">${escapeHtml(texts.tagline)}</textarea></div>
    `
  );
  document.getElementById("modal-save").addEventListener("click", () => {
    saveTexts(jobId, {
      flavor: document.getElementById("f-flavor").value,
      tagline: document.getElementById("f-tagline").value,
    });
  });
}

function openGameplanEditor(jobId, texts) {
  const paragraphs = texts.gameplan.paragraphs.join("\n\n");
  const [s1, s2, s3] = texts.gameplan.steps;
  modalShell(
    "Gameplan bearbeiten",
    `
    <div class="field"><label for="f-paragraphs">Absätze</label>
      <textarea id="f-paragraphs" rows="8">${escapeHtml(paragraphs)}</textarea>
      <span class="hint">Leerzeile = neuer Absatz</span>
    </div>
    <div class="field"><label for="f-step1">Schritt 01</label><input id="f-step1" type="text" value="${escapeHtml(s1 || "")}" /></div>
    <div class="field"><label for="f-step2">Schritt 02</label><input id="f-step2" type="text" value="${escapeHtml(s2 || "")}" /></div>
    <div class="field"><label for="f-step3">Schritt 03</label><input id="f-step3" type="text" value="${escapeHtml(s3 || "")}" /></div>
    `
  );
  document.getElementById("modal-save").addEventListener("click", () => {
    const paragraphs = document
      .getElementById("f-paragraphs")
      .value.split(/\n\s*\n/)
      .map((p) => p.trim())
      .filter(Boolean);
    saveTexts(jobId, {
      gameplan: {
        paragraphs,
        steps: [
          document.getElementById("f-step1").value,
          document.getElementById("f-step2").value,
          document.getElementById("f-step3").value,
        ],
      },
    });
  });
}

function openCaptionEditor(jobId, texts) {
  modalShell(
    "Caption bearbeiten",
    `
    <div class="field"><label for="f-body">Text</label><textarea id="f-body" rows="6">${escapeHtml(texts.caption.body)}</textarea></div>
    <div class="field"><label for="f-hashtags">Hashtags</label>
      <input id="f-hashtags" type="text" autocapitalize="off" value="${escapeHtml(texts.caption.hashtags.join(" "))}" />
      <span class="hint">Mit Leerzeichen getrennt</span>
    </div>
    `
  );
  document.getElementById("modal-save").addEventListener("click", () => {
    const hashtags = document
      .getElementById("f-hashtags")
      .value.split(/\s+/)
      .map((h) => h.trim())
      .filter(Boolean);
    saveTexts(jobId, { caption: { body: document.getElementById("f-body").value, hashtags } });
  });
}

async function openEditModal(jobId, kind) {
  modalShell("Lädt …", "", { canSave: false });
  const res = await fetch(`/api/jobs/${jobId}`);
  const data = await res.json();
  if (!res.ok || !data.texts) {
    modalShell("Fehler", `<p>${escapeHtml(data.error || "Texte nicht gefunden")}</p>`, { canSave: false });
    return;
  }
  if (kind === "cover") openCoverEditor(jobId, data.texts);
  else if (kind === "gameplan") openGameplanEditor(jobId, data.texts);
  else if (kind === "caption") openCaptionEditor(jobId, data.texts);
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

jobsList.addEventListener("click", (e) => {
  const toggleBtn = e.target.closest("[data-toggle-collapse]");
  if (toggleBtn) {
    const id = toggleBtn.dataset.job;
    const card = toggleBtn.closest(".job-card");
    const collapse = !collapsedJobs.has(id);
    if (collapse) collapsedJobs.add(id);
    else collapsedJobs.delete(id);
    card.classList.toggle("collapsed", collapse);
    toggleBtn.textContent = collapse ? "▸" : "▾";
    toggleBtn.setAttribute("aria-expanded", String(!collapse));
    saveCollapsed();
    return;
  }

  const img = e.target.closest("img.editable");
  if (img) {
    openEditModal(img.dataset.job, img.dataset.kind);
    return;
  }
  const captionBtn = e.target.closest("[data-edit-caption]");
  if (captionBtn) {
    openEditModal(captionBtn.dataset.job, "caption");
  }
});

refreshJobs();
setInterval(refreshJobs, 5000);
