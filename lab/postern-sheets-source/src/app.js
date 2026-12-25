/* ---------------------------------------------------------------------------
   Interface. Text from workbooks, files and other people only ever becomes text nodes.
--------------------------------------------------------------------------- */
{
  const $ = id => document.getElementById(id)
  const icon = name => {
    const NS = 'http://www.w3.org/2000/svg', s = document.createElementNS(NS, 'svg')
    for (const [k, v] of Object.entries({ class: 'i', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) s.setAttribute(k, v)
    for (const [t, a] of ICONS[name]) { const e = document.createElementNS(NS, t); for (const k in a) e.setAttribute(k, a[k]); s.append(e) }
    return s
  }
  const h = (tag, props, ...kids) => {
    const e = document.createElement(tag)
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue
      if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'value' || k === 'checked' || k === 'disabled') e[k] = v; else if (k === 'css') Object.assign(e.style, v); else e.setAttribute(k, v === true ? '' : v)
    }
    e.append(...kids.flat(9).filter(x => x != null && x !== false)); return e
  }
  const btn = (label, ic, fn, cls = '') => h('button', { type: 'button', class: 'b ' + cls, onclick: fn }, ic && icon(ic), h('span', {}, label))
  const ib = (label, ic, fn) => h('button', { type: 'button', class: 'ib', 'aria-label': label, title: label, onclick: fn }, icon(ic))
  const field = (label, input) => h('label', { class: 'f' }, h('span', {}, label), input)
  const when = t => new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })
  const cut = s => s.slice(0, 10) + '…' + s.slice(-4)
  const newId = () => Keri.b64u(Vault.rand(16))

  let toastT
  const toast = msg => { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true }, 4200) }
  const fail = e => { if (!(e instanceof Error) || (e.constructor !== Error && !(e instanceof Calc.Bad))) console.error(e); toast(e && e.message ? e.message : 'Something went wrong.') }
  // One writer at a time: autosave, sealing and rotation all change the same records.
  let queue = Promise.resolve()
  const serial = fn => { const p = queue.then(fn); queue = p.catch(() => {}); return p }

  // A dialog that resolves with whatever done() is given, or null.
  const ask = build => new Promise(res => {
    const d = h('dialog'), done = v => { d.close(); d.remove(); res(v ?? null) }
    d.append(build(done)); d.addEventListener('cancel', e => { e.preventDefault(); done(null) })
    document.body.append(d); d.showModal(); openDialogs.add(() => done(null))
  })
  const openDialogs = new Set()
  const confirmBox = (title, text, yes) => ask(done => h('div', { class: 'stack' }, h('h2', {}, title), h('p', {}, text), h('div', { class: 'row end' }, btn('Cancel', null, () => done(false)), btn(yes, null, () => done(true), 'go'))))
  const formBox = (title, parts, submit, onSubmit) => ask(done => {
    const err = h('p', { class: 'err', hidden: true }), go = h('button', { class: 'b go' }, submit)
    return h('form', { onsubmit: async e => { e.preventDefault(); err.hidden = true; go.disabled = true; try { const r = await onSubmit(); if (r !== undefined) done(r) } catch (x) { err.textContent = x.message; err.hidden = false } go.disabled = false } },
      h('h2', {}, title), parts, err, h('div', { class: 'row end' }, btn('Cancel', null, () => done(null)), go))
  })

  // --- files in and out ---
  const pickFile = accept => new Promise(res => { const i = h('input', { type: 'file', accept }); i.onchange = () => res(i.files[0] || null); i.oncancel = () => res(null); i.click() })
  const readFile = async f => { if (f.size > 100e6) throw new Error('That file is over 100 MB.'); return new Uint8Array(await f.arrayBuffer()) }
  const safeName = s => (s.normalize('NFC').replace(/[^\p{L}\p{N} ._-]/gu, ' ').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '').slice(0, 90)) || 'Workbook'
  const saveFile = async (name, bytes, type = 'application/json') => {
    if (window.claude && claude.use) {
      const dl = await claude.use('downloads')
      if (!dl) throw new Error('This view cannot save files. Use the standalone copy of the app.')
      try { await dl.save({ filename: name, data: new Blob([bytes], { type }) }); return true } catch (e) { if (e.code === 'declined') return false; throw new Error('The file could not be saved here (' + (e.code || 'unavailable') + ').') }
    }
    const u = URL.createObjectURL(new Blob([bytes], { type })), a = h('a', { href: u, download: name })
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 30000)
    return true
  }
  const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

  // ======================= gate =======================
  const drawWall = () => {
    const s = $('wall'), g = $('gate'), W = g.clientWidth, d = $('door'), H = Math.max(g.clientHeight, d.offsetTop + d.offsetHeight), NS = 'http://www.w3.org/2000/svg'
    if (!W) return
    s.style.height = H + 'px'; s.setAttribute('viewBox', `0 0 ${W} ${H}`); s.replaceChildren()
    let seed = 7; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647
    const cx = d.offsetLeft + d.offsetWidth / 2, top = d.offsetTop, L = d.offsetLeft, Rr = L + d.offsetWidth
    const rect = (x, y, w, hh, fill) => { const r = document.createElementNS(NS, 'rect'); for (const [k, v] of Object.entries({ x, y, width: Math.max(0, w), height: hh, rx: 2, fill })) r.setAttribute(k, v); s.append(r) }
    const rowH = 46
    for (let y = -10, k = 0; y < H; y += rowH, k++) for (let x = -rnd() * 90; x < W;) {
      const w = 74 + rnd() * 84, mx = x + w / 2, dist = Math.hypot(Math.max(0, Math.abs(mx - cx) - d.offsetWidth / 2), Math.max(0, top - y - 20)), lit = Math.max(0, 1 - dist / 330)
      const v = .5 + rnd() * .5, a = lit * lit
      rect(x + 1.5, y + 1.5, w - 3, rowH - 3, `rgb(${Math.round(5 + 9 * v + a * 34)},${Math.round(17 + 15 * v + a * 98)},${Math.round(9 + 9 * v + a * 42)})`)
      x += w
    }
    rect(L - 34, top - 46, Rr - L + 68, 44, '#0f3319'); rect(L - 34, top - 6, Rr - L + 68, 7, '#8bf08a')      // the lintel, lit from below
    rect(L - 5, top - 2, 5, H, '#8bf08a'); rect(Rr, top - 2, 5, H, '#8bf08a')
  }
  const wallSize = new ResizeObserver(() => { if (!$('gate').hidden) drawWall() })

  const show = id => { for (const k of ['gate', 'home', 'edit']) $(k).hidden = k !== id }
  const progress = () => { const i = h('i'), b = h('div', { class: 'bar', role: 'progressbar', 'aria-label': 'Working' }, i); return { el: b, set: f => { i.style.width = Math.round(f * 100) + '%' } } }
  const pass = (id, label, ac) => field(label, h('input', { type: 'password', id, autocomplete: ac, required: true, maxlength: 200 }))

  const gateForm = (msg, fields, submit, run, extra) => {
    const err = h('p', { class: 'err', hidden: true, role: 'alert' }), go = h('button', { class: 'b go' }, submit), bar = progress(); bar.el.hidden = true
    $('gatemsg').textContent = msg
    $('gateform').replaceChildren(h('form', { class: 'stack', css: { display: 'grid', gap: '14px' }, onsubmit: async e => {
      e.preventDefault(); err.hidden = true; go.disabled = true; bar.el.hidden = false; bar.set(0)
      try { await run(bar.set) } catch (x) { err.textContent = x.message || 'That did not work.'; err.hidden = false }
      go.disabled = false; bar.el.hidden = true; drawWall()
    } }, fields, err, bar.el, go, extra))
    drawWall()
  }
  const weak = p => p.length < 14 || new Set(p).size < 7
  const gateCreate = () => {
    const name = h('input', { id: 'g-name', maxlength: 60, required: true, autocomplete: 'off', placeholder: 'Ana, laptop' }), p1 = pass('g-new', 'Passphrase, 14 characters or more', 'new-password'), p2 = pass('g-again', 'Same passphrase again', 'new-password')
    const shown = h('p', { class: 'mono', hidden: true })
    gateForm('Edit spreadsheets that stay sealed. This makes a signing identity and an encrypted vault in this browser. There is no account and no reset, so keep the passphrase.',
      [field('Name for this person and device', name), p1, p2,
        h('button', { type: 'button', class: 'link', onclick: () => { const s = Keri.suggestPassphrase(); $('g-new').value = $('g-again').value = s; shown.textContent = 'Write this down: ' + s; shown.hidden = false; drawWall() } }, 'Suggest a strong one'), shown],
      'Create vault', async tick => {
        const p = $('g-new').value
        if (weak(p)) throw new Error('Use at least 14 characters with some variety, or take the suggestion.')
        if (p !== $('g-again').value) throw new Error('The two passphrases are different.')
        await Vault.create(p, name.value.trim(), tick); enter()
      }, h('button', { type: 'button', class: 'link', onclick: gateRestore }, 'Restore from a backup'))
  }
  const gateRestore = () => {
    const f = h('input', { type: 'file', id: 'g-file', required: true })
    gateForm('Restore a backup. Use one copy of an identity at a time: two copies that both seal workbooks look like forgery to the people you share with.',
      [field('Backup file', f), pass('g-pass', 'Its passphrase', 'current-password')], 'Restore', async tick => { await Vault.restore(await readFile(f.files[0]), $('g-pass').value, tick); enter() },
      h('button', { type: 'button', class: 'link', onclick: gateCreate }, 'Make a new vault instead'))
  }
  const gateUnlock = msg => {
    gateForm(msg || 'Locked. Everything stored here is encrypted.', [pass('g-pass', 'Passphrase', 'current-password')], 'Unlock', async tick => { await Vault.unlock($('g-pass').value, tick); enter() })
    $('g-pass').focus({ preventScroll: true })
  }

  // --- locking ---
  let idle = Date.now()
  const enter = () => { idle = Date.now(); $('gateform').replaceChildren(); tab = 'docs'; show('home'); home() }
  const lock = async msg => {
    if (!Vault.open) return
    openDialogs.forEach(f => f()); openDialogs.clear()
    await closeEditor(); await queue; Vault.lock(); $('view').replaceChildren(); $('toast').hidden = true; $('toast').textContent = ''; show('gate'); gateUnlock(msg)
  }
  for (const t of ['pointerdown', 'keydown', 'scroll']) addEventListener(t, () => { idle = Date.now() }, { capture: true, passive: true })
  setInterval(() => { if (Vault.open && Date.now() - idle > Vault.state.lockMinutes * 60000) lock('Locked after ' + Vault.state.lockMinutes + ' minutes without use. Your draft was saved first.').catch(fail) }, 5000)
  document.addEventListener('visibilitychange', () => { if (document.hidden && book) flush().catch(() => {}) })

  // ======================= home =======================
  let tab = 'docs'
  const TABS = { docs: 'Workbooks', people: 'People', me: 'This device' }
  const home = () => {
    $('tabs').replaceChildren(...Object.entries(TABS).map(([k, v]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(k === tab), onclick: () => { tab = k; home() } }, v)))
    $('view').replaceChildren(h('div', {}, { docs: docsView, people: peopleView, me: meView }[tab]())); $('view').scrollTop = 0
  }
  const myKel = () => Keri.fromStream(Vault.state.kel), myState = () => Keri.verify(myKel())
  const nameOf = aid => { const s = Vault.state; if (aid === myState().i) return s.label + ' (you)'; const c = s.contacts.find(c => c.aid === aid); return c ? c.label : 'Not enrolled, ' + cut(aid) }

  const docsView = () => {
    const s = Vault.state, docs = [...s.docs].sort((a, b) => b.updated.localeCompare(a.updated))
    const actions = h('div', { class: 'row' }, btn('Open a file', 'folder-open', openAny, 'go'), btn('New workbook', 'file-plus', () => createDoc('Untitled', Xlsx.blank()).catch(fail)))
    const bk = docs.length > 0 && (!s.backedUp || docs.some(d => d.updated > s.backedUp))
    return [h('h1', { css: { fontSize: '42px' } }, 'Workbooks'), actions,
      !Vault.durable && h('p', { class: 'err' }, 'This browser is not letting the app store anything. Work is kept in memory only and is lost when the page closes.'),
      docs.length ? h('div', { class: 'list' }, docs.map(d => h('div', { class: 'item' }, icon('file-lock-2'),
        h('button', { type: 'button', class: 'open', onclick: () => openDoc(d.id).catch(fail) }, h('b', {}, d.title), h('span', { class: 'small muted' }, (d.versions.length ? 'Version ' + d.versions[0].n + (d.dirty ? ', edited since' : '') : 'Draft, not sealed yet') + ' · ' + when(d.updated))),
        ib('Delete ' + d.title, 'trash-2', () => removeDoc(d)))))
        : h('div', { class: 'empty' }, icon('file-lock-2'), h('p', {}, 'Nothing here yet. Open an .xlsx, or a sealed file someone sent you.'), btn('Try a sample budget', 'file-spreadsheet', () => createDoc('Fit-out budget (sample)', sampleBook()).catch(fail))),
      bk && h('div', { class: 'row' }, h('p', { class: 'grow muted small', css: { minWidth: '240px' } }, 'There is no current backup. Browsers can clear stored data, and nobody else has a copy.'), btn('Save a backup', 'download', backup))]
  }
  // What gets stored is always the cleaned package, never the file as it arrived.
  const cleanCopy = bytes => { const b = new Xlsx.Book(bytes); try { return { bytes: b.report.removed.length ? b.build() : bytes, report: b.report } } finally { b.close() } }
  const createDoc = async (title, raw) => {
    const { bytes, report } = cleanCopy(raw)
    const [bid, box] = await Vault.sealBlob(bytes), now = new Date().toISOString()
    const rec = { id: newId(), title, updated: now, draft: bid, base: null, dirty: true, versions: [], report }
    await serial(async () => { Vault.state.docs.push(rec); await Vault.commit([[bid, box]]) })
    await openDoc(rec.id)
    if (report.removed.length) { toast('Active content was removed. See Checks.'); side = 'checks'; panel(true) }
  }
  const removeDoc = async d => {
    if (!await confirmBox('Delete this workbook?', `“${d.title}” and its ${d.versions.length} sealed version${d.versions.length === 1 ? '' : 's'} will be deleted from this browser. This cannot be undone. Files you already sent are not affected.`, 'Delete')) return
    await serial(async () => { Vault.state.docs = Vault.state.docs.filter(x => x !== d); await Vault.commit([], [d.draft, ...d.versions.map(v => v.blob)]) }).catch(fail); home()
  }
  const openAny = async () => {
    try {
      const f = await pickFile(); if (!f) return
      const u8 = await readFile(f)
      if (Sealed.isMagic(u8)) return await receive(u8)
      if (/^\{"v":"psheet-card\/1"/.test(new TextDecoder().decode(u8.subarray(0, 26)))) return enrol(new TextDecoder().decode(u8))
      await createDoc(f.name.replace(/\.(xlsx|xlsm|xltx|xltm|csv|tsv|txt)$/i, ''), /\.(csv|tsv|txt)$/i.test(f.name) && !(u8[0] === 0x50 && u8[1] === 0x4B) ? Xlsx.fromCsv(u8) : u8)
    } catch (e) { fail(e) }
  }

  // --- a sealed file arrives ---
  const receive = async u8 => {
    const r = Sealed.read(u8), s = Vault.state, me = myState(), a = r.m.i
    if (a === me.i) {
      const c = Keri.compare(myKel(), r.kel)
      if (c === 'fork') throw new Error('Refused: this was signed with your keys, but not by this copy of your vault. If you restored a backup elsewhere, use only one copy. If you did not, rotate your keys.')
      if (c === 'longer') throw new Error('Refused: another copy of your identity has moved ahead of this one. Restore its latest backup here.')
    } else {
      let c = s.contacts.find(c => c.aid === a)
      if (!c) { if (!await enrol(JSON.stringify({ v: 'psheet-card/1', label: '', kel: Keri.toStream(r.kel) }), true)) return; c = s.contacts.find(c => c.aid === a); if (!c) return }
      if (c.revoked) throw new Error('Refused: you have revoked ' + c.label + '.')
      await updateLog(c, r.kel)
    }
    const { meta, xlsx } = await Vault.withSecrets(k => Sealed.open(r, me.i, k.kem))
    const known = s.docs.find(d => d.id === r.m.doc), title = String(meta.name || 'Workbook').slice(0, 120)
    if (known && known.versions.some(v => v.d === r.m.d)) { toast('You already have this version.'); return openDoc(known.id) }
    const { bytes, report } = cleanCopy(xlsx), changed = report.removed.length > 0
    const [fb, fbox] = await Vault.sealBlob(u8), [db, dbox] = await Vault.sealBlob(bytes), now = new Date().toISOString()
    const ver = { d: r.m.d, p: r.m.p, n: r.m.n, i: a, dt: r.m.dt, to: r.m.to.map(t => t.i), note: String(meta.note || '').slice(0, 300), blob: fb }
    let msg = 'Verified and opened. Sealed by ' + nameOf(a) + '.', old = [], before = null
    if (!known) s.docs.push({ id: r.m.doc, title, updated: now, draft: db, base: r.m.d, dirty: changed, versions: [ver], report })
    else if (!known.dirty && r.m.p === known.base) { before = await Vault.readBlob(known.draft); old = [known.draft]; Object.assign(known, { draft: db, base: r.m.d, updated: now, title, dirty: changed, report }); known.versions.unshift(ver) }
    else { known.versions.unshift(ver); known.updated = now; msg = 'Verified, and added to Versions. It was not built on your current text, so your draft is unchanged.'; side = 'versions' }
    await serial(() => Vault.commit(old.length || !known ? [[fb, fbox], [db, dbox]] : [[fb, fbox]], old))
    await openDoc(r.m.doc); if (known && !old.length) panel(true)
    if (before) { showChanges(before, bytes, 'What ' + nameOf(a) + ' changed'); msg = 'Verified. Version ' + ver.n + ' by ' + nameOf(a) + ' is open.' }
    toast(msg)
  }
  const updateLog = async (c, kel) => {
    const was = Keri.fromStream(c.kel), how = Keri.compare(was, kel)
    if (how === 'fork') throw new Error('Refused: ' + c.label + '’s key log conflicts with the one you hold. Two histories exist for one identity. Call them before trusting either.')
    if (how === 'longer') { const a = Keri.verify(was), b = Keri.verify(kel); c.kel = Keri.toStream(kel); await serial(() => Vault.save()); if (b.est !== a.est) toast(c.label + ' has rotated keys. The new ones were committed to in advance, so they are trusted.') }
    return how
  }

  // ======================= people =======================
  const myCard = () => { const k = myKel(), st = Keri.verify(k); return JSON.stringify({ v: 'psheet-card/1', label: Vault.state.label, kel: Keri.toStream(k.slice(0, st.est + 1)) }) }
  const copy = async (text, what) => { try { await navigator.clipboard.writeText(text); toast(what + ' copied.') } catch { await ask(done => h('div', { class: 'stack' }, h('h2', {}, what), h('div', { class: 'f' }, h('textarea', { readonly: true, rows: 6 }, text)), h('div', { class: 'row end' }, btn('Done', null, () => done(1), 'go')))) } }
  const peopleView = () => {
    const s = Vault.state, me = myState()
    return [h('h1', { css: { fontSize: '42px' } }, 'People'), h('div', { class: 'cols' },
      h('section', {}, h('h3', {}, 'Enrolled'), h('p', { class: 'muted' }, 'You can seal workbooks to these identities and open what they seal to you. Anyone else is refused.'),
        s.contacts.length ? h('div', { class: 'list' }, s.contacts.map(c => h('div', { class: 'item' }, icon(c.revoked ? 'user-x' : 'fingerprint'), h('div', { class: 'grow', css: { padding: '8px 0' } }, h('b', {}, c.label), h('div', { class: 'small muted' }, c.revoked ? 'Revoked. Their files are refused.' : Keri.fingerprint(c.aid))),
          h('button', { type: 'button', class: 'b', onclick: async () => { c.revoked = !c.revoked; await serial(() => Vault.save()).catch(fail); home() } }, c.revoked ? 'Reinstate' : 'Revoke')))) : h('p', { class: 'dim' }, 'Nobody yet.'),
        h('div', { class: 'row' }, btn('Enrol someone', 'plus', () => enrol().catch(fail), 'go'))),
      h('section', {}, h('h3', {}, 'Your card'), h('p', { class: 'muted' }, 'Send your card any way you like. Then read this fingerprint to them in person or on a call you trust. The card alone proves nothing.'), h('div', { class: 'fp' }, Keri.fingerprint(me.i)),
        h('div', { class: 'row' }, btn('Copy card', 'copy', () => copy(myCard(), 'Card')), btn('Save card', 'download', () => saveFile(safeName(s.label) + ' card.json', Keri.enc.encode(myCard())).catch(fail)))))]
  }
  const parseCard = text => {
    let c; try { c = JSON.parse(text) } catch { throw new Error('That is not a card.') }
    if (!c || c.v !== 'psheet-card/1' || typeof c.kel !== 'string') throw new Error('That is not a card.')
    const kel = Keri.fromStream(c.kel), st = Keri.verify(kel); return { kel, st, label: String(c.label || '').slice(0, 60) }
  }
  const enrol = async (text, fromFile) => {
    let card = text ? parseCard(text) : null
    if (!card) card = await (() => { const ta = h('textarea', { id: 'e-card', placeholder: 'Paste their card here' }), f = h('input', { type: 'file', id: 'e-file' }); return formBox('Enrol someone', [field('Their card', ta), field('Or choose the card file', f)], 'Next', async () => parseCard(f.files[0] ? Keri.dec.decode(await readFile(f.files[0])) : ta.value.trim())) })()
    if (!card) return false
    const s = Vault.state, aid = card.st.i, has = s.contacts.find(c => c.aid === aid)
    if (aid === myState().i) throw new Error('That is your own card.')
    if (has) { const how = await updateLog(has, card.kel); if (tab === 'people' && !book) home(); toast(has.label + (how === 'longer' ? ': key log updated.' : ' is already enrolled.')); return true }
    const label = h('input', { id: 'e-label', required: true, maxlength: 60, value: card.label, autocomplete: 'off' }), fp = h('input', { id: 'e-fp', required: true, autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', placeholder: 'XXXX-XXXX-XXXX-XXXX' })
    const ok = await formBox(fromFile ? 'Sealed by someone you have not enrolled' : 'Check it is really them', [
      h('p', {}, (fromFile ? 'The signature is valid, but it only proves the file came from identity ' + cut(aid) + '. ' : '') + 'Call them, or ask in person. Have them read the fingerprint on their People page, and type what you hear.'),
      field('What you call them', label), field('Fingerprint they read to you', fp)], 'Enrol', async () => {
      if (!Keri.same(Keri.enc.encode(Keri.readFingerprint(fp.value)), Keri.enc.encode(Keri.fingerprint(aid).replace(/-/g, '')))) throw new Error('That does not match this card. If you typed exactly what they read, the card is not theirs. Do not enrol it.')
      s.contacts.push({ aid, label: label.value.trim(), kel: Keri.toStream(card.kel), added: new Date().toISOString(), revoked: false }); await serial(() => Vault.save()); return true
    })
    if (ok && tab === 'people' && !book) home()
    return !!ok
  }

  // ======================= this device =======================
  const backup = async () => { try { const b = await serial(() => Vault.backup()); if (await saveFile('Postern Sheets backup.json', b)) { Vault.state.backedUp = new Date().toISOString(); await serial(() => Vault.save()); home() } } catch (e) { fail(e) } }
  const rotate = async () => {
    if (!await confirmBox('Rotate your keys?', 'Your next signing key was committed to in advance, so only you can do this. New files use the new keys. Older files still open here. Send your card again afterwards.', 'Rotate')) return
    try {
      await serial(async () => {
        const kel = myKel(), st = Keri.verify(kel), next = Keri.newSeed(), kem = Keri.newSeed()
        const secrets = await Vault.withSecrets(k => k), seed = Keri.unb64u(secrets.next)
        kel.push(Keri.sign(Keri.rotate(st, seed, next, kem), seed)); Keri.verify(kel)
        secrets.sign = secrets.next; secrets.next = Keri.b64u(next); secrets.kem[Keri.kemPublic(kem)] = Keri.b64u(kem)
        const before = Vault.state.kel; Vault.state.kel = Keri.toStream(kel)
        try { await Vault.commit([await Vault.sealSecrets(secrets)]) } catch (e) { Vault.state.kel = before; throw e }
        ;[seed, next, kem].forEach(k => k.fill(0))
      })
      home(); toast('Keys rotated.')
    } catch (e) { fail(e) }
  }
  const EVENTS = { icp: 'Created', rot: 'Rotated', ixn: 'Sealed' }
  const meView = () => {
    const s = Vault.state, kel = myKel(), me = Keri.verify(kel)
    const mins = h('select', { id: 'd-lock', onchange: async e => { s.lockMinutes = +e.target.value; await serial(() => Vault.save()).catch(fail) } }, [2, 5, 10, 30, 60].map(m => h('option', { value: m, selected: m === s.lockMinutes }, m + ' minutes')))
    return [h('h1', { css: { fontSize: '42px' } }, 'This device'), h('div', { class: 'cols' },
      h('section', {}, h('h3', {}, 'Identity'), h('div', { class: 'fp' }, Keri.fingerprint(me.i)), h('p', { class: 'mono muted small' }, me.i),
        h('div', { class: 'row' }, btn('Rotate keys', 'rotate-cw', rotate), btn('Copy identifier', 'copy', () => copy(me.i, 'Identifier')))),
      h('section', {}, h('h3', {}, 'Key event log'), h('p', { class: 'muted' }, 'Signed, and chained by digest. Each sealed version is anchored here.'),
        h('div', { class: 'kel', tabindex: 0 }, [...kel].reverse().slice(0, 200).map(({ ked }) => h('div', {}, h('span', { class: 'dim' }, parseInt(ked.s, 16)), h('span', {}, EVENTS[ked.t]), h('code', { title: ked.d }, ked.t === 'ixn' ? ked.a.map(a => a.d).join() : ked.d)))),
        h('div', { class: 'row' }, btn('Save log', 'download', () => saveFile('Key event log.txt', Keri.enc.encode(s.kel)).catch(fail)))),
      h('section', {}, h('h3', {}, 'Vault'), field('Lock after', mins),
        h('div', { class: 'row' }, btn('Save a backup', 'download', backup), btn('Change passphrase', 'key-round', changePass)), h('p', { class: 'small muted' }, s.backedUp ? 'Last backup ' + when(s.backedUp) + '.' : 'No backup yet.'),
        h('div', { class: 'row' }, btn('Erase this vault', 'trash-2', wipe, 'warn'))),
      h('section', {}, h('h3', {}, 'What this does not protect'), h('ul', { class: 'plain muted' }, [
        'An unlocked screen. A browser extension or malware on this device can read what you can read.',
        'A plain .xlsx or .csv you export, or cells you copy out.',
        'Who and when. A sealed file shows the identities involved, version numbers, the time its author claimed, and its rough size.',
        'A version already sent. Revoking someone or rotating keys does not take it back.',
        'A stolen key, until the people you share with have seen your rotation. There are no witnesses watching the log.'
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
    if (await formBox('Erase this vault?', [h('p', {}, 'This deletes your identity and every workbook in this browser. Without a backup, nobody can recover them.'), field('Type erase to confirm', t)], 'Erase everything', async () => { if (t.value.trim().toLowerCase() !== 'erase') throw new Error('Type the word erase.'); await serial(() => Vault.wipe()); return true })) { show('gate'); gateCreate() }
  }

  // ======================= editor =======================
  let book = null, rec = null, job = null, side = 'versions', diffs = null, T = {}
  const area = Calc.area, ROWS = Calc.ROWS, COLS = Calc.COLS
  const versionBytes = async v => { const x = Sealed.read(await Vault.readBlob(v.blob)); if (x.m.d !== v.d) throw new Error('This is not the version it claims to be.'); return (await Vault.withSecrets(k => Sealed.open(x, myState().i, k.kem))).xlsx }
  const openDoc = async id => { const r = Vault.state.docs.find(d => d.id === id), bytes = await Vault.readBlob(r.draft); if (book) await closeEditor(); show('edit'); mount(r, bytes); panel(false) }
  const mount = (r, bytes) => {
    const b = new Xlsx.Book(bytes); if (book) { Grid.unmount(); book.close() }
    book = b; rec = r; job = { gen: 0, saved: 0, timer: 0 }; $('title').value = r.title; buildTools(); findBar(false); Grid.mount(b, hooks); status(); zoomBar()
  }
  const closeEditor = async () => { if (!book) return; if (Grid.editing && !Grid.commit()) Grid.cancel(); await flush(); Grid.unmount(); book.close(); book = rec = job = diffs = null; $('panel').replaceChildren(); $('stabs').replaceChildren(); $('tools').replaceChildren(); $('title').value = ''; $('sum').textContent = $('saved').textContent = ''; $('where').textContent = ''; $('cell').removeAttribute('aria-label') }
  const flush = () => {
    if (!book) return Promise.resolve(); clearTimeout(job.timer); const j = job, b = book, r = rec
    return serial(async () => {
      if (j !== job || j.gen === j.saved) return
      const g = j.gen, bytes = b.build({ level: 1 }), [bid, box] = await Vault.sealBlob(bytes), old = r.draft
      Object.assign(r, { draft: bid, dirty: true, updated: new Date().toISOString() })
      try { await Vault.commit([[bid, box]], [old]) } catch (x) { r.draft = old; throw new Error('The draft could not be stored: ' + (x.message || 'storage is full') + '. Save a copy now.') }
      j.saved = g; status()
    })
  }
  const status = () => {
    if (!book) return; const v = rec.versions.find(v => v.d === rec.base)
    $('saved').textContent = job.gen !== job.saved ? 'Encrypting draft…' : rec.dirty ? (v ? 'Edited since version ' + v.n + '. Draft encrypted.' : 'Draft encrypted. Not sealed yet.') : 'Matches sealed version ' + v.n + '.'
  }
  const change = () => { if (!book) return; job.gen++; status(); clearTimeout(job.timer); job.timer = setTimeout(() => flush().catch(fail), 1500); Grid.changed(); tabsBar(); if (!$('panel').hidden && (side === 'checks' || side === 'share')) panel(true) }
  const run = fn => { try { if (Grid.editing && !Grid.commit()) return; const r = fn(Grid.sheet, Grid.sel); if (r !== false) change() } catch (e) { fail(e) } Grid.focus() }
  const box = s => ({ r1: s.r1, c1: s.c1, r2: s.r2, c2: s.c2 })

  // --- what the grid tells the rest of the page ---
  let sumT = 0
  const hooks = {
    fail, say: toast, change, menu: (x, y) => cellMenu(x, y), act: k => act(k), drop: () => listMenu(), turn: d => { const l = book.sheets.filter(s => s.state === 'visible'), i = l.indexOf(Grid.sheet) + d; if (l[i]) { Grid.open(l[i]); Grid.focus() } },
    sheet: () => { tabsBar(); hooks.select() },
    editing: on => { $('no').hidden = $('yes').hidden = !on; $('where').textContent = where() },
    select: () => {
      const s = Grid.sel, sh = Grid.sheet; if (!sh.rows) { $('where').textContent = ''; $('fx').value = ''; $('fx').disabled = true; $('sum').textContent = ''; return } $('fx').disabled = false
      $('where').textContent = where(); if (!Grid.editing) { const t = book.source(sh, s.r, s.c), k = book.cell(sh, s.r, s.c); $('fx').value = t; $('cell').setAttribute('aria-label', Calc.a1(s.r, s.c) + ', ' + (k ? book.format(k.v === undefined ? null : k.v, k.s).t : 'empty') + (t[0] === '=' ? ', formula ' + t : '')) } tools(); clearTimeout(sumT); sumT = setTimeout(sums, 60)
    }
  }
  const where = () => { const s = Grid.sel; return Grid.editing ? Calc.a1(Grid.editing.r, Grid.editing.c) : s.r2 === ROWS && s.c2 === COLS ? 'All' : s.r2 === ROWS ? Calc.colName(s.c1) + ':' + Calc.colName(s.c2) : s.c2 === COLS ? s.r1 + ':' + s.r2 : area(s.r1, s.c1, s.r2, s.c2) }
  const sums = () => {
    if (!book || !Grid.sheet.rows) return; const a = Grid.used(), sh = Grid.sheet; let n = 0, k = 0, t = 0, st = 0
    if (a.r1 !== a.r2 || a.c1 !== a.c2) for (const [r, row] of sh.rows) if (r >= a.r1 && r <= a.r2) for (const [c, q] of row.cells) if (c >= a.c1 && c <= a.c2 && q.v != null && q.v !== '') { n++; if (typeof q.v === 'number') { k++; t += q.v; st = q.s } }
    const f = v => { const l = book.styles.look(st); return Xlsx.isDate(l) || /%/.test(l.code) ? Calc.general(+v.toPrecision(12)) : /[$£€¥]/.test(l.code) ? book.format(v, st).t : (+v.toPrecision(12)).toLocaleString(undefined, { maximumFractionDigits: 6 }) }
    $('sum').textContent = n < 2 ? '' : k ? `Sum ${f(t)}   Average ${f(t / k)}   Count ${n}` : 'Count ' + n
  }
  const zoomBar = () => $('zoom').replaceChildren(ib('Smaller', 'minus', () => { Grid.zoom -= .1; zoomBar() }), h('button', { type: 'button', class: 'z', title: 'Back to 100%', onclick: () => { Grid.zoom = 1; zoomBar() } }, Math.round(Grid.zoom * 100) + '%'), ib('Larger', 'plus', () => { Grid.zoom += .1; zoomBar() }))

  // --- sheet tabs ---
  const tabsBar = () => {
    if (!book) return; const cur = Grid.sheet
    $('stabs').replaceChildren(...book.sheets.filter(s => s.state === 'visible' || s === cur).map(s => h('button', { type: 'button', role: 'tab', 'aria-selected': String(s === cur), title: s.name, onpointerdown: e => { if (Grid.editing) e.preventDefault() }, onclick: e => { if (s === Grid.sheet) { if (!Grid.editing) sheetMenu(e.currentTarget, s) } else { Grid.open(s); if (!Grid.editing) Grid.focus() } }, oncontextmenu: e => { e.preventDefault(); if (s !== Grid.sheet) Grid.open(s); sheetMenu([...$('stabs').children].find(b => b.title === s.name), s) } }, s.name)))
    const a = $('stabs').querySelector('[aria-selected=true]'); if (a) { const p = $('stabs'), l = a.offsetLeft - p.offsetLeft; if (l < p.scrollLeft || l + a.offsetWidth > p.scrollLeft + p.clientWidth) p.scrollLeft = l - 20 }
  }
  const sheetMenu = (a, s) => menu(a, [['Rename', 'pencil', async () => { const n = h('input', { id: 'n-name', value: s.name, maxlength: 31, autocomplete: 'off' }); const v = await formBox('Rename sheet', [field('Name', n)], 'Rename', async () => book.checkName(n.value, s)); if (v && book) run(() => book.rename(s, v)) }],
    ['Move left', 'arrow-left', () => run(() => book.moveSheet(s, -1))], ['Move right', 'arrow-right', () => run(() => book.moveSheet(s, 1))], ['Hide', 'eye-off', () => run(() => book.showSheet(s, false))],
    ...book.sheets.filter(q => q.state !== 'visible').map(q => ['Unhide ' + q.name, 'eye', () => run(() => { book.showSheet(q, true); Grid.open(q) })]),
    ['Delete', 'trash-2', async () => { if (await confirmBox('Delete this sheet?', `“${s.name}” goes from the workbook, and formulas that used it will show #REF!. You can undo this until you close the workbook.`, 'Delete') && book) run(() => { const i = book.sheets.indexOf(s); book.dropSheet(s); Grid.open(book.sheets.slice(0, i + 1).reverse().find(q => q.state === 'visible') || book.sheets.find(q => q.state === 'visible')) }) }]])

  // --- menus ---
  const pop = (anchor, content) => { document.querySelectorAll('[popover]').forEach(p => p.remove()); const p = h('div', { popover: 'auto' }, content); p.addEventListener('toggle', e => { if (e.newState === 'closed') p.remove() }); document.body.append(p); p.showPopover(); const r = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : anchor; p.style.left = Math.max(8, Math.min(r.left, innerWidth - p.offsetWidth - 8)) + 'px'; p.style.top = Math.max(8, Math.min(r.bottom + 6, innerHeight - p.offsetHeight - 8)) + 'px'; return p }
  const menu = (a, items) => { const p = pop(a, h('div', { class: 'menu' }, items.filter(Boolean).map(([l, ic, fn, off]) => l === '-' ? h('hr') : h('button', { type: 'button', disabled: !!off, onclick: () => { p.hidePopover(); fn() } }, icon(ic), h('span', {}, l))))) }
  const lines = () => { const s = Grid.sel, allR = s.c2 === COLS, allC = s.r2 === ROWS, nr = s.r2 - s.r1 + 1, nc = s.c2 - s.c1 + 1, P = (n, w) => n === 1 ? w : n + ' ' + w + 's', go = (axis, at, n) => () => run(sh => { book.lines(sh, axis, at, n) }); return { nr, nc, allR, allC, items: [
    !allC && ['Insert ' + P(nr, 'row') + ' above', 'between-horizontal-end', go('r', s.r1, nr)], !allC && ['Insert ' + P(nr, 'row') + ' below', 'between-horizontal-start', go('r', s.r2 + 1, nr)], !allR && ['Insert ' + P(nc, 'column') + ' left', 'between-vertical-end', go('c', s.c1, nc)], !allR && ['Insert ' + P(nc, 'column') + ' right', 'between-vertical-start', go('c', s.c2 + 1, nc)], ['-'],
    !allC && ['Delete ' + P(nr, 'row'), 'trash-2', go('r', s.r1, -nr)], !allR && ['Delete ' + P(nc, 'column'), 'trash-2', go('c', s.c1, -nc)], ['-'],
    !allC && ['Hide ' + (nr === 1 ? 'row' : 'rows'), 'eye-off', () => run(sh => book.height(sh, s.r1, s.r2, 0))], !allR && ['Hide ' + (nc === 1 ? 'column' : 'columns'), 'eye-off', () => run(sh => book.width(sh, s.c1, s.c2, 0))], ['Unhide rows and columns here', 'eye', () => run(sh => { if (!allC) book.unhide(sh, 'r', Math.max(1, s.r1 - 1), s.r2 + 1); if (!allR) book.unhide(sh, 'c', Math.max(1, s.c1 - 1), Math.min(COLS, s.c2 + 1)) })],
    !allR && ['Column width', 'move-horizontal', () => sizeBox(true)], !allC && ['Row height', 'move-vertical', () => sizeBox(false)]] } }
  const sizeBox = async col => { const s = Grid.sel, i = h('input', { id: 'z-n', type: 'number', min: 1, max: col ? 1500 : 409, value: col ? 90 : 20 }), v = await formBox(col ? 'Column width' : 'Row height', [field('Pixels', i)], 'Set', async () => { const n = +i.value; if (!(n >= 1 && n <= 1500)) throw new Error('Give a size from 1 to 1500.'); return n }); if (v && book) run(sh => col ? book.width(sh, s.c1, s.c2, v) : book.height(sh, s.r1, s.r2, v * .75)) }
  const cellMenu = (x, y) => { const L = lines(); menu({ left: x, bottom: y - 6 }, [['Cut', 'scissors', () => act('cut')], ['Copy', 'copy', () => act('copy')], ['Paste', 'clipboard-paste', () => act('paste')], Grid.clip && !Grid.clip.cut && ['Paste values only', 'clipboard-list', () => act('values')], ['Clear content', 'eraser', () => act('clear')], ['-'], ...L.items]) }
  const listMenu = () => { const sh = Grid.sheet, s = Grid.sel, o = book.options(sh, s.r, s.c) || []; menu($('drop'), o.slice(0, 300).map(t => [t, 'chevron-right', () => run(() => { book.enter(sh, s.r, s.c, t) })])) }
  const region = () => { const sh = Grid.sheet, s = Grid.sel; if (s.r1 !== s.r2 || s.c1 !== s.c2) return { ...Grid.used(), picked: true }; const t = book.tables.find(t => t.sh === sh && s.r >= t.r1 && s.r <= t.r2 && s.c >= t.c1 && s.c <= t.c2); if (t) return { r1: t.r1 + t.head, r2: t.r2 - t.tot, c1: t.c1, c2: t.c2, picked: true }; const any = (r1, c1, r2, c2) => { for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) { const k = r > 0 && c > 0 && book.cell(sh, r, c); if (k && k.v != null) return true } return false }; let a = { r1: s.r, c1: s.c, r2: s.r, c2: s.c }, ch = true; while (ch) { ch = false; if (any(a.r1 - 1, a.c1, a.r1 - 1, a.c2)) { a.r1--; ch = true } if (a.r2 < sh.maxR && any(a.r2 + 1, a.c1, a.r2 + 1, a.c2)) { a.r2++; ch = true } if (any(a.r1, a.c1 - 1, a.r2, a.c1 - 1)) { a.c1--; ch = true } if (a.c2 < sh.maxC && any(a.r1, a.c2 + 1, a.r2, a.c2 + 1)) { a.c2++; ch = true } } return a }
  const sortBy = desc => run((sh, s) => {
    const a = region(), v = (r, c) => { const k = book.cell(sh, r, c); return k ? k.v : null }; if (!a.picked) { let head = a.r2 > a.r1; for (let c = a.c1; c <= a.c2; c++) { const t = v(a.r1, c); if (t != null && typeof t !== 'string') head = false } const l0 = book.styles.look(book.styleAt(sh, a.r1, s.c)), l1 = book.styles.look(book.styleAt(sh, a.r1 + 1, s.c)); if (head && (typeof v(a.r1 + 1, s.c) !== 'string' || (l0.b && !l1.b) || l0.fill !== l1.fill)) a.r1++; const f = k => { const q = book.cell(sh, a.r2, k); return q && q.f && /\b(SUM|SUBTOTAL|AVERAGE)\(/i.test(q.f) }; for (let c = a.c1; c <= a.c2; c++) if (f(c)) { a.r2--; break } }
    if (a.r2 <= a.r1) throw new Error('Click a cell in the column to sort by, inside a list of rows.'); book.sort(sh, box(a), s.c, desc); toast(`Sorted rows ${a.r1} to ${a.r2} by column ${Calc.colName(s.c)}.`)
  })

  // --- actions ---
  const flip = k => run((sh, s) => { const on = book.styles.look(book.styleAt(sh, s.r, s.c))[k]; book.restyle(sh, box(s), { [k]: !on }) })
  const act = k => {
    if (!book || !Grid.sheet.rows) return; const sh = Grid.sheet
    if (k === 'undo' || k === 'redo') { const r = book[k](); if (!r) return; const i = r.info; change(); if (i && i.sh && book.sheets.includes(i.sh)) { if (i.sh !== Grid.sheet) Grid.open(i.sh); if (i.r1) Grid.pick(i.r1, i.c1, i.r2, i.c2) } return }
    if (k === 'b' || k === 'i' || k === 'u') return flip(k); if (k === 'find') return findBar(true); if (k === 'save') return flush().then(() => toast('Draft saved, encrypted.')).catch(fail)
    if (k === 'clear') return run((q, s) => { book.clear(q, box(s)) }); if (k === 'link') return
    if (k === 'filldown' || k === 'fillright') return run((q, s) => { const d = k === 'filldown', a = Grid.used(); if (d ? a.r1 === a.r2 : a.c1 === a.c2) { if (d ? a.r1 < 2 : a.c1 < 2) return false; book.fill(q, d ? { ...a, r1: a.r1 - 1, r2: a.r1 - 1 } : { ...a, c1: a.c1 - 1, c2: a.c1 - 1 }, d ? { ...a, r1: a.r1 - 1 } : { ...a, c1: a.c1 - 1 }) } else book.fill(q, d ? { ...a, r2: a.r1 } : { ...a, c2: a.c1 }, a) })
    if (k === 'copy' || k === 'cut') { try { const t = Grid.grab(k === 'cut'); navigator.clipboard.writeText(t).catch(() => {}); toast(k === 'cut' ? 'Cut. Paste to move it.' : 'Copied.') } catch (e) { fail(e) } return Grid.focus() }
    if (k === 'values') return Grid.paste(null, true)
    if (k === 'paste') { if (Grid.clip) return Grid.paste(null); const no = () => toast('To paste from another app, use your keyboard’s paste, or double-tap a cell and paste into it.'); if (!navigator.clipboard || !navigator.clipboard.readText) return no(); return navigator.clipboard.readText().then(t => t ? Grid.paste(t) : no(), no) }
    if (k === 'sum') { const s = Grid.sel, num = (r, c) => { const q = r > 0 && c > 0 && book.cell(sh, r, c); return !!q && typeof q.v === 'number' }; if (Grid.editing) return; let a = null; if (s.r1 !== s.r2 || s.c1 !== s.c2) { const u = Grid.used(); return run(q => { const cells = []; if (u.r1 !== u.r2) { if (u.r2 >= ROWS) return false; for (let c = u.c1; c <= u.c2; c++) cells.push([u.r2 + 1, c, area(u.r1, c, u.r2, c)]) } else cells.push([u.r1, u.c2 + 1, area(u.r1, u.c1, u.r2, u.c2)]); if (cells.some(([r, c]) => { const k = book.cell(q, r, c); return k && k.v != null })) throw new Error('The cells for the totals are not empty.'); book.group(() => { for (const [r, c, t] of cells) book.enter(q, r, c, '=SUM(' + t + ')') }) }) } let r = s.r - 1; while (num(r, s.c)) r--; if (r < s.r - 1) a = area(r + 1, s.c, s.r - 1, s.c); else { let c = s.c - 1; while (num(s.r, c)) c--; if (c < s.c - 1) a = area(s.r, c + 1, s.r, s.c - 1) } return Grid.begin('=SUM(' + (a || '') + (a ? ')' : '')) }
  }

  // --- toolbar ---
  const COLORS = ['101510', '595959', 'C00000', 'C55A11', '7F6000', '2E7D32', '00717A', '1F4E9E', '6A329F', 'A6326B'], FILLS = ['FFF27A', 'C9F2C7', 'C7EDF2', 'FAD4F4', 'FFD9B3', 'FFC7CE', 'D9E2F7', 'E4E4E4', '2E7D32', '1F4E9E']
  const FORMATS = [['General', 'General'], ['#,##0.00', 'Number 1,234.50'], ['#,##0', 'Whole 1,235'], ['"$"#,##0.00', 'Currency $1,234.50'], ['"$"#,##0;[Red]-"$"#,##0', 'Currency $1,235'], ['0%', 'Percent 12%'], ['0.0%', 'Percent 12.3%'], ['date', 'Date'], ['d mmmm yyyy', 'Long date'], ['ddd d mmm', 'Day and date'], ['h:mm', 'Time'], ['0.00E+00', 'Scientific'], ['@', 'Text']]
  const swatches = (list, pick, none) => { let p; const close = f => () => { f(); p.hidePopover() }; return a => { p = pop(a, h('div', { css: { display: 'grid', gap: '8px' } }, h('div', { class: 'sw' }, list.map(c => h('button', { type: 'button', 'aria-label': 'Colour ' + c, css: { background: '#' + c }, onclick: close(() => pick(c)) }))), h('button', { type: 'button', class: 'b', onclick: close(() => pick(null)) }, none))) } }
  const paintAs = p => run((sh, s) => { book.restyle(sh, box(s), p) })
  const decimals = d => run((sh, s) => { const k = book.cell(sh, s.r, s.c), l = book.styles.look(book.styleAt(sh, s.r, s.c)); let code = l.code; if (Xlsx.isDate(l) || code === '@') return false; if (code === 'General') { const m = /\.(\d+)/.exec(k && typeof k.v === 'number' ? book.format(k.v, k.s).t : ''); code = '0' + (m ? '.' + '0'.repeat(Math.min(m[1].length, 9)) : '') } const next = code.replace(/("[^"]*"|\[[^\]]*\]|\\.)|([0#?])(\.([0#?]+))?(?![0#?,.])/g, (m, skip, a, b, c) => { if (skip) return m; const n = Math.max(0, Math.min(15, (c ? c.length : 0) + d)); return a + (n ? '.' + '0'.repeat(n) : '') }); if (next === l.code) return false; book.restyle(sh, box(s), { code: next }) })
  const borders = a => { const s = Grid.sel, e = 'thin', set = f => () => run((sh, q) => { book.restyle(sh, Grid.used(), f) }), u = Grid.used(); menu(a, [['All borders', 'grid-3x3', set({ border: { l: e, r: e, t: e, b: e } })], ['Outline', 'square', set((r, c) => { const b = {}; if (r === u.r1) b.t = e; if (r === u.r2) b.b = e; if (c === u.c1) b.l = e; if (c === u.c2) b.r = e; return Object.keys(b).length ? { border: b } : null })], ['Bottom', 'panel-bottom', set(r => r === u.r2 ? { border: { b: e } } : null)], ['Thick bottom', 'panel-bottom', set(r => r === u.r2 ? { border: { b: 'medium' } } : null)], ['Top', 'panel-top', set(r => r === u.r1 ? { border: { t: e } } : null)], ['No borders', 'eraser', set({ border: { l: null, r: null, t: null, b: null } })]]) }
  const buildTools = () => {
    const t = (label, ic, fn) => { const b = ib(label, ic, () => fn(b)); b.addEventListener('pointerdown', e => { if (e.pointerType === 'mouse') e.preventDefault() }); return b }, SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36, 48], FONTS = ['Calibri', 'Arial', 'Times New Roman', 'Georgia', 'Courier New']
    const al = v => () => run((sh, s) => { const l = book.styles.look(book.styleAt(sh, s.r, s.c)); book.restyle(sh, box(s), { h: l.h === v ? null : v }) })
    T = {
      undo: t('Undo', 'undo-2', () => act('undo')), redo: t('Redo', 'redo-2', () => act('redo')), sum: t('Add up', 'sigma', () => act('sum')),
      fmt: h('select', { id: 'fmt', 'aria-label': 'Number format', onchange: e => { const v = e.target.value; if (v) paintAs({ code: v }) } }, FORMATS.map(([v, l]) => h('option', { value: v }, l)), h('option', { value: '' }, 'Custom')), less: t('Fewer decimals', 'decimals-arrow-left', () => decimals(-1)), more: t('More decimals', 'decimals-arrow-right', () => decimals(1)),
      b: t('Bold', 'bold', () => flip('b')), i: t('Italic', 'italic', () => flip('i')), u: t('Underline', 'underline', () => flip('u')), strike: t('Strikethrough', 'strikethrough', () => flip('strike')), color: t('Text colour', 'baseline', swatches(COLORS, c => paintAs({ color: c }), 'Automatic')), fill: t('Fill colour', 'paint-bucket', swatches(FILLS, c => paintAs({ fill: c }), 'No fill')), border: t('Borders', 'grid-2x2', borders),
      left: t('Align left', 'text-align-start', al('left')), center: t('Align centre', 'text-align-center', al('center')), right: t('Align right', 'text-align-end', al('right')), wrap: t('Wrap text', 'wrap-text', () => run((sh, s) => { const on = book.styles.look(book.styleAt(sh, s.r, s.c)).wrap, a = Grid.used(); book.restyle(sh, box(s), { wrap: !on }); for (let r = a.r1; r <= Math.min(a.r2, a.r1 + 300); r++) Grid.fitRow(sh, r) })),
      merge: t('Merge cells', 'table-cells-merge', () => run((sh, s) => { if (sh.merges.some(m => Xlsx.hits(m, s))) book.unmerge(sh, box(s)); else if (s.r1 === s.r2 && s.c1 === s.c2) throw new Error('Select two or more cells to merge.'); else book.merge(sh, box(s)) })),
      font: h('select', { id: 'font', 'aria-label': 'Font', onchange: e => paintAs({ name: e.target.value }) }, FONTS.map(f => h('option', { value: f }, f))), size: h('select', { id: 'size', 'aria-label': 'Text size', onchange: e => { paintAs({ sz: +e.target.value }); const a = Grid.used(); for (let r = a.r1; r <= Math.min(a.r2, a.r1 + 300); r++) Grid.fitRow(Grid.sheet, r); Grid.changed() } }, SIZES.map(s => h('option', { value: s }, s))),
      lines: t('Rows and columns', 'rows-3', a => menu(a, lines().items)), sort: t('Sort', 'arrow-down-a-z', a => menu(a, [['Smallest first, A to Z', 'arrow-down-a-z', () => sortBy(false)], ['Largest first, Z to A', 'arrow-down-z-a', () => sortBy(true)]])),
      freeze: t('Freeze panes', 'pin', a => { const s = Grid.sel, sh = Grid.sheet; menu(a, [['Freeze the top row', 'panel-top', () => run(q => book.freeze(q, 1, 0))], ['Freeze the first column', 'panel-left', () => run(q => book.freeze(q, 0, 1))], (s.r > 1 || s.c > 1) && ['Freeze above and left of ' + Calc.a1(s.r, s.c), 'pin', () => run(q => book.freeze(q, s.r - 1, s.c - 1))], (sh.frozen.r || sh.frozen.c) && ['Unfreeze', 'pin-off', () => run(q => book.freeze(q, 0, 0))]]) }), find: t('Find and replace', 'search', () => findBar($('find').hidden))
    }
    const hr = () => h('hr')
    $('tools').replaceChildren(T.undo, T.redo, hr(), T.sum, T.fmt, T.less, T.more, hr(), T.b, T.i, T.u, T.strike, T.color, T.fill, T.border, hr(), T.left, T.center, T.right, T.wrap, T.merge, hr(), T.lines, T.sort, T.freeze, T.find, hr(), T.font, T.size)
  }
  const setSel = (sel, v, label) => { if (![...sel.options].some(o => o.value === v)) sel.append(h('option', { value: v }, label || v)); sel.value = v }
  const tools = () => {
    if (!book || !T.undo) return; T.undo.disabled = !book.undoList.length; T.redo.disabled = !book.redoList.length; const s = Grid.sel, sh = Grid.sheet; if (!sh.rows) return
    const l = book.styles.look(book.styleAt(sh, s.r, s.c)); for (const k of ['b', 'i', 'u', 'strike', 'wrap']) T[k].setAttribute('aria-pressed', String(!!l[k])); for (const k of ['left', 'center', 'right']) T[k].setAttribute('aria-pressed', String(l.h === k)); T.merge.setAttribute('aria-pressed', String(sh.merges.some(m => Xlsx.hits(m, s))))
    const code = l.id === 14 ? 'date' : l.code; T.fmt.value = FORMATS.some(f => f[0] === code) ? code : ''; setSel(T.font, l.name); setSel(T.size, String(l.sz))
  }

  // --- find and replace, on this sheet ---
  const findBar = on => {
    const bar = $('find'); bar.hidden = !on; if (!on) { bar.replaceChildren(); return }
    const q = h('input', { id: 'f-q', placeholder: 'Find', 'aria-label': 'Find', autocomplete: 'off' }), r = h('input', { id: 'f-r', placeholder: 'Replace with', 'aria-label': 'Replace with', autocomplete: 'off' }), n = h('span', { class: 'small muted', role: 'status' }); let list = [], at = -1
    const look = () => { list = []; const t = q.value.toLowerCase(), sh = Grid.sheet; if (!t || !sh.rows) { n.textContent = ''; return } for (const y of [...sh.rows.keys()].sort((a, b) => a - b)) for (const [x, k] of [...sh.rows.get(y).cells].sort((a, b) => a[0] - b[0])) if ((k.v != null && k.v !== undefined && book.format(k.v, k.s).t.toLowerCase().includes(t)) || (k.f != null && Calc.toShow(k.f).toLowerCase().includes(t))) list.push([y, x]) }
    const say = () => { n.textContent = !q.value ? '' : list.length ? at + 1 + ' of ' + list.length : 'None' }, go = d => { look(); if (list.length) { at = ((at + d) % list.length + list.length) % list.length; Grid.pick(...list[at]) } say() }
    const swap = one => run(sh => { look(); const re = new RegExp(q.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), todo = (one ? [list[at]] : list).filter(Boolean).filter(([y, x]) => { const k = book.cell(sh, y, x); return k && k.f == null }); if (!q.value || !todo.length) { toast('Nothing to replace. Formulas are left alone.'); return false } let m = 0; for (const [y, x] of todo) book.guard(sh, { r1: y, c1: x, r2: y, c2: x }); book.edit(() => { for (const [y, x] of todo) { const t = book.source(sh, y, x), u = t.replace(re, () => r.value); if (u !== t) { book.set(sh, y, x, book.typed(sh, y, x, u)); m++ } } }, null, { sh }); toast(m + (m === 1 ? ' cell changed.' : ' cells changed.')) })
    q.oninput = () => { look(); at = -1; if (list.length) { const s = Grid.sel; at = Math.max(0, list.findIndex(([y, x]) => y > s.r || (y === s.r && x >= s.c))) ; Grid.pick(...list[at]) } say(); q.focus() }; q.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); go(e.shiftKey ? -1 : 1); q.focus() } if (e.key === 'Escape') { findBar(false); Grid.focus() } }
    bar.replaceChildren(q, r, h('div', { class: 'row', css: { gap: '4px' } }, ib('Previous', 'chevron-up', () => go(-1)), ib('Next', 'chevron-down', () => go(1)), h('button', { type: 'button', class: 'b', onclick: () => { swap(true); at--; go(1) } }, 'Replace'), h('button', { type: 'button', class: 'b', onclick: () => { swap(false); look(); say() } }, 'All'), n, ib('Close', 'x', () => findBar(false)))); q.focus()
  }
  const goBox = async () => { const i = h('input', { id: 'o-ref', autocomplete: 'off', autocapitalize: 'characters', placeholder: 'B12, Budget!C4 or a name' }), names = book.names.filter(n => !/^_xl/.test(n.name) && n.el.getAttribute('hidden') !== '1').slice(0, 30); await formBox('Go to', [field('Cell, range or name', i), names.length && h('div', { class: 'row' }, names.map(n => h('button', { type: 'button', class: 'b', onclick: () => { i.value = n.name } }, n.name)))], 'Go', async () => { if (!Grid.goto(i.value)) throw new Error('There is no such cell or name.'); return true }); Grid.focus() }

  // --- sealing ---
  const sealVersion = async (recipients, note) => {
    if (Grid.editing && !Grid.commit()) throw new Error('Finish the cell you are typing in first.'); await flush(); const r = rec
    return serial(async () => {
      const xlsx = await Vault.readBlob(r.draft), me = myState(), n = Math.max(0, ...r.versions.map(v => v.n)) + 1
      const { m, ct } = await Sealed.make({ author: me.i, doc: r.id, n, prior: r.base, meta: { name: r.title, note }, xlsx, recipients: [{ aid: me.i, kem: me.kem }, ...recipients] })
      const kel = myKel(), seed = await Vault.withSecrets(k => Keri.unb64u(k.sign)); kel.push(Keri.sign(Keri.interact(me, [{ d: m.d }]), seed)); seed.fill(0)
      const stream = Keri.toStream(kel), file = Sealed.write(m, stream, ct); Sealed.read(file)        // checked as a recipient would before it counts
      const [bid, bx] = await Vault.sealBlob(file), was = JSON.stringify(r), wasKel = Vault.state.kel
      r.versions.unshift({ d: m.d, p: m.p, n, i: me.i, dt: m.dt, to: m.to.map(t => t.i), note, blob: bid }); r.base = m.d; r.dirty = false; r.updated = m.dt; Vault.state.kel = stream
      try { await Vault.commit([[bid, bx]]) } catch (x) { Object.assign(r, JSON.parse(was)); Vault.state.kel = wasKel; throw x }
      return r.versions[0]
    })
  }
  const saveSealed = async (r, v) => saveFile(`${safeName(r.title)} v${v.n}.sealed.json`, await Vault.readBlob(v.blob))
  const sealBox = async () => {
    const people = Vault.state.contacts.filter(c => !c.revoked), last = rec.versions[0], note = h('input', { id: 's-note', maxlength: 200, autocomplete: 'off', placeholder: 'What changed' }), hid = book.unseen()
    const boxes = people.map(c => h('input', { type: 'checkbox', checked: !!last && last.to.includes(c.aid) }))
    const v = await formBox('Seal this version', [h('p', { class: 'muted' }, 'Encrypts the workbook, signs its digest and adds it to your key log.'), field('Note, encrypted with the workbook', note),
      h('div', { class: 'f' }, h('span', {}, 'Who can open it'), h('label', { class: 'pick' }, h('input', { type: 'checkbox', checked: true, disabled: true }), 'You'), people.map((c, i) => h('label', { class: 'pick' }, boxes[i], c.label)), !people.length && h('p', { class: 'small dim' }, 'Enrol someone under People to share with them.')),
      people.length > 0 && hid.length > 0 && h('div', { class: 'err' }, h('p', {}, 'They get the whole workbook, including:'), h('ul', { class: 'plain' }, hid.map(t => h('li', {}, t))))], 'Seal', () => sealVersion(people.filter((_, i) => boxes[i].checked).map(c => ({ aid: c.aid, kem: Keri.verify(Keri.fromStream(c.kel)).kem })), note.value.trim()))
    if (!v || !book) return
    status(); side = 'versions'; panel(!$('panel').hidden || v.to.length > 1); toast('Version ' + v.n + ' sealed' + (v.to.length > 1 ? '. Save the sealed file and send it.' : '.'))
  }

  // --- side panel ---
  const panel = on => {
    const p = $('panel'), top = p.scrollTop, was = p.dataset.k; p.hidden = !on; $('stage').classList.toggle('with', on); $('side').setAttribute('aria-pressed', String(on)); if (!on || !book) { p.replaceChildren(); return }
    const go = k => () => { side = k; panel(true) }, tabs = h('div', { class: 'tabs scroll', role: 'tablist' }, [['versions', 'Versions'], ['changes', 'Changes'], ['share', 'Share'], ['checks', 'Checks']].map(([k, l]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(side === k), onclick: go(k) }, l)), h('span', { class: 'grow' }), ib('Close panel', 'x', () => panel(false)))
    p.replaceChildren(tabs, ...{ versions: versionsPane, changes: changesPane, share: sharePane, checks: checksPane }[side]().filter(Boolean)); p.dataset.k = side; p.scrollTop = was === side ? top : 0
  }
  const versionsPane = () => {
    const r = rec; if (!r.versions.length) return [h('p', { class: 'muted' }, 'No sealed versions yet. The draft is encrypted in this browser as you work. Sealing makes a signed version that others can verify.')]
    return r.versions.map(v => {
      const out = h('p', { class: 'small muted', role: 'status' }), prior = r.versions.find(x => x.d === v.p)
      return h('div', { class: 'ver' }, h('h3', {}, 'Version ' + v.n + (v.d === r.base ? (r.dirty ? ', your draft builds on this' : ', current') : '')), v.note && h('p', {}, v.note), h('p', { class: 'small muted' }, nameOf(v.i) + ' · ' + when(v.dt)), h('p', { class: 'small dim' }, v.p ? 'Follows ' + (prior ? 'version ' + prior.n + ' by ' + nameOf(prior.i) : 'a version you do not have') : 'First version'), out,
        h('div', { class: 'row' }, btn('Verify', 'shield-check', async () => { try { const x = Sealed.read(await Vault.readBlob(v.blob)); if (x.m.d !== v.d) throw new Error('This is not the version it claims to be.'); out.textContent = `Valid. Signature, digest and log agree. Anchored at event ${x.at} of ${cut(x.m.i)}.` } catch (e) { out.textContent = 'Not valid. ' + e.message } }),
          prior && btn('Changes', 'diff', () => Promise.all([versionBytes(prior), versionBytes(v)]).then(([a, b]) => showChanges(a, b, `Version ${prior.n} to ${v.n}, by ${nameOf(v.i)}`)).catch(fail)), btn('Save file', 'download', () => saveSealed(r, v).catch(fail)), btn('Open', 'history', () => restoreVersion(v))))
    })
  }
  const restoreVersion = async v => {
    if ((rec.dirty || job.gen !== job.saved) && !await confirmBox('Replace your draft?', 'Your unsealed changes will be replaced by version ' + v.n + '. Seal them first if you want to keep them.', 'Replace')) return
    try {
      await flush(); const r = rec, c = cleanCopy(await versionBytes(v)), [bid, bx] = await Vault.sealBlob(c.bytes), old = r.draft
      Object.assign(r, { draft: bid, base: v.d, dirty: c.report.removed.length > 0, report: c.report, updated: new Date().toISOString() }); await serial(() => Vault.commit([[bid, bx]], [old])); mount(r, c.bytes); panel(false); toast('Version ' + v.n + ' is open.')
    } catch (e) { fail(e) }
  }
  // Two signed versions, compared cell by cell on this device.
  const showChanges = (a, b, title) => { const p = new Xlsx.Book(a), q = b ? new Xlsx.Book(b) : book; try { diffs = { title, ...Xlsx.Book.diff(p, q) } } finally { p.close(); if (b) q.close() } side = 'changes'; panel(true) }
  const changesPane = () => {
    const v = rec.versions.find(v => v.d === rec.base), now = v && btn('Draft against version ' + v.n, 'diff', () => versionBytes(v).then(a => showChanges(a, null, 'Your draft against version ' + v.n)).catch(fail)); if (!diffs) return [h('p', { class: 'muted' }, v ? 'See which cells differ between two versions.' : 'Seal a version first. After that you can see every cell that changed since.'), now && h('div', { class: 'row' }, now), rec.versions.length > 1 && h('p', { class: 'small muted' }, 'Under Versions, Changes shows what each one altered.')]
    const { title, out, total } = diffs, val = t => t === '' ? 'empty' : t.length > 160 ? t.slice(0, 160) + '…' : t
    return [h('div', { class: 'row' }, now), h('h3', {}, title), h('p', { class: 'muted' }, total === 0 ? 'No cell differs.' : total === 1 ? '1 change.' : total + ' changes.' + (out.length < total ? ' The first ' + out.length + ' are listed.' : '')), h('div', { class: 'list diffs' }, out.map(d => h('button', { type: 'button', disabled: !d.r, onclick: () => { const s = book.sheetByName(d.sheet); if (!s) return toast('That sheet is not in the open workbook.'); if (s !== Grid.sheet) Grid.open(s); if (innerWidth <= 900) panel(false); Grid.pick(d.r, d.c) } }, h('b', {}, d.sheet + (d.r ? ' ' + Calc.a1(d.r, d.c) : '')), d.what ? h('span', {}, d.what) : [h('s', { class: 'muted' }, val(d.was)), h('span', {}, val(d.now))])))]
  }
  const hiddenList = () => { const u = book.unseen(); return u.length ? h('div', { class: 'err' }, h('p', {}, 'Also in this workbook, though easy to miss:'), h('ul', { class: 'plain' }, u.map(t => h('li', {}, t)))) : null }
  const sharePane = () => {
    const strip = h('input', { type: 'checkbox', checked: true, id: 'x-strip' }), r = rec, v = r.versions.find(v => v.d === r.base)
    return [hiddenList(), h('h3', {}, 'Sealed file'), h('p', { class: 'muted' }, 'Only the people you choose can open it, and they can check it is yours and unaltered. Send it any way you like.'), h('div', { class: 'row' }, btn('Seal for people', 'file-lock-2', () => sealBox().catch(fail), 'go'), v && !r.dirty && btn('Save version ' + v.n, 'download', () => saveSealed(r, v).catch(fail))),
      h('h3', { css: { marginTop: '14px' } }, 'Plain Excel file'), h('p', { class: 'muted' }, 'Readable by anyone who gets it. Encryption and signatures do not follow it.'), h('label', { class: 'pick' }, strip, 'Remove author names, edit times, file paths and printer details'),
      h('div', { class: 'row' }, btn('Export .xlsx', 'file-spreadsheet', async () => { try { if (Grid.editing && !Grid.commit()) return; await saveFile(safeName(r.title) + '.xlsx', book.build({ strip: strip.checked }), XLSX) } catch (e) { fail(e) } }, 'warn'), btn('This sheet as .csv', 'file-text', async () => { try { if (!Grid.sheet.rows) throw new Error('A chart sheet has no cells to export.'); await saveFile(safeName(r.title + ' ' + Grid.sheet.name) + '.csv', book.csv(Grid.sheet), 'text/csv') } catch (e) { fail(e) } }, 'warn')), h('p', { class: 'small dim' }, 'In a .csv, text that a spreadsheet would run as a formula gets an apostrophe in front.')]
  }
  const checksPane = () => {
    const { removed: rm, noted: no } = rec.report || book.report, li = a => h('ul', { class: 'plain' }, a.map(x => h('li', {}, x.what + (x.n > 1 ? ' (' + x.n + ')' : '')))), st = book.stale(), has = re => Object.keys(book.files).some(k => re.test(k)), kept = [has(/\/charts?\//) && 'Charts. They follow their cells, but are not drawn here', book.sheets.some(s => s.pivots && s.pivots.length) && 'Pivot tables. Refresh them in Excel', book.sheets.some(s => s.art && s.art.length) && 'Pictures and shapes', book.sheets.some(s => s.cf && s.cf.some(c => c.rules.some(r => r.type === 'iconSet'))) && 'Icon sets in conditional formats, not drawn here', book.sheets.some(s => s.dv && s.dv.some(d => d.type !== 'list')) && 'Data validation other than lists, not enforced here', book.sheets.some(s => s.notes && s.notes.size) && 'Notes and comments', book.sheets.some(s => s.locked) && 'Sheet protection. It stops edits here too, but it is not encryption', 'Page setup, headers and footers'].filter(Boolean)
    return [h('h3', {}, 'Removed when it was opened'), rm.length ? li(rm) : h('p', { class: 'muted' }, 'Nothing. No macros, outside links or formulas that call out were found.'), no.length > 0 && h('h3', {}, 'Worth knowing'), no.length > 0 && li(no), hiddenList(),
      h('h3', {}, 'Formulas'), st.length ? h('div', { css: { display: 'grid', gap: '8px' } }, h('p', {}, 'These keep the value saved by Excel, and are marked with a green corner:'), h('div', { class: 'row' }, st.map(x => h('button', { type: 'button', class: 'b', onclick: () => { if (innerWidth <= 900) panel(false); Grid.goto(x.at.replace(/^(.*)!/, (m, n) => Calc.quoteSheet(n) + '!')) } }, x.what + ' (' + x.n + ')')))) : h('p', { class: 'muted' }, 'Every formula in this workbook can be worked out here.'),
      h('h3', {}, 'Kept, but not editable here'), h('ul', { class: 'plain muted' }, kept.map(t => h('li', {}, t))), h('p', { class: 'small dim' }, 'Cells and parts you do not touch go back into the file exactly as they were. Text that no cell uses any more is removed.')]
  }

  // ======================= sample =======================
  const sampleBook = () => {
    const b = new Xlsx.Book(Xlsx.blank('Budget')), s = b.sheets[0], put = (sh, r0, rows) => rows.forEach((row, i) => row.forEach((t, j) => { if (t !== '') b.enter(sh, r0 + i, j + 1, String(t)) })), R = (r1, c1, r2, c2) => ({ r1, c1, r2, c2 })
    put(s, 1, [['Fit-out budget'], ['A sample to edit. Change a quantity and the totals follow.'], [], ['Item', 'Category', 'Qty', 'Unit cost', 'Cost', 'Due'], ['Desks', 'Furniture', 12, 640, '', '2027-02-08'], ['Chairs', 'Furniture', 14, 385, '', '2027-02-08'], ['Network cabling', 'Services', 1, 8200, '', '2027-01-18'], ['Access control', 'Security', 3, 1450, '', '2027-01-25'], ['Door hardware', 'Security', 3, 390, '', '2027-01-25'], ['Lighting', 'Services', 22, 118, '', '2027-02-01'], ['Meeting table', 'Furniture', 1, 2150, '', '2027-02-15'], [], ['Subtotal'], ['Contingency', '', '', '10%'], ['Total']])
    for (let r = 5; r <= 11; r++) b.enter(s, r, 5, `=C${r}*D${r}`); b.enter(s, 13, 5, '=SUM(E5:E11)'); b.enter(s, 14, 5, '=E13*D14'); b.enter(s, 15, 5, '=E13+E14')
    put(s, 4, ['', '', '', ''].map((_, i) => ['', '', '', '', '', '', '', ['Category', 'Furniture', 'Security', 'Services'][i], i ? `=SUMIF(B5:B11,H${4 + i},E5:E11)` : 'Cost', i ? `=I${4 + i}/E13` : 'Share']))
    b.restyle(s, R(1, 1, 1, 1), { b: true, sz: 18 }); b.restyle(s, R(2, 1, 2, 1), { color: '595959' }); for (const a of [R(4, 1, 4, 6), R(4, 8, 4, 10)]) b.restyle(s, a, { b: true, fill: '1B4D2B', color: 'FFFFFF' }); b.restyle(s, R(5, 4, 11, 5), { code: '"$"#,##0' }); b.restyle(s, R(13, 5, 15, 5), { code: '"$"#,##0' }); b.restyle(s, R(5, 9, 7, 9), { code: '"$"#,##0' }); b.restyle(s, R(5, 10, 7, 10), { code: '0%' }); b.restyle(s, R(4, 3, 4, 6), { h: 'right' }); b.restyle(s, R(4, 9, 4, 10), { h: 'right' }); b.restyle(s, R(15, 1, 15, 5), { b: true, border: { t: 'thin', b: 'double' } }); b.restyle(s, R(11, 1, 11, 6), { border: { b: 'thin' } })
    for (const [c, w] of [[1, 150], [2, 96], [3, 52], [4, 84], [5, 92], [6, 92], [7, 28], [8, 96], [9, 84], [10, 60]]) b.width(s, c, c, w); b.height(s, 1, 1, 27); b.freeze(s, 4, 1)
    const out = b.build(); b.close(); return out
  }

  // ======================= start =======================
  $('lock').append(icon('lock')); $('lock').onclick = () => lock().catch(fail)
  $('back').append(icon('arrow-left')); $('back').onclick = () => { if (Grid.editing && !Grid.commit()) return; closeEditor().then(() => { show('home'); home() }).catch(fail) }
  $('side').append(icon('panel-right')); $('side').onclick = () => panel($('panel').hidden)
  $('seal').append(icon('stamp'), h('span', {}, 'Seal')); $('seal').onclick = () => sealBox().catch(fail)
  $('title').onchange = e => { const v = e.target.value.trim(); if (!v) { e.target.value = rec.title; return } rec.title = v; rec.dirty = true; serial(() => Vault.save()).then(status).catch(fail) }
  $('no').append(icon('x')); $('yes').append(icon('check')); $('drop').append(icon('chevron-down')); $('addsheet').append(icon('plus')); for (const k of ['no', 'yes']) $(k).addEventListener('pointerdown', e => e.preventDefault())
  $('no').onclick = () => Grid.cancel(); $('yes').onclick = () => { if (Grid.commit() && Grid.touch) document.activeElement.blur() }; $('where').onclick = () => { if (!Grid.editing) goBox().catch(fail) }; $('drop').onclick = listMenu; $('addsheet').onclick = () => run(() => { Grid.open(book.addSheet(book.sheets.indexOf(Grid.sheet) + 1)) })
  Grid.wire()
  wallSize.observe($('gate')); wallSize.observe($('door')); document.fonts && document.fonts.ready.then(drawWall)
  addEventListener('dragover', e => e.preventDefault()); addEventListener('drop', e => e.preventDefault())

  const start = async () => {
    if (!window.isSecureContext || !crypto.subtle) { $('gatemsg').textContent = 'This page needs a secure address (https) or a local file to use the browser’s encryption. Open it that way.'; return }
    await Vault.init(); (await Vault.exists()) ? gateUnlock() : gateCreate()
  }
  // One tab at a time: two tabs writing the same key log would fork it.
  if (navigator.locks) navigator.locks.request('postern-sheets', { ifAvailable: true }, l => { if (!l) { gateForm('Postern Sheets is already open in another tab. Close that one, then try again.', [], 'Try again', async () => location.reload()); return } start().catch(fail); return new Promise(() => {}) }).catch(() => start().catch(fail))
  else start().catch(fail)
}
