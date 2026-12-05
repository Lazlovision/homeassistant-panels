/**
 * panel-schedule.js — HVAC schedules for room-panel-card
 * ============================================================================
 * "At 5:00 PM set the office to COOL 22°, fan LOW — and at 11:00 PM put it back
 * the way it was."
 *
 * Where schedules live
 * --------------------
 * Each schedule is an ordinary Home Assistant automation, created and edited
 * through HA's own config API (the same one the automation editor uses). That
 * is deliberate:
 *   - HA runs them. They fire whether the panel is awake, asleep, reloading or
 *     unplugged, and four panels can never double-fire the same schedule.
 *   - They persist in automations.yaml, and they are visible — with traces —
 *     under Settings → Automations, which is where you look when one misfires.
 *   - Nothing to install by hand. Each schedule also gets one input_text
 *     helper (same id) holding its state — created and deleted by the panel.
 * The cost is that the config API needs an admin user. office_panel is one; a
 * panel logged in as anything less gets a clear message, not a broken sheet.
 *
 * Round-tripping
 * --------------
 * The schedule the panel edits is stored verbatim in the automation's
 * `variables.panel_schedule`, and the triggers and actions are generated from
 * it. The panel never parses actions back. An automation that has lost its
 * panel_schedule (rewritten by hand in HA) is listed read-only — it can be
 * switched on and off or deleted, never overwritten with something the panel
 * only half understood.
 *
 * "Put it back the way it was", and restarts
 * -------------------------------------------
 * At the start time the automation records how the unit is set, then applies
 * the schedule; at the end time it puts those settings back. The record lives
 * in an input_text helper (one per schedule, same id), not in memory, so it
 * survives a restart. On startup each schedule works out from the clock what
 * should be true now and catches up: a missed end is finished, a missed start
 * applied if its window is still running. See toAutomation.
 * ============================================================================
 */

import {
  h, icon, tappable, setText, setStyle, clamp, stateOf, attrOf, U, Pending,
  choiceGroup, paintChoice, ACCENT, HVAC_MODES, FAN_SPEEDS, NO_SETPOINT, modeDef
} from './panel-base.js';

/** Every schedule's automation id starts with this, then the climate object id. */
export const SCHEDULE_PREFIX = 'panel_hvac_';

const WD_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const WD_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const WD_LETTERS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

/** List height: four rows and half of a fifth (92u rows, 12u gaps). */
const LIST_MAX = 4 * 92 + 4 * 12 + 46;

/* ==========================================================================
 * Model
 * ==========================================================================
 * A schedule ("spec"):
 *
 *   {
 *     v: 1,
 *     entity: 'climate.air_conditioner_office_climate',
 *     name: 'Office AC',             used in the automation's alias
 *     start: '17:00',                24h local time, HA's timezone
 *     days: [0, 1, 2, 3, 4],         Monday = 0 — Python's weekday(), which is
 *                                    what the generated templates compare with
 *     mode: 'cool',                  hvac mode to set
 *     temperature: 22,               null for modes without a setpoint
 *     fan: 'low',                    null leaves the fan speed alone
 *     end: null | { at: '23:00', action: 'restore' | 'off' }
 *   }
 */

function objectId(entityId) {
  const s = String(entityId || '');
  return s.slice(s.indexOf('.') + 1);
}

export function idPrefix(entityId) {
  return SCHEDULE_PREFIX + objectId(entityId) + '_';
}

export function hasSetpoint(mode) {
  return NO_SETPOINT.indexOf(mode) === -1;
}

/** '17:05' -> 1025. Tolerates '17:05:00'. */
export function toMinutes(hm) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(hm || ''));
  if (!m) return 0;
  return (parseInt(m[1], 10) % 24) * 60 + (parseInt(m[2], 10) % 60);
}

/** 1025 -> '17:05'. Wraps around midnight in both directions. */
export function fromMinutes(min) {
  const t = ((Math.round(min) % 1440) + 1440) % 1440;
  const hh = Math.floor(t / 60);
  const mm = t % 60;
  return (hh < 10 ? '0' : '') + hh + ':' + (mm < 10 ? '0' : '') + mm;
}

/** '17:05' -> '5:05 PM'. */
export function fmt12(hm) {
  const t = toMinutes(hm);
  let hh = Math.floor(t / 60);
  const mm = t % 60;
  const ap = hh >= 12 ? 'PM' : 'AM';
  hh = hh % 12;
  if (hh === 0) hh = 12;
  return hh + ':' + (mm < 10 ? '0' : '') + mm + ' ' + ap;
}

function fmtTemp(t) {
  const n = parseFloat(t);
  if (isNaN(n)) return '--';
  return n % 1 === 0 ? String(n) : n.toFixed(1);
}

function normDays(days) {
  const seen = {};
  const out = [];
  (days || []).forEach((x) => {
    const n = parseInt(x, 10);
    if (n >= 0 && n <= 6 && !seen[n]) {
      seen[n] = 1;
      out.push(n);
    }
  });
  return out.sort((a, b) => a - b);
}

export function daysLabel(days) {
  const d = normDays(days);
  const key = d.join(',');
  if (d.length === 7) return 'Every day';
  if (key === '0,1,2,3,4') return 'Weekdays';
  if (key === '5,6') return 'Weekends';
  if (!d.length) return 'No days';
  return d.map((i) => WD_NAMES[i]).join(' ');
}

function fanName(id) {
  for (let i = 0; i < FAN_SPEEDS.length; i++) if (FAN_SPEEDS[i].id === id) return FAN_SPEEDS[i].name;
  return String(id || '').toUpperCase();
}

/** 'COOL 22°  ·  FAN LOW' — what the schedule does at its start time. */
export function describeAction(spec) {
  let s = modeDef(spec.mode).name;
  if (hasSetpoint(spec.mode) && spec.temperature !== null && spec.temperature !== undefined) {
    s += ' ' + fmtTemp(spec.temperature) + '°';
  }
  if (spec.fan && spec.mode !== 'off') s += '  ·  FAN ' + fanName(spec.fan);
  return s;
}

/** Coerce a spec into canonical form. Unknown values fall back to safe ones. */
export function normalize(spec) {
  const s = spec || {};
  const modeOk = HVAC_MODES.some((m) => m.id === s.mode);
  const mode = modeOk ? s.mode : 'cool';
  let temp = parseFloat(s.temperature);
  if (isNaN(temp)) temp = null;
  const fanOk = FAN_SPEEDS.some((f) => f.id === s.fan);
  let end = null;
  if (s.end && s.end.at && (s.end.action === 'restore' || s.end.action === 'off')) {
    end = { at: fromMinutes(toMinutes(s.end.at)), action: s.end.action };
  }
  return {
    v: 1,
    entity: String(s.entity || ''),
    name: s.name ? String(s.name) : '',
    start: fromMinutes(toMinutes(s.start)),
    days: normDays(s.days),
    mode: mode,
    temperature: hasSetpoint(mode) ? temp : null,
    fan: mode !== 'off' && fanOk ? s.fan : null,
    end: end
  };
}

/** A sentence for the person at the panel, or null if the spec can be saved. */
export function validate(spec) {
  if (!spec.entity) return 'No climate entity configured.';
  if (!spec.days.length) return 'Pick at least one day.';
  if (hasSetpoint(spec.mode) && spec.temperature === null) return 'Set a temperature.';
  if (spec.end && toMinutes(spec.end.at) === toMinutes(spec.start)) {
    return 'The end time has to be different from the start time.';
  }
  if (spec.mode === 'off' && spec.end && spec.end.action === 'off') {
    return 'This already turns the unit off — pick Restore or No end.';
  }
  return null;
}

function aliasFor(s) {
  const title = (m) => m.charAt(0) + m.slice(1).toLowerCase();
  let what = title(modeDef(s.mode).name);
  if (hasSetpoint(s.mode) && s.temperature !== null) what += ' ' + fmtTemp(s.temperature) + '°';
  if (s.fan && s.mode !== 'off') what += ', fan ' + fanName(s.fan).toLowerCase();
  let when = fmt12(s.start);
  if (s.end) when += '–' + fmt12(s.end.at) + (s.end.action === 'restore' ? ', then back to previous' : ', then off');
  return (s.name || 'Climate') + ' schedule: ' + what + ' · ' + when + ' · ' + daysLabel(s.days);
}

const DESCRIPTION =
  'Created on the room panel. Edit it there: saving from the panel rewrites this ' +
  'automation from variables.panel_schedule, so changes made here are overwritten. ' +
  'Delete panel_schedule to keep a hand edit (the panel then lists it read-only). ' +
  'Its state lives in the input_text helper with the same id, so a running window, ' +
  'and the settings to go back to, survive a Home Assistant restart.';

/** The input_text helper that holds a schedule's state. Same id as the automation. */
export function helperEntity(id) {
  return 'input_text.' + id;
}

/** What the start step applies. A running window is re-applied if this changes. */
export function sigOf(s) {
  return [s.mode, s.temperature === null ? '' : fmtTemp(s.temperature), s.fan || ''].join('|');
}

/** Length of a window in minutes, or 0 for a schedule with no end. */
export function windowMinutes(s) {
  if (!s.end) return 0;
  return (toMinutes(s.end.at) - toMinutes(s.start) + 1440) % 1440;
}

/**
 * The latest start at or before `now` on a scheduled day, and when that window
 * ends, in epoch seconds ({start: 0} if none this past week). The same thing
 * the automation's `win` variable computes inside HA.
 */
export function latestWindow(s, now) {
  const st = toMinutes(s.start);
  const dur = windowMinutes(s);
  for (let i = 0; i < 8; i++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i, Math.floor(st / 60), st % 60);
    if (d.getTime() <= now.getTime() && s.days.indexOf((d.getDay() + 6) % 7) !== -1) {
      const e = new Date(d.getFullYear(), d.getMonth(), d.getDate(), Math.floor(st / 60), (st % 60) + dur);
      return { start: Math.floor(d.getTime() / 1000), end: dur ? Math.floor(e.getTime() / 1000) : 0 };
    }
  }
  return { start: 0, end: 0 };
}

/** The helper's value as an object: {} when empty or unreadable. */
export function parseMark(value) {
  if (!value || typeof value !== 'string' || value.charAt(0) !== '{') return {};
  try {
    const m = JSON.parse(value);
    return m && typeof m === 'object' ? m : {};
  } catch (e) {
    return {};
  }
}

const tpl = (t) => ({ condition: 'template', value_template: t });

/**
 * The automation for a schedule.
 *
 * State lives in the schedule's input_text helper (`mark`), as JSON:
 *   start   when the window it last applied began (epoch seconds)
 *   until   when that window ends — present only while one is running
 *   sig     the settings it applied (sigOf)
 *   prev    what to put back at the end — "Restore" only
 *
 * Triggers:
 *   start   the start time: record the window, then apply the settings
 *   end     the end time: if a window is running, put `prev` back (or turn
 *           the unit off), then drop `until` and `prev`
 *   boot    Home Assistant starting — and the panel runs it by hand after
 *           every save. Works out from the clock what should be true now:
 *             - a window whose end passed while HA was down is finished
 *             - a start HA missed is applied if its window is still running
 *               (for a schedule with no end: if it came after the last one
 *               applied)
 *             - a running window whose settings were edited is re-applied,
 *               keeping the original `prev`
 *           Nothing else is touched, so a change made by hand in the middle
 *           of a window is not undone by a restart.
 *
 * `prev` is captured only when no window is already running. If one is (an
 * end was missed while the automation was switched off, say), the older
 * record is kept: that is still the state from before the schedule.
 */
export function toAutomation(id, spec) {
  const s = normalize(spec);
  const E = s.entity;
  const H = helperEntity(id);
  const target = { entity_id: E };
  const sig = sigOf(s);
  const dur = windowMinutes(s);
  const st = toMinutes(s.start);
  const restore = !!(s.end && s.end.action === 'restore');
  const q = (x) => "'" + x + "'";

  // The latest start at or before now, on a scheduled day, and its end.
  // Wall-clock arithmetic on HA's zone-aware now(), so DST changes keep 17:00
  // at 17:00.
  const win =
    '{%- set ns = namespace(s=0, e=0) -%}' +
    '{%- for i in range(8) -%}' +
    '{%- set d = (now() - timedelta(days=i)).replace(hour=' + Math.floor(st / 60) +
    ', minute=' + (st % 60) + ', second=0, microsecond=0) -%}' +
    '{%- if ns.s == 0 and d <= now() and d.weekday() in ' + JSON.stringify(s.days) + ' -%}' +
    '{%- set ns.s = as_timestamp(d) | int -%}' +
    (dur ? '{%- set ns.e = as_timestamp(d + timedelta(minutes=' + dur + ')) | int -%}' : '') +
    '{%- endif -%}' +
    '{%- endfor -%}' +
    "{{ {'start': ns.s, 'end': ns.e} }}";

  const readMark = '{{ states(' + q(H) + ') | from_json(default={}) }}';
  const available = {
    wait_template: '{{ states(' + q(E) + ") not in ['unavailable', 'unknown'] }}",
    timeout: '00:05:00',
    continue_on_timeout: false
  };

  // ---- start ----------------------------------------------------------------
  let record;
  if (restore) {
    record =
      '{%- set m = states(' + q(H) + ') | from_json(default={}) -%}' +
      "{%- if 'until' in m and 'prev' in m -%}{%- set prev = m.prev -%}" +
      "{%- else -%}{%- set prev = {'state': states(" + q(E) + "), 'temperature': state_attr(" + q(E) +
      ", 'temperature'), 'fan_mode': state_attr(" + q(E) + ", 'fan_mode')} -%}{%- endif -%}" +
      "{{ {'start': win.start, 'until': win.end, 'sig': " + q(sig) + ", 'prev': prev} | to_json }}";
  } else if (s.end) {
    record = "{{ {'start': win.start, 'until': win.end, 'sig': " + q(sig) + '} | to_json }}';
  } else {
    record = "{{ {'start': win.start, 'sig': " + q(sig) + '} | to_json }}';
  }
  const startCore = [{ action: 'input_text.set_value', target: { entity_id: H }, data: { value: record } }];
  if (hasSetpoint(s.mode) && s.temperature !== null) {
    // One call sets mode and target together — the shape the scene buttons
    // have always used on these units.
    startCore.push({
      action: 'climate.set_temperature', target: target,
      data: { hvac_mode: s.mode, temperature: s.temperature }
    });
  } else {
    startCore.push({ action: 'climate.set_hvac_mode', target: target, data: { hvac_mode: s.mode } });
  }
  if (s.fan && s.mode !== 'off') {
    startCore.push({ action: 'climate.set_fan_mode', target: target, data: { fan_mode: s.fan } });
  }

  // ---- end ------------------------------------------------------------------
  const endCore = [];
  if (s.end) {
    endCore.push({ variables: { m: readMark } });
    if (restore) {
      // What was saved decides what is sent back: an idle unit is never woken
      // by a setpoint or fan speed, and AUTO/FAN never get a setpoint (the
      // same rule the card follows).
      const fanBack = {
        if: [tpl('{{ m.prev.fan_mode is string and m.prev.fan_mode | length > 0 }}')],
        then: [{ action: 'climate.set_fan_mode', target: target, data: { fan_mode: '{{ m.prev.fan_mode }}' } }]
      };
      endCore.push({
        choose: [
          {
            conditions: [tpl("{{ m.prev is defined and m.prev.state == 'off' }}")],
            sequence: [{ action: 'climate.set_hvac_mode', target: target, data: { hvac_mode: 'off' } }]
          },
          {
            conditions: [tpl("{{ m.prev is defined and m.prev.state in ['auto', 'fan_only'] }}")],
            sequence: [
              { action: 'climate.set_hvac_mode', target: target, data: { hvac_mode: '{{ m.prev.state }}' } },
              fanBack
            ]
          },
          {
            conditions: [tpl("{{ m.prev is defined and m.prev.state in ['cool', 'heat', 'dry'] }}")],
            sequence: [
              {
                if: [tpl('{{ m.prev.temperature is number }}')],
                then: [{
                  action: 'climate.set_temperature', target: target,
                  data: { hvac_mode: '{{ m.prev.state }}', temperature: '{{ m.prev.temperature }}' }
                }],
                else: [{ action: 'climate.set_hvac_mode', target: target, data: { hvac_mode: '{{ m.prev.state }}' } }]
              },
              fanBack
            ]
          }
        ]
      });
    } else {
      endCore.push({ action: 'climate.set_hvac_mode', target: target, data: { hvac_mode: 'off' } });
    }
    endCore.push({
      action: 'input_text.set_value', target: { entity_id: H },
      data: { value: "{{ {'start': m.get('start', 0), 'sig': m.get('sig', '')} | to_json }}" }
    });
  }

  // ---- reconcile: boot, or run by the panel after a save ----------------------
  const startNeeded = s.end
    ? "{{ win.start > 0 and now().timestamp() < win.end and (mark.get('start', 0) != win.start or " +
      "mark.get('sig', '') != " + q(sig) + ') }}'
    : "{{ win.start > (mark.get('start', 0) | int) }}";
  const reconcile = [available];
  if (s.end) {
    reconcile.push({ if: [tpl("{{ 'until' in mark and now().timestamp() >= mark.until }}")], then: endCore });
  }
  reconcile.push({ if: [tpl(startNeeded)], then: startCore });

  // ---- assemble -----------------------------------------------------------------
  const startBranch = [];
  if (s.days.length < 7) startBranch.push({ condition: 'time', weekday: s.days.map((d) => WD_KEYS[d]) });
  startBranch.push(available);

  const triggers = [{ trigger: 'time', at: s.start + ':00', id: 'start' }];
  const branches = [{ conditions: [{ condition: 'trigger', id: 'start' }], sequence: startBranch.concat(startCore) }];
  if (s.end) {
    triggers.push({ trigger: 'time', at: s.end.at + ':00', id: 'end' });
    branches.push({
      conditions: [{ condition: 'trigger', id: 'end' }],
      sequence: [tpl("{{ 'until' in mark }}"), available].concat(endCore)
    });
  }
  triggers.push({ trigger: 'homeassistant', event: 'start', id: 'boot' });
  branches.push({
    conditions: [tpl("{{ trigger.id | default('') not in ['start', 'end'] }}")],
    sequence: reconcile
  });

  return {
    id: id,
    alias: aliasFor(s),
    description: DESCRIPTION,
    // queued, not single: a boot run waiting for the unit to come online must
    // not swallow a start that fires meanwhile. Every step is idempotent.
    mode: 'queued',
    max: 5,
    max_exceeded: 'silent',
    variables: { panel_schedule: s, mark: readMark, win: win },
    triggers: triggers,
    conditions: [],
    actions: [{ choose: branches }]
  };
}

/** The spec stored in an automation config, or null if it isn't one of ours. */
export function fromAutomation(cfg) {
  const s = cfg && cfg.variables ? cfg.variables.panel_schedule : null;
  if (!s || typeof s !== 'object' || s.v !== 1 || !s.entity) return null;
  return normalize(s);
}

/* ==========================================================================
 * Store — the schedules for one climate entity
 * ========================================================================== */

export class ScheduleStore {
  /**
   * onChange(itemsChanged) — true when schedules were added, removed or
   * edited; false when only an on/off switch moved, so a list on screen can
   * repaint its switches instead of rebuilding under the user's finger.
   */
  constructor(panel, entityId, onChange) {
    this.panel = panel;
    this.entity = entityId;
    this.onChange = onChange || function () {};
    this.items = [];
    this.loaded = false;
    this.loading = null;
    this.error = null;
    this._pend = {};
    this._recent = {}; // saved here, maybe not in HA's states yet
    this._gone = {}; // deleted here, maybe still in HA's states
    this._timers = [];
  }

  /** Our automations, found in HA state by their config id. */
  scan(states) {
    const prefix = idPrefix(this.entity);
    const out = [];
    for (const k in states) {
      if (k.indexOf('automation.') !== 0) continue;
      const a = states[k].attributes;
      if (a && typeof a.id === 'string' && a.id.indexOf(prefix) === 0) {
        out.push({ id: a.id, entityId: k, alias: a.friendly_name || k });
      }
    }
    return out;
  }

  /** Entities the list shows live: each schedule's automation and its helper. */
  entityIds() {
    const ids = [];
    this.items.forEach((i) => {
      if (i.entityId) ids.push(i.entityId);
      ids.push(helperEntity(i.id));
    });
    return ids;
  }

  /**
   * When a running window ends (epoch s), or 0. Read from the schedule's
   * helper, so it is true to what HA will actually do — including after a
   * restart.
   */
  runningUntil(item, states) {
    const m = parseMark(stateOf(states, helperEntity(item.id), ''));
    return m.until && m.until * 1000 > Date.now() ? m.until : 0;
  }

  load() {
    if (this.loading) return this.loading;
    const now = Date.now();
    const found = this.scan(this.panel.states).filter((f) => !(this._gone[f.id] > now));
    const seen = {};
    found.forEach((f) => {
      seen[f.id] = 1;
    });

    const jobs = found.map((f) =>
      this.panel
        .callApi('GET', 'config/automation/config/' + f.id)
        .then((cfg) => ({ id: f.id, entityId: f.entityId, alias: (cfg && cfg.alias) || f.alias, spec: fromAutomation(cfg) }))
        // 404: its config is gone — mid-delete, most likely. Leave it out rather
        // than flash it up as a read-only row.
        .catch((err) => (err.status === 404 ? null : { id: f.id, entityId: f.entityId, alias: f.alias, spec: null, error: err }))
    );

    this.loading = Promise.all(jobs).then((got) => {
      const items = got.filter(Boolean);
      // Saved from here in the last few seconds but HA hasn't reloaded yet.
      for (const id in this._recent) {
        const r = this._recent[id];
        if (r.until > now && !seen[id]) items.push({ id: id, entityId: null, alias: r.alias, spec: r.spec });
      }
      const denied = items.filter((i) => i.error && i.error.status === 401)[0];
      this.error = denied ? denied.error.message : null;
      this.items = sortItems(items);
      this.loaded = true;
      this.loading = null;
      this.onChange(true);
      return this.items;
    });
    return this.loading;
  }

  /**
   * HA reloads automations asynchronously after a config write, so a new
   * schedule's entity appears a moment later. Re-read shortly after, twice.
   */
  refreshSoon() {
    [1200, 4000].forEach((ms) => {
      const t = setTimeout(() => {
        this._timers = this._timers.filter((x) => x !== t);
        this.load();
      }, ms);
      this._timers.push(t);
    });
  }

  /** Resolves true once pred() holds, false after timeoutMs. Polls every 200ms. */
  _waitFor(pred, timeoutMs) {
    return new Promise((resolve) => {
      const until = Date.now() + timeoutMs;
      const check = () => {
        this._timers = this._timers.filter((x) => x !== t);
        if (pred()) resolve(true);
        else if (Date.now() > until) resolve(false);
        else {
          t = setTimeout(check, 200);
          this._timers.push(t);
        }
      };
      let t = setTimeout(check, 0);
      this._timers.push(t);
    });
  }

  /**
   * Save a schedule:
   *   1. make sure its helper exists
   *   2. adjust the helper for the edit (see _prepareMark)
   *   3. write the automation
   *   4. once HA has reloaded it, run it once, so it catches up with the
   *      clock — the same as it does when HA starts
   */
  save(existingId, spec) {
    const s = normalize(spec);
    const id = existingId || idPrefix(this.entity) + Date.now().toString(36);
    const cfg = toAutomation(id, s);
    const old = this.scan(this.panel.states).filter((f) => f.id === id)[0];
    const before = old ? this.panel.states[old.entityId] : null;

    return this._ensureHelper(id)
      .then(() => this._prepareMark(helperEntity(id), s))
      .then(() => this.panel.callApi('POST', 'config/automation/config/' + id, cfg))
      .then(() => {
        this._recent[id] = { spec: s, alias: cfg.alias, until: Date.now() + 15000 };
        const prev = this.items.filter((i) => i.id === id)[0];
        const next = { id: id, entityId: prev ? prev.entityId : null, alias: cfg.alias, spec: s };
        this.items = sortItems(this.items.filter((i) => i.id !== id).concat([next]));
        this.onChange(true);
        this.refreshSoon();
        this._reconcileWhenReloaded(id, before);
        return id;
      });
  }

  _ensureHelper(id) {
    const H = helperEntity(id);
    if (this.panel.states[H]) return Promise.resolve();
    // Named with the id itself, so its entity id is predictable.
    return this.panel
      .callWS({ type: 'input_text/create', name: id, max: 255, icon: 'mdi:calendar-clock' })
      .then(() => this._waitFor(() => !!this.panel.states[H], 5000))
      .then((ok) => {
        if (!ok) throw new Error("Home Assistant didn't create the schedule's helper.");
      });
  }

  /**
   * Bring the helper in line with an edit, before the automation is rewritten.
   *
   *  - a window is running: keep its record and what to go back to, but set
   *    its end from the edited schedule. If the edit means the window should
   *    no longer be running (end moved into the past, day removed), its end
   *    becomes now, and the catch-up run after the save finishes it.
   *  - the edit removed the end: stop tracking the window; the unit keeps its
   *    settings, as "no end" means.
   *  - a schedule with no end: mark now as handled, so saving never replays a
   *    start time that has already passed today.
   */
  _prepareMark(H, s) {
    const m = parseMark(stateOf(this.panel.states, H, ''));
    const nowTs = Math.floor(Date.now() / 1000);
    let next = null;
    if (m.until && !s.end) {
      next = { start: m.start, sig: m.sig };
    } else if (m.until) {
      const w = latestWindow(s, new Date());
      next = Object.assign({}, m, { until: w.start && nowTs < w.end ? w.end : nowTs });
    } else if (!s.end) {
      next = { start: nowTs, sig: sigOf(s) };
    }
    if (!next) return Promise.resolve();
    return this.panel.callService('input_text', 'set_value', { entity_id: H, value: JSON.stringify(next) });
  }

  _reconcileWhenReloaded(id, before) {
    let found = null;
    this._waitFor(() => {
      found = this.scan(this.panel.states).filter((f) => f.id === id)[0] || null;
      return !!found && this.panel.states[found.entityId] !== before;
    }, 8000).then((ok) => {
      // automation.trigger runs even a switched-off automation; respect the switch.
      if (!ok || stateOf(this.panel.states, found.entityId, 'off') !== 'on') return;
      this.panel.callService('automation', 'trigger', { entity_id: found.entityId, skip_condition: true });
    });
  }

  remove(item) {
    return this.panel.callApi('DELETE', 'config/automation/config/' + item.id).then(() => {
      this._gone[item.id] = Date.now() + 15000;
      delete this._recent[item.id];
      this.items = this.items.filter((i) => i.id !== item.id);
      this.onChange(true);
      // Best effort: a helper left behind is harmless, just clutter.
      this.panel.callWS({ type: 'input_text/delete', input_text_id: item.id }).catch(() => {});
    });
  }

  _pending(id) {
    if (!this._pend[id]) this._pend[id] = new Pending(4000, () => this.onChange(false));
    return this._pend[id];
  }

  enabled(item, states) {
    const actual = item.entityId ? stateOf(states, item.entityId, 'on') : 'on';
    return this._pending(item.id).get(actual) !== 'off';
  }

  setEnabled(item, on) {
    if (!item.entityId) return;
    this._pending(item.id).set(on ? 'on' : 'off');
    this.panel.callService('automation', on ? 'turn_on' : 'turn_off', { entity_id: item.entityId });
    this.onChange(false);
  }

  destroy() {
    this._timers.forEach((t) => clearTimeout(t));
    this._timers = [];
    for (const k in this._pend) this._pend[k].clear();
  }
}

function sortItems(items) {
  return items.slice().sort((a, b) => {
    const ta = a.spec ? toMinutes(a.spec.start) : 9999;
    const tb = b.spec ? toMinutes(b.spec.start) : 9999;
    return ta !== tb ? ta - tb : String(a.alias).localeCompare(String(b.alias));
  });
}

/* ==========================================================================
 * UI — the list and the editor, both shown in the panel's sheet
 * ========================================================================== */

function button(label, iconName, look, onTap, extra) {
  const primary = look === 'primary';
  const danger = look === 'danger';
  const col = primary ? ACCENT.primary : danger ? ACCENT.bad : null;
  const txt = h('span', { text: label });
  const el = h('button', {
    class: 'btn',
    style: Object.assign({
      height: U(64), padding: '0 ' + U(26), gap: U(10), 'font-size': U(18),
      background: col && primary ? col : 'var(--card-2)',
      color: primary ? '#FFFFFF' : danger ? col : 'var(--text)',
      border: '1px solid ' + (col || 'var(--border)')
    }, extra || {})
  }, [iconName ? icon(iconName, U(24), primary ? '#FFFFFF' : col || 'var(--text-2)') : null, txt]);
  tappable(el, onTap, { scale: 0.95 });
  return { el: el, txt: txt };
}

function label(text, extra) {
  return h('div', { class: 'label', style: extra || null, text: text });
}

/** An iOS-style switch. Big enough to hit: 88x50u. */
function switchEl(onTap) {
  const knob = h('div', {
    style: {
      position: 'absolute', top: U(5), left: U(5), width: U(40), height: U(40),
      'border-radius': '50%', background: '#FFFFFF',
      'box-shadow': '0 ' + U(2) + ' ' + U(6) + ' rgba(0,0,0,0.3)',
      transition: 'transform 0.18s ease'
    }
  });
  const track = h('div', {
    style: {
      position: 'relative', width: U(88), height: U(50), 'border-radius': U(25),
      'flex-shrink': '0', transition: 'background-color 0.18s ease'
    }
  }, [knob]);
  const sw = {
    el: track,
    set(on, disabled) {
      setStyle(track, 'background', on ? ACCENT.good : 'var(--track)');
      setStyle(knob, 'transform', on ? 'translateX(' + U(38) + ')' : 'none');
      setStyle(track, 'opacity', disabled ? '0.35' : '1');
      setStyle(track, 'pointer-events', disabled ? 'none' : 'auto');
    }
  };
  tappable(track, onTap, { scale: 0.94 });
  return sw;
}

/**
 * Hour / minute / AM-PM steppers. Direct steppers rather than a native
 * <input type="time">: the WebView's picker is a small system dialog that
 * does not suit a wall panel, and is not reliably available at all.
 */
function timePicker(initial, onChange) {
  let t = toMinutes(initial);
  const hourTxt = h('div');
  const minTxt = h('div');
  const ampm = h('button', {
    class: 'btn',
    style: { width: U(92), height: U(70), 'font-size': U(24), 'align-self': 'center' }
  });

  const numStyle = {
    height: U(62), display: 'flex', 'align-items': 'center', 'justify-content': 'center',
    'font-size': U(50), 'font-weight': '800', 'font-variant-numeric': 'tabular-nums',
    color: 'var(--text)', 'line-height': '1'
  };
  Object.keys(numStyle).forEach((k) => {
    hourTxt.style.setProperty(k, numStyle[k]);
    minTxt.style.setProperty(k, numStyle[k]);
  });

  const paint = () => {
    let hh = Math.floor(t / 60);
    const mm = t % 60;
    setText(ampm, hh >= 12 ? 'PM' : 'AM');
    hh = hh % 12;
    if (hh === 0) hh = 12;
    setText(hourTxt, String(hh));
    setText(minTxt, (mm < 10 ? '0' : '') + mm);
  };
  const change = (next) => {
    t = ((next % 1440) + 1440) % 1440;
    paint();
    if (onChange) onChange(fromMinutes(t));
  };

  const step = (iconName, fn) => {
    const el = h('button', { class: 'btn', style: { height: U(50), width: '100%' } }, [icon(iconName, U(34), 'var(--text)')]);
    tappable(el, fn, { scale: 0.92, guard: 60 });
    return el;
  };
  // Minutes step by 5 and wrap without carrying into the hour — predictable,
  // and :55 -> :00 is one tap either way.
  const hourCol = h('div', { style: { display: 'flex', 'flex-direction': 'column', width: U(92) } }, [
    step('mdi:chevron-up', () => change(t + 60)),
    hourTxt,
    step('mdi:chevron-down', () => change(t - 60))
  ]);
  const minCol = h('div', { style: { display: 'flex', 'flex-direction': 'column', width: U(92) } }, [
    step('mdi:chevron-up', () => change(Math.floor(t / 60) * 60 + (((t % 60) + 5) % 60))),
    minTxt,
    step('mdi:chevron-down', () => change(Math.floor(t / 60) * 60 + (((t % 60) + 55) % 60)))
  ]);
  tappable(ampm, () => change(t + 720), { scale: 0.93 });

  const colon = h('div', {
    style: { 'font-size': U(44), 'font-weight': '800', color: 'var(--text-3)', 'align-self': 'center' },
    text: ':'
  });
  const el = h('div', {
    style: { display: 'flex', 'align-items': 'stretch', gap: U(6), transition: 'opacity 0.2s ease' }
  }, [hourCol, colon, minCol, h('div', { style: { width: U(6) } }), ampm]);

  paint();
  return {
    el: el,
    get: () => fromMinutes(t),
    setDisabled(off) {
      setStyle(el, 'opacity', off ? '0.3' : '1');
      setStyle(el, 'pointer-events', off ? 'none' : 'auto');
    }
  };
}

export class ScheduleUI {
  /**
   * section    the ClimateSection this belongs to (config, sheet, states)
   * onChange   called when the schedule list changes, so the card's chip and
   *            watch list can follow
   * onBack     reopens the climate sheet
   */
  constructor(section, onChange, onBack) {
    this.sec = section;
    this.cfg = section.config;
    this.onChange = onChange || function () {};
    this.onBack = onBack;
    this._list = null;
    this.store = new ScheduleStore(section.panel, this.cfg.entity, (itemsChanged) => {
      if (this._list) {
        if (itemsChanged) this._renderList();
        else this.sync(this.sec.states);
      }
      this.onChange();
    });
  }

  destroy() {
    this.store.destroy();
    this._list = null;
  }

  get title() {
    return this.cfg.name || 'Climate';
  }

  /** Repaint live bits of an open list — switches, "running now" — from HA state. */
  sync(states) {
    if (!this._list) return;
    this._list.rows.forEach((r) => this._paintRow(r, states));
  }

  /* ---- list ---- */

  openList() {
    // The list scrolls on its own, sized to show four and a half rows. The cut-
    // off row, plus a fade while there is more below, is what tells you it
    // scrolls — the same cue as the living room's light list. The header and
    // the buttons stay put however many schedules there are.
    const listBox = h('div', {
      class: 'scroll',
      style: { display: 'flex', 'flex-direction': 'column', gap: U(12), 'max-height': U(LIST_MAX) }
    });
    const fade = h('div', {
      style: {
        position: 'absolute', left: '0', right: '0', bottom: '0', height: U(64),
        background: 'linear-gradient(to bottom, transparent, var(--sheet))',
        'pointer-events': 'none', opacity: '0', transition: 'opacity 0.2s ease'
      }
    });
    const listWrap = h('div', { style: { position: 'relative' } }, [listBox, fade]);
    listBox.addEventListener('scroll', () => this._paintFade(), { passive: true });

    const status = h('div', {
      style: {
        'font-size': U(17), 'font-weight': '700', color: 'var(--text-2)',
        'line-height': '1.4', padding: U(4) + ' ' + U(2)
      }
    });

    const back = button('CLIMATE', 'mdi:chevron-left', null, () => this.onBack());
    const add = button('NEW SCHEDULE', 'mdi:plus', 'primary', () => this.openEditor(null));
    const footer = h('div', {
      style: { display: 'flex', 'justify-content': 'space-between', gap: U(12), 'margin-top': U(4) }
    }, [back.el, add.el]);

    const note = h('div', {
      style: { 'font-size': U(15), 'font-weight': '600', color: 'var(--text-3)', 'line-height': '1.4' },
      text: 'Schedules run in Home Assistant, so they fire even while this panel is asleep, ' +
        'and pick up where they left off after a restart.'
    });

    const body = h('div', { style: { display: 'flex', 'flex-direction': 'column', gap: U(14) } }, [
      note, status, listWrap, footer
    ]);

    const refs = { listBox: listBox, fade: fade, status: status, rows: [] };
    this.sec.openSheet(this.title + ' schedules', 'mdi:calendar-clock', body, () => {
      if (this._list === refs) this._list = null;
    });
    this._list = refs;
    this._renderList();
    this.store.load();
  }

  _paintFade() {
    const L = this._list;
    if (!L) return;
    const b = L.listBox;
    setStyle(L.fade, 'opacity', b.scrollHeight - b.scrollTop - b.clientHeight > 4 ? '1' : '0');
  }

  _renderList() {
    const L = this._list;
    if (!L) return;
    const st = this.sec.states;
    const items = this.store.items;

    while (L.listBox.firstChild) L.listBox.removeChild(L.listBox.firstChild);
    L.rows = [];

    let msg = '';
    if (this.store.error) msg = this.store.error;
    else if (!this.store.loaded) msg = 'Loading schedules…';
    else if (!items.length) {
      msg = 'No schedules yet. A schedule sets the mode, temperature and fan speed at a ' +
        'time you choose — and can put everything back the way it was at a second time.';
    }
    setText(L.status, msg);
    setStyle(L.status, 'display', msg ? 'block' : 'none');
    setStyle(L.status, 'color', this.store.error ? ACCENT.bad : 'var(--text-2)');

    items.forEach((item) => {
      const row = this._row(item);
      L.listBox.appendChild(row.el);
      L.rows.push(row);
      this._paintRow(row, st);
    });
    this._paintFade();
  }

  _row(item) {
    const s = item.spec;
    const m = s ? modeDef(s.mode) : null;

    const time = h('div', {
      style: { 'font-size': U(26), 'font-weight': '800', color: 'var(--text)', 'line-height': '1.1', 'white-space': 'nowrap' },
      text: s ? fmt12(s.start) + (s.end ? ' – ' + fmt12(s.end.at) : '') : '—'
    });
    const after = h('div', {
      style: { 'font-size': U(15), 'font-weight': '700', color: 'var(--text-2)', 'margin-top': U(4), 'white-space': 'nowrap' },
      text: !s ? '' : !s.end ? 'no end time' : s.end.action === 'restore' ? 'then back to previous' : 'then turns off'
    });
    const timeBox = h('div', { style: { width: U(270), 'flex-shrink': '0' } }, [time, after]);

    const what = h('div', {
      style: {
        display: 'flex', 'align-items': 'center', gap: U(8),
        'font-size': U(20), 'font-weight': '800', color: m ? m.color : 'var(--text)',
        'white-space': 'nowrap', overflow: 'hidden', 'text-overflow': 'ellipsis'
      }
    }, [m ? icon(m.icon, U(22), m.color) : null, h('span', { text: s ? describeAction(s) : item.alias })]);
    const sub = h('div', {
      style: { 'font-size': U(15), 'font-weight': '700', color: 'var(--text-2)', 'margin-top': U(4), 'white-space': 'nowrap' }
    });
    const mid = h('div', { style: { flex: '1 1 auto', 'min-width': '0' } }, [what, sub]);

    // Tap target is the text, not the whole row, so the switch beside it is
    // never nested inside another tappable.
    const tap = h('div', {
      style: { display: 'flex', 'align-items': 'center', gap: U(18), flex: '1 1 auto', 'min-width': '0' }
    }, [timeBox, mid, icon('mdi:chevron-right', U(26), 'var(--text-3)')]);
    tappable(tap, () => this.openEditor(item), { scale: 0.98 });

    const sw = switchEl(() => this.store.setEnabled(item, !this.store.enabled(item, this.sec.states)));

    const el = h('div', {
      style: {
        display: 'flex', 'align-items': 'center', gap: U(18), flex: '0 0 auto',
        background: 'var(--card-2)', border: '1px solid var(--border)',
        'border-radius': U(18), padding: U(14) + ' ' + U(20), 'min-height': U(92)
      }
    }, [tap, sw.el]);
    return { el: el, sw: sw, sub: sub, item: item };
  }

  /** The switch, and whether the schedule's window is running right now. */
  _paintRow(r, states) {
    const s = r.item.spec;
    r.sw.set(this.store.enabled(r.item, states), !r.item.entityId);
    const until = s ? this.store.runningUntil(r.item, states) : 0;
    let text = s ? daysLabel(s.days) : 'Edited in Home Assistant — read-only here';
    if (until) {
      const d = new Date(until * 1000);
      const at = fmt12(fromMinutes(d.getHours() * 60 + d.getMinutes()));
      text = 'Running now · ' + (s.end && s.end.action === 'off' ? 'off' : 'back to previous') + ' at ' + at;
    }
    setText(r.sub, text);
    setStyle(r.sub, 'color', until ? ACCENT.good : 'var(--text-2)');
    setStyle(r.el, 'border', until ? '1.5px solid ' + ACCENT.good + '88' : '1px solid var(--border)');
  }

  /* ---- editor ---- */

  _defaults() {
    const st = this.sec.states;
    const ent = this.cfg.entity;
    const cur = stateOf(st, ent, 'cool');
    const mode = cur && cur !== 'off' && HVAC_MODES.some((x) => x.id === cur) ? cur : 'cool';
    let temp = parseFloat(attrOf(st, ent, 'temperature', NaN));
    if (isNaN(temp)) temp = 22;
    const now = new Date();
    return normalize({
      entity: ent,
      name: this.cfg.name || '',
      start: fromMinutes((now.getHours() + 1) * 60),
      days: ALL_DAYS,
      mode: mode,
      temperature: temp,
      fan: null,
      end: null
    });
  }

  openEditor(item) {
    if (item && !item.spec) {
      this._openReadOnly(item);
      return;
    }
    const d = item ? normalize(item.spec) : this._defaults();
    // The card's name may have changed since the schedule was made.
    d.name = this.cfg.name || d.name;
    d.entity = this.cfg.entity;
    let endAction = d.end ? d.end.action : 'none';
    let endAt = d.end ? d.end.at : fromMinutes(toMinutes(d.start) + 120);

    const min = this.cfg.min === undefined ? 16 : this.cfg.min;
    const max = this.cfg.max === undefined ? 30 : this.cfg.max;
    const stepSize = this.cfg.step === undefined ? 0.5 : this.cfg.step;

    // ---- when -------------------------------------------------------------
    const startPick = timePicker(d.start, (v) => { d.start = v; paintThen(); });
    const endPick = timePicker(endAt, (v) => { endAt = v; paintThen(); });

    const endGroup = choiceGroup(
      [
        { id: 'none', name: 'NO END' },
        { id: 'restore', name: 'RESTORE', icon: 'mdi:restore' },
        { id: 'off', name: 'TURN OFF', icon: 'mdi:power' }
      ],
      {
        cols: 1, height: 50, font: 16, gap: 6, look: 'ink', value: endAction,
        onPick: (o) => { endAction = o.id; paintDeps(); paintThen(); }
      }
    );

    const whenRow = h('div', {
      style: { display: 'grid', 'grid-template-columns': 'auto minmax(0, 1fr) auto', gap: U(24), 'align-items': 'start' }
    }, [
      h('div', {}, [label('Starts at', { 'margin-bottom': U(8) }), startPick.el]),
      h('div', {}, [label('Then', { 'margin-bottom': U(8) }), endGroup.el]),
      h('div', {}, [label('Ends at', { 'margin-bottom': U(8) }), endPick.el])
    ]);

    // ---- what -------------------------------------------------------------
    const modeGroup = choiceGroup(HVAC_MODES, {
      height: 56, font: 16, gap: 10, value: d.mode,
      onPick: (o) => { d.mode = o.id; paintDeps(); }
    });

    const tempVal = h('div', {
      style: {
        flex: '1 1 auto', 'text-align': 'center', 'font-size': U(40), 'font-weight': '800',
        color: 'var(--text)', 'font-variant-numeric': 'tabular-nums'
      }
    });
    let temp = d.temperature === null ? parseFloat(attrOf(this.sec.states, d.entity, 'temperature', 22)) : d.temperature;
    if (isNaN(temp)) temp = 22;
    const paintTemp = () => setText(tempVal, fmtTemp(temp) + '°');
    const tStep = (iconName, dir) => {
      const el = h('button', { class: 'btn', style: { width: U(88), height: U(56) } }, [icon(iconName, U(34), 'var(--text)')]);
      tappable(el, () => {
        temp = clamp(Math.round((temp + dir * stepSize) * 10) / 10, min, max);
        paintTemp();
      }, { scale: 0.92, guard: 90 });
      return el;
    };
    const tempRow = h('div', {
      style: { display: 'flex', 'align-items': 'center', gap: U(10), transition: 'opacity 0.2s ease' }
    }, [tStep('mdi:minus', -1), tempVal, tStep('mdi:plus', 1)]);
    paintTemp();

    const fanGroup = choiceGroup(
      [{ id: 'keep', name: 'KEEP' }].concat(FAN_SPEEDS),
      { height: 56, font: 15, gap: 8, look: 'ink', value: d.fan || 'keep', onPick: (o) => { d.fan = o.id === 'keep' ? null : o.id; } }
    );

    const whatRow = h('div', {
      style: { display: 'grid', 'grid-template-columns': 'minmax(0, 0.85fr) minmax(0, 1.15fr)', gap: U(24) }
    }, [
      h('div', {}, [label('Temperature', { 'margin-bottom': U(8) }), tempRow]),
      h('div', {}, [label('Fan', { 'margin-bottom': U(8) }), fanGroup.el])
    ]);

    // ---- days -------------------------------------------------------------
    const dayLbl = h('span', { style: { color: 'var(--text-3)', 'margin-left': U(10) } });
    const dayItems = WD_LETTERS.map((letter, i) => {
      const el = h('button', { class: 'btn', style: { height: U(54), 'font-size': U(19) }, text: letter });
      const it = { opt: { id: i }, el: el, ic: null };
      tappable(el, () => {
        const at = d.days.indexOf(i);
        if (at === -1) d.days.push(i);
        else d.days.splice(at, 1);
        d.days = normDays(d.days);
        paintDays();
      }, { scale: 0.92, guard: 80 });
      return it;
    });
    const paintDays = () => {
      dayItems.forEach((it) => paintChoice(it, d.days.indexOf(it.opt.id) !== -1, 'tint'));
      setText(dayLbl, '· ' + daysLabel(d.days));
    };
    const daysRow = h('div', {
      style: { display: 'grid', 'grid-template-columns': 'repeat(7, minmax(0, 1fr))', gap: U(10) }
    }, dayItems.map((it) => it.el));
    paintDays();

    // ---- footer -----------------------------------------------------------
    const err = h('div', {
      style: {
        flex: '1 1 auto', 'font-size': U(16), 'font-weight': '700', color: ACCENT.bad,
        'text-align': 'center', 'line-height': '1.3', 'min-width': '0'
      }
    });
    let busy = false;
    const save = button('SAVE', 'mdi:check', 'primary', () => {
      if (busy) return;
      const spec = normalize({
        entity: d.entity, name: d.name, start: startPick.get(), days: d.days, mode: d.mode,
        temperature: temp, fan: d.fan, end: endAction === 'none' ? null : { at: endPick.get(), action: endAction }
      });
      const problem = validate(spec);
      if (problem) {
        setText(err, problem);
        return;
      }
      busy = true;
      setText(err, '');
      setText(save.txt, 'SAVING…');
      setStyle(save.el, 'opacity', '0.6');
      this.store.save(item ? item.id : null, spec).then(
        () => this.openList(),
        (e) => {
          busy = false;
          setText(save.txt, 'SAVE');
          setStyle(save.el, 'opacity', '1');
          setText(err, e && e.message ? e.message : 'Could not save.');
        }
      );
    });
    const cancel = button('CANCEL', null, null, () => this.openList());
    const left = item ? this._deleteButton(item, err).el : h('div');

    const footer = h('div', {
      style: { display: 'flex', 'align-items': 'center', gap: U(12), 'margin-top': U(4) }
    }, [left, err, cancel.el, save.el]);

    // Says in words what "Then" will do, with the actual times — "Restore" on
    // its own was not clear enough.
    const thenText = h('div', {
      style: { 'font-size': U(16), 'font-weight': '700', color: 'var(--text-2)', 'line-height': '1.35' }
    });
    const paintThen = () => {
      const a = fmt12(startPick.get());
      const b = fmt12(endPick.get());
      let t;
      if (endAction === 'restore') t = 'At ' + b + ' it goes back to however it was set just before ' + a + '.';
      else if (endAction === 'off') t = 'At ' + b + ' it turns off.';
      else t = 'It stays on these settings after ' + a + ' until something changes them.';
      setText(thenText, t);
    };

    const paintDeps = () => {
      const sp = hasSetpoint(d.mode);
      setStyle(tempRow, 'opacity', sp ? '1' : '0.3');
      setStyle(tempRow, 'pointer-events', sp ? 'auto' : 'none');
      fanGroup.setDisabled(d.mode === 'off');
      endPick.setDisabled(endAction === 'none');
    };
    paintDeps();
    paintThen();

    const body = h('div', { style: { display: 'flex', 'flex-direction': 'column', gap: U(12) } }, [
      whenRow,
      thenText,
      h('div', {}, [label('Set mode', { 'margin-bottom': U(8) }), modeGroup.el]),
      whatRow,
      h('div', {}, [h('div', { class: 'label', style: { 'margin-bottom': U(8) } }, [
        document.createTextNode('Days'), dayLbl
      ]), daysRow]),
      footer
    ]);

    this.sec.openSheet(item ? 'Edit schedule' : 'New schedule', 'mdi:calendar-edit', body);
  }

  /** Two taps to delete: the first arms it for four seconds. */
  _deleteButton(item, errEl) {
    let armed = false;
    let t = null;
    const b = button('DELETE', 'mdi:trash-can-outline', 'danger', () => {
      if (!armed) {
        armed = true;
        setText(b.txt, 'TAP AGAIN');
        setStyle(b.el, 'background', ACCENT.bad);
        setStyle(b.el, 'color', '#FFFFFF');
        t = setTimeout(() => {
          armed = false;
          setText(b.txt, 'DELETE');
          setStyle(b.el, 'background', 'var(--card-2)');
          setStyle(b.el, 'color', ACCENT.bad);
        }, 4000);
        return;
      }
      if (t) clearTimeout(t);
      setText(b.txt, 'DELETING…');
      this.store.remove(item).then(
        () => this.openList(),
        (e) => {
          armed = false;
          setText(b.txt, 'DELETE');
          setStyle(b.el, 'background', 'var(--card-2)');
          setStyle(b.el, 'color', ACCENT.bad);
          if (errEl) setText(errEl, e && e.message ? e.message : 'Could not delete.');
        }
      );
    });
    return b;
  }

  _openReadOnly(item) {
    const err = h('div', {
      style: { flex: '1 1 auto', 'font-size': U(16), 'font-weight': '700', color: ACCENT.bad, 'text-align': 'center' }
    });
    const body = h('div', { style: { display: 'flex', 'flex-direction': 'column', gap: U(18) } }, [
      h('div', { style: { 'font-size': U(22), 'font-weight': '800', color: 'var(--text)' }, text: item.alias }),
      h('div', {
        style: { 'font-size': U(17), 'font-weight': '600', color: 'var(--text-2)', 'line-height': '1.45' },
        text: 'This schedule was changed in Home Assistant, so the panel will not overwrite it. ' +
          'You can switch it on or off from the list, or delete it here. To edit it, use ' +
          'Settings → Automations in Home Assistant.'
      }),
      h('div', { style: { display: 'flex', 'align-items': 'center', gap: U(12) } }, [
        this._deleteButton(item, err).el, err, button('BACK', 'mdi:chevron-left', null, () => this.openList()).el
      ])
    ]);
    this.sec.openSheet('Schedule', 'mdi:calendar-lock', body);
  }
}
