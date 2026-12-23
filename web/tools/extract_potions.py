"""从游戏 pck 导出药水图标：potion_atlas 上的每个 .tres 区域，外加空栏位占位图。"""
import io
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import extract_pck as ep
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "public", "icons", "potions")
EMPTY = os.path.join(ROOT, "public", "icons", "potion_empty.png")


def load_atlas():
    path = next(e["path"] for e in ep.ENTRIES if "potion_atlas.png" in e["path"] and e["path"].endswith(".ctex"))
    raw = ep.read_entry(path)
    # 该图集是内嵌 WebP，不是常规 BC7；从 RIFF 头开始解
    pos = raw.find(b"RIFF")
    if pos < 0:
        raise SystemExit("potion_atlas 不是 WebP 载荷")
    return Image.open(io.BytesIO(raw[pos:])).convert("RGBA")


def main():
    atlas = load_atlas()
    os.makedirs(OUT, exist_ok=True)
    n = 0
    for e in ep.ENTRIES:
        path = e["path"]
        if not (path.startswith("images/atlases/potion_atlas.sprites/") and path.endswith(".tres")):
            continue
        txt = ep.read_entry(path).decode("utf-8", "replace")
        m = re.search(r"region = Rect2\(([-\d.]+), ([-\d.]+), ([-\d.]+), ([-\d.]+)\)", txt)
        if not m:
            continue
        x, y, w, h = (int(float(v)) for v in m.groups())
        name = os.path.splitext(os.path.basename(path))[0]
        atlas.crop((x, y, x + w, y + h)).save(os.path.join(OUT, name + ".png"))
        n += 1

    empty_path = next(e["path"] for e in ep.ENTRIES if "potion_placeholder" in e["path"] and e["path"].endswith(".ctex"))
    raw = ep.read_entry(empty_path)
    pos = raw.find(b"RIFF")
    empty = Image.open(io.BytesIO(raw[pos:])).convert("RGBA") if pos >= 0 else ep.ctex_png_bytes(empty_path)
    empty.save(EMPTY)
    print(f"药水图标 {n} 个 -> {OUT}")
    print(f"空栏位 -> {EMPTY} {empty.size}")


if __name__ == "__main__":
    main()