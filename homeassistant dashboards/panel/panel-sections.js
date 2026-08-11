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
  Section, h, icon, tappable, setText, setStyle, clamp, fmtTime,
  stateOf, attrOf, weatherIcon, ACCENT
} from './panel-base.js';

/* Re-exported for convenience so sections can be imported from one place. */
export { Section };

const U = (n) => 'calc(' + n + ' * var(--u))';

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
 * header — room identity + live clock
 * ==========================================================================
 * v6 showed the time only on the screensaver. Every Crestron Home and Josh.ai
 * panel keeps it persistently visible; it is the single most-glanced-at value
 * on a wall panel.
 */
class HeaderSection extends Section {
  watches() {
    return [];
  }

  build() {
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
      this.config.clock === false ? [name] : [name, dot, clock]);

    // Tap = soft SPA refresh (retained from v6 as a recovery affordance).
    // Long-press = HARD reload, which is the only thing that makes an
    // already-open panel refetch the JS module.
    //
    // This matters: the Crestron WebView caches modules by URL, so bumping the
    // ?v= cache-bust at deploy only takes effect on the next page load. A panel
    // left running keeps executing the previous build indefinitely, which looks
    // like "the fix didn't work" rather than "this panel is stale".
    tappable(wrap, () => {
      window.dispatchEvent(new CustomEvent('location-changed'));
    }, { scale: 0.96, longPress: 1200, onLongPress: () => window.location.reload() });

    this._r = { clock: clock };
    if (this.config.clock !== false) this._startClock();
    return wrap;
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
    setTimeout(() => {
      draw();
      setInterval(draw, 60000);
    }, 60000 - (Date.now() % 60000) + 50);
  }

  update() {}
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
      (attrOf(st, id, 'friendly_name', 'Weather')) + ' · ' + (stateOf(st, id, '').replace(/-/g, ' ')),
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

    const modes = [
      { label: 'AUTO', act: () => this.call('fan', 'turn_on', { entity_id: c.fan, preset_mode: 'auto' }) },
      { label: 'NIGHT', act: () => this.call('fan', 'turn_on', { entity_id: c.fan, preset_mode: 'night' }) },
      { label: 'LOW', act: () => this.call('fan', 'set_percentage', { entity_id: c.fan, percentage: 33 }) },
      { label: 'MED', act: () => this.call('fan', 'set_percentage', { entity_id: c.fan, percentage: 66 }) },
      { label: 'HIGH', act: () => this.call('fan', 'set_percentage', { entity_id: c.fan, percentage: 100 }) },
      { label: 'OFF', act: () => this.call('fan', 'turn_off', { entity_id: c.fan }) }
    ];
    const cur = stateOf(st, c.fan, 'off') === 'on'
      ? String(attrOf(st, c.fan, 'preset_mode', '')).toUpperCase()
      : 'OFF';

    const modeRow = h('div', {
      style: { display: 'grid', 'grid-template-columns': 'repeat(6, 1fr)', gap: U(10) }
    }, modes.map((m) => {
      const sel = cur === m.label;
      const btn = h('button', {
        class: 'btn',
        style: {
          height: U(58), 'font-size': U(17),
          background: sel ? ACCENT.good : 'var(--card-2)',
          color: sel ? '#FFFFFF' : 'var(--text)',
          border: sel ? '1px solid ' + ACCENT.good : '1px solid var(--border)'
        },
        text: m.label
      });
      tappable(btn, () => { m.act(); this.closeSheet(); }, { scale: 0.93 });
      return btn;
    }));

    const toggles = [];
    if (c.led) toggles.push(this._toggle('Display LED', 'mdi:led-on', c.led, 'light'));
    if (c.lock) toggles.push(this._toggle('Child lock', 'mdi:lock', c.lock, 'switch'));

    const body = h('div', { style: { display: 'flex', 'flex-direction': 'column', gap: U(16) } }, [
      header,
      readings,
      h('div', { class: 'label', text: 'Fan mode' }),
      modeRow,
      toggles.length
        ? h('div', { style: { display: 'grid', 'grid-template-columns': 'repeat(2, 1fr)', gap: U(10) } }, toggles)
        : null
    ]);

    this.openSheet(this.config.name || 'Air purifier', 'mdi:air-purifier', body);
  }

  _toggle(label, iconName, entityId, domain) {
    const on = stateOf(this.states, entityId, 'off') === 'on';
    const btn = h('button', {
      class: 'btn',
      style: {
        height: U(58), 'font-size': U(17), gap: U(10),
        background: on ? ACCENT.primary + '28' : 'var(--card-2)',
        color: on ? ACCENT.primary : 'var(--text-2)',
        border: on ? '1px solid ' + ACCENT.primary : '1px solid var(--border)'
      }
    }, [icon(iconName, U(22), on ? ACCENT.primary : 'var(--text-2)'), h('span', { text: label })]);
    tappable(btn, () => { this.call(domain, 'toggle', { entity_id: entityId }); this.closeSheet(); }, { scale: 0.95 });
    return btn;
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

    items.forEach((item) => {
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

      tappable(btn, () => runActions(this, item.actions), { scale: 0.96 });
      row.appendChild(btn);
      this._r.buttons.push({ el: btn, ic: ic, label: label, cfg: item });
    });

    return row;
  }

  update(st) {
    this._r.buttons.forEach((b) => {
      const active = this._isActive(b.cfg, st);
      setStyle(b.el, 'background', active ? ACCENT.primary : 'var(--card)');
      setStyle(b.el, 'border-color', active ? ACCENT.primary : 'var(--border)');
      setStyle(b.ic, 'color', active ? '#FFFFFF' : ACCENT.primary);
      setStyle(b.label, 'color', active ? '#FFFFFF' : 'var(--text)');
    });
  }

  themeChanged() {
    this.update(this.states);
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

      // Tapping the header row (but not the palette button) toggles the light.
      tappable(head, () => this.call('light', 'toggle', { entity_id: item.entity }), { scale: 0.99 });

      const slider = h('input', { type: 'range', min: '0', max: '100', class: 'slider' });
      slider.style.setProperty('--thumb', accent);

      const row = { el: null, bulb: bulb, halo: halo, readout: readout, slider: slider, cfg: item, hold: 0 };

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
      const on = ent ? ent.state === 'on' : false;
      const bright = ent && ent.attributes ? ent.attributes.brightness : null;
      const pct = on ? (bright ? Math.round((bright / 255) * 100) : 100) : 0;
      if (row.slider.value !== String(pct)) row.slider.value = String(pct);
      this._paintLevel(row, pct, on, ent);
    });
  }

  themeChanged() {
    this.update(this.states);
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
const HVAC_MODES = [
  { id: 'cool', name: 'COOL', icon: 'mdi:snowflake', color: ACCENT.cool },
  { id: 'heat', name: 'HEAT', icon: 'mdi:fire', color: ACCENT.heat },
  { id: 'auto', name: 'AUTO', icon: 'mdi:autorenew', color: ACCENT.auto },
  { id: 'dry', name: 'DRY', icon: 'mdi:water-percent', color: ACCENT.dry },
  { id: 'fan_only', name: 'FAN', icon: 'mdi:fan', color: ACCENT.fan_only },
  { id: 'off', name: 'OFF', icon: 'mdi:power', color: ACCENT.off }
];
const FAN_SPEEDS = [
  { id: 'auto', name: 'AUTO' },
  { id: 'low', name: 'LOW' },
  { id: 'medium', name: 'MED' },
  { id: 'high', name: 'HIGH' }
];

/** Modes where a single target temperature is not meaningful. */
const NO_SETPOINT = ['auto', 'fan_only', 'off'];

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
    // power / isee / night_mode are sheet-only: the sheet reads live state when
    // it opens, so they do not need to trigger a re-render of this card.
    return [c.entity, c.vane].filter(Boolean);
  }

  build() {
    const c = this.config;
    this._min = c.min === undefined ? 16 : c.min;
    this._max = c.max === undefined ? 30 : c.max;
    this._step = c.step === undefined ? 0.5 : c.step;
    this._pending = null;
    this._hold = 0;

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
      this._pending = v;
      this._hold = Date.now() + 1200;
      this._paintSetpoint(v, stateOf(this.states, c.entity, 'off'));
    });
    slider.addEventListener('change', (ev) => {
      ev.stopPropagation();
      const v = parseFloat(slider.value);
      this._pending = v;
      this._hold = Date.now() + 1200;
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

  /* -- state helpers -- */

  _target(st) {
    if (this._pending !== null && Date.now() < this._hold) return this._pending;
    const t = attrOf(st, this.config.entity, 'temperature', null);
    if (t !== null && !isNaN(parseFloat(t))) return parseFloat(t);
    const lo = attrOf(st, this.config.entity, 'target_temp_low', null);
    if (lo !== null && !isNaN(parseFloat(lo))) return parseFloat(lo);
    const cur = attrOf(st, this.config.entity, 'current_temperature', null);
    return cur === null ? 21.5 : parseFloat(cur);
  }

  _step_(dir) {
    const st = this.states;
    const next = clamp(this._target(st) + dir * this._step, this._min, this._max);
    this._pending = next;
    this._hold = Date.now() + 1200;
    this._paintSetpoint(next, stateOf(st, this.config.entity, 'off'));
    this.call('climate', 'set_temperature', { entity_id: this.config.entity, temperature: next });
  }

  update(st) {
    const c = this.config;
    const ent = st[c.entity];
    const mode = ent ? ent.state : 'off';
    const modeDef = HVAC_MODES.filter((m) => m.id === mode)[0] || HVAC_MODES[5];

    // hero + ambient mode wash
    const cur = attrOf(st, c.entity, 'current_temperature', null);
    setText(this._r.heroVal, cur === null ? '--' : (Math.round(cur * 10) / 10).toFixed(1));
    setStyle(
      this._r.hero,
      'background-image',
      mode === 'off'
        ? 'none'
        : 'radial-gradient(ellipse 70% 80% at 50% 55%, ' + modeDef.color + '1F 0%, transparent 70%)'
    );
    setStyle(this._r.setBlock, 'border-color', mode === 'off' ? 'var(--border)' : modeDef.color + '4D');

    // action badge
    const action = attrOf(st, c.entity, 'hvac_action', 'idle');
    let label;
    if (mode === 'off') label = 'SYSTEM OFF';
    else if (action === 'cooling' || action === 'heating') label = String(action).toUpperCase();
    else if (action === 'idle') label = 'IDLE · AT TARGET';
    else label = mode.toUpperCase() + ' ACTIVE';
    setText(this._r.badgeText, label);
    setStyle(this._r.badgeText, 'color', modeDef.color);
    setStyle(this._r.badge, 'background', modeDef.color + '24');
    setStyle(this._r.badge, 'border', '1px solid ' + modeDef.color + '55');
    this._r.badgeIcon.setAttribute('icon', modeDef.icon);
    setStyle(this._r.badgeIcon, 'color', modeDef.color);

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
    setText(this._r.modeChip.txt, modeDef.name);
    setStyle(this._r.modeChip.txt, 'color', modeDef.color);
    setStyle(this._r.modeChip.el, 'border', '1px solid ' + modeDef.color + '55');
    setStyle(this._r.modeChip.el, 'background', modeDef.color + '1F');
    this._r.modeChip.ic.setAttribute('icon', modeDef.icon);
    setStyle(this._r.modeChip.ic, 'color', modeDef.color);

    const fan = String(attrOf(st, c.entity, 'fan_mode', 'auto')).toLowerCase();
    const fanDef = FAN_SPEEDS.filter((f) => f.id === fan)[0];
    setText(this._r.fanChip.txt, 'FAN ' + (fanDef ? fanDef.name : fan.toUpperCase()));
    setStyle(this._r.fanChip.txt, 'color', 'var(--text)');

    if (this._r.vaneChip) {
      setText(this._r.vaneChip.txt, 'VANE ' + vaneLabel(stateOf(st, c.vane, null)));
      setStyle(this._r.vaneChip.txt, 'color', 'var(--text)');
    }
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

    if (document.activeElement !== this._r.slider) {
      const v = String(clamp(target, this._min, this._max));
      if (this._r.slider.value !== v) this._r.slider.value = v;
    }
    this._r.slider.style.setProperty('--thumb', disabled ? ACCENT.off : ACCENT.primary);
  }

  /* -- control sheet -- */

  _openSheet() {
    const st = this.states;
    const c = this.config;
    const mode = stateOf(st, c.entity, 'off');
    const fan = String(attrOf(st, c.entity, 'fan_mode', 'auto')).toLowerCase();

    const grid = (cols, kids) =>
      h('div', { style: { display: 'grid', 'grid-template-columns': 'repeat(' + cols + ', 1fr)', gap: U(12) } }, kids);

    const modeBtns = HVAC_MODES.map((m) => {
      const sel = mode === m.id;
      const btn = h('button', {
        class: 'btn',
        style: {
          height: U(66), gap: U(8),
          background: sel ? m.color : 'var(--card-2)',
          color: sel ? '#FFFFFF' : 'var(--text)',
          border: sel ? '1px solid ' + m.color : '1px solid var(--border)',
          'box-shadow': sel ? '0 ' + U(4) + ' ' + U(14) + ' ' + m.color + '66' : 'none'
        }
      }, [icon(m.icon, U(22), sel ? '#FFFFFF' : m.color), h('span', { text: m.name })]);
      tappable(btn, () => this.call('climate', 'set_hvac_mode', { entity_id: c.entity, hvac_mode: m.id }), { scale: 0.93 });
      return btn;
    });

    const fanBtns = FAN_SPEEDS.map((f) => {
      const sel = fan === f.id;
      const btn = h('button', {
        class: 'btn',
        style: {
          height: U(60), 'font-size': U(17),
          background: sel ? 'var(--text)' : 'var(--card-2)',
          color: sel ? 'var(--card)' : 'var(--text-2)',
          border: sel ? '1px solid var(--text)' : '1px solid var(--border)'
        },
        text: f.name
      });
      tappable(btn, () => this.call('climate', 'set_fan_mode', { entity_id: c.entity, fan_mode: f.id }), { scale: 0.93 });
      return btn;
    });

    const kids = [h('div', { class: 'label', text: 'System mode' }), grid(3, modeBtns),
                  h('div', { class: 'label', text: 'Fan speed' }), grid(4, fanBtns)];

    if (c.vane) {
      const vaneEnt = st[c.vane];
      const opts = (vaneEnt && vaneEnt.attributes && vaneEnt.attributes.options) || [];
      const curVane = vaneEnt ? vaneEnt.state : null;
      if (opts.length) {
        const vaneBtns = opts.map((opt) => {
          const sel = curVane === opt;
          const btn = h('button', {
            class: 'btn',
            style: {
              height: U(60), 'font-size': U(17),
              background: sel ? ACCENT.primary + '33' : 'var(--card-2)',
              color: sel ? ACCENT.primary : 'var(--text)',
              border: sel ? '1.5px solid ' + ACCENT.primary : '1px solid var(--border)'
            },
            text: vaneLabel(opt)
          });
          tappable(btn, () => this.call('select', 'select_option', { entity_id: c.vane, option: opt }), { scale: 0.93 });
          return btn;
        });
        kids.push(h('div', { class: 'label', text: 'Vane position' }));
        kids.push(grid(Math.min(opts.length, 7), vaneBtns));
      }
    }

    if (c.night_mode) {
      const on = stateOf(st, c.night_mode, 'off') === 'on';
      const btn = h('button', {
        class: 'btn',
        style: {
          height: U(60), 'font-size': U(17), gap: U(10),
          background: on ? ACCENT.primary + '28' : 'var(--card-2)',
          color: on ? ACCENT.primary : 'var(--text-2)',
          border: on ? '1px solid ' + ACCENT.primary : '1px solid var(--border)'
        }
      }, [icon('mdi:weather-night', U(22), on ? ACCENT.primary : 'var(--text-2)'),
          h('span', { text: 'Night mode' })]);
      tappable(btn, () => this.call('switch', 'toggle', { entity_id: c.night_mode }), { scale: 0.95 });
      kids.push(h('div', { class: 'label', text: 'Options' }));
      kids.push(grid(2, [btn]));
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
      h('div', { style: { display: 'flex', 'flex-direction': 'column', gap: U(14) } }, kids)
    );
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
    tappable(play, () => this._send('media_play_pause'), { scale: 0.88, guard: 250 });

    const pos = h('div', {
      style: { 'font-size': U(14), 'font-weight': '800', color: 'var(--text-2)', width: U(46), 'text-align': 'right' }
    });
    const dur = h('div', {
      style: { 'font-size': U(14), 'font-weight': '800', color: 'var(--text-2)', width: U(46) }
    });
    const seek = h('input', { type: 'range', min: '0', max: '100', class: 'slider thin' });
    seek.style.setProperty('--thumb', ACCENT.primary);
    seek.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    seek.addEventListener('change', (ev) => {
      ev.stopPropagation();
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
      const muted = ent && ent.attributes ? !!ent.attributes.is_volume_muted : false;
      this._send('volume_mute', { is_volume_muted: !muted });
    }, { scale: 0.88, guard: 250 });

    const vol = h('input', { type: 'range', min: '0', max: '100', class: 'slider thin' });
    vol.style.width = U(110);
    vol.style.setProperty('--thumb', 'var(--text)');
    vol.addEventListener('pointerdown', (ev) => ev.stopPropagation());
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
    this._artUrl = null;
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
    if (this.config.enrich === 'plex' && !a.media_title && !a.media_series_title) {
      const enriched = this._plexLookup(a);
      if (enriched) {
        setText(this._r.title, enriched.title);
        setText(this._r.sub, enriched.sub);
        return;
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
    this._r.playIcon.setAttribute('icon', ent.state === 'playing' ? 'mdi:pause' : 'mdi:play');
    this._paintProgress(ent);
    this._syncTicker(ent);

    // -- volume -------------------------------------------------------------
    const muted = !!a.is_volume_muted;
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

    setText(this._r.pos, fmtTime(position));
    setText(this._r.dur, fmtTime(dur));

    const max = String(dur > 0 ? dur : 100);
    if (this._r.seek.max !== max) this._r.seek.max = max;
    // Don't fight the user mid-drag.
    if (document.activeElement !== this._r.seek) {
      const v = String(Math.round(position));
      if (this._r.seek.value !== v) this._r.seek.value = v;
    }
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
