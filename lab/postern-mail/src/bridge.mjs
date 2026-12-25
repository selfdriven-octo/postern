/* Postern Mail bridge.
   A browser cannot speak IMAP, SMTP or to a Postern mail server, so this small program does, on this computer only.
   It serves the app at http://127.0.0.1:<port>/ and moves raw messages between the app and the mail server.
   It never sees a private key or the text of a sealed message, writes nothing to disk and logs no mail.
   Like Postern itself, it answers strangers with silence. */
import http from 'node:http'
import crypto from 'node:crypto'
import { ImapFlow } from 'imapflow'
import nodemailer from 'nodemailer'
import page from '../dist/app.html'
import csp from '../dist/app.csp'
import { dial } from './channel.mjs'

const arg = process.argv.indexOf('--port'), PORT = arg > 0 ? Number(process.argv[arg + 1]) : 8025
if (!Number.isInteger(PORT) || PORT < 1024 || PORT > 65535) { console.error('Use --port with a number from 1024 to 65535.'); process.exit(1) }
const HOST = '127.0.0.1:' + PORT, ORIGIN = 'http://' + HOST
const TOKEN = crypto.randomBytes(24).toString('base64url')
const IDLE = 15 * 60000, MAX_MAIL = 40e6

class Refused extends Error {}
const need = (ok, why) => { if (!ok) throw new Refused(why) }
const only = (o, keys) => need(o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).every(k => keys.includes(k)), 'Bad request')
const int = (v, lo, hi) => { need(Number.isInteger(v) && v >= lo && v <= hi, 'Bad request'); return v }
const text = (v, max) => { need(typeof v === 'string' && v.length > 0 && v.length <= max && !/[\0\r\n]/.test(v), 'Bad request'); return v }
const host = v => { need(typeof v === 'string' && v.length <= 253 && /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(v), 'That is not a server name.'); return v }
const address = v => { need(typeof v === 'string' && v.length <= 254 && /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9.-]+\.[A-Za-z]{2,63}$/.test(v), 'Bad address'); return v }

const why = (e, server) => {
  if (e instanceof Refused) return e.message
  const c = String(e.code || ''), m = String(e.message || '')
  if (e.authenticationFailed || c === 'EAUTH') return server + ' refused that user name or password. Most providers need an app password here.'
  if (/CERT|SELF_SIGNED|UNABLE_TO|ERR_TLS|altname/i.test(c + m)) return server + ' did not prove who it is: its certificate is not valid. Your password was not sent.'
  if (/STARTTLS|ETLS/i.test(c + m)) return server + ' does not offer encryption on that port. Your password was not sent.'
  if (/ENOTFOUND|EAI_AGAIN|EDNS/.test(c + m)) return 'There is no server called ' + server + '.'
  if (/TIMEDOUT|ETIMEOUT|CONNREFUSED|UNREACH|ECONNECTION|CONNRESET|ESOCKET|NoConnection|Timeout/i.test(c)) return 'Could not reach ' + server + '.'
  if (e.response && /^[45]\d\d/.test(e.response)) return server + ' said: ' + String(e.response).replace(/[^\x20-\x7e]/g, ' ').slice(0, 200)
  return server + ' ended the request with an error.'
}

// --- one mail session at a time. Credentials live here, in memory, until bye, idle or exit ---
let session = null, post = null, timer = null
const drop = () => { clearTimeout(timer); if (post) post.sock.destroy(); post = null; const s = session; session = null; if (s) { try { s.smtp.close() } catch {} s.imap.logout().catch(() => { try { s.imap.close() } catch {} }) } }
const touch = () => { clearTimeout(timer); timer = setTimeout(drop, IDLE); timer.unref() }
const live = () => { if (!session || !session.imap.usable) { drop(); throw new Refused('not connected') } touch(); return session }
const inbox = async fn => { const s = live(), lock = await s.imap.getMailboxLock('INBOX'); try { return await fn(s.imap, s) } catch (e) { throw new Refused(why(e, s.imapHost)) } finally { lock.release() } }

// The other kind of mailbox: a Postern mail server, over an encrypted channel to a key the user pinned.
const ask = async (head, body, max = 65536) => {
  if (!post || post.sock.destroyed) { drop(); throw new Refused('not connected') }
  touch(); const mine = post, slow = setTimeout(() => mine.sock.destroy(), 120000)
  try { await mine.send(head, body); const r = await mine.receive(() => max); if (r.head.error) throw new Refused(String(r.head.error).slice(0, 300)); return r } catch (e) { if (e instanceof Refused) throw e; drop(); throw new Refused('not connected') } finally { clearTimeout(slow) }
}
const ids = v => (Array.isArray(v) ? v : []).filter(x => typeof x === 'string' && /^E[\w-]{43}$/.test(x)).slice(0, 256)

const OPS = {
  async postopen (a) {
    only(a, ['host', 'port', 'key', 'seed']); const c = { host: host(a.host), port: int(a.port, 1, 65535), key: text(a.key, 43), seed: text(a.seed, 43) }
    need(/^[\w-]{43}$/.test(c.key) && /^[\w-]{43}$/.test(c.seed), 'Bad request'); drop()
    try { post = await dial(c) } catch (e) { throw new Refused(e.code === 'SILENT' ? 'silent' : why(e, c.host)) }
    touch(); return { ok: true }
  },
  async postlist (a) { only(a, []); const { head } = await ask({ op: 'list' }); return { items: (Array.isArray(head.items) ? head.items : []).filter(i => i && Number.isSafeInteger(i.n) && Number.isSafeInteger(i.size)).slice(0, 500).map(i => ({ n: i.n, size: i.size })) } },
  async postget (a) { only(a, ['n']); return (await ask({ op: 'get', id: int(a.n, 1, 1e15) }, undefined, 20e6)).body },
  async postdrop (a) { only(a, ['n']); await ask({ op: 'drop', id: int(a.n, 1, 1e15) }); return { ok: true } },
  async postput (a) { only(a, ['raw']); need(typeof a.raw === 'string', 'Bad request'); const raw = Buffer.from(a.raw, 'base64url'); need(raw.length > 0 && raw.length <= 20e6, 'That message is too large.'); const { head } = await ask({ op: 'put' }, raw); return { ok: head.ok === true, missing: ids(head.missing), full: ids(head.full) } },
  async connect (a) {
    only(a, ['imapHost', 'imapPort', 'smtpHost', 'smtpPort', 'user', 'pass'])
    const c = { imapHost: host(a.imapHost), imapPort: int(a.imapPort, 1, 65535), smtpHost: host(a.smtpHost), smtpPort: int(a.smtpPort, 1, 65535), user: text(a.user, 320), pass: text(a.pass, 1024) }
    drop()
    // TLS always, with the certificate checked. There is no option to turn either off.
    const tls = { minVersion: 'TLSv1.2', rejectUnauthorized: true }, plainStart = c.imapPort === 143
    const imap = new ImapFlow({ host: c.imapHost, port: c.imapPort, secure: !plainStart, ...(plainStart ? { doSTARTTLS: true } : {}), auth: { user: c.user, pass: c.pass }, logger: false, disableAutoIdle: true, tls, connectionTimeout: 20000, greetingTimeout: 15000, socketTimeout: IDLE + 60000 })
    imap.on('error', () => {})
    try { await imap.connect() } catch (e) { try { imap.close() } catch {} throw new Refused(why(e, c.imapHost)) }
    const smtp = nodemailer.createTransport({ host: c.smtpHost, port: c.smtpPort, secure: c.smtpPort === 465, requireTLS: c.smtpPort !== 465, auth: { user: c.user, pass: c.pass }, tls, logger: false, disableFileAccess: true, disableUrlAccess: true, connectionTimeout: 20000, greetingTimeout: 15000, socketTimeout: 120000 })
    try { await smtp.verify() } catch (e) { smtp.close(); imap.logout().catch(() => {}); throw new Refused(why(e, c.smtpHost)) }
    let trash = null
    try { trash = (await imap.list()).find(b => b.specialUse === '\\Trash')?.path || null } catch {}
    session = { imap, smtp, trash, imapHost: c.imapHost, smtpHost: c.smtpHost }; touch()
    return { ok: true }
  },
  async list (a) {
    only(a, ['after', 'before', 'limit'])
    const after = int(a.after ?? 0, 0, 2 ** 32), before = int(a.before ?? 0, 0, 2 ** 32), limit = int(a.limit ?? 100, 1, 500)
    return inbox(async imap => {
      await imap.noop()      // lets the server announce mail that came in since the last command
      const validity = String(imap.mailbox.uidValidity), out = { validity, more: false, items: [] }
      if (!imap.mailbox.exists || before === 1) return out
      const found = await imap.search({ uid: before ? '1:' + (before - 1) : (after + 1) + ':*' }, { uid: true }) || []
      const uids = found.filter(u => u > after && (!before || u < before)).sort((x, y) => y - x)
      out.more = uids.length > limit; const want = uids.slice(0, limit)
      if (want.length) for await (const m of imap.fetch(want.join(','), { uid: true, size: true, flags: true, internalDate: true }, { uid: true })) out.items.push({ uid: m.uid, size: m.size, seen: m.flags.has('\\Seen'), date: new Date(m.internalDate).toISOString() })
      out.items.sort((x, y) => y.uid - x.uid)      // newest first
      return out
    })
  },
  async fetch (a) {
    only(a, ['uid']); const uid = int(a.uid, 1, 2 ** 32)
    return inbox(async imap => { const m = await imap.fetchOne(String(uid), { source: { maxLength: MAX_MAIL } }, { uid: true }); need(m && m.source, 'gone'); return m.source })
  },
  async seen (a) { only(a, ['uid']); const uid = int(a.uid, 1, 2 ** 32); return inbox(async imap => { await imap.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true }); return { ok: true } }) },
  async trash (a) {
    only(a, ['uid']); const uid = int(a.uid, 1, 2 ** 32)
    return inbox(async (imap, s) => { if (!s.trash) return { ok: false }; await imap.messageMove(String(uid), s.trash, { uid: true }); return { ok: true } })
  },
  async send (a) {
    only(a, ['from', 'to', 'raw'])
    need(Array.isArray(a.to) && a.to.length > 0 && a.to.length <= 256 && typeof a.raw === 'string', 'Bad request')
    const envelope = { from: address(a.from), to: a.to.map(address) }, raw = Buffer.from(a.raw, 'base64url'), s = live()
    need(raw.length > 0 && raw.length <= MAX_MAIL, 'That message is too large.')
    try { const r = await s.smtp.sendMail({ envelope, raw }); return { ok: true, refused: (r.rejected || []).map(x => String(x.address || x)) } } catch (e) { throw new Refused(why(e, s.smtpHost)) }
  },
  async bye (a) { only(a, []); drop(); return { ok: true } }
}

// --- the door ---
const HEAD = { 'Content-Security-Policy': csp.trim() + "; frame-ancestors 'none'", 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Resource-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()', 'Cache-Control': 'no-store' }
const same = (a, b) => typeof a === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b))
const body = (req, max) => new Promise((res, rej) => { const parts = []; let n = 0; req.on('data', d => { n += d.length; if (n > max) { req.destroy(); rej(new Error('too large')) } else parts.push(d) }); req.on('end', () => res(Buffer.concat(parts))); req.on('error', rej) })
let queue = Promise.resolve()
const server = http.createServer({ maxHeaderSize: 8192, headersTimeout: 10000, requestTimeout: 300000 }, async (req, res) => {
  const silence = () => req.socket.destroy()
  // Another name for this address means another site is trying to reach it (DNS rebinding).
  if (req.method === 'GET' && req.url === '/' && req.headers.host === 'localhost:' + PORT) { res.writeHead(302, { Location: ORIGIN + '/' }); return res.end() }
  if (req.headers.host !== HOST) return silence()
  if (req.method === 'GET' && req.url === '/') { res.writeHead(200, { ...HEAD, 'Content-Type': 'text/html; charset=utf-8' }); return res.end(page) }
  const op = /^\/api\/([a-z]+)$/.exec(req.url)?.[1]
  if (req.method !== 'POST' || !op || !Object.hasOwn(OPS, op) || req.headers.origin !== ORIGIN || !same(req.headers['x-postern'], TOKEN) || req.headers['content-type'] !== 'application/json') return silence()
  let out, status = 200
  try {
    const raw = await body(req, /^(send|postput)$/.test(op) ? MAX_MAIL * 1.4 : 16384); let args; try { args = JSON.parse(raw.toString('utf8')) } catch { throw new Refused('Bad request') }
    const run = queue.then(() => OPS[op](args)); queue = run.catch(() => {}); out = await run
  } catch (e) { if (res.destroyed) return; status = 400; out = { error: e instanceof Refused ? e.message : 'The bridge could not do that.' } }
  const bin = Buffer.isBuffer(out)
  res.writeHead(status, { ...HEAD, 'Content-Type': bin ? 'application/octet-stream' : 'application/json' }); res.end(bin ? out : JSON.stringify(out))
})
server.on('error', e => { console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is in use. Postern Mail may already be running. Your vault belongs to the port it was made on, so close the other program before you try another port.` : e.message); process.exit(1) })
server.listen(PORT, '127.0.0.1', () => console.log(`Postern Mail is running on this computer only.\n\n  Open  ${ORIGIN}/#${TOKEN}\n\nThe link works until you stop this program with Ctrl+C.`))
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { drop(); server.close(); setTimeout(() => process.exit(0), 300) })
