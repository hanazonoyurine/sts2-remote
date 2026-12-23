import os, io, re, sys
from PIL import Image
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import extract_pck as ep

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "public", "icons")
POWER_OUT = os.path.join(OUT, "power")
CHARS = ["ironclad", "silent", "defect", "necrobinder", "regent", "fool"]


def decode(path):
    # ctex_png_bytes 已统一处理 BC* 的 BGRA→RGBA，WebP 也内置支持
    return ep.ctex_png_bytes(path)


def trim(img, pad=2):
    box = img.split()[-1].point(lambda v: 255 if v > 8 else 0).getbbox()
    if not box:
        return img
    img = img.crop(box)
    out = Image.new("RGBA", (img.width + pad * 2, img.height + pad * 2), (0, 0, 0, 0))
    out.paste(img, (pad, pad))
    return out


def imported(name):
    prefix = ".godot/imported/" + name + ".png-"
    return next((e["path"] for e in ep.ENTRIES if e["path"].startswith(prefix) and e["path"].endswith(".ctex")), None)


def import_ctex(import_path):
    txt = ep.read_entry(import_path).decode("utf-8", "replace")
    m = re.search(r'^path="res://([^"]+\.ctex)"', txt, re.M)
    if not m:
        m = re.search(r'^path\.[a-z0-9_]+="res://([^"]+\.ctex)"', txt, re.M)
    return m.group(1) if m else None


os.makedirs(POWER_OUT, exist_ok=True)
# 同一张图在 images/powers/ 和 images/powers/beta/ 下可能有不同版本（如 yah_power）。
# 优先使用正式版 images/powers/；只有正式版不存在时才回退 beta。
power_imports = {}
for e in ep.ENTRIES:
    p = e["path"]
    if not (p.startswith("images/powers/") and p.endswith(".png.import")):
        continue
    name = os.path.basename(p)[:-len(".png.import")]
    is_beta = p.startswith("images/powers/beta/")
    if name not in power_imports or (not is_beta and power_imports[name].find("/beta/") >= 0):
        power_imports[name] = p
made = 0
for name, p in sorted(power_imports.items()):
    src = import_ctex(p)
    if not src:
        print("missing ctEX for", p)
        continue
    img = trim(decode(src))
    img.save(os.path.join(POWER_OUT, name + ".png"))
    made += 1
print("power icons", made)

chars = {}
for name in CHARS:
    src = imported("character_icon_" + name)
    if not src:
        print("missing char", name)
        continue
    img = trim(decode(src))
    img.save(os.path.join(OUT, "char_" + name + ".png"))
    chars[name] = img
    print("char", name, img.size)

SAMPLE = ["shrink_power", "strength_power", "dexterity_power", "vulnerable_power", "weak_power",
          "poison_power", "block_next_turn_power", "ritual_power", "thorns_power", "metallicize_power",
          "artifact_power", "regeneration_power"]
cell = 72
cols = 6
rows = 3
sheet = Image.new("RGBA", (cell * cols, cell * rows), (16, 18, 22, 255))
i = 0
for name in SAMPLE + ["@" + k for k in chars]:
    path = os.path.join(POWER_OUT, name + ".png") if not name.startswith("@") else os.path.join(OUT, "char_" + name[1:] + ".png")
    if os.path.exists(path):
        img = Image.open(path).convert("RGBA")
        img.thumbnail((56, 56))
        x, y = (i % cols) * cell, (i // cols) * cell
        sheet.paste(img, (x + (cell - img.width) // 2, y + (cell - img.height) // 2), img)
    i += 1
sheet.save(os.path.join(os.path.dirname(os.path.abspath(__file__)), "power-sheet.png"))
print("sheet", i)
