# Plan de implementación: mejoras de interfaz y modo de privilegios

**Fecha:** 2026-11-10 · **Versión de partida:** 1.2.0 (`main`, commit `c1045cc`) · **Versión objetivo:** 1.3.0 (fase 1) y 1.4.0 (fase 2)

> **Estado (2026-11-10, rama `mejoras/interfaz-1.3`, versión 1.3.0):**
> fase 1 completa (1.1 a 1.7) y fase 2.1 pasos 1–2 hechos; selftest con 58
> comprobaciones en verde.
>
> - **2.1 Caja de texto:** reproducido con Claude Code dentro de AdminTerm
>   pasando la letra de 13 a 18: el PTY se reajusta (142×41 → 104×29) y Claude
>   Code redibuja su caja a la nueva medida. Se añadió la comprobación «letra
>   mayor reajusta PTY» y ya no se avisa al PTY si el tamaño no cambió. El paso 3
>   (ConPTY moderno) **no es viable con `@lydell/node-pty` 1.1.0**: no trae
>   `conpty.dll`/`OpenConsole.exe` ni la opción `useConptyDll`. Queda pendiente
>   de una captura del fallo tal como lo ve el usuario.
> - **2.2 Pestañas de administrador:** no implementado; ver
>   `MEJORAS-PENDIENTES.md`. El cambio rápido de la tarea 1.2 cubre el uso diario.
> - **Sin verificar:** «Reiniciar como usuario normal» desde una ventana
>   realmente elevada (requiere aceptar el UAC) y el comportamiento con
>   Kaspersky.

Este plan recoge el análisis de interfaz hecho el 2026-11-10 y lo convierte en
tareas concretas, con archivos, criterios de aceptación y pruebas. Se trabaja
en una rama nueva (`mejoras/interfaz-1.3`) creada desde `main`.

---

## 0. Diagnóstico de partida

| # | Problema que nota el usuario | Causa encontrada | Estado |
| --- | --- | --- | --- |
| 1 | No se pueden arrastrar archivos | La ventana corre **elevada**. Windows (UIPI) bloquea el arrastre desde el Explorador, que corre como usuario normal, hacia una ventana de administrador. El evento `drop` nunca llega a `renderer.js`, así que tampoco sale el aviso de error. | Confirmado |
| 2 | Codex no funciona dentro de AdminTerm | Toda shell hija hereda el nivel de integridad alto de la ventana, y Codex se niega a correr como administrador. | Confirmado |
| 3 | No se puede entrar como usuario común | `settings.json` tiene `autoElevate: true` y `main.js:172` se relanza con UAC en cada arranque. Solo existe el botón «Reiniciar como admin», no el contrario, y desde un proceso elevado `Start-Process` vuelve a lanzar elevado. | Confirmado |
| 4 | La letra cansa por la noche | Ajustes actuales: `fontSize: 13` y `lineHeight: 1` (por defecto: 15 y 1.35). No hay un tema pensado para la noche ni cambio automático por horario. | Confirmado |
| 5 | La caja de texto (Claude Code / Codex) no se ajusta | **Sin reproducir todavía.** Hay dos causas probables: (a) `fitPane()` llama a `api.ptyResize()` en **cada** evento de `ResizeObserver`, aunque las filas y columnas no hayan cambiado, y cada aviso hace que la TUI se redibuje; (b) se usa el ConPTY que trae Windows 11 23H2, con fallos conocidos de redibujado, y no una versión más nueva como la que incluyen VS Code y Windows Terminal. | Por reproducir |
| 6 | Íconos viejos y genéricos | Son emojis y caracteres Unicode (📎 🎤 🕘 ⚙ ◨ ⬓ ‹ ›). Los dibuja la fuente de emojis del sistema: a color, con otro estilo y distintos según la versión de Windows. | Confirmado |
| 7 | Textos sin tildes ni eñes | Unas 76 cadenas visibles escritas en ASCII («Pestanas», «Tamano», «aqui», «Microfono»…). | Confirmado |

**Descartado a propósito:** zoom de toda la interfaz. Igual que en Visual
Studio, el tamaño de letra cambia solo el terminal; botones y barras se quedan
fijos. AdminTerm ya funciona así y se mantiene.

**Restricciones que hay que respetar en todo el plan:**

- **Kaspersky:** nada que lance la app puede usar `-EncodedCommand` ni
  `-ExecutionPolicy Bypass`. El script de integración del prompt
  (`PS_INTEGRATION_SCRIPT` en `main.js`) va en texto claro, sin comillas dobles
  y **en ASCII**: no se le ponen tildes en la pasada de textos.
- **Selftest:** `npm run selftest` debe seguir en verde (hoy 48 comprobaciones)
  y cada tarea suma las suyas.
- **Ajustes existentes:** cambiar `DEFAULTS` no cambia los ajustes ya
  guardados. Cualquier cambio de comportamiento para usuarios existentes va
  con una **migración versionada** (ver 1.1).

---

## Fase 1 — versión 1.3.0

Orden recomendado: 1.1 → 1.2 → 1.3 → 1.4 → 1.5 → 1.6 → 1.7. Las tareas 1.1 y
1.2 resuelven por sí solas los problemas 1, 2 y 3.

### 1.1 Usuario normal por defecto + migración de ajustes

**Archivos:** `src/main.js`

- `DEFAULTS.autoElevate` pasa a `false`.
- Nuevo campo `settingsVersion`. Al cargar los ajustes, si es menor que 2:
  poner `autoElevate: false` una sola vez, guardar `settingsVersion: 2` y
  marcar un aviso para el primer arranque: «AdminTerm ahora abre como usuario
  normal. Puedes volver a abrirla como administrador desde la barra de estado».
- La comprobación de `main.js:172` no cambia: si `autoElevate` es `false`, no
  se relanza.

**Aceptación:** con los ajustes actuales del usuario (`autoElevate: true`), el
primer arranque de la 1.3.0 abre sin UAC, muestra el aviso una vez y en los
siguientes arranques no lo vuelve a mostrar.

**Selftest:** migración de un `settings.json` v1 con `autoElevate: true` →
queda en `false` y `settingsVersion: 2`; un v2 con `autoElevate: true` elegido
por el usuario **no** se toca.

### 1.2 Cambiar entre usuario normal y administrador

**Archivos:** `src/main.js`, `src/preload.js`, `src/renderer/renderer.js`

- Nueva función `relaunchNormal()` en `main.js`. Un proceso elevado no puede
  bajar de nivel con `Start-Process`; se lanza a través del Explorador, que
  corre como usuario normal: `explorer.exe "<ruta del exe>"`.
  - Antes de relanzar, guardar `autoElevate: false` y la sesión
    (pestañas y carpetas), para que la ventana nueva la restaure.
  - `explorer.exe` no reenvía argumentos. En la app empaquetada no hacen falta;
    en modo desarrollo (`electron.exe <ruta>`) se crea un `.lnk` temporal en
    la carpeta de datos de la app y se lanza ese acceso directo.
  - Validar con Kaspersky activo que este arranque no dispara alertas.
- IPC `sys:relaunchNormal` + `api.relaunchNormal()` en `preload.js`.
- Barra de estado (`updateStatus()`, `renderer.js:364`):
  - Elevado: insignia roja **Administrador** + botón «Reiniciar como usuario normal».
  - Normal: insignia neutra **Usuario normal** + botón «Reiniciar como admin»
    (ya existe).
- Al relanzar elevado desde el botón, preguntar si se quiere que sea el modo
  por defecto (`autoElevate: true`) o solo esta vez.
- Si se cancela el UAC, la app sigue abierta como está y muestra un aviso.

**Aceptación:** desde una ventana elevada, un clic deja una ventana normal con
las mismas pestañas; el arrastre de archivos funciona y `codex` arranca.

**Selftest:** `--print-relaunch-normal-command` (igual que el existente
`--print-elevate-command`) para comprobar el entrecomillado de rutas con
espacios sin lanzar nada.

### 1.3 Aviso de arrastre en modo administrador

**Archivos:** `src/renderer/renderer.js`, `src/renderer/index.html`

- El arrastre bloqueado no genera ningún evento, así que no se puede detectar
  en el momento. En su lugar:
  - Con la ventana elevada, el tooltip del botón Archivos dice «Arrastrar
    archivos no funciona en modo administrador: usa este botón
    (Ctrl+Shift+O)».
  - La primera vez de cada sesión elevada, un aviso breve con el mismo texto.

**Aceptación:** abriendo como administrador se ve el aviso una vez por sesión;
como usuario normal no aparece.

### 1.4 Modo noche programado

**Archivos:** `src/main.js` (DEFAULTS), `src/renderer/renderer.js`,
`src/renderer/index.html` (Ajustes), `src/renderer/styles.css`

- Ajustes nuevos:

  ```js
  nightMode: {
    enabled: true,
    start: '20:00',      // hora local
    end: '07:00',        // puede cruzar la medianoche
    fontDelta: 2,        // puntos que se suman al tamaño de letra
    lineHeight: 1.4,
    theme: 'noche',
  }
  ```

- Tema nuevo `noche` en `THEMES`: fondo cálido oscuro (ej. `#1a1714`), texto
  crema (ej. `#e6dccb`), sin blanco puro y con los azules desaturados. Mantener
  `minimumContrastRatio` en 4.5 para que el texto siga cumpliendo contraste AA.
  Ajustar también `data-ui` y las variables CSS de la interfaz para que la
  barra de herramientas no quede azulada sobre un terminal cálido.
- El modo noche es una **capa encima de los ajustes**, no los sobrescribe:
  `effectiveSettings()` = ajustes del usuario + modificaciones del modo noche si
  está activo. Al terminar el horario se vuelve exactamente a lo de antes, y
  A−/A+ siguen funcionando sobre el tamaño base.
- Comprobación cada minuto (`setInterval` de 60 s) y al volver el foco a la
  ventana. Al entrar o salir del horario: `applySettings()`, que ya reajusta
  los paneles con `fitPane`.
- Atajo para activarlo o desactivarlo a mano hasta el próximo cambio de horario
  (comprobar antes que no choque con los atajos actuales ni con los de
  Claude Code o Codex). Indicador «Noche» en la barra de estado.
- Sección nueva en Ajustes → Apariencia: activar, horario, puntos extra,
  interlineado y tema.
- **Interlineado actual:** no se cambia en silencio. En Ajustes, junto al
  interlineado, un botón «Restablecer lectura» que vuelve a tamaño 15 e
  interlineado 1.35. Al usuario se le recomienda 1.3–1.4.

**Aceptación:** con el reloj dentro del horario, al abrir la app la letra es 2
puntos mayor, el interlineado es 1.4 y el tema es `noche`; fuera de horario
todo vuelve a los ajustes base sin reiniciar.

**Selftest:** función pura `isNightNow(now, start, end)` con casos que cruzan la
medianoche (20:00–07:00 a las 23:30, 03:00, 07:00 y 12:00) y comprobación de que
`effectiveSettings()` no modifica el objeto `settings`.

### 1.5 Íconos nuevos (Codicons)

**Archivos:** `package.json`, `scripts/copy-vendor.js`,
`src/renderer/index.html`, `src/renderer/renderer.js`,
`src/renderer/styles.css`, `README.md`

- Añadir `@vscode/codicons` como `devDependency`. `copy-vendor.js` copia **solo
  los SVG que se usan** y genera un sprite (`<symbol id="i-mic">…`).
- Cómo se inserta: la página se carga desde `file://`, y `<use
  href="vendor/icons.svg#…">` hacia un archivo externo puede fallar ahí.
  Opción preferida: el sprite se inserta **en línea** en el `<body>` al
  arrancar (generado como `vendor/icons.js`, que la CSP permite porque es
  `script-src 'self'`). Verificar en la app empaquetada, no solo con
  `npm start`.
- Los íconos usan `fill: currentColor`, tamaño 16 px y heredan el color del
  tema (oscuro, claro y noche).
- Correspondencia (comprobar cada nombre en el paquete instalado antes de
  generar el sprite):

  | Elemento | Ahora | Codicon |
  | --- | --- | --- |
  | Nueva pestaña | `+` | `add` |
  | Dividir a la derecha | ◨ | `split-horizontal` |
  | Dividir abajo | ⬓ | `split-vertical` |
  | Archivos | 📎 | `attach` (o `file-add`) |
  | Micrófono / grabando | 🎤 | `mic` / `mic-filled` |
  | Proyectos recientes | 🕘 | `history` |
  | Ayuda | `?` | `question` |
  | Ajustes | ⚙ | `settings-gear` |
  | Desplazar pestañas | ‹ › | `chevron-left` / `chevron-right` |
  | Buscar anterior / siguiente / cerrar | ↑ ↓ × | `arrow-up` / `arrow-down` / `close` |
  | Cerrar pestaña | × | `close` |
  | Capa de soltar archivos | 📁 | `cloud-upload` o `files` |
  | Reducir / aumentar letra | A− / A+ | Se mantiene el texto «A− / A+» con la fuente de la interfaz (Codicons no tiene un equivalente claro); revisar si existe `text-size`. |

- Barra de herramientas: todos los botones pasan a ser **solo ícono** con
  tooltip y `aria-label`; desaparecen las etiquetas «Archivos» y «Micro» para
  que el criterio sea uniforme. El micrófono en grabación se marca con
  `mic-filled` y color de acento.
- Atribución CC BY 4.0 en el README (sección de créditos).

**Aceptación:** ningún emoji en la interfaz; los íconos se ven iguales en los
tres temas y en la app empaquetada.

**Selftest:** cada botón de la barra contiene un `<svg>` con su `<use>`
resuelto (el `<symbol>` existe en el documento).

### 1.6 Tildes y eñes en todos los textos visibles

**Archivos:** `src/renderer/index.html`, `src/renderer/renderer.js`,
`src/main.js` (diálogos y avisos)

- Pasada sobre las ~76 cadenas visibles: títulos, tooltips, `aria-label`,
  avisos (`toast`), Ajustes, Ayuda F1, diálogos de cierre y mensajes de error.
- **No tocar:** comentarios del código (no hace falta), identificadores,
  y sobre todo `PS_INTEGRATION_SCRIPT` y cualquier línea de comandos de
  PowerShell, que deben seguir en ASCII.
- Confirmar que los archivos se guardan en UTF-8 (`index.html` ya declara
  `charset="utf-8"`).
- Corregir de paso el `15` fijo de `#font-size-label` en `index.html`: dejarlo
  vacío y que lo rellene `updateStatus()`.

**Aceptación:** búsqueda de las palabras típicas sin tilde
(`Pestana`, `Tamano`, `aqui`, `Microfono`, `insertaran`, `Ajustes de la
pestana`…) en textos visibles → cero resultados.

**Selftest:** si alguna comprobación existente busca un texto por su versión
sin tildes, actualizarla.

### 1.7 Barra de estado: carpeta actual

**Archivos:** `src/renderer/renderer.js`, `src/renderer/styles.css`

- Mostrar en la barra de estado la carpeta del panel activo, que ya se conoce
  por OSC 9;9 (`pane.cwd`, `renderer.js:994`). Ruta abreviada (`~\…\repo`
  con la ruta completa en el tooltip); clic para copiarla.
- Si la shell no anuncia la carpeta (cmd, WSL), no se muestra nada.

**Aceptación:** al hacer `cd` en PowerShell, la barra cambia en el siguiente
prompt.

### Cierre de la fase 1

1. `npm run selftest` en verde, con las comprobaciones nuevas.
2. Prueba manual con Kaspersky activo: arranque normal, relanzar como admin,
   relanzar como usuario normal, arrastrar un archivo, `codex` en una pestaña,
   modo noche cambiando la hora del horario a la hora actual.
3. Subir versión a 1.3.0, actualizar README (tabla de uso, número de
   comprobaciones del selftest, créditos de Codicons) y `MEJORAS-PENDIENTES.md`.
4. Compilar el instalador (`npm run dist`, la instalación actual está en
   `AppData\Local\Programs\AdminTerm`) en una carpeta `distN` nueva si la app
   está abierta, instalar y verificar con
   `AdminTerm.exe --no-elevate --selftest`.

---

## Fase 2 — versión 1.4.0

### 2.1 Caja de texto de Claude Code y Codex

**Paso 1 — reproducir (bloquea el resto).** Falta saber en qué momento se
descuadra: al redimensionar la ventana, al dividir paneles, al cambiar el
tamaño de letra o al escribir varias líneas. Instrumentar con un modo de
depuración que registre cada `pty:resize` (cols×rows, origen, hora) y grabar
el fallo.

**Paso 2 — arreglo seguro, independiente de la causa:**

- `fitPane()` (`renderer.js:390`): solo llamar a `api.ptyResize()` si
  `cols` o `rows` cambiaron respecto del último valor enviado. Hoy se avisa al
  PTY en cada evento del `ResizeObserver`, y cada aviso obliga a la TUI a
  redibujarse entera.
- Durante un arrastre continuo (divisor de paneles, borde de ventana), enviar
  el tamaño al **terminar** el arrastre o con un debounce más largo (~150 ms)
  en vez de los 40 ms actuales.

**Paso 3 — si persiste: ConPTY moderno (investigación).** VS Code y Windows
Terminal no usan el ConPTY de Windows sino una versión propia
(`conpty.dll` + `OpenConsole.exe`), con muchos arreglos de redibujado. En la
app instalada no aparece la opción `useConptyDll`, así que hay que comprobar si
`@lydell/node-pty` 1.1.0 la soporta o si habría que pasar a `node-pty` oficial
con binarios precompilados. Incluye revisar que `electron-builder` empaquete
esos binarios (ya pasó con `@lydell/node-pty-win32-x64`) y que Kaspersky no los
marque.

**Aceptación:** el escenario que reproducía el fallo deja de hacerlo, y
redimensionar la ventana con Claude Code abierto no duplica ni descoloca el
cuadro de entrada.

### 2.2 Pestañas de administrador dentro de una ventana normal

**Objetivo:** la ventana corre siempre como usuario normal (arrastre y Codex
funcionan) y solo las pestañas que lo necesitan corren elevadas, marcadas en
rojo. Windows 11 trae `sudo` desde la versión 24H2, pero este equipo tiene la
23H2 (compilación 22631), así que hay que resolverlo dentro de la app.

**Diseño propuesto:**

- Un proceso auxiliar elevado (`src/broker.js`) que se lanza con UAC la
  primera vez que se abre una pestaña de administrador, ejecutando el propio
  `AdminTerm.exe` con `ELECTRON_RUN_AS_NODE=1`. Carga `node-pty` y aloja ahí
  las sesiones elevadas.
- Comunicación con la ventana por una tubería con nombre (named pipe) y un
  protocolo de líneas JSON: `spawn`, `input`, `resize`, `kill` → `data`, `exit`.
  `main.js` trata esas sesiones igual que las locales, de modo que el renderer
  no cambia salvo por la marca de la pestaña.
- El auxiliar se cierra solo al cerrar la última pestaña de administrador o la
  ventana.
- Menú del botón «+» (ya existe con clic derecho): «Nueva pestaña como
  administrador», con su atajo.

**Riesgo principal — seguridad:** un proceso elevado que acepta órdenes por
una tubería es una puerta para saltarse UAC si cualquier programa del usuario
puede conectarse. Requisitos mínimos antes de darlo por bueno:

- Tubería con nombre aleatorio, una sola conexión aceptada y lista de control
  de acceso restringida.
- Comprobar que el cliente es el proceso de AdminTerm que lo lanzó (PID del
  cliente de la tubería), lo que probablemente exige código nativo o un
  módulo adicional.
- Revisión de seguridad del diseño (`/security-review`) antes de mezclar.

Si estas garantías no se pueden dar con un esfuerzo razonable, la
alternativa es mantener el modelo actual (toda la ventana elevada o toda
normal) con el cambio rápido de la tarea 1.2, que ya cubre el uso diario.

**Otros riesgos:** Kaspersky puede desconfiar de un proceso elevado sin
ventana que lanza shells; probarlo antes de invertir en el resto.

---

## Resumen de esfuerzo

| Tarea | Esfuerzo estimado | Resuelve |
| --- | --- | --- |
| 1.1 Usuario normal por defecto | 0,5 día | 1, 2, 3 |
| 1.2 Cambiar entre normal y admin | 1 día | 3 |
| 1.3 Aviso de arrastre en modo admin | 0,25 día | 1 |
| 1.4 Modo noche programado | 1,5 días | 4 |
| 1.5 Íconos Codicons | 1 día | 6 |
| 1.6 Tildes y eñes | 0,5 día | 7 |
| 1.7 Carpeta en la barra de estado | 0,25 día | — |
| Cierre fase 1 (pruebas, compilación) | 0,5 día | — |
| 2.1 Caja de texto | 0,5 día (pasos 1–2) + investigación del paso 3 | 5 |
| 2.2 Pestañas de administrador | 3–5 días, sujeto a la revisión de seguridad | 1, 2, 3 de forma definitiva |

**Fase 1:** unos 5 días de trabajo. **Fase 2:** depende de lo que muestre la
reproducción (2.1) y de la revisión de seguridad (2.2).
