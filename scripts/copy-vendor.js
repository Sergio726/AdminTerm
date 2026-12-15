// Copia los builds UMD de xterm y sus addons a src/renderer/vendor.
// Asi el renderer los carga con <script src="..."> sin necesitar un bundler.
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const dest = path.join(root, 'src', 'renderer', 'vendor');

const FILES = [
  ['@xterm/xterm/lib/xterm.js', 'xterm.js'],
  ['@xterm/xterm/css/xterm.css', 'xterm.css'],
  ['@xterm/addon-fit/lib/addon-fit.js', 'addon-fit.js'],
  ['@xterm/addon-search/lib/addon-search.js', 'addon-search.js'],
  ['@xterm/addon-unicode11/lib/addon-unicode11.js', 'addon-unicode11.js'],
  ['@xterm/addon-web-links/lib/addon-web-links.js', 'addon-web-links.js'],
  ['@xterm/addon-webgl/lib/addon-webgl.js', 'addon-webgl.js'],
];

// JetBrains Mono (licencia OFL, que pide distribuirla con su texto). Solo los
// grosores que ofrece Ajustes y los alfabetos latinos.
const FONT_PKG = '@fontsource/jetbrains-mono';
for (const weight of [300, 400, 500, 600, 700]) {
  for (const subset of ['latin', 'latin-ext']) {
    const file = `jetbrains-mono-${subset}-${weight}-normal.woff2`;
    FILES.push([`${FONT_PKG}/files/${file}`, `fonts/${file}`]);
  }
}
FILES.push([`${FONT_PKG}/LICENSE`, 'fonts/LICENSE-JetBrainsMono.txt']);

fs.mkdirSync(path.join(dest, 'fonts'), { recursive: true });

let copied = 0;
const missing = [];
for (const [rel, out] of FILES) {
  const src = path.join(root, 'node_modules', ...rel.split('/'));
  if (!fs.existsSync(src)) {
    missing.push(rel);
    continue;
  }
  fs.copyFileSync(src, path.join(dest, out));
  copied++;
}

console.log(`[vendor] ${copied}/${FILES.length} archivos copiados en ${dest}`);

// --- iconos ------------------------------------------------------------------
//
// Codicons (los de VS Code, CC BY 4.0) en un sprite SVG. Se copian solo los que
// usa la interfaz. Va como script y no como <use href="icons.svg#..."> porque
// la pagina se carga desde file:// y ahi las referencias a un SVG externo no
// son fiables; el script mete el sprite en linea al arrancar.
const ICONS = [
  'add', 'menu', 'attach', 'mic', 'mic-filled',
  'history', 'question', 'settings-gear', 'chevron-left', 'chevron-right',
  'arrow-up', 'arrow-down', 'close', 'cloud-upload', 'color-mode',
];
const iconDir = path.join(root, 'node_modules', '@vscode', 'codicons', 'src', 'icons');
const symbols = [];
for (const name of ICONS) {
  const file = path.join(iconDir, `${name}.svg`);
  if (!fs.existsSync(file)) {
    missing.push(`@vscode/codicons/src/icons/${name}.svg`);
    continue;
  }
  const svg = fs.readFileSync(file, 'utf8');
  const viewBox = (/viewBox="([^"]+)"/.exec(svg) || [])[1] || '0 0 16 16';
  const inner = svg.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
  symbols.push(`<symbol id="i-${name}" viewBox="${viewBox}">${inner}</symbol>`);
}
const sprite = `<svg xmlns="http://www.w3.org/2000/svg" style="display:none">${symbols.join('')}</svg>`;
fs.writeFileSync(
  path.join(dest, 'icons.js'),
  '// Generado por scripts/copy-vendor.js a partir de @vscode/codicons (CC BY 4.0).\n' +
    `document.body.insertAdjacentHTML('afterbegin', ${JSON.stringify(sprite)});\n`
);
console.log(`[vendor] ${symbols.length}/${ICONS.length} iconos en icons.js`);

if (missing.length) {
  console.warn('[vendor] No encontrados (revisa npm install):\n  - ' + missing.join('\n  - '));
  process.exitCode = 1;
}
