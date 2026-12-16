#!/usr/bin/env python3
"""Verify the PE files of a Zotlet Windows bundle: architecture, GUI subsystem, resources,
and that no MinGW runtime DLL (libstdc++/libgcc/libwinpthread) is imported.
Usage: verify-pe.py <arch: x64|arm64> <file.exe-or.dll> [more files...]"""
import struct, sys

MACHINE = {"x64": 0x8664, "arm64": 0xAA64}
subsystem_name = {2: "GUI", 3: "console"}

def pe_info(data):
    if data[:2] != b"MZ":
        raise ValueError("not an MZ executable")
    pe = struct.unpack_from("<I", data, 0x3C)[0]
    if data[pe:pe + 4] != b"PE\0\0":
        raise ValueError("not a PE file")
    machine = struct.unpack_from("<H", data, pe + 4)[0]
    nsec = struct.unpack_from("<H", data, pe + 6)[0]
    opt_size = struct.unpack_from("<H", data, pe + 20)[0]
    opt = pe + 24
    magic = struct.unpack_from("<H", data, opt)[0]
    subsystem = struct.unpack_from("<H", data, opt + 68)[0]
    dd = opt + (112 if magic == 0x20B else 96)
    imp_rva, imp_size = struct.unpack_from("<II", data, dd + 8)
    res_rva, res_size = struct.unpack_from("<II", data, dd + 24)
    sections = []
    for i in range(nsec):
        o = opt + opt_size + i * 40
        name = data[o:o + 8].rstrip(b"\0").decode("ascii")
        vsize, va, rawsize, raw = struct.unpack_from("<IIII", data, o + 8)
        sections.append((name, va, vsize, raw, rawsize))
    return dict(machine=machine, subsystem=subsystem, sections=sections,
                imports=(imp_rva, imp_size), resources=(res_rva, res_size))

def rva_to_off(rva, sections):
    for name, va, vsize, raw, rawsize in sections:
        if va <= rva < va + max(vsize, rawsize):
            return raw + (rva - va)
    return None

def imported_dlls(data, info):
    rva, size = info["imports"]
    if not rva:
        return []
    off = rva_to_off(rva, info["sections"])
    dlls = []
    while off and len(dlls) < 64:
        name_rva = struct.unpack_from("<I", data, off + 12)[0]
        if not name_rva:
            break
        so = rva_to_off(name_rva, info["sections"])
        end = data.index(b"\0", so)
        dlls.append(data[so:end].decode("ascii"))
        off += 20
    return dlls

def main():
    if len(sys.argv) < 3:
        print(__doc__)
        return 1
    arch, files = sys.argv[1], sys.argv[2:]
    want = MACHINE[arch]
    bad = 0
    mingw_dlls = ("libstdc++", "libgcc", "libwinpthread")
    for path in files:
        data = open(path, "rb").read()
        try:
            info = pe_info(data)
        except ValueError as e:
            print(f"FAIL {path}: {e}")
            bad += 1
            continue
        problems = []
        if info["machine"] != want:
            problems.append(f"machine 0x{info['machine']:04X}, want 0x{want:04X}")
        is_main = path.endswith("Zotlet.exe")
        if is_main and info["subsystem"] != 2:
            problems.append(f"subsystem {info['subsystem']} ({subsystem_name.get(info['subsystem'], '?')}), want 2 (GUI)")
        if is_main and not any(name == ".rsrc" for name, *_ in info["sections"]):
            problems.append("no .rsrc section (icon/version/manifest missing?)")
        dlls = [d.lower() for d in imported_dlls(data, info)]
        for d in dlls:
            if any(d.startswith(m) for m in mingw_dlls):
                problems.append(f"imports MinGW runtime {d}")
        if is_main:
            for need in ("user32.dll", "winhttp.dll"):
                if need not in dlls:
                    problems.append(f"does not import {need}")
        if problems:
            print(f"FAIL {path}: " + "; ".join(problems))
            bad += 1
        else:
            print(f"ok   {path} (machine 0x{info['machine']:04X}, GUI, imports {', '.join(dlls)})")
    return 1 if bad else 0

if __name__ == "__main__":
    sys.exit(main())
