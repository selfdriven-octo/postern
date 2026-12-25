// The bridge answers its own page and nobody else. Everything wrong gets a closed connection, not an error.
import http from 'node:http'; import { spawn } from 'node:child_process'; import os from 'node:os'; import path from 'node:path'
const P = 8127, p = spawn(process.execPath, [path.join(import.meta.dirname, '../dist/postern-mail.mjs'), '--port', P]); let out = ''
await new Promise(r => p.stdout.on('data', d => { out += d; if (/#\S+/.test(out)) r() })); const tok = /#(\S+)/.exec(out)[1]
const req = (o, body, host = '127.0.0.1') => new Promise(res => { const r = http.request({ host, port: P, timeout: 1500, ...o }, m => { let b = ''; m.on('data', d => b += d); m.on('end', () => res({ s: m.statusCode, b, h: m.headers })) }); r.on('error', e => res({ s: 0, e: e.code })); r.on('timeout', () => { r.destroy(); res({ s: 0, e: 'timeout' }) }); r.end(body) })
const good = { Host: '127.0.0.1:' + P, Origin: 'http://127.0.0.1:' + P, 'X-Postern': tok, 'Content-Type': 'application/json' }
const api = (h = {}, body = '{}', path = '/api/bye', method = 'POST') => req({ path, method, headers: { ...good, ...h } }, body)
let n = 0; const ok = (c, w) => { if (!c) { console.log('FAIL', w); p.kill(); process.exit(1) } n++; console.log('  ok ', w) }
ok((await api()).s === 200, 'the page itself is answered')
ok((await api({ Host: 'evil.example:' + P })).s === 0, 'another host name (DNS rebinding) gets silence')
ok((await req({ path: '/', headers: { Host: 'evil.example' } })).s === 0, 'the page is not served under another name')
ok((await api({ Origin: 'https://evil.example' })).s === 0, 'another site’s origin gets silence')
ok((await api({ 'X-Postern': 'x'.repeat(tok.length) })).s === 0 && (await api({ 'X-Postern': '' })).s === 0, 'a wrong or missing key gets silence')
ok((await api({ 'Content-Type': 'text/plain' })).s === 0, 'a simple cross-site form type gets silence')
ok((await api({}, '{}', '/api/constructor')).s === 0 && (await api({}, '{}', '/api/exec')).s === 0 && (await api({}, null, '/etc/passwd', 'GET')).s === 0, 'only the named operations exist')
ok((await api({}, '{}', '/api/bye', 'OPTIONS')).s === 0, 'cross-site preflight is not answered')
ok((await api({}, 'x'.repeat(20000), '/api/list')).s === 0, 'an oversize request is dropped')
ok((await api({}, '{"uid":"1 (FLAGS)"}', '/api/fetch')).s === 400 && (await api({}, '{"uid":1,"x":1}', '/api/fetch')).s === 400, 'arguments are checked, unknown ones refused')
ok((await api({}, JSON.stringify({ imapHost: 'a\r\nb', imapPort: 993, smtpHost: 'x', smtpPort: 465, user: 'u', pass: 'p' }), '/api/connect')).s === 400, 'line breaks cannot be smuggled into server names')
ok((await api({}, '{}', '/api/list')).b.includes('not connected'), 'nothing works before a mailbox is connected')
const h = (await req({ path: '/', headers: { Host: '127.0.0.1:' + P } })).h; ok(/connect-src 'self'/.test(h['content-security-policy']) && !/unsafe/.test(h['content-security-policy']) && h['x-frame-options'] === 'DENY', 'strict content policy, no framing')
const lan = Object.values(os.networkInterfaces()).flat().find(a => a.family === 'IPv4' && !a.internal); if (lan) ok((await req({ path: '/', headers: { Host: '127.0.0.1:' + P } }, null, lan.address)).s === 0, 'not reachable from the network')
console.log(n + ' checks passed'); p.kill(); process.exit(0)
