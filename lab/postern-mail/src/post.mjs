/* Postern mail server: holds sealed messages for enrolled people until they collect them.
     node postern-mail.mjs server                       run it
     node postern-mail.mjs server add <join code>       let someone in, after they read you their fingerprint
     node postern-mail.mjs server list
     node postern-mail.mjs server revoke <name>
   It has no accounts, no passwords and no sign-up. It cannot read what it holds, and accepts nothing that is not sealed.
   It is not an internet mail server: it does not exchange mail with Gmail or anyone else. */
import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'
import os from 'node:os'
import crypto from 'node:crypto'
import readline from 'node:readline/promises'
import Noise from 'noise-handshake'
import { Channel, PROLOGUE, MSG1, keyPair, reader } from './channel.mjs'
import { Keri, Sealed, Join } from '../build/core.mjs'

const LIMIT = { message: 20e6, count: 500, bytes: 200e6, days: 30, sockets: 256, perHost: 16, idle: 10 * 60000 }
const die = why => { console.error(why); process.exit(1) }

// --- what is on disk: server.key.json, members.json (written only by the commands above), seen.json, box/<name>/<number>.sealed ---
const writeSafe = (file, data) => { const tmp = file + '.' + process.pid + '.tmp', fd = fs.openSync(tmp, 'w', 0o600); try { fs.writeFileSync(fd, data); fs.fsyncSync(fd) } finally { fs.closeSync(fd) } fs.renameSync(tmp, file) }
const files = dir => ({ key: path.join(dir, 'server.key.json'), members: path.join(dir, 'members.json'), seen: path.join(dir, 'seen.json'), box: path.join(dir, 'box') })
const loadKey = (dir, create) => {
  const f = files(dir)
  if (!fs.existsSync(f.key)) { if (!create) die(`There is no mail server in ${dir}. Start one with “server”, or name its folder with --dir.`); fs.mkdirSync(f.box, { recursive: true, mode: 0o700 }); fs.chmodSync(dir, 0o700); writeSafe(f.key, JSON.stringify({ v: 1, secret: crypto.randomBytes(32).toString('base64url') })); writeSafe(f.members, '[]') }
  return keyPair(Buffer.from(JSON.parse(fs.readFileSync(f.key, 'utf8')).secret, 'base64url'))
}
const loadMembers = dir => { const list = JSON.parse(fs.readFileSync(files(dir).members, 'utf8')); if (!Array.isArray(list)) throw new Error('members.json is not a list'); return list }

class Store {
  constructor (dir) { this.root = files(dir).box; this.boxes = new Map(); this.last = 0 }
  // Folder names come from a hash of the member's identifier, never from anything a caller sends.
  box (aid) {
    let b = this.boxes.get(aid)
    if (!b) { const dir = path.join(this.root, crypto.createHash('sha256').update(aid).digest('hex').slice(0, 40)); fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); b = { dir, items: fs.readdirSync(dir).map(f => /^(\d{1,15})\.sealed$/.exec(f)).filter(Boolean).map(m => ({ n: +m[1], size: fs.statSync(path.join(dir, m[0])).size })).sort((x, y) => x.n - y.n) }; for (const i of b.items) this.last = Math.max(this.last, i.n); this.boxes.set(aid, b) }
    return b
  }
  file (b, n) { return path.join(b.dir, n + '.sealed') }
  full (aid, size) { const b = this.box(aid); return b.items.length >= LIMIT.count || b.items.reduce((s, i) => s + i.size, size) > LIMIT.bytes }
  // The number doubles as the arrival time in milliseconds.
  put (aids, bytes) {
    const boxes = aids.map(a => this.box(a)), n = this.last = Math.max(this.last + 1, Date.now()), done = []
    try { for (const b of boxes) { writeSafe(this.file(b, n), bytes); done.push(b) } } catch (e) { for (const b of done) fs.rmSync(this.file(b, n), { force: true }); throw e }
    for (const b of boxes) b.items.push({ n, size: bytes.length })
  }
  get (aid, n) { const b = this.box(aid); return b.items.some(i => i.n === n) ? fs.readFileSync(this.file(b, n)) : null }
  drop (aid, n) { const b = this.box(aid); if (!b.items.some(i => i.n === n)) return; fs.rmSync(this.file(b, n), { force: true }); b.items = b.items.filter(i => i.n !== n) }
  purge (aid) { for (const i of [...this.box(aid).items]) this.drop(aid, i.n) }
  expire () { const old = Date.now() - LIMIT.days * 86400000; for (const [aid, b] of this.boxes) for (const i of b.items.filter(i => i.n < old)) this.drop(aid, i.n) }
}

export class Roster {
  constructor (dir) { this.file = files(dir).members; this.dir = dir; this.at = ''; this.list = [] }
  // Read again whenever the file changes, so adding or revoking someone takes effect on the next request.
  now (changed = () => {}) { const s = fs.statSync(this.file), at = s.mtimeMs + ':' + s.size + ':' + s.ino; if (at !== this.at) { try { this.list = loadMembers(this.dir) } catch (e) { console.error('members.json could not be read, so nobody is let in: ' + e.message); this.list = [] } this.at = at; changed(this.list) } return this.list }
}

const run = async ({ dir, port, host, shown, custom }) => {
  const me = loadKey(dir, true), key = Buffer.from(me.publicKey).toString('base64url'), store = new Store(dir), roster = new Roster(dir), live = new Map(), seenFile = files(dir).seen
  let seen = {}; try { seen = JSON.parse(fs.readFileSync(seenFile, 'utf8')) } catch {}
  const members = () => roster.now(list => { for (const m of list) if (!m.revoked) store.box(m.aid); else if (!list.some(x => x.aid === m.aid && !x.revoked)) store.purge(m.aid); for (const [pub, s] of live) if (!list.some(m => m.pub === pub && !m.revoked)) s.destroy() })
  const byPub = pub => members().find(m => m.pub === pub && !m.revoked), active = aid => members().some(m => m.aid === aid && !m.revoked)
  members(); store.expire(); setInterval(() => { try { members(); store.expire() } catch {} }, 60000).unref()

  // Named operations and nothing more. `who` is the enrolled member at the other end.
  const OPS = {
    list: who => ({ items: store.box(who.aid).items.slice(0, 500) }),
    get: (who, a) => { const b = Number.isSafeInteger(a.id) && store.get(who.aid, a.id); return b ? { body: b } : { error: 'gone' } },
    drop: (who, a) => { if (Number.isSafeInteger(a.id)) store.drop(who.aid, a.id); return { ok: true } },
    // The recipients are read from the signed message itself, so the envelope cannot say anything else.
    put: (who, a, body) => {
      let r; try { r = Sealed.read(new Uint8Array(body.buffer, body.byteOffset, body.length)) } catch (e) { return { error: 'The mail server only takes sealed messages. ' + e.message } }
      if (r.m.i !== who.aid) return { error: 'The mail server only takes messages signed by the person sending them.' }
      const to = [...new Set(r.m.a.to.map(t => t.i))].filter(i => i !== who.aid), missing = to.filter(i => !active(i)); if (!to.length) return { error: 'That message has no recipient.' }
      if (missing.length) return { missing }
      const full = to.filter(i => store.full(i, body.length)); if (full.length) return { full }
      try { store.put(to, body) } catch (e) { console.error('Could not store a message: ' + e.code); return { error: 'The mail server could not store that. It may be out of space.' } }
      return { ok: true }
    }
  }

  const tokens = new Map(), hosts = new Map(); setInterval(() => { for (const [k, t] of tokens) if (Date.now() - t.at > 120000) tokens.delete(k) }, 60000).unref()
  const mayTry = ip => { const now = Date.now(), t = tokens.get(ip) || { n: 10, at: now }; t.n = Math.min(10, t.n + (now - t.at) / 1000); t.at = now; tokens.set(ip, t); if (t.n < 1) return false; t.n--; return true }
  const server = net.createServer({ noDelay: true, keepAlive: true }, async sock => {
    const ip = sock.remoteAddress || '', n = (hosts.get(ip) || 0) + 1; hosts.set(ip, n); sock.on('error', () => {}); sock.on('close', () => { const c = hosts.get(ip) - 1; c > 0 ? hosts.set(ip, c) : hosts.delete(ip) })
    if (n > LIMIT.perHost) return sock.destroy()
    let pub = ''
    try {
      // Before this point succeeds, nothing is ever written to the socket: no banner, no error.
      const read = reader(sock), slow = setTimeout(() => sock.destroy(), 5000), first = await read(MSG1).finally(() => clearTimeout(slow))
      if (!mayTry(ip)) return sock.destroy()
      const hs = new Noise('IK', false, me); hs.initialise(PROLOGUE); const said = hs.recv(first), who = byPub(pub = Buffer.from(hs.rs).toString('base64url'))
      // The time in the first message must move forward, so a recorded greeting cannot be played back to get an answer.
      const at = said.length === 8 ? Number(said.readBigUInt64BE(0)) : 0
      if (!who || !(at > (seen[pub] || 0)) || at > Date.now() + 3600000) return sock.destroy()
      seen[pub] = at; writeSafe(seenFile, JSON.stringify(seen)); sock.write(hs.send())
      const old = live.get(pub); live.set(pub, sock); if (old) old.destroy(); sock.on('close', () => { if (live.get(pub) === sock) live.delete(pub) }); sock.setTimeout(LIMIT.idle, () => sock.destroy())
      const ch = new Channel(sock, read, hs.tx, hs.rx)
      for (;;) {
        const { head, body } = await ch.receive(h => h.op === 'put' ? LIMIT.message : 0), now = byPub(pub)       // still enrolled?
        if (!now || typeof head.op !== 'string' || !Object.hasOwn(OPS, head.op)) return sock.destroy()
        const { body: out, ...reply } = OPS[head.op](now, head, body); await ch.send(reply, out)
      }
    } catch { sock.destroy() }
  })
  server.maxConnections = LIMIT.sockets
  server.on('error', e => die(e.code === 'EADDRINUSE' ? `Port ${port} is in use. The mail server may already be running.` : e.message))
  server.listen(port, host, () => {
    const nets = Object.values(os.networkInterfaces()).flat().filter(a => a.family === 'IPv4' && !a.internal).map(a => a.address), names = shown ? [shown] : nets.length ? nets : ['127.0.0.1']
    console.log(`Postern mail server is running on TCP port ${port}, for ${plural(members().filter(m => !m.revoked).length)}.\n\nGive people this address:\n\n${names.map(h => '  ' + Join.address(h, port, key)).join('\n')}\n${shown ? '' : '\nThat works on this network. For people elsewhere, open the port and start with --public <name or address>.\n'}\nServer fingerprint  ${Join.serverPrint(key)}\n\nThey send you a join code. Add it from another window:\n\n  node ${path.basename(process.argv[1])} server add <join code>${custom ? ' --dir ' + custom : ''}\n`)
  })
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { server.close(); for (const c of live.values()) c.destroy(); setTimeout(() => process.exit(0), 200) })
}
const plural = n => n === 1 ? '1 person' : n + ' people'

const add = async ({ dir }, code, given, name) => {
  loadKey(dir); let j; try { j = Join.read(code || '') } catch (e) { die(e.message) }
  const list = loadMembers(dir); name = Join.tidy(name || j.name) || 'Someone'
  if (list.some(m => m.pub === j.pub && !m.revoked)) die(`${list.find(m => m.pub === j.pub).name} is already on this server.`)
  if (list.some(m => m.pub === j.pub)) die('That connection was revoked. Ask them to leave the server in their app, then send a new code.')
  if (!given) { const rl = readline.createInterface({ input: process.stdin, output: process.stdout }); console.log(`${name} asks to join.\nCall them, or ask in person. Have them read you the fingerprint shown under their join code.\n`); given = await rl.question('Type what you hear: '); rl.close() }
  if (Keri.readFingerprint(given) !== j.print.replace(/-/g, '')) die('That does not match. If you typed exactly what they read, this code is not theirs. Nobody was added.')
  // One identity, one connection. A new code for the same identity replaces the old one.
  const kept = list.map(m => m.aid === j.aid && !m.revoked ? { ...m, revoked: true } : m); let label = name, i = 2; while (kept.some(m => !m.revoked && m.name === label)) label = name + ' ' + i++
  const others = kept.filter(m => m.aid !== j.aid || m.revoked)
  writeSafe(files(dir).members, JSON.stringify([...others, { name: label, aid: j.aid, pub: j.pub, added: new Date().toISOString(), revoked: false }], null, 2)); console.log(`${label} is on the server. A running server picks this up by itself.`)
}
const revoke = ({ dir }, name) => {
  loadKey(dir); const list = loadMembers(dir), hit = list.filter(m => !m.revoked && m.name === name); if (!hit.length) die(`Nobody called “${name || ''}” is on this server. See: server list`)
  writeSafe(files(dir).members, JSON.stringify(list.map(m => hit.includes(m) ? { ...m, revoked: true } : m), null, 2)); console.log(`${name} is revoked, and mail waiting for them will be deleted.`)
}
const show = ({ dir }) => {
  const key = Buffer.from(loadKey(dir).publicKey).toString('base64url'), list = loadMembers(dir), store = new Store(dir); console.log('Server fingerprint  ' + Join.serverPrint(key) + '\n')
  for (const m of list) { const w = m.revoked ? 0 : store.box(m.aid).items.length; console.log(`${m.name.padEnd(28)} ${Keri.fingerprint(m.aid)}  ${m.revoked ? 'revoked' : w ? w + ' waiting' : 'nothing waiting'}`) } if (!list.length) console.log('Nobody yet.')
}

export const main = async argv => {
  const opt = {}, rest = []; for (let i = 0; i < argv.length; i++) { const m = /^--(dir|port|host|public|fingerprint|name)$/.exec(argv[i]); if (m) { opt[m[1]] = argv[++i] ?? die(argv[i - 1] + ' needs a value.') } else if (/^--/.test(argv[i])) die('Unknown option ' + argv[i]); else rest.push(argv[i]) }
  const conf = { dir: path.resolve(opt.dir || 'postern-mail-server'), port: +(opt.port || 51820), host: opt.host || '0.0.0.0', shown: opt.public, custom: opt.dir }
  if (!Number.isInteger(conf.port) || conf.port < 1 || conf.port > 65535) die('Use --port with a number from 1 to 65535.'); if (conf.shown) try { Join.readAddress(Join.address(conf.shown, conf.port, 'A'.repeat(43))) } catch { die('--public takes a host name or an IPv4 address, without a port.') }
  const [cmd, ...args] = rest
  if (!cmd) return run(conf); if (cmd === 'add') return add(conf, args[0], opt.fingerprint, opt.name); if (cmd === 'revoke') return revoke(conf, args.join(' ')); if (cmd === 'list') return show(conf)
  die('Commands: server, server add <join code>, server list, server revoke <name>')
}
