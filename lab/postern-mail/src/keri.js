/* ---------------------------------------------------------------------------
   KERI: CESR primitives and a single-signature key event log (KEL),
   and signed exchange messages (exn).
   Primitives (Ed25519, BLAKE3) come from @noble; this file is encoding and
   rules only. Events and messages are KERI 1.0 JSON and parse in keripy unchanged.
--------------------------------------------------------------------------- */
const Keri = (() => {
  const { ed25519, x25519, blake3 } = V
  const enc = new TextEncoder(), dec = new TextDecoder('utf-8', { fatal: true })
  const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

  const b64u = u8 => {
    let s = ''
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000))
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  }
  const unb64u = s => {
    if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s)) throw new Error('Bad base64url')
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/')), out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  }
  const same = (a, b) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i]; return d === 0 }

  // --- CESR ---------------------------------------------------------------
  // One-character codes over 32 raw bytes: one zero pad byte, code replaces the pad's character.
  const CODE = { ed25519: 'D', x25519: 'C', blake3: 'E' }
  const qb64 = (code, raw) => {
    if (raw.length !== 32) throw new Error('CESR: expected 32 bytes')
    const p = new Uint8Array(33); p.set(raw, 1)
    return code + b64u(p).slice(1)
  }
  const raw32 = (code, s) => {
    if (typeof s !== 'string' || s.length !== 44 || s[0] !== code) throw new Error('CESR: expected a ' + code + ' primitive')
    const p = unb64u('A' + s.slice(1))
    if (p[0] !== 0 || qb64(code, p.subarray(1)) !== s) throw new Error('CESR: not canonical')
    return p.slice(1)
  }
  // Indexed Ed25519 signature: code 'A', one index character, 64 raw bytes.
  const sigQb64 = (raw, index = 0) => { const p = new Uint8Array(66); p.set(raw, 2); return 'A' + B64[index] + b64u(p).slice(2) }
  const sigRaw = s => {
    if (typeof s !== 'string' || s.length !== 88 || s.slice(0, 2) !== 'AA') throw new Error('CESR: expected one signature at index 0')
    const p = unb64u('AA' + s.slice(2))
    if (p[0] || p[1] || sigQb64(p.subarray(2)) !== s) throw new Error('CESR: signature not canonical')
    return p.slice(2)
  }
  const digest = bytes => qb64(CODE.blake3, blake3(bytes))
  const HASHES = '#'.repeat(44)

  // --- events -------------------------------------------------------------
  const FIELDS = {
    icp: ['v', 't', 'd', 'i', 's', 'kt', 'k', 'nt', 'n', 'bt', 'b', 'c', 'a'],
    rot: ['v', 't', 'd', 'i', 's', 'p', 'kt', 'k', 'nt', 'n', 'bt', 'br', 'ba', 'a']
  }
  const finish = (ked, labels) => {
    const o = { ...ked, v: 'KERI10JSON000000_' }
    for (const l of labels) o[l] = HASHES
    o.v = 'KERI10JSON' + enc.encode(JSON.stringify(o)).length.toString(16).padStart(6, '0') + '_'
    const d = digest(enc.encode(JSON.stringify(o)))
    for (const l of labels) o[l] = d
    return o
  }
  const labelsFor = ked => ked.t === 'icp' ? ['d', 'i'] : ['d']

  const publicOf = seed => qb64(CODE.ed25519, ed25519.getPublicKey(seed))
  const nextDigest = seed => digest(enc.encode(publicOf(seed)))
  const kemPublic = secret => qb64(CODE.x25519, x25519.getPublicKey(secret))
  const newSeed = () => crypto.getRandomValues(new Uint8Array(32))

  const incept = (seed, nextSeed, kemSecret) => finish({
    v: '', t: 'icp', d: '', i: '', s: '0', kt: '1', k: [publicOf(seed)], nt: '1', n: [nextDigest(nextSeed)],
    bt: '0', b: [], c: [], a: [{ kem: kemPublic(kemSecret) }]
  }, ['d', 'i'])

  const rotate = (state, seed, nextSeed, kemSecret) => finish({
    v: '', t: 'rot', d: '', i: state.i, s: (state.s + 1).toString(16), p: state.d, kt: '1', k: [publicOf(seed)],
    nt: '1', n: [nextDigest(nextSeed)], bt: '0', br: [], ba: [], a: [{ kem: kemPublic(kemSecret) }]
  }, ['d'])

  const sign = (ked, seed) => ({ ked, sig: sigQb64(ed25519.sign(enc.encode(JSON.stringify(ked)), seed)) })

  // --- CESR stream: event, then "-AAB" (one controller signature), then the signature ---
  const toStream = kel => kel.map(e => JSON.stringify(e.ked) + '-AAB' + e.sig).join('')
  const MAX_EVENTS = 2000
  const fromStream = text => {
    const u8 = enc.encode(text), out = []
    let at = 0
    while (at < u8.length) {
      if (out.length >= MAX_EVENTS) throw new Error('KEL is too long')
      const head = dec.decode(u8.subarray(at, at + 24)), m = /^\{"v":"KERI10JSON([0-9a-f]{6})_"/.exec(head)
      if (!m) throw new Error('KEL: not a KERI 1.0 JSON event')
      const size = parseInt(m[1], 16)
      if (size < 60 || at + size + 92 > u8.length) throw new Error('KEL: truncated event')
      const body = dec.decode(u8.subarray(at, at + size)), ked = JSON.parse(body)
      if (JSON.stringify(ked) !== body) throw new Error('KEL: event is not in canonical form')
      const tail = dec.decode(u8.subarray(at + size, at + size + 92))
      if (tail.slice(0, 4) !== '-AAB') throw new Error('KEL: expected one controller signature')
      out.push({ ked, sig: tail.slice(4) })
      at += size + 92
    }
    if (!out.length) throw new Error('KEL is empty')
    return out
  }

  // --- verification -------------------------------------------------------
  // Replays the log from inception. Every rule failure throws; there is no partial success.
  // Signatures already checked in this session are remembered by digest, signature and key.
  const proven = new Set()
  const verify = kel => {
    if (!Array.isArray(kel) || !kel.length) throw new Error('KEL is empty')
    let st = null
    const need = (ok, why) => { if (!ok) throw new Error('KEL event ' + (st ? st.s + 1 : 0) + ': ' + why) }
    const one = (v, why) => { need(Array.isArray(v) && v.length === 1 && typeof v[0] === 'string', why); return v[0] }
    for (const { ked, sig } of kel) {
      need(ked && Object.hasOwn(FIELDS, ked.t), 'unsupported event type')
      need(Object.keys(ked).join() === FIELDS[ked.t].join(), 'unexpected fields')
      const again = finish(ked, labelsFor(ked))
      need(again.d === ked.d && again.v === ked.v, 'digest does not match the content')
      need(Array.isArray(ked.a), 'anchors must be a list')
      need((ked.t === 'icp') === (st === null), st ? 'second inception' : 'log must start with inception')
      if (ked.t === 'icp') {
        need(ked.i === ked.d && ked.s === '0', 'identifier is not self-certifying')
        need(ked.bt === '0' && Array.isArray(ked.b) && !ked.b.length && Array.isArray(ked.c) && !ked.c.length, 'witnesses and config traits are not supported')
      } else {
        need(ked.i === st.i, 'identifier changed')
        need(ked.s === (st.s + 1).toString(16), 'sequence number is not the next one')
        need(ked.p === st.d, 'prior digest does not match')
      }
      let key, kem, next = st && st.n
      need(ked.kt === '1' && ked.nt === '1', 'only single-signature identifiers are supported')
      if (ked.t === 'rot') need(ked.bt === '0' && Array.isArray(ked.br) && !ked.br.length && Array.isArray(ked.ba) && !ked.ba.length, 'witnesses are not supported')
      key = one(ked.k, 'expected one signing key'); raw32(CODE.ed25519, key)
      if (ked.t === 'rot') need(digest(enc.encode(key)) === next, 'new key was not the one committed to in advance')
      next = one(ked.n, 'expected one next-key digest'); raw32(CODE.blake3, next)
      kem = ked.a.length === 1 && ked.a[0] && ked.a[0].kem
      need(typeof kem === 'string', 'no encryption key'); raw32(CODE.x25519, kem)
      const memo = ked.d + sig + key
      let ok = proven.has(memo)
      if (!ok) try { ok = ed25519.verify(sigRaw(sig), enc.encode(JSON.stringify(ked)), raw32(CODE.ed25519, key), { zip215: false }) } catch { ok = false }
      need(ok, 'signature is not valid')
      proven.add(memo)
      st = { i: ked.i, s: ked.t === 'icp' ? 0 : st.s + 1, d: ked.d, k: key, n: next, kem }
    }
    return st
  }

  // Compare a log with the one already pinned for that identifier.
  // 'same' | 'longer' | 'older' | 'fork'. A fork means two histories were signed: duplicity.
  const compare = (pinned, seen) => {
    const n = Math.min(pinned.length, seen.length)
    for (let i = 0; i < n; i++) if (pinned[i].ked.d !== seen[i].ked.d) return 'fork'
    return seen.length > pinned.length ? 'longer' : seen.length < pinned.length ? 'older' : 'same'
  }

  // --- signed messages ------------------------------------------------------
  // A KERI "exn", signed with the key set by one establishment event. The attachment names that event:
  //   -FAB  identifier  sequence number  event digest  -AAB  signature
  // Nothing about the message goes into the log, so the log does not reveal how much someone writes, or when.
  const EXN = 'v,t,d,i,p,dt,r,q,a,e'
  const stamp = () => new Date().toISOString().replace('Z', '000+00:00')
  const exn = (sender, route, a, dt) => finish({ v: '', t: 'exn', d: '', i: sender, p: '', dt, r: route, q: {}, a, e: {} }, ['d'])
  const seqner = n => { const p = new Uint8Array(18); new DataView(p.buffer).setUint32(14, n); return '0A' + b64u(p).slice(2) }
  const attach = (ked, st, seed) => '-FAB' + st.i + seqner(st.s) + st.d + '-AAB' + sigQb64(ed25519.sign(enc.encode(JSON.stringify(ked)), seed))
  // Checks digest and signature against a verified log. Returns the sequence number of the key that signed.
  const checkExn = (kel, st, m, sig, route) => {
    const plain = x => x && typeof x === 'object' && !Array.isArray(x)
    if (!plain(m) || Object.keys(m).join() !== EXN || m.t !== 'exn' || m.r !== route || m.p !== '' || !plain(m.a) || JSON.stringify([m.q, m.e]) !== '[{},{}]' ||
      typeof m.dt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}\+00:00$/.test(m.dt) || isNaN(Date.parse(m.dt))) throw new Error('The message is malformed.')
    const again = finish(m, ['d'])
    if (again.d !== m.d || again.v !== m.v) throw new Error('The message was altered after it was signed.')
    if (m.i !== st.i) throw new Error('The key log belongs to a different identity.')
    const g = typeof sig === 'string' && /^-FAB(E[\w-]{43})(0A[\w-]{22})(E[\w-]{43})-AAB(AA[\w-]{86})$/.exec(sig)
    if (!g || g[1] !== m.i) throw new Error('The signature is malformed.')
    const at = kel.findIndex((e, n) => e.ked.d === g[3] && seqner(n) === g[2])
    if (at < 0) throw new Error('The signing key is not in the sender’s key log.')
    let ok; try { ok = ed25519.verify(sigRaw(g[4]), enc.encode(JSON.stringify(m)), raw32(CODE.ed25519, kel[at].ked.k[0]), { zip215: false }) } catch { ok = false }
    if (!ok) throw new Error('The signature is not valid.')
    return at
  }

  // Read-aloud fingerprint: 80 bits of BLAKE3 over the identifier, in Crockford base32.
  const CROCK = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
  const base32 = u8 => { let bits = 0, n = 0, s = ''; for (const b of u8) { n = (n << 8) | b; bits += 8; while (bits >= 5) { s += CROCK[(n >> (bits - 5)) & 31]; bits -= 5 } n &= (1 << bits) - 1 } return s }
  const group = s => s.match(/.{4}/g).join('-')
  const fingerprint = aid => group(base32(blake3(enc.encode('postern-mail fingerprint ' + aid)).subarray(0, 10)))
  const printOf = bytes => group(base32(blake3(bytes).subarray(0, 10)))
  const readFingerprint = s => s.toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1')
  const suggestPassphrase = () => group(base32(crypto.getRandomValues(new Uint8Array(15)))).toLowerCase()

  return { b64u, unb64u, same, qb64, raw32, CODE, digest, incept, rotate, sign, toStream, fromStream, verify, compare, exn, attach, checkExn, stamp,
    fingerprint, printOf, readFingerprint, suggestPassphrase, newSeed, publicOf, kemPublic, nextDigest, enc, dec }
})()
