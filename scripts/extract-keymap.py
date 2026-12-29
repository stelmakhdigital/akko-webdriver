#!/usr/bin/env python3
"""Extract the J8 factory matrix and keymap for Akko 5075 V5 HE TMR (model id 3800).

Magnetic slot index == raw quad index in the official `defaultMatrix` of
device class J8 (research/akko-cloud-v4/app/dist/js/ca6eb213.js), because the
official app addresses magnetism via findIndexInDefaultMatrix() -> s/4 and
builds wire arrays of defaultMatrix.length/4 = 128 entries (gaps = 0).

Quad encoding (hidToMatrix/matrixToHid in index.291e3a00.js):
  [0,0,usage,0]  -> plain HID usage (kbd page)
  [3,0,233/234,0]-> consumer 音量加/音量减 (knob rotation)
  [10,14,0,0]    -> 键盘亮度3 (knob press)
  [13,2,1/2,0]   -> LEDBIRINC/LEDBIRDEC (LED brightness +/-)
Geometry: SVG <g id="#Keycode"><rect ...> from 4791d641.js.
"""
import argparse, json, re

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--write-keymap', action='store_true',
                    help='also rewrite src/device/keymap.json (off by default)')
args = parser.parse_args()

JS = 'research/akko-cloud-v4/app/dist/js/'

# usage -> keycode from the app's own {code,value,x,y,w,h} layout tables
app = open(JS + 'index.291e3a00.js', encoding='utf8', errors='replace').read()
usage2code: dict[int, str] = {}
for s in (m.start() for m in re.finditer(r'\[\{code:"[A-Za-z]+",(?:label|value):', app)):
    seg = app[s:s + 40000]
    tbl = seg[: seg.find('}]') + 2]
    for c, v in re.findall(r'code:"(\w+)",value:(\d+)', tbl):
        usage2code[int(v)] = c
usage2code.update({
    0xE0: 'ControlLeft', 0xE1: 'ShiftLeft', 0xE2: 'AltLeft', 0xE3: 'MetaLeft',
    0xE4: 'ControlRight', 0xE5: 'ShiftRight', 0xE6: 'AltRight', 0xE7: 'MetaRight',
    0x4A: 'Home', 0x4B: 'PageUp', 0x4C: 'Delete', 0x4D: 'End', 0x4E: 'PageDown',
    0x4F: 'ArrowRight', 0x50: 'ArrowLeft', 0x51: 'ArrowDown', 0x52: 'ArrowUp',
    0x46: 'PrintScreen', 0x47: 'ScrollLock', 0x48: 'Pause',
})

# The USB HID Keyboard/Keypad page is contiguous for letters and digits:
# a=0x04..z=0x1D, 1=0x1E..0=0x27. One of the vendor's own layout tables crosses
# the last two letters (index.291e3a00.js carries code:"KeyY",value:29 and
# code:"KeyZ",value:28 right next to the correct pair), and the loop above lets
# the last table seen win - that is how keymap.json once gave the Y cap the Z
# slot's keycode, and the deck lit Z when the user pressed Y. The canonical
# pairs are applied after the vendor tables, so a crossed legend cannot win.
CANON = {4 + i: f'Key{c.upper()}' for i, c in enumerate('abcdefghijklmnopqrstuvwxyz')}
CANON.update({30 + i: f'Digit{d}' for i, d in enumerate('1234567890')})
for usage, code in CANON.items():
    if usage2code.get(usage) not in (None, code):
        print(f'crossed vendor legend at usage {usage}: {usage2code[usage]} -> {code}')
usage2code.update(CANON)

SPECIAL = {
    (3, 233): ('VolumeUp', True), (3, 234): ('VolumeDown', True),
    (10, 14): ('KnobPress', True), (10, 1): ('FnLayerKey', False),
    (13, 1): ('LEDBoost', False), (13, 2): ('LEDReduc', False),
}

cls = open(JS + 'ca6eb213.js', encoding='utf8', errors='replace').read()
i = cls.find('class J8 extends')
flat = [int(x) for x in re.search(r'defaultMatrix=\[([\d,]+)\]', cls[i:i + 40000]).group(1).split(',')]
quads = [flat[j * 4:j * 4 + 4] for j in range(128)]


def resolve(q: list[int]) -> dict | None:
    p0, p1, p2, p3 = q
    if not any(q):
        return None
    if p0 == 0 and p1 == 0 and p3 == 0:
        return {'key': usage2code[p2], 'usage': p2, 'knob': False}
    key, knob = SPECIAL[(p0, p1 if p0 == 10 else p2)]
    return {'key': key, 'usage': None, 'knob': knob}


# geometry from the 5075 SVG component
svg = open(JS + '4791d641.js', encoding='utf8', errors='replace').read()
geom: dict[str, dict] = {}
for g in re.finditer(r'<g id="(#\w+)"[^>]*>(.*?)</g>', svg, re.S):
    key = g.group(1)[1:]
    r = re.search(r'<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"', g.group(2))
    if r:
        box = {'x': float(r.group(1)), 'y': float(r.group(2)),
               'w': float(r.group(3)), 'h': float(r.group(4))}
    else:  # knob etc. drawn as a circle
        c = re.search(r'<circle[^>]*cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)"', g.group(2))
        if not c:
            continue
        box = {'x': float(c.group(1)) - float(c.group(3)), 'y': float(c.group(2)) - float(c.group(3)),
               'w': 2 * float(c.group(3)), 'h': 2 * float(c.group(3))}
    t = re.search(r'<tspan[^>]*>([^<]*)</tspan>', g.group(2))
    if key not in geom:
        geom[key] = {**box, 'label': (t.group(1) if t else key).strip()}

# the knob circle sits in its own group with a generated clip-path id, not in #Volume_Brightness
k = re.search(r'<circle id="Knob" cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)"', svg)
if k:
    cx, cy, r_ = (float(k.group(n)) for n in (1, 2, 3))
    geom['Volume_Brightness'] = {'x': cx - r_, 'y': cy - r_, 'w': 2 * r_, 'h': 2 * r_, 'label': 'Knob'}

# special-cell geometry aliases (how the SVG draws them)
ALIAS = {'FnLayerKey': 'Fn', 'VolumeUp': 'AudioVolumeUp',
         'VolumeDown': 'AudioVolumeDown', 'KnobPress': 'Volume_Brightness'}
keys = []
for slot, q in enumerate(quads):
    r = resolve(q)
    if r is None:
        continue
    g = geom.get(ALIAS.get(r['key'], r['key']),
                 {'x': None, 'y': None, 'w': None, 'h': None, 'label': r['key']})
    keys.append({'slot': slot, **r, **g})

missing = [k['key'] for k in keys if k['x'] is None]
with open('src/device/default-matrix.json', 'w') as f:
    json.dump(flat, f)
print(f'default-matrix.json: {len(flat)} bytes from J8.defaultMatrix')
if args.write_keymap:
    with open('src/device/keymap.json', 'w') as f:
        json.dump(keys, f, ensure_ascii=False, indent=1)
    print(f'keymap.json: {len(keys)} slots, geometry matched {len(keys) - len(missing)}')
else:
    print('keymap.json: unchanged (pass --write-keymap to regenerate)')
if missing:
    print('no geometry (special keys):', missing)
