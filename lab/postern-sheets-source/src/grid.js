/* ---------------------------------------------------------------------------
   Grid. Draws the visible cells on a canvas and handles pointing and typing.
   Cell text is only ever painted or put in a text box; it never becomes markup.
--------------------------------------------------------------------------- */
const Grid = (() => {
  const { ROWS, COLS, a1, area, colName, XErr } = Calc, { hits, inside } = Xlsx
  const $ = id => document.getElementById(id), HW0 = 46, HH = 26, PAPER = '#fcfffc', PEN = '#101510', LINE = '#d3e2d4', SEL = '#1f8a35'
  const ALT = { calibri: 'Carlito', cambria: 'Caladea', arial: 'Liberation Sans,Helvetica', 'times new roman': 'Liberation Serif,Times', 'courier new': 'Liberation Mono,Courier', aptos: 'Carlito,Calibri', 'aptos narrow': 'Carlito,Calibri' }
  const stack = n => { const f = /^[\p{L}\p{N} ._-]{1,60}$/u.test(n) ? n : 'Calibri', a = ALT[f.toLowerCase()]; return `"${f}"` + (a ? ',' + a.split(',').map(x => `"${x}"`).join() : '') + (/courier|consolas|mono|menlo/i.test(f) ? ',monospace' : /times|cambria|georgia|garamond|serif|book|palatino/i.test(f) && !/sans/i.test(f) ? ',serif' : ',sans-serif') }
  let B = null, sh = null, on = {}, sel = null, z = 1, W = 0, H = 0, geoms = new Map(), views = new Map(), touch = false, clip = null, ed = null, drag = null, raf = 0, rules = null, ctx

  // --- positions. Lines of the default size cost nothing; others are kept as segments. ---
  class Axis {
    constructor (def, segs) { this.def = def; this.s = segs; let d = 0; this.d = segs.map(([a, b, v]) => { const was = d; d += (b - a + 1) * (v - def); return was }) }
    seg (i) { let lo = 0, hi = this.s.length - 1, k = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (this.s[m][0] <= i) { k = m; lo = m + 1 } else hi = m - 1 } return k }
    pos (i) { const k = this.seg(i - 1); if (k < 0) return (i - 1) * this.def; const [a, b, v] = this.s[k]; return (i - 1) * this.def + this.d[k] + (Math.min(i - 1, b) - a + 1) * (v - this.def) }
    size (i) { const k = this.seg(i); return k >= 0 && i <= this.s[k][1] ? this.s[k][2] : this.def }
    at (px, max) { let lo = 1, hi = max; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (this.pos(m) <= px) lo = m; else hi = m - 1 } while (lo < max && !this.size(lo)) lo++; return lo }
  }
  const colPx = w => Math.max(0, Math.trunc((256 * w + 18) / 256 * 7))
  const geo = () => {
    let g = geoms.get(sh); if (g && g.gen === B.gen && g.v === sh.vh) return g
    const rows = [...sh.rows].filter(([, w]) => w.hidden || w.ht != null).map(([r, w]) => [r, r, w.hidden ? 0 : Math.round(w.ht * 4 / 3)]).sort((p, q) => p[0] - q[0])
    const cols = sh.cols.filter(k => k.a.hidden === '1' || k.a.hidden === 'true' || k.a.width).map(k => [k.min, k.max, k.a.hidden === '1' || k.a.hidden === 'true' ? 0 : colPx(+k.a.width)])
    g = { gen: B.gen, v: sh.vh, R: new Axis(Math.round(sh.defH * 4 / 3), rows), C: new Axis(colPx(sh.defW), cols), er: Math.min(ROWS, Math.max(sh.maxR + 60, g ? g.er : 120)), ec: Math.min(COLS, Math.max(sh.maxC + 8, g ? g.ec : 26)) }; geoms.set(sh, g); return g
  }
  const lay = () => {
    const g = geo(), s = $('scroll'); let fr = sh.frozen.r, fc = sh.frozen.c; const hw = Math.max(HW0, 14 + String(g.er).length * 8.5); let fw = g.C.pos(fc + 1) * z, fh = g.R.pos(fr + 1) * z; if (fw > (W - hw) * .65) { fc = 0; fw = 0 } if (fh > (H - HH) * .65) { fr = 0; fh = 0 }
    const sx = s.scrollLeft, sy = s.scrollTop
    return { g, hw, fr, fc, fw, fh, sx, sy, X: c => Math.round(hw + g.C.pos(c) * z - (c > fc ? sx : 0)), Y: r => Math.round(HH + g.R.pos(r) * z - (r > fr ? sy : 0)), c0: g.C.at((sx + fw) / z, g.ec), c1: g.C.at((sx + W - hw) / z, g.ec), r0: g.R.at((sy + fh) / z, g.er), r1: g.R.at((sy + H - HH) / z, g.er) }
  }
  const resize = () => {
    const s = $('scroll'), c = $('grid'); W = s.clientWidth; H = s.clientHeight; if (!W || !H || !B) return; const d = devicePixelRatio || 1
    if (c.width !== Math.round(W * d) || c.height !== Math.round(H * d)) { c.width = Math.round(W * d); c.height = Math.round(H * d); c.style.width = W + 'px'; c.style.height = H + 'px' } plane(); draw()
  }
  const plane = () => { if (!sh.rows) { $('plane').style.width = $('plane').style.height = '100%'; return } const g = geo(), hw = lay().hw; $('plane').style.width = Math.max(W, Math.ceil(hw + g.C.pos(g.ec + 1) * z)) + 'px'; $('plane').style.height = Math.max(H, Math.ceil(HH + g.R.pos(g.er + 1) * z)) + 'px' }
  const grow = () => { if (!sh || !sh.rows) return; const g = geo(), s = $('scroll'); let ch = false; if (g.er < ROWS && s.scrollTop + H > s.scrollHeight - 300) { g.er = Math.min(ROWS, g.er + 200); ch = true } if (g.ec < COLS && s.scrollLeft + W > s.scrollWidth - 200 && s.scrollLeft) { g.ec = Math.min(COLS, g.ec + 12); ch = true } if (ch) plane() }
  const draw = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; if (B) paint() }) }

  // --- conditional formats and table stripes ---
  const cfFor = () => {
    if (rules && rules.gen === B.gen && rules.sh === sh) return rules
    const list = sh.cf.flatMap(c => c.rules.map(r => ({ ...r, areas: c.areas }))).sort((a, b) => a.pr - b.pr); rules = { gen: B.gen, sh, list, memo: new Map() }; return rules
  }
  const stat = (q, k, f) => q[k] || (q[k] = f(q.areas.flatMap(a => B.engine.flat(new Calc.Rng(sh, a.r1, a.c1, a.r2, a.c2)).v)))
  const mixHex = (a, b, t) => '#' + [1, 3, 5].map(i => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t).toString(16).padStart(2, '0')).join('')
  const cond = (r, c, v) => {
    const R = cfFor(); if (!R.list.length) return null; const key = r * 16384 + c; if (R.memo.has(key)) return R.memo.get(key); let out = null
    for (const q of R.list) {
      if (!q.areas.some(a => r >= a.r1 && r <= a.r2 && c >= a.c1 && c <= a.c2)) continue; const o = q.areas[0], calc = f => { const y = B.engine.probe(Calc.shift(f, r - o.r1, c - o.c1), sh, r, c); return B.engine.one(y, { r, c }) }; let hit = false
      try {
        if (q.type === 'cellIs') { if (v instanceof XErr) continue; const a = calc(q.f[0]), k = Calc.cmpv(v, a); if (v == null && q.op !== 'equal' && q.op !== 'lessThan') continue; hit = { equal: k === 0, notEqual: k !== 0, greaterThan: k > 0, lessThan: k < 0, greaterThanOrEqual: k >= 0, lessThanOrEqual: k <= 0 }[q.op]; if (/etween/.test(q.op)) { const b = calc(q.f[1]), y = k >= 0 && Calc.cmpv(v, b) <= 0; hit = q.op === 'between' ? y : !y } }
        else if (q.type === 'duplicateValues' || q.type === 'uniqueValues') { const m = stat(q, 'cnt', l => { const m = new Map(); for (const y of l) if (y != null && y !== '') { const k = typeof y === 'string' ? y.toLowerCase() : y; m.set(k, (m.get(k) || 0) + 1) } return m }), n = m.get(typeof v === 'string' ? v.toLowerCase() : v) || 0; hit = q.type === 'duplicateValues' ? n > 1 : n === 1 }
        else if (q.type === 'top10') { if (typeof v !== 'number') continue; const l = stat(q, 'srt', l => l.filter(y => typeof y === 'number').sort((a, b) => b - a)), e = q.el, k = +e.getAttribute('rank') || 10, n = Math.max(1, Math.min(l.length, e.getAttribute('percent') === '1' ? Math.floor(l.length * k / 100) : k)); hit = e.getAttribute('bottom') === '1' ? v <= l[l.length - n] : v >= l[n - 1] }
        else if (q.type === 'aboveAverage') { if (typeof v !== 'number') continue; const m = stat(q, 'avg', l => { const n = l.filter(y => typeof y === 'number'); return { m: n.reduce((a, b) => a + b, 0) / (n.length || 1) } }).m; hit = q.el.getAttribute('aboveAverage') === '0' ? v < m : v > m; if (q.el.getAttribute('equalAverage') === '1' && v === m) hit = true }
        else if (q.type === 'colorScale' || q.type === 'dataBar') {
          if (typeof v !== 'number') continue; const s = stat(q, 'nums', l => l.filter(y => typeof y === 'number').sort((a, b) => a - b)), box = [...q.el.children].find(e => e.localName === q.type), pts = [...box.children].filter(e => e.localName === 'cfvo').map(e => { const t = e.getAttribute('type'), n = +e.getAttribute('val'); return t === 'min' ? s[0] : t === 'max' ? s[s.length - 1] : t === 'percent' ? s[0] + (s[s.length - 1] - s[0]) * n / 100 : t === 'percentile' ? s[Math.round((s.length - 1) * n / 100)] : t === 'formula' ? calc(e.getAttribute('val')) : n }), cols = [...box.children].filter(e => e.localName === 'color').map(e => B.styles.color(e) || '#ffffff')
          out = out || {}; if (q.type === 'dataBar') { if (!out.bar) out.bar = { t: Math.max(0, Math.min(1, (v - pts[0]) / ((pts[1] - pts[0]) || 1))) * .9 + .1 * (v > pts[0]), c: cols[0] || '#638EC6' } } else if (!out.fill) { let i = 0; while (i < pts.length - 2 && v > pts[i + 1]) i++; out.fill = mixHex(cols[i], cols[i + 1], Math.max(0, Math.min(1, (v - pts[i]) / ((pts[i + 1] - pts[i]) || 1)))) } continue
        } else if (q.f.length) { const y = calc(q.f[0]); hit = y === true || (typeof y === 'number' && y !== 0) }
      } catch { hit = false }
      if (hit) { if (q.dxf != null) { const d = B.styles.dxf(q.dxf); out = { ...d, ...out } } if (q.stop) break }
    }
    R.memo.set(key, out); return out
  }
  const tableLook = (r, c) => {
    const t = B.tables.find(t => t.sh === sh && r >= t.r1 && r <= t.r2 && c >= t.c1 && c <= t.c2); if (!t) return null; const m = /TableStyle(Light|Medium|Dark)(\d+)/.exec(t.style); if (!m) return null
    const k = (+m[2] - 1) % 7, base = '#' + (k ? B.styles.theme[3 + k] : '595959'), light = m[1] === 'Light'; if (t.head && r === t.r1) return light ? { b: true } : { fill: base, color: '#ffffff', b: true }; if (t.tot && r === t.r2) return { b: true }; return t.stripes && (r - t.r1 - t.head) % 2 === 0 ? { fill: mixHex(base, '#ffffff', .8) } : null
  }

  // --- painting ---
  const fontOf = (l, k = z) => (l.i ? 'italic ' : '') + (l.b ? '700 ' : '400 ') + (l.sz * 4 / 3 * k).toFixed(2) + 'px ' + stack(l.name)
  const wrapLines = (t, w) => { const out = []; for (const para of t.split('\n')) { let cur = ''; for (const word of para.match(/\s*\S+\s*?/g) || ['']) { if (cur && ctx.measureText(cur + word).width > w) { out.push(cur); cur = word.trimStart() } else cur += word; while (ctx.measureText(cur).width > w && cur.length > 1) { let n = cur.length - 1; while (n > 1 && ctx.measureText(cur.slice(0, n)).width > w) n--; out.push(cur.slice(0, n)); cur = cur.slice(n) } } out.push(cur) } return out }
  const shorter = (v, w) => { for (let p = 10; p > 0; p--) { const t = Calc.general(+v.toPrecision(p)); if (ctx.measureText(t).width <= w) return t } return null }
  const paint = () => {
    const c = $('grid'), d = devicePixelRatio || 1; ctx = c.getContext('2d', { alpha: false }); ctx.setTransform(d, 0, 0, d, 0, 0); ctx.fillStyle = PAPER; ctx.fillRect(0, 0, W, H)
    if (!sh.rows) { ctx.fillStyle = '#4c6550'; ctx.font = '15px "JetBrains Mono",monospace'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('This sheet is a chart. It is kept as it is.', W / 2, H / 2, W - 30); return }
    const L = lay(), { g, hw, fr, fc, fw, fh, X, Y } = L
    const panes = [[L.r0, L.r1, L.c0, L.c1, hw + fw, HH + fh, W, H]]; if (fr) panes.push([1, fr, L.c0, L.c1, hw + fw, HH, W, HH + fh]); if (fc) panes.push([L.r0, L.r1, 1, fc, hw, HH + fh, hw + fw, H]); if (fr && fc) panes.push([1, fr, 1, fc, hw, HH, hw + fw, HH + fh])
    for (const p of panes) { ctx.save(); ctx.beginPath(); ctx.rect(p[4], p[5], p[6] - p[4], p[7] - p[5]); ctx.clip(); cells(p, L); art(L, p); overlay(L); ctx.restore() }
    ctx.strokeStyle = '#4f9a5c'; ctx.lineWidth = 1; ctx.beginPath(); if (fr) { ctx.moveTo(hw, HH + fh - .5); ctx.lineTo(W, HH + fh - .5) } if (fc) { ctx.moveTo(hw + fw - .5, HH); ctx.lineTo(hw + fw - .5, H) } ctx.stroke()
    heads(L); place(L)
  }
  const cells = ([r0, r1, c0, c1, , , right, bottom], { g, X, Y }) => {
    const cs = [], rs = []; for (let c = c0; c <= c1; c++) if (g.C.size(c)) cs.push([c, X(c), X(c + 1) - X(c)]); for (let r = r0; r <= r1; r++) if (g.R.size(r)) rs.push([r, Y(r), Y(r + 1) - Y(r)])
    if (!cs.length || !rs.length) return
    // X() and Y() jump at the frozen edge, so take each line's own width.
    for (const q of cs) q[2] = Math.max(1, Math.round((g.C.pos(q[0] + 1) - g.C.pos(q[0])) * z)); for (const q of rs) q[2] = Math.max(1, Math.round((g.R.pos(q[0] + 1) - g.R.pos(q[0])) * z))
    if (sh.lines) { ctx.strokeStyle = LINE; ctx.lineWidth = 1; ctx.beginPath(); for (const [, x, w] of cs) { ctx.moveTo(x + w - .5, 0); ctx.lineTo(x + w - .5, bottom) } for (const [, y, h] of rs) { ctx.moveTo(0, y + h - .5); ctx.lineTo(right, y + h - .5) } ctx.stroke() }
    const mg = sh.merges.filter(m => hits(m, { r1: r0, r2: r1, c1: c0, c2: c1 })), under = new Set(); for (const m of mg) for (let r = Math.max(m.r1, r0); r <= Math.min(m.r2, r1); r++) for (let c = Math.max(m.c1, c0 - 20); c <= Math.min(m.c2, c1); c++) under.add(r * 16384 + c)
    const colS = new Map(); const base = (row, c) => { if (row && row.s != null) return row.s; if (!colS.has(c)) { const k = B.colAt(sh, c); colS.set(c, k && k.style ? +k.style : 0) } return colS.get(c) }
    const text = [], lines = []
    const prep = (r, c, x, y, w, h, row, merged) => {
      const cell = row && row.cells.get(c), s = cell ? cell.s : base(row, c); let l = B.styles.look(s); const v = cell && cell.v !== undefined ? cell.v : null, cf = sh.cf.length ? cond(r, c, v) : null, tl = B.tables.length ? tableLook(r, c) : null
      const fill = (cf && cf.fill) || l.fill || (tl && tl.fill); if (fill) { ctx.fillStyle = fill; ctx.fillRect(x - 1, y - 1, w + 1, h + 1) } else if (merged) { ctx.fillStyle = PAPER; ctx.fillRect(x, y, w - 1, h - 1) }
      if (cf && cf.bar) { ctx.fillStyle = cf.bar.c + '99'; ctx.fillRect(x + 2, y + 2, Math.max(1, (w - 5) * cf.bar.t), h - 5) }
      const bd = cf && cf.border ? { ...l.border, ...cf.border } : l.border; if (bd.l || bd.r || bd.t || bd.b) lines.push([bd, x, y, w, h])
      if (v != null && v !== '') text.push([r, c, x, y, w, h, v, tl || cf ? { ...l, ...(tl && !l.b ? { b: tl.b } : null), ...(tl && tl.color && !l.color ? { color: tl.color } : null), ...(cf ? Object.fromEntries(['b', 'i', 'u', 'strike', 'color'].filter(k => cf[k]).map(k => [k, cf[k]])) : null) } : l, merged, row])
      if (cell && cell.stale) { ctx.fillStyle = SEL; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + 7, y); ctx.lineTo(x, y + 7); ctx.fill() } if (sh.notes.size && sh.notes.has(a1(r, c))) { ctx.fillStyle = SEL; ctx.beginPath(); ctx.moveTo(x + w - 1, y); ctx.lineTo(x + w - 8, y); ctx.lineTo(x + w - 1, y + 7); ctx.fill() }
    }
    for (const [r, y, h] of rs) { const row = sh.rows.get(r); for (const [c, x, w] of cs) if (!under.has(r * 16384 + c)) prep(r, c, x, y, w, h, row, false) }
    for (const m of mg) { const x = X(m.c1), y = Y(m.r1), w = Math.round((g.C.pos(m.c2 + 1) - g.C.pos(m.c1)) * z), h = Math.round((g.R.pos(m.r2 + 1) - g.R.pos(m.r1)) * z); prep(m.r1, m.c1, x, y, w, h, sh.rows.get(m.r1), true) }
    // Text that starts to the left of the view can run into it.
    for (const [r, y, h] of rs) { const row = sh.rows.get(r); if (!row || under.has(r * 16384 + c0)) continue; const here = row.cells.get(c0); if (here && here.v != null) continue; for (let c = c0 - 1; c >= Math.max(1, c0 - 24); c--) { const k = row.cells.get(c); if (!k || k.v == null) continue; if (typeof k.v === 'string' && !under.has(r * 16384 + c)) { const l = B.styles.look(k.s); if (!l.wrap && (!l.h || l.h === 'left')) text.push([r, c, X(c0) - Math.round((g.C.pos(c0) - g.C.pos(c)) * z), y, Math.round(g.C.size(c) * z), h, k.v, l, false, row]) } break } }
    ctx.textBaseline = 'alphabetic'
    for (const [r, c, x, y, w, h, v, l, merged, row] of text) {
      const f = B.format(v, B.styleAt(sh, r, c)); let t = f.t; if (t === '') continue
      const px = l.sz * 4 / 3 * z, pad = 3 * z, isT = typeof v === 'string', al = l.h === 'centerContinuous' ? 'center' : l.h || (typeof v === 'number' ? 'right' : isT ? 'left' : 'center'); ctx.font = fontOf(l); ctx.fillStyle = f.ink || l.color || PEN
      if (l.rot) { const deg = l.rot === 255 ? 90 : l.rot > 90 ? l.rot - 90 : -l.rot; ctx.save(); ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip(); ctx.translate(x + w / 2, y + h / 2); ctx.rotate(deg * Math.PI / 180); ctx.textAlign = 'center'; ctx.fillText(t.replace(/\n/g, ' '), 0, px * .34); ctx.restore(); continue }
      const ind = l.indent * 9 * z, room = w - 2 * pad - ind, wrap = isT && (l.wrap || al === 'justify'), list = wrap ? wrapLines(t, Math.max(4, room)) : [t.replace(/\n/g, isT ? ' ' : '')]; let tw = wrap ? room : ctx.measureText(list[0]).width
      let squeeze; if (!isT && tw > room && tw <= room * 1.12 + 1) { squeeze = room; tw = room } else if (!isT && tw > room + 1) { const q = typeof v === 'number' && l.code === 'General' ? shorter(v, room) : null; list[0] = q || (typeof v === 'number' ? '#'.repeat(Math.max(1, Math.floor(room / Math.max(1, ctx.measureText('#').width)))) : list[0]); tw = ctx.measureText(list[0]).width }
      let cl = x, cr = x + w
      if (isT && !wrap && !merged && tw > room) { const free = k => { if (k < 1 || k > COLS || under.has(r * 16384 + k)) return false; const q = row.cells.get(k); return !q || q.v == null || q.v === '' }; if (al !== 'right') for (let k = c + 1, need = tw - room; need > 0 && free(k); k++) { const q = g.C.size(k) * z; cr += q; need -= q } if (al === 'right' || al === 'center') for (let k = c - 1, need = tw - room; need > 0 && free(k); k--) { const q = g.C.size(k) * z; cl -= q; need -= q } }
      const lh = px * 1.22, tall = lh * list.length, top = l.v === 'top' ? y + 1 : l.v === 'center' ? y + (h - tall) / 2 : y + h - tall - 1.5 * z, tx = al === 'right' ? x + w - pad - ind : al === 'center' ? x + w / 2 : x + pad + ind; ctx.textAlign = al === 'right' ? 'right' : al === 'center' ? 'center' : 'left'
      const cut = tw > room || tall > h || cl !== x || cr !== x + w; if (cut) { ctx.save(); ctx.beginPath(); ctx.rect(cl, y, cr - cl - 1, h); ctx.clip() }
      list.forEach((s, i) => { const by = Math.max(top, wrap && l.v !== 'bottom' ? top : top) + i * lh + px * .96; squeeze ? ctx.fillText(s, tx, by, squeeze) : ctx.fillText(s, tx, by); if (l.u || l.strike) { const q = ctx.measureText(s).width, a = al === 'right' ? tx - q : al === 'center' ? tx - q / 2 : tx; ctx.fillRect(a, by + (l.u ? px * .12 : -px * .3), q, Math.max(1, px / 14)); if (l.u && l.strike) ctx.fillRect(a, by - px * .3, q, Math.max(1, px / 14)) } }); if (cut) ctx.restore()
    }
    const thick = { medium: 2, thick: 3, mediumDashed: 2, mediumDashDot: 2, mediumDashDotDot: 2, slantDashDot: 2 }, dash = y => /dott|hair/i.test(y) ? [1, 2] : /dash/i.test(y) ? [4, 2] : []
    for (const [b, x, y, w, h] of lines) for (const [k, x1, y1, x2, y2] of [['l', x - .5, y - 1, x - .5, y + h], ['r', x + w - .5, y - 1, x + w - .5, y + h], ['t', x - 1, y - .5, x + w, y - .5], ['b', x - 1, y + h - .5, x + w, y + h - .5]]) { const s = b[k]; if (!s) continue; const n = (thick[s.y] || 1); ctx.strokeStyle = s.c; ctx.setLineDash(dash(s.y)); if (s.y === 'double') { ctx.lineWidth = 1; const o = k === 'l' || k === 'r' ? [1, 0] : [0, 1]; for (const q of [-1, 1]) { ctx.beginPath(); ctx.moveTo(x1 + o[0] * q, y1 + o[1] * q); ctx.lineTo(x2 + o[0] * q, y2 + o[1] * q); ctx.stroke() } } else { ctx.lineWidth = n; ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke() } }
    ctx.setLineDash([])
  }
  const art = (L, p) => {
    for (const a of sh.art) {
      const x0 = L.g.C.pos(a.from.c + 1) + a.from.cx, y0 = L.g.R.pos(a.from.r + 1) + a.from.rx, w = a.to ? L.g.C.pos(a.to.c + 1) + a.to.cx - x0 : a.w || 200, h = a.to ? L.g.R.pos(a.to.r + 1) + a.to.rx - y0 : a.h || 120; const x = L.hw + x0 * z - (p[2] > L.fc ? L.sx : 0), y = HH + y0 * z - (p[0] > L.fr ? L.sy : 0), ww = w * z, hh = h * z
      if (x > p[6] || y > p[7] || x + ww < p[4] || y + hh < p[5]) continue; const im = a.img && B.image(a.img, draw); if (im) { ctx.drawImage(im, x, y, ww, hh); continue } if (a.line) continue
      ctx.fillStyle = '#eef7ee'; ctx.strokeStyle = '#9dbb9f'; ctx.lineWidth = 1; ctx.fillRect(x, y, ww, hh); ctx.strokeRect(x + .5, y + .5, ww - 1, hh - 1); ctx.save(); ctx.beginPath(); ctx.rect(x, y, ww, hh); ctx.clip(); ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'; ctx.fillStyle = '#1c6a2a'; ctx.font = '700 13px "JetBrains Mono",monospace'; wrapLines(a.label, Math.max(20, ww - 20)).slice(0, 4).forEach((s, i) => ctx.fillText(s, x + 10, y + 22 + i * 18)); if (hh > 110) { ctx.fillStyle = '#4c6550'; ctx.font = '13px "JetBrains Mono",monospace'; ctx.fillText('Kept. Not drawn here.', x + 10, y + hh - 12) } ctx.restore()
    }
  }
  const rectOf = (a, L) => { const x = L.X(a.c1), y = L.Y(a.r1), c2 = Math.min(a.c2, L.g.ec), r2 = Math.min(a.r2, L.g.er); return { x, y, w: (c2 > L.fc && a.c1 <= L.fc ? L.X(c2 + 1) : L.X(a.c1) + Math.round((L.g.C.pos(c2 + 1) - L.g.C.pos(a.c1)) * z)) - x, h: (r2 > L.fr && a.r1 <= L.fr ? L.Y(r2 + 1) : L.Y(a.r1) + Math.round((L.g.R.pos(r2 + 1) - L.g.R.pos(a.r1)) * z)) - y } }
  const overlay = L => {
    if (ed) { let i = 0; for (const a of refsHere()) { const q = rectOf(a, L), sh2 = ['#1f8a35', '#0b5a1c', '#5aa86a'][i++ % 3]; ctx.fillStyle = '#33a04b1f'; ctx.fillRect(q.x, q.y, q.w, q.h); ctx.strokeStyle = sh2; ctx.lineWidth = 2; ctx.setLineDash([5, 3]); ctx.strokeRect(q.x, q.y, q.w - 1, q.h - 1); ctx.setLineDash([]) } if (ed.sh !== sh) return }
    const q = rectOf(sel, L), act = rectOf(whole({ r1: sel.r, c1: sel.c, r2: sel.r, c2: sel.c }), L); if (!ed && (q.w !== act.w || q.h !== act.h)) { ctx.fillStyle = '#33a04b26'; ctx.beginPath(); ctx.rect(q.x, q.y, q.w, q.h); ctx.rect(act.x, act.y, act.w, act.h); ctx.fill('evenodd') }
    if (!ed) { ctx.strokeStyle = SEL; ctx.lineWidth = 2; ctx.strokeRect(q.x, q.y, q.w - 1, q.h - 1); if (!touch && sel.r2 < ROWS && sel.c2 < COLS) { ctx.fillStyle = SEL; ctx.strokeStyle = PAPER; ctx.lineWidth = 1; ctx.fillRect(q.x + q.w - 5, q.y + q.h - 5, 8, 8); ctx.strokeRect(q.x + q.w - 5.5, q.y + q.h - 5.5, 9, 9) } }
    if (drag && drag.kind === 'fill' && drag.to) { const t = rectOf(drag.to, L); ctx.strokeStyle = SEL; ctx.lineWidth = 1; ctx.setLineDash([4, 3]); ctx.strokeRect(t.x + .5, t.y + .5, t.w - 1, t.h - 1); ctx.setLineDash([]) }
    if (clip && clip.sh === sh && clip.show) { const t = rectOf(clip.a, L); ctx.strokeStyle = SEL; ctx.lineWidth = 2; ctx.setLineDash([6, 4]); ctx.strokeRect(t.x + 1, t.y + 1, t.w - 3, t.h - 3); ctx.setLineDash([]) }
  }
  const heads = L => {
    const { g, hw, fr, fc, X, Y } = L; ctx.fillStyle = '#07170b'; ctx.fillRect(0, 0, W, HH); ctx.fillRect(0, 0, hw, H); ctx.font = '13px "JetBrains Mono",monospace'; ctx.textBaseline = 'middle'; ctx.textAlign = 'center'
    const run = (a, b, col, clipR) => { ctx.save(); ctx.beginPath(); ctx.rect(...clipR); ctx.clip(); for (let i = a; i <= b; i++) { const n = (col ? g.C : g.R).size(i) * z, p = col ? X(i) : Y(i); if (!n) { ctx.fillStyle = '#33ff33'; col ? ctx.fillRect(p - 1, 3, 2, HH - 6) : ctx.fillRect(6, p - 1, hw - 12, 2); continue } const s = col ? i >= sel.c1 && i <= sel.c2 : i >= sel.r1 && i <= sel.r2, full = col ? sel.r1 === 1 && sel.r2 === ROWS : sel.c1 === 1 && sel.c2 === COLS; if (s) { ctx.fillStyle = full ? '#33ff33' : '#c8ffc8'; col ? ctx.fillRect(p, 0, n, HH) : ctx.fillRect(0, p, hw, n) } ctx.fillStyle = s ? '#021004' : '#7fd48a'; if (col) { if (n > 12) ctx.fillText(colName(i), p + n / 2, HH / 2 + 1) } else if (n > 9) ctx.fillText(i, hw / 2, p + n / 2 + 1); ctx.fillStyle = '#1d4a27'; col ? ctx.fillRect(p + n - 1, 0, 1, HH) : ctx.fillRect(0, p + n - 1, hw, 1) } ctx.restore() }
    run(L.c0, L.c1, true, [hw + L.fw, 0, W, HH]); if (fc) run(1, fc, true, [hw, 0, L.fw, HH]); run(L.r0, L.r1, false, [0, HH + L.fh, hw, H]); if (fr) run(1, fr, false, [0, HH, hw, L.fh])
    ctx.fillStyle = '#07170b'; ctx.fillRect(0, 0, hw, HH); ctx.fillStyle = '#4f9a5c'; ctx.beginPath(); ctx.moveTo(hw - 6, HH - 6); ctx.lineTo(hw - 18, HH - 6); ctx.lineTo(hw - 6, HH - 18); ctx.fill(); ctx.fillStyle = '#1d4a27'; ctx.fillRect(hw - 1, 0, 1, H); ctx.fillRect(0, HH - 1, W, 1)
  }
  // Boxes that sit over the canvas: the cell editor, handles, list button and note.
  const seen = (q, L, r, c) => q.x + q.w > L.hw + (c > L.fc ? L.fw : 0) && q.y + q.h > HH + (r > L.fr ? L.fh : 0) && q.x < W && q.y < H
  const place = L => {
    const e = $('cell'), t = ed || { r: sel.r, c: sel.c, sh }, q = rectOf(whole({ r1: t.r, c1: t.c, r2: t.r, c2: t.c }), L)
    if (ed && ed.sh === sh) {
      const l = B.styles.look(B.styleAt(sh, ed.r, ed.c)), k = touch ? Math.max(z, 16 / (l.sz * 4 / 3)) : z; e.classList.add('on'); ctx.font = fontOf(l, k); const longest = Math.max(...e.value.split('\n').map(s => ctx.measureText(s).width)), x = Math.max(L.hw, Math.min(q.x, W - 60)), y = Math.max(HH, Math.min(q.y, H - q.h)); Object.assign(e.style, { left: x - 1 + 'px', top: y - 1 + 'px', font: fontOf(l, k), lineHeight: '1.25', width: Math.min(W - x - 4, Math.max(q.w + 1, longest + 24)) + 'px', textAlign: l.h === 'right' || l.h === 'center' ? l.h : 'left' }); e.style.height = 'auto'; e.style.height = Math.min(H - y - 4, Math.max(q.h + 1, e.scrollHeight + 2)) + 'px'
    } else { e.classList.remove('on'); Object.assign(e.style, { left: Math.max(0, Math.min(q.x, W - 20)) + 'px', top: Math.max(0, Math.min(q.y, H - 20)) + 'px', width: '10px', height: '16px' }) }
    const s = rectOf(sel, L), k1 = $('k1'), k2 = $('k2'), knob = touch && !ed && sel.r2 < ROWS && sel.c2 < COLS; k1.hidden = !knob || !seen({ x: s.x - 5, y: s.y - 5, w: 10, h: 10 }, L, sel.r1, sel.c1); k2.hidden = !knob || s.x + s.w > W + 4 || s.y + s.h > H + 4 || s.x + s.w < L.hw || s.y + s.h < HH; k1.style.left = s.x + 'px'; k1.style.top = s.y + 'px'; k2.style.left = s.x + s.w + 'px'; k2.style.top = s.y + s.h + 'px'
    const dr = $('drop'); dr.hidden = !!ed || !hasList || !seen(q, L, sel.r, sel.c) || q.x + q.w + 4 > W; dr.style.left = q.x + q.w + 'px'; dr.style.top = q.y + 'px'; dr.style.height = Math.max(22, q.h) + 'px'
    const tip = $('tip'); if (!tip.hidden) { const a = act(); const y = a.y + a.h + 8; tip.style.left = Math.max(4, Math.min(a.x, W - tip.offsetWidth - 6)) + 'px'; tip.style.top = (y + tip.offsetHeight > H ? Math.max(HH, a.y - tip.offsetHeight - 8) : y) + 'px' }
    function act () { return q }
    const hn = $('hint'); if (!hn.hidden) { const b = document.activeElement === $('fx') ? { offsetLeft: L.hw, offsetTop: 0, offsetHeight: 4 } : e; hn.style.left = Math.max(4, Math.min(b.offsetLeft, W - hn.offsetWidth - 6)) + 'px'; const y = b.offsetTop + b.offsetHeight + 4; hn.style.top = (y + hn.offsetHeight > H ? Math.max(4, b.offsetTop - hn.offsetHeight - 4) : y) + 'px' }
  }
  let hasList = false

  // --- selection ---
  const mergeAt = (r, c) => sh.merges.find(m => r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2)
  const whole = a => { if (!sh.merges.length || a.r2 === ROWS || a.c2 === COLS) return a; let b = { ...a }, ch = true; while (ch) { ch = false; for (const m of sh.merges) if (hits(m, b) && !inside(m, b)) { b = { r1: Math.min(b.r1, m.r1), c1: Math.min(b.c1, m.c1), r2: Math.max(b.r2, m.r2), c2: Math.max(b.c2, m.c2) }; ch = true } } return b }
  const pick = (r, c, r2 = r, c2 = c, keep) => {
    if (!sh.rows) return; const m = mergeAt(r, c); if (m && r === r2 && c === c2) { r = m.r1; c = m.c1 } const a = whole({ r1: Math.min(r, r2), c1: Math.min(c, c2), r2: Math.max(r, r2), c2: Math.max(c, c2) }); sel = { r, c, ...a, fr: r2, fc: c2 }
    const g = geo(); let ch = false; if (a.r2 < ROWS && a.r2 + 20 > g.er) { g.er = Math.min(ROWS, a.r2 + 60); ch = true } if (a.c2 < COLS && a.c2 + 3 > g.ec) { g.ec = Math.min(COLS, a.c2 + 10); ch = true } if (ch) plane(); if (!keep) show(r2 >= ROWS ? r : r2, c2 >= COLS ? c : c2); hasList = !!B.options(sh, sel.r, sel.c); tipFor(); on.select(); draw()
  }
  const show = (r, c) => { const L = lay(), s = $('scroll'), x = L.g.C.pos(c) * z, y = L.g.R.pos(r) * z, w = L.g.C.size(c) * z, h = L.g.R.size(r) * z; if (c > L.fc) { if (x < s.scrollLeft + L.fw) s.scrollLeft = x - L.fw; else if (x + w > s.scrollLeft + W - L.hw) s.scrollLeft = Math.min(x - L.fw, x + w - W + L.hw + 12) } if (r > L.fr) { if (y < s.scrollTop + L.fh) s.scrollTop = y - L.fh; else if (y + h > s.scrollTop + H - HH) s.scrollTop = Math.min(y - L.fh, y + h - H + HH + 12) } }
  const tipFor = () => {
    const t = $('tip'), k = B.cell(sh, sel.r, sel.c), out = [], n = sh.notes.get(a1(sel.r, sel.c)); if (n) out.push(n.slice(0, 1200)); if (k && k.stale) out.push(k.stale === 'input' ? 'This value depends on a cell that could not be worked out here. It is as last saved.' : 'Not worked out here: ' + (k.stale === 'loop' ? 'the formula depends on itself' : k.stale) + '. The value is as last saved.'); const l = sh.links.find(l => l.areas.some(a => sel.r >= a.r1 && sel.r <= a.r2 && sel.c >= a.c1 && sel.c <= a.c2)); t.replaceChildren(...out.map(s => { const p = document.createElement('p'); p.textContent = s; return p }))
    if (l && (l.href || l.to)) { const e = document.createElement(l.href ? 'a' : 'button'); e.textContent = l.href ? l.href.slice(0, 120) : 'Go to ' + l.to; if (l.href) { e.href = l.href; e.target = '_blank'; e.rel = 'noopener noreferrer nofollow' } else e.onclick = () => goto(l.to); t.append(e) } t.hidden = !t.childNodes.length || !!ed
  }
  const goto = text => { let t; try { t = Calc.tokenise(text.replace(/^[#=]/, '').trim())[0] } catch {} if (t && t.t === 'name' && !t.sheet) { const n = B.names.find(n => n.name.toLowerCase() === t.name.toLowerCase()); if (n) return goto(n.f); const tb = B.tables.find(x => x.name.toLowerCase() === t.name.toLowerCase()); if (tb) { if (tb.sh !== sh) open(tb.sh); pick(tb.r1, tb.c1, tb.r2, tb.c2); return true } } if (!t || t.t !== 'ref') return false; const s = t.sheet ? B.sheetByName(t.sheet) : sh; if (!s || !s.rows) return false; if (s !== sh) open(s); const a = Xlsx.box(t); pick(a.r1, a.c1, a.r2, a.c2); return true }
  const open = s => { if (sh) views.set(sh, { sel, x: $('scroll').scrollLeft, y: $('scroll').scrollTop }); sh = s; const v = views.get(s); sel = v && v.sel ? v.sel : { r: 1, c: 1, r1: 1, c1: 1, r2: 1, c2: 1, fr: 1, fc: 1 }; $('tip').hidden = true; hasList = false; plane(); $('scroll').scrollLeft = v ? v.x : 0; $('scroll').scrollTop = v ? v.y : 0; if (s.rows) { hasList = !!B.options(s, sel.r, sel.c); if (!ed) tipFor() } on.sheet(); draw() }
  const used = a => ({ r1: a.r1, c1: a.c1, r2: a.r2 === ROWS ? Math.max(a.r1, sh.maxR) : a.r2, c2: a.c2 === COLS ? Math.max(a.c1, sh.maxC) : a.c2 })
  // Ctrl and an arrow: to the edge of the block of filled cells.
  const leap = (r, c, dr, dc) => { const full = (y, x) => { const k = B.cell(sh, y, x); return !!k && k.v != null && k.v !== '' }, max = dr > 0 ? Math.max(sh.maxR, r) : dc > 0 ? Math.max(sh.maxC, c) : 1; let y = r + dr, x = c + dc; if (y < 1 || x < 1 || y > ROWS || x > COLS) return [r, c]; const run = full(r, c) && full(y, x); while (dr ? (dr > 0 ? y < max : y > 1) : (dc > 0 ? x < max : x > 1)) { if (run ? !full(y + dr, x + dc) : full(y, x)) return [y, x]; y += dr; x += dc } if (full(y, x) || y === 1 && dr < 0 || x === 1 && dc < 0) return [y, x]; return dr > 0 ? [ROWS, c] : dc > 0 ? [r, COLS] : [y, x] }
  const step = (i, d, ax, max) => { let k = i + d; while (k >= 1 && k <= max && !ax.size(k)) k += d; return k < 1 || k > max ? i : k }
  const move = (dr, dc, ext, jump) => { const g = geo(), m = !ext && mergeAt(sel.r, sel.c); let r = ext ? sel.fr : m && dr > 0 ? m.r2 : sel.r, c = ext ? sel.fc : m && dc > 0 ? m.c2 : sel.c; if (jump) [r, c] = leap(r, c, dr, dc); else { if (dr) r = step(r, dr, g.R, ROWS); if (dc) c = step(c, dc, g.C, COLS) } ext ? pick(sel.r, sel.c, r, c) : pick(r, c) }

  // --- typing into a cell ---
  const boxes = () => [$('cell'), $('fx')], text = () => $('cell').value
  const begin = (t, how = 'edit', via = 'cell') => {
    if (ed || !sh.rows) return; const src = B.source(sh, sel.r, sel.c); ed = { sh, r: sel.r, c: sel.c, src, how, point: null }; const v = t == null ? src : t; for (const b of boxes()) b.value = v; const b = $(via); b.focus({ preventScroll: true }); if (how === 'edit' || t != null) b.setSelectionRange(v.length, v.length); $('tip').hidden = true; on.editing(true); show(ed.r, ed.c); typed(b); draw()
  }
  const end = () => { ed = null; $('cell').value = ''; $('hint').hidden = true; on.editing(false); on.select(); if (sh.rows) tipFor(); draw() }
  const cancel = () => { if (!ed) return; const s = ed.sh; end(); if (s !== sh) open(s); focus() }
  const commit = (dr = 0, dc = 0) => {
    if (!ed) return true; const { sh: s, r, c, src } = ed, t = text(); if (t !== src) { let warn; try { warn = B.enter(s, r, c, t) } catch (e) { on.fail(e); (document.activeElement === $('fx') ? $('fx') : $('cell')).focus({ preventScroll: true }); return false } if (warn) on.say(warn); fitRow(s, r); widen(s, r, c); on.change() }
    end(); if (s !== sh) open(s); if (dr || dc) { const g = geo(); if (sel.r1 !== sel.r2 || sel.c1 !== sel.c2) { if (!mergeAt(sel.r, sel.c)) { let y = sel.r + dr, x = sel.c + dc; if (y > sel.r2) { y = sel.r1; x++ } if (y < sel.r1) { y = sel.r2; x-- } if (x > sel.c2) { x = sel.c1; y++ } if (x < sel.c1) { x = sel.c2; y-- } if (y > sel.r2) y = sel.r1; if (y < sel.r1) y = sel.r2; sel = { ...sel, r: y, c: x }; show(y, x); on.select(); tipFor(); draw(); focus(); return true } } if (dc > 0 && ed0 == null) ed0 = c; const back = dr > 0 && ed0 != null ? ed0 : null; if (dr) ed0 = null; pick(dr ? step(sel.r2 > sel.r && dr > 0 ? sel.r2 : sel.r, dr, g.R, ROWS) : sel.r, back != null ? back : dc ? step(dc > 0 ? sel.c2 : sel.c, dc, g.C, COLS) : sel.c) } focus(); return true
  }
  let ed0 = null                                                          // the column a run of Tab presses began in, so Enter goes back to it
  const fitRow = (s, r) => { const row = s.rows.get(r); if (!row || row.own || !ctx) return; let need = 0, any = false; for (const [c, k] of row.cells) { const l = B.styles.look(k.s); if (typeof k.v !== 'string') { if (l.sz > 11 && k.v != null) { any = true; need = Math.max(need, l.sz * 1.24 + 2) } continue } if (s.merges.some(m => r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2)) continue; if (l.wrap) { any = true; ctx.font = fontOf(l, 1); need = Math.max(need, wrapLines(k.v, Math.max(8, (geoms.get(s) || geo()).C.size(c) - 6)).length * l.sz * 1.22 + 3) } else need = Math.max(need, l.sz * 1.24 + 2) } if (any || row.ht) { if (B.softHeight(s, r, Math.max(s.defH, Math.round(need * 4) / 4))) s.vh = (s.vh || 0) + 1 } }
  // A number typed into a column of standard width makes room for itself, as in Excel.
  const widen = (s, r, c) => { const k = B.cell(s, r, c), a = B.colAt(s, c); if (!k || typeof k.v !== 'number' || s.locked || (a && (a.customWidth || a.hidden)) || s.merges.some(m => r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2)) return; const l = B.styles.look(k.s); if (l.code === 'General') return; ctx.font = fontOf(l, 1); const need = Math.ceil(ctx.measureText(B.format(k.v, k.s).t).width) + 9; if (need > colPx(a && a.width ? +a.width : s.defW)) { B.setCols(s, c, c, () => ({ width: String(Math.round(need / 7 * 256) / 256) })); s.vh = (s.vh || 0) + 1 } }
  const caretFn = () => { const b = document.activeElement === $('fx') ? $('fx') : $('cell'); return [b, b.selectionStart] }
  const canPoint = () => { if (!ed || text()[0] !== '=') return false; const [b, at] = caretFn(); if (b.selectionStart !== b.selectionEnd) return false; if (ed.point && ed.point[1] === at) return true; return /(^=|[=(,+\-*\/^&<>:;{])\s*$/.test(b.value.slice(0, at)) }
  const putRef = a => { const [b, at] = caretFn(), [s, e] = ed.point && ed.point[1] === at ? ed.point : [at, at], t = (sh === ed.sh ? '' : Calc.quoteSheet(sh.name) + '!') + (a.r1 === 1 && a.r2 === ROWS ? colName(a.c1) + ':' + colName(a.c2) : a.c1 === 1 && a.c2 === COLS ? a.r1 + ':' + a.r2 : area(a.r1, a.c1, a.r2, a.c2)), v = b.value.slice(0, s) + t + b.value.slice(e); for (const x of boxes()) x.value = v; b.setSelectionRange(s + t.length, s + t.length); ed.point = [s, s + t.length]; ed.how = 'edit'; typed(b, true); draw() }
  const refsHere = () => { if (text()[0] !== '=') return []; try { return Calc.tokenise(text().slice(1)).filter(t => t.t === 'ref' && !t.ext && !t.d3 && (t.sheet ? B.sheetByName(t.sheet) === sh : ed.sh === sh)).map(t => Xlsx.box(t)) } catch { return [] } }
  // Suggests function names, then shows what the open function expects.
  const typed = (b, pointing) => {
    const v = b.value; for (const x of boxes()) if (x !== b) x.value = v; if (!pointing && ed) ed.point = null; const h = $('hint'); h.replaceChildren(); h.hidden = true; if (!ed || v[0] !== '=') { draw(); return } const left = v.slice(0, b.selectionStart).replace(/"[^"]*"/g, s => ' '.repeat(s.length)), w = /(?:^=|[=(,+\-*\/^&<>:;\s])([A-Za-z][A-Za-z.]*)$/.exec(left); const add = (t, sm, fn) => { const e = document.createElement(fn ? 'button' : 'div'), q = document.createElement('b'), s = document.createElement('span'); q.textContent = t; s.textContent = sm; e.append(q, s); if (fn) { e.type = 'button'; e.addEventListener('pointerdown', x => { x.preventDefault(); fn() }) } h.append(e); h.hidden = false }
    if (w && w[1].length > 1) { const u = w[1].toUpperCase(), names = [...new Set([...Object.keys(Calc.HELP), ...Object.keys(Calc.F)])].filter(n => n.startsWith(u) && n !== u).slice(0, 6); names.forEach(n => add(n, Calc.HELP[n] || '', () => take(n))); if (names.length) { ed && (ed.offer = names[0]); draw(); return } } if (ed) ed.offer = null
    let depth = 0, i = left.length - 1; for (; i >= 0; i--) { if (left[i] === ')') depth++; else if (left[i] === '(') { if (!depth) break; depth-- } } const f = i > 0 && /([A-Za-z][A-Za-z0-9.]*)$/.exec(left.slice(0, i)); if (f && Calc.HELP[f[1].toUpperCase()]) add(f[1].toUpperCase(), Calc.HELP[f[1].toUpperCase()]); draw()
  }
  const take = n => { const [b, at] = caretFn(), s = b.value.slice(0, at).replace(/[A-Za-z][A-Za-z.]*$/, ''); const v = s + n + '(' + b.value.slice(at); for (const x of boxes()) x.value = v; b.setSelectionRange(s.length + n.length + 1, s.length + n.length + 1); typed(b) }

  // --- clipboard ---
  const norm = s => s.replace(/\r\n?/g, '\n').replace(/\n+$/, '')
  const grab = cut => { const a = used(sel); if (sel.r2 === ROWS || sel.c2 === COLS ? false : (a.r2 - a.r1 + 1) * (a.c2 - a.c1 + 1) > 1e6) throw new Error('That is too much to copy at once.'); const cells = []; for (const [r, row] of sh.rows) if (r >= a.r1 && r <= a.r2) for (const [c, k] of row.cells) if (c >= a.c1 && c <= a.c2) cells.push([r, c, k]); const m = new Map(cells.map(([r, c, k]) => [r * 16384 + c, k])), out = []; for (let r = a.r1; r <= a.r2; r++) { const o = []; for (let c = a.c1; c <= a.c2; c++) { const k = m.get(r * 16384 + c), t = k ? B.format(k.v === undefined ? null : k.v, k.s).t : ''; o.push(/[\t\n"]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t) } out.push(o.join('\t')) } clip = { sh, a, cells, cut, text: out.join('\n'), show: true }; draw(); return clip.text }
  const paste = (t, valuesOnly) => {
    try {
      let a; if (clip && (t == null || norm(t) === norm(clip.text))) { if (!B.sheets.includes(clip.sh)) { clip = null; throw new Error('The copied sheet is gone.') } const h = clip.a.r2 - clip.a.r1 + 1, w = clip.a.c2 - clip.a.c1 + 1, u = used(sel), sh2 = u.r2 - u.r1 + 1, sw = u.c2 - u.c1 + 1, reps = !clip.cut && sh2 % h === 0 && sw % w === 0 ? [sh2 / h, sw / w] : [1, 1], src = valuesOnly ? { ...clip, cells: clip.cells.map(([r, c, k]) => [r, c, { s: B.styleAt(sh, sel.r1, sel.c1), v: k.v === undefined ? null : k.v, f: null }]) } : clip; a = B.paste(sh, sel.r1, sel.c1, src, { cut: clip.cut && !valuesOnly, reps }); if (clip.cut) clip = null } else if (t != null && t !== '') { const g = Xlsx.readTable(norm(t), '\t'); if (g.length * g[0].length > 1e6) throw new Error('That is too much to paste at once.'); a = B.pasteText(sh, sel.r1, sel.c1, g) } else throw new Error('Copy some cells first.')
      for (let r = a.r1; r <= Math.min(a.r2, a.r1 + 200); r++) fitRow(sh, r); on.change(); pick(a.r1, a.c1, a.r2, a.c2, true)
    } catch (e) { on.fail(e) }
  }

  // --- pointing ---
  const spot = e => {
    const b = $('grid').getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top, L = lay(), cx = x - L.hw, cy = y - HH; const c = L.g.C.at((cx < L.fw && L.fc ? Math.max(0, cx) : Math.max(0, cx) + L.sx) / z, L.g.ec), r = L.g.R.at((cy < L.fh && L.fr ? Math.max(0, cy) : Math.max(0, cy) + L.sy) / z, L.g.er); const o = { x, y, r, c, zone: x < L.hw && y < HH ? 'corner' : y < HH ? 'col' : x < L.hw ? 'row' : 'cell', L }
    if (o.zone === 'col') { const w = Math.round(L.g.C.size(c) * z), l = L.X(c); if (x > l + w - 6) o.edge = c; else if (x < l + 6 && c > 1) o.edge = step(c, -1, L.g.C, COLS) } if (o.zone === 'row') { const h = Math.round(L.g.R.size(r) * z), t = L.Y(r); if (y > t + h - 5) o.edge = r; else if (y < t + 4 && r > 1) o.edge = step(r, -1, L.g.R, ROWS) }
    if (o.zone === 'cell' && !touch && !ed && sel.r2 < ROWS && sel.c2 < COLS) { const q = rectOf(sel, L); o.grip = Math.abs(x - q.x - q.w) < 7 && Math.abs(y - q.y - q.h) < 7 } return o
  }
  const zoneRange = (o, from) => o.zone === 'corner' ? [1, 1, ROWS, COLS] : from === 'col' ? [1, o.c, ROWS, o.c] : from === 'row' ? [o.r, 1, o.r, COLS] : [o.r, o.c, o.r, o.c]
  const down = e => {
    touch = e.pointerType === 'touch'; if (!sh.rows) return; const o = spot(e)
    tapped = null; if (touch) { clearTimeout(press); const x = e.clientX, y = e.clientY; drag = { kind: 'tap', x, y, t: Date.now(), o }; press = setTimeout(() => { if (drag && drag.kind === 'tap') { drag = { kind: 'hold', x, y }; if (navigator.vibrate) navigator.vibrate(8); if (!ed) { if (!(o.zone === 'cell' && o.r >= sel.r1 && o.r <= sel.r2 && o.c >= sel.c1 && o.c <= sel.c2)) { const q = zoneRange(o, o.zone); pick(...q, true) } } } }, 480); return }
    if (e.button === 2) return; e.preventDefault()
    if (ed) { if (canPoint()) { const q = zoneRange(o, o.zone); drag = { kind: 'point', from: o.zone, q }; putRef({ r1: q[0], c1: q[1], r2: q[2], c2: q[3] }); capture(e); return } if (!commit()) return }
    ed0 = null; if (o.edge && !sh.locked) { drag = { kind: 'size', axis: o.zone, i: o.edge, at: o.zone === 'col' ? e.clientX : e.clientY, was: (o.zone === 'col' ? o.L.g.C : o.L.g.R).size(o.edge) }; capture(e); return } if (o.grip) { drag = { kind: 'fill', src: used(sel), to: null }; capture(e); return }
    const q = zoneRange(o, o.zone); if (e.shiftKey && o.zone !== 'corner') pick(sel.r, sel.c, o.zone === 'col' ? ROWS : o.r, o.zone === 'row' ? COLS : o.c, true); else pick(...q, true); drag = { kind: 'select', from: o.zone, r: sel.r, c: sel.c, q }; capture(e); focus()
  }
  let press = 0, auto = 0, last = null, tapped = null                     // a tap acts on the click that follows, which is when phones allow a keyboard to open
  const click = () => { const o = tapped; tapped = null; if (o && touch && sh && sh.rows) { try { tap(o) } catch (x) { on.fail(x) } draw() } }
  const capture = e => { try { $('scroll').setPointerCapture(e.pointerId) } catch {} }
  const over = e => {
    if (!sh || !sh.rows) return; if (drag && drag.kind === 'hold') return; if (drag && drag.kind === 'tap') { if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 9) { clearTimeout(press); drag = null } return } if (!drag) { if (e.pointerType !== 'touch') { const o = spot(e); $('scroll').style.cursor = o.edge && !sh.locked ? (o.zone === 'col' ? 'col-resize' : 'row-resize') : o.grip ? 'crosshair' : 'cell' } return } last = e
    if (drag.kind === 'size') { drag.now = Math.max(0, Math.round(drag.was + ((drag.axis === 'col' ? e.clientX : e.clientY) - drag.at) / z)); on.say((drag.axis === 'col' ? 'Width ' : 'Height ') + drag.now + ' px'); return } drive(e)
    const o = spot(e), out = o.x > W - 14 || o.y > H - 14 || (o.x < o.L.hw && drag.from !== 'row') || (o.y < HH && drag.from !== 'col'); if (out && !auto) auto = setInterval(() => { if (!drag || !last) { clearInterval(auto); auto = 0; return } const p = spot(last), s = $('scroll'); if (drag.from !== 'row') s.scrollLeft += p.x > W - 14 ? 40 : p.x < p.L.hw ? -40 : 0; if (drag.from !== 'col') s.scrollTop += p.y > H - 14 ? 40 : p.y < HH ? -40 : 0; grow(); drive(last) }, 50); if (!out && auto) { clearInterval(auto); auto = 0 }
  }
  const drive = e => {
    if (drag.off) e = { clientX: e.clientX + drag.off[0], clientY: e.clientY + drag.off[1] }; const o = spot(e); if (drag.kind === 'select' || drag.kind === 'knob') { const r = drag.from === 'col' ? ROWS : o.r, c = drag.from === 'row' ? COLS : o.c; if (drag.from === 'corner') return; if (r !== sel.fr || c !== sel.fc) { drag.moved = true; pick(drag.r, drag.c, r, c, true) } } else if (drag.kind === 'point') { const q = zoneRange(o, drag.from), a = { r1: Math.min(drag.q[0], q[0]), c1: Math.min(drag.q[1], q[1]), r2: Math.max(drag.q[2], q[2]), c2: Math.max(drag.q[3], q[3]) }; putRef(a) } else if (drag.kind === 'fill') { const s = drag.src, dv = o.r > s.r2 ? o.r - s.r2 : o.r < s.r1 ? o.r - s.r1 : 0, dh = o.c > s.c2 ? o.c - s.c2 : o.c < s.c1 ? o.c - s.c1 : 0; drag.to = !dv && !dh ? null : Math.abs(dv) >= Math.abs(dh) ? { ...s, r1: Math.min(s.r1, o.r), r2: Math.max(s.r2, o.r) } : { ...s, c1: Math.min(s.c1, o.c), c2: Math.max(s.c2, o.c) }; draw() }
  }
  const up = e => {
    clearInterval(auto); auto = 0; clearTimeout(press); const d = drag; drag = null; last = null; if (!d) return
    try {
      if (d.kind === 'size' && d.now != null) { const col = d.axis === 'col', many = col ? sel.r1 === 1 && sel.r2 === ROWS && d.i >= sel.c1 && d.i <= sel.c2 : sel.c1 === 1 && sel.c2 === COLS && d.i >= sel.r1 && d.i <= sel.r2; if (col) B.width(sh, many ? sel.c1 : d.i, many ? sel.c2 : d.i, d.now); else B.height(sh, many ? sel.r1 : d.i, many ? sel.r2 : d.i, d.now * .75); on.change(); plane() } else if (d.kind === 'fill' && d.to) { B.fill(sh, d.src, d.to); on.change(); pick(d.to.r1, d.to.c1, d.to.r2, d.to.c2, true) } else if (d.kind === 'hold') { if (!ed) setTimeout(() => B && on.menu(d.x, d.y), 0) } else if (e.type === 'pointerup' && (d.kind === 'tap' || (d.kind === 'knob' && !d.moved))) tapped = d.o || spot(e)
    } catch (x) { on.fail(x) } draw()
  }
  const tap = o => { if (ed) { if (canPoint()) { const q = zoneRange(o, o.zone); putRef({ r1: q[0], c1: q[1], r2: q[2], c2: q[3] }); return } if (!commit()) return } const q = zoneRange(o, o.zone); if (o.zone === 'cell' && sel.r === o.r && sel.c === o.c && sel.r1 === sel.r2 && sel.c1 === sel.c2) { begin(null); return } $('cell').blur(); $('fx').blur(); pick(...q, true) }
  const fit = c => { const lo = c >= sel.c1 && c <= sel.c2 && sel.r1 === 1 && sel.r2 === ROWS ? sel.c1 : c, hi2 = lo === c ? c : Math.min(sel.c2, sh.maxC); let n = 0; for (let k = lo; k <= Math.max(hi2, c); k++) { let w = 0; for (const [r, row] of sh.rows) { const q = row.cells.get(k); if (!q || q.v == null || mergeAt(r, k)) continue; const l = B.styles.look(q.s); ctx.font = fontOf(l, 1); w = Math.max(w, ...B.format(q.v, q.s).t.split('\n').map(t => ctx.measureText(t).width)); if (++n > 60000) break } if (w) B.width(sh, k, k, Math.min(700, Math.ceil(w) + 10)) } on.change(); plane(); draw() }

  const keys = e => {
    const M = e.ctrlKey || e.metaKey, k = e.key, inFx = e.target === $('fx'), arrows = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }; if (e.isComposing) return
    if (ed) {
      if (k === 'Escape') { e.preventDefault(); return cancel() } if (k === 'Enter' && (e.altKey || (M && !e.shiftKey))) { e.preventDefault(); const b = e.target, s = b.selectionStart; b.setRangeText('\n', s, b.selectionEnd, 'end'); return typed(b) } if (k === 'Tab' && ed.offer) { e.preventDefault(); return take(ed.offer) } if (k === 'Enter') { e.preventDefault(); commit(e.shiftKey ? -1 : 1, 0); return } if (k === 'Tab') { e.preventDefault(); commit(0, e.shiftKey ? -1 : 1); return }
      if (k === 'F4') { e.preventDefault(); const b = e.target, at = b.selectionStart; let T; try { T = Calc.tokenise(b.value.slice(1)) } catch { return } const t = T.find(t => t.t === 'ref' && at >= t.s + 1 && at <= t.e + 1); if (!t) return; const m = (t.a.ac ? 1 : 0) + (t.a.ar ? 2 : 0), n = { 0: 3, 3: 2, 2: 1, 1: 0 }[m], f = q => ({ ...q, ac: !!(n & 1), ar: !!(n & 2) }), s = t.pre + Calc.showArea({ kind: t.kind, a: f(t.a), b: f(t.b) }), v = b.value.slice(0, t.s + 1) + s + b.value.slice(t.e + 1); for (const x of boxes()) x.value = v; b.setSelectionRange(t.s + 1 + s.length, t.s + 1 + s.length); return typed(b) }
      if (arrows[k] && !M && !e.altKey && !inFx) { if (canPoint()) { e.preventDefault(); const p = ed.at || { r: ed.r, c: ed.c, fr: ed.r, fc: ed.c }, [y, x] = arrows[k], g = geo(), fr = step(p.fr, y, g.R, ROWS), fc = step(p.fc, x, g.C, COLS); ed.at = e.shiftKey ? { ...p, fr, fc } : { r: fr, c: fc, fr, fc }; const q = ed.at; putRef({ r1: Math.min(q.r, q.fr), c1: Math.min(q.c, q.fc), r2: Math.max(q.r, q.fr), c2: Math.max(q.c, q.fc) }); show(fr, fc); return } if (ed.how === 'enter') { e.preventDefault(); commit(...arrows[k]) } } return
    }
    if (inFx || !sh.rows) return
    if (arrows[k]) { e.preventDefault(); ed0 = null; if (e.altKey && k === 'ArrowDown' && hasList) return on.drop(); return move(...arrows[k], e.shiftKey, M) }
    if (k === 'Enter') { e.preventDefault(); return move(e.shiftKey ? -1 : 1, 0) } if (k === 'Tab') { e.preventDefault(); return move(0, e.shiftKey ? -1 : 1) } if (k === 'F2') { e.preventDefault(); return begin(null) } if (k === 'Escape') { if (clip) clip.show = false; return draw() }
    if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); return on.act('clear') } if (k === 'Home') { e.preventDefault(); return M ? pick(1, 1) : e.shiftKey ? pick(sel.r, sel.c, sel.fr, 1) : pick(sel.r, 1) } if (k === 'End' && M) { e.preventDefault(); return pick(Math.max(1, sh.maxR), Math.max(1, sh.maxC)) }
    if (k === 'PageDown' || k === 'PageUp') { e.preventDefault(); if (M) return on.turn(k === 'PageDown' ? 1 : -1); const n = Math.max(1, Math.floor((H - HH) / (geo().R.def * z)) - 1), r = Math.max(1, Math.min(ROWS, sel.fr + (k === 'PageDown' ? n : -n))); return e.shiftKey ? pick(sel.r, sel.c, r, sel.fc) : pick(r, sel.c) }
    if (k === ' ' && M) { e.preventDefault(); return pick(1, sel.c1, ROWS, sel.c2, true) } if (k === ' ' && e.shiftKey) { e.preventDefault(); return pick(sel.r1, 1, sel.r2, COLS, true) }
    if (M && !e.altKey) { const a = { a: 'all', b: 'b', i: 'i', u: 'u', z: e.shiftKey ? 'redo' : 'undo', y: 'redo', f: 'find', h: 'find', s: 'save', d: 'filldown', r: 'fillright', k: 'link' }[k.toLowerCase()]; if (a === 'all') { e.preventDefault(); return pick(sel.r, sel.c, ROWS, COLS, true), sel = { ...sel, r1: 1, c1: 1, r2: ROWS, c2: COLS }, on.select(), draw() } if (a) { e.preventDefault(); return on.act(a) } if (k === ';') { e.preventDefault(); return begin(new Date().toLocaleDateString(), 'enter') } }
  }
  const focus = () => { if (!touch && !$('edit').hidden && !document.querySelector('dialog[open]')) $('cell').focus({ preventScroll: true }) }

  const wire = () => {
    const s = $('scroll'), e = $('cell'), fx = $('fx'); s.addEventListener('scroll', () => { grow(); draw() }, { passive: true }); s.addEventListener('pointerdown', down); s.addEventListener('pointermove', over); s.addEventListener('pointerup', up); s.addEventListener('pointercancel', up); s.addEventListener('click', click)
    s.addEventListener('dblclick', x => { if (touch || !sh.rows) return; const o = spot(x); if (o.edge && o.zone === 'col' && !sh.locked) { try { fit(o.edge) } catch (y) { on.fail(y) } return } if (o.zone === 'cell' && !ed) begin(null) }); s.addEventListener('contextmenu', x => { x.preventDefault(); if (touch || !sh.rows || ed) return; const o = spot(x), q = zoneRange(o, o.zone); if (!(o.r >= sel.r1 && o.r <= sel.r2 && o.c >= sel.c1 && o.c <= sel.c2 && o.zone === 'cell') && !(o.zone === 'col' && sel.r2 === ROWS && o.c >= sel.c1 && o.c <= sel.c2) && !(o.zone === 'row' && sel.c2 === COLS && o.r >= sel.r1 && o.r <= sel.r2)) pick(...q, true); on.menu(x.clientX, x.clientY) })
    e.addEventListener('input', () => { if (!ed) { const v = e.value; if (!v) return; if (!sh.rows) { e.value = ''; return } ed = { sh, r: sel.r, c: sel.c, src: B.source(sh, sel.r, sel.c), how: 'enter', point: null }; $('tip').hidden = true; on.editing(true); show(ed.r, ed.c) } typed(e) })
    fx.addEventListener('focus', () => { if (!ed && sh && sh.rows) { const at = fx.selectionStart; begin(null, 'edit', 'fx'); fx.setSelectionRange(at, at) } }); fx.addEventListener('input', () => typed(fx)); for (const b of [e, fx]) { b.addEventListener('keydown', keys); b.addEventListener('keyup', x => { if (ed && /^(Arrow|Home|End)/.test(x.key) && !ed.point) typed(b) }); b.addEventListener('click', () => { if (ed) { ed.how = 'edit'; ed.point = null; typed(b) } }) }
    e.addEventListener('copy', x => { if (ed || !sh.rows) return; x.preventDefault(); try { x.clipboardData.setData('text/plain', grab(false)) } catch (y) { on.fail(y) } }); e.addEventListener('cut', x => { if (ed || !sh.rows) return; x.preventDefault(); try { x.clipboardData.setData('text/plain', grab(true)) } catch (y) { on.fail(y) } }); e.addEventListener('paste', x => { const t = x.clipboardData.getData('text/plain'); if (ed) return; x.preventDefault(); if (sh.rows) paste(t) })
    for (const [id, a] of [['k1', 1], ['k2', 0]]) { const k = $(id); k.addEventListener('pointerdown', x => { x.preventDefault(); x.stopPropagation(); k.setPointerCapture(x.pointerId); drag = { kind: 'knob', from: 'cell', r: a ? sel.r2 : sel.r1, c: a ? sel.c2 : sel.c1, off: (q => [q.left + q.width / 2 - x.clientX + (a ? 5 : -5), q.top + q.height / 2 - x.clientY + (a ? 5 : -5)])(k.getBoundingClientRect()) } }); k.addEventListener('pointermove', over); k.addEventListener('pointerup', up); k.addEventListener('pointercancel', up); k.addEventListener('click', click) }
    new ResizeObserver(resize).observe($('desk')); document.fonts && document.fonts.ready.then(draw)
  }
  return {
    wire, draw, pick, goto, open, begin, commit, cancel, focus, paste, fitRow, resize,
    mount (book, hooks) { B = book; on = hooks; sh = null; sel = null; ed = null; clip = null; geoms = new Map(); views = new Map(); rules = null; z = innerWidth < 700 ? 1 : 1; const v = book.wb.getElementsByTagNameNS('*', 'workbookView')[0], i = v ? +v.getAttribute('activeTab') || 0 : 0; const s = book.sheets[i] && book.sheets[i].state === 'visible' ? book.sheets[i] : book.sheets.find(s => s.state === 'visible') || book.sheets[0]; open(s); resize() },
    unmount () { if (raf) cancelAnimationFrame(raf); raf = 0; B = sh = sel = ed = clip = rules = null; geoms = new Map(); views = new Map(); $('cell').value = $('fx').value = ''; for (const i of ['tip', 'hint', 'drop', 'k1', 'k2']) $(i).hidden = true; $('tip').replaceChildren(); const c = $('grid'); c.width = c.width },
    changed () { if (!B.sheets.includes(sh)) open(B.sheets.find(s => s.state === 'visible')); else if (sh.rows) { plane(); hasList = !!B.options(sh, sel.r, sel.c); tipFor(); on.select() } draw() },
    grab, get sheet () { return sh }, get sel () { return sel }, get editing () { return ed }, get clip () { return clip }, get touch () { return touch }, used: () => used(sel),
    get zoom () { return z }, set zoom (v) { const L = lay(), s = $('scroll'), x = s.scrollLeft / z, y = s.scrollTop / z; z = Math.max(.5, Math.min(2, v)); plane(); s.scrollLeft = x * z; s.scrollTop = y * z; draw() }
  }
})()
