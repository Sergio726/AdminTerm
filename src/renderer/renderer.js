'use strict';

const api = window.adminterm;

// ---------------------------------------------------------------------------
// Temas del terminal (pensados para leer texto durante horas)
// ---------------------------------------------------------------------------

const THEMES = {
  oscuro: {
    background: '#0b0e14', foreground: '#e6edf3',
    cursor: '#39ff14', cursorAccent: '#0b0e14',
    selectionBackground: '#33415e', selectionForeground: '#ffffff',
    black: '#3d4451', red: '#ff6b6b', green: '#7ee787', yellow: '#ffd580',
    blue: '#73b8ff', magenta: '#d2a8ff', cyan: '#5ccfe6', white: '#e6edf3',
    brightBlack: '#7b8797', brightRed: '#ff9292', brightGreen: '#9ff3a8', brightYellow: '#ffe3a3',
    brightBlue: '#9ecbff', brightMagenta: '#e2c5ff', brightCyan: '#8ce6f4', brightWhite: '#ffffff',
  },
  'oscuro-suave': {
    background: '#1b1f27', foreground: '#dfe5ec',
    cursor: '#39ff14', cursorAccent: '#1b1f27',
    selectionBackground: '#3a4557', selectionForeground: '#ffffff',
    black: '#4a5262', red: '#ff7b7b', green: '#8ce99a', yellow: '#ffd88a',
    blue: '#82c0ff', magenta: '#d7b0ff', cyan: '#6fd7ea', white: '#dfe5ec',
    brightBlack: '#8792a3', brightRed: '#ff9d9d', brightGreen: '#a6f2b1', brightYellow: '#ffe7ae',
    brightBlue: '#a6d4ff', brightMagenta: '#e6ccff', brightCyan: '#96e6f2', brightWhite: '#ffffff',
  },
  claro: {
    background: '#ffffff', foreground: '#1c1f24',
    cursor: '#0f8a2e', cursorAccent: '#ffffff',
    selectionBackground: '#cfe4ff', selectionForeground: '#0d1117',
    black: '#24292f', red: '#b81f1f', green: '#116329', yellow: '#7a5000',
    blue: '#0a4fa8', magenta: '#6f2da8', cyan: '#0b6a8c', white: '#57606a',
    brightBlack: '#4b535e', brightRed: '#cf2020', brightGreen: '#16803a', brightYellow: '#8f6100',
    brightBlue: '#0d63cf', brightMagenta: '#8250df', brightCyan: '#0e7fa5', brightWhite: '#24292f',
  },
  // Para leer de noche: fondo calido, texto crema sin blanco puro y azules
  // desaturados. El contraste AA lo sigue garantizando minimumContrastRatio.
  noche: {
    background: '#1b1814', foreground: '#e8dcc8',
    cursor: '#f0b35a', cursorAccent: '#1b1814',
    selectionBackground: '#4a3f33', selectionForeground: '#fff6e8',
    black: '#4a433a', red: '#f08c7a', green: '#a9c98a', yellow: '#e8c27a',
    blue: '#8fb0d9', magenta: '#d4a5c9', cyan: '#8cc4b8', white: '#e8dcc8',
    brightBlack: '#8a7f70', brightRed: '#f5a898', brightGreen: '#bfd9a3', brightYellow: '#f0d39a',
    brightBlue: '#a9c3e3', brightMagenta: '#e0bcd8', brightCyan: '#a6d4ca', brightWhite: '#f6eedf',
  },
};

/** Tema de la interfaz (barras, ajustes) que acompana a cada tema del terminal. */
const UI_THEME = { oscuro: 'oscuro', 'oscuro-suave': 'oscuro', claro: 'claro', noche: 'noche' };

/** Fuente incluida en la app (vendor/fonts): esta aunque Windows no la tenga. */
const BUNDLED_FONT = 'JetBrains Mono';
/** Lectura por defecto: la usan Ctrl+0 y el boton de Ajustes (ver DEFAULTS en main.js). */
const READING = { fontSize: 14, lineHeight: 1.2 };
const SIDE_RECENT = 6;

const FONT_CANDIDATES = [
  BUNDLED_FONT, 'Cascadia Mono', 'Cascadia Code', 'Fira Code', 'Hack',
  'IBM Plex Mono', 'Source Code Pro', 'DejaVu Sans Mono', 'Consolas',
  'Lucida Console', 'Courier New',
];

const STT_PRESETS = {
  openai: { endpoint: 'https://api.openai.com/v1/audio/transcriptions', model: 'whisper-1' },
  'openai-4o': { endpoint: 'https://api.openai.com/v1/audio/transcriptions', model: 'gpt-4o-mini-transcribe' },
  groq: { endpoint: 'https://api.groq.com/openai/v1/audio/transcriptions', model: 'whisper-large-v3-turbo' },
  local: { endpoint: 'http://127.0.0.1:8756/v1/audio/transcriptions', model: 'small' },
};

// ---------------------------------------------------------------------------
// Estado
// ---------------------------------------------------------------------------

let settings = null;
let info = null;
let availableFonts = [];
const tabs = [];
window.__adminTermTabs = tabs; // usado por `npm run selftest`
let activeTab = null;
let toastTimer = null;
let sessionSaveTimer = null;
let recentSaveTimer = null;
let lastPaneError = '';
/** Carpetas en las que se ha trabajado, la mas reciente primero. */
let recentProjects = [];

const $ = (id) => document.getElementById(id);
const els = {
  tabs: $('tabs'), tabsStrip: $('tabs-strip'), tabsPrev: $('tabs-prev'), tabsNext: $('tabs-next'),
  tabMenu: $('tab-menu'), terminals: $('terminals'), shellSelect: $('shell-select'),
  fontLabel: $('font-size-label'), statusPriv: $('status-priv'), statusShell: $('status-shell'),
  statusCwd: $('status-cwd'), statusNight: $('status-night'),
  statusMsg: $('status-msg'), statusMic: $('status-mic'), statusVersions: $('status-versions'),
  dropOverlay: $('drop-overlay'), micOverlay: $('mic-overlay'), micTimer: $('mic-timer'),
  btnMic: $('btn-mic'), modal: $('settings-modal'), toast: $('toast'),
  searchBar: $('search-bar'), searchInput: $('search-input'),
  helpModal: $('help-modal'), recentModal: $('recent-modal'), recentList: $('recent-list'),
  sidePanel: $('side-panel'), sideRecent: $('side-recent'), btnMenu: $('btn-menu'),
};

/** El panel que recibe teclado, archivos y dictado. */
const activePane = () => (activeTab ? activeTab.activePane : null);
const allPanes = () => tabs.flatMap((t) => t.panes);
const paneById = (id) => allPanes().find((p) => p.id === id);

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

function toast(message, kind = '', action = null) {
  els.toast.textContent = message;
  els.toast.className = kind;
  if (action) {
    const btn = document.createElement('button');
    btn.textContent = action.label;
    btn.addEventListener('click', () => {
      hideToast();
      action.run();
    });
    els.toast.appendChild(btn);
  }
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, action ? 12000 : 5000);
}

/** Icono del sprite de Codicons (vendor/icons.js) como elemento SVG. */
function icon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'ico');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(NS, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.appendChild(use);
  return svg;
}

function hideToast() {
  els.toast.hidden = true;
  els.toast.textContent = '';
}

function flashStatus(text, ms = 1400) {
  els.statusMsg.textContent = text;
  setTimeout(() => {
    if (els.statusMsg.textContent === text) els.statusMsg.textContent = '';
  }, ms);
}

/** document.fonts.check miente con familias inexistentes: medimos el ancho. */
function detectFonts(names) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const sample = 'mmmmmmmmmmlliWWQ@1Il0O';
  const baseline = {};
  for (const generic of ['monospace', 'serif']) {
    ctx.font = `72px ${generic}`;
    baseline[generic] = ctx.measureText(sample).width;
  }
  return names.filter((name) => {
    for (const generic of ['monospace', 'serif']) {
      ctx.font = `72px "${name}", ${generic}`;
      if (Math.abs(ctx.measureText(sample).width - baseline[generic]) > 0.5) return true;
    }
    return false;
  });
}

/**
 * Deja lista la fuente incluida antes de que xterm mida el ancho de la letra:
 * si midiera con la de reserva, las columnas saldrian mal. Solo lee los
 * grosores en uso; el texto de muestra incluye un caracter de latin-ext.
 */
async function loadBundledFont(weight) {
  const weights = new Set(['400', '700', String(weight || 400)]);
  try {
    await Promise.all([...weights].map((w) => document.fonts.load(`${w} 16px "${BUNDLED_FONT}"`, 'Añő')));
  } catch (err) {
    console.warn('no se pudo cargar la fuente incluida:', err.message);
  }
}

function fontStack(primary) {
  const stack = [primary, 'Cascadia Mono', 'Consolas', 'Courier New', 'monospace'];
  return stack
    .filter((f, i) => f && stack.indexOf(f) === i)
    .map((f) => (/\s/.test(f) ? `"${f}"` : f))
    .join(', ');
}

/**
 * ConPTY anuncia como titulo la ruta completa del ejecutable de la shell, que
 * no dice nada util. En ese caso conservamos el nombre amigable; cuando una
 * CLI pone un titulo de verdad (Claude, Codex, vim...) lo mostramos.
 */
function prettyTitle(raw, fallback) {
  const title = String(raw || '').trim();
  if (!title) return fallback;
  if (/[\\/]/.test(title) && /\.exe$/i.test(title)) return fallback;
  return title.length > 40 ? title.slice(0, 39) + '…' : title;
}

function quotePath(p) {
  return /[\s&()^%!,;=`'{}[\]]/.test(p) ? `"${p}"` : p;
}

// ---------------------------------------------------------------------------
// Terminales
// ---------------------------------------------------------------------------

// --- modo noche ---------------------------------------------------------------
//
// Es una capa encima de los ajustes: no se guarda nada al entrar o salir, asi
// que al acabar el horario se vuelve exactamente a lo que habia. A-/A+ siguen
// moviendo el tamano base.

/** "HH:MM" -> minutos desde medianoche, o NaN si no es valido. */
function parseHour(text) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(text || '').trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return NaN;
  return Number(m[1]) * 60 + Number(m[2]);
}

/** True si `date` cae dentro del horario [start, end). Cruza la medianoche si end < start. */
function isNightNow(date, start, end) {
  const s = parseHour(start);
  const e = parseHour(end);
  if (Number.isNaN(s) || Number.isNaN(e) || s === e) return false;
  const now = date.getHours() * 60 + date.getMinutes();
  return s < e ? now >= s && now < e : now >= s || now < e;
}

// Encendido o apagado a mano: dura hasta el siguiente cambio de horario.
let nightOverride = null; // { value, scheduled }
let nightActiveNow = false;

function nightScheduled() {
  const nm = settings.nightMode || {};
  return !!nm.enabled && isNightNow(new Date(), nm.start, nm.end);
}

function computeNight() {
  const scheduled = nightScheduled();
  if (nightOverride && nightOverride.scheduled !== scheduled) nightOverride = null;
  return nightOverride ? nightOverride.value : scheduled;
}

/** Ajustes que se ven de verdad: los guardados mas el modo noche si toca. */
function effectiveSettings() {
  if (!nightActiveNow) return settings;
  const nm = settings.nightMode || {};
  return {
    ...settings,
    fontSize: Math.min(40, settings.fontSize + (Number(nm.fontDelta) || 0)),
    lineHeight: Number(nm.lineHeight) || settings.lineHeight,
    theme: THEMES[nm.theme] ? nm.theme : settings.theme,
  };
}

function toggleNight() {
  nightOverride = { value: !nightActiveNow, scheduled: nightScheduled() };
  refreshNight(true);
  toast(nightActiveNow ? 'Modo noche activado hasta el próximo cambio de horario.'
    : 'Modo noche desactivado hasta el próximo cambio de horario.', 'ok');
}

/** Recalcula el modo noche y repinta si cambio (o si `force`). */
function refreshNight(force = false) {
  const next = computeNight();
  if (next === nightActiveNow && !force) return;
  nightActiveNow = next;
  applySettings();
}

function termOptions() {
  const winBuild = info && info.winBuild ? info.winBuild : undefined;
  const eff = effectiveSettings();
  const opts = {
    fontFamily: fontStack(settings.fontFamily),
    fontSize: eff.fontSize,
    lineHeight: eff.lineHeight,
    letterSpacing: settings.letterSpacing,
    fontWeight: String(settings.fontWeight || 400),
    fontWeightBold: '700',
    cursorStyle: settings.cursorStyle,
    cursorBlink: !!settings.cursorBlink,
    scrollback: settings.scrollback,
    theme: THEMES[eff.theme] || THEMES.oscuro,
    minimumContrastRatio: settings.highContrast ? 4.5 : 1,
    drawBoldTextInBrightColors: true,
    allowProposedApi: true,
    convertEol: false,
    scrollOnUserInput: true,
    smoothScrollDuration: 0,
    rightClickSelectsWord: false,
  };
  if (winBuild) opts.windowsPty = { backend: 'conpty', buildNumber: winBuild };
  return opts;
}

/**
 * Crea el boton de una pestana. Se hace UNA vez por pestana: mientras una CLI
 * trabaja cambia de titulo sin parar, y si la barra se reconstruyera en cada
 * cambio el elemento desapareceria entre el mousedown y el mouseup, con lo que
 * el clic para cambiar de pestana se perdia y parecia que la pestana no
 * respondia hasta que la CLI terminaba.
 */
function createTabElement(tab) {
  const el = document.createElement('div');
  el.setAttribute('role', 'tab');

  const dot = document.createElement('span');
  dot.className = 'tab-dot';
  dot.textContent = '●';
  dot.title = 'Esta pestaña espera que confirmes algo';
  dot.hidden = true;
  el.appendChild(dot);

  const title = document.createElement('span');
  title.className = 'tab-title';
  el.appendChild(title);

  const close = document.createElement('button');
  close.className = 'tab-close';
  close.appendChild(icon('close'));
  close.setAttribute('aria-label', 'Cerrar pestaña');
  close.title = 'Cerrar pestaña';
  close.addEventListener('click', (e) => {
    e.stopPropagation();
    closeTab(tab);
  });
  el.appendChild(close);

  el.addEventListener('click', () => activateTab(tab));
  el.addEventListener('auxclick', (e) => {
    if (e.button === 1) closeTab(tab);
  });

  tab.el = el;
  tab.dotEl = dot;
  tab.titleEl = title;
  return el;
}

/** Refresca la barra sin recrearla: solo cambia lo que de verdad cambio. */
function renderTabs() {
  for (const tab of tabs) {
    if (!tab.el) createTabElement(tab);
    const className = 'tab' + (tab === activeTab ? ' active' : '') + (tab.dead ? ' dead' : '') +
      (tab.waiting ? ' waiting' : '');
    if (tab.el.className !== className) tab.el.className = className;
    if (tab.dotEl.hidden === tab.waiting) tab.dotEl.hidden = !tab.waiting;

    const label = tab.panes.length > 1 ? `${tab.title} (${tab.panes.length})` : tab.title;
    if (tab.titleEl.textContent !== label) tab.titleEl.textContent = label;

    // Encogida, la pestana corta el titulo: al pasar el raton se ve entero,
    // con la carpeta en la que trabaja.
    const tip = [label, tab.cwd].filter(Boolean).join('\n');
    if (tab.el.title !== tip) tab.el.title = tip;
  }

  for (const el of [...els.tabs.children]) {
    if (!tabs.some((tab) => tab.el === el)) el.remove();
  }
  tabs.forEach((tab, i) => {
    if (els.tabs.children[i] !== tab.el) els.tabs.insertBefore(tab.el, els.tabs.children[i] || null);
  });

  updateTabsOverflow();
  updateStatus();
}

// --- desbordamiento de la barra ---------------------------------------------
//
// La barra no crece: si hay mas pestanas de las que caben, se desplaza. Las
// flechas solo aparecen cuando hace falta, y la pestana activa siempre se
// trae a la vista.

function updateTabsOverflow() {
  const strip = els.tabs;
  const overflow = strip.scrollWidth > strip.clientWidth + 1;
  if (els.tabsPrev.hidden === overflow) {
    els.tabsPrev.hidden = !overflow;
    els.tabsNext.hidden = !overflow;
  }
  els.tabsStrip.classList.toggle('overflow', overflow);
  if (!overflow) return;
  els.tabsPrev.disabled = strip.scrollLeft <= 0;
  els.tabsNext.disabled = strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 1;
}

function scrollTabs(direction) {
  const strip = els.tabs;
  strip.scrollBy({ left: direction * Math.max(80, strip.clientWidth * 0.6), behavior: 'instant' });
}

/** Desplaza la barra lo justo para que la pestana quede entera a la vista. */
function revealTab(tab) {
  if (!tab || !tab.el) return;
  const strip = els.tabs;
  const left = tab.el.offsetLeft;
  const right = left + tab.el.offsetWidth;
  if (left < strip.scrollLeft) strip.scrollTo({ left, behavior: 'instant' });
  else if (right > strip.scrollLeft + strip.clientWidth) {
    strip.scrollTo({ left: right - strip.clientWidth, behavior: 'instant' });
  }
  updateTabsOverflow();
}

// --- menu de pestanas abiertas (clic derecho en "+") ------------------------

function closeTabMenu() {
  if (els.tabMenu.hidden) return;
  els.tabMenu.hidden = true;
  els.tabMenu.textContent = '';
  const pane = activePane();
  if (pane) pane.term.focus();
}

function openTabMenu(anchor) {
  const menu = els.tabMenu;
  menu.textContent = '';

  const head = document.createElement('div');
  head.className = 'tab-menu-head';
  head.textContent = `Pestañas abiertas (${tabs.length})`;
  menu.appendChild(head);

  tabs.forEach((tab, i) => {
    const item = document.createElement('button');
    item.type = 'button';
    item.setAttribute('role', 'menuitem');
    item.className = 'tab-menu-item' + (tab === activeTab ? ' active' : '') +
      (tab.waiting ? ' waiting' : '') + (tab.dead ? ' dead' : '');

    const index = document.createElement('span');
    index.className = 'tab-menu-index';
    index.textContent = String(i + 1);

    const title = document.createElement('span');
    title.className = 'tab-menu-title';
    title.textContent = tab.panes.length > 1 ? `${tab.title} (${tab.panes.length} paneles)` : tab.title;

    const where = document.createElement('span');
    where.className = 'tab-menu-path';
    where.textContent = tab.cwd || '';

    item.append(index, title, where);
    item.title = i < 9 ? `Ctrl+${i + 1}` : '';
    item.addEventListener('click', () => {
      closeTabMenu();
      activateTab(tab);
    });
    menu.appendChild(item);
  });

  menu.hidden = false;

  // Bajo el boton, sin salirse de la ventana.
  const rect = anchor.getBoundingClientRect();
  const width = menu.offsetWidth;
  menu.style.top = `${Math.round(rect.bottom + 4)}px`;
  menu.style.left = `${Math.round(Math.max(4, Math.min(rect.left, window.innerWidth - width - 4)))}px`;

  const current = menu.querySelector('.tab-menu-item.active') || menu.querySelector('.tab-menu-item');
  if (current) current.focus();
}

document.addEventListener('mousedown', (e) => {
  if (!els.tabMenu.hidden && !els.tabMenu.contains(e.target)) closeTabMenu();
});
window.addEventListener('blur', closeTabMenu);
window.addEventListener('resize', closeTabMenu);

/** Guarda ya la disposicion: la ventana que sustituye a esta la reabrira. */
async function saveSessionNow() {
  clearTimeout(sessionSaveTimer);
  if (info && info.selftest) return;
  settings = await api.setSettings({ session: layoutSnapshot() });
}

async function switchPrivileges(toAdmin) {
  await saveSessionNow();
  const res = toAdmin ? await api.relaunchElevated() : await api.relaunchNormal();
  if (!res.ok) toast(res.error, 'error');
  else flashStatus(toAdmin ? 'Abriendo como administrador…' : 'Abriendo como usuario normal…', 4000);
}

/** Ruta corta para la barra de estado: ~ en vez de la carpeta de usuario y el medio recortado. */
function shortPath(p) {
  if (!p) return '';
  let out = p;
  if (info && info.home && out.toLowerCase().startsWith(info.home.toLowerCase())) {
    out = '~' + out.slice(info.home.length);
  }
  const parts = out.split('\\').filter(Boolean);
  if (out.length > 48 && parts.length > 3) out = `${parts[0]}\\…\\${parts.slice(-2).join('\\')}`;
  return out;
}

function updateStatus() {
  if (!info) return;
  els.statusPriv.className = 'badge ' + (info.elevated ? 'admin' : 'user');
  els.statusPriv.textContent = info.elevated ? 'Administrador' : 'Usuario normal';
  const btn = document.createElement('button');
  btn.textContent = info.elevated ? 'Reiniciar como usuario normal' : 'Reiniciar como admin';
  btn.title = info.elevated
    ? 'Como usuario normal funcionan arrastrar archivos y Codex. Se reabren las mismas pestañas.'
    : 'Pide permisos de administrador (UAC) solo para esta vez. Se reabren las mismas pestañas.';
  btn.addEventListener('click', () => switchPrivileges(!info.elevated));
  els.statusPriv.appendChild(btn);

  const pane = activePane();
  const cwd = pane && pane.cwdFromShell ? pane.cwd : '';
  els.statusCwd.hidden = !cwd;
  els.statusCwd.textContent = shortPath(cwd);
  els.statusCwd.title = cwd ? `${cwd}\nClic para copiar la ruta` : '';
  els.statusCwd.dataset.path = cwd;

  els.statusNight.hidden = !nightActiveNow;
  const shellKey = pane ? pane.shellKey : settings.shell;
  const shellLabel = (info.shells.find((s) => s.key === shellKey) || {}).label || '';
  const size = pane ? `  ·  ${pane.term.cols}x${pane.term.rows}` : '';
  const panes = activeTab && activeTab.panes.length > 1
    ? `  ·  panel ${activeTab.panes.indexOf(pane) + 1}/${activeTab.panes.length}`
    : '';
  els.statusShell.textContent = shellLabel + size + panes;
  const eff = effectiveSettings();
  const pendingZoom = zoomTarget === null ? 0 : zoomTarget - settings.fontSize;
  els.fontLabel.textContent = String(Math.min(40, eff.fontSize + pendingZoom));
  els.fontLabel.title = eff.fontSize !== settings.fontSize
    ? `Tamaño ${settings.fontSize} + ${eff.fontSize - settings.fontSize} del modo noche`
    : `Tamaño ${settings.fontSize}`;
  els.statusVersions.textContent = `AdminTerm ${info.version}  ·  Electron ${info.electron}`;
}

function fitPane(pane) {
  if (!pane || pane.el.offsetParent === null) return;
  try {
    pane.fit.fit();
    // Solo se avisa a la pseudoconsola si el tamano cambio de verdad: cada
    // aviso obliga a Claude Code o Codex a redibujar toda la pantalla, y el
    // ResizeObserver dispara muchas veces con el mismo tamano.
    const size = `${pane.term.cols}x${pane.term.rows}`;
    if (size !== pane.ptySize) {
      pane.ptySize = size;
      api.ptyResize(pane.id, pane.term.cols, pane.term.rows);
    }
  } catch {
    /* el panel aun no tiene tamano */
  }
}

function fitTab(tab) {
  if (!tab) return;
  for (const pane of tab.panes) fitPane(pane);
  updateStatus();
}

// --- disposicion de paneles -------------------------------------------------

/** Reconstruye la fila/columna de paneles intercalando los divisores. */
function layoutTab(tab) {
  tab.view.textContent = '';
  tab.view.className = `tab-view dir-${tab.direction}` +
    (tab === activeTab ? ' active' : '') +
    (tab.panes.length > 1 ? ' split' : '');

  tab.panes.forEach((pane, i) => {
    if (i > 0) tab.view.appendChild(createDivider(tab, i - 1));
    pane.el.style.flexGrow = String(pane.flex);
    tab.view.appendChild(pane.el);
  });
  updatePaneFocusRing(tab);
}

function createDivider(tab, index) {
  const divider = document.createElement('div');
  divider.className = 'pane-divider';
  divider.addEventListener('mousedown', (e) => startDividerDrag(tab, index, divider, e));
  return divider;
}

function startDividerDrag(tab, index, divider, event) {
  event.preventDefault();
  const horizontal = tab.direction === 'row';
  const a = tab.panes[index];
  const b = tab.panes[index + 1];
  if (!a || !b) return;

  const rect = tab.view.getBoundingClientRect();
  const size = horizontal ? rect.width : rect.height;
  const total = tab.panes.reduce((sum, p) => sum + p.flex, 0);
  const start = horizontal ? event.clientX : event.clientY;
  const aStart = a.flex;
  const bStart = b.flex;
  const min = total * 0.12;

  divider.classList.add('dragging');
  document.body.classList.add('resizing-panes');

  const onMove = (e) => {
    const deltaPx = (horizontal ? e.clientX : e.clientY) - start;
    const delta = (deltaPx / size) * total;
    let na = aStart + delta;
    let nb = bStart - delta;
    if (na < min) { nb -= min - na; na = min; }
    if (nb < min) { na -= min - nb; nb = min; }
    a.flex = na;
    b.flex = nb;
    a.el.style.flexGrow = String(na);
    b.el.style.flexGrow = String(nb);
  };

  const onUp = () => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    divider.classList.remove('dragging');
    document.body.classList.remove('resizing-panes');
    scheduleSessionSave();
  };

  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
}

function updatePaneFocusRing(tab) {
  for (const pane of tab.panes) {
    pane.el.classList.toggle('focused', pane === tab.activePane);
  }
}

// --- creacion y destruccion -------------------------------------------------

function createTab() {
  const view = document.createElement('div');
  view.className = 'tab-view dir-row';
  els.terminals.appendChild(view);

  return {
    view,
    panes: [],
    direction: 'row',
    activePane: null,
    // Atajos para hablar de la pestana como si fuese su panel activo.
    get term() { return this.activePane ? this.activePane.term : null; },
    get id() { return this.activePane ? this.activePane.id : null; },
    get title() { return this.activePane ? this.activePane.title : ''; },
    get cwd() { return this.activePane ? this.activePane.cwd : ''; },
    get dead() { return this.panes.length > 0 && this.panes.every((p) => p.dead); },
    get waiting() { return this.panes.some((p) => p.waiting); },
  };
}

async function createPane(tab, shellKey, cwd) {
  const el = document.createElement('div');
  el.className = 'term-pane';
  // Debe estar en el DOM y visible antes de medir, o fit() da 80x24.
  tab.view.appendChild(el);

  const term = new Terminal(termOptions());
  const fit = new FitAddon.FitAddon();
  const search = new SearchAddon.SearchAddon();
  term.loadAddon(fit);
  term.loadAddon(search);
  term.loadAddon(new WebLinksAddon.WebLinksAddon((_e, uri) => api.openExternal(uri)));

  try {
    const uni = new Unicode11Addon.Unicode11Addon();
    term.loadAddon(uni);
    term.unicode.activeVersion = '11';
  } catch (err) {
    console.warn('unicode11 no disponible:', err);
  }

  term.open(el);

  try {
    const webgl = new WebglAddon.WebglAddon();
    webgl.onContextLoss(() => webgl.dispose());
    term.loadAddon(webgl);
  } catch (err) {
    console.warn('WebGL no disponible, se usa el renderer DOM:', err);
  }

  try { fit.fit(); } catch { /* aun sin layout */ }

  const res = await api.ptyCreate({
    shellKey: shellKey || settings.shell,
    cols: term.cols,
    rows: term.rows,
    cwd: cwd || undefined,
  });

  if (!res || !res.ok) {
    el.remove();
    term.dispose();
    lastPaneError = res && res.error ? res.error : 'respuesta vacía de pty:create';
    toast(`No se pudo abrir la terminal: ${lastPaneError}`, 'error');
    return null;
  }

  const pane = {
    id: res.id, term, fit, search, el, tab,
    shellKey: res.shellKey, title: res.label, dead: false, flex: 1,
    // Carpeta en la que arranco y en la que esta ahora (la anuncia la shell).
    startCwd: normalizeCwd(res.cwd), cwd: normalizeCwd(res.cwd), cwdFromShell: false,
    // Ultimo tamano enviado a la pseudoconsola (ver fitPane).
    ptySize: `${term.cols}x${term.rows}`,
    // Un panel "intacto" (sin teclear ni moverse) se puede sustituir sin perder nada.
    touched: false,
  };
  tab.panes.push(pane);

  // La shell anuncia su carpeta en cada prompt con OSC 9;9 (ver main.js).
  // Se engancha a esa secuencia y solo a ella: nada de mirar cada chunk.
  term.parser.registerOscHandler(9, (data) => {
    if (!data.startsWith('9;')) return false;
    setPaneCwd(pane, data.slice(2));
    return true;
  });

  term.onData((data) => {
    api.ptyInput(pane.id, data);
    pane.touched = true;
    setPaneWaiting(pane, false); // si estas contestando, el aviso sobra
  });
  term.onTitleChange((t) => {
    const next = prettyTitle(t, res.label);
    if (next !== pane.title) {
      pane.title = next;
      renderTabs();
    }
  });
  term.attachCustomKeyEventHandler((e) => !(e.type === 'keydown' && isAppShortcut(e)));

  el.addEventListener('focusin', () => focusPane(pane));
  el.addEventListener('mousedown', () => focusPane(pane));

  // El boton derecho es de AdminTerm (copiar y pegar). Si la CLI de dentro
  // pidio eventos de raton, xterm se lo mandaria ademas al PTY, y hay CLI que
  // tratan ese clic como 'pegar': el texto entraria dos veces. Se corta en
  // captura, antes de que xterm lo vea; el evento contextmenu sigue llegando.
  const holdRightButton = (e) => {
    if (e.button !== 2) return;
    e.stopPropagation();
    focusPane(pane);
  };
  el.addEventListener('mousedown', holdRightButton, true);
  el.addEventListener('mouseup', holdRightButton, true);

  el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    focusPane(pane);
    const selection = term.getSelection();
    if (selection) {
      api.writeClipboard(selection);
      term.clearSelection();
      flashStatus('Copiado');
    } else {
      pasteIntoPane(pane);
    }
  });

  pane.observer = new ResizeObserver(() => {
    clearTimeout(pane.resizeTimer);
    pane.resizeTimer = setTimeout(() => {
      fitPane(pane);
      if (pane === activePane()) updateStatus();
    }, 40);
  });
  pane.observer.observe(el);

  return pane;
}

async function newTab(shellKey, cwd) {
  const tab = createTab();
  tabs.push(tab);
  const pane = await createPane(tab, shellKey, cwd);
  if (!pane) {
    tab.view.remove();
    tabs.splice(tabs.indexOf(tab), 1);
    renderTabs();
    return null;
  }
  tab.activePane = pane;
  activateTab(tab);
  scheduleSessionSave();
  return tab;
}

/** Divide el panel activo. `direction`: 'row' = derecha, 'column' = abajo. */
async function splitActive(direction) {
  if (!activeTab) return null;

  if (activeTab.panes.length > 1 && activeTab.direction !== direction) {
    toast(
      `Esta pestaña ya está dividida en ${activeTab.direction === 'row' ? 'columnas' : 'filas'}. ` +
        'Los paneles anidados no están soportados: usa una pestaña nueva.',
      'error'
    );
    return null;
  }
  if (activeTab.panes.length >= 4) {
    toast('Máximo 4 paneles por pestaña.', 'error');
    return null;
  }

  activeTab.direction = direction;
  // El panel nuevo arranca en la carpeta del que se divide: es lo que se espera.
  const pane = await createPane(activeTab, settings.shell, activeTab.cwd);
  if (!pane) return null;

  activeTab.activePane = pane;
  layoutTab(activeTab);
  requestAnimationFrame(() => {
    fitTab(activeTab);
    pane.term.focus();
  });
  renderTabs();
  scheduleSessionSave();
  return pane;
}

function focusPane(pane) {
  if (!pane || pane.tab.activePane === pane) return;
  pane.tab.activePane = pane;
  updatePaneFocusRing(pane.tab);
  updateStatus();
}

/** Mueve el foco al panel contiguo en la direccion dada. */
function movePaneFocus(key) {
  if (!activeTab || activeTab.panes.length < 2) return;
  const forward =
    (activeTab.direction === 'row' && key === 'arrowright') ||
    (activeTab.direction === 'column' && key === 'arrowdown');
  const backward =
    (activeTab.direction === 'row' && key === 'arrowleft') ||
    (activeTab.direction === 'column' && key === 'arrowup');
  if (!forward && !backward) return;

  const i = activeTab.panes.indexOf(activeTab.activePane);
  const next = activeTab.panes[i + (forward ? 1 : -1)];
  if (!next) return;
  focusPane(next);
  next.term.focus();
}

function activateTab(tab) {
  activeTab = tab;
  clearTabWaiting(tab); // abrirla ya es haberla visto
  for (const t of tabs) {
    t.view.classList.toggle('active', t === tab);
  }
  layoutTab(tab);
  renderTabs();
  revealTab(tab);
  requestAnimationFrame(() => {
    fitTab(tab);
    if (tab.activePane) tab.activePane.term.focus();
  });
}

/** Cierra el panel activo; si es el ultimo, cierra la pestana. */
function closeActivePane() {
  const pane = activePane();
  if (!pane) return;
  if (activeTab.panes.length === 1) return closeTab(activeTab);
  if (!confirmClose(pane, () => destroyPane(pane))) return;
  destroyPane(pane);
}

function confirmClose(target, run) {
  if (!settings.confirmClose || target.dead) return true;
  if (target.pendingClose) return true;
  target.pendingClose = true;
  setTimeout(() => (target.pendingClose = false), 3000);
  toast(`Repite la acción para cerrar "${target.title}" (la sesión sigue viva).`, '', {
    label: 'Cerrar ahora',
    run,
  });
  return false;
}

function destroyPane(pane) {
  const tab = pane.tab;
  api.ptyKill(pane.id);
  if (pane.observer) pane.observer.disconnect();
  pane.term.dispose();
  pane.el.remove();

  const i = tab.panes.indexOf(pane);
  tab.panes.splice(i, 1);
  if (tab.activePane === pane) tab.activePane = tab.panes[Math.min(i, tab.panes.length - 1)] || null;
  for (const p of tab.panes) p.flex = 1;

  layoutTab(tab);
  renderTabs();
  requestAnimationFrame(() => {
    fitTab(tab);
    if (tab.activePane) tab.activePane.term.focus();
  });
  scheduleSessionSave();
}

function closeTab(tab) {
  if (!confirmClose(tab, () => destroyTab(tab))) return;
  destroyTab(tab);
}

function destroyTab(tab) {
  for (const pane of [...tab.panes]) {
    api.ptyKill(pane.id);
    if (pane.observer) pane.observer.disconnect();
    pane.term.dispose();
  }
  tab.panes.length = 0;
  tab.view.remove();

  const i = tabs.indexOf(tab);
  if (i >= 0) tabs.splice(i, 1);

  if (activeTab === tab) {
    activeTab = null;
    if (tabs.length) activateTab(tabs[Math.min(i, tabs.length - 1)]);
    else newTab();
  } else {
    renderTabs();
  }
  scheduleSessionSave();
}

// Arrancar Whisper local puede tardar unos segundos: sin esto pareceria colgado.
api.onSttStatus((message) => {
  els.statusMsg.textContent = message;
});

// ---------------------------------------------------------------------------
// Aviso de "esta pestana espera que confirmes algo"
// ---------------------------------------------------------------------------

/**
 * Las CLI de agentes (Claude Code, Codex...) se paran a pedir permiso de unas
 * pocas formas muy reconocibles. Se buscan sobre el texto ya pintado en
 * pantalla, no sobre el flujo del PTY: asi da igual como llegue troceado y
 * cuantas veces la TUI redibuje su cuadro.
 */
const WAITING_PATTERNS = [
  /^\s*[>❯›*]?\s*1[.)]\s*(?:yes|s[ií])\b/im,
  /\b(?:do you want|would you like|do you approve|shall i)\b[^\n]{0,90}\?/i,
  /\b(?:quieres|deseas|confirmas|continuamos)\b[^\n]{0,90}\?/i,
  /\[\s*(?:y\/n|yes\/no|s\/n)\s*\]/i,
  /\(\s*(?:y\/n|yes\/no|s\/n)\s*\)/i,
  /\b(?:allow|approve|permitir|aprobar|autorizar)\b[^\n]{0,70}\?/i,
  /\b(?:press|pulsa)\s+(?:enter|intro)\b[^\n]{0,50}\b(?:continue|continuar|confirm|confirmar)\b/i,
  /\bwaiting for (?:your )?(?:confirmation|approval|response|input)\b/i,
  /\besperando (?:tu )?(?:confirmaci[oó]n|respuesta|aprobaci[oó]n)\b/i,
];

function waitingFromText(text) {
  return WAITING_PATTERNS.some((re) => re.test(text));
}

/** Las ultimas filas con texto del panel, ya sin secuencias de escape. */
function paneTailText(pane, rows = 16) {
  const buffer = pane.term.buffer.active;
  const textAt = (y) => {
    const line = buffer.getLine(y);
    return line ? line.translateToString(true) : '';
  };

  // Media pantalla en blanco es lo normal cuando la sesion acaba de empezar:
  // se busca la ultima fila escrita, no la ultima fila de la ventana.
  let end = buffer.baseY + pane.term.rows - 1;
  while (end > buffer.baseY && !textAt(end).trim()) end--;

  const lines = [];
  for (let y = Math.max(0, end - rows + 1); y <= end; y++) lines.push(textAt(y));
  return lines.join('\n');
}

function setPaneWaiting(pane, waiting) {
  if (!!pane.waiting === waiting) return;
  pane.waiting = waiting;
  renderTabs();
}

function checkWaiting(pane) {
  if (!settings || !settings.notifyWaiting || pane.dead) return setPaneWaiting(pane, false);
  // Si lo tienes delante no hay nada que avisar.
  const visible = pane.tab === activeTab && pane === pane.tab.activePane && document.hasFocus();
  setPaneWaiting(pane, !visible && waitingFromText(paneTailText(pane)));
}

/** Una TUI redibuja su cuadro en varias escrituras: se mira cuando se calma. */
function scheduleWaitingCheck(pane) {
  clearTimeout(pane.waitingTimer);
  pane.waitingTimer = setTimeout(() => checkWaiting(pane), 220);
}

function clearTabWaiting(tab) {
  let changed = false;
  for (const pane of tab.panes) {
    if (pane.waiting) {
      pane.waiting = false;
      changed = true;
    }
  }
  return changed;
}

// Volver a la ventana cuenta como haber visto la pestana que estabas mirando;
// salir de ella obliga a revisar todos los paneles, que ya nadie vigila.
window.addEventListener('focus', () => {
  if (activeTab && clearTabWaiting(activeTab)) renderTabs();
});
window.addEventListener('blur', () => {
  for (const pane of allPanes()) checkWaiting(pane);
});

api.onPtyData(({ id, data }) => {
  const pane = paneById(id);
  if (pane) pane.term.write(data, () => scheduleWaitingCheck(pane));
});

api.onPtyExit(({ id, exitCode }) => {
  const pane = paneById(id);
  if (!pane) return;
  pane.dead = true;
  pane.term.write(
    `\r\n\x1b[38;5;244m[proceso finalizado - código ${exitCode}. Ctrl+Shift+W para cerrar el panel]\x1b[0m\r\n`
  );
  renderTabs();
});

// ---------------------------------------------------------------------------
// Sesion (que pestanas y paneles reabrir)
// ---------------------------------------------------------------------------

function layoutSnapshot() {
  return {
    activeIndex: Math.max(0, tabs.indexOf(activeTab)),
    tabs: tabs.map((tab) => ({
      direction: tab.direction,
      panes: tab.panes.map((p) => ({
        shellKey: p.shellKey,
        flex: Number(p.flex.toFixed(3)),
        cwd: p.cwd || '',
      })),
    })),
  };
}

function scheduleSessionSave() {
  if (info && info.selftest) return;
  clearTimeout(sessionSaveTimer);
  sessionSaveTimer = setTimeout(async () => {
    // No pasa por patchSettings: guardar la disposicion no debe repintar nada.
    settings = await api.setSettings({ session: layoutSnapshot() });
  }, 600);
}

async function restoreSession(saved) {
  let restored = 0;
  for (const spec of saved.tabs) {
    const tab = createTab();
    tab.direction = spec.direction === 'column' ? 'column' : 'row';
    tabs.push(tab);

    for (const paneSpec of spec.panes) {
      const known = info.shells.some((s) => s.key === paneSpec.shellKey);
      const cwd = typeof paneSpec.cwd === 'string' ? paneSpec.cwd : '';
      const pane = await createPane(tab, known ? paneSpec.shellKey : settings.shell, cwd);
      if (!pane) continue;
      pane.flex = Number(paneSpec.flex) > 0 ? Number(paneSpec.flex) : 1;
      // Una pestana reabierta es trabajo del usuario: no se sustituye sola.
      pane.touched = true;
    }

    if (!tab.panes.length) {
      tab.view.remove();
      tabs.splice(tabs.indexOf(tab), 1);
      continue;
    }
    tab.activePane = tab.panes[0];
    restored++;
  }
  if (!restored) return false;
  activateTab(tabs[Math.min(saved.activeIndex || 0, tabs.length - 1)]);
  return true;
}

// ---------------------------------------------------------------------------
// Carpeta de trabajo y proyectos recientes
// ---------------------------------------------------------------------------
//
// Cada shell anuncia su carpeta en el prompt (OSC 9;9, ver main.js). Con eso
// cada panel sabe donde esta, la sesion se reabre en las mismas carpetas y se
// lleva una lista de "proyectos" (carpetas en las que se ha trabajado) para
// volver a ellos con un clic al arrancar.

const MAX_RECENT = 30;

/** Deja la ruta como la escribe Windows: unidad en mayuscula, sin comillas ni barra final. */
function normalizeCwd(raw) {
  let p = String(raw || '').trim().replace(/^"+|"+$/g, '').replace(/\//g, '\\');
  if (/^[a-z]:/.test(p)) p = p[0].toUpperCase() + p.slice(1);
  if (/^[A-Z]:$/.test(p)) p += '\\';
  if (p.length > 3) p = p.replace(/\\+$/, '');
  return p;
}

function samePath(a, b) {
  return normalizeCwd(a).toLowerCase() === normalizeCwd(b).toLowerCase();
}

function isUnder(p, root) {
  if (!root) return false;
  const a = normalizeCwd(p).toLowerCase();
  const r = normalizeCwd(root).toLowerCase();
  return a === r || a.startsWith(r.endsWith('\\') ? r : r + '\\');
}

/**
 * Que carpetas cuentan como proyecto: cualquiera menos las que no dicen nada
 * de en que trabajas (tu carpeta de usuario, la raiz de una unidad, Windows y
 * los datos de aplicaciones).
 */
function isProjectPath(p) {
  if (!p || !/^[A-Z]:\\/.test(p)) return false;
  if (/^[A-Z]:\\$/.test(p)) return false;
  if (!info) return true;
  if (samePath(p, info.home)) return false;
  if (isUnder(p, info.windir)) return false;
  if (isUnder(p, info.home + '\\AppData')) return false;
  return true;
}

function projectName(p) {
  return normalizeCwd(p).split('\\').filter(Boolean).pop() || p;
}

/** La shell del panel acaba de anunciar en que carpeta esta. */
function setPaneCwd(pane, raw) {
  const cwd = normalizeCwd(raw);
  if (!cwd) return;
  pane.cwdFromShell = true;
  if (cwd !== pane.cwd) {
    pane.cwd = cwd;
    if (!samePath(cwd, pane.startCwd)) pane.touched = true;
    renderTabs();
    scheduleSessionSave();
  }
  if (pane === activePane()) updateStatus();
  noteProject(cwd);
}

/** Apunta una visita a la carpeta y la sube al principio de la lista. */
function noteProject(cwd) {
  if (!isProjectPath(cwd)) return;
  const i = recentProjects.findIndex((r) => samePath(r.path, cwd));
  const entry = i >= 0 ? recentProjects.splice(i, 1)[0] : { path: cwd, count: 0 };
  entry.path = cwd;
  entry.lastUsed = new Date().toISOString();
  entry.count = (entry.count || 0) + 1;
  recentProjects.unshift(entry);
  if (recentProjects.length > MAX_RECENT) recentProjects.length = MAX_RECENT;
  scheduleRecentSave();
}

function removeRecent(p) {
  const i = recentProjects.findIndex((r) => samePath(r.path, p));
  if (i < 0) return;
  recentProjects.splice(i, 1);
  scheduleRecentSave();
  if (!els.recentModal.hidden) fillRecentList();
  if (!els.sidePanel.hidden) fillRecentList(els.sideRecent, SIDE_RECENT);
}

function scheduleRecentSave() {
  if (info && info.selftest) return;
  clearTimeout(recentSaveTimer);
  recentSaveTimer = setTimeout(async () => {
    // Como la sesion: se guarda sin pasar por patchSettings, que repintaria.
    settings = await api.setSettings({ recentProjects: recentProjects.slice() });
  }, 1500);
}

/** "hace 5 min", "ayer", "hace 3 dias"... para la lista de recientes. */
function relativeTime(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return 'ahora mismo';
  if (s < 3600) return `hace ${Math.round(s / 60)} min`;
  if (s < 86400) return `hace ${Math.round(s / 3600)} h`;
  const days = Math.round(s / 86400);
  if (days <= 1) return 'ayer';
  if (days < 30) return `hace ${days} días`;
  const months = Math.round(days / 30);
  return months <= 1 ? 'hace 1 mes' : `hace ${months} meses`;
}

/** Rellena la ventana de recientes o, con `limit`, la lista corta del panel lateral. */
function fillRecentList(host = els.recentList, limit = Infinity) {
  host.textContent = '';

  if (!recentProjects.length) {
    const empty = document.createElement('div');
    empty.className = 'recent-empty';
    empty.textContent = 'Todavía no hay proyectos: en cuanto trabajes en una carpeta aparecerá aquí.';
    host.appendChild(empty);
    return;
  }

  for (const entry of recentProjects.slice(0, limit)) {
    // Un div con role=button y no un <button>: dentro va el boton de quitar,
    // y un boton dentro de otro no es HTML valido.
    const row = document.createElement('div');
    row.className = 'recent-row';
    row.setAttribute('role', 'button');
    row.tabIndex = 0;
    row.title = `Abrir una pestaña en ${entry.path}`;

    const name = document.createElement('span');
    name.className = 'recent-name';
    name.textContent = projectName(entry.path);

    const where = document.createElement('span');
    where.className = 'recent-path';
    where.textContent = entry.path;

    const when = document.createElement('span');
    when.className = 'recent-when';
    when.textContent = relativeTime(entry.lastUsed);

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'recent-remove';
    remove.appendChild(icon('close'));
    remove.title = 'Quitar de la lista';
    remove.setAttribute('aria-label', `Quitar ${entry.path} de la lista`);
    remove.addEventListener('click', (e) => {
      e.stopPropagation();
      removeRecent(entry.path);
    });

    row.append(name, where, when, remove);
    const open = () => openProject(entry.path);
    row.addEventListener('click', open);
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        open();
      }
    });
    host.appendChild(row);
  }
}

/**
 * Abre una pestana nueva en la carpeta. Si lo unico abierto son pestanas
 * intactas (recien creadas, sin teclear nada), se cierran: nadie las echara
 * de menos y asi no queda una pestana de relleno delante del proyecto.
 */
async function openProject(p) {
  closeRecent();
  closeSidePanel();
  const spare = tabs.filter((t) => t.panes.length === 1 && !t.panes[0].touched && !t.panes[0].dead);
  const onlySpare = spare.length === tabs.length;
  const tab = await newTab(settings.shell, p);
  if (!tab) return null;
  if (onlySpare) for (const t of spare) destroyTab(t);
  noteProject(p);
  return tab;
}

function openRecent() {
  closeTabMenu();
  closeSidePanel();
  fillRecentList();
  $('recent-show-on-start').checked = !!settings.showRecentOnStart;
  els.recentModal.hidden = false;
  const first = els.recentList.querySelector('.recent-row');
  (first || $('recent-done')).focus();
}

function closeRecent() {
  if (els.recentModal.hidden) return;
  els.recentModal.hidden = true;
  const pane = activePane();
  if (pane) pane.term.focus();
}

function toggleRecent() {
  if (els.recentModal.hidden) openRecent();
  else closeRecent();
}

// --- panel lateral "Mas opciones" -------------------------------------------

function openSidePanel() {
  closeTabMenu();
  fillRecentList(els.sideRecent, SIDE_RECENT);
  els.sidePanel.hidden = false;
  els.btnMenu.setAttribute('aria-expanded', 'true');
  els.sidePanel.focus();
}

function closeSidePanel() {
  if (els.sidePanel.hidden) return;
  // Solo se devuelve el foco si lo tenia el panel: con un clic fuera, el foco
  // ya va camino de lo que se haya pulsado.
  const hadFocus = els.sidePanel.contains(document.activeElement);
  els.sidePanel.hidden = true;
  els.btnMenu.setAttribute('aria-expanded', 'false');
  const pane = activePane();
  if (hadFocus && pane) pane.term.focus();
}

function toggleSidePanel() {
  if (els.sidePanel.hidden) openSidePanel();
  else closeSidePanel();
}

// En captura: el terminal se queda con el mousedown y no lo deja subir.
document.addEventListener('mousedown', (e) => {
  if (els.sidePanel.hidden || els.sidePanel.contains(e.target) || els.btnMenu.contains(e.target)) return;
  closeSidePanel();
}, true);

async function pickProjectFolder() {
  const dirs = await api.pickFolder();
  if (dirs && dirs.length) openProject(normalizeCwd(dirs[0]));
}

// ---------------------------------------------------------------------------
// Portapapeles y archivos
// ---------------------------------------------------------------------------

const ESC = String.fromCharCode(27);

/**
 * Lo que hay que mandarle al PTY para pegar `text`.
 *
 * El PTY espera CR como fin de linea: un LF suelto no ejecuta el comando. Y si
 * la aplicacion de dentro pidio "bracketed paste" (Claude Code, Codex, vim...),
 * el texto va marcado como pegado; sin esas marcas, un texto de varias lineas
 * se ejecutaria linea a linea segun entra.
 */
function pasteData(pane, text) {
  const data = String(text).replace(/\r\n/g, '\r').replace(/\n/g, '\r');
  const bracketed = pane.term.modes && pane.term.modes.bracketedPasteMode;
  return bracketed ? `${ESC}[200~${data}${ESC}[201~` : data;
}

/** Un pegado solo puede entrar por aqui. */
function writePaste(pane, text) {
  if (!pane || !text) return;
  api.ptyInput(pane.id, pasteData(pane, text));
}

/**
 * Cuando pegamos nosotros, Chromium todavia puede emitir su propio evento
 * `paste` por la misma pulsacion. Esa ventana marca ese evento como ya
 * atendido para que no se pegue por partida doble.
 */
let pasteHandledUntil = 0;

async function pasteIntoPane(pane) {
  pasteHandledUntil = performance.now() + 200;
  writePaste(pane, await api.readClipboard());
}

/**
 * Evento `paste` del navegador (menu contextual del sistema, o cualquier via
 * que no pase por nuestros atajos). Se atiende en captura y se detiene ahi:
 * si llegara a xterm, xterm lo escribiria por su cuenta y el texto entraria
 * dos veces.
 */
document.addEventListener(
  'paste',
  (e) => {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (performance.now() < pasteHandledUntil) return;
    writePaste(activePane(), e.clipboardData ? e.clipboardData.getData('text') : '');
  },
  true
);

/**
 * Borra el texto seleccionado con el raton; si es cortar, antes lo copia.
 *
 * Solo se puede borrar en la linea que se esta escribiendo: lo demas es salida
 * ya impresa, no un documento editable. Se hace escribiendo en el PTY lo mismo
 * que escribirias tu (mover el cursor al final de la seleccion y pulsar
 * retroceso), asi que funciona con cualquier shell sin saber nada de ella.
 */
function cutSelection(pane, cut) {
  if (!pane) return false;
  const term = pane.term;
  const text = term.getSelection();
  if (!text) return false;
  if (cut) api.writeClipboard(text);

  const pos = term.getSelectionPosition();
  const buffer = term.buffer.active;
  const row = buffer.baseY + buffer.cursorY;
  const editable = buffer.type === 'normal' && pos && pos.start.y === row && pos.end.y === row;

  if (!editable) {
    term.clearSelection();
    flashStatus(cut ? 'Copiado: borrar solo funciona en la línea que escribes'
      : 'Borrar solo funciona en la línea que escribes', 2600);
    return false;
  }

  const appKeys = term.modes && term.modes.applicationCursorKeysMode;
  const left = ESC + (appKeys ? 'OD' : '[D');
  const right = ESC + (appKeys ? 'OC' : '[C');
  const backspace = String.fromCharCode(127);
  const move = buffer.cursorX - pos.end.x;

  api.ptyInput(
    pane.id,
    (move > 0 ? left.repeat(move) : right.repeat(-move)) + backspace.repeat(pos.end.x - pos.start.x)
  );
  term.clearSelection();
  flashStatus(cut ? 'Cortado' : 'Borrado');
  return true;
}

function insertPaths(paths) {
  const pane = activePane();
  if (!pane || !paths.length) return;
  api.ptyInput(pane.id, paths.map(quotePath).join(' ') + ' ');
  pane.term.focus();
  toast(`${paths.length} ruta(s) insertada(s).`, 'ok');
}

async function pickFiles() {
  insertPaths(await api.pickFiles());
}

let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragDepth++;
  els.dropOverlay.hidden = false;
});
window.addEventListener('dragover', (e) => {
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
});
window.addEventListener('dragleave', (e) => {
  e.preventDefault();
  if (--dragDepth <= 0) {
    dragDepth = 0;
    els.dropOverlay.hidden = true;
  }
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  els.dropOverlay.hidden = true;
  const paths = [...(e.dataTransfer.files || [])].map((f) => api.pathForFile(f)).filter(Boolean);
  if (paths.length) insertPaths(paths);
  else toast('No se pudo leer la ruta de lo soltado. Usa el botón Archivos.', 'error');
});

// ---------------------------------------------------------------------------
// Microfono
// ---------------------------------------------------------------------------

const mic = { stream: null, recorder: null, chunks: [], startedAt: 0, timer: null, cancelled: false };

function micUi(active) {
  els.micOverlay.hidden = !active;
  els.btnMic.classList.toggle('recording', active);
  els.statusMic.hidden = !active;
  els.statusMic.textContent = active ? '● Grabando' : '';
}

function pickMimeType() {
  for (const t of ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']) {
    if (window.MediaRecorder && MediaRecorder.isTypeSupported(t)) return t;
  }
  return '';
}

/**
 * Un endpoint en esta maquina no necesita credencial. Se parsea la URL en vez
 * de comparar cadenas: "https://127.0.0.1.ejemplo.com/" empieza por 127.0.0.1
 * y NO es local. Misma regla que `endpointIsLocal()` en main.js.
 */
function sttNeedsKey() {
  try {
    const { hostname } = new URL(settings.stt.endpoint || '');
    // Anclado al final a proposito: "127.0.0.1.ejemplo.com" NO es local.
    return !(hostname === 'localhost' || hostname === '::1' || hostname === '[::1]' ||
      /^127(\.\d{1,3}){3}$/.test(hostname));
  } catch {
    return true;
  }
}

async function startMic() {
  if (mic.recorder) return;
  if (!settings.stt.apiKey && sttNeedsKey()) {
    toast('Configura una API key de transcripción en Ajustes para dictar.', 'error', {
      label: 'Abrir ajustes',
      run: openSettings,
    });
    return;
  }
  try {
    const constraints = {
      audio: settings.stt.deviceId
        ? { deviceId: { exact: settings.stt.deviceId }, echoCancellation: true, noiseSuppression: true }
        : { echoCancellation: true, noiseSuppression: true },
    };
    mic.stream = await navigator.mediaDevices.getUserMedia(constraints);
  } catch (err) {
    toast(`No se pudo abrir el micrófono: ${err.message}`, 'error');
    return;
  }

  const mimeType = pickMimeType();
  mic.chunks = [];
  mic.cancelled = false;
  mic.recorder = new MediaRecorder(mic.stream, mimeType ? { mimeType } : undefined);
  mic.recorder.ondataavailable = (e) => {
    if (e.data && e.data.size) mic.chunks.push(e.data);
  };
  mic.recorder.onstop = onMicStop;
  mic.recorder.start();

  mic.startedAt = Date.now();
  els.micTimer.textContent = ' 0:00';
  mic.timer = setInterval(() => {
    const s = Math.floor((Date.now() - mic.startedAt) / 1000);
    els.micTimer.textContent = ` ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }, 500);

  micUi(true);
}

function stopMic(cancel = false) {
  if (!mic.recorder) return;
  mic.cancelled = cancel;
  clearInterval(mic.timer);
  try {
    mic.recorder.stop();
  } catch {
    /* ya parado */
  }
  micUi(false);
}

async function onMicStop() {
  const chunks = mic.chunks;
  const type = mic.recorder ? mic.recorder.mimeType : 'audio/webm';
  const cancelled = mic.cancelled;

  for (const track of mic.stream.getTracks()) track.stop();
  mic.recorder = null;
  mic.stream = null;
  mic.chunks = [];

  if (cancelled || !chunks.length) return;

  const blob = new Blob(chunks, { type });
  if (blob.size < 1200) {
    toast('Grabación demasiado corta.', 'error');
    return;
  }

  els.statusMsg.textContent = 'Transcribiendo…';
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const ext = type.includes('ogg') ? 'ogg' : type.includes('mp4') ? 'm4a' : 'webm';
  const res = await api.transcribe(bytes, type.split(';')[0], `dictado.${ext}`);
  els.statusMsg.textContent = '';

  if (!res.ok) {
    if (res.code === 'NO_KEY' || res.code === 'LOCAL_SERVER') {
      toast(res.error, 'error', { label: 'Abrir ajustes', run: openSettings });
    } else {
      toast(`Transcripción fallida. ${res.error}`, 'error');
    }
    return;
  }
  if (!res.text) {
    toast('No se detectó voz en la grabación.', 'error');
    return;
  }
  const pane = activePane();
  if (!pane) return;
  api.ptyInput(pane.id, res.text + (settings.stt.autoSend ? '\r' : ''));
  pane.term.focus();
}

async function refreshMicDevices() {
  const select = $('set-stt-device');
  if (!select) return;
  let devices = [];
  try {
    devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
  } catch {
    devices = [];
  }
  select.textContent = '';
  const def = document.createElement('option');
  def.value = '';
  def.textContent = 'Predeterminado del sistema';
  select.appendChild(def);
  for (const d of devices) {
    const opt = document.createElement('option');
    opt.value = d.deviceId;
    opt.textContent = d.label || `Micrófono ${select.length}`;
    select.appendChild(opt);
  }
  select.value = settings.stt.deviceId || '';
}

/** WAV mono 16 kHz con un tono muy bajo: audio valido para probar el endpoint. */
function probeAudioWav(seconds = 1, rate = 16000) {
  const samples = seconds * rate;
  const buffer = new ArrayBuffer(44 + samples * 2);
  const view = new DataView(buffer);
  const ascii = (offset, text) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };

  ascii(0, 'RIFF');
  view.setUint32(4, 36 + samples * 2, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, 'data');
  view.setUint32(40, samples * 2, true);

  for (let i = 0; i < samples; i++) {
    view.setInt16(44 + i * 2, Math.round(Math.sin((i / rate) * 440 * 2 * Math.PI) * 600), true);
  }
  return new Uint8Array(buffer);
}

async function testTranscription() {
  const btn = $('btn-stt-test');
  const previous = btn.textContent;
  btn.textContent = 'Probando…';
  btn.disabled = true;
  try {
    const res = await api.transcribe(probeAudioWav(), 'audio/wav', 'prueba.wav');
    if (res.ok) toast('Conexión correcta: el endpoint respondió y aceptó las credenciales.', 'ok');
    else if (res.code === 'NO_KEY') toast(res.error, 'error');
    else toast(`Fallo la prueba. ${res.error}`, 'error');
  } finally {
    btn.textContent = previous;
    btn.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// Busqueda
// ---------------------------------------------------------------------------

function openSearch() {
  els.searchBar.hidden = false;
  els.searchInput.select();
  els.searchInput.focus();
}

function closeSearch() {
  els.searchBar.hidden = true;
  const pane = activePane();
  if (pane) {
    pane.search.clearDecorations();
    pane.term.focus();
  }
}

function runSearch(back = false) {
  const pane = activePane();
  if (!pane || !els.searchInput.value) return;
  const opts = { decorations: { matchOverviewRuler: '#39ff14', activeMatchColorOverviewRuler: '#5ce68f' } };
  if (back) pane.search.findPrevious(els.searchInput.value, opts);
  else pane.search.findNext(els.searchInput.value, opts);
}

// ---------------------------------------------------------------------------
// Atajos
// ---------------------------------------------------------------------------

function isAppShortcut(e) {
  const k = e.key.toLowerCase();

  // Ctrl+X y Supr solo son de AdminTerm si hay algo seleccionado con el raton.
  // Sin seleccion tienen que llegar a la CLI: en nano, Ctrl+X es salir.
  if ((k === 'x' && e.ctrlKey) || (k === 'delete' && !e.ctrlKey)) {
    if (e.altKey || e.shiftKey) return false;
    const pane = activePane();
    return !!(pane && pane.term.hasSelection());
  }

  // Ayuda: F1 a secas, como en el resto de Windows.
  if (k === 'f1' && !e.ctrlKey && !e.altKey && !e.shiftKey) return true;

  // Division de paneles y movimiento del foco: familia Alt.
  if (e.altKey && !e.ctrlKey) {
    if (e.shiftKey && ['+', '-', '=', '_'].includes(k)) return true;
    if (!e.shiftKey && ['arrowleft', 'arrowright', 'arrowup', 'arrowdown'].includes(k)) return true;
    return false;
  }

  if (!e.ctrlKey || e.altKey) return false;
  if (e.shiftKey && ['t', 'w', 'c', 'v', 'f', 'm', 'o', 'h', 'r', 'n', 'tab'].includes(k)) return true;
  // Ctrl+V lo atiende AdminTerm. Si se dejara pasar, xterm mandaria ademas
  // \x16 a la shell y PSReadLine (que tiene Ctrl+V = Pegar) pegaria por su
  // cuenta: el texto entraba dos veces.
  if (!e.shiftKey && k === 'v') return true;
  if (!e.shiftKey && (k === 'tab' || k === ',' || k === '+' || k === '-' || k === '=' || k === '0')) return true;
  if (!e.shiftKey && /^[1-9]$/.test(k)) return true;
  return false;
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (mic.recorder) return stopMic(false);
    if (!els.tabMenu.hidden) return closeTabMenu();
    if (!els.searchBar.hidden) return closeSearch();
    if (!els.recentModal.hidden) return closeRecent();
    if (!els.helpModal.hidden) return closeHelp();
    if (!els.modal.hidden) return closeSettings();
    if (!els.sidePanel.hidden) return closeSidePanel();
    if (!els.toast.hidden) return hideToast();
    return;
  }

  if (!els.searchBar.hidden && document.activeElement === els.searchInput && e.key === 'Enter') {
    e.preventDefault();
    runSearch(e.shiftKey);
    return;
  }

  if (!isAppShortcut(e)) return;
  const k = e.key.toLowerCase();
  e.preventDefault();

  if (k === 'f1') return toggleHelp();
  if (k === 'x') return void cutSelection(activePane(), true);
  if (k === 'delete') return void cutSelection(activePane(), false);

  if (e.altKey) {
    if (e.shiftKey) {
      if (k === '+' || k === '=') splitActive('row');
      if (k === '-' || k === '_') splitActive('column');
    } else {
      movePaneFocus(k);
    }
    return;
  }

  if (e.shiftKey) {
    switch (k) {
      case 't': newTab(); return;
      case 'w': closeActivePane(); return;
      case 'c': {
        const pane = activePane();
        if (pane && pane.term.hasSelection()) {
          api.writeClipboard(pane.term.getSelection());
          flashStatus('Copiado');
        }
        return;
      }
      case 'v': {
        const pane = activePane();
        if (pane) pasteIntoPane(pane);
        return;
      }
      case 'f': openSearch(); return;
      case 'm': mic.recorder ? stopMic(false) : startMic(); return;
      case 'o': pickFiles(); return;
      case 'h': toggleHelp(); return;
      case 'r': toggleRecent(); return;
      case 'n': toggleNight(); return;
      case 'tab': cycleTab(-1); return;
    }
    return;
  }

  if (k === 'v') {
    const pane = activePane();
    if (pane) pasteIntoPane(pane);
    return;
  }
  if (k === 'tab') return cycleTab(1);
  if (k === ',') return openSettings();
  if (k === '+' || k === '=') return setFontSize(settings.fontSize + 1);
  if (k === '-') return setFontSize(settings.fontSize - 1);
  if (k === '0') return setFontSize(READING.fontSize);
  if (/^[1-9]$/.test(k)) {
    const tab = tabs[Number(k) - 1];
    if (tab) activateTab(tab);
  }
});

function cycleTab(delta) {
  if (tabs.length < 2 || !activeTab) return;
  const i = tabs.indexOf(activeTab);
  activateTab(tabs[(i + delta + tabs.length) % tabs.length]);
}

// --- Ctrl + rueda -----------------------------------------------------------
//
// Cambiar la letra guarda los ajustes y reajusta todas las pestanas (y cada
// CLI redibuja su pantalla). Por eso se juntan los pasos de un mismo giro y se
// aplican una sola vez, cuando la rueda para; el numero si cambia al momento.

const ZOOM_SETTLE_MS = 80;
const ZOOM_NOTCH = 40; // un raton manda 100 o mas por paso; un touchpad, muy poco
let zoomTarget = null;
let zoomTimer = null;
let zoomRest = 0;

function zoomBy(steps) {
  const from = zoomTarget === null ? settings.fontSize : zoomTarget;
  zoomTarget = Math.min(40, Math.max(8, from + steps));
  updateStatus();
  flashStatus(`Letra ${els.fontLabel.textContent}`);
  clearTimeout(zoomTimer);
  zoomTimer = setTimeout(() => {
    const size = zoomTarget;
    zoomTarget = null;
    setFontSize(size);
  }, ZOOM_SETTLE_MS);
}

els.terminals.addEventListener(
  'wheel',
  (e) => {
    if (!e.ctrlKey || !e.deltaY) return;
    e.preventDefault();
    if (Math.sign(zoomRest) !== Math.sign(e.deltaY)) zoomRest = 0;
    zoomRest += e.deltaY;
    if (Math.abs(zoomRest) < ZOOM_NOTCH && e.deltaMode === 0) return;
    zoomRest = 0;
    zoomBy(e.deltaY < 0 ? 1 : -1);
  },
  { passive: false }
);

// ---------------------------------------------------------------------------
// Ayuda
// ---------------------------------------------------------------------------

/**
 * Como preguntarle a cada shell que sabe hacer. AdminTerm no inventa comandos
 * propios: la lista de lo ejecutable la da siempre la shell.
 */
const POWERSHELL_HELP = {
  label: 'PowerShell',
  items: [
    ['Get-Command', 'Todos los comandos disponibles. Son miles: conviene filtrar.'],
    ['Get-Command *serv*', 'Busca comandos por nombre (aquí, los que contienen "serv").'],
    ['Get-Command -Verb Get', 'Comandos por verbo: Get, Set, New, Remove...'],
    ['help', 'Introduccion al sistema de ayuda.'],
    ['Get-Help ls -Examples', 'Ejemplos de uso de un comando concreto.'],
    ['Get-Help ls -Online', 'Abre la documentación completa en el navegador.'],
    ['Get-Alias', 'Atajos ya definidos: ls, dir, cat, cd...'],
    ['Get-History', 'Los comandos que has escrito en esta sesión.'],
    ['codex --no-daemon', 'Lanza Codex CLI sin daemon (necesario desde AdminTerm elevado).'],
    ['codex daemon stop', 'Detiene el daemon de Codex (si queda atrapado con permisos elevados).'],
  ],
  tip: 'Escribe las primeras letras y pulsa Tab para completar, o Ctrl+Espacio para ver todas las opciones.',
};

const BASH_HELP = {
  label: 'Bash',
  items: [
    ['compgen -c | sort -u | less', 'Todos los comandos que la shell puede ejecutar.'],
    ['help', 'Comandos internos de bash (cd, export, alias...).'],
    ['man ls', 'Manual completo de un comando.'],
    ['ls --help', 'Resumen rápido de las opciones de un comando.'],
    ['type -a git', 'Qué es un nombre: programa, alias o función, y dónde vive.'],
    ['alias', 'Atajos definidos en tu configuración.'],
    ['history', 'Los comandos que has escrito.'],
    ['codex --no-daemon', 'Lanza Codex CLI sin daemon (necesario desde AdminTerm elevado).'],
    ['codex daemon stop', 'Detiene el daemon de Codex (si queda atrapado con permisos elevados).'],
  ],
  tip: 'Pulsa Tab dos veces con la línea vacía para que bash liste todo lo ejecutable.',
};

const SHELL_HELP = {
  powershell: POWERSHELL_HELP,
  pwsh: POWERSHELL_HELP,
  gitbash: BASH_HELP,
  wsl: BASH_HELP,
  cmd: {
    label: 'Símbolo del sistema',
    items: [
      ['help', 'Lista los comandos internos de cmd con una línea de descripción.'],
      ['help dir', 'Ayuda detallada de un comando concreto.'],
      ['dir /?', 'Lo mismo, con la sintaxis que acepta casi cualquier programa.'],
      ['where ping', 'Dónde está el ejecutable de un comando.'],
      ['doskey /history', 'Los comandos que has escrito.'],
    ],
    tip: 'cmd no autocompleta comandos, solo rutas: pulsa Tab sobre un nombre de archivo.',
  },
};

/** Escribe un comando en el panel activo sin ejecutarlo. */
function insertCommand(text) {
  const pane = activePane();
  if (!pane) return;
  api.ptyInput(pane.id, text);
  pane.term.focus();
}

function fillHelpCommands() {
  const pane = activePane();
  const help = SHELL_HELP[pane ? pane.shellKey : settings.shell] || POWERSHELL_HELP;
  const host = $('help-commands');
  host.textContent = '';

  const head = document.createElement('p');
  head.className = 'hint';
  head.textContent = `Shell del panel activo: ${help.label}.`;
  host.appendChild(head);

  const list = document.createElement('div');
  list.className = 'cmd-list';
  for (const [command, description] of help.items) {
    const row = document.createElement('button');
    row.className = 'cmd-row';
    row.type = 'button';
    row.title = 'Escribir en el panel activo';

    const code = document.createElement('code');
    code.textContent = command;
    const desc = document.createElement('span');
    desc.textContent = description;

    row.append(code, desc);
    row.addEventListener('click', () => {
      closeHelp();
      insertCommand(command);
      flashStatus('Comando escrito: pulsa Enter para ejecutarlo', 2500);
    });
    list.appendChild(row);
  }
  host.appendChild(list);

  const tip = document.createElement('p');
  tip.className = 'hint';
  tip.textContent = help.tip;
  host.appendChild(tip);
}

function openHelp() {
  closeSidePanel();
  fillHelpCommands();
  els.helpModal.hidden = false;
}

function closeHelp() {
  els.helpModal.hidden = true;
  const pane = activePane();
  if (pane) pane.term.focus();
}

function toggleHelp() {
  if (els.helpModal.hidden) openHelp();
  else closeHelp();
}

// ---------------------------------------------------------------------------
// Ajustes
// ---------------------------------------------------------------------------

let settingsWrites = 0; // lo mira el selftest: un giro de rueda guarda una vez

async function patchSettings(patch) {
  settingsWrites++;
  settings = await api.setSettings(patch);
  if (patch.fontWeight || patch.fontFamily) await loadBundledFont(settings.fontWeight);
  applySettings();
}

function setFontSize(size) {
  const clamped = Math.min(40, Math.max(8, Math.round(size)));
  if (clamped === settings.fontSize) return Promise.resolve();
  return patchSettings({ fontSize: clamped });
}

function applyUiTheme() {
  document.documentElement.setAttribute('data-ui', UI_THEME[effectiveSettings().theme] || 'oscuro');
}

function applySettings() {
  nightActiveNow = computeNight();
  applyUiTheme();
  if (!settings.notifyWaiting) for (const tab of tabs) clearTabWaiting(tab);
  const opts = termOptions();
  for (const pane of allPanes()) {
    for (const [key, value] of Object.entries(opts)) {
      try {
        pane.term.options[key] = value;
      } catch (err) {
        console.warn(`opción "${key}" no aplicada:`, err.message);
      }
    }
    fitPane(pane);
  }
  updateStatus();
}

function openSettings() {
  closeSidePanel();
  fillSettingsForm();
  els.modal.hidden = false;
  refreshMicDevices();
}

function closeSettings() {
  els.modal.hidden = true;
  const pane = activePane();
  if (pane) pane.term.focus();
}

function currentSttPreset() {
  for (const [name, preset] of Object.entries(STT_PRESETS)) {
    if (preset.endpoint === settings.stt.endpoint && preset.model === settings.stt.model) return name;
  }
  return 'custom';
}

function fillSettingsForm() {
  const fontSel = $('set-fontFamily');
  fontSel.textContent = '';
  for (const f of availableFonts) {
    const opt = document.createElement('option');
    opt.value = f;
    opt.textContent = f;
    fontSel.appendChild(opt);
  }
  if (!availableFonts.includes(settings.fontFamily)) {
    const opt = document.createElement('option');
    opt.value = settings.fontFamily;
    opt.textContent = `${settings.fontFamily} (no instalada)`;
    fontSel.appendChild(opt);
  }
  fontSel.value = settings.fontFamily;

  const shellSel = $('set-shell');
  shellSel.textContent = '';
  for (const s of info.shells) {
    const opt = document.createElement('option');
    opt.value = s.key;
    opt.textContent = s.label;
    shellSel.appendChild(opt);
  }
  shellSel.value = settings.shell;

  $('set-fontSize').value = settings.fontSize;
  $('set-lineHeight').value = settings.lineHeight;
  $('set-letterSpacing').value = settings.letterSpacing;
  $('set-fontWeight').value = String(settings.fontWeight);
  $('set-theme').value = settings.theme;
  $('set-cursorStyle').value = settings.cursorStyle;
  $('set-cursorBlink').checked = !!settings.cursorBlink;
  $('set-highContrast').checked = !!settings.highContrast;
  $('set-startCwd').value = settings.startCwd;
  $('set-scrollback').value = settings.scrollback;
  $('set-autoElevate').checked = !!settings.autoElevate;
  const nm = settings.nightMode || {};
  $('set-night-enabled').checked = !!nm.enabled;
  $('set-night-start').value = nm.start || '20:00';
  $('set-night-end').value = nm.end || '07:00';
  $('set-night-fontDelta').value = Number(nm.fontDelta) || 0;
  $('set-night-lineHeight').value = Number(nm.lineHeight) || settings.lineHeight;
  $('set-night-theme').value = THEMES[nm.theme] ? nm.theme : 'noche';
  $('set-confirmClose').checked = !!settings.confirmClose;
  $('set-notifyWaiting').checked = !!settings.notifyWaiting;
  $('set-restoreSession').checked = !!settings.restoreSession;
  $('set-rememberWindow').checked = !!settings.rememberWindow;
  $('set-showRecentOnStart').checked = !!settings.showRecentOnStart;
  $('set-globalHotkeyEnabled').checked = !!settings.globalHotkeyEnabled;
  $('set-globalHotkey').value = settings.globalHotkey;
  $('set-stt-preset').value = currentSttPreset();
  $('set-stt-endpoint').value = settings.stt.endpoint;
  $('set-stt-model').value = settings.stt.model;
  $('set-stt-apiKey').value = settings.stt.apiKey;
  $('set-stt-language').value = settings.stt.language;
  $('set-stt-autoSend').checked = !!settings.stt.autoSend;
  $('set-stt-autoStartLocal').checked = !!settings.stt.autoStartLocal;
  $('set-stt-pythonPath').value = settings.stt.pythonPath;
  $('paths-hint').textContent = `Ajustes guardados en: ${info.settingsFile}`;
}

function bindSettingsForm() {
  const simple = {
    'set-fontFamily': ['fontFamily', String],
    'set-fontSize': ['fontSize', Number],
    'set-lineHeight': ['lineHeight', Number],
    'set-letterSpacing': ['letterSpacing', Number],
    'set-fontWeight': ['fontWeight', Number],
    'set-theme': ['theme', String],
    'set-cursorStyle': ['cursorStyle', String],
    'set-startCwd': ['startCwd', String],
    'set-scrollback': ['scrollback', Number],
    'set-shell': ['shell', String],
    'set-globalHotkey': ['globalHotkey', String],
  };
  for (const [id, [key, cast]] of Object.entries(simple)) {
    $(id).addEventListener('change', (e) => patchSettings({ [key]: cast(e.target.value) }));
  }

  const checks = {
    'set-cursorBlink': 'cursorBlink',
    'set-highContrast': 'highContrast',
    'set-autoElevate': 'autoElevate',
    'set-confirmClose': 'confirmClose',
    'set-notifyWaiting': 'notifyWaiting',
    'set-restoreSession': 'restoreSession',
    'set-rememberWindow': 'rememberWindow',
    'set-showRecentOnStart': 'showRecentOnStart',
  };
  for (const [id, key] of Object.entries(checks)) {
    $(id).addEventListener('change', (e) => patchSettings({ [key]: e.target.checked }));
  }

  const stt = {
    'set-stt-endpoint': 'endpoint',
    'set-stt-model': 'model',
    'set-stt-apiKey': 'apiKey',
    'set-stt-language': 'language',
    'set-stt-device': 'deviceId',
    'set-stt-pythonPath': 'pythonPath',
  };
  for (const [id, key] of Object.entries(stt)) {
    $(id).addEventListener('change', (e) => patchSettings({ stt: { [key]: e.target.value } }));
  }
  const night = {
    'set-night-start': ['start', String],
    'set-night-end': ['end', String],
    'set-night-fontDelta': ['fontDelta', Number],
    'set-night-lineHeight': ['lineHeight', Number],
    'set-night-theme': ['theme', String],
  };
  for (const [id, [key, cast]] of Object.entries(night)) {
    $(id).addEventListener('change', (e) => patchSettings({ nightMode: { [key]: cast(e.target.value) } }));
  }
  $('set-night-enabled').addEventListener('change', (e) => {
    nightOverride = null;
    patchSettings({ nightMode: { enabled: e.target.checked } });
  });
  $('btn-reset-reading').addEventListener('click', async (e) => {
    e.preventDefault();
    await patchSettings(READING);
    $('set-fontSize').value = READING.fontSize;
    $('set-lineHeight').value = READING.lineHeight;
    toast(`Lectura restablecida: tamaño ${READING.fontSize} e interlineado ${READING.lineHeight}.`, 'ok');
  });

  $('set-stt-autoSend').addEventListener('change', (e) =>
    patchSettings({ stt: { autoSend: e.target.checked } })
  );
  $('set-stt-autoStartLocal').addEventListener('change', (e) =>
    patchSettings({ stt: { autoStartLocal: e.target.checked } })
  );

  $('set-stt-preset').addEventListener('change', async (e) => {
    const preset = STT_PRESETS[e.target.value];
    if (!preset) return;
    await patchSettings({ stt: { endpoint: preset.endpoint, model: preset.model } });
    $('set-stt-endpoint').value = preset.endpoint;
    $('set-stt-model').value = preset.model;
  });

  $('btn-stt-test').addEventListener('click', (e) => {
    e.preventDefault();
    testTranscription();
  });

  $('set-globalHotkeyEnabled').addEventListener('change', async (e) => {
    await patchSettings({ globalHotkeyEnabled: e.target.checked });
    applyHotkey();
  });
  $('btn-hotkey-apply').addEventListener('click', async (e) => {
    e.preventDefault();
    await patchSettings({ globalHotkey: $('set-globalHotkey').value.trim() });
    applyHotkey();
  });

  $('btn-pick-cwd').addEventListener('click', async (e) => {
    e.preventDefault();
    const dirs = await api.pickFolder();
    if (dirs.length) {
      await patchSettings({ startCwd: dirs[0] });
      $('set-startCwd').value = dirs[0];
    }
  });

  $('btn-mic-perm').addEventListener('click', async (e) => {
    e.preventDefault();
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      for (const t of s.getTracks()) t.stop();
      await refreshMicDevices();
      toast('Micrófono autorizado.', 'ok');
    } catch (err) {
      toast(`Permiso denegado: ${err.message}`, 'error');
    }
  });

  $('settings-close').addEventListener('click', closeSettings);
  $('settings-done').addEventListener('click', closeSettings);
  els.modal.querySelector('.modal-backdrop').addEventListener('click', closeSettings);
  $('settings-reset').addEventListener('click', async () => {
    settings = await api.resetSettings();
    applySettings();
    fillSettingsForm();
    toast('Ajustes restablecidos.', 'ok');
  });
}

async function applyHotkey() {
  const res = await api.applyHotkey();
  if (res.error) toast(`Atajo global: ${res.error}`, 'error');
  else if (res.registered) toast(`Atajo global activo: ${settings.globalHotkey}`, 'ok');
  else if (settings.globalHotkeyEnabled) {
    toast(`Windows rechazo "${settings.globalHotkey}": ya lo usa otra aplicacion.`, 'error');
  }
}

// ---------------------------------------------------------------------------
// Arranque
// ---------------------------------------------------------------------------

function bindToolbar() {
  $('btn-new-tab').addEventListener('click', () => newTab());
  $('btn-new-tab').addEventListener('contextmenu', (e) => {
    e.preventDefault();
    openTabMenu(e.currentTarget);
  });

  els.tabsPrev.addEventListener('click', () => scrollTabs(-1));
  els.tabsNext.addEventListener('click', () => scrollTabs(1));
  els.tabs.addEventListener('scroll', updateTabsOverflow, { passive: true });
  // La rueda sobre la barra la desplaza: una barra horizontal no tiene otro eje.
  els.tabs.addEventListener(
    'wheel',
    (e) => {
      if (e.ctrlKey || !e.deltaY) return;
      e.preventDefault();
      els.tabs.scrollBy({ left: e.deltaY, behavior: 'instant' });
    },
    { passive: false }
  );
  new ResizeObserver(updateTabsOverflow).observe(els.tabs);

  $('btn-recent').addEventListener('click', toggleRecent);
  $('recent-close').addEventListener('click', closeRecent);
  $('recent-done').addEventListener('click', closeRecent);
  $('recent-pick').addEventListener('click', pickProjectFolder);
  els.recentModal.querySelector('.modal-backdrop').addEventListener('click', closeRecent);
  $('recent-show-on-start').addEventListener('change', (e) =>
    patchSettings({ showRecentOnStart: e.target.checked })
  );

  els.btnMenu.addEventListener('click', toggleSidePanel);
  $('btn-files').addEventListener('click', pickFiles);
  $('btn-help').addEventListener('click', toggleHelp);
  $('help-close').addEventListener('click', closeHelp);
  $('help-done').addEventListener('click', closeHelp);
  els.helpModal.querySelector('.modal-backdrop').addEventListener('click', closeHelp);
  $('btn-settings').addEventListener('click', openSettings);
  els.statusNight.addEventListener('click', toggleNight);
  els.statusCwd.addEventListener('click', () => {
    const p = els.statusCwd.dataset.path;
    if (!p) return;
    api.writeClipboard(p);
    flashStatus('Ruta copiada');
  });
  $('btn-font-plus').addEventListener('click', () => setFontSize(settings.fontSize + 1));
  $('btn-font-minus').addEventListener('click', () => setFontSize(settings.fontSize - 1));
  els.btnMic.addEventListener('click', () => (mic.recorder ? stopMic(false) : startMic()));
  $('mic-stop').addEventListener('click', () => stopMic(false));
  $('mic-cancel').addEventListener('click', () => stopMic(true));
  els.shellSelect.addEventListener('change', (e) => patchSettings({ shell: e.target.value }));
  $('search-next').addEventListener('click', () => runSearch(false));
  $('search-prev').addEventListener('click', () => runSearch(true));
  $('search-close').addEventListener('click', closeSearch);
  els.searchInput.addEventListener('input', () => runSearch(false));
  window.addEventListener('resize', () => fitTab(activeTab));
}

async function boot() {
  info = await api.info();
  settings = await api.getSettings();

  await loadBundledFont(settings.fontWeight);
  availableFonts = detectFonts(FONT_CANDIDATES);
  if (!availableFonts.includes(settings.fontFamily) && availableFonts.length) {
    const preferred = [BUNDLED_FONT, 'Cascadia Mono', 'Cascadia Code', 'Consolas'];
    settings.fontFamily = preferred.find((f) => availableFonts.includes(f)) || availableFonts[0];
  }

  els.shellSelect.textContent = '';
  for (const s of info.shells) {
    const opt = document.createElement('option');
    opt.value = s.key;
    opt.textContent = s.label;
    els.shellSelect.appendChild(opt);
  }
  els.shellSelect.value = info.shells.some((s) => s.key === settings.shell)
    ? settings.shell
    : info.shells[0].key;

  // El <title> del HTML pisa al de BrowserWindow, asi que el estado de
  // privilegios se marca aqui: se ve en la barra de tareas y en Alt+Tab.
  document.title = info.elevated ? 'AdminTerm — Administrador' : 'AdminTerm';

  nightActiveNow = computeNight();
  applyUiTheme();
  bindToolbar();
  bindSettingsForm();
  updateStatus();

  recentProjects = (Array.isArray(settings.recentProjects) ? settings.recentProjects : [])
    .filter((r) => r && typeof r.path === 'string' && r.path)
    .map((r) => ({ path: normalizeCwd(r.path), lastUsed: r.lastUsed || '', count: Number(r.count) || 0 }));

  const saved = settings.session;
  const canRestore =
    settings.restoreSession && !info.selftest && saved && Array.isArray(saved.tabs) && saved.tabs.length;
  if (!canRestore || !(await restoreSession(saved))) {
    await newTab(els.shellSelect.value);
  }

  // Lo primero que se ve al arrancar: en que has estado trabajando. Se abre
  // despues de que la pestana tome el foco, para que Enter caiga en la lista.
  if (settings.showRecentOnStart && recentProjects.length && !info.selftest) {
    setTimeout(openRecent, 150);
  }

  if (settings.globalHotkeyEnabled) api.applyHotkey();

  // El modo noche se revisa cada minuto y al volver a la ventana (tras
  // suspender el equipo, el intervalo puede llevar horas sin dispararse).
  setInterval(() => refreshNight(), 60000);
  window.addEventListener('focus', () => refreshNight());

  showStartupNotices();
  window.__adminTermReady = true;
}

/** Avisos del arranque: como mucho uno, el mas importante. */
function showStartupNotices() {
  if (info.selftest) return;
  if (info.uacDenied) {
    toast('Se canceló el aviso de UAC: la terminal se abrió SIN privilegios de administrador.', 'error', {
      label: 'Reintentar como admin',
      run: () => switchPrivileges(true),
    });
    return;
  }
  if (settings.pendingNotice === 'normal-por-defecto') {
    api.setSettings({ pendingNotice: '' }).then((s) => { settings = s; });
    toast('AdminTerm ahora abre como usuario normal: así funcionan arrastrar archivos y Codex. ' +
      'Para volver a administrador usa el botón de la barra de estado.', 'ok', {
      label: 'Entendido',
      run: () => {},
    });
    return;
  }
  // Como administrador, Windows no deja soltar archivos del Explorador en la
  // ventana, y el arrastre bloqueado no genera ningun evento que avisar.
  if (info.elevated) {
    toast('En modo administrador Windows no permite arrastrar archivos a la ventana. ' +
      'Usa el botón Archivos (Ctrl+Shift+O).', '', {
      label: 'Reiniciar como usuario normal',
      run: () => switchPrivileges(false),
    });
  }
}

// Superficie usada por `npm run selftest` para ejercer la UI sin raton.
window.__adminTerm = {
  tabs,
  newTab,
  activateTab,
  splitActive,
  destroyTab,
  destroyPane,
  closeActivePane,
  movePaneFocus,
  patchSettings,
  insertPaths,
  openSettings,
  closeSettings,
  openHelp,
  closeHelp,
  openTabMenu,
  closeTabMenu,
  openRecent,
  closeRecent,
  openSidePanel,
  closeSidePanel,
  openProject,
  noteProject,
  removeRecent,
  normalizeCwd,
  isProjectPath,
  updateTabsOverflow,
  pasteData,
  cutSelection,
  renderTabs,
  waitingFromText,
  checkWaiting,
  setFontSize,
  layoutSnapshot,
  restoreSession,
  probeAudioWav,
  isNightNow,
  effectiveSettings,
  /** null = seguir el horario; true/false = forzar (como Ctrl+Shift+N). */
  setNightOverride(value) {
    nightOverride = value === null ? null : { value: !!value, scheduled: nightScheduled() };
    refreshNight(true);
  },
  get settingsWrites() { return settingsWrites; },
  get nightActive() { return nightActiveNow; },
  get lastPaneError() { return lastPaneError; },
  get recentProjects() { return recentProjects; },
  get settings() { return settings; },
  get activeTab() { return activeTab; },
  get activePane() { return activePane(); },
  get panes() { return allPanes(); },
  get fonts() { return availableFonts; },
};

window.addEventListener('error', (e) => {
  console.error('[adminterm] error no capturado:', e.error || e.message);
});

boot().catch((err) => {
  console.error('[adminterm] fallo el arranque:', err);
  document.body.insertAdjacentHTML(
    'beforeend',
    `<div style="padding:20px;color:#ff6b6b;font-family:monospace">Fallo el arranque: ${String(err && err.message)}</div>`
  );
});
