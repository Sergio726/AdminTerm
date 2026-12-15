'use strict';

const {
  app, BrowserWindow, ipcMain, dialog, shell, Menu, clipboard, globalShortcut, screen,
} = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync, spawn } = require('child_process');
const pty = require('@lydell/node-pty');

const IS_WIN = process.platform === 'win32';
const SYSROOT = process.env.SystemRoot || 'C:\\Windows';
const SYS32 = path.join(SYSROOT, 'System32');
const POWERSHELL = path.join(SYS32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');

// Evita que Windows "apague" el render al detectar la ventana tapada: el
// terminal debe seguir pintando mientras Claude/Codex escupen salida.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

// ---------------------------------------------------------------------------
// Ajustes persistentes
// ---------------------------------------------------------------------------

// Sube cuando un cambio de comportamiento tiene que aplicarse tambien a los
// ajustes ya guardados (cambiar DEFAULTS no los toca). Ver migrateSettings().
const SETTINGS_VERSION = 3;

const DEFAULTS = {
  settingsVersion: SETTINGS_VERSION,
  // Aviso que el renderer muestra una vez en el siguiente arranque real.
  pendingNotice: '',
  // Como administrador Windows bloquea arrastrar archivos desde el Explorador
  // (UIPI) y Codex se niega a correr: por defecto se abre como usuario normal.
  autoElevate: false,
  shell: 'powershell',
  startCwd: '',
  fontFamily: 'JetBrains Mono',
  fontSize: 14,
  lineHeight: 1.2,
  letterSpacing: 0,
  fontWeight: 400,
  cursorStyle: 'bar',
  cursorBlink: true,
  theme: 'oscuro',
  scrollback: 20000,
  highContrast: true,
  confirmClose: true,
  notifyWaiting: true,
  restoreSession: true,
  rememberWindow: true,
  // Carpetas en las que se ha trabajado, de la mas reciente a la mas antigua.
  // Cada entrada: { path, lastUsed (ISO), count }.
  recentProjects: [],
  showRecentOnStart: true,
  globalHotkeyEnabled: false,
  globalHotkey: 'Control+Alt+T',
  // Modo noche: dentro del horario se suma letra e interlineado y se cambia
  // de tema, como una capa encima de los ajustes (no los sobrescribe).
  nightMode: {
    enabled: true,
    start: '20:00',
    end: '07:00',
    fontDelta: 2,
    lineHeight: 1.4,
    theme: 'noche',
  },
  session: null,
  bounds: null,
  stt: {
    endpoint: 'https://api.openai.com/v1/audio/transcriptions',
    model: 'whisper-1',
    apiKey: '',
    language: 'es',
    deviceId: '',
    autoSend: false,
    // Con un endpoint local, AdminTerm levanta el servidor Whisper por su
    // cuenta la primera vez que se dicta. `pythonPath` vacio = autodetectar.
    autoStartLocal: true,
    pythonPath: '',
  },
};

let settingsCache = null;

function settingsPath() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function mergeSettings(base, patch) {
  const out = { ...base };
  for (const [k, v] of Object.entries(patch || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object') {
      out[k] = { ...base[k], ...v };
    } else if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Lleva unos ajustes guardados con una version anterior a la actual. Funcion
 * pura (la prueba el selftest): devuelve un objeto nuevo y no toca el disco.
 */
function migrateSettings(stored) {
  const out = { ...stored };
  const from = Number(stored.settingsVersion) || 1;
  if (from < 2) {
    // v2: se deja de abrir como administrador por defecto. Antes no existia
    // otra opcion por defecto, asi que `true` (o ausente) era lo heredado, no
    // una eleccion: se cambia una vez y se avisa.
    if (stored.autoElevate !== false) out.pendingNotice = 'normal-por-defecto';
    out.autoElevate = false;
  }
  if (from < 3) {
    // v3: nueva letra de lectura. Se aplica una vez; lo que se cambie despues
    // en Ajustes se respeta.
    out.fontFamily = DEFAULTS.fontFamily;
    out.fontSize = DEFAULTS.fontSize;
    out.lineHeight = DEFAULTS.lineHeight;
  }
  out.settingsVersion = SETTINGS_VERSION;
  return out;
}

function getSettings() {
  if (settingsCache) return settingsCache;
  let stored = null;
  try {
    stored = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
  } catch {
    stored = null;
  }
  // Sin archivo es una instalacion nueva: no hay nada que migrar ni avisar.
  const needsMigration = !!stored && (Number(stored.settingsVersion) || 1) < SETTINGS_VERSION;
  settingsCache = mergeSettings(DEFAULTS, needsMigration ? migrateSettings(stored) : stored || {});
  if (needsMigration) saveSettings({});
  return settingsCache;
}

function saveSettings(patch) {
  settingsCache = mergeSettings(getSettings(), patch);
  try {
    fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
    fs.writeFileSync(settingsPath(), JSON.stringify(settingsCache, null, 2), 'utf8');
  } catch (err) {
    console.error('[settings] no se pudo guardar:', err.message);
  }
  return settingsCache;
}

// ---------------------------------------------------------------------------
// Elevacion (UAC)
// ---------------------------------------------------------------------------

function isElevated() {
  if (!IS_WIN) return typeof process.getuid === 'function' ? process.getuid() === 0 : false;
  try {
    const out = execFileSync(path.join(SYS32, 'whoami.exe'), ['/groups'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    });
    // S-1-16-12288 = High Mandatory Level (proceso elevado)
    return out.includes('S-1-16-12288');
  } catch {
    return false;
  }
}

function psQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

/**
 * Construye el comando PowerShell que relanza la app con UAC. Se puede
 * inspeccionar con `--print-elevate-command`, porque el entrecomillado de
 * rutas con espacios es la parte facil de romper y dificil de probar.
 */
function buildElevateCommand() {
  const exe = process.execPath;
  const rest = process.defaultApp
    ? [path.resolve(process.argv[1] || '.'), ...process.argv.slice(2)]
    : process.argv.slice(1);
  const args = rest.filter((a) => !['--no-elevate', '--elevated', '--print-elevate-command'].includes(a));

  // Start-Process une -ArgumentList con espacios sin entrecomillar, asi que
  // cada argumento lleva sus propias comillas dobles dentro del literal.
  const argList = args.map((a) => psQuote(`"${String(a).replace(/"/g, '\\"')}"`)).join(',');
  const parts = [`Start-Process -FilePath ${psQuote(exe)}`, '-Verb RunAs'];
  if (argList) parts.push(`-ArgumentList ${argList}`);
  parts.push(`-WorkingDirectory ${psQuote(process.cwd())}`);
  return parts.join(' ');
}

/** Relanza la app pidiendo UAC. Devuelve true si el proceso elevado arranco. */
function relaunchElevated() {
  try {
    execFileSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', buildElevateCommand()], {
      windowsHide: true,
      stdio: 'ignore',
      timeout: 60000,
    });
    return true;
  } catch {
    return false; // UAC cancelado o bloqueado por politica
  }
}

/**
 * Como relanzar la app SIN elevacion. Desde un proceso elevado todo lo que se
 * lanza hereda el nivel alto (Start-Process incluido); la salida es pedirselo
 * al Explorador, que corre como usuario normal: `explorer.exe <programa>`
 * delega en la instancia de escritorio ya abierta y arranca el programa con su
 * nivel. El Explorador no reenvia argumentos, por eso en desarrollo se lanza
 * el .bat del repo en vez de `electron.exe <carpeta>`.
 */
function buildRelaunchNormalCommand() {
  const explorer = path.join(SYSROOT, 'explorer.exe');
  if (process.defaultApp) {
    const root = path.resolve(process.argv[1] || '.');
    return { file: explorer, args: [path.join(root, 'Iniciar-AdminTerm.bat')] };
  }
  return { file: explorer, args: [process.execPath] };
}

/** Pide al Explorador una instancia sin elevar. Devuelve true si se pudo pedir. */
function relaunchNormal() {
  try {
    const { file, args } = buildRelaunchNormalCommand();
    spawn(file, args, { detached: true, stdio: 'ignore' }).unref();
    return true;
  } catch {
    return false;
  }
}

if (process.argv.includes('--print-elevate-command')) {
  process.stdout.write(buildElevateCommand() + '\n');
  process.exit(0);
}

if (process.argv.includes('--print-relaunch-normal-command')) {
  const { file, args } = buildRelaunchNormalCommand();
  process.stdout.write([file, ...args].join(' ') + '\n');
  process.exit(0);
}

const elevated = isElevated();
let uacDenied = false;

if (IS_WIN && !elevated && !process.argv.includes('--no-elevate') && getSettings().autoElevate) {
  if (relaunchElevated()) {
    // process.exit y no app.exit: el apagado de Electron se bloquea en esta
    // app (ya paso con el cierre de ventana), y aqui dejaba vivo el proceso
    // lanzador con sus hijos en CADA arranque desde el acceso directo. No hay
    // nada que vaciar: esto ocurre antes de whenReady.
    process.exit(0);
  } else {
    uacDenied = true;
  }
}

// ---------------------------------------------------------------------------
// Integracion con la shell: que anuncie su carpeta actual
// ---------------------------------------------------------------------------
//
// ConPTY no dice en que carpeta esta la shell, y consultarselo al proceso
// exige codigo nativo. En su lugar la propia shell lo anuncia en cada prompt
// con la secuencia OSC 9;9 (la misma que usa Windows Terminal), que atraviesa
// ConPTY intacta y el renderer recoge sin tocar el flujo de salida. Con eso
// se sabe en que proyecto trabaja cada panel, se reabre la sesion en las
// mismas carpetas y se construye la lista de proyectos recientes.

// Va en texto claro con -Command y sin una sola comilla doble: asi la linea de
// comandos no necesita escapes, y no se usa -EncodedCommand, que Kaspersky
// trata como indicio de malware (llego a borrar el .exe de la app por ello).
const PS_INTEGRATION_SCRIPT =
  'if (-not (Test-Path Variable:global:__AdminTermPrompt)) { ' +
  '$global:__AdminTermPrompt = $function:prompt; ' +
  'function global:prompt { ' +
  '$e = [char]27; ' +
  '$p = $ExecutionContext.SessionState.Path.CurrentFileSystemLocation.ProviderPath; ' +
  "$e + ']9;9;' + $p + $e + '\\' + (-join @(& $global:__AdminTermPrompt)) " +
  '} }';

const PS_INTEGRATION_ARGS = ['-NoExit', '-Command', PS_INTEGRATION_SCRIPT];

// cmd: $E es ESC y $P la carpeta. Se antepone al prompt que ya tuviera.
const CMD_PROMPT_PREFIX = '$E]9;9;$P$E\\';

// Git Bash: /c/ruta -> C:\ruta. Fuera de una unidad (/usr/bin...) no se anuncia.
const BASH_PROMPT_COMMAND =
  'case "$PWD" in /[A-Za-z]/*|/[A-Za-z]) __p="${PWD:1:1}:${PWD:2}"; __p=${__p//\\//\\\\}; ' +
  'printf \'\\033]9;9;%s\\033\\\\\' "$__p";; esac';

// ---------------------------------------------------------------------------
// Shells disponibles
// ---------------------------------------------------------------------------

function firstExisting(candidates) {
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return null;
}

function detectShells() {
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const local = process.env.LOCALAPPDATA || '';

  const found = [];
  const add = (key, label, file, args = []) => {
    if (file) found.push({ key, label, file, args });
  };

  add('powershell', 'Windows PowerShell', firstExisting([POWERSHELL]), ['-NoLogo', ...PS_INTEGRATION_ARGS]);
  add(
    'pwsh',
    'PowerShell 7',
    firstExisting([
      path.join(pf, 'PowerShell', '7', 'pwsh.exe'),
      path.join(pf, 'PowerShell', '6', 'pwsh.exe'),
      path.join(local, 'Microsoft', 'WindowsApps', 'pwsh.exe'),
    ]),
    ['-NoLogo', ...PS_INTEGRATION_ARGS]
  );
  add('cmd', 'Símbolo del sistema', firstExisting([process.env.ComSpec, path.join(SYS32, 'cmd.exe')]));
  add(
    'gitbash',
    'Git Bash',
    firstExisting([
      path.join(pf, 'Git', 'bin', 'bash.exe'),
      path.join(pf86, 'Git', 'bin', 'bash.exe'),
      path.join(local, 'Programs', 'Git', 'bin', 'bash.exe'),
    ]),
    ['--login', '-i']
  );
  add('wsl', 'WSL', firstExisting([path.join(SYS32, 'wsl.exe')]));

  return found;
}

const SHELLS = detectShells();

function resolveShell(key) {
  return SHELLS.find((s) => s.key === key) || SHELLS[0];
}

function defaultCwd() {
  const configured = getSettings().startCwd;
  if (configured && fs.existsSync(configured)) return configured;
  return os.homedir();
}

// ---------------------------------------------------------------------------
// Sesiones PTY
// ---------------------------------------------------------------------------

let nextId = 1;
const sessions = new Map();

function ptyEnv() {
  const env = { ...process.env };
  // Variables que Electron inyecta y confunden a las CLI hijas.
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_NO_ATTACH_CONSOLE;
  delete env.NODE_OPTIONS;
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  env.TERM_PROGRAM = 'AdminTerm';
  env.TERM_PROGRAM_VERSION = app.getVersion();
  // cmd y Git Bash anuncian su carpeta desde el prompt (ver arriba). Se ponen
  // para todas las shells: asi tambien lo hace un cmd abierto desde PowerShell.
  if (!String(env.PROMPT || '').includes(CMD_PROMPT_PREFIX)) {
    env.PROMPT = CMD_PROMPT_PREFIX + (env.PROMPT || '$P$G');
  }
  if (!String(env.PROMPT_COMMAND || '').includes(']9;9;')) env.PROMPT_COMMAND = BASH_PROMPT_COMMAND;
  return env;
}

function createSession(win, { shellKey, cols, rows, cwd }) {
  const sh = resolveShell(shellKey);
  if (!sh) throw new Error('No se encontró ninguna shell disponible en el sistema.');

  const workdir = cwd && fs.existsSync(cwd) ? cwd : defaultCwd();
  const proc = pty.spawn(sh.file, sh.args, {
    name: 'xterm-256color',
    cols: Math.max(2, cols | 0 || 80),
    rows: Math.max(1, rows | 0 || 24),
    cwd: workdir,
    env: ptyEnv(),
  });

  const id = nextId++;
  const session = { id, proc, shellKey: sh.key, buffer: '', flushTimer: null, alive: true };
  sessions.set(id, session);

  const flush = () => {
    session.flushTimer = null;
    if (!session.buffer) return;
    const data = session.buffer;
    session.buffer = '';
    if (!win.isDestroyed()) win.webContents.send('pty:data', { id, data });
  };

  // Agrupamos las escrituras del PTY en ventanas de ~6ms: menos IPC, misma fluidez.
  proc.onData((data) => {
    session.buffer += data;
    if (session.buffer.length > 65536) {
      if (session.flushTimer) clearTimeout(session.flushTimer);
      flush();
      return;
    }
    if (!session.flushTimer) session.flushTimer = setTimeout(flush, 6);
  });

  proc.onExit(({ exitCode, signal }) => {
    session.alive = false;
    if (session.flushTimer) clearTimeout(session.flushTimer);
    flush();
    sessions.delete(id);
    if (!win.isDestroyed()) win.webContents.send('pty:exit', { id, exitCode, signal });
  });

  return { id, shellKey: sh.key, label: sh.label, cwd: workdir, pid: proc.pid };
}

function killSession(id) {
  const s = sessions.get(id);
  if (!s) return;
  try {
    s.proc.kill();
  } catch {
    /* ya murio */
  }
  sessions.delete(id);
}

/**
 * Cierra todas las shells al apagar la app. En Windows no sirve proc.kill():
 * es asincrono (primero lanza un proceso para listar la consola), y el
 * process.exit que viene detras bloquea el hilo principal, asi que nunca
 * llegaba a matar nada. taskkill /T es sincrono y se lleva tambien lo que
 * corra dentro de cada shell. El selftest conserva el camino de proc.kill()
 * porque necesita salir con un codigo; el cierre real lo prueba
 * scripts/probar-cierre.ps1.
 */
function killAllSessions() {
  if (!IS_WIN || SELFTEST) {
    for (const id of [...sessions.keys()]) killSession(id);
    return;
  }
  const pids = [...sessions.values()].map((s) => s.proc.pid).filter(Boolean);
  sessions.clear();
  if (!pids.length) return;
  try {
    execFileSync(path.join(SYS32, 'taskkill.exe'), [...pids.flatMap((p) => ['/PID', String(p)]), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
      timeout: 8000,
    });
  } catch {
    /* taskkill sale con error si alguna ya habia terminado */
  }
}

/**
 * Termina el proceso de verdad. process.exit() espera a los hilos de trabajo
 * de node-pty, que se quedan bloqueados leyendo la tuberia de ConPTY: la app
 * perdia la ventana pero seguia viva para siempre, con sus shells. En Windows
 * process.kill sobre uno mismo es TerminateProcess: no espera a nada, y los
 * ajustes ya estan en disco porque se escriben de forma sincrona. El selftest
 * necesita devolver un codigo de salida, y process.exit(0) llegaba a Windows
 * como 1 con las sesiones de ConPTY recien cerradas: reallyExit lo entrega bien.
 */
function forceExit(code) {
  if (SELFTEST) process.reallyExit(code);
  if (!IS_WIN) process.exit(code);
  process.kill(process.pid, 'SIGKILL');
}

// ---------------------------------------------------------------------------
// Dictado de Windows (Win+H) como alternativa sin API key
// ---------------------------------------------------------------------------

function sendWinH() {
  const script = [
    'Add-Type -Namespace AT -Name K -MemberDefinition \'[DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, System.IntPtr dwExtraInfo);\'',
    '[AT.K]::keybd_event(0x5B,0,0,[System.IntPtr]::Zero)',
    '[AT.K]::keybd_event(0x48,0,0,[System.IntPtr]::Zero)',
    'Start-Sleep -Milliseconds 40',
    '[AT.K]::keybd_event(0x48,0,2,[System.IntPtr]::Zero)',
    '[AT.K]::keybd_event(0x5B,0,2,[System.IntPtr]::Zero)',
  ].join('; ');
  const child = spawn(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true,
    stdio: 'ignore',
    detached: true,
  });
  child.unref();
}

// ---------------------------------------------------------------------------
// Servidor Whisper local (dictado sin conexion ni API key)
// ---------------------------------------------------------------------------

// Tamanos que el servidor local sabe cargar por nombre; cualquier otro valor
// (p.ej. "whisper-1") se trata como "usa el de por defecto".
const WHISPER_SIZES = new Set([
  'tiny', 'tiny.en', 'base', 'base.en', 'small', 'small.en',
  'medium', 'medium.en', 'large-v1', 'large-v2', 'large-v3',
  'large-v3-turbo', 'turbo', 'distil-small.en', 'distil-large-v3',
]);

/**
 * ¿El endpoint apunta a esta maquina? Se parsea la URL en vez de usar una
 * expresion regular sobre la cadena: "https://127.0.0.1.ejemplo.com/" empieza
 * por 127.0.0.1 y NO es local, y tratarla como tal saltaria la exigencia de
 * API key contra un servidor ajeno.
 * El renderer tiene la misma comprobacion en `sttNeedsKey()`.
 */
function endpointIsLocal(endpoint) {
  try {
    const { hostname } = new URL(String(endpoint));
    // El anclaje final es lo que importa: sin el, "127.0.0.1.ejemplo.com"
    // (un host de terceros) pasaria por local.
    return hostname === 'localhost' || hostname === '::1' || hostname === '[::1]' ||
      /^127(\.\d{1,3}){3}$/.test(hostname);
  } catch {
    return false;
  }
}

function findPython() {
  const configured = getSettings().stt.pythonPath;
  if (configured && fs.existsSync(configured)) return configured;

  const localApp = process.env.LOCALAPPDATA || '';
  const versions = ['313', '312', '311', '310', '39'];
  const candidates = [
    ...versions.map((v) => `C:\\Python${v}\\python.exe`),
    ...versions.map((v) => path.join(localApp, 'Programs', 'Python', `Python${v}`, 'python.exe')),
  ];
  const found = firstExisting(candidates);
  if (found) return found;

  try {
    const out = execFileSync(path.join(SYS32, 'where.exe'), ['python'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    });
    // El "python.exe" de WindowsApps es el stub que abre la Microsoft Store.
    return out.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.includes('WindowsApps')) || null;
  } catch {
    return null;
  }
}

/** El .py no se puede ejecutar dentro del asar: se sirve desde app.asar.unpacked. */
function whisperScriptPath() {
  const base = app.getAppPath().replace(/app\.asar$/, 'app.asar.unpacked');
  return path.join(base, 'tools', 'whisper-server', 'server.py');
}

let localServer = null; // { proc, origin } solo si lo arrancamos nosotros
let localServerStarting = null; // promesa compartida para peticiones simultaneas

/**
 * null = nadie escucha · { foreign: true } = el puerto lo ocupa otro servicio
 * · objeto = es nuestro servidor.
 */
async function probeWhisperHealth(origin, timeoutMs = 1500) {
  try {
    const res = await fetch(`${origin}/health`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return { foreign: true };
    const body = await res.json();
    return body && body.service === 'adminterm-whisper' ? body : { foreign: true };
  } catch {
    return null;
  }
}

async function startLocalServer(url, notify) {
  const python = findPython();
  if (!python) {
    return { ok: false, error: 'No se encontró Python. Indica su ruta en Ajustes o instala Python 3.10+.' };
  }
  const script = whisperScriptPath();
  if (!fs.existsSync(script)) {
    return { ok: false, error: `No se encontró el servidor en ${script}` };
  }

  const stt = getSettings().stt;
  const size = WHISPER_SIZES.has(stt.model) ? stt.model : 'small';
  const origin = `${url.protocol}//${url.host}`;
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');

  notify(`Arrancando Whisper local (${size})…`);
  const proc = spawn(
    python,
    [script, '--host', url.hostname, '--port', String(port), '--model', size],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
  );

  let stderr = '';
  let exited = null;
  proc.stdout.on('data', (d) => {
    for (const raw of String(d).split('\n')) {
      // El servidor ya escribe su propio prefijo: no se duplica.
      const line = raw.trim().replace(/^\[whisper\]\s*/, '');
      if (!line) continue;
      console.log('[whisper]', line);
      notify(line);
    }
  });
  proc.stderr.on('data', (d) => {
    stderr += String(d);
  });
  proc.on('exit', (code) => {
    exited = code;
  });

  localServer = { proc, origin };

  // Cargar el modelo lleva unos segundos la primera vez; la primera descarga
  // de un modelo nuevo, bastante mas.
  const deadline = Date.now() + 180000;
  while (Date.now() < deadline) {
    if (exited !== null) {
      localServer = null;
      const detail = stderr.trim().split('\n').slice(-3).join(' ').slice(0, 300);
      return { ok: false, error: `El servidor local terminó con código ${exited}. ${detail}` };
    }
    const health = await probeWhisperHealth(origin, 1200);
    if (health && !health.foreign) {
      notify('Whisper local listo.');
      return { ok: true, started: true };
    }
    await new Promise((r) => setTimeout(r, 700));
  }

  stopLocalServer();
  return { ok: false, error: 'El servidor local no respondió en 3 minutos.' };
}

async function ensureLocalServer(endpoint, notify = () => {}) {
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    return { ok: false, error: `Endpoint no válido: ${endpoint}` };
  }
  const origin = `${url.protocol}//${url.host}`;

  const health = await probeWhisperHealth(origin);
  if (health && !health.foreign) return { ok: true, already: true };
  if (health && health.foreign) {
    return { ok: false, error: `El puerto ${url.port} lo ocupa otro servicio distinto a Whisper.` };
  }

  if (SELFTEST) return { ok: false, error: 'Arranque del servidor local desactivado en modo prueba.' };
  if (!getSettings().stt.autoStartLocal) {
    return { ok: false, error: 'El servidor local no responde y el arranque automático está desactivado.' };
  }

  // Si dos dictados coinciden, ambos esperan al mismo arranque.
  if (!localServerStarting) {
    localServerStarting = startLocalServer(url, notify).finally(() => {
      localServerStarting = null;
    });
  }
  return localServerStarting;
}

function stopLocalServer() {
  if (!localServer || !localServer.proc) return;
  const { pid } = localServer.proc;
  localServer = null;
  try {
    // taskkill /T porque uvicorn puede dejar descendencia; mismo cuidado que
    // con los PTY para no dejar procesos huerfanos.
    execFileSync(path.join(SYS32, 'taskkill.exe'), ['/PID', String(pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
      timeout: 5000,
    });
  } catch {
    /* ya habia terminado */
  }
}

// ---------------------------------------------------------------------------
// Ventana
// ---------------------------------------------------------------------------

let mainWindow = null;
const SELFTEST = process.argv.includes('--selftest');

/** Muestra, oculta o trae al frente la ventana (atajo global). */
function toggleWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (mainWindow.isVisible() && mainWindow.isFocused()) {
    mainWindow.hide();
  } else {
    mainWindow.show();
    mainWindow.focus();
  }
}

function applyGlobalHotkey() {
  globalShortcut.unregisterAll();
  const s = getSettings();
  if (!s.globalHotkeyEnabled || !s.globalHotkey) return { ok: true, registered: false };
  try {
    return { ok: true, registered: globalShortcut.register(s.globalHotkey, toggleWindow) };
  } catch (err) {
    // Electron lanza si la combinacion no es valida (p.ej. "Ctrl+Foo").
    return { ok: false, registered: false, error: err.message };
  }
}

/** Solo reutiliza la geometria guardada si sigue cayendo en algun monitor. */
function usableBounds() {
  const s = getSettings();
  if (!s.rememberWindow || !s.bounds) return null;
  const b = s.bounds;
  if (!Number.isFinite(b.width) || !Number.isFinite(b.height) || b.width < 400 || b.height < 300) return null;
  const visible = screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return b.x + b.width > a.x && b.x < a.x + a.width && b.y + b.height > a.y && b.y < a.y + a.height;
  });
  return visible ? b : null;
}

function createWindow() {
  const saved = usableBounds();
  mainWindow = new BrowserWindow({
    width: saved ? saved.width : 1180,
    height: saved ? saved.height : 760,
    x: saved ? saved.x : undefined,
    y: saved ? saved.y : undefined,
    minWidth: 620,
    minHeight: 380,
    show: false,
    title: elevated ? 'AdminTerm (Administrador)' : 'AdminTerm',
    icon: path.join(__dirname, '..', 'build', 'icon.ico'),
    backgroundColor: '#0b0e14',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      backgroundThrottling: false,
      devTools: true,
    },
  });

  Menu.setApplicationMenu(null);
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    if (!SELFTEST) mainWindow.show();
  });

  if (SELFTEST) runSelfTest(mainWindow);

  // El microfono es la unica capacidad web que necesitamos.
  mainWindow.webContents.session.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(permission === 'media' || permission === 'clipboard-sanitized-write');
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') {
      mainWindow.webContents.toggleDevTools();
      event.preventDefault();
    }
  });

  // En --selftest la ventana se coloca fuera de pantalla para capturarla, y
  // esa geometria no debe quedar guardada.
  mainWindow.on('close', () => {
    if (SELFTEST || !getSettings().rememberWindow || mainWindow.isDestroyed()) return;
    try {
      saveSettings({ bounds: mainWindow.getNormalBounds() });
    } catch (err) {
      console.error('[bounds] no se pudo guardar:', err.message);
    }
  });

  mainWindow.on('closed', () => {
    killAllSessions();
    mainWindow = null;
  });

  applyGlobalHotkey();
}

// Se evalua dentro del renderer: ejerce arranque, PTY, pestanas, ajustes en
// vivo, temas e insercion de rutas, y devuelve una lista de comprobaciones.
const SELFTEST_SCRIPT = String.raw`
(async () => {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: !!ok, detail: String(detail) });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const bufferOf = (tab) => Array.from(
    { length: tab.term.buffer.active.length },
    (_, i) => tab.term.buffer.active.getLine(i).translateToString(true)
  ).join('\n');

  const deadline = Date.now() + 15000;
  while (!window.__adminTermReady && Date.now() < deadline) await sleep(120);

  const app = window.__adminTerm;
  add('arranque', !!window.__adminTermReady && !!app, window.__adminTermReady ? 'renderer listo' : 'no arranco');
  if (!app) return { checks };

  const snapshot = {
    theme: app.settings.theme, fontSize: app.settings.fontSize,
    nightMode: { ...app.settings.nightMode },
  };
  // El modo noche cambiaria letra y tema segun la hora a la que se pruebe:
  // se apaga para que el resultado no dependa del reloj.
  await app.patchSettings({ nightMode: { enabled: false } });
  app.setNightOverride(null);

  add('xterm + addons',
    typeof window.Terminal === 'function' &&
      ['FitAddon','SearchAddon','Unicode11Addon','WebLinksAddon','WebglAddon'].every((n) => window[n] && window[n][n]),
    'xterm 6 + 5 addons');

  const t0 = app.tabs[0];
  add('primera pestana', !!t0, t0 ? t0.term.cols + 'x' + t0.term.rows + ' · ' + t0.term.options.fontFamily : 'sin pestana');
  if (!t0) return { checks };

  // ConPTY manda la ruta del .exe como titulo: la pestana no debe mostrarla.
  await sleep(600);
  add('titulo de pestana', !/\.exe/i.test(t0.title), 'muestra "' + t0.title + '"');

  // El titulo de la ventana debe delatar si hay privilegios de administrador.
  add('titulo de ventana', /AdminTerm/.test(document.title), document.title);

  // --- el PTY responde de verdad ---
  window.adminterm.ptyInput(t0.id, 'echo SELFTEST_MARKER_A\r');
  const echoDeadline = Date.now() + 12000;
  let echoed = false;
  while (Date.now() < echoDeadline && !echoed) {
    await sleep(200);
    echoed = (bufferOf(t0).match(/SELFTEST_MARKER_A/g) || []).length >= 2; // eco + salida
  }
  add('shell responde', echoed, echoed ? 'echo ejecutado y devuelto' : 'sin respuesta del shell');

  // La shell tiene que haber anunciado su carpeta en el prompt (OSC 9;9 a
  // traves de ConPTY): de ahi salen los proyectos recientes y la reapertura
  // de cada pestana en su carpeta.
  const cwdDeadline = Date.now() + 6000;
  while (Date.now() < cwdDeadline && !t0.panes[0].cwdFromShell) await sleep(150);
  add('la shell anuncia su carpeta', t0.panes[0].cwdFromShell,
    t0.panes[0].cwdFromShell ? 'OSC 9;9 recibido: ' + t0.panes[0].cwd : 'sin OSC 9;9: la integracion del prompt no funciona');

  // --- fuentes monoespaciadas detectadas en el sistema ---
  add('fuentes detectadas', app.fonts.length > 0, app.fonts.join(', ') || 'ninguna');

  // --- paneles divididos ---
  const split = await app.splitActive('row');
  const splitOk = !!split && app.activeTab.panes.length === 2 && app.activeTab.direction === 'row';
  add('dividir panel', splitOk,
    splitOk ? '2 paneles en fila' : 'no se dividio: ' + (app.lastPaneError || 'motivo desconocido'));

  if (splitOk) {
    const second = app.activePane;
    app.movePaneFocus('arrowleft');
    const moved = app.activePane !== second;
    app.movePaneFocus('arrowright');
    add('foco entre paneles', moved && app.activePane === second, 'Alt+flechas cambia de panel');

    const dividers = app.activeTab.view.querySelectorAll('.pane-divider').length;
    add('divisor visible', dividers === 1, dividers + ' divisor(es) entre 2 paneles');

    // Los dos paneles deben tener PTY propio y ancho parecido.
    const ids = new Set(app.activeTab.panes.map((p) => p.id));
    const widths = app.activeTab.panes.map((p) => p.el.getBoundingClientRect().width);
    const balanced = Math.abs(widths[0] - widths[1]) < Math.max(widths[0], widths[1]) * 0.2;
    add('paneles independientes', ids.size === 2 && balanced,
      'PTYs distintos, anchos ' + widths.map((w) => Math.round(w)).join('/'));

    // Los paneles deben llenar el alto disponible, y el terminal el panel.
    const viewH = app.activeTab.view.getBoundingClientRect().height;
    const paneH = app.activeTab.panes.map((p) => p.el.getBoundingClientRect().height);
    // Un choque de clases CSS ya rompio esto una vez: si vuelve a fallar,
    // el detalle trae los estilos calculados para no tener que adivinar.
    const fullHeight = paneH.every((h) => h > viewH * 0.95);
    let detail = 'vista=' + Math.round(viewH) + ' paneles=' + paneH.map((h) => Math.round(h)).join('/');
    if (!fullHeight) {
      const cs = getComputedStyle(app.activeTab.view);
      const ps = getComputedStyle(app.activeTab.panes[0].el);
      detail += ' [view: ' + cs.display + '/' + cs.flexDirection + '/align-items:' + cs.alignItems +
        ' | pane: align-self:' + ps.alignSelf + ' height:' + ps.height + ' flex:' + ps.flex + ']';
    }
    add('paneles a toda altura', fullHeight, detail);

    const screenH = app.activeTab.panes.map((p) => {
      const s = p.el.querySelector('.xterm-screen');
      return s ? s.getBoundingClientRect().height : 0;
    });
    add('terminal llena el panel', screenH.every((h, i) => h > paneH[i] * 0.9),
      'terminal=' + screenH.map((h) => Math.round(h)).join('/') + ' filas=' +
      app.activeTab.panes.map((p) => p.term.rows).join('/'));

    app.destroyPane(app.activePane);
    await sleep(250);
    add('cerrar panel', app.activeTab.panes.length === 1, 'queda 1 panel');
  }

  // --- instantanea de sesion (lo que se reabrira al arrancar) ---
  const snap = app.layoutSnapshot();
  add('instantanea de sesion',
    Array.isArray(snap.tabs) && snap.tabs.length === app.tabs.length && !!snap.tabs[0].panes[0].shellKey,
    snap.tabs.length + ' pestana(s), shell=' + snap.tabs[0].panes[0].shellKey);

  // --- reapertura: reconstruir una disposicion guardada ---
  const before = app.tabs.length;
  await app.restoreSession({
    activeIndex: 0,
    tabs: [{ direction: 'column', panes: [{ shellKey: 'powershell', flex: 2 }, { shellKey: 'powershell', flex: 1 }] }],
  });
  const rebuilt = app.tabs[app.tabs.length - 1];
  const restoreOk =
    app.tabs.length === before + 1 && rebuilt.panes.length === 2 &&
    rebuilt.direction === 'column' && rebuilt.panes[0].flex === 2;
  add('reabrir sesion', restoreOk,
    restoreOk ? '2 paneles en columna con proporcion 2:1' : 'no se reconstruyo la disposicion');
  app.destroyTab(rebuilt);
  await sleep(200);

  // --- audio de prueba del microfono: debe ser un WAV valido ---
  const wav = app.probeAudioWav();
  const riff = String.fromCharCode(...wav.slice(0, 4)) + String.fromCharCode(...wav.slice(8, 12));
  add('audio de prueba', riff === 'RIFFWAVE' && wav.length === 44 + 16000 * 2,
    'WAV mono 16 kHz, ' + wav.length + ' bytes');

  // --- segunda pestana ---
  const t1 = await app.newTab();
  add('nueva pestana', !!t1 && app.tabs.length === 2, 'total=' + app.tabs.length);

  // --- ajustes en vivo sobre TODAS las pestanas ---
  const visiblePanes = () => app.activeTab.panes;
  const colsBefore = visiblePanes().map((p) => p.term.cols);
  await app.setFontSize(19);
  await sleep(150);
  const sizes = app.tabs.map((t) => t.term.options.fontSize);
  add('tamano de fuente', sizes.every((s) => s === 19), 'aplicado a ' + sizes.length + ' pestanas: ' + sizes.join('/'));

  // Al agrandar la letra caben menos columnas, y la pseudoconsola tiene que
  // enterarse: si no, Claude Code y Codex siguen dibujando su caja de texto
  // con el ancho viejo y el texto agrandado se sale de ella.
  // node-pty aplaza el resize hasta que la consola esta lista: se espera un poco.
  const colsAfter = visiblePanes().map((p) => p.term.cols);
  const sizeDeadline = Date.now() + 5000;
  let ptySizes = [];
  let synced = false;
  while (!synced && Date.now() < sizeDeadline) {
    ptySizes = await Promise.all(visiblePanes().map((p) => window.adminterm.ptySize(p.id)));
    synced = ptySizes.every((s, i) => s && s.cols === visiblePanes()[i].term.cols && s.rows === visiblePanes()[i].term.rows);
    if (!synced) await sleep(100);
  }
  const changed = colsAfter.every((c, i) => c !== colsBefore[i]);
  add('letra mayor reajusta PTY', changed && synced,
    'columnas ' + colsBefore.join('/') + ' -> ' + colsAfter.join('/') + ', PTY ' +
    ptySizes.map((s) => s ? s.cols + 'x' + s.rows : 'sin sesion').join('/'));

  await app.patchSettings({ theme: 'claro' });
  await sleep(150);
  const lightOk = app.tabs.every((t) => t.term.options.theme.background === '#ffffff') &&
    document.documentElement.getAttribute('data-ui') === 'claro';
  await app.patchSettings({ theme: 'oscuro' });
  await sleep(150);
  const darkOk = app.tabs.every((t) => t.term.options.theme.background === '#0b0e14');
  add('cambio de tema', lightOk && darkOk, 'claro y oscuro aplicados en vivo');

  // --- insercion de rutas de archivos (con espacios -> entrecomilladas) ---
  const probe = 'C:\\carpeta de prueba\\informe final.txt';
  app.insertPaths([probe]);
  // Margen amplio: con la maquina cargada, el eco de la shell tarda mas y
  // esta comprobacion daba falsos negativos.
  const pathDeadline = Date.now() + 15000;
  let pathOk = false;
  const activeTab = app.activeTab;
  while (Date.now() < pathDeadline && !pathOk) {
    await sleep(200);
    pathOk = bufferOf(activeTab).includes('"' + probe + '"');
  }
  add('insertar archivos', pathOk, pathOk ? 'ruta con espacios entrecomillada' : 'no aparecio en el prompt');
  window.adminterm.ptyInput(activeTab.id, '\u0003'); // Ctrl+C: limpia la linea

  // --- modal de ajustes (se comprueba el estilo calculado, no solo [hidden]) ---
  const shown = (id) => getComputedStyle(document.getElementById(id)).display !== 'none';
  app.openSettings();
  const modalOpen = shown('settings-modal') && document.getElementById('set-fontSize').value === '19';
  app.closeSettings();
  const modalClosed = !shown('settings-modal');
  add('panel de ajustes', modalOpen && modalClosed, 'abre, refleja valores y cierra de verdad');

  // El aviso de "ruta insertada" debe desaparecer solo...
  const toastDeadline = Date.now() + 8000;
  while (shown('toast') && Date.now() < toastDeadline) await sleep(250);
  add('aviso se auto-oculta', !shown('toast'), 'el toast desaparece solo');

  // ...y en reposo no debe quedar ninguna capa superpuesta encima del terminal.
  const overlays = ['drop-overlay', 'mic-overlay', 'search-bar', 'toast', 'settings-modal', 'help-modal',
    'recent-modal', 'tab-menu', 'side-panel'].filter(shown);
  add('capas en reposo', overlays.length === 0, overlays.length ? 'visibles por error: ' + overlays.join(', ') : 'todas ocultas');

  // --- portapapeles (copiar/pegar), preservando lo que tuviera el usuario ---
  const previousClip = await window.adminterm.readClipboard();
  await window.adminterm.writeClipboard('ADMINTERM_CLIP_PROBE');
  const clipOk = (await window.adminterm.readClipboard()) === 'ADMINTERM_CLIP_PROBE';
  await window.adminterm.writeClipboard(previousClip);
  add('portapapeles', clipOk, 'lectura/escritura via preload');

  // --- contrato IPC de transcripcion (sin key no debe llamar a la red) ---
  if (app.settings.stt.apiKey) {
    add('IPC transcripcion', true, 'omitido: hay una API key configurada');
  } else {
    const stt = await window.adminterm.transcribe(new Uint8Array([1, 2, 3]), 'audio/webm', 'probe.webm');
    add('IPC transcripcion', stt && stt.ok === false && stt.code === 'NO_KEY', 'error NO_KEY como se espera');

    // Regresion real: con endpoint local NO debe exigirse API key. Y el modo
    // prueba no debe arrancar el servidor, asi que se espera LOCAL_SERVER.
    const original = app.settings.stt.endpoint;
    await app.patchSettings({ stt: { endpoint: 'http://127.0.0.1:8756/v1/audio/transcriptions' } });
    const localRes = await window.adminterm.transcribe(new Uint8Array([1, 2, 3]), 'audio/webm', 'probe.webm');
    await app.patchSettings({ stt: { endpoint: original } });
    add('local sin API key', !!localRes && localRes.code !== 'NO_KEY',
      'devuelve ' + ((localRes && (localRes.code || (localRes.ok ? 'ok' : 'error'))) || 'nada') + ', no NO_KEY');
  }

  // --- pegar: el texto debe entrar UNA vez ---
  // Regresion real: xterm escribia el paste del navegador y ademas mandaba
  // \x16 a la shell, que PSReadLine interpreta como "pegar". Salia dos veces.
  const pasteTab = app.activeTab;
  window.adminterm.ptyInput(pasteTab.id, String.fromCharCode(3));
  await sleep(400);
  const pasteProbe = 'ADMINTERM_PASTE_PROBE';
  const dt = new DataTransfer();
  dt.setData('text/plain', pasteProbe);
  const pasteTarget = app.activePane.el.querySelector('textarea') || app.activePane.el;
  pasteTarget.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));

  const pasteDeadline = Date.now() + 12000;
  let pasteHits = 0;
  while (Date.now() < pasteDeadline && pasteHits < 1) {
    await sleep(200);
    pasteHits = (bufferOf(pasteTab).match(new RegExp(pasteProbe, 'g')) || []).length;
  }
  await sleep(700); // margen por si un segundo pegado llegara tarde
  pasteHits = (bufferOf(pasteTab).match(new RegExp(pasteProbe, 'g')) || []).length;
  add('pegar una sola vez', pasteHits === 1, 'el texto pegado aparece ' + pasteHits + ' vez/veces');
  window.adminterm.ptyInput(pasteTab.id, String.fromCharCode(3));

  // Con "bracketed paste" activo (Claude Code, Codex, vim...) el texto debe ir
  // marcado, o un pegado de varias lineas se ejecuta linea a linea.
  const esc = String.fromCharCode(27);
  const multiline = 'uno' + String.fromCharCode(13, 10) + 'dos';
  const plainPaste = app.pasteData(app.activePane, multiline);
  app.activePane.term.write(esc + '[?2004h');
  await sleep(200);
  const bracketedPaste = app.pasteData(app.activePane, multiline);
  app.activePane.term.write(esc + '[?2004l');
  await sleep(200);
  const bracketOk =
    plainPaste === 'uno' + String.fromCharCode(13) + 'dos' &&
    bracketedPaste === esc + '[200~' + plainPaste + esc + '[201~';
  add('pegado multilinea marcado', bracketOk,
    bracketOk ? 'CR como salto y marcas 200~/201~ cuando la CLI las pide' : 'las marcas no se aplican');

  // El clic derecho sin seleccion tambien pega, y tambien una sola vez.
  const clipBefore = await window.adminterm.readClipboard();
  window.adminterm.ptyInput(pasteTab.id, String.fromCharCode(3));
  await sleep(400);
  const rightProbe = "ADMINTERM_RCLICK_PROBE";
  await window.adminterm.writeClipboard(rightProbe);
  app.activePane.term.clearSelection();
  app.activePane.el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }));

  const rightDeadline = Date.now() + 12000;
  let rightHits = 0;
  while (Date.now() < rightDeadline && rightHits < 1) {
    await sleep(200);
    rightHits = (bufferOf(pasteTab).match(new RegExp(rightProbe, "g")) || []).length;
  }
  await sleep(700);
  rightHits = (bufferOf(pasteTab).match(new RegExp(rightProbe, "g")) || []).length;
  add("clic derecho pega una vez", rightHits === 1, "el texto pegado aparece " + rightHits + " vez/veces");
  window.adminterm.ptyInput(pasteTab.id, String.fromCharCode(3));
  await window.adminterm.writeClipboard(clipBefore);

  // --- ayuda (F1): abre, lista comandos de la shell y cierra ---
  app.openHelp();
  const helpRows = document.querySelectorAll('#help-commands .cmd-row').length;
  const helpOpen = shown('help-modal') && helpRows > 0;
  app.closeHelp();
  add('panel de ayuda', helpOpen && !shown('help-modal'), 'abre con ' + helpRows + ' comandos de shell y cierra');

  // --- deteccion de "esperando confirmacion" ---
  const waitingYes = [
    'Do you want to proceed?',
    '> 1. Yes',
    'Continue? [y/N]',
    'Allow Codex to run this command?',
    'Deseas continuar con el borrado?',
  ].every((s) => app.waitingFromText(s));
  const waitingNo = [
    'npm install completado sin errores',
    'error: no such file or directory',
    '1. Introduccion al proyecto',
    'Listo. Se actualizaron 3 archivos.',
  ].every((s) => !app.waitingFromText(s));
  add('detectar confirmacion pendiente', waitingYes && waitingNo,
    waitingYes ? (waitingNo ? '5 formas reconocidas, 4 textos normales ignorados' : 'falso positivo en texto normal') : 'no reconoce alguna forma');

  // La pestana que no estas mirando debe encenderse, y apagarse al abrirla.
  const otherTab = app.tabs.find((t) => t !== app.activeTab);
  const wasActive = app.activeTab;
  let tabLit = false;
  let tabCleared = false;
  if (otherTab) {
    otherTab.panes[0].term.write('\r\nDo you want to proceed?\r\n> 1. Yes\r\n');
    await sleep(300);
    app.checkWaiting(otherTab.panes[0]);
    await sleep(150);
    tabLit = otherTab.waiting && document.querySelectorAll('#tabs .tab.waiting').length === 1;
    app.activateTab(otherTab);
    await sleep(200);
    tabCleared = !otherTab.waiting && document.querySelectorAll('#tabs .tab.waiting').length === 0;
    app.activateTab(wasActive);
    await sleep(200);
  }
  add('aviso en la pestana', tabLit && tabCleared,
    tabLit ? (tabCleared ? 'se enciende y se apaga al abrirla' : 'no se apago al abrir la pestana') : 'no se encendio');

  // --- la interfaz debe seguir respondiendo aunque la CLI escupa salida ---
  // Con Codex o Claude trabajando la salida no para, y si el hilo se atasca
  // no se puede ni cambiar de pestana.
  const floodTab = app.activeTab;
  const floodOther = app.tabs.find((t) => t !== floodTab);
  window.adminterm.ptyInput(floodTab.id,
    '1..12000 | ForEach-Object { "linea de carga $_ con texto largo para llenar el ancho del terminal" }' + String.fromCharCode(13));
  await sleep(1500);

  let worstLag = 0;
  for (let i = 0; i < 12; i++) {
    const t0 = performance.now();
    await new Promise((r) => setTimeout(r, 0));
    worstLag = Math.max(worstLag, performance.now() - t0);
  }
  let switchMs = 0;
  if (floodOther) {
    const t1 = performance.now();
    app.activateTab(floodOther);
    switchMs = performance.now() - t1;
    app.activateTab(floodTab);
  }
  window.adminterm.ptyInput(floodTab.id, String.fromCharCode(3));
  await sleep(800);
  add('interfaz responde con salida masiva', worstLag < 500 && switchMs < 500,
    'peor pausa ' + Math.round(worstLag) + ' ms, cambio de pestana ' + Math.round(switchMs) + ' ms');

  // --- los atajos deben responder aunque la CLI ocupe toda la pantalla ---
  // Codex y Claude pintan en el buffer alternativo y piden eventos de raton.
  const tuiTab = app.activeTab;
  const tuiPane = app.activePane;
  const esc2 = String.fromCharCode(27);
  tuiPane.term.write(esc2 + '[?1049h' + esc2 + '[?1000h');
  await sleep(400);
  const alternate = tuiPane.term.buffer.active.type === 'alternate';
  const tuiInput = tuiPane.el.querySelector('textarea');
  if (tuiInput) tuiInput.focus();
  const beforeSwitch = app.activeTab;
  (tuiInput || document).dispatchEvent(new KeyboardEvent('keydown',
    { key: 'Tab', ctrlKey: true, bubbles: true, cancelable: true }));
  await sleep(300);
  const tabChanged = app.activeTab !== beforeSwitch;
  app.activateTab(tuiTab);
  tuiPane.term.write(esc2 + '[?1000l' + esc2 + '[?1049l');
  await sleep(300);
  add('atajos con una CLI a pantalla completa', alternate && tabChanged,
    !alternate ? 'no se activo el buffer alternativo'
      : (tabChanged ? 'Ctrl+Tab cambia de pestana con la TUI activa' : 'Ctrl+Tab NO responde con la TUI activa'));

  // --- cortar lo seleccionado en la linea que se escribe ---
  const cutTab = app.activeTab;
  const cutPane = app.activePane;
  window.adminterm.ptyInput(cutTab.id, String.fromCharCode(3));
  await sleep(500);
  window.adminterm.ptyInput(cutTab.id, 'ADMINTERMCUT');
  await sleep(1500);
  const cutBuffer = cutPane.term.buffer.active;
  const cutRow = cutBuffer.baseY + cutBuffer.cursorY;
  const clipKeep = await window.adminterm.readClipboard();
  cutPane.term.select(cutBuffer.cursorX - 3, cutRow, 3);
  const cutPicked = cutPane.term.getSelection();
  app.cutSelection(cutPane, true);
  await sleep(1000);
  const cutLine = cutPane.term.buffer.active.getLine(cutRow).translateToString(true).trim();
  const cutClip = await window.adminterm.readClipboard();
  await window.adminterm.writeClipboard(clipKeep);
  const cutOk = cutPicked === 'CUT' && cutClip === 'CUT' && /ADMINTERM$/.test(cutLine);
  add('cortar la seleccion', cutOk,
    'selecciono "' + cutPicked + '", portapapeles "' + cutClip + '", linea termina en "' + cutLine.slice(-12) + '"');
  window.adminterm.ptyInput(cutTab.id, String.fromCharCode(3));
  await sleep(400);

  // --- la barra de pestanas no se recrea al cambiar el titulo ---
  // Si se recreara, el clic para cambiar de pestana se perderia mientras una
  // CLI trabaja y cambia de titulo sin parar.
  const titleTab = app.tabs[0];
  const domBefore = document.querySelector('#tabs .tab');
  for (let i = 0; i < 6; i++) {
    titleTab.panes[0].title = 'trabajando ' + i;
    app.renderTabs();
  }
  const domAfter = document.querySelector('#tabs .tab');
  const titleShown = domAfter && domAfter.querySelector('.tab-title').textContent;
  add('la barra de pestanas no se recrea', domBefore === domAfter && /trabajando 5/.test(titleShown || ''),
    domBefore === domAfter ? 'mismo elemento tras 6 cambios de titulo, muestra "' + titleShown + '"' : 'el elemento se recreo');

  // --- la barra de pestanas se desplaza cuando no caben ---
  // Regresion real: con mas de 4 pestanas la quinta quedaba fuera de la barra
  // y no habia forma de llegar a ella salvo Ctrl+Tab.
  const tabsEl = document.getElementById('tabs');
  const savedTitles = app.tabs.map((t) => t.panes[0].title);
  const extraTabs = [];
  const longTitles = () => {
    app.tabs.forEach((t, i) => { t.panes[0].title = 'pestana con un titulo muy largo ' + (i + 1); });
    app.renderTabs();
  };
  // Primero se encogen: mientras quepan a 110 px no hay flechas.
  const fits = Math.floor((tabsEl.parentElement.clientWidth + 4) / 114);
  while (app.tabs.length < Math.min(6, fits)) extraTabs.push(await app.newTab());
  longTitles();
  await sleep(150);
  const widths = app.tabs.map((t) => Math.round(t.el.getBoundingClientRect().width));
  const shrunk = tabsEl.scrollWidth <= tabsEl.clientWidth + 1 && document.getElementById('tabs-next').hidden &&
    widths.every((w) => w >= 109 && w <= 221);
  add('las pestanas se encogen', shrunk, app.tabs.length + ' pestanas de ' + widths[0] + ' px en ' + window.innerWidth +
    ' px de ventana' + (shrunk ? ', sin flechas' : ': NO caben'));
  // Y con mas de las que caben, la barra se desplaza.
  while (app.tabs.length <= fits && app.tabs.length < 20) extraTabs.push(await app.newTab());
  longTitles();
  await sleep(150);
  const overflowed = tabsEl.scrollWidth > tabsEl.clientWidth + 1;
  const arrowsShown = !document.getElementById('tabs-next').hidden;
  const lastTab = app.tabs[app.tabs.length - 1];
  app.activateTab(lastTab);
  await sleep(300);
  const stripRect = tabsEl.getBoundingClientRect();
  const lastRect = lastTab.el.getBoundingClientRect();
  const lastVisible = lastRect.right <= stripRect.right + 1 && lastRect.left >= stripRect.left - 1;
  const scrollBefore = tabsEl.scrollLeft;
  document.getElementById('tabs-prev').click();
  await sleep(600);
  const arrowsWork = tabsEl.scrollLeft < scrollBefore;
  add('barra con muchas pestanas', overflowed && arrowsShown && lastVisible && arrowsWork,
    app.tabs.length + ' pestanas: ' + (overflowed ? 'desbordan, ' : 'NO desbordan, ') +
    (arrowsShown ? 'flechas visibles, ' : 'flechas ocultas, ') +
    (lastVisible ? 'la ultima queda a la vista' : 'la ultima queda fuera') +
    (arrowsWork ? ', la flecha desplaza' : ', la flecha NO desplaza'));

  // --- clic derecho en "+": lista de todas las pestanas ---
  document.getElementById('btn-new-tab').dispatchEvent(
    new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
  await sleep(100);
  const menuItems = document.querySelectorAll('#tab-menu .tab-menu-item');
  const menuShown = shown('tab-menu') && menuItems.length === app.tabs.length;
  const menuTarget = app.tabs[0];
  if (menuItems[0]) menuItems[0].click();
  await sleep(200);
  const menuJumped = app.activeTab === menuTarget && !shown('tab-menu');
  add('menu de pestanas abiertas', menuShown && menuJumped,
    menuShown
      ? (menuJumped ? menuItems.length + ' pestanas listadas; al pulsar una se activa y el menu se cierra'
        : 'no cambio de pestana o el menu no se cerro')
      : 'el menu no aparece o no lista todas: ' + menuItems.length + '/' + app.tabs.length);

  for (const t of extraTabs) app.destroyTab(t);
  app.tabs.forEach((t, i) => { t.panes[0].title = savedTitles[i] || t.panes[0].title; });
  app.renderTabs();
  await sleep(200);

  // --- carpeta de trabajo: la shell la anuncia y AdminTerm la recuerda ---
  const cwdPane = app.activeTab.panes[0];
  const fakeProject = 'C:\\proyectos\\demo-adminterm';
  await new Promise((r) => cwdPane.term.write(esc + ']9;9;' + fakeProject + esc + '\\', r));
  await sleep(100);
  const cwdOk = cwdPane.cwd === fakeProject;
  const recent = app.recentProjects;
  const recentOk = recent.length > 0 && recent[0].path === fakeProject;
  const snapCwd = app.layoutSnapshot().tabs.some((t) => t.panes.some((p) => p.cwd === fakeProject));
  const filtered = !app.isProjectPath('C:\\') && !app.isProjectPath('C:\\Windows\\System32') &&
    app.isProjectPath('C:\\Users\\alguien\\source\\repos\\app') &&
    app.normalizeCwd('c:/users/alguien/repo/') === 'C:\\users\\alguien\\repo';
  add('carpeta de trabajo por OSC 9;9', cwdOk && recentOk && snapCwd && filtered,
    !cwdOk ? 'el panel no la recibio: "' + cwdPane.cwd + '"'
      : !recentOk ? 'no entra en recientes'
        : !snapCwd ? 'no va a la sesion guardada'
          : !filtered ? 'el filtro de carpetas o la normalizacion fallan'
            : 'el panel la conoce, entra en recientes y en la sesion guardada; raiz y Windows se ignoran');

  const cwdEl = document.getElementById('status-cwd');
  const cwdInStatus = app.activePane !== cwdPane ||
    (!cwdEl.hidden && cwdEl.dataset.path === fakeProject && cwdEl.textContent.includes('demo-adminterm'));
  add('carpeta en barra de estado', cwdInStatus,
    cwdInStatus ? 'muestra "' + cwdEl.textContent + '" y guarda la ruta completa para copiarla'
      : 'no aparece: hidden=' + cwdEl.hidden + ' texto="' + cwdEl.textContent + '"');

  app.openRecent();
  const recentRows = document.querySelectorAll('#recent-list .recent-row');
  const recentShown = shown('recent-modal') && recentRows.length === recent.length &&
    recentRows[0].textContent.includes('demo-adminterm');
  app.closeRecent();
  app.removeRecent(fakeProject);
  add('panel de proyectos recientes', recentShown && !shown('recent-modal'),
    recentShown ? 'lista ' + recentRows.length + ' proyecto(s) con el nuevo primero, y cierra' : 'no muestra el proyecto');

  // --- cerrar pestana ---
  app.destroyTab(app.tabs[1]);
  await sleep(200);
  add('cerrar pestana', app.tabs.length === 1, 'total=' + app.tabs.length);

  // --- modo noche: horario que cruza la medianoche ---
  const at = (h, m) => new Date(2026, 0, 1, h, m);
  const nightCases = [
    [at(23, 30), '20:00', '07:00', true], [at(3, 0), '20:00', '07:00', true],
    [at(7, 0), '20:00', '07:00', false], [at(12, 0), '20:00', '07:00', false],
    [at(20, 0), '20:00', '07:00', true], [at(14, 0), '13:00', '15:00', true],
    [at(16, 0), '13:00', '15:00', false], [at(10, 0), '10:00', '10:00', false],
    [at(10, 0), 'mal', '07:00', false],
  ];
  const nightWrong = nightCases.filter(([d, s, e, want]) => app.isNightNow(d, s, e) !== want);
  add('horario del modo noche', nightWrong.length === 0,
    nightWrong.length ? 'mal: ' + nightWrong.map(([d, s, e]) => d.getHours() + ':' + d.getMinutes() + ' en ' + s + '-' + e).join(', ')
      : nightCases.length + ' casos, incluido cruzar la medianoche y horas no validas');

  // Encenderlo a mano: letra +delta, tema noche en terminal e interfaz, y
  // los ajustes guardados intactos. Apagarlo devuelve todo como estaba.
  await app.patchSettings({ nightMode: { enabled: true, start: '00:00', end: '00:01', fontDelta: 3, lineHeight: 1.5, theme: 'noche' } });
  const baseSize = app.settings.fontSize;
  const baseTheme = app.settings.theme;
  app.setNightOverride(true);
  await sleep(150);
  const nightOn = app.nightActive &&
    app.tabs.every((t) => t.term.options.fontSize === Math.min(40, baseSize + 3) && t.term.options.lineHeight === 1.5 &&
      t.term.options.theme.background === '#1b1814') &&
    document.documentElement.getAttribute('data-ui') === 'noche' &&
    app.settings.fontSize === baseSize && app.settings.theme === baseTheme &&
    !document.getElementById('status-night').hidden;
  app.setNightOverride(false);
  await sleep(150);
  const nightOff = !app.nightActive &&
    app.tabs.every((t) => t.term.options.fontSize === baseSize) &&
    document.documentElement.getAttribute('data-ui') !== 'noche' &&
    document.getElementById('status-night').hidden;
  app.setNightOverride(null);
  add('modo noche como capa', nightOn && nightOff,
    nightOn ? (nightOff ? 'letra ' + baseSize + ' -> ' + (baseSize + 3) + ', tema noche en terminal e interfaz, y vuelta atras sin tocar los ajustes'
      : 'no vuelve a como estaba') : 'no se aplica o modifica los ajustes guardados');

  // --- panel lateral: se superpone (no cambia el tamano del terminal) ---
  const sizeNow = () => app.activePane.term.cols + 'x' + app.activePane.term.rows;
  const sizeBefore = sizeNow();
  const menuBtn = document.getElementById('btn-menu');
  menuBtn.click();
  await sleep(250);
  const sideOpen = shown('side-panel') && menuBtn.getAttribute('aria-expanded') === 'true';
  const sideHas = ['btn-font-minus', 'btn-font-plus', 'shell-select', 'side-recent', 'btn-recent', 'btn-help', 'btn-settings']
    .filter((id) => !document.querySelector('#side-panel #' + id));
  const sameSize = sizeNow() === sizeBefore;
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  const escCloses = !shown('side-panel');
  menuBtn.click();
  document.getElementById('terminals').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  const outsideCloses = !shown('side-panel');
  menuBtn.click();
  document.getElementById('btn-settings').click();
  const handsOver = !shown('side-panel') && shown('settings-modal');
  app.closeSettings();
  add('panel lateral', sideOpen && !sideHas.length && sameSize && escCloses && outsideCloses && handsOver,
    JSON.stringify({ abre: sideOpen, faltan: sideHas, terminalIgual: sameSize, esc: escCloses, fuera: outsideCloses, ajustes: handsOver }));

  // --- Ctrl + rueda: un giro de 5 pasos se guarda una sola vez ---
  const zoomFrom = app.settings.fontSize;
  const writesBefore = app.settingsWrites;
  const wheel = (deltaY) => document.getElementById('terminals').dispatchEvent(
    new WheelEvent('wheel', { deltaY, ctrlKey: true, bubbles: true, cancelable: true }));
  for (let i = 0; i < 5; i++) wheel(-100);
  const labelNow = document.getElementById('font-size-label').textContent;
  await sleep(400);
  const zoomWrites = app.settingsWrites - writesBefore;
  const zoomed = app.settings.fontSize;
  for (let i = 0; i < 4; i++) wheel(10); // touchpad: cuatro toques chicos son un paso
  await sleep(400);
  const padOk = app.settings.fontSize === zoomed - 1;
  add('Ctrl + rueda', zoomed === zoomFrom + 5 && zoomWrites === 1 && labelNow === String(zoomFrom + 5) && padOk,
    'letra ' + zoomFrom + ' -> ' + zoomed + ' con ' + zoomWrites + ' guardado(s); touchpad ' + (padOk ? 'bien' : 'MAL'));
  await app.setFontSize(zoomFrom);

  // --- la fuente incluida esta cargada y es monoespaciada ---
  const bundled = [...document.fonts].filter((f) => f.family.includes('JetBrains Mono') && f.status === 'loaded');
  const ruler = document.createElement('canvas').getContext('2d');
  const charWidths = ['400', '700'].flatMap((w) => {
    ruler.font = w + ' 100px "JetBrains Mono"';
    return [...'iWmñá0│─'].map((c) => Math.round(ruler.measureText(c).width * 10) / 10);
  });
  add('fuente incluida', bundled.length >= 4 && app.fonts.includes('JetBrains Mono') && new Set(charWidths.slice(0, 6)).size === 1,
    bundled.length + ' archivos cargados, ancho de letra ' + [...new Set(charWidths)].join('/'));

  // --- iconos: cada boton de la barra lleva su SVG y el simbolo existe ---
  const toolbarBtns = [...document.querySelectorAll('#toolbar button:not([hidden]), #toolbar .tabs-scroll')]
    .filter((b) => !b.classList.contains('tab-close') && !b.classList.contains('text-btn') && !b.closest('#tabs'));
  const brokenIcons = toolbarBtns.filter((b) => {
    const use = b.querySelector('svg use');
    const ref = use && use.getAttribute('href');
    return !ref || !document.querySelector(ref);
  });
  const toolbarText = document.getElementById('toolbar').textContent;
  const emoji = /[☀-➿⬀-⯿]|[\uD83C-\uD83E][\uDC00-\uDFFF]/.test(toolbarText);
  add('iconos de la barra', brokenIcons.length === 0 && !emoji && toolbarBtns.length >= 4,
    brokenIcons.length ? 'sin icono: ' + brokenIcons.map((b) => b.id).join(', ')
      : emoji ? 'quedan emojis en la barra' : toolbarBtns.length + ' botones con su icono SVG, sin emojis');

  // --- textos con tildes: ninguna palabra tipica escrita sin ellas ---
  // Sin #terminals: lo que escriban las shells no es texto de la interfaz.
  const uiClone = document.body.cloneNode(true);
  uiClone.querySelector('#terminals').remove();
  const visible = [uiClone.textContent,
    ...[...document.querySelectorAll('[title],[aria-label],[placeholder]')]
      .map((el) => [el.title, el.getAttribute('aria-label'), el.placeholder].join(' '))].join(' ');
  const noAccent = visible.match(/\b(Pestanas?|pestanas?|Tamano|tamano|aqui|[Mm]icrofono|insertaran|[Ss]esion|ultima|linea)\b/g);
  add('textos con tildes', !noAccent, noAccent ? 'sin tilde: ' + [...new Set(noAccent)].join(', ') : 'interfaz, ayuda y ajustes revisados');

  await app.patchSettings(snapshot); // deja los ajustes como estaban
  return { checks };
})()
`;

/**
 * Con `--shot <ruta.png>` guarda una captura de la ventana. La coloca fuera
 * de la pantalla para no interrumpir lo que el usuario este haciendo.
 */
async function maybeScreenshot(win) {
  const i = process.argv.indexOf('--shot');
  if (i < 0 || !process.argv[i + 1]) return;
  const target = path.resolve(process.argv[i + 1]);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  win.setPosition(-4000, 60);
  win.setSize(1280, 800);
  win.show();
  await wait(700);

  // Algo de salida real, y con la pestana dividida, para que la captura
  // muestre la app como se usa de verdad.
  const [first] = [...sessions.values()];
  if (first) {
    first.proc.write('Get-ChildItem $env:USERPROFILE | Select-Object -First 5 Mode,Length,Name\r');
    await wait(1500);
    first.proc.write('claude --version; node --version\r');
    await wait(2000);
  }

  // El valor devuelto viaja por IPC: hay que resolver a algo clonable.
  await win.webContents.executeJavaScript("window.__adminTerm.splitActive('row').then(() => true)");
  await wait(1500);
  const second = [...sessions.values()].pop();
  if (second && second !== first) {
    second.proc.write('git -C "' + process.cwd().replace(/\\/g, '\\\\') + '" log --oneline -3\r');
    await wait(2200);
  }

  const shoot = async (file) => {
    const image = await win.webContents.capturePage();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, image.toPNG());
    console.log(`  (captura guardada en ${file})`);
  };

  fs.mkdirSync(path.dirname(target), { recursive: true });
  await shoot(target);

  // Con ocho pestanas y el panel lateral abierto, que es el uso real.
  await win.webContents.executeJavaScript(`(async () => {
    const app = window.__adminTerm;
    while (app.tabs.length < 8) await app.newTab();
    app.activateTab(app.tabs[0]);
  })()`);
  await wait(1200);
  await shoot(target.replace(/\.png$/i, '') + '-pestanas.png');
  await win.webContents.executeJavaScript('window.__adminTerm.openSidePanel()');
  await wait(500);
  await shoot(target.replace(/\.png$/i, '') + '-panel.png');
  await win.webContents.executeJavaScript('window.__adminTerm.closeSidePanel()');

  // Ultima toma: tema claro con el panel de ajustes abierto.
  await win.webContents.executeJavaScript(
    "window.__adminTerm.patchSettings({ theme: 'claro' }).then(() => window.__adminTerm.openSettings())"
  );
  await wait(900);
  await shoot(target.replace(/\.png$/i, '') + '-claro.png');
  await win.webContents.executeJavaScript(
    "window.__adminTerm.closeSettings(); window.__adminTerm.patchSettings({ theme: 'oscuro' })"
  );

  win.hide();
}

/**
 * Modo `--selftest`: arranca sin mostrar ventana, ejerce la app de punta a
 * punta, imprime el informe y sale. Valida sin abrir la GUI.
 */
function runSelfTest(win) {
  const logs = [];
  // La firma de 'console-message' cambio en Electron: soportamos ambas.
  win.webContents.on('console-message', (a, b, c) => {
    if (a && typeof a === 'object' && 'message' in a) logs.push(`  [console:${a.level}] ${a.message}`);
    else logs.push(`  [console:${b}] ${c}`);
  });

  let finished = false;
  const finish = (ok, report) => {
    if (finished) return;
    finished = true;
    console.log(report);
    if (logs.length) console.log('Mensajes del renderer:\n' + logs.join('\n'));

    // Imprescindible: los hijos del PTY heredan stdout, y si sobreviven la
    // tuberia del proceso que nos lanzo nunca se cierra.
    try {
      killAllSessions();
      stopLocalServer();
      console.log('  (sesiones PTY cerradas)');
    } catch (err) {
      console.log(`  (fallo al cerrar las sesiones PTY: ${err.message})`);
    }

    // Cerramos la ventana en vez de llamar a app.exit(): asi el propio
    // selftest ejerce el camino de cierre real de la app y comprueba que no
    // deja procesos colgados. app.exit() con la ventana viva se bloquea.
    setTimeout(() => {
      const hard = setTimeout(() => {
        console.log('  FALLO cierre de ventana....... no termino en 6s');
        process.exit(1);
      }, 6000);
      win.once('closed', () => {
        clearTimeout(hard);
        console.log(`  OK   cierre de ventana......... limpio (sesiones PTY vivas: ${sessions.size})`);
        pendingExitCode = ok && sessions.size === 0 ? 0 : 1;
        // 'window-all-closed' saldra con ese codigo; esto es solo la reserva.
        setTimeout(() => process.exit(pendingExitCode), 3000);
      });
      win.close();
    }, 400);
  };

  win.webContents.once('did-finish-load', async () => {
    try {
      const result = await win.webContents.executeJavaScript(SELFTEST_SCRIPT);
      await maybeScreenshot(win);

      // Comprobaciones que viven en el proceso principal y no en el renderer.
      const localCases = [
        ['http://127.0.0.1:8756/v1/audio/transcriptions', true],
        ['http://localhost:8756/v1/audio/transcriptions', true],
        ['http://[::1]:8756/v1/audio/transcriptions', true],
        ['https://api.openai.com/v1/audio/transcriptions', false],
        ['https://api.groq.com/openai/v1/audio/transcriptions', false],
        // Trampa: empieza por 127.0.0.1 pero es un host ajeno. Si se colase
        // como local, se enviaria audio a un tercero sin exigir API key.
        ['https://127.0.0.1.ejemplo.com/v1/audio/transcriptions', false],
      ];
      const wrong = localCases.filter(([url, expected]) => endpointIsLocal(url) !== expected);
      result.checks.push({
        name: 'endpoint local o remoto',
        ok: wrong.length === 0,
        detail: wrong.length ? 'mal clasificados: ' + wrong.map(([u]) => u).join(', ')
          : `${localCases.length} casos, incluida la trampa 127.0.0.1.ejemplo.com`,
      });

      // La integracion del prompt va en claro con -Command y sin comillas
      // dobles (una sola rompe la linea de comandos), y nunca con
      // -EncodedCommand: Kaspersky lo toma por malware y borra el .exe.
      const ps = SHELLS.find((s) => s.key === 'powershell' || s.key === 'pwsh');
      const psScript = ps ? ps.args[ps.args.indexOf('-Command') + 1] || '' : '';
      const promptOk = psScript === PS_INTEGRATION_SCRIPT && psScript.includes(']9;9;') &&
        !psScript.includes('"') && !ps.args.includes('-EncodedCommand');
      result.checks.push({
        name: 'integracion del prompt',
        ok: promptOk && ptyEnv().PROMPT.startsWith(CMD_PROMPT_PREFIX) && ptyEnv().PROMPT_COMMAND.includes(']9;9;'),
        detail: promptOk
          ? 'PowerShell (-Command en claro), cmd (PROMPT) y Git Bash (PROMPT_COMMAND) anuncian su carpeta'
          : 'el script de PowerShell lleva comillas dobles o -EncodedCommand',
      });

      // Migracion v1 -> v2: abrir como usuario normal, una sola vez.
      // v2 -> v3: letra nueva, sin volver a avisar ni tocar lo demas.
      const m1 = migrateSettings({ autoElevate: true, fontSize: 13 });
      const m2 = migrateSettings({ fontSize: 13 });
      const m3 = migrateSettings({ autoElevate: false });
      const m4 = migrateSettings({ settingsVersion: 2, autoElevate: true, fontFamily: 'Consolas', fontSize: 13, lineHeight: 1, theme: 'claro' });
      const m5 = migrateSettings({ settingsVersion: 3, fontSize: 18 });
      const migrationOk = m1.autoElevate === false && m1.pendingNotice === 'normal-por-defecto' &&
        m1.settingsVersion === SETTINGS_VERSION && m1.fontSize === DEFAULTS.fontSize &&
        m4.fontFamily === 'JetBrains Mono' && m4.fontSize === 14 && m4.lineHeight === 1.2 && m4.theme === 'claro' &&
        m4.autoElevate === true && !m4.pendingNotice && m5.fontSize === 18 &&
        m2.autoElevate === false && m2.pendingNotice === 'normal-por-defecto' &&
        m3.autoElevate === false && !m3.pendingNotice;
      result.checks.push({
        name: 'migracion de ajustes',
        ok: migrationOk,
        detail: migrationOk
          ? 'v1 con admin -> usuario normal y aviso; quien ya lo tenia apagado no recibe aviso; v2 -> letra nueva una sola vez; el resto se conserva'
          : JSON.stringify({ m1, m2, m3, m4, m5 }),
      });

      const relaunch = buildRelaunchNormalCommand();
      const target = relaunch.args[0] || '';
      const relaunchOk = /explorer\.exe$/i.test(relaunch.file) && fs.existsSync(relaunch.file) &&
        fs.existsSync(target) && relaunch.args.length === 1;
      result.checks.push({
        name: 'relanzar sin elevar',
        ok: relaunchOk,
        detail: relaunchOk ? `explorer.exe -> ${path.basename(target)}` : `${relaunch.file} ${relaunch.args.join(' ')}`,
      });

      const python = findPython();
      result.checks.push({
        name: 'python para Whisper',
        ok: !!python,
        detail: python || 'no encontrado (el dictado local no arrancaria)',
      });

      const script = whisperScriptPath();
      result.checks.push({
        name: 'servidor Whisper presente',
        ok: fs.existsSync(script),
        detail: fs.existsSync(script) ? script : `falta ${script}`,
      });

      const lines = [`  elevado........... ${elevated}`, `  shells detectadas. ${SHELLS.map((s) => s.key).join(', ')}`];
      for (const check of result.checks) {
        lines.push(`  ${check.ok ? 'OK  ' : 'FALLO'} ${check.name.padEnd(24, '.')} ${check.detail}`);
      }
      const ok = result.checks.every((c) => c.ok);
      finish(ok, [`selftest: ${ok ? 'OK' : 'FALLO'}`, ...lines].join('\n'));
    } catch (err) {
      finish(false, `selftest: FALLO al evaluar el renderer -> ${err.message}`);
    }
  });

  setTimeout(() => finish(false, 'selftest: FALLO por timeout global (90s)'), 90000);
}

/**
 * `--stt-check` ejerce el camino real del dictado sin ventana ni microfono:
 * arranca el servidor local si hace falta, transcribe y mide.
 *
 * Los parametros llegan por entorno (ADMINTERM_STT_FILE / _ENDPOINT / _MODEL /
 * _LANGUAGE) y no por argv: Electron se come parte de la linea de comandos y
 * con varios pares "--flag valor" el proceso muere antes de arrancar.
 * Los ajustes se tocan solo en memoria, no se guardan.
 */
async function runSttCheck() {
  const file = process.env.ADMINTERM_STT_FILE;
  const stt = getSettings().stt;
  if (process.env.ADMINTERM_STT_ENDPOINT) stt.endpoint = process.env.ADMINTERM_STT_ENDPOINT;
  if (process.env.ADMINTERM_STT_MODEL) stt.model = process.env.ADMINTERM_STT_MODEL;
  if (process.env.ADMINTERM_STT_LANGUAGE) stt.language = process.env.ADMINTERM_STT_LANGUAGE;

  const done = (code, ...lines) => {
    for (const line of lines) console.log(line);
    stopLocalServer();
    setTimeout(() => process.exit(code), 300);
  };

  if (!file || !fs.existsSync(file)) return done(1, `stt-check: no se encontro el audio "${file}"`);

  console.log(`stt-check: ${path.basename(file)} -> ${stt.endpoint} (modelo ${stt.model})`);
  const t0 = Date.now();
  let ready = t0;
  const result = await transcribeAudio(
    {
      bytes: fs.readFileSync(file),
      mimeType: file.toLowerCase().endsWith('.wav') ? 'audio/wav' : 'audio/webm',
      filename: path.basename(file),
    },
    (message) => {
      console.log(`  · ${message}`);
      if (/listo/i.test(message)) ready = Date.now();
    }
  );

  if (!result.ok) return done(1, `stt-check: FALLO (${result.code || 'error'}) ${result.error}`);
  return done(
    0,
    `stt-check: OK`,
    `  arranque del servidor... ${((ready - t0) / 1000).toFixed(1)}s`,
    `  transcripcion........... ${((Date.now() - ready) / 1000).toFixed(1)}s`,
    `  texto................... "${result.text}"`
  );
}

app.whenReady().then(() => {
  if (process.argv.includes('--stt-check')) return runSttCheck();
  return createWindow();
});

// Codigo con el que saldra el proceso al cerrarse la ultima ventana.
let pendingExitCode = 0;

app.on('window-all-closed', () => {
  killAllSessions();
  stopLocalServer();
  // Salida directa en lugar de app.quit(): el apagado "elegante" de Electron
  // se bloquea esperando a que ConPTY libere sus handles y la app sobrevive
  // como proceso fantasma (reproducible en la build empaquetada). No hay nada
  // que vaciar: los ajustes se escriben de forma sincrona en cada cambio.
  forceExit(pendingExitCode);
});

app.on('before-quit', killAllSessions);

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------

ipcMain.handle('app:info', () => ({
  elevated,
  uacDenied,
  // En modo prueba no se reabre ni se guarda la sesion: el resultado debe
  // depender solo del codigo, no de lo que quedara guardado del run anterior.
  selftest: SELFTEST,
  version: app.getVersion(),
  electron: process.versions.electron,
  node: process.versions.node,
  chrome: process.versions.chrome,
  shells: SHELLS.map(({ key, label }) => ({ key, label })),
  winBuild: Number((os.release().split('.')[2] || '0')) || undefined,
  defaultCwd: defaultCwd(),
  home: os.homedir(),
  windir: SYSROOT,
  userData: app.getPath('userData'),
  settingsFile: settingsPath(),
}));

ipcMain.handle('settings:get', () => getSettings());
ipcMain.handle('settings:set', (_e, patch) => saveSettings(patch));
ipcMain.handle('settings:reset', () => {
  settingsCache = null;
  try {
    fs.unlinkSync(settingsPath());
  } catch {
    /* no existia */
  }
  return getSettings();
});

ipcMain.handle('pty:create', (_e, opts) => {
  try {
    return { ok: true, ...createSession(mainWindow, opts || {}) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.on('pty:input', (_e, { id, data }) => {
  const s = sessions.get(id);
  if (s && s.alive) s.proc.write(data);
});

ipcMain.handle('pty:size', (_e, id) => {
  const s = sessions.get(id);
  return s && s.alive ? { cols: s.proc.cols, rows: s.proc.rows } : null;
});

ipcMain.on('pty:resize', (_e, { id, cols, rows }) => {
  const s = sessions.get(id);
  if (!s || !s.alive) return;
  try {
    s.proc.resize(Math.max(2, cols | 0), Math.max(1, rows | 0));
  } catch {
    /* la sesion se cerro entre medias */
  }
});

ipcMain.on('pty:kill', (_e, { id }) => killSession(id));

ipcMain.handle('dialog:openFiles', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Seleccionar archivos',
    buttonLabel: 'Insertar ruta',
    properties: ['openFile', 'multiSelections', 'dontAddToRecent'],
  });
  return res.canceled ? [] : res.filePaths;
});

ipcMain.handle('dialog:openFolder', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Seleccionar carpeta',
    properties: ['openDirectory', 'dontAddToRecent'],
  });
  return res.canceled ? [] : res.filePaths;
});

ipcMain.handle('sys:winH', () => {
  if (!IS_WIN) return { ok: false, error: 'Solo disponible en Windows.' };
  try {
    sendWinH();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('sys:relaunchElevated', () => {
  if (relaunchElevated()) {
    // Mismo motivo que arriba: app.exit() se queda colgado y dejaria este
    // proceso vivo junto al recien elevado.
    setTimeout(() => {
      killAllSessions();
      stopLocalServer();
      forceExit(0);
    }, 400);
    return { ok: true };
  }
  return { ok: false, error: 'UAC cancelado o bloqueado por política del sistema.' };
});

ipcMain.handle('sys:relaunchNormal', () => {
  // La instancia nueva leera los ajustes al arrancar: si siguiera con
  // autoElevate se volveria a elevar sola.
  saveSettings({ autoElevate: false });
  if (relaunchNormal()) {
    // Margen para que el Explorador lance la nueva antes de cerrar esta.
    setTimeout(() => {
      killAllSessions();
      stopLocalServer();
      forceExit(0);
    }, 1500);
    return { ok: true };
  }
  return { ok: false, error: 'No se pudo pedir al Explorador que abra AdminTerm como usuario normal.' };
});

ipcMain.handle('sys:applyHotkey', () => applyGlobalHotkey());

ipcMain.handle('sys:openExternal', (_e, url) => {
  if (/^https?:/i.test(url)) shell.openExternal(url);
});

// El modulo `clipboard` del renderer esta deprecado, asi que vive aqui.
ipcMain.handle('clipboard:read', () => clipboard.readText());
ipcMain.handle('clipboard:write', (_e, text) => clipboard.writeText(String(text ?? '')));

/**
 * Transcribe un audio. Camino unico para el microfono, el boton "Probar" y el
 * diagnostico `--stt-check`, para que los tres ejerzan exactamente lo mismo.
 */
async function transcribeAudio({ bytes, mimeType, filename }, notify = () => {}) {
  const stt = getSettings().stt;
  const isLocal = endpointIsLocal(stt.endpoint);

  // Con servidor local no hace falta credencial; con uno remoto, si.
  if (!stt.apiKey && !isLocal) {
    return { ok: false, code: 'NO_KEY', error: 'Falta la API key de transcripción en Ajustes.' };
  }

  if (isLocal) {
    const ready = await ensureLocalServer(stt.endpoint, notify);
    if (!ready.ok) return { ok: false, code: 'LOCAL_SERVER', error: ready.error };
  }

  try {
    const form = new FormData();
    form.append('file', new Blob([bytes], { type: mimeType || 'audio/webm' }), filename || 'audio.webm');
    form.append('model', stt.model || 'whisper-1');
    if (stt.language) form.append('language', stt.language);
    form.append('response_format', 'json');

    const res = await fetch(stt.endpoint, {
      method: 'POST',
      headers: stt.apiKey ? { Authorization: `Bearer ${stt.apiKey}` } : {},
      body: form,
      // Un audio largo en CPU puede tardar; sin tope, un cuelgue seria eterno.
      signal: AbortSignal.timeout(180000),
    });

    const raw = await res.text();
    if (!res.ok) {
      let detail = raw.slice(0, 400);
      try {
        detail = JSON.parse(raw).error?.message || detail;
      } catch {
        /* respuesta no JSON */
      }
      return { ok: false, error: `HTTP ${res.status}: ${detail}` };
    }

    let text = raw.trim();
    try {
      const json = JSON.parse(raw);
      text = (json.text ?? json.transcript ?? '').trim();
    } catch {
      /* algunos endpoints devuelven texto plano */
    }
    return { ok: true, text };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

ipcMain.handle('stt:transcribe', (_e, payload) =>
  transcribeAudio(payload, (message) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('stt:status', message);
  })
);
