/* ---------------------------------------------------------------------------
   Sealed message file. Plain JSON, carried as an email attachment or by hand:
     { v, m, sig, kel, ct }
   m     a KERI exn on route /postern/mail: who, when, digest of the ciphertext,
         and the content key wrapped to each recipient
   sig   CESR attachment: the sender's signature over m, naming the event that set the key
   kel   the sender's key event log as a CESR stream
   ct    AES-256-GCM ciphertext, base64url: subject, text, addresses and attachments
   Key wrapping: HPKE (RFC 9180) to the X25519 key published in each identity's log.
   The recipient list is signed, so a message passed on to someone else shows it was not for them.
--------------------------------------------------------------------------- */
const Sealed = (() => {
  const { enc, dec, b64u, unb64u } = Keri
  const MAGIC = enc.encode('{"v":"pmail/1",'), ROUTE = '/postern/mail'
  const SUITE = 'DHKEM-X25519-HKDF-SHA256.HKDF-SHA256.A256GCM'
  const INFO = enc.encode('postern-mail/1 content key')
  const MAX = 40e6
  const hpke = new V.CipherSuite({ kem: new V.DhkemX25519HkdfSha256(), kdf: new V.HkdfSha256(), aead: new V.Aes256Gcm() })
  const buf = u8 => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength)
  const isMagic = u8 => u8.length > MAGIC.length && Keri.same(u8.subarray(0, MAGIC.length), MAGIC)
  const bind = (from, dt, to = '') => enc.encode(JSON.stringify(['pmail/1', from, dt, to]))

  // Padme padding, 4 KiB at least: the length gives away the size to within about 12%.
  const padded = n => {
    if (n <= 4096) return 4096
    const e = Math.floor(Math.log2(n)), step = 2 ** (e - Math.floor(Math.log2(e)) - 1)
    return Math.ceil(n / step) * step
  }
  const pack = (meta, files) => {
    const h = enc.encode(JSON.stringify(meta)), len = 4 + h.length + files.reduce((n, f) => n + f.length, 0)
    const out = new Uint8Array(padded(len)); new DataView(out.buffer).setUint32(0, h.length); out.set(h, 4)
    let at = 4 + h.length; for (const f of files) { out.set(f, at); at += f.length }
    return out
  }
  // The sender is enrolled by now, but their device may not be honest. Every field is checked before use.
  const unpack = u8 => {
    const bad = () => { throw new Error('The sealed content is malformed.') }, n = new DataView(u8.buffer, u8.byteOffset, u8.length).getUint32(0)
    if (4 + n > u8.length) bad()
    let x; try { x = JSON.parse(dec.decode(u8.subarray(4, 4 + n))) } catch { bad() }
    const str = (v, max) => typeof v === 'string' ? v.slice(0, max) : bad()
    const list = (v, max) => Array.isArray(v) && v.length <= max ? v : bad()
    const people = v => list(v, 256).map(p => ({ i: str(p && p.i, 44), addr: str(p.addr, 254) }))
    let at = 4 + n
    const files = list(x && x.files, 100).map(f => {
      if (!f || !Number.isInteger(f.size) || f.size < 0 || at + f.size > u8.length) bad()
      const bytes = u8.slice(at, at + f.size); at += f.size
      return { name: str(f.name, 200), type: str(f.type, 120), bytes }
    })
    return { subject: str(x.subject, 300), text: str(x.text, 2e6), from: str(x.from, 254), to: people(x.to), cc: people(x.cc), re: str(x.re, 44), files }
  }

  // sign(message) returns the CESR attachment. Private keys stay with the caller.
  const make = async ({ me, kelStream, sign, meta, files, recipients }) => {
    const dt = Keri.stamp(), ck = Vault.rand(32), iv = Vault.rand(12), key = await Vault.aesKey(ck)
    const body = { ...meta, files: files.map(f => ({ name: f.name, type: f.type, size: f.bytes.length })) }
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: bind(me, dt) }, key, pack(body, files.map(f => f.bytes))))
    const to = []
    for (const r of recipients) {
      const pk = await hpke.kem.deserializePublicKey(buf(Keri.raw32('C', r.kem)))
      const s = await hpke.seal({ recipientPublicKey: pk, info: buf(INFO) }, buf(ck), buf(bind(me, dt, r.aid)))
      to.push({ i: r.aid, k: r.kem, ek: b64u(new Uint8Array(s.enc)), wk: b64u(new Uint8Array(s.ct)) })
    }
    ck.fill(0)
    const m = Keri.exn(me, ROUTE, { suite: SUITE, iv: b64u(iv), ct: Keri.digest(ct), to }, dt)
    const bytes = enc.encode(JSON.stringify({ v: 'pmail/1', m, sig: await sign(m), kel: kelStream, ct: b64u(ct) }))
    if (bytes.length > MAX) throw new Error('That message is too large to send.')
    return { d: m.d, dt, bytes }
  }

  // Structure, digests, key log and signature. Nothing is decrypted here and no trust decision is made.
  const read = u8 => {
    if (!isMagic(u8)) throw new Error('Not a sealed message.')
    if (u8.length > MAX) throw new Error('The sealed message is too large.')
    let h; try { h = JSON.parse(dec.decode(u8)) } catch { throw new Error('The sealed message is cut short or malformed.') }
    const str = x => typeof x === 'string', a = h && h.m && h.m.a
    if (Object.keys(h).join() !== 'v,m,sig,kel,ct' || !str(h.kel) || !str(h.ct) || !a) throw new Error('The sealed message is malformed.')
    const kel = Keri.fromStream(h.kel), st = Keri.verify(kel), sn = Keri.checkExn(kel, st, h.m, h.sig, ROUTE)
    const ok = Object.keys(a).join() === 'suite,iv,ct,to' && a.suite === SUITE && str(a.iv) && str(a.ct) && Array.isArray(a.to) && a.to.length > 0 && a.to.length <= 256 &&
      a.to.every(t => t && Object.keys(t).join() === 'i,k,ek,wk' && Object.values(t).every(str))
    if (!ok) throw new Error('The sealed message is malformed.')
    const ct = unb64u(h.ct)
    if (Keri.digest(ct) !== a.ct) throw new Error('The encrypted content was altered after it was signed.')
    return { m: h.m, ct, kel, st, sn }
  }

  // Decrypts with whichever of our X25519 keys the content key was wrapped to.
  const open = async ({ m, ct }, aid, kemSecrets) => {
    const t = m.a.to.find(x => x.i === aid && Object.hasOwn(kemSecrets, x.k))
    if (!t) throw new Error('This message is not sealed to you.')
    const sk = await hpke.kem.importKey('raw', buf(unb64u(kemSecrets[t.k])), false)
    let ck
    try { ck = new Uint8Array(await hpke.open({ recipientKey: sk, enc: buf(unb64u(t.ek)), info: buf(INFO) }, buf(unb64u(t.wk)), buf(bind(m.i, m.dt, aid)))) } catch { throw new Error('The content key could not be unwrapped.') }
    const key = await Vault.aesKey(ck); ck.fill(0)
    let plain
    try { plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(m.a.iv), additionalData: bind(m.i, m.dt) }, key, ct)) } catch { throw new Error('Decryption failed. The content does not match the message.') }
    return unpack(plain)
  }
  return { isMagic, make, read, open, padded }
})()

/* ---------------------------------------------------------------------------
   Card: an identity's public side, signed by itself. { v, m, sig, kel }
   m is a KERI exn on route /postern/card with the name and address it wants to be known by.
   A card proves nothing about who holds it. Reading the fingerprint aloud does that.
--------------------------------------------------------------------------- */
const Card = (() => {
  const { enc, dec } = Keri, MAGIC = enc.encode('{"v":"pmail-card/1",'), ROUTE = '/postern/card'
  const isMagic = u8 => u8.length > MAGIC.length && Keri.same(u8.subarray(0, MAGIC.length), MAGIC)
  const make = async (me, kelStream, label, addr, sign) => { const m = Keri.exn(me, ROUTE, { label, addr }, Keri.stamp()); return JSON.stringify({ v: 'pmail-card/1', m, sig: await sign(m), kel: kelStream }) }
  const read = text => {
    let c; try { c = JSON.parse(text) } catch { c = null }
    if (!c || c.v !== 'pmail-card/1' || typeof c.kel !== 'string' || !c.m || !c.m.a || typeof c.m.a.label !== 'string' || typeof c.m.a.addr !== 'string') throw new Error('That is not a Postern Mail card.')
    const kel = Keri.fromStream(c.kel), st = Keri.verify(kel), sn = Keri.checkExn(kel, st, c.m, c.sig, ROUTE)
    if (sn !== st.s) throw new Error('That card was signed with a key its owner has replaced. Ask for a new one.')
    return { kel, st, dt: c.m.dt, label: c.m.a.label.slice(0, 60), addr: Mail.isAddress(c.m.a.addr) ? c.m.a.addr : '' }
  }
  return { isMagic, make, read, dec }
})()
