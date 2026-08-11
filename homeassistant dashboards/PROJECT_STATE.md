# Panel Project — State

> Single source of truth. Updated after every meaningful change.
> Last updated: 2026-08-10

---

## What We're Building

Home Assistant dashboards for Crestron wall panels: climate, lighting, scenes, media,
weather and air quality. Office is live; living room, bedroom and hallway are planned.

**Design system:** dark/light auto-switching on `sun.sun`. See `Design/DESIGN.md`.

---

## Environment

| Item | Value |
|------|-------|
| HA URL | `http://10.10.10.100:8123` |
| HA Version | **2026.7.3** |
| Panel | Crestron TSS-770 at `10.10.10.100` (1280x800, Android 8.1, Chromium 87 WebView) |
| Future panel | Crestron TSS-1070 (1920x1200) for the hallway — hardware not yet purchased |
| Credentials | `F:/Homeassistant/secrets.json` |

## Two generations — V7 is live

**2026-08-10: `/office-panel` promoted to V7.** The physical panel is fixed on that URL
(no way to repoint it from this repo), so cutover means overwriting what HA serves there —
done via `deploy_panel.py office --promote`, which pushes the same config to `/office-v7`
(dev), `/office-panel`, and HA's default dashboard endpoint in one run.

| | v6 (fallback) | **V7 (live)** |
|---|---|---|
| URL | `/office-panel` *(overwritten — see rollback)* | `/office-panel` + `/office-v7` (dev) |
| Source | `office_v6.yaml` | `rooms/*.yaml` + `panel/*.js` |
| Deploy | `scratch/push_clean_v6.py` | `scratch/deploy_panel.py <room> [--promote]` |
| Docs | `AGENTS.md` | `PANEL_V7.md` |

V7 measured 69% less idle CPU, 97% fewer layouts and 89% fewer DOM nodes than v6
(`AUDIT.md` §D). **Not yet verified on the physical panel** — confirm on hardware next
(spacing, fonts, colour, and a full touch pass per `AGENTS.md` §3, Step 4).

**Rollback:** `python scratch/push_clean_v6.py` — v6's files were untouched by the
promotion, so this immediately restores both endpoints. **Don't run it by habit** while V7
is live; it will silently revert the panel.

### Rooms

| Room | Config | Status |
|---|---|---|
| Office | `rooms/office.yaml` | **Live at `/office-panel`** (promoted) + `/office-v7` (dev). Verified in Chrome only, not on hardware |
| Living room | `rooms/livingroom.yaml` | Written, not deployed. Scrolling light list (6 fixtures) |
| Bedroom | `rooms/bedroom.yaml` | Written, not deployed. No air section; includes master bathroom light |
| Hallway | `rooms/hallway.yaml` | Written, not deployed. Whole-home climate + vacuum. No hardware yet |

---

## Available Entities

### Lights (2)
- `light.office_main_lights` — Office main overhead lights
- `light.nanoleaf_light_panels_51_c8_ca_2` — Nanoleaf wall panel

### Climate (1)
- `climate.air_conditioner_office_climate` — Office Mitsubishi AC unit

### Sensors (4)
- `sensor.air_conditioner_office_outside_air_temp` — Outside temperature
- `sensor.air_conditioner_living_room_input_power` — AC power consumption
- `sensor.office_air_purifier_pm_2_5` — PM2.5 air quality
- `weather.forecast_home` — Weather/forecast

### Selects/Switches/Binary Sensors (AC controls)
- `select.air_conditioner_office_vertical_vane` — Vane position
- `binary_sensor.air_conditioner_office_i_see_sensor` — i-SEE occupancy
- `switch.air_conditioner_office_night_mode` — Night mode toggle

### Air Purifier
- `fan.office_air_purifier_fan` — Blueair fan (auto/night/off/speeds)
- `sensor.office_air_purifier_pm_1`, `sensor.office_air_purifier_pm_10` — PM readings
- `sensor.office_air_purifier_filter_life` — Filter health %
- `switch.office_air_purifier_child_lock` — Child lock
- `light.office_air_purifier_led_light` — LED display

### Media Player
- `media_player.the_moon` — Plex media player (with fallback to `media_player.living_room_speaker`)

---

## File Inventory

| File | Purpose | Status |
|------|---------|--------|
| `office_v6.yaml` | Current dashboard | **ACTIVE** — deployed to HA |
| `office.yaml` | Mirror copy (push script writes both) | Auto-synced |
| `AGENTS.md` | AI agent entry point | **PRIMARY DOC** |
| `crestron_viewport_guide.md` | Viewport specs, shadow DOM, calibration | **CRITICAL REF** |
| `LOVELACE_REFERENCE.md` | CSS/typography standards | Reference |
| `status_summary.md` | Troubleshooting history | Reference |
| `Design/DESIGN.md` | Design system (colors, typography, components) | Reference |
| `scratch/push_clean_v6.py` | Deploy script | **ACTIVE** |
| `archive/` | Old files | Do not edit |

---

## Current Dashboard Architecture

**Root:** `type: vertical-stack` with `card_mod` viewport pinning
**View:** `type: panel` with `kiosk_mode`

### Layout Structure
```
vertical-stack (root, fills 100vh)
├── horizontal-stack (main content, flex: 1)
│   ├── vertical-stack (left column)
│   │   ├── button-card (header: "Office" + weather pill + PM2.5 pill)
│   │   ├── horizontal-stack (scenes: DAY / NIGHT / SLEEP)
│   │   └── vertical-stack (lights: Ceiling Lights + Nanoleaf)
│   └── button-card (right column: HVAC card with SVG dial)
└── button-card (media bar, 80px fixed height)
```

### Key Features
- **Header bar:** Room name (tap for page reload), weather pill (tap for popup), PM2.5 pill (tap for popup)
- **Scene buttons:** DAY (lights on, AC cool 21.5°), NIGHT (Nanoleaf on, AC auto 21.5°), SLEEP (all off, AC 22.5°)
- **Light cards:** Toggle + brightness slider with live percentage readout
- **HVAC card:** SVG arc dial showing current temp, +/- buttons, mode selection (cool/heat/auto/dry/fan/off), fan speed, outside temp
- **Mitsubishi AC popup:** Detailed controls (vane, mode, fan, i-SEE, night mode, power)
- **Weather popup:** 5-day forecast, humidity, wind, pressure, UV, sunrise/sunset, dew point
- **Blueair popup:** PM1/PM2.5/PM10, filter health, fan modes, LED toggle, child lock
- **Media bar:** Play/pause, skip, seek slider, volume slider, Plex metadata
- **Dialog theme injection:** More-info dialogs themed to match day/night

---

## Known Working Patterns

See `AGENTS.md` §6 for the full catalog of working patterns.

---

## Known Issues & Resolutions

See `status_summary.md` for the troubleshooting history.

### Resolved Issues
1. **Screensaver overlay blocking touches** — `event.stopPropagation()` consumed all taps. Removed screensaver code (commit `6ed68b5`).
2. **Wrong HA endpoint** — push script was updating `office-panel` but HA also served from default endpoint. Fixed: push to both endpoints.
3. **WebView RAM cache** — old JavaScript stayed running until power cycle. Fix: power cycle panel after push.
4. **Screensaver not activating** — missing document-level activity listeners; `window._ssTouchBound` was set but no listeners attached. Fixed: added `touchstart`/`mousedown` listeners + initial timer start. Also removed `mousemove`/`scroll` which caused Crestron WebView spurious events to reset the timer continuously.
5. **Screensaver too bright** — was semi-transparent white overlay. Fixed: nearly black background (`rgba(5,5,8,0.96)`) with dim text at 22-45% opacity.
6. **Screensaver right column misaligned** — different icon sizes (42-60px) and text sizes (44-76px) made labels not line up. Fixed: uniform 42px icons, 44px values, 12px labels with consistent "CURRENT"/"TARGET"/"OUTDOOR" naming.

### Changelog — Session 2026-08-05

| Change | Details |
|--------|---------|
| Live `hass` Resolution | Replaced stale `window._hass` caching with `window._getHass()` across all 22 button handlers |
| Background Media Freeze | Added `window._ssIsVisible` guard to media bar template (drops 1s background re-renders to 0) |
| MutationObserver Fix | Fixed bugged `_vpPending` logic; replaced with trailing-edge `setTimeout` debounce (2000ms) |
| Wake-up Sequence | Added 500ms settling delay in `_ssHide()` before `pinViewport()` to prevent CPU thread locking |
| Desktop Mouse Support | Added `onclick` alongside `ontouchend` on all HVAC buttons for 100% PC browser compatibility |
| Instant Wakeup | Added `touchstart` listener directly to `#screensaver_overlay` for first-frame touch dismissal |
| Thermostat Press Feedback (v44) | Implemented explicit `ontouchstart` scale (`0.92`) and opacity (`0.6`) press handlers on all thermostat buttons |
| Unified Press Feedback (v45) | Applied identical `ontouchstart` scale and opacity press handlers across 100% of panel elements (Header Pills, Scenes, Lights, Media Controls) |
| Expanded Modal Windows (v46) | Expanded Weather (`940px`), Mitsubishi AC (`900px`), and Blueair Air Purifier (`860px`) popup modals for full-screen spaciousness |
| Active Dashboard Version | **v46** |

### Changelog — Session 2026-08-10 (audit + V7)

| Change | Details |
|--------|---------|
| Full audit | `AUDIT.md` — correctness, security, performance, doc drift, hygiene |
| v6 fix: Blueair | Removed PM1.0/PM10 tiles that were reading **living room** sensors; office unit reports PM2.5 only |
| v6 fix: screensaver | `IDLE_MS` 10 s (test value) → 180 s |
| v6 fix: Plex token | Live token was hardcoded and committed to the public remote. Now parsed from `entity_picture` at runtime. **Rotate the token in Plex.** |
| v6 fix: theming | `sun.sun` added to `triggers_update` on light + scene cards |
| Resources | bubble-card, mushroom, wallpanel deregistered — 1,684 KB off every page load |
| **V7 built** | `room-panel-card` module + 4 room configs, deployed to `/office-v7` |
| V7 measured | −69% idle CPU, −97% layouts, −89% DOM nodes, 2.7 ms screensaver wake |
| Docs corrected | ES5 folklore, stale `sp_val_disp` claim, HA version, Plex token claim |
| **V7 promoted to `/office-panel`** | `deploy_panel.py --promote` added; physical panel now loads V7. Rollback: `push_clean_v6.py` |

---

## Rules for This Project

1. **Screenshot before claiming done.** YAML ≠ rendered result.
2. **Read AGENTS.md first**, then `PANEL_V7.md` if you are touching V7.
3. **Reuse existing patterns.** Check `panel/panel-sections.js` (V7) or `office_v6.yaml` (v6)
   before writing new code.
4. **Avoid `?.` and `??`** — Chromium 87 floor. `const`/`let`, arrow functions, template
   literals and classes are all fine. (The old "ES5 only" rule was wrong; `AUDIT.md` §A4.)
5. **Never cache the `hass` object.** v6: `window._getHass()` at event time. V7: the card
   holds the live reference and sections read `this.states`.
6. **Press feedback must be explicit.** Android WebView bypasses `:active`; set
   transform/opacity directly. V7's `tappable()` does this for you.
7. **One activation path per element.** v6 bound `onclick` + `ontouchend` + `ontouchstart`
   and needed seven global debounce flags. V7 uses pointer events with a per-element guard.
8. **Always `event.stopPropagation()`** on nested handlers.
9. **Never filter on `event.isTrusted`** — Crestron reports physical touches as untrusted.
10. **Do not "fix" the living-room power sensor** on office/bedroom panels. It is correct;
    `AUDIT.md` §A1b.
11. **Test on the physical panel.** Chrome screenshots ≠ Crestron WebView.


