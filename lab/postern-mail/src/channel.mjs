/* The encrypted channel between an app's bridge and a Postern mail server.
   Noise_IK_25519_ChaChaPoly_BLAKE2b from noise-handshake, as in Postern, carried over TCP because mail does not fit in datagrams.
     caller -> server   104 bytes: Noise message 1, with the time as its payload
     server -> caller    48 bytes: Noise message 2. Anyone the server does not know gets nothing at all.
     then               [length:2][ciphertext], nonce counted by both ends
   A request or reply is one JSON frame, then `n` bytes of body in further frames. */
import net from 'node:net'
import Noise from 'noise-handshake'
import Cipher from 'noise-handshake/cipher.js'
import curve from 'noise-handshake/dh.js'

export const PROLOGUE = Buffer.from('pmail-post/1'), MSG1 = 104, MSG2 = 48
const MAX_FRAME = 65535 - 16, NONE = Buffer.alloc(0)
export const keyPair = secret => curve.generateKeyPair(Buffer.from(secret))

// Reads exact byte counts from a socket, holding back the sender when nobody is waiting.
export const reader = sock => {
  let parts = [], have = 0, want = null, dead = null
  const pump = () => {
    if (!want) { if (have > 262144) sock.pause(); return }
    if (have >= want.n) { const all = Buffer.concat(parts), w = want; want = null; parts = all.length > w.n ? [all.subarray(w.n)] : []; have = all.length - w.n; w.res(all.subarray(0, w.n)) } else if (dead) { const w = want; want = null; w.rej(dead) } else sock.resume()
  }
  const end = () => { dead ||= new Error('closed'); pump() }
  sock.on('data', d => { parts.push(d); have += d.length; pump() }); sock.on('close', end); sock.on('end', end); sock.on('error', end)
  return n => new Promise((res, rej) => { want = { n, res, rej }; pump() })
}

export class Channel {
  constructor (sock, read, tx, rx) { this.sock = sock; this.read = read; this.tx = new Cipher(Buffer.from(tx)); this.rx = new Cipher(Buffer.from(rx)) }
  async frame (bytes) {
    if (this.tx.nonce > 0xfffffff0) throw new Error('closed')       // the nonce must never repeat
    const ct = this.tx.encrypt(bytes, NONE), head = Buffer.alloc(2); head.writeUInt16BE(ct.length)
    if (this.sock.destroyed) throw new Error('closed')
    if (!this.sock.write(Buffer.concat([head, ct]))) await new Promise((res, rej) => { const done = () => { this.sock.off('drain', done); this.sock.off('close', gone); res() }, gone = () => { this.sock.off('drain', done); rej(new Error('closed')) }; this.sock.on('drain', done); this.sock.on('close', gone) })
  }
  async take () { const n = (await this.read(2)).readUInt16BE(0); if (n < 16 || this.rx.nonce > 0xfffffff0) throw new Error('closed'); return this.rx.decrypt(await this.read(n), NONE) }
  async send (head, body = NONE) { await this.frame(Buffer.from(JSON.stringify({ ...head, n: body.length }))); for (let i = 0; i < body.length; i += MAX_FRAME) await this.frame(body.subarray(i, i + MAX_FRAME)) }
  // limit(head) says how large a body may follow. It is asked before any of the body is read.
  async receive (limit) {
    const head = JSON.parse((await this.take()).toString('utf8'))
    if (!head || typeof head !== 'object' || !Number.isInteger(head.n) || head.n < 0 || head.n > limit(head)) throw new Error('closed')
    const out = Buffer.alloc(head.n); let at = 0
    while (at < head.n) { const p = await this.take(); if (!p.length || at + p.length > head.n) throw new Error('closed'); p.copy(out, at); at += p.length }
    return { head, body: out }
  }
}

// The calling side. Rejects with code SILENT when the server accepts the connection but says nothing.
export const dial = ({ host, port, key, seed }) => new Promise((res, rej) => {
  const sock = net.connect({ host, port, noDelay: true, keepAlive: true, keepAliveInitialDelay: 30000 }), read = reader(sock); let sent = false
  const fail = e => { clearTimeout(t); sock.destroy(); rej(sent ? Object.assign(new Error('silent'), { code: 'SILENT' }) : e) }, t = setTimeout(() => fail(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })), 12000)
  sock.once('error', fail)
  sock.once('connect', async () => {
    try {
      const hs = new Noise('IK', true, keyPair(Buffer.from(seed, 'base64url'))), now = Buffer.alloc(8); now.writeBigUInt64BE(BigInt(Date.now()))
      hs.initialise(PROLOGUE, Buffer.from(key, 'base64url')); sock.write(hs.send(now)); sent = true
      hs.recv(await read(MSG2)); clearTimeout(t); res(new Channel(sock, read, hs.tx, hs.rx))
    } catch (e) { fail(e) }
  })
})
