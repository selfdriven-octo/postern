// The built mail server against callers using the real libsodium build of noise-handshake.
import { spawn, spawnSync } from 'node:child_process'; import fs from 'node:fs'; import net from 'node:net'; import os from 'node:os'; import path from 'node:path'; import crypto from 'node:crypto'
import Noise from 'noise-handshake'; import sodium from 'sodium-universal'
import { dial, PROLOGUE, keyPair, reader, Channel, MSG2 } from '../src/channel.mjs'
globalThis.Vault = { rand: n => crypto.randomBytes(n), aesKey: raw => globalThis.crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']) }
const { V, Keri, Join, Sealed } = await import('../build/core.mjs')
const APP = path.join(import.meta.dirname, '../dist/postern-mail.mjs'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'post-')), P = 51990, bin = [APP, 'server', '--dir', dir, '--port', P]
let n = 0, srv, addr; const stop = c => { srv?.kill(); process.exit(c) }, ok = (c, w) => { if (!c) { console.log('FAIL', w); stop(1) } n++; console.log('  ok ', w) }, wait = ms => new Promise(r => setTimeout(r, ms))
const up = async () => { srv = spawn(process.execPath, bin); let o = ''; await new Promise(r => srv.stdout.on('data', d => { o += d; if (/fingerprint/.test(o)) r() })); addr = Join.readAddress(/pmail:\S+/.exec(o)[0]); addr.host = '127.0.0.1' }
const cli = (...a) => { const r = spawnSync(process.execPath, [APP, 'server', ...a, '--dir', dir], { encoding: 'utf8' }); return { s: r.status, o: r.stdout + r.stderr } }
const person = name => { const [s, x, k, t] = [0, 0, 0, 0].map(() => Keri.newSeed()), kel = [Keri.sign(Keri.incept(s, x, k), s)], st = Keri.verify(kel), j = Join.make(st.i, V.x25519.getPublicKey(t), name); return { name, s, st, kel: Keri.toStream(kel), seed: Buffer.from(t).toString('base64url'), pub: Buffer.from(V.x25519.getPublicKey(t)).toString('base64url'), ...j } }
const letter = async (from, to, text = 'hi', bytes = 0) => (await Sealed.make({ me: from.st.i, kelStream: from.kel, sign: m => Keri.attach(m, from.st, from.s), files: bytes ? [{ name: 'f', type: '', bytes: crypto.randomBytes(bytes) }] : [], recipients: [...to, from].map(p => ({ aid: p.st.i, kem: p.st.kem })), meta: { subject: text, text, from: '', to: [], cc: [], re: '' } })).bytes
const call = async (ch, head, body) => { await ch.send(head, body && Buffer.from(body)); return ch.receive(() => 30e6) }, open = p => dial({ ...addr, seed: p.seed }), silent = p => open(p).then(c => { c.sock.destroy(); return false }, e => e.code === 'SILENT')
// Sends raw bytes and reports whatever comes back.
const poke = (bytes, half) => new Promise(r => { const s = net.connect(P, '127.0.0.1', () => { if (bytes) s.write(bytes); if (half) s.end() }); let b = Buffer.alloc(0); s.on('data', d => { b = Buffer.concat([b, d]) }); s.on('close', () => r(b)); s.on('error', () => {}); setTimeout(() => s.destroy(), 6500) })

await up(); const [ana, ben, eve] = ['Ana, laptop', 'Ben', 'Eve\x1b[31m\nroot'].map(person)
ok(!/noble|sodium\.cjs/.test(import.meta.resolve('sodium-universal')) && sodium.crypto_scalarmult_BYTES === 32, 'callers in this test use libsodium, not the build’s own primitives')
ok(await silent(ana), 'someone not on the server gets silence')
ok(cli('add', ana.code, '--fingerprint', '0000-0000-0000-0000').s === 1 && cli('add', ana.code.slice(0, -2), '--fingerprint', ana.print).s === 1, 'a wrong fingerprint or a cut-short code adds nobody')
ok(cli('add', ana.code, '--fingerprint', ana.print.toLowerCase().replaceAll('-', ' ')).s === 0 && cli('add', ben.code, '--fingerprint', ben.print).s === 0, 'two people are added while it runs')
ok(!/[\x1b]/.test(Join.read(eve.code).name) && Join.read(eve.code).name === 'Eve31mroot', 'terminal codes are stripped from names')
let a = await open(ana), b = await open(ben); ok(true, 'both connect without a restart, so the handshake matches libsodium’s')
let r = await call(a, { op: 'put' }, await letter(ana, [ben], 'one')); ok(r.head.ok === true, 'sealed mail is taken')
r = await call(b, { op: 'list' }); const first = r.head.items[0]; r = await call(b, { op: 'get', id: first.n }); const got = Sealed.read(new Uint8Array(r.body)); ok(got.m.i === ana.st.i, 'the recipient collects it, signature intact')
r = await call(a, { op: 'list' }); ok(r.head.items.length === 0 && (await call(a, { op: 'get', id: first.n })).head.error === 'gone', 'nobody else can see or fetch it')
await call(a, { op: 'drop', id: first.n }); ok((await call(b, { op: 'list' })).head.items.length === 1, 'nor delete it')
ok((await call(a, { op: 'put' }, 'Subject: hello\r\n\r\nplain')).head.error?.includes('only takes sealed'), 'anything unsealed is refused')
ok((await call(a, { op: 'put' }, await letter(ben, [ana]))).head.error?.includes('signed by the person'), 'a message signed by someone else is refused')
const t = await letter(ana, [ben]); t[t.length - 40] ^= 1; ok((await call(a, { op: 'put' }, t)).head.error, 'an altered message is refused')
r = await call(a, { op: 'put' }, await letter(ana, [ben, eve])); ok(r.head.missing?.[0] === eve.st.i && (await call(b, { op: 'list' })).head.items.length === 1, 'if one recipient is not here, nobody gets it')
const big = await letter(ana, [ben], 'big', 11.5e6), t0 = Date.now(); r = await call(a, { op: 'put' }, big); r = await call(b, { op: 'list' }); const bigN = r.head.items.at(-1).n; r = await call(b, { op: 'get', id: bigN }); ok(Buffer.compare(r.body, Buffer.from(big)) === 0, `a ${(big.length / 1e6).toFixed(1)} MB message goes through in ${((Date.now() - t0) / 1000).toFixed(1)} s, unchanged`)
for (const bad of [{ op: 'constructor' }, { op: 'exec' }, { op: ['list'] }, {}]) { const c = await open(ana); ok(await call(c, bad).then(() => false, () => true), 'unknown operation ' + JSON.stringify(bad) + ' closes the connection') }
{ const c = await open(ana); ok(await call(c, { op: 'list' }, 'x').then(() => false, () => true), 'a body where none belongs closes the connection') }
{ const c = await open(ana); await c.frame(Buffer.from(JSON.stringify({ op: 'put', n: 21e6 }))); ok(await c.receive(() => 1e6).then(() => false, () => true), 'an oversize message is refused before it is sent') }
{ const c = await open(ben); for (const id of ['../../server.key.json', -1, 1.5, null, { a: 1 }]) if (!(await call(c, { op: 'get', id })).head.error) ok(false, 'bad id'); ok(true, 'message numbers cannot be used as paths'); c.sock.destroy() }
await wait(200)
// --- strangers and tricks
const noise = crypto.randomBytes(104), [x, y, z] = await Promise.all([poke(noise), poke('GET / HTTP/1.1\r\n\r\n'.padEnd(200)), poke('')]); ok(x.length + y.length + z.length === 0, 'random bytes, HTTP and an idle connection all get zero bytes back')
{ // record a good first message, then play it back
  const hs = new Noise('IK', true, keyPair(Buffer.from(ana.seed, 'base64url'))), now = Buffer.alloc(8); now.writeBigUInt64BE(BigInt(Date.now())); hs.initialise(PROLOGUE, Buffer.from(addr.key, 'base64url')); const msg = hs.send(now)
  const s = net.connect(P, '127.0.0.1'), read = reader(s); s.write(msg); hs.recv(await read(MSG2)); const c = new Channel(s, read, hs.tx, hs.rx); ok((await call(c, { op: 'list' })).head.items, 'a fresh greeting is answered'); c.sock.destroy(); ok((await poke(msg)).length === 0, 'the same greeting played back gets silence')
}
{ const c = await open(ana), ct = c.tx.encrypt(Buffer.from('{"op":"list","n":0}'), Buffer.alloc(0)), h = Buffer.alloc(2); h.writeUInt16BE(ct.length); ct[3] ^= 1; c.sock.write(Buffer.concat([h, ct])); ok(await c.receive(() => 1e6).then(() => false, () => true), 'one changed bit on the wire closes the connection') }
{ await wait(9000); let hit = 0; for (let i = 0; i < 30; i++) await new Promise(r => { const s = net.connect(P, '127.0.0.1', () => { s.write(crypto.randomBytes(104)); hit++ }); s.on('close', r); s.on('error', r) }); ok(await silent(ana), 'a flood of bad greetings from one address is throttled'); await wait(3500); const c = await open(ana); ok(c, 'and it clears by itself'); c.sock.destroy() }
// --- restart, disk, revocation
srv.kill(); await wait(500); await up(); b = await open(ben); r = await call(b, { op: 'list' }); ok(r.head.items.length === 2, 'waiting mail survives a restart')
const disk = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(f => f.isFile()).map(f => path.join(f.parentPath, f.name)); ok(disk.every(f => (fs.statSync(f).mode & 0o77) === 0) && !disk.some(f => /"text"|"subject"/.test(fs.readFileSync(f, 'latin1'))), 'files are private to the account that runs it, and hold no text')
for (const i of r.head.items) await call(b, { op: 'drop', id: i.n }); ok((await call(b, { op: 'list' })).head.items.length === 0 && !fs.readdirSync(dir, { recursive: true }).some(f => /\.sealed$/.test(f)), 'once collected, nothing is left on disk')
a = await open(ana); await call(a, { op: 'put' }, await letter(ana, [ben])); ok(cli('revoke', 'Ben').s === 0 && await call(b, { op: 'list' }).then(() => false, () => true) && await silent(ben), 'a revoked person is cut off at once, and then gets silence')
ok((await call(a, { op: 'put' }, await letter(ana, [ben]))).head.missing?.length === 1 && !fs.readdirSync(dir, { recursive: true }).some(f => /\.sealed$/.test(f)), 'mail for them is refused, and what was waiting is deleted')
ok(/Ana, laptop .*nothing waiting/.test(cli('list').o) && /Ben .*revoked/.test(cli('list').o), 'the list shows who is on the server')
fs.rmSync(dir, { recursive: true }); console.log(n + ' checks passed'); stop(0)
