#!/usr/bin/env python3
"""Read-only hardware probe for Akko 5075 V5 TMR (38ee:0001, hidraw2).

Usage: ./probe.py [GET_NAME ...]   (default: GET_INFOR)
Names: GET_INFOR GET_REV GET_REPORT GET_PROFILE GET_KBOPTION GET_LEDPARAM
       GET_DEBOUNCE GET_SLEEPTIME GET_KEYMATRIX_p<N>
       MAG_<PARAM>_p<N>  e.g. MAG_RT_TRIGGER_p0  (PARAM: TRIGGER RELEASE
       RT_TRIGGER RT_RELEASE DYN_START MT_HOLD DEADZONE KEYMODE DYN_FLAG SNAP)
Requires the udev rule from research/setup-udev.sh (rw on hidraw2).
Never sends SET commands.
"""
import fcntl, os, sys, time

DEV = '/dev/hidraw2'
# J8 -> i -> t (295b1b1f) opcodes, verified live 2026-12-23.
# NOTE: GET_KEYMATRIX (0x8a) returns raw page data (no header); use
# GET_KEYMATRIX_p<N> (default p0, layer 0).
CMDS = {  # read-only only
    'GET_REV': 0x80, 'GET_REPORT': 0x83, 'GET_PROFILE': 0x84,
    'GET_DEBOUNCE': 0x86, 'GET_LEDPARAM': 0x87, 'GET_KBOPTION': 0x89,
    'GET_INFOR': 0x8f, 'GET_SLEEPTIME': 0x91,
}
MAG = ['TRIGGER', 'RELEASE', 'RT_TRIGGER', 'RT_RELEASE', 'DYN_START',
       'MT_HOLD', 'DEADZONE', 'KEYMODE', 'DYN_FLAG', 'SNAP']

def ioc(rw, nr, n): return (rw << 30) | (n << 16) | (ord('H') << 8) | nr

def main():
    names = sys.argv[1:] or ['GET_INFOR']
    fd = os.open(DEV, os.O_RDWR)
    for name in names:
        p = bytearray(64)
        if name.startswith('MAG_'):
            param_s, page_s = name[4:].split('_p')
            p[0], p[1], p[2], p[3] = 0xE5, MAG.index(param_s), 1, int(page_s)
        elif name.startswith('GET_KEYMATRIX'):
            page = int(name.rsplit('_p', 1)[1]) if '_p' in name else 0
            p[0], p[1], p[2], p[3], p[4] = 0x8A, 0, 255, page, 0
        else:
            p[0] = CMDS[name]
        p[7] = (0xFF - (sum(p[:7]) & 0xFF)) & 0xFF
        fcntl.ioctl(fd, ioc(3, 6, 64), p)          # SET_REPORT
        time.sleep(0.03)
        r = bytearray(65); r[0] = 0
        fcntl.ioctl(fd, ioc(3, 7, 65), r)          # GET_REPORT (65B incl. id)
        data = bytes(r[1:])
        print(f"{name:24} {data.hex()}")
    os.close(fd)

if __name__ == '__main__':
    main()
