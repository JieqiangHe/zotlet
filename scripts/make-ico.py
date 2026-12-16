#!/usr/bin/env python3
"""Pack PNG files (16..256 px, square) into a multi-size Windows .ico — plain stdlib, no ImageMagick.
Usage: make-ico.py <out.ico> <16.png> <32.png> ..."""
import struct, sys

def png_size(data):
    # PNG: 8-byte signature, then IHDR (width/height at bytes 16..24)
    if data[:8] != b"\x89PNG\r\n\x1a\n" or data[12:16] != b"IHDR":
        raise ValueError("not a PNG")
    w, h = struct.unpack_from(">II", data, 16)
    return w, h

def main():
    if len(sys.argv) < 4:
        print(__doc__)
        return 1
    out, pngs = sys.argv[1], sys.argv[2:]
    entries, images = [], []
    for path in sorted(pngs, key=lambda p: png_size(open(p, "rb").read(24))[0]):
        data = open(path, "rb").read()
        w, h = png_size(data)
        if w != h or w > 256:
            raise ValueError(f"{path}: must be square and at most 256 px")
        entries.append((w % 256, h % 256, len(data)))
        images.append(data)
    header = struct.pack("<HHH", 0, 1, len(entries))
    directory = b""
    offset = 6 + 16 * len(entries)
    for w, h, size in entries:
        # width/height/reserved/planes(1)/bitcount(32 on disk convention not checked by readers; PNG entries carry it as 0)/
        # For PNG-in-ICO entries planes/bitcount are 0; readers read the PNG header instead.
        directory += struct.pack("<BBBBHHII", w, h, 0, 0, 0, 0, size, offset)
        offset += size
    open(out, "wb").write(header + directory + b"".join(images))
    print(f"packed {len(entries)} PNGs into {out}")

if __name__ == "__main__":
    sys.exit(main())
