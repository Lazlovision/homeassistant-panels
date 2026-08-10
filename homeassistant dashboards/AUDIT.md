# Dashboard Audit — 2026-08-10

Full review of `office_v6.yaml` (2,131 lines / 160 KB) and the surrounding project,
with findings verified against live Home Assistant 2026.7.3 (233 entities).

Line references are to `office_v6.yaml` **as of the start of this audit** — the fixes in
§B have since shifted them.

---

## A. Findings

### A1. Correctness bugs

| # | Severity | Finding | Location | Status |
|---|---|---|---|---|
| 1 | High | The Blueair popup's PM1.0 and PM10 tiles read `sensor.living_room_purifier_pm_1` / `_pm_10`. The office equivalents **do not exist in HA** — that unit only reports PM2.5. The panel displayed another room's air quality under the heading "Office Air Purifier". | `:1086-1087` | **Fixed** (B1) |
| 2 | High | `IDLE_MS = 10000` — the "10 seconds for testing (set to 300000 for production)" value shipped, so the screensaver fired after 10 s of inactivity. | `:365` | **Fixed** (B2) |
| 3 | Medium | Light and scene cards derive `isNight` from `sun.sun` but omitted it from `triggers_update`, so they kept stale day/night theming across sunset until their own entity changed. | `:1483`, `:1588`, `:1307` | **Fixed** (B4) |
| 4 | Medium | ± setpoint targets were baked into the handler string at render time (`nextPlusTemp` computed during template evaluation), so taps arriving faster than the HA round-trip all sent the same value. | `:1815-1816` | Fixed in V7 only |
| 5 | Low | `_mitsubishiPopupVersion` is computed and incremented but never read. | `:852` | Open (harmless) |

### A1b. Intentional — do not "fix"

The office HVAC card and AC popup read **`sensor.air_conditioner_living_room_input_power`**,
not the office sensor. This is correct and deliberate.

This is a multi-split system: the living room head reports whole-system compressor draw,
while the office and bedroom heads barely register (728 W vs 11 W measured live). The
living room figure is the meaningful one on every room panel.

Flagged during this audit as a suspected bug and confirmed as-designed by the owner on
2026-08-10. An inline comment now sits at the call site, and V7 carries the same mapping
through an explicit `power:` config key with the same note.

### A2. Security

**A live Plex token was hardcoded in the dashboard YAML and committed to a public-remote git
repository.**

- Token `zcCx…easY` (redacted here — full value is in commit `a01fdcd`, which is why
  rotation, not history rewrite, is the fix) at `:1965`, inside the media bar's Plex
  metadata fetch.
- Introduced in commit `a01fdcd` ("Fix media bar: restore direct Plex fetch with real token")
  and pushed to `github.com/Lazlovision/homeassistant-panels`.
- `AGENTS.md` §7 claimed this value was `YOUR_PLEX_TOKEN`. It was not.
- Internal IPs (`10.10.10.100`) also appear in tracked YAML and docs.

**Fixed** (B3): the token is now read at runtime from the media player's `entity_picture`
attribute, which already contains it and which HA delivers over the authenticated
websocket. Nothing secret remains in the file, and rotating the token in Plex takes effect
with no dashboard edit.

> **Still required of you:** rotate the token in Plex. It remains in git history, and
> rewriting history is not worth it for a LAN-scoped media token — rotation is the fix.

Why the token could not simply be deleted: this Plex client (`AndroidNativeApp`) leaves
`media_title` empty, so HA has no title to show and the bar degrades to "Plex • MOVIE".
The metadata fetch is doing real work. `entity_picture_local` — HA's own proxy URL, which
would have avoided the token entirely — returns **HTTP 500** on this setup, because HA
itself cannot fetch the image over Plex's self-signed cert on :32400. Verified 2026-08-10.

### A3. Performance

Ranked by measured impact. All of these are resolved in V7 by construction; §D has numbers.

1. **The monolithic re-executing template.** `custom_fields.header_row` (`:162-1274`) held
   ~1,120 lines of JS: dialog theming, a viewport-pinning engine, a 250-line screensaver,
   and three modal constructors. button-card re-executes that entire function whenever any
   of its four `triggers_update` entities changes — and one of them is an ESPHome outside-air
   temperature that updates every few seconds.

2. **`queryDeep` full-document shadow-DOM walks** (`:254`). Recursive `querySelectorAll('*')`
   through every shadow root in the document. `pinViewport` ran it for two selectors and was
   scheduled seven times per render (immediately, then at 30/100/250/500/1000/2000 ms) —
   roughly **14 whole-document deep walks per header render**. This is the main-thread
   starvation behind the touch freezes.

3. **`stretchDeep`** (`:299`) rewrote `style.cssText` on every node in the HVAC card subtree
   including shadow children, forcing style invalidation of the whole subtree.

4. **`MutationObserver` on `document.body`** with `{childList, subtree}` (`:336`) fired on
   every media-position text update; the callback walked `parentElement` chains per mutation
   and then scheduled more deep walks.

5. **2,264 KB of unused JavaScript parsed on every page load.** Ten Lovelace resources were
   registered totalling 2,574 KB. v6 used three of them:

   | Module | Size | Used by v6? |
   |---|---|---|
   | bubble-card | 829 KB | no |
   | mushroom | 647 KB | no |
   | custom-card-features | 442 KB | no |
   | wallpanel | 208 KB | no |
   | button-card | 158 KB | **yes** |
   | card-mod | 97 KB | **yes** |
   | digital-clock | 82 KB | no |
   | kiosk-mode | 55 KB | **yes** |
   | thermostat-dark-card | 54 KB | no |
   | html-jinja2-template-card | 2 KB | no |

   **Partly fixed** (§C): bubble-card, mushroom and wallpanel deregistered at the owner's
   direction — 1,684 KB off every cold boot. The remaining four unused modules
   (custom-card-features, digital-clock, thermostat-dark-card, html-jinja2, 580 KB total)
   are still registered pending a decision.

6. **Whole-innerHTML rebuilds.** The media bar, both light cards and the HVAC card each
   returned a complete HTML string *including a fresh `<style>` block* on every render —
   constant stylesheet re-parse — and the media artwork `<img>` was recreated, forcing a
   re-decode, on every media tick.

7. **Screensaver DOM torn down and rebuilt** (~30 `createElement` calls) whenever the
   version guard missed.

8. **`will-change: transform` on long-lived sliders** (`:1512`) permanently pins GPU layers
   on a memory-constrained device, plus a `transition: background-color 0.6s` on the
   full-viewport root card.

9. **Seven independent debounce flags** (`_climDB`, `_modeDB`, `_fanDB`, `_ppDB`, `_mpDB`,
   `_mnDB`, `_muteDB`) with three different durations (120/200/400 ms) and no single source
   of truth — a consequence of binding `onclick` + `ontouchend` + `ontouchstart` to the same
   elements.

### A4. Documentation drift

- `LOVELACE_REFERENCE.md` §3.2 documents "0 ms optimistic DOM updates" writing to an element
  with id `sp_val_disp`. **That element does not exist anywhere in the YAML.** The
  optimisation was removed at some point; the doc was not. **Corrected.**
- `AGENTS.md` said HA 2026.7.3, `PROJECT_STATE.md` said 2026.4.4. Live value is **2026.7.3**.
  **Corrected.**
- `AGENTS.md` §6.2 and PROJECT_STATE rule 4 mandate ES5 — no `const`/`let`, arrow functions,
  or template literals. The file uses all three throughout and works, because the Crestron
  WebView is Chromium 87. The rule as written is folklore. The constraint worth keeping is
  narrower: **avoid `?.` and `??`**. **Corrected.**
- `button_card_templates.yaml` uses `?.` freely and is referenced by no active dashboard.

### A5. Repo hygiene

- `office.yaml` is byte-identical to `office_v6.yaml` (160 KB duplicated, both tracked). The
  push script writes both, so this is load-bearing — left alone, noted here.
- `wallpanel.js` (213 KB) is a stray copy of the HACS module, tracked in git.
- `bedroom.yaml` / `livingroom.yaml` (June drafts) target entities that do not exist
  (`light.bedroom_main`, `scene.livingroom_arrive`). Superseded by `rooms/`.
- `tmp_verify.yaml` / `tmp_working.yaml` (139 KB each) and `fc_out.txt` are untracked
  leftovers in the repo root.

---

## B. Fixes applied to v6

Tagged `pre_v6_audit_fixes` beforehand. Deployed with `scratch/push_clean_v6.py`.

- **B1** — Blueair popup: PM1.0/PM10 tiles removed; the readings grid is now PM2.5 + filter
  health at two columns.
- **B2** — `IDLE_MS` → `180000` (3 minutes).
- **B3** — Plex token removed from the file; token and host are parsed from `entity_picture`
  at runtime. Artwork keeps the `https` → `http` rewrite (see §A2 for why the HA proxy
  cannot be used).
- **B4** — `sun.sun` added to `triggers_update` on both light cards and all three scene cards.
- **B5** — Inline comment recording that the living-room power sensor is intentional (§A1b).

Verified by screenshot: Blueair popup shows two tiles, media title still resolves, artwork
still loads, nothing else moved.

---

## C. Lovelace resources deregistered

bubble-card, mushroom and wallpanel removed from `.storage/lovelace_resources` at the
owner's direction. The HACS installations remain — only the resource registration, which is
what costs a fetch and parse on every page load, was removed. A backup of the original
resource list was taken first.

v6 verified rendering correctly afterwards.

Still registered but unused: `custom-card-features` (442 KB), `lovelace-digital-clock`
(82 KB), `lovelace-thermostat-dark-card` (54 KB), `html-jinja2-template-card` (2 KB).

---

## D. V7 — measured result

`/office-v7` runs the same room from a custom card module (`www/panel/*.js`) driven by a
~150-line room config. See `PANEL_V7.md` for the architecture and config schema.

Idle cost over a 60-second window with nobody touching the panel, desktop Chrome, both
dashboards logged in and fully settled. Any CPU time here is work the dashboard does to
itself:

| Metric (60 s idle) | v6 `/office-panel` | V7 `/office-v7` | Change |
|---|---|---|---|
| Total task time | 815 ms | 250 ms | **−69%** |
| Layout time | 43.4 ms | 1.2 ms | **−97%** |
| Layout operations | 193 | 6 | **−97%** |
| Style recalculation time | 118.3 ms | 5.9 ms | **−95%** |
| Style recalculations | 1,149 | 185 | **−84%** |
| Script time | 79.4 ms | 46.7 ms | −41% |
| Live DOM nodes | 46,212 | 4,905 | **−89%** |
| JS event listeners | 10,020 | 703 | **−93%** |
| JS heap | 24.7 MB | 21.3 MB | −14% |

Measured on desktop Chrome, which is far faster than the TSS-770. Absolute figures on the
panel will be several times larger; the ratios are what transfers.

The 193 → 6 layout count is the headline: v6 was relaying out the page roughly three times a
second while sitting untouched.

**Screensaver:** wake path measured at **2.7 ms** from touch to fully resynced, against v6's
500 ms settle plus two full shadow-DOM walks and a `stretchDeep` pass. A 19-case regression
suite covering every v6 failure mode passes against the live dashboard — see `PANEL_V7.md`.

---

## E. Not done

- Git history rewrite for the Plex token — rotate it in Plex instead.
- Deregistering the remaining four unused Lovelace resources (580 KB) — your call.
- Deleting `office.yaml` (load-bearing for the push script), `wallpanel.js`, or the stale
  `bedroom.yaml` / `livingroom.yaml`.
- v6's rendering engine — the deep walks, MutationObserver and innerHTML churn are untouched
  in v6 by design. That surgery is what V7 is.
- Physical panel verification of V7. Chrome is not the Crestron WebView; nothing here is
  confirmed until it has run on the hardware.
