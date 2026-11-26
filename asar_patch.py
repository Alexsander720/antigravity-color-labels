#!/usr/bin/env python3
"""Idempotent ASAR patcher for Antigravity Color Labels.

Adds minimal loader hooks into dist/utils.js, dist/preload.js, and
dist/ipcHandlers.js inside app.asar, delegating all logic to external files
in the mod directory (main_hook.js, mod.js, mod.css).

Preserves all unpacked entries, Chromium pickle header alignment, and SHA256
integrity metadata. Validates patched JS syntax with `node --check` before
replacing the target ASAR.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

MARKER_START = "/* AG_COLOR_MOD_START */"
MARKER_END = "/* AG_COLOR_MOD_END */"
CALL_START = "/* AG_COLOR_MOD_CALL_START */"
CALL_END = "/* AG_COLOR_MOD_CALL_END */"
CTX_START = "/* AG_COLOR_MOD_CTX_START */"
CTX_END = "/* AG_COLOR_MOD_CTX_END */"
BLOCK_SIZE = 4 * 1024 * 1024

def find_default_asar() -> Path:
    """Locate Antigravity's app.asar across Windows, macOS, and Linux."""
    candidates: list[Path] = []
    if sys.platform == "win32":
        local_app_data = os.environ.get("LOCALAPPDATA")
        if local_app_data:
            candidates.extend([
                Path(local_app_data) / "Programs" / "antigravity" / "resources" / "app.asar",
                Path(local_app_data) / "Programs" / "Antigravity" / "resources" / "app.asar",
            ])
        candidates.append(
            Path.home() / "AppData" / "Local" / "Programs" / "antigravity" / "resources" / "app.asar"
        )
    elif sys.platform == "darwin":
        candidates.extend([
            Path("/Applications/Antigravity.app/Contents/Resources/app.asar"),
            Path.home() / "Applications" / "Antigravity.app" / "Contents" / "Resources" / "app.asar",
        ])
    else:
        candidates.extend([
            Path("/opt/Antigravity/resources/app.asar"),
            Path("/usr/lib/antigravity/resources/app.asar"),
            Path.home() / ".local" / "share" / "antigravity" / "resources" / "app.asar",
        ])

    for cand in candidates:
        if cand.exists():
            return cand
    return candidates[0]


DEFAULT_ASAR = find_default_asar()
DEFAULT_MOD_DIR = Path(__file__).resolve().parent


def read_asar(asar_path: Path) -> tuple[dict, int, bytes]:
    with asar_path.open("rb") as f:
        header_prefix = f.read(16)
        if len(header_prefix) < 16:
            raise ValueError(f"Invalid ASAR file (too short): {asar_path}")
        p0, p1, _p2, p3 = struct.unpack("<IIII", header_prefix)
        if p0 != 4:
            raise ValueError(f"Unexpected ASAR pickle header size: {p0}")
        hdr_json_bytes = f.read(p3)
        payload_offset = 8 + p1
        f.seek(payload_offset)
        payload = f.read()
    header = json.loads(hdr_json_bytes.decode("utf-8"))
    return header, payload_offset, payload


def get_node(header: dict, rel_path: str) -> dict:
    node = header
    for part in rel_path.split("/"):
        node = node["files"][part]
    return node


def read_asar_file(header: dict, payload: bytes, rel_path: str) -> bytes:
    node = get_node(header, rel_path)
    if node.get("unpacked"):
        raise ValueError(f"Expected packed ASAR entry, got unpacked: {rel_path}")
    off = int(node["offset"])
    size = int(node["size"])
    return payload[off : off + size]


def compute_integrity(data: bytes) -> dict:
    full_hash = hashlib.sha256(data).hexdigest()
    blocks = []
    if len(data) == 0:
        blocks.append(hashlib.sha256(b"").hexdigest())
    else:
        for i in range(0, len(data), BLOCK_SIZE):
            blocks.append(hashlib.sha256(data[i : i + BLOCK_SIZE]).hexdigest())
    return {
        "algorithm": "SHA256",
        "hash": full_hash,
        "blockSize": BLOCK_SIZE,
        "blocks": blocks,
    }


def rebuild_asar(
    orig_header: dict,
    orig_payload: bytes,
    replacements: dict[str, bytes],
    out_path: Path,
) -> None:
    new_header = json.loads(json.dumps(orig_header))
    chunks: list[bytes] = []
    cursor = 0

    def walk(node: dict, prefix: str = "") -> None:
        nonlocal cursor
        files = node.get("files")
        if not isinstance(files, dict):
            return
        for name, entry in files.items():
            rel = f"{prefix}/{name}" if prefix else name
            if "files" in entry:
                walk(entry, rel)
            elif entry.get("unpacked"):
                continue
            elif "link" in entry:
                continue
            else:
                if rel in replacements:
                    data = replacements[rel]
                    entry["size"] = len(data)
                    entry["offset"] = str(cursor)
                    if "integrity" in entry:
                        entry["integrity"] = compute_integrity(data)
                else:
                    old_off = int(entry["offset"])
                    old_size = int(entry["size"])
                    data = orig_payload[old_off : old_off + old_size]
                    entry["offset"] = str(cursor)
                chunks.append(data)
                cursor += len(data)

    walk(new_header)

    hdr_bytes = json.dumps(new_header, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    json_len = len(hdr_bytes)
    pad_len = (4 - (json_len % 4)) % 4
    aligned_len = json_len + pad_len

    p2 = 4 + aligned_len
    p1 = 4 + p2
    prefix = struct.pack("<IIII", 4, p1, p2, json_len)

    with out_path.open("wb") as f:
        f.write(prefix)
        f.write(hdr_bytes)
        if pad_len:
            f.write(b"\x00" * pad_len)
        for chunk in chunks:
            f.write(chunk)


def build_utils_hook_block(mod_dir: Path) -> str:
    main_hook_js = json.dumps(str(mod_dir / "main_hook.js"))
    return f"""
{MARKER_START}
function __agAttachColorMod(win, hubContents) {{
    try {{
        const __mod = require({main_hook_js});
        __mod?.attach?.(win, hubContents, require('electron'));
    }} catch (err) {{
        console.warn('[AgColorMod] Failed to load main_hook.js:', err?.message || err);
    }}
}}
{MARKER_END}
"""


def build_preload_hook_block() -> str:
    return f"""
{MARKER_START}
try {{
    const __agElectron = require('electron');
    __agElectron.contextBridge.exposeInMainWorld('__agColorMod', {{
        load: () => __agElectron.ipcRenderer.invoke('ag-color-mod:load'),
        save: (colors) => __agElectron.ipcRenderer.invoke('ag-color-mod:save', colors),
        onChanged: (callback) => {{
            const handler = (_event, colors) => {{
                try {{ callback(colors); }} catch {{}}
            }};
            __agElectron.ipcRenderer.on('ag-color-mod:changed', handler);
            return () => {{
                __agElectron.ipcRenderer.removeListener('ag-color-mod:changed', handler);
            }};
        }},
    }});

    const __agSendCtxTarget = (e) => {{
        try {{
            const raw = e?.target;
            const el = raw instanceof Element ? raw : raw?.parentElement;
            const row = el?.closest?.('[data-cascade-id]');
            const id = row?.getAttribute?.('data-cascade-id') || null;
            __agElectron.ipcRenderer.send('ag-color-mod:set-ctx-target', id);
        }} catch {{}}
    }};

    const __agAttachCtxCapture = () => {{
        try {{
            document.addEventListener('contextmenu', __agSendCtxTarget, true);
            document.addEventListener('pointerdown', (e) => {{
                if (e && e.button === 2) __agSendCtxTarget(e);
            }}, true);
        }} catch {{}}
    }};

    if (typeof document !== 'undefined') {{
        __agAttachCtxCapture();
    }} else if (typeof window !== 'undefined') {{
        window.addEventListener('DOMContentLoaded', __agAttachCtxCapture, {{ once: true }});
    }}
}} catch {{}}
{MARKER_END}
"""


def strip_block(text: str, start_marker: str, end_marker: str) -> str:
    pattern = re.compile(
        r"\r?\n?[ \t]*" + re.escape(start_marker) + r".*?" + re.escape(end_marker) + r"\r?\n?",
        re.DOTALL,
    )
    return pattern.sub("\n", text)


def patch_utils_js(text: str, mod_dir: Path) -> str:
    clean = strip_block(text, CALL_START, CALL_END)
    clean = strip_block(clean, MARKER_START, MARKER_END)

    call_snippet = (
        f"    {CALL_START}\n"
        f"    try {{ __agAttachColorMod(win, hubContents); }} catch {{}}\n"
        f"    {CALL_END}\n"
    )

    anchor_patterns = [
        r"([ \t]*void loadHubWindowUrl\(win,\s*url[^\n]*;\r?\n)",
        r"([ \t]*\(0,\s*previewViewers_1\.registerPreviewViewer\)\(hubContents\);\r?\n)",
        r"([ \t]*hubContents\.on\(['\"]did-finish-load['\"][^\n]*;\r?\n)",
    ]
    replaced = False
    for pat in anchor_patterns:
        m = re.search(pat, clean)
        if m:
            clean = clean[: m.start()] + call_snippet + clean[m.start() :]
            replaced = True
            break
    if not replaced:
        raise RuntimeError(
            "Could not find Hub window anchor in dist/utils.js. "
            "Antigravity internals may have changed."
        )

    clean = clean.rstrip() + "\n" + build_utils_hook_block(mod_dir)
    return clean


def patch_preload_js(text: str) -> str:
    clean = strip_block(text, MARKER_START, MARKER_END)
    return clean.rstrip() + "\n" + build_preload_hook_block()


def patch_ipc_handlers_js(text: str) -> str:
    clean = strip_block(text, CTX_START, CTX_END)

    ctx_snippet = (
        f"            {CTX_START}\n"
        f"            try {{\n"
        f"                global.__agColorMod?.augmentContextMenu?.(event?.sender, items, template, () => {{\n"
        f"                    if (!settled) {{\n"
        f"                        settled = true;\n"
        f"                        activeContextMenu = null;\n"
        f"                        activeContextMenuOwner = undefined;\n"
        f"                        resolve(null);\n"
        f"                    }}\n"
        f"                }});\n"
        f"            }} catch {{}}\n"
        f"            {CTX_END}\n"
    )

    anchor_re = re.compile(
        r"([ \t]*const menu = electron_1\.Menu\.buildFromTemplate\(template\);\r?\n)"
    )
    m = anchor_re.search(clean)
    if not m:
        raise RuntimeError(
            "Could not find Menu.buildFromTemplate(template) anchor in dist/ipcHandlers.js."
        )
    return clean[: m.start()] + ctx_snippet + clean[m.start() :]


def verify_js_syntax(name: str, code: str) -> None:
    node = shutil.which("node")
    if not node:
        return
    with tempfile.NamedTemporaryFile(
        mode="w", suffix=f"_{Path(name).name}", encoding="utf-8", delete=False
    ) as tf:
        tf.write(code)
        tmp_js = Path(tf.name)
    try:
        res = subprocess.run(
            [node, "--check", str(tmp_js)],
            capture_output=True,
            text=True,
            timeout=15,
        )
        if res.returncode != 0:
            raise RuntimeError(
                f"node --check failed for {name}:\n{res.stderr or res.stdout}"
            )
    finally:
        tmp_js.unlink(missing_ok=True)


def check_status(asar_path: Path) -> tuple[bool, bool, bool]:
    header, _off, payload = read_asar(asar_path)
    utils_js = read_asar_file(header, payload, "dist/utils.js").decode("utf-8", errors="replace")
    preload_js = read_asar_file(header, payload, "dist/preload.js").decode("utf-8", errors="replace")
    ipc_js = read_asar_file(header, payload, "dist/ipcHandlers.js").decode("utf-8", errors="replace")
    return (
        (MARKER_START in utils_js and CALL_START in utils_js),
        (MARKER_START in preload_js and "ag-color-mod:set-ctx-target" in preload_js),
        (CTX_START in ipc_js),
    )


def do_patch(asar_path: Path, mod_dir: Path) -> None:
    if not asar_path.exists():
        raise FileNotFoundError(f"app.asar not found: {asar_path}")

    header, _off, payload = read_asar(asar_path)
    orig_utils = read_asar_file(header, payload, "dist/utils.js").decode("utf-8")
    orig_preload = read_asar_file(header, payload, "dist/preload.js").decode("utf-8")
    orig_ipc = read_asar_file(header, payload, "dist/ipcHandlers.js").decode("utf-8")

    already_patched = (
        MARKER_START in orig_utils
        or MARKER_START in orig_preload
        or CTX_START in orig_ipc
    )
    bak_path = asar_path.with_suffix(".asar.bak")

    if not already_patched:
        shutil.copy2(asar_path, bak_path)
        print(f"[OK] Saved clean backup: {bak_path}")
    elif not bak_path.exists():
        print("[WARN] app.asar already patched and no .bak found; updating patch in-place.")

    new_utils = patch_utils_js(orig_utils, mod_dir)
    new_preload = patch_preload_js(orig_preload)
    new_ipc = patch_ipc_handlers_js(orig_ipc)

    verify_js_syntax("dist/utils.js", new_utils)
    verify_js_syntax("dist/preload.js", new_preload)
    verify_js_syntax("dist/ipcHandlers.js", new_ipc)
    print("[OK] Patched JS syntax verified with node --check")

    tmp_asar = asar_path.with_suffix(".asar.tmp")
    rebuild_asar(
        header,
        payload,
        {
            "dist/utils.js": new_utils.encode("utf-8"),
            "dist/preload.js": new_preload.encode("utf-8"),
            "dist/ipcHandlers.js": new_ipc.encode("utf-8"),
        },
        tmp_asar,
    )

    u_ok, p_ok, i_ok = check_status(tmp_asar)
    if not (u_ok and p_ok and i_ok):
        tmp_asar.unlink(missing_ok=True)
        raise RuntimeError(f"Sanity check failed on rebuilt ASAR: {(u_ok, p_ok, i_ok)}")

    os.replace(tmp_asar, asar_path)
    print(f"[OK] Patched successfully: {asar_path}")


def do_unpatch(asar_path: Path) -> None:
    bak_path = asar_path.with_suffix(".asar.bak")
    if bak_path.exists():
        shutil.copy2(bak_path, asar_path)
        print(f"[OK] Restored original app.asar from {bak_path}")
        return

    header, _off, payload = read_asar(asar_path)
    orig_utils = read_asar_file(header, payload, "dist/utils.js").decode("utf-8")
    orig_preload = read_asar_file(header, payload, "dist/preload.js").decode("utf-8")
    orig_ipc = read_asar_file(header, payload, "dist/ipcHandlers.js").decode("utf-8")
    if (
        MARKER_START not in orig_utils
        and MARKER_START not in orig_preload
        and CTX_START not in orig_ipc
    ):
        print("[OK] app.asar is already clean.")
        return

    clean_utils = strip_block(strip_block(orig_utils, CALL_START, CALL_END), MARKER_START, MARKER_END)
    clean_preload = strip_block(orig_preload, MARKER_START, MARKER_END)
    clean_ipc = strip_block(orig_ipc, CTX_START, CTX_END)
    verify_js_syntax("dist/utils.js", clean_utils)
    verify_js_syntax("dist/preload.js", clean_preload)
    verify_js_syntax("dist/ipcHandlers.js", clean_ipc)

    tmp_asar = asar_path.with_suffix(".asar.tmp")
    rebuild_asar(
        header,
        payload,
        {
            "dist/utils.js": clean_utils.encode("utf-8"),
            "dist/preload.js": clean_preload.encode("utf-8"),
            "dist/ipcHandlers.js": clean_ipc.encode("utf-8"),
        },
        tmp_asar,
    )
    os.replace(tmp_asar, asar_path)
    print(f"[OK] Stripped patch markers from {asar_path}")


def main() -> int:
    parser = argparse.ArgumentParser(description="AntigravityColorMod ASAR patcher")
    parser.add_argument(
        "--action",
        choices=("patch", "unpatch", "status"),
        required=True,
    )
    parser.add_argument("--asar", type=Path, default=DEFAULT_ASAR)
    parser.add_argument("--mod-dir", type=Path, default=DEFAULT_MOD_DIR)
    args = parser.parse_args()

    try:
        if args.action == "status":
            u_ok, p_ok, i_ok = check_status(args.asar)
            if u_ok and p_ok and i_ok:
                print("PATCHED")
                return 0
            print(f"UNPATCHED (utils={u_ok}, preload={p_ok}, ipc={i_ok})")
            return 2
        elif args.action == "patch":
            do_patch(args.asar, args.mod_dir.resolve())
            return 0
        elif args.action == "unpatch":
            do_unpatch(args.asar)
            return 0
    except PermissionError as exc:
        print(
            f"[ERROR] File locked (close Antigravity first): {exc}",
            file=sys.stderr,
        )
        return 3
    except Exception as exc:
        print(f"[ERROR] {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
