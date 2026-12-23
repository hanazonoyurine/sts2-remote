#!/usr/bin/env python3
"""把《杀戮尖塔 2》里除图标以外的图片资源统一转成 WebP 静态资源。

背景：
  public/icons 下的 920 个图标已经由 sync_icons.py 转成 WebP（public/assets/icons）。
  这里补齐其余所有图片资源：卡牌原画/头像、卡框、房间与事件背景、动画贴图、UI 素材等。

排除项（属于「图标」或非游戏素材）：
  - images/relics、images/powers、images/potions、images/orbs、images/map
  - images/packed/intents（敌人意图图标，已有通用意图图标）
  - images/atlases 下除 card_atlas_0/1 外的图集页（图标图集，已裁成单图）
  - addons、images/icon_1024（编辑器/应用图标）

输出：
  - public/assets/resources/<源路径>.<内容哈希10位>.webp
  - public/assets/resources.json（清单，key 为 PCK 内源路径去掉扩展名）
  - 原贴图本身是内嵌 WebP 的直接提取原 WebP 字节，不二次压缩；
    其余 BC1/BC3/BC7 贴图解码后按尺寸转 WebP（最长边 <=128 用无损，其余 q82）。

依赖：python -m pip install texture2ddecoder pillow
用法：python sync_resources.py [--workers 8] [--limit N]
"""
from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import hashlib
import io
import json
import os
import re
import shutil
import struct
import sys
import tempfile
import time
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent
DEFAULT_PUBLIC = ROOT.parent / "public"
GAME = os.environ.get("STS2_GAME_DIR", "")
PCK = os.environ.get("STS2_PCK") or os.path.join(GAME, "SlayTheSpire2.pck")

EXCLUDE_SOURCE_PREFIXES = (
    "images/relics/",
    "images/powers/",
    "images/potions/",
    "images/orbs/",
    "images/map/",
    "images/packed/intents/",
    "addons/",
)
EXCLUDE_SOURCE_EXACT = {
    "images/icon_1024",
}
KEEP_ATLAS_PREFIXES = (
    "images/atlases/card_atlas_",
)

# Worker globals
_PCK_PATH = PCK
_PCK_F = None
_STAGING_RES = None


def load_index():
    if not PCK:
        raise SystemExit("请先设置 STS2_GAME_DIR（游戏目录）或 STS2_PCK 环境变量")
    with open(PCK, "rb") as f:
        magic = f.read(4)
        assert magic == b"GDPC", "不是 Godot pck"
        f.read(20)
        file_base, dir_offset = struct.unpack("<2Q", f.read(16))
        f.seek(dir_offset)
        (count,) = struct.unpack("<I", f.read(4))
        entries = {}
        for _ in range(count):
            (plen,) = struct.unpack("<I", f.read(4))
            path = f.read(plen).rstrip(b"\x00").decode("utf-8", "replace")
            pad = (4 - plen % 4) % 4
            if pad:
                f.read(pad)
            ofs, size = struct.unpack("<2Q", f.read(16))
            f.read(16)
            (flags,) = struct.unpack("<I", f.read(4))
            entries[path] = {"path": path, "ofs": ofs, "size": size, "flags": flags}
    return entries, file_base


def read_entry_text(entries, path, file_base):
    e = entries[path]
    with open(PCK, "rb") as f:
        f.seek(file_base + e["ofs"])
        return f.read(e["size"]).decode("utf-8", "replace")


def is_excluded_source(src: str) -> bool:
    if src in EXCLUDE_SOURCE_EXACT:
        return True
    if src.startswith(EXCLUDE_SOURCE_PREFIXES):
        return True
    if src.startswith("images/atlases/") and not src.startswith(KEEP_ATLAS_PREFIXES):
        return True
    return False


def collect_jobs(entries, file_base, limit=None):
    jobs = []
    for path, e in entries.items():
        if not path.endswith(".png.import"):
            continue
        src = path[: -len(".import")]
        if is_excluded_source(src):
            continue
        txt = read_entry_text(entries, path, file_base)
        m = re.search(r'path(?:\.[a-z0-9_]+)?="res://([^"]+\.ctex)"', txt)
        if not m:
            continue
        ctex_path = m.group(1)
        ce = entries.get(ctex_path)
        if not ce:
            continue
        key = src.rsplit(".", 1)[0]
        jobs.append((key, ctex_path, file_base + ce["ofs"], ce["size"]))
    jobs.sort(key=lambda j: j[0])
    if limit:
        jobs = jobs[:limit]
    return jobs


def _init_worker(pck_path, staging_res):
    global _PCK_F, _PCK_PATH, _STAGING_RES
    _PCK_PATH = pck_path
    _STAGING_RES = staging_res
    _PCK_F = open(pck_path, "rb")


def _decode_ctex(raw: bytes) -> tuple[bytes, str, int, int]:
    import texture2ddecoder as t2d

    w, h = struct.unpack("<2I", raw[8:16])
    fmt = struct.unpack("<I", raw[48:52])[0]

    # 内嵌 WebP：ctex 偏移 52 是 WebP 长度，56 起是完整 RIFF 文件。
    if raw[56:60] == b"RIFF":
        size = struct.unpack("<I", raw[52:56])[0]
        webp = raw[56 : 56 + size]
        if webp[:4] == b"RIFF" and webp[8:12] == b"WEBP":
            return webp, "copy", w, h
    if raw[52:56] == b"RIFF":
        webp = raw[52:]
        if webp[:4] == b"RIFF" and webp[8:12] == b"WEBP":
            return webp, "copy", w, h

    payload = raw[52:]
    if fmt == 19:
        bgra = t2d.decode_bc3(payload, w, h)
    elif fmt == 17:
        bgra = t2d.decode_bc1(payload, w, h)
    elif fmt == 22:
        bgra = t2d.decode_bc7(payload, w, h)
    else:
        raise ValueError(f"unsupported ctex format {fmt} ({w}x{h})")

    # texture2ddecoder 输出 BGRA，需要交换 R/B 转 RGBA（参见 extract_pck.ctex_png_bytes）
    img = Image.frombytes("RGBA", (w, h), bgra)
    r, g, b, a = img.split()
    img = Image.merge("RGBA", (b, g, r, a))

    out = io.BytesIO()
    if max(w, h) <= 128:
        img.save(out, "WEBP", lossless=True, quality=60, method=4)
        kind = "lossless"
    else:
        img.save(out, "WEBP", quality=82, method=4, use_sharp_yuv=True)
        kind = "lossy"
    return out.getvalue(), kind, w, h


def _worker(job):
    key, ctex_path, abs_ofs, size = job
    try:
        _PCK_F.seek(abs_ofs)
        raw = _PCK_F.read(size)
        webp, kind, w, h = _decode_ctex(raw)
        digest = hashlib.sha256(webp).hexdigest()[:10]
        out_rel = f"{key}.{digest}.webp"
        dest = Path(_STAGING_RES) / Path(out_rel)
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(webp)
        return {
            "ok": True,
            "key": key,
            "out_rel": out_rel,
            "strategy": kind,
            "w": w,
            "h": h,
            "src_size": size,
            "out_size": len(webp),
        }
    except Exception as exc:  # pragma: no cover
        return {"ok": False, "key": key, "error": f"{type(exc).__name__}: {exc}"}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--public", type=Path, default=DEFAULT_PUBLIC)
    parser.add_argument("--workers", type=int, default=min(8, os.cpu_count() or 4))
    parser.add_argument("--limit", type=int, default=None)
    args = parser.parse_args()

    public_dir = args.public
    assets_dir = public_dir / "assets"
    assets_dir.mkdir(parents=True, exist_ok=True)

    entries, file_base = load_index()
    jobs = collect_jobs(entries, file_base, limit=args.limit)
    if not jobs:
        raise SystemExit("no resource images selected from pck")

    staging = Path(tempfile.mkdtemp(prefix="sts2-resources-", dir=str(assets_dir)))
    staging_res = staging / "resources"
    staging_res.mkdir(parents=True, exist_ok=True)

    entries_out = {}
    total_before = 0
    total_after = 0
    strategies = {}
    failures = []
    n_done = 0
    t0 = time.time()

    # 大图解码占用内存较多，8 个进程足够打满 12 核同时避免峰值过高。
    with concurrent.futures.ProcessPoolExecutor(
        max_workers=max(1, args.workers),
        initializer=_init_worker,
        initargs=(PCK, str(staging_res)),
    ) as ex:
        for res in ex.map(_worker, jobs, chunksize=4):
            n_done += 1
            if not res.get("ok"):
                failures.append((res.get("key"), res.get("error")))
                continue
            entries_out[res["key"]] = "assets/resources/" + res["out_rel"]
            total_before += res["src_size"]
            total_after += res["out_size"]
            strategies[res["strategy"]] = strategies.get(res["strategy"], 0) + 1
            if n_done % 200 == 0 or n_done == len(jobs):
                elapsed = time.time() - t0
                print(
                    f"[{n_done}/{len(jobs)}] {elapsed:.1f}s "
                    f"out={total_after / 1048576:.1f}MB strategies={strategies}",
                    flush=True,
                )

    if failures:
        shutil.rmtree(staging, ignore_errors=True)
        print(f"failed {len(failures)} images:")
        for k, err in failures[:20]:
            print(" ", k, "=>", err)
        raise SystemExit(1)

    entries_out = dict(sorted(entries_out.items()))

    # 无 --limit 时原子替换旧资源目录；测试模式不污染正式目录。
    if not args.limit:
        assets_res = assets_dir / "resources"
        if assets_res.exists():
            shutil.rmtree(assets_res)
        shutil.move(str(staging_res), str(assets_res))
        shutil.rmtree(staging, ignore_errors=True)
    else:
        print(f"limit mode: staged output left at {staging_res}")
        manifest_text = json.dumps(
            {
                "format": "webp",
                "count": len(entries_out),
                "source_bytes": total_before,
                "output_bytes": total_after,
                "strategies": strategies,
                "files": entries_out,
            },
            ensure_ascii=False,
            separators=(",", ":"),
        )
        print(manifest_text[:1000])
        shutil.rmtree(staging, ignore_errors=True)
        return

    manifest = {
        "format": "webp",
        "version": "",
        "generated_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "count": len(entries_out),
        "source_bytes": total_before,
        "output_bytes": total_after,
        "files": entries_out,
    }
    digest_src = json.dumps(
        entries_out, ensure_ascii=False, separators=(",", ":"), sort_keys=True
    ).encode("utf-8")
    manifest["version"] = hashlib.sha256(digest_src).hexdigest()[:12]
    manifest_text = json.dumps(manifest, ensure_ascii=False, separators=(",", ":")) + "\n"
    manifest_path = assets_dir / "resources.json"
    tmp_manifest = manifest_path.with_suffix(".json.tmp")
    tmp_manifest.write_text(manifest_text, encoding="utf-8", newline="\n")
    os.replace(tmp_manifest, manifest_path)

    print(f"source: {len(jobs)} files, {total_before / 1048576:.2f} MB (ctex on disk)")
    print(
        f"output: {total_after / 1048576:.2f} MB "
        f"({total_after / max(1, total_before):.1%}), strategies={strategies}"
    )
    print(f"manifest: {len(entries_out)} entries, version={manifest['version']} -> {manifest_path}")
    print(f"assets: {assets_dir / 'resources'}")


if __name__ == "__main__":
    main()