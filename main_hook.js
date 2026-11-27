'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { spawn } = require('child_process');

let electron = null;
function getElectron() {
  if (!electron) {
    electron = require('electron');
  }
  return electron;
}

const MOD_DIR = __dirname;
const COLORS_FILE = path.join(MOD_DIR, 'colors.json');

const I18N = {
  en: {
    menuTitle: 'Chat Color',
    none: 'No Color',
    colors: {
      red: 'Red',
      orange: 'Orange',
      yellow: 'Yellow',
      green: 'Green',
      blue: 'Blue',
      violet: 'Violet',
      gray: 'Gray',
    },
  },
  ru: {
    menuTitle: 'Цвет чата',
    none: 'Без цвета',
    colors: {
      red: 'Красный',
      orange: 'Оранжевый',
      yellow: 'Жёлтый',
      green: 'Зелёный',
      blue: 'Синий',
      violet: 'Фиолетовый',
      gray: 'Серый',
    },
  },
  uk: {
    menuTitle: 'Колір чату',
    none: 'Без кольору',
    colors: {
      red: 'Червоний',
      orange: 'Помаранчевий',
      yellow: 'Жовтий',
      green: 'Зелений',
      blue: 'Синій',
      violet: 'Фіолетовий',
      gray: 'Сірий',
    },
  },
};

function getStrings() {
  let lang = (process.env.AG_COLOR_MOD_LANG || '').toLowerCase();
  if (!lang) {
    try {
      lang = (getElectron().app?.getLocale?.() || '').toLowerCase();
    } catch {}
  }
  if (!lang) {
    try {
      lang = (Intl.DateTimeFormat().resolvedOptions().locale || '').toLowerCase();
    } catch {}
  }
  if (lang.startsWith('uk')) return I18N.uk;
  if (lang.startsWith('ru')) return I18N.ru;
  return I18N.en;
}

const PALETTE = [
  { id: 'red', rgb: [224, 82, 82] },
  { id: 'orange', rgb: [224, 130, 61] },
  { id: 'yellow', rgb: [217, 181, 59] },
  { id: 'green', rgb: [66, 184, 110] },
  { id: 'blue', rgb: [74, 144, 226] },
  { id: 'violet', rgb: [157, 107, 232] },
  { id: 'gray', rgb: [142, 148, 158] },
];
const VALID_COLORS = new Set(PALETTE.map((p) => p.id));

const CONVERSATION_MENU_LABELS = new Set([
  'Rename',
  'Pin',
  'Unpin',
  'Pin This Conversation',
  'Unpin This Conversation',
  'Mark Unread',
  'Mark Read',
  'Archive',
  'Restore',
  'Delete',
  'Delete Permanently',
]);

const trackedContents = new Set();
const ctxTargetBySender = new Map();
const iconCache = new Map();
let ipcRegistered = false;
let quitHookRegistered = false;
let updatePending = false;
let watcherSpawned = false;
let cachedAsarSha = '';
let cachedAsarMtimeMs = 0;

const UPDATE_PENDING_STATES = new Set(['downloading', 'downloaded', 'updating', 'ready']);

function getAsarPath() {
  try {
    if (process.resourcesPath) {
      const p = path.join(process.resourcesPath, 'app.asar');
      if (fs.existsSync(p)) return p;
    }
  } catch {}
  return null;
}

function hasNewPendingUpdate() {
  if (process.platform !== 'win32') return false;
  try {
    const localAppData = process.env.LOCALAPPDATA;
    if (!localAppData) return false;
    const infoPath = path.join(localAppData, 'antigravity-updater', 'pending', 'update-info.json');
    if (!fs.existsSync(infoPath)) return false;
    const st = fs.statSync(infoPath);
    // Ignore leftover update-info.json older than the currently installed app.asar
    if (cachedAsarMtimeMs > 0 && st.mtimeMs <= cachedAsarMtimeMs + 5000) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function findPythonForWatcher() {
  if (process.platform !== 'win32') {
    return 'python3';
  }
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const localAppData = process.env.LOCALAPPDATA || '';
  const extraDirs = [
    path.join(localAppData, 'Python', 'bin'),
    ...pathDirs,
  ];
  const isStoreStub = (p) => p.toLowerCase().includes('\\windowsapps\\');

  // Prefer real pythonw.exe (no console window), then real python.exe, then fallback
  for (const exeName of ['pythonw.exe', 'python.exe']) {
    let stubFallback = null;
    for (const dir of extraDirs) {
      const full = path.join(dir, exeName);
      try {
        if (fs.existsSync(full)) {
          if (!isStoreStub(full)) return full;
          if (!stubFallback) stubFallback = full;
        }
      } catch {}
    }
    if (stubFallback) return stubFallback;
  }
  return 'pythonw.exe';
}

function spawnPostUpdateWatcher(reason) {
  if (watcherSpawned) return;
  const watcherScript = path.join(MOD_DIR, 'repatch_after_update.py');
  const asarPath = getAsarPath();
  if (!asarPath || !fs.existsSync(watcherScript)) return;

  watcherSpawned = true;
  const py = findPythonForWatcher();
  const args = [
    watcherScript,
    '--asar', asarPath,
    '--exe', process.execPath,
    '--mod-dir', MOD_DIR,
    '--orig-pid', String(process.pid),
  ];
  if (cachedAsarSha) {
    args.push('--orig-sha', cachedAsarSha);
  }
  try {
    const child = spawn(py, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    console.log(`[AgColorMod] Spawned post-update auto-repatch watcher (${reason}, py=${py})`);
  } catch (err) {
    watcherSpawned = false;
    console.warn('[AgColorMod] Failed to spawn post-update watcher:', err?.message || err);
  }
}

function ensureQuitUpdateHook() {
  if (quitHookRegistered) return;
  quitHookRegistered = true;

  // Record current patched app.asar hash and mtime once so watcher can detect replacement
  try {
    const asarPath = getAsarPath();
    if (asarPath) {
      cachedAsarMtimeMs = fs.statSync(asarPath).mtimeMs;
      const h = crypto.createHash('sha256');
      h.update(fs.readFileSync(asarPath));
      cachedAsarSha = h.digest('hex');
    }
  } catch {}

  const onQuitCheck = (trigger) => {
    try {
      if (updatePending || hasNewPendingUpdate()) {
        spawnPostUpdateWatcher(trigger);
      }
    } catch {}
  };

  try {
    const { app } = getElectron();
    app?.on?.('before-quit', () => onQuitCheck('before-quit'));
    app?.on?.('will-quit', () => onQuitCheck('will-quit'));
  } catch {}
}

function spyUpdaterStateOnContents(hubContents) {
  try {
    if (!hubContents || hubContents.__agUpdaterSpied || typeof hubContents.send !== 'function') return;
    hubContents.__agUpdaterSpied = true;
    const origSend = hubContents.send.bind(hubContents);
    hubContents.send = (channel, ...args) => {
      if (channel === 'updater:state-changed') {
        const st = args[0];
        if (st && typeof st.type === 'string' && UPDATE_PENDING_STATES.has(st.type)) {
          updatePending = true;
        }
      }
      return origSend(channel, ...args);
    };
  } catch {}
}

// --- Minimal pure-JS PNG encoder for crisp HiDPI rounded-square menu icons ---
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodeRgbaPng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const compressed = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  const cx = x1 + t * dx;
  const cy = y1 + t * dy;
  return Math.hypot(px - cx, py - cy);
}

function buildSwatchPng(rgb, checked) {
  const size = 28; // 14x14 DIP @ 2x scaleFactor
  const rgba = Buffer.alloc(size * size * 4);
  const pad = 3;
  const radius = 5.5;
  const half = size / 2;
  const boxHalf = half - pad - radius;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const px = x + 0.5;
      const py = y + 0.5;

      // Signed distance to rounded square
      const qx = Math.abs(px - half) - boxHalf;
      const qy = Math.abs(py - half) - boxHalf;
      const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
      const inside = Math.min(Math.max(qx, qy), 0);
      const sd = outside + inside - radius;

      if (sd > 0.75) continue;
      const alpha = Math.max(0, Math.min(1, 0.75 - sd));

      let r = rgb ? rgb[0] : 58;
      let g = rgb ? rgb[1] : 60;
      let b = rgb ? rgb[2] : 66;
      let a = rgb ? alpha : 0;

      if (!rgb) {
        // "None" swatch: subtle rounded outline + diagonal slash
        const borderAlpha = sd > -2.0 ? Math.max(0, Math.min(1, Math.min(0.75 - sd, sd + 2.2))) : 0;
        const slashDist = distToSegment(px, py, pad + 3.5, size - pad - 3.5, size - pad - 3.5, pad + 3.5);
        const slashAlpha = sd <= -0.5 ? Math.max(0, Math.min(1, 1.4 - slashDist)) : 0;
        if (slashAlpha > borderAlpha) {
          r = 230;
          g = 105;
          b = 105;
          a = slashAlpha * 0.9;
        } else {
          r = 165;
          g = 170;
          b = 180;
          a = borderAlpha * 0.55;
        }
      } else {
        // Subtle light rim on active swatch or soft edge
        if (sd > -1.3) {
          const rim = checked ? 0.55 : 0.14;
          r = Math.round(r + (255 - r) * rim);
          g = Math.round(g + (255 - g) * rim);
          b = Math.round(b + (255 - b) * rim);
        }
        if (checked) {
          const d1 = distToSegment(px, py, 8.2, 14.3, 12.2, 18.3);
          const d2 = distToSegment(px, py, 12.2, 18.3, 19.8, 9.7);
          const cd = Math.min(d1, d2);
          const checkAlpha = Math.max(0, Math.min(1, 1.9 - cd));
          if (checkAlpha > 0) {
            r = Math.round(r * (1 - checkAlpha) + 255 * checkAlpha);
            g = Math.round(g * (1 - checkAlpha) + 255 * checkAlpha);
            b = Math.round(b * (1 - checkAlpha) + 255 * checkAlpha);
          }
        }
      }

      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
      rgba[idx + 3] = Math.round(a * 255);
    }
  }
  return encodeRgbaPng(size, size, rgba);
}

function getSwatchIcon(colorId, checked) {
  const key = `${colorId || 'none'}:${checked ? 1 : 0}`;
  if (iconCache.has(key)) return iconCache.get(key);
  const meta = PALETTE.find((p) => p.id === colorId);
  const png = buildSwatchPng(meta ? meta.rgb : null, Boolean(checked));
  const img = getElectron().nativeImage.createFromBuffer(png, { scaleFactor: 2 });
  iconCache.set(key, img);
  return img;
}

// --- Storage helpers ---
function sanitizeColors(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw)) {
    if (typeof k === 'string' && k.length > 0 && typeof v === 'string' && VALID_COLORS.has(v)) {
      out[k] = v;
    }
  }
  return out;
}

function readColorsSync() {
  try {
    if (!fs.existsSync(COLORS_FILE)) return {};
    const parsed = JSON.parse(fs.readFileSync(COLORS_FILE, 'utf-8'));
    return sanitizeColors(parsed);
  } catch (err) {
    console.warn('[AgColorMod] Failed to read colors.json:', err?.message || err);
    return {};
  }
}

function broadcastColors(colors, excludeSenderId) {
  for (const wc of Array.from(trackedContents)) {
    if (!wc || wc.isDestroyed?.()) {
      trackedContents.delete(wc);
      continue;
    }
    if (excludeSenderId !== undefined && wc.id === excludeSenderId) continue;
    try {
      wc.send('ag-color-mod:changed', colors);
    } catch {}
  }
}

function writeColorsSync(colors, excludeSenderId) {
  const safe = sanitizeColors(colors);
  if (!fs.existsSync(MOD_DIR)) {
    fs.mkdirSync(MOD_DIR, { recursive: true });
  }
  const tmpPath = `${COLORS_FILE}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(safe, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmpPath, COLORS_FILE);
  broadcastColors(safe, excludeSenderId);
  return safe;
}

function setColorForCascade(cascadeId, colorId) {
  if (!cascadeId) return;
  const colors = readColorsSync();
  if (!colorId || colorId === 'none' || colors[cascadeId] === colorId) {
    delete colors[cascadeId];
  } else if (VALID_COLORS.has(colorId)) {
    colors[cascadeId] = colorId;
  }
  writeColorsSync(colors, undefined);
}

function ensureIpc() {
  if (ipcRegistered) return;
  ipcRegistered = true;
  const { ipcMain } = getElectron();

  ipcMain.handle('ag-color-mod:load', async () => readColorsSync());

  ipcMain.handle('ag-color-mod:save', async (event, colors) => {
    try {
      writeColorsSync(colors, event?.sender?.id);
      return true;
    } catch (err) {
      console.warn('[AgColorMod] Failed to save colors.json:', err?.message || err);
      return false;
    }
  });

  ipcMain.on('ag-color-mod:set-ctx-target', (event, cascadeId) => {
    const sid = event?.sender?.id;
    if (sid === undefined) return;
    if (typeof cascadeId === 'string' && cascadeId.length > 0) {
      ctxTargetBySender.set(sid, { cascadeId, ts: Date.now() });
    } else {
      ctxTargetBySender.delete(sid);
    }
  });
}

function isConversationContextMenu(items) {
  if (!Array.isArray(items) || items.length === 0) return false;
  let hits = 0;
  for (const it of items) {
    if (it && typeof it.label === 'string' && CONVERSATION_MENU_LABELS.has(it.label)) {
      hits++;
    }
  }
  return hits >= 2;
}

function augmentContextMenu(sender, items, template, onDone) {
  try {
    if (!sender || !Array.isArray(template) || !isConversationContextMenu(items)) return;
    const rec = ctxTargetBySender.get(sender.id);
    if (!rec || !rec.cascadeId || Date.now() - rec.ts > 4000) return;

    const cascadeId = rec.cascadeId;
    const colors = readColorsSync();
    const activeColor = colors[cascadeId] || null;
    const t = getStrings();
    const activeLabel = activeColor ? t.colors[activeColor] : null;

    const submenu = PALETTE.map((item) => {
      const isActive = item.id === activeColor;
      const label = t.colors[item.id] || item.id;
      return {
        label: isActive ? `${label}  ✓` : label,
        icon: getSwatchIcon(item.id, isActive),
        click: () => {
          setColorForCascade(cascadeId, item.id);
          onDone?.();
        },
      };
    });

    submenu.push({ type: 'separator' });
    submenu.push({
      label: t.none,
      icon: getSwatchIcon(null, false),
      enabled: Boolean(activeColor),
      click: () => {
        setColorForCascade(cascadeId, 'none');
        onDone?.();
      },
    });

    const colorSubmenuItem = {
      label: activeLabel ? `${t.menuTitle} (${activeLabel})` : t.menuTitle,
      icon: activeColor ? getSwatchIcon(activeColor, false) : undefined,
      type: 'submenu',
      submenu,
    };

    // Place cleanly right after Split/Copy submenu group (before Archive/Delete separator)
    let insertIdx = template.length;
    const splitIdx = template.findIndex((t) => t && (t.label === 'Split' || t.label === 'Copy'));
    if (splitIdx !== -1) {
      let idx = splitIdx;
      while (idx + 1 < template.length && template[idx + 1]?.type !== 'separator') {
        idx++;
      }
      insertIdx = idx + 1;
      template.splice(insertIdx, 0, colorSubmenuItem);
    } else {
      template.push({ type: 'separator' }, colorSubmenuItem);
    }
  } catch (err) {
    console.warn('[AgColorMod] augmentContextMenu error:', err?.message || err);
  }
}

function attach(win, hubContents, injectedElectron) {
  try {
    if (injectedElectron) electron = injectedElectron;
    if (!hubContents || hubContents.isDestroyed?.()) return;
    ensureIpc();
    ensureQuitUpdateHook();
    spyUpdaterStateOnContents(hubContents);
    trackedContents.add(hubContents);

    let cssKey = null;
    const inject = async () => {
      try {
        if (win?.isDestroyed?.() || hubContents.isDestroyed?.()) return;
        const cssPath = path.join(MOD_DIR, 'mod.css');
        const jsPath = path.join(MOD_DIR, 'mod.js');
        if (fs.existsSync(cssPath)) {
          const css = fs.readFileSync(cssPath, 'utf-8');
          const prev = cssKey;
          const nextKey = await hubContents.insertCSS(css).catch(() => null);
          if (nextKey) {
            cssKey = nextKey;
            if (prev && prev !== nextKey) {
              await hubContents.removeInsertedCSS(prev).catch(() => undefined);
            }
          }
        }
        if (fs.existsSync(jsPath)) {
          const js = fs.readFileSync(jsPath, 'utf-8');
          await hubContents.executeJavaScript(js, true).catch((err) => {
            console.warn('[AgColorMod] executeJavaScript failed:', err?.message || err);
          });
        }
        const count = Object.keys(readColorsSync()).length;
        console.log(`[AgColorMod] Injected into Hub window (wc=${hubContents.id}, colors=${count})`);
      } catch (err) {
        console.warn('[AgColorMod] inject error:', err?.message || err);
      }
    };

    hubContents.on('did-finish-load', inject);
    win?.on?.('closed', () => {
      trackedContents.delete(hubContents);
      ctxTargetBySender.delete(hubContents.id);
      try {
        hubContents.off?.('did-finish-load', inject);
      } catch {}
    });
  } catch (err) {
    console.warn('[AgColorMod] attach error:', err?.message || err);
  }
}

const api = {
  attach,
  augmentContextMenu,
  buildSwatchPng,
};

global.__agColorMod = api;
module.exports = api;
