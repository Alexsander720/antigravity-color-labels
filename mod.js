(() => {
  'use strict';

  // Clean up previous instance on reload / hot-inject
  if (typeof window.__agColorModCleanup === 'function') {
    try {
      window.__agColorModCleanup();
    } catch (_) {}
  }

  const LOCAL_STORAGE_KEY = 'ag_color_mod_v1';
  const I18N = {
    en: {
      title: 'Chat Color',
      prefix: 'Color',
      labels: {
        red: 'Red',
        orange: 'Orange',
        yellow: 'Yellow',
        green: 'Green',
        blue: 'Blue',
        violet: 'Violet',
        gray: 'Gray',
        none: 'No Color',
      },
    },
    ru: {
      title: 'Цвет чата',
      prefix: 'Цвет',
      labels: {
        red: 'Красный',
        orange: 'Оранжевый',
        yellow: 'Жёлтый',
        green: 'Зелёный',
        blue: 'Синий',
        violet: 'Фиолетовый',
        gray: 'Серый',
        none: 'Без цвета',
      },
    },
    uk: {
      title: 'Колір чату',
      prefix: 'Колір',
      labels: {
        red: 'Червоний',
        orange: 'Помаранчевий',
        yellow: 'Жовтий',
        green: 'Зелений',
        blue: 'Синій',
        violet: 'Фіолетовий',
        gray: 'Сірий',
        none: 'Без кольору',
      },
    },
  };

  function getStrings() {
    const lang = (typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'en').toLowerCase();
    if (lang.startsWith('uk')) return I18N.uk;
    if (lang.startsWith('ru')) return I18N.ru;
    return I18N.en;
  }

  const STRINGS = getStrings();
  const PALETTE = [
    { id: 'red', label: STRINGS.labels.red, swatch: '#e05252' },
    { id: 'orange', label: STRINGS.labels.orange, swatch: '#e0823d' },
    { id: 'yellow', label: STRINGS.labels.yellow, swatch: '#d9b53b' },
    { id: 'green', label: STRINGS.labels.green, swatch: '#42b86e' },
    { id: 'blue', label: STRINGS.labels.blue, swatch: '#4a90e2' },
    { id: 'violet', label: STRINGS.labels.violet, swatch: '#9d6be8' },
    { id: 'gray', label: STRINGS.labels.gray, swatch: '#8e949e' },
    { id: 'none', label: STRINGS.labels.none, swatch: null },
  ];
  const VALID_COLORS = new Set(PALETTE.filter((p) => p.id !== 'none').map((p) => p.id));

  const CONVERSATION_MENU_ITEM_SELECTOR = [
    '[data-testid="conversation-rename-menu-item"]',
    '[data-testid="conversation-pin-menu-item"]',
    '[data-testid="conversation-mark-read-menu-item"]',
    '[data-testid="conversation-delete-menu-item"]',
    '[data-testid="conversation-restore-menu-item"]',
    '[data-testid="conversation-archive-menu-item"]',
  ].join(',');

  const ROW_SELECTOR = '[data-cascade-id]';

  let colorMap = {};
  let menuTargetCascadeId = null;
  let menuTargetTimestamp = 0;
  let rafScheduled = false;
  let disposed = false;
  let unsubscribeBridge = null;

  function sanitizeMap(raw) {
    const clean = {};
    if (!raw || typeof raw !== 'object') return clean;
    for (const [k, v] of Object.entries(raw)) {
      if (typeof k === 'string' && k.length > 0 && typeof v === 'string' && VALID_COLORS.has(v)) {
        clean[k] = v;
      }
    }
    return clean;
  }

  async function loadColors() {
    try {
      if (window.__agColorMod && typeof window.__agColorMod.load === 'function') {
        const data = await window.__agColorMod.load();
        colorMap = sanitizeMap(data);
        try {
          localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(colorMap));
        } catch (_) {}
        return;
      }
    } catch (err) {
      console.warn('[AgColorMod] IPC load failed, falling back to localStorage:', err);
    }

    try {
      const saved = localStorage.getItem(LOCAL_STORAGE_KEY);
      if (saved) {
        colorMap = sanitizeMap(JSON.parse(saved));
      }
    } catch (_) {
      colorMap = {};
    }
  }

  async function saveColors() {
    const snapshot = { ...colorMap };
    try {
      localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(snapshot));
    } catch (_) {}

    try {
      if (window.__agColorMod && typeof window.__agColorMod.save === 'function') {
        await window.__agColorMod.save(snapshot);
      }
    } catch (err) {
      console.warn('[AgColorMod] IPC save failed:', err);
    }
  }

  function applyColorToRow(row) {
    const id = row.getAttribute('data-cascade-id');
    if (!id) return;
    const color = colorMap[id];
    const current = row.getAttribute('data-ag-color');
    if (color) {
      if (current !== color) {
        row.setAttribute('data-ag-color', color);
      }
    } else if (current !== null) {
      row.removeAttribute('data-ag-color');
    }
  }

  function paintAllRows() {
    const rows = document.querySelectorAll(ROW_SELECTOR);
    for (let i = 0; i < rows.length; i++) {
      applyColorToRow(rows[i]);
    }
  }

  function setConversationColor(cascadeId, colorId) {
    if (!cascadeId) return;
    if (!colorId || colorId === 'none' || colorMap[cascadeId] === colorId) {
      delete colorMap[cascadeId];
    } else if (VALID_COLORS.has(colorId)) {
      colorMap[cascadeId] = colorId;
    }
    paintAllRows();
    void saveColors();
  }

  function closeOpenMenu(popup) {
    const target = popup || document.activeElement || document.body;
    try {
      const esc = new KeyboardEvent('keydown', {
        key: 'Escape',
        code: 'Escape',
        keyCode: 27,
        which: 27,
        bubbles: true,
        cancelable: true,
        composed: true,
      });
      target.dispatchEvent(esc);
    } catch (_) {}
  }

  function resolveMenuCascadeId() {
    // Prefer the row right-clicked or kebab-clicked within the last 10 seconds
    if (menuTargetCascadeId && Date.now() - menuTargetTimestamp < 10000) {
      return menuTargetCascadeId;
    }
    const active = document.activeElement;
    if (active instanceof Element) {
      const row = active.closest(ROW_SELECTOR);
      if (row) return row.getAttribute('data-cascade-id');
    }
    return menuTargetCascadeId;
  }

  function createCheckSvg() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('class', 'ag-color-swatch-check');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', 'M3.5 8.5L6.5 11.5L12.5 4.5');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '2.2');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(path);
    return svg;
  }

  function syncMenuSectionState(section, cascadeId) {
    section.dataset.targetCascadeId = cascadeId || '';
    const activeColor = cascadeId ? colorMap[cascadeId] || 'none' : 'none';
    const labelEl = section.querySelector('.ag-color-menu-label');
    const activeMeta = PALETTE.find((p) => p.id === activeColor);
    const defaultCaption = activeColor !== 'none' && activeMeta ? `${STRINGS.prefix}: ${activeMeta.label}` : STRINGS.title;
    section.dataset.defaultCaption = defaultCaption;
    if (labelEl) {
      labelEl.textContent = defaultCaption;
    }

    const buttons = section.querySelectorAll('.ag-color-swatch');
    buttons.forEach((btn) => {
      const cid = btn.dataset.colorId;
      const isActive = cid === activeColor && cid !== 'none';
      btn.setAttribute('data-active', isActive ? 'true' : 'false');
      const existingCheck = btn.querySelector('.ag-color-swatch-check');
      if (isActive && !existingCheck) {
        btn.appendChild(createCheckSvg());
      } else if (!isActive && existingCheck) {
        existingCheck.remove();
      }
    });
  }

  function buildMenuSection(popup, cascadeId) {
    const wrapper = document.createElement('div');
    wrapper.className = 'ag-color-menu-wrap';

    const sep = document.createElement('div');
    sep.className = 'ag-color-menu-sep';
    wrapper.appendChild(sep);

    const section = document.createElement('div');
    section.className = 'ag-color-menu-section';

    const header = document.createElement('div');
    header.className = 'ag-color-menu-header';
    const labelEl = document.createElement('span');
    labelEl.className = 'ag-color-menu-label';
    header.appendChild(labelEl);
    section.appendChild(header);

    const swatches = document.createElement('div');
    swatches.className = 'ag-color-menu-swatches';

    // Keep BaseUI/Radix from dismissing the popup on pointerdown inside our bar
    const stopPropagation = (e) => {
      e.stopPropagation();
    };
    section.addEventListener('pointerdown', stopPropagation);
    section.addEventListener('mousedown', stopPropagation);

    for (const item of PALETTE) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = item.id === 'none' ? 'ag-color-swatch ag-color-swatch-none' : 'ag-color-swatch';
      btn.dataset.colorId = item.id;
      btn.title = item.label;
      btn.setAttribute('aria-label', item.label);
      if (item.swatch) {
        btn.style.backgroundColor = item.swatch;
      }

      btn.addEventListener('mouseenter', () => {
        labelEl.textContent = item.label;
      });
      btn.addEventListener('mouseleave', () => {
        labelEl.textContent = section.dataset.defaultCaption || STRINGS.title;
      });
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const targetId = section.dataset.targetCascadeId || resolveMenuCascadeId();
        if (targetId) {
          setConversationColor(targetId, item.id);
        }
        closeOpenMenu(popup);
      });

      swatches.appendChild(btn);
    }

    section.appendChild(swatches);
    wrapper.appendChild(section);
    syncMenuSectionState(section, cascadeId);
    return wrapper;
  }

  function injectIntoConversationMenus() {
    const markerItems = document.querySelectorAll(CONVERSATION_MENU_ITEM_SELECTOR);
    if (!markerItems.length) return;

    const processedContainers = new Set();
    for (let i = 0; i < markerItems.length; i++) {
      const item = markerItems[i];
      const listContainer = item.parentElement;
      if (!listContainer || processedContainers.has(listContainer)) continue;
      processedContainers.add(listContainer);

      const cascadeId = resolveMenuCascadeId();
      if (!cascadeId) continue;

      const popup = item.closest('[data-testid="context-menu-popup"], [role="menu"], .agy-overlay') || listContainer;
      const existingWrap = listContainer.querySelector(':scope > .ag-color-menu-wrap');
      if (existingWrap) {
        const sec = existingWrap.querySelector('.ag-color-menu-section');
        if (sec && sec.dataset.targetCascadeId !== cascadeId) {
          syncMenuSectionState(sec, cascadeId);
        }
        continue;
      }

      const wrap = buildMenuSection(popup, cascadeId);
      listContainer.appendChild(wrap);
    }
  }

  function scheduleSync() {
    if (rafScheduled || disposed) return;
    rafScheduled = true;
    requestAnimationFrame(() => {
      rafScheduled = false;
      if (disposed) return;
      paintAllRows();
      injectIntoConversationMenus();
    });
  }

  function targetElement(target) {
    if (target instanceof Element) return target;
    if (target && target.parentElement instanceof Element) return target.parentElement;
    return null;
  }

  function captureTargetRow(e) {
    const el = targetElement(e.target);
    if (!el) return;
    const row = el.closest(ROW_SELECTOR);
    if (!row) return;
    const id = row.getAttribute('data-cascade-id');
    if (id) {
      menuTargetCascadeId = id;
      menuTargetTimestamp = Date.now();
    }
  }

  function onContextMenuCapture(e) {
    captureTargetRow(e);
    scheduleSync();
    setTimeout(scheduleSync, 40);
  }

  function onPointerDownCapture(e) {
    const el = targetElement(e.target);
    if (!el) return;
    if (e.button === 2 || el.closest('[data-testid="conversation-kebab"]')) {
      captureTargetRow(e);
      scheduleSync();
      setTimeout(scheduleSync, 40);
    }
  }

  function onClickCapture(e) {
    const el = targetElement(e.target);
    if (!el) return;
    if (el.closest('[data-testid="conversation-kebab"]')) {
      captureTargetRow(e);
      scheduleSync();
      setTimeout(scheduleSync, 40);
    }
  }

  const observer = new MutationObserver((mutations) => {
    for (let i = 0; i < mutations.length; i++) {
      const m = mutations[i];
      if (m.type === 'attributes') {
        if (m.target instanceof Element) {
          applyColorToRow(m.target);
        }
      } else if (m.addedNodes && m.addedNodes.length > 0) {
        scheduleSync();
        return;
      }
    }
  });

  function start() {
    document.addEventListener('contextmenu', onContextMenuCapture, true);
    document.addEventListener('pointerdown', onPointerDownCapture, true);
    document.addEventListener('click', onClickCapture, true);

    if (document.body) {
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['data-cascade-id'],
      });
    }

    if (window.__agColorMod && typeof window.__agColorMod.onChanged === 'function') {
      unsubscribeBridge = window.__agColorMod.onChanged((nextColors) => {
        colorMap = sanitizeMap(nextColors);
        try {
          localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(colorMap));
        } catch (_) {}
        paintAllRows();
      });
    }

    void loadColors().then(() => {
      if (!disposed) {
        paintAllRows();
        injectIntoConversationMenus();
      }
    });
  }

  window.__agColorModCleanup = () => {
    disposed = true;
    observer.disconnect();
    document.removeEventListener('contextmenu', onContextMenuCapture, true);
    document.removeEventListener('pointerdown', onPointerDownCapture, true);
    document.removeEventListener('click', onClickCapture, true);
    if (typeof unsubscribeBridge === 'function') {
      try {
        unsubscribeBridge();
      } catch (_) {}
      unsubscribeBridge = null;
    }
    document.querySelectorAll('.ag-color-menu-wrap').forEach((el) => el.remove());
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
})();
