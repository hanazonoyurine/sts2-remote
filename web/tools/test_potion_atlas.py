import sys, os, io, struct
sys.path.insert(0, os.path.abspath("tools"))
import extract_pck as ep
from PIL import Image
for key in ["potion_placeholder", "potion_outline_atlas", "potion_icon", "missing_potion"]:
    p = next(e["path"] for e in ep.ENTRIES if key in e["path"] and e["path"].endswith(".ctex"))
    raw=ep.read_entry(p); fmt=struct.unpack("<I",raw[48:52])[0]
    print(key,p,len(raw),"fmt",fmt,"bytes52",raw[52:56])
    try:
        if raw[52:56]==b"RIFF":
            im=Image.open(io.BytesIO(raw[56:])).convert("RGBA")
        elif raw[56:60]==b"RIFF":
            im=Image.open(io.BytesIO(raw[56:])).convert("RGBA")
        else:
            w,h=struct.unpack("<2I",raw[8:16]); im=ep.ctex_png_bytes(p)
        print("  size",im.size)
        im.save(f"{key}_test.png")
    except Exception as e: print("  fail",e)
