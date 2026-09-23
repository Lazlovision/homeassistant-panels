/**
 * panel-base.js — shared primitives for room-panel-card
 * ============================================================================
 * Helpers, theme tokens, the stylesheet, and the Section base class.
 *
 * This module exists to break an import cycle: panel-core needs the section
 * registry, and every section needs `Section` plus the helpers. If those lived
 * in panel-core the two would import each other, and `class X extends Section`
 * would evaluate while Section was still in its temporal dead zone. Everything
 * shared lives here, both siblings import it, and the graph stays acyclic.
 *
 * Load order: panel-core -> panel-base -> panel-sections -> panel-core.
 *
 * Browser floor: Chromium 87 (Crestron TSS-770, Android 8.1 WebView).
 * Avoided deliberately: optional chaining (?.), nullish coalescing (??),
 * class private fields (#x) — all postdate the floor.
 * ============================================================================
 */

export const VERSION = '7.1.0';

/* ==========================================================================
 * 1. DOM helpers
 * ========================================================================== */

/**
 * Terse element factory. `style` takes an object, `class` a string, `text` and
 * `html` set content; anything else becomes an attribute.
 */
export function h(tag, props, children) {
  const el = document.createElement(tag);
  if (props) {
    for (const key in props) {
      const val = props[key];
      if (val === null || val === undefined) continue;
      if (key === 'style' && typeof val === 'object') {
        for (const s in val) el.style.setProperty(s, val[s]);
      } else if (key === 'class') {
        el.className = val;
      } else if (key === 'text') {
        el.textContent = val;
      } else if (key === 'html') {
        el.innerHTML = val;
      } else {
        el.setAttribute(key, val);
      }
    }
  }
  if (children) {
    const list = Array.isArray(children) ? children : [children];
    for (let i = 0; i < list.length; i++) {
      if (list[i]) el.appendChild(list[i]);
    }
  }
  return el;
}

/** An <ha-icon>. HA defines this element globally, so it works inside our shadow root. */
export function icon(name, size, color) {
  const el = document.createElement('ha-icon');
  el.setAttribute('icon', name);
  el.style.setProperty('--mdc-icon-size', size);
  el.style.width = size;
  el.style.height = size;
  el.style.flexShrink = '0';
  el.style.pointerEvents = 'none';
  if (color) el.style.color = color;
  return el;
}

/** Assign textContent only when it differs — avoids needless invalidation. */
export function setText(el, value) {
  if (el && el.textContent !== value) el.textContent = value;
}

/** Assign a style property only when it differs. */
export function setStyle(el, prop, value) {
  if (!el) return;
  if (el.style.getPropertyValue(prop) !== value) el.style.setProperty(prop, value);
}

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** A length in design units: U(24) is 24px on the 1280-wide TSS-770. */
export const U = (n) => 'calc(' + n + ' * var(--u))';

/** "1:23:45" / "4:07" from seconds. */
export function fmtTime(sec) {
  if (!sec || isNaN(sec) || sec <= 0) return '0:00';
  const total = Math.floor(sec);
  const hrs = Math.floor(total / 3600);
  const min = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => (n < 10 ? '0' + n : '' + n);
  return hrs > 0 ? hrs + ':' + pad(min) + ':' + pad(s) : min + ':' + pad(s);
}

export function stateOf(states, id, fallback) {
  const e = states && id ? states[id] : null;
  return e ? e.state : fallback;
}

export function attrOf(states, id, attr, fallback) {
  const e = states && id ? states[id] : null;
  if (e && e.attributes && e.attributes[attr] !== undefined && e.attributes[attr] !== null) {
    return e.attributes[attr];
  }
  return fallback;
}

const WEATHER_ICONS = {
  'clear-night': 'mdi:weather-night',
  cloudy: 'mdi:weather-cloudy',
  exceptional: 'mdi:alert-circle-outline',
  fog: 'mdi:weather-fog',
  hail: 'mdi:weather-hail',
  lightning: 'mdi:weather-lightning',
  'lightning-rainy': 'mdi:weather-lightning-rainy',
  partlycloudy: 'mdi:weather-partly-cloudy',
  pouring: 'mdi:weather-pouring',
  rainy: 'mdi:weather-rainy',
  snowy: 'mdi:weather-snowy',
  'snowy-rainy': 'mdi:weather-snowy-rainy',
  sunny: 'mdi:weather-sunny',
  windy: 'mdi:weather-windy',
  'windy-variant': 'mdi:weather-windy-variant'
};
export const weatherIcon = (s) => WEATHER_ICONS[s] || 'mdi:weather-partly-cloudy';

/**
 * Human-readable weather condition.
 *
 * HA condition slugs are not consistently delimited: some are hyphenated
 * ("clear-night") but the compound ones are not ("partlycloudy", "snowyrainy").
 * Splitting on the hyphen alone renders "PARTLYCLOUDY" as one smushed word,
 * so map them explicitly rather than trying to guess word boundaries.
 */
const WEATHER_LABELS = {
  'clear-night': 'Clear',
  cloudy: 'Cloudy',
  exceptional: 'Severe',
  fog: 'Fog',
  hail: 'Hail',
  lightning: 'Thunderstorms',
  'lightning-rainy': 'Thunderstorms',
  partlycloudy: 'Partly Cloudy',
  pouring: 'Heavy Rain',
  rainy: 'Rain',
  snowy: 'Snow',
  'snowy-rainy': 'Sleet',
  sunny: 'Sunny',
  windy: 'Windy',
  'windy-variant': 'Windy'
};
export function weatherLabel(s) {
  if (!s) return '';
  if (WEATHER_LABELS[s]) return WEATHER_LABELS[s];
  // Unknown slug: split on separators and title-case what we can.
  return String(s)
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

/* ==========================================================================
 * 2. Optimistic state
 * ==========================================================================
 * A tap should repaint the control the instant it lands, not when HA gets
 * round to echoing the new state back. The Mitsubishi heads in particular take
 * a second or more to report through ESPHome, and a selection that does not
 * move for that long reads as "the tap didn't register".
 *
 * Pending holds what the user just asked for. get(actual) returns that value
 * until HA confirms it or the hold lapses, then the real one. On lapse it calls
 * onExpire so the owner can repaint — which is what makes a failed command snap
 * back to the truth instead of leaving a lie on screen. One short timer per tap,
 * nothing at rest.
 */
export class Pending {
  constructor(ms, onExpire) {
    this.ms = ms;
    this.onExpire = onExpire;
    this.value = undefined;
    this.until = 0;
    this._t = null;
  }

  set(value) {
    this.value = value;
    this.until = Date.now() + this.ms;
    if (this._t) clearTimeout(this._t);
    this._t = setTimeout(() => {
      this._t = null;
      this.until = 0;
      if (this.onExpire) this.onExpire();
    }, this.ms + 20);
  }

  /** True while a request is outstanding. */
  get active() {
    return this.until > 0 && Date.now() <= this.until;
  }

  /** The value to display, given what HA currently reports. */
  get(actual) {
    if (!this.until) return actual;
    if (String(actual) === String(this.value) || Date.now() > this.until) {
      this.clear();
      return actual;
    }
    return this.value;
  }

  clear() {
    this.until = 0;
    if (this._t) clearTimeout(this._t);
    this._t = null;
  }
}

/* ==========================================================================
 * 3. Touch
 * ========================================================================== */

/**
 * Bind a tap handler with press feedback.
 *
 * Android WebView does not honour :active reliably, so scale/opacity feedback
 * is applied explicitly (AGENTS.md §6.3).
 *
 * One activation path, not three. v6 bound onclick + ontouchend + ontouchstart
 * to the same element and needed seven global debounce flags to stop
 * double-fires; a per-element timestamp guard replaces all of it.
 *
 * Never filters on event.isTrusted — Crestron's native wrapper dispatches
 * physical touches with isTrusted === false (AGENTS.md §6.14).
 */
export function tappable(el, handler, opts) {
  const o = opts || {};
  const scale = o.scale === undefined ? 0.94 : o.scale;
  const guardMs = o.guard === undefined ? 350 : o.guard;
  let last = 0;
  let armed = false;
  let longTimer = null;
  let longFired = false;

  const cancelLong = () => {
    if (longTimer) clearTimeout(longTimer);
    longTimer = null;
  };

  const down = () => {
    armed = true;
    longFired = false;
    el.style.transform = 'scale(' + scale + ')';
    el.style.opacity = '0.6';
    if (o.onLongPress) {
      cancelLong();
      longTimer = setTimeout(() => {
        longFired = true;
        armed = false;
        el.style.transform = '';
        el.style.opacity = '';
        o.onLongPress();
      }, o.longPress || 1000);
    }
  };
  const clear = () => {
    armed = false;
    cancelLong();
    el.style.transform = '';
    el.style.opacity = '';
  };
  const fire = (ev) => {
    if (ev) ev.stopPropagation();
    cancelLong();
    // The long-press already ran; don't also fire the tap handler on release.
    if (longFired) { longFired = false; return; }
    if (!armed) return;
    clear();
    const now = Date.now();
    if (now - last < guardMs) return;
    last = now;
    handler(ev);
  };

  el.style.touchAction = 'manipulation';
  el.style.webkitTapHighlightColor = 'transparent';
  el.style.transition = 'transform 0.06s ease, opacity 0.06s ease';
  el.style.cursor = 'pointer';

  if (window.PointerEvent) {
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointerup', fire);
    el.addEventListener('pointercancel', clear);
    el.addEventListener('pointerleave', clear);
  } else {
    el.addEventListener('touchstart', down, { passive: true });
    el.addEventListener('touchend', fire);
    el.addEventListener('touchcancel', clear);
    el.addEventListener('mousedown', down);
    el.addEventListener('mouseup', fire);
    el.addEventListener('mouseleave', clear);
  }
  return el;
}

/* ---- selectable controls ------------------------------------------------ */

/**
 * A set of mutually exclusive buttons whose selection repaints in place.
 *
 * The sheets used to bake "selected" into each button's inline style when they
 * opened, and nothing ever repainted them — tap LOW in the climate sheet and
 * AUTO stayed lit until the sheet was closed and reopened. This keeps refs and
 * exposes set(), so the group repaints the moment it is tapped and again
 * whenever HA reports.
 *
 *   options    [{ id, name, icon?, color? }]
 *   o.cols     grid columns (default: one row)
 *   o.height   button height, in u
 *   o.font     font size, in u
 *   o.look     'fill'  solid option colour (default)
 *              'ink'   inverted text colour — for neutral choices like fan speed
 *              'tint'  a wash of the option colour
 *   o.onPick   (option) => void, called after the group has repainted itself
 */
export function choiceGroup(options, o) {
  const cfg = o || {};
  const items = [];
  const group = {
    el: null,
    value: undefined,
    set(v) {
      this.value = v;
      for (let i = 0; i < items.length; i++) {
        paintChoice(items[i], v !== undefined && v !== null && String(items[i].opt.id) === String(v), cfg.look);
      }
    },
    setDisabled(off) {
      setStyle(this.el, 'opacity', off ? '0.3' : '1');
      setStyle(this.el, 'pointer-events', off ? 'none' : 'auto');
    }
  };

  options.forEach((opt) => {
    const ic = opt.icon ? icon(opt.icon, U(cfg.iconSize || 22), opt.color || 'var(--text-2)') : null;
    const el = h('button', {
      class: 'btn',
      style: { height: U(cfg.height || 60), 'font-size': U(cfg.font || 17), gap: U(8), 'min-width': '0' }
    }, [ic, h('span', { text: opt.name })]);
    const item = { opt: opt, el: el, ic: ic };
    tappable(el, () => {
      group.set(opt.id);
      if (cfg.onPick) cfg.onPick(opt);
    }, { scale: 0.93, guard: cfg.guard });
    items.push(item);
  });

  group.el = h('div', {
    style: {
      display: 'grid',
      'grid-template-columns': 'repeat(' + (cfg.cols || options.length) + ', minmax(0, 1fr))',
      gap: U(cfg.gap || 12)
    }
  }, items.map((i) => i.el));
  group.set(cfg.value);
  return group;
}

/** Paint one choice button. Exported for multi-select rows built by hand. */
export function paintChoice(item, sel, look) {
  const c = item.opt.color || ACCENT.primary;
  let bg;
  let fg;
  let border;
  let icCol;
  let shadow = 'none';
  if (look === 'ink') {
    bg = sel ? 'var(--text)' : 'var(--card-2)';
    fg = sel ? 'var(--card)' : 'var(--text-2)';
    border = sel ? '1px solid var(--text)' : '1px solid var(--border)';
    icCol = fg;
  } else if (look === 'tint') {
    bg = sel ? c + '33' : 'var(--card-2)';
    fg = sel ? c : 'var(--text)';
    border = sel ? '1.5px solid ' + c : '1px solid var(--border)';
    icCol = sel ? c : 'var(--text-2)';
  } else {
    bg = sel ? c : 'var(--card-2)';
    fg = sel ? '#FFFFFF' : 'var(--text)';
    border = '1px solid ' + (sel ? c : 'var(--border)');
    icCol = sel ? '#FFFFFF' : item.opt.color || 'var(--text-2)';
    if (sel) shadow = '0 ' + U(4) + ' ' + U(14) + ' ' + c + '66';
  }
  setStyle(item.el, 'background', bg);
  setStyle(item.el, 'color', fg);
  setStyle(item.el, 'border', border);
  setStyle(item.el, 'box-shadow', shadow);
  if (item.ic) setStyle(item.ic, 'color', icCol);
}

/**
 * An on/off button that repaints in place. Flips itself on tap, then calls
 * onTap(newValue); set() lets the owner correct it from HA state.
 */
export function toggleButton(label, iconName, onTap, o) {
  const cfg = o || {};
  const ic = icon(iconName, U(22), 'var(--text-2)');
  const el = h('button', {
    class: 'btn',
    style: { height: U(cfg.height || 60), 'font-size': U(cfg.font || 17), gap: U(10) }
  }, [ic, h('span', { text: label })]);
  const t = {
    el: el,
    on: false,
    set(on) {
      this.on = !!on;
      const c = ACCENT.primary;
      setStyle(el, 'background', on ? c + '28' : 'var(--card-2)');
      setStyle(el, 'color', on ? c : 'var(--text-2)');
      setStyle(el, 'border', on ? '1px solid ' + c : '1px solid var(--border)');
      setStyle(ic, 'color', on ? c : 'var(--text-2)');
    }
  };
  tappable(el, () => {
    t.set(!t.on);
    onTap(t.on);
  }, { scale: 0.95 });
  t.set(!!cfg.value);
  return t;
}

/* ==========================================================================
 * 4. Theme
 * ========================================================================== */

export const THEMES = {
  dark: {
    '--bg': '#09090C',
    '--card': 'rgba(26, 26, 36, 0.95)',
    // Sheets sit over live content, so they must be opaque: at --card's 0.95
    // the hero temperature ghosted through the dark-mode sheet.
    '--sheet': '#1A1A24',
    '--card-2': 'rgba(255, 255, 255, 0.06)',
    '--card-3': 'rgba(255, 255, 255, 0.09)',
    '--border': 'rgba(255, 255, 255, 0.08)',
    '--border-2': 'rgba(255, 255, 255, 0.14)',
    '--text': '#FFFFFF',
    '--text-2': '#9E9EA8',
    '--text-3': '#6E6E78',
    '--track': 'rgba(255, 255, 255, 0.10)',
    '--shadow': 'none',
    '--shadow-lift': '0 8px 30px rgba(0,0,0,0.55)',
    '--scrim': 'rgba(0, 0, 0, 0.72)'
  },
  light: {
    '--bg': '#F2F2F7',
    '--card': '#FFFFFF',
    '--sheet': '#FFFFFF',
    '--card-2': 'rgba(0, 0, 0, 0.05)',
    '--card-3': 'rgba(0, 0, 0, 0.04)',
    '--border': 'rgba(0, 0, 0, 0.08)',
    '--border-2': 'rgba(0, 0, 0, 0.14)',
    '--text': '#1C1C1E',
    '--text-2': '#6E6E73',
    '--text-3': '#8E8E93',
    '--track': 'rgba(0, 0, 0, 0.08)',
    '--shadow': '0 4px 14px rgba(0,0,0,0.05)',
    '--shadow-lift': '0 12px 40px rgba(0,0,0,0.18)',
    '--scrim': 'rgba(0, 0, 0, 0.45)'
  }
};

/** Accent colours are theme-independent — they read on both backgrounds. */
export const ACCENT = {
  cool: '#00B0DF',
  heat: '#FF4D4D',
  auto: '#FF9F0A',
  dry: '#30D158',
  fan_only: '#A1A1A6',
  off: '#8A8A93',
  good: '#30D158',
  warn: '#FF9F0A',
  bad: '#FF4D4D',
  primary: '#00B0DF'
};

/*
 * Climate vocabulary, shared by the climate section and its scheduler. Lives
 * here rather than in panel-sections so panel-schedule can use it without the
 * two importing each other. Must stay below ACCENT: these are evaluated at
 * module load, and ACCENT is a const.
 */
export const HVAC_MODES = [
  { id: 'cool', name: 'COOL', icon: 'mdi:snowflake', color: ACCENT.cool },
  { id: 'heat', name: 'HEAT', icon: 'mdi:fire', color: ACCENT.heat },
  { id: 'auto', name: 'AUTO', icon: 'mdi:autorenew', color: ACCENT.auto },
  { id: 'dry', name: 'DRY', icon: 'mdi:water-percent', color: ACCENT.dry },
  { id: 'fan_only', name: 'FAN', icon: 'mdi:fan', color: ACCENT.fan_only },
  { id: 'off', name: 'OFF', icon: 'mdi:power', color: ACCENT.off }
];
export const FAN_SPEEDS = [
  { id: 'auto', name: 'AUTO' },
  { id: 'low', name: 'LOW' },
  { id: 'medium', name: 'MED' },
  { id: 'high', name: 'HIGH' }
];
/** Modes where a single target temperature is not meaningful. */
export const NO_SETPOINT = ['auto', 'fan_only', 'off'];

export function modeDef(id) {
  for (let i = 0; i < HVAC_MODES.length; i++) if (HVAC_MODES[i].id === id) return HVAC_MODES[i];
  return HVAC_MODES[HVAC_MODES.length - 1];
}

/* ==========================================================================
 * 5. Stylesheet — built once, adopted once
 * ========================================================================== */

export const CSS = `
:host {
  /* --u is 1px at a 1280px-wide viewport. Every dimension below is a multiple
     of it, so the TSS-1070 (1920x1200, same 16:10) scales exactly 1.5x with no
     reflow and no breakpoints. */
  --u: calc(100vw / 1280);

  --pad-x: calc(28 * var(--u));
  --pad-t: calc(20 * var(--u));
  --pad-b: calc(14 * var(--u));
  --gap: calc(14 * var(--u));
  --radius: calc(24 * var(--u));

  position: fixed;
  inset: 0;
  display: block;
  overflow: hidden;
  z-index: 1;
  background: var(--bg);
  color: var(--text);
  font-family: 'Hanken Grotesk', 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  -webkit-tap-highlight-color: transparent;
  -webkit-font-smoothing: antialiased;
  user-select: none;
  -webkit-user-select: none;
  touch-action: manipulation;
  transform: translateZ(0);
}

* { box-sizing: border-box; }

#shell {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  padding: var(--pad-t) var(--pad-x) var(--pad-b);
  gap: var(--gap);
  background: var(--bg);
  transition: background-color 0.5s ease;
}

#body { display: flex; flex: 1 1 auto; min-height: 0; gap: calc(20 * var(--u)); }

.region {
  display: flex;
  flex-direction: column;
  gap: var(--gap);
  min-height: 0;
  min-width: 0;
}
/* The header is the one region that lays out horizontally: room identity on
   the left, status pills pushed to the right. */
#region-header {
  flex: 0 0 auto;
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  gap: calc(10 * var(--u));
}
#region-header > .section:first-child { margin-right: auto; }
#region-left  { flex: 1 1 0; }
#region-right { flex: 1.3 1 0; }
#region-dock  { flex: 0 0 auto; }

/* Sections own their paint boxes so a change inside one cannot invalidate
   layout for its siblings. */
.section { contain: layout style; min-height: 0; }

.card {
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  box-shadow: var(--shadow);
  transition: background-color 0.5s ease, border-color 0.5s ease;
}

.label {
  font-size: calc(14 * var(--u));
  font-weight: 800;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--text-2);
}

.pill {
  display: flex;
  align-items: center;
  gap: calc(8 * var(--u));
  background: var(--card);
  border: 1.5px solid var(--border);
  box-shadow: var(--shadow);
  padding: calc(6 * var(--u)) calc(14 * var(--u));
  border-radius: calc(28 * var(--u));
  flex-shrink: 0;
}
.pill .sep {
  width: 1px;
  height: calc(16 * var(--u));
  background: var(--border-2);
}

.btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: calc(8 * var(--u));
  background: var(--card-2);
  border: 1px solid var(--border);
  border-radius: calc(18 * var(--u));
  color: var(--text);
  font-family: inherit;
  font-size: calc(19 * var(--u));
  font-weight: 800;
  outline: none;
  padding: 0;
}

/* Slider: a 44px track with a 44px thumb — sized for a fingertip at arm's
   length, not a mouse pointer. */
.slider {
  -webkit-appearance: none;
  appearance: none;
  width: 100%;
  height: calc(44 * var(--u));
  background: var(--track);
  border-radius: calc(22 * var(--u));
  outline: none;
  margin: 0;
  touch-action: manipulation;
}
.slider::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: calc(44 * var(--u));
  height: calc(44 * var(--u));
  border-radius: 50%;
  background: var(--thumb, #00B0DF);
  border: calc(2 * var(--u)) solid #FFFFFF;
  box-shadow: 0 calc(2 * var(--u)) calc(10 * var(--u)) rgba(0,0,0,0.3);
}
.slider.thin { height: calc(8 * var(--u)); border-radius: calc(4 * var(--u)); }
.slider.thin::-webkit-slider-thumb {
  width: calc(20 * var(--u));
  height: calc(20 * var(--u));
  border-width: 0;
  box-shadow: 0 1px calc(4 * var(--u)) rgba(0,0,0,0.35);
}

/* Temperature range: slim track, large grabbable thumb. The thumb is 38u so
   the climate section's room-temp marker is inset by 19u to match its centre
   travel — keep those two numbers in step. */
.slider.temp { height: calc(14 * var(--u)); border-radius: calc(7 * var(--u)); }
.slider.temp::-webkit-slider-thumb {
  width: calc(38 * var(--u));
  height: calc(38 * var(--u));
  border-width: calc(3 * var(--u));
}

/* Scrollable light list for rooms with many fixtures. Momentum scrolling,
   scrollbar hidden — the list is sized so a partial row peeks, which is what
   signals scrollability on a touch panel. */
.scroll {
  overflow-y: auto;
  overflow-x: hidden;
  -webkit-overflow-scrolling: touch;
  scrollbar-width: none;
  overscroll-behavior: contain;
}
.scroll::-webkit-scrollbar { display: none; }

/* ---- Sheet (modal) ---- */
#sheet {
  position: absolute;
  inset: 0;
  z-index: 500;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--scrim);
  opacity: 0;
  transition: opacity 0.22s ease;
}
#sheet[hidden] { display: none; }
#sheet.shown { opacity: 1; }
#sheet-panel {
  background: var(--sheet);
  border: 1px solid var(--border);
  border-radius: calc(28 * var(--u));
  box-shadow: var(--shadow-lift);
  width: calc(900 * var(--u));
  max-width: calc(100vw - 80 * var(--u));
  max-height: calc(100vh - 60 * var(--u));
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  overscroll-behavior: contain;
  padding: calc(24 * var(--u)) calc(30 * var(--u));
  display: flex;
  flex-direction: column;
  gap: calc(16 * var(--u));
  transform: scale(0.96);
  transition: transform 0.22s ease;
}
#sheet.shown #sheet-panel { transform: scale(1); }

/* ---- Screensaver ----
   Lives inside this shadow root, not on document.body. That is what makes it
   safe: no other module owns it, there is nothing to traverse to show or hide
   it, and dismissal is a single attribute write. */
#saver {
  position: absolute;
  inset: 0;
  z-index: 900;
  display: flex;
  align-items: center;
  justify-content: center;
  /* Opaque, never backdrop-filter: a blur layer creates a GPU compositing
     surface that swallows touch events on this WebView (AGENTS.md §6.3). */
  background: #050508;
  opacity: 0;
  transition: opacity 0.5s ease;
  cursor: pointer;
}
#saver[hidden] { display: none; }
#saver.shown { opacity: 1; }
/* Children never take pointer events, so a tap anywhere lands on #saver. */
#saver > * { pointer-events: none; }

/* Drift layer: transform-only, long ease so the movement is imperceptible.
   Also the centring container — a single centred stack reads far better at
   distance than the old left/right split, which wasted the top and bottom
   thirds and capped how large the readouts could be. */
#saver-inner {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: calc(6 * var(--u));
  transition: transform 12s ease-in-out;
  will-change: transform;
}

#saver-time {
  display: flex;
  align-items: baseline;
  gap: calc(18 * var(--u));
  color: rgba(255,255,255,0.52);
  white-space: nowrap;
}
#saver-clock {
  font-size: calc(240 * var(--u));
  font-weight: 800;
  letter-spacing: -0.04em;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}
#saver-ampm {
  font-size: calc(60 * var(--u));
  font-weight: 800;
  letter-spacing: 0.06em;
  line-height: 1;
  opacity: 0.6;
}
#saver-date {
  font-size: calc(30 * var(--u));
  font-weight: 800;
  letter-spacing: 0.22em;
  color: rgba(255,255,255,0.28);
  margin-top: calc(4 * var(--u));
}

#saver-stats {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: calc(44 * var(--u));
  margin-top: calc(52 * var(--u));
}
.saver-div {
  width: 1px;
  align-self: stretch;
  background: rgba(255,255,255,0.10);
}
.saver-cell {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: calc(10 * var(--u));
  min-width: calc(210 * var(--u));
}
.saver-val {
  font-size: calc(76 * var(--u));
  font-weight: 800;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}
.saver-lblrow {
  display: flex;
  align-items: center;
  gap: calc(8 * var(--u));
}
.saver-lbl {
  font-size: calc(20 * var(--u));
  font-weight: 800;
  letter-spacing: 0.14em;
  white-space: nowrap;
}

#saver-room {
  font-size: calc(20 * var(--u));
  font-weight: 800;
  letter-spacing: 0.34em;
  text-transform: uppercase;
  color: rgba(255,255,255,0.13);
  margin-top: calc(46 * var(--u));
}
`;

/* ==========================================================================
 * 6. Global CSS — written once, never re-derived
 * ==========================================================================
 * v6 pinned the layout with a recursive shadow-DOM walk re-run on a timer plus
 * a MutationObserver on document.body. Neither is needed: HA's chrome is hidden
 * by static selectors, and the card position:fixed's itself over the viewport.
 */
export function injectGlobalCSS() {
  if (document.getElementById('room_panel_global_css')) return;
  const style = document.createElement('style');
  style.id = 'room_panel_global_css';
  style.textContent = [
    'html, body, home-assistant, ha-panel-lovelace, ha-lovelace, hui-root, hui-panel-view, hui-view {',
    '  margin: 0 !important; padding: 0 !important;',
    '  width: 100vw !important; height: 100vh !important;',
    '  max-height: 100vh !important; overflow: hidden !important;',
    '  box-sizing: border-box !important;',
    '}',
    'app-header, ha-menu-button, ha-icon-button[action-item], .header-right, hui-header-footer {',
    '  display: none !important; height: 0 !important;',
    '}',
    'hui-panel-view, hui-view { padding: 0 !important; }',
    'room-panel-card { display: block; }'
  ].join('\n');
  document.head.appendChild(style);
}

/** Guarded — older WebViews lack the CSSStyleSheet constructor. */
export function tryConstructSheet(css) {
  try {
    const s = new CSSStyleSheet();
    s.replaceSync(css);
    return s;
  } catch (e) {
    return null;
  }
}

/* ==========================================================================
 * 7. Section base class
 * ========================================================================== */

export class Section {
  constructor(panel, config) {
    this.panel = panel;
    this.config = config || {};
    this.el = null;
  }

  /** Entity ids this section re-renders for. The panel diffs these by identity. */
  watches() {
    return [];
  }

  /** Create DOM once. Return the root element. */
  build() {
    return h('div');
  }

  /** Mutate existing DOM. Called only when a watched entity actually changed. */
  update(_states) {}

  /** Called when the day/night palette flips. Most sections need nothing. */
  themeChanged(_isNight) {}

  /**
   * Release anything that outlives a render — timers, listeners bound outside
   * this section's own DOM. Called when the card is disconnected or its config
   * is replaced. Most sections need nothing; only override if you started
   * something that would otherwise keep running.
   */
  destroy() {}

  // -- conveniences ---------------------------------------------------------
  call(domain, service, data) {
    return this.panel.callService(domain, service, data);
  }
  /** REST call to HA's /api/. Rejects with a readable message; see panel.callApi. */
  callApi(method, path, data) {
    return this.panel.callApi(method, path, data);
  }
  get states() {
    return this.panel.states;
  }
  /** `onClose` runs when this sheet is closed or replaced by another one. */
  openSheet(title, iconName, body, onClose) {
    return this.panel.openSheet(title, iconName, body, onClose);
  }
  closeSheet() {
    this.panel.closeSheet();
  }
}
