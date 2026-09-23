/**
 * panel-sections.js — section catalogue for room-panel-card
 * ============================================================================
 * Every section follows the same contract (see Section in panel-core.js):
 *
 *   watches()  -> entity ids this section cares about
 *   build()    -> create DOM once, cache element refs on this._r
 *   update(st) -> mutate those refs; never recreate anything
 *
 * To add a new section type: write a class, register it in SECTIONS at the
 * bottom, then reference it by `kind:` from a room YAML. Nothing else changes.
 * ============================================================================
 */

import {
  Section, h, icon, tappable, setText, setStyle, clamp, fmtTime, U, Pending,
  choiceGroup, toggleButton, stateOf, attrOf, weatherIcon, weatherLabel, ACCENT,
  HVAC_MODES, FAN_SPEEDS, NO_SETPOINT, modeDef
} from './panel-base.js';
import { ScheduleUI } from './panel-schedule.js';

/* Re-exported for convenience so sections can be imported from one place. */
export { Section };

/** Standard card padding wrapper. */
function card(children, extraStyle) {
  const style = Object.assign(
    { padding: U(18) + ' ' + U(22), display: 'flex', 'flex-direction': 'column' },
    extraStyle || {}
  );
  return h('div', { class: 'card', style: style }, children);
}

/** Run a list of `{service: "domain.service", data: {...}}` entries. */
function runActions(section, actions) {
  if (!actions) return;
  for (let i = 0; i < actions.length; i++) {
    const a = actions[i];
    if (!a || !a.service) continue;
    const parts = a.service.split('.');
    if (parts.length !== 2) continue;
    section.call(parts[0], parts[1], a.data || {});
  }
}

/* ==========================================================================
 * header — room identity, live clock, room picker
 * ==========================================================================
 * v6 showed the time only on the screensaver. Every Crestron Home and Josh.ai
 * panel keeps it persistently visible; it is the single most-glanced-at value
 * on a wall panel.
 *
 * Tapping the room name opens the room picker: every room in `rooms` (injected
 * by deploy_panel.py), each with its temperature and mode. Picking one swaps
 * this panel to that room's controls in place (RoomPanelCard.switchRoom).
 * While another room is showing, a pill offers the way back, and the panel
 * returns to its own room by itself when it goes idle.
 */
class HeaderSection extends Section {
  watches() {
    return [];
  }

  build() {
    const rooms = this.panel.rooms;
    const canSwitch = rooms.length > 1;

    const name = h('div', {
      style: {
        'font-size': U(38),
        'font-weight': '800',
        'letter-spacing': '-0.02em',
        'line-height': '1.1',
        color: 'var(--text)'
      },
      text: this.config.name || 'Room'
    });
    // The chevron is the only hint that the name does something when tapped.
    const nameRow = h('div', { style: { display: 'flex', 'align-items': 'center', gap: U(2) } },
      [name, canSwitch ? icon('mdi:chevron-down', U(30), 'var(--text-3)') : null]);

    const clock = h('div', {
      style: {
        'font-size': U(30),
        'font-weight': '700',
        color: 'var(--text-2)',
        'font-variant-numeric': 'tabular-nums',
        'letter-spacing': '-0.01em'
      }
    });

    const dot = h('div', {
      style: {
        width: U(5), height: U(5), 'border-radius': '50%',
        background: 'var(--text-3)', margin: '0 ' + U(4)
      }
    });

    const wrap = h('div', { style: { display: 'flex', 'align-items': 'center', gap: U(8) } },
      this.config.clock === false ? [nameRow] : [nameRow, dot, clock]);

    // Tap = room picker (with no other rooms configured, the old soft SPA
    // refresh). Long-press = HARD reload, which is the only thing that makes
    // an already-open panel refetch the JS module.
    //
    // That matters: the Crestron WebView caches modules by URL, so bumping the
    // ?v= cache-bust at deploy only takes effect on the next page load. A panel
    // left running keeps executing the previous build indefinitely, which looks
    // like "the fix didn't work" rather than "this panel is stale".
    tappable(wrap, () => {
      if (canSwitch) this._openRooms();
      else window.dispatchEvent(new CustomEvent('location-changed'));
    }, { scale: 0.96, longPress: 1200, onLongPress: () => window.location.reload() });

    const kids = [wrap];
    if (this.panel.isAway) {
      // Not the room you are standing in: say so, and offer the way back.
      const home = rooms.filter((r) => r.id === this.panel.homeRoom)[0];
      const back = h('div', {
        class: 'pill',
        style: {
          height: U(46), padding: '0 ' + U(18), 'margin-left': U(16), gap: U(8),
          background: ACCENT.primary + '1F', border: '1.5px solid ' + ACCENT.primary + '66'
        }
      }, [
        icon('mdi:keyboard-return', U(24), ACCENT.primary),
        h('div', {
          style: { 'font-size': U(17), 'font-weight': '800', 'letter-spacing': '0.04em', color: ACCENT.primary },
          text: (home ? home.name : 'Home').toUpperCase()
        })
      ]);
      tappable(back, () => this.panel.switchRoom(this.panel.homeRoom), { scale: 0.95 });
      kids.push(back);
    }

    this._r = { clock: clock };
    this._clockOn = this.config.clock !== false;
    if (this._clockOn) this._startClock();
    return h('div', { style: { display: 'flex', 'align-items': 'center' } }, kids);
  }

  _startClock() {
    const draw = () => {
      const now = new Date();
      let hrs = now.getHours();
      const mins = now.getMinutes();
      const ampm = hrs >= 12 ? 'PM' : 'AM';
      hrs = hrs % 12;
      if (hrs === 0) hrs = 12;
      setText(this._r.clock, hrs + ':' + (mins < 10 ? '0' : '') + mins + ' ' + ampm);
    };
    draw();
    // Align to the minute boundary: one tick per displayed change, no drift.
    this._clockT = setTimeout(() => {
      draw();
      this._clockT = setInterval(draw, 60000);
    }, 60000 - (Date.now() % 60000) + 50);
  }

  /** Runs on every full resync — restarts the clock after a disconnect stopped it. */
  update() {
    if (this._clockOn && !this._clockT) this._startClock();
  }

  /**
   * Room switches rebuild every section, so a clock left running here would
   * leak one timer per switch, each writing into a detached node forever.
   */
  destroy() {
    if (this._clockT) {
      clearTimeout(this._clockT);
      clearInterval(this._clockT);
    }
    this._clockT = null;
  }

  _openRooms() {
    const st = this.states;
    const cur = this.panel.currentRoom;
    const home = this.panel.homeRoom;
    const err = h('div', {
      style: { 'font-size': U(16), 'font-weight': '700', color: ACCENT.bad, 'min-height': U(20), 'text-align': 'center' }
    });
    let busy = false;

    const tiles = this.panel.rooms.map((room) => {
      const isCur = room.id === cur;
      const ic = icon(room.icon || 'mdi:home-outline', U(38), isCur ? ACCENT.primary : 'var(--text-2)');
      const badge = h('div', {
        style: {
          width: U(68), height: U(68), 'border-radius': U(18), 'flex-shrink': '0',
          display: 'flex', 'align-items': 'center', 'justify-content': 'center',
          background: isCur ? ACCENT.primary + '26' : 'var(--card-2)'
        }
      }, [ic]);

      const status = h('div', {
        style: {
          'font-size': U(18), 'font-weight': '800', 'margin-top': U(4), color: 'var(--text-2)',
          'white-space': 'nowrap', overflow: 'hidden', 'text-overflow': 'ellipsis'
        }
      });
      const paintStatus = () => {
        if (!room.climate || !st[room.climate]) {
          setText(status, room.caption || '');
          return;
        }
        const t = attrOf(st, room.climate, 'current_temperature', null);
        const md = modeDef(stateOf(st, room.climate, 'off'));
        setText(status, (t === null ? '--' : (Math.round(t * 10) / 10).toFixed(1)) + '°  ·  ' + md.name);
        setStyle(status, 'color', md.id === 'off' ? 'var(--text-2)' : md.color);
      };
      paintStatus();

      const text = h('div', { style: { 'min-width': '0', flex: '1 1 auto' } }, [
        h('div', {
          style: {
            'font-size': U(26), 'font-weight': '800', color: 'var(--text)', 'letter-spacing': '-0.01em',
            'white-space': 'nowrap', overflow: 'hidden', 'text-overflow': 'ellipsis'
          },
          text: room.name
        }),
        status,
        room.id === home
          ? h('div', { class: 'label', style: { 'font-size': U(12), 'margin-top': U(6) }, text: 'This panel' })
          : null
      ]);

      const tile = h('div', {
        style: {
          display: 'flex', 'align-items': 'center', gap: U(18), 'min-height': U(116),
          padding: U(16) + ' ' + U(20), 'border-radius': U(22),
          background: isCur ? ACCENT.primary + '14' : 'var(--card-2)',
          border: isCur ? '2px solid ' + ACCENT.primary : '1px solid var(--border)'
        }
      }, [badge, text]);

      tappable(tile, () => {
        if (busy) return;
        if (isCur) {
          this.closeSheet();
          return;
        }
        busy = true;
        // Light the tile up at once; the swap lands when the room's config
        // arrives, a moment later.
        setStyle(tile, 'border', '2px solid ' + ACCENT.primary);
        setStyle(tile, 'background', ACCENT.primary + '14');
        setStyle(status, 'color', 'var(--text-2)');
        setText(status, 'Opening…');
        this.panel.switchRoom(room.id).catch((e) => {
          busy = false;
          setStyle(tile, 'border', '1px solid var(--border)');
          setStyle(tile, 'background', 'var(--card-2)');
          paintStatus();
          setText(err, (e && e.message) || 'Could not open ' + room.name + '.');
        });
      }, { scale: 0.97 });
      return tile;
    });

    const body = h('div', { style: { display: 'flex', 'flex-direction': 'column', gap: U(12) } }, [
      h('div', {
        style: { display: 'grid', 'grid-template-columns': 'repeat(2, minmax(0, 1fr))', gap: U(14) }
      }, tiles),
      err,
      h('div', {
        style: { 'font-size': U(15), 'font-weight': '600', color: 'var(--text-3)', 'text-align': 'center' },
        text: 'The panel comes back to its own room when it goes to sleep. ' +
          'Press and hold the room name to reload the panel.'
      })
    ]);
    this.openSheet('Rooms', 'mdi:home-switch-outline', body);
  }
}

/* ==========================================================================
 * weather — pill + forecast sheet
 * ========================================================================== */
class WeatherSection extends Section {
  watches() {
    return [this.config.entity, this.config.outside];
  }

  build() {
    const ic = icon('mdi:weather-partly-cloudy', U(24), ACCENT.auto);
    const temp = h('div', {
      style: { 'font-size': U(19), 'font-weight': '800', 'letter-spacing': '-0.01em' }
    });
    const humIc = icon('mdi:water-percent', U(18), ACCENT.primary);
    const hum = h('div', { style: { 'font-size': U(15), 'font-weight': '700' } });
    const outIc = icon('mdi:home-roof', U(18), ACCENT.primary);
    const out = h('div', { style: { 'font-size': U(15), 'font-weight': '700' } });

    const kids = [
      h('div', { style: { display: 'flex', 'align-items': 'center', gap: U(5) } }, [ic, temp]),
      h('div', { class: 'sep' }),
      h('div', { style: { display: 'flex', 'align-items': 'center', gap: U(4) } }, [humIc, hum])
    ];
    if (this.config.outside) {
      kids.push(h('div', { class: 'sep' }));
      kids.push(h('div', { style: { display: 'flex', 'align-items': 'center', gap: U(4) } }, [outIc, out]));
    }

    const pill = h('div', { class: 'pill' }, kids);
    tappable(pill, () => this._openSheet());

    this._r = { ic: ic, temp: temp, hum: hum, out: out };
    return pill;
  }

  update(st) {
    const id = this.config.entity;
    const state = stateOf(st, id, null);
    if (state) this._r.ic.setAttribute('icon', weatherIcon(state));

    const t = attrOf(st, id, 'temperature', null);
    setText(this._r.temp, t === null ? '--°' : Math.round(t) + '°C');

    const hum = attrOf(st, id, 'humidity', null);
    setText(this._r.hum, hum === null ? '--%' : Math.round(hum) + '%');

    if (this.config.outside) {
      const o = stateOf(st, this.config.outside, null);
      const n = o === null ? NaN : parseFloat(o);
      setText(this._r.out, isNaN(n) ? '--°' : (n % 1 === 0 ? n : n.toFixed(1)) + '°C');
    }
  }

  _openSheet() {
    const st = this.states;
    const id = this.config.entity;

    const stat = (label, value) =>
      h('div', {
        style: {
          background: 'var(--card-2)', border: '1px solid var(--border)',
          'border-radius': U(16), padding: U(14) + ' ' + U(16), 'text-align': 'center'
        }
      }, [
        h('div', { class: 'label', style: { 'font-size': U(13) }, text: label }),
        h('div', {
          style: { 'font-size': U(26), 'font-weight': '800', 'margin-top': U(4), color: 'var(--text)' },
          text: value
        })
      ]);

    const num = (v, suffix, dp) => {
      if (v === null || v === undefined || isNaN(parseFloat(v))) return '--';
      const n = parseFloat(v);
      return (dp ? n.toFixed(dp) : Math.round(n)) + (suffix || '');
    };

    const grid = h('div', {
      style: { display: 'grid', 'grid-template-columns': 'repeat(4, 1fr)', gap: U(12) }
    }, [
      stat('HUMIDITY', num(attrOf(st, id, 'humidity', null), '%')),
      stat('WIND', num(attrOf(st, id, 'wind_speed', null), ' km/h')),
      stat('PRESSURE', num(attrOf(st, id, 'pressure', null), ' hPa')),
      stat('DEW POINT', num(attrOf(st, id, 'dew_point', null), '°', 1))
    ]);

    const forecast = h('div', {
      style: { display: 'grid', 'grid-template-columns': 'repeat(5, 1fr)', gap: U(12) }
    }, [
      h('div', {
        style: {
          'grid-column': 'span 5', 'text-align': 'center', padding: U(18),
          color: 'var(--text-2)', 'font-size': U(16), 'font-weight': '700'
        },
        text: 'Loading forecast…'
      })
    ]);

    this.openSheet(
      (attrOf(st, id, 'friendly_name', 'Weather')) + ' · ' + weatherLabel(stateOf(st, id, '')),
      weatherIcon(stateOf(st, id, null)),
      h('div', { style: { display: 'flex', 'flex-direction': 'column', gap: U(16) } }, [grid, forecast])
    );

    this._loadForecast(forecast);
  }

  _loadForecast(container) {
    const hass = this.panel.hass;
    if (!hass || !hass.callWS) return;
    const id = this.config.entity;

    hass
      .callWS({
        type: 'call_service',
        domain: 'weather',
        service: 'get_forecasts',
        service_data: { type: 'daily' },
        target: { entity_id: id },
        return_response: true
      })
      .then((res) => {
        const resp = res && res.response ? res.response[id] : null;
        const list = resp && resp.forecast ? resp.forecast : null;
        if (!list || !list.length) return;

        while (container.firstChild) container.removeChild(container.firstChild);
        const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

        list.slice(0, 5).forEach((day, idx) => {
          const d = new Date(day.datetime);
          container.appendChild(
            h('div', {
              style: {
                background: 'var(--card-2)', border: '1px solid var(--border)',
                'border-radius': U(16), padding: U(14), 'text-align': 'center',
                display: 'flex', 'flex-direction': 'column', 'align-items': 'center', gap: U(6)
              }
            }, [
              h('div', {
                class: 'label',
                style: { 'font-size': U(13) },
                text: idx === 0 ? 'TODAY' : DAYS[d.getDay()]
              }),
              icon(weatherIcon(day.condition), U(32), ACCENT.auto),
              h('div', {
                style: { 'font-size': U(22), 'font-weight': '800', color: 'var(--text)' },
                text: Math.round(day.temperature) + '°'
              }),
              h('div', {
                style: { 'font-size': U(16), 'font-weight': '700', color: 'var(--text-2)' },
                text: day.templow !== undefined && day.templow !== null ? Math.round(day.templow) + '°' : ''
              })
            ])
          );
        });
      })
      .catch(() => {});
  }
}

/* ==========================================================================
 * air — purifier pill + control sheet
 * ==========================================================================
 * `particles` lists which readings this unit actually reports. The office
 * Blueair only exposes PM2.5; the living room unit exposes all three. That is
 * config, not code — v6 hardcoded three tiles and silently fell back to the
 * living room's sensors on the office panel.
 */
const AIR_MODES = [
  { id: 'auto', name: 'AUTO', color: ACCENT.good },
  { id: 'night', name: 'NIGHT', color: ACCENT.good },
  { id: 'low', name: 'LOW', pct: 33, color: ACCENT.good },
  { id: 'medium', name: 'MED', pct: 66, color: ACCENT.good },
  { id: 'high', name: 'HIGH', pct: 100, color: ACCENT.good },
  { id: 'off', name: 'OFF', color: ACCENT.off }
];

class AirSection extends Section {
  watches() {
    const c = this.config;
    return [c.fan, c.pm25, c.pm1, c.pm10, c.filter, c.led, c.lock].filter(Boolean);
  }

  build() {
    const ic = icon('mdi:air-purifier', U(22), ACCENT.good);
    const val = h('div', { style: { 'font-size': U(17), 'font-weight': '800' } });
    const badge = h('div', {
      style: {
        padding: U(2) + ' ' + U(8), 'border-radius': U(10),
        'font-size': U(14), 'font-weight': '800', 'letter-spacing': '0.04em'
      }
    });

    const pill = h('div', { class: 'pill' }, [
      h('div', { style: { display: 'flex', 'align-items': 'center', gap: U(5) } }, [ic, val]),
      badge
    ]);
    tappable(pill, () => this._openSheet());

    const repaint = () => this._syncSheet(this.states);
    this._pMode = new Pending(4000, repaint);
    this._pLed = new Pending(4000, repaint);
    this._pLock = new Pending(4000, repaint);
    this._sheetRefs = null;

    this._r = { ic: ic, val: val, badge: badge };
    return pill;
  }

  _aq(pm) {
    const n = parseFloat(pm);
    if (isNaN(n)) return { text: '--', color: 'var(--text-2)' };
    if (n <= 12) return { text: 'EXCELLENT', color: ACCENT.good };
    if (n <= 35) return { text: 'MODERATE', color: ACCENT.warn };
    return { text: 'POOR', color: ACCENT.bad };
  }

  update(st) {
    const c = this.config;
    const on = stateOf(st, c.fan, 'off') === 'on';
    const preset = attrOf(st, c.fan, 'preset_mode', null);
    const pct = attrOf(st, c.fan, 'percentage', null);
    const pm = stateOf(st, c.pm25, '--');

    setStyle(this._r.ic, 'color', on ? ACCENT.good : ACCENT.off);
    setText(this._r.val, 'PM2.5 ' + pm);

    let label = 'OFF';
    if (on) label = preset ? String(preset).toUpperCase() : (pct ? Math.round(pct) + '%' : 'ON');
    setText(this._r.badge, label);

    const col = on ? ACCENT.good : ACCENT.off;
    setStyle(this._r.badge, 'color', col);
    setStyle(this._r.badge, 'background', col + '2E');
    setStyle(this._r.badge, 'border', '1px solid ' + col + '66');

    this._syncSheet(st);
  }

  _openSheet() {
    const st = this.states;
    const c = this.config;
    const particles = c.particles || ['pm25'];
    const LABELS = { pm1: 'PM1.0', pm25: 'PM2.5', pm10: 'PM10' };
    const aq = this._aq(stateOf(st, c.pm25, null));

    const tiles = particles
      .filter((p) => c[p])
      .map((p) =>
        h('div', {
          style: {
            background: 'var(--card-2)', border: '1px solid var(--border)',
            'border-radius': U(16), padding: U(16), 'text-align': 'center'
          }
        }, [
          h('div', { class: 'label', style: { 'font-size': U(13) }, text: LABELS[p] || p }),
          h('div', {
            style: {
              'font-size': U(30), 'font-weight': '800', 'margin-top': U(4),
              color: p === 'pm25' ? aq.color : 'var(--text)'
            },
            text: stateOf(st, c[p], '--') + ' µg/m³'
          })
        ])
      );

    if (c.filter) {
      const life = parseFloat(stateOf(st, c.filter, '0'));
      tiles.push(
        h('div', {
          style: {
            background: 'var(--card-2)', border: '1px solid var(--border)',
            'border-radius': U(16), padding: U(16), 'text-align': 'center'
          }
        }, [
          h('div', { class: 'label', style: { 'font-size': U(13) }, text: 'FILTER' }),
          h('div', {
            style: {
              'font-size': U(30), 'font-weight': '800', 'margin-top': U(4),
              color: life < 15 ? ACCENT.bad : 'var(--text)'
            },
            text: (isNaN(life) ? '--' : Math.round(life)) + '%'
          })
        ])
      );
    }

    const readings = h('div', {
      style: {
        display: 'grid',
        'grid-template-columns': 'repeat(' + Math.max(1, tiles.length) + ', 1fr)',
        gap: U(12)
      }
    }, tiles);

    const header = h('div', {
      style: { display: 'flex', 'align-items': 'center', 'justify-content': 'space-between' }
    }, [
      h('div', { class: 'label', text: 'Air quality' }),
      h('div', {
        style: {
          color: aq.color, background: aq.color + '22', border: '1px solid ' + aq.color + '66',
          padding: U(4) + ' ' + U(14), 'border-radius': U(14),
          'font-size': U(14), 'font-weight': '800'
        },
        text: aq.text
      })
    ]);

    // Live, like the climate sheet: the selection repaints on tap and follows
    // HA while the sheet is open. It used to close on every tap instead, which
    // hid the fact that nothing was repainted — and LOW/MED/HIGH could never
    // show as selected anyway, since only preset_mode was checked.
    const refs = {};
    refs.mode = choiceGroup(AIR_MODES, {
      cols: 6, height: 58, font: 17,
      onPick: (m) => {
        this._pMode.set(m.id);
        if (m.id === 'off') this.call('fan', 'turn_off', { entity_id: c.fan });
        else if (m.pct) this.call('fan', 'set_percentage', { entity_id: c.fan, percentage: m.pct });
        else this.call('fan', 'turn_on', { entity_id: c.fan, preset_mode: m.id });
        this.update(this.states);
      }
    });

    const toggles = [];
    if (c.led) {
      refs.led = toggleButton('Display LED', 'mdi:led-on', (on) => {
        this._pLed.set(on ? 'on' : 'off');
        this.call('light', on ? 'turn_on' : 'turn_off', { entity_id: c.led });
      });
      toggles.push(refs.led.el);
    }
    if (c.lock) {
      refs.lock = toggleButton('Child lock', 'mdi:lock', (on) => {
        this._pLock.set(on ? 'on' : 'off');
        this.call('switch', on ? 'turn_on' : 'turn_off', { entity_id: c.lock });
      });
      toggles.push(refs.lock.el);
    }

    const body = h('div', { style: { display: 'flex', 'flex-direction': 'column', gap: U(16) } }, [
      header,
      readings,
      h('div', { class: 'label', text: 'Fan mode' }),
      refs.mode.el,
      toggles.length
        ? h('div', { style: { display: 'grid', 'grid-template-columns': 'repeat(2, 1fr)', gap: U(10) } }, toggles)
        : null
    ]);

    this.openSheet(this.config.name || 'Air purifier', 'mdi:air-purifier', body, () => {
      if (this._sheetRefs === refs) this._sheetRefs = null;
    });
    this._sheetRefs = refs;
    this._syncSheet(this.states);
  }

  /** The selected mode: a preset if one is set, else the speed band, else off. */
  _fanMode(st) {
    const c = this.config;
    if (stateOf(st, c.fan, 'off') !== 'on') return 'off';
    const preset = attrOf(st, c.fan, 'preset_mode', null);
    if (preset) return String(preset).toLowerCase();
    const pct = parseFloat(attrOf(st, c.fan, 'percentage', NaN));
    if (isNaN(pct)) return null;
    // Band midpoints, because HA quantises to the unit's speed steps:
    // 33 comes back as 32.97, 66 as 65.93.
    return pct < 50 ? 'low' : pct < 83 ? 'medium' : 'high';
  }

  _syncSheet(st) {
    const r = this._sheetRefs;
    if (!r) return;
    const c = this.config;
    r.mode.set(this._pMode.get(this._fanMode(st)));
    if (r.led) r.led.set(this._pLed.get(stateOf(st, c.led, 'off')) === 'on');
    if (r.lock) r.lock.set(this._pLock.get(stateOf(st, c.lock, 'off')) === 'on');
  }

  destroy() {
    [this._pMode, this._pLed, this._pLock].forEach((p) => p.clear());
  }
}

/* ==========================================================================
 * scenes — segmented row with active-state detection
 * ==========================================================================
 * v6's three scene cards were visually identical whether or not the scene was
 * running. `match:` lets a scene declare what "active" looks like, so the panel
 * can show it — the way Crestron Home highlights the current scene.
 */
class ScenesSection extends Section {
  watches() {
    const ids = {};
    (this.config.items || []).forEach((item) => {
      (item.match || []).forEach((m) => {
        if (m.entity) ids[m.entity] = 1;
      });
    });
    return Object.keys(ids);
  }

  build() {
    const items = this.config.items || [];
    const row = h('div', {
      style: {
        display: 'grid',
        'grid-template-columns': 'repeat(' + Math.max(1, items.length) + ', 1fr)',
        gap: U(14),
        height: U(112),
        flex: '0 0 ' + U(112)
      }
    });

    this._r = { buttons: [] };
    // Which scene was just tapped. It lights up at once and stays lit until its
    // `match` holds — or for the hold, for scenes with no match to confirm.
    this._pScene = new Pending(3500, () => {
      const saver = this.panel._saver;
      if (!(saver && saver.visible)) this.update(this.states);
    });

    items.forEach((item, idx) => {
      const ic = icon(item.icon || 'mdi:palette', U(44), ACCENT.primary);
      const label = h('div', {
        style: {
          'font-size': U(18), 'font-weight': '900', 'letter-spacing': '0.1em',
          color: 'var(--text)'
        },
        text: item.name || ''
      });
      const btn = h('div', {
        class: 'card',
        style: {
          display: 'flex', 'flex-direction': 'column',
          'align-items': 'center', 'justify-content': 'center',
          gap: U(10), height: '100%'
        }
      }, [ic, label]);

      tappable(btn, () => {
        this._pScene.set(idx);
        this.update(this.states);
        runActions(this, item.actions);
      }, { scale: 0.96 });
      row.appendChild(btn);
      this._r.buttons.push({ el: btn, ic: ic, label: label, cfg: item });
    });

    return row;
  }

  update(st) {
    let forced = -1;
    if (this._pScene.active) {
      const p = this._pScene.value;
      if (this._r.buttons[p] && this._isActive(this._r.buttons[p].cfg, st)) this._pScene.clear();
      else forced = p;
    }
    this._r.buttons.forEach((b, i) => {
      const active = forced >= 0 ? i === forced : this._isActive(b.cfg, st);
      setStyle(b.el, 'background', active ? ACCENT.primary : 'var(--card)');
      setStyle(b.el, 'border-color', active ? ACCENT.primary : 'var(--border)');
      setStyle(b.ic, 'color', active ? '#FFFFFF' : ACCENT.primary);
      setStyle(b.label, 'color', active ? '#FFFFFF' : 'var(--text)');
    });
  }

  themeChanged() {
    this.update(this.states);
  }

  destroy() {
    if (this._pScene) this._pScene.clear();
  }

  _isActive(cfg, st) {
    const match = cfg.match;
    if (!match || !match.length) return false;
    for (let i = 0; i < match.length; i++) {
      const m = match[i];
      if (!m.entity) continue;
      const ent = st[m.entity];
      if (!ent) return false;
      if (m.state !== undefined && ent.state !== m.state) return false;
      if (m.attribute !== undefined) {
        const v = ent.attributes ? ent.attributes[m.attribute] : undefined;
        if (m.value !== undefined && String(v) !== String(m.value)) return false;
      }
    }
    return true;
  }
}

/* ==========================================================================
 * lights — list with per-light toggle and brightness
 * ==========================================================================
 * `scroll: true` turns the list into a momentum-scrolling column sized so a
 * partial row peeks at the bottom — the cue that tells you it scrolls on a
 * touch panel. That is how the living room's six fixtures fit where the office
 * has two.
 */
class LightsSection extends Section {
  watches() {
    return (this.config.items || []).map((i) => i.entity).filter(Boolean);
  }

  build() {
    const items = this.config.items || [];
    const scroll = !!this.config.scroll;

    // Two modes, chosen by config rather than by code:
    //   scroll: false  rows share the column and stretch to fill it. A room
    //                  with two lights gets two generous cards instead of v6's
    //                  ~200px of dead space under the last one.
    //   scroll: true   rows keep a fixed height and the column scrolls, so the
    //                  living room's six fixtures fit the same space. Sized so
    //                  a partial row peeks, which is the cue that it scrolls.
    const list = h('div', {
      class: scroll ? 'scroll' : '',
      style: { display: 'flex', 'flex-direction': 'column', gap: U(14), 'min-height': '0', flex: '1 1 0' }
    });

    this._r = { rows: [], scroll: scroll };

    items.forEach((item) => {
      const accent = item.accent || ACCENT.primary;

      const bulb = icon(item.icon || 'mdi:lightbulb-outline', U(30), ACCENT.off);
      const halo = h('div', {
        style: {
          width: U(56), height: U(56), 'border-radius': '50%',
          display: 'flex', 'align-items': 'center', 'justify-content': 'center',
          background: 'var(--card-2)', border: '1px solid var(--border)', 'flex-shrink': '0'
        }
      }, [bulb]);

      const name = h('div', {
        style: {
          'font-size': U(26), 'font-weight': '800',
          'letter-spacing': '-0.01em', color: 'var(--text)',
          'white-space': 'nowrap', overflow: 'hidden', 'text-overflow': 'ellipsis'
        },
        text: item.name || item.entity
      });

      const left = h('div', {
        style: { display: 'flex', 'align-items': 'center', gap: U(16), 'min-width': '0' }
      }, [halo, name]);

      // Optional colour/effect shortcut into HA's own more-info dialog.
      if (item.color) {
        const pal = h('div', {
          style: {
            width: U(40), height: U(40), 'border-radius': '50%',
            background: 'var(--card-2)', border: '1px solid var(--border)',
            display: 'flex', 'align-items': 'center', 'justify-content': 'center', 'flex-shrink': '0'
          }
        }, [icon('mdi:palette-outline', U(22), ACCENT.auto)]);
        tappable(pal, () => this.panel.moreInfo(item.entity), { scale: 0.88 });
        left.appendChild(pal);
      }

      const readout = h('div', {
        style: {
          'font-size': U(22), 'font-weight': '800', color: ACCENT.off,
          'text-align': 'right', 'flex-shrink': '0'
        }
      });

      const head = h('div', {
        style: {
          display: 'flex', 'align-items': 'center',
          'justify-content': 'space-between', gap: U(12)
        }
      }, [left, readout]);

      const slider = h('input', { type: 'range', min: '0', max: '100', class: 'slider' });
      slider.style.setProperty('--thumb', accent);

      const row = {
        el: null, bulb: bulb, halo: halo, readout: readout, slider: slider, cfg: item, hold: 0,
        lastPct: 100,
        // on/off as last tapped, held until the bulb reports it
        pOn: new Pending(2500, () => {
          const saver = this.panel._saver;
          if (!(saver && saver.visible)) this.update(this.states);
        })
      };

      // Tapping the header row (but not the palette button) toggles the light.
      // Explicit on/off from what the row shows, rather than light.toggle, so a
      // quick second tap undoes the first even before HA has caught up.
      tappable(head, () => {
        const ent = this.states[item.entity];
        const on = row.pOn.get(ent ? ent.state === 'on' : false);
        row.pOn.set(!on);
        this.call('light', on ? 'turn_off' : 'turn_on', { entity_id: item.entity });
        this.update(this.states);
      }, { scale: 0.99 });

      // Optimistic: paint the new value immediately, then call the service, and
      // ignore inbound echoes briefly so the slider does not snap backwards
      // while HA and the bulb catch up.
      slider.addEventListener('input', (ev) => {
        ev.stopPropagation();
        row.hold = Date.now() + 900;
        this._paintLevel(row, parseInt(slider.value, 10), true);
      });
      slider.addEventListener('change', (ev) => {
        ev.stopPropagation();
        const v = parseInt(slider.value, 10);
        row.hold = Date.now() + 900;
        row.pOn.set(v > 1);
        if (v <= 1) this.call('light', 'turn_off', { entity_id: item.entity });
        else this.call('light', 'turn_on', { entity_id: item.entity, brightness_pct: v });
      });
      // Keep drags from reaching the scroll container or the card beneath.
      slider.addEventListener('pointerdown', (ev) => ev.stopPropagation());
      slider.addEventListener('touchstart', (ev) => ev.stopPropagation(), { passive: true });

      const el = card([head, slider], {
        gap: U(18),
        'justify-content': 'center',
        // Fixed height when scrolling; otherwise share the column, floored so a
        // long list never squeezes rows below a comfortable touch target.
        flex: scroll ? '0 0 auto' : '1 1 0',
        'min-height': U(126)
      });
      row.el = el;
      list.appendChild(el);
      this._r.rows.push(row);
    });

    return list;
  }

  update(st) {
    const now = Date.now();
    this._r.rows.forEach((row) => {
      if (row.hold > now) return; // user is driving this slider right now
      const ent = st[row.cfg.entity];
      const on = !!row.pOn.get(ent ? ent.state === 'on' : false);
      const bright = ent && ent.attributes ? ent.attributes.brightness : null;
      const reported = ent && ent.state === 'on' ? (bright ? Math.round((bright / 255) * 100) : 100) : 0;
      if (reported > 0) row.lastPct = reported;
      // Turning on optimistically: show the level it will most likely come
      // back at (HA restores the last brightness), not 0%.
      const pct = on ? (reported > 0 ? reported : row.lastPct) : 0;
      if (row.slider.value !== String(pct)) row.slider.value = String(pct);
      this._paintLevel(row, pct, on, ent);
    });
  }

  themeChanged() {
    this.update(this.states);
  }

  destroy() {
    this._r.rows.forEach((row) => row.pOn.clear());
  }

  _paintLevel(row, pct, on, ent) {
    const accent = row.cfg.accent || ACCENT.primary;
    const lit = on && pct > 0;
    const col = lit ? accent : ACCENT.off;

    let text = lit ? pct + '%' : 'OFF';
    // Nanoleaf-style fixtures surface the running effect alongside the level.
    // Many lights report effect "off"/"none" to mean "no effect" — showing that
    // reads as "off · 75%", which is nonsense on a lamp that is clearly on.
    if (lit && ent && ent.attributes && ent.attributes.effect) {
      const fx = String(ent.attributes.effect);
      if (['off', 'none', 'solid', ''].indexOf(fx.toLowerCase()) === -1) {
        text = fx + ' • ' + pct + '%';
      }
    }

    setText(row.readout, text);
    setStyle(row.readout, 'color', col);
    setStyle(row.bulb, 'color', col);
    setStyle(row.halo, 'background', lit ? accent + '2E' : 'var(--card-2)');
    setStyle(row.halo, 'border', lit ? '1px solid ' + accent + '66' : '1px solid var(--border)');
    row.slider.style.setProperty('--thumb', col);
  }
}

/* ==========================================================================
 * climate
 * ==========================================================================
 * Design notes, because this replaced two earlier attempts:
 *
 * v6 spent the whole right column on a permanently-visible 10-button wall
 * (6 modes + 4 fan speeds). The first V7 pass replaced it with an SVG arc dial
 * — which looked the part but could not be touched, so it spent ~236x236px
 * saying one number the hero text already said, and left dead space below.
 *
 * This version gives the space to the only two things you actually do at a
 * wall panel: read the room temperature, and change the target.
 *
 *   ROOM TEMPERATURE            [COOLING]   <- label + live action badge
 *          23.4°                            <- hero, glanceable at ~3m
 *   [   -   ] [ TARGET 23.0° ] [   +   ]    <- 168x146px targets (~20x17mm)
 *   16° |------------o---------| 30°        <- drag/tap to set; also shows
 *                                              where the room sits vs target
 *   [COOL]    [FAN AUTO]    [VANE]          <- chips open the detail sheet
 *
 * The range track does the arc's old job — placing the target within the
 * range — but is draggable, so the pixels earn their keep. A horizontal track
 * is also far easier to hit accurately than an arc.
 *
 * Deliberately NOT on this card (all moved into the sheet or removed):
 *   - outdoor temp: already in the header weather pill, was duplicated here
 *   - system power: not a glanceable value; lives in the sheet
 *   - i-see: was mislabelled as occupancy. See _openSheet().
 */
/*
 * HVAC_MODES, FAN_SPEEDS and NO_SETPOINT live in panel-base.js, shared with
 * the scheduler.
 *
 * Every control on this card and its sheet paints optimistically: a tap
 * repaints at once and holds that value (Pending) until the unit reports it.
 * The Mitsubishi heads take a second or more to echo through ESPHome, and the
 * sheet used to be drawn once at open and never repainted — tap LOW and AUTO
 * stayed lit until the sheet was reopened.
 */
const CLIMATE_HOLD_MS = 6000;

/**
 * Vane positions come through as arrow glyphs (↑↑, ↑, —, ↓, ↓↓) plus AUTO and
 * SWING. The glyphs are clearer than any wording, so keep them; just guard the
 * empty case and normalise the word options.
 */
function vaneLabel(v) {
  if (v === null || v === undefined || v === '') return '--';
  const s = String(v);
  return /^[a-z]+$/i.test(s) ? s.toUpperCase() : s;
}

class ClimateSection extends Section {
  watches() {
    const c = this.config;
    // power / isee are read once when the sheet opens. night_mode is watched
    // so its toggle repaints while the sheet is up; the schedule automations
    // so the chip and the list's switches follow them.
    const ids = [c.entity, c.vane, c.night_mode].filter(Boolean);
    return this._sched ? ids.concat(this._sched.store.entityIds()) : ids;
  }

  build() {
    const c = this.config;
    this._min = c.min === undefined ? 16 : c.min;
    this._max = c.max === undefined ? 30 : c.max;
    this._step = c.step === undefined ? 0.5 : c.step;

    // Setpoint, mode, fan, vane and night mode each hold the user's last
    // request until the unit reports it back (see CLIMATE_HOLD_MS).
    const repaint = () => this._repaint();
    this._pTemp = new Pending(CLIMATE_HOLD_MS, repaint);
    this._pMode = new Pending(CLIMATE_HOLD_MS, repaint);
    this._pFan = new Pending(CLIMATE_HOLD_MS, repaint);
    this._pVane = new Pending(CLIMATE_HOLD_MS, repaint);
    this._pNight = new Pending(CLIMATE_HOLD_MS, repaint);
    this._sheetRefs = null;

    // Schedules are on unless a room opts out; reached from the climate sheet.
    // They need the panel's HA user to be an admin (they are automations); see
    // panel-schedule.js.
    this._sched = c.schedules === false ? null : new ScheduleUI(
      this,
      () => this.panel.rewatch(),
      () => this._openSheet()
    );

    // ---- row 1: label + live action badge --------------------------------
    const badgeIcon = icon('mdi:snowflake', U(16), ACCENT.cool);
    const badgeText = h('span', {
      style: { 'font-size': U(15), 'font-weight': '800', 'letter-spacing': '0.05em', 'line-height': '1' }
    });
    const badge = h('div', {
      style: {
        padding: U(6) + ' ' + U(14), 'border-radius': U(16),
        display: 'inline-flex', 'align-items': 'center', gap: U(6)
      }
    }, [badgeIcon, badgeText]);

    const topRow = h('div', {
      style: { display: 'flex', 'align-items': 'center', 'justify-content': 'space-between' }
    }, [h('div', { class: 'label', text: 'Room temperature' }), badge]);

    // ---- row 2: hero current temperature ---------------------------------
    const heroVal = h('span', {
      style: {
        'font-size': U(132), 'font-weight': '700', 'line-height': '1',
        'letter-spacing': '-0.04em', color: 'var(--text)',
        'font-variant-numeric': 'tabular-nums'
      }
    });
    const heroUnit = h('span', {
      style: { 'font-size': U(38), 'font-weight': '600', color: 'var(--text-2)', 'margin-top': U(14) }
    }, [document.createTextNode('°C')]);
    // Inner row aligns the °C superscript to the top of the digits; the outer
    // box then centres that row in whatever vertical slack the card has, so
    // spare space is shared above and below rather than all landing underneath.
    const heroRow = h('div', {
      style: { display: 'flex', 'align-items': 'flex-start', 'justify-content': 'center', gap: U(4) }
    }, [heroVal, heroUnit]);
    // Ambient wash behind the hero, tinted by the active mode. It gives the
    // card a focal point and makes the mode readable from across the room
    // before you've read any text — cool reads blue, heat reads red. Repainting
    // it is one background-image write when the mode changes; it never animates.
    const hero = h('div', {
      style: {
        display: 'flex', 'align-items': 'center', 'justify-content': 'center',
        flex: '1 1 auto', 'min-height': '0', 'border-radius': U(20),
        transition: 'background-image 0.5s ease'
      }
    }, [heroRow]);
    // Tapping the big number opens the detail sheet — a large, obvious target.
    tappable(hero, () => this._openSheet(), { scale: 0.97 });

    // ---- row 3: -  TARGET  + ---------------------------------------------
    // ~168x146px on the TSS-770, roughly 20x17mm. The previous 84px circles
    // were about 10mm, which is the floor for a fingertip, not a comfortable
    // target on a wall panel you reach for without looking.
    const mkStep = (dir, iconName) => {
      const ic = icon(iconName, U(58), 'var(--text)');
      const btn = h('div', {
        style: {
          flex: '0 0 ' + U(176), height: U(168),
          'border-radius': U(24),
          background: 'var(--card-2)', border: '1.5px solid var(--border-2)',
          display: 'flex', 'align-items': 'center', 'justify-content': 'center'
        }
      }, [ic]);
      // Reads live target on every tap, so rapid presses accumulate instead of
      // all sending the same render-time value (the v6 bug, AUDIT.md §A1 #4).
      tappable(btn, () => this._step_(dir), { scale: 0.94, guard: 110 });
      return { el: btn, ic: ic };
    };

    const minus = mkStep(-1, 'mdi:minus');
    const plus = mkStep(1, 'mdi:plus');

    const setVal = h('div', {
      style: {
        'font-size': U(60), 'font-weight': '800', color: 'var(--text)',
        'font-variant-numeric': 'tabular-nums', 'line-height': '1'
      }
    });
    const setLbl = h('div', {
      class: 'label', style: { 'font-size': U(14), 'margin-top': U(10) }
    });
    const setBlock = h('div', {
      style: {
        flex: '1 1 auto', height: U(168), 'border-radius': U(24),
        display: 'flex', 'flex-direction': 'column',
        'align-items': 'center', 'justify-content': 'center',
        background: 'var(--card-2)', border: '1.5px solid var(--border)',
        transition: 'border-color 0.4s ease'
      }
    }, [setVal, setLbl]);

    const stepRow = h('div', {
      style: { display: 'flex', 'align-items': 'center', gap: U(14), width: '100%' }
    }, [minus.el, setBlock, plus.el]);

    // ---- row 4: draggable range, with a room-temp marker ------------------
    const slider = h('input', { type: 'range', class: 'slider temp' });
    slider.min = String(this._min);
    slider.max = String(this._max);
    slider.step = String(this._step);

    slider.addEventListener('input', (ev) => {
      ev.stopPropagation();
      const v = parseFloat(slider.value);
      this._pTemp.set(v);
      this._paintSetpoint(v, this._mode(this.states));
    });
    slider.addEventListener('change', (ev) => {
      ev.stopPropagation();
      const v = parseFloat(slider.value);
      this._pTemp.set(v);
      this.call('climate', 'set_temperature', { entity_id: c.entity, temperature: v });
    });
    // Keep drags off the card beneath.
    slider.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    slider.addEventListener('touchstart', (ev) => ev.stopPropagation(), { passive: true });

    // Marker showing where the room actually is on the same scale. Inset by
    // half a thumb width so it lines up with the thumb's centre travel.
    const roomPip = h('div', {
      style: {
        position: 'absolute', top: '50%', width: U(4), height: U(22),
        'border-radius': U(2), background: 'var(--text-2)',
        transform: 'translate(-50%, -50%)', 'pointer-events': 'none',
        transition: 'left 0.4s ease', opacity: '0.75'
      }
    });
    const pipTrack = h('div', {
      style: {
        position: 'absolute', left: U(19), right: U(19), top: '0', bottom: '0',
        'pointer-events': 'none'
      }
    }, [roomPip]);

    const sliderWrap = h('div', {
      style: { position: 'relative', flex: '1 1 auto', display: 'flex', 'align-items': 'center' }
    }, [slider, pipTrack]);

    const endLbl = (t) =>
      h('div', {
        style: {
          'font-size': U(15), 'font-weight': '800', color: 'var(--text-3)',
          'flex-shrink': '0', width: U(34)
        },
        text: t
      });

    const rangeRow = h('div', {
      style: { display: 'flex', 'align-items': 'center', gap: U(12), width: '100%' }
    }, [
      endLbl(this._min + '°'),
      sliderWrap,
      h('div', { style: { width: U(34), 'text-align': 'right' } }, [endLbl(this._max + '°')])
    ]);

    // ---- row 5: chips ----------------------------------------------------
    const mkChip = (iconName, onTap) => {
      const ic = icon(iconName, U(22), 'var(--text-2)');
      const txt = h('div', { style: { 'font-size': U(17), 'font-weight': '800' } });
      const chip = h('div', {
        style: {
          flex: '1 1 0', display: 'flex', 'align-items': 'center', 'justify-content': 'center',
          gap: U(8), height: U(66), 'border-radius': U(18),
          background: 'var(--card-2)', border: '1px solid var(--border)'
        }
      }, [ic, txt]);
      tappable(chip, onTap, { scale: 0.95 });
      return { el: chip, ic: ic, txt: txt };
    };

    const modeChip = mkChip('mdi:snowflake', () => this._openSheet());
    const fanChip = mkChip('mdi:fan', () => this._openSheet());
    const chips = [modeChip.el, fanChip.el];

    let vaneChip = null;
    if (c.vane) {
      vaneChip = mkChip('mdi:arrow-oscillating', () => this._openSheet());
      chips.push(vaneChip.el);
    }
    const chipRow = h('div', {
      style: { display: 'flex', gap: U(12), width: '100%' }
    }, chips);

    const root = card([topRow, hero, stepRow, rangeRow, chipRow], {
      gap: U(16), height: '100%', padding: U(20) + ' ' + U(24)
    });

    this._r = {
      badge: badge, badgeIcon: badgeIcon, badgeText: badgeText,
      hero: hero, heroVal: heroVal, heroUnit: heroUnit,
      setVal: setVal, setLbl: setLbl, setBlock: setBlock,
      minus: minus, plus: plus,
      slider: slider, roomPip: roomPip, rangeRow: rangeRow,
      modeChip: modeChip, fanChip: fanChip, vaneChip: vaneChip
    };
    return root;
  }

  destroy() {
    [this._pTemp, this._pMode, this._pFan, this._pVane, this._pNight].forEach((p) => {
      if (p) p.clear();
    });
    if (this._sched) this._sched.destroy();
  }

  /** A hold lapsed: repaint from HA's state — unless the saver is up. */
  _repaint() {
    const saver = this.panel._saver;
    if (saver && saver.visible) return;
    this.update(this.states);
  }

  /* -- state helpers -- */

  _target(st) {
    return parseFloat(this._pTemp.get(this._reportedTarget(st)));
  }

  _reportedTarget(st) {
    const t = attrOf(st, this.config.entity, 'temperature', null);
    if (t !== null && !isNaN(parseFloat(t))) return parseFloat(t);
    const lo = attrOf(st, this.config.entity, 'target_temp_low', null);
    if (lo !== null && !isNaN(parseFloat(lo))) return parseFloat(lo);
    const cur = attrOf(st, this.config.entity, 'current_temperature', null);
    return cur === null ? 21.5 : parseFloat(cur);
  }

  /** The mode to show: the one just tapped, until the unit confirms it. */
  _mode(st) {
    return this._pMode.get(stateOf(st, this.config.entity, 'off'));
  }

  _step_(dir) {
    const st = this.states;
    const next = clamp(this._target(st) + dir * this._step, this._min, this._max);
    this._pTemp.set(next);
    this._paintSetpoint(next, this._mode(st));
    this.call('climate', 'set_temperature', { entity_id: this.config.entity, temperature: next });
  }

  update(st) {
    const c = this.config;
    const ent = st[c.entity];
    // What the user last asked for wins until the unit confirms it.
    const mode = this._pMode.get(ent ? ent.state : 'off');
    const md = modeDef(mode);

    // hero + ambient mode wash
    const cur = attrOf(st, c.entity, 'current_temperature', null);
    setText(this._r.heroVal, cur === null ? '--' : (Math.round(cur * 10) / 10).toFixed(1));
    setStyle(
      this._r.hero,
      'background-image',
      mode === 'off'
        ? 'none'
        : 'radial-gradient(ellipse 70% 80% at 50% 55%, ' + md.color + '1F 0%, transparent 70%)'
    );
    setStyle(this._r.setBlock, 'border-color', mode === 'off' ? 'var(--border)' : md.color + '4D');

    // action badge. While a mode change is in flight, hvac_action still
    // describes the old mode — say what is happening instead.
    const action = attrOf(st, c.entity, 'hvac_action', 'idle');
    let label;
    if (this._pMode.active) label = mode === 'off' ? 'TURNING OFF…' : 'SWITCHING TO ' + md.name + '…';
    else if (mode === 'off') label = 'SYSTEM OFF';
    else if (action === 'cooling' || action === 'heating') label = String(action).toUpperCase();
    else if (action === 'idle') label = 'IDLE · AT TARGET';
    else label = mode.toUpperCase() + ' ACTIVE';
    setText(this._r.badgeText, label);
    setStyle(this._r.badgeText, 'color', md.color);
    setStyle(this._r.badge, 'background', md.color + '24');
    setStyle(this._r.badge, 'border', '1px solid ' + md.color + '55');
    this._r.badgeIcon.setAttribute('icon', md.icon);
    setStyle(this._r.badgeIcon, 'color', md.color);

    // setpoint + range
    this._paintSetpoint(this._target(st), mode);

    // room-temp marker on the range track
    if (cur === null) {
      setStyle(this._r.roomPip, 'opacity', '0');
    } else {
      const ratio = clamp((cur - this._min) / (this._max - this._min), 0, 1);
      setStyle(this._r.roomPip, 'opacity', '0.75');
      setStyle(this._r.roomPip, 'left', (ratio * 100).toFixed(2) + '%');
    }

    // chips
    setText(this._r.modeChip.txt, md.name);
    setStyle(this._r.modeChip.txt, 'color', md.color);
    setStyle(this._r.modeChip.el, 'border', '1px solid ' + md.color + '55');
    setStyle(this._r.modeChip.el, 'background', md.color + '1F');
    this._r.modeChip.ic.setAttribute('icon', md.icon);
    setStyle(this._r.modeChip.ic, 'color', md.color);

    const fan = this._pFan.get(String(attrOf(st, c.entity, 'fan_mode', 'auto')).toLowerCase());
    const fanDef = FAN_SPEEDS.filter((f) => f.id === fan)[0];
    setText(this._r.fanChip.txt, 'FAN ' + (fanDef ? fanDef.name : String(fan).toUpperCase()));
    setStyle(this._r.fanChip.txt, 'color', 'var(--text)');

    const vane = c.vane ? this._pVane.get(stateOf(st, c.vane, null)) : null;
    if (this._r.vaneChip) {
      setText(this._r.vaneChip.txt, 'VANE ' + vaneLabel(vane));
      setStyle(this._r.vaneChip.txt, 'color', 'var(--text)');
    }

    this._syncSheet(st, mode, fan, vane);

    if (this._sched) this._sched.sync(st);
  }

  themeChanged() {
    this.update(this.states);
  }

  _paintSetpoint(target, mode) {
    const disabled = NO_SETPOINT.indexOf(mode) !== -1;

    let text;
    if (mode === 'off') text = 'OFF';
    else if (mode === 'auto') text = 'AUTO';
    else if (mode === 'fan_only') text = 'FAN';
    else text = (target % 1 === 0 ? target : target.toFixed(1)) + '°';

    setText(this._r.setVal, text);
    setStyle(this._r.setVal, 'font-size', disabled ? U(40) : U(54));
    setText(
      this._r.setLbl,
      mode === 'off' ? 'System off' : mode === 'auto' ? 'Auto mode' : mode === 'fan_only' ? 'Fan mode' : 'Target'
    );

    [this._r.minus.el, this._r.plus.el].forEach((b) => {
      setStyle(b, 'opacity', disabled ? '0.25' : '1');
      setStyle(b, 'pointer-events', disabled ? 'none' : 'auto');
    });

    // The range row is meaningless without a setpoint — hide it rather than
    // show a dead control.
    setStyle(this._r.rangeRow, 'opacity', disabled ? '0' : '1');
    setStyle(this._r.rangeRow, 'pointer-events', disabled ? 'none' : 'auto');

    // getRootNode(), not document: inside a shadow root document.activeElement
    // is the host, so the old check never matched and could fight a drag.
    if (this._r.slider.getRootNode().activeElement !== this._r.slider) {
      const v = String(clamp(target, this._min, this._max));
      if (this._r.slider.value !== v) this._r.slider.value = v;
    }
    this._r.slider.style.setProperty('--thumb', disabled ? ACCENT.off : ACCENT.primary);
  }

  /* -- control sheet -- */

  /**
   * Every control here repaints in place: optimistically on tap, then from
   * HA state via _syncSheet() for as long as the sheet is open. Refs are
   * dropped when the sheet closes or is replaced.
   */
  _openSheet() {
    const st = this.states;
    const c = this.config;
    const ent = c.entity;

    const grid = (cols, kids) =>
      h('div', { style: { display: 'grid', 'grid-template-columns': 'repeat(' + cols + ', minmax(0, 1fr))', gap: U(12) } }, kids);

    const refs = {};

    refs.mode = choiceGroup(HVAC_MODES, {
      cols: 3, height: 66, font: 19,
      onPick: (m) => {
        this._pMode.set(m.id);
        this.call('climate', 'set_hvac_mode', { entity_id: ent, hvac_mode: m.id });
        this.update(this.states);
      }
    });

    refs.fan = choiceGroup(FAN_SPEEDS, {
      cols: 4, height: 60, look: 'ink',
      onPick: (f) => {
        this._pFan.set(f.id);
        this.call('climate', 'set_fan_mode', { entity_id: ent, fan_mode: f.id });
        this.update(this.states);
      }
    });

    const kids = [h('div', { class: 'label', text: 'System mode' }), refs.mode.el,
                  h('div', { class: 'label', text: 'Fan speed' }), refs.fan.el];

    if (c.vane) {
      const vaneEnt = st[c.vane];
      const opts = (vaneEnt && vaneEnt.attributes && vaneEnt.attributes.options) || [];
      if (opts.length) {
        refs.vane = choiceGroup(opts.map((o) => ({ id: o, name: vaneLabel(o) })), {
          cols: Math.min(opts.length, 7), height: 60, look: 'tint',
          onPick: (o) => {
            this._pVane.set(o.id);
            this.call('select', 'select_option', { entity_id: c.vane, option: o.id });
            this.update(this.states);
          }
        });
        kids.push(h('div', { class: 'label', text: 'Vane position' }));
        kids.push(refs.vane.el);
      }
    }

    const options = [];
    if (c.night_mode) {
      refs.night = toggleButton('Night mode', 'mdi:weather-night', (on) => {
        this._pNight.set(on ? 'on' : 'off');
        this.call('switch', on ? 'turn_on' : 'turn_off', { entity_id: c.night_mode });
      });
      options.push(refs.night.el);
    }
    if (this._sched) {
      // How many exist comes free from HA's state list — no config fetch.
      const n = this._sched.store.scan(st).length;
      const sb = h('button', {
        class: 'btn',
        style: { height: U(60), 'font-size': U(17), gap: U(10), color: 'var(--text)' }
      }, [
        icon('mdi:calendar-clock', U(22), ACCENT.primary),
        h('span', { text: 'Schedules' }),
        n ? h('span', {
          style: {
            'min-width': U(26), height: U(26), padding: '0 ' + U(8), 'border-radius': U(13),
            background: ACCENT.primary + '26', color: ACCENT.primary, 'font-size': U(15),
            display: 'inline-flex', 'align-items': 'center', 'justify-content': 'center'
          },
          text: String(n)
        }) : null
      ]);
      tappable(sb, () => this._sched.openList(), { scale: 0.95 });
      options.push(sb);
    }
    if (options.length) {
      kids.push(h('div', { class: 'label', text: 'Options' }));
      kids.push(grid(2, options));
    }

    // ---- diagnostics: read-only values that do not belong on the main card --
    const diag = [];

    if (c.power) {
      const p = parseFloat(stateOf(st, c.power, 'NaN'));
      diag.push(this._diagRow(
        'mdi:flash', 'System power',
        isNaN(p) ? '--' : Math.round(p) + ' W',
        'Whole-system compressor draw (multi-split — reported by the living room head)'
      ));
    }

    if (c.isee) {
      // i-see is Mitsubishi's 3D infrared sensor: it scans the room's
      // temperature distribution and steers airflow toward hot/cold spots.
      // It is a unit feature, not an occupancy sensor — an earlier revision of
      // this card showed it as "PRESENT / CLEAR", which was wrong.
      // HA exposes it read-only (binary_sensor, no switch), so it cannot be
      // toggled from here; enable it on the unit/remote.
      const on = stateOf(st, c.isee, 'off') === 'on';
      diag.push(this._diagRow(
        'mdi:radar', 'i-see sensor',
        on ? 'ACTIVE' : 'INACTIVE',
        'Infrared room scan steering airflow to hot/cold spots. Read-only — set on the unit.',
        on ? ACCENT.good : null
      ));
    }

    if (diag.length) {
      kids.push(h('div', { class: 'label', text: 'Diagnostics' }));
      kids.push(h('div', { style: { display: 'flex', 'flex-direction': 'column', gap: U(10) } }, diag));
    }

    this.openSheet(
      this.config.name || 'Climate',
      'mdi:hvac',
      h('div', { style: { display: 'flex', 'flex-direction': 'column', gap: U(14) } }, kids),
      () => {
        if (this._sheetRefs === refs) this._sheetRefs = null;
      }
    );
    this._sheetRefs = refs;
    this.update(this.states);
  }

  /** Repaint an open sheet's selections. Cheap: a handful of style writes. */
  _syncSheet(st, mode, fan, vane) {
    const r = this._sheetRefs;
    if (!r) return;
    r.mode.set(mode);
    r.fan.set(fan);
    if (r.vane) r.vane.set(vane);
    if (r.night) r.night.set(this._pNight.get(stateOf(st, this.config.night_mode, 'off')) === 'on');
  }

  _diagRow(iconName, label, value, note, valueColor) {
    return h('div', {
      style: {
        display: 'flex', 'align-items': 'center', gap: U(14),
        background: 'var(--card-2)', border: '1px solid var(--border)',
        'border-radius': U(16), padding: U(14) + ' ' + U(18)
      }
    }, [
      icon(iconName, U(24), 'var(--text-2)'),
      h('div', { style: { flex: '1 1 auto', 'min-width': '0' } }, [
        h('div', { style: { 'font-size': U(18), 'font-weight': '800', color: 'var(--text)' }, text: label }),
        h('div', {
          style: { 'font-size': U(14), 'font-weight': '600', color: 'var(--text-3)', 'margin-top': U(2) },
          text: note
        })
      ]),
      h('div', {
        style: {
          'font-size': U(20), 'font-weight': '800', 'flex-shrink': '0',
          color: valueColor || 'var(--text)'
        },
        text: value
      })
    ]);
  }
}

/* ==========================================================================
 * media — transport bar that collapses when nothing is playing
 * ==========================================================================
 * `hide_when_idle` returns ~80px to the room when the player is off, instead
 * of v6's permanently-reserved strip.
 */
class MediaSection extends Section {
  watches() {
    return (this.config.entities || [this.config.entity]).filter(Boolean);
  }

  _active(st) {
    const list = this.config.entities || [this.config.entity];
    for (let i = 0; i < list.length; i++) {
      const e = st[list[i]];
      if (e && e.state !== 'unavailable' && e.state !== 'off' && e.state !== 'idle') return e;
    }
    const first = st[list[0]];
    return first || null;
  }

  build() {
    const art = h('img', {
      style: { width: '100%', height: '100%', 'object-fit': 'cover', display: 'none' }
    });
    const artFallback = icon('mdi:television-play', U(28), ACCENT.primary);
    const artBox = h('div', {
      style: {
        width: U(54), height: U(54), 'border-radius': U(12), overflow: 'hidden',
        display: 'flex', 'align-items': 'center', 'justify-content': 'center',
        'flex-shrink': '0', background: 'var(--card-2)', border: '1px solid var(--border)'
      }
    }, [art, artFallback]);
    art.addEventListener('error', () => {
      art.style.display = 'none';
      artFallback.style.display = '';
    });

    const title = h('div', {
      style: {
        'font-size': U(20), 'font-weight': '800', color: 'var(--text)',
        'white-space': 'nowrap', overflow: 'hidden', 'text-overflow': 'ellipsis',
        'line-height': '1.2', 'letter-spacing': '-0.01em'
      }
    });
    const sub = h('div', {
      style: {
        'font-size': U(16), 'font-weight': '700', color: 'var(--text-2)',
        'white-space': 'nowrap', overflow: 'hidden', 'text-overflow': 'ellipsis',
        'line-height': '1.2', 'margin-top': U(2)
      }
    });

    const info = h('div', {
      style: { display: 'flex', 'align-items': 'center', gap: U(14), flex: '1.3 1 0', 'min-width': '0' }
    }, [artBox, h('div', { style: { 'min-width': '0' } }, [title, sub])]);

    const mkBtn = (iconName, size, service) => {
      const ic = icon(iconName, size, 'var(--text)');
      const btn = h('div', {
        style: { display: 'flex', 'align-items': 'center', 'justify-content': 'center', padding: U(10) }
      }, [ic]);
      tappable(btn, () => this._send(service), { scale: 0.88, guard: 250 });
      return { el: btn, ic: ic };
    };

    const prev = mkBtn('mdi:skip-previous', U(28), 'media_previous_track');
    const next = mkBtn('mdi:skip-next', U(28), 'media_next_track');

    const playIcon = icon('mdi:play', U(26), 'var(--card)');
    const play = h('div', {
      style: {
        width: U(48), height: U(48), 'border-radius': '50%', background: 'var(--text)',
        display: 'flex', 'align-items': 'center', 'justify-content': 'center',
        'box-shadow': '0 ' + U(3) + ' ' + U(10) + ' rgba(0,0,0,0.25)', 'flex-shrink': '0'
      }
    }, [playIcon]);
    tappable(play, () => {
      const ent = this._active(this.states);
      if (!ent) return;
      // Flip the icon now; Plex can take a couple of seconds to report.
      this._pPlay.set(this._pPlay.get(ent.state === 'playing' ? 'playing' : 'paused') === 'playing' ? 'paused' : 'playing');
      this._send('media_play_pause');
      this.update(this.states);
    }, { scale: 0.88, guard: 250 });

    const pos = h('div', {
      style: { 'font-size': U(14), 'font-weight': '800', color: 'var(--text-2)', width: U(46), 'text-align': 'right' }
    });
    const dur = h('div', {
      style: { 'font-size': U(14), 'font-weight': '800', color: 'var(--text-2)', width: U(46) }
    });
    const seek = h('input', { type: 'range', min: '0', max: '100', class: 'slider thin' });
    seek.style.setProperty('--thumb', ACCENT.primary);
    seek.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    seek.addEventListener('touchstart', (ev) => ev.stopPropagation(), { passive: true });
    // The 1s ticker writes seek.value; without a hold it yanked the thumb back
    // under the finger mid-drag.
    seek.addEventListener('input', (ev) => {
      ev.stopPropagation();
      this._seekHold = Date.now() + 2500;
      setText(this._r.pos, fmtTime(parseFloat(seek.value)));
    });
    seek.addEventListener('change', (ev) => {
      ev.stopPropagation();
      this._seekHold = Date.now() + 2500;
      this._send('media_seek', { seek_position: parseFloat(seek.value) });
    });

    const transport = h('div', {
      style: { display: 'flex', 'align-items': 'center', gap: U(20), 'justify-content': 'center' }
    }, [prev.el, play, next.el]);

    const seekRow = h('div', {
      style: { display: 'flex', 'align-items': 'center', gap: U(10), width: '100%', 'max-width': U(340) }
    }, [pos, seek, dur]);

    const centre = h('div', {
      style: {
        display: 'flex', 'flex-direction': 'column', 'align-items': 'center',
        'justify-content': 'center', gap: U(4), flex: '1.5 1 0'
      }
    }, [transport, seekRow]);

    const muteIcon = icon('mdi:volume-high', U(24), 'var(--text)');
    const mute = h('div', { style: { display: 'flex', 'align-items': 'center', padding: U(12) } }, [muteIcon]);
    tappable(mute, () => {
      const ent = this._active(this.states);
      if (!ent) return;
      const muted = this._pMute.get(!!(ent.attributes && ent.attributes.is_volume_muted));
      this._pMute.set(!muted);
      this._send('volume_mute', { is_volume_muted: !muted });
      this.update(this.states);
    }, { scale: 0.88, guard: 250 });

    const vol = h('input', { type: 'range', min: '0', max: '100', class: 'slider thin' });
    vol.style.width = U(110);
    vol.style.setProperty('--thumb', 'var(--text)');
    vol.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    vol.addEventListener('touchstart', (ev) => ev.stopPropagation(), { passive: true });
    vol.addEventListener('input', (ev) => {
      ev.stopPropagation();
      this._volHold = Date.now() + 900;
      setText(volTxt, vol.value + '%');
    });
    vol.addEventListener('change', (ev) => {
      ev.stopPropagation();
      this._volHold = Date.now() + 900;
      this._send('volume_set', { volume_level: parseInt(vol.value, 10) / 100 });
    });

    const volTxt = h('div', {
      style: { 'font-size': U(16), 'font-weight': '800', color: 'var(--text)', width: U(50), 'text-align': 'right' }
    });

    const right = h('div', {
      style: { display: 'flex', 'align-items': 'center', 'justify-content': 'flex-end', gap: U(12), flex: '1.1 1 0' }
    }, [mute, vol, volTxt]);

    const bar = h('div', {
      class: 'card',
      style: {
        display: 'flex', 'align-items': 'center', 'justify-content': 'space-between',
        height: U(80), 'flex-shrink': '0', padding: U(10) + ' ' + U(24), gap: U(16),
        'border-radius': U(20)
      }
    }, [info, centre, right]);

    this._volHold = 0;
    this._seekHold = 0;
    this._artUrl = null;
    const repaint = () => {
      const saver = this.panel._saver;
      if (!(saver && saver.visible)) this.update(this.states);
    };
    this._pPlay = new Pending(3000, repaint);
    this._pMute = new Pending(3000, repaint);
    this._r = {
      bar: bar, art: art, artFallback: artFallback, title: title, sub: sub,
      playIcon: playIcon, pos: pos, dur: dur, seek: seek,
      muteIcon: muteIcon, vol: vol, volTxt: volTxt
    };
    return bar;
  }

  _send(service, extra) {
    const ent = this._active(this.states);
    if (!ent) return;
    this.call('media_player', service, Object.assign({ entity_id: ent.entity_id }, extra || {}));
  }

  /**
   * Resolve a Plex metadata id to a title/subtitle. Returns the cached entry
   * immediately, or null while a lookup is in flight — one fetch per id, ever.
   */
  _plexLookup(attrs) {
    this._plexCache = this._plexCache || {};
    this._plexPending = this._plexPending || {};

    const contentId = attrs.media_content_id || '';
    const idMatch = contentId.match(/\/metadata\/(\d+)/);
    if (!idMatch) return null;
    const metaId = idMatch[1];

    if (this._plexCache[metaId]) return this._plexCache[metaId];
    if (this._plexPending[metaId]) return null;

    const pic = attrs.entity_picture || '';
    const tok = pic.match(/X-Plex-Token=([^&]+)/);
    const host = pic.match(/^https?:\/\/([^/]+)/);
    if (!tok || !host) return null;

    this._plexPending[metaId] = true;
    // http, not https: Plex serves a self-signed cert on :32400 that the panel
    // WebView rejects.
    fetch('http://' + host[1] + '/library/metadata/' + metaId + '?X-Plex-Token=' + tok[1])
      .then((r) => r.text())
      .then((xml) => {
        const doc = new DOMParser().parseFromString(xml, 'text/xml');
        const node = doc.querySelector('Video') || doc.querySelector('Track');
        if (!node) return;
        const get = (n) => node.getAttribute(n) || '';
        let title;
        let sub;
        if (get('type') === 'episode') {
          title = get('grandparentTitle');
          const s = get('parentIndex');
          const e = get('index');
          sub = (s && e ? 'S' + s + ':E' + e : '') + (get('title') ? (s && e ? ' • ' : '') + get('title') : '');
        } else {
          title = get('title');
          sub = get('year') ? 'Plex • ' + (get('type') || 'media') + ' (' + get('year') + ')' : 'Plex';
        }
        if (!title) return;
        this._plexCache[metaId] = { title: title, sub: sub };
        setText(this._r.title, title);
        setText(this._r.sub, sub);
      })
      .catch(() => {})
      .then(() => {
        delete this._plexPending[metaId];
      });

    return null;
  }

  update(st) {
    const ent = this._active(st);
    const bar = this._r.bar;

    const idle = !ent || ent.state === 'off' || ent.state === 'idle' || ent.state === 'unavailable';
    if (this.config.hide_when_idle && idle) {
      setStyle(bar, 'display', 'none');
      this._syncTicker(null); // don't tick against a hidden bar
      return;
    }
    setStyle(bar, 'display', 'flex');
    if (!ent) return;

    const a = ent.attributes || {};

    // -- title / subtitle ---------------------------------------------------
    // Built purely from HA attributes. v6 fetched Plex metadata directly from
    // the panel with a hardcoded token; see AUDIT.md §A2.
    let title = a.media_title || '';
    let sub = '';
    if (a.media_series_title) {
      title = a.media_series_title;
      const s = a.media_season;
      const e = a.media_episode;
      sub = (s && e ? 'S' + s + ':E' + e : '') + (a.media_title ? (s && e ? ' • ' : '') + a.media_title : '');
    } else if (a.media_artist) {
      sub = a.media_artist + (a.media_album_name ? ' • ' + a.media_album_name : '');
    } else if (a.media_content_type) {
      sub = (a.app_name || '') + ' • ' + String(a.media_content_type).toUpperCase();
    }
    if (!title) title = a.app_name || a.friendly_name || '';
    if (!sub) sub = a.friendly_name || '';

    // Some Plex clients (the Android native app among them) never populate
    // media_title, so HA has nothing to show and the bar degrades to
    // "Plex • MOVIE". With `enrich: plex` we ask the Plex server directly.
    //
    // The token is read at runtime out of entity_picture, which HA already
    // delivers over the authenticated websocket — nothing secret lives in the
    // config. v6 hardcoded the token in the dashboard YAML and committed it
    // (AUDIT.md §A2). Rotating the token in Plex takes effect here with no edit.
    //
    // This used to `return` once a title was cached, which skipped everything
    // below — artwork, play/pause, progress, volume and mute all froze for as
    // long as a Plex-enriched item was playing. Only the title is special here.
    if (this.config.enrich === 'plex' && !a.media_title && !a.media_series_title) {
      const enriched = this._plexLookup(a);
      if (enriched) {
        title = enriched.title;
        sub = enriched.sub;
      }
    }

    setText(this._r.title, title);
    setText(this._r.sub, sub);

    // -- artwork ------------------------------------------------------------
    // src is assigned only when the URL actually changes; v6 rebuilt the <img>
    // on every media tick, forcing a re-decode.
    let url = a.entity_picture || null;
    if (url && url.indexOf('https://') === 0 && this.config.downgrade_art !== false) {
      // Plex serves a self-signed cert on :32400 that the panel WebView rejects.
      url = url.replace(/^https:\/\//, 'http://');
    }
    if (url !== this._artUrl) {
      this._artUrl = url;
      if (url) {
        this._r.art.style.display = '';
        this._r.artFallback.style.display = 'none';
        this._r.art.src = url;
      } else {
        this._r.art.style.display = 'none';
        this._r.artFallback.style.display = '';
      }
    }

    // -- transport ----------------------------------------------------------
    const playing = this._pPlay.get(ent.state === 'playing' ? 'playing' : 'paused') === 'playing';
    this._r.playIcon.setAttribute('icon', playing ? 'mdi:pause' : 'mdi:play');
    this._paintProgress(ent);
    this._syncTicker(ent);

    // -- volume -------------------------------------------------------------
    const muted = !!this._pMute.get(!!a.is_volume_muted);
    this._r.muteIcon.setAttribute('icon', muted ? 'mdi:volume-off' : 'mdi:volume-high');
    setStyle(this._r.muteIcon, 'color', muted ? ACCENT.bad : 'var(--text)');
    if (Date.now() > this._volHold) {
      const v = a.volume_level === undefined ? 0.5 : a.volume_level;
      const pct = Math.round(v * 100);
      if (this._r.vol.value !== String(pct)) this._r.vol.value = String(pct);
      setText(this._r.volTxt, muted ? 'MUTED' : pct + '%');
    }
  }

  /**
   * Paint elapsed/duration and the seek position.
   *
   * `media_position` is a snapshot taken at `media_position_updated_at`; HA only
   * re-sends it when something else about the player changes. Rendering it raw
   * leaves the timeline parked at whatever it was on the last state push, which
   * reads as a frozen UI.
   */
  _paintProgress(ent) {
    const a = ent.attributes || {};
    const dur = parseFloat(a.media_duration) || 0;

    const base = this._positionBase(ent);
    let position = base.pos;
    if (ent.state === 'playing') {
      const since = (Date.now() - base.at) / 1000;
      // Guard against a bogus/stale anchor running the counter away.
      if (since > 0 && since < 86400) position += since;
    }
    if (dur > 0) position = Math.min(position, dur);

    // Don't fight the user mid-drag. (This used to test document.activeElement,
    // which inside a shadow root is the host element — so it never held.)
    if (Date.now() < this._seekHold) return;

    setText(this._r.pos, fmtTime(position));
    setText(this._r.dur, fmtTime(dur));

    const max = String(dur > 0 ? dur : 100);
    if (this._r.seek.max !== max) this._r.seek.max = max;
    const v = String(Math.round(position));
    if (this._r.seek.value !== v) this._r.seek.value = v;
  }

  /**
   * The (position, timestamp) pair to extrapolate playback from.
   *
   * Normally HA gives us `media_position_updated_at` and we anchor to that.
   * Not every integration sets it though, and without an anchor the timeline
   * sits at whatever the last state push said — the frozen-counter symptom.
   * So when it is missing, anchor to the moment we first observed this
   * position for this piece of media and extrapolate from our own clock.
   */
  _positionBase(ent) {
    const a = ent.attributes || {};
    const raw = parseFloat(a.media_position) || 0;

    const stamp = a.media_position_updated_at;
    if (stamp) {
      const t = new Date(stamp).getTime();
      if (!isNaN(t)) return { pos: raw, at: t };
    }

    const key = (a.media_content_id || a.media_title || '') + '|' + raw;
    if (!this._posAnchor || this._posAnchor.key !== key) {
      this._posAnchor = { key: key, pos: raw, at: Date.now() };
    }
    return { pos: this._posAnchor.pos, at: this._posAnchor.at };
  }

  /**
   * Run a 1s ticker only while something is actually playing.
   *
   * Deliberately cheap: each tick writes two text nodes and one input value,
   * and only when they differ. That is a rounding error next to v6, which
   * rebuilt the entire media bar's innerHTML — including a fresh <style> block
   * — on every state push. The ticker stops on pause/idle and paints nothing
   * while the screensaver is up, so the "no work behind the overlay" guarantee
   * in panel-core still holds.
   */
  _syncTicker(ent) {
    const playing = !!ent && ent.state === 'playing';

    if (playing && !this._tick) {
      this._tick = setInterval(() => {
        const saver = this.panel._saver;
        if (saver && saver.visible) return;
        const live = this._active(this.states);
        if (!live || live.state !== 'playing') {
          this._syncTicker(live);
          return;
        }
        this._paintProgress(live);
      }, 1000);
    } else if (!playing && this._tick) {
      clearInterval(this._tick);
      this._tick = null;
    }
  }

  destroy() {
    if (this._tick) clearInterval(this._tick);
    this._tick = null;
    if (this._pPlay) this._pPlay.clear();
    if (this._pMute) this._pMute.clear();
  }

  themeChanged() {
    this.update(this.states);
  }
}

/* ==========================================================================
 * vacuum — whole-home cleaning shortcut (hallway panel)
 * ========================================================================== */
class VacuumSection extends Section {
  watches() {
    const c = this.config;
    return [c.entity, c.status, c.battery, c.room].filter(Boolean);
  }

  build() {
    const c = this.config;
    const ic = icon('mdi:robot-vacuum', U(34), ACCENT.primary);
    const title = h('div', {
      style: { 'font-size': U(24), 'font-weight': '800', color: 'var(--text)' },
      text: c.name || 'Vacuum'
    });
    const status = h('div', { style: { 'font-size': U(16), 'font-weight': '700', color: 'var(--text-2)' } });

    const head = h('div', { style: { display: 'flex', 'align-items': 'center', gap: U(14) } }, [
      ic, h('div', {}, [title, status])
    ]);

    const mkBtn = (label, iconName, fn, accent) => {
      const btn = h('button', {
        class: 'btn',
        style: {
          height: U(64), gap: U(10), 'font-size': U(18),
          background: accent ? accent : 'var(--card-2)',
          color: accent ? '#FFFFFF' : 'var(--text)',
          border: accent ? '1px solid ' + accent : '1px solid var(--border)'
        }
      }, [icon(iconName, U(22), accent ? '#FFFFFF' : 'var(--text)'), h('span', { text: label })]);
      tappable(btn, fn, { scale: 0.94 });
      return btn;
    };

    const buttons = h('div', {
      style: { display: 'grid', 'grid-template-columns': 'repeat(3, 1fr)', gap: U(12) }
    }, [
      mkBtn('CLEAN ALL', 'mdi:play', () => this.call('vacuum', 'start', { entity_id: c.entity }), ACCENT.primary),
      mkBtn('PAUSE', 'mdi:pause', () => this.call('vacuum', 'pause', { entity_id: c.entity })),
      mkBtn('DOCK', 'mdi:home-import-outline', () => this.call('vacuum', 'return_to_base', { entity_id: c.entity }))
    ]);

    this._r = { status: status, ic: ic };
    return card([head, buttons], { gap: U(16) });
  }

  update(st) {
    const c = this.config;
    const raw = c.status ? stateOf(st, c.status, null) : stateOf(st, c.entity, null);
    const batt = c.battery ? stateOf(st, c.battery, null) : null;
    const room = c.room ? stateOf(st, c.room, null) : null;

    const parts = [];
    if (raw) parts.push(String(raw).replace(/_/g, ' ').toUpperCase());
    if (batt) parts.push(Math.round(parseFloat(batt)) + '%');
    if (room && raw !== 'charging') parts.push(room);
    setText(this._r.status, parts.join('  •  '));

    const running = raw === 'cleaning' || raw === 'returning home';
    setStyle(this._r.ic, 'color', running ? ACCENT.good : ACCENT.primary);
  }

  themeChanged() {
    this.update(this.states);
  }
}

/* ==========================================================================
 * climate-all — whole-home HVAC presets (hallway panel)
 * ==========================================================================
 * Coming-and-going presets that act on every AC at once, plus a per-room
 * summary strip so you can see the house at a glance from the front door.
 */
class ClimateAllSection extends Section {
  watches() {
    const ids = [];
    (this.config.rooms || []).forEach((r) => {
      if (r.entity) ids.push(r.entity);
    });
    if (this.config.master) ids.push(this.config.master);
    return ids;
  }

  build() {
    const c = this.config;

    const presetRow = h('div', {
      style: {
        display: 'grid',
        'grid-template-columns': 'repeat(' + Math.max(1, (c.presets || []).length) + ', 1fr)',
        gap: U(12)
      }
    }, (c.presets || []).map((p) => {
      const btn = h('button', {
        class: 'btn',
        style: { height: U(88), 'flex-direction': 'column', gap: U(8), 'font-size': U(18) }
      }, [icon(p.icon || 'mdi:home', U(30), ACCENT.primary), h('span', { text: p.name })]);
      tappable(btn, () => this._runPreset(p), { scale: 0.94 });
      return btn;
    }));

    this._r = { rooms: [] };
    const roomRow = h('div', {
      style: {
        display: 'grid',
        'grid-template-columns': 'repeat(' + Math.max(1, (c.rooms || []).length) + ', 1fr)',
        gap: U(12)
      }
    }, (c.rooms || []).map((r) => {
      const name = h('div', { class: 'label', style: { 'font-size': U(13) }, text: r.name });
      const temp = h('div', {
        style: { 'font-size': U(28), 'font-weight': '800', color: 'var(--text)', 'margin-top': U(4) }
      });
      const mode = h('div', { style: { 'font-size': U(14), 'font-weight': '800', 'margin-top': U(2) } });
      const box = h('div', {
        style: {
          background: 'var(--card-2)', border: '1px solid var(--border)',
          'border-radius': U(16), padding: U(14), 'text-align': 'center'
        }
      }, [name, temp, mode]);
      tappable(box, () => this.panel.moreInfo(r.entity), { scale: 0.96 });
      this._r.rooms.push({ cfg: r, temp: temp, mode: mode });
      return box;
    }));

    return card([
      h('div', { class: 'label', text: c.name || 'Whole home climate' }),
      presetRow,
      roomRow
    ], { gap: U(16) });
  }

  update(st) {
    this._r.rooms.forEach((r) => {
      const cur = attrOf(st, r.cfg.entity, 'current_temperature', null);
      setText(r.temp, cur === null ? '--°' : Math.round(cur) + '°');
      const m = stateOf(st, r.cfg.entity, 'off');
      const def = HVAC_MODES.filter((x) => x.id === m)[0] || HVAC_MODES[5];
      setText(r.mode, def.name);
      setStyle(r.mode, 'color', def.color);
    });
  }

  themeChanged() {
    this.update(this.states);
  }

  _runPreset(preset) {
    const c = this.config;
    if (preset.actions) {
      runActions(this, preset.actions);
      return;
    }
    // Shorthand: apply one mode/temperature across every listed room.
    (c.rooms || []).forEach((r) => {
      if (preset.hvac_mode) {
        this.call('climate', 'set_hvac_mode', { entity_id: r.entity, hvac_mode: preset.hvac_mode });
      }
      if (preset.temperature !== undefined && preset.hvac_mode !== 'off') {
        this.call('climate', 'set_temperature', {
          entity_id: r.entity,
          temperature: r.temperature !== undefined ? r.temperature : preset.temperature
        });
      }
    });
  }
}

/* ==========================================================================
 * Registry — the extension point
 * ========================================================================== */
export const SECTIONS = {
  header: HeaderSection,
  weather: WeatherSection,
  air: AirSection,
  scenes: ScenesSection,
  lights: LightsSection,
  climate: ClimateSection,
  media: MediaSection,
  vacuum: VacuumSection,
  'climate-all': ClimateAllSection
};
