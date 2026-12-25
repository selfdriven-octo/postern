/* ---------------------------------------------------------------------------
   Formula engine. Reads Excel formula text, tracks which cells depend on which,
   and works out only what an edit affects.
   It never guesses. A formula it cannot work out keeps the value Excel saved,
   is marked stale, and so is everything that reads it.
   Nothing here can reach a network, a file or script: functions that could are
   on the BANNED list, and there is no eval.
--------------------------------------------------------------------------- */
const Calc = (() => {
  const ROWS = 1048576, COLS = 16384
  class XErr { constructor (code) { this.code = code } toString () { return this.code } }
  const ERR = {}
  for (const c of ['#N/A', '#VALUE!', '#REF!', '#DIV/0!', '#NUM!', '#NAME?', '#NULL!', '#SPILL!', '#CALC!', '#GETTING_DATA', '#FIELD!', '#BLOCKED!', '#CONNECT!', '#BUSY!', '#UNKNOWN!']) ERR[c] = new XErr(c)
  const NA = ERR['#N/A'], VAL = ERR['#VALUE!'], REF = ERR['#REF!'], DIV = ERR['#DIV/0!'], NUM = ERR['#NUM!'], NAME = ERR['#NAME?'], NULLE = ERR['#NULL!']
  class Unsup { constructor (what) { this.what = what } }                 // "keep the saved value"
  class Rng { constructor (sh, r1, c1, r2, c2) { this.sh = sh; this.r1 = r1; this.c1 = c1; this.r2 = r2; this.c2 = c2 } get one () { return this.r1 === this.r2 && this.c1 === this.c2 } }
  class Uni { constructor (list) { this.list = list } }
  class Arr { constructor (d) { this.d = d } }
  class Bad extends Error {}                                              // formula text that does not parse

  // Reaches outside the workbook in Excel, LibreOffice or Google Sheets, or runs code.
  const BANNED = /^(WEBSERVICE|IMAGE|RTD|DDE|CALL|REGISTER|REGISTER\.ID|EXEC|EXECUTE|INITIATE|POKE|REQUEST|EVALUATE|RUN|FOPEN|FWRITE|FWRITELN|FREAD|SQL\.REQUEST|SQL\.EXEC\.QUERY|SQL\.OPEN|STOCKHISTORY|PY|COPILOT|TRANSLATE|DETECTLANGUAGE|CUBE\w+|IMPORTDATA|IMPORTXML|IMPORTHTML|IMPORTFEED|IMPORTRANGE|GOOGLEFINANCE|GOOGLETRANSLATE|QUERYSTORAGE)$/
  const bare = n => n.toUpperCase().replace(/^(_XLFN\.|_XLWS\.|_XLUDF\.|_XLPM\.)+/, '')
  const banned = n => /^_XLL\./i.test(n) || BANNED.test(bare(n))

  // --- references as text -------------------------------------------------
  const colName = c => { let s = ''; while (c > 0) { s = String.fromCharCode(65 + (c - 1) % 26) + s; c = (c - 1) / 26 | 0 } return s }
  const colNum = s => { let n = 0; for (const ch of s.toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64; return n }
  const a1 = (r, c) => colName(c) + r
  const area = (r1, c1, r2, c2) => r1 === r2 && c1 === c2 ? a1(r1, c1) : a1(r1, c1) + ':' + a1(r2, c2)
  const CELL = '\\$?[A-Za-z]{1,3}\\$?[1-9]\\d{0,6}'
  const AREA = `(?:${CELL}(?::${CELL})?|\\$?[A-Za-z]{1,3}:\\$?[A-Za-z]{1,3}|\\$?[1-9]\\d{0,6}:\\$?[1-9]\\d{0,6})`
  const SHEET = `(?:'((?:[^']|'')+)'|((?:\\[\\d+\\])?[\\p{L}_\\\\][\\p{L}\\p{N}_.\\\\?]*(?::[\\p{L}_\\\\][\\p{L}\\p{N}_.\\\\?]*)?|\\[\\d+\\]))!`
  const WORD = '[\\p{L}_\\\\][\\p{L}\\p{N}_.\\\\?]*'
  const RX = {
    ws: /\s+/y, num: /(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y, str: /"(?:[^"]|"")*"/y,
    err: new RegExp(`(?:${SHEET})?#(?:REF!)`, 'yu'), err2: /#(?:N\/A|VALUE!|REF!|DIV\/0!|NUM!|NAME\?|NULL!|SPILL!|CALC!|GETTING_DATA|FIELD!|BLOCKED!|CONNECT!|BUSY!|UNKNOWN!)/yi,
    ref: new RegExp(`(?:${SHEET})?(${AREA})(?![\\p{L}\\p{N}_.(\\\\\\[!])`, 'yu'),
    fn: new RegExp(`(${WORD})\\(`, 'yu'), tbl: new RegExp(`(${WORD})?\\[((?:[^\\[\\]']|'.|\\[(?:[^\\[\\]']|'.)*\\])*)\\]`, 'yu'),
    name: new RegExp(`(?:${SHEET})?(${WORD})`, 'yu'), op: /<>|<=|>=|[-+*\/^&=<>%:,;(){}@#|!]/y
  }
  const endOf = s => { const m = /^(\$?)([A-Za-z]{1,3})?(\$?)(\d+)?$/.exec(s); return m[2] ? { c: colNum(m[2]), ac: !!m[1], r: m[4] ? +m[4] : 0, ar: !!m[3] } : { c: 0, ac: false, r: +m[4], ar: !!(m[1] || m[3]) } }
  const readArea = s => {
    const [p, q] = s.split(':'), a = endOf(p), b = q ? endOf(q) : { ...a }
    const kind = !a.r ? 'cols' : !a.c ? 'rows' : q ? 'area' : 'cell'
    if (a.c > COLS || b.c > COLS || a.r > ROWS || b.r > ROWS) return null
    if (!a.r !== !b.r || !a.c !== !b.c) return null
    return { kind, a, b }
  }
  const showArea = ({ kind, a, b }) => {
    const col = e => (e.ac ? '$' : '') + colName(e.c), row = e => (e.ar ? '$' : '') + e.r
    return kind === 'cell' ? col(a) + row(a) : kind === 'area' ? col(a) + row(a) + ':' + col(b) + row(b) : kind === 'cols' ? col(a) + ':' + col(b) : row(a) + ':' + row(b)
  }
  const quoteSheet = n => /^[\p{L}_][\p{L}\p{N}_.]*$/u.test(n) && !/^[A-Za-z]{1,3}\d+$/.test(n) && !/^(R|C|R\d*C\d*|TRUE|FALSE)$/i.test(n) ? n : "'" + n.replace(/'/g, "''") + "'"

  const tokenise = f => {
    const out = []; let i = 0
    const at = re => { re.lastIndex = i; return re.exec(f) }
    const push = (t, m, x) => { out.push({ t, s: i, e: i + m[0].length, ...x }); i += m[0].length }
    const sheetOf = (q, w) => { let n = q != null ? q.replace(/''/g, "'") : w; if (n == null) return {}; const ext = /\[/.test(n); return { sheet: n, ext, d3: !ext && n.includes(':') } }
    while (i < f.length) {
      let m
      if ((m = at(RX.ws))) push('ws', m)
      else if ((m = at(RX.str))) push('v', m, { v: m[0].slice(1, -1).replace(/""/g, '"') })
      else if ((m = at(RX.err)) || (m = at(RX.err2))) push('err', m, { v: ERR[m[0].slice(m[0].lastIndexOf('#')).toUpperCase()] })
      else if ((m = at(RX.ref)) && readArea(m[3])) push('ref', m, { ...sheetOf(m[1], m[2]), pre: m[0].slice(0, m[0].length - m[3].length), ...readArea(m[3]) })
      else if ((m = at(RX.num))) push('v', m, { v: +m[0] })
      else if ((m = at(RX.fn))) push('fn', m, { name: bare(m[1]), raw: m[1] })
      else if ((m = at(RX.tbl))) push('tbl', m, { table: m[1] || null, inner: m[2] })
      else if ((m = at(RX.name))) { const w = m[3].toUpperCase(); if (m[1] == null && m[2] == null && (w === 'TRUE' || w === 'FALSE')) push('v', m, { v: w === 'TRUE' }); else push('name', m, { ...sheetOf(m[1], m[2]), name: m[3] }) }
      else if ((m = at(RX.op))) push('op', m, { v: m[0] })
      else throw new Bad('There is something unexpected at “' + f.slice(i, i + 12) + '”.')
    }
    return out
  }
  const readStruct = inner => {
    const un = s => s.replace(/'(.)/g, '$1'), items = new Set(), cols = []; let s = inner.trim(), row = false
    if (s[0] === '@') { row = true; s = s.slice(1).trim() }
    if (s[0] === '[') { for (const m of s.matchAll(/\[((?:[^\[\]']|'.)*)\]/g)) m[1][0] === '#' ? items.add(m[1].toLowerCase()) : cols.push(un(m[1])) } else if (s[0] === '#') items.add(s.toLowerCase()); else if (s) cols.push(un(s))
    if (row) items.add('#this row')
    return { items, cols }
  }

  // --- grammar ------------------------------------------------------------
  const asts = new Map()
  const parse = f => {
    let a = asts.get(f); if (a) return a
    const T = tokenise(f); let p = 0, depth = 0
    const skip = () => { while (T[p] && T[p].t === 'ws') p++ }
    const isOp = v => { skip(); return T[p] && T[p].t === 'op' && T[p].v === v }
    const eat = v => { if (!isOp(v)) throw new Bad(v === ')' ? 'A closing bracket is missing.' : 'Expected “' + v + '”.'); p++ }
    const left = (next, ops) => () => { let l = next(); for (;;) { skip(); const t = T[p]; if (!t || t.t !== 'op' || !ops.includes(t.v)) return l; p++; l = { k: 'bin', op: t.v, a: l, b: next() } } }
    const prim = () => {
      skip(); const t = T[p++]
      if (!t) throw new Bad('The formula stops too early.')
      if (t.t === 'v') return { k: 'v', v: t.v }
      if (t.t === 'err') return { k: 'e', v: t.v }
      if (t.t === 'ref') return { k: 'ref', t }
      if (t.t === 'name') return { k: 'name', t }
      if (t.t === 'tbl') return { k: 'tbl', table: t.table, ...readStruct(t.inner) }
      if (t.t === 'fn') {
        const args = []
        if (isOp(')')) { p++; return { k: 'fn', n: t.name, raw: t.raw, args } }
        for (;;) { skip(); if (isOp(',') || isOp(')')) args.push({ k: 'miss' }); else args.push(expr()); if (isOp(',')) { p++; continue } eat(')'); break }
        return { k: 'fn', n: t.name, raw: t.raw, args }
      }
      if (t.v === '(') { const l = [expr()]; while (isOp(',')) { p++; l.push(expr()) } eat(')'); return l.length > 1 ? { k: 'uni', l } : { k: 'par', a: l[0] } }
      if (t.v === '{') {
        const rows = [[]]
        for (;;) {
          skip(); let sg = 1; if (isOp('-')) { p++; sg = -1 } else if (isOp('+')) p++; skip(); const x = T[p++]
          if (!x || (x.t !== 'v' && x.t !== 'err')) throw new Bad('A list in { } can only hold plain values.')
          rows[rows.length - 1].push(sg < 0 ? -x.v : x.v); skip(); const s = T[p++]; if (!s) throw new Bad('A } is missing.')
          if (s.v === '}') break; if (s.v === ';') rows.push([]); else if (s.v !== ',') throw new Bad('Separate list items with commas.')
        }
        return { k: 'arr', d: rows }
      }
      throw new Bad(t.v === ')' ? 'There is a closing bracket too many, or a value is missing before it.' : 'A value is missing next to “' + t.v + '”.')
    }
    const refish = n => ['ref', 'name', 'tbl', 'rng', 'uni', 'par', 'sect'].includes(n.k) || (n.k === 'fn' && /^(INDEX|OFFSET|INDIRECT|CHOOSE|IF|XLOOKUP)$/.test(n.n))
    const rng = () => {
      let l = prim()
      for (;;) {
        if (isOp(':')) { p++; l = { k: 'rng', a: l, b: prim() }; continue }
        if (T[p - 1] && T[p] && T[p - 1].t === 'ws' && refish(l) && ['ref', 'name', 'tbl'].includes(T[p].t)) { l = { k: 'sect', a: l, b: prim() }; continue }
        return l
      }
    }
    const post = () => { let l = rng(); for (;;) { if (isOp('%')) { p++; l = { k: 'pct', a: l } } else if (isOp('#')) { p++; l = { k: 'spill', a: l } } else return l } }
    const un = () => { skip(); const t = T[p]; if (t && t.t === 'op' && (t.v === '-' || t.v === '+' || t.v === '@')) { p++; if (++depth > 200) throw new Bad('The formula is too deeply nested.'); const a = un(); depth--; return t.v === '-' ? { k: 'neg', a } : t.v === '@' ? { k: 'one', a } : a } return post() }
    const cmp = left(left(left(left(left(un, ['^']), ['*', '/']), ['+', '-']), ['&']), ['=', '<>', '<', '>', '<=', '>='])
    const expr = () => { if (++depth > 200) throw new Bad('The formula is too deeply nested.'); const r = cmp(); depth--; return r }
    a = expr(); skip()
    if (p < T.length) throw new Bad(T[p].v === ')' ? 'There is a closing bracket too many.' : 'An operator or comma is missing before “' + f.slice(T[p].s, T[p].s + 12) + '”.')
    if (asts.size > 40000) asts.clear()
    asts.set(f, a); return a
  }

  // --- rewriting references in formula text -------------------------------
  // cb gets each reference and returns new text, or null to leave it alone. Everything else stays as typed.
  const rewrite = (f, cb) => {
    if (!/[A-Za-z\[]|\d:/.test(f)) return f
    let T; try { T = tokenise(f) } catch { return f }
    let out = '', at = 0
    for (const t of T) { const n = cb(t, f.slice(t.s, t.e)); if (n != null) { out += f.slice(at, t.s) + n; at = t.e } }
    return at ? out + f.slice(at) : f
  }
  // As when a formula is copied dr rows down and dc columns across.
  const shift = (f, dr, dc) => !dr && !dc ? f : rewrite(f, t => {
    if (t.t !== 'ref') return null
    const mv = e => ({ ...e, r: e.r && !e.ar ? e.r + dr : e.r, c: e.c && !e.ac ? e.c + dc : e.c }), a = mv(t.a), b = mv(t.b)
    const out = e => (t.kind !== 'cols' && (e.r < 1 || e.r > ROWS)) || (t.kind !== 'rows' && (e.c < 1 || e.c > COLS))
    return out(a) || out(b) ? t.pre + '#REF!' : t.pre + showArea({ kind: t.kind, a, b })
  })
  // One axis of a reference when n lines are inserted (n > 0) or deleted (n < 0) at line `at`.
  const span = (lo, hi, at, n) => {
    if (n > 0) return [lo >= at ? lo + n : lo, hi >= at ? hi + n : hi]
    const end = at - n - 1; if (lo >= at && hi <= end) return null
    return [lo < at ? lo : lo > end ? lo + n : at, hi < at ? hi : hi > end ? hi + n : at - 1]
  }
  // `here`: the sheet the formula sits on. `sheet`: the sheet being changed.
  const restructure = (f, here, sheet, axis, at, n) => rewrite(f, t => {
    if (t.t !== 'ref' || t.ext || t.d3 || (t.sheet || here).toLowerCase() !== sheet.toLowerCase()) return null
    if ((axis === 'r' && t.kind === 'cols') || (axis === 'c' && t.kind === 'rows')) return null
    const lo = Math.min(t.a[axis], t.b[axis]), hi = Math.max(t.a[axis], t.b[axis]), s = span(lo, hi, at, n), max = axis === 'r' ? ROWS : COLS
    if (!s || s[0] > max) return t.pre + '#REF!'
    if (s[0] === lo && s[1] === hi) return null
    const flip = t.a[axis] > t.b[axis], a = { ...t.a, [axis]: flip ? s[1] : s[0] }, b = { ...t.b, [axis]: Math.min(max, flip ? s[0] : s[1]) }
    return t.pre + showArea({ kind: t.kind, a, b })
  })
  const renameSheet = (f, from, to) => rewrite(f, (t, txt) => {
    if ((t.t !== 'ref' && t.t !== 'name') || !t.sheet || t.ext) return null
    const parts = t.sheet.split(t.d3 ? ':' : /$^/); if (!parts.some(p => p.toLowerCase() === from.toLowerCase())) return null
    const names = parts.map(p => p.toLowerCase() === from.toLowerCase() ? to : p), rest = t.t === 'ref' ? showArea(t) : t.name
    if (t.d3) return (names.every(n => quoteSheet(n) === n) ? names.join(':') : "'" + names.join(':').replace(/'/g, "''") + "'") + '!' + rest
    return quoteSheet(to) + '!' + rest
  })
  const dropSheet = (f, name) => rewrite(f, t => (t.t === 'ref' || t.t === 'name') && t.sheet && !t.ext && t.sheet.toLowerCase() === name.toLowerCase() ? '#REF!' : null)
  const inspect = f => { let T; try { T = tokenise(f) } catch { return { bad: true, ext: /\[\d+\]|\|/.test(f), banned: [], fns: [] } } return { ext: T.some(t => t.ext) || T.some(t => t.t === 'op' && t.v === '|'), banned: T.filter(t => t.t === 'fn' && banned(t.raw)).map(t => bare(t.raw)), fns: T.filter(t => t.t === 'fn').map(t => t.name) } }

  // --- dates --------------------------------------------------------------
  // Serial numbers as Excel counts them, including its 29 February 1900.
  let d1904 = false
  const DAY = 864e5, BASE = Date.UTC(1899, 11, 30)
  const serial = (y, m, d) => { let t = Date.UTC(2000, m - 1, d); { const x = new Date(Date.UTC(2000, 0, 1)); x.setUTCFullYear(y, m - 1, d); t = x.getTime() } const n = Math.round((t - BASE) / DAY); return d1904 ? n - 1462 : n < 61 ? n - 1 : n }
  const ymd = n => { n = Math.floor(n) + (d1904 ? 1462 : 0); if (n < 0) throw NUM; if (!d1904 && n === 60) return { y: 1900, m: 2, d: 29, w: 3 }; if (!d1904 && n === 0) return { y: 1900, m: 1, d: 0, w: 6 }; const x = new Date(BASE + (n < 61 && !d1904 ? n + 1 : n) * DAY); return { y: x.getUTCFullYear(), m: x.getUTCMonth() + 1, d: x.getUTCDate(), w: (n + 6) % 7 } }
  const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
  const dayFirst = (() => { try { return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'numeric' }).formatToParts(new Date(2001, 10, 25)).find(p => p.type === 'day' || p.type === 'month').type === 'day' } catch { return true } })()
  const okDate = (y, m, d) => m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate() && y >= (d1904 ? 1904 : 1900) && y <= 9999
  const year = s => s.length > 2 ? +s : +s < 30 ? 2000 + +s : 1900 + +s
  const today = () => { const n = new Date(); return serial(n.getFullYear(), n.getMonth() + 1, n.getDate()) }
  // Text to a number the way typing it into a cell would. null when it is just text.
  const readNumber = raw => {
    let s = raw.trim(); if (!s || s.length > 60) return null
    let m = /^([-+]?)\s*([$£€¥]?)\s*([-+]?)((?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d*)?)(?:[eE]([-+]?\d{1,3}))?\s*(%?)$/.exec(s), neg = false
    if (!m) { const q = /^\(\s*([$£€¥]?)\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?)\s*\)$/.exec(s); if (q) { neg = true; m = [0, '', q[1], '', q[2], undefined, ''] } }
    if (m && /\d/.test(m[4]) && !(m[1] && m[3])) {
      let v = parseFloat(m[4].replace(/,/g, '') + (m[5] ? 'e' + m[5] : '')); if (!Number.isFinite(v)) return null
      if (neg || m[1] === '-' || m[3] === '-') v = -v
      const dp = (/\.(\d*)/.exec(m[4]) || [0, ''])[1].length
      return { v: m[6] ? +(v / 100).toPrecision(15) : v, kind: m[6] ? 'pct' : m[2] ? 'cur' : m[5] ? 'sci' : 'n', sym: m[2], dp, sep: m[4].includes(',') }
    }
    let t = 0, hasT = false
    const tm = /(?:^|[\sT]+)(\d{1,2}):(\d{2})(?::(\d{2})(\.\d+)?)?\s*(am|pm|a|p)?$/i.exec(s) || /(?:^|\s+)(\d{1,2})()()()\s*(am|pm)$/i.exec(s)
    if (tm) { let hh = +tm[1]; const mi = +(tm[2] || 0), se = +(tm[3] || 0) + +(tm[4] || 0); if (mi > 59 || se >= 60) return null; if (tm[5]) { if (hh < 1 || hh > 12) return null; hh = hh % 12 + (/^p/i.test(tm[5]) ? 12 : 0) } t = (hh * 3600 + mi * 60 + se) / 86400; hasT = true; s = s.slice(0, tm.index).trim(); if (!s) return { v: t, kind: 'time', ap: !!tm[5], sec: !!tm[3] }; if (hh > 23) return null }
    s = s.replace(/^(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\s+/i, '')
    let y, mo, d
    if ((m = /^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})$/.exec(s))) [y, mo, d] = [+m[1], +m[2], +m[3]]
    else if ((m = /^(\d{1,2})([-\/.])(\d{1,2})\2(\d{4}|\d{2})$/.exec(s))) { [d, mo] = dayFirst ? [+m[1], +m[3]] : [+m[3], +m[1]]; y = year(m[4]); if (mo > 12 && d <= 12) [d, mo] = [mo, d] }
    else if ((m = /^(\d{1,2})[-\s\/]*([a-z]{3,9})\.?(?:[-\s\/,]+(\d{4}|\d{2}))?$/i.exec(s)) || (m = /^([a-z]{3,9})\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?$/i.exec(s))) { const nm = /^\d/.test(m[1]) ? m[2] : m[1], dd = nm === m[1] ? m[2] : m[1]; mo = MON.findIndex(x => nm.toLowerCase().startsWith(x)) + 1; if (!mo || !['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'sept', 'october', 'november', 'december'].some(f => f.startsWith(nm.toLowerCase()))) return null; d = +dd; y = m[3] ? year(m[3]) : new Date().getFullYear() }
    else if ((m = /^(\d{1,2})\/(\d{1,2})$/.exec(s))) { [d, mo] = dayFirst ? [+m[1], +m[2]] : [+m[2], +m[1]]; y = new Date().getFullYear() }
    else return null
    if (!okDate(y, mo, d)) return null
    return { v: serial(y, mo, d) + t, kind: hasT ? 'dt' : 'date' }
  }

  // --- values -------------------------------------------------------------
  const general = n => {
    if (n === 0) return '0'
    const s = String(+n.toPrecision(15)), m = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(s); if (!m) return s
    const e = +m[4], dg = m[2] + (m[3] || '')
    if (e < 0 && -e + dg.length <= 20) return m[1] + '0.' + '0'.repeat(-e - 1) + dg
    return m[1] + m[2] + (m[3] ? '.' + m[3] : '') + 'E' + (e < 0 ? '-' : '+') + String(Math.abs(e)).padStart(2, '0')
  }
  const N_ = v => { if (typeof v === 'number') return v; if (v == null) return 0; if (typeof v === 'boolean') return +v; if (v instanceof XErr) throw v; const n = readNumber(v); if (!n) throw VAL; return n.v }
  const T_ = v => v == null ? '' : typeof v === 'string' ? v : typeof v === 'number' ? general(v) : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : (() => { throw v })()
  const B_ = v => { if (typeof v === 'boolean') return v; if (typeof v === 'number') return v !== 0; if (v == null) return false; if (v instanceof XErr) throw v; if (/^true$/i.test(v)) return true; if (/^false$/i.test(v)) return false; throw VAL }
  const fin = n => { if (Number.isNaN(n) || !Number.isFinite(n)) throw NUM; return n }
  const coll = new Intl.Collator('en', { sensitivity: 'accent' })
  const near = (a, b) => a === b || Math.abs(a - b) < Math.min(Math.abs(a), Math.abs(b)) * 3.6e-15
  const rank = v => typeof v === 'number' ? 0 : typeof v === 'string' ? 1 : 2
  const cmpv = (a, b) => {
    if (a == null) a = typeof b === 'string' ? '' : typeof b === 'boolean' ? false : 0
    if (b == null) b = typeof a === 'string' ? '' : typeof a === 'boolean' ? false : 0
    const x = rank(a), y = rank(b); if (x !== y) return x - y
    if (x === 0) return near(a, b) ? 0 : a - b
    if (x === 1) return a.toLowerCase() === b.toLowerCase() ? 0 : coll.compare(a, b) || (a.toLowerCase() < b.toLowerCase() ? -1 : 1)
    return a - b
  }
  const addsub = (a, b) => { const r = a + b; return r !== 0 && Math.abs(r) < Math.abs(a) * 3.6e-15 ? 0 : fin(r) }
  const OPS = {
    '+': (a, b) => addsub(N_(a), N_(b)), '-': (a, b) => addsub(N_(a), -N_(b)), '*': (a, b) => fin(N_(a) * N_(b)),
    '/': (a, b) => { const x = N_(a), y = N_(b); if (y === 0) throw DIV; return fin(x / y) },
    '^': (a, b) => { const x = N_(a), y = N_(b); if (x === 0 && y === 0) throw NUM; if (x === 0 && y < 0) throw DIV; return fin(x ** y) },
    '&': (a, b) => T_(a) + T_(b),
    '=': (a, b) => cmpv(a, b) === 0, '<>': (a, b) => cmpv(a, b) !== 0, '<': (a, b) => cmpv(a, b) < 0, '>': (a, b) => cmpv(a, b) > 0, '<=': (a, b) => cmpv(a, b) <= 0, '>=': (a, b) => cmpv(a, b) >= 0
  }
  const wild = s => { let r = ''; for (let i = 0; i < s.length; i++) { const c = s[i]; if (c === '~' && /[*?~]/.test(s[i + 1] || '')) r += '\\' + s[++i]; else r += c === '*' ? '[^]*' : c === '?' ? '[^]' : c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') } return r }
  const hasWild = s => /[*?]/.test(s)
  // The test behind COUNTIF, SUMIFS and friends.
  const criterion = v => {
    if (v instanceof XErr) return x => x === v
    if (v == null) v = 0
    const numEq = n => x => typeof x === 'number' ? near(x, n) : typeof x === 'string' && x !== '' && (q => q != null && near(q.v, n))(readNumber(x))
    if (typeof v === 'number') return numEq(v)
    if (typeof v === 'boolean') return x => x === v
    const m = /^(<>|<=|>=|=|<|>)?([^]*)$/.exec(v), op = m[1] || '', t = m[2]
    if (t === '') return op === '=' ? x => x == null : op === '<>' ? x => x != null : op ? () => false : x => x == null || x === ''
    const n = readNumber(t), eq = op === '' || op === '='
    if (n) { const q = n.v; return eq ? numEq(q) : op === '<>' ? (f => x => !f(x))(numEq(q)) : op === '<' ? x => typeof x === 'number' && x < q && !near(x, q) : op === '>' ? x => typeof x === 'number' && x > q && !near(x, q) : op === '<=' ? x => typeof x === 'number' && (x <= q || near(x, q)) : x => typeof x === 'number' && (x >= q || near(x, q)) }
    if (/^(true|false)$/i.test(t) && (eq || op === '<>')) { const b = /^true$/i.test(t); return eq ? x => x === b : x => x !== b }
    if (ERR[t.toUpperCase()] && (eq || op === '<>')) { const b = ERR[t.toUpperCase()]; return eq ? x => x === b : x => x !== b }
    if (eq || op === '<>') { const re = new RegExp('^' + wild(t) + '$', 'iu'), f = x => typeof x === 'string' && re.test(x); return eq ? f : x => !f(x) }
    return x => typeof x === 'string' && OPS[op](x, t)
  }

  // --- the engine ---------------------------------------------------------
  const F = Object.create(null)
  const key = (sh, r, c) => sh.id * 17179869184 + (r - 1) * 16384 + (c - 1)

  class Engine {
    constructor (book) { this.book = book; this.gen = 0; this.rebuild() }

    // --- which formula reads what ---
    rebuild () {
      d1904 = !!this.book.date1904
      this.nodes = new Map(); this.single = new Map(); this.areas = new Map(); this.recs = new Map(); this.vol = new Set(); this.dead = 0
      for (const sh of this.book.sheets) if (sh.rows) for (const [r, row] of sh.rows) for (const [c, cell] of row.cells) if (cell.f != null) this.add(sh, r, c, cell)
    }
    deps (f, sh, out, hop = 0) {
      let T; try { T = tokenise(f) } catch { return }
      T.forEach((t, i) => {
        if (t.t === 'ref' && !t.ext) for (const g of this.rngs(t, sh)) out.list.push(g)
        else if (t.t === 'name' && hop < 8) { const n = this.findName(t, sh); if (n) this.deps(n.f, n.sheet || sh, out, hop + 1) }
        else if (t.t === 'tbl') { const g = this.table(t.table, readStruct(t.inner), sh, out.r, out.c, true); if (g) out.list.push(g) }
        else if (t.t === 'fn' && /^(OFFSET|INDIRECT|RAND|RANDBETWEEN|RANDARRAY|NOW|TODAY)$/.test(t.name)) out.vol = true
        else if (t.t === 'op' && t.v === ':') out.vol = true
      })
    }
    add (sh, r, c, cell) {
      const out = { list: [], vol: false, r, c }; this.deps(cell.f, sh, out)
      const nd = { sh, r, c, cell, pre: out.list, st: 0, cyc: false, dead: false, arr: null }
      this.nodes.set(key(sh, r, c), nd)
      if (cell.arr) { const a = readArea(cell.arr); if (a) { nd.arr = { r1: a.a.r, c1: a.a.c, r2: a.b.r, c2: a.b.c }; for (let i = nd.arr.r1; i <= nd.arr.r2; i++) for (let j = nd.arr.c1; j <= nd.arr.c2; j++) this.nodes.set(key(sh, i, j), nd) } }
      if (out.vol) this.vol.add(nd)
      for (const g of out.list) {
        if (g.one) { const k = key(g.sh, g.r1, g.c1), l = this.single.get(k); l ? l.push(nd) : this.single.set(k, [nd]); continue }
        const k = g.sh.id + ':' + g.r1 + ':' + g.c1 + ':' + g.r2 + ':' + g.c2; let rec = this.recs.get(k)
        if (!rec) {
          rec = { r1: g.r1, r2: g.r2, c1: g.c1, c2: g.c2, nodes: [], gen: 0 }; this.recs.set(k, rec)
          let a = this.areas.get(g.sh.id); if (!a) this.areas.set(g.sh.id, a = { cols: new Map(), wide: [] })
          if (g.c2 - g.c1 > 40) a.wide.push(rec); else for (let x = g.c1; x <= g.c2; x++) { const l = a.cols.get(x); l ? l.push(rec) : a.cols.set(x, [rec]) }
        }
        rec.nodes.push(nd)
      }
      return nd
    }
    forget (sh, r, c) {
      const k = key(sh, r, c), nd = this.nodes.get(k); if (!nd || nd.r !== r || nd.c !== c) return
      nd.dead = true; this.vol.delete(nd); this.dead++
      if (nd.arr) for (let i = nd.arr.r1; i <= nd.arr.r2; i++) for (let j = nd.arr.c1; j <= nd.arr.c2; j++) this.nodes.delete(key(sh, i, j)); else this.nodes.delete(k)
    }
    readers (sh, r, c, hit) {
      const l = this.single.get(key(sh, r, c)); if (l) for (const n of l) if (!n.dead) hit(n)
      const a = this.areas.get(sh.id); if (!a) return
      const go = rec => { if (rec.gen === this.gen || r < rec.r1 || r > rec.r2 || c < rec.c1 || c > rec.c2) return; rec.gen = this.gen; for (const n of rec.nodes) if (!n.dead) hit(n) }
      const cols = a.cols.get(c); if (cols) cols.forEach(go); a.wide.forEach(go)
    }

    // Cells in `changes` have new content. Works out everything downstream. Returns the nodes that ran.
    edit (changes) {
      if (this.dead > 4000) { this.rebuild() } else for (const { sh, r, c } of changes) { this.forget(sh, r, c); const row = sh.rows.get(r), cell = row && row.cells.get(c); if (cell && cell.f != null) this.add(sh, r, c, cell) }
      this.gen++; const dirty = new Set(), q = []
      const hit = n => { if (dirty.has(n)) return; dirty.add(n); if (n.arr) for (let i = n.arr.r1; i <= n.arr.r2; i++) for (let j = n.arr.c1; j <= n.arr.c2; j++) q.push(n.sh, i, j); else q.push(n.sh, n.r, n.c) }
      this.vol.forEach(hit)
      for (const { sh, r, c } of changes) { const n = this.nodes.get(key(sh, r, c)); if (n) hit(n); else q.push(sh, r, c) }
      for (let i = 0; i < q.length; i += 3) this.readers(q[i], q[i + 1], q[i + 2], hit)
      this.run(dirty); return dirty
    }
    // Everything, or only formulas saved without a value.
    all (onlyMissing) {
      const start = []; for (const n of new Set(this.nodes.values())) if (!onlyMissing || n.cell.v === undefined) start.push({ sh: n.sh, r: n.r, c: n.c })
      if (start.length || this.vol.size) { this.gen++; return this.edit(start) } return new Set()
    }
    run (dirty) {
      this.dirty = dirty; this.busy = true; this.cache = new Map(); this.index = new Map(); this.deep = 0
      let mr = 1; for (const s of this.book.sheets) if (s.maxR > mr) mr = s.maxR; this.maxR = mr
      this.byCol = new Map()                                              // dirty formula rows per column, so big ranges of plain values are skipped quickly
      for (const n of dirty) { n.st = 0; n.cyc = false; const a = n.arr || { r1: n.r, r2: n.r, c1: n.c, c2: n.c }; for (let c = a.c1; c <= a.c2; c++) { const k = key(n.sh, 1, c); let l = this.byCol.get(k); if (!l) this.byCol.set(k, l = []); for (let r = a.r1; r <= a.r2; r++) l.push(r, n) } }
      try { for (const n of dirty) this.settle(n) } finally { this.busy = false; this.dirty = null; this.cache = this.index = this.byCol = null }
    }
    settle (n0) {
      const stack = [n0]
      while (stack.length) {
        const x = stack[stack.length - 1]
        if (x.st === 2) { stack.pop(); continue }
        if (x.st === 0) {
          x.st = 1; const len = stack.length
          const see = p => { if (!this.dirty.has(p) || p.st === 2) return; if (p.st === 1) x.cyc = true; else stack.push(p) }
          for (const g of x.pre) {
            if (g.one) { const p = this.nodes.get(key(g.sh, g.r1, g.c1)); if (p) see(p); continue }
            const cols = g.c2 - g.c1 > 400 ? [...this.byCol.keys()].map(k => k - key(g.sh, 1, 1) + 1).filter(c => c >= g.c1 && c <= g.c2) : null
            for (let i = 0, m = cols ? cols.length : g.c2 - g.c1 + 1; i < m; i++) { const l = this.byCol.get(key(g.sh, 1, cols ? cols[i] : g.c1 + i)); if (l) for (let j = 0; j < l.length; j += 2) if (l[j] >= g.r1 && l[j] <= g.r2) see(l[j + 1]) }
          }
          if (stack.length > len) continue
        }
        this.work(x); x.st = 2; stack.pop()
      }
    }
    work (x) {
      const cell = x.cell, was = this.saw; this.saw = false; let v, stale = null
      try {
        if (x.cyc) throw new Unsup('loop')
        if (cell.keep) throw new Unsup(cell.keep)
        v = this.ev(parse(cell.f), { sh: x.sh, r: x.r, c: x.c, arr: !!cell.arr, env: null })
        if (x.arr) return this.fill(x, v)
        v = this.one(v, x)
        if (v == null) v = 0
      } catch (e) { if (e instanceof XErr) v = e; else if (e instanceof Unsup) { stale = e.what; v = cell.v === undefined ? NAME : cell.v } else if (e instanceof Bad) { stale = 'text it cannot read'; v = cell.v === undefined ? NAME : cell.v } else if (e instanceof RangeError) { stale = 'too deep'; v = cell.v === undefined ? NAME : cell.v } else throw e } finally { if (!stale && this.saw) stale = 'input'; this.saw = was; cell.stale = stale; if (x.arr) for (let r = x.arr.r1; r <= x.arr.r2; r++) for (let c = x.arr.c1; c <= x.arr.c2; c++) { const k = x.sh.rows.get(r), q = k && k.cells.get(c); if (q) q.stale = stale } }
      if (x.arr && v instanceof XErr && !stale) this.fill(x, v); else this.put(x.sh, cell, v)
    }
    put (sh, cell, v) { if (typeof v === 'string' && v.length > 32767) v = VAL; if (Object.is(v, -0)) v = 0; if (cell.v === v) return; cell.v = v; cell.raw = null; sh.touched = true }
    fill (x, v) {
      const a = x.arr, h = a.r2 - a.r1 + 1, w = a.c2 - a.c1 + 1
      const d = v instanceof Rng || v instanceof Uni ? this.arr(v).d : v instanceof Arr ? v.d : [[v]]
      if (x.cell.cm && (d.length !== h || d[0].length !== w)) throw new Unsup('a result that changed size')
      for (let i = 0; i < h; i++) for (let j = 0; j < w; j++) {
        const rr = d.length === 1 ? 0 : i, cc = d[0].length === 1 ? 0 : j; let y = rr < d.length && cc < d[0].length ? d[rr][cc] : NA; if (y == null) y = 0
        const row = x.sh.rows.get(a.r1 + i), cell = row && row.cells.get(a.c1 + j); if (cell) this.put(x.sh, cell, y)
      }
    }
    // Works out a formula that is not in a cell: conditional formats, list sources, a preview while typing.
    probe (f, sh, r, c, arr = false) { d1904 = !!this.book.date1904; let mr = 1; for (const s of this.book.sheets) if (s.maxR > mr) mr = s.maxR; this.maxR = mr; this.crossed = false; const own = !this.cache; if (own) { this.cache = new Map(); this.index = new Map() } try { return this.ev(parse(f), { sh, r, c, arr, env: null }) } finally { if (own) this.cache = this.index = null } }

    // --- reading cells ---
    val (sh, r, c) {
      const row = sh.rows && sh.rows.get(r), cell = row && row.cells.get(c); if (!cell) return null
      if (this.busy) { const n = this.nodes.get(key(sh, r, c)); if (n && n.st !== 2 && this.dirty.has(n)) this.force(n) }
      if (cell.stale) this.saw = true
      return cell.v === undefined ? null : cell.v
    }
    force (n) { if (n.st === 1) throw new Unsup('loop'); if (++this.deep > 60) { this.deep--; throw new Unsup('too deep') } try { this.settle(n) } finally { this.deep-- } }
    // Row-major values of a range, cut at the last used row. Kept for the rest of the pass.
    flat (g) {
      const r2 = Math.min(g.r2, Math.max(this.maxR, g.r1)), w = g.c2 - g.c1 + 1, h = r2 - g.r1 + 1, k = this.cache && w * h > 32 ? key(g.sh, g.r1, g.c1) + ':' + g.r2 + ':' + g.c2 : null
      let o = k && this.cache.get(k); if (o) { if (o.saw) this.saw = true; return o }
      const was = this.saw; this.saw = false; const v = new Array(w * h).fill(null)
      if (h > g.sh.rows.size) { for (const r of [...g.sh.rows.keys()]) if (r >= g.r1 && r <= r2) this.line(g, r, v, w) } else for (let r = g.r1; r <= r2; r++) if (g.sh.rows.has(r)) this.line(g, r, v, w)
      o = { v, w, h, full: g.r2 - g.r1 + 1, saw: this.saw }; this.saw = was || this.saw; if (k) this.cache.set(k, o); return o
    }
    line (g, r, v, w) { const cells = g.sh.rows.get(r).cells, at = (r - g.r1) * w; if (w > cells.size) { for (const c of cells.keys()) if (c >= g.c1 && c <= g.c2) v[at + c - g.c1] = this.val(g.sh, r, c) } else for (let c = g.c1; c <= g.c2; c++) if (cells.has(c)) v[at + c - g.c1] = this.val(g.sh, r, c) }
    arr (v) {
      if (v instanceof Arr) return v
      if (v instanceof Uni) throw VAL
      if (v instanceof Rng) { const { v: f, w, h } = this.flat(v), d = []; for (let i = 0; i < h; i++) d.push(f.slice(i * w, i * w + w)); return new Arr(d) }
      return new Arr([[v == null ? null : v]])
    }
    one (v, x) {
      if (v instanceof Rng) {
        let r = v.r1, c = v.c1
        if (!v.one) { this.crossed = true; if (v.c1 === v.c2 && x.r >= v.r1 && x.r <= v.r2) r = x.r; else if (v.r1 === v.r2 && x.c >= v.c1 && x.c <= v.c2) c = x.c; else throw VAL }
        v = this.val(v.sh, r, c)
      } else if (v instanceof Arr) { if (v.d.length > 1 || v.d[0].length > 1) this.spilled = true; v = v.d[0][0] } else if (v instanceof Uni) throw VAL
      if (v instanceof XErr) throw v
      return v
    }
    *cells (args) { for (const a of args) { if (a instanceof Rng) { const f = this.flat(a).v; for (let i = 0; i < f.length; i++) if (f[i] != null) yield f[i] } else if (a instanceof Uni) yield * this.cells(a.list); else if (a instanceof Arr) { for (const r of a.d) for (const y of r) if (y != null) yield y } } }
    // Numbers the way SUM sees them: text and logicals inside a range are skipped, typed-in ones count.
    nums (args) {
      const o = []
      for (const a of args) if (a instanceof Rng || a instanceof Arr || a instanceof Uni) { for (const y of this.cells([a])) if (typeof y === 'number') o.push(y); else if (y instanceof XErr) throw y } else if (a !== undefined) o.push(N_(a))
      return o
    }
    lift (fn, vals, x) {
      const wide = v => v instanceof Arr || (x.arr && v instanceof Rng && !v.one)
      if (!vals.some(wide)) return fn(...vals.map(v => v === undefined ? undefined : this.one(v, x)))
      const A = vals.map(v => wide(v) ? this.arr(v).d : v === undefined ? undefined : (() => { try { return [[this.one(v, x)]] } catch (e) { if (e instanceof XErr) return [[e]]; throw e } })())
      const h = Math.max(...A.filter(Boolean).map(d => d.length)), w = Math.max(...A.filter(Boolean).map(d => d[0].length)), out = []
      for (let i = 0; i < h; i++) { const row = []; for (let j = 0; j < w; j++) { try { row.push(fn(...A.map(d => { if (!d) return undefined; const r = d.length === 1 ? 0 : i, c = d[0].length === 1 ? 0 : j; if (r >= d.length || c >= d[0].length) throw NA; const y = d[r][c]; if (y instanceof XErr) throw y; return y }))) } catch (e) { if (!(e instanceof XErr)) throw e; row.push(e) } } out.push(row) }
      return new Arr(out)
    }

    // --- references, names and tables ---
    rngs (t, sh) {
      const mk = s => new Rng(s, t.kind === 'cols' ? 1 : Math.min(t.a.r, t.b.r), t.kind === 'rows' ? 1 : Math.min(t.a.c, t.b.c), t.kind === 'cols' ? ROWS : Math.max(t.a.r, t.b.r), t.kind === 'rows' ? COLS : Math.max(t.a.c, t.b.c))
      if (t.d3) { const [p, q] = t.sheet.split(':').map(n => this.book.sheets.indexOf(this.book.sheetByName(n))); return p < 0 || q < 0 ? [] : this.book.sheets.slice(Math.min(p, q), Math.max(p, q) + 1).filter(s => s.rows).map(mk) }
      const s = t.sheet == null ? sh : this.book.sheetByName(t.sheet); return s && s.rows ? [mk(s)] : []
    }
    findName (t, sh) { const n = t.name.toLowerCase(), all = this.book.names, s = t.sheet != null ? this.book.sheetByName(t.sheet) : sh; return all.find(x => x.sheet && x.sheet === s && x.name.toLowerCase() === n) || all.find(x => !x.sheet && x.name.toLowerCase() === n) || null }
    table (name, { items, cols }, sh, r, c, forDeps) {
      const t = name ? this.book.tables.find(t => t.name.toLowerCase() === name.toLowerCase()) : this.book.tables.find(t => t.sh === sh && r >= t.r1 && r <= t.r2 && c >= t.c1 && c <= t.c2); if (!t) return null
      let c1 = t.c1, c2 = t.c2
      if (cols.length) { const ix = cols.map(n => t.cols.findIndex(x => x.toLowerCase().replace(/\s+/g, ' ') === n.toLowerCase().replace(/\s+/g, ' '))); if (ix.some(i => i < 0)) return null; c1 = t.c1 + Math.min(...ix); c2 = t.c1 + Math.max(...ix) }
      const top = t.r1 + t.head, bot = t.r2 - t.tot
      let r1 = top, r2 = bot
      if (items.has('#all')) { r1 = t.r1; r2 = t.r2 } else if (items.has('#headers') && items.has('#data')) r1 = t.r1; else if (items.has('#totals') && items.has('#data')) r2 = t.r2; else if (items.has('#headers')) { r1 = r2 = t.r1 } else if (items.has('#totals')) { if (!t.tot) return null; r1 = r2 = t.r2 } else if (items.has('#this row')) { if (!forDeps && (r < top || r > bot)) throw VAL; r1 = r2 = r }
      return new Rng(t.sh, r1, c1, r2, c2)
    }

    // --- evaluation ---
    ev (n, x) {
      switch (n.k) {
        case 'v': return n.v
        case 'e': throw n.v
        case 'miss': return null
        case 'par': return this.ev(n.a, x)
        case 'ref': { if (n.t.ext) throw new Unsup('a link to another workbook'); const l = this.rngs(n.t, x.sh); if (!l.length) throw REF; return n.t.d3 ? new Uni(l) : l[0] }
        case 'name': return this.name(n, x)
        case 'tbl': { const g = this.table(n.table, n, x.sh, x.r, x.c); if (!g) throw REF; return g }
        case 'arr': return new Arr(n.d)
        case 'uni': return new Uni(n.l.flatMap(a => { const v = this.ev(a, x); if (v instanceof Uni) return v.list; if (!(v instanceof Rng)) throw VAL; return [v] }))
        case 'rng': { const a = this.ev(n.a, x), b = this.ev(n.b, x); if (!(a instanceof Rng) || !(b instanceof Rng) || a.sh !== b.sh) throw REF; return new Rng(a.sh, Math.min(a.r1, b.r1), Math.min(a.c1, b.c1), Math.max(a.r2, b.r2), Math.max(a.c2, b.c2)) }
        case 'sect': { const a = this.ev(n.a, x), b = this.ev(n.b, x); if (!(a instanceof Rng) || !(b instanceof Rng) || a.sh !== b.sh) throw NULLE; const g = new Rng(a.sh, Math.max(a.r1, b.r1), Math.max(a.c1, b.c1), Math.min(a.r2, b.r2), Math.min(a.c2, b.c2)); if (g.r1 > g.r2 || g.c1 > g.c2) throw NULLE; return g }
        case 'spill': throw new Unsup('a spilled range')
        case 'one': return this.one(this.ev(n.a, x), x)
        case 'neg': return this.lift(a => -N_(a), [this.ev(n.a, x)], x)
        case 'pct': return this.lift(a => N_(a) / 100, [this.ev(n.a, x)], x)
        case 'bin': return this.lift(OPS[n.op], [this.ev(n.a, x), this.ev(n.b, x)], x)
        case 'fn': {
          const f = F[n.n]; if (!f) throw new Unsup(n.n)
          const c = n.args.length; if (c < f.min || c > f.max) throw new Bad(n.n + ' takes ' + (f.min === f.max ? f.min : f.max === 255 ? f.min + ' or more' : f.min + ' to ' + f.max) + ' values.')
          if (f.kind === 'l') return f.fn(this, x, n.args)
          if (f.kind === 's') return this.lift(f.fn, n.args.map(a => a.k === 'miss' ? null : this.ev(a, x)), x)
          const y = f.kind === 'a' && !x.arr ? { ...x, arr: true, plain: true } : x
          return f.fn(this, y, ...n.args.map(a => a.k === 'miss' ? undefined : this.ev(a, y)))
        }
      }
      throw new Unsup('this formula')
    }
    name (n, x) {
      for (let e = x.env; e; e = e.up) if (e.n === bare(n.t.name)) return e.v
      if (n.t.ext) throw new Unsup('a link to another workbook')
      const d = this.findName(n.t, x.sh); if (!d) throw NAME
      if ((x.hop || 0) > 8) throw new Unsup('loop')
      return this.ev(parse(shift(d.f, x.r - 1, x.c - 1)), { ...x, sh: d.sheet || x.sh, env: null, hop: (x.hop || 0) + 1 })
    }
  }

  /* --- functions ----------------------------------------------------------
     S: plain values in, one value out; applied across arrays.
     R: gets ranges whole.   A: the same, and works out its inputs as arrays.
     L: gets the formula parts and decides what to work out.                   */
  const def = kind => (names, min, max, fn) => { for (const n of names.split(' ')) F[n] = { kind, min, max, fn } }
  const S = def('s'), R = def('r'), A = def('a'), L = def('l')
  const lazy = (e, x, a) => { try { return e.ev(a, x) } catch (y) { if (y instanceof XErr) return y; throw y } }
  const scalar = (e, x, a) => { try { return e.one(e.ev(a, x), x) } catch (y) { if (y instanceof XErr) return y; throw y } }
  const isMulti = v => v instanceof Arr || (v instanceof Rng && !v.one)

  // logic
  L('IF', 1, 3, (e, x, a) => {
    const c = e.ev(a[0], x), pick = i => a[i] ? (a[i].k === 'miss' ? 0 : e.ev(a[i], x)) : i === 2 ? false : 0
    if (c instanceof Arr || (x.arr && isMulti(c))) return lift3(e, x, c, a[1] ? lazy(e, x, a[1]) : true, a[2] ? lazy(e, x, a[2]) : false)
    return B_(e.one(c, x)) ? (a[1] ? pick(1) : true) : pick(2)
  })
  const lift3 = (e, x, c, t, f) => {
    const g = v => v instanceof XErr ? [[v]] : v instanceof Rng ? (v.one ? [[e.val(v.sh, v.r1, v.c1)]] : e.arr(v).d) : v instanceof Arr ? v.d : [[v]], C = g(c), T = g(t), Q = g(f), h = Math.max(C.length, T.length, Q.length), w = Math.max(C[0].length, T[0].length, Q[0].length), out = []
    const get = (d, i, j) => { const r = d.length === 1 ? 0 : i, k = d[0].length === 1 ? 0 : j; return r < d.length && k < d[0].length ? d[r][k] : NA }
    for (let i = 0; i < h; i++) { const row = []; for (let j = 0; j < w; j++) { const q = get(C, i, j); let v; try { v = B_(q) ? get(T, i, j) : get(Q, i, j) } catch (y) { v = y } row.push(v) } out.push(row) } return new Arr(out)
  }
  const orElse = test => (e, x, a) => {
    const v = lazy(e, x, a[0])
    if (v instanceof XErr) return test(v) ? e.ev(a[1], x) : (() => { throw v })()
    if (v instanceof Arr || (x.arr && isMulti(v))) { const d = e.arr(v).d; if (!d.some(r => r.some(y => y instanceof XErr && test(y)))) return v; const alt = scalar(e, x, a[1]); return new Arr(d.map(r => r.map(y => y instanceof XErr && test(y) ? alt : y))) }
    const s = scalar(e, x, a[0]); return s instanceof XErr ? (test(s) ? e.ev(a[1], x) : (() => { throw s })()) : s == null ? 0 : s
  }
  L('IFERROR', 2, 2, orElse(() => true)); L('IFNA', 2, 2, orElse(v => v === NA))
  L('IFS', 2, 254, (e, x, a) => { for (let i = 0; i + 1 < a.length; i += 2) if (B_(e.one(e.ev(a[i], x), x))) return e.ev(a[i + 1], x); throw NA })
  L('SWITCH', 3, 254, (e, x, a) => { const v = e.one(e.ev(a[0], x), x); let i = 1; for (; i + 1 < a.length; i += 2) if (cmpv(v, e.one(e.ev(a[i], x), x)) === 0) return e.ev(a[i + 1], x); if (i < a.length) return e.ev(a[i], x); throw NA })
  L('CHOOSE', 2, 255, (e, x, a) => { const i = Math.trunc(N_(e.one(e.ev(a[0], x), x))); if (i < 1 || i >= a.length) throw VAL; return e.ev(a[i], x) })
  L('LET', 3, 253, (e, x, a) => { let env = x.env; for (let i = 0; i + 1 < a.length; i += 2) { if (a[i].k !== 'name') throw NAME; env = { n: bare(a[i].t.name), v: lazy(e, { ...x, env }, a[i + 1]), up: env } } const v = e.ev(a[a.length - 1], { ...x, env }); if (v instanceof XErr) throw v; return v })
  const bools = (e, args) => { const o = []; for (const a of args) { if (a instanceof Rng || a instanceof Arr) { for (const y of e.cells([a])) { if (y instanceof XErr) throw y; if (typeof y !== 'string') o.push(B_(y)) } } else if (a !== undefined) o.push(B_(a)) } if (!o.length) throw VAL; return o }
  R('AND', 1, 255, (e, x, ...a) => bools(e, a).every(Boolean)); R('OR', 1, 255, (e, x, ...a) => bools(e, a).some(Boolean)); R('XOR', 1, 255, (e, x, ...a) => bools(e, a).filter(Boolean).length % 2 === 1)
  S('NOT', 1, 1, a => !B_(a)); S('TRUE', 0, 0, () => true); S('FALSE', 0, 0, () => false); S('NA', 0, 0, () => { throw NA })

  // information
  const info = (n, t) => L(n, 1, 1, (e, x, a) => { const v = lazy(e, x, a[0]); if (v instanceof Arr || (x.arr && isMulti(v))) return new Arr(e.arr(v).d.map(r => r.map(t))); return t(v instanceof XErr ? v : scalar(e, x, a[0])) })
  info('ISBLANK', v => v == null); info('ISNUMBER', v => typeof v === 'number'); info('ISTEXT', v => typeof v === 'string'); info('ISNONTEXT', v => typeof v !== 'string'); info('ISLOGICAL', v => typeof v === 'boolean')
  info('ISERROR', v => v instanceof XErr); info('ISERR', v => v instanceof XErr && v !== NA); info('ISNA', v => v === NA)
  info('ERROR.TYPE', v => { const i = [NULLE, DIV, VAL, REF, NAME, NUM, NA].indexOf(v); if (i < 0) throw NA; return i + 1 }); info('TYPE', v => v instanceof XErr ? 16 : typeof v === 'string' ? 2 : typeof v === 'boolean' ? 4 : 1)
  L('ISREF', 1, 1, (e, x, a) => { const v = lazy(e, x, a[0]); return v instanceof Rng || v instanceof Uni })
  L('ISFORMULA', 1, 1, (e, x, a) => { const g = e.ev(a[0], x); if (!(g instanceof Rng)) throw VAL; return e.nodes.has(key(g.sh, g.r1, g.c1)) })
  S('ISEVEN', 1, 1, a => Math.trunc(N_(a)) % 2 === 0); S('ISODD', 1, 1, a => Math.trunc(N_(a)) % 2 !== 0); S('N', 1, 1, a => typeof a === 'number' ? a : typeof a === 'boolean' ? +a : 0); S('T', 1, 1, a => typeof a === 'string' ? a : '')

  // arithmetic
  const sum = l => { let s = 0, c = 0; for (const n of l) { const t = s + n; c += Math.abs(s) >= Math.abs(n) ? (s - t) + n : (n - t) + s; s = t } return fin(s + c) }
  const mean = l => { if (!l.length) throw DIV; return sum(l) / l.length }
  const rnd = (n, d, f) => { d = Math.trunc(d); const p = 10 ** Math.abs(d), y = d >= 0 ? n * p : n / p; if (!Number.isFinite(y)) return n; const z = f(+Math.abs(y).toPrecision(15)) * Math.sign(n); return d >= 0 ? z / p : z * p }
  R('SUM', 1, 255, (e, x, ...a) => sum(e.nums(a))); R('PRODUCT', 1, 255, (e, x, ...a) => { const l = e.nums(a); return l.length ? fin(l.reduce((p, n) => p * n, 1)) : 0 }); R('SUMSQ', 1, 255, (e, x, ...a) => sum(e.nums(a).map(n => n * n)))
  A('SUMPRODUCT', 1, 255, (e, x, ...a) => { const d = a.map(v => e.arr(v).d), h = d[0].length, w = d[0][0].length; if (d.some(m => m.length !== h || m[0].length !== w)) throw VAL; const l = []; for (let i = 0; i < h; i++) for (let j = 0; j < w; j++) { let p = 1; for (const m of d) { const y = m[i][j]; if (y instanceof XErr) throw y; p *= typeof y === 'number' ? y : 0 } l.push(p) } return sum(l) })
  const S1 = (n, f) => S(n, 1, 1, a => fin(f(N_(a))))
  S1('ABS', Math.abs); S1('INT', n => Math.floor(+n.toPrecision(15))); S1('SIGN', Math.sign); S1('EXP', Math.exp); S1('SQRT', Math.sqrt); S1('SQRTPI', n => Math.sqrt(n * Math.PI)); S1('LN', n => { if (n <= 0) throw NUM; return Math.log(n) }); S1('LOG10', n => { if (n <= 0) throw NUM; return Math.log10(n) })
  S('LOG', 1, 2, (a, b) => { const n = N_(a), k = b === undefined ? 10 : N_(b); if (n <= 0 || k <= 0) throw NUM; if (k === 1) throw DIV; return k === 10 ? Math.log10(n) : k === 2 ? Math.log2(n) : Math.log(n) / Math.log(k) })
  S('PI', 0, 0, () => Math.PI); for (const n of ['SIN', 'COS', 'TAN', 'ASIN', 'ACOS', 'ATAN', 'SINH', 'COSH', 'TANH', 'ASINH', 'ACOSH', 'ATANH']) S1(n, Math[n.toLowerCase()]); S('ATAN2', 2, 2, (a, b) => { const p = N_(a), q = N_(b); if (!p && !q) throw DIV; return Math.atan2(q, p) }); S1('DEGREES', n => n * 180 / Math.PI); S1('RADIANS', n => n * Math.PI / 180)
  S('ROUND', 2, 2, (a, b) => rnd(N_(a), N_(b), n => Math.floor(n + .5))); S('ROUNDDOWN', 2, 2, (a, b) => rnd(N_(a), N_(b), Math.floor)); S('TRUNC', 1, 2, (a, b) => rnd(N_(a), b === undefined ? 0 : N_(b), Math.floor)); S('ROUNDUP', 2, 2, (a, b) => rnd(N_(a), N_(b), Math.ceil))
  const step = f => (n, s) => { if (!s) return 0; return +(f(+(n / s).toPrecision(14)) * s).toPrecision(15) }
  S('MROUND', 2, 2, (a, b) => { const n = N_(a), m = N_(b); if (n * m < 0) throw NUM; return step(q => Math.floor(Math.abs(q) + .5) * Math.sign(q))(n, m) })
  S('CEILING', 2, 2, (a, b) => { const n = N_(a), s = N_(b); if (n > 0 && s < 0) throw NUM; return step(Math.ceil)(n, s) }); S('FLOOR', 2, 2, (a, b) => { const n = N_(a), s = N_(b); if (n > 0 && s < 0) throw NUM; if (!s && n) throw DIV; return step(Math.floor)(n, s) })
  S('CEILING.MATH', 1, 3, (a, b, m) => { const n = N_(a), s = Math.abs(b == null ? 1 : N_(b)); return step(n < 0 && m ? Math.floor : Math.ceil)(n, s) }); S('FLOOR.MATH', 1, 3, (a, b, m) => { const n = N_(a), s = Math.abs(b == null ? 1 : N_(b)); return step(n < 0 && m ? Math.ceil : Math.floor)(n, s) })
  S('CEILING.PRECISE ISO.CEILING', 1, 2, (a, b) => step(Math.ceil)(N_(a), Math.abs(b == null ? 1 : N_(b)))); S('FLOOR.PRECISE', 1, 2, (a, b) => step(Math.floor)(N_(a), Math.abs(b == null ? 1 : N_(b))))
  S('MOD', 2, 2, (a, b) => { const n = N_(a), d = N_(b); if (!d) throw DIV; const q = +(n / d).toPrecision(15); return addsub(n, -d * Math.floor(q)) }); S('QUOTIENT', 2, 2, (a, b) => { const d = N_(b); if (!d) throw DIV; return Math.trunc(N_(a) / d) }); S('POWER', 2, 2, OPS['^'])
  S1('EVEN', n => Math.sign(n) * Math.ceil(Math.abs(n) / 2) * 2); S1('ODD', n => n === 0 ? 1 : Math.sign(n) * (Math.ceil((Math.abs(n) - 1) / 2) * 2 + 1) || Math.sign(n))
  const fact = n => { n = Math.trunc(n); if (n < 0) throw NUM; let r = 1; for (let i = 2; i <= n; i++) r *= i; return r }, comb = (n, k) => { n = Math.trunc(n); k = Math.trunc(k); if (n < 0 || k < 0 || k > n) throw NUM; let r = 1; k = Math.min(k, n - k); for (let i = 1; i <= k; i++) r = r * (n - k + i) / i; return Math.round(r) }
  S1('FACT', fact); S1('FACTDOUBLE', n => { n = Math.trunc(n); let r = 1; for (; n > 1; n -= 2) r *= n; return r }); S('COMBIN', 2, 2, (a, b) => fin(comb(N_(a), N_(b)))); S('PERMUT', 2, 2, (a, b) => { const n = Math.trunc(N_(a)), k = Math.trunc(N_(b)); if (k < 0 || k > n) throw NUM; let r = 1; for (let i = 0; i < k; i++) r *= n - i; return fin(r) })
  const gcd = (a, b) => { while (b) [a, b] = [b, a % b]; return a }; const ints = l => l.map(n => { n = Math.trunc(n); if (n < 0) throw NUM; return n })
  R('GCD', 1, 255, (e, x, ...a) => ints(e.nums(a)).reduce(gcd, 0)); R('LCM', 1, 255, (e, x, ...a) => ints(e.nums(a)).reduce((p, q) => p && q ? p / gcd(p, q) * q : 0, 1))
  const rand = () => { const b = crypto.getRandomValues(new Uint32Array(2)); return (b[0] * 2097152 + (b[1] >>> 11)) / 9007199254740992 }
  S('RAND', 0, 0, rand); S('RANDBETWEEN', 2, 2, (a, b) => { const lo = Math.ceil(N_(a)), hi = Math.floor(N_(b)); if (hi < lo) throw NUM; return lo + Math.floor(rand() * (hi - lo + 1)) })
  A('SEQUENCE', 1, 4, (e, x, r, c, s, st) => { const g = (v, d) => v === undefined ? d : N_(e.one(v, x)), h = Math.trunc(g(r, 1)), w = Math.trunc(g(c, 1)), a = g(s, 1), k = g(st, 1); if (h < 1 || w < 1 || h * w > 1e6) throw VAL; return new Arr(Array.from({ length: h }, (_, i) => Array.from({ length: w }, (_, j) => a + (i * w + j) * k))) })
  A('TRANSPOSE', 1, 1, (e, x, a) => { const d = e.arr(a).d; return new Arr(d[0].map((_, j) => d.map(r => r[j]))) })
  A('MMULT', 2, 2, (e, x, a, b) => { const p = e.arr(a).d, q = e.arr(b).d; if (p[0].length !== q.length) throw VAL; return new Arr(p.map(r => q[0].map((_, j) => sum(r.map((v, k) => { if (typeof v !== 'number' || typeof q[k][j] !== 'number') throw VAL; return v * q[k][j] }))))) })
  S('BASE', 2, 3, (a, b, m) => Math.trunc(N_(a)).toString(N_(b)).toUpperCase().padStart(m === undefined ? 0 : N_(m), '0')); S('DECIMAL', 2, 2, (a, b) => { const v = parseInt(T_(a), N_(b)); if (Number.isNaN(v)) throw NUM; return v })

  // counting and statistics
  L('COUNT', 1, 255, (e, x, a) => { let n = 0; for (const q of a) { const v = lazy(e, x, q); if (v instanceof Rng || v instanceof Arr || v instanceof Uni) { for (const y of e.cells([v])) if (typeof y === 'number') n++ } else if (typeof v === 'number' || typeof v === 'boolean' || (typeof v === 'string' && readNumber(v))) n++ } return n })
  L('COUNTA', 1, 255, (e, x, a) => { let n = 0; for (const q of a) { const v = lazy(e, x, q); if (v instanceof Rng || v instanceof Arr || v instanceof Uni) { for (const _ of e.cells([v])) n++ } else n++ } return n })
  R('COUNTBLANK', 1, 1, (e, x, a) => { if (!(a instanceof Rng)) throw VAL; let n = (a.r2 - a.r1 + 1) * (a.c2 - a.c1 + 1); for (const y of e.cells([a])) if (y !== '') n--; return n })
  R('AVERAGE', 1, 255, (e, x, ...a) => mean(e.nums(a)))
  const numsA = (e, a) => { const o = []; for (const v of a) if (v instanceof Rng || v instanceof Arr) { for (const y of e.cells([v])) { if (y instanceof XErr) throw y; o.push(typeof y === 'string' ? 0 : +y) } } else o.push(N_(v)); return o }
  R('AVERAGEA', 1, 255, (e, x, ...a) => mean(numsA(e, a))); R('MAXA', 1, 255, (e, x, ...a) => Math.max(0, ...numsA(e, a))); R('MINA', 1, 255, (e, x, ...a) => { const l = numsA(e, a); return l.length ? lo(l) : 0 })
  const hi = l => { let m = -Infinity; for (const n of l) if (n > m) m = n; return m }, lo = l => { let m = Infinity; for (const n of l) if (n < m) m = n; return m }
  R('MAX', 1, 255, (e, x, ...a) => { const l = e.nums(a); return l.length ? hi(l) : 0 }); R('MIN', 1, 255, (e, x, ...a) => { const l = e.nums(a); return l.length ? lo(l) : 0 })
  const asc = l => l.sort((a, b) => a - b), pctl = (l, p) => { if (!l.length || p < 0 || p > 1) throw NUM; asc(l); const k = p * (l.length - 1), i = Math.floor(k); return i + 1 < l.length ? l[i] + (k - i) * (l[i + 1] - l[i]) : l[i] }, pctx = (l, p) => { asc(l); const k = p * (l.length + 1), i = Math.floor(k); if (i < 1 || i > l.length || p <= 0 || p >= 1 || (i === l.length && k > i)) throw NUM; return i < l.length ? l[i - 1] + (k - i) * (l[i] - l[i - 1]) : l[i - 1] }
  R('MEDIAN', 1, 255, (e, x, ...a) => pctl(e.nums(a), .5))
  R('MODE MODE.SNGL', 1, 255, (e, x, ...a) => { const m = new Map(); let best = null, n = 1; for (const v of e.nums(a)) { m.set(v, (m.get(v) || 0) + 1) } for (const [v, k] of m) if (k > n) { n = k; best = v } if (best == null) throw NA; return best })
  const dev = l => { const m = mean(l); return sum(l.map(n => (n - m) ** 2)) }, vs = l => { if (l.length < 2) throw DIV; return dev(l) / (l.length - 1) }, vp = l => dev(l) / (l.length || (() => { throw DIV })())
  R('VAR VAR.S', 1, 255, (e, x, ...a) => vs(e.nums(a))); R('VARP VAR.P', 1, 255, (e, x, ...a) => vp(e.nums(a))); R('STDEV STDEV.S', 1, 255, (e, x, ...a) => Math.sqrt(vs(e.nums(a)))); R('STDEVP STDEV.P', 1, 255, (e, x, ...a) => Math.sqrt(vp(e.nums(a)))); R('DEVSQ', 1, 255, (e, x, ...a) => dev(e.nums(a))); R('AVEDEV', 1, 255, (e, x, ...a) => { const l = e.nums(a), m = mean(l); return mean(l.map(n => Math.abs(n - m))) })
  R('GEOMEAN', 1, 255, (e, x, ...a) => { const l = e.nums(a); if (l.some(n => n <= 0)) throw NUM; return Math.exp(mean(l.map(Math.log))) }); R('HARMEAN', 1, 255, (e, x, ...a) => { const l = e.nums(a); if (l.some(n => n <= 0)) throw NUM; return l.length / sum(l.map(n => 1 / n)) })
  const kth = big => (e, x, a, k) => e.lift(q => { const l = asc(e.nums([a])), i = Math.ceil(N_(q)); if (i < 1 || i > l.length) throw NUM; return big ? l[l.length - i] : l[i - 1] }, [k], x)
  R('LARGE', 2, 2, kth(true)); R('SMALL', 2, 2, kth(false))
  R('PERCENTILE PERCENTILE.INC', 2, 2, (e, x, a, p) => e.lift(q => pctl(e.nums([a]), N_(q)), [p], x)); R('PERCENTILE.EXC', 2, 2, (e, x, a, p) => pctx(e.nums([a]), N_(e.one(p, x)))); R('QUARTILE QUARTILE.INC', 2, 2, (e, x, a, p) => pctl(e.nums([a]), Math.trunc(N_(e.one(p, x))) / 4)); R('QUARTILE.EXC', 2, 2, (e, x, a, p) => pctx(e.nums([a]), Math.trunc(N_(e.one(p, x))) / 4))
  R('RANK RANK.EQ', 2, 3, (e, x, v, a, o) => { const n = N_(e.one(v, x)), l = e.nums([a]), up = o !== undefined && B_(e.one(o, x)); if (!l.includes(n)) throw NA; return 1 + l.filter(y => up ? y < n : y > n).length }); R('RANK.AVG', 2, 3, (e, x, v, a, o) => { const n = N_(e.one(v, x)), l = e.nums([a]), up = o !== undefined && B_(e.one(o, x)), t = l.filter(y => y === n).length; if (!t) throw NA; return l.filter(y => up ? y < n : y > n).length + (t + 1) / 2 })
  R('PERCENTRANK PERCENTRANK.INC', 2, 3, (e, x, a, v, s) => { const l = asc(e.nums([a])), n = N_(e.one(v, x)), d = s === undefined ? 3 : N_(e.one(s, x)); if (!l.length || n < l[0] || n > l[l.length - 1]) throw NA; let i = l.findIndex(y => y >= n); const p = l[i] === n ? i : i - 1 + (n - l[i - 1]) / (l[i] - l[i - 1]); return rnd(p / (l.length - 1), d, Math.floor) })
  const pairs = (e, a, b) => { const p = e.arr(a).d.flat(), q = e.arr(b).d.flat(); if (p.length !== q.length) throw NA; const X = [], Y = []; p.forEach((v, i) => { const w = q[i]; if (v instanceof XErr) throw v; if (w instanceof XErr) throw w; if (typeof v === 'number' && typeof w === 'number') { X.push(v); Y.push(w) } }); if (!X.length) throw DIV; const mx = mean(X), my = mean(Y); return { X, Y, mx, my, xy: sum(X.map((v, i) => (v - mx) * (Y[i] - my))), xx: sum(X.map(v => (v - mx) ** 2)), yy: sum(Y.map(v => (v - my) ** 2)), n: X.length } }
  const nz = n => { if (!n) throw DIV; return n }
  R('CORREL PEARSON', 2, 2, (e, x, a, b) => { const p = pairs(e, a, b); return p.xy / nz(Math.sqrt(p.xx * p.yy)) }); R('RSQ', 2, 2, (e, x, a, b) => { const p = pairs(e, a, b); return p.xy ** 2 / nz(p.xx * p.yy) }); R('SLOPE', 2, 2, (e, x, y, a) => { const p = pairs(e, a, y); return p.xy / nz(p.xx) }); R('INTERCEPT', 2, 2, (e, x, y, a) => { const p = pairs(e, a, y); return p.my - p.xy / nz(p.xx) * p.mx })
  R('FORECAST FORECAST.LINEAR', 3, 3, (e, x, v, y, a) => { const p = pairs(e, a, y), n = N_(e.one(v, x)); return p.my + p.xy / nz(p.xx) * (n - p.mx) }); R('COVAR COVARIANCE.P', 2, 2, (e, x, a, b) => { const p = pairs(e, a, b); return p.xy / p.n }); R('COVARIANCE.S', 2, 2, (e, x, a, b) => { const p = pairs(e, a, b); return p.xy / nz(p.n - 1) })
  // Normal distribution: erfc by continued fraction and series, inverse by Acklam's method with one Halley step.
  const phi = z => Math.exp(-z * z / 2) / Math.sqrt(2 * Math.PI)
  const Phi = z => { const a = Math.abs(z); let p; if (a > 38) p = 0; else if (a < 5) { let s = a, t = a; for (let i = 1; Math.abs(t) > 1e-17 * s && i < 300; i++) { t *= a * a / (2 * i + 1); s += t } p = .5 - s * phi(a) } else { let f = a; for (let i = 60; i > 0; i--) f = a + i / f; p = phi(a) / f } return z > 0 ? 1 - p : p }
  const PhiInv = p => { if (p <= 0 || p >= 1) throw NUM; const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239], b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572], c = [-.007784894002430293, -.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783], d = [.007784695709041462, .3224671290700398, 2.445134137142996, 3.754408661907416]; let z; const q = p < .5 ? p : 1 - p; if (q < .02425) { const t = Math.sqrt(-2 * Math.log(q)); z = (((((c[0] * t + c[1]) * t + c[2]) * t + c[3]) * t + c[4]) * t + c[5]) / ((((d[0] * t + d[1]) * t + d[2]) * t + d[3]) * t + 1); if (p > .5) z = -z } else { const t = p - .5, r = t * t; z = (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * t / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1) } for (let i = 0; i < 2; i++) { const u = (Phi(z) - p) / phi(z); z -= u / (1 + z * u / 2) } return z }
  S('NORM.S.DIST', 2, 2, (z, c) => B_(c) ? Phi(N_(z)) : phi(N_(z))); S('NORMSDIST', 1, 1, z => Phi(N_(z))); S('NORM.S.INV NORMSINV', 1, 1, p => PhiInv(N_(p))); S('NORM.DIST NORMDIST', 4, 4, (v, m, s, c) => { const d = N_(s); if (d <= 0) throw NUM; const z = (N_(v) - N_(m)) / d; return B_(c) ? Phi(z) : phi(z) / d }); S('NORM.INV NORMINV', 3, 3, (p, m, s) => { const d = N_(s); if (d <= 0) throw NUM; return N_(m) + d * PhiInv(N_(p)) }); S('STANDARDIZE', 3, 3, (v, m, s) => { const d = N_(s); if (d <= 0) throw NUM; return (N_(v) - N_(m)) / d })

  // conditional sums
  const meet = (e, x, pairsIn) => {                                      // offsets where every condition holds
    const C = []; for (let i = 0; i < pairsIn.length; i += 2) { const g = pairsIn[i]; if (!(g instanceof Rng)) throw VAL; const f = e.flat(g); let cv; try { cv = e.one(pairsIn[i + 1], x) } catch (y) { if (!(y instanceof XErr)) throw y; cv = y } C.push({ g, v: f.v, w: f.w, h: f.h, full: f.full, t: criterion(cv) }) }
    const { w, full } = C[0]; if (C.some(c => c.w !== w || c.full !== full)) throw VAL
    const n = Math.min(...C.map(c => c.v.length)), hit = []; next: for (let i = 0; i < n; i++) { for (const c of C) if (!c.t(c.v[i])) continue next; hit.push(i) }
    return { hit, w, full, rest: C.every(c => c.t(null)) ? full * w - n : 0 }
  }
  const critArr = (e, x, a, f) => { const i = a.findIndex((v, k) => k % 2 === 1 && (v instanceof Arr || (x.arr && isMulti(v)))); if (i < 0) return f(a); return new Arr(e.arr(a[i]).d.map(r => r.map(v => { try { return f(a.map((q, k) => k === i ? v : q)) } catch (y) { if (y instanceof XErr) return y; throw y } }))) }
  R('COUNTIF COUNTIFS', 2, 254, (e, x, ...a) => critArr(e, x, a, a => { const m = meet(e, x, a); return m.hit.length + m.rest }))
  const like = (g, w, full) => { if (!(g instanceof Rng)) throw VAL; return new Rng(g.sh, g.r1, g.c1, Math.min(ROWS, g.r1 + full - 1), Math.min(COLS, g.c1 + w - 1)) }
  const picked = (e, x, g, a, strict) => { const m = meet(e, x, a); if (strict && (g.r2 - g.r1 + 1 !== m.full || g.c2 - g.c1 + 1 !== m.w)) throw VAL; const v = e.flat(like(g, m.w, m.full)).v, o = []; for (const i of m.hit) { const y = v[i]; if (y instanceof XErr) throw y; if (typeof y === 'number') o.push(y) } return o }
  R('SUMIF', 2, 3, (e, x, r, c, s) => critArr(e, x, [r, c], a => sum(picked(e, x, s === undefined ? r : s, a)))); R('AVERAGEIF', 2, 3, (e, x, r, c, s) => critArr(e, x, [r, c], a => mean(picked(e, x, s === undefined ? r : s, a))))
  const ifs = f => (e, x, s, ...a) => critArr(e, x, a, a => f(picked(e, x, s, a, true)))
  R('SUMIFS', 3, 255, ifs(sum)); R('AVERAGEIFS', 3, 255, ifs(mean)); R('MAXIFS', 3, 255, ifs(l => l.length ? hi(l) : 0)); R('MINIFS', 3, 255, ifs(l => l.length ? lo(l) : 0))
  const AGG = { 1: mean, 2: (l, a) => l.length, 3: (l, a) => a.length, 4: l => l.length ? hi(l) : 0, 5: l => l.length ? lo(l) : 0, 6: l => l.length ? fin(l.reduce((p, n) => p * n, 1)) : 0, 7: l => Math.sqrt(vs(l)), 8: l => Math.sqrt(vp(l)), 9: sum, 10: vs, 11: vp, 12: l => pctl(l, .5) }
  const visible = (e, gs, skipHidden, skipErr, skipSub) => { const nums = [], all = []; for (const g of gs) { if (!(g instanceof Rng)) throw VAL; const filt = g.sh.filtered; for (const [r, row] of [...g.sh.rows].sort((a, b) => a[0] - b[0])) { if (r < g.r1 || r > g.r2) continue; if (row.hidden && (skipHidden || (filt && r > filt.r1 && r <= filt.r2))) continue; for (const [c, cell] of row.cells) { if (c < g.c1 || c > g.c2) continue; if (skipSub && cell.f != null && /\b(SUBTOTAL|AGGREGATE)\(/i.test(cell.f)) continue; const v = e.val(g.sh, r, c); if (v == null) continue; if (v instanceof XErr) { if (skipErr) continue; throw v } all.push(v); if (typeof v === 'number') nums.push(v) } } } return [nums, all] }
  R('SUBTOTAL', 2, 255, (e, x, n, ...g) => { let k = Math.trunc(N_(e.one(n, x))); const hid = k > 100; if (hid) k -= 100; if (k < 1 || k > 11) throw VAL; return AGG[k](...visible(e, g, hid, k === 3, true)) })
  R('AGGREGATE', 3, 255, (e, x, n, o, ...g) => { const k = Math.trunc(N_(e.one(n, x))), q = Math.trunc(N_(e.one(o, x))), hid = [1, 3, 5, 7].includes(q), er = [2, 3, 6, 7].includes(q), sub = q < 4; if (k < 1 || k > 19 || q < 0 || q > 7) throw VAL; if (k <= 12) return AGG[k](...visible(e, g, hid, er, sub)); if (!(g[0] instanceof Rng)) throw new Unsup('AGGREGATE over an array'); const [l] = visible(e, [g[0]], hid, er, sub), p = N_(e.one(g[1], x)); if (k === 14 || k === 15) { asc(l); const i = Math.ceil(p); if (i < 1 || i > l.length) throw NUM; return k === 14 ? l[l.length - i] : l[i - 1] } if (k === 16) return pctl(l, p); if (k === 17) return pctl(l, Math.trunc(p) / 4); throw new Unsup('AGGREGATE ' + k) })

  // lookup
  const own = (e, x, v) => x.plain && v instanceof Rng ? e.one(v, x) : v           // the looked-up value of an ordinary formula is one cell
  const vecOf = (e, v) => { if (v instanceof Rng) { if (v.r1 !== v.r2 && v.c1 !== v.c2) throw NA; return e.flat(v).v } const d = e.arr(v).d; if (d.length > 1 && d[0].length > 1) throw NA; return d.length > 1 ? d.map(r => r[0]) : d[0] }
  const firstEq = (e, v, list, tag) => {                                // exact match, through an index when the list is long
    if (typeof v === 'string' && hasWild(v)) { const re = new RegExp('^' + wild(v) + '$', 'iu'); return list.findIndex(y => typeof y === 'string' && re.test(y)) }
    if (typeof v === 'string') v = v.replace(/~([*?~])/g, '$1')
    if (list.length < 40 || !e.index) return list.findIndex(y => y != null && !(y instanceof XErr) && rank(y) === rank(v) && cmpv(y, v) === 0)
    let m = e.index.get(tag || list); if (!m) { m = new Map(); list.forEach((y, i) => { if (y == null || y instanceof XErr) return; const k = typeof y === 'string' ? 's' + y.toLowerCase() : typeof y === 'number' ? +y.toPrecision(15) : y; if (!m.has(k)) m.set(k, i) }); e.index.set(tag || list, m) }
    const i = m.get(typeof v === 'string' ? 's' + v.toLowerCase() : typeof v === 'number' ? +v.toPrecision(15) : v); return i === undefined ? -1 : i
  }
  const lastLE = (v, list) => { let lo = 0, hi = list.length - 1, at = -1; while (lo <= hi) { let m = (lo + hi) >> 1, k = m; while (k <= hi && (list[k] == null || list[k] instanceof XErr || rank(list[k]) !== rank(v))) k++; if (k > hi) { hi = m - 1; continue } if (cmpv(list[k], v) <= 0) { at = k; lo = k + 1 } else hi = m - 1 } return at }
  const look = down => (e, x, v, t, n, near_) => e.lift((q, k) => {
    if (q == null) q = 0; const d = t instanceof Rng ? null : e.arr(t).d, i = Math.trunc(N_(k)) - 1, wid = d ? (down ? d[0].length : d.length) : down ? t.c2 - t.c1 + 1 : t.r2 - t.r1 + 1; if (i < 0) throw VAL; if (i >= wid) throw REF
    const list = d ? (down ? d.map(r => r[0]) : d[0]) : vecOf(e, down ? new Rng(t.sh, t.r1, t.c1, t.r2, t.c1) : new Rng(t.sh, t.r1, t.c1, t.r1, t.c2))
    const at = near_ === undefined || B_(e.one(near_, x)) ? lastLE(q, list) : firstEq(e, q, list, t instanceof Rng ? 'x' + key(t.sh, t.r1, t.c1) + ':' + t.r2 + (down ? 'v' : 'h') : null); if (at < 0) throw NA
    const y = d ? (down ? d[at][i] : d[i][at]) : down ? e.val(t.sh, t.r1 + at, t.c1 + i) : e.val(t.sh, t.r1 + i, t.c1 + at); if (y instanceof XErr) throw y; return y == null ? 0 : y
  }, [v, n], x)
  R('VLOOKUP', 3, 4, look(true)); R('HLOOKUP', 3, 4, look(false))
  const matchAt = (e, x, v, list, mode) => { if (v == null) v = 0; if (mode === 0) return firstEq(e, v, list); if (mode === 1) return lastLE(v, list); let at = -1; for (let i = 0; i < list.length; i++) { if (list[i] == null || list[i] instanceof XErr || rank(list[i]) !== rank(v)) continue; if (cmpv(list[i], v) >= 0) at = i; else break } return at }
  A('MATCH', 2, 3, (e, x, v, l, m) => { const list = vecOf(e, l), k = m === undefined ? 1 : Math.sign(N_(e.one(m, x))); return e.lift(q => { const i = matchAt(e, x, q, list, k); if (i < 0) throw NA; return i + 1 }, [own(e, x, v)], x) })
  const xfind = (e, v, list, mode, dir) => {
    if (v == null) v = ''
    if (mode === 2) { const re = new RegExp('^' + wild(T_(v)) + '$', 'iu'), t = y => typeof y === 'string' && re.test(y); return dir < 0 ? list.findLastIndex(t) : list.findIndex(t) }
    const eq = y => (v === '' ? y == null || y === '' : y != null) && !(y instanceof XErr) && (v === '' || (rank(y) === rank(v) && cmpv(y, v) === 0)); let i = dir < 0 ? list.findLastIndex(eq) : v !== '' && !(typeof v === 'string' && /[*?~]/.test(v)) ? firstEq(e, v, list) : list.findIndex(eq); if (i >= 0 || !mode) return i
    let best = -1; list.forEach((y, k) => { if (y == null || y instanceof XErr || rank(y) !== rank(v)) return; const c = cmpv(y, v); if (mode < 0 ? c < 0 : c > 0) if (best < 0 || (mode < 0 ? cmpv(y, list[best]) > 0 : cmpv(y, list[best]) < 0)) best = k }); return best
  }
  A('XMATCH', 2, 4, (e, x, v, l, m, s) => { const list = vecOf(e, l), k = m === undefined ? 0 : N_(e.one(m, x)), d = s === undefined ? 1 : N_(e.one(s, x)); return e.lift(q => { const i = xfind(e, q, list, k, d); if (i < 0) throw NA; return i + 1 }, [own(e, x, v)], x) })
  L('XLOOKUP', 3, 6, (e, x, a) => {
    const y = { ...x, arr: true }, v = e.ev(a[0], x), l = e.ev(a[1], y), t = e.ev(a[2], y), opt = (i, d) => a[i] && a[i].k !== 'miss' ? N_(e.one(e.ev(a[i], x), x)) : d, list = vecOf(e, l), down = l instanceof Rng ? l.c1 === l.c2 : e.arr(l).d.length > 1, mode = opt(4, 0), dir = opt(5, 1), none = () => { if (a[3] && a[3].k !== 'miss') return e.ev(a[3], x); throw NA }
    const pick = i => t instanceof Rng ? (down ? new Rng(t.sh, t.r1 + i, t.c1, t.r1 + i, t.c2) : new Rng(t.sh, t.r1, t.c1 + i, t.r2, t.c1 + i)) : new Arr(down ? [e.arr(t).d[i]] : e.arr(t).d.map(r => [r[i]]))
    if (v instanceof Arr || (x.arr && isMulti(v))) return e.lift(q => { const i = xfind(e, q, list, mode, dir); return i < 0 ? e.one(none(), x) : e.one(pick(i), x) }, [v], x)
    const i = xfind(e, e.one(v, x), list, mode, dir); return i < 0 ? none() : pick(i)
  })
  A('LOOKUP', 2, 3, (e, x, v, l, r) => { let list, res; if (r === undefined && (l instanceof Rng ? l.c1 !== l.c2 && l.r1 !== l.r2 : e.arr(l).d.length > 1 && e.arr(l).d[0].length > 1)) { const d = e.arr(l).d; if (d[0].length > d.length) { list = d[0]; res = d[d.length - 1] } else { list = d.map(q => q[0]); res = d.map(q => q[q.length - 1]) } } else { list = vecOf(e, l); res = r === undefined ? list : vecOf(e, r) } return e.lift(q => { const i = lastLE(q == null ? 0 : q, list); if (i < 0) throw NA; const y = res[i]; if (y instanceof XErr) throw y; return y == null ? 0 : y }, [own(e, x, v)], x) })
  L('SINGLE', 1, 1, (e, x, a) => e.one(e.ev(a[0], x), x))
  L('INDEX', 2, 4, (e, x, a) => {
    let t = e.ev(a[0], { ...x, arr: true }); const g = i => a[i] && a[i].k !== 'miss' ? Math.trunc(N_(e.one(e.ev(a[i], x), x))) : 0
    if (t instanceof Uni) { t = t.list[(g(3) || 1) - 1]; if (!t) throw REF } if (!(t instanceof Rng)) t = e.arr(t)
    const h = t instanceof Rng ? t.r2 - t.r1 + 1 : t.d.length, w = t instanceof Rng ? t.c2 - t.c1 + 1 : t.d[0].length; let r = g(1), c = g(2); if (a.length === 2 && h === 1) { c = r; r = 1 } if (r < 0 || c < 0) throw VAL; if (r > h || c > w) throw REF
    if (t instanceof Rng) return new Rng(t.sh, r ? t.r1 + r - 1 : t.r1, c ? t.c1 + c - 1 : t.c1, r ? t.r1 + r - 1 : t.r2, c ? t.c1 + c - 1 : t.c2)
    if (r && c) { const y = t.d[r - 1][c - 1]; if (y instanceof XErr) throw y; return y } return new Arr((r ? [t.d[r - 1]] : t.d).map(q => c ? [q[c - 1]] : q))
  })
  R('OFFSET', 3, 5, (e, x, g, dr, dc, h, w) => { if (!(g instanceof Rng)) throw VAL; const n = (v, d) => v === undefined ? d : Math.trunc(N_(e.one(v, x))), r = g.r1 + n(dr, 0), c = g.c1 + n(dc, 0), H = n(h, g.r2 - g.r1 + 1), W = n(w, g.c2 - g.c1 + 1); if (!H || !W) throw REF; const r1 = H > 0 ? r : r + H + 1, c1 = W > 0 ? c : c + W + 1, r2 = r1 + Math.abs(H) - 1, c2 = c1 + Math.abs(W) - 1; if (r1 < 1 || c1 < 1 || r2 > ROWS || c2 > COLS) throw REF; return new Rng(g.sh, r1, c1, r2, c2) })
  R('INDIRECT', 1, 2, (e, x, t, m) => { if (m !== undefined && !B_(e.one(m, x))) throw new Unsup('INDIRECT with R1C1'); let a; try { a = parse(T_(e.one(t, x)).trim()) } catch (y) { if (y instanceof Bad) throw REF; throw y } if (a.k === 'par') a = a.a; if (!['ref', 'name', 'tbl'].includes(a.k)) throw REF; const v = e.ev(a, x); if (!(v instanceof Rng)) throw REF; return v })
  const rc = (n, f, g) => L(n, 0, 1, (e, x, a) => { if (!a.length) return n === 'ROW' ? x.r : x.c; const v = e.ev(a[0], x); if (!(v instanceof Rng)) throw VAL; const one = n === 'ROW' ? v.r1 : v.c1, len = n === 'ROW' ? Math.min(v.r2, 200000) - v.r1 : v.c2 - v.c1; if (!len || !x.arr) return one; const l = Array.from({ length: len + 1 }, (_, i) => one + i); return new Arr(n === 'ROW' ? l.map(q => [q]) : [l]) }); rc('ROW'); rc('COLUMN')
  A('ROWS', 1, 1, (e, x, a) => a instanceof Rng ? a.r2 - a.r1 + 1 : e.arr(a).d.length); A('COLUMNS', 1, 1, (e, x, a) => a instanceof Rng ? a.c2 - a.c1 + 1 : e.arr(a).d[0].length)
  S('ADDRESS', 2, 5, (r, c, m, a, s) => { const R1 = Math.trunc(N_(r)), C1 = Math.trunc(N_(c)), k = m == null ? 1 : N_(m); if (a != null && !B_(a)) throw new Unsup('ADDRESS with R1C1'); if (R1 < 1 || C1 < 1 || R1 > ROWS || C1 > COLS) throw VAL; return (s != null ? quoteSheet(T_(s)) + '!' : '') + (k === 1 || k === 3 ? '$' : '') + colName(C1) + (k === 1 || k === 2 ? '$' : '') + R1 })
  S('HYPERLINK', 1, 2, (u, t) => t === undefined ? T_(u) : t == null ? 0 : t)
  A('FILTER', 2, 3, (e, x, a, c, z) => { const d = e.arr(a).d, m = e.arr(c).d, rows = m.length === d.length && m[0].length === 1, cols = m.length === 1 && m[0].length === d[0].length; if (!rows && !cols) throw VAL; const o = rows ? d.filter((_, i) => B_(m[i][0])) : d.map(r => r.filter((_, j) => B_(m[0][j]))); if (!o.length || !o[0].length) { if (z === undefined) throw ERR['#CALC!']; return z } return new Arr(o) })
  A('UNIQUE', 1, 3, (e, x, a, by, once) => { let d = e.arr(a).d; const col = by !== undefined && B_(e.one(by, x)), o1 = once !== undefined && B_(e.one(once, x)); if (col) d = d[0].map((_, j) => d.map(r => r[j])); const m = new Map(); for (const r of d) { const k = r.map(v => typeof v === 'string' ? 's' + v.toLowerCase() : String(v)).join('\u0001'), g = m.get(k); g ? g.n++ : m.set(k, { r, n: 1 }) } let o = [...m.values()].filter(g => !o1 || g.n === 1).map(g => g.r); if (!o.length) throw ERR['#CALC!']; if (col) o = o[0].map((_, j) => o.map(r => r[j])); return new Arr(o) })
  const order = (p, q) => p == null ? (q == null ? 0 : 1) : q == null ? -1 : p instanceof XErr ? (q instanceof XErr ? 0 : 1) : q instanceof XErr ? -1 : cmpv(p, q)
  A('SORT', 1, 4, (e, x, a, i, o, by) => { let d = e.arr(a).d; const k = i === undefined ? 1 : N_(e.one(i, x)), s = o === undefined ? 1 : N_(e.one(o, x)), col = by !== undefined && B_(e.one(by, x)); if (col) d = d[0].map((_, j) => d.map(r => r[j])); if (k < 1 || k > d[0].length) throw VAL; let r = [...d].sort((p, q) => order(p[k - 1], q[k - 1]) * s); if (col) r = r[0].map((_, j) => r.map(q => q[j])); return new Arr(r) })
  A('SORTBY', 2, 255, (e, x, a, ...k) => { const d = e.arr(a).d, ks = []; for (let i = 0; i < k.length; i += 2) ks.push([vecOf(e, k[i]), k[i + 1] === undefined ? 1 : N_(e.one(k[i + 1], x))]); if (ks.some(q => q[0].length !== d.length)) throw VAL; return new Arr(d.map((r, i) => [r, i]).sort((p, q) => { for (const [v, s] of ks) { const c = order(v[p[1]], v[q[1]]) * s; if (c) return c } return p[1] - q[1] }).map(q => q[0])) })

  // text
  const textOf = (e, a) => { let s = ''; for (const v of a) { if (v instanceof Rng || v instanceof Arr || v instanceof Uni) { for (const y of e.cells([v])) s += T_(y) } else if (v !== undefined) s += T_(v) } return s }
  S('CONCATENATE', 1, 255, (...a) => a.map(T_).join('')); A('CONCAT', 1, 255, (e, x, ...a) => textOf(e, a))
  A('TEXTJOIN', 3, 255, (e, x, d, z, ...a) => { const sep = T_(e.one(d, x)), skip = B_(e.one(z, x)), o = []; for (const v of a) { const l = v instanceof Rng ? e.flat(v).v : v instanceof Arr ? v.d.flat() : [v]; for (const y of l) { const t = T_(y === undefined ? null : y); if (t !== '' || !skip) o.push(t) } } return o.join(sep) })
  const cnt = (n, d) => { const k = n === undefined ? d : Math.trunc(N_(n)); if (k < 0) throw VAL; return k }
  S('LEFT', 1, 2, (s, n) => T_(s).slice(0, cnt(n, 1))); S('RIGHT', 1, 2, (s, n) => { const k = cnt(n, 1); return k ? T_(s).slice(-k) : '' }); S('MID', 3, 3, (s, a, n) => { const i = Math.trunc(N_(a)); if (i < 1) throw VAL; return T_(s).slice(i - 1, i - 1 + cnt(n)) }); S('LEN', 1, 1, s => T_(s).length)
  S('UPPER', 1, 1, s => T_(s).toUpperCase()); S('LOWER', 1, 1, s => T_(s).toLowerCase()); S('PROPER', 1, 1, s => T_(s).toLowerCase().replace(/(^|[^\p{L}])(\p{L})/gu, (m, a, b) => a + b.toUpperCase())); S('TRIM', 1, 1, s => T_(s).replace(/ +/g, ' ').replace(/^ | $/g, '')); S('CLEAN', 1, 1, s => T_(s).replace(/[\x00-\x1F]/g, '')); S('EXACT', 2, 2, (a, b) => T_(a) === T_(b))
  S('REPT', 2, 2, (s, n) => { const k = cnt(n), t = T_(s); if (k * t.length > 32767) throw VAL; return t.repeat(k) }); S('FIND', 2, 3, (f, s, n) => { const a = n === undefined ? 1 : N_(n); if (a < 1) throw VAL; const i = T_(s).indexOf(T_(f), a - 1); if (i < 0) throw VAL; return i + 1 }); S('SEARCH', 2, 3, (f, s, n) => { const a = n === undefined ? 1 : N_(n), t = T_(s); if (a < 1 || a > t.length + 1) throw VAL; const m = new RegExp(wild(T_(f)).replace(/\[\^\]\*/g, '[^]*?'), 'iu').exec(t.slice(a - 1)); if (!m) throw VAL; return m.index + a })
  S('SUBSTITUTE', 3, 4, (s, a, b, n) => { const t = T_(s), f = T_(a), r = T_(b); if (!f) return t; if (n === undefined) return t.split(f).join(r); let k = Math.trunc(N_(n)), i = -1; if (k < 1) throw VAL; while (k--) { i = t.indexOf(f, i + 1); if (i < 0) return t } return t.slice(0, i) + r + t.slice(i + f.length) }); S('REPLACE', 4, 4, (s, a, n, r) => { const t = T_(s), i = Math.trunc(N_(a)); if (i < 1) throw VAL; return t.slice(0, i - 1) + T_(r) + t.slice(i - 1 + cnt(n)) })
  S('CHAR', 1, 1, n => { const k = Math.trunc(N_(n)); if (k < 1 || k > 255) throw VAL; return new TextDecoder('windows-1252').decode(new Uint8Array([k])) }); S('UNICHAR', 1, 1, n => { const k = Math.trunc(N_(n)); if (k < 1 || k > 0x10ffff) throw VAL; return String.fromCodePoint(k) }); S('CODE', 1, 1, s => { const t = T_(s); if (!t) throw VAL; const c = t.charCodeAt(0); if (c < 128) return c; for (let i = 128; i < 256; i++) if (new TextDecoder('windows-1252').decode(new Uint8Array([i])) === t[0]) return i; return 63 }); S('UNICODE', 1, 1, s => { const t = T_(s); if (!t) throw VAL; return t.codePointAt(0) })
  const fmt = (v, f) => { if (v == null) v = 0; if (typeof v === 'string') { const n = readNumber(v); if (n) v = n.v } if (typeof v === 'boolean') return T_(v); try { return String(V.SSF.format(f, v, { date1904: d1904 })) } catch { throw VAL } }
  S('TEXT', 2, 2, (v, f) => { const t = T_(f); if (!t) return ''; return fmt(v, /^general$/i.test(t) ? 'General' : t) }); S('VALUE', 1, 1, v => N_(typeof v === 'boolean' ? (() => { throw VAL })() : v)); S('NUMBERVALUE', 1, 3, (s, d, g) => { let t = T_(s).replace(/\s/g, ''); const ds = d == null ? '.' : T_(d)[0], gs = g == null ? ',' : T_(g)[0]; t = t.split(gs).join('').replace(ds, '.'); if (!t) return 0; const p = /%+$/.exec(t), n = +t.replace(/%+$/, ''); if (Number.isNaN(n)) throw VAL; return p ? n / 100 ** p[0].length : n })
  S('FIXED', 1, 3, (n, d, c) => { const k = d == null ? 2 : Math.trunc(N_(d)), v = rnd(N_(n), k, q => Math.floor(q + .5)); return v.toLocaleString('en-US', { minimumFractionDigits: Math.max(0, k), maximumFractionDigits: Math.max(0, k), useGrouping: !(c != null && B_(c)) }) }); S('DOLLAR', 1, 2, (n, d) => { const k = d == null ? 2 : Math.trunc(N_(d)), v = rnd(N_(n), k, q => Math.floor(q + .5)), t = '$' + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: Math.max(0, k), maximumFractionDigits: Math.max(0, k) }); return v < 0 ? '-' + t : t })
  const cutAt = before => (s, d, n, m, end, none) => { const t = T_(s), f = T_(d), k = n == null ? 1 : Math.trunc(N_(n)), ci = m != null && B_(m), h = ci ? t.toLowerCase() : t, q = ci ? f.toLowerCase() : f; if (!k) throw VAL; if (!q) return before ? '' : t; const at = []; for (let i = h.indexOf(q); i >= 0; i = h.indexOf(q, i + q.length)) at.push(i); const i = k > 0 ? at[k - 1] : at[at.length + k]; if (i === undefined) { if (none !== undefined) return none; throw NA } return before ? t.slice(0, i) : t.slice(i + f.length) }
  S('TEXTBEFORE', 2, 6, cutAt(true)); S('TEXTAFTER', 2, 6, cutAt(false)); S('ENCODEURL', 1, 1, s => encodeURIComponent(T_(s)))

  // dates and times
  const D_ = v => { const n = N_(v); if (n < 0) throw NUM; return n }
  S('DATE', 3, 3, (y, m, d) => { let Y = Math.trunc(N_(y)); if (Y < 1900) Y += 1900; const n = serial(Y, Math.trunc(N_(m)), Math.trunc(N_(d))); if (n < 0 || Y > 9999) throw NUM; return n }); S('TIME', 3, 3, (h, m, s) => { const t = Math.trunc(N_(h)) * 3600 + Math.trunc(N_(m)) * 60 + Math.trunc(N_(s)); if (t < 0) throw NUM; return t % 86400 / 86400 })
  S('TODAY', 0, 0, today); S('NOW', 0, 0, () => { const n = new Date(); return today() + (n.getHours() * 3600 + n.getMinutes() * 60 + n.getSeconds()) / 86400 })
  S('YEAR', 1, 1, d => ymd(D_(d)).y); S('MONTH', 1, 1, d => ymd(D_(d)).m); S('DAY', 1, 1, d => ymd(D_(d)).d); const secs = v => Math.round(D_(v) % 1 * 86400) % 86400
  S('HOUR', 1, 1, v => Math.floor(secs(v) / 3600)); S('MINUTE', 1, 1, v => Math.floor(secs(v) / 60) % 60); S('SECOND', 1, 1, v => secs(v) % 60)
  S('DATEVALUE', 1, 1, s => { const n = readNumber(T_(s)); if (!n || !/^(date|dt)$/.test(n.kind)) throw VAL; return Math.floor(n.v) }); S('TIMEVALUE', 1, 1, s => { const n = readNumber(T_(s)); if (!n || !/^(time|dt|date)$/.test(n.kind)) throw VAL; return n.v % 1 })
  const wd = n => ymd(n).w                                               // 0 is Sunday
  S('WEEKDAY', 1, 2, (d, t) => { const w = wd(D_(d)), k = t == null ? 1 : Math.trunc(N_(t)); if (k === 1) return w + 1; if (k === 2) return (w + 6) % 7 + 1; if (k === 3) return (w + 6) % 7; if (k >= 11 && k <= 17) return (w - (k - 10) + 7) % 7 + 1; throw NUM })
  const isoWeek = n => { n = Math.floor(n); const th = n - (wd(n) + 6) % 7 + 3, y = ymd(th).y; return Math.floor((th - serial(y, 1, 1)) / 7) + 1 }
  S('ISOWEEKNUM', 1, 1, d => isoWeek(D_(d))); S('WEEKNUM', 1, 2, (d, t) => { const n = Math.floor(D_(d)), k = t == null ? 1 : Math.trunc(N_(t)); if (k === 21) return isoWeek(n); const st = k === 1 || k === 17 ? 0 : k === 2 || k === 11 ? 1 : k >= 12 && k <= 16 ? k - 10 : (() => { throw NUM })(), j = serial(ymd(n).y, 1, 1); return Math.floor((n - j + (wd(j) - st + 7) % 7) / 7) + 1 })
  const addM = (n, k) => { const { y, m, d } = ymd(n), t = y * 12 + m - 1 + k, Y = Math.floor(t / 12), M = t - Y * 12 + 1, last = new Date(Date.UTC(Y, M, 0)).getUTCDate(); return { n: serial(Y, M, Math.min(d, last)), end: serial(Y, M, last) } }
  S('EDATE', 2, 2, (d, k) => { const r = addM(D_(d), Math.trunc(N_(k))).n; if (r < 0) throw NUM; return r }); S('EOMONTH', 2, 2, (d, k) => { const r = addM(D_(d), Math.trunc(N_(k))).end; if (r < 0) throw NUM; return r }); S('DAYS', 2, 2, (a, b) => Math.floor(N_(a)) - Math.floor(N_(b)))
  const d360 = (a, b, eu) => { const p = ymd(a), q = ymd(b); let d1 = p.d, d2 = q.d; const eom = z => z.d === new Date(Date.UTC(z.y, z.m, 0)).getUTCDate(); if (eu) { d1 = Math.min(30, d1); d2 = Math.min(30, d2) } else { if (p.m === 2 && eom(p)) { if (q.m === 2 && eom(q)) d2 = 30; d1 = 30 } if (d2 === 31 && d1 >= 30) d2 = 30; if (d1 === 31) d1 = 30 } return (q.y - p.y) * 360 + (q.m - p.m) * 30 + d2 - d1 }
  S('DAYS360', 2, 3, (a, b, m) => d360(D_(a), D_(b), m != null && B_(m)))
  S('DATEDIF', 3, 3, (a, b, u) => { const s = Math.floor(D_(a)), t = Math.floor(D_(b)); if (s > t) throw NUM; const p = ymd(s), q = ymd(t), mo = (q.y - p.y) * 12 + q.m - p.m - (q.d < p.d ? 1 : 0); switch (T_(u).toUpperCase()) { case 'D': return t - s; case 'M': return mo; case 'Y': return Math.floor(mo / 12); case 'YM': return mo % 12; case 'MD': return t - addM(s, mo).n; case 'YD': { let n = serial(q.y, p.m, p.d); if (n > t) n = serial(q.y - 1, p.m, p.d); return t - n } } throw NUM })
  const leap = y => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0
  S('YEARFRAC', 2, 3, (a, b, k) => { let s = Math.floor(D_(a)), t = Math.floor(D_(b)); if (s > t) [s, t] = [t, s]; const m = k == null ? 0 : Math.trunc(N_(k)); if (m === 0) return d360(s, t) / 360; if (m === 4) return d360(s, t, true) / 360; if (m === 2) return (t - s) / 360; if (m === 3) return (t - s) / 365; if (m !== 1) throw NUM; if (s === t) return 0; const p = ymd(s), q = ymd(t); if (p.y === q.y || (q.y === p.y + 1 && (p.m > q.m || (p.m === q.m && p.d >= q.d)))) { let len = 365; if (p.y === q.y) len = leap(p.y) ? 366 : 365; else if ((leap(p.y) && s <= serial(p.y, 2, 29)) || (leap(q.y) && t >= serial(q.y, 2, 29))) len = 366; return (t - s) / len } let days = 0; for (let y = p.y; y <= q.y; y++) days += leap(y) ? 366 : 365; return (t - s) / (days / (q.y - p.y + 1)) })
  const weekend = v => { if (v === undefined || v == null) return [1, 0, 0, 0, 0, 0, 1]; if (typeof v === 'string') { if (!/^[01]{7}$/.test(v) || v === '1111111') throw VAL; const b = [...v].map(Number); return [b[6], ...b.slice(0, 6)] } const k = Math.trunc(N_(v)), o = [0, 0, 0, 0, 0, 0, 0]; if (k >= 1 && k <= 7) { o[(k + 5) % 7] = 1; o[(k + 6) % 7] = 1 } else if (k >= 11 && k <= 17) o[k - 11] = 1; else throw NUM; return o }
  const hol = (e, h) => new Set(h === undefined ? [] : e.nums([h]).map(Math.floor))
  const nwd = (e, x, a, b, w, h) => { let s = Math.floor(D_(e.one(a, x))), t = Math.floor(D_(e.one(b, x))), sg = 1; if (s > t) { [s, t] = [t, s]; sg = -1 } const off = weekend(w === undefined ? undefined : e.one(w, x)), H = hol(e, h); let n = 0; for (let d = s; d <= t; d++) if (!off[wd(d)] && !H.has(d)) n++; return n * sg }
  R('NETWORKDAYS', 2, 3, (e, x, a, b, h) => nwd(e, x, a, b, undefined, h)); R('NETWORKDAYS.INTL', 2, 4, nwd)
  const wday = (e, x, a, n, w, h) => { let d = Math.floor(D_(e.one(a, x))), k = Math.trunc(N_(e.one(n, x))); const st = Math.sign(k), off = weekend(w === undefined ? undefined : e.one(w, x)), H = hol(e, h); k = Math.abs(k); if (k > 200000) throw NUM; while (k) { d += st; if (d < 0) throw NUM; if (!off[wd(d)] && !H.has(d)) k-- } return d }
  R('WORKDAY', 2, 3, (e, x, a, n, h) => wday(e, x, a, n, undefined, h)); R('WORKDAY.INTL', 2, 4, wday)

  // finance
  const pv0 = (r, n, p, f, t) => r === 0 ? -(f + p * n) : -(f + p * (1 + r * t) * (((1 + r) ** n - 1) / r)) / (1 + r) ** n, fv0 = (r, n, p, v, t) => r === 0 ? -(v + p * n) : -(v * (1 + r) ** n + p * (1 + r * t) * ((1 + r) ** n - 1) / r), pmt0 = (r, n, v, f, t) => { if (!n) throw NUM; return r === 0 ? -(v + f) / n : -(r * (f + v * (1 + r) ** n)) / ((1 + r * t) * ((1 + r) ** n - 1)) }
  const o0 = v => v == null ? 0 : N_(v), t0 = v => v != null && N_(v) ? 1 : 0
  S('PMT', 3, 5, (r, n, v, f, t) => fin(pmt0(N_(r), N_(n), N_(v), o0(f), t0(t)))); S('PV', 3, 5, (r, n, p, f, t) => fin(pv0(N_(r), N_(n), N_(p), o0(f), t0(t)))); S('FV', 3, 5, (r, n, p, v, t) => fin(fv0(N_(r), N_(n), N_(p), o0(v), t0(t))))
  const ipmt0 = (r, k, n, v, f, t) => { if (k < 1 || k > n) throw NUM; const p = pmt0(r, n, v, f, t); if (t && k === 1) return 0; const bal = fv0(r, k - 1 - (t ? 1 : 0), p, v, 0); return t ? (fv0(r, k - 2, p, v, 1) - p) * r : bal * r }
  S('IPMT', 4, 6, (r, k, n, v, f, t) => fin(ipmt0(N_(r), N_(k), N_(n), N_(v), o0(f), t0(t)))); S('PPMT', 4, 6, (r, k, n, v, f, t) => fin(pmt0(N_(r), N_(n), N_(v), o0(f), t0(t)) - ipmt0(N_(r), N_(k), N_(n), N_(v), o0(f), t0(t))))
  const cum = f => (r, n, v, a, b, t) => { const R1 = N_(r), M = N_(n), P = N_(v), s = Math.trunc(N_(a)), z = Math.trunc(N_(b)); if (R1 <= 0 || M <= 0 || P <= 0 || s < 1 || z < s || z > M) throw NUM; let q = 0; for (let k = s; k <= z; k++) q += f(R1, k, M, P, 0, t0(t)); return q }
  S('CUMIPMT', 6, 6, cum(ipmt0)); S('CUMPRINC', 6, 6, cum((r, k, n, v, f, t) => pmt0(r, n, v, f, t) - ipmt0(r, k, n, v, f, t)))
  S('NPER', 3, 5, (r, p, v, f, t) => { const R1 = N_(r), P = N_(p), W = N_(v), Q = o0(f), T = t0(t); if (R1 === 0) { if (!P) throw NUM; return -(W + Q) / P } const a = P * (1 + R1 * T) - Q * R1, b = W * R1 + P * (1 + R1 * T); if (a / b <= 0) throw NUM; return Math.log(a / b) / Math.log(1 + R1) })
  const solve = (f, g) => { let x = g; for (let i = 0; i < 100; i++) { const y = f(x), h = Math.max(1e-7, Math.abs(x) * 1e-7), d = (f(x + h) - f(x - h)) / (2 * h); if (!Number.isFinite(y) || !d) break; const n = x - y / d; if (!Number.isFinite(n)) break; if (Math.abs(n - x) < 1e-12 * Math.max(1, Math.abs(n))) return n; x = n <= -1 ? (x - 1) / 2 : n } let a = -.9999, fa = f(a); for (let b = -.99; b < 20; b += b < 1 ? .01 : .5) { const fb = f(b); if (Number.isFinite(fa) && Number.isFinite(fb) && fa * fb <= 0) { for (let i = 0; i < 200; i++) { const m = (a + b) / 2, fm = f(m); if (fa * fm <= 0) b = m; else { a = m; fa = fm } } return (a + b) / 2 } a = b; fa = fb } throw NUM }
  S('RATE', 3, 6, (n, p, v, f, t, g) => { const M = N_(n), P = N_(p), W = N_(v), Q = o0(f), T = t0(t); return solve(r => Math.abs(r) < 1e-10 ? W + Q + P * M : W * (1 + r) ** M + P * (1 + r * T) * ((1 + r) ** M - 1) / r + Q, g == null ? .1 : N_(g)) })
  const npv = (r, l) => l.reduce((s, v, i) => s + v / (1 + r) ** (i + 1), 0)
  R('NPV', 2, 255, (e, x, r, ...a) => { const R1 = N_(e.one(r, x)); if (R1 === -1) throw DIV; return fin(npv(R1, e.nums(a))) }); R('IRR', 1, 2, (e, x, a, g) => { const l = e.nums([a]); if (!l.some(v => v > 0) || !l.some(v => v < 0)) throw NUM; return solve(r => npv(r, l), g === undefined ? .1 : N_(e.one(g, x))) })
  R('MIRR', 3, 3, (e, x, a, f, r) => { const l = e.nums([a]), F1 = N_(e.one(f, x)), R1 = N_(e.one(r, x)), n = l.length, p = npv(R1, l.map(v => Math.max(v, 0))), q = npv(F1, l.map(v => Math.min(v, 0))); if (!q) throw DIV; return (-p * (1 + R1) ** n / (q * (1 + F1))) ** (1 / (n - 1)) - 1 })
  const xn = (r, v, d) => v.reduce((s, y, i) => s + y / (1 + r) ** ((d[i] - d[0]) / 365), 0)
  R('XNPV', 3, 3, (e, x, r, a, b) => { const v = e.nums([a]), d = e.nums([b]).map(Math.floor); if (v.length !== d.length) throw NUM; return fin(xn(N_(e.one(r, x)), v, d)) }); R('XIRR', 2, 3, (e, x, a, b, g) => { const v = e.nums([a]), d = e.nums([b]).map(Math.floor); if (v.length !== d.length || !v.some(y => y > 0) || !v.some(y => y < 0)) throw NUM; return solve(r => xn(r, v, d), g === undefined ? .1 : N_(e.one(g, x))) })
  S('SLN', 3, 3, (c, s, l) => { const n = N_(l); if (!n) throw DIV; return (N_(c) - N_(s)) / n }); S('SYD', 4, 4, (c, s, l, p) => { const n = N_(l), k = N_(p); if (k < 1 || k > n) throw NUM; return (N_(c) - N_(s)) * (n - k + 1) * 2 / (n * (n + 1)) })
  S('DDB', 4, 5, (c, s, l, p, f) => { const C1 = N_(c), S0 = N_(s), n = N_(l), k = N_(p), q = f == null ? 2 : N_(f); if (k < 1 || k > n || C1 < 0 || S0 < 0) throw NUM; let b = C1, d = 0; for (let i = 1; i <= k; i++) { d = Math.max(0, Math.min(b * q / n, b - S0)); b -= d } return d })
  S('DB', 4, 5, (c, s, l, p, m) => { const C1 = N_(c), S0 = N_(s), n = N_(l), k = N_(p), M = m == null ? 12 : N_(m), r = rnd(1 - (S0 / C1) ** (1 / n), 3, q => Math.floor(q + .5)); if (k < 1 || k > n + 1) throw NUM; let t = C1 * r * M / 12, d = t; for (let i = 2; i <= k; i++) { d = i === n + 1 ? (C1 - t) * r * (12 - M) / 12 : (C1 - t) * r; t += d } return d })
  S('EFFECT', 2, 2, (r, n) => { const k = Math.trunc(N_(n)), q = N_(r); if (q <= 0 || k < 1) throw NUM; return (1 + q / k) ** k - 1 }); S('NOMINAL', 2, 2, (r, n) => { const k = Math.trunc(N_(n)), q = N_(r); if (q <= 0 || k < 1) throw NUM; return ((1 + q) ** (1 / k) - 1) * k }); S('RRI', 3, 3, (n, p, f) => (N_(f) / N_(p)) ** (1 / N_(n)) - 1)

  // Newer functions carry a prefix in the file so that older versions of Excel can tell them apart.
  const NEW = new Set('IFNA IFS SWITCH XOR LET CONCAT TEXTJOIN MAXIFS MINIFS XLOOKUP XMATCH UNIQUE SEQUENCE SORTBY TEXTBEFORE TEXTAFTER DAYS ISOWEEKNUM ISFORMULA NUMBERVALUE UNICHAR UNICODE ENCODEURL BASE DECIMAL RRI CEILING.MATH FLOOR.MATH STDEV.S STDEV.P VAR.S VAR.P MODE.SNGL RANK.EQ RANK.AVG PERCENTILE.INC PERCENTILE.EXC QUARTILE.INC QUARTILE.EXC PERCENTRANK.INC COVARIANCE.P COVARIANCE.S NORM.DIST NORM.INV NORM.S.DIST NORM.S.INV FORECAST.LINEAR'.split(' ')), NEWW = new Set(['FILTER', 'SORT'])
  const lets = f => { const out = new Set(); try { const w = n => { if (!n || typeof n !== 'object') return; if (n.k === 'fn' && n.n === 'LET') n.args.forEach((a, i) => { if (i % 2 === 0 && i < n.args.length - 1 && a.k === 'name') out.add(a.t.name.toUpperCase()) }); for (const k of ['a', 'b', 'args', 'l']) [n[k]].flat().forEach(w) }; w(parse(f)) } catch {} return out }
  // What a person types, to what the file stores, and back.
  const toFile = f => { const vars = /LET\(/i.test(f) ? lets(f) : null; return rewrite(f, (t, s) => t.t === 'fn' ? (F[t.name] || BANNED.test(t.name) ? (NEW.has(t.name) ? '_xlfn.' : NEWW.has(t.name) ? '_xlfn._xlws.' : '') + t.name + '(' : null) : t.t === 'ref' && !t.sheet ? s.toUpperCase() : vars && t.t === 'name' && vars.has(t.name.toUpperCase()) ? '_xlpm.' + t.name : null) }
  const toShow = f => f.replace(/"(?:[^"]|"")*"|\b_xl(?:fn|ws|udf|pm)\./gi, m => m[0] === '"' ? m : '')
  const HELP = { SUM: 'number, …', AVERAGE: 'number, …', COUNT: 'value, …', COUNTA: 'value, …', MAX: 'number, …', MIN: 'number, …', IF: 'test, if true, if false', IFS: 'test, value, …', IFERROR: 'value, if error', AND: 'test, …', OR: 'test, …', NOT: 'test', SUMIF: 'range, condition, sum range', SUMIFS: 'sum range, range, condition, …', COUNTIF: 'range, condition', COUNTIFS: 'range, condition, …', AVERAGEIF: 'range, condition, average range', AVERAGEIFS: 'average range, range, condition, …', MAXIFS: 'max range, range, condition, …', MINIFS: 'min range, range, condition, …', VLOOKUP: 'value, table, column number, nearest?', HLOOKUP: 'value, table, row number, nearest?', XLOOKUP: 'value, look in, return from, if missing', INDEX: 'range, row, column', MATCH: 'value, list, 0 for exact', ROUND: 'number, decimals', ROUNDUP: 'number, decimals', ROUNDDOWN: 'number, decimals', SUMPRODUCT: 'list, list, …', TEXT: 'value, "format"', CONCAT: 'text, …', TEXTJOIN: 'separator, skip blanks?, text, …', LEFT: 'text, count', RIGHT: 'text, count', MID: 'text, start, count', LEN: 'text', TRIM: 'text', SUBSTITUTE: 'text, old, new', FIND: 'find, text', SEARCH: 'find, text', DATE: 'year, month, day', TODAY: '', NOW: '', EDATE: 'date, months', EOMONTH: 'date, months', DATEDIF: 'start, end, "D" "M" or "Y"', NETWORKDAYS: 'start, end, holidays', WORKDAY: 'start, days, holidays', WEEKDAY: 'date, type', PMT: 'rate, periods, present value', FV: 'rate, periods, payment, present value', PV: 'rate, periods, payment', NPV: 'rate, value, …', IRR: 'values', RANK: 'number, list', LARGE: 'list, position', SMALL: 'list, position', MEDIAN: 'number, …', 'STDEV.S': 'number, …', MOD: 'number, divisor', SUBTOTAL: 'function number, range', CHOOSE: 'position, value, …', SWITCH: 'value, match, result, …', LET: 'name, value, …, result' }
  return { ERR, XErr, Unsup, Bad, Rng, Arr, Engine, F, HELP, ROWS, COLS, colName, colNum, a1, area, readArea, showArea, quoteSheet, tokenise, parse, rewrite, shift, span, restructure, renameSheet, dropSheet, inspect, banned, readNumber, general, order, cmpv, criterion, toFile, toShow, ymd, key, dayFirst, setEpoch: v => { d1904 = v }, today }
})()
