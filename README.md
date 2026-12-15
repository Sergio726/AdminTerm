# AdminTerm

Terminal de escritorio mínima para Windows: abre una shell como **usuario normal o
administrador** (se cambia con un clic), con tipografía monoespaciada legible,
**modo noche**, **dictado por micrófono** y
**carga de archivos** por botón o arrastrar-y-soltar. Pensada para trabajar con
Claude Code y Codex CLI durante horas sin cansar la vista.

No es un reemplazo de Windows Terminal: es una ventana única y directa al shell,
sin paneles, perfiles ni configuración pesada.

---

## Instalación

```bash
cd C:\Users\Sebastian\source\repos\AdminTerm
npm install
```

`npm install` descarga Electron, copia los assets de xterm a `src/renderer/vendor/`
y genera el icono.

## Uso

| Cómo | Comando |
| --- | --- |
| Arranque normal | `npm start` o doble clic en `Iniciar-AdminTerm.bat` |
| Forzar que no pida administrador | `npm run start:normal` |
| Comprobar que todo funciona | `npm run selftest` (60 comprobaciones, sin abrir ventana) |
| Comprobar que al cerrar no queda nada vivo | `npm run test:cierre` (abre una ventana unos segundos) |
| Acceso directo en Escritorio + Inicio | `powershell -ExecutionPolicy Bypass -File Crear-acceso-directo.ps1` |
| Generar un `.exe` distribuible | `npm run build` (portable) o `npm run dist` (instalador) |

`npm run build` deja un ejecutable autocontenido en
`dist\AdminTerm-portable-1.4.0.exe` (~86 MB) que funciona en cualquier Windows
x64 sin Node ni instalación.

Desde la 1.3.0 AdminTerm abre como **usuario normal**: como administrador Windows
no deja arrastrar archivos desde el Explorador y Codex se niega a funcionar. Cuando
necesites permisos, el botón **Reiniciar como admin** de la barra inferior pide UAC
y reabre las mismas pestañas; **Reiniciar como usuario normal** hace el camino
inverso (lo lanza a través del Explorador, que es la única forma de bajar de nivel
desde un proceso elevado). La insignia roja **Administrador** avisa de que estás en
ese modo. Si prefieres abrir siempre como administrador, actívalo en Ajustes →
Terminal.

Al actualizar desde una versión anterior, los ajustes se migran una vez: se apaga
la elevación automática y se muestra un aviso en el primer arranque.

---

## Lo que trae

**Terminal real.** ConPTY nativo vía `@lydell/node-pty` (binarios N-API precompilados:
no hace falta Visual Studio ni recompilar para Electron) y `xterm.js` con renderizado
WebGL. Detecta automáticamente Windows PowerShell, PowerShell 7, cmd, Git Bash y WSL.

**Legibilidad.** Tipografía, tamaño, interlineado, espaciado entre letras y grosor
configurables; detecta qué fuentes monoespaciadas tienes realmente instaladas
(JetBrains Mono, Cascadia Mono, Fira Code…). Cuatro temas (oscuro, oscuro suave,
noche y claro) y una opción para forzar contraste mínimo AA sobre los colores ANSI
que emitan las CLI. En Ajustes → Apariencia, «Restablecer» vuelve a tamaño 14 e
interlineado 1.2. La fuente por defecto, JetBrains Mono, viene incluida en la app.

**Modo noche.** Dentro del horario que elijas (por defecto de 20:00 a 07:00) suma
puntos al tamaño de letra, abre el interlineado y cambia a un tema cálido sin
blanco puro ni azules intensos. Es una capa encima de tus ajustes: al acabar el
horario todo vuelve a como estaba, y `A−`/`A+` siguen moviendo el tamaño base.
`Ctrl+Shift+N` (o clic en «Modo noche» en la barra de estado) lo enciende o apaga
a mano hasta el próximo cambio de horario. Solo cambia el terminal: botones y
barras mantienen su tamaño, como en Visual Studio.

**Micrófono.** El botón del micrófono graba localmente y envía el audio al endpoint de
transcripción que configures en Ajustes; el texto se escribe en el panel activo
(opcionalmente con Enter automático). Funciona con cualquier endpoint compatible
con la API de OpenAI:

| Proveedor | Endpoint | Modelo |
| --- | --- | --- |
| **Servidor local** | `http://127.0.0.1:8756/v1/audio/transcriptions` | `small` o `base` |
| OpenAI | `https://api.openai.com/v1/audio/transcriptions` | `whisper-1` o `gpt-4o-mini-transcribe` |
| Groq | `https://api.groq.com/openai/v1/audio/transcriptions` | `whisper-large-v3-turbo` |

### Dictado local, sin conexión y sin API key

Con el proveedor **Servidor local**, AdminTerm levanta Whisper en tu propio equipo
la primera vez que dictas y lo cierra al salir. No hace falta API key, no sale
audio de la máquina y no cuesta nada.

Requiere Python con `faster-whisper`, `fastapi`, `uvicorn` y `python-multipart`:

```bash
pip install faster-whisper fastapi uvicorn python-multipart
```

El servidor vive en [`tools/whisper-server/`](tools/whisper-server/) y también se
puede lanzar a mano con `start.bat` para depurar.

Elegir modelo en Ajustes → Micrófono → Modelo. Medido sobre un i7-8550U (portátil
de 2017, sin GPU) con 4,8 s de audio y el servidor ya caliente:

| Modelo | Latencia | Tamaño |
| --- | --- | --- |
| `base` | **1,7 s** | 141 MB |
| `small` | 4,9 s | 464 MB |

`base` es unas 3 veces más rápido; `small` acierta más con nombres propios y
jerga técnica. En una máquina moderna ambos van bastante más rápido.

**Archivos.** Botón del clip (o `Ctrl+Shift+O`) para elegir varios archivos e insertar sus
rutas absolutas entrecomilladas en el prompt — que es justo lo que Claude Code y
Codex necesitan para leerlos. También puedes arrastrar y soltar archivos sobre la
ventana.

**Paneles divididos.** Divide una pestaña a la derecha o abajo (hasta 4 paneles),
arrastra el divisor para repartir el espacio y muévete entre paneles con
`Alt`+flechas. Cada panel es una shell independiente: Claude en uno, el repo en
el otro. Los paneles anidados (dividir un panel ya dividido en el otro eje) no
están soportados; para eso, abre otra pestaña.

**Avisa cuando un agente te espera.** Si Claude Code, Codex u otra CLI se queda
pidiendo confirmación en una pestaña que no estás mirando, esa pestaña se tiñe y
parpadea hasta que la abres. Se reconoce por lo que hay en pantalla (`1. Yes`,
`[y/N]`, `Do you want to...?`, `¿Deseas continuar?` y formas parecidas), así que
funciona con cualquier CLI sin integrarse con ninguna. Se desactiva en Ajustes →
Terminal.

**Ayuda a mano.** `F1` abre una hoja con todos los atajos y, según la shell del
panel activo, los comandos que listan lo que puedes ejecutar (`Get-Command`,
`help`, `compgen -c`...). Al pulsar uno se escribe en el terminal sin ejecutarlo.

**Reabre donde lo dejaste.** Al cerrar guarda qué pestañas y paneles tenías, con
sus proporciones y en qué carpeta estaba cada uno, y los reconstruye al abrir.
También recuerda el tamaño y la posición de la ventana.

**Barra y panel lateral.** Las pestañas se reparten el ancho de la barra y se encogen
hasta 110 px; si aun así no caben, aparecen las flechas. El botón de las tres líneas
abre un panel a la derecha con el tamaño de letra, la shell de las pestañas nuevas,
los proyectos recientes, la ayuda y los ajustes. Se superpone al terminal sin cambiarle
el tamaño, y se cierra con `Esc` o con un clic fuera.

**Proyectos recientes.** Cada shell (PowerShell, cmd y Git Bash) anuncia en qué
carpeta está en cada prompt, con la misma secuencia `OSC 9;9` que usa Windows
Terminal. Con eso AdminTerm lleva una lista de las carpetas en las que has
trabajado y te la enseña al arrancar: pulsa una y se abre una pestaña ahí. La
lista está siempre en el panel lateral o con `Ctrl+Shift+R`. La carpeta del panel activo
aparece también en la barra de estado (clic para copiar la ruta); se puede quitar del
arranque en Ajustes → Sesión. Tu carpeta de usuario, la raíz de una unidad y
Windows no cuentan como proyecto.

**Muchas pestañas.** Si no caben en la barra, esta se desplaza (rueda o flechas)
y la pestaña activa siempre queda a la vista. Con clic derecho en `+` sale la
lista completa de pestañas abiertas, con su carpeta, para saltar a cualquiera.

**Atajo global.** Opcional, para traer AdminTerm al frente desde cualquier sitio
(por defecto `Control+Alt+T`, configurable).

**Pestañas**, búsqueda en el scrollback, zoom con `Ctrl`+rueda y ajustes que se
aplican en vivo a todos los paneles abiertos.

---

## Atajos

| Atajo | Acción |
| --- | --- |
| `F1` | Ayuda: atajos y comandos de la shell (también `Ctrl+Shift+H`) |
| `Ctrl+Shift+T` | Nueva pestaña |
| `Alt+Shift++` / `Alt+Shift+-` | Dividir a la derecha / abajo |
| `Alt`+flechas | Moverse entre paneles |
| `Ctrl+Shift+W` | Cerrar el panel activo (o la pestaña si es el último) |
| `Ctrl+Tab` / `Ctrl+1..9` | Cambiar de pestaña |
| Clic derecho en `+` | Lista de todas las pestañas abiertas |
| `Ctrl+Shift+R` | Proyectos recientes |
| `Ctrl+Shift+C` | Copiar (`Ctrl+C` queda libre para las CLI) |
| `Ctrl+V` / `Ctrl+Shift+V` | Pegar |
| `Ctrl+X` / `Supr` | Cortar o borrar lo seleccionado con el ratón |
| `Ctrl+Shift+F` | Buscar |
| `Ctrl+Shift+M` | Micrófono |
| `Ctrl+Shift+O` | Insertar rutas de archivos |
| `Ctrl+Shift+N` | Encender o apagar el modo noche |
| `Ctrl` `+` / `-` / `0` o `Ctrl` + rueda | Tamaño de letra |
| `Ctrl+,` | Ajustes |
| Clic derecho | Copia la selección, o pega si no hay selección |

Seleccionar con el ratón y pulsar `Ctrl+X` o `Supr` corta o borra lo
seleccionado, pero solo si cae en la línea que estás escribiendo: el resto de la
pantalla es salida ya impresa, no un documento editable. Sin nada seleccionado
ambas teclas llegan intactas a lo que corras dentro (en nano, `Ctrl+X` sigue
siendo salir).

`Ctrl+V` lo atiende AdminTerm y no llega a lo que corras dentro. Es a propósito:
si se dejara pasar, PSReadLine (que también tiene `Ctrl+V` = pegar) pegaría por
su cuenta y el texto entraría dos veces.

---

## Limitaciones de Windows en modo administrador

Vienen de UIPI, el mecanismo que impide que un proceso de integridad media
manipule una ventana elevada, y de que todo lo que corre dentro hereda la
elevación. No son fallos de AdminTerm, y desaparecen como usuario normal:

1. **Arrastrar y soltar desde el Explorador no funciona con la ventana elevada.**
   El Explorador corre en integridad media y Windows bloquea el drop sin generar
   ningún evento. Usa el botón del clip (`Ctrl+Shift+O`) o vuelve a usuario normal.
2. **El dictado nativo de Windows (`Win+H`) no escribe en la ventana elevada**, por
   la misma razón. Por eso el micrófono de AdminTerm graba y transcribe por su
   cuenta en vez de depender de `Win+H`: así sí funciona con permisos de admin.
3. **Codex se niega a correr como administrador.** Abre AdminTerm como usuario
   normal para usarlo.

## Diagnóstico

| Flag | Para qué sirve |
| --- | --- |
| `--selftest` | Arranca sin ventana, ejerce la app de punta a punta (PTY, pestañas, ajustes en vivo, temas, rutas, portapapeles, cierre) e imprime un informe. Sale con código 0 si todo pasa. |
| `--shot ruta.png` | Guarda capturas de la interfaz (tema oscuro y claro) sin mostrar la ventana. Se combina con `--selftest`. |
| `--print-elevate-command` | Imprime el comando PowerShell exacto que se usa para pedir UAC y sale. Útil si la elevación falla. |
| `--print-relaunch-normal-command` | Imprime cómo se relanza sin elevación (a través de `explorer.exe`) y sale. |
| `--no-elevate` | Arranca sin pedir permisos de administrador. |

```bash
node_modules\electron\dist\electron.exe . --no-elevate --selftest
```

## Mejoras pendientes

Ideas evaluadas y no implementadas están en
[`docs/MEJORAS-PENDIENTES.md`](docs/MEJORAS-PENDIENTES.md), con las mediciones
y decisiones ya tomadas: autocompletado al escribir, transcripción local sin
nube y paneles anidados.

## Seguridad

En modo administrador todo lo que escribas se ejecuta con permisos completos
sobre el sistema: úsalo solo cuando haga falta. La API key de transcripción se guarda en
texto plano en `%APPDATA%\AdminTerm\settings.json`, igual que hacen la mayoría de
clientes de escritorio; usa una key con el menor alcance posible.

## Créditos

Los iconos de la interfaz son [Codicons](https://github.com/microsoft/vscode-codicons)
de Microsoft, bajo licencia [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
`npm install` copia solo los que se usan a `src/renderer/vendor/icons.js`.

La fuente [JetBrains Mono](https://www.jetbrains.com/lp/mono/) se distribuye con la app
bajo licencia [OFL 1.1](https://openfontlicense.org/).
