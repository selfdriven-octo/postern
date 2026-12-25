/* ---------------------------------------------------------------------------
   Sealed workbook file. Plain JSON, so it survives mail and chat:
     { v, m, kel, ct }
   m     manifest: who, which document, which version, which version before it,
         digest of the ciphertext, and the content key wrapped to each recipient
   kel   the author's key event log as a CESR stream, up to the event that anchors m
   ct    AES-256-GCM ciphertext, base64url
   Content: AES-256-GCM under a fresh key. Key wrapping: HPKE (RFC 9180) to X25519 keys
   published in each identity's log. Signature: the KEL event that anchors the manifest digest.
--------------------------------------------------------------------------- */
const Sealed = (() => {
  const { enc, dec, b64u, unb64u } = Keri
  const MAGIC = enc.encode('{"v":"psheet/1",')
  const SUITE = 'DHKEM-X25519-HKDF-SHA256.HKDF-SHA256.A256GCM'
  const INFO = enc.encode('postern-sheets/1 content key')
  const hpke = new V.CipherSuite({ kem: new V.DhkemX25519HkdfSha256(), kdf: new V.HkdfSha256(), aead: new V.Aes256Gcm() })
  const MAN = ['v', 'd', 'i', 'doc', 'n', 'p', 'dt', 'suite', 'iv', 'ct', 'to'], TO = ['i', 'k', 'ek', 'wk']
  const buf = u8 => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength)
  const isMagic = u8 => u8.length > MAGIC.length && Keri.same(u8.subarray(0, MAGIC.length), MAGIC)
  const bind = (m, to = '') => enc.encode(JSON.stringify([m.v, m.i, m.doc, m.n, m.p, m.dt, to]))

  // Padme padding, 4 KiB at least: the length gives away the size to within about 12%.
  const padded = n => {
    if (n <= 4096) return 4096
    const e = Math.floor(Math.log2(n)), step = 2 ** (e - Math.floor(Math.log2(e)) - 1)
    return Math.ceil(n / step) * step
  }
  const pack = (meta, xlsx) => {
    const h = enc.encode(JSON.stringify(meta)), len = 8 + h.length + xlsx.length
    const out = new Uint8Array(padded(len)), dv = new DataView(out.buffer)
    dv.setUint32(0, h.length); dv.setUint32(4, xlsx.length); out.set(h, 8); out.set(xlsx, 8 + h.length)
    return out
  }
  const unpack = u8 => {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.length), h = dv.getUint32(0), n = dv.getUint32(4)
    if (8 + h + n > u8.length) throw new Error('Sealed content is malformed.')
    return { meta: JSON.parse(dec.decode(u8.subarray(8, 8 + h))), xlsx: u8.slice(8 + h, 8 + h + n) }
  }

  // Encrypts and builds the manifest. It carries no authority until its digest is anchored in the author's log.
  const make = async ({ author, doc, n, prior, meta, xlsx, recipients }) => {
    const m = { v: 'psheet/1', d: '', i: author, doc, n, p: prior || '', dt: new Date().toISOString(), suite: SUITE, iv: '', ct: '', to: [] }
    const ck = Vault.rand(32), iv = Vault.rand(12), key = await Vault.aesKey(ck)
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: bind(m) }, key, pack(meta, xlsx)))
    m.iv = b64u(iv); m.ct = Keri.digest(ct)
    for (const r of recipients) {
      const pk = await hpke.kem.deserializePublicKey(buf(Keri.raw32('C', r.kem)))
      const s = await hpke.seal({ recipientPublicKey: pk, info: buf(INFO) }, buf(ck), buf(bind(m, r.aid)))
      m.to.push({ i: r.aid, k: r.kem, ek: b64u(new Uint8Array(s.enc)), wk: b64u(new Uint8Array(s.ct)) })
    }
    ck.fill(0)
    m.d = Keri.said(m)
    return { m, ct }
  }

  const write = (m, kelStream, ct) => enc.encode(JSON.stringify({ v: 'psheet/1', m, kel: kelStream, ct: b64u(ct) }))

  // Structure, digests, log and anchor. Nothing is decrypted here and no trust decision is made.
  const read = u8 => {
    if (!isMagic(u8)) throw new Error('Not a sealed workbook.')
    let h; try { h = JSON.parse(dec.decode(u8)) } catch { throw new Error('The sealed file is cut short or malformed.') }
    const m = h && h.m, str = x => typeof x === 'string'
    const shape = m && Object.keys(m).join() === MAN.join() && m.v === 'psheet/1' && m.suite === SUITE &&
      [m.d, m.i, m.doc, m.p, m.dt, m.iv, m.ct].every(str) && /^[\w-]{22}$/.test(m.doc) && Number.isInteger(m.n) && m.n > 0 && !isNaN(Date.parse(m.dt)) &&
      Array.isArray(m.to) && m.to.length > 0 && m.to.length <= 256 && m.to.every(t => t && Object.keys(t).join() === TO.join() && TO.every(k => str(t[k])))
    if (!shape || !str(h.kel) || !str(h.ct)) throw new Error('The sealed file is malformed.')
    const ct = unb64u(h.ct)
    if (Keri.said(m) !== m.d) throw new Error('The manifest was altered after it was signed.')
    if (Keri.digest(ct) !== m.ct) throw new Error('The encrypted content was altered after it was signed.')
    const kel = Keri.fromStream(h.kel), st = Keri.verify(kel)
    if (st.i !== m.i) throw new Error('The key log belongs to a different identity.')
    const at = Keri.anchoredAt(kel, m.d)
    if (at < 0) throw new Error('The author’s key log does not anchor this version.')
    return { m, ct, kel, at }
  }

  // Decrypts with whichever of our X25519 keys the content key was wrapped to.
  const open = async ({ m, ct }, aid, kemSecrets) => {
    const t = m.to.find(x => x.i === aid && Object.hasOwn(kemSecrets, x.k))
    if (!t) throw new Error('This file is not sealed to this identity.')
    const sk = await hpke.kem.importKey('raw', buf(unb64u(kemSecrets[t.k])), false)
    let ck
    try { ck = new Uint8Array(await hpke.open({ recipientKey: sk, enc: buf(unb64u(t.ek)), info: buf(INFO) }, buf(unb64u(t.wk)), buf(bind(m, aid)))) } catch { throw new Error('The content key could not be unwrapped.') }
    const key = await Vault.aesKey(ck); ck.fill(0)
    let plain
    try { plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(m.iv), additionalData: bind(m) }, key, ct)) } catch { throw new Error('Decryption failed. The file does not match its manifest.') }
    return unpack(plain)
  }
  return { isMagic, make, write, read, open }
})()

