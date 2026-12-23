import os, re, sys, io
from PIL import Image
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import extract_pck as ep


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


OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "public", "icons")

block = trim(decode(".godot/imported/block.png-98c34cb4e72978350ae408b777eb6242.ctex"))
block.save(os.path.join(OUT, "icon_block.png"))
print("block", block.size)

page_path = next(e["path"] for e in ep.ENTRIES if e["path"].endswith("ui_atlas.png-78118ec94f3dcd96fbcfc2693b9dbd71.bptc.ctex"))
page = decode(page_path)
print("page", page.size)

for e in ep.ENTRIES:
    p = e["path"]
    if not (p.startswith("images/atlases/ui_atlas.sprites/card/energy_") and p.endswith(".tres")):
        continue
    txt = ep.read_entry(p).decode("utf-8", "replace")
    m = re.search(r"region = Rect2\(([-\d.]+), ([-\d.]+), ([-\d.]+), ([-\d.]+)\)", txt)
    if not m:
        continue
    x, y, w, h = (float(v) for v in m.groups())
    name = os.path.splitext(os.path.basename(p))[0]
    img = trim(page.crop((int(x), int(y), int(x + w), int(y + h))))
    img.save(os.path.join(OUT, "icon_" + name + ".png"))
    print(name, img.size)
