# AGENTS.md — Home Assistant Crestron Panel Project

> This file MUST be read at the start of every session and after every context compaction.
> It is the single entry point for any AI agent working on this project.

---

## ⚠️ MANDATORY PRE-FLIGHT

Complete these steps **before writing any code**:

1. **Read this entire file** — you are here
2. **Identify which generation you are touching** — V7 (`rooms/`, `panel/`) or v6
   (`office_v6.yaml`). They are independent; see §1.
3. **If V7: read `PANEL_V7.md`.** If v6: read `crestron_viewport_guide.md` for the
   viewport/shadow-DOM/pinning pattern.
4. **Read `AUDIT.md`** — what was wrong, what was fixed, what is intentional and must not
   be "corrected"
5. **Read `LOVELACE_REFERENCE.md`** — CSS/typography standards
6. **Check `scratch/` for existing scripts** — NEVER write new push or screenshot code
7. **Read `Design/DESIGN.md`** — design tokens, colors, typography spec

**Golden rule: Read existing code and docs before writing anything new.**

---

## 1. Project Overview

This repository manages **Home Assistant Lovelace dashboards** deployed to **Crestron TSS-770** panels (7", Android 8.1, Chromium 87 WebView, 1280x800). They control climate, lighting, scenes, air quality, and media playback.

**Target device:** Crestron TSS-770 at `10.10.10.100`
**HA instance:** `http://10.10.10.100:8123`
**HA version:** 2026.7.3

### Two generations exist — V7 is what the physical panel loads

> **`/office-panel` — the URL the physical Crestron panel is fixed on — was promoted to V7
> on 2026-08-10.** The panel cannot be repointed at a different URL from here (no access to
> the Crestron project itself), so "switching the panel" means overwriting what HA serves
> at that URL, via `deploy_panel.py --promote`. See §3.1.

| | v6 (fallback) | **V7 (live)** |
|---|---|---|
| URL | `/office-panel` *(overwritten, see below)* | `/office-panel` + `/office-v7` (dev) |
| Lead file | `office_v6.yaml` (2,131 lines) | `rooms/<room>.yaml` (~150 lines) + `panel/*.js` |
| Approach | button-card templates | custom card module `room-panel-card` |
| Deploy | `scratch/push_clean_v6.py` | `scratch/deploy_panel.py <room> [--promote]` |
| Docs | this file | **`PANEL_V7.md`** |

**⚠️ `push_clean_v6.py` still writes to `/office-panel` unconditionally.** Running it now
will silently revert the live panel to v6 — which is the intended rollback path if V7
needs to come down, but don't run it out of habit while V7 is live. Confirm which
generation you mean to touch before pushing anything.

**If you are working on V7, read `PANEL_V7.md` — most of §6 below describes v6 problems
that V7 solves structurally.** Read `AUDIT.md` for why V7 exists and what it measured.

v6's files remain intact and functional; nothing about the cutover deleted them.

---

## 2. File Hierarchy

### Lead File (ALL edits go here)

```
homeassistant dashboards/
├── AGENTS.md                   ← This file (entry point)
├── AUDIT.md                    ← 2026-08-10 audit: findings, fixes, V7 measurements
├── PANEL_V7.md                 ← V7 architecture + room config schema
│
├── panel/                      ← V7 card module (deployed to HA www/panel/)
│   ├── panel-base.js           ← helpers, theme, stylesheet, Section base class
│   ├── panel-sections.js       ← section catalogue — add new section kinds here
│   └── panel-core.js           ← custom element + screensaver (entry point)
├── rooms/                      ← V7 room configs
│   ├── office.yaml             ← reference room (deployed to /office-v7)
│   ├── livingroom.yaml         ← scrolling light list variant   (untested)
│   ├── bedroom.yaml            ← minimal variant, no air section (untested)
│   └── hallway.yaml            ← whole-home, TSS-1070           (untested)
│
├── office_v6.yaml              ← v6 LEAD FILE. All v6 YAML edits land here.
├── office.yaml                 ← v6 mirror copy. push_clean_v6.py writes both.
├── rendering_test.yaml         ← Calibration test pattern (do not edit)
├── crestron_viewport_guide.md  ← Viewport specs, shadow DOM, calibration
├── LOVELACE_REFERENCE.md       ← CSS/typography standards
├── status_summary.md           ← Troubleshooting history
│
├── scratch/
│   ├── push_clean_v6.py        ← deploy v6
│   ├── deploy_panel.py         ← deploy V7  (JS + resource + dashboard + config)
│   └── office_ac_entities.json
│
├── Design/DESIGN.md            ← Colors, typography, component specs
│
├── archive/                    ← Old files (do not edit, do not reference)
├── bedroom.yaml, livingroom.yaml  ← STALE June drafts, invented entity ids.
│                                    Superseded by rooms/. Do not use.
├── PROGRESS.md                 ← Historical session log (reference only)
├── PROJECT_STATE.md            ← Project state
└── office_snapshots/           ← Version history (reference only)
```

### Root Level (`F:/Homeassistant/`)

```
F:/Homeassistant/
├── secrets.json                ← HA + panel credentials
├── take_snap.js                ← Chrome headless screenshot (production)
├── take_test_snap.js           ← Chrome headless screenshot (test dashboard)
└── .gitignore / package.json
```

---

## 3. Deploy Workflow (MANDATORY)

**NEVER write your own WebSocket push code.** Always use the existing scripts.

### 3.1 V7 production promotion

The physical Crestron panel's browser is fixed on `/office-panel` — that URL cannot be
changed from this codebase, since it lives in the Crestron project/panel configuration,
which this repo has no access to. "Making the panel show V7" therefore means making HA
serve V7's config at that same URL, which is what `--promote` does:

```powershell
cd "F:/Homeassistant/homeassistant dashboards/scratch"
python deploy_panel.py office --promote
```

This deploys to the room's own dev URL (`/office-v7`) as normal, then mirrors the
identical config onto every url_path in `PRODUCTION_URL_PATHS` (currently
`office-panel` and HA's default dashboard, `url_path: None` — the same two endpoints
`push_clean_v6.py` has always written, per the note in §3.2 below). Both are pushed from
one script run so they can't drift out of sync with each other.

To add a promotion target for another room once its panel exists, add an entry to
`PRODUCTION_URL_PATHS` at the top of `deploy_panel.py`.

**Rollback:** re-run `python push_clean_v6.py`. v6's files were never touched by the
promotion, so this immediately restores it to both endpoints.

### 3.2 v6 workflow

#### Step 1: Edit `office_v6.yaml`

Make changes directly to the file. The push script handles encoding and view ID rotation.

#### Step 2: Push via `scratch/push_clean_v6.py`

```powershell
cd "F:/Homeassistant/homeassistant dashboards/scratch"
python push_clean_v6.py
```

This script:
- Reads `office_v6.yaml` as the lead file
- Rotates the view ID (timestamp-based) to force cache invalidation
- Pushes to **both** HA endpoints (`url_path: 'office-panel'` AND `url_path: None`)
- Uses `ensure_ascii=False` to preserve special characters (°, bullets, etc.)
- Writes both `office_v6.yaml` and `office.yaml` **only after successful push**
- Requires `websockets` Python package (`pip install websockets`)

**CRITICAL:** HA serves dashboards from two endpoints. If only one is updated, the panel may continue serving stale cached config.

**If the panel doesn't reload after push:** Power cycle the Crestron panel to clear WebView RAM cache. JavaScript timers and DOM elements persist in memory until the browser session ends.

#### Step 3: Verify with Screenshot

```powershell
cd "F:/Homeassistant"
node take_test_snap.js
```

Screenshot saves to `F:/Homeassistant/test_dash_snap.png`. Since the 2026-08-10 promotion,
`/office-panel` (the default target) renders **V7**, not v6 — pass the path explicitly to
check a specific dashboard: `node take_test_snap.js office-v7`.

#### Step 4: Physical Panel Verification

For layout/spacing/font/color verification, request a photo of the physical Crestron panel. Chrome screenshots do NOT match the panel pixel-for-pixel (different GPU rasterizer, font engine, WebView wrapper).

---

## 4. Screenshot Workflow (MANDATORY)

**NEVER write your own screenshot code.** Always use the existing scripts.

| Script | Purpose | Output |
|---|---|---|
| `take_snap.js` | Production dashboard screenshot | `F:/Homeassistant/dash_snap.png` |
| `take_test_snap.js` | Test/dashboard screenshot | `F:/Homeassistant/test_dash_snap.png` |

Both scripts:
- Launch headless Chrome at 1280x800 (`C:\Program Files\Google\Chrome\Application\chrome.exe`)
- Auto-login via shadow DOM walk + credential injection
- Navigate to `/office-panel`
- Wait 8s for layout to settle, then capture PNG
- Use portable temp paths, 30s timeout, and auto-cleanup
- Require `ws` Node.js package (`npm install ws`)

---

## 5. Git Conventions

- **Branch:** `main`
- **Remote:** `https://github.com/Lazlovision/homeassistant-panels.git`
- **Tag before risky changes:** `git tag -a pre_<description> -m "..."`
- **Commit after each logical change** with descriptive messages
- **Push after committing** unless explicitly told not to

---

## 6. Critical Knowledge

### 6.1 Dashboard Architecture

The dashboard uses a **`type: panel`** view with a single root `vertical-stack` card that fills the entire viewport. Inside:

```
vertical-stack (root, fills 100vh)
├── horizontal-stack (main content, flex: 1)
│   ├── vertical-stack (left column: header, scenes, lights)
│   │   ├── button-card (header row with weather/PM2.5 pills + JS)
│   │   ├── horizontal-stack (3 scene buttons: DAY/NIGHT/SLEEP)
│   │   └── vertical-stack (light cards with brightness sliders)
│   └── button-card (right column: HVAC card with SVG dial)
└── button-card (media bar, 80px fixed height)
```

The YAML has `kiosk_mode: { kiosk: true, hide_header: true, hide_sidebar: true }` at the top level.

### 6.2 JavaScript Compatibility

The Crestron WebView is **Chromium 87** (Android 8.1). The real constraint is narrow:

```javascript
// ❌ BAD — optional chaining / nullish coalescing postdate Chromium 87
states['x']?.state ?? 'off'
s.attributes?.brightness ?? 0

// ✅ GOOD — explicit null checks
(states['x'] ? states['x'].state : 'off')
(s && s.attributes && s.attributes.brightness) ? s.attributes.brightness : 0
```

**Actually unsupported:** `?.`, `??`, class private fields (`#x`).

**Supported and used throughout:** `const`/`let`, arrow functions, template literals,
classes, ES modules, `Promise`, `fetch`, `MutationObserver`, `adoptedStyleSheets`.

> Earlier revisions of this file mandated "ES5 only — no `const`/`let`/arrow/template
> literals". That was folklore: `office_v6.yaml` uses all of them and always worked.
> See `AUDIT.md` §A4. Do not reintroduce the blanket rule.

### 6.3 Touch Event Handling

**NEVER use `ontouchstart` to fire service calls.** On the Crestron WebView, `ontouchstart` fires before the touch gesture completes, causing unintended triple-fire when combined with `onclick` and `ontouchend`. Use `ontouchend` for touch interactions (with `event.stopPropagation()`). If both `onclick` and `ontouchend` are used on the same element, always include a debounce guard (see §6.8).

**Rule:** Use `ontouchend` with debounce guards for touch-interactive elements. Always include `event.stopPropagation()` to prevent event bubbling to parent cards. The `ontouchstart` event should only be used for visual press feedback (e.g., `scale(0.85)`) — never for service calls.

**Backdrop-filter quirk:** Elements with `backdrop-filter: blur()` create a GPU compositing layer on the Crestron WebView that **blocks touch events from bubbling to `document`**. If a full-screen overlay uses blur, bind touch/click handlers directly to the overlay element itself — never rely on `document.addEventListener('touchstart', ...)`.

### 6.4 State Access: `states` vs `window.hass` (`window._getHass()`)

Two ways to access Home Assistant state in JS templates:

```javascript
// `states` — snapshot at template render time (static)
var temp = states['climate.air_conditioner_office_climate'].attributes.current_temperature;

// `window._getHass()` — live runtime object (for event handlers)
// CRITICAL: NEVER cache `window._hass` globally! Always call window._getHass() dynamically at event time!
var h = window._getHass();
if (h) {
  h.callService('climate', 'set_temperature', { entity_id: 'climate.air_conditioner_office_climate', temperature: 22 });
}
```

Use `states` for rendering. Use `window._getHass()` for service calls in event handlers. Never save `window._hass = ...` on global window.

### 6.5 Card Reactivity: `triggers_update`

Button-cards only re-render when their own entity changes. To react to other entities, list them:

```yaml
triggers_update:
  - climate.air_conditioner_office_climate
  - sensor.air_conditioner_office_outside_air_temp
  - sun.sun
```

### 6.6 Pointer Events Pattern

Cards set `pointer-events: 'none'` at the card level and `pointer-events: 'auto'` on interactive `custom_fields` to prevent accidental card taps from interfering with custom UI:

```yaml
styles:
  card:
    - pointer-events: 'none'
custom_fields:
  hvac_panel:
    - pointer-events: 'auto'
```

### 6.7 Day/Night Theme Switching

All JS templates determine theme at render time:

```javascript
var isNight = states['sun.sun'] ? states['sun.sun'].state === 'below_horizon' : false;
var bgColor = isNight ? 'rgba(26, 26, 36, 0.95)' : '#FFFFFF';
var textColor = isNight ? '#FFFFFF' : '#1C1C1E';
```

The root `card_mod` also uses Jinja templates for theme-aware CSS variables. See `office_v6.yaml` lines 1-80 for the full variable set.

### 6.8 Debouncing Pattern

Rapid touch controls use window-level debounce flags to prevent double service calls:

```javascript
if (window._climDB) return;
window._climDB = true;
setTimeout(function() { window._climDB = false; }, 400);
```

Different controls use different flag names (`_climDB`, `_modeDB`, `_fanDB`, `_ppDB`, etc.).

### 6.9 Popup Overlay Pattern

Custom modals are created as `div` elements appended to `document.body` with `z-index: 99999`:

```javascript
var modal = document.createElement('div');
modal.id = 'custom_popup_id';
modal.style.cssText = 'position:fixed; top:0; left:0; width:100vw; height:100vh; z-index:99999; ...';
modal.ontouchend = function(ev) { if (ev.target === modal) modal.remove(); };
document.body.appendChild(modal);
```

Existing popups: `window.openMitsubishiPopup`, `window.openWeatherPopup`, `window.openBlueairPopup`.

### 6.10 Viewport Pinning

The three-pronged pattern (global CSS injection + recursive shadow DOM traversal + MutationObserver) pins the layout to 100vh. See `crestron_viewport_guide.md` §8 for the full pattern. **Do not re-derive from scratch.**

### 6.11 Dialog Theme Injection

A self-contained IIFE injects theme CSS variables into HA's more-info dialog shadow roots on `hass-more-info`, `click`, and `touchend` events. Guards against double-attachment with `window._haDialogThemeListenerAttached`.

### 6.12 Font Rendering

Google Fonts (Hanken Grotesk / Inter) render ~5% wider under Android FreeType than Windows Chrome. Compact pill paddings by 3-5% on the panel. Use `max-width` constraints to prevent overflow.

### 6.13 UTF-8 Encoding

When pushing YAML via WebSocket, `ensure_ascii=False` in JSON serialization is required to preserve degree symbols (°), bullets, and other special characters.
### 6.14 Full-Screen Overlays (Screensaver Pattern)

Full-screen overlays appended to `document.body` have specific requirements on the Crestron WebView:

**Touch and Mouse handlers:** Bind `touchend` and `mouseup` directly to the overlay element. **NEVER use `onclick`, `touchstart`, or `mousedown` for dismiss handlers.** 
- Crestron's native app wrapper dispatches physical touches with `event.isTrusted === false` — **NEVER filter on `event.isTrusted`**.
- Chromium WebView dispatches synthetic `click` events on DOM text updates (e.g. clock minute changes). Listening to `touchend` and `mouseup` prevents synthetic clock ticks from auto-dismissing the screensaver.
- Add a 1.5-second showTime guard (`if (window._ssShowTime && Date.now() - window._ssShowTime < 1500) return;`) to filter layout/render mutation events when the overlay first appears.
- Set `pointer-events: none` on inner text/icon column wrappers (`leftCol` and `rightCol`) so clicks or taps anywhere on the screen land directly on `overlay`.

**Global Window State:** Store all state flags on `window` (`window._ssIsVisible`, `window._ssIsDismissing`, `window._ssIdleTimer`, `window._ssUpdateTimer`) rather than closure-scoped variables to ensure document-level activity listeners and overlay dismiss handlers share identical state.

**MutationObserver Isolation:** Filter out mutations inside `#screensaver_overlay` in the global `MutationObserver` callback to prevent continuous layout thrashing and main-thread starvation.

**Timers:** Use `setInterval` (30s) for periodic updates. Always `clearInterval` and set timer handles to `null` on hide/dismiss.

**State access:** For periodic updates, always grab fresh state from `window.hass` inside the render function. Capturing `states` in a closure at init time freezes the data.

**Version guard:** Use `window._ssInitialized` + `window._ssVersion` to prevent duplicate initialization. Bump the version number on every code change to force re-initialization.

**Sleep wake recovery:** Listen for `visibilitychange` to handle wake cycles. If already initialized (`window._ssInitialized`), ignore spurious visibility events.

**Popup awareness:** Check for open popups before showing. Existing popup IDs: `custom_mitsubishi_popup_overlay`, `custom_weather_popup_overlay`, `custom_blueair_popup_overlay`.

---

## 7. Secrets

Credentials are in `F:/Homeassistant/secrets.json`:

```json
{
  "HA_IP": "10.10.10.100",
  "HA_PORT": "8123",
  "HA_TOKEN": "long-lived access token",
  "PLEX_TOKEN": "for media metadata",
  "PANEL_USER": "office_panel",
  "PANEL_PASS": "..."
}
```

- Push script uses: `HA_IP`, `HA_TOKEN`
- Screenshot scripts use: `HA_IP`, `PANEL_USER`, `PANEL_PASS`
- Media bar uses **no stored token**. The Plex token and host are parsed at runtime from
  the media player's `entity_picture` attribute, which HA already delivers over the
  authenticated websocket. Rotating the token in Plex needs no dashboard edit.

Never hardcode credentials. The push script reads `secrets.json` automatically.

> A previous revision of this file claimed the Plex token was stored as the placeholder
> `YOUR_PLEX_TOKEN`. It was not — a live token was committed to git and pushed to the
> public remote (commit `a01fdcd`). Removed 2026-08-10; see `AUDIT.md` §A2. If you ever
> need a credential in a template, derive it at runtime from an HA attribute or read it
> from `secrets.json` in the push script. Never paste one into YAML.

---

## 8. Anti-Patterns (DO NOT DO)

| Anti-Pattern | Correct Approach |
|---|---|
| Deleting `panel_hvac_*` automations or `input_text.panel_hvac_*` helpers as unexplained clutter | **They are the panel's HVAC schedules** (climate sheet → Schedules); each automation's helper holds its state across restarts. Manage them on the panel. The panel's HA user must stay an admin for them to be editable. See `PANEL_V7.md` "HVAC schedules". |
| "Fixing" the office/bedroom HVAC power sensor to the room's own `_input_power` | **Leave it.** `sensor.air_conditioner_living_room_input_power` is correct on every room panel — multi-split system, the LR head reports whole-system draw (728 W vs 11 W). Confirmed by the owner 2026-08-10. See `AUDIT.md` §A1b. |
| Writing new WebSocket push code | Use `scratch/push_clean_v6.py` for **v6**, `scratch/deploy_panel.py` for **V7** — check `scratch/` first |
| Writing new screenshot code | Use `take_snap.js` or `take_test_snap.js` — check root `F:/Homeassistant/` first |
| Solving a problem from scratch | Check existing code and docs first — the solution likely already exists |
| Editing `office.yaml` directly | Edit `office_v6.yaml` (lead file) |
| Using `ontouchstart` for service calls | Use `ontouchend` with debounce guard; `ontouchstart` only for visual feedback |
| Using `?.` or `??` in JS templates | Use explicit ES5 null checks: `(x && x.attr) ? x.attr : default` |
| Using `const`/`let`/`async`/arrow fns in templates | Use `var`, `function()`, plain callbacks |
| Binding touch handlers to `document` for blurred overlays | Bind directly to the overlay element — `backdrop-filter` blocks bubbling |
| Editing files in `archive/` | Work only with active files |
| Recursive `setTimeout(arguments.callee, N)` for periodic updates | Use `setInterval` — recursive setTimeout dies on Crestron WebView |
| Pinning layout via `setTimeout` at one shadow DOM depth | Use recursive `queryDeep`, global CSS injection, and `MutationObserver` (crestron_viewport_guide.md §8) |
| Forgetting `triggers_update` for cross-entity reactivity | List all entities whose changes should trigger re-render |
| Forgetting `event.stopPropagation()` on nested touch handlers | Always stop propagation to prevent parent card taps |
| Using `ontouchstart` to fire service calls in button-card | Use `ontouchend` + debounce, `ontouchstart` only for press animation |
| Calling `h.callService` without checking `h` exists | Always: `var h = window.hass || (document.querySelector('home-assistant')&&document.querySelector('home-assistant').hass); if(h){...}` |
| Creating popups without removing old ones | Always check and remove: `var old = document.getElementById(id); if(old) old.remove();` |

---

## 9. Quick Reference Commands

```powershell
# --- V7 ---
cd "F:/Homeassistant/homeassistant dashboards/scratch"
python deploy_panel.py office          # one room
python deploy_panel.py --all           # every room in rooms/ (needed after changing the room list)
python deploy_panel.py office --js-only  # modules only, leave configs alone

cd "F:/Homeassistant"
node take_test_snap.js office-v7        # screenshot any dashboard by path

# --- v6 ---
cd "F:/Homeassistant/homeassistant dashboards/scratch"
python push_clean_v6.py

cd "F:/Homeassistant"
node take_snap.js                       # production
node take_test_snap.js                  # defaults to office-panel

# Check git status
cd "F:/Homeassistant/homeassistant dashboards"
git status --short

# Tag before risky change
git tag -a pre_<description> -m "Backup before <change>"

# Revert to tag
git reset --hard <tag_name>
```

---

## 10. Troubleshooting

- **Buttons not clickable after push:** See `status_summary.md` — likely WebView RAM cache. Power cycle the panel.
- **Layout shifted after refresh:** Viewport pinning issue. See `crestron_viewport_guide.md` §8.
- **Colors/fonts look wrong in screenshots:** Expected. Chrome ≠ Crestron WebView. See `crestron_viewport_guide.md` §5.
- **Push script fails:** Check `secrets.json` has valid `HA_TOKEN`. Check HA is reachable at `ws://10.10.10.100:8123`.
- **Text overflow on panel:** Android FreeType renders fonts 3-5% wider. Reduce padding or font size slightly.
- **Screensaver doesn't dismiss on touch:** Check that touch handlers are bound to the overlay element, not `document`. `backdrop-filter: blur()` blocks bubbling. Also verify `mousedown` listener is present (Crestron may send mouse events).
- **Popup not themed correctly:** Check dialog theme injection is firing. See §6.11.
- **Card not updating when entity changes:** Check `triggers_update` lists the entity. See §6.5.
- **Panel not reflecting pushed changes:** The `push_clean_v6.py` script auto-increments the view ID with a timestamp each push, which normally forces the Crestron WebView to reload. If the panel still shows the old dashboard after a push, wait ~10 seconds then try again. As a last resort, unplug/replug the panel (WebView caches aggressively).
---

## 11. When in Doubt

1. Read `crestron_viewport_guide.md` for viewport/architecture details
2. Read `LOVELACE_REFERENCE.md` for CSS/typography standards
3. Read `Design/DESIGN.md` for design tokens and component specs
4. Check `office_v6.yaml` for existing patterns before writing new code
5. Check `archive/` if you need to recover an old file
6. Ask the user before destructive operations or creating new scripts
