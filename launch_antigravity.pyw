#!/usr/bin/env python3
"""Silent (no-console-window) launcher for Antigravity with automatic Color Labels re-patching.

Run with pythonw.exe on Windows (zero black console flash):
  - If Antigravity is not running and app.asar was overwritten by an update,
    re-applies Antigravity Color Labels automatically (<0.5s).
  - Launches Antigravity.exe immediately.
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

MOD_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(MOD_DIR))
import asar_patch  # noqa: E402


def is_antigravity_running() -> bool:
    if sys.platform != "win32":
        return False
    try:
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        out = subprocess.check_output(
            ["tasklist", "/FI", "IMAGENAME eq Antigravity.exe", "/NH"],
            text=True,
            errors="ignore",
            creationflags=flags,
            timeout=5,
        )
        return "antigravity.exe" in out.lower()
    except Exception:
        return False


def main() -> int:
    asar_path = asar_patch.find_default_asar()
    exe_path = asar_path.parent.parent / (
        "Antigravity.exe" if sys.platform == "win32" else "antigravity"
    )

    if asar_path.exists() and not is_antigravity_running():
        try:
            u_ok, p_ok, i_ok = asar_patch.check_status(asar_path)
            if not (u_ok and p_ok and i_ok):
                asar_patch.do_patch(asar_path, MOD_DIR)
        except Exception:
            # Never block Antigravity from launching even if patch fails
            pass

    if exe_path.exists():
        if sys.platform == "win32":
            DETACHED_PROCESS = 0x00000008
            CREATE_NEW_PROCESS_GROUP = 0x00000200
            subprocess.Popen(
                [str(exe_path), *sys.argv[1:]],
                close_fds=True,
                creationflags=DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP,
            )
        elif sys.platform == "darwin":
            subprocess.Popen(["open", str(asar_path.parent.parent.parent)], start_new_session=True)
        else:
            subprocess.Popen([str(exe_path), *sys.argv[1:]], start_new_session=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
