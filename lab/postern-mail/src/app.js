/* ---------------------------------------------------------------------------
   Interface. Text from messages, files and other people only ever becomes text nodes.
--------------------------------------------------------------------------- */
{
/*UI*/
  const { enc, dec } = Keri
  const S = () => Vault.state
  const myKel = () => Keri.fromStream(S().kel), myState = () => Keri.verify(myKel())
  const contact = aid => S().contacts.find(c => c.aid === aid)
  const nameOf = (aid, addr) => aid === myState().i ? 'You' : (contact(aid) || {}).label || addr || 'Not enrolled, ' + cut(aid)
  const day = t => { const d = new Date(t), n = new Date(); return d.toDateString() === n.toDateString() ? d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(d.getFullYear() !== n.getFullYear() ? { year: 'numeric' } : {}) }) }
  const size = n => n < 1000 ? n + ' bytes' : n < 1e6 ? Math.round(n / 1000) + ' KB' : (n / 1e6).toFixed(1) + ' MB'
  const plural = (n, one) => n + ' ' + one + (n === 1 ? '' : 's')
  const store = obj => Vault.sealBlob(enc.encode(JSON.stringify(obj)))
  const load = async id => JSON.parse(dec.decode(await Vault.readBlob(id)))
  const commit = (puts = [], dels = []) => serial(() => Vault.commit(puts, dels))
  const sealFiles = async files => { const recs = [], puts = []; for (const f of files) { const [b, box] = await Vault.sealBlob(f.bytes); recs.push({ name: f.name, type: f.type, size: f.bytes.length, blob: b }); puts.push([b, box]) } return { recs, puts } }
  const signer = m => Vault.withSecrets(k => { const seed = Keri.unb64u(k.sign); try { return Keri.attach(m, myState(), seed) } finally { seed.fill(0) } })
  const snippet = s => s.replace(/^>.*$/gm, '').replace(/\s+/g, ' ').trim().slice(0, 160)

  // ======================= the bridge: raw messages in and out =======================
  // Present only when the page was served by the bridge program on this computer. Nothing else is ever contacted.
  const Bridge = (() => {
    const here = document.documentElement.dataset.bridge === 'on'
    let token = ''
    if (here) {
      if (location.hash.length > 20) { token = location.hash.slice(1); history.replaceState(null, '', '/'); try { sessionStorage.setItem('bridge', token) } catch {} } else try { token = sessionStorage.getItem('bridge') || '' } catch {}
    }
    const raw = async (op, args = {}) => {
      let r
      try { r = await fetch('/api/' + op, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Postern': token }, body: JSON.stringify(args) }) } catch { const e = new Error('The bridge is not answering. If you restarted it, open the new link it printed.'); e.gone = true; throw e }
      if (r.ok) return r
      const e = new Error((await r.json().catch(() => ({}))).error || 'The bridge could not do that.'); throw e
    }
    const account = pass => { const a = S().account; return { imapHost: a.imapHost, imapPort: a.imapPort, smtpHost: a.smtpHost, smtpPort: a.smtpPort, user: a.user, pass } }
    const silent = 'Your mail server did not answer. It stays silent to anyone it does not know, so check that your join code was added, and that this computer’s clock is right.'
    const connect = async () => {
      const a = S().account
      if (a.kind !== 'post') return raw('connect', account(await Vault.withSecrets(k => k.mail || '')))
      try { await raw('postopen', { host: a.host, port: a.port, key: a.key, seed: await Vault.withSecrets(k => k.post || '') }) } catch (e) { if (e.message !== 'silent') throw e; const x = new Error(silent); x.silent = true; throw x }
    }
    // The bridge forgets the password when idle, so a dropped session is set up again once.
    const call = async (op, args) => { try { return await raw(op, args) } catch (e) { if (e.message !== 'not connected') throw e; await connect(); return raw(op, args) } }
    return { here, raw, connect, json: async (op, args) => (await call(op, args)).json(), bytes: async (op, args) => new Uint8Array(await (await call(op, args)).arrayBuffer()) }
  })()
  const online = () => Bridge.here && !!S().account
  const onPost = () => online() && S().account.kind === 'post', onEmail = () => online() && S().account.kind !== 'post'
  const myAddr = () => (S().account && S().account.addr) || S().addr

  // ======================= messages arriving =======================
  const LATE = 86400000
  const seenBefore = d => S().seen.includes(d)
  const remember = d => { const s = S().seen; s.push(d); if (s.length > 50000) s.splice(0, s.length - 50000) }

  const hold = async (u8, why, ctx) => {
    const s = S(), print = Keri.digest(u8)
    if (seenBefore(print) || s.msgs.some(m => m.print === print)) return 'dup'
    const [b, box] = await Vault.sealBlob(u8)
    s.msgs.push({ id: newId(), box: 'held', print, why, aid: ctx.aid || '', enrol: !!ctx.enrol, late: !!ctx.late, addr: ctx.addr || '', subject: 'Sealed message', date: ctx.arrived || new Date().toISOString(), arrived: ctx.arrived || '', unread: true, uid: ctx.uid || 0, body: b, files: [], sample: !!ctx.sample })
    await commit([[b, box]]); return 'held'
  }
  // Every sealed message takes this path, whether it came from the mail server, a file or the sample sender.
  const acceptSealed = async (u8, ctx = {}) => {
    const s = S(), me = myState(), no = (why, more) => hold(u8, why, { ...ctx, ...more })
    let r; try { r = Sealed.read(u8) } catch (e) { return no(e.message) }
    if (seenBefore(r.m.d)) return 'dup'
    const a = r.m.i, c = contact(a); let moved = false, old = false
    if (a === me.i) {
      if (/fork|longer/.test(Keri.compare(myKel(), r.kel))) return no('Signed with your keys, but not by this copy of your vault. If you restored a backup elsewhere, use only one copy. If you did not, rotate your keys.', { aid: a })
    } else {
      if (!c) return no('You have not enrolled this sender, so the message has not been opened.', { aid: a, enrol: true })
      if (c.revoked) return no('You revoked ' + c.label + ', so the message has not been opened.', { aid: a })
      const was = Keri.fromStream(c.kel), how = Keri.compare(was, r.kel)
      if (how === 'fork') return no(c.label + '’s key log conflicts with the one you hold. Two histories exist for one identity. Call them before trusting either.', { aid: a })
      if (how === 'longer') { c.kel = Keri.toStream(r.kel); moved = true }
      old = r.sn !== Keri.verify(Keri.fromStream(c.kel)).s
      if (old && !ctx.allowOld) { if (moved) await commit(); return no('Signed with a key ' + c.label + ' has since replaced. It may just be old or late, or someone else may have that key.', { aid: a, late: true }) }
    }
    let got; try { got = await Vault.withSecrets(k => Sealed.open(r, me.i, k.kem)) } catch (e) { if (moved) await commit(); return no(e.message, { aid: a }) }
    const arrived = ctx.arrived || new Date().toISOString(), sent = new Date(r.m.dt).toISOString(), warn = []
    if (Math.abs(new Date(arrived) - new Date(sent)) > LATE) warn.push('It arrived on ' + when(arrived) + ', but says it was written on ' + when(sent) + '.')
    if (old) warn.push('Signed with a key ' + c.label + ' has since replaced. You chose to open it.')
    if (moved) warn.push(c.label + ' rotated keys since you last heard from them. The new key was committed to in advance, so it is trusted.')
    if (c && ctx.addr && c.addr && ctx.addr.toLowerCase() !== c.addr.toLowerCase()) warn.push('It came from ' + ctx.addr + ', not the address you hold for ' + c.label + '. The signature is still theirs.')
    const { recs, puts } = await sealFiles(got.files), [b, box] = await store({ text: got.text })
    remember(r.m.d)
    s.msgs.push({ id: newId(), box: a === me.i ? 'sent' : 'in', d: r.m.d, sn: r.sn, aid: a, to: got.to, cc: got.cc, re: got.re, subject: got.subject, snip: snippet(got.text), date: sent, arrived, unread: a !== me.i, uid: ctx.uid || 0, body: b, files: recs, warn, sample: !!(c && c.sample) })
    await commit([[b, box], ...puts]); return a === me.i ? 'sent' : 'new'
  }

  const acceptOutside = async (raw, e, ctx) => {
    const print = Keri.digest(raw), s = S()
    if (seenBefore(print)) return 'dup'
    const warn = [], low = x => x.toLowerCase(), from = e.from
    const named = /[^\s<>"']+@[^\s<>"']+\.[a-z]{2,}/i.exec(from.name); if (named && low(named[0]) !== low(from.addr)) warn.push('The sender’s name shows ' + named[0] + ', but the address is ' + from.addr + '.')
    if (e.reply && low(e.reply.addr.split('@')[1] || '') !== low(from.addr.split('@')[1] || '')) warn.push('Replies would go to a different place: ' + e.reply.addr + '.')
    const bad = e.segs.filter(Mail.lies).length; if (bad) warn.push(plural(bad, 'link') + (bad === 1 ? ' names one site but goes' : ' name one site but go') + ' to another. Marked below.')
    if (e.remote) warn.push(plural(e.remote, 'remote picture') + (e.remote === 1 ? ' was' : ' were') + ' not loaded, so the sender cannot tell you opened this.')
    const card = e.files.find(f => Card.isMagic(f.bytes)), { recs, puts } = await sealFiles(e.files), [b, box] = await store({ segs: e.segs })
    remember(print)
    s.msgs.push({ id: newId(), box: 'outside', from, subject: e.subject || 'No subject', snip: snippet(e.segs.map(x => x.t).join('')), date: ctx.arrived || e.date || new Date().toISOString(), unread: !ctx.seen, uid: ctx.uid || 0, body: b, files: recs, card: card ? recs[e.files.indexOf(card)].blob : '', warn, sample: !!ctx.sample })
    await commit([[b, box], ...puts]); return 'new'
  }
  const acceptRaw = async (raw, ctx) => {
    const e = await Mail.parse(raw), sealed = e.files.filter(f => Sealed.isMagic(f.bytes))
    if (!sealed.length) return acceptOutside(raw, e, ctx)
    let last; for (const f of sealed.slice(0, 5)) last = await acceptSealed(f.bytes, { ...ctx, addr: e.from.addr }); return last
  }

  // ======================= sync =======================
  const net = { busy: false, note: '', at: '', tried: 0 }
  const sync = older => {
    if (!online() || net.busy) return Promise.resolve()
    net.busy = true; net.note = 'Checking'; net.tried = Date.now(); linkLine()
    return (onPost() ? collect() : fetchMail(older)).catch(e => { net.note = e.message; if (Vault.open && onPost() && !S().account.ready && e.silent) net.note = 'Waiting for the mail server to let you in.'; console.warn(e.message) }).finally(() => { net.busy = false; if (Vault.open) { draw.boxes(); draw.list(); linkLine() } })
  }
  const settled = (fresh, quiet) => { net.at = new Date().toISOString(); net.note = ''; if (fresh && !quiet) toast(plural(fresh, 'new message') + '.') }
  // A Postern mail server forgets a message once it is told that this vault holds it, and not before.
  const collect = async () => {
    const s = S(), { items } = await Bridge.json('postlist', {}); let n = 0, fresh = 0
    if (!s.account.ready) { s.account.ready = true; await commit(); toast('You are on the mail server.'); if (tab === 'me') view() }
    for (const it of items) {
      if (!Vault.open) return
      net.note = 'Reading ' + ++n + ' of ' + items.length; linkLine()
      const r = await acceptSealed(await Bridge.bytes('postget', { n: it.n }), { arrived: new Date(it.n).toISOString() }); if (r === 'new') fresh++
      if (Vault.durable) await Bridge.json('postdrop', { n: it.n })
    }
    settled(fresh)
  }
  const fetchMail = async older => {
    const s = S()
    for (const t of [...s.todo]) { await Bridge.json(t.op, { uid: t.uid }); s.todo = s.todo.filter(x => x !== t) }
    const y = s.sync, ask = older && y ? { before: y.first, limit: 100 } : { after: y ? y.last : 0, limit: 100 }
    let got = await Bridge.json('list', ask)
    if (y && got.validity !== y.validity) { s.msgs.forEach(m => { m.uid = 0 }); s.todo = []; s.sync = null; got = await Bridge.json('list', { after: 0, limit: 100 }) }
    const items = older ? got.items : [...got.items].reverse(); let n = 0, fresh = 0
    for (const it of items) {
      if (!Vault.open) return
      net.note = 'Reading ' + ++n + ' of ' + items.length; linkLine()
      const ctx = { uid: it.uid, arrived: it.date, seen: it.seen }
      if (it.size < 40e6) { try { const r = await acceptRaw(await Bridge.bytes('fetch', { uid: it.uid }), ctx); if (r === 'new') fresh++ } catch (e) { if (e.gone || !Vault.open) throw e; if (e.message !== 'gone') console.warn('Message ' + it.uid + ' could not be read:', e.message) } }
      const z = s.sync
      s.sync = { validity: got.validity, last: Math.max(z ? z.last : 0, it.uid), first: Math.min(z ? z.first : it.uid, it.uid), more: z ? z.more : got.more }
      if (n % 10 === 0) draw.list()
    }
    if (!s.sync) s.sync = { validity: got.validity, last: 0, first: 1, more: false }
    if (older) s.sync.more = got.more; else if (!y && got.more) s.sync.more = true
    // A long gap: more than one page arrived since last time. Fetch the rest from the top of the gap down.
    if (!older && y && got.more) { let low = Math.min(...items.map(i => i.uid)); while (low > y.last + 1) { const g = await Bridge.json('list', { after: y.last, before: low, limit: 100 }); for (const it of g.items) try { await acceptRaw(await Bridge.bytes('fetch', { uid: it.uid }), { uid: it.uid, arrived: it.date, seen: it.seen }) } catch (e) { if (e.gone) throw e } if (!g.items.length || !g.more) break; low = Math.min(...g.items.map(i => i.uid)) } }
    await commit(); settled(fresh, older)
  }
  const later = (op, m) => { if (!m.uid) return; const s = S(); if (op === 'trash') s.todo = s.todo.filter(t => t.uid !== m.uid); s.todo.push({ op, uid: m.uid }) }
  setInterval(() => { if (Vault.open && online() && !document.hidden && Date.now() - net.tried > (onPost() ? 15000 : 55000)) sync() }, 5000)

  const linkLine = () => {
    const el = $('link'), s = S(); if (!s) return
    const act = (t, fn) => h('button', { type: 'button', onclick: fn }, t)
    if (!Bridge.here) el.replaceChildren(h('span', {}, 'No mailbox in this copy. Sealed files still work.'), act('Open file', openAny))
    else if (!s.account) el.replaceChildren(h('span', {}, 'No mailbox connected.'), act('Connect', () => go('me')))
    else el.replaceChildren(h('span', {}, net.note || (s.account.addr || s.account.host) + (net.at ? ', checked ' + day(net.at) : '')), act(net.busy ? '' : 'Check now', () => sync()))
  }

  // ======================= mail view =======================
  const BOXES = {
    in: ['Inbox', 'inbox', 'Sealed to you, and signed by someone you enrolled.'],
    outside: ['Outside', 'mail', 'Ordinary email. It was not sealed, and the sender’s name proves nothing.'],
    held: ['Held', 'shield-alert', 'Sealed, but not opened. Each one says why.'],
    draft: ['Drafts', 'file-pen-line', 'Encrypted in this browser. Nothing has left it.'],
    sent: ['Sent', 'send', 'Your copies, encrypted in this browser.']
  }
  let tab = 'mail', box = 'in', sel = null, query = '', comp = null, shown = 60
  const peopleOf = m => m.box === 'draft' || m.box === 'sent' ? ((m.to || []).concat(m.cc || []).map(p => nameOf(p.i, p.addr)).join(', ') || 'No recipient yet') : m.box === 'outside' ? (m.from.name || m.from.addr || 'Unknown sender') : m.box === 'held' ? (m.aid ? nameOf(m.aid, m.addr) : m.addr || 'Unknown sender') : nameOf(m.aid)
  const draw = {
    all () { $('mail').classList.toggle('reading', !!(sel || comp)); draw.boxes(); draw.list(); linkLine(); return draw.pane() },
    boxes () {
      const ms = S().msgs, un = ms.filter(m => m.unread && m.box === 'in').length; document.title = (un ? '(' + un + ') ' : '') + 'Postern Mail'
      $('boxes').replaceChildren(...Object.entries(BOXES).map(([k, [name, ic]]) => { const n = k === 'draft' ? ms.filter(m => m.box === k).length : k === 'sent' ? 0 : ms.filter(m => m.box === k && m.unread).length; return h('button', { type: 'button', 'aria-current': String(k === box && !query), onclick: () => pick(k) }, icon(ic), h('span', {}, name), n > 0 && h('b', {}, String(n))) }))
    },
    list () {
      const s = S(); if (!s || tab !== 'mail') return
      const q = query.trim().toLowerCase(), all = s.msgs.filter(m => q ? (m.subject + ' ' + (m.snip || '') + ' ' + peopleOf(m) + ' ' + (m.from ? m.from.addr : '') + ' ' + m.files.map(f => f.name).join(' ')).toLowerCase().includes(q) || deep.has(m.id) : m.box === box).sort((a, b) => b.date.localeCompare(a.date)), top = $('list').scrollTop
      const rows = all.slice(0, shown).map(m => h('button', { type: 'button', class: 'msg' + (m.unread ? ' new' : ''), 'aria-current': String(sel === m.id), onclick: () => openMsg(m.id).catch(fail) },
        h('b', {}, peopleOf(m)), h('time', { datetime: m.date }, day(m.date)), h('i', {}, m.subject || 'No subject'), q ? icon(BOXES[m.box][1]) : m.files.length ? icon('paperclip') : h('span'), h('em', {}, m.box === 'held' ? m.why : m.snip || 'No text')))
      $('list').replaceChildren(h('p', { class: 'about' }, q ? plural(all.length, 'message') + ' in all folders.' : BOXES[box][2]), ...rows,
        all.length > shown ? h('div', { class: 'empty fill' }, btn('Show more', null, () => { shown += 60; draw.list() })) : (box === 'in' || box === 'outside') && !q && online() && s.sync && s.sync.more ? h('div', { class: 'empty fill' }, btn('Fetch older mail', null, () => sync(true))) : '',
        !all.length && !q ? emptyBox() : '')
      $('list').scrollTop = top
    },
    async pane () {
      const p = $('pane')
      if (comp) return
      const m = sel && S().msgs.find(x => x.id === sel)
      if (!m) { sel = null; p.replaceChildren(h('div', { class: 'ajar' }, h('i', { 'aria-hidden': 'true' }), h('p', {}, 'Choose a message, or write one.'))); return }
      const body = m.box === 'held' ? null : await load(m.body); if (sel !== m.id || comp) return
      p.replaceChildren(m.box === 'outside' ? outsideSheet(m, body) : m.box === 'held' ? heldSheet(m) : sealedSheet(m, body)); p.scrollTop = 0
    }
  }
  const emptyBox = () => {
    const s = S(), none = !s.msgs.length && !s.contacts.length
    if (box !== 'in') return h('div', { class: 'empty fill' }, h('p', {}, { outside: 'No ordinary mail.', held: 'Nothing is being held.', draft: 'No drafts.', sent: 'Nothing sent yet.' }[box]))
    return h('div', { class: 'empty fill' }, h('p', {}, none ? 'Nothing here yet. Start with someone to write to.' : 'Nothing here yet.'), none && btn('Try it with sample mail', 'mail', () => sample().catch(fail), 'go'), none && btn('Enrol someone', 'fingerprint', () => enrol().catch(fail)), btn('Open a sealed file', 'upload', openAny))
  }
  // Message text is encrypted record by record, so searching it means opening each one.
  let deep = new Set(), hunt = 0
  const search = async () => {
    const q = query.trim().toLowerCase(), me = ++hunt; deep = new Set(); shown = 60; draw.boxes(); draw.list(); if (q.length < 3) return
    for (const m of S().msgs.filter(m => m.box !== 'held')) { if (me !== hunt || !Vault.open) return; const b = await load(m.body).catch(() => null); if (b && (b.text || (b.segs || []).map(x => x.t).join('')).toLowerCase().includes(q)) deep.add(m.id) }
    if (me === hunt && Vault.open) draw.list()
  }
  const pick = async k => { await closeComp(); box = k; sel = null; query = ''; shown = 60; const f = $('q'); if (f) f.value = ''; draw.all(); $('list').scrollTop = 0 }
  const openMsg = async id => {
    const m = S().msgs.find(x => x.id === id); if (!m) return
    if (m.box === 'draft') return compose(m)
    await closeComp(); sel = id
    if (m.unread) { m.unread = false; if (m.box !== 'held') later('seen', m); commit().catch(fail); if (online() && m.uid) flushSoon() }
    await draw.all()
  }
  let soon; const flushSoon = () => { clearTimeout(soon); soon = setTimeout(() => { if (Vault.open) sync() }, 1500) }
  const back = () => h('div', { class: 'row backb' }, btn('Back', 'arrow-left', () => { sel = null; draw.all() }))

  // --- links and attachments ---
  const segments = segs => segs.map(s => s.href ? h('button', { type: 'button', title: s.href, onclick: () => openLink(s.href) }, s.t, Mail.lies(s) && h('small', {}, ' (goes to ' + new URL(s.href).hostname + ')')) : s.t)
  const openLink = href => {
    const u = Mail.web(href); if (!u) return
    return ask(done => h('div', { class: 'stack' }, h('h2', {}, 'Open this site?'), h('div', { class: 'fp host' }, u.hostname), h('p', { class: 'mono small muted' }, u.href.slice(0, 600)),
      u.hostname.includes('xn--') && h('p', { class: 'err' }, 'This name uses letters from another alphabet. It may be made to look like a site you know.'), (u.username || /^[\d.]+$/.test(u.hostname) || u.protocol === 'http:') && h('p', { class: 'err' }, u.protocol === 'http:' ? 'This address is not encrypted.' : 'This is an unusual address for a real site.'),
      h('div', { class: 'row end' }, btn('Cancel', null, () => done(null)), btn('Copy', 'copy', () => { done(null); copy(u.href, 'Address') }), h('a', { class: 'b go', href: u.href, target: '_blank', rel: 'noopener noreferrer', css: { textDecoration: 'none' }, onclick: () => setTimeout(() => done(1), 0) }, 'Open'))))
  }
  const RISKY = /\.(exe|msi|bat|cmd|com|scr|ps1|vbs?|js|jse|wsf|hta|jar|lnk|reg|dll|apk|dmg|pkg|app|command|sh|py|html?|xhtml|svg|iso|img|vhdx?|docm|xlsm|pptm|dotm|xlam|chm|url|webloc)\s*$/i
  const fileList = (m, extra) => m.files.length > 0 && h('div', { class: 'files' }, m.files.map(f => h('div', {}, icon('paperclip'), h('span', {}, f.name, h('small', {}, size(f.size) + (RISKY.test(f.name) ? ', can run code' : ''))), extra ? extra(f) : ib('Save ' + f.name, 'download', () => saveOne(m, f).catch(fail)))))
  const saveOne = async (m, f) => {
    if (RISKY.test(f.name) && !await confirmBox('Save “' + f.name + '”?', 'This kind of file can run code when it is opened. ' + (m.box === 'outside' ? 'It came from outside, so nobody has vouched for it.' : 'The signature proves who sent it, not that it is safe.'), 'Save anyway')) return
    if (await saveFile(safeName(f.name), await Vault.readBlob(f.blob), 'application/octet-stream')) toast('Saved. The saved copy is not encrypted.')
  }

  // --- the three kinds of message ---
  const line = (k, v) => [h('dt', {}, k), h('dd', {}, v)]
  const list = ps => ps.map(p => nameOf(p.i, p.addr)).join(', ')
  const sealedSheet = (m, body) => {
    const mine = m.box === 'sent', others = [...m.to, ...m.cc].filter(p => p.i !== myState().i), c = contact(m.aid)
    return h('article', { class: 'sheet lit' }, back(), h('h1', {}, m.subject || 'No subject'),
      h('div', { class: 'head' }, h('div', {}, h('b', {}, nameOf(m.aid)), h('span', { class: 'small muted' }, when(m.date))), h('div', { class: 'small muted' }, 'To ' + list(m.to) + (m.cc.length ? ', copy to ' + list(m.cc) : ''))),
      h('div', { class: 'seal' }, icon('lock-keyhole'), h('div', {}, h('p', {}, mine ? 'Sealed to ' + plural(others.length, 'person').replace('persons', 'people') + ' and signed by you.' : 'Signed by ' + nameOf(m.aid) + ' and sealed to you. Nobody in between could read or change it.'), (m.warn || []).map(w => h('p', {}, w)),
        h('details', {}, h('summary', {}, 'Proof'), h('dl', {}, line('Message', h('code', {}, m.d)), line('Signed by', h('code', {}, m.aid)), line('Key event', String(m.sn)), !mine && c && line('Fingerprint', Keri.fingerprint(m.aid)), line('Written', when(m.date) + ', by the sender’s clock'), m.arrived && line('Arrived', when(m.arrived)), line('Cipher', 'AES-256-GCM, key wrapped with HPKE X25519'))))),
      h('div', { class: 'text' }, segments(Mail.fromText(body.text))), fileList(m),
      h('div', { class: 'row' }, btn('Reply', 'reply', () => reply(m, body, false).catch(fail), 'go'), others.length > (mine ? 1 : 0) && btn('Reply all', 'reply-all', () => reply(m, body, true).catch(fail)), btn('Forward', 'forward', () => forward(m, body.text).catch(fail)), btn('Delete', 'trash-2', () => remove(m).catch(fail))))
  }
  // Worked out when the message is shown, against the people enrolled now.
  const posing = m => {
    const low = x => x.toLowerCase(), bare = c => c.label.replace(/ \(sample\)$/, ''), word = c => new RegExp('(^|[^\\p{L}\\p{N}])' + low(bare(c)).split(',')[0].trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^\\p{L}\\p{N}])', 'u')
    const c = S().contacts.find(c => !c.revoked && ((c.addr && low(c.addr) === low(m.from.addr)) || word(c).test(low(m.from.name))))
    return c && 'This gives its sender as ' + bare(c) + ', who is enrolled with you. Their real mail arrives sealed, so check with them before you act on this.'
  }
  const outsideSheet = (m, body) => h('article', { class: 'sheet dark' }, back(), h('h1', {}, m.subject),
    h('div', { class: 'head' }, h('div', {}, h('b', {}, m.from.name || m.from.addr || 'Unknown sender'), h('span', { class: 'small muted' }, when(m.date))), h('div', { class: 'small muted' }, m.from.addr || 'No address given')),
    h('div', { class: 'seal' }, icon('triangle-alert'), h('div', {}, h('p', {}, 'Not sealed. Anyone could have written this, and mail servers could read it.'), [posing(m), ...m.warn].filter(Boolean).map(w => h('p', {}, w)))),
    m.card && h('div', { class: 'row' }, h('p', { class: 'grow', css: { minWidth: '220px' } }, 'A Postern Mail card is attached. Enrol the sender and you can write to each other sealed.'), btn('Enrol from this card', 'fingerprint', async () => { try { await enrol(dec.decode(await Vault.readBlob(m.card))) } catch (e) { fail(e) } }, 'go')),
    h('div', { class: 'text' }, segments(body.segs)), fileList(m),
    h('div', { class: 'row' }, !m.card && Mail.isAddress(m.from.addr) && btn('Invite to seal', 'fingerprint', () => invite(m.from.addr).catch(fail)), btn('Forward sealed', 'forward', () => forward(m, body.segs.map(s => s.t + (s.href && !s.t.includes('//') ? ' <' + s.href + '>' : '')).join('')).catch(fail)), btn('Delete', 'trash-2', () => remove(m).catch(fail))))
  const heldSheet = m => h('article', { class: 'sheet dark' }, back(), h('h1', {}, 'Held at the door'),
    h('div', { class: 'head' }, h('div', {}, h('b', {}, peopleOf(m)), h('span', { class: 'small muted' }, when(m.date))), m.aid && h('div', { class: 'small muted' }, 'Identity ' + m.aid)),
    h('div', { class: 'seal' }, icon('shield-alert'), h('p', {}, m.why)), h('p', { class: 'muted' }, 'The message is still encrypted, and the sender was not told anything.'),
    h('div', { class: 'row' }, m.enrol && btn('Enrol the sender', 'fingerprint', () => enrolHeld(m).catch(fail), 'go'), m.late && btn('Open anyway', 'lock-keyhole', () => openLate(m).catch(fail)), btn('Save the file', 'download', async () => { try { await saveFile('Held message.sealed.json', await Vault.readBlob(m.body)) } catch (e) { fail(e) } }), btn('Delete', 'trash-2', () => remove(m).catch(fail))))
  const openLate = async m => {
    const c = contact(m.aid); if (!c || !await confirmBox('Open with a replaced key?', c.label + ' stopped using this key. If they did that because it was stolen, this message may not be theirs. Ask them if anything in it matters.', 'Open')) return
    const u8 = await Vault.readBlob(m.body); await commit([], drop(m)); await acceptSealed(u8, { uid: m.uid, arrived: m.arrived, addr: m.addr, allowOld: true })
    const got = S().msgs[S().msgs.length - 1]; box = got.box; await openMsg(got.id)
  }
  const drop = m => { S().msgs = S().msgs.filter(x => x !== m); return [m.body, ...m.files.map(f => f.blob)].filter(Boolean) }
  const remove = async m => {
    if (!await confirmBox('Delete this message?', 'It will be deleted from this browser' + (m.uid && online() ? ', and the copy on your mail server moved to its Trash.' : '.') + ' This cannot be undone here.', 'Delete')) return
    if (m.print) remember(m.print); later('trash', m); await commit([], drop(m)); sel = null; draw.all(); if (m.uid && online()) flushSoon()
  }

  // ======================= writing =======================
  const party = c => ({ i: c.aid, addr: c.addr })
  const newDraft = async (d = {}) => { await go('mail'); await compose({ id: newId(), box: 'draft', to: [], cc: [], subject: '', text: '', re: '', files: [], date: new Date().toISOString(), fresh: true, ...d }) }
  const reply = async (m, body, all) => {
    const me = myState().i, mine = m.box === 'sent', ok = p => { const c = contact(p.i); return p.i !== me && c && !c.revoked }
    const to = (mine ? m.to : [{ i: m.aid }, ...(all ? m.to : [])]).filter(p => p.i !== me), cc = all ? m.cc.filter(p => p.i !== me) : []
    const left = [...to, ...cc].filter(p => !ok(p)), fix = ps => [...new Set(ps.filter(ok).map(p => p.i))].map(i => party(contact(i)))
    const t1 = fix(to), quote = '\n\n' + (mine ? 'You' : nameOf(m.aid).replace(/ \(sample\)$/, '')) + ' wrote on ' + when(m.date) + ':\n' + body.text.split('\n').map(l => '> ' + l).join('\n')
    await newDraft({ to: t1, cc: fix(cc).filter(p => !t1.some(x => x.i === p.i)), subject: /^re:/i.test(m.subject) ? m.subject : 'Re: ' + m.subject, text: quote, re: m.d })
    if (left.length) toast(plural(left.length, 'person').replace('persons', 'people') + ' on this message ' + (left.length === 1 ? 'is' : 'are') + ' not enrolled with you, so they were left out.')
  }
  const forward = async (m, text) => {
    const files = []; for (const f of m.files) files.push({ name: f.name, type: f.type, bytes: await Vault.readBlob(f.blob) })
    const { recs, puts } = await sealFiles(files); if (puts.length) await commit(puts)
    const who = m.box === 'outside' ? (m.from.name ? m.from.name + ' <' + m.from.addr + '>, not sealed' : m.from.addr + ', not sealed') : nameOf(m.aid)
    await newDraft({ subject: /^fwd?:/i.test(m.subject) ? m.subject : 'Fwd: ' + m.subject, text: '\n\nForwarded message\nFrom: ' + who + '\nWritten: ' + when(m.date) + '\nSubject: ' + m.subject + '\n\n' + text, files: recs })
  }
  const picker = (label, id, get, set) => {
    const input = h('input', { id, autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', 'aria-label': label, enterkeyhint: 'next' }), sug = h('div', { class: 'sug', hidden: true }), chips = h('div', { css: { display: 'contents' } }), el = h('div', { class: 'to', onclick: e => { if (e.target === el) input.focus() } }, h('span', {}, label), chips, input, sug)
    let at = 0, found = []
    const paint = () => chips.replaceChildren(...get().map(p => h('span', { class: 'chip' }, nameOf(p.i, p.addr), h('button', { type: 'button', 'aria-label': 'Remove ' + nameOf(p.i, p.addr), onclick: () => { set(get().filter(x => x !== p)); paint() } }, icon('x')))))
    const add = c => { set([...get(), party(c)]); input.value = ''; paint(); look(); input.focus() }
    const look = () => {
      const q = input.value.trim().toLowerCase(), taken = new Set([...comp.to, ...comp.cc].map(p => p.i)), live = S().contacts.filter(c => !c.revoked && !taken.has(c.aid))
      found = document.activeElement === input ? live.filter(c => (c.label + ' ' + c.addr).toLowerCase().includes(q)).slice(0, 8) : []; at = Math.min(at, Math.max(0, found.length - 1))
      const typed = input.value.trim(), stranger = !found.length && q
      sug.replaceChildren(...found.map((c, i) => h('button', { type: 'button', class: i === at ? 'on' : '', onpointerdown: e => { e.preventDefault(); add(c) } }, c.label, h('small', {}, onPost() ? Keri.fingerprint(c.aid) : c.addr || 'No email address'))),
        stranger && Mail.isAddress(typed) ? h('button', { type: 'button', onpointerdown: e => { e.preventDefault(); input.value = ''; look(); invite(typed).catch(fail) } }, 'Send ' + typed + ' your card', h('small', {}, 'They are not enrolled, so nothing can be sealed to them yet.')) : stranger ? h('p', { class: 'muted small' }, 'Nobody enrolled matches that.') : '',
        !q && document.activeElement === input && !S().contacts.some(c => !c.revoked) ? h('button', { type: 'button', onpointerdown: e => { e.preventDefault(); enrol().catch(fail) } }, 'Enrol someone first', h('small', {}, 'Messages can only be sealed to people you enrolled.')) : '')
      sug.hidden = !sug.textContent
    }
    input.oninput = () => { at = 0; look() }; input.onfocus = look; input.onblur = () => { sug.hidden = true }
    input.onkeydown = e => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); at = (at + (e.key === 'ArrowDown' ? 1 : -1) + found.length) % (found.length || 1); look() }
      else if ((e.key === 'Enter' || e.key === ',' || (e.key === 'Tab' && input.value)) && found[at]) { e.preventDefault(); add(found[at]) } else if (e.key === 'Enter') e.preventDefault()
      else if (e.key === 'Backspace' && !input.value && get().length) { set(get().slice(0, -1)); paint(); look() } else if (e.key === 'Escape') sug.hidden = true
    }
    paint(); return el
  }
  const compose = async m => {
    await closeComp(); sel = null
    const text = m.fresh ? m.text : (await load(m.body)).text
    const c = comp = { m, to: [...m.to], cc: [...m.cc], subject: m.subject, text, files: [...m.files], re: m.re, saved: !m.fresh, dirty: false, timer: 0 }
    const status = h('span', { class: 'small muted grow', role: 'status' }, m.fresh ? '' : 'Draft, encrypted here')
    c.touch = () => { c.dirty = true; status.textContent = 'Saving'; clearTimeout(c.timer); c.timer = setTimeout(() => saveDraft(c).catch(fail), 700) }
    c.status = status
    const subject = h('input', { id: 'c-subject', placeholder: 'Subject, sealed with the message', 'aria-label': 'Subject', maxlength: 300, value: c.subject, autocomplete: 'off', oninput: e => { c.subject = e.target.value; c.touch() } })
    const area = h('textarea', { id: 'c-text', 'aria-label': 'Message', value: c.text, maxlength: 1000000, oninput: e => { c.text = e.target.value; c.touch() } })
    const files = h('div'), paint = () => files.replaceChildren(fileList({ files: c.files }, f => ib('Remove ' + f.name, 'x', () => { c.files = c.files.filter(x => x !== f); (c.gone ||= []).push(f.blob); paint(); c.touch() })) || '')
    const attach = async fs => {
      const add = []; for (const f of fs) add.push({ name: safeName(f.name), type: f.type || 'application/octet-stream', bytes: await readFile(f) })
      if ([...c.files.map(f => f.size), ...add.map(f => f.bytes.length)].reduce((a, b) => a + b, 0) > 12e6) throw new Error('Attachments can be up to 12 MB in total. Most mail servers refuse more once a message is sealed.')
      const { recs, puts } = await sealFiles(add); await commit(puts); c.files.push(...recs); paint(); c.touch()
    }
    const cc = picker('Copy', 'c-cc', () => c.cc, v => { c.cc = v; c.touch() }); cc.hidden = !c.cc.length
    const ccb = h('button', { type: 'button', class: 'b', hidden: c.cc.length > 0, onclick: () => { cc.hidden = false; ccb.hidden = true; $('c-cc').focus() } }, 'Add copy')
    const send = btn('Seal and send', 'send', () => sendIt(c, send), 'go')
    const el = h('div', { class: 'compose', onkeydown: e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); sendIt(c, send) } }, ondragover: e => e.preventDefault(), ondrop: e => { e.preventDefault(); attach([...e.dataTransfer.files]).catch(fail) } },
      h('div', { class: 'row' }, h('h1', { class: 'grow', css: { fontSize: '36px' } }, c.re ? 'Reply' : 'New message'), ib('Close and keep the draft', 'x', () => closeComp().then(() => draw.all()).catch(fail))),
      picker('To', 'c-to', () => c.to, v => { c.to = v; c.touch() }), cc, subject, area, files,
      h('div', { class: 'row' }, send, btn('Attach', 'paperclip', () => { const i = h('input', { type: 'file', multiple: true, onchange: () => attach([...i.files]).catch(fail) }); i.click() }), ccb, btn('Discard', 'trash-2', () => discard(c).catch(fail)), status))
    $('pane').replaceChildren(el); paint(); draw.all(); $('pane').scrollTop = 0
    if (!c.to.length) $('c-to').focus({ preventScroll: true }); else { area.focus({ preventScroll: true }); area.setSelectionRange(0, 0) }
  }
  const saveDraft = async c => {
    clearTimeout(c.timer); if (!c.dirty || c.sending) return; c.dirty = false
    const s = S(), m = c.m, [b, box] = await store({ text: c.text }), old = [m.body, ...(c.gone || [])].filter(Boolean); c.gone = []
    if (!s.msgs.includes(m)) s.msgs.push(m); delete m.fresh; delete m.text
    Object.assign(m, { to: c.to, cc: c.cc, subject: c.subject, snip: snippet(c.text), files: [...c.files], re: c.re, body: b, date: new Date().toISOString() })
    await commit([[b, box]], old); c.saved = true; c.status.textContent = 'Draft saved, encrypted here'; draw.boxes(); draw.list()
  }
  const closeComp = async () => { const c = comp; if (!c) return; clearTimeout(c.timer); await saveDraft(c); if (!c.saved && c.files.length) await commit([], c.files.map(f => f.blob)); comp = null }
  const discard = async c => {
    if ((c.saved || c.text.trim()) && !await confirmBox('Discard this draft?', 'The text and its attachments will be deleted from this browser. This cannot be undone.', 'Discard')) return
    clearTimeout(c.timer); c.dirty = false; comp = null; await commit([], [...new Set([...drop(c.m), ...c.files.map(f => f.blob), ...(c.gone || [])])]); draw.all()
  }

  const sendIt = async (c, button) => {
    if (c.sending) return
    try {
      const all = [...c.to, ...c.cc].map(p => contact(p.i)), real = all.filter(x => x && !x.sample), pretend = all.find(x => x && x.sample)
      if (real.length && pretend) throw new Error(pretend.label + ' is only here to practise with. Remove them to send this to real people.')
      if (!all.length) { $('c-to').focus(); throw new Error('Add someone to send it to.') }
      const out = all.find(x => !x || x.revoked); if (out !== undefined) throw new Error((out ? out.label : 'Someone on this message') + ' is no longer enrolled. Remove them first.')
      if (/\battach(ed|ment|ments|ing)?\b/i.test(c.text.replace(/^>.*$/gm, '')) && !c.files.length && !await confirmBox('Send without an attachment?', 'The message mentions one, but nothing is attached.', 'Send')) return
      let byHand = false
      if (real.length && !online()) {
        byHand = await ask(done => h('div', { class: 'stack' }, h('h2', {}, 'Send it as a file?'), h('p', {}, 'No mailbox is connected here. The sealed message can be saved as a file, and you can send that any way you like. Only ' + real.map(x => x.label).join(', ') + ' can open it.'), h('div', { class: 'row end' }, btn('Cancel', null, () => done(null)), Bridge.here && btn('Connect a mailbox', 'plug', () => { done(null); go('me') }), btn('Save sealed file', 'download', () => done(true), 'go'))))
        if (!byHand) return
      }
      if (real.length && !byHand && onEmail()) { const lost = real.find(x => !Mail.isAddress(x.addr)); if (lost) throw new Error('There is no email address for ' + lost.label + '. Add one on the People page.') }
      await saveDraft(c); c.sending = true; button.disabled = true; c.status.textContent = 'Sealing'
      const me = myState(), files = []; for (const f of c.files) files.push({ name: f.name, type: f.type, bytes: await Vault.readBlob(f.blob) })
      const keys = all.map(x => ({ aid: x.aid, kem: Keri.verify(Keri.fromStream(x.kel)).kem })), from = myAddr()
      const made = await Sealed.make({ me: me.i, kelStream: S().kel, sign: signer, files, recipients: [...keys, { aid: me.i, kem: me.kem }], meta: { subject: c.subject.trim(), text: c.text, from, to: c.to.map(p => party(contact(p.i))), cc: c.cc.map(p => party(contact(p.i))), re: c.re } })
      if (byHand) { if (!await saveFile('Sealed message.sealed.json', made.bytes)) { c.sending = false; button.disabled = false; c.status.textContent = 'Not saved'; return } }
      else if (real.length && onPost()) {
        c.status.textContent = 'Sending'; const r = await Bridge.json('postput', { raw: Keri.b64u(made.bytes) }), who = ids => ids.map(i => nameOf(i)).join(', ')
        if (r.missing.length) throw new Error(who(r.missing) + (r.missing.length === 1 ? ' is' : ' are') + ' not on your mail server, so nothing was sent. Ask whoever runs it to add them.')
        if (r.full.length) throw new Error('Nothing was sent, because too much mail is waiting for ' + who(r.full) + '.'); if (!r.ok) throw new Error('The mail server did not take the message.')
      } else if (real.length) {
        c.status.textContent = 'Sending'; const addrs = set => set.map(p => contact(p.i)).filter(x => !x.sample).map(x => x.addr), to = addrs(c.to), cc = addrs(c.cc)
        const raw = Mail.build({ from, to: to.length ? to : cc, cc: to.length ? cc : [], subject: 'Sealed message', text: SEALED_NOTE, file: { name: 'message.sealed.json', bytes: made.bytes } })
        const r = await Bridge.json('send', { from, to: [...new Set([...to, ...cc])], raw: Keri.b64u(raw) }); if (r.refused.length) toast('Not delivered to ' + r.refused.join(', ') + '.')
      }
      const m = c.m; comp = null; remember(made.d); delete m.unread
      Object.assign(m, { box: 'sent', d: made.d, sn: me.s, aid: me.i, to: c.to, cc: c.cc, date: new Date().toISOString(), arrived: '', warn: byHand ? ['Saved as a file for you to deliver.'] : [] }); await commit()
      if (box === 'draft') box = 'sent'; await draw.all(); toast(byHand ? 'Sealed. Send the file any way you like.' : 'Sealed and sent.')
      for (const x of all.filter(x => x.sample)) practice(made.bytes, x, c).catch(fail)
    } catch (e) { c.sending = false; button.disabled = false; if (comp === c) c.status.textContent = c.saved ? 'Not sent. The draft is kept.' : ''; fail(e) }
  }
  const SEALED_NOTE = 'This message is sealed. Its subject, text and attachments are encrypted in message.sealed.json.\r\n\r\nOpen it in Postern Mail. If you use it already, it will show up in your inbox by itself.\r\n'

  // --- a card to someone who is not enrolled: the only thing this app ever sends unsealed ---
  const myCard = () => Card.make(myState().i, S().kel, S().label, myAddr(), signer)
  const invite = async addr => {
    if (!onEmail()) { if (await confirmBox('Send ' + addr + ' your card', 'This app is not connected to ordinary email, so send the card yourself. It holds only your public keys, your name and your address. Ask for theirs in return.', 'Save card')) await saveFile(safeName(S().label) + ' card.json', enc.encode(await myCard())); return }
    const text = 'I would like to write to you with Postern Mail, so that only the two of us can read it.\r\n\r\nMy card is attached. In Postern Mail, choose People, then Enrol someone, and open the card. Then call me on a number you already have, and I will read you my fingerprint. Please send me your card too.\r\n\r\nThis email is not sealed, so do not trust it on its own.\r\n'
    if (!await ask(done => h('div', { class: 'stack' }, h('h2', {}, 'Send your card'), h('p', {}, 'To ' + addr + '. This one email is not sealed. It holds only your public keys, your name and your address.'), h('p', { class: 'small muted', css: { whiteSpace: 'pre-wrap', border: '1px solid var(--line)', padding: '12px' } }, text.replace(/\r/g, '').trim()), h('div', { class: 'row end' }, btn('Cancel', null, () => done(null)), btn('Send', 'send', () => done(true), 'go'))))) return
    const from = S().account.addr, raw = Mail.build({ from, to: [addr], subject: 'My Postern Mail card', text, file: { name: 'postern.card.json', bytes: enc.encode(await myCard()) } })
    await Bridge.json('send', { from, to: [addr], raw: Keri.b64u(raw) }); toast('Card sent to ' + addr + '.')
  }
  const openAny = async () => {
    try {
      const f = await pickFile(); if (!f) return
      const u8 = await readFile(f), name = f.name
      if (Card.isMagic(u8)) return await enrol(dec.decode(u8))
      const r = Sealed.isMagic(u8) ? await acceptSealed(u8) : /^[\w-]+:[^\n]*\r?\n/.test(new TextDecoder().decode(u8.subarray(0, 400))) ? await acceptRaw(u8, {}) : null
      if (!r) throw new Error('“' + name + '” is not a sealed message, a card or a saved email.')
      if (r === 'dup') return toast('You already have this message.')
      await go('mail'); const m = S().msgs[S().msgs.length - 1]; box = m.box; await openMsg(m.id)
    } catch (e) { fail(e) }
  }

  // ======================= people =======================
  const copy = async (text, what) => { try { await navigator.clipboard.writeText(text); toast(what + ' copied.') } catch { await ask(done => h('div', { class: 'stack' }, h('h2', {}, what), h('div', { class: 'f' }, h('textarea', { readonly: true, rows: 6 }, text)), h('div', { class: 'row end' }, btn('Done', null, () => done(1), 'go')))) } }
  const peopleView = () => {
    const s = S(), me = myState(), addr = myAddr()
    return [h('h1', { css: { fontSize: '42px' } }, 'People'), h('div', { class: 'cols' },
      h('section', {}, h('h3', {}, 'Enrolled'), h('p', { class: 'muted' }, 'You can write to these identities, and their mail reaches your inbox. Sealed mail from anyone else is held.'),
        s.contacts.length ? h('div', { class: 'list' }, s.contacts.map(c => h('div', { class: 'item' }, icon(c.revoked ? 'user-x' : 'fingerprint'), h('div', { class: 'grow', css: { padding: '8px 0' } }, h('b', { css: { overflowWrap: 'anywhere' } }, c.label), h('div', { class: 'small muted mono' }, c.revoked ? 'Revoked. Their mail is held.' : c.addr || 'No email address'), !c.revoked && h('div', { class: 'small dim' }, Keri.fingerprint(c.aid))),
          c.sample ? btn('Remove', null, () => unsample().catch(fail)) : [ib('Edit ' + c.label, 'pencil', () => editPerson(c)), h('button', { type: 'button', class: 'b', onclick: async () => { c.revoked = !c.revoked; await commit().catch(fail); view() } }, c.revoked ? 'Reinstate' : 'Revoke')]))) : h('p', { class: 'dim' }, 'Nobody yet.'),
        h('div', { class: 'row' }, btn('Enrol someone', 'plus', () => enrol().catch(fail), 'go'))),
      h('section', {}, h('h3', {}, 'Your card'), h('p', { class: 'muted' }, 'Send your card any way you like. Then read this fingerprint to them in person or on a call you trust. The card alone proves nothing.'), h('div', { class: 'fp' }, Keri.fingerprint(me.i)), h('p', { class: 'small muted' }, addr ? 'Your card gives your address as ' + addr + '.' : onPost() ? 'Your card has no email address. On a Postern mail server it does not need one.' : 'Your card has no email address yet. Add one under This device.'),
        h('div', { class: 'row' }, btn('Copy card', 'copy', async () => copy(await myCard(), 'Card')), btn('Save card', 'download', async () => { try { await saveFile(safeName(s.label) + ' card.json', enc.encode(await myCard())) } catch (e) { fail(e) } }), btn('Email card', 'send', async () => { const i = h('input', { id: 'i-addr', type: 'email', required: true, autocomplete: 'off' }), a = await formBox('Email your card', [field('Their email address', i)], 'Next', async () => { if (!Mail.isAddress(i.value.trim())) throw new Error('That is not an email address.'); return i.value.trim() }); if (a) invite(a).catch(fail) }))))]
  }
  const editPerson = async c => {
    const l = h('input', { id: 'p-label', required: true, maxlength: 60, value: c.label, autocomplete: 'off' }), a = h('input', { id: 'p-addr', type: 'email', value: c.addr, autocomplete: 'off' })
    if (await formBox('Edit ' + c.label, [field('What you call them', l), field('Email address', a)], 'Save', async () => { const x = a.value.trim(); if (x && !Mail.isAddress(x)) throw new Error('That is not an email address.'); c.label = l.value.trim(); c.addr = x; await commit(); return true })) view()
  }
  const typed = (fp, aid) => Keri.same(enc.encode(Keri.readFingerprint(fp)), enc.encode(Keri.fingerprint(aid).replace(/-/g, '')))
  // The one way in: a person types the fingerprint they heard. A card or a message can start this, never finish it.
  const admit = async ({ kel, st, label, addr, dt }, title, lead) => {
    const s = S(), aid = st.i
    if (aid === myState().i) throw new Error('That is your own card.')
    const l = h('input', { id: 'e-label', required: true, maxlength: 60, value: label || '', autocomplete: 'off' }), a = h('input', { id: 'e-addr', type: 'email', value: addr || '', autocomplete: 'off' }), fp = h('input', { id: 'e-fp', required: true, autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', placeholder: 'XXXX-XXXX-XXXX-XXXX' })
    const ok = await formBox(title, [h('p', {}, lead + 'Call them, or ask in person. Have them read the fingerprint on their People page, and type what you hear.'), field('What you call them', l), field('Their email address', a), field('Fingerprint they read to you', fp)], 'Enrol', async () => {
      const x = a.value.trim(); if (x && !Mail.isAddress(x)) throw new Error('That is not an email address.')
      if (!typed(fp.value, aid)) throw new Error('That does not match. If you typed exactly what they read, this is not their identity. Do not enrol it.')
      s.contacts.push({ aid, label: l.value.trim(), addr: x, kel: Keri.toStream(kel), cardDt: dt || '', added: new Date().toISOString(), revoked: false }); await commit(); return true
    })
    if (ok) { const first = await retryHeld(aid); toast(contact(aid).label + ' is enrolled.'); if (tab !== 'mail') view(); else if (first) { box = first.box; await openMsg(first.id) } else draw.all() }
    return !!ok
  }
  const enrol = async text => {
    let card = text ? Card.read(text) : null
    if (!card) { const ta = h('textarea', { id: 'e-card', placeholder: 'Paste their card here' }), f = h('input', { type: 'file', id: 'e-file' }); card = await formBox('Enrol someone', [field('Their card', ta), field('Or choose the card file', f)], 'Next', async () => Card.read(f.files[0] ? dec.decode(await readFile(f.files[0])) : ta.value.trim())) }
    if (!card) return false
    const has = contact(card.st.i); if (!has) return admit(card, 'Check it is really them', '')
    const how = Keri.compare(Keri.fromStream(has.kel), card.kel)
    if (how === 'fork') throw new Error('Refused: this card’s key log conflicts with the one you hold for ' + has.label + '. Call them before trusting either.')
    if (how === 'older') { toast('You already hold a newer card for ' + has.label + '.'); return true }
    let note = how === 'longer' ? ': new keys accepted.' : ' is already enrolled.'
    if (how === 'longer') has.kel = Keri.toStream(card.kel)
    if (card.dt > (has.cardDt || '')) { has.cardDt = card.dt; if (card.addr && card.addr !== has.addr) { has.addr = card.addr; note = ': address updated to ' + card.addr + '.' } }
    await commit(); if (tab === 'people') view(); toast(has.label + note); return true
  }
  const enrolHeld = async m => { const r = Sealed.read(await Vault.readBlob(m.body)); await admit({ kel: r.kel, st: r.st, addr: Mail.isAddress(m.addr) ? m.addr : '' }, 'Check it is really them', 'The signature is valid, but it only proves the message came from identity ' + cut(r.st.i) + '. ') }
  const retryHeld = async aid => { let first; for (const m of S().msgs.filter(m => m.box === 'held' && m.enrol && m.aid === aid)) { const u8 = await Vault.readBlob(m.body); await commit([], drop(m)); await acceptSealed(u8, { uid: m.uid, arrived: m.arrived, addr: m.addr }); first ||= S().msgs[S().msgs.length - 1] } return first }

  // ======================= sample correspondent =======================
  // A second identity, made here, that answers through the same checks as anyone else. Nothing leaves the browser.
  const sampleSign = k => m => { const kel = Keri.fromStream(k.kel); return Keri.attach(m, Keri.verify(kel), Keri.unb64u(k.sign)) }
  const fromSample = async (k, subject, text, re = '') => { const me = myState(), a = Keri.verify(Keri.fromStream(k.kel)).i; return (await Sealed.make({ me: a, kelStream: k.kel, sign: sampleSign(k), files: [], recipients: [{ aid: me.i, kem: me.kem }], meta: { subject, text, from: 'ben@example.com', to: [{ i: me.i, addr: S().addr }], cc: [], re } })).bytes }
  const sample = async () => {
    const [a, b, c] = [Keri.newSeed(), Keri.newSeed(), Keri.newSeed()], kel = [Keri.sign(Keri.incept(a, b, c), a)], k = { sign: Keri.b64u(a), kem: { [Keri.kemPublic(c)]: Keri.b64u(c) }, kel: Keri.toStream(kel) }, aid = kel[0].ked.i
    const secrets = await Vault.withSecrets(x => x); secrets.sample = k
    S().contacts.push({ aid, label: 'Ben (sample)', addr: 'ben@example.com', kel: k.kel, added: new Date().toISOString(), revoked: false, sample: true }); await commit([await Vault.sealSecrets(secrets)])
    const u8 = await fromSample(k, 'Changed text', 'You should never see this.'), x = JSON.parse(dec.decode(u8)); x.ct = x.ct.slice(0, 100) + (x.ct[100] === 'A' ? 'B' : 'A') + x.ct.slice(101)
    await acceptSealed(enc.encode(JSON.stringify(x)), { addr: 'ben@example.com', sample: true })
    await acceptRaw(enc.encode(['From: "Ben" <accounts@ben-billing.example>', 'To: <you@example.com>', 'Subject: Overdue invoice, pay today', 'Date: ' + new Date(Date.now() - 36e5).toUTCString(), 'MIME-Version: 1.0', 'Content-Type: text/html; charset=utf-8', '', '<p>Hi,</p><p>Our bank details have changed. Please settle the attached invoice before 5 pm at <a href="https://pay.ben-billing.example/login">example.com/invoices</a>.</p><p>Ben</p><img src="https://track.ben-billing.example/open.gif" width="1" height="1"><script>document.title="owned"</' + 'script>'].join('\r\n')), { sample: true })
    await acceptSealed(await fromSample(k, 'Pass for the equipment room', 'Hello,\n\nThis is a sample message. It was sealed to your identity and signed by mine, and your vault checked both before showing it.\n\nReply and I will answer. Everything happens in this browser, and nothing is sent anywhere.\n\nHave a look at Outside too. Someone there is using my name.\n\nBen'))
    draw.all()
  }
  const practice = async (bytes, c, sent) => {
    await new Promise(r => setTimeout(r, 1600)); if (!Vault.open) return
    const k = await Vault.withSecrets(x => x.sample); if (!k) return
    const r = Sealed.read(bytes), got = await Sealed.open(r, c.aid, k.kem), n = got.text.replace(/^>.*$/gm, '').split(/\s+/).filter(Boolean).length
    const re = /^re:/i.test(got.subject) ? got.subject : 'Re: ' + (got.subject || 'No subject')
    await acceptSealed(await fromSample(k, re, 'Your message opened here, and the signature matches the identity I hold for you.\n\nIt had ' + plural(n, 'word') + (got.files.length ? ' and ' + plural(got.files.length, 'attachment') + ', ' + got.files.map(f => f.name).join(', ') : '') + '. This is an automatic reply from the sample.\n\nBen', r.m.d)); if (Vault.open && tab === 'mail') { draw.boxes(); draw.list() } toast('Ben (sample) replied.')
  }
  const unsample = async () => {
    const s = S(), aids = s.contacts.filter(c => c.sample).map(c => c.aid), gone = s.msgs.filter(m => m.sample || (m.box !== 'in' && m.box !== 'outside' && (m.to || []).concat(m.cc || []).length > 0 && [...m.to, ...m.cc].every(p => aids.includes(p.i)))), blobs = gone.flatMap(drop)
    s.contacts = s.contacts.filter(c => !c.sample); const secrets = await Vault.withSecrets(x => x); delete secrets.sample; sel = null; await commit([await Vault.sealSecrets(secrets)], blobs); view(); toast('Sample mail removed.')
  }

  // ======================= this device =======================
  const backup = async () => { try { const b = await serial(() => Vault.backup()); if (await saveFile('Postern Mail backup.json', b)) { S().backedUp = new Date().toISOString(); await commit(); view() } } catch (e) { fail(e) } }
  const rotate = async () => {
    if (!await confirmBox('Rotate your keys?', 'Your next signing key was committed to in advance, so only you can do this. People accept the new keys from your next message to them. Anything you sent that they have not collected yet will be held, so rotate when things are quiet.', 'Rotate')) return
    try {
      await serial(async () => {
        const kel = myKel(), st = Keri.verify(kel), next = Keri.newSeed(), kem = Keri.newSeed()
        const secrets = await Vault.withSecrets(k => k), seed = Keri.unb64u(secrets.next)
        kel.push(Keri.sign(Keri.rotate(st, seed, next, kem), seed)); Keri.verify(kel)
        secrets.sign = secrets.next; secrets.next = Keri.b64u(next); secrets.kem[Keri.kemPublic(kem)] = Keri.b64u(kem)
        const before = S().kel; S().kel = Keri.toStream(kel)
        try { await Vault.commit([await Vault.sealSecrets(secrets)]) } catch (e) { S().kel = before; throw e }
        ;[seed, next, kem].forEach(k => k.fill(0))
      })
      view(); toast('Keys rotated.')
    } catch (e) { fail(e) }
  }
  // Providers that accept an app password. Host names are published by each provider.
  const PROVIDERS = [
    [/^(gmail|googlemail)\.com$/, 'imap.gmail.com', 'smtp.gmail.com', 465], [/^(icloud|me|mac)\.com$/, 'imap.mail.me.com', 'smtp.mail.me.com', 587],
    [/^(fastmail\.(com|fm|com\.au))$/, 'imap.fastmail.com', 'smtp.fastmail.com', 465], [/^yahoo\.com(\.au)?$/, 'imap.mail.yahoo.com', 'smtp.mail.yahoo.com', 465]]
  const connectBox = async () => {
    const old = S().account || {}, v = (id, value, props = {}) => h('input', { id, value: value ?? '', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', ...props })
    const addr = v('m-addr', old.addr || S().addr, { type: 'email', required: true }), pw = v('m-pass', '', { type: 'password', required: true, autocomplete: 'off' }), user = v('m-user', old.user && old.user !== old.addr ? old.user : '', { placeholder: 'Same as the address' })
    const ih = v('m-ih', old.imapHost, { required: true }), ip = v('m-ip', old.imapPort || 993, { inputmode: 'numeric' }), sh = v('m-sh', old.smtpHost, { required: true }), sp = v('m-sp', old.smtpPort || 465, { inputmode: 'numeric' }), note = h('p', { class: 'small muted' }, 'Use an app password made for this, not your main password.')
    addr.onchange = () => {
      const d = (addr.value.split('@')[1] || '').trim().toLowerCase(), p = PROVIDERS.find(p => p[0].test(d)); if (p) { ih.value = p[1]; sh.value = p[2]; sp.value = p[3]; ip.value = 993 }
      note.textContent = /^(outlook|hotmail|live|msn)\./.test(d) ? 'Microsoft mailboxes only accept its own sign-in page, which this app does not have yet.' : 'Use an app password made for this, not your main password.'
    }
    if (await formBox('Connect a mailbox', [field('Email address', addr), field('App password', pw), note, h('div', { class: 'row', css: { flexWrap: 'nowrap', alignItems: 'end' } }, h('div', { class: 'grow' }, field('Incoming server (IMAP)', ih)), h('div', { css: { width: '92px' } }, field('Port', ip))), h('div', { class: 'row', css: { flexWrap: 'nowrap', alignItems: 'end' } }, h('div', { class: 'grow' }, field('Outgoing server (SMTP)', sh)), h('div', { css: { width: '92px' } }, field('Port', sp))), field('User name', user)], 'Connect', async () => {
      const x = addr.value.trim(); if (!Mail.isAddress(x)) throw new Error('That is not an email address.')
      const a = { addr: x, user: user.value.trim() || x, imapHost: ih.value.trim(), imapPort: +ip.value, smtpHost: sh.value.trim(), smtpPort: +sp.value }, pass = /gmail\.com$/.test(a.imapHost) ? pw.value.replace(/\s/g, '') : pw.value
      const { addr: _, ...login } = a; await Bridge.raw('connect', { ...login, pass })
      const s = S(), secrets = await Vault.withSecrets(k => k); secrets.mail = pass; delete secrets.post
      if (s.account && (s.account.user !== a.user || s.account.imapHost !== a.imapHost)) { s.sync = null; s.todo = []; s.msgs.forEach(m => { m.uid = 0 }) }
      s.account = a; s.addr = x; await commit([await Vault.sealSecrets(secrets)]); return true
    })) { box = 'in'; await go('mail'); sync() }
  }
  const joinServer = async () => {
    const old = S().account, inp = h('input', { id: 'j-addr', required: true, autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', placeholder: 'pmail://', value: old && old.kind === 'post' ? Join.address(old.host, old.port, old.key) : '' })
    const at = await formBox('Join a mail server', [h('p', {}, 'Ask whoever runs the server for its address. It was printed when they started it.'), field('Server address', inp)], 'Next', async () => Join.readAddress(inp.value)); if (!at) return
    const s = S(), secrets = await Vault.withSecrets(k => k), mail = secrets.mail; secrets.post ||= Keri.b64u(Keri.newSeed()); delete secrets.mail
    if (mail) { s.sync = null; s.todo = []; s.msgs.forEach(m => { m.uid = 0 }) }
    s.account = { kind: 'post', ...at, ready: false }; await commit([await Vault.sealSecrets(secrets)]); Bridge.raw('bye').catch(() => {}); net.note = net.at = ''; view(); await joinCode()
  }
  const joinCode = async () => {
    const seed = await Vault.withSecrets(k => k.post), { code, print } = Join.make(myState().i, V.x25519.getPublicKey(Keri.unb64u(seed)), S().label), err = h('p', { class: 'err', hidden: true, role: 'alert' })
    const ok = await ask(done => { const go = btn('I have been added', null, async () => { err.hidden = true; go.disabled = true; try { await Bridge.connect(); done(true) } catch (e) { err.textContent = e.message; err.hidden = false } go.disabled = false }, 'go')
      return h('div', { class: 'stack' }, h('h2', {}, 'Your join code'), h('p', {}, 'Send this to whoever runs the server. It holds only public keys.'), h('p', { class: 'mono small', id: 'j-code', css: { border: '1px solid var(--line)', padding: '12px', userSelect: 'all' } }, code), h('div', { class: 'row' }, btn('Copy code', 'copy', () => copy(code, 'Join code'))),
        h('p', {}, 'They will ask you to read them this, in person or on a call:'), h('div', { class: 'fp', id: 'j-print' }, print), err, h('div', { class: 'row end' }, btn('Later', null, () => done(null)), go)) })
    if (ok) { box = 'in'; await go('mail'); sync() }
  }
  const leaveServer = async () => {
    if (!await confirmBox('Leave this mail server?', 'Mail already here stays. Anything still waiting on the server will not reach you, and coming back needs a new join code.', 'Leave')) return
    const s = S(), secrets = await Vault.withSecrets(k => k); delete secrets.post; s.account = null; await commit([await Vault.sealSecrets(secrets)]); Bridge.raw('bye').catch(() => {}); view()
  }
  const disconnect = async () => {
    if (!await confirmBox('Disconnect this mailbox?', 'The saved password is deleted. Mail already here stays, and nothing changes on the mail server.', 'Disconnect')) return
    const s = S(), secrets = await Vault.withSecrets(k => k); delete secrets.mail; s.account = null; s.sync = null; s.todo = []; s.msgs.forEach(m => { m.uid = 0 }); await commit([await Vault.sealSecrets(secrets)]); Bridge.raw('bye').catch(() => {}); view()
  }
  const meView = () => {
    const s = S(), kel = myKel(), me = Keri.verify(kel)
    const mins = h('select', { id: 'd-lock', onchange: async e => { s.lockMinutes = +e.target.value; await commit().catch(fail) } }, [2, 5, 10, 30, 60].map(m => h('option', { value: m, selected: m === s.lockMinutes }, m + ' minutes')))
    const addr = h('input', { id: 'd-addr', type: 'email', value: s.addr, autocomplete: 'off', placeholder: 'you@example.com', onchange: async e => { const x = e.target.value.trim(); if (x && !Mail.isAddress(x)) { fail(new Error('That is not an email address.')); return } s.addr = x; await commit().catch(fail); toast('Saved.') } })
    return [h('h1', { css: { fontSize: '42px' } }, 'This device'), h('div', { class: 'cols' },
      h('section', {}, h('h3', {}, 'Mailbox'), !Bridge.here ? [h('p', { class: 'muted' }, 'This copy has no mail connection. A browser cannot speak to a mail server, so run Postern Mail on your computer and open the app from there. Here, you can still exchange sealed messages as files.'), field('Address to put on your card', addr)]
        : s.account && s.account.kind === 'post' ? [h('p', { class: 'mono' }, 'Postern mail server at ' + s.account.host), h('p', { class: 'small muted' }, (s.account.ready ? 'Connected. It holds sealed mail for you until this app collects it.' : 'Waiting to be let in.') + ' Server fingerprint ' + Join.serverPrint(s.account.key) + '.'), h('div', { class: 'row' }, !s.account.ready && btn('Show my join code', 'key-round', () => joinCode().catch(fail), 'go'), btn('Change address', 'pencil', () => joinServer().catch(fail)), btn('Leave', 'plug', () => leaveServer().catch(fail)))]
        : s.account ? [h('p', { class: 'mono' }, s.account.addr), h('p', { class: 'small muted' }, s.account.imapHost + ' and ' + s.account.smtpHost + ', both over TLS.'), h('div', { class: 'row' }, btn('Change', 'pencil', () => connectBox().catch(fail)), btn('Disconnect', 'plug', () => disconnect().catch(fail)))]
          : [h('p', { class: 'muted' }, 'Join a Postern mail server that you or someone you know runs. It needs no email account, and carries sealed mail between its members.'), h('div', { class: 'row' }, btn('Join a mail server', 'key-round', () => joinServer().catch(fail), 'go')),
            h('p', { class: 'muted' }, 'Or use an email account that offers IMAP and SMTP. The provider carries the mail, but cannot read what you seal.'), h('div', { class: 'row' }, btn('Connect a mailbox', 'plug', () => connectBox().catch(fail)))]),
      h('section', {}, h('h3', {}, 'Identity'), h('div', { class: 'fp' }, Keri.fingerprint(me.i)), h('p', { class: 'mono muted small' }, me.i),
        h('div', { class: 'row' }, btn('Rotate keys', 'rotate-cw', rotate), btn('Save key log', 'download', () => saveFile('Key event log.txt', enc.encode(s.kel)).catch(fail))),
        h('div', { class: 'kel', tabindex: 0 }, [...kel].reverse().map(({ ked }) => h('div', {}, h('span', { class: 'dim' }, parseInt(ked.s, 16)), h('span', {}, ked.t === 'icp' ? 'Created' : 'Rotated'), h('code', { title: ked.d }, ked.d))))),
      h('section', {}, h('h3', {}, 'Vault'), field('Lock after', mins),
        h('div', { class: 'row' }, btn('Save a backup', 'download', backup), btn('Change passphrase', 'key-round', changePass)), h('p', { class: 'small muted' }, s.backedUp ? 'Last backup ' + when(s.backedUp) + '.' : 'No backup yet. Browsers can clear stored data, and nobody else has a copy of your keys.'),
        h('div', { class: 'row' }, btn('Erase this vault', 'trash-2', wipe, 'warn'))),
      h('section', {}, h('h3', {}, 'What this does not protect'), h('ul', { class: 'plain muted' }, [
        'An unlocked screen. A browser extension or malware on this device can read what you can read.',
        'Who and when. A mail server sees who writes to whom, the time and the rough size, but not the subject or the text.',
        'Ordinary mail from outside. It was readable on its way here, and may still be on your mail server.',
        'Attachments you save. The saved copy is a plain file.',
        'Old messages, if someone copies your vault and learns the passphrase. They can open what was sealed to you.',
        'A stolen key, until the people you write to have seen your rotation. There are no witnesses watching the log.'
      ].map(t => h('li', {}, t))), h('p', { class: 'small dim' }, 'The libraries are audited or widely used. This app itself has not had an independent audit.')))]
  }
  const changePass = async () => {
    const a = pass('c-old', 'Current passphrase', 'current-password'), b = pass('c-new', 'New passphrase, 14 characters or more', 'new-password'), c = pass('c-again', 'New passphrase again', 'new-password'), bar = progress()
    if (await formBox('Change passphrase', [h('p', { class: 'muted' }, 'Backups you saved earlier still open with the old one.'), a, b, c, bar.el], 'Change', async () => {
      const [x, y, z] = ['c-old', 'c-new', 'c-again'].map(i => $(i).value)
      if (weak(y)) throw new Error('Use at least 14 characters with some variety.'); if (y !== z) throw new Error('The two new passphrases are different.')
      await serial(() => Vault.changePassphrase(x, y, bar.set)); return true
    })) toast('Passphrase changed.')
  }
  const wipe = async () => {
    const t = h('input', { id: 'w-word', autocomplete: 'off', autocapitalize: 'none' })
    if (await formBox('Erase this vault?', [h('p', {}, 'This deletes your identity and every message in this browser. Without a backup, nobody can recover them. Mail on your server is not touched.'), field('Type erase to confirm', t)], 'Erase everything', async () => { if (t.value.trim().toLowerCase() !== 'erase') throw new Error('Type the word erase.'); if (Bridge.here) Bridge.raw('bye').catch(() => {}); await serial(() => Vault.wipe()); return true })) { sel = comp = null; show('gate'); gateCreate() }
  }

  // ======================= pages and locking =======================
  const TABS = { mail: 'Mail', people: 'People', me: 'This device' }
  const view = () => {
    $('tabs').replaceChildren(...Object.entries(TABS).map(([k, v]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(k === tab), onclick: () => go(k).catch(fail) }, v)))
    $('mail').hidden = tab !== 'mail'; $('view').hidden = tab === 'mail'
    if (tab === 'mail') { $('view').replaceChildren(); return draw.all() }
    $('view').replaceChildren(h('div', {}, tab === 'people' ? peopleView() : meView())); $('view').scrollTop = 0
  }
  const go = async k => { await closeComp(); if (k === 'mail' && tab === 'mail') sel = null; tab = k; return view() }
  let idle = Date.now()
  const enter = () => {
    idle = Date.now(); $('gateform').replaceChildren(); tab = 'mail'; box = 'in'; sel = comp = null; query = ''; shown = 60; net.note = net.at = ''
    const q = h('input', { id: 'q', type: 'search', placeholder: 'Search all mail', 'aria-label': 'Search all mail', autocomplete: 'off', oninput: e => { query = e.target.value; clearTimeout(q.t); q.t = setTimeout(() => search().catch(fail), 180) } })
    $('find').replaceChildren(q, ib('Open a sealed file, card or saved email', 'upload', openAny)); show('home'); view()
    if (!Vault.durable) toast('This browser is not letting the app store anything. Everything is lost when the page closes.')
    sync()
  }
  const lock = async msg => {
    if (!Vault.open) return
    openDialogs.forEach(f => f()); openDialogs.clear(); hunt++; clearTimeout(soon)
    await closeComp(); if (Bridge.here) Bridge.raw('bye').catch(() => {}); await queue; Vault.lock(); sel = comp = null; query = ''; deep = new Set()
    for (const i of ['view', 'list', 'pane', 'boxes', 'find', 'link']) $(i).replaceChildren()
    $('toast').hidden = true; $('toast').textContent = ''; document.title = 'Postern Mail'; show('gate'); gateUnlock(msg)
  }
  for (const t of ['pointerdown', 'keydown', 'scroll']) addEventListener(t, () => { idle = Date.now() }, { capture: true, passive: true })
  setInterval(() => { if (Vault.open && Date.now() - idle > S().lockMinutes * 60000) lock('Locked after ' + S().lockMinutes + ' minutes without use. Your draft was saved first.').catch(fail) }, 5000)
  document.addEventListener('visibilitychange', () => { if (document.hidden && comp) saveDraft(comp).catch(() => {}) })

  $('lock').append(icon('lock')); $('lock').onclick = () => lock().catch(fail)
  $('write').append(icon('square-pen'), h('span', {}, 'Write')); $('write').setAttribute('aria-label', 'Write a message'); $('write').onclick = () => newDraft().catch(fail)
  wallSize.observe($('gate')); wallSize.observe($('door')); document.fonts && document.fonts.ready.then(drawWall)
  addEventListener('dragover', e => e.preventDefault()); addEventListener('drop', e => e.preventDefault())

  const start = async () => {
    if (!window.isSecureContext || !crypto.subtle) { $('gatemsg').textContent = 'This page needs a secure address (https) or the bridge on this computer to use the browser’s encryption. Open it that way.'; return }
    await Vault.init(); (await Vault.exists()) ? gateUnlock() : gateCreate()
  }
  // One tab at a time: two tabs writing the same vault would lose mail and could fork the key log.
  if (navigator.locks) navigator.locks.request('postern-mail', { ifAvailable: true }, l => { if (!l) { gateForm('Postern Mail is already open in another tab. Close that one, then try again.', [], 'Try again', async () => location.reload()); return } start().catch(fail); return new Promise(() => {}) }).catch(() => start().catch(fail))
  else start().catch(fail)
}
