/**
 * room-panel-card — V7 Crestron room panel
 * ============================================================================
 * A single custom element that owns the entire panel viewport. It builds its
 * DOM exactly once and thereafter mutates text nodes and CSS custom properties
 * in place. There is no innerHTML churn, no MutationObserver, no recursive
 * shadow-DOM traversal, and no per-render <style> injection.
 *
 * Why that matters here (see AUDIT.md §A3): the v6 dashboard re-executed
 * ~1,120 lines of template JS on every sensor tick, and each execution
 * scheduled ~14 whole-document deep shadow-DOM walks. That starved the main
 * thread, which is what made the panel freeze on touch and wake slowly.
 *
 * Module layout:
 *   panel-base.js      helpers, theme, stylesheet, Section base class
 *   panel-sections.js  the section catalogue (the extension point)
 *   panel-core.js      this file — the custom element and the screensaver
 * ============================================================================
 */

import {
  VERSION, h, icon, tappable, setText, setStyle, stateOf, attrOf,
  weatherIcon, weatherLabel,
  THEMES, ACCENT, CSS, injectGlobalCSS, tryConstructSheet
} from './panel-base.js';
import { SECTIONS } from './panel-sections.js';

/* ==========================================================================
 * The card
 * ========================================================================== */

class RoomPanelCard extends HTMLElement {
  constructor() {
    super();
    this._sections = [];
    this._watched = [];
    this._prev = {};
    this._raf = 0;
    this._built = false;
    this._isNight = null;
    this._hass = null;
    this._saver = null;
  }

  /* ---- HA card contract ---- */

  setConfig(config) {
    if (!config) throw new Error('room-panel-card: missing config');
    if (!config.sections) throw new Error('room-panel-card: config.sections is required');
    // The config HA gives us is this panel's own room — "home". Other rooms
    // are shown by swapping in their config (switchRoom), never by navigating.
    this._homeConfig = config;
    this._roomCache = {};
    this._applyConfig(config);
  }

  /**
   * Show a room's config. The first call just records it; later ones (the
   * card editor, or switching rooms) rebuild the DOM from scratch — a room
   * switch is a whole new set of sections, so there is nothing to diff.
   */
  _applyConfig(config) {
    this._config = config;
    if (!this._built) return;
    this._built = false;
    this._destroySections();
    this._sections = [];
    this._prev = {};
    if (this._saver) this._saver.destroy();
    this._saver = null;
    // A sheet from the old room is going away with the DOM: drop its close
    // callback and any fade still pending, which would otherwise hide the
    // next sheet opened in the new room.
    if (this._sheetCloseT) clearTimeout(this._sheetCloseT);
    this._sheetCloseT = null;
    this._sheetOnClose = null;
    if (this.shadowRoot) this.shadowRoot.innerHTML = '';
    this._build();
  }

  /* ---- rooms ---- */

  /** The room list the deploy script injected: [{id, name, icon, path, climate?, caption?}]. */
  get rooms() {
    return (this._homeConfig && this._homeConfig.rooms) || [];
  }

  get homeRoom() {
    return this._homeConfig ? this._homeConfig.room : null;
  }

  get currentRoom() {
    return this._config ? this._config.room : null;
  }

  /** True while this panel is showing a room other than its own. */
  get isAway() {
    return !!this._homeConfig && this._config !== this._homeConfig;
  }

  /**
   * Swap to another room's controls, in place. Its config is read from that
   * room's own dashboard, so it is always what that room's panel shows. The
   * panel-level settings — screensaver, theme, the room list — stay this
   * panel's own: the saver belongs to the device, not to the room on screen.
   */
  switchRoom(id) {
    if (id === this.homeRoom) {
      this._applyConfig(this._homeConfig);
      return Promise.resolve();
    }
    const room = this.rooms.filter((r) => r.id === id)[0];
    if (!room) return Promise.reject(new Error('Unknown room "' + id + '"'));
    return this.callWS({ type: 'lovelace/config', url_path: room.path })
      .then((lovelace) => {
        const card = findRoomCard(lovelace);
        if (!card) throw new Error(room.name + "'s dashboard has no room panel on it.");
        const home = this._homeConfig;
        const cfg = Object.assign({}, card, {
          room: room.id,
          rooms: home.rooms,
          theme: home.theme,
          screensaver: home.screensaver
        });
        this._roomCache[room.id] = cfg;
        return cfg;
      }, (err) => {
        // Offline for a moment? The last copy we had is better than nothing.
        if (this._roomCache[room.id]) return this._roomCache[room.id];
        throw err;
      })
      .then((cfg) => this._applyConfig(cfg));
  }

  /**
   * The idle countdown ran out. A panel left on another room goes back to its
   * own first (unless `return_home: false`), so the saver — and whoever walks
   * up to the panel next — sees this room.
   */
  idle(saver) {
    if (saver !== this._saver) return;
    if (this.isAway && this._homeConfig.return_home !== false) this._applyConfig(this._homeConfig);
    if (this._saver) this._saver.show();
  }

  /**
   * Put the panel to sleep on demand, from the room picker. Unlike the idle
   * timer this always returns to this panel's own room first; that is the
   * point of the button, even where `return_home: false` keeps automatic
   * idle on the current room.
   */
  sleep() {
    if (!this._saver) return;
    if (this.isAway) this._applyConfig(this._homeConfig);
    if (this._saver) this._saver.show();
  }

  getCardSize() {
    return 12;
  }

  /**
   * HA replaces the whole hass object on every state change anywhere in the
   * house, so this setter is hot. The identity diff below is the entire cost
   * of an unrelated change: a handful of !== comparisons, no rAF scheduled, no
   * work queued.
   */
  set hass(hass) {
    this._hass = hass;
    if (!hass) return;
    if (!this._built) this._build();

    const states = hass.states;
    let dirty = false;

    for (let i = 0; i < this._watched.length; i++) {
      const id = this._watched[i];
      if (this._prev[id] !== states[id]) {
        dirty = true;
        break;
      }
    }
    if (!dirty && this._computeNight(states) !== this._isNight) dirty = true;
    if (!dirty || this._raf) return;

    this._raf = requestAnimationFrame(() => {
      this._raf = 0;
      this._flush();
    });
  }

  get hass() {
    return this._hass;
  }

  get states() {
    return this._hass ? this._hass.states : {};
  }

  connectedCallback() {
    if (this._config && !this._built) this._build();
    // Re-attached after a disconnect (HA does this on some navigations): the
    // DOM is intact, so resync it and re-arm the idle countdown.
    else if (this._built) {
      if (this._hass && !this._raf) {
        this._raf = requestAnimationFrame(() => {
          this._raf = 0;
          this._flush(true);
        });
      }
      if (this._saver) this._saver.poke();
    }
  }

  disconnectedCallback() {
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = 0;
    // pause, not destroy: this element may be re-attached, and a destroyed
    // saver would never come back.
    if (this._saver) this._saver.pause();
    this._destroySections();
  }

  _destroySections() {
    for (let i = 0; i < this._sections.length; i++) {
      try {
        this._sections[i].destroy();
      } catch (err) {
        console.error('room-panel-card: section destroy failed', err);
      }
    }
  }

  /* ---- build ---- */

  _build() {
    if (this._built || !this._config) return;
    this._built = true;

    injectGlobalCSS();

    const root = this.shadowRoot || this.attachShadow({ mode: 'open' });
    const sheet = tryConstructSheet(CSS);
    if (sheet && 'adoptedStyleSheets' in root) {
      root.adoptedStyleSheets = [sheet];
    } else {
      root.appendChild(h('style', { text: CSS }));
    }

    const regions = {
      header: h('div', { id: 'region-header', class: 'region' }),
      left: h('div', { id: 'region-left', class: 'region' }),
      right: h('div', { id: 'region-right', class: 'region' }),
      dock: h('div', { id: 'region-dock', class: 'region' })
    };
    const body = h('div', { id: 'body' }, [regions.left, regions.right]);
    const shell = h('div', { id: 'shell' }, [regions.header, body, regions.dock]);
    root.appendChild(shell);
    this._shell = shell;

    // Instantiate sections region by region.
    const cfgSections = this._config.sections;
    for (const name in regions) {
      const spec = cfgSections[name];
      if (!spec) continue;
      const list = Array.isArray(spec) ? spec : [spec];
      for (let i = 0; i < list.length; i++) {
        const sec = this._makeSection(list[i]);
        if (!sec) continue;
        let el;
        try {
          el = sec.build();
        } catch (err) {
          console.error('room-panel-card: section build failed', list[i].kind, err);
          continue;
        }
        el.classList.add('section');
        if (list[i].grow) el.style.flex = list[i].grow + ' 1 0';
        sec.el = el;
        regions[name].appendChild(el);
        this._sections.push(sec);
      }
    }

    this.rewatch();

    // Sheet and screensaver live in the same shadow root as everything else.
    this._buildSheet(root);
    const saverCfg = this._config.screensaver;
    if (!saverCfg || saverCfg.idle !== 0) {
      this._saver = new Screensaver(this, saverCfg || {});
      root.appendChild(this._saver.build());
      this._saver.start();
    }

    this._applyTheme(this._computeNight(this.states), true);
    this._flush(true);
  }

  /**
   * Recompute the union of every watched entity, plus sun.sun when theming
   * automatically. Runs once at build; a section whose interests change at
   * runtime (the climate scheduler discovering its automations) calls it again.
   * Newly-watched ids have no snapshot, so they read as dirty on the next hass
   * push and their section updates once.
   */
  rewatch() {
    const seen = {};
    for (let i = 0; i < this._sections.length; i++) {
      const w = this._sections[i].watches() || [];
      for (let j = 0; j < w.length; j++) if (w[j]) seen[w[j]] = 1;
    }
    if (this._themeMode() === 'auto') seen['sun.sun'] = 1;
    this._watched = Object.keys(seen);
  }

  _makeSection(cfg) {
    if (!cfg || !cfg.kind) return null;
    const Cls = SECTIONS[cfg.kind];
    if (!Cls) {
      console.warn('room-panel-card: unknown section kind "' + cfg.kind + '"');
      return null;
    }
    return new Cls(this, cfg);
  }

  /* ---- update ---- */

  _flush(force) {
    const states = this.states;

    // While the screensaver is up the panel underneath does no work at all —
    // only the saver's own readouts refresh. This is what makes wake instant:
    // there is never a backlog of section updates to catch up on, and nothing
    // competes with the dismiss gesture for the main thread. On dismiss,
    // Screensaver.hide() calls _flush(true) once and every section resyncs in a
    // single frame.
    if (this._saver && this._saver.visible && !force) {
      this._saver.render();
      this._snapshot(states);
      return;
    }

    const night = this._computeNight(states);
    if (night !== this._isNight) this._applyTheme(night);

    for (let i = 0; i < this._sections.length; i++) {
      const sec = this._sections[i];
      if (!force && !this._sectionDirty(sec, states)) continue;
      try {
        sec.update(states);
      } catch (err) {
        console.error('room-panel-card: section update failed', sec.config.kind, err);
      }
    }

    this._snapshot(states);
  }

  /** Snapshot after updating, so the next diff compares against what we drew. */
  _snapshot(states) {
    for (let i = 0; i < this._watched.length; i++) {
      const id = this._watched[i];
      this._prev[id] = states[id];
    }
  }

  _sectionDirty(sec, states) {
    const w = sec.watches() || [];
    for (let i = 0; i < w.length; i++) {
      if (this._prev[w[i]] !== states[w[i]]) return true;
    }
    return false;
  }

  /* ---- theme ---- */

  _themeMode() {
    return this._config && this._config.theme ? this._config.theme : 'auto';
  }

  _computeNight(states) {
    const mode = this._themeMode();
    if (mode === 'dark') return true;
    if (mode === 'light') return false;
    const sun = states ? states['sun.sun'] : null;
    return sun ? sun.state === 'below_horizon' : false;
  }

  /** A palette flip is a batch of custom-property writes. Nothing re-renders. */
  _applyTheme(isNight, initial) {
    this._isNight = isNight;
    const tokens = THEMES[isNight ? 'dark' : 'light'];
    for (const key in tokens) this.style.setProperty(key, tokens[key]);
    if (initial) return;
    for (let i = 0; i < this._sections.length; i++) {
      try {
        this._sections[i].themeChanged(isNight);
      } catch (err) {
        console.error('room-panel-card: themeChanged failed', err);
      }
    }
  }

  get isNight() {
    return this._isNight;
  }

  /* ---- services ---- */

  callService(domain, service, data) {
    const hass = this._hass;
    if (!hass || !hass.callService) return Promise.resolve();
    if (this._saver) this._saver.poke();
    return hass.callService(domain, service, data).catch((err) => {
      console.error('room-panel-card: callService failed', domain, service, err);
    });
  }

  /**
   * REST call to HA's /api/ (the config endpoints have no websocket equivalent).
   * Unlike callService this does not swallow failures — the caller shows them —
   * but it does normalise them into an Error with a message a person can read.
   */
  callApi(method, path, data) {
    const hass = this._hass;
    if (!hass || !hass.callApi) return Promise.reject(new Error('Not connected to Home Assistant'));
    if (this._saver) this._saver.poke();
    return hass.callApi(method, path, data).catch((err) => {
      const status = err && (err.status_code || err.status);
      let msg = err && err.body && err.body.message ? err.body.message : null;
      if (!msg && err && typeof err.error === 'string') msg = err.error;
      if (!msg && err && err.message) msg = err.message;
      if (status === 401 || status === 403) {
        msg = "This panel's Home Assistant user needs administrator rights for this.";
      }
      console.error('room-panel-card: callApi failed', method, path, err);
      const e = new Error(msg || 'Request failed');
      e.status = status;
      throw e;
    });
  }

  /** Websocket command, with the same error handling as callApi. */
  callWS(msg) {
    const hass = this._hass;
    if (!hass || !hass.callWS) return Promise.reject(new Error('Not connected to Home Assistant'));
    if (this._saver) this._saver.poke();
    return hass.callWS(msg).catch((err) => {
      const code = err && err.code;
      let text = err && err.message ? err.message : 'Request failed';
      if (code === 'unauthorized') text = "This panel's Home Assistant user needs administrator rights for this.";
      console.error('room-panel-card: callWS failed', msg.type, err);
      const e = new Error(text);
      e.status = code === 'unauthorized' ? 401 : null;
      throw e;
    });
  }

  /** Fire HA's own more-info dialog for an entity. */
  moreInfo(entityId) {
    this.dispatchEvent(
      new CustomEvent('hass-more-info', {
        detail: { entityId: entityId },
        bubbles: true,
        composed: true
      })
    );
  }

  /* ---- sheet ---- */

  _buildSheet(root) {
    const panel = h('div', { id: 'sheet-panel' });
    const overlay = h('div', { id: 'sheet', hidden: '' }, [panel]);
    overlay.addEventListener('pointerdown', (ev) => {
      if (ev.target === overlay) this.closeSheet();
    });
    this._sheet = overlay;
    this._sheetPanel = panel;
    root.appendChild(overlay);
  }

  /**
   * Show a modal. `body` is a DOM node built by the caller; the sheet reuses
   * one container element rather than constructing an overlay per open.
   *
   * `onClose` runs when this sheet goes away — closed, or replaced by another
   * sheet. Sections that keep refs into a live sheet drop them there.
   */
  openSheet(title, iconName, body, onClose) {
    const panel = this._sheetPanel;
    // A close still fading out would otherwise hide this sheet 220ms from now
    // and empty it: tap ✕ then quickly open another sheet and it vanished.
    if (this._sheetCloseT) clearTimeout(this._sheetCloseT);
    this._sheetCloseT = null;
    this._runSheetOnClose();
    this._sheetOnClose = typeof onClose === 'function' ? onClose : null;
    while (panel.firstChild) panel.removeChild(panel.firstChild);
    panel.scrollTop = 0;

    const close = h('div', {
      style: {
        width: 'calc(48 * var(--u))',
        height: 'calc(48 * var(--u))',
        'border-radius': '50%',
        background: 'var(--card-2)',
        display: 'flex',
        'align-items': 'center',
        'justify-content': 'center',
        'font-size': 'calc(22 * var(--u))',
        'font-weight': '800',
        color: 'var(--text-2)'
      },
      text: '✕'
    });
    tappable(close, () => this.closeSheet());

    const head = h(
      'div',
      { style: { display: 'flex', 'align-items': 'center', 'justify-content': 'space-between' } },
      [
        h('div', { style: { display: 'flex', 'align-items': 'center', gap: 'calc(14 * var(--u))' } }, [
          iconName ? icon(iconName, 'calc(34 * var(--u))', ACCENT.primary) : null,
          h('div', { style: { 'font-size': 'calc(26 * var(--u))', 'font-weight': '800' }, text: title })
        ]),
        close
      ]
    );

    panel.appendChild(head);
    if (body) panel.appendChild(body);

    // Build marker. With four aggressively-caching panels, "is this one running
    // the current code?" needs to be answerable without a laptop: open any
    // sheet and read it. Long-press the room name to force a hard reload.
    panel.appendChild(
      h('div', {
        style: {
          'font-size': 'calc(12 * var(--u))',
          'font-weight': '700',
          'letter-spacing': '0.08em',
          color: 'var(--text-3)',
          'text-align': 'right',
          opacity: '0.5',
          'margin-top': 'calc(4 * var(--u))'
        },
        text: 'room-panel-card v' + VERSION + ' · build ' + buildTag()
      })
    );

    this._sheet.hidden = false;
    // Next frame, so the opacity transition has a starting value to animate from.
    requestAnimationFrame(() => this._sheet.classList.add('shown'));
    if (this._saver) this._saver.poke();
  }

  /** `instant` skips the fade — used when the screensaver takes over. */
  closeSheet(instant) {
    if (!this._sheet || this._sheet.hidden) return;
    this._runSheetOnClose();
    this._sheet.classList.remove('shown');
    const finish = () => {
      this._sheetCloseT = null;
      this._sheet.hidden = true;
      while (this._sheetPanel.firstChild) this._sheetPanel.removeChild(this._sheetPanel.firstChild);
    };
    if (this._sheetCloseT) clearTimeout(this._sheetCloseT);
    if (instant) finish();
    else this._sheetCloseT = setTimeout(finish, 220);
    if (this._saver) this._saver.poke();
  }

  _runSheetOnClose() {
    const fn = this._sheetOnClose;
    this._sheetOnClose = null;
    if (!fn) return;
    try {
      fn();
    } catch (err) {
      console.error('room-panel-card: sheet onClose failed', err);
    }
  }

  /** True while a sheet is showing (and not already on its way out). */
  get sheetOpen() {
    return !!this._sheet && !this._sheet.hidden && !this._sheetCloseT;
  }

  /** Re-read live state into an open sheet after a service call. */
  refreshSheet(rebuild) {
    if (this.sheetOpen && typeof rebuild === 'function') rebuild();
  }
}

/** The room-panel-card on a dashboard's config, or null. */
function findRoomCard(lovelace) {
  const views = (lovelace && lovelace.views) || [];
  for (let i = 0; i < views.length; i++) {
    const cards = views[i].cards || [];
    for (let j = 0; j < cards.length; j++) {
      if (cards[j] && cards[j].type === 'custom:room-panel-card') return cards[j];
    }
  }
  return null;
}

/**
 * The `?v=` cache-bust this module was actually fetched with — i.e. which build
 * this panel is really running, as opposed to which build is on the server.
 * Falls back to '?' on browsers without import.meta.url.
 */
function buildTag() {
  try {
    const m = String(import.meta.url).match(/[?&]v=(\d+)/);
    return m ? m[1] : 'dev';
  } catch (e) {
    return '?';
  }
}

/* ==========================================================================
 * Screensaver
 * ==========================================================================
 * Every failure mode from v6 is addressed structurally rather than by guard:
 *
 *  Freezes while up       No observers or DOM walks run behind it, and section
 *                         updates are suspended entirely while it is visible.
 *  Slow wake              Dismiss is one attribute write plus one rAF resync.
 *                         No settle delay, no viewport re-pinning.
 *  Taps not registering   Listeners bind directly to the overlay, which lives
 *                         in our shadow root and has no backdrop-filter.
 *  Self-dismissing        Never listens for 'click'. Chromium WebView emits
 *                         synthetic clicks when text nodes change, and the
 *                         ticking clock used to dismiss it.
 *  Ignored real touches   Never filters on event.isTrusted; Crestron's wrapper
 *                         reports physical touches as untrusted.
 */
class Screensaver {
  constructor(panel, cfg) {
    this.panel = panel;
    this.cfg = cfg;
    this.idleMs = (cfg.idle === undefined ? 180 : cfg.idle) * 1000;
    this.visible = false;
    this._idleTimer = null;
    this._tick = null;
    this._shownAt = 0;
    this._els = {};
  }

  build() {
    // Centred stack rather than a left/right split.
    //
    // The split wasted the top and bottom thirds of the canvas and forced the
    // readouts into a narrow column, which capped how large they could be. This
    // is a screen read from across a room, so everything here is sized for
    // ~3m legibility first: the clock is 240u (was 140u) and the readouts are
    // 76u (was 44u) with 20u labels (was 12u).
    const clockVal = h('span', { id: 'saver-clock' });
    const clockAm = h('span', { id: 'saver-ampm' });
    const time = h('div', { id: 'saver-time' }, [clockVal, clockAm]);
    const date = h('div', { id: 'saver-date' });

    const mk = (labelText, iconName, tone) => {
      const val = h('div', { class: 'saver-val', style: { color: tone.bright } });
      const lbl = h('div', { class: 'saver-lbl', text: labelText, style: { color: tone.dim } });
      const ic = iconName ? icon(iconName, 'calc(30 * var(--u))', tone.dim) : null;
      const labelRow = h('div', { class: 'saver-lblrow' }, [ic, lbl]);
      const cell = h('div', { class: 'saver-cell' }, [val, labelRow]);
      return { cell: cell, val: val, lbl: lbl, ic: ic };
    };

    const white = { bright: 'rgba(255,255,255,0.52)', dim: 'rgba(255,255,255,0.26)' };
    const cyan = { bright: 'rgba(100,211,255,0.42)', dim: 'rgba(100,211,255,0.24)' };

    const cur = mk('ROOM', 'mdi:thermometer', white);
    const tgt = mk('TARGET', 'mdi:target', cyan);
    const out = mk('OUTSIDE', 'mdi:weather-partly-cloudy', white);

    const stats = h('div', { id: 'saver-stats' }, [
      cur.cell,
      h('div', { class: 'saver-div' }),
      tgt.cell,
      h('div', { class: 'saver-div' }),
      out.cell
    ]);

    const stack = [time, date, stats];
    // Which panel am I looking at? Useful once there are four of them.
    if (this.cfg.name) {
      stack.push(h('div', { id: 'saver-room', text: this.cfg.name }));
    }

    // Wrapper exists purely so the anti-burn-in drift has a single node to
    // transform. Transform only — no layout, no paint of the text itself.
    const inner = h('div', { id: 'saver-inner' }, stack);

    this._els = {
      clock: clockVal, ampm: clockAm, date: date,
      cur: cur, tgt: tgt, out: out, inner: inner
    };

    const overlay = h('div', { id: 'saver', hidden: '' }, [inner]);

    // pointerdown for first-frame dismissal; touchend/mouseup as the fallback
    // path on WebViews without pointer events. Never 'click'.
    const dismiss = (ev) => {
      if (ev) ev.stopPropagation();
      this.hide();
    };
    overlay.addEventListener('pointerdown', dismiss);
    overlay.addEventListener('touchend', dismiss, { passive: true });
    overlay.addEventListener('mouseup', dismiss);

    this.overlay = overlay;
    return overlay;
  }

  start() {
    // Bound to the shadow root, which outlives this instance when the card
    // editor replaces the config — so keep the handler to unbind in destroy().
    const root = this.panel.shadowRoot;
    this._root = root;
    this._reset = () => this.poke();
    root.addEventListener('pointerdown', this._reset, { passive: true });
    root.addEventListener('touchstart', this._reset, { passive: true });
    this.poke();
  }

  /** Reset the idle countdown. */
  poke() {
    if (this.visible || this._dead) return;
    if (this._idleTimer) clearTimeout(this._idleTimer);
    if (this.idleMs <= 0) return;
    // Through the panel, which may first take the panel back to its own room.
    this._idleTimer = setTimeout(() => this.panel.idle(this), this.idleMs);
  }

  show() {
    if (this.visible || this._dead) return;
    this.visible = true;
    // An open sheet used to hold the saver off indefinitely, so a sheet left
    // open meant a panel that never slept — the same static frame for hours,
    // which is exactly what the saver's drift exists to prevent. Touches inside
    // the sheet still reset the countdown; only a genuinely abandoned sheet is
    // closed, the way a kiosk returns to home after inactivity. (visible is
    // already set, so closeSheet's poke() does not re-arm the countdown.)
    if (this.panel.sheetOpen) this.panel.closeSheet(true);
    this._shownAt = Date.now();
    // Unhide before painting the readouts: if a render ever throws, the
    // overlay is still up and dismissible instead of leaving `visible` true
    // behind a hidden overlay, which no later poke() can recover from.
    this.overlay.hidden = false;
    this.render();
    requestAnimationFrame(() => this.overlay.classList.add('shown'));

    // One interval, aligned to the next minute boundary: it fires 60 times an
    // hour instead of 120, and the displayed minute is never stale.
    this._tick = setTimeout(() => {
      this.render();
      this._tick = setInterval(() => this.render(), 60000);
    }, 60000 - (Date.now() % 60000) + 50);
  }

  hide() {
    if (!this.visible) return;
    // Short guard only — it exists to swallow the pointerdown still in flight
    // when the saver appears under a finger. v6 needed 1500ms because it was
    // also filtering synthetic clicks we no longer listen for.
    if (Date.now() - this._shownAt < 300) return;

    this.visible = false;
    this.overlay.classList.remove('shown');
    this._stopTick();
    setTimeout(() => {
      if (!this.visible) this.overlay.hidden = true;
    }, 500);

    // Resync every section from current state in a single frame. No layout
    // walk, no settle delay — this is the whole wake path.
    requestAnimationFrame(() => this.panel._flush(true));
    this.poke();
  }

  _stopTick() {
    if (this._tick) {
      // Timeout and interval ids share a namespace, so clearing both is safe.
      clearTimeout(this._tick);
      clearInterval(this._tick);
      this._tick = null;
    }
  }

  render() {
    const states = this.panel.states;
    const DAYS = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
    const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

    // The clock shows HA's wall time (time_date sensors), not this device's
    // clock: BC went to permanent Pacific time in 2026 while the touch panel's
    // zone still shifts seasonally, so the two drift apart at every US
    // transition. The sensor strings come pre-converted from HA, so this
    // WebView's (stale) tz database is never consulted.
    const timeEnt = states['sensor.time'];
    const dateEnt = states['sensor.date'];
    const tm = timeEnt && timeEnt.state && timeEnt.state.match(/^(\d{1,2}):(\d{2})$/);
    const dm = dateEnt && dateEnt.state && dateEnt.state.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    // One binding for the whole function: the readouts below the clock use it
    // too, and a per-branch const left them referencing an out-of-scope `e`.
    const e = this._els;
    if (tm && dm) {
      let hrs = parseInt(tm[1], 10);
      const ampm = hrs >= 12 ? 'PM' : 'AM';
      hrs = hrs % 12;
      if (hrs === 0) hrs = 12;
      const d = new Date(Date.UTC(+dm[1], +dm[2] - 1, +dm[3]));
      setText(e.clock, hrs + ':' + tm[2]);
      setText(e.ampm, ampm);
      setText(e.date, DAYS[d.getUTCDay()] + ', ' + MONTHS[d.getUTCMonth()] + ' ' + d.getUTCDate());
    } else {
      const now = new Date();
      let hrs = now.getHours();
      const mins = now.getMinutes();
      const ampm = hrs >= 12 ? 'PM' : 'AM';
      hrs = hrs % 12;
      if (hrs === 0) hrs = 12;
      setText(e.clock, hrs + ':' + (mins < 10 ? '0' : '') + mins);
      setText(e.ampm, ampm);
      setText(e.date, DAYS[now.getDay()] + ', ' + MONTHS[now.getMonth()] + ' ' + now.getDate());
    }

    const climate = this.cfg.climate;
    const cur = attrOf(states, climate, 'current_temperature', null);
    const tgt = attrOf(states, climate, 'temperature', null);
    setText(e.cur.val, cur === null ? '--°' : Number(cur).toFixed(1) + '°');
    setText(e.tgt.val, tgt === null ? '--°' : Number(tgt).toFixed(1) + '°');

    const wId = this.cfg.weather;
    const wState = stateOf(states, wId, null);
    const wTemp = attrOf(states, wId, 'temperature', null);
    setText(e.out.val, wTemp === null ? '--°' : Math.round(wTemp) + '°');
    // Condition sits in the label row beside its icon. It used to be
    // concatenated onto the temperature and upper-cased, rendering the
    // undelimited slugs as "19°C PARTLYCLOUDY".
    const cond = weatherLabel(wState);
    setText(e.out.lbl, cond ? 'OUTSIDE · ' + cond.toUpperCase() : 'OUTSIDE');
    if (wState && e.out.ic) e.out.ic.setAttribute('icon', weatherIcon(wState));

    this._drift();
  }

  /**
   * Anti-burn-in drift.
   *
   * A wall panel sits on the same static frame for hours, and LCDs do develop
   * image persistence. Nudging the whole layer along a slow path avoids that.
   *
   * Costs one style write per minute, piggybacking on the clock tick that
   * already runs — no extra timer. It animates `transform` only, so it is
   * composited: no layout, no repaint of the text.
   */
  _drift() {
    const el = this._els.inner;
    if (!el) return;
    // Two incommensurate periods so the path does not visibly repeat.
    const t = Date.now() / 60000;
    const x = Math.sin(t / 7) * 16;
    const y = Math.cos(t / 11) * 11;
    setStyle(el, 'transform', 'translate3d(' + x.toFixed(1) + 'px, ' + y.toFixed(1) + 'px, 0)');
  }

  /**
   * Stop every timer. Reversible: the next poke() re-arms the countdown. If the
   * saver was up it is dropped instantly — a visible saver with no clock tick
   * would sit on a stale time until someone touched it.
   */
  pause() {
    this._stopTick();
    if (this._idleTimer) clearTimeout(this._idleTimer);
    this._idleTimer = null;
    if (this.visible) {
      this.visible = false;
      this.overlay.classList.remove('shown');
      this.overlay.hidden = true;
    }
  }

  /** Permanent — only when the card's config is replaced and this instance is discarded. */
  destroy() {
    this._dead = true;
    this.pause();
    if (this._root && this._reset) {
      this._root.removeEventListener('pointerdown', this._reset);
      this._root.removeEventListener('touchstart', this._reset);
    }
  }
}

/* ==========================================================================
 * Registration
 * ========================================================================== */

if (!customElements.get('room-panel-card')) {
  customElements.define('room-panel-card', RoomPanelCard);
}

window.customCards = window.customCards || [];
window.customCards.push({
  type: 'room-panel-card',
  name: 'Room Panel Card',
  description: 'Full-viewport Crestron room panel (V7)'
});

console.info(
  '%c ROOM-PANEL-CARD %c ' + VERSION + ' ',
  'background:#00B0DF;color:#fff;font-weight:700;border-radius:3px 0 0 3px',
  'background:#333;color:#fff;border-radius:0 3px 3px 0'
);

export { RoomPanelCard, Screensaver, VERSION };
