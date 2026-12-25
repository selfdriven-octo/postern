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
  const newId = () => Keri.b64u(Vault.rand(12))

  let toastT
  const toast = msg => { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true }, 4200) }
  const fail = e => { console.error(e); toast(e && e.message ? e.message : 'Something went wrong.') }
  // One writer at a time: autosave, sync, sending and rotation all change the same records.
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
  const safeName = s => (s.normalize('NFC').replace(/[^\p{L}\p{N} ._-]/gu, ' ').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '').slice(0, 90)) || 'File'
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

  const show = id => { for (const k of ['gate', 'home']) $(k).hidden = k !== id }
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
    gateForm('Email that only the people you enrol can read. This makes a signing identity and an encrypted vault in this browser. There is no reset, so keep the passphrase.',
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
    gateForm('Restore a backup. Use one copy of an identity at a time: if two copies rotate their keys separately, the people you write to will see a forgery.',
      [field('Backup file', f), pass('g-pass', 'Its passphrase', 'current-password')], 'Restore', async tick => { await Vault.restore(await readFile(f.files[0]), $('g-pass').value, tick); enter() },
      h('button', { type: 'button', class: 'link', onclick: gateCreate }, 'Make a new vault instead'))
  }
  const gateUnlock = msg => {
    gateForm(msg || 'Locked. Everything stored here is encrypted.', [pass('g-pass', 'Passphrase', 'current-password')], 'Unlock', async tick => { await Vault.unlock($('g-pass').value, tick); enter() })
    $('g-pass').focus({ preventScroll: true })
  }

