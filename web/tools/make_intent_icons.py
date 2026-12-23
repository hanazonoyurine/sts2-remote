import os, io, re, sys
from PIL import Image
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import extract_pck as ep

NAMES = ['intent_attack_1', 'intent_attack_2', 'intent_attack_3', 'intent_attack_4', 'intent_attack_5',
         'intent_buff', 'intent_debuff', 'intent_defend', 'intent_heal', 'intent_stun', 'intent_sleep',
         'intent_summon', 'intent_escape', 'intent_unknown', 'intent_death_blow', 'intent_status_card',
         'intent_card_debuff']

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'icons')


def decode(path):
    raw = ep.read_entry(path)
    if raw[56:60] == b'RIFF':
        return Image.open(io.BytesIO(raw[56:])).convert('RGBA')
    return ep.ctex_png_bytes(path)


def trim(img, pad=2):
    box = img.split()[-1].point(lambda v: 255 if v > 8 else 0).getbbox()
    img = img.crop(box)
    out = Image.new('RGBA', (img.width + pad * 2, img.height + pad * 2), (0, 0, 0, 0))
    out.paste(img, (pad, pad))
    return out


found = {}
for name in NAMES:
    prefix = '.godot/imported/' + name + '.png-'
    path = next((e['path'] for e in ep.ENTRIES if e['path'].startswith(prefix) and e['path'].endswith('.ctex')), None)
    if not path:
        print('missing', name)
        continue
    img = trim(decode(path))
    short = name.replace('intent_', '')
    img.save(os.path.join(OUT, 'intent_' + short + '.png'))
    found[name] = img
    print(name, img.size)

cell = 80
sheet = Image.new('RGBA', (cell * 6, cell * 3), (16, 18, 22, 255))
x = y = 0
for name in NAMES:
    if name not in found:
        continue
    img = found[name].copy()
    img.thumbnail((64, 64))
    sheet.paste(img, (x * cell + 8, y * cell + 8), img)
    x += 1
    if x == 6:
        x = 0
        y += 1
sheet.save(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'intent-sheet.png'))
