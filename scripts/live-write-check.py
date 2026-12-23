#!/usr/bin/env python3
"""Live write round-trip check for Akko 5075 V5 TMR via /dev/hidraw2.

Native counterpart of src/protocol/client.ts (WebHID path is browser-only).
For every test: snapshot -> write -> read-back verify -> restore -> verify
restore. Restores run even on failure. Report-rate test runs last (device
may re-enumerate on rate change). Never touches firmware / bootloader.

Usage: ./live-write-check.py [--only kb,sleep,light,keymap,macro,snap,report]
"""
import fcntl, json, os, sys, time

DEV = '/dev/hidraw2'
RATES = [8000, 4000, 2000, 1000, 500, 250, 125]


def ioc(rw, nr, n):
    return (rw << 30) | (n << 16) | (ord('H') << 8) | nr


def cksum(f, bit8=False):
    at = 8 if bit8 else 7
    f[at] = (0xFF - (sum(f[:at]) & 0xFF)) & 0xFF
    return f


class Hid:
    def __init__(self):
        self.fd = None
        self.open()

    def open(self):
        if self.fd is not None:
            try:
                os.close(self.fd)
            except OSError:
                pass
        self.fd = os.open(DEV, os.O_RDWR)

    def send(self, frame):
        fcntl.ioctl(self.fd, ioc(3, 6, 64), bytes(frame))

    def recv(self):
        r = bytearray(65)
        fcntl.ioctl(self.fd, ioc(3, 7, 65), r)
        return bytes(r[1:])

    def command(self, cmd, extra=b'', bit8=False, tries=6, accept_zero=False, delay=0.06):
        f = bytearray(64)
        f[0] = cmd
        f[1:1 + len(extra)] = extra
        cksum(f, bit8)
        self.send(f)
        time.sleep(0.05)  # hidraw: let device update feature buffer before read
        for _ in range(tries):
            self.recv()  # discard: first read can be the previous report
            time.sleep(0.05)
            r = self.recv()
            if accept_zero or r[0] != 0:
                return r
            time.sleep(delay)
        raise RuntimeError(f'no answer to 0x{cmd:02x}')

    def send_raw(self, frame, bit8=False, settle=0.12):
        f = bytearray(frame) + bytearray(64 - len(frame))
        cksum(f, bit8)
        self.send(f)
        if settle:
            time.sleep(settle)


# ---- magnetism -----------------------------------------------------------
def get_mag_bytes(h, param, pages):
    out = bytearray()
    for p in range(pages):
        out += h.command(0xE5, bytes([param, 1, p]), accept_zero=True)
    return bytes(out)


def get_mag_u16(h, param, pages):
    b = get_mag_bytes(h, param, pages)
    return [b[i] | (b[i + 1] << 8) for i in range(0, len(b), 2)]


def set_simple(h, param, slot, vals, last=True, settle=0.35):
    f = bytearray(64)
    f[0], f[1], f[2], f[3], f[4] = 0x65, param, 0, slot, 1 if last else 0
    f[8:8 + len(vals)] = vals  # value bytes start at offset 8 (live-verified)
    cksum(f)
    h.send(f)
    time.sleep(settle)


def set_chunk(h, param, values, start_slot, settle=0.35):
    f = bytearray(64)
    f[0], f[1], f[2], f[3], f[4] = 0x65, param, 1, start_slot // 28, 1
    for i, v in enumerate(values):
        f[8 + 2 * i] = v & 0xFF
        f[8 + 2 * i + 1] = v >> 8
    cksum(f)
    h.send(f)
    time.sleep(settle)


# ---- keymatrix -----------------------------------------------------------
def get_keymatrix(h, layer):
    out = bytearray(512)
    for p in range(8):
        r = h.command(0x8A, bytes([0, 255, p, layer]), accept_zero=True)
        out[p * 64:(p + 1) * 64] = r
    return bytes(out)


def set_quad(h, layer, slot, quad, settle=0.15):
    f = bytearray(64)
    f[0], f[1], f[2], f[5] = 0x0A, layer, slot, 1
    f[8:12] = quad
    cksum(f)
    h.send(f)
    time.sleep(settle)


# ---- macro ---------------------------------------------------------------
def get_macro_pages(h, slot):
    pages = []
    for p in range(4):
        r = h.command(0x8B, bytes([slot, p]), accept_zero=True)
        if not any(r) or all(b == 0xFF for b in r):  # empty slot = zero or 0xFF fill
            break
        pages.append(r)
    return pages


def decode_macro(pages):
    if not pages:
        return 0, []
    flat = b''.join(pages)
    rep = flat[0] | (flat[1] << 8)
    ev, i = [], 2
    while i + 4 <= len(flat):
        code, b1, lo, hi = flat[i:i + 4]
        i += 4
        if 4 <= code <= 244:
            ev.append(('down' if b1 > 127 else 'up', code))
            if b1 & 0x7F:
                ev.append(('delay', b1 & 0x7F))
                i -= 2
            else:
                ev.append(('delay', lo | (hi << 8)))
        else:
            break
    return rep, ev


def set_macro(h, slot, buf, settle=0.06):
    chunks = [p for p in range(5) if any(buf[p * 56:(p + 1) * 56])]
    for idx, p in enumerate(chunks):
        f = bytearray(64)
        f[0], f[1], f[2], f[3], f[4] = 0x0B, slot, p, 56, 1 if idx == len(chunks) - 1 else 0
        f[8:64] = buf[p * 56:(p + 1) * 56]
        cksum(f)
        h.send(f)
        time.sleep(settle)


def clear_macro(h, slot, settle=0.06):
    f = bytearray(64)
    f[0], f[1], f[2], f[3], f[4] = 0x0B, slot, 0, 56, 1
    cksum(f)
    h.send(f)
    time.sleep(settle)


# ---- system / light ------------------------------------------------------
def get_kboption(h):
    return h.command(0x89)


def get_sleep(h):
    return h.command(0x91)


def get_led(h):
    return h.command(0x87)


def get_rate(h):
    return RATES[h.command(0x83)[2]]


def set_rate(h, hz):
    f = bytearray(64)
    f[0], f[2] = 0x03, RATES.index(hz)
    cksum(f)
    h.send(f)
    time.sleep(0.3)


def result(name, ok, detail, status='PASS'):
    print(f'[{status}] {name}: {detail}')
    return {'name': name, 'status': status if ok else 'FAIL', 'detail': detail}


def test_kboption(h):
    orig = get_kboption(h)
    try:
        test = bytearray(orig)
        test[2], test[3], test[4], test[5] = 1, 1, 2, 1  # fn=1 lock rt=50 wasd
        if list(test[2:6]) == list(orig[2:6]):
            test[3] = 1 - test[3]
        h.send_raw(bytes([0x09]) + bytes(test[1:6]), settle=0.12)  # [0,sys,fn,lock,rt,wasd]
        back = get_kboption(h)
        ok = list(back[2:6]) == list(test[2:6]) and back[1] == orig[1]
        return ok, f'test fn/lock/rt/wasd={list(test[2:6])} -> read {list(back[2:6])} (sys preserved {orig[1]})', 'PASS'
    finally:
        h.send_raw(bytes([0x09]) + bytes(orig[1:6]), settle=0.12)
        back = get_kboption(h)
        if list(back[1:6]) != list(orig[1:6]):
            raise RuntimeError(f'kboption restore failed: {list(back[1:6])} != {list(orig[1:6])}')


def test_sleep(h):
    orig = get_sleep(h)
    def vals(r):
        return [r[i] | (r[i + 1] << 8) for i in (8, 10, 12, 14)]
    test_vals = [300, 900, 1200, 1800]
    if vals(orig) == test_vals:
        test_vals = [60, 120, 600, 600]
    try:
        f = bytearray(64)
        f[0] = 0x11
        for j, v in enumerate(test_vals):
            f[8 + 2 * j], f[8 + 2 * j + 1] = v & 0xFF, v >> 8
        cksum(f)
        h.send(f)
        time.sleep(0.12)
        back = get_sleep(h)
        return vals(back) == test_vals, f'test {test_vals} -> read {vals(back)}', 'PASS'
    finally:
        f = bytearray(64)
        f[0] = 0x11
        f[1:16] = orig[1:16]
        cksum(f)
        h.send(f)
        time.sleep(0.12)
        if vals(get_sleep(h)) != vals(orig):
            raise RuntimeError('sleep restore failed')


def test_light(h):
    orig = get_led(h)
    test = bytes([1, 0, 4, 8, 0, 255, 0])  # AlwaysOn speed3 bright4 normal green
    try:
        h.send_raw(bytes([0x07]) + test, bit8=True, settle=0.4)
        back = get_led(h)
        return list(back[1:8]) == list(test), f'test bytes1..7={list(test)} -> read {list(back[1:8])}', 'PASS'
    finally:
        h.send_raw(bytes([0x07]) + bytes(orig[1:8]), bit8=True, settle=0.4)
        if list(get_led(h)[1:8]) != list(orig[1:8]):
            raise RuntimeError('light restore failed')


def test_keymap(h):
    orig = get_keymatrix(h, 0)
    orig_quad = list(orig[32:36])
    if orig_quad != [0, 0, 20, 0]:
        return True, f'slot 8 quad {orig_quad} is not factory Q; skipped (user config)', 'SKIP'
    try:
        set_quad(h, 0, 8, [0, 0, 4, 0])  # Q -> A
        back = list(get_keymatrix(h, 0)[32:36])
        return back == [0, 0, 4, 0], f'Q->A read {back}', 'PASS'
    finally:
        set_quad(h, 0, 8, orig_quad)
        for _ in range(3):
            if list(get_keymatrix(h, 0)[32:36]) == orig_quad:
                break
            time.sleep(0.15)
        else:
            raise RuntimeError('keymap restore failed')


def test_macro(h):
    orig_pages = get_macro_pages(h, 49)
    if any(any(p) for p in orig_pages):
        return True, 'slot 49 not empty; skipped (user macro)', 'SKIP'
    buf = bytearray(256)
    buf[2:6] = bytes([4, 30 | 128, 4, 30])  # A down/up, delay 30 each
    try:
        set_macro(h, 49, bytes(buf))
        rep, ev = decode_macro(get_macro_pages(h, 49))
        ok_write = rep == 0 and ev == [('down', 4), ('delay', 30), ('up', 4), ('delay', 30)]
        clear_macro(h, 49)
        rep2, ev2 = decode_macro(get_macro_pages(h, 49))
        ok_clear = rep2 == 0 and ev2 == []
        return ok_write and ok_clear, f'write ok={ok_write} ({rep},{ev}); clear ok={ok_clear} ({rep2},{ev2})', 'PASS'
    except Exception:
        clear_macro(h, 49)
        raise


def test_snap(h):
    modes = get_mag_bytes(h, 7, 2)
    snap = get_mag_bytes(h, 9, 2)
    if (modes[8] & 0x7F) or (modes[9] & 0x7F) or snap[8] != 0xFF or snap[9] != 0xFF:
        return True, f'slots 8/9 already configured (modes {modes[8]}/{modes[9]}, snap {snap[8]}/{snap[9]}); skipped', 'SKIP'
    orig_snap = (snap[8], snap[9])
    try:
        for param, slot, val in [(7, 8, 7), (7, 9, 7), (9, 8, 9), (9, 9, 8)]:
            set_simple(h, param, slot, [val], last=(param, slot) == (9, 9))
        modes = get_mag_bytes(h, 7, 2)
        snap = get_mag_bytes(h, 9, 2)
        ok = (modes[8] & 0x7F) == 7 and (modes[9] & 0x7F) == 7 and snap[8] == 9 and snap[9] == 8
        set_simple(h, 7, 8, [0], last=False)
        set_simple(h, 7, 9, [0], last=True)
        modes = get_mag_bytes(h, 7, 2)
        ok &= (modes[8] & 0x7F) == 0 and (modes[9] & 0x7F) == 0
        return ok, 'pair 8<->9 set+verified, cleared to normal', 'PASS'
    finally:
        set_simple(h, 9, 8, [orig_snap[0]], last=False)
        set_simple(h, 9, 9, [orig_snap[1]], last=True)
        for _ in range(3):
            snap = get_mag_bytes(h, 9, 2)
            if snap[8] == orig_snap[0] and snap[9] == orig_snap[1]:
                break
            time.sleep(0.15)
        else:
            raise RuntimeError('snap restore failed')


def test_report(h):
    orig = get_rate(h)
    test = 4000 if orig != 4000 else 8000
    set_rate(h, test)
    for _ in range(50):
        try:
            h.open()
            if get_rate(h) == test:
                break
        except OSError:
            pass
        time.sleep(0.1)
    else:
        raise RuntimeError(f'report rate {test} not readable after re-enumeration wait')
    try:
        return True, f'{orig} -> {test} read-back ok', 'PASS'
    finally:
        set_rate(h, orig)
        for _ in range(50):
            try:
                h.open()
                if get_rate(h) == orig:
                    break
            except OSError:
                pass
            time.sleep(0.1)
        else:
            raise RuntimeError(f'report rate restore to {orig} failed')


# ---- user picture (per-key RGB) ----
def get_light_pic(h, layer=0):
    out = bytearray()
    for p in range(6):
        out += h.command(0x8C, bytes([layer, 255, p]), accept_zero=True)
    return bytes(out)


def set_light_pic(h, data, layer=0, settle=0.06):
    for p in range(7):
        f = bytearray(64)
        f[0], f[1], f[2], f[3] = 0x0C, layer, 255, p
        f[4] = 42 if p == 6 else 56
        f[5] = 1 if p == 6 else 0
        f[8:64] = data[p * 56:(p + 1) * 56]
        cksum(f)
        h.send(f)
        time.sleep(settle)


def test_lightpic(h):
    orig = get_light_pic(h)
    test = bytearray(orig)
    test[0:12] = bytes([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255])  # slots 0..3
    if bytes(test[0:12]) == bytes(orig[0:12]):
        test[0:12] = bytes([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
    try:
        set_light_pic(h, bytes(test))
        back = get_light_pic(h)
        ok = back[:378] == bytes(test[:378]) and back[378:] == orig[378:]
        return ok, f'slots 0..3 set -> read {list(back[0:12])} (want {list(test[0:12])}); bytes 378..383 preserved={back[378:] == orig[378:]}', 'PASS'
    finally:
        set_light_pic(h, orig)
        for _ in range(3):
            if get_light_pic(h)[:378] == orig[:378]:
                break
            time.sleep(0.15)
        else:
            raise RuntimeError('light picture restore failed')

TESTS = {
    'kb': test_kboption, 'sleep': test_sleep, 'light': test_light,
    'keymap': test_keymap, 'macro': test_macro, 'snap': test_snap, 'lightpic': test_lightpic, 'report': test_report,
}


def main():
    only = sys.argv[sys.argv.index('--only') + 1].split(',') if '--only' in sys.argv else list(TESTS)
    h = Hid()
    info = h.command(0x8F)
    model = info[1] | (info[2] << 8) | (info[3] << 16) | (info[4] << 24)
    print(f'device: model {model} fw {(info[8] << 8) | info[7]}')
    if model != 3800:
        sys.exit(f'abort: expected model 3800, got {model}')
    out = []
    for name in only:
        try:
            ok, detail, status = TESTS[name](h)
            out.append({'name': name, 'status': status if ok else 'FAIL', 'detail': detail})
        except Exception as e:
            out.append(result(name, False, f'ERROR: {e}'))
    print(json.dumps(out, ensure_ascii=False, indent=1))
    sys.exit(1 if any(r['status'] == 'FAIL' for r in out) else 0)


if __name__ == '__main__':
    main()
