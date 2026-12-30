import * as path from "path";
import express from "express";
import { nanoid } from "nanoid";
import { config, instagramConfigured } from "./config";
import { renderDeckTech, runPipeline } from "./pipeline";
import { createJob, getJob, initJobs, listJobs, updateJob } from "./jobs/jobStore";
import { killAllRenders } from "./render/procs";
import { GeneratedTexts, Job } from "./types";
import { ensureJpegs } from "./render/renderer";
import { buildReel, reelCoverPath, reelHook } from "./render/reel";
import {
  addItem,
  getItem,
  getItemByToken,
  listItems,
  QueueItem,
  QueueKind,
  updateItem,
} from "./queue/queueStore";
import { mediaUrls, runDailyNow, runSchedulerNow, startScheduler } from "./queue/scheduler";
import { fetchNextDeck, isDayTaken, planInfo } from "./sourcing/dailyDeck";
import { draftCombo } from "./combos/comboDraft";
import { comboIdFrom } from "./combos/spellbook";
import { cancelTask, getTask, listTasks, startTask } from "./tasks/tasks";
import { creditFromText, igCaption } from "./skills/igCaption";
import { lintCaption } from "./skills/caption";
import { humanize } from "./skills/human";
import { analyzeProfile, saveAnswers } from "./skills/profile";
import { carouselDraftsOnReelDays, checkPlan } from "./skills/plan";
import { getSettings, saveSettings } from "./settings/appSettings";
import { customNews, getNews, listNews, markDrafted, NewsItem, pollNews, setAutoDrafter } from "./news/news";
import { newsCaption, renderNewsGraphic, renderSpoilerCarousel } from "./render/news";
import { applyPronunciation, DEFAULT_RULES, getRules, saveRules } from "./settings/pronunciation";
import * as fs from "fs";
import { authEnabled, handleLogin, handleLogout, requireAuth } from "./auth";
import { ttsCheck } from "./ttsCheck";
import { lastDialogueVoices } from "./render/table/voices";
import {
  addSubscription,
  notify,
  removeSubscription,
  subscriptionCount,
  vapidPublicKey,
} from "./push/push";

const app = express();
// Hinter Caddy: echte Client-IP und https-Erkennung (Secure-Cookie)
app.set("trust proxy", true);
app.use(express.json({ limit: "2mb" }));

// --- Oeffentliche Media-URLs fuer die Instagram-API (VOR Basic Auth) ---
// Instagram laedt Bilder/Videos selbst per URL. Nur Dateien von Queue-Items
// sind erreichbar, und nur ueber deren unratbaren Token.
app.get("/media/:token/:file", (req, res) => {
  const item = getItemByToken(req.params.token);
  const index = parseInt(req.params.file, 10);
  if (!item || item.status === "rejected" || !(index >= 0) || !item.mediaFiles[index]) {
    return res.status(404).end();
  }
  res.sendFile(item.mediaFiles[index]);
});

// --- Login (Cookie statt Basic Auth, damit die iOS-Web-App funktioniert) ---
app.post("/api/login", handleLogin);
app.post("/api/logout", handleLogout);
if (authEnabled()) {
  app.use(requireAuth);
} else {
  console.warn(
    "[server] BASIC_AUTH_USER/BASIC_AUTH_PASS not set - web UI is reachable WITHOUT password protection!"
  );
}

app.use(
  express.static(path.join(__dirname, "..", "public"), {
    setHeaders: (res, file) => {
      // Service Worker nie cachen, sonst kommen Updates nicht an
      if (file.endsWith("sw.js")) res.setHeader("Cache-Control", "no-cache");
    },
  })
);

// --- Push-Benachrichtigungen ---
app.get("/api/push/key", (_req, res) => {
  res.json({ publicKey: vapidPublicKey(), subscriptions: subscriptionCount() });
});
app.post("/api/push/subscribe", (req, res) => {
  const sub = req.body;
  if (!sub?.endpoint || !sub?.keys?.p256dh || !sub?.keys?.auth) {
    return res.status(400).json({ error: "invalid subscription" });
  }
  addSubscription(sub);
  res.json({ ok: true });
});
app.post("/api/push/unsubscribe", (req, res) => {
  if (req.body?.endpoint) removeSubscription(req.body.endpoint);
  res.json({ ok: true });
});
app.post("/api/push/test", async (_req, res) => {
  await notify({ title: "floating.mana", body: "Benachrichtigungen funktionieren.", tag: "test" });
  res.json({ ok: true, subscriptions: subscriptionCount() });
});
app.use("/out", express.static(config.outDir));

function toSummary(job: Job) {
  return {
    id: job.id,
    createdAt: job.createdAt,
    status: job.status,
    error: job.error,
    deckSummary: job.result?.deckSummary,
    slideUrls: job.result?.slideFiles.map((f) => `/out/${job.id}/${path.basename(f)}`),
    slideKinds: job.result?.slideKinds,
    captionUrl: job.result ? `/out/${job.id}/caption.txt` : undefined,
    zipUrl: job.result ? `/out/${job.id}/${path.basename(job.result.zipFile)}` : undefined,
    usedFallbackNames: job.result?.usedFallbackNames ?? [],
  };
}

app.get("/api/jobs", (_req, res) => {
  // Ein kaputter Job darf nicht die ganze Liste leeren
  const out = [];
  for (const job of listJobs()) {
    try {
      out.push(toSummary(job));
    } catch (err) {
      console.error(`[jobs] Job ${job.id} nicht lesbar:`, err instanceof Error ? err.message : err);
    }
  }
  res.json(out);
});

app.get("/api/jobs/:id", (req, res) => {
  const job = getJob(req.params.id);
  if (!job) return res.status(404).json({ error: "Job not found" });
  res.json({
    ...toSummary(job),
    caption: job.result?.caption,
    texts: job.result?.texts,
  });
});

app.post("/api/jobs", async (req, res) => {
  const body = req.body ?? {};
  const kind =
    body.kind === "moxfield" ? "moxfield" : body.kind === "archidekt" ? "archidekt" : "raw";
  const useLlm = body.useLlm === true;

  if (kind === "raw" && !body.raw) {
    return res.status(400).json({ error: "raw decklist missing" });
  }
  if (kind === "moxfield" && !body.moxfieldUrl) {
    return res.status(400).json({ error: "moxfieldUrl missing" });
  }
  if (kind === "archidekt" && !body.archidektUrl) {
    return res.status(400).json({ error: "archidektUrl missing" });
  }

  const jobId = nanoid(10);
  const job: Job = {
    id: jobId,
    createdAt: new Date().toISOString(),
    status: "generating",
    input: { kind, raw: body.raw, moxfieldUrl: body.moxfieldUrl, archidektUrl: body.archidektUrl },
  };
  createJob(job);

  try {
    const result = await runPipeline(
      { kind, raw: body.raw, moxfieldUrl: body.moxfieldUrl, archidektUrl: body.archidektUrl },
      { jobId, useLlm }
    );

    updateJob(jobId, {
      status: "ready",
      result: {
        jobDir: result.jobDir,
        slideFiles: result.slideFiles,
        slideKinds: result.slideKinds,
        captionFile: result.captionFile,
        zipFile: result.zipFile,
        caption: result.caption,
        usedFallbackNames: result.usedFallbackNames,
        deck: result.deck,
        texts: result.texts,
        deckSummary: {
          commander: result.deck.commanders.map((c) => c.name).join(" & "),
          cardCount: result.deck.cardCount,
          totalPriceEur: result.deck.totalPriceEur,
          colorIdentity: result.deck.colorIdentity,
        },
      },
    });

    res.json(toSummary(getJob(jobId)!));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    updateJob(jobId, { status: "failed", error: message });
    res.status(500).json({ error: message, jobId });
  }
});

/**
 * Eigene Texte hinterlegen (v.a. wenn kein LLM konfiguriert ist): Body
 * enthaelt nur die zu aendernden Felder von GeneratedTexts (tagline,
 * gameplan, caption), Rest bleibt wie zuletzt. Rendert danach
 * Slides/Caption/ZIP neu, OHNE Parser/Scryfall/LLM erneut anzustossen.
 */
app.post("/api/jobs/:id/texts", async (req, res) => {
  const job = getJob(req.params.id);
  if (!job?.result) {
    return res.status(404).json({ error: "Job (with result) not found" });
  }

  const patch = req.body ?? {};
  const merged: GeneratedTexts = {
    tagline: typeof patch.tagline === "string" ? patch.tagline : job.result.texts.tagline,
    flavor: typeof patch.flavor === "string" ? patch.flavor : job.result.texts.flavor,
    gameplan: patch.gameplan ?? job.result.texts.gameplan,
    caption: patch.caption ?? job.result.texts.caption,
  };

  try {
    const sourceUrl = job.input.moxfieldUrl ?? job.input.archidektUrl;
    const rendered = await renderDeckTech(job.result.deck, merged, job.id, sourceUrl);
    updateJob(job.id, {
      status: "ready",
      result: {
        ...job.result,
        slideFiles: rendered.slideFiles,
        slideKinds: rendered.slideKinds,
        captionFile: rendered.captionFile,
        zipFile: rendered.zipFile,
        caption: rendered.caption,
        texts: merged,
      },
    });
    res.json({ ...toSummary(getJob(job.id)!), texts: merged });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// ---------------------------------------------------------------------------
// Freigabe-Queue (UI: /queue.html). Nichts wird ohne "approve" veroeffentlicht.
// ---------------------------------------------------------------------------

function toQueueSummary(item: QueueItem) {
  return {
    ...item,
    mediaFiles: undefined,
    previewUrls: item.mediaFiles.map(
      (f, i) => `/media/${item.mediaToken}/${i}${path.extname(f)}`
    ),
    publicUrls: config.publicBaseUrl ? mediaUrls(item) : [],
    // /ig-caption-Pruefung fuer die Anzeige in der Freigabe
    lint: item.caption && item.kind !== "comment_reply" ? lintCaption(item.caption, item.keywords) : undefined,
  };
}

/** Kartennamen eines Queue-Eintrags (fuer den Humanizer-Schutz) */
function cardNamesFor(itemId?: string): string[] {
  const item = itemId ? getItem(itemId) : undefined;
  const deck = item?.sourceJobId ? getJob(item.sourceJobId)?.result?.deck : undefined;
  return deck ? [...deck.commanders, ...deck.mainboard].map((c) => c.name) : [];
}

app.post("/api/lint/caption", (req, res) => {
  const text = String(req.body?.text ?? "");
  const keywords = Array.isArray(req.body?.keywords) ? req.body.keywords.map(String) : [];
  res.json(lintCaption(text, keywords));
});

/** /ig-human auf einen Text anwenden (Kartennamen des Eintrags bleiben unangetastet) */
app.post("/api/humanize", (req, res) => {
  const text = String(req.body?.text ?? "").slice(0, 5000);
  res.json(humanize(text, cardNamesFor(req.body?.itemId)));
});

function validateForApproval(item: QueueItem): string | null {
  if (item.kind === "comment_reply") {
    return item.replyText?.trim() ? null : "Reply text is empty";
  }
  if (item.mediaFiles.length === 0) return "No media";
  if (item.kind === "carousel" && item.mediaFiles.length > 10) return "Max. 10 slides per carousel";
  if (item.mediaFiles.some((f) => !fs.existsSync(f))) return "Media file missing on disk";
  return null;
}

app.get("/api/queue", (_req, res) => {
  res.json(listItems().map(toQueueSummary));
});

/**
 * Neues Item aus einem fertigen Job anlegen (Status: draft).
 * Body: { jobId, kind: "carousel"|"image"|"story", scheduledAt, slides?: number[] (1-basiert), caption? }
 *   oder { kind: "reel", videoFile (Pfad relativ zu OUT_DIR), scheduledAt, caption }
 */
app.post("/api/queue", async (req, res) => {
  const body = req.body ?? {};
  const kind = body.kind as QueueKind;
  if (!["carousel", "image", "story", "reel"].includes(kind)) {
    return res.status(400).json({ error: "kind must be carousel|image|story|reel" });
  }
  const scheduledAt = new Date(body.scheduledAt ?? Date.now());
  if (isNaN(scheduledAt.getTime())) return res.status(400).json({ error: "invalid scheduledAt" });

  // Doppelte Deck-Posts verhindern (z. B. manuell eingeplant, was die Automatik gerade angelegt hat).
  // Mit force: true trotzdem anlegen. News-Entwuerfe laufen nicht hierueber und bleiben zusaetzlich erlaubt.
  if (["reel", "carousel", "image"].includes(kind) && !body.force) {
    const problems: string[] = [];
    if (isDayTaken(scheduledAt)) {
      problems.push(`Am ${scheduledAt.toLocaleDateString("de-DE", { weekday: "long", day: "numeric", month: "numeric" })} ist schon ein Deck-Post geplant.`);
    }
    const sameJob = body.jobId
      ? listItems().find((i) => i.sourceJobId === body.jobId && ["draft", "approved"].includes(i.status) && i.origin !== "news")
      : undefined;
    if (sameJob) {
      problems.push(`Dieses Deck hat schon einen offenen Entwurf (${new Date(sameJob.scheduledAt).toLocaleDateString("de-DE")}).`);
    }
    if (problems.length) return res.status(409).json({ error: problems.join(" "), conflict: true });
  }

  // Eingaben sofort pruefen, die langsame Arbeit laeuft als Hintergrund-Auftrag
  const job = body.jobId ? getJob(body.jobId) : undefined;
  let videoFile: string | undefined;
  if (kind === "reel" && !body.jobId) {
    videoFile = path.resolve(config.outDir, String(body.videoFile ?? ""));
    if (!videoFile.startsWith(config.outDir + path.sep) || !fs.existsSync(videoFile)) {
      return res.status(400).json({ error: "videoFile not found in OUT_DIR" });
    }
  } else if (!job?.result) {
    return res.status(404).json({ error: "Job (with result) not found" });
  }
  const result = job?.result;
  const KIND_DE: Record<string, string> = { carousel: "Carousel", image: "Bild", story: "Story", reel: "Reel" };

  const task = startTask(
    `${KIND_DE[kind]}: ${result?.deckSummary?.commander ?? "Video"}`,
    async (report) => {
      let mediaFiles: string[] = [];
      let caption: string | undefined = body.caption;
      let label = body.label as string | undefined;
      let ig: ReturnType<typeof igCaption> | undefined;

      if (kind === "reel" && result) {
        // Animiertes Reel aus dem Deck (eigene Szenen, kein Slide-Zoom)
        const hookIn = typeof body.hook === "string" ? body.hook : undefined;
        // Stil aus "Eigenen Post einplanen" (leer = automatisch: Einstellung + Anteil Tisch-Reels)
        const style = reelStyleFrom(body.style);
        const video = await buildReel(result.deck, result.jobDir, { hook: hookIn, onProgress: report, style });
        const hook = style ? reelHook(result.deck, hookIn, style) : reelHook(result.deck, hookIn);
        const cover = reelCoverPath(video);
        mediaFiles = fs.existsSync(cover) ? [video, cover] : [video];
        ig = igCaption(result.deck, { kind: "reel", archidektUrl: job?.input.archidektUrl, creditUser: creditFromText(result.texts.caption.body) });
        caption = caption ?? ig.caption;
        label = label ?? `${result.deckSummary?.commander ?? ""} · "${hook}"`;
      } else if (kind === "reel" && videoFile) {
        mediaFiles = [videoFile];
      } else if (result) {
        report("Bereite Bilder vor", 0.3);
        let pngs = result.slideFiles;
        if (Array.isArray(body.slides) && body.slides.length) {
          pngs = body.slides.map((n: number) => pngs[n - 1]).filter(Boolean);
        }
        if (kind !== "carousel") pngs = pngs.slice(0, 1);
        mediaFiles = await ensureJpegs(pngs);
        ig = igCaption(result.deck, { kind: kind === "carousel" ? "carousel" : "image", archidektUrl: job?.input.archidektUrl, creditUser: creditFromText(result.texts.caption.body) });
        caption = caption ?? ig.caption;
        label = label ?? result.deckSummary?.commander;
      }

      const item: QueueItem = {
        id: nanoid(10),
        kind,
        status: "draft",
        createdAt: new Date().toISOString(),
        scheduledAt: scheduledAt.toISOString(),
        mediaToken: nanoid(24),
        mediaFiles,
        caption: kind === "story" ? undefined : caption,
        firstComment: kind === "story" ? undefined : ig?.firstComment ?? undefined,
        keywords: ig?.keywords,
        sourceJobId: body.jobId,
        label,
      };
      addItem(item);
      return { itemId: item.id, label };
    },
    { notifyOnDone: (r) => `${r.label ?? "Entwurf"} wartet auf Freigabe.` }
  );
  res.status(202).json({ taskId: task.id });
});

// --- Hintergrund-Auftraege (Fortschritt fuer die App) ---
app.get("/api/tasks", (_req, res) => {
  res.json(listTasks());
});
app.get("/api/tasks/:id", (req, res) => {
  const t = getTask(req.params.id);
  if (!t) return res.status(404).json({ error: "not found" });
  res.json(t);
});

app.post("/api/tasks/:id/cancel", (req, res) => {
  const t = cancelTask(req.params.id);
  if (!t) return res.status(404).json({ error: "not found" });
  res.json(t);
});

app.patch("/api/queue/:id", (req, res) => {
  const item = getItem(req.params.id);
  if (!item) return res.status(404).json({ error: "not found" });
  if (!["draft", "approved", "failed"].includes(item.status)) {
    return res.status(409).json({ error: `cannot edit item in status ${item.status}` });
  }
  const b = req.body ?? {};
  const patch: Partial<QueueItem> = {};
  if (typeof b.caption === "string") patch.caption = b.caption;
  if (typeof b.replyText === "string") patch.replyText = b.replyText;
  if (b.scheduledAt) {
    const d = new Date(b.scheduledAt);
    if (isNaN(d.getTime())) return res.status(400).json({ error: "invalid scheduledAt" });
    patch.scheduledAt = d.toISOString();
  }
  // Jede inhaltliche Aenderung braucht eine neue Freigabe
  if (item.status !== "draft") patch.status = "draft";
  res.json(toQueueSummary(updateItem(item.id, patch)!));
});

// --- Aussprache-Regeln fuer das Voice-over ---
app.get("/api/settings/pronunciation", (_req, res) => {
  res.json({ rules: getRules(), defaults: DEFAULT_RULES });
});
app.put("/api/settings/pronunciation", (req, res) => {
  if (!Array.isArray(req.body?.rules)) return res.status(400).json({ error: "rules must be an array" });
  res.json({ rules: saveRules(req.body.rules) });
});
app.post("/api/settings/pronunciation/preview", (req, res) => {
  const text = String(req.body?.text ?? "").slice(0, 500);
  const rules = Array.isArray(req.body?.rules) ? req.body.rules : undefined;
  res.json({ spoken: applyPronunciation(text, rules) });
});

// --- Profil-Analyse (/ig-profile) ---
app.get("/api/profile/analysis", async (_req, res) => {
  if (!instagramConfigured()) return res.status(400).json({ error: "Instagram ist nicht verbunden" });
  try {
    res.json(await analyzeProfile());
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
app.put("/api/profile/answers", (req, res) => {
  res.json(saveAnswers(req.body ?? {}));
});

app.get("/api/plan/info", (_req, res) => {
  res.json({ ...planInfo(), instagram: instagramConfigured() });
});

// --- MTG-News ---
app.get("/api/news", (_req, res) => {
  const { items, lastPoll } = listNews();
  res.json({ items: items.slice(0, 150), lastPoll });
});
app.post("/api/news/refresh", (_req, res) => {
  const task = startTask(
    "News abrufen",
    async (report) => {
      report("Frage Scryfall und Feeds ab", 0.3);
      return pollNews();
    },
    {
      summary: (r) =>
        r.baseline
          ? `Erster Abruf: ${r.baseline} Set(s) im News-Feed, ab jetzt werden neue Spoiler zu Entwürfen`
          : r.fresh
          ? `${r.fresh} neue Meldung(en), ${r.drafted} Entwurf/Entwürfe`
          : r.pendingCards
          ? `${r.pendingCards} neue Karte(n) gesammelt, Carousel ab ${getSettings().spoilerMin} Karten oder nach 24 h`
          : `Nichts Neues seit dem letzten Abruf${r.errors.length ? ` (Fehler: ${r.errors[0]})` : ""}`,
    }
  );
  res.status(202).json({ taskId: task.id });
});
/** Aus einer Meldung einen Entwurf machen (Feed-Bild oder Story) */
type NewsFormat = "auto" | "post" | "story";

/**
 * Entwurf aus einer Meldung: Spoiler-Pakete werden ein Carousel (Cover mit
 * Spoiler-Warnung), alles andere ein Einzelbild oder eine Story. News-Entwuerfe
 * sind zusaetzlich (origin "news") und blockieren keinen Tag im Wochenplan.
 */
async function draftNewsItem(item: NewsItem, format: NewsFormat, report: (s: string, p?: number) => void = () => undefined) {
  // in 2 Stunden (volle Stunde), damit Zeit zum Freigeben bleibt; "Jetzt posten" geht immer
  const when = new Date(Date.now() + 2 * 3600_000);
  when.setMinutes(0, 0, 0);
  const asCarousel = format === "auto" ? item.type === "spoiler" && (item.cards?.length ?? 0) > 0 : false;
  report("Erzeuge Grafik", 0.3);
  const files = asCarousel
    ? await renderSpoilerCarousel(item)
    : [await renderNewsGraphic(item, format === "story" ? "story" : "post")];
  const cap = format === "story" ? null : newsCaption(item);
  addItem({
    id: nanoid(10),
    kind: format === "story" ? "story" : files.length > 1 ? "carousel" : "image",
    status: "draft",
    origin: "news",
    createdAt: new Date().toISOString(),
    scheduledAt: when.toISOString(),
    mediaToken: nanoid(24),
    mediaFiles: files,
    caption: cap?.caption,
    firstComment: cap?.firstComment,
    keywords: cap?.keywords,
    label: item.title,
  });
  markDrafted(item.id);
  return { label: item.title };
}
// Automatische Entwuerfe nach dem News-Abruf
setAutoDrafter((item) => draftNewsItem(item, "auto").then((r) => notify({ title: "News-Entwurf", body: `${r.label} wartet auf Freigabe.`, tag: `news-${item.id}` })));

app.post("/api/news/:id/draft", (req, res) => {
  const item = getNews(req.params.id);
  if (!item) return res.status(404).json({ error: "not found" });
  const format: NewsFormat = ["auto", "post", "story"].includes(req.body?.format) ? req.body.format : "auto";
  const task = startTask(`News: ${item.cardName ?? item.title}`, (report) => draftNewsItem(item, format, report), {
    notifyOnDone: (r) => `${r.label} wartet auf Freigabe.`,
    summary: (r) => `Entwurf in der Freigabe: ${r.label}`,
  });
  res.status(202).json({ taskId: task.id });
});

/**
 * Eigene News: Kartennamen (eine pro Zeile) oder eine Scryfall-Suche ("set:nau",
 * "e:sld date>=2026-11-01") -> Spoiler-Carousel, Einzelbild oder Story.
 */
app.post("/api/news/custom", (req, res) => {
  const input = String(req.body?.cards ?? "").trim();
  const title = String(req.body?.title ?? "").trim().slice(0, 120);
  const format: NewsFormat = ["auto", "post", "story"].includes(req.body?.format) ? req.body.format : "auto";
  if (!input) return res.status(400).json({ error: "Bitte Kartennamen oder eine Scryfall-Suche angeben" });
  const task = startTask(`Eigene News${title ? `: ${title}` : ""}`, async (report) => {
    report("Suche Karten auf Scryfall", 0.1);
    const item = await customNews(input, title);
    return draftNewsItem(item, format, report);
  }, { notifyOnDone: (r) => `${r.label} wartet auf Freigabe.`, summary: (r) => `Entwurf in der Freigabe: ${r.label}` });
  res.status(202).json({ taskId: task.id });
});

// --- Sprachausgabe pruefen: Engine, Kokoro-Stimmen, Stimmen der Tisch-Reel-Figuren (wie npm run tts-check) ---
app.get("/api/settings/tts", async (_req, res) => {
  try {
    res.json({ ...(await ttsCheck()), lastTableReel: lastDialogueVoices });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
  }
});

// --- Einstellungen aus der App (Automatik, Wochenplan ...) ---
app.get("/api/settings/app", (_req, res) => {
  res.json(getSettings());
});
app.put("/api/settings/app", (req, res) => {
  const saved = saveSettings(req.body ?? {});
  runDailyNow(); // sofort nach dem neuen Plan Entwuerfe anlegen
  res.json(saved);
});

// --- Plan-Check (/ig-plan) ---
app.get("/api/plan/check", async (_req, res) => {
  try {
    res.json(await checkPlan());
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
app.post("/api/plan/apply", async (_req, res) => {
  const { recommended } = await checkPlan();
  const saved = saveSettings(recommended);
  runDailyNow();
  res.json(saved);
});
/** Carousel-Entwuerfe an Reel-Tagen in Reels umwandeln (Hintergrund-Auftrag) */
let converting = false;
app.post("/api/plan/convert-drafts", (_req, res) => {
  // Doppeltes Antippen darf nicht zwei Reels pro Entwurf erzeugen
  if (converting) return res.status(409).json({ error: "Umwandlung läuft bereits" });
  const drafts = carouselDraftsOnReelDays();
  if (!drafts.length) return res.json({ converted: 0 });
  converting = true;
  const task = startTask(`${drafts.length} Carousel(s) → Reel`, async (report) => {
    let done = 0;
    try {
    for (const [i, item] of drafts.entries()) {
      // inzwischen abgelehnt/umgewandelt? dann ueberspringen
      if (getItem(item.id)?.status !== "draft") continue;
      const r = getJob(item.sourceJobId!)?.result;
      if (!r) continue;
      const video = await buildReel(r.deck, r.jobDir, {
        onProgress: (step, p) => report(`${item.label}: ${step}`, (i + (p ?? 0)) / drafts.length),
      });
      const cover = reelCoverPath(video);
      const ig = igCaption(r.deck, { kind: "reel", archidektUrl: getJob(item.sourceJobId!)?.input.archidektUrl, creditUser: creditFromText(r.texts.caption.body) });
      addItem({
        ...item,
        id: nanoid(10),
        kind: "reel",
        createdAt: new Date().toISOString(),
        mediaToken: nanoid(24),
        mediaFiles: fs.existsSync(cover) ? [video, cover] : [video],
        caption: ig.caption,
        firstComment: ig.firstComment ?? undefined,
        keywords: ig.keywords,
      });
      updateItem(item.id, { status: "rejected" });
      done++;
    }
    } finally {
      converting = false;
    }
    return { converted: done };
  }, { notifyOnDone: (r) => `${r.converted} Reel(s) warten auf Freigabe.` });
  res.status(202).json({ taskId: task.id });
});

/**
 * Combo-Reel als Entwurf (Commander Spellbook).
 * Body: { url?: Spellbook-Link oder ID (leer = automatisch neue Combo), scheduledAt, force? }
 */
/** Reel-Stil aus einer Anfrage: "detail" | "table" | "classic", sonst undefined (= automatisch) */
function reelStyleFrom(v: unknown): "classic" | "detail" | "table" | "table3d" | undefined {
  return v === "classic" || v === "detail" || v === "table" || v === "table3d" ? v : undefined;
}

app.post("/api/queue/combo", (req, res) => {
  const body = req.body ?? {};
  const url = typeof body.url === "string" ? body.url.trim() : "";
  if (url && !comboIdFrom(url)) return res.status(400).json({ error: "Kein gültiger Commander-Spellbook-Link (z. B. commanderspellbook.com/combo/880-6529-6664/)" });
  const when = new Date(body.scheduledAt ?? Date.now());
  if (isNaN(when.getTime())) return res.status(400).json({ error: "invalid scheduledAt" });
  if (!body.force && isDayTaken(when)) {
    return res.status(409).json({
      error: `Am ${when.toLocaleDateString("de-DE", { weekday: "long", day: "numeric", month: "numeric" })} ist schon ein Deck-Post geplant.`,
      conflict: true,
    });
  }
  const style = reelStyleFrom(body.style);
  const task = startTask(url ? "Combo-Reel" : "Combo-Reel (automatisch)", (report) => draftCombo(when, url || undefined, report, style), {
    notifyOnDone: (r) => `${r.label} für ${new Date(r.scheduledAt).toLocaleDateString("de-DE")} wartet auf Freigabe.`,
    summary: (r) => r.label,
  });
  res.status(202).json({ taskId: task.id });
});

app.post("/api/queue/fetch-deck", (req, res) => {
  const day = typeof req.body?.day === "string" ? req.body.day : undefined;
  const label = day
    ? `Deck für ${new Date(day + "T12:00:00").toLocaleDateString("de-DE", { weekday: "short", day: "2-digit", month: "2-digit" })}`
    : "Neues Deck";
  const task = startTask(label, (report) => fetchNextDeck(day, report), {
    notifyOnDone: (r) => `${r.label} für ${new Date(r.scheduledAt).toLocaleDateString("de-DE")} wartet auf Freigabe.`,
  });
  res.status(202).json({ taskId: task.id });
});

app.post("/api/queue/approve-all", (_req, res) => {
  const approved: string[] = [];
  const skipped: { id: string; reason: string }[] = [];
  for (const item of listItems().filter((i) => i.status === "draft")) {
    const problem = validateForApproval(item);
    if (problem) skipped.push({ id: item.id, reason: problem });
    else {
      updateItem(item.id, { status: "approved" });
      approved.push(item.id);
    }
  }
  res.json({ approved, skipped });
});

app.post("/api/queue/:id/approve", (req, res) => {
  const item = getItem(req.params.id);
  if (!item) return res.status(404).json({ error: "not found" });
  if (!["draft", "failed"].includes(item.status)) {
    return res.status(409).json({ error: `cannot approve item in status ${item.status}` });
  }
  const problem = validateForApproval(item);
  if (problem) return res.status(400).json({ error: problem });
  res.json(toQueueSummary(updateItem(item.id, { status: "approved", error: undefined })!));
});

/** Freigeben und sofort veroeffentlichen */
app.post("/api/queue/:id/post-now", (req, res) => {
  const item = getItem(req.params.id);
  if (!item) return res.status(404).json({ error: "not found" });
  if (!["draft", "approved", "failed"].includes(item.status)) {
    return res.status(409).json({ error: `cannot post item in status ${item.status}` });
  }
  if (!instagramConfigured()) return res.status(400).json({ error: "Instagram ist nicht verbunden" });
  const problem = validateForApproval(item);
  if (problem) return res.status(400).json({ error: problem });
  const updated = updateItem(item.id, {
    status: "approved",
    scheduledAt: new Date().toISOString(),
    error: undefined,
  })!;
  runSchedulerNow();
  res.json(toQueueSummary(updated));
});

app.post("/api/queue/:id/reject", (req, res) => {
  const item = getItem(req.params.id);
  if (!item) return res.status(404).json({ error: "not found" });
  if (["publishing", "published"].includes(item.status)) {
    return res.status(409).json({ error: `cannot reject item in status ${item.status}` });
  }
  res.json(toQueueSummary(updateItem(item.id, { status: "rejected" })!));
});

// Sicherheitsnetz: ein vergessener Fehler in einem Hintergrund-Auftrag darf den Server nicht beenden
process.on("unhandledRejection", (reason) => {
  console.error("[server] unhandled rejection:", reason instanceof Error ? reason.message : reason);
});

initJobs(); // haengende Jobs vom letzten Lauf als fehlgeschlagen markieren

const server = app.listen(config.port, () => {
  console.log(`[server] mtg-insta-tool running on http://localhost:${config.port}`);
  startScheduler();
});

// systemctl restart/stop: laufende Renders beenden und sauber herunterfahren
let stopping = false;
for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    if (stopping) return;
    stopping = true;
    const n = killAllRenders();
    console.log(`[server] ${sig}: fahre herunter${n ? ` (${n} Render-Prozess(e) beendet)` : ""}`);
    server.close();
    // Puppeteer-Browser werden beim Beenden des Prozesses mit beendet
    setTimeout(() => process.exit(0), 300).unref();
  });
}
