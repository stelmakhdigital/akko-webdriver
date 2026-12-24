#!/usr/bin/env python3
"""HID bridge: expose /dev/hidraw2 (Akko 5075 V5 TMR) as a tiny HTTP RPC.

Why: WebHID only ever sees devices attached to the computer that runs the
browser. When the keyboard lives on another machine (a headless dev box, for
example), the browser's chooser is simply empty and no amount of cable
wiggling changes that. This bridge carries the same 64-byte feature-report
exchange over HTTP so the page can drive the remote board:

    python3 scripts/hid-bridge.py                      # 127.0.0.1:3815
    ssh -N -L 3815:127.0.0.1:3815 -L 5173:127.0.0.1:5173 user@box
    # then open http://localhost:5173/?hid=http://localhost:3815

Protocol (all bodies JSON, reports as hex):
    GET  /ping    -> {ok, bridge, dev, vid, pid, name, tokenRequired, inputs}
    POST /send    <- {tx: 128 hex}         -> {ok}
    POST /read    -> {rx: 128 hex}                         # answer to last send
    POST /reset   -> {ok}                                  # reopen the fd
    POST /input   -> {reports: [{id, hex}]}                # drain key presses
Physical key presses are input reports, and hidraw mirrors them for any reader,
so the sibling interface nodes (/dev/hidraw0 boot keyboard, /dev/hidraw1 120-key
bitmap here) give the page live press/release events even though WebHID cannot.
The transport in src/protocol/remote.ts is the browser-side counterpart.
Feature traffic stays read-only by construction here: it forwards whatever the
page asks for, and the page only writes through verified codec + read-back checks.
"""
import argparse, collections, errno, fcntl, glob, http.server, json, math, os, re, socketserver
import select, sys, threading, time

REPORT_LEN = 64
HEX64 = re.compile(r'^[0-9a-f]{128}$')
LOG_MIN_S = 0.05    # rate limit for mirrored input reports (streaming can be 1 kHz)
SETTLE_S = 0.05   # let the device refresh its feature buffer before GET_REPORT
DISCARD_FIRST = True  # the first GET_REPORT after a command answers the PREVIOUS one


def ioc(rw, nr, n):
    return (rw << 30) | (n << 16) | (ord('H') << 8) | nr


class Hid:
    """One open hidraw handle, send/receive of 64-byte feature reports."""

    def __init__(self, path):
        self.path = path
        self.fd = None
        self.dev = {}
        self.fresh = True  # False = the next GET_REPORT still echoes the old command
        self.open()

    def open(self):
        self.close()
        self.fd = os.open(self.path, os.O_RDWR)
        self.dev = self._read_identity()
        self.fresh = True

    def close(self):
        if self.fd is not None:
            try:
                os.close(self.fd)
            except OSError:
                pass
        self.fd = None

    def _read_identity(self):
        # /sys/class/hidraw/hidrawN/device/uevent carries HID_ID/NAME
        name = os.path.basename(self.path)
        # `dev` is the field name the page (src/protocol/remote.ts) reads
        out = {'dev': self.path, 'path': self.path, 'vid': None, 'pid': None, 'name': None}
        try:
            txt = open(f'/sys/class/hidraw/{name}/device/uevent').read()
            fields = dict(
                line.split('=', 1) for line in txt.splitlines() if '=' in line
            )
            out['name'] = (fields.get('HID_NAME') or '').strip() or None
            hid_id = fields.get('HID_ID', '')
            parts = hid_id.split(':')
            if len(parts) >= 3:
                out['vid'] = int(parts[1], 16)
                out['pid'] = int(parts[2], 16)
        except OSError:
            pass
        return out

    def ensure_open(self):
        if self.fd is None:
            self.open()

    def send(self, frame, tries=2):
        """SET_REPORT. Control transfers on this board occasionally NAK while it
        is busy, so retry before declaring failure; only ENODEV is fatal."""
        for attempt in range(tries):
            try:
                fcntl.ioctl(self.fd, ioc(3, 6, REPORT_LEN), bytes(frame))
                self.fresh = False
                return
            except OSError as e:
                if e.errno == errno.ENODEV:
                    self.close()
                    raise
                if attempt + 1 >= tries:
                    raise
                time.sleep(SETTLE_S)

    def recv(self):
        buf = bytearray(REPORT_LEN + 1)
        fcntl.ioctl(self.fd, ioc(3, 7, REPORT_LEN + 1), buf)
        return bytes(buf[1:])

    def recv_tolerant(self):
        """GET_REPORT with transient errors flattened into a zero report.

        A GET that times out is normal while the device is busy; AkkoClient
        already retries while the answer starts with 00. Only ENODEV (the cable
        is gone) is fatal, and then the handle must stop reporting itself open.
        """
        try:
            return self.recv()
        except OSError as e:
            if e.errno == errno.ENODEV:
                self.close()
                raise
            return bytes(REPORT_LEN)

    def read_answer(self, discard_first=DISCARD_FIRST):
        """Read the reply to the last command.

        The board refreshes its feature buffer asynchronously: the first
        GET_REPORT after a SET_REPORT still returns the previous answer (see
        scripts/live-write-check.py, which does discard + read). Skipping that
        stale report is what makes read-back verification trustworthy. """
        if not self.fresh and discard_first:
            time.sleep(SETTLE_S)
            self.recv_tolerant()
            self.fresh = True
        return self.recv_tolerant()


def walk_items(rd):
    """Minimal HID report-descriptor walk: (kind, usage_page, id, size, count, flags).

    kind is the main item tag (8 Input, 9 Output, 11 Feature). Global state is
    carried forward exactly like the kernel parser does; local items are ignored
    because only report shapes matter here.
    """
    out, i, n = [], 0, len(rd)
    page = rid = size = count = 0
    while i < n:
        head = rd[i]
        i += 1
        if head == 0xFE:  # long item: 0xFE, length, payload
            if i >= n:
                break
            i += 1 + rd[i]
            continue
        size_code = head & 0x03
        width = 4 if size_code == 3 else size_code
        rtype, tag = (head >> 2) & 0x03, head >> 4
        value = 0
        if width:
            if i + width > n:
                break
            value = int.from_bytes(rd[i:i + width], 'little')
            i += width
        if rtype == 1:  # global
            if tag == 0:
                page = value
            elif tag == 7:
                size = value
            elif tag == 8:
                rid = value
            elif tag == 9:
                count = value
        elif rtype == 0 and tag in (8, 9, 11):  # main: Input / Output / Feature
            out.append((tag, page, rid, size, count, value))
    return out


def input_channels(rd):
    """{report_id: {'bytes': n, 'kind': 'kbd'|'vendor'}} for reports worth forwarding.

    Two kinds matter to the page. 'kbd' (usage page 0x07) is press/release state:
    the boot report and the 120-bit N-key bitmap. 'vendor' (usage page 0xFF00) is
    the live magnetism channel: with SET_MAGNETISM_REPOR (0x1b) switched on the
    board pushes the analog travel of the key being moved, which is what lets the
    cutaway descend before the digital actuation fires. Constant/reserved fields
    still occupy bits, so the length sums every field of the report while the kind
    test looks only at Data fields.
    """
    bits, kinds = {}, {}
    for tag, page, rid, size, count, flags in walk_items(rd):
        if tag != 8:
            continue
        bits[rid] = bits.get(rid, 0) + size * count
        if flags & 0x01:
            continue
        if page == 0x07:
            kinds.setdefault(rid, 'kbd')
        elif page >= 0xFF00:
            kinds.setdefault(rid, 'vendor')
    return {rid: {'bytes': math.ceil(bits[rid] / 8), 'kind': kinds[rid]} for rid in sorted(kinds)}


def keyboard_reports(rd):
    """{report_id: payload_bytes} of the keyboard (press/release) reports only."""
    return {rid: c['bytes'] for rid, c in input_channels(rd).items() if c['kind'] == 'kbd'}


def hid_identity(node):
    """(vid, pid, phys, name) from /sys/class/hidraw/<node>/device/uevent."""
    try:
        fields = dict(
            line.split('=', 1)
            for line in open(f'/sys/class/hidraw/{node}/device/uevent').read().splitlines()
            if '=' in line
        )
    except OSError:
        return None
    parts = (fields.get('HID_ID') or '').split(':')
    if len(parts) < 3:
        return None
    try:
        return int(parts[1], 16), int(parts[2], 16), fields.get('HID_PHYS', ''), (fields.get('HID_NAME') or '').strip()
    except ValueError:
        return None


def input_nodes_for(vid, pid, port=None):
    """hidraw nodes of this device that send key reports, optionally on one port.

    The config interface (feature reports only) never carries presses; those come
    from the HID keyboard interfaces, which are separate hidraw nodes with the
    same VID:PID and (usually) the same USB port prefix in HID_PHYS.
    """
    found = []
    for path in sorted(glob.glob('/sys/class/hidraw/hidraw*')):
        node = os.path.basename(path)
        ident = hid_identity(node)
        if not ident or (ident[0], ident[1]) != (vid, pid):
            continue
        if port and port not in ident[2]:
            continue
        try:
            rd = open(f'{path}/device/report_descriptor', 'rb').read()
        except OSError:
            continue
        channels = input_channels(rd)
        if channels:
            found.append({
                'dev': f'/dev/{node}',
                'reports': {rid: c['bytes'] for rid, c in channels.items()},
                'kinds': {rid: c['kind'] for rid, c in channels.items()},
            })
    return found


def find_input_nodes(config_dev):
    """Interface nodes that sit next to this config node, on the same USB port."""
    want = hid_identity(os.path.basename(config_dev))
    if not want:
        return []
    return input_nodes_for(want[0], want[1], want[2].rsplit('/', 1)[0])


class InputWatcher:
    """Read key-press input reports from the keyboard interfaces, non-blocking.

    hidraw mirrors input reports to every reader, so watching them does not take
    keys away from the operating system. Reports land in a bounded deque; the page
    drains them with POST /input, which is what turns a physical press into the
    keycap highlight and the travel animation in the browser.
    """

    # a hidraw node whose device is gone stays "readable" forever and answers EIO to
    # every read. Leaving such an fd in the set burned a core and silently killed the
    # press mirror, which is exactly what a re-plug used to do to the travel animation.
    FATAL_READ_ERRNOS = frozenset({errno.EIO, errno.ENODEV, errno.ENXIO, errno.EBADF, errno.EPIPE})
    RESCAN_FIRST_S = 1.0
    RESCAN_MAX_S = 10.0

    def __init__(self, nodes, enabled=True, config_dev=None, vidpid=None):
        self.nodes = nodes            # [{'dev': ..., 'reports': {id: bytes}}]
        self.enabled = enabled
        self.config_dev = config_dev  # feature node, to find its siblings again
        self.vidpid = vidpid          # fallback identity when even that node moved
        self.fds = {}
        self.down = {}                # dev -> error: interface that died, awaiting a re-scan
        self.queue = collections.deque(maxlen=256)
        self.lock = threading.Lock()
        self.error = None
        self.drops = 0
        self.rescans = 0
        self.rescan_at = 0.0
        self.rescan_gap = self.RESCAN_FIRST_S
        self.last_log = {}
        self.stopped = threading.Event()
        self.thread = None

    def start(self):
        if not self.enabled:
            return
        for node in list(self.nodes):
            self._open(node)
        # the thread runs even with nothing open: a keyboard plugged in later, or
        # renumbered by a re-plug, must be picked up without restarting the bridge
        self.thread = threading.Thread(target=self._loop, name='hid-input', daemon=True)
        self.thread.start()

    def _open(self, node):
        """Mirror one interface node; True when the descriptor is live."""
        try:
            fd = os.open(node['dev'], os.O_RDONLY | os.O_NONBLOCK)
        except OSError as e:
            self.error = f'{node["dev"]}: {e}'
            self._mark_down(node, str(e))
            return False
        self.fds[fd] = node
        self.down.pop(node['dev'], None)
        if node not in self.nodes:
            self.nodes.append(node)
        self.rescan_gap = self.RESCAN_FIRST_S
        return True

    def _mark_down(self, node, reason):
        self.down[node['dev']] = reason
        if node in self.nodes:
            self.nodes.remove(node)
        self.rescan_at = time.monotonic() + self.rescan_gap

    def _close_dead(self, fd, reason):
        node = self.fds.pop(fd, None)
        try:
            os.close(fd)
        except OSError:
            pass
        if node is None:
            return
        self.error = reason
        self._mark_down(node, reason)
        sys.stderr.write(f'in ! {node["dev"]}: mirror lost ({reason}), re-scanning\n')

    def _rescan(self):
        """Find the keyboard interfaces again.

        Re-plugging the cable renumbers hidraw, so the old path is simply gone and the
        only honest recovery is to re-discover the nodes by identity.
        """
        self.rescans += 1
        fresh = find_input_nodes(self.config_dev) if self.config_dev and os.path.exists(self.config_dev) else []
        if not fresh and self.vidpid:
            fresh = input_nodes_for(*self.vidpid)  # even the config node moved: match the device
        open_devs = {n['dev'] for n in self.fds.values()}
        for node in fresh:
            if node['dev'] in open_devs:
                continue
            if self._open(node):
                sizes = ', '.join(f'id {k} = {v} B' for k, v in sorted(node['reports'].items()))
                sys.stderr.write(f'in + {node["dev"]} ({sizes}): mirror back\n')
        if self.fds:
            self.error = None
            self.down.clear()
            self.rescan_gap = self.RESCAN_FIRST_S
            self.rescan_at = 0.0
            return
        self.rescan_gap = min(self.rescan_gap * 2, self.RESCAN_MAX_S)
        self.rescan_at = time.monotonic() + self.rescan_gap

    def _loop(self):
        while not self.stopped.is_set():
            if not self.fds:
                if time.monotonic() >= self.rescan_at:
                    self._rescan()
                else:
                    self.stopped.wait(0.2)
                continue
            fds = list(self.fds)
            try:
                readable, _, _ = select.select(fds, [], [], 0.2)
            except (OSError, ValueError):
                self.stopped.wait(0.05)  # descriptor vanished mid-select: retry on what is left
                continue
            for fd in readable:
                try:
                    data = os.read(fd, 4096)
                except BlockingIOError:
                    continue
                except OSError as e:
                    who = self.fds.get(fd, {'dev': '?'})['dev']
                    reason = f'{e.__class__.__name__} [errno {e.errno}]'
                    if e.errno in self.FATAL_READ_ERRNOS:
                        self._close_dead(fd, reason)
                    else:
                        self.error = f'{who}: {reason}'
                    continue
                report = self._decode(self.fds[fd], data)
                self._log(fd, data, report)
                if report is None:
                    continue
                with self.lock:
                    before = len(self.queue)
                    self.queue.append(report)
                    if len(self.queue) == before:  # deque(maxlen) overwrote the oldest
                        self.drops += 1
            if self.down and time.monotonic() >= self.rescan_at:
                self._rescan()
        for fd in list(self.fds):
            try:
                os.close(fd)
            except OSError:
                pass
        self.fds.clear()

    @staticmethod
    def _kind(node, rid):
        """Channel kind of a report id.

        kinds is keyed by int on the way in and by str after a JSON round trip, so
        a plain .get(str(rid)) used to miss every time and hand the analog channel
        back as 'kbd' - which the page then decoded as a key bitmap.
        """
        for k, v in node.get('kinds', {}).items():
            if int(k) == rid:
                return v
        return 'kbd'

    @staticmethod
    def _decode(node, data):
        """hidraw read = report id byte + payload; keep the channel kind."""
        reports = {int(k): v for k, v in node['reports'].items()}
        if len(data) >= 1 and data[0] in reports and len(data) - 1 == reports[data[0]]:
            return {'id': data[0], 'kind': InputWatcher._kind(node, data[0]), 'hex': data[1:].hex()}
        if 0 in reports and len(data) == reports[0]:  # id-less device mirrored without a prefix
            return {'id': 0, 'kind': InputWatcher._kind(node, 0), 'hex': data.hex()}
        return None

    def _log(self, fd, data, report):
        """One readable line per node per 50 ms: enough to reverse a format.

        The magnetism channel can stream at the report rate, so a naive log would
        bury everything else; suppressed lines are counted and reported instead.
        """
        now = time.monotonic()
        last = self.last_log.get(fd)
        if last and now - last[0] < LOG_MIN_S:
            self.last_log[fd] = (last[0], last[1] + 1)
            return
        skipped = last[1] if last else 0
        self.last_log[fd] = (now, 0)
        what = (
            f"id {report['id']} {report['kind']}: {bytes.fromhex(report['hex']).hex()}"
            if report
            else f"неизвестный репорт ({len(data)} Б): {data.hex()}"
        )
        sys.stderr.write(f"in {self.fds[fd]['dev']} {what}" + (f"  (+{skipped})" if skipped else '') + "\n")

    def drain(self, limit=40):
        with self.lock:
            out = [self.queue.popleft() for _ in range(min(limit, len(self.queue)))]
        return out

    def stop(self):
        self.stopped.set()

    def describe(self):
        live = [
            {
                'dev': n['dev'],
                'reports': {str(k): v for k, v in n['reports'].items()},
                'kinds': {str(k): v for k, v in n.get('kinds', {}).items()},
                'listening': True,
            }
            for n in self.nodes
        ]
        # an interface that died is reported as down instead of disappearing from the
        # list: the page has to be able to say "presses are not mirrored right now",
        # and 'listening: true' on a dead node used to hide exactly that
        down = [
            {'dev': dev, 'reports': {}, 'kinds': {}, 'listening': False, 'error': err}
            for dev, err in self.down.items()
        ]
        return live + down


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    hid: Hid = None  # type: ignore[assignment]
    watcher: 'InputWatcher' = None  # type: ignore[assignment]
    lock = threading.Lock()
    token: str | None = None

    def _cors(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Headers', 'content-type,x-hid-token')
        self.send_header('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')
        # Cache the preflight: a keepalive request leaving with the page has no
        # time to negotiate an OPTIONS round trip, so without this the browser
        # just drops it (that is how the travel channel stayed armed).
        self.send_header('Access-Control-Max-Age', '600')

    def _allowed(self):
        if self.token is None:
            return True
        return self.headers.get('X-Hid-Token', '') == self.token

    def _json(self, code, payload):
        body = json.dumps(payload).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self._cors()
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass  # client is gone

    def _body(self):
        n = int(self.headers.get('Content-Length') or 0)
        if n <= 0 or n > 4096:
            return {}
        try:
            return json.loads(self.rfile.read(n).decode())
        except (ValueError, UnicodeDecodeError):
            return {}

    def log_message(self, fmt, *args):  # keep the console useful, not chatty
        sys.stderr.write(f'{self.command} {self.path} {fmt % args}\n')

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.send_header('Content-Length', '0')
        self.end_headers()

    def do_GET(self):
        if self.path.split('?')[0] != '/ping':
            return self._json(404, {'ok': False, 'error': 'unknown path'})
        info = dict(self.hid.dev)
        info.update(
            ok=True,
            bridge='akko-hid-bridge/1',
            opened=self.hid.fd is not None,
            tokenRequired=self.token is not None,
            inputs=self.watcher.describe() if self.watcher else [],
            inputError=self.watcher.error if self.watcher else 'bridge has no input watcher',
        )
        self._json(200, info)

    def do_POST(self):
        route = self.path.split('?')[0]
        if route not in ('/send', '/read', '/reset', '/input'):
            return self._json(404, {'ok': False, 'error': 'unknown path'})
        if not self._allowed():
            return self._json(403, {'ok': False, 'error': 'missing or wrong X-Hid-Token'})
        body = self._body()
        try:
            self.hid.ensure_open()
        except OSError as e:
            return self._json(503, {'ok': False, 'error': f'{self.hid.path} недоступен: {e}'})
        try:
            if route == '/send':
                tx = (body.get('tx') or '').lower()
                if not HEX64.match(tx):
                    return self._json(400, {'ok': False, 'error': 'tx must be 128 hex chars'})
                with self.lock:
                    self.hid.send(bytes.fromhex(tx))
                    time.sleep(SETTLE_S)
                # the command byte is the only part worth reading in a log: it says
                # what the page asked for without dumping 64 bytes per write
                sys.stderr.write(f'out cmd {tx[:4]}\n')
                return self._json(200, {'ok': True})
            if route == '/read':
                with self.lock:
                    rx = self.hid.read_answer()
                return self._json(200, {'ok': True, 'rx': rx.hex()})
            if route == '/input':
                # /input is gated by the same token as writes: mirrored key
                # presses are exactly as private as the keyboard itself.
                return self._json(200, {'ok': True, 'reports': self.watcher.drain()})
            self.hid.open()
            return self._json(200, {'ok': True, **self.hid.dev})
        except OSError as e:
            # Only a vanished device (ENODEV) invalidates the handle, so that
            # /ping stops claiming the board is open — it is how the page learns
            # about a remote unplug (no HID events travel over HTTP).
            if e.errno == errno.ENODEV:
                self.hid.close()
            return self._json(500, {'ok': False, 'error': f'{e.__class__.__name__} [errno {e.errno}]: {e}'})
        except (BrokenPipeError, ConnectionResetError):
            pass  # the page navigated away mid-request; nothing left to answer


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--dev', default='/dev/hidraw2', help='hidraw node of the config interface')
    ap.add_argument('--host', default='127.0.0.1', help='bind address (loopback unless you know better)')
    ap.add_argument('--port', type=int, default=3815)
    ap.add_argument('--token', default=None, help='required X-Hid-Token; mandatory off loopback')
    ap.add_argument('--no-input', action='store_true',
                    help='do not mirror key-press input reports (no press animation in the page)')
    args = ap.parse_args()

    loopback = args.host in ('127.0.0.1', '::1', 'localhost')
    if not loopback and not args.token:
        ap.error('--token is required when binding to a non-loopback address: anyone on that '
                 'network could write to your keyboard')
    if not os.path.exists(args.dev):
        ap.error(f'{args.dev} not found — is the keyboard plugged into THIS machine? '
                 f'(see research/setup-udev.sh for permissions)')

    try:
        hid = Hid(args.dev)
    except OSError as e:
        ap.error(f'cannot open {args.dev}: {e} (udev rule missing?)')

    vid, pid = hid.dev.get('vid'), hid.dev.get('pid')
    watcher = InputWatcher(
        [] if args.no_input else find_input_nodes(args.dev),
        enabled=not args.no_input,
        config_dev=args.dev,
        vidpid=(vid, pid) if vid and pid else None,
    )
    watcher.start()

    Handler.hid = hid
    Handler.watcher = watcher
    Handler.token = args.token
    with Server((args.host, args.port), Handler) as srv:
        print(f'hid-bridge: {args.dev} ({hid.dev.get("name") or "?"} '
              f'{hid.dev.get("vid"):x}:{hid.dev.get("pid"):x}) -> http://{args.host}:{args.port}',
              file=sys.stderr)
        print('page side:  http://<this host>:5173/?hid=http://<this host>:%d' % args.port,
              file=sys.stderr)
        if watcher.nodes:
            for node in watcher.nodes:
                sizes = ', '.join(
                    f'id {k} = {v} B {node["kinds"].get(k, "kbd")}'
                    for k, v in sorted(node['reports'].items())
                )
                print(f'live reports: {node["dev"]} ({sizes})', file=sys.stderr)
        else:
            print('live reports: none found — the travel animation stays pointer-only'
                  + (f' ({watcher.error})' if watcher.error else ''), file=sys.stderr)
        try:
            srv.serve_forever()
        except KeyboardInterrupt:
            pass
    watcher.stop()
    hid.close()


if __name__ == '__main__':
    main()
