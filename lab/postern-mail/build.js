// node build.js
//   dist/postern-mail.mjs      the bridge with the app inside it: one file, Node 20 or later
//   dist/postern-mail.html     the app alone, no network access at all: sealed files only
//   dist/artifact/index.html   the app alone, for a host that sets its own content policy
const fs = require('fs'), path = require('path'), crypto = require('crypto'), esbuild = require('esbuild')
process.chdir(__dirname)
const read = f => fs.readFileSync(f, 'utf8'), font = f => fs.readFileSync('node_modules/@fontsource/' + f).toString('base64')
const sha = s => "'sha256-" + crypto.createHash('sha256').update(s, 'utf8').digest('base64') + "'"
const ICONS = 'inbox mail shield-alert file-pen-line send square-pen paperclip reply reply-all forward trash-2 x plus download upload copy fingerprint user-x rotate-cw key-round arrow-left lock lock-keyhole plug pencil triangle-alert'.split(' ')
const icons = Object.fromEntries(ICONS.map(n => [n, [...read(`node_modules/lucide-static/icons/${n}.svg`).matchAll(/<(path|rect|circle|line|polyline|polygon|ellipse)\s([^>]*?)\/?>/g)].map(m => [m[1], Object.fromEntries([...m[2].matchAll(/([\w-]+)="([^"]*)"/g)].map(a => [a[1], a[2]]))])]))
esbuild.buildSync({ entryPoints: ['src/vendor.entry.js'], bundle: true, minify: true, format: 'iife', globalName: 'V', target: 'es2022', legalComments: 'none', outfile: 'build/vendor.js' })
const vendor = read('build/vendor.js').replace(/<\/script/gi, '<\\/script')
const code = "'use strict';\nconst ICONS = " + JSON.stringify(icons) + '\n' + ['keri', 'join', 'vault', 'seal', 'mail'].map(f => read(`src/${f}.js`)).join('\n') + '\n' + read('src/app.js').replace('/*UI*/', () => read('src/ui.js'))
if (/<\/script/i.test(code)) throw new Error('The app code may not contain a closing script tag')
const face = (name, w, f) => `@font-face{font-family:'${name}';font-weight:${w};font-display:swap;src:url(data:font/woff2;base64,${font(f)}) format('woff2')}`
const css = [face('VT323', 400, 'vt323/files/vt323-latin-400-normal.woff2'), face('JetBrains Mono', 400, 'jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2'), face('JetBrains Mono', 700, 'jetbrains-mono/files/jetbrains-mono-latin-700-normal.woff2'), read('src/base.css'), read('src/mail.css')].join('\n')
// Scripts and styles are pinned by hash, so injected markup cannot run or restyle anything. connect is the only thing that differs.
const csp = connect => `default-src 'none'; script-src ${sha(vendor)} ${sha(code)}; style-src ${sha(css)}; font-src data:; connect-src ${connect}; base-uri 'none'; form-action 'none'; require-trusted-types-for 'script'; trusted-types pmail-inert`
const about = 'An email client that seals every message it sends. Enrol people by fingerprint, write to them, and read mail sorted by whether its sender was proven. A lit doorway in a dark stone wall leads to a green terminal-style inbox where verified messages open on a glowing page. Also known as an encrypted email client, secure webmail, KERI mail.'
const page = ({ policy, bridge }) => `<!DOCTYPE html>
<html lang="en-AU"${bridge ? ' data-bridge="on"' : ''}>
<head>
<meta charset="utf-8">
${policy ? `<meta http-equiv="Content-Security-Policy" content="${policy}">\n<meta name="referrer" content="no-referrer">\n` : ''}<title>Postern Mail</title>
<meta name="claude:search" content="${about}">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>${css}</style>
</head>
<body>
${read('src/body.html')}<script>${vendor}</script>
<script>${code}</script>
</body>
</html>
`
fs.mkdirSync('dist/artifact', { recursive: true })
fs.writeFileSync('dist/postern-mail.html', page({ policy: csp("'none'") })); fs.writeFileSync('dist/artifact/index.html', page({}))
fs.writeFileSync('dist/app.html', page({ bridge: true })); fs.writeFileSync('dist/app.csp', csp("'self'"))
// The mail server checks messages with the same code as the app.
fs.writeFileSync('build/core.mjs', ["import * as V from '../src/vendor.entry.js'", read('src/keri.js'), read('src/join.js'), read('src/seal.js'), 'export { V, Keri, Join, Sealed }', ''].join('\n'))
esbuild.buildSync({ entryPoints: ['src/main.mjs'], bundle: true, alias: { 'sodium-universal': './src/sodium.cjs' }, platform: 'node', format: 'esm', target: 'node20', loader: { '.html': 'text', '.csp': 'text' }, legalComments: 'none', outfile: 'dist/postern-mail.mjs',
  banner: { js: "import { createRequire as __cr } from 'node:module'; import { fileURLToPath as __fu } from 'node:url'; import { dirname as __dn } from 'node:path'; const require = __cr(import.meta.url), __filename = __fu(import.meta.url), __dirname = __dn(__filename);" } })
// Notices for everything that ends up inside the built files.
const lock = JSON.parse(read('package-lock.json')).packages, notes = Object.entries(lock).filter(([k, v]) => k && !v.dev && !v.optional && !/esbuild/.test(k)).map(([k, v]) => { const f = fs.readdirSync(k).find(n => /^(licen[sc]e|copying)/i.test(n)); return `${k.replace(/^.*node_modules\//, '')} ${v.version} (${v.license || 'see its package'})\n\n${f ? read(k + '/' + f).trim() : ''}` })
fs.writeFileSync('dist/THIRD-PARTY.txt', notes.join('\n\n' + '-'.repeat(72) + '\n\n') + '\n')
fs.unlinkSync('dist/app.html'); fs.unlinkSync('dist/app.csp')
for (const f of ['postern-mail.mjs', 'postern-mail.html', 'artifact/index.html']) { const b = fs.readFileSync('dist/' + f); console.log(f.padEnd(22), (b.length / 1024 | 0) + ' KB', crypto.createHash('sha256').update(b).digest('hex')) }
