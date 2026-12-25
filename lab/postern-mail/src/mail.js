/* ---------------------------------------------------------------------------
   Ordinary email: building the envelope that carries a sealed message, and
   reading mail from outside. HTML is only ever turned into text and link labels.
--------------------------------------------------------------------------- */
const Mail = (() => {
  const { enc, dec, b64u } = Keri
  // ASCII only, one address, no spaces, quotes or line breaks: safe to place in a header as it is.
  const isAddress = s => typeof s === 'string' && s.length <= 254 && /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/.test(s)

  // --- outgoing: fixed subject, bare addresses, one short text part, one attachment ---
  const b64lines = u8 => { const out = []; for (let i = 0; i < u8.length; i += 57) out.push(btoa(String.fromCharCode.apply(null, u8.subarray(i, i + 57)))); return out.join('\r\n') }
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  const rfcDate = d => { const p = n => String(n).padStart(2, '0'); return `${DAYS[d.getUTCDay()]}, ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} +0000` }
  const build = ({ from, to, cc = [], subject, text, file }) => {
    for (const a of [from, ...to, ...cc]) if (!isAddress(a)) throw new Error('“' + a + '” is not an email address this app can use.')
    if (!/^[\x20-\x7e]{1,120}$/.test(subject) || !/^[\w .-]{1,80}$/.test(file.name)) throw new Error('Bad header')
    const edge = '=_' + b64u(Vault.rand(18)), id = b64u(Vault.rand(18))
    const part = (type, extra, bytes) => [`--${edge}`, `Content-Type: ${type}`, ...extra, 'Content-Transfer-Encoding: base64', '', b64lines(bytes)]
    return enc.encode([
      `From: <${from}>`, `To: ${to.map(a => `<${a}>`).join(',\r\n ')}`, ...(cc.length ? [`Cc: ${cc.map(a => `<${a}>`).join(',\r\n ')}`] : []),
      `Subject: ${subject}`, `Date: ${rfcDate(new Date())}`, `Message-ID: <${id}@${from.split('@')[1]}>`, 'MIME-Version: 1.0', `Content-Type: multipart/mixed; boundary="${edge}"`, '',
      ...part('text/plain; charset=utf-8', [], enc.encode(text)),
      ...part('application/json', [`Content-Disposition: attachment; filename="${file.name}"`], file.bytes),
      `--${edge}--`, ''].join('\r\n'))
  }

  // --- HTML to text. DOMParser makes an inert document: no scripts run and nothing loads. It is never put on the page. ---
  const policy = self.trustedTypes ? trustedTypes.createPolicy('pmail-inert', { createHTML: s => s }) : { createHTML: s => s }
  const SKIP = new Set(['script', 'style', 'head', 'title', 'template', 'noscript', 'object', 'iframe', 'svg', 'math', 'select', 'button', 'textarea', 'audio', 'video'])
  const BLOCK = new Set(['p', 'div', 'table', 'tr', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'hr', 'section', 'article', 'header', 'footer', 'address', 'dl', 'dt', 'dd', 'center', 'form'])
  const web = u => { try { const x = new URL(u); return x.protocol === 'https:' || x.protocol === 'http:' ? x : null } catch { return null } }
  const fromHtml = html => {
    const doc = new DOMParser().parseFromString(policy.createHTML(html.slice(0, 5e6)), 'text/html'), segs = []; let remote = 0, tail = '\n\n'
    const put = s => { if (!s) return; const last = segs[segs.length - 1]; if (last && !last.href) last.t += s; else segs.push({ t: s }); tail = (tail + s).slice(-2) }
    const line = n => { while (!tail.endsWith('\n'.repeat(n))) put('\n') }
    const walk = (node, deep) => {
      if (deep > 600) return
      for (const c of node.childNodes) {
        if (c.nodeType === 3) { let t = c.data.replace(/[\s\u200b\u200c\u200d\u2060\ufeff\u00ad\u034f]+/g, ' '); if (/\s$/.test(tail)) t = t.replace(/^ /, ''); put(t); continue }
        if (c.nodeType !== 1) continue
        const tag = c.localName, st = (c.getAttribute('style') || '').replace(/\s/g, '').toLowerCase()
        if (tag === 'img') { if (web(c.getAttribute('src') || '')) remote++; const alt = (c.getAttribute('alt') || '').trim(); if (alt) put('[' + alt.slice(0, 200) + ']'); continue }
        if (SKIP.has(tag) || c.hasAttribute('hidden') || /display:none|visibility:hidden|font-size:0(px|pt|em)?(;|$)|max-height:0/.test(st)) continue
        if (tag === 'br') { put('\n'); continue }
        const link = tag === 'a' && web(c.getAttribute('href') || '')
        if (link) { const label = c.textContent.replace(/\s+/g, ' ').trim().slice(0, 300) || (c.querySelector('img') ? 'Picture link' : ''); if (label) { segs.push({ t: label, href: link.href }); tail = 'x' } continue }
        const b = BLOCK.has(tag); if (b) line(1); if (tag === 'li') put('· '); if (tag === 'td' || tag === 'th') { if (!/\s$/.test(tail)) put('  ') }
        walk(c, deep + 1); if (b) line(/^(p|h\d|table|ul|ol|blockquote)$/.test(tag) ? 2 : 1)
      }
    }
    walk(doc.body, 0)
    return { segs, remote }
  }
  // Plain text, with the web addresses in it picked out.
  const fromText = text => {
    const segs = []; let at = 0
    for (const m of text.matchAll(/https?:\/\/[^\s<>"'“”]+/g)) {
      const raw = m[0].replace(/[).,;:!?\]}]+$/, ''), u = web(raw); if (!u) continue
      if (m.index > at) segs.push({ t: text.slice(at, m.index) }); segs.push({ t: raw, href: u.href }); at = m.index + raw.length
    }
    if (at < text.length) segs.push({ t: text.slice(at) })
    return segs
  }
  // A link whose label names one site and whose address is another.
  const site = host => host.toLowerCase().replace(/^www\./, '')
  const lies = seg => { const m = seg.href && /(?:^|[\s/@(])((?:[a-z0-9-]+\.)+[a-z]{2,})(?=$|[\s/:?#)])/i.exec(seg.t); if (!m) return false; const a = site(m[1]), b = site(new URL(seg.href).hostname); return !(a === b || b.endsWith('.' + a)) }

  const parse = async raw => {
    const e = await V.PostalMime.parse(raw, { attachmentEncoding: 'arraybuffer', maxNestingDepth: 50 })
    const clean = s => String(s || '').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+/g, ' ').trim()
    const who = a => a && a.address ? { name: clean(a.name).slice(0, 120), addr: clean(a.address).slice(0, 254) } : null
    const files = e.attachments.map(a => ({ name: clean(a.filename) || 'attachment', type: clean(a.mimeType), bytes: typeof a.content === 'string' ? enc.encode(a.content) : new Uint8Array(a.content) }))
    const htm = e.html ? fromHtml(e.html) : { segs: [], remote: 0 }, words = s => s.reduce((n, x) => n + x.t.trim().length, 0)
    // The HTML part is what other clients show, so it is what gets read here too: a different plain part cannot hide.
    const segs = words(htm.segs) ? htm.segs : fromText((e.text || '').slice(0, 5e5))
    return { from: who(e.from) || { name: '', addr: '' }, reply: who(e.replyTo && e.replyTo[0]), subject: clean(e.subject).slice(0, 300), date: e.date && !isNaN(Date.parse(e.date)) ? new Date(e.date).toISOString() : '', files, segs, remote: htm.remote }
  }
  return { isAddress, build, parse, fromText, fromHtml, lies, web, dec }
})()
