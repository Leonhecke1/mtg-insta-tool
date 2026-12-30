# Server-TODO: floating.mana Auto-Publisher

Übergabe an die Claude-Session auf dem Server (82.165.222.87, Domain `eatme.web-lh.de`,
Installation in `/opt/mtg-insta-tool`, systemd-Dienst `mtg-insta-tool`, Caddy davor).
Branch: `feat/auto-publish` (22 Commits gegenüber `main`).

## Regeln für die Server-Session

- **Keine Secrets anfassen oder ausgeben.** `IG_ACCESS_TOKEN`, `BASIC_AUTH_PASS` und
  `ANTHROPIC_API_KEY` trägt Leon selbst in die `.env` ein. Nicht danach fragen, nicht in Logs
  oder Chat ausgeben.
- **Nichts auf Instagram veröffentlichen.** Nur testen, was ohne Veröffentlichung geht.
  Veröffentlicht wird ausschließlich über die Freigabe in der App.
- **Scryfall schonen:** Keine Schleifen oder Massenabfragen. Scryfall drosselt mit HTTP 429 und
  droht mit Sperre. Ein manueller News-Abruf zum Testen reicht.
- Nach jedem Schritt kurz festhalten, was geklappt hat und was nicht.

---

## 1. Was geändert wurde (Überblick)

| Bereich | Was |
|---|---|
| Freigabe | Warteschlange `/queue.html`: Entwürfe freigeben, ablehnen, „Jetzt posten“ (zweimal tippen). Caption-Check (Feed-Vorschau bis „… mehr“), erster Kommentar, „Text säubern“ |
| Instagram | Graph API (`graph.facebook.com`, Systemnutzer-Token). Carousel, Bild, Story, Reel mit Cover. Decklisten-Link als erster Kommentar. Antworten auf Kommentare, Spam ausblenden |
| Automatik | Wochenplan pro Wochentag (Reel / Carousel / nichts + Uhrzeit), **in der App** unter Optionen. Gespeichert in `data/app-settings.json`. Standard: Mo–Sa Reel, So Carousel, 19:00, 3 Tage Vorlauf |
| Decks | Quelle Archidekt: zuerst eigene ungepostete Decks, dann Community-Decks mit Credit (Bracket ≤ 3, Budget). Bereits Gepostetes wird über die Instagram-Captions erkannt |
| Reels | Animierte 9:16-Szenen (Hook, Commander, Spielplan, Schlüsselkarten, Manakurve, Stats, Preis, Frage). Bild für Bild mit Puppeteer, kodiert mit `ffmpeg-static`. Sichere Zone für Instagram-Overlays. Stimme nur mit Piper |
| Texte | Kostenlos ohne KI: Vorlagen aus den Kartendaten. Regeln aus dem Instagram-Plugin portiert: `/ig-caption` (Linter, max. 5 Hashtags, eine Aufforderung), `/ig-human` (Floskeln raus, Karten- und Set-Namen geschützt). Aussprache-Liste in den Optionen |
| Plan | Plan-Tab: 4-Wochen-Kalender, Plan-Check nach `/ig-plan` („Übernehmen“, „In Reels umwandeln“) |
| Profil | Profil-Tab: Bewertung nach `/ig-profile` (100 Punkte), Vorschläge für Name und Bio |
| News | News-Tab: Scryfall-Spoiler (kommende Sets + Secret Lair), Commander-Bann- und Game-Changer-Änderungen. Alle 6 h automatisch (einstellbar) oder manuell. Spoiler-Carousel mit Warn-Cover. „Eigene News“ aus Kartennamen oder Scryfall-Suche. News sind **zusätzlich** zum Wochenplan |
| App | iOS-Homescreen-App: Cookie-Login statt Basic Auth, Web-Push (VAPID, kostenlos), Tab-Leiste, Hintergrund-Aufträge mit Fortschrittsanzeige |
| Neue Pakete | `web-push`, `ffmpeg-static` (Install-Skript muss laufen). `kokoro-js` wurde wieder entfernt |

---

## 2. Deployment

- [ ] `cd /opt/mtg-insta-tool && git fetch && git checkout feat/auto-publish && git pull`
- [ ] `npm ci`
- [x] Install-Skript von ffmpeg-static: steht jetzt in `package.json` unter `allowScripts` (`ffmpeg-static@5.2.0`), `npm ci` braucht keine lokale Änderung mehr
- [ ] Prüfen: `node -e "const p=require('ffmpeg-static');console.log(p, require('fs').existsSync(p))"` muss `true` ausgeben
- [ ] Puppeteer/Chromium-Bibliotheken vorhanden (`libnss3`, `libatk-bridge2.0-0`, `libgbm1`, `libasound2`, `fonts-liberation` …). Test: ein Reel erzeugen (Punkt 4)
- [ ] `npm run build` ohne Fehler. Prüfen: `ls dist/skills/lexicon/slop.json` existiert (der Build muss die JSON-Daten mitkopieren)
- [ ] `sudo systemctl restart mtg-insta-tool`
- [ ] `journalctl -u mtg-insta-tool -n 50` zeigt `[scheduler] running every 60s` und keine Fehler

## 3. `.env` prüfen (nur ob gesetzt, Werte nicht ausgeben)

Pflicht:
- [ ] `BASIC_AUTH_USER`, `BASIC_AUTH_PASS` (Login der App)
- [ ] `PUBLIC_BASE_URL=https://eatme.web-lh.de` (ohne Slash am Ende)
- [ ] `IG_USER_ID=17841441055109478`
- [ ] `IG_ACCESS_TOKEN` (Systemnutzer-Token, läuft nicht ab)
- [ ] `IG_GRAPH_HOST=graph.facebook.com`
- [ ] `TZ=Europe/Berlin` (in der `.env` oder in der systemd-Unit), sonst stimmen die Postzeiten nicht

Optional:
- [ ] `PIPER_BIN`, `PIPER_MODEL`: nur nötig für eine Stimme in Reels (siehe Punkt 6)
- [ ] `ANTHROPIC_API_KEY`: absichtlich **nicht** gesetzt (kostenlos-Modus). Nicht anlegen
- [ ] Alte Variablen `DAILY_*`, `AUTO_*` gelten nur bis zum ersten Speichern in der App und können bleiben

Prüfbefehl, der keine Werte zeigt:
```
sudo grep -oE '^[A-Z_]+=' /opt/mtg-insta-tool/.env | sort
```

## 4. Funktionstests (ohne zu veröffentlichen)

App und Login:
- [ ] `curl -sI https://eatme.web-lh.de/queue.html` liefert `302` auf `/login.html` (ohne Login)
- [ ] `curl -s -o /dev/null -w "%{http_code}" https://eatme.web-lh.de/manifest.webmanifest` liefert `200`
- [ ] `curl -s -u USER:PASS https://eatme.web-lh.de/api/settings/app` liefert JSON (Basic-Auth-Header funktioniert für curl weiterhin)

Instagram-Verbindung (nur lesen):
- [ ] `curl -s -u USER:PASS https://eatme.web-lh.de/api/profile/analysis` liefert Profil und Score, keinen Fehler

Reel erzeugen:
- [ ] In der App unter Freigabe → „Eigenen Post einplanen“ → Typ Reel → Entwurf. Oder per API:
  `POST /api/queue` mit `{"jobId":"<ein Job aus /api/jobs mit status ready>","kind":"reel","scheduledAt":"<morgen 19:00 ISO>"}`
- [ ] Auftrag in `/api/tasks` wird `done` (dauert 1–2 min)
- [ ] Datei prüfen: `ffmpeg -i out/<job>/reel.mp4` zeigt `1080x1920`, Video und Audio. Länge: ohne Stimme ~25 s; **mit Piper-Stimme ~45–55 s** bei Reel-Länge „Voll“ (jede Szene dauert so lange wie ihr gesprochener Text). Für ~25–30 s in der App Optionen → Reel-Länge „Kurz“ wählen. Bewegung prüfen: zwei Einzelbilder bei 2 s und 10 s extrahieren, sie müssen sich unterscheiden
- [ ] Danach den Test-Entwurf in der App **ablehnen**

News:
- [ ] In der App News → „Jetzt nach News suchen“. Ergebniszeile lesen. Beim ersten Mal: „Erster Abruf: N Set(s) im News-Feed“
- [ ] Im Log: `journalctl -u mtg-insta-tool | grep "\[news\]"`. Es darf **kein** `429` auftauchen
- [ ] „Eigene News“ mit `Sol Ring` → Entwurf erscheint in der Freigabe. Danach ablehnen

Automatik:
- [ ] Optionen → „Entwürfe automatisch anlegen“ ist **an** und gespeichert
- [ ] Innerhalb weniger Minuten entstehen Entwürfe für die nächsten 3 Tage (Log: `[daily] drafted …`)
- [ ] Die Entwürfe sind Reels an Reel-Tagen und Carousels am Sonntag. Pro Tag nur **ein** Deck-Post
- [ ] Bereits gepostete Decks kommen **nicht** wieder (Log: `[daily] instagram history: N posts`)

## 5. Offene Fehlerberichte von Leon prüfen

- [ ] **„Nur ein Standbild“ beim Reel:** Mit dem erzeugten Reel aus Punkt 4 prüfen, ob es sich bewegt. Ursache war vermutlich die Vorschau in der Freigabe (zeigte nur das Titelbild). Die spielt jetzt stumm automatisch ab. Falls das MP4 selbst still steht: Puppeteer-Fehler im Log suchen
- [ ] **„Kein Ton“:** Erwartet, solange Piper fehlt (stille Tonspur). Siehe Punkt 6
- [ ] **„2 Posts bei der Freigabe“:** Freigabeliste ansehen (`GET /api/queue`) und doppelte Einträge mit gleichem `label` und gleichem Tag suchen. Bekannte, inzwischen behobene Ursache: „In Reels umwandeln“ doppelt angetippt. Weitere mögliche Ursachen: Story-Entwurf (sollte aus sein, Optionen → Story), ein News-Entwurf am selben Tag (gewollt, zusätzlich), ein manuell angelegter plus ein automatischer Post. Ergebnis an Leon melden, Duplikate in der App ablehnen
- [ ] Alte Entwürfe aus früheren Versionen (alte Captions mit Link, Story-Grafiken) ablehnen, damit nur neue Formate rausgehen

## 6. Stimme für Reels (Piper) — ERLEDIGT

Piper ist installiert: `/opt/piper`, Stimmen `ryan` und `norman`, `.env` zeigt auf `norman`.
Neu und optional in der `.env`: `PIPER_SENTENCE_SILENCE` (Pause nach jedem Satz, Standard 0.25 s) und `PIPER_LENGTH_SCALE` (Tempo, Standard 1.05, größer = langsamer). Der Sprechtext wird vor Piper automatisch aufbereitet (`src/skills/ttsText.ts`: Abkürzungen, Klammern, Doppelpunkte, lange Sätze teilen).


- [x] Piper-Release für Linux x86_64 von https://github.com/rhasspy/piper/releases nach `/opt/piper` laden. **Vorher Leon fragen** (Download)
- [x] Englische Stimme, z. B. `en_US-ryan-medium.onnx` plus `.onnx.json`, nach `/opt/piper`
- [x] `.env`: `PIPER_BIN=/opt/piper/piper`, `PIPER_MODEL=/opt/piper/en_US-ryan-medium.onnx`, Neustart
- [ ] Test-Reel erzeugen. Audio-Spur hat jetzt deutlich mehr als 2 kb/s, Untertitel sind sichtbar
- [ ] Aussprache prüfen. Begriffe wie „+1/+1“ unter Optionen → Aussprache anpassen

## 7. Behoben nach dem ersten Server-Test

- ffmpeg-Abbruch (z. B. bei `systemctl restart` während eines Renders) bringt den Server nicht mehr zum Absturz: `src/render/procs.ts` fängt das ab, `process.on("unhandledRejection")` loggt statt abzustürzen, SIGTERM beendet laufende ffmpeg-Prozesse sauber
- Jobs, die beim Neustart auf `generating` hängen, werden beim Start auf `failed` („Abgebrochen durch Neustart“) gesetzt. Hintergrund-Aufträge (`/api/tasks`) liegen nur im Speicher, da bleibt nichts hängen
- `POST /api/queue` lehnt einen zweiten Deck-Post am selben Tag oder einen zweiten offenen Entwurf desselben Jobs mit 409 ab (mit `force: true` trotzdem möglich, die App fragt nach). Das Formular schlägt den nächsten freien Tag vor. News bleiben zusätzlich erlaubt
- Neustarts fragen Scryfall nicht mehr ab: der letzte News-Abruf steht in `data/news.json` (`lastPoll`), abgerufen wird erst nach Ablauf des Intervalls

Prüfen nach dem Update:
- [ ] Während eines Reel-Renders `sudo systemctl restart mtg-insta-tool`: Log zeigt `SIGTERM: fahre herunter (1 Render-Prozess(e) beendet)`, kein `status=1/FAILURE`
- [ ] Zweimal hintereinander neu starten: **kein** `[news]`-Abruf im Log
- [ ] „Eigenen Post einplanen“ für einen Tag mit Entwurf: Rückfrage erscheint

## 8. Neu: Combo-Reels (Commander Spellbook)

Erklär-Reels zu Combos im Stil „Janky Combos“: Karten einzeln, dann der Loop Schritt für Schritt, Ergebnis, Preis, Frage. Daten von der kostenlosen Commander-Spellbook-API, Kartenbilder per **einer** Scryfall-Sammelanfrage pro Combo. Ca. 30–35 s.
- Wochenplan: Tagestyp „Combo-Reel“ (Optionen → Wochenplan). Die Automatik holt dann eine beliebte, noch nicht verwendete Combo im Budget (`data/combos-posted.json`)
- Freigabe → „Eigenen Post einplanen“ → Typ „Combo-Reel (Spellbook)“, Link einfügen (leer = automatisch)
- [ ] Test: ein Combo-Reel mit `https://commanderspellbook.com/combo/4821-5261/` anlegen, Video prüfen, Entwurf danach ablehnen

## 8b. Neu: Stimme mit Nari Labs Dia (optional, natürlicher als Piper)

[Dia](https://github.com/nari-labs/dia) (1,6 Mrd. Parameter, Englisch, kostenlos) klingt deutlich menschlicher als Piper. Es braucht aber **viel RAM** (CPU: ~8 GB frei) und ist ohne GPU **langsam** (mehrere Minuten pro Reel). Der Code ruft `scripts/dia_tts.py` auf, lädt das Modell einmal pro Reel und spricht alle Szenen mit derselben Stimme. Schlägt Dia fehl oder dauert es länger als `DIA_TIMEOUT_MIN`, nimmt er automatisch Piper.

- [ ] Erst prüfen und Leon melden: `nproc`, `free -h`, `df -h /opt`, `nvidia-smi` (GPU?). **Unter 8 GB freiem RAM: nicht installieren**, bei Piper bleiben
- [ ] **Vorher Leon fragen** (Download: Python-Pakete inkl. PyTorch ~1–2 GB, Modell ~6 GB von Hugging Face):
  ```
  sudo apt install -y python3-venv git
  python3 -m venv /opt/dia/venv
  /opt/dia/venv/bin/pip install --index-url https://download.pytorch.org/whl/cpu torch torchaudio
  /opt/dia/venv/bin/pip install git+https://github.com/nari-labs/dia.git
  sudo chown -R <dienst-user> /opt/dia
  ```
  (Mit NVIDIA-GPU stattdessen das CUDA-Torch-Paket.) Das Modell lädt beim ersten Lauf in den Hugging-Face-Cache des Dienst-Users.
- [ ] `.env`:
  ```
  TTS_ENGINE=dia
  DIA_PYTHON=/opt/dia/venv/bin/python
  DIA_VOICE_PROMPT=/opt/dia/voice.wav   # fehlt die Datei, wird die erste Aufnahme zur festen Stimme
  DIA_TIMEOUT_MIN=20
  ```
  Optional: `DIA_SEED` (andere Zahl = andere Stimme; danach `voice.wav`/`voice.txt` löschen), `DIA_TEMPERATURE` (Standard 1.6), `DIA_MODEL_ID`, `DIA_DEVICE`
- [ ] Neustart, Testlauf ohne Veröffentlichung: `cd /opt/mtg-insta-tool && echo '{"texts":["This combo goes infinite with just two cards.","Here is how it works."],"outDir":"/tmp","prefix":"dia-"}' > /tmp/dia.json && time sudo -u <dienst-user> /opt/dia/venv/bin/python scripts/dia_tts.py /tmp/dia.json`. Dauer und Spitzen-RAM an Leon melden, WAVs anhören lassen
- [ ] Gefällt die Stimme nicht: `voice.wav` und `voice.txt` löschen, `DIA_SEED` ändern, neues Reel erzeugen
- [ ] Ist es zu langsam oder fehlt RAM: `TTS_ENGINE=piper` (Standard) und Neustart

## 8c. Neu: Stimme mit VoiceStudio (Leons Wahl, statt Dia)

[VoiceStudio](https://github.com/debpalash/VoiceStudio) läuft als eigener Docker-Dienst neben dem Tool (Standard-Engine OmniVoice, Stimmen klonen/entwerfen). Das Tool ruft `POST http://127.0.0.1:3900/v1/audio/speech` (OpenAI-kompatibel) einmal pro Szene auf. Fällt VoiceStudio aus oder antwortet nicht innerhalb `VOICESTUDIO_TIMEOUT_SEC`, nimmt das Reel automatisch Piper.

- [ ] Erst prüfen und Leon melden: `nproc`, `free -h`, `df -h /var/lib/docker`, `docker --version`, `nvidia-smi`. Läuft nur auf x86_64 (amd64); auf CPU langsamer als Piper
- [ ] **Vorher Leon fragen** (Download: Docker-Image `ghcr.io/debpalash/voicestudio:stable` plus ~2,4 GB Modell beim ersten Start). Nur an localhost binden, dann braucht es keinen API-Key:
  ```
  docker run -d --name voicestudio --restart unless-stopped \
    -p 127.0.0.1:3900:3900 \
    -e OMNIVOICE_DATA_DIR=/app/omnivoice_data \
    -e OMNIVOICE_ANALYTICS_DISABLED=1 \
    -v voicestudio-data:/app/omnivoice_data \
    ghcr.io/debpalash/voicestudio:stable
  docker logs -f voicestudio      # warten, bis das Modell geladen ist
  curl -fsS http://127.0.0.1:3900/health
  ```
- [ ] Testlauf ohne Veröffentlichung: `curl -s http://127.0.0.1:3900/v1/audio/speech -H 'Content-Type: application/json' -d '{"model":"omnivoice","voice":"default","input":"Two cards, and you get infinite mana. Let me show you how that works.","response_format":"wav","language":"en"}' -o /tmp/vs.wav` → Dauer messen, Leon die Datei anhören lassen
- [ ] Verfügbare Stimmen: `curl -s http://127.0.0.1:3900/v1/audio/voices`. Eine eigene Stimme (klonen/entwerfen) legt Leon in der VoiceStudio-Oberfläche an (per SSH-Tunnel `ssh -L 3900:127.0.0.1:3900 server`, dann http://localhost:3900), danach ihre ID oder ihren Namen in `VOICESTUDIO_VOICE`
- [ ] `.env`:
  ```
  TTS_ENGINE=voicestudio
  VOICESTUDIO_URL=http://127.0.0.1:3900
  VOICESTUDIO_MODEL=omnivoice
  VOICESTUDIO_VOICE=feat_17_the_commentator
  VOICESTUDIO_INSTRUCTIONS=friendly, relaxed, conversational
  ```
  Optional: `VOICESTUDIO_SPEED` (1.0), `VOICESTUDIO_TIMEOUT_SEC` (300 pro Szene), `VOICESTUDIO_API_KEY` (nur wenn VoiceStudio auf einem anderen Rechner läuft; Leon trägt ihn selbst ein)
- [ ] **Eine Stimme für alles:** Leon will durchgehend `feat_17_the_commentator` (VoiceStudio-Archetyp). Beim ersten Reel legt das Tool daraus einmal das Klon-Profil `floating-mana-feat_17_the_commentator` an (Log: `[tts] VoiceStudio: Stimme ... festgehalten`) und nutzt es danach für jede Szene. Mit `VOICESTUDIO_VOICE=default` erfindet das Modell pro Szene eine neue Stimme – nie so lassen
- [ ] Prüfen: `curl -s http://127.0.0.1:3900/archetypes/feat_17_the_commentator` liefert den Archetyp (sonst Leon melden)
- [ ] Neustart, ein Combo-Reel erzeugen, Log auf `[tts] VoiceStudio fehlgeschlagen` prüfen, anhören: alle Szenen dieselbe Stimme? Entwurf danach ablehnen
- [ ] Lizenz: VoiceStudio selbst ist AGPL-3.0 und läuft unverändert als eigener Dienst (wir binden keinen Code ein). **Achtung:** Das Standardmodell **OmniVoice** führt VoiceStudio in `docs/licensing/model-inventory.md` als **nicht kommerziell**. Für einen Hobby-Account ok, sobald floating.mana Geld verdient (Sponsoring, Affiliate) nicht mehr. Leon entscheidet; ein anderes Modell wird über `VOICESTUDIO_MODEL` gewählt (Lizenz vorher in derselben Datei prüfen)

## 8d. Neu: Stimme mit Kokoro (ersetzt VoiceStudio, Server war zu schwach)

[Kokoro](https://github.com/thewh1teagle/kokoro-onnx) hat ~82 Mio. Parameter (int8-Modell ~88 MB) und läuft ohne GPU in Echtzeit oder schneller. Apache-2.0, kommerziell nutzbar. Feste Stimme = jede Szene gleich. Der Code ruft `scripts/kokoro_tts.py` auf (Modell einmal pro Reel geladen), bei Fehler springt Piper ein.

- [ ] VoiceStudio stoppen: `docker stop voicestudio && docker update --restart=no voicestudio`. Ob Container, Image und Volume (`voicestudio-data`) gelöscht werden sollen: **Leon fragen**
- [ ] **Vorher Leon fragen** (Download: Python-Pakete ~100 MB, Modell ~88 MB + Stimmen ~27 MB von GitHub):
  ```
  sudo apt install -y python3-venv
  sudo mkdir -p /opt/kokoro && sudo chown <dienst-user> /opt/kokoro
  python3 -m venv /opt/kokoro/venv
  /opt/kokoro/venv/bin/pip install kokoro-onnx soundfile
  cd /opt/kokoro
  curl -LO https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.int8.onnx
  curl -LO https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin
  ```
- [ ] Testlauf ohne Veröffentlichung, Dauer und RAM messen:
  ```
  cd /opt/mtg-insta-tool
  echo '{"texts":["Two cards, and you get infinite mana. Let me show you how that works.","First up, Dramatic Reversal, which untaps all nonland permanents you control."],"outDir":"/tmp","prefix":"kok-","model":"/opt/kokoro/kokoro-v1.0.int8.onnx","voices":"/opt/kokoro/voices-v1.0.bin","voice":"am_michael"}' > /tmp/kok.json
  /usr/bin/time -v /opt/kokoro/venv/bin/python scripts/kokoro_tts.py /tmp/kok.json
  ```
  `/tmp/kok-0.wav` und `/tmp/kok-1.wav` Leon zum Anhören geben (gleiche Stimme in beiden?)
- [ ] `.env`:
  ```
  TTS_ENGINE=kokoro
  KOKORO_VOICE=am_michael
  ```
  Andere männliche Stimmen zum Vergleich: `am_adam`, `am_fenrir`, `am_puck`, `bm_george` (britisch). Optional `KOKORO_SPEED` (1.0), Pfade `KOKORO_PYTHON`, `KOKORO_MODEL`, `KOKORO_VOICES` (Standard wie oben)
- [ ] Neustart, ein Combo-Reel erzeugen, Log auf `[tts] Kokoro fehlgeschlagen` prüfen, Entwurf danach ablehnen

## 8e. Neu: Tisch-Reels (zwei Figuren erklären Combo/Deck)

Neues Reel-Format `table` (`src/render/tableReel.ts`, `src/render/table/*`): zwei selbst gezeichnete
Figuren am Spieltisch, zwei Kokoro-Stimmen, Mundbewegungen aus Rhubarb Lip Sync. In den Optionen:
„Anteil Tisch-Reels (%)" (Standard 30 %, fest je Combo bzw. Commander) oder Stil „Tisch" = immer.
Läuft ohne GPU (Puppeteer + ffmpeg wie die anderen Reels), Rendern ~100 s für ein 30-s-Reel (Windows-Laptop).

- [ ] Kokoro wie in 8d (zwei Stimmen brauchen nichts extra; `scripts/kokoro_tts.py` muss aktuell sein)
- [ ] Optional `.env`: `TABLE_VOICE_A=af_heart` (fragt), `TABLE_VOICE_B=am_michael` (erklärt), `TABLE_SPEED=1.1`
- [ ] Rhubarb Lip Sync (MIT) installieren — optional, ohne folgt der Mund der Lautstärke:
  ```
  cd /opt && sudo mkdir -p rhubarb && cd rhubarb
  sudo curl -L -o rh.zip https://github.com/DanielSWolf/rhubarb-lip-sync/releases/download/v1.14.0/Rhubarb-Lip-Sync-1.14.0-Linux.zip
  sudo unzip rh.zip && sudo rm rh.zip
  /opt/rhubarb/Rhubarb-Lip-Sync-1.14.0-Linux/rhubarb --version
  ```
  `.env`: `RHUBARB_BIN=/opt/rhubarb/Rhubarb-Lip-Sync-1.14.0-Linux/rhubarb` (der Ordner `res/` muss neben der Datei bleiben)
- [ ] Test: in den Optionen Combo-Reel-Stil „Tisch" wählen, ein Combo-Reel erzeugen, Log zeigt
  `[table] combo …: NN s, Mund: rhubarb` (bei `amplitude` fehlt Rhubarb). Stil danach zurückstellen, Entwurf ablehnen

## 8f. Neu: Textmarker per OCR (Detail- und Tisch-Reels)

Die Markierung im Kartenbild sucht die Fähigkeit jetzt per Texterkennung (`src/render/cardOcr.ts`,
tesseract.js 7.0.0, Apache-2.0, läuft als WASM in Node, keine GPU, kein System-Tesseract nötig).
Nicht sicher gefunden → keine Markierung (Kamera zoomt weniger, der neu gesetzte Text erklärt), Log:
`[ocr] <Karte>: Faehigkeit nicht sicher im Bild gefunden ...`. Bei Sonderdrucken (Showcase, randlos,
Secret Lair, dunkle Rahmen) wird automatisch ein normaler Druck mit hellem Textkasten genommen.

- [ ] `npm ci` (neue Pakete: `tesseract.js`, `@tesseract.js-data/eng` = englische Erkennungsdaten
  ~11 MB in `node_modules`, `pngjs`, `jpeg-js`). Zur Laufzeit wird **nichts** heruntergeladen.
  Das Postinstall-Skript von tesseract.js ist nur ein Spendenhinweis und darf übersprungen werden.
- [ ] Cache-Ordner `data/ocr/` (bzw. `$DATA_DIR/ocr`) muss beschreibbar sein: je Druckversion ein
  kleines JSON (Wortboxen) + Druckwahl. Erste Erkennung ~1 s je Karte, danach aus dem Cache.
  Kann jederzeit gelöscht werden.
- [ ] Speicher: der OCR-Worker (WASM) läuft nur während des Kartenladens und beendet sich 20 s nach der letzten Karte selbst.
- [ ] Test (fragt Scryfall ~40x, einmalig): `npx ts-node --transpile-only scripts/test-highlight.ts`
  → `out/highlight-test/contact-sheet.png` ansehen (gelbe/blaue Kästen = Markierung).

## 8g. Neu: Zwei verschiedene Stimmen im Tisch-Reel (Rückmeldung: „beide klingen gleich")

Ursachen, die zu einer einzigen Stimme führten: (a) die voices-Datei auf dem Server enthält nur eine
Stimme oder eine alte Version ohne `af_heart` (Kokoro brach dann ab und das Reel fiel auf die Einzelstimme
zurück), (b) altes `scripts/kokoro_tts.py` ohne Unterstützung für zwei Stimmen, (c) Kokoro scheitert ganz
und Piper (eine Stimme) springt ein. Jetzt: das Skript liest die Stimmen in der Datei (`get_voices`),
ersetzt fehlende durch eine andere vorhandene (möglichst anderes Geschlecht) und meldet die benutzten.
Bleibt es bei einer Stimme, wird eine Figur per ffmpeg heller/schneller (bzw. tiefer) gemacht.
Log je Tisch-Reel: `[table] Stimmen: engine=kokoro A=af_heart B=am_michael`.

- [ ] Code aktualisieren (inkl. `scripts/kokoro_tts.py`), dann prüfen:
  ```
  cd /opt/mtg-insta-tool
  npm run tts-check            # oder ohne ts-node: npm run build && node dist/ttsCheck.js
  npm run tts-check -- --synth # zusätzlich je Figur eine Probeaufnahme (Pfade werden ausgegeben)
  ```
  Erwartet: `enthalten (54): af_alloy, af_aoede, … am_michael, …` und `Tisch-Reel: zwei Kokoro-Stimmen: A=af_heart, B=am_michael`.
  Dasselbe als JSON in der App: `GET /api/settings/tts` (eingeloggt).
- [ ] Steht dort nur eine Stimme / `af_heart` fehlt: **vollständige** Stimmen-Datei holen (`voices-v1.0.bin`,
  ~28 MB, enthält alle 54 Stimmen von Kokoro v1.0; Release `model-files-v1.0` von thewh1teagle/kokoro-onnx).
  **Vorher Leon fragen** (Download ~28 MB):
  ```
  cd /opt/kokoro
  ls -l voices*.bin                       # alte/kleine Datei? (ältere Versionen haben weniger Stimmen, z. T. ohne af_heart)
  curl -L -o voices-v1.0.bin.new https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin
  ls -l voices-v1.0.bin.new               # ca. 28 MB (28 214 398 Byte); deutlich kleiner = Download kaputt
  mv voices-v1.0.bin.new voices-v1.0.bin
  /opt/kokoro/venv/bin/python -c "from kokoro_onnx import Kokoro; k=Kokoro('/opt/kokoro/kokoro-v1.0.int8.onnx','/opt/kokoro/voices-v1.0.bin'); v=k.get_voices(); print(len(v), 'af_heart' in v, 'am_michael' in v)"
  ```
  Erwartet: `54 True True`. Das Modell muss zur Datei passen (`kokoro-v1.0.int8.onnx` + `voices-v1.0.bin`, beide aus `model-files-v1.0`).
  `.env`: `KOKORO_VOICES=/opt/kokoro/voices-v1.0.bin` (Standardpfad). Ältere kokoro-onnx ohne `get_voices`: `/opt/kokoro/venv/bin/pip install -U kokoro-onnx`
- [ ] Neustart, `npm run tts-check` erneut, dann ein Tisch-Reel erzeugen und im Log nach `[table] Stimmen:` schauen.
  Eine Warnung `… per ffmpeg verschoben` heißt: es gibt weiterhin nur eine Stimme (dann klingt A heller, aber nicht wie eine echte zweite Person)
- [ ] Optional: Bewegungsunschärfe für Detail-/Tisch-Reels `REEL_MOTION_BLUR=2` in der `.env` (rendert 60 Bilder/s und mischt je zwei,
  Renderzeit etwa ×2,2: 191 s statt 85 s für ein 36-s-Tisch-Reel auf dem Laptop). Standard aus; die Ruckler selbst sind auch ohne behoben

## 9. Nach dem Test an Leon zurückmelden

- Was läuft, was nicht (mit Logzeilen, ohne Secrets)
- Ob Reels sich bewegen und ob Ton da ist
- Ob doppelte Entwürfe gefunden wurden und woher sie kamen
- Ob der Branch nach `main` gemergt werden soll (nur auf Leons Ansage)

## 10. 3D-Tisch-Reel (Stil `table3d`, Einstellung „Tisch-Reels (Anteil) als: 3D“)

- Rendert mit headless Chrome (Puppeteer) + **Software-WebGL**, keine GPU nötig. Standard-Schalter:
  `--disable-gpu --use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader`.
  Überschreiben per `.env`: `TABLE3D_GL_ARGS="..."` (Leerzeichen-getrennt).
- [ ] Erster Test: in der Queue „Combo-Reel“ mit Reel-Stil „Tisch 3D“ anlegen, Log-Zeile `[table3d] combo …: … s Rendern (… ms/Bild)` notieren.
  Auf dem Laptop (Windows, SwiftShader): siehe Commit-Nachricht / Bericht; auf 4 vCPU grob das 2-3-fache erwarten.
- [ ] Auf Linux zusätzlich **llvmpipe (Mesa)** gegen SwiftShader messen (oft schneller auf vielen Kernen):
  `sudo apt install -y libgl1-mesa-dri libegl1` und dann `TABLE3D_GL_ARGS="--use-gl=angle --use-angle=gl --ignore-gpu-blocklist"`
  (oder `--use-gl=egl`). Im Log steht die ms/Bild-Zahl; schnellere Variante in der `.env` lassen.
- [ ] Startet die Szene nicht („3D-Szene startet nicht: …“): meist fehlt WebGL. Dann Schalter oben prüfen; notfalls
  Einstellung „Tisch-Reels als“ auf **2D** stellen (Rückfall ohne WebGL).
- Benötigt keine weiteren Pakete; three.js liegt in `assets/table3d/vendor/` (der Ordner `assets/` muss mit deployt werden).
- **Stimmen (nur 3D):** beide 3D-Figuren wirken weiblich, daher zwei Frauenstimmen mit verschiedenem Akzent:
  `TABLE3D_VOICE_A=af_heart` (Wren, amerikanisch) und `TABLE3D_VOICE_B=bf_emma` (Arlo, britisch), per `.env` änderbar.
  Fehlt eine davon in der voices-Datei, wird sie durch eine andere **Frauenstimme** ersetzt (möglichst mit dem anderen Akzent);
  gibt es nur eine Stimme, wird Figur A per ffmpeg heller gemacht (nie tiefer, damit keine männlich klingt).
  Das 2D-Tisch-Reel behält `TABLE_VOICE_A/B` (af_heart + am_michael, die 2D-Figur B hat einen Bart).
- [ ] `npm run tts-check` zeigt jetzt auch `3D-Tisch A (Wren)` / `3D-Tisch B (Arlo)` und die Zeile `3D-Tisch-Reel: zwei Kokoro-Frauenstimmen …`;
  eine Warnung erscheint, wenn der 3D-Tisch eine nicht-weibliche Stimme bekäme.
- Parallele Render-Browser: `TABLE3D_WORKERS` (Standard: ein Browser je 4 Kerne, höchstens 3). Auf 2–4 vCPU ggf. `TABLE3D_WORKERS=1`.

### 10a. 3D-Tisch-Reel: GL-Variante, Worker-Zahl, Rückfall, Abbrechen

**GL-Variante messen** (SwiftShader gegen Mesa llvmpipe), ohne Stimme und ohne ffmpeg, dauert ~1–2 min:
```
cd /opt/mtg-insta-tool
npx ts-node --transpile-only scripts/bench-table3d.ts --frames 60 --backends swiftshader,angle-gl,egl --workers 1,2,3
```
- `swiftshader` = Standard (`--use-gl=angle --use-angle=swiftshader`), läuft überall, auch ohne Mesa.
- `angle-gl` = ANGLE auf Desktop-GL → unter Linux ohne GPU **Mesa llvmpipe** (`--use-gl=angle --use-angle=gl`).
- `egl` = Chromes EGL direkt auf Mesa (`--use-gl=egl`). Je nach Chrome-Version nicht (mehr) unterstützt → „nicht verfügbar“, das ist ok.
- Für llvmpipe muss Mesa installiert sein: `sudo apt install -y libgl1-mesa-dri libegl1 libgles2` (prüfen: `glxinfo -B` bzw. im Bench steht unter `GL:` „llvmpipe“).
  llvmpipe nutzt mehrere Threads; Anzahl mit `LP_NUM_THREADS=4` in der systemd-Unit/`.env` begrenzen, sonst konkurrieren mehrere Browser um alle Kerne.
- Die Zeile `GL: …` zeigt, was wirklich lief. Steht dort `SwiftShader`, obwohl `angle-gl` gewählt war, fehlt Mesa (Chrome fällt still zurück).
- Schnellere Variante übernehmen: `TABLE3D_GL_ARGS="<Schalter aus der letzten Bench-Zeile>"` in die `.env`, Dienst neu starten.
  Im Log steht danach je Reel `[table3d] combo …: … s Rendern (… ms/Bild)`.

**TABLE3D_WORKERS wählen** (parallele Render-Browser, jeder rendert jedes n-te Bild):
- CPU: SwiftShader nutzt je Browser ~3–4 Kerne sinnvoll → `Worker ≈ nproc / 4` (mindestens 1). Mehr Worker bringen auf vollen Kernen nichts, nur Speicher.
- RAM: je Browser mit geladener Szene ~650 MB (gemessen unter Windows/SwiftShader: 648–714 MB, Working Set aller Chrome-Prozesse eines Browsers),
  dazu Node + ffmpeg + Kokoro ~600 MB. Faustregel: `Worker ≤ (freier RAM in MB − 600) / 650`.
- Beispiele: 2 vCPU / 2 GB → `TABLE3D_WORKERS=1`; 4 vCPU / 4 GB → `1` (oder `2`, wenn der Bench mit `--workers 1,2` messbar schneller ist);
  8 vCPU / 8 GB → `2`; 16 vCPU / 16 GB → `3`.
- Ohne `TABLE3D_WORKERS` wählt der Code selbst: `min(3, nproc/4, (freier RAM − 400 MB)/650 MB)`, mindestens 1.
- Der Bench mit `--workers 1,2,3` zeigt den echten Durchsatz („ms/Bild effektiv“); die kleinste Worker-Zahl nehmen, ab der es kaum noch schneller wird.

**Sicherheitsnetz:** Scheitert das 3D-Rendern (kein WebGL, Browser stürzt ab, Szene startet nicht), wird automatisch das
2D-Tisch-Reel gerendert, damit der Queue-Eintrag trotzdem ein Reel bekommt. Im Log steht dann:
`[table3d] 3D-Render für Combo … fehlgeschlagen -> Rückfall auf 2D-Tisch-Reel. Grund: 3D-Szene startet nicht: THREE.WebGLRenderer: Error creating WebGL context.`
Taucht die Zeile bei jedem Reel auf: GL-Schalter prüfen (Bench oben) oder Einstellung „Tisch-Reels als“ auf 2D stellen.
Ein Startfehler der Szene bricht sofort ab (nicht erst nach 60 s). `TABLE3D_FALLBACK=0` schaltet den Rückfall ab (nur zum Testen).

**Abbrechen** (Button in der App) beendet alle Render-Browser (inkl. Kindprozesse) und ffmpeg in unter 1 s; der lokale Seiten-Server wird geschlossen.
Prüfen nach einem Abbruch: `pgrep -fa chrome-headless-shell; pgrep -fa ffmpeg` darf nichts vom Dienst zeigen.
Test ohne App: `npx ts-node --transpile-only scripts/test-table3d-robust.ts` (offline, fallback, cancel, cancel-load).
Kartenbilder/OCR: fällt Scryfall aus, gibt es Platzhalterkarten (Name auf Karton) ohne Textmarker statt eines Fehlers.

**QA-Lauf** mit Stichproben-Bildern und automatischen Prüfungen (Überlappungen, abgeschnittener Text, Karten außerhalb des Bilds, Länge):
`npx ts-node --transpile-only scripts/test-table3d.ts combo:1580-2034-4871 deck:24596927 [--full]` → Bilder und `report.json` in `out/qa-table3d/`.
- Referenz Laptop (Ryzen 7 5700X, 16 Threads, Windows, andere Render liefen parallel): SwiftShader 1 Browser 366 ms/Bild effektiv,
  2 Browser 251, 3 Browser 166 ms/Bild (30-s-Reel ≈ 330 / 226 / 149 s Rendern). Etwa 50 % der Zeit pro Bild ist das Bildschirmfoto (JPEG 1080x1920),
  nicht WebGL (`renderAt` allein ~130–170 ms). Unter Windows nutzen `angle-gl`/`angle-vulkan` die echte GPU (130 ms/Bild); dieser Vergleich sagt
  nichts über llvmpipe aus, also auf dem Server selbst messen.

## 10b. Server hing waehrend 3D-Renders (31.12.2026)

Der Server war waehrend eines 3D-Reels nicht mehr erreichbar (SSH-Timeout, Webseite Timeout). Wahrscheinlich hat Software-GL alle Kerne belegt und/oder mehrere Chrome-Instanzen (je ca. 700 MB) haben Swap bzw. OOM ausgeloest. Seit diesem Stand gilt:
- Chrome fuer 3D laeuft unter Linux mit `nice -n 19`. Webserver und SSH bleiben bedienbar. Abschalten mit `TABLE3D_NICE=0`.
- Bei 4 oder weniger Kernen startet standardmaessig nur 1 Browser. Zusaetzlich bleibt 1 GB RAM frei (je Browser ca. 700 MB).
- Bei weniger als 1,1 GB freiem RAM wird gar nicht in 3D gerendert, sondern direkt auf das 2D-Tisch-Reel zurueckgefallen (Log: `Rueckfall auf 2D-Tisch-Reel`).
- [ ] Nach Neustart ueber die Hoster-Konsole: `free -h`, `nproc`, `dmesg -T | grep -iE "oom|killed process" | tail` an Leon melden
- [ ] Im Log pro 3D-Reel pruefen: `[table3d] N Browser, X MB frei, Y Kerne`
- [ ] Sicherheitshalber `TABLE3D_WORKERS=1` in die `.env` setzen, bis die Renderzeit gemessen ist
