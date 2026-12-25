/* ---------------------------------------------------------------------------
   Joining a Postern mail server. Two short texts, each passed on by a person:
     pmail://host:port/<server key>    the server's address, and the key that proves it is that server
     pmj1-<...>                        a join code: identity, connection key, name, checksum
   Both hold public keys only. Whoever runs the server adds the code after hearing its fingerprint.
--------------------------------------------------------------------------- */
const Join = (() => {
  const { enc, dec, b64u, unb64u } = Keri
  const join = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length } return out }
  const check = body => V.blake3(join(enc.encode('postern-mail join check'), body)).subarray(0, 4)
  // Printable names only: they end up on the operator's terminal.
  const tidy = s => String(s).normalize('NFC').replace(/[^\p{L}\p{N} .,'()_-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 40)
  const print = body => Keri.printOf(join(enc.encode('postern-mail join '), body))
  const make = (aid, pub, name) => { const body = join(Keri.raw32('E', aid), pub, enc.encode(tidy(name))); return { code: 'pmj1-' + b64u(join(body, check(body))), print: print(body) } }
  const read = code => {
    const m = /^pmj1-([\w-]{91,400})$/.exec(String(code).trim()); let all; try { all = unb64u(m[1]) } catch { throw new Error('That is not a join code.') }
    const body = all.subarray(0, -4); if (!Keri.same(check(body), all.subarray(-4))) throw new Error('That join code was cut short or changed. Copy it again.')
    return { aid: Keri.qb64('E', body.subarray(0, 32)), pub: b64u(body.subarray(32, 64)), name: tidy(dec.decode(body.subarray(64))), print: print(body) }
  }
  const address = (host, port, key) => `pmail://${host}:${port}/${key}`
  const readAddress = s => {
    const m = /^pmail:\/\/([A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?):(\d{1,5})\/([\w-]{43})$/.exec(String(s).trim())
    if (!m || +m[2] < 1 || +m[2] > 65535) throw new Error('That is not a mail server address. It starts with pmail:// and is printed when the server starts.')
    return { host: m[1], port: +m[2], key: m[3] }
  }
  const serverPrint = key => Keri.printOf(join(enc.encode('postern-mail server '), unb64u(key)))
  return { make, read, address, readAddress, serverPrint, tidy }
})()
