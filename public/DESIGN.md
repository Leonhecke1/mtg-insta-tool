# floating.mana UI: component guide

Every page links `/style.css` (tokens + components) and `/nav.js` (tab bar, task toasts, keyboard handling).
The look stays cream/ink. Unify, don't rebrand.

## Rules
1. **No hard-coded colors, radii or shadows in pages.** Use the tokens (`var(--ink)`, `var(--r-lg)` …). Exception: one-off
   art such as image backgrounds.
2. **Buttons use `.btn` + a variant.** A bare `<button>` already looks like `.btn` secondary (44px, 16px, ink border), but new markup
   should say `class="btn …"`. Links that act as buttons are `<a class="btn">`.
3. **Inputs need no class.** `input` / `select` / `textarea` are already 16px (prevents iOS zoom), at least 44px tall, line-strong border, r12.
   Don't set `font-size` below 16px on form fields. Use monospace only for the decklist textarea (`.input-mono`).
4. **Tap targets are at least 44px** (small buttons and chips get 40/36px visible height plus a larger hit area via `::after`).
5. **Before you add a `<style>` rule, check whether a component below covers it.** Delete duplicated page rules
   (`header.top`, `.wrap`, `.card`, `button`, `input…`, `.pill`, `.muted`). Keep page-only layout such as the week grid or thumbs.
6. Element base rules sit in `:where()` (specificity 0), so any page rule wins. Component classes have class specificity.
7. Don't touch `body` padding-bottom. nav.js reserves space for the tab bar and toasts (`--toast-h`).
8. Text under 14px uses `--muted`, never `--faint`. `--faint` is for ≥14px or decoration only.
9. `index.html` (Erstellen) is styled by the scoped section `body.page-create …` at the end of style.css. Don't reuse those classes elsewhere.

## Tokens (`:root`)
| Group | Tokens |
|---|---|
| Surfaces | `--bg` #F4EFE4 · `--surface` #fff · `--surface-sunk` #FBF8F2 · `--soft` #EDE5D3 |
| Lines | `--line` #E2D9C6 · `--line-soft` #F1EBDD (dividers in cards) · `--line-strong` #D5CBB5 (input borders) |
| Text | `--ink` #1F1D18 · `--ink-2` #5C5446 · `--muted` #7A7263 · `--faint` #9A8F7A · `--on-ink` #F4EFE4 |
| Success | `--success` #2F6B3A · `--success-dot` #6BA368 · `--success-soft` #D5E8D0 |
| Warn | `--warn` #9A6B00 · `--warn-dot` #E9B949 · `--warn-soft` #F6E3B4 |
| Danger | `--danger` #A23B2A · `--danger-soft` #F4D2CC |
| Info | `--info` #3D6A9A · `--info-dot` #5B8DC9 · `--info-soft` #DCE8F4 |
| Post kinds | `--kind-reel` / `-strong` #DCE8F4/#B6CFE8 · `--kind-combo` #EADCF4/#D9C2EC · `--kind-carousel` #F3E9D2/#E6D3A8 |
| Type | `--font`, `--mono`, `--fs-xs` 12 · `--fs-sm` 13 · `--fs-md` 15 · `--fs-input` 16 · `--fs-lg` 17 · `--fs-xl` 20 · `--fs-display` 40. Weights 400/500/600/700 only. |
| Spacing | `--sp-1..6` = 4/8/12/16/20/24 · `--page-pad` 16 · `--max-w` 720 |
| Radii | `--r-sm` 8 · `--r-md` 12 (buttons, inputs) · `--r-lg` 16 (cards, sheets) · `--r-pill` 999 |
| Effects | `--shadow-toast` · `--shadow-sheet` · `--scrim` |
| Sizes | `--tap` 44 · `--btn-h` 48 · `--btn-h-sm` 40 · `--tabbar-h` 56 |
| Safe area | `--safe-t/-b/-l/-r` (= `env(safe-area-inset-*)`) |

## Layout
```html
<header class="page-header"><div class="page-header-inner">
  <div><h1>Freigabe</h1><div class="sub">5 warten auf Freigabe</div></div>
  <a href="…">optional action</a>
</div></header>
<main class="wrap"> … </main>
```
- `.page-header`: sticky, safe-area top/left/right, inner centered at 720 (aligned with content and tab bar).
- `.wrap`: content column, max 720, padding 12/16/24 plus safe-area left/right.
- `.section-title`: small caps heading between cards (e.g. the day headings in Freigabe).
- `.stack` (column, gap 12) · `.cluster` (wrapping row, gap 8) · `.grid` (gap 8) · `.grid-2` / `.grid-3` (equal columns; child `.full` spans all; `.grid-2.collapse` becomes one column under 360px).

## Components
**Card**: `<section class="card"><h2>Titel</h2>…</section>`. White, 1px line, r16, padding 14. Use `.card-row` for divided rows inside a card, `.card.sunk` for a recessed variant, and `.note` (+ `.success|.warn|.danger`) for a hint box inside a card.

**Buttons**
| Class | Use |
|---|---|
| `.btn` / `.btn-secondary` | default: white, ink border, 48px |
| `.btn.btn-primary` | main action (ink fill) |
| `.btn.btn-ghost` | low emphasis (line border, muted text) |
| `.btn.btn-success` | "Jetzt posten"-style outline; `.armed` / `aria-pressed="true"` fills it |
| `.btn.btn-danger` | destructive (red text, line border) |
| `.btn-sm` | 40px visible, 44px hit, 14px text |
| `.btn-icon` | 44×44 square for "×", "⋯" (pair it with `btn-ghost` and an `aria-label`) |
| `.btn-block` | full width |
| `.btn-row` | 2-column button grid (a single child spans both) |
| `.chip` (+ `.on` / `aria-pressed`) | filter chips, pill, 36px visible / 44px hit; wrap them in `.chip-bar` for horizontal scrolling with an edge fade |

```html
<div class="btn-row"><button class="btn btn-primary">Freigeben</button><button class="btn btn-success">Jetzt posten</button></div>
<div class="chip-bar"><button class="chip on">Alle</button><button class="chip">Spoiler</button></div>
```

**Form**
```html
<div class="field"><label for="when">Zeitpunkt</label><input id="when" type="datetime-local"><span class="hint">Leer = nächster freier Slot</span></div>
<label class="toggle-row"><input type="checkbox"><span>Story-Grafik nach jedem Post<span class="hint">nicht klickbar</span></span></label>
```
- `.field` = label + control + optional `.hint` on its own line. Consecutive fields get 12px spacing.
- `.label` styles a label that isn't the direct child of a `.field`.
- `.toggle-row` = checkbox row at least 44px tall, with the text and hint stacked in one column (fixes the 3-column squeeze). Adjacent rows get a divider.

**Pill / status**: `<span class="pill approved">freigegeben</span>`. Variants: `draft|warn|generating`, `approved|success|ready|done`,
`published|info`, `failed|danger`, `rejected|neutral|cancelled`. Status dot: `<i class="dot approved"></i>` (`draft|approved|published|failed`).

**Post kinds**: `.kind-reel|.kind-combo|.kind-carousel` set the background. Add `.kind-line` to get a 3px bottom accent instead (calendar).

**Empty state**
```html
<div class="empty"><div class="empty-icon">✓</div><p>Nichts offen.</p><button class="btn">Neues Deck</button></div>
```

**Sheet (modal)**: docked to the bottom on mobile (max 90dvh, sticky actions above the home indicator), centered from 640px. The keyboard never covers Save.
```html
<div class="sheet-scrim"><div class="sheet" role="dialog" aria-modal="true" aria-labelledby="t">
  <div class="sheet-head"><h3 id="t">Caption bearbeiten</h3><button class="btn btn-ghost btn-icon" aria-label="Schließen">×</button></div>
  <div class="sheet-body"> fields … </div>
  <div class="sheet-actions"><button class="btn">Abbrechen</button><button class="btn btn-primary">Speichern</button></div>
</div></div>
```
Close it on a scrim click (`e.target === scrim`) and on Escape.

**Utilities**: `.muted` · `.small` (13px) · `.text-success|warn|danger|info` · `.nums` (tabular) · `.truncate` · `.break` (overflow-wrap anywhere, for user names/URLs) · `.visually-hidden` · `[hidden]` always hides.

## nav.js (don't duplicate)
- Tab bar: 56px plus the safe area, content centered at 720, hidden while a text field is focused on touch devices (`html.kb-open`).
- Task toasts: at most 1 running and 1 finished task; the rest sit behind "+N". `window.trackTasks()` re-polls after you start a job.
  The `tasks-done` window event fires when a job finishes.
- Body bottom padding = tab bar + toasts (`--toast-h`), automatically.
