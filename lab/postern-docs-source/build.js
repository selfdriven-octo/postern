// node build.js  ->  dist/postern-docs.html (standalone, strict CSP) and dist/artifact/index.html
const fs = require('fs'), path = require('path'), crypto = require('crypto'), esbuild = require('esbuild')
const read = f => fs.readFileSync(path.join(__dirname, f), 'utf8'), b64 = f => fs.readFileSync(path.join(__dirname, 'node_modules', f)).toString('base64')
const sha = s => "'sha256-" + crypto.createHash('sha256').update(s, 'utf8').digest('base64') + "'"
esbuild.buildSync({ entryPoints: ['src/vendor.entry.js'], bundle: true, minify: true, format: 'iife', globalName: 'V', target: 'es2022', legalComments: 'none', outfile: 'build/vendor.js' })
const pkg = JSON.parse(read('package.json')), libs = Object.keys(pkg.dependencies).filter(k => !/esbuild|signify|fontsource|lucide/.test(k)).map(k => k + '@' + pkg.dependencies[k])
const app = ['src/keri.js', 'src/vault.js', 'src/seal.js', 'src/docx.js'].map(read).join('\n')
const names = [...new Set([...read('src/app.js').matchAll(/'([a-z]+(?:-[a-z0-9]+)*)'/g)].map(m => m[1]))].filter(n => fs.existsSync(path.join(__dirname, 'node_modules/lucide-static/icons', n + '.svg')))
const icons = Object.fromEntries(names.map(n => [n, [...read(`node_modules/lucide-static/icons/${n}.svg`).matchAll(/<(path|rect|circle|line|polyline|polygon|ellipse)\s([^>]*?)\/>/g)].map(m => [m[1], Object.fromEntries([...m[2].matchAll(/([\w-]+)="([^"]*)"/g)].map(a => [a[1], a[2]]))])]))
const face = (f, w, p) => `@font-face{font-family:'${f}';font-weight:${w};font-display:swap;src:url(data:font/woff2;base64,${b64('@fontsource/' + p)}) format('woff2')}`
const css = [face('VT323', 400, 'vt323/files/vt323-latin-400-normal.woff2'), face('JetBrains Mono', 400, 'jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2'), face('JetBrains Mono', 700, 'jetbrains-mono/files/jetbrains-mono-latin-700-normal.woff2'), read('src/style.css')].join('\n')
const safe = s => s.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--')
const vendor = '\n/* Bundled unmodified from npm: ' + libs.join(', ') + ' */\n' + safe(read('build/vendor.js')), code = "\n'use strict';\nconst ICONS = " + JSON.stringify(icons) + '\n' + safe(app + '\n' + read('src/app.js'))
const csp = `default-src 'none'; script-src ${sha(vendor)} ${sha(code)}; style-src ${sha(css)}; font-src data:; img-src blob: data:; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; require-trusted-types-for 'script'; trusted-types pdoc-xml ProseMirrorClipboard`
const page = strict => `<!DOCTYPE html>
<html lang="en-AU">
<head>
<meta charset="utf-8">
${strict ? `<meta http-equiv="Content-Security-Policy" content="${csp}">\n<meta name="referrer" content="no-referrer">\n` : ''}<title>Postern Docs</title>
<meta name="claude:search" content="A Word document editor that keeps everything encrypted. Open a .docx, edit text, styles, lists and tables, then seal signed versions to people you have enrolled. A lit doorway in a dark stone wall leads to a green terminal-style editor with a white page. Also known as an encrypted docx editor, secure word processor, KERI document signing.">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>${css}</style>
</head>
<body>
${read('src/body.html')}<script>${vendor}</script>
<script>${code}</script>
</body>
</html>
`
fs.mkdirSync(path.join(__dirname, 'dist/artifact'), { recursive: true })
fs.writeFileSync('dist/postern-docs.html', page(true)); fs.writeFileSync('dist/artifact/index.html', page(false))
console.log(names.length + ' icons', (page(true).length / 1024 | 0) + ' KB', 'sha256 ' + crypto.createHash('sha256').update(page(true)).digest('hex'))
