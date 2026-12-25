// Two IMAP mailboxes (ana, ben) and one SMTP server that delivers between them. All over TLS, on localhost only.
// Every message that crosses the wire is written to test/wire/ so the tests can look for leaks.
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
const require = createRequire(import.meta.url), dir = path.dirname(new URL(import.meta.url).pathname)
const hoodiecrow = require('hoodiecrow-imap'), { SMTPServer } = require('smtp-server')
const key = fs.readFileSync(dir + '/tls/srv.key'), cert = fs.readFileSync(dir + '/tls/srv.pem')
fs.rmSync(dir + '/wire', { recursive: true, force: true }); fs.mkdirSync(dir + '/wire')
const phish = fs.readFileSync(dir + '/phish.eml', 'utf8').replace(/\r?\n/g, '\r\n')
const box = msgs => ({ INBOX: { messages: msgs.map(raw => ({ raw })) }, '': { folders: { Trash: { 'special-use': '\\Trash' }, Sent: { 'special-use': '\\Sent' } } } })
const mk = (port, user, msgs) => new Promise(res => { const s = hoodiecrow({ secureConnection: true, credentials: { key, cert }, plugins: ['ID', 'SPECIAL-USE', 'IDLE', 'NAMESPACE', 'UIDPLUS', 'MOVE', 'ENABLE', 'CONDSTORE'], users: { [user]: { password: 'app-pass-' + user } }, storage: box(msgs) }); s.listen(port, () => res(s)) })
const boxes = { 'ana@mail.example': await mk(19931, 'ana', [phish]), 'ben@mail.example': await mk(19932, 'ben', []) }
let n = 0
const smtp = new SMTPServer({ secure: false, key, cert, authMethods: ['PLAIN', 'LOGIN'], onAuth: (a, s, cb) => a.password === 'app-pass-' + a.username ? cb(null, { user: a.username }) : cb(new Error('Invalid login')),
  onData (st, s, cb) { const p = []; st.on('data', d => p.push(d)); st.on('end', () => { const raw = Buffer.concat(p); fs.writeFileSync(`${dir}/wire/${++n}.eml`, raw); for (const r of s.envelope.rcptTo) { const b = boxes[r.address]; if (b) b.appendMessage('INBOX', [], new Date(), raw.toString('binary')) } cb() }) } })
smtp.on('error', () => {})
// The same server with STARTTLS stripped, as someone on the path could do.
const bare = new SMTPServer({ secure: false, hideSTARTTLS: true, disabledCommands: ['STARTTLS'], allowInsecureAuth: true, onAuth: (a, s, cb) => { fs.writeFileSync(dir + '/wire/LEAKED', a.password); cb(null, { user: 'x' }) } }); bare.on('error', () => {}); bare.listen(14651, 'localhost')
smtp.listen(14650, 'localhost', () => console.log('ready'))
setInterval(() => { try { const o = {}; for (const [k, b] of Object.entries(boxes)) o[k] = Object.fromEntries(['INBOX', 'Trash'].map(m => [m, (b.getMailbox(m).messages || []).map(x => ({ uid: x.uid, flags: x.flags, size: x.raw.length }))])); fs.writeFileSync(dir + '/wire/state.json', JSON.stringify(o)) } catch (e) { fs.writeFileSync(dir + '/wire/state.err', String(e.stack)) } }, 400)
