#!/usr/bin/env python3
"""从《杀戮尖塔 2》的 Godot pck 里取 UI 贴图（地图图标就是这么做出来的）。

依赖：python -m pip install texture2ddecoder pillow

用法：
  python extract_pck.py list  map           # 按关键字列文件
  python extract_pck.py get   <pck 内路径>  # 原样导出到 out/
  python extract_pck.py icons               # 导出 ui_atlas 上所有地图图标到 out/icons/

说明：
  - pck 版本 3（Godot 4.5），目录未加密；条目偏移要加上头里的 file_base（这里是 112）。
  - 贴图是 .ctex（GST2 头 + BC7 / 内嵌 WebP 主体），按 region 从图集裁切。
  - 图集分页（ui_atlas_0 / ui_atlas_1），每个 .tres 自己写着用哪页，别假设都在第 0 页。
"""
import json
import os
import re
import struct
import sys

GAME = os.environ.get("STS2_GAME_DIR", "")
PCK = os.environ.get("STS2_PCK") or os.path.join(GAME, "SlayTheSpire2.pck")
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "out")
FILE_BASE = 112


def load_index():
    if not PCK:
        raise SystemExit("请先设置 STS2_GAME_DIR（游戏目录）或 STS2_PCK 环境变量")
    with open(PCK, "rb") as f:
        magic = f.read(4)
        assert magic == b"GDPC", "不是 Godot pck"
        f.read(20)  # pack_ver / engine 版本
        file_base, dir_offset = struct.unpack("<2Q", f.read(16))
        f.seek(dir_offset)
        (count,) = struct.unpack("<I", f.read(4))
        entries = []
        for _ in range(count):
            (plen,) = struct.unpack("<I", f.read(4))
            path = f.read(plen).rstrip(b"\x00").decode("utf-8", "replace")
            pad = (4 - plen % 4) % 4
            if pad:
                f.read(pad)
            ofs, size = struct.unpack("<2Q", f.read(16))
            f.read(16)  # md5
            (flags,) = struct.unpack("<I", f.read(4))
            entries.append({"path": path, "ofs": ofs, "size": size, "flags": flags})
    return entries, file_base


ENTRIES, FILE_BASE = load_index()
BY_PATH = {e["path"]: e for e in ENTRIES}


def read_entry(path):
    e = BY_PATH.get(path)
    if e is None:
        raise SystemExit("pck 里没有： " + path)
    with open(PCK, "rb") as f:
        f.seek(FILE_BASE + e["ofs"])
        return f.read(e["size"])


def write_out(path, data):
    dest = os.path.join(OUT, path.replace("/", os.sep))
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    with open(dest, "wb") as o:
        o.write(data)
    print(f"{len(data):>9}  {dest}")


def ctex_png_bytes(path):
    """把 .ctex 解成 PIL.Image（BC1/BC3/BC7，或内嵌 WebP）。

    重要：texture2ddecoder 的 decode_bc* 输出是 BGRA 字节序，必须交换 R/B 后再
    按 RGBA 建图；直接 Image.frombytes("RGBA", ...) 会把红蓝通道接反。
    """
    import texture2ddecoder as t2d
    from io import BytesIO
    from PIL import Image

    def from_bgra(data):
        im = Image.frombytes("RGBA", (w, h), data)
        r, g, b, a = im.split()
        return Image.merge("RGBA", (b, g, r, a))

    raw = read_entry(path) if path in BY_PATH else open(path, "rb").read()
    w, h = struct.unpack("<2I", raw[8:16])
    fmt = struct.unpack("<I", raw[48:52])[0]     # Godot Image::Format：19=DXT5/BC3，22=BPTC/BC7
    # 部分独立贴图（如战斗牌堆）用 format 5 存 WebP：52 处是长度，56 起是 RIFF。
    if raw[56:60] == b"RIFF":
        return Image.open(BytesIO(raw[56:])).convert("RGBA")
    if raw[52:56] == b"RIFF":
        return Image.open(BytesIO(raw[52:])).convert("RGBA")
    payload = raw[52:]
    if fmt == 19:
        return from_bgra(t2d.decode_bc3(payload, w, h))
    if fmt == 17:
        return from_bgra(t2d.decode_bc1(payload, w, h))
    return from_bgra(t2d.decode_bc7(payload, w, h))


def cmd_list(keyword):
    for e in ENTRIES:
        if keyword.lower() in e["path"].lower():
            print(f"{e['size']:>9}  {e['path']}")


def cmd_get(paths):
    for p in paths:
        write_out(p, read_entry(p))


def cmd_icons(prefix="images/atlases/ui_atlas.sprites/map/"):
    pages = {}
    n = 0
    for e in ENTRIES:
        if not (e["path"].startswith(prefix) and e["path"].endswith(".tres")):
            continue
        txt = read_entry(e["path"]).decode("utf-8", "replace")
        region = re.search(r"region = Rect2\(([-\d.]+), ([-\d.]+), ([-\d.]+), ([-\d.]+)\)", txt)
        atlas = re.search(r'path="res://([^"]+)"', txt)
        if not (region and atlas):
            continue
        page = atlas.group(1)
        if page not in pages:
            base = os.path.basename(page)   # 导入产物只保留文件名，没带目录
            ctex = next(x["path"] for x in ENTRIES if base in x["path"] and x["path"].endswith(".ctex"))
            pages[page] = ctex_png_bytes(ctex)
            print("图集", page, pages[page].size)
        x, y, w, h = (float(v) for v in region.groups())
        name = os.path.splitext(os.path.basename(e["path"]))[0]
        img = pages[page].crop((int(x), int(y), int(x + w), int(y + h)))
        dest = os.path.join(OUT, "icons", name + ".png")
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        img.save(dest)
        n += 1
    print("导出图标", n)


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else "help"
    if cmd == "list":
        cmd_list(sys.argv[2] if len(sys.argv) > 2 else "")
    elif cmd == "get":
        cmd_get(sys.argv[2:])
    elif cmd == "icons":
        cmd_icons(*(sys.argv[2:3]))
    else:
        print(__doc__)
