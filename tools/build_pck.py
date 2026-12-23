"""Packs a single-file Godot 4.5 PCK containing mod_manifest.json.

Godot's PCK v3 layout used by the mod loader is small enough that we only need
the header, one aligned entry and the directory table. File offsets are
relative to the start of the file (pack flags = 2).
"""

from __future__ import annotations

import argparse
import hashlib
import struct
from pathlib import Path

HEADER_SIZE = 128
PACK_VERSION = 3
ENGINE_VERSION = (4, 5, 1)
PACK_FLAGS_RELATIVE_OFFSETS = 2


def _align4(value: int) -> int:
    return (value + 3) & ~3


def build_pck(source_manifest: Path, output_pck: Path) -> None:
    payload = source_manifest.read_bytes()
    entry_name = b"mod_manifest.json"
    path_field_len = _align4(len(entry_name) + 1)
    path_field = entry_name + b"\0" + b"\0" * (path_field_len - len(entry_name) - 1)

    stored = payload + b"\0"
    stored += b"\0" * (_align4(len(stored)) - len(stored))
    directory_offset = HEADER_SIZE + len(stored)

    header = bytearray(HEADER_SIZE)
    struct.pack_into("<4sIIIII", header, 0, b"GDPC", PACK_VERSION, *ENGINE_VERSION, PACK_FLAGS_RELATIVE_OFFSETS)
    struct.pack_into("<II", header, 0x18, HEADER_SIZE, 0)
    struct.pack_into("<II", header, 0x20, directory_offset, 0)

    directory = bytearray()
    directory += struct.pack("<I", 1)  # one file
    directory += struct.pack("<I", path_field_len)
    directory += path_field
    directory += struct.pack("<QQ", 0, len(payload))  # offset, size
    directory += hashlib.md5(payload).digest()
    directory += struct.pack("<I", 0)  # flags

    output_pck.parent.mkdir(parents=True, exist_ok=True)
    output_pck.write_bytes(bytes(header) + stored + bytes(directory))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    build_pck(args.manifest, args.output)
    print(f"Wrote {args.output} ({args.output.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())