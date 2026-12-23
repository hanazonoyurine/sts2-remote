#!/usr/bin/env python3
"""把配套网页端的图标批量转成 WebP，写入网页静态目录并同步 Mod 的 assets.json 清单。

用法：
  python tools/sync_icons.py --source <sts2-web/public/icons> --public <sts2-web/public>
  # 可选 --mod-data 指定输出清单，默认 mod/Data/assets.json

策略：
  - 大图（最长边 > 128）用 WebP 有损 q82，与无损 WebP、原 PNG 比较，取体积最小者；
  - 小图（最长边 <= 128）优先无损 WebP（避免像素图标边缘发糊），无损不比 PNG 小时再尝试有损 q90；
  - 输出文件名带内容哈希，可作为 immutable 缓存；
  - 清单只记录逻辑 key 与网页端静态文件相对路径，Mod 仓库不包含图片二进制。
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import io
import json
import os
import shutil
import tempfile
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent
DEFAULT_WEB_PUBLIC = ROOT.parent.parent / "sts2-web" / "public"
DEFAULT_SOURCE = DEFAULT_WEB_PUBLIC / "icons"
DEFAULT_PUBLIC = DEFAULT_WEB_PUBLIC
DEFAULT_MOD_DATA = ROOT.parent / "mod" / "Data" / "assets.json"


def encode_webp(image: Image.Image, *, lossless: bool, quality: int) -> bytes:
    out = io.BytesIO()
    kwargs = {"method": 4}
    if lossless:
        kwargs["lossless"] = True
        kwargs["quality"] = 60
    else:
        kwargs["quality"] = quality
        kwargs["use_sharp_yuv"] = True
    image.save(out, "WEBP", **kwargs)
    return out.getvalue()


def choose_best(png_bytes: bytes, image: Image.Image) -> tuple[bytes, str, dict]:
    w, h = image.size
    max_side = max(w, h)
    stats = {"w": w, "h": h, "png": len(png_bytes)}

    if max_side <= 128:
        # 小图标优先无损；无损比 PNG 还大时再试 q90 有损。
        lossless = encode_webp(image, lossless=True, quality=60)
        stats["webpll"] = len(lossless)
        if len(lossless) <= len(png_bytes):
            chosen = (lossless, "webpll")
        else:
            lossy90 = encode_webp(image, lossless=False, quality=90)
            stats["webp90"] = len(lossy90)
            chosen = (lossy90, "webp90") if len(lossy90) < len(png_bytes) else (png_bytes, "png")
    else:
        lossy82 = encode_webp(image, lossless=False, quality=82)
        stats["webp82"] = len(lossy82)
        chosen = (lossy82, "webp82") if len(lossy82) < len(png_bytes) else (png_bytes, "png")

    return chosen[0], chosen[1], stats


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", type=Path, default=DEFAULT_SOURCE)
    parser.add_argument("--public", type=Path, default=DEFAULT_PUBLIC)
    parser.add_argument("--mod-data", type=Path, default=DEFAULT_MOD_DATA)
    args = parser.parse_args()

    source: Path = args.source
    public_dir: Path = args.public
    mod_data: Path = args.mod_data
    if not source.is_dir():
        raise SystemExit(f"source icons dir not found: {source} (pass --source <sts2-web/public/icons>)")
    if not public_dir.is_dir():
        raise SystemExit(f"web public dir not found: {public_dir} (pass --public <sts2-web/public>)")

    source_files = sorted(p for p in source.rglob("*.png") if p.is_file())
    if not source_files:
        raise SystemExit(f"no png files under: {source}")

    assets_icons = public_dir / "assets" / "icons"
    staging = Path(tempfile.mkdtemp(prefix="sts2-icons-", dir=str(public_dir / "assets") if (public_dir / "assets").exists() else str(public_dir)))
    staging_icons = staging / "icons"
    staging_icons.mkdir(parents=True, exist_ok=True)

    entries: dict[str, str] = {}
    formats: dict[str, int] = {}
    total_before = 0
    total_after = 0
    worst: list[tuple[float, str, int, int]] = []

    for src in source_files:
        rel = src.relative_to(source).as_posix()
        key = Path(rel).with_suffix("").as_posix()
        if key != key.lower():
            raise SystemExit(f"icon path must be lowercase for manifest lookup: {rel}")
        png_bytes = src.read_bytes()
        with Image.open(io.BytesIO(png_bytes)) as im:
            im.load()
            rgba = im.convert("RGBA") if im.mode != "RGBA" else im.copy()
        chosen_bytes, fmt, stats = choose_best(png_bytes, rgba)
        digest = hashlib.sha256(chosen_bytes).hexdigest()[:10]
        ext = "png" if fmt == "png" else "webp"
        out_rel = Path(key).with_suffix(f".{digest}.{ext}").as_posix()
        dest = staging_icons / out_rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(chosen_bytes)

        entries[key] = "assets/icons/" + out_rel
        formats[fmt] = formats.get(fmt, 0) + 1
        total_before += stats["png"]
        total_after += len(chosen_bytes)
        worst.append((len(chosen_bytes) / max(1, stats["png"]), key, stats["png"], len(chosen_bytes)))

    # 原子替换 assets/icons，清掉旧哈希文件
    if assets_icons.exists():
        shutil.rmtree(assets_icons)
    assets_icons.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(str(staging_icons), str(assets_icons))
    shutil.rmtree(staging, ignore_errors=True)

    manifest = {
        "format": "webp-mixed" if formats.get("png") else "webp",
        "version": "",
        "generated_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "count": len(entries),
        "source_bytes": total_before,
        "output_bytes": total_after,
        "files": entries,
    }
    digest_src = json.dumps(entries, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode("utf-8")
    manifest["version"] = hashlib.sha256(digest_src).hexdigest()[:12]
    manifest_text = json.dumps(manifest, ensure_ascii=False, separators=(",", ":")) + "\n"

    mod_data.parent.mkdir(parents=True, exist_ok=True)
    mod_data.write_text(manifest_text, encoding="utf-8", newline="\n")

    print(f"source: {len(source_files)} files, {total_before / 1024 / 1024:.2f} MB")
    print(f"output: {total_after / 1024 / 1024:.2f} MB ({total_after / total_before:.1%}), formats={formats}")
    print(f"manifest: {len(entries)} entries, version={manifest['version']}, -> {mod_data}")
    worst.sort(reverse=True)
    print("largest relative sizes:")
    for ratio, key, before, after in worst[:8]:
        print(f"  {ratio:6.1%}  {before / 1024:6.1f}KB -> {after / 1024:6.1f}KB  {key}")


if __name__ == "__main__":
    main()