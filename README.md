# Antigravity Color Labels

**Photoshop-style layer color labels for Google Antigravity sidebar chats.**

*Read this in other languages: [Русский](README.ru.md)*

Right-click any conversation in Antigravity's sidebar (or click `⋮`) and tag it with a rich, muted dark-theme color fill — just like coloring layers in Photoshop.

<p align="center">
  <img src="docs/preview.png" alt="Antigravity Color Labels preview" width="612" />
</p>

## Features

- **Native Right-Click Menu Integration**: Adds a **Chat Color ▸** submenu directly into Antigravity's native context menu (right below `Split ▸`) with crisp HiDPI rounded-square color icons and active checkmarks.
- **1-Click Swatch Bar in `⋮` Menu**: Also injects a compact Photoshop-style color swatch strip at the bottom of the kebab (`⋮`) dropdown menu.
- **Muted Dark-Theme Row Fills**: Solid, low-luminance fills tuned for Antigravity's dark sidebar (plus automatic light-theme fallback). Overrides `--row-bg` cleanly so hover action button fades blend seamlessly with the row color.
- **UUID-Bound Persistence**: Colors are bound to each conversation's `data-cascade-id` and stored locally in `colors.json`. They survive renames, pinning/unpinning, virtualized list scrolling, history view, and stay synced across multiple windows.
- **Live CSS Customization**: Edit shades in `mod.css` and press `Ctrl+R` in Antigravity — no need to re-patch `app.asar`.
- **Safe & Reversible Patcher**: Zero-dependency Python ASAR patcher that preserves all `app.asar.unpacked` entries, recalculates SHA-256 block integrity hashes, validates patched JS via `node --check`, and keeps a clean `app.asar.bak` backup.
- **Auto-Localized UI**: Automatically switches menu labels between English, Russian, and Ukrainian based on OS/app locale (override with `AG_COLOR_MOD_LANG=en|ru|uk`).

## Color Palette

| Color | Dark Fill | Hover | Selected |
| :--- | :---: | :---: | :---: |
| **Red** | `#4a1f22` | `#5c272b` | `#662a2f` |
| **Orange** | `#4b2d18` | `#5e381e` | `#693f22` |
| **Yellow** | `#463c18` | `#584b1f` | `#635423` |
| **Green** | `#1b3d28` | `#234f34` | `#27593a` |
| **Blue** | `#1c324d` | `#244163` | `#294970` |
| **Violet** | `#34224d` | `#422c62` | `#4b3270` |
| **Gray** | `#2c2f36` | `#373b44` | `#3f444f` |

## Requirements

- **Google Antigravity** desktop app (tested on v2.35.2 / Electron 44.9.1 on Windows 11)
- **Python 3.10+** (standard library only — no `pip install` needed)
- **Node.js** (optional, used by the patcher to run `node --check` before writing `app.asar`)

## Installation

### Windows (Quick Install)

1. Clone or download this repository anywhere on your PC (e.g. `C:\Tools\antigravity-color-labels`).
2. Double-click **`Install.cmd`** — or run in PowerShell:

```powershell
powershell -ExecutionPolicy Bypass -File .\patch.ps1 -ForceClose
```

The script closes Antigravity, saves a clean backup (`app.asar.bak`), applies the lightweight loader hooks, and relaunches Antigravity.

### macOS / Linux (Manual CLI)

Close Antigravity first, then run:

```bash
python3 asar_patch.py --action patch
```

Pass `--asar /path/to/app.asar` if Antigravity is installed in a non-default location.

## Usage

- **Right-click** any chat in the sidebar → **Chat Color ▸** → pick a color.
- Or hover a chat → click **`⋮`** → click a color square at the bottom of the menu.
- Click the active color again (or **No Color**) to remove the label.

## Surviving Antigravity Updates

**Automatic out of the box:** `main_hook.js` detects when Antigravity quits to install an auto-update (`updater:state-changed` / pending updater installer) and spawns a short-lived, hidden `repatch_after_update.py` watcher. As soon as the installer writes the new `app.asar`, the watcher automatically re-applies the patch (restarting Antigravity seamlessly if it already booted unpatched) — zero resident daemon, zero manual steps.

**Extra safety net:** You can also launch Antigravity via `launch_antigravity.pyw` (zero-flash silent launcher with `pythonw.exe`) or `launch_antigravity.ps1` — it checks `app.asar` in ~30ms and re-patches automatically if an update happened offline or via manual installer. Your `colors.json` is stored outside `app.asar` and is never lost.

## Customization

All row fill colors live as CSS variables at the top of `mod.css`. Edit any hex value and press `Ctrl+R` in Antigravity to reload styles immediately.

## Uninstall / Rollback

Double-click **`Uninstall.cmd`** or run:

```powershell
powershell -ExecutionPolicy Bypass -File .\unpatch.ps1 -ForceClose
```

Or on macOS / Linux:

```bash
python3 asar_patch.py --action unpatch
```

## How It Works

Instead of bundling the mod directly into `app.asar`, `asar_patch.py` injects minimal loader stubs into three files:

1. `dist/utils.js` — loads `main_hook.js` from disk and attaches CSS/JS injection on `did-finish-load` for each Hub window.
2. `dist/preload.js` — exposes a scoped `window.__agColorMod` IPC bridge (`load`, `save`, `onChanged`) and captures the right-clicked row's `data-cascade-id`.
3. `dist/ipcHandlers.js` — hooks `window:show-context-menu` to append the native **Chat Color ▸** submenu when right-clicking a conversation.

Everything stays 100% local — no network requests, no telemetry, no modification of Antigravity's auth or security settings.

## Disclaimer

Unofficial community mod, not affiliated with or endorsed by Google. Modifies your local `app.asar` installation at your own risk (with automatic backup and one-click rollback).

## License

[MIT](LICENSE)
