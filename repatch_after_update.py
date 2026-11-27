#!/usr/bin/env python3
"""Post-update auto-repatch watcher for Antigravity Color Labels.

Spawned detached by main_hook.js right when Antigravity quits to install an
update (electron-updater quitAndInstall / autoInstallOnAppQuit).

Waits for the updater (NSIS / Squirrel / AppImage) to write the new unpatched
app.asar, then automatically re-applies Antigravity Color Labels:
  - Path A: If Antigravity has not relaunched yet (app.asar is unlocked), patches
    in-place silently before Antigravity boots (or leaves it closed on quit).
  - Path B: If the updater already relaunched the new Antigravity (app.asar is
    locked), waits for the installer to finish, stops Antigravity cleanly,
    applies the patch, and relaunches Antigravity.

Always fails safe: if patching fails on a future incompatible version, logs the
error, keeps the new app.asar intact, and still relaunches Antigravity if we
stopped it.
"""

from __future__ import annotations

import argparse
import hashlib
import os
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

MOD_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(MOD_DIR))
import asar_patch  # noqa: E402

LOG_FILE = MOD_DIR / "repatch_after_update.log"
LOCK_FILE = MOD_DIR / "repatch_watcher.lock"

INSTALLER_NAMES_WIN = {
    "antigravity-x64.exe",
    "antigravity-arm64.exe",
    "installer.exe",
}


def log(msg: str) -> None:
    ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    try:
        with LOG_FILE.open("a", encoding="utf-8") as f:
            f.write(f"[{ts}] {msg}\n")
    except OSError:
        pass


def sha256_file(path: Path) -> str | None:
    try:
        h = hashlib.sha256()
        with path.open("rb") as f:
            for chunk in iter(lambda: f.read(1024 * 1024), b""):
                h.update(chunk)
        return h.hexdigest()
    except OSError:
        return None


def is_pid_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    if sys.platform == "win32":
        try:
            import ctypes

            SYNCHRONIZE = 0x00100000
            handle = ctypes.windll.kernel32.OpenProcess(SYNCHRONIZE, False, pid)
            if not handle:
                return False
            try:
                WAIT_TIMEOUT = 0x00000102
                res = ctypes.windll.kernel32.WaitForSingleObject(handle, 0)
                return res == WAIT_TIMEOUT
            finally:
                ctypes.windll.kernel32.CloseHandle(handle)
        except Exception:
            return False
    else:
        try:
            os.kill(pid, 0)
            return True
        except OSError:
            return False


def list_running_image_names_win() -> set[str]:
    if sys.platform != "win32":
        return set()
    try:
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        out = subprocess.check_output(
            ["tasklist", "/FO", "CSV", "/NH"],
            text=True,
            errors="ignore",
            creationflags=flags,
            timeout=10,
        )
        names = set()
        for line in out.splitlines():
            if line.startswith('"'):
                img = line.split('"', 2)[1].strip().lower()
                if img:
                    names.add(img)
        return names
    except Exception:
        return set()


def is_installer_running() -> bool:
    if sys.platform != "win32":
        return False
    running = list_running_image_names_win()
    return bool(running & INSTALLER_NAMES_WIN)


def is_antigravity_running(exe_name: str = "antigravity.exe") -> bool:
    if sys.platform == "win32":
        return exe_name.lower() in list_running_image_names_win()
    try:
        res = subprocess.run(["pgrep", "-f", "Antigravity"], capture_output=True, timeout=5)
        return res.returncode == 0
    except Exception:
        return False


def stop_antigravity(exe_name: str = "Antigravity.exe") -> None:
    if sys.platform == "win32":
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        subprocess.run(
            ["taskkill", "/IM", exe_name, "/F"],
            capture_output=True,
            creationflags=flags,
            timeout=15,
        )
    else:
        subprocess.run(["pkill", "-x", "Antigravity"], capture_output=True, timeout=10)

    for _ in range(30):
        if not is_antigravity_running(exe_name):
            break
        time.sleep(0.25)
    time.sleep(0.4)


def launch_antigravity(exe_path: Path) -> None:
    if not exe_path.exists():
        log(f"Executable not found for relaunch: {exe_path}")
        return
    if sys.platform == "win32":
        DETACHED_PROCESS = 0x00000008
        CREATE_NEW_PROCESS_GROUP = 0x00000200
        subprocess.Popen(
            [str(exe_path)],
            close_fds=True,
            creationflags=DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP,
        )
    elif sys.platform == "darwin":
        subprocess.Popen(["open", str(exe_path)], start_new_session=True)
    else:
        subprocess.Popen([str(exe_path)], start_new_session=True)
    log(f"Relaunched: {exe_path}")


def is_asar_valid_and_unpatched(asar_path: Path) -> bool:
    if not asar_path.exists():
        return False
    try:
        u_ok, p_ok, i_ok = asar_patch.check_status(asar_path)
        return not (u_ok and p_ok and i_ok)
    except Exception:
        return False


def wait_for_file_stable(path: Path, checks: int = 3, interval: float = 0.35) -> bool:
    prev = None
    stable = 0
    deadline = time.monotonic() + 15.0
    while time.monotonic() < deadline:
        try:
            st = path.stat()
            cur = (st.st_size, st.st_mtime_ns)
        except OSError:
            prev = None
            stable = 0
            time.sleep(interval)
            continue
        if cur == prev and cur[0] > 0:
            stable += 1
            if stable >= checks:
                return True
        else:
            prev = cur
            stable = 0
        time.sleep(interval)
    return False


def acquire_lock() -> bool:
    try:
        if LOCK_FILE.exists():
            try:
                old_pid = int(LOCK_FILE.read_text(encoding="utf-8").strip())
                if old_pid != os.getpid() and is_pid_alive(old_pid):
                    return False
            except Exception:
                pass
        LOCK_FILE.write_text(str(os.getpid()), encoding="utf-8")
        return True
    except OSError:
        return True


def release_lock() -> None:
    try:
        if LOCK_FILE.exists() and LOCK_FILE.read_text(encoding="utf-8").strip() == str(os.getpid()):
            LOCK_FILE.unlink(missing_ok=True)
    except OSError:
        pass


def run_watcher(
    asar_path: Path,
    exe_path: Path,
    mod_dir: Path,
    orig_pid: int,
    orig_sha: str,
    timeout_s: float,
    poll_s: float,
) -> int:
    # Truncate log for this run so it never grows unbounded
    try:
        LOG_FILE.write_text("", encoding="utf-8")
    except OSError:
        pass

    if not acquire_lock():
        return 0

    try:
        log(
            f"Watcher started (pid={os.getpid()}, orig_pid={orig_pid}, "
            f"asar={asar_path}, timeout={timeout_s}s)"
        )
        start = time.monotonic()
        orig_exited_at: float | None = None
        detected_unpatched = False

        while time.monotonic() - start < timeout_s:
            if is_asar_valid_and_unpatched(asar_path):
                # Make sure installer finished writing the new app.asar
                if wait_for_file_stable(asar_path, checks=2, interval=0.35):
                    if is_asar_valid_and_unpatched(asar_path):
                        detected_unpatched = True
                        break

            if orig_exited_at is None and orig_pid > 0 and not is_pid_alive(orig_pid):
                orig_exited_at = time.monotonic()
                log(f"Original Antigravity pid={orig_pid} exited")

            # If original exited >25s ago, no installer is running, and asar is still
            # patched (same sha), this was probably a normal quit without update.
            if (
                orig_exited_at is not None
                and (time.monotonic() - orig_exited_at) > 25.0
                and not is_installer_running()
            ):
                cur_sha = sha256_file(asar_path)
                if cur_sha and (not orig_sha or cur_sha == orig_sha):
                    log("No update replaced app.asar within 25s after quit; exiting.")
                    return 0

            time.sleep(poll_s)

        if not detected_unpatched:
            log("Timed out waiting for updated app.asar; exiting cleanly.")
            return 0

        log("Detected newly updated unpatched app.asar!")

        # Wait for NSIS installer to finish before patching (max 30s)
        inst_wait_start = time.monotonic()
        while is_installer_running() and (time.monotonic() - inst_wait_start) < 30.0:
            time.sleep(0.4)
        wait_for_file_stable(asar_path, checks=2, interval=0.3)

        exe_name = exe_path.name if exe_path.name else "Antigravity.exe"

        # Path A: Try patching immediately if Antigravity isn't holding app.asar open
        try:
            asar_patch.do_patch(asar_path, mod_dir)
            log("Path A succeeded: patched silently in-place before launch.")
            return 0
        except PermissionError:
            log("Path B: app.asar is locked by freshly relaunched Antigravity; restarting to patch...")
        except Exception as exc:
            log(f"Patch failed on new version (leaving clean app.asar untouched): {exc}")
            return 1

        # Path B: Newly updated Antigravity already booted unpatched -> stop, patch, relaunch
        time.sleep(1.0)  # Let any post-install init settle
        stop_antigravity(exe_name)

        patched_ok = False
        last_err: Exception | None = None
        for attempt in range(1, 7):
            try:
                asar_patch.do_patch(asar_path, mod_dir)
                patched_ok = True
                break
            except PermissionError as exc:
                last_err = exc
                time.sleep(0.5)
            except Exception as exc:
                last_err = exc
                break

        if patched_ok:
            log("Path B succeeded: patched updated app.asar cleanly.")
        else:
            log(f"Path B failed after retries ({last_err}); relaunching clean Antigravity.")

        launch_antigravity(exe_path)
        return 0 if patched_ok else 1
    finally:
        release_lock()


def main() -> int:
    parser = argparse.ArgumentParser(description="Antigravity Color Labels post-update watcher")
    parser.add_argument("--asar", type=Path, default=asar_patch.find_default_asar())
    parser.add_argument("--exe", type=Path, default=None)
    parser.add_argument("--mod-dir", type=Path, default=MOD_DIR)
    parser.add_argument("--orig-pid", type=int, default=0)
    parser.add_argument("--orig-sha", type=str, default="")
    parser.add_argument("--timeout", type=float, default=180.0)
    parser.add_argument("--poll", type=float, default=0.5)
    args = parser.parse_args()

    exe = args.exe
    if exe is None:
        if sys.platform == "win32":
            exe = args.asar.parent.parent / "Antigravity.exe"
        elif sys.platform == "darwin":
            exe = args.asar.parent.parent.parent
        else:
            exe = args.asar.parent.parent / "antigravity"

    return run_watcher(
        asar_path=args.asar,
        exe_path=exe,
        mod_dir=args.mod_dir.resolve(),
        orig_pid=args.orig_pid,
        orig_sha=args.orig_sha,
        timeout_s=args.timeout,
        poll_s=args.poll,
    )


if __name__ == "__main__":
    sys.exit(main())
