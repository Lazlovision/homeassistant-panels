"""
deploy_panel.py — deploy a V7 room panel.

    python deploy_panel.py office
    python deploy_panel.py livingroom bedroom
    python deploy_panel.py --all
    python deploy_panel.py office --js-only     # push JS, leave the config alone
    python deploy_panel.py office --promote     # also make this the panel's live URL

Does four things push_clean_v6.py cannot, which is why this exists alongside it
rather than replacing it (see AUDIT.md "Deploy" and AGENTS.md §8):

  1. copies panel/*.js into HA's www/panel/
  2. bumps a cache-busting ?v= on the Lovelace resource — the Crestron WebView
     caches JS hard enough that a same-URL update is simply not picked up
  3. creates the target dashboard if it does not exist
  4. saves the room YAML as that dashboard's config

push_clean_v6.py is hardcoded to office_v6.yaml and stays the tool for v6.
"""

import argparse
import asyncio
import json
import os
import re
import sys
import time

import websockets
import yaml

# ---------------------------------------------------------------------------

REPO = r'f:\Homeassistant\homeassistant dashboards'
PANEL_SRC = os.path.join(REPO, 'panel')
ROOMS_DIR = os.path.join(REPO, 'rooms')
SECRETS = r'f:\Homeassistant\secrets.json'

# HA config share. Override with HA_CONFIG_DIR if the mount moves.
HA_CONFIG = os.environ.get('HA_CONFIG_DIR', r'\\obelisk\docker\homeassistant')

RESOURCE_URL = '/local/panel/panel-core.js'

# A room's own rooms/<room>.yaml `path:` is a stable dev/staging URL (e.g.
# office -> /office-v7) that a future config edit can be checked on before
# going live. --promote additionally mirrors the identical, already-deployed
# config onto the URL(s) the physical panel actually loads — None means HA's
# default dashboard (url_path: null), the second endpoint push_clean_v6.py
# has always written alongside the named one; see AGENTS.md §3.
#
# CAUTION: once a room is promoted, running push_clean_v6.py again will
# silently overwrite 'office-panel' back to v6 — that script still targets
# both endpoints unconditionally. That is the intended rollback path, but
# don't run it by habit while V7 is live.
PRODUCTION_URL_PATHS = {
    'office': ['office-panel', None],
}


def load_secrets():
    if os.path.exists(SECRETS):
        with open(SECRETS, 'r', encoding='utf-8') as f:
            return json.load(f)
    return {
        'HA_IP': os.environ.get('HA_IP', '10.10.10.100'),
        'HA_TOKEN': os.environ.get('HA_TOKEN', ''),
    }


# Matches a relative ES import/export specifier, e.g. from './panel-base.js'
_REL_SPEC = re.compile(r"""(from\s+|import\s+)(['"])(\./[A-Za-z0-9_\-.]+\.js)(?:\?v=\d+)?\2""")


def copy_panel_js(version):
    """
    Copy panel/*.js -> <ha_config>/www/panel/, stamping the cache-bust version
    onto every relative import as we go.

    Versioning only the entry module is not enough and fails in a genuinely
    nasty way. The Lovelace resource URL carries ?v=, so panel-core.js refetches
    on deploy — but its `import './panel-base.js'` has no query, so the browser
    serves that from cache. A NEW core then links against an OLD base, and the
    moment the new core imports a symbol the old base does not export, the whole
    module graph fails to link: the custom element never registers and HA renders
    "Configuration error" with no visible clue why.

    Cold-cache testing never reproduces it, which is exactly what makes it worth
    the rewrite. Stamping every specifier means the graph always busts together.
    """
    dest = os.path.join(HA_CONFIG, 'www', 'panel')
    if not os.path.isdir(os.path.join(HA_CONFIG, 'www')):
        print(f'ERROR: HA www folder not found at {HA_CONFIG}\\www')
        print('       Set HA_CONFIG_DIR if the share is mounted elsewhere.')
        sys.exit(1)
    os.makedirs(dest, exist_ok=True)

    copied = []
    rewrites = 0
    for name in sorted(os.listdir(PANEL_SRC)):
        if not name.endswith('.js'):
            continue
        with open(os.path.join(PANEL_SRC, name), 'r', encoding='utf-8') as f:
            src = f.read()

        def _stamp(m):
            nonlocal rewrites
            rewrites += 1
            return f'{m.group(1)}{m.group(2)}{m.group(3)}?v={version}{m.group(2)}'

        out = _REL_SPEC.sub(_stamp, src)
        with open(os.path.join(dest, name), 'w', encoding='utf-8', newline='') as f:
            f.write(out)
        copied.append(name)

    if not copied:
        print(f'ERROR: no .js files found in {PANEL_SRC}')
        sys.exit(1)
    print(f'Copied {len(copied)} module(s) to {dest}: ' + ', '.join(copied))
    print(f'Stamped {rewrites} relative import(s) with ?v={version}')
    return copied


def write_panel_config():
    """
    Generate www/panel/panel-config.js from secrets.json.

    The Plex Android app reports the artwork as a bare relative path with no
    host or token, so the media bar resolves it against a server it cannot
    know on its own. This file carries that base URL and the token; it is
    rewritten on every deploy and never committed, so the token stays out of
    git history (AUDIT.md §A2).
    """
    dest = os.path.join(HA_CONFIG, 'www', 'panel')
    os.makedirs(dest, exist_ok=True)
    secrets = load_secrets()
    host = secrets.get('PLEX_HOST', '')
    port = secrets.get('PLEX_PORT', '32400')
    token = secrets.get('PLEX_TOKEN', '')
    if not host or not token:
        print('ERROR: PLEX_HOST/PLEX_TOKEN missing in secrets.json — '
              'panel-config.js cannot be generated.')
        sys.exit(1)
    content = (
        '// Generated by deploy_panel.py from secrets.json on every deploy.\n'
        '// Do not edit by hand and do not commit.\n'
        f'export const PLEX_BASE = "http://{host}:{port}";\n'
        f'export const PLEX_TOKEN = "{token}";\n'
    )
    path = os.path.join(dest, 'panel-config.js')
    with open(path, 'w', encoding='utf-8', newline='') as f:
        f.write(content)
    print(f'Generated {path}')


def verify_graph(version):
    """
    Re-read what we just wrote and assert every relative import carries the
    current version. Cheap insurance against shipping a half-versioned graph,
    which fails only on warm caches and is invisible in testing.
    """
    dest = os.path.join(HA_CONFIG, 'www', 'panel')
    stale = []
    for name in sorted(os.listdir(dest)):
        if not name.endswith('.js'):
            continue
        with open(os.path.join(dest, name), 'r', encoding='utf-8') as f:
            body = f.read()
        for m in re.finditer(r"""(?:from|import)\s+['"](\./[^'"]+)['"]""", body):
            spec = m.group(1)
            if f'?v={version}' not in spec:
                stale.append(f'{name} -> {spec}')
    if stale:
        print('ERROR: deployed modules contain unversioned relative imports:')
        for s in stale:
            print('   ' + s)
        print('       A warm-cache browser would mix builds and fail to link.')
        sys.exit(1)
    print(f'Verified: every relative import carries ?v={version}')


def find_card(data):
    """The room-panel-card in a room YAML (or a dashboard config), or None."""
    for view in data.get('views') or []:
        for card in view.get('cards') or []:
            if card.get('type') == 'custom:room-panel-card':
                return card
    return None


def read_room_yaml(room):
    path = os.path.join(ROOMS_DIR, f'{room}.yaml')
    if not os.path.exists(path):
        available = [f[:-5] for f in os.listdir(ROOMS_DIR) if f.endswith('.yaml')]
        print(f'ERROR: no room config at {path}')
        print('       Available rooms: ' + ', '.join(sorted(available)))
        sys.exit(1)
    with open(path, 'r', encoding='utf-8') as f:
        return yaml.safe_load(f)


def switch_path(room, data):
    """The dashboard a room is opened from in the room picker: its production URL
    if it has been promoted (what its own panel shows), else its dev path."""
    live = [p for p in PRODUCTION_URL_PATHS.get(room, []) if p]
    return live[0] if live else data.get('path')


def room_catalog(existing_paths):
    """
    The room picker's list, built from every rooms/*.yaml. Injected into every
    room's card config as `rooms`, so the list lives in one place.

    A room is listed only if its dashboard exists in HA (or is being deployed in
    this run) - the picker loads a room's config from its dashboard. Because the
    list is baked in at deploy time, adding a room means redeploying the others:
    `deploy_panel.py --all --promote`.

    Each room YAML may carry a top-level `switcher:` block (name, icon, order,
    caption); anything missing falls back to the header name and defaults.
    """
    entries = []
    for fname in sorted(os.listdir(ROOMS_DIR)):
        if not fname.endswith('.yaml'):
            continue
        room = fname[:-5]
        data = read_room_yaml(room)
        path = switch_path(room, data)
        if path not in existing_paths:
            continue
        card = find_card(data) or {}
        sw = data.get('switcher') or {}
        sections = []
        for region in (card.get('sections') or {}).values():
            sections.extend(region if isinstance(region, list) else [region])
        header = next((x for x in sections if x and x.get('kind') == 'header'), {})
        climate = next((x.get('entity') for x in sections if x and x.get('kind') == 'climate'), None)
        entry = {
            'id': room,
            'name': sw.get('name') or header.get('name') or data.get('title', room),
            'icon': sw.get('icon', 'mdi:home-outline'),
            'path': path,
        }
        if climate:
            entry['climate'] = climate
        if sw.get('caption'):
            entry['caption'] = sw['caption']
        entries.append((sw.get('order', 99), room, entry))
    return [e for _, _, e in sorted(entries, key=lambda x: (x[0], x[1]))]


def load_room(room, catalog=None):
    data = read_room_yaml(room)
    path = os.path.join(ROOMS_DIR, f'{room}.yaml')

    card = find_card(data)
    if card is not None and catalog is not None:
        # Which room this is, and every room the picker can switch to.
        card['room'] = room
        card['rooms'] = catalog

    url_path = data.get('path')
    if not url_path:
        print(f'ERROR: {path} has no top-level "path:" (the dashboard url_path)')
        sys.exit(1)

    # Rotate the view id so the WebView treats the config as new, same trick
    # push_clean_v6.py uses.
    stamp = int(time.time())
    for view in data.get('views', []):
        view['id'] = f'{room}_v7_{stamp}'

    config = {
        'title': data.get('title', room.title()),
        'views': data['views'],
    }
    if data.get('kiosk_mode'):
        config['kiosk_mode'] = data['kiosk_mode']

    return url_path, data.get('title', room.title()), config


class HA:
    """Thin websocket client. ensure_ascii=False everywhere to preserve ° and •."""

    def __init__(self, ws):
        self.ws = ws
        self._id = 0

    async def send(self, payload):
        self._id += 1
        payload['id'] = self._id
        await self.ws.send(json.dumps(payload, ensure_ascii=False))
        while True:
            msg = json.loads(await self.ws.recv())
            if msg.get('id') == self._id:
                return msg

    async def resources(self):
        res = await self.send({'type': 'lovelace/resources'})
        return res.get('result') or []

    async def dashboards(self):
        res = await self.send({'type': 'lovelace/dashboards/list'})
        return res.get('result') or []


async def ensure_resource(ha, version):
    """Register /local/panel/panel-core.js, or bump its ?v= cache-bust."""
    target = f'{RESOURCE_URL}?v={version}'
    for item in await ha.resources():
        url = item.get('url', '')
        if url.split('?')[0] == RESOURCE_URL:
            if url == target:
                print(f'Resource already at {target}')
                return
            res = await ha.send({
                'type': 'lovelace/resources/update',
                'resource_id': item['id'],
                'url': target,
                'res_type': 'module',
            })
            if not res.get('success'):
                print(f'ERROR: could not update resource: {res.get("error")}')
                sys.exit(1)
            print(f'Resource cache-bust bumped -> {target}')
            return

    res = await ha.send({
        'type': 'lovelace/resources/create',
        'url': target,
        'res_type': 'module',
    })
    if not res.get('success'):
        print(f'ERROR: could not create resource: {res.get("error")}')
        sys.exit(1)
    print(f'Resource registered -> {target}')


async def ensure_dashboard(ha, url_path, title):
    for item in await ha.dashboards():
        if item.get('url_path') == url_path:
            return
    # url_path must contain a hyphen or HA rejects it.
    res = await ha.send({
        'type': 'lovelace/dashboards/create',
        'url_path': url_path,
        'title': title,
        'mode': 'storage',
        'show_in_sidebar': True,
        'require_admin': False,
    })
    if not res.get('success'):
        print(f'ERROR: could not create dashboard "{url_path}": {res.get("error")}')
        sys.exit(1)
    print(f'Dashboard created: /{url_path}')


async def save_config(ha, url_path, config):
    label = 'default dashboard (url_path: None)' if url_path is None else f'/{url_path}'
    res = await ha.send({
        'type': 'lovelace/config/save',
        'url_path': url_path,
        'config': config,
    })
    if not res.get('success'):
        print(f'ERROR: save to {label} failed: {res.get("error")}')
        sys.exit(1)
    print(f'Saved config -> {label}')

    await ha.send({
        'type': 'fire_event',
        'event_type': 'lovelace_updated',
        'event_data': {'url_path': url_path},
    })


async def promote(ha, room, config, title):
    """Mirror an already-deployed room's config onto its production URL(s)."""
    targets = PRODUCTION_URL_PATHS.get(room)
    if not targets:
        print(f'--promote: no production url_path configured for room "{room}"; skipping')
        return
    for url_path in targets:
        if url_path is not None:
            await ensure_dashboard(ha, url_path, title)
        await save_config(ha, url_path, config)


async def main(rooms, js_only, do_promote):
    # Version the whole module graph by newest input mtime, so an unchanged
    # deploy is a no-op and any edit forces a refetch of every file.
    #
    # This script's own mtime counts as an input: it rewrites the modules on the
    # way out, so a change to *how* they are emitted has to invalidate caches
    # just as a source edit does. Without that, fixing a bug in the emitter
    # leaves every already-cached client pinned to the broken output.
    inputs = [os.path.join(PANEL_SRC, f) for f in os.listdir(PANEL_SRC) if f.endswith('.js')]
    inputs.append(os.path.abspath(__file__))
    # secrets.json feeds panel-config.js; a token rotation must bust caches too.
    if os.path.exists(SECRETS):
        inputs.append(SECRETS)
    version = int(max(os.path.getmtime(p) for p in inputs))
    copy_panel_js(version)
    write_panel_config()
    verify_graph(version)

    secrets = load_secrets()
    ha_ip = secrets.get('HA_IP', '10.10.10.100')
    token = secrets.get('HA_TOKEN', '')
    if not token:
        print('ERROR: no HA_TOKEN in secrets.json or environment.')
        sys.exit(1)

    try:
        async with websockets.connect(f'ws://{ha_ip}:8123/api/websocket', max_size=8_000_000) as ws:
            await ws.recv()  # auth_required
            await ws.send(json.dumps({'type': 'auth', 'access_token': token}))
            auth = json.loads(await ws.recv())
            if auth.get('type') != 'auth_ok':
                print(f'ERROR: authentication failed: {auth}')
                sys.exit(1)
            print('Authenticated OK.')

            ha = HA(ws)
            await ensure_resource(ha, version)

            if js_only:
                print('--js-only: skipping dashboard configs.')
            else:
                existing = {d.get('url_path') for d in await ha.dashboards()}
                for room in rooms:
                    data = read_room_yaml(room)
                    existing.add(data.get('path'))
                    if do_promote:
                        existing.update(p for p in PRODUCTION_URL_PATHS.get(room, []) if p)
                catalog = room_catalog(existing)
                print('Room picker: ' + ', '.join(f"{e['name']} (/{e['path']})" for e in catalog))
                for room in rooms:
                    url_path, title, config = load_room(room, catalog)
                    await ensure_dashboard(ha, url_path, title)
                    await save_config(ha, url_path, config)
                    if do_promote:
                        await promote(ha, room, config, title)

    except (ConnectionRefusedError, OSError) as e:
        print(f'ERROR: cannot reach Home Assistant at {ha_ip}:8123 — {e}')
        sys.exit(1)

    print('\nDone. Reload the panel; if it still shows the old build, power '
          'cycle it — the WebView caches aggressively.')


if __name__ == '__main__':
    ap = argparse.ArgumentParser(description='Deploy a V7 room panel to Home Assistant.')
    ap.add_argument('rooms', nargs='*', help='room name(s) matching rooms/<name>.yaml')
    ap.add_argument('--all', action='store_true', help='deploy every room in rooms/')
    ap.add_argument('--js-only', action='store_true', help='push modules only, leave configs untouched')
    ap.add_argument('--promote', action='store_true',
                     help='also mirror the deployed config onto the room\'s production url_path(s) '
                          '(see PRODUCTION_URL_PATHS) — this is what the physical panel loads')
    args = ap.parse_args()

    selected = args.rooms
    if args.all:
        selected = sorted(f[:-5] for f in os.listdir(ROOMS_DIR) if f.endswith('.yaml'))
    if not selected and not args.js_only:
        ap.error('name at least one room, or pass --all / --js-only')

    asyncio.run(main(selected, args.js_only, args.promote))
