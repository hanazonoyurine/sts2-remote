"""从游戏 PCK 中提取游戏字体并裁剪为网页用的 WOFF2。

游戏字体以 Godot `.fontdata`（RSCC 分块 zstd 压缩的二进制资源）存在，
解压后内部是原始 OTF。这里用 fontTools 取出 OTF，并按网页现用到的
字符集裁剪成 woff2，生成到 public/fonts/（随仓库跟踪并打进发布包）。

思源系列（Source Han Serif / Source Code Pro）的 OFL 许可证带保留字体名
"Source"，裁剪后的子集属于修改版本，因此内部 name 表改名为 Sts* 再入库；
原版权与许可证信息见 public/fonts/README.md 与 OFL.txt。
"""
from __future__ import annotations

import io
import struct
import sys
from pathlib import Path

import zstandard as zstd
from fontTools import subset
from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "public"
OUT_DIR = PUBLIC / "fonts"
sys.path.insert(0, str(ROOT / "tools"))
import extract_pck as ep  # noqa: E402

FONTS = [
    (
        # 卡面标题/描述实际用字：zhs 的 Regular 槽（等宽黑体）
        # 见 ZhsFontPathSet.cs：Regular=NotoSansMonoCJKsc，Bold/Italic=SourceHanSerifSC
        "noto-sans-mono-cjk-sc-regular.woff2",
        ".godot/imported/NotoSansMonoCJKsc-Regular.otf-305974efdd77ba2d99a45c70df2b9c8e.fontdata",
    ),
    (
        # 卡面拉丁字符（费用数字、英文卡名）：TitleLabel 用 kreon_regular_shared
        "kreon-regular.woff2",
        ".godot/imported/kreon_regular.ttf-a20220d5ba8adf850addcf353acfb496.fontdata",
    ),
    (
        "kreon-bold.woff2",
        ".godot/imported/kreon_bold.ttf-a39b3c2b8efde4e39050a84b27e67a76.fontdata",
    ),
    (
        "source-han-serif-sc-bold.woff2",
        ".godot/imported/SourceHanSerifSC-Bold.otf-04194762e7aa80a4d47a9f4f008eea67.fontdata",
    ),
    (
        "source-han-serif-sc-medium.woff2",
        ".godot/imported/SourceHanSerifSC-Medium.otf-8b1ba143f94f2163fdbd47c3f56634f6.fontdata",
    ),
]


# 子集字体的内部 name 表映射（family, subfamily, full name, PostScript name）。
# 去掉 OFL Reserved Font Name "Source"，见文件头说明。
RENAMED_NAMES = {
    "noto-sans-mono-cjk-sc-regular.woff2": ("StsCardSans", "Regular", "StsCardSans Regular", "StsCardSans-Regular"),
    "kreon-regular.woff2": ("StsKreon", "Regular", "StsKreon Regular", "StsKreon-Regular"),
    "kreon-bold.woff2": ("StsKreon", "Bold", "StsKreon Bold", "StsKreon-Bold"),
    "source-han-serif-sc-bold.woff2": ("StsCardSerif", "Bold", "StsCardSerif Bold", "StsCardSerif-Bold"),
    "source-han-serif-sc-medium.woff2": ("StsCardSerif", "Medium", "StsCardSerif Medium", "StsCardSerif-Medium"),
}


def apply_internal_names(font: TTFont, family: str, subfamily: str, full_name: str, postscript: str) -> None:
    values = {
        1: family,
        2: subfamily,
        3: f"1.0;{postscript}",
        4: full_name,
        6: postscript,
        16: family,
        17: subfamily,
        21: family,
        25: postscript,
    }
    name_table = font["name"]
    for record in list(name_table.names):
        if record.nameID in values:
            name_table.setName(
                values[record.nameID],
                record.nameID,
                record.platformID,
                record.platEncID,
                record.langID,
            )


def decompress_rscc(data: bytes) -> bytes:
    if data[:4] != b"RSCC":
        return data
    block_size = struct.unpack("<I", data[8:12])[0]
    total = struct.unpack("<I", data[12:16])[0]
    count = (total + block_size - 1) // block_size
    sizes = struct.unpack(f"<{count}I", data[16:16 + count * 4])
    off = 16 + count * 4
    decomp = zstd.ZstdDecompressor()
    parts = []
    for size in sizes:
        parts.append(decomp.decompress(data[off:off + size], max_output_size=block_size))
        off += size
    return b"".join(parts)


def extract_otf(fontdata: bytes) -> bytes:
    """从解压后的 fontdata 里切出原始字体（OTF 为 `OTTO`，TTF 为 `\\x00\\x01\\x00\\x00` / `true`）。

    fontdata 尾部可能带对齐填充，且随机数据里也可能出现 4 字节签名，
    所以逐个候选位置用 fontTools 实际解析一次，能读出字形表才算命中。
    """
    raw = decompress_rscc(fontdata)
    for signature in (b"OTTO", b"\x00\x01\x00\x00", b"true"):
        pos = 0
        while True:
            pos = raw.find(signature, pos)
            if pos < 0:
                break
            num_tables = struct.unpack(">H", raw[pos + 4:pos + 6])[0]
            if 8 <= num_tables <= 64:
                candidate = raw[pos:]
                try:
                    probe = TTFont(io.BytesIO(candidate))
                    probe.getGlyphOrder()
                    probe.close()
                    return candidate
                except Exception:
                    pass
            pos += 1
    raise RuntimeError("fontdata 内未找到 OTF/TTF")


def collect_charset() -> str:
    chunks = []
    for pat in ("*.js", "*.html", "*.json", "locales/zhs/*.json"):
        for path in PUBLIC.glob(pat):
            if path.name in ("resources.json", "resources-usage.json"):
                continue
            try:
                chunks.append(path.read_text(encoding="utf-8"))
            except UnicodeDecodeError:
                pass
    chars = set("".join(chunks))
    # 基本 ASCII、数字、标点和常用符号兜底
    chars.update(chr(i) for i in range(32, 127))
    chars.update("，。！？；：“”‘’（）【】《》·—…＋×÷％")
    chars.discard("\ud800")
    return "".join(sorted(c for c in chars if ord(c) >= 32))


def main():
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    text = collect_charset()
    print(f"charset: {len(text)} chars")
    for out_name, pck_path in FONTS:
        otf = extract_otf(ep.read_entry(pck_path))
        font = TTFont(io.BytesIO(otf))
        opts = subset.Options()
        opts.flavor = "woff2"
        opts.desubroutinize = True
        opts.layout_features = ["*"]
        opts.name_IDs = ["*"]
        opts.notdef_outline = True
        sub = subset.Subsetter(options=opts)
        sub.populate(text=text)
        sub.subset(font)
        if out_name in RENAMED_NAMES:
            apply_internal_names(font, *RENAMED_NAMES[out_name])
        dst = OUT_DIR / out_name
        font.save(dst)
        font.close()
        print(out_name, f"{dst.stat().st_size / 1024:.1f} KB")


if __name__ == "__main__":
    main()