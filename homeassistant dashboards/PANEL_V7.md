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
- type: custom:room-panel-card
  theme: auto              # auto (follows sun.sun) | dark | light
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
| `header` | room name + live clock | `name`, `clock` |
| `weather` | pill + forecast sheet | `entity`, `outside` |
| `air` | purifier pill + control sheet | `fan`, `pm25`, `pm1`, `pm10`, `particles`, `filter`, `led`, `lock` |
| `scenes` | scene row with active-state highlight | `items[].name/icon/actions/match` |
| `lights` | light list with brightness | `scroll`, `items[].entity/name/icon/accent/color` |
| `climate` | hero temp, ± setpoint, range, chips → sheet | `entity`, `vane`, `night_mode`, `min`, `max`, `step`, `power`*, `isee`* |
| `media` | transport bar | `entities`, `hide_when_idle`, `enrich: plex` |

<sub>* sheet-only — see "Climate layout" below.</sub>
| `vacuum` | vacuum status + actions | `entity`, `status`, `battery`, `room` |
| `climate-all` | whole-home HVAC presets | `rooms[]`, `presets[]` |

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

Available on `this`: `call(domain, service, data)`, `states`, `openSheet(title, icon,
bodyNode)`, `closeSheet()`, `panel.moreInfo(entityId)`.

Use `setText` / `setStyle` from `panel-base.js` rather than assigning directly — they
skip the write when the value is unchanged, which is most of the time.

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
