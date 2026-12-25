/* ---------------------------------------------------------------------------
   Interface. Text from documents, files and other people only ever becomes text nodes.
--------------------------------------------------------------------------- */
{
  const { EditorState, Plugin, PluginKey, TextSelection, NodeSelection } = V.pmState
  const { EditorView, Decoration, DecorationSet } = V.pmView
  const { history, undo, redo, undoDepth, redoDepth } = V.pmHistory
  const { keymap } = V.pmKeymap, { baseKeymap, splitBlockAs, chainCommands } = V.pmCommands
  const S = Docx.schema, N = S.nodes, M = S.marks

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
  const fail = e => { console.error(e); toast(e && e.message ? e.message : 'Something went wrong.') }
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
  const safeName = s => (s.normalize('NFC').replace(/[^\p{L}\p{N} ._-]/gu, ' ').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '').slice(0, 90)) || 'Document'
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
  const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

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
      try { await run(bar.set) } catch (x) { console.error(x); err.textContent = x.message || 'That did not work.'; err.hidden = false }
      go.disabled = false; bar.el.hidden = true; drawWall()
    } }, fields, err, bar.el, go, extra))
    drawWall()
  }
  const weak = p => p.length < 14 || new Set(p).size < 7
  const gateCreate = () => {
    const name = h('input', { id: 'g-name', maxlength: 60, required: true, autocomplete: 'off', placeholder: 'Ana, laptop' }), p1 = pass('g-new', 'Passphrase, 14 characters or more', 'new-password'), p2 = pass('g-again', 'Same passphrase again', 'new-password')
    const shown = h('p', { class: 'mono', hidden: true })
    gateForm('Edit Word files that stay sealed. This makes a signing identity and an encrypted vault in this browser. There is no account and no reset, so keep the passphrase.',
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
    gateForm('Restore a backup. Use one copy of an identity at a time: two copies that both seal documents look like forgery to the people you share with.',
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
  document.addEventListener('visibilitychange', () => { if (document.hidden && ed) flush().catch(() => {}) })

  // ======================= home =======================
  let tab = 'docs'
  const TABS = { docs: 'Documents', people: 'People', me: 'This device' }
  const home = () => {
    $('tabs').replaceChildren(...Object.entries(TABS).map(([k, v]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(k === tab), onclick: () => { tab = k; home() } }, v)))
    $('view').replaceChildren(h('div', {}, { docs: docsView, people: peopleView, me: meView }[tab]())); $('view').scrollTop = 0
  }
  const myKel = () => Keri.fromStream(Vault.state.kel), myState = () => Keri.verify(myKel())
  const nameOf = aid => { const s = Vault.state; if (aid === myState().i) return s.label + ' (you)'; const c = s.contacts.find(c => c.aid === aid); return c ? c.label : 'Not enrolled, ' + cut(aid) }

  const docsView = () => {
    const s = Vault.state, docs = [...s.docs].sort((a, b) => b.updated.localeCompare(a.updated))
    const actions = h('div', { class: 'row' }, btn('Open a file', 'folder-open', openAny, 'go'), btn('New document', 'file-plus', () => createDoc('Untitled', Docx.blank()).catch(fail)))
    const bk = docs.length > 0 && (!s.backedUp || docs.some(d => d.updated > s.backedUp))
    return [h('h1', { css: { fontSize: '42px' } }, 'Documents'), actions,
      !Vault.durable && h('p', { class: 'err' }, 'This browser is not letting the app store anything. Work is kept in memory only and is lost when the page closes.'),
      docs.length ? h('div', { class: 'list' }, docs.map(d => h('div', { class: 'item' }, icon('file-lock-2'),
        h('button', { type: 'button', class: 'open', onclick: () => openDoc(d.id).catch(fail) }, h('b', {}, d.title), h('span', { class: 'small muted' }, (d.versions.length ? 'Version ' + d.versions[0].n + (d.dirty ? ', edited since' : '') : 'Draft, not sealed yet') + ' · ' + when(d.updated))),
        ib('Delete ' + d.title, 'trash-2', () => removeDoc(d)))))
        : h('div', { class: 'empty' }, icon('file-lock-2'), h('p', {}, 'Nothing here yet. Open a .docx, or a sealed file someone sent you.'), btn('Try a sample policy', 'file-text', () => createDoc('Site access policy (sample)', sampleDoc()).catch(fail))),
      bk && h('div', { class: 'row' }, h('p', { class: 'grow muted small', css: { minWidth: '240px' } }, 'There is no current backup. Browsers can clear stored data, and nobody else has a copy.'), btn('Save a backup', 'download', backup))]
  }
  // What gets stored is always the cleaned package, never the file as it arrived.
  const cleanCopy = bytes => { const d = new Docx.Doc(bytes); try { return { bytes: d.report.removed.length ? d.build(d.original) : bytes, report: d.report } } finally { d.close() } }
  const createDoc = async (title, raw) => {
    const { bytes, report } = cleanCopy(raw)
    const [bid, box] = await Vault.sealBlob(bytes), now = new Date().toISOString()
    const rec = { id: newId(), title, updated: now, draft: bid, base: null, dirty: true, versions: [], report }
    await serial(async () => { Vault.state.docs.push(rec); await Vault.commit([[bid, box]]) })
    await openDoc(rec.id)
    if (report.removed.length) { toast('Active content was removed. See Checks.'); side = 'checks'; panel(true) }
  }
  const removeDoc = async d => {
    if (!await confirmBox('Delete this document?', `“${d.title}” and its ${d.versions.length} sealed version${d.versions.length === 1 ? '' : 's'} will be deleted from this browser. This cannot be undone. Files you already sent are not affected.`, 'Delete')) return
    await serial(async () => { Vault.state.docs = Vault.state.docs.filter(x => x !== d); await Vault.commit([], [d.draft, ...d.versions.map(v => v.blob)]) }).catch(fail); home()
  }
  const openAny = async () => {
    try {
      const f = await pickFile(); if (!f) return
      const u8 = await readFile(f)
      if (Sealed.isMagic(u8)) return await receive(u8)
      if (/^\{"v":"pdoc-card\/1"/.test(new TextDecoder().decode(u8.subarray(0, 24)))) return enrol(new TextDecoder().decode(u8))
      await createDoc(f.name.replace(/\.(docx|docm|dotx|dotm)$/i, ''), u8)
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
      if (!c) { if (!await enrol(JSON.stringify({ v: 'pdoc-card/1', label: '', kel: Keri.toStream(r.kel) }), true)) return; c = s.contacts.find(c => c.aid === a); if (!c) return }
      if (c.revoked) throw new Error('Refused: you have revoked ' + c.label + '.')
      await updateLog(c, r.kel)
    }
    const { meta, docx } = await Vault.withSecrets(k => Sealed.open(r, me.i, k.kem))
    const known = s.docs.find(d => d.id === r.m.doc), title = String(meta.name || 'Document').slice(0, 120)
    if (known && known.versions.some(v => v.d === r.m.d)) { toast('You already have this version.'); return openDoc(known.id) }
    const { bytes, report } = cleanCopy(docx), changed = report.removed.length > 0
    const [fb, fbox] = await Vault.sealBlob(u8), [db, dbox] = await Vault.sealBlob(bytes), now = new Date().toISOString()
    const ver = { d: r.m.d, p: r.m.p, n: r.m.n, i: a, dt: r.m.dt, to: r.m.to.map(t => t.i), note: String(meta.note || '').slice(0, 300), blob: fb }
    let msg = 'Verified and opened. Sealed by ' + nameOf(a) + '.', old = []
    if (!known) s.docs.push({ id: r.m.doc, title, updated: now, draft: db, base: r.m.d, dirty: changed, versions: [ver], report })
    else if (!known.dirty && r.m.p === known.base) { old = [known.draft]; Object.assign(known, { draft: db, base: r.m.d, updated: now, title, dirty: changed, report }); known.versions.unshift(ver) }
    else { known.versions.unshift(ver); known.updated = now; msg = 'Verified, and added to Versions. It was not built on your current text, so your draft is unchanged.'; side = 'versions' }
    await serial(() => Vault.commit(old.length || !known ? [[fb, fbox], [db, dbox]] : [[fb, fbox]], old))
    await openDoc(r.m.doc); if (known && !old.length) panel(true)
    toast(msg)
  }
  const updateLog = async (c, kel) => {
    const was = Keri.fromStream(c.kel), how = Keri.compare(was, kel)
    if (how === 'fork') throw new Error('Refused: ' + c.label + '’s key log conflicts with the one you hold. Two histories exist for one identity. Call them before trusting either.')
    if (how === 'longer') { const a = Keri.verify(was), b = Keri.verify(kel); c.kel = Keri.toStream(kel); await serial(() => Vault.save()); if (b.est !== a.est) toast(c.label + ' has rotated keys. The new ones were committed to in advance, so they are trusted.') }
    return how
  }

  // ======================= people =======================
  const myCard = () => { const k = myKel(), st = Keri.verify(k); return JSON.stringify({ v: 'pdoc-card/1', label: Vault.state.label, kel: Keri.toStream(k.slice(0, st.est + 1)) }) }
  const copy = async (text, what) => { try { await navigator.clipboard.writeText(text); toast(what + ' copied.') } catch { await ask(done => h('div', { class: 'stack' }, h('h2', {}, what), h('div', { class: 'f' }, h('textarea', { readonly: true, rows: 6 }, text)), h('div', { class: 'row end' }, btn('Done', null, () => done(1), 'go')))) } }
  const peopleView = () => {
    const s = Vault.state, me = myState()
    return [h('h1', { css: { fontSize: '42px' } }, 'People'), h('div', { class: 'cols' },
      h('section', {}, h('h3', {}, 'Enrolled'), h('p', { class: 'muted' }, 'You can seal documents to these identities and open what they seal to you. Anyone else is refused.'),
        s.contacts.length ? h('div', { class: 'list' }, s.contacts.map(c => h('div', { class: 'item' }, icon(c.revoked ? 'user-x' : 'fingerprint'), h('div', { class: 'grow', css: { padding: '8px 0' } }, h('b', {}, c.label), h('div', { class: 'small muted' }, c.revoked ? 'Revoked. Their files are refused.' : Keri.fingerprint(c.aid))),
          h('button', { type: 'button', class: 'b', onclick: async () => { c.revoked = !c.revoked; await serial(() => Vault.save()).catch(fail); home() } }, c.revoked ? 'Reinstate' : 'Revoke')))) : h('p', { class: 'dim' }, 'Nobody yet.'),
        h('div', { class: 'row' }, btn('Enrol someone', 'plus', () => enrol().catch(fail), 'go'))),
      h('section', {}, h('h3', {}, 'Your card'), h('p', { class: 'muted' }, 'Send your card any way you like. Then read this fingerprint to them in person or on a call you trust. The card alone proves nothing.'), h('div', { class: 'fp' }, Keri.fingerprint(me.i)),
        h('div', { class: 'row' }, btn('Copy card', 'copy', () => copy(myCard(), 'Card')), btn('Save card', 'download', () => saveFile(safeName(s.label) + ' card.json', Keri.enc.encode(myCard())).catch(fail)))))]
  }
  const parseCard = text => {
    let c; try { c = JSON.parse(text) } catch { throw new Error('That is not a card.') }
    if (!c || c.v !== 'pdoc-card/1' || typeof c.kel !== 'string') throw new Error('That is not a card.')
    const kel = Keri.fromStream(c.kel), st = Keri.verify(kel); return { kel, st, label: String(c.label || '').slice(0, 60) }
  }
  const enrol = async (text, fromFile) => {
    let card = text ? parseCard(text) : null
    if (!card) card = await (() => { const ta = h('textarea', { id: 'e-card', placeholder: 'Paste their card here' }), f = h('input', { type: 'file', id: 'e-file' }); return formBox('Enrol someone', [field('Their card', ta), field('Or choose the card file', f)], 'Next', async () => parseCard(f.files[0] ? Keri.dec.decode(await readFile(f.files[0])) : ta.value.trim())) })()
    if (!card) return false
    const s = Vault.state, aid = card.st.i, has = s.contacts.find(c => c.aid === aid)
    if (aid === myState().i) throw new Error('That is your own card.')
    if (has) { const how = await updateLog(has, card.kel); if (tab === 'people' && !ed) home(); toast(has.label + (how === 'longer' ? ': key log updated.' : ' is already enrolled.')); return true }
    const label = h('input', { id: 'e-label', required: true, maxlength: 60, value: card.label, autocomplete: 'off' }), fp = h('input', { id: 'e-fp', required: true, autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', placeholder: 'XXXX-XXXX-XXXX-XXXX' })
    const ok = await formBox(fromFile ? 'Sealed by someone you have not enrolled' : 'Check it is really them', [
      h('p', {}, (fromFile ? 'The signature is valid, but it only proves the file came from identity ' + cut(aid) + '. ' : '') + 'Call them, or ask in person. Have them read the fingerprint on their People page, and type what you hear.'),
      field('What you call them', label), field('Fingerprint they read to you', fp)], 'Enrol', async () => {
      if (!Keri.same(Keri.enc.encode(Keri.readFingerprint(fp.value)), Keri.enc.encode(Keri.fingerprint(aid).replace(/-/g, '')))) throw new Error('That does not match this card. If you typed exactly what they read, the card is not theirs. Do not enrol it.')
      s.contacts.push({ aid, label: label.value.trim(), kel: Keri.toStream(card.kel), added: new Date().toISOString(), revoked: false }); await serial(() => Vault.save()); return true
    })
    if (ok && tab === 'people' && !ed) home()
    return !!ok
  }

  // ======================= this device =======================
  const backup = async () => { try { const b = await serial(() => Vault.backup()); if (await saveFile('Postern Docs backup.json', b)) { Vault.state.backedUp = new Date().toISOString(); await serial(() => Vault.save()); home() } } catch (e) { fail(e) } }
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
        'A plain .docx you export, or text you copy out.',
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
    if (await formBox('Erase this vault?', [h('p', {}, 'This deletes your identity and every document in this browser. Without a backup, nobody can recover them.'), field('Type erase to confirm', t)], 'Erase everything', async () => { if (t.value.trim().toLowerCase() !== 'erase') throw new Error('Type the word erase.'); await serial(() => Vault.wipe()); return true })) { show('gate'); gateCreate() }
  }

  // ======================= editor =======================
  let ed = null, side = 'versions'
  const listKey = new PluginKey('lists'), findKey = new PluginKey('find')
  const listPlugin = () => {
    const make = (doc, st) => DecorationSet.create(st, doc.listLabels(st).map(l => Decoration.node(l.pos, l.end, { class: 'li', 'data-n': l.label, style: 'margin-left:' + l.left / 20 + 'pt' })))
    return new Plugin({ key: listKey, state: { init: (_, s) => make(ed.doc, s.doc), apply: (tr, v) => tr.docChanged || tr.getMeta(listKey) ? make(ed.doc, tr.doc) : v }, props: { decorations (s) { return listKey.getState(s) } } })
  }
  const search = (doc, q) => {
    const hits = []; if (!q) return hits; const needle = q.toLowerCase()
    doc.descendants((n, pos) => { if (!n.isTextblock) return; const t = n.textBetween(0, n.content.size, '\ufffc', '\ufffc').toLowerCase(); if (t.length !== n.content.size) return false; for (let i = t.indexOf(needle); i >= 0; i = t.indexOf(needle, i + needle.length)) hits.push([pos + 1 + i, pos + 1 + i + needle.length]); return false })
    return hits
  }
  const findPlugin = () => new Plugin({ key: findKey, state: { init: () => ({ q: '', hits: [], at: 0 }), apply: (tr, v) => { const m = tr.getMeta(findKey); if (m) { const q = m.q ?? v.q, hits = search(tr.doc, q); return { q, hits, at: hits.length ? ((m.at ?? v.at) + hits.length) % hits.length : 0 } } return tr.docChanged && v.q ? { ...v, hits: search(tr.doc, v.q) } : v } },
    props: { decorations (s) { const f = findKey.getState(s); return f.hits.length ? DecorationSet.create(s.doc, f.hits.map(([a, b], i) => Decoration.inline(a, b, { class: 'hit' + (i === f.at ? ' on' : '') }))) : null } } })

  const paras = st => { const out = []; st.doc.nodesBetween(st.selection.from, st.selection.to, (n, pos) => { if (n.type === N.paragraph) { out.push([n, pos]); return false } }); return out }
  const setPara = fn => (st, dispatch) => { const ps = paras(st); if (!ps.length) return false; if (dispatch) { const tr = st.tr; ps.forEach(([n, pos]) => { const a = fn(n); if (a) tr.setNodeMarkup(pos, null, { ...n.attrs, ...a }) }); dispatch(tr.scrollIntoView()) } return true }
  const STYLEKEY = { b: 'b', i: 'i', u: 'u', s: 'strike' }, onAttr = (k, on) => k === 'u' ? (on ? 'single' : 'none') : on
  const marksHere = st => { if (st.storedMarks) return st.storedMarks; const { $from, empty, from, to } = st.selection; if (empty) return $from.marks(); let m = null; st.doc.nodesBetween(from, to, n => { if (n.isText && !m) m = n.marks }); return m || $from.marks() }
  const effective = (k, marks, para) => { const m = M[k].isInSet(marks); return m ? (k === 'u' ? m.attrs.on !== 'none' : m.attrs.on) : !!(ed.doc.look(para.attrs.style)[STYLEKEY[k]]) }
  const isOn = (st, k) => {
    const { from, to, empty, $from } = st.selection; if (empty) return $from.parent.type === N.paragraph && effective(k, marksHere(st), $from.parent)
    let any = false, every = true; st.doc.nodesBetween(from, to, (n, p, par) => { if (n.isText) { any = true; if (!effective(k, n.marks, par)) every = false } }); return any && every
  }
  const toggle = k => (st, dispatch) => {
    if (!paras(st).length) return false
    if (dispatch) {
      const on = !isOn(st, k), tr = st.tr, { empty, $from } = st.selection
      const mk = p => { const has = !!ed.doc.look(p.attrs.style)[STYLEKEY[k]]; return has === on ? null : M[k].create({ on: onAttr(k, on) }) }
      if (empty) { const m = mk($from.parent); tr.setStoredMarks(m ? m.addToSet(marksHere(st)) : M[k].removeFromSet(marksHere(st))) }
      else paras(st).forEach(([p, pos]) => { const a = Math.max(st.selection.from, pos + 1), b = Math.min(st.selection.to, pos + 1 + p.content.size), m = mk(p); if (b > a) m ? tr.addMark(a, b, m) : tr.removeMark(a, b, M[k]) })
      dispatch(tr)
    }
    return true
  }
  const setMark = (type, attrs) => (st, dispatch) => { if (dispatch) { const tr = st.tr, { from, to, empty } = st.selection, m = attrs && type.create(attrs); if (empty) tr.setStoredMarks(m ? m.addToSet(marksHere(st)) : type.removeFromSet(marksHere(st))); else m ? tr.addMark(from, to, m) : tr.removeMark(from, to, type); dispatch(tr) } return true }
  const kindOf = n => { const num = ed.doc.numOf(n), l = num && ed.doc.level(num); return l ? (l.fmt === 'bullet' ? 'bullet' : 'number') : null }
  const toggleList = kind => (st, dispatch) => {
    const ps = paras(st); if (!ps.length) return false
    const off = ps.every(([n]) => kindOf(n) === kind); let id = kind
    const $p = st.doc.resolve(ps[0][1]), prev = $p.nodeBefore; if (prev && prev.type === N.paragraph && kindOf(prev) === kind) id = ed.doc.numOf(prev).id     // carry on the list above
    return setPara(n => { const inherited = ed.doc.look(n.attrs.style).num; return { num: off ? (inherited ? { id: '0', lvl: 0 } : null) : { id, lvl: (n.attrs.num && n.attrs.num.lvl) || 0 }, ind: off ? n.attrs.ind : null } })(st, dispatch)
  }
  const indent = by => setPara(n => { const num = ed.doc.numOf(n); if (num) { const lvl = Math.min(8, num.lvl + by), id = num.id; return lvl < 0 ? null : { num: ed.doc.level({ id, lvl }) ? { id, lvl } : { id: kindOf(n) || 'bullet', lvl }, ind: null } } const v = Math.max(0, (n.attrs.ind || 0) + by * 720); return { ind: v || null } })
  const enterKey = (st, dispatch, view) => {
    const { $from, empty } = st.selection, p = $from.parent
    if (p.type !== N.paragraph) return false
    if (empty && !p.content.size && ed.doc.numOf(p)) return toggleList(kindOf(p))(st, dispatch)
    const heading = /^(heading|title|subtitle)/i.test((ed.doc.styles.get(p.attrs.style) || {}).name || '')
    return splitBlockAs((n, atEnd) => ({ type: N.paragraph, attrs: !atEnd ? n.attrs : heading ? null : { ...n.attrs, pid: null, src: n.attrs.pid ?? n.attrs.src } }))(st, dispatch && (tr => { if (!heading) { const m = st.storedMarks || (empty && $from.marks()); if (m) tr.ensureMarks(m.filter(x => x.type !== M.wrap)) } dispatch(tr) }), view)
  }
  const backKey = (st, dispatch) => { const { $from, empty } = st.selection; return empty && $from.parentOffset === 0 && $from.parent.type === N.paragraph && ed.doc.numOf($from.parent) ? toggleList(kindOf($from.parent))(st, dispatch) : false }

  // --- tables ---
  const tableAt = st => { const { $from } = st.selection; for (let d = $from.depth; d > 1; d--) if ($from.node(d).type === N.cell) return { table: $from.node(d - 2), tpos: $from.before(d - 2), row: $from.index(d - 2), col: $from.index(d - 1), cpos: $from.before(d), rpos: $from.before(d - 1), cell: $from.node(d), rowNode: $from.node(d - 1) }; return null }
  const plain = c => N.cell.create({ ...c.attrs, vm: null }, N.paragraph.create({ style: c.firstChild.attrs.style || null, align: c.firstChild.attrs.align || null }))
  const merged = t => { let m = false; t.forEach(r => r.forEach(c => { if (c.attrs.span > 1 || c.attrs.vm) m = true })); return m }
  const tableDo = what => (st, dispatch) => {
    const t = tableAt(st); if (!t) return false; if (!dispatch) return true
    const tr = st.tr, into = p => { tr.setSelection(TextSelection.near(tr.doc.resolve(p + 1))) }
    if (what === 'above' || what === 'below') { const p = what === 'above' ? t.rpos : t.rpos + t.rowNode.nodeSize, cells = []; t.rowNode.forEach(c => cells.push(plain(c))); tr.insert(p, N.row.create(null, cells)); into(p + 1) }
    else if (what === 'delrow') { if (t.table.childCount === 1) tr.delete(t.tpos, t.tpos + t.table.nodeSize); else { const next = t.row + 1 < t.table.childCount ? t.table.child(t.row + 1) : null; if (next) { let p = t.rpos + t.rowNode.nodeSize + 1; next.forEach((c, o, i) => { const mine = t.rowNode.maybeChild(i); if (mine && mine.attrs.vm === 'restart' && c.attrs.vm === 'continue') tr.setNodeMarkup(p + o, null, { ...c.attrs, vm: 'restart' }) }) } tr.delete(t.rpos, t.rpos + t.rowNode.nodeSize) } }
    else if (what === 'deltable') tr.delete(t.tpos, t.tpos + t.table.nodeSize)
    else {
      if (merged(t.table)) { toast('This table has merged cells, so its columns are fixed here.'); return true }
      if (what === 'delcol' && t.rowNode.childCount === 1) { tr.delete(t.tpos, t.tpos + t.table.nodeSize); dispatch(tr); return true }
      const rows = []; t.table.forEach(r => { const cs = []; r.forEach((c, _, i) => { const fresh = plain(c); if (what === 'left' && i === t.col) cs.push(fresh); if (!(what === 'delcol' && i === t.col)) cs.push(c); if (what === 'right' && i === t.col) cs.push(fresh) }); rows.push(N.row.create(r.attrs, cs.map(c => N.cell.create({ ...c.attrs, w: null }, c.content)))) })
      tr.replaceWith(t.tpos, t.tpos + t.table.nodeSize, N.table.create(t.table.attrs, rows)); 
      const now = tr.doc.nodeAt(t.tpos), col = Math.min(what === 'right' ? t.col + 1 : t.col, now.child(t.row).childCount - 1); let q = t.tpos + 1
      for (let i = 0; i < t.row; i++) q += now.child(i).nodeSize
      q++; for (let i = 0; i < col; i++) q += now.child(t.row).child(i).nodeSize
      into(q)
    }
    dispatch(tr.scrollIntoView()); return true
  }
  const tabKey = dir => (st, dispatch, view) => {
    const t = tableAt(st), p = st.selection.$from.parent
    if (t) { const cells = []; t.table.descendants((n, o) => { if (n.type === N.cell) { cells.push(t.tpos + 1 + o); return false } }); const i = cells.indexOf(t.cpos) + dir; if (i >= cells.length) return tableDo('below')(st, dispatch); if (i >= 0 && dispatch) dispatch(st.tr.setSelection(TextSelection.near(st.doc.resolve(cells[i] + 1))).scrollIntoView()); return true }
    if (p.type === N.paragraph && ed.doc.numOf(p)) return indent(dir)(st, dispatch) || true
    if (dir > 0 && dispatch) dispatch(st.tr.insertText('\t').scrollIntoView())
    return true
  }
  const run = cmd => { cmd(ed.view.state, ed.view.dispatch, ed.view); ed.view.focus() }

  // --- opening and saving ---
  const mount = (rec, bytes) => {
    const doc = new Docx.Doc(bytes)
    if (ed && ed.view) { ed.view.destroy(); ed.doc.close() }
    ed = { rec, doc, view: null, timer: 0, gen: 0, saved: 0 }; doc.use(); doc.paint()
    const page = $('page'); page.replaceChildren(); page.style.width = `min(100%, ${doc.page.w}pt)`; sizePage()
    ed.view = new EditorView(page, {
      state: EditorState.create({ doc: doc.original, plugins: [
        keymap({ 'Mod-b': toggle('b'), 'Mod-i': toggle('i'), 'Mod-u': toggle('u'), 'Mod-z': undo, 'Mod-y': redo, 'Mod-Shift-z': redo, 'Shift-Enter': (s, d) => { d && d(s.tr.replaceSelectionWith(N.br.create(), true).scrollIntoView()); return true }, 'Mod-Enter': (s, d) => { d && d(s.tr.replaceSelectionWith(N.page_break.create(), false).scrollIntoView()); return true },
          Enter: enterKey, Backspace: backKey, Tab: tabKey(1), 'Shift-Tab': tabKey(-1), 'Mod-k': () => { linkBox(); return true }, 'Mod-f': () => { findBar(true); return true }, 'Mod-s': () => { flush().then(() => toast('Draft saved, encrypted.')).catch(fail); return true }, 'Mod-Shift-7': toggleList('number'), 'Mod-Shift-8': toggleList('bullet') }),
        keymap(baseKeymap), history(), listPlugin(), findPlugin()] }),
      attributes: { 'aria-label': 'Document text', role: 'textbox', 'aria-multiline': 'true', spellcheck: 'false', autocorrect: 'off' },     // no browser spelling service: some send text away
      handleClick: (v, pos, e) => { const a = e.target.closest && e.target.closest('a'); if (a && (e.metaKey || e.ctrlKey)) { const u = Docx.safeHref(a.dataset.href); if (u && u[0] !== '#') window.open(u, '_blank', 'noopener,noreferrer'); return true } return false },
      handleDOMEvents: { click: (v, e) => { if (e.target.closest && e.target.closest('a')) e.preventDefault(); return false } },
      dispatchTransaction (tr) { this.updateState(this.state.apply(tr)); if (tr.docChanged) { ed.gen++; status(); clearTimeout(ed.timer); ed.timer = setTimeout(() => flush().catch(fail), 1200) } tools() }
    })
    $('title').value = rec.title; buildTools(); tools(); status()
  }
  const sizePage = () => { if (!ed) return; const p = ed.doc.page, w = $('desk').clientWidth; $('page').style.padding = w > 760 ? `${p.t}pt ${p.r}pt ${p.t}pt ${p.l}pt` : w > 520 ? '36px 40px' : '22px 18px' }
  const deskSize = new ResizeObserver(sizePage)
  const flush = () => {
    if (!ed) return Promise.resolve(); clearTimeout(ed.timer); const e = ed
    return serial(async () => {
      if (e !== ed || e.gen === e.saved) return
      const g = e.gen, bytes = e.doc.build(e.view.state.doc), [bid, box] = await Vault.sealBlob(bytes), old = e.rec.draft
      Object.assign(e.rec, { draft: bid, dirty: true, updated: new Date().toISOString() })
      try { await Vault.commit([[bid, box]], [old]) } catch (x) { e.rec.draft = old; throw new Error('The draft could not be stored: ' + (x.message || 'storage is full') + '. Save a copy now.') }
      e.saved = g; status()
    })
  }
  const status = () => {
    if (!ed) return; const r = ed.rec, v = r.versions.find(v => v.d === r.base)
    $('saved').textContent = ed.gen !== ed.saved ? 'Encrypting draft…' : r.dirty ? (v ? 'Edited since version ' + v.n + '. Draft encrypted.' : 'Draft encrypted. Not sealed yet.') : 'Matches sealed version ' + v.n + '.'
    clearTimeout(ed.count); ed.count = setTimeout(countWords, 250)
  }
  const countWords = () => {
    if (!ed) return
    const n = (ed.view.state.doc.textBetween(0, ed.view.state.doc.content.size, ' ', ' ').match(/[\p{L}\p{N}][\p{L}\p{N}'’\-.]*/gu) || []).length; $('words').textContent = n.toLocaleString() + (n === 1 ? ' word' : ' words')
  }
  const openDoc = async id => { const rec = Vault.state.docs.find(d => d.id === id), bytes = await Vault.readBlob(rec.draft); if (ed) await flush(); show('edit'); mount(rec, bytes); panel(false); findBar(false); $('desk').scrollTop = 0 }
  const closeEditor = async () => { if (!ed) return; await flush(); ed.view.destroy(); ed.doc.close(); ed = null; $('page').replaceChildren(); $('panel').replaceChildren(); $('title').value = ''; document.adoptedStyleSheets = [] }

  // --- toolbar ---
  let T = {}
  const pop = (anchor, content) => { document.querySelectorAll('[popover]').forEach(p => p.remove()); const p = h('div', { popover: 'auto' }, content); p.addEventListener('toggle', e => { if (e.newState === 'closed') p.remove() }); document.body.append(p); p.showPopover(); const r = anchor.getBoundingClientRect(); p.style.left = Math.max(8, Math.min(r.left, innerWidth - p.offsetWidth - 8)) + 'px'; p.style.top = Math.min(r.bottom + 6, innerHeight - p.offsetHeight - 8) + 'px'; return p }
  const COLORS = ['101510', '595959', 'C00000', 'C55A11', '7F6000', '2E7D32', '00717A', '1F4E9E', '6A329F', 'A6326B'], HLS = ['yellow', 'green', 'cyan', 'magenta', 'lightGray']
  const swatches = (list, css, pick, none) => { let p; const close = f => () => { f(); p.hidePopover() }; return a => { p = pop(a, h('div', { class: 'stack', css: { display: 'grid', gap: '8px' } }, h('div', { class: 'sw' }, list.map(c => h('button', { type: 'button', 'aria-label': c, css: { background: css(c) }, onclick: close(() => pick(c)) }))), h('button', { type: 'button', class: 'b', onclick: close(() => pick(null)) }, none))) } }
  const buildTools = () => {
    const t = (label, ic, fn) => { const b = ib(label, ic, () => fn(b)); b.addEventListener('mousedown', e => e.preventDefault()); return b }
    const fonts = new Set(['Calibri', 'Arial', 'Times New Roman', 'Georgia', 'Courier New']); fonts.add(ed.doc.look().font); ed.doc.original.descendants(n => { const m = n.isText && M.font.isInSet(n.marks); if (m) fonts.add(m.attrs.name) }); fonts.delete(undefined)
    T = {
      undo: t('Undo', 'undo-2', () => run(undo)), redo: t('Redo', 'redo-2', () => run(redo)),
      style: h('select', { id: 'style', 'aria-label': 'Paragraph style', onchange: e => { let v = e.target.value; if (v[0] === '+') v = ed.doc.addStyle(v.slice(1)); run(setPara(() => ({ style: v || null }))); styleOptions(); tools() } }),
      font: h('select', { id: 'font', 'aria-label': 'Font', onchange: e => run(setMark(M.font, e.target.value ? { name: e.target.value } : null)) }, h('option', { value: '' }, 'Font'), [...fonts].filter(Boolean).sort().map(f => h('option', { value: f }, f))),
      size: h('select', { id: 'size', 'aria-label': 'Text size', onchange: e => run(setMark(M.size, e.target.value ? { hp: +e.target.value } : null)) }),
      b: t('Bold', 'bold', () => run(toggle('b'))), i: t('Italic', 'italic', () => run(toggle('i'))), u: t('Underline', 'underline', () => run(toggle('u'))), s: t('Strikethrough', 'strikethrough', () => run(toggle('s'))),
      color: t('Text colour', 'baseline', swatches(COLORS, c => '#' + c, c => run(setMark(M.color, c && { hex: c })), 'Style’s own colour')), hl: t('Highlight', 'highlighter', swatches(HLS, c => Docx.HL[c], c => run(setMark(M.hl, c && { name: c })), 'No highlight')),
      left: t('Align left', 'text-align-start', () => run(setPara(() => ({ align: 'left' })))), center: t('Align centre', 'text-align-center', () => run(setPara(() => ({ align: 'center' })))), right: t('Align right', 'text-align-end', () => run(setPara(() => ({ align: 'right' })))), both: t('Justify', 'text-align-justify', () => run(setPara(() => ({ align: 'both' })))),
      bullet: t('Bulleted list', 'list', () => run(toggleList('bullet'))), number: t('Numbered list', 'list-ordered', () => run(toggleList('number'))), out: t('Decrease indent', 'list-indent-decrease', () => run(indent(-1))), in: t('Increase indent', 'list-indent-increase', () => run(indent(1))),
      link: t('Link', 'link', () => linkBox()), table: t('Table', 'table', tableMenu), image: t('Insert picture', 'image', () => insertImage()), brk: t('Page break', 'separator-horizontal', () => run((s, d) => { d(s.tr.replaceSelectionWith(N.page_break.create(), false).scrollIntoView()); return true })), find: t('Find and replace', 'search', () => findBar($('find').hidden))
    }
    const hr = () => h('hr')
    $('tools').replaceChildren(T.undo, T.redo, hr(), T.style, hr(), T.b, T.i, T.u, T.s, T.color, T.hl, hr(), T.bullet, T.number, T.out, T.in, hr(), T.font, T.size, hr(), T.left, T.center, T.right, T.both, hr(), T.link, T.table, T.image, T.brk, hr(), T.find); styleOptions()
  }
  const styleOptions = () => T.style.replaceChildren(...ed.doc.styleList().map(s => h('option', { value: s.id }, s.name)))
  const setSel = (sel, v, label) => { if (v && ![...sel.options].some(o => o.value === v)) sel.append(h('option', { value: v }, label || v)); sel.value = v }
  const SIZES = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 24, 28, 36, 48, 72]
  const tools = () => {
    if (!ed || !T.undo) return; const st = ed.view.state, p = st.selection.$from.parent, isP = p.type === N.paragraph
    T.undo.disabled = !undoDepth(st); T.redo.disabled = !redoDepth(st)
    for (const k of ['b', 'i', 'u', 's']) T[k].setAttribute('aria-pressed', String(isOn(st, k)))
    if (!isP) return
    const look = ed.doc.look(p.attrs.style), al = { start: 'left', end: 'right' }[p.attrs.align] || p.attrs.align || look.jc || 'left', k = kindOf(p), ms = marksHere(st)
    for (const a of ['left', 'center', 'right', 'both']) T[a].setAttribute('aria-pressed', String(a === al)); T.bullet.setAttribute('aria-pressed', String(k === 'bullet')); T.number.setAttribute('aria-pressed', String(k === 'number')); T.table.setAttribute('aria-pressed', String(!!tableAt(st)))
    const own = !p.attrs.style || (ed.doc.normal && p.attrs.style === ed.doc.normal.id) ? '' : p.attrs.style; setSel(T.style, own, (ed.doc.styles.get(own) || {}).name)
    const f = M.font.isInSet(ms), z = M.size.isInSet(ms); setSel(T.font, f ? f.attrs.name : look.font || '')
    const hp = z ? z.attrs.hp : look.sz; if (!T.size.options.length) T.size.append(...SIZES.map(s => h('option', { value: s * 2 }, s))); setSel(T.size, String(hp), String(hp / 2))
  }
  const tableMenu = a => {
    if (!tableAt(ed.view.state)) return ask(done => { const r = h('input', { type: 'number', id: 't-r', min: 1, max: 50, value: 3 }), c = h('input', { type: 'number', id: 't-c', min: 1, max: 12, value: 3 }); return h('form', { onsubmit: e => { e.preventDefault(); done([+r.value, +c.value]) } }, h('h2', {}, 'Insert a table'), h('div', { class: 'row' }, h('div', { class: 'grow' }, field('Rows', r)), h('div', { class: 'grow' }, field('Columns', c))), h('div', { class: 'row end' }, btn('Cancel', null, () => done(null)), h('button', { class: 'b go' }, 'Insert'))) }).then(v => {
      if (!v || !ed) return; const row = () => N.row.create(null, Array.from({ length: v[1] }, () => N.cell.create(null, N.paragraph.create())))
      run((st, d) => { const { $from } = st.selection, at = $from.depth ? $from.after(1) : st.selection.to, empty = $from.depth === 1 && !$from.parent.content.size && $from.parent.type === N.paragraph, tr = st.tr, p = empty ? $from.before(1) : at; tr.insert(p, N.table.create(null, Array.from({ length: v[0] }, row))); tr.setSelection(TextSelection.near(tr.doc.resolve(p + 3))); d(tr.scrollIntoView()); return true })
    })
    let p; const item = (l, ic, w) => h('button', { type: 'button', onclick: () => { p.hidePopover(); run(tableDo(w)) } }, icon(ic), l)
    p = pop(a, h('div', { class: 'menu' }, item('Row above', 'plus', 'above'), item('Row below', 'plus', 'below'), item('Column left', 'plus', 'left'), item('Column right', 'plus', 'right'), item('Delete row', 'eraser', 'delrow'), item('Delete column', 'eraser', 'delcol'), item('Delete table', 'trash-2', 'deltable')))
  }
  const linkBox = async () => {
    const st = ed.view.state, { from, to, empty, $from } = st.selection, cur = M.wrap.isInSet(marksHere(st)) || M.wrap.isInSet($from.nodeAfter ? $from.nodeAfter.marks : [])
    let a = from, b = to
    if (cur && cur.attrs.kind === 'link') { const base = $from.start(); let run0 = null; $from.parent.forEach((n, o) => { if (cur.isInSet(n.marks)) { if (run0 && run0[1] === base + o) run0[1] += n.nodeSize; else if (!run0 || run0[1] < from) run0 = [base + o, base + o + n.nodeSize] } }); if (run0) [a, b] = run0 } else if (cur) return toast('This text is inside a tracked change or form field.')
    const url = h('input', { id: 'l-url', inputmode: 'url', autocomplete: 'off', placeholder: 'https://', value: cur ? cur.attrs.href : '' }), text = h('input', { id: 'l-text', value: st.doc.textBetween(a, b, ' '), autocomplete: 'off' })
    const v = await formBox(cur ? 'Edit link' : 'Add a link', [field('Address', url), a === b && field('Text to show', text), cur && btn('Remove link', 'eraser', () => { url.value = ''; url.form.requestSubmit() })], cur ? 'Update' : 'Add', async () => { const u = url.value.trim(); if (!u) return { href: null }; const s = Docx.safeHref(/^[a-z][a-z0-9+.-]*:|^#/i.test(u) ? u : 'https://' + u); if (!s) throw new Error('Use a web address or a mailto: address.'); return { href: s, text: text.value || s } })
    if (!v || !ed) return
    run((s, d) => { const tr = s.tr; if (!v.href) tr.removeMark(a, b, M.wrap); else { const m = M.wrap.create({ kind: 'link', ref: null, href: v.href }); if (a === b) tr.insert(a, S.text(v.text, m.addToSet($from.marks()))); else { tr.removeMark(a, b, M.wrap); tr.addMark(a, b, m) } } d(tr.removeStoredMark(M.wrap)); return true })
  }
  // The picture is redrawn before it goes in, which drops camera details and location.
  const insertImage = async () => {
    try {
      const f = await pickFile('image/png,image/jpeg,image/webp'); if (!f || !ed) return
      const bmp = await createImageBitmap(f), k = Math.min(1, 2400 / Math.max(bmp.width, bmp.height)), c = h('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k); c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height)
      const type = f.type === 'image/png' ? 'image/png' : 'image/jpeg', blob = await new Promise(r => c.toBlob(r, type, .9)), part = ed.doc.addImage(new Uint8Array(await blob.arrayBuffer()), type)
      const max = (ed.doc.page.w - ed.doc.page.l - ed.doc.page.r) * 4 / 3, w = Math.min(max, bmp.width), alt = await formBox('Describe the picture', [field('Description for people who cannot see it', h('input', { id: 'i-alt', maxlength: 300 }))], 'Insert', async () => ({ t: $('i-alt').value.trim() }))
      if (alt && ed) run((s, d) => { d(s.tr.replaceSelectionWith(N.image.create({ part, w: Math.round(w), h: Math.round(w * bmp.height / bmp.width), alt: alt.t }), false).scrollIntoView()); return true })
    } catch (e) { fail(new Error('That picture could not be read.')) }
  }
  const findBar = on => {
    const bar = $('find'); bar.hidden = !on
    if (!on) { bar.replaceChildren(); if (ed) ed.view.dispatch(ed.view.state.tr.setMeta(findKey, { q: '' })); return }
    const q = h('input', { id: 'f-q', placeholder: 'Find', 'aria-label': 'Find' }), r = h('input', { id: 'f-r', placeholder: 'Replace with', 'aria-label': 'Replace with' }), n = h('span', { class: 'small muted', role: 'status' })
    const F = () => findKey.getState(ed.view.state), upd = m => { ed.view.dispatch(ed.view.state.tr.setMeta(findKey, m)); const f = F(); n.textContent = f.q ? (f.hits.length ? f.at + 1 + ' of ' + f.hits.length : 'None') : ''; const e = $('page').querySelector('.hit.on'); if (e) e.scrollIntoView({ block: 'center' }) }
    const put = (tr, a, b) => r.value ? tr.insertText(r.value, a, b) : tr.delete(a, b)
    q.oninput = () => upd({ q: q.value, at: 0 }); q.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); upd({ at: F().at + (e.shiftKey ? -1 : 1) }) } if (e.key === 'Escape') { findBar(false); ed.view.focus() } }
    bar.replaceChildren(q, r, h('div', { class: 'row', css: { gap: '4px' } }, ib('Previous', 'chevron-up', () => upd({ at: F().at - 1 })), ib('Next', 'chevron-down', () => upd({ at: F().at + 1 })), h('button', { type: 'button', class: 'b', onclick: () => { const f = F(), x = f.hits[f.at]; if (x) { ed.view.dispatch(put(ed.view.state.tr, ...x)); upd({ at: f.at }) } } }, 'Replace'), h('button', { type: 'button', class: 'b', onclick: () => { const f = F(), tr = ed.view.state.tr; [...f.hits].reverse().forEach(x => put(tr, ...x)); ed.view.dispatch(tr); upd({ at: 0 }); toast(f.hits.length + ' replaced.') } }, 'All'), n, ib('Close', 'x', () => findBar(false))))
    q.focus()
  }

  // --- sealing ---
  const sealVersion = async (recipients, note) => {
    await flush(); const e = ed, rec = e.rec
    return serial(async () => {
      const docx = await Vault.readBlob(rec.draft), me = myState(), n = Math.max(0, ...rec.versions.map(v => v.n)) + 1
      const { m, ct } = await Sealed.make({ author: me.i, doc: rec.id, n, prior: rec.base, meta: { name: rec.title, note }, docx, recipients: [{ aid: me.i, kem: me.kem }, ...recipients] })
      const kel = myKel(), seed = await Vault.withSecrets(k => Keri.unb64u(k.sign)); kel.push(Keri.sign(Keri.interact(me, [{ d: m.d }]), seed)); seed.fill(0)
      const stream = Keri.toStream(kel), file = Sealed.write(m, stream, ct); Sealed.read(file)        // checked as a recipient would before it counts
      const [bid, box] = await Vault.sealBlob(file), was = JSON.stringify(rec), wasKel = Vault.state.kel
      rec.versions.unshift({ d: m.d, p: m.p, n, i: me.i, dt: m.dt, to: m.to.map(t => t.i), note, blob: bid }); rec.base = m.d; rec.dirty = false; rec.updated = m.dt; Vault.state.kel = stream
      try { await Vault.commit([[bid, box]]) } catch (x) { Object.assign(rec, JSON.parse(was)); Vault.state.kel = wasKel; throw x }
      return rec.versions[0]
    })
  }
  const saveSealed = async (rec, v) => saveFile(`${safeName(rec.title)} v${v.n}.sealed.json`, await Vault.readBlob(v.blob))
  const sealBox = async () => {
    const people = Vault.state.contacts.filter(c => !c.revoked), rec = ed.rec, last = rec.versions[0], note = h('input', { id: 's-note', maxlength: 200, autocomplete: 'off', placeholder: 'What changed' })
    const boxes = people.map(c => h('input', { type: 'checkbox', checked: !!last && last.to.includes(c.aid) }))
    const v = await formBox('Seal this version', [h('p', { class: 'muted' }, 'Encrypts the document, signs its digest and adds it to your key log.'), field('Note, encrypted with the document', note),
      h('div', { class: 'f' }, h('span', {}, 'Who can open it'), h('label', { class: 'pick' }, h('input', { type: 'checkbox', checked: true, disabled: true }), 'You'), people.map((c, i) => h('label', { class: 'pick' }, boxes[i], c.label)), !people.length && h('p', { class: 'small dim' }, 'Enrol someone under People to share with them.'))], 'Seal', () => sealVersion(people.filter((_, i) => boxes[i].checked).map(c => ({ aid: c.aid, kem: Keri.verify(Keri.fromStream(c.kel)).kem })), note.value.trim()))
    if (!v || !ed) return
    status(); side = 'versions'; panel(!$('panel').hidden || v.to.length > 1); toast('Version ' + v.n + ' sealed' + (v.to.length > 1 ? '. Save the sealed file and send it.' : '.'))
  }

  // --- side panel ---
  const panel = on => {
    const p = $('panel'); p.hidden = !on; $('stage').classList.toggle('with', on); $('side').setAttribute('aria-pressed', String(on)); if (!on || !ed) { p.replaceChildren(); return }
    const go = k => () => { side = k; panel(true) }, tabs = h('div', { class: 'tabs scroll', role: 'tablist' }, [['versions', 'Versions'], ['share', 'Share'], ['checks', 'Checks']].map(([k, l]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(side === k), onclick: go(k) }, l)), h('span', { class: 'grow' }), ib('Close panel', 'x', () => panel(false)))
    p.replaceChildren(tabs, ...{ versions: versionsPane, share: sharePane, checks: checksPane }[side]().filter(Boolean)); p.scrollTop = 0
  }
  const versionsPane = () => {
    const r = ed.rec; if (!r.versions.length) return [h('p', { class: 'muted' }, 'No sealed versions yet. The draft is encrypted in this browser as you type. Sealing makes a signed version that others can verify.')]
    return r.versions.map(v => {
      const out = h('p', { class: 'small muted', role: 'status' }), prior = r.versions.find(x => x.d === v.p)
      return h('div', { class: 'ver' }, h('h3', {}, 'Version ' + v.n + (v.d === r.base ? (r.dirty ? ', your draft builds on this' : ', current') : '')), v.note && h('p', {}, v.note), h('p', { class: 'small muted' }, nameOf(v.i) + ' · ' + when(v.dt)), h('p', { class: 'small dim' }, v.p ? 'Follows ' + (prior ? 'version ' + prior.n + ' by ' + nameOf(prior.i) : 'a version you do not have') : 'First version'), out,
        h('div', { class: 'row' }, btn('Verify', 'shield-check', async () => { try { const x = Sealed.read(await Vault.readBlob(v.blob)); if (x.m.d !== v.d) throw new Error('This is not the version it claims to be.'); out.textContent = `Valid. Signature, digest and log agree. Anchored at event ${x.at} of ${cut(x.m.i)}.` } catch (e) { out.textContent = 'Not valid. ' + e.message } }), btn('Save file', 'download', () => saveSealed(r, v).catch(fail)), btn('Open', 'history', () => restoreVersion(v))))
    })
  }
  const restoreVersion = async v => {
    if (ed.rec.dirty && !await confirmBox('Replace your draft?', 'Your unsealed changes will be replaced by version ' + v.n + '. Seal them first if you want to keep them.', 'Replace')) return
    try {
      await flush(); const r = ed.rec, x = Sealed.read(await Vault.readBlob(v.blob)), { docx } = await Vault.withSecrets(k => Sealed.open(x, myState().i, k.kem)), c = cleanCopy(docx), [bid, box] = await Vault.sealBlob(c.bytes), old = r.draft
      Object.assign(r, { draft: bid, base: v.d, dirty: c.report.removed.length > 0, report: c.report, updated: new Date().toISOString() }); await serial(() => Vault.commit([[bid, box]], [old])); mount(r, c.bytes); panel(false); toast('Version ' + v.n + ' is open.')
    } catch (e) { fail(e) }
  }
  const sharePane = () => {
    const strip = h('input', { type: 'checkbox', checked: true, id: 'x-strip' }), r = ed.rec, v = r.versions.find(v => v.d === r.base)
    return [h('h3', {}, 'Sealed file'), h('p', { class: 'muted' }, 'Only the people you choose can open it, and they can check it is yours and unaltered. Send it any way you like.'), h('div', { class: 'row' }, btn('Seal for people', 'file-lock-2', () => sealBox().catch(fail), 'go'), v && !r.dirty && btn('Save version ' + v.n, 'download', () => saveSealed(r, v).catch(fail))),
      h('h3', { css: { marginTop: '14px' } }, 'Plain Word file'), h('p', { class: 'muted' }, 'Readable by anyone who gets it. Encryption and signatures do not follow it.'), h('label', { class: 'pick' }, strip, 'Remove author names, edit times and revision IDs'),
      h('div', { class: 'row' }, btn('Export .docx', 'file-text', async () => { try { const b = ed.doc.build(ed.view.state.doc, { stripPersonal: strip.checked }); await saveFile(safeName(r.title) + '.docx', b, DOCX) } catch (e) { fail(e) } }, 'warn'))]
  }
  const checksPane = () => {
    const d = ed.doc, k = d.kept, { removed: rm, noted: no } = ed.rec.report || d.report, li = a => h('ul', { class: 'plain' }, a.map(x => h('li', {}, x.what + (x.n > 1 ? ' (' + x.n + ')' : ''))))
    const kept = [k.headers && 'Headers and footers', k.notes && 'Footnotes', k.comments && 'Comments', 'Drawings, fields and equations, shown as locked items'].filter(Boolean)
    return [h('h3', {}, 'Removed when it was opened'), rm.length ? li(rm) : h('p', { class: 'muted' }, 'Nothing. No macros, remote templates or outside content were found.'), no.length && h('h3', {}, 'Worth knowing'), no.length && li(no), h('h3', {}, 'Kept, but not editable here'), h('ul', { class: 'plain muted' }, kept.map(t => h('li', {}, t))), h('p', { class: 'small dim' }, 'Paragraphs you do not touch go back into the file exactly as they were. Pages are shown as one continuous sheet.')]
  }

  // ======================= sample =======================
  const sampleDoc = () => {
    const d = new Docx.Doc(Docx.blank()), t = (s, ...m) => S.text(s, m), p = (a, ...c) => N.paragraph.create(a, c.length ? c : null), b = M.b.create(), cell = (s, ...m) => N.cell.create(null, p(null, t(s, ...m)))
    const row = (...c) => N.row.create(null, c), num = l => ({ num: { id: 'number', lvl: l } }), bul = { num: { id: 'bullet', lvl: 0 } }
    const doc = N.doc.create(null, [
      p({ style: 'Title' }, t('Site access policy')), p(null, t('This sample is here to edit. It covers who may enter the equipment room, and what happens when a pass goes missing.')),
      p({ style: 'Heading1' }, t('Who may enter')), p(null, t('Access is granted to '), t('named people', b), t(', for a named reason. A shared pass is not permitted.')),
      p(bul, t('Operations staff, at any hour')), p(bul, t('Contractors, when signed in and escorted')), p(bul, t('Visitors, by arrangement only')),
      p({ style: 'Heading1' }, t('When a pass is lost')), p(num(0), t('Tell the duty manager straight away.')), p(num(0), t('The manager revokes the pass before issuing another.')), p(num(0), t('Record the time of both steps in the log.')),
      p({ style: 'Heading2' }, t('Response times')),
      N.table.create(null, [row(cell('Step', b), cell('Owner', b), cell('Within', b)), row(cell('Revoke the pass'), cell('Duty manager'), cell('15 minutes')), row(cell('Review the entry log'), cell('Security lead'), cell('1 day'))]), p(null)])
    const out = d.build(doc); d.close(); return out
  }

  // ======================= start =======================
  $('lock').append(icon('lock')); $('lock').onclick = () => lock().catch(fail)
  $('back').append(icon('arrow-left')); $('back').onclick = () => closeEditor().then(() => { show('home'); home() }).catch(fail)
  $('side').append(icon('panel-right')); $('side').onclick = () => panel($('panel').hidden)
  $('seal').append(icon('stamp'), h('span', {}, 'Seal')); $('seal').onclick = () => sealBox().catch(fail)
  $('title').onchange = e => { const r = ed.rec, v = e.target.value.trim(); if (!v) { e.target.value = r.title; return } r.title = v; r.dirty = true; serial(() => Vault.save()).then(status).catch(fail) }
  wallSize.observe($('gate')); wallSize.observe($('door')); deskSize.observe($('desk')); document.fonts && document.fonts.ready.then(drawWall)
  addEventListener('dragover', e => e.preventDefault()); addEventListener('drop', e => { if (!e.target.closest || !e.target.closest('.ProseMirror')) e.preventDefault() })

  const start = async () => {
    if (!window.isSecureContext || !crypto.subtle) { $('gatemsg').textContent = 'This page needs a secure address (https) or a local file to use the browser’s encryption. Open it that way.'; return }
    await Vault.init(); (await Vault.exists()) ? gateUnlock() : gateCreate()
  }
  // One tab at a time: two tabs writing the same key log would fork it.
  if (navigator.locks) navigator.locks.request('postern-docs', { ifAvailable: true }, l => { if (!l) { gateForm('Postern Docs is already open in another tab. Close that one, then try again.', [], 'Try again', async () => location.reload()); return } start().catch(fail); return new Promise(() => {}) }).catch(() => start().catch(fail))
  else start().catch(fail)
}
