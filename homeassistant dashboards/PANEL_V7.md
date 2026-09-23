# Panel V7 — `room-panel-card`

One custom card owns the whole panel viewport. Each room is a small YAML config;
the JavaScript is shared across every panel in the house.

**Live:** `/office-v7` (TSS-770). `/office-panel` still serves v6, untouched.

---

## 1. Why it is built this way

v6 put ~1,120 lines of JavaScript inside a button-card template, which button-card
re-executes in full on every state tick. Each execution scheduled ~14 recursive
shadow-DOM walks. That is what made the panel freeze on touch and wake slowly
(`AUDIT.md` §A3).

V7 inverts the model:

- DOM is built **once** in `connectedCallback`.
- `set hass()` does an identity diff over watched entities. If nothing a section
  cares about changed, nothing is scheduled — no rAF, no work.
- When something did change, one `requestAnimationFrame` fires and only the dirty
  sections run `update()`, which writes `textContent` and CSS properties. No
  element is ever recreated.
- Day/night is a batch of CSS custom-property writes on the host. Nothing re-renders.
- There is no MutationObserver, no `queryDeep`, no viewport-pinning engine. The host
  is `position: fixed; inset: 0` and HA's chrome is hidden by one static stylesheet
  injected once.

Measured result: 69% less CPU over an idle minute, 97% fewer layouts, 89% fewer DOM
nodes. Full table in `AUDIT.md` §D.

---

## 2. Files

```
homeassistant dashboards/
├── panel/
│   ├── panel-base.js       helpers, theme tokens, stylesheet, Section base class
│   ├── panel-sections.js   the section catalogue  ← add new section types here
│   ├── panel-schedule.js   HVAC schedules: model, HA automation codec, list + editor UI
│   └── panel-core.js       the custom element + screensaver  ← entry point
├── rooms/
│   ├── office.yaml         reference room (deployed)
│   ├── livingroom.yaml     scrolling light list variant
│   ├── bedroom.yaml        minimal variant, no air section
│   └── hallway.yaml        whole-home variant (TSS-1070, untested)
└── scratch/deploy_panel.py
```

Deployed to `\\obelisk\docker\homeassistant\www\panel\`, registered as the Lovelace
resource `/local/panel/panel-core.js?v=<mtime>`.

`panel-base.js` exists to break an import cycle: panel-core needs the section
registry and every section needs `Section`. Shared primitives live in base so the
graph stays acyclic — otherwise `class X extends Section` evaluates while `Section`
is still in its temporal dead zone and the module fails to load.

---

## 3. Deploying

```bash
python "F:/Homeassistant/homeassistant dashboards/scratch/deploy_panel.py" office
```

Copies the modules, bumps the `?v=` cache-bust, ensures the Lovelace resource and
dashboard exist, then saves the config. Also accepts several rooms, `--all`, or
`--js-only` (push modules without touching any dashboard config).

**Changing the room list** (adding a room, or a `switcher:` block): deploy every room, since
each dashboard carries its own copy of the list —
`deploy_panel.py --all --promote`.

The cache-bust is not optional. The Crestron WebView caches JS hard enough that a
same-URL update is simply not picked up. The version is the newest module mtime, so
an unchanged deploy is a no-op and any edit forces a refetch.

Screenshot a deployed panel:

```bash
node F:/Homeassistant/take_test_snap.js office-v7
```

`push_clean_v6.py` is still the tool for v6 and is untouched.

---

## 4. Room config schema

```yaml
# top level of rooms/<room>.yaml, beside title/path — the room picker entry
switcher:
  name: Living Room        # default: the header section's name
  icon: mdi:sofa-outline
  order: 2
  caption: ...             # shown instead of a temperature when there's no climate section

- type: custom:room-panel-card
  theme: auto              # auto (follows sun.sun) | dark | light
  return_home: true        # go back to this room when idle (see "Switching rooms")
  # room: / rooms:         injected by deploy_panel.py — don't write them by hand
  screensaver:
    idle: 180              # seconds; 0 disables entirely
    climate: climate.x     # entity shown on the screensaver
    weather: weather.x
  sections:
    header: [ ... ]        # laid out as a row: identity left, pills right
    left:   [ ... ]        # column
    right:  [ ... ]        # column, 1.3x the width of left
    dock:   [ ... ]        # full-width strip at the bottom
```

Any region may be omitted. Any section may be omitted. A section with `grow: 1`
takes the leftover space in its column.

### Section kinds

| kind | purpose | key options |
|---|---|---|
| `header` | room name + live clock; tap → room picker, hold → reload | `name`, `clock` |
| `weather` | pill + forecast sheet | `entity`, `outside` |
| `air` | purifier pill + control sheet | `fan`, `pm25`, `pm1`, `pm10`, `particles`, `filter`, `led`, `lock` |
| `scenes` | scene row with active-state highlight | `items[].name/icon/actions/match` |
| `lights` | light list with brightness | `scroll`, `items[].entity/name/icon/accent/color` |
| `climate` | hero temp, ± setpoint, range, chips → sheet (+ schedules) | `entity`, `vane`, `night_mode`, `min`, `max`, `step`, `power`*, `isee`*, `schedules` |
| `media` | transport bar | `entities`, `hide_when_idle`, `enrich: plex` |
| `vacuum` | vacuum status + actions | `entity`, `status`, `battery`, `room` |
| `climate-all` | whole-home HVAC presets | `rooms[]`, `presets[]` |

<sub>* sheet-only — see "Climate layout" below. `schedules` defaults to on; `schedules: false`
hides the sheet's Schedules button — see "HVAC schedules" below.</sub>

### Switching rooms

Tap the room name (it has a ▾) to open the room picker: every room, with its temperature
and mode. Picking one swaps the panel to that room's controls **in place** — no page
navigation. The room's config is read from its own dashboard (`lovelace/config`), so it is
exactly what that room's panel shows; the panel keeps its own screensaver and theme.

- While another room is showing, a **↩ OFFICE** pill in the header goes straight back.
- **When the panel goes idle it returns to its own room** before the screensaver shows, so it
  never sits on the living room all night. `return_home: false` turns that off.
- **Press and hold** the room name (1.2 s) still forces a hard reload.

The list itself is built by `deploy_panel.py` from every `rooms/*.yaml` (see `switcher:` above)
and injected as `rooms`, with `room` naming the panel's own. A room is linked by its
production URL if promoted (office → `/office-panel`), else its `path`, and only if that
dashboard exists in HA.

### Notable options

**`lights.scroll`** picks between two behaviours. `false` — rows stretch to fill the
column, so the office's two fixtures become two generous cards instead of v6's ~200 px
of dead space. `true` — rows keep a fixed height and the column scrolls, so the living
room's six fixtures fit the same space, sized so a partial row peeks (the cue that tells
you it scrolls on a touch panel).

**`air.particles`** lists which readings the unit actually reports. The office Blueair
exposes PM2.5 only; the living room unit exposes all three. Same class, different config
— v6 hardcoded three tiles and silently fell back to the living room's sensors on the
office panel.

**`scenes[].match`** declares what "active" looks like, so the running scene renders
filled. All conditions must hold:

```yaml
match:
- entity: light.office_main_lights
  state: 'on'
- entity: light.nanoleaf_light_panels_51_c8_ca_2
  state: 'off'
```

**`media.enrich: plex`** asks the Plex server for a title when `media_title` is empty
(some Plex clients never populate it). The token is read at runtime from
`entity_picture`; nothing secret goes in the config. See `AUDIT.md` §A2.

### Climate layout

The card carries only what you glance at or touch: room temperature, the target,
and ± . Three things deliberately live in the sheet instead:

- **`outside`** is not a climate option at all any more. Outdoor temperature belongs
  to the header `weather` pill; having it in both places was pure duplication.
- **`power`** is not glanceable — you look at it when you're curious, not in passing.
- **`isee`** is Mitsubishi's i-see: an infrared sensor that scans the room's temperature
  distribution and steers airflow toward hot/cold spots. **It is not an occupancy
  sensor**, though it detects people as part of doing that job. An earlier revision
  showed it on the main card as "PRESENT / CLEAR", which misrepresented it.
  HA exposes it as a **read-only `binary_sensor` with no matching switch**, so the
  sheet shows it as status, not a toggle — enable or disable it on the unit/remote.
  If the ESPHome bridge ever exposes a switch, this becomes a one-line change.

The earlier SVG arc dial is gone. It looked like a thermostat but could not be
dragged, so it spent ~236×236px restating a number the hero text already showed.
The horizontal range that replaced it does the same job — placing the target within
the range — but is draggable, and shows the room's actual temperature as a second
marker so you can see which way the room is heading.

± are 168×146px (~20×17mm on the TSS-770). The previous 84px circles were about
10mm — the floor for a fingertip, not comfortable on a wall panel you reach for
without looking.

### HVAC schedules

"At 5:00 PM set COOL 22°, fan LOW — and at 11:00 PM put it back how it was." Reached from
**Schedules** in the climate sheet (it shows how many exist). There is deliberately no chip for
it on the card. Code: `panel/panel-schedule.js`.

**Each schedule is a Home Assistant automation**, written through HA's config API (the one
the automation editor uses) with id `panel_hvac_<climate object id>_<base36 time>`, plus one
`input_text` helper with the **same id** that holds its state. So:

- HA runs them — they fire while the panel sleeps, reloads or is unplugged, and several
  panels can never double-fire one. They are listed, with traces, under
  **Settings → Automations**, which is where to look if one misfires.
- **The panel's HA user must be an admin** (the config API and helper creation require it).
  `office_panel` is; `hall_panel` is not, but the hallway has no `climate` section. A
  non-admin panel shows "needs administrator rights" in the sheet instead of failing silently.
- The on/off switch in the list is just `automation.turn_on/turn_off`. Deleting a schedule
  deletes its helper too.

What a schedule does:

| | |
|---|---|
| Start | on the chosen days: set mode (+ setpoint for COOL/HEAT/DRY, in one `set_temperature` call like the scene buttons), then fan speed unless KEEP |
| Then: No end | nothing more — it stays on those settings until something changes them |
| Then: Restore | at the end time, go back to however the unit was set **just before the start** |
| Then: Turn off | at the end time, `set_hvac_mode: off` |

The editor says which, in words, with the actual times ("At 11:00 PM it goes back to however
it was set just before 5:00 PM"). A window may cross midnight (Fri 22:00 → Sat 02:00).

**What Restore sends back** depends on how the unit was set, so it never wakes an idle unit
with a setpoint or fan speed: was **off** → only "off"; was **AUTO/FAN** → mode and fan
speed, no setpoint (the card's rule); otherwise mode, setpoint and fan speed.

#### Restarts

The helper records, as JSON: when the running window began (`start`), when it ends
(`until`, only while one is running), the settings applied (`sig`), and what to go back to
(`prev`, Restore only). It is an ordinary entity, so it survives restarts — unlike the
in-memory `scene.create` snapshot an earlier draft used.

A third trigger, **Home Assistant starting**, makes each schedule work out from the clock
what should be true now and catch up:

- a window whose end passed while HA was down is finished (restored / turned off) on boot;
- a start HA missed is applied if its window is still running — for a schedule with no end,
  if it came after the last start it applied;
- a hand-made change in the middle of a running window is **not** undone by a restart.

**Saving from the panel runs the same catch-up once** (`automation.trigger`, only if the
schedule is switched on). Consequences worth knowing:

- a schedule with an end, created or edited **inside its window, takes effect immediately**;
- editing a running window's settings re-applies them but keeps the original "previous";
- moving a running window's end into the past (or removing today) finishes it now;
- a schedule with no end never replays a start time that has already passed today.

The 27-scenario simulator used to verify this (restarts across start/end, overnight windows,
DST, each "previous" state) steps through the generated automation and renders every template
with live HA's engine — read-only. It lived in the session scratchpad.

**Editing.** The schedule is stored verbatim in the automation's `variables.panel_schedule`
and the triggers/actions are generated from it — the panel never parses actions back.
Saving from the panel rewrites the automation. If you hand-edit one in HA and want to keep
the edit, delete `panel_schedule`: the panel then lists it read-only (on/off and delete only).

**The list** scrolls on its own, sized to four and a half rows so the cut-off row (plus a fade
while there is more below) signals it; the header and buttons stay put. A row whose window is
running says so ("Running now · back to previous at 11:00 PM"), read from the helper.

Verified against live HA 2026.7.3 with `validate_config` and `render_template` (read-only), and
touch-scrolling in headless Chrome at 1280×800. Not yet run end-to-end on the live system.

---|---|
| Start | on the chosen days: set mode (+ setpoint for COOL/HEAT/DRY, in one `set_temperature` call like the scene buttons), then fan speed unless KEEP |
| Then: No end | nothing more |
| Then: Restore | at the end time, put back what was there at the start (see below) |
| Then: Turn off | at the end time, `set_hvac_mode: off` |

A window may cross midnight (Fri 22:00 → 02:00): the end step checks the weekday the window
*started* on, and never fires for a window that did not start.

**Restore** snapshots the unit with `scene.create` at the start, re-applies it at the end,
then deletes it. What is kept depends on how the unit was set, so a restore never sends a
setpoint or fan speed to an idle unit:

- was **off** → restore sends only "off"
- was **AUTO/FAN** → mode and fan speed, no setpoint (the same rule the card follows)
- otherwise → a full snapshot

Snapshots are in memory. **If HA restarts inside a window, there is nothing to restore** and
the end step does nothing rather than guess. "Turn off" does not depend on a snapshot.

**Editing.** The schedule is stored verbatim in the automation's `variables.panel_schedule`
and the triggers/actions are generated from it — the panel never parses actions back.
Saving from the panel rewrites the automation. If you hand-edit one in HA and want to keep
the edit, delete `panel_schedule`: the panel then lists it read-only (on/off and delete only).

Verified against live HA 2026.7.3 with `validate_config` and `render_template` (read-only);
not yet run end-to-end on the live system.

---

## 5. Scaling to the TSS-1070

Both panels are 16:10. Every dimension in the stylesheet is a multiple of

```css
--u: calc(100vw / 1280);   /* 1px at 1280 wide */
```

so the 1070's 1920×1200 gets a pixel-exact 1.5× scale with no breakpoints and no
second layout. The hallway config adds sections rather than resizing anything.

---

## 6. Adding things

**A new room:** copy `rooms/office.yaml`, change the entity ids and `path:`, run
`deploy_panel.py <room>`. No JavaScript changes.

**A new section type:** add a class to `panel-sections.js` implementing
`watches()` / `build()` / `update(states)`, register it in the `SECTIONS` map at the
bottom of that file, then reference it by `kind:`. The contract:

```js
class MySection extends Section {
  watches() { return [this.config.entity]; }   // diffed by object identity
  build()   { /* create DOM once, cache refs on this._r, return the root */ }
  update(st){ /* mutate this._r; never recreate elements */ }
  themeChanged(isNight) { /* optional; only if colours are computed in JS */ }
}
```

Available on `this`: `call(domain, service, data)`, `callApi(method, path, data)` (REST;
rejects with a readable message), `states`, `openSheet(title, icon, bodyNode, onClose)`,
`closeSheet()`, `panel.moreInfo(entityId)`, `panel.rewatch()` (if `watches()` changes at
runtime).

Use `setText` / `setStyle` from `panel-base.js` rather than assigning directly — they
skip the write when the value is unchanged, which is most of the time.

**Every tap must repaint at once.** Don't wait for HA to echo state back: the Mitsubishi
heads take a second or more through ESPHome, and a control that doesn't move for that
long reads as "the tap didn't register". Use `Pending` (panel-base): `set(v)` on tap,
`get(actual)` when painting. It returns the requested value until HA reports it or the hold
lapses, then calls `onExpire` so a command that never landed snaps back to the truth.

For sheets, don't bake "selected" into styles at open — that was the v7.0 HVAC sheet bug
(tap LOW, AUTO stayed lit until the sheet was reopened). Build with `choiceGroup` /
`toggleButton`, keep the refs, pass `openSheet(title, icon, body, onClose)` an `onClose` that
drops them, and repaint from `update()` while they exist. The climate and air sections do
exactly this.

If a section starts anything that outlives a render — a timer, a listener bound outside
its own DOM — override `destroy()` to release it. The card calls it on disconnect and on
config replacement. `media` is the only section that currently needs this.

### Timers

The rule is that nothing runs unless it is both visible and changing:

| Timer | Rate | Runs when |
|---|---|---|
| header clock | 1/min, minute-aligned | always |
| screensaver clock + drift | 1/min, minute-aligned | only while the saver is visible |
| media position | 1/s | only while a player is `playing` **and** the saver is hidden |
| `Pending` holds | one-shot, 2.5–6 s after a tap | only after a tap, until HA confirms |

The media ticker writes two text nodes and one input value per tick, and only when they
differ. That is what stops the timeline reading as frozen: `media_position` is a snapshot
taken at `media_position_updated_at`, and HA only re-sends it when something else about the
player changes, so rendering it raw parks the counter between pushes. Where an integration
omits that timestamp entirely, the section anchors to when it first saw the position and
extrapolates from its own clock.

---

## 7. The screensaver

This is the part that caused the most grief in v6, so it is designed against those
specific failures rather than guarded after the fact.

| v6 symptom | Actual cause | Why V7 cannot reproduce it |
|---|---|---|
| Touch froze while up | MutationObserver kept firing behind the overlay → `pinViewport` deep walks → main thread starved, touches queued behind long tasks | No observer and no `pinViewport` exist. Section updates are suspended wholesale while the saver is visible. |
| Slow, janky wake | Dismiss ran a 500 ms settle then `pinViewport()` — two shadow-DOM walks plus `stretchDeep` over the HVAC subtree, landing exactly on the user's touch | Dismiss is one attribute write plus one rAF resync. Measured at 2.7 ms. |
| Taps not reaching it | `backdrop-filter: blur()` created a compositing layer that blocked bubbling to `document` | Overlay lives in our shadow root with listeners bound directly to it, and is opaque — never `backdrop-filter`. |
| Dismissed itself | Chromium WebView emits synthetic `click` on text changes; the ticking clock triggered dismissal | The overlay never listens for `click` — only `pointerdown`, `touchend` and `mouseup`. |
| Work continued behind it | Media bar kept re-rendering until an `_ssIsVisible` guard was bolted on | `_flush()` returns early while visible; only the saver's own readouts refresh. |
| Physical touches ignored | Crestron's wrapper dispatches with `event.isTrusted === false` | Nothing ever filters on `isTrusted`. |

**An open sheet no longer holds the saver off.** It used to suspend it indefinitely, so a
sheet left open meant a panel that never slept. Touches inside a sheet still reset the
countdown; a sheet left untouched for the full idle time is closed and the saver shows —
the kiosk "return to home after inactivity" behaviour.

Also: the clock interval is aligned to the minute boundary so it fires 60 times an hour
rather than 120, and the minimum-display guard is 300 ms rather than v6's 1500 ms — that
guard only existed to filter synthetic events V7 no longer listens for, so wake is
correspondingly snappier.

### Screensaver content

- **Weather condition** is rendered through `weatherLabel()`. HA's condition slugs are
  inconsistently delimited — `clear-night` is hyphenated but `partlycloudy` is not — so
  splitting on the hyphen produced the smushed "PARTLYCLOUDY". They are mapped explicitly.
- **Clock and meridiem are separate elements.** "10:52 AM" all at 140u overflows the
  half-width column and clips at the screen edge. AM/PM is demoted to 42u.
- **`name`** (optional) prints the room dimly under the date, so you can tell which panel
  you're looking at once there are four of them.
- **Anti-burn-in drift.** The whole layer creeps along a slow two-period path. It costs one
  `transform` write per minute, piggybacking on the clock tick that already runs — no extra
  timer, composited, no layout or repaint. A wall panel holds the same static frame for
  hours; LCDs do develop image persistence.

**wallpanel is deliberately not used.** It is a document-level overlay owned by another
module, which is exactly the multi-owner arrangement that produced these bugs. One owner,
one event path, one thing to debug.

### Regression suite

`saver-test.js` (in the session scratchpad) drives the live dashboard through 19 cases,
one per row of the table above plus timer-cleanup and sheet-interaction checks. All 19
pass against `/office-v7`. Re-run it after any change to the screensaver.

---

## 8. Constraints that still apply

The Crestron TSS-770 runs Chromium 87 in an Android 8.1 WebView.

- **Avoid `?.` and `??`** — they postdate the floor. `const`/`let`, arrow functions,
  template literals, classes and ES modules are all fine and used throughout. (v6's
  blanket "ES5 only" rule was folklore; see `AUDIT.md` §A4.)
- **No class private fields (`#x`)** — Chromium 84+ for private methods.
- **Press feedback must be explicit.** Android WebView does not honour `:active`
  reliably, so `tappable()` sets transform/opacity directly.
- **Never filter on `event.isTrusted`.**
- **Never rely on `backdrop-filter` on anything that must receive touches.**
- **Chrome screenshots are not the panel.** Different rasterizer, font engine and
  WebView wrapper. Verify layout, spacing and colour on the hardware.
