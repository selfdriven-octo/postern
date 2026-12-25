/* ---------------------------------------------------------------------------
   XLSX engine. Edits the original package in place:
   - every part except the ones an edit needs is copied through byte for byte
   - a cell that was not edited is written back as its original XML
   - charts, pivot tables, pictures, notes and rules stay, and move with the cells
   Active content (macros, outside links and queries, formulas that call out) is
   removed on open. Text that no cell uses any more is removed on save.
--------------------------------------------------------------------------- */
const Xlsx = (() => {
  const { ERR, XErr, ROWS, COLS, a1, readArea, area } = Calc
  const M = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const PR = 'http://schemas.openxmlformats.org/package/2006/relationships', CT = 'http://schemas.openxmlformats.org/package/2006/content-types'
  const REL = R + '/', CTM = 'application/vnd.openxmlformats-officedocument.spreadsheetml.'
  const enc = new TextEncoder(), H = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
  const LIMIT = { entries: 10000, total: 400e6, part: 160e6 }

  // --- small XML helpers ---
  const policy = self.trustedTypes ? trustedTypes.createPolicy('psheet-xml', { createHTML: s => s }) : { createHTML: s => s }
  const decode = u8 => new TextDecoder(u8[0] === 0xFF && u8[1] === 0xFE ? 'utf-16le' : u8[0] === 0xFE && u8[1] === 0xFF ? 'utf-16be' : 'utf-8').decode(u8)
  const noDtd = (s, name) => { if (/<!DOCTYPE|<!ENTITY/i.test(s)) throw new Error('Refused: ' + name + ' declares a DTD. Excel never writes one.'); return s }
  const parse = (u8, name) => {
    const s = noDtd(typeof u8 === 'string' ? u8 : decode(u8), name), x = new DOMParser().parseFromString(policy.createHTML(s), 'application/xml')   // XML, never HTML: nothing in it can run
    if (x.getElementsByTagName('parsererror').length) throw new Error('Damaged file: ' + name + ' is not valid XML.')
    return x
  }
  const text = x => new XMLSerializer().serializeToString(x.documentElement)
  const print = x => enc.encode(H + text(x))
  const kid = (e, n) => e ? [...e.children].find(c => c.localName === n) || null : null
  const kids = (e, n) => e ? [...e.children].filter(c => !n || c.localName === n) : []
  const all = (e, n) => [...e.getElementsByTagNameNS('*', n)]
  const on = v => v === '1' || v === 'true'
  const int = (s, d = 0) => { const n = parseInt(s, 10); return Number.isFinite(n) ? n : d }
  const esc = s => s.replace(/[&<>]/g, c => c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'), escA = s => esc(s).replace(/"/g, '&quot;').replace(/[\t\n\r]/g, c => '&#' + c.charCodeAt(0) + ';')
  const ENT = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }
  const unesc = s => s.includes('&') ? s.replace(/&(?:#x([0-9a-fA-F]{1,6})|#(\d{1,7})|(\w+));|&/g, (m, h, d, n) => { if (h || d) return String.fromCodePoint(h ? parseInt(h, 16) : +d); if (n && Object.hasOwn(ENT, n)) return ENT[n]; throw new Odd('entity') }) : s
  const clean = s => s.replace(/[\uFFFE\uFFFF]/g, '').replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
  // Excel writes control characters in text as _xHHHH_
  const unx = s => s.includes('_x') ? s.replace(/_x([0-9A-Fa-f]{4})_/g, (m, h) => String.fromCharCode(parseInt(h, 16))) : s
  const inx = s => clean(s).replace(/_x[0-9A-Fa-f]{4}_/g, m => '_x005F' + m).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\r]/g, c => '_x' + c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0') + '_')
  class Odd extends Error {}
  const safeHref = h => { if (typeof h !== 'string') return null; try { const u = new URL(h); return ['http:', 'https:', 'mailto:'].includes(u.protocol) ? u.href : null } catch { return null } }

  // --- packages -----------------------------------------------------------
  const unzip = u8 => {
    if (u8[0] === 0xD0 && u8[1] === 0xCF) throw new Error('This is an old .xls or a password-protected file. Save it as an unprotected .xlsx in Excel first.')
    if (u8[0] !== 0x50 || u8[1] !== 0x4B) throw new Error('This is not an .xlsx file.')
    let n = 0, total = 0, files; const seen = new Set()
    try {
      files = V.unzipSync(u8, { filter: f => {
        total += f.originalSize
        if (++n > LIMIT.entries || f.originalSize > LIMIT.part || total > LIMIT.total) throw new Error('Refused: the file unpacks to far more than a workbook should.')
        if (/(^|[\\/])\.\.([\\/]|$)|^[\\/]|\\/.test(f.name) || seen.has(f.name.toLowerCase())) throw new Error('Refused: the file has unsafe or duplicate part names.')
        seen.add(f.name.toLowerCase()); return !f.name.endsWith('/')
      } })
    } catch (e) { throw /^Refused/.test(e.message) ? e : new Error('Damaged file: the .xlsx could not be unpacked.') }
    return Object.assign(Object.create(null), files)
  }
  const zip = (files, level) => {
    const o = {}; for (const k of Object.keys(files).sort((a, b) => (b === '[Content_Types].xml') - (a === '[Content_Types].xml'))) o[k] = [files[k], { level: /\.(png|jpe?g|gif|zip|xlsx|docx|mp4|emz|wmz)$/i.test(k) ? 0 : level, mtime: new Date(1980, 0, 1, 12) }]
    return V.zipSync(o)
  }
  const relsPath = part => part.replace(/([^/]*)$/, '_rels/$1.rels')
  const resolve = (from, target) => { if (target[0] === '/') return target.slice(1); const p = from.split('/').slice(0, -1); for (const s of target.split('/')) s === '..' ? p.pop() : s !== '.' && p.push(s); return p.join('/') }
  // Excel matches part names without regard to case.
  const real = (files, p) => { if (files[p]) return p; try { p = decodeURIComponent(p) } catch {} if (files[p]) return p; const l = p.toLowerCase(); return Object.keys(files).find(k => k.toLowerCase() === l) || p }
  const relList = (files, part) => { const u = files[relsPath(part)]; if (!u) return []; return [...parse(u, relsPath(part)).getElementsByTagNameNS(PR, 'Relationship')].map(r => ({ id: r.getAttribute('Id'), type: (r.getAttribute('Type') || '').split('/').pop(), ext: r.getAttribute('TargetMode') === 'External', target: r.getAttribute('Target') || '', part: r.getAttribute('TargetMode') === 'External' ? null : real(files, resolve(part, r.getAttribute('Target') || '')) })) }
  const reach = files => { const seen = new Set(), q = ['']; while (q.length) for (const r of relList(files, q.pop())) if (r.part && files[r.part] && !seen.has(r.part)) { seen.add(r.part); q.push(r.part) } return seen }
  const sweep = (files, cts) => {                                        // parts nothing links to
    const live = reach(files); let n = 0
    for (const k of Object.keys(files)) { if (k === '[Content_Types].xml' || k === '_rels/.rels') continue; const m = /^(.*?)_rels\/([^/]*)\.rels$/.exec(k); if (!live.has(m ? m[1] + m[2] : k)) { delete files[k]; if (!m) n++ } }
    for (const o of [...cts.getElementsByTagNameNS(CT, 'Override')]) { const p = (o.getAttribute('PartName') || '').slice(1), q = real(files, p); if (!files[q]) o.remove(); else if (q !== p) o.setAttribute('PartName', '/' + q) }
    return n
  }

  // --- active content -----------------------------------------------------
  const DROP = [
    [/^(vbaProject|wordVbaData|vbaProjectSignature\w*|attachedToolbars)$/i, 'Macro project'], [/^xl(Intl)?Macrosheet$/i, 'Excel 4 macro sheet'], [/^dialogsheet$/i, 'Macro dialog sheet'],
    [/^externalLink(Path)?$|^xlExternalLinkPath/i, 'Link to another workbook or DDE source'], [/^connections$/i, 'Connection to an outside data source'], [/^queryTable$/i, 'Outside data query'], [/^volatileDependencies$/i, 'Live data feed'],
    [/^(extensibility|userCustomization|customUI)$/i, 'Custom ribbon'], [/^webextension(taskpanes)?$/i, 'Office add-in'], [/^control$|activeX/i, 'ActiveX control']
  ]
  const ELEMENTS = ['externalReference', 'externalData', 'oleObject', 'control', 'drawing', 'legacyDrawing', 'legacyDrawingHF', 'picture', 'tablePart', 'hlinkClick', 'hlinkHover', 'hlinkMouseOver', 'dataRef', 'sheet', 'pivotCache', 'slicerCache', 'timelineCacheRef', 'webextensionref']
  const scrub = files => {
    const removed = [], noted = [], say = (list, what, n = 1) => { const e = list.find(x => x.what === what); e ? e.n += n : list.push({ what, n }) }
    if (!files['[Content_Types].xml'] || !files['_rels/.rels']) throw new Error('Damaged file: this is not an Excel workbook.')
    const cts = parse(files['[Content_Types].xml'], 'Content types'); let typed = false
    for (const o of cts.getElementsByTagNameNS(CT, 'Override')) { const t = o.getAttribute('ContentType') || ''; if (/sheet\.binary/.test(t)) throw new Error('This is a binary workbook (.xlsb). Save it as .xlsx in Excel first.'); if (/^application\/vnd\.ms-excel\.(sheet|template|addin)\.macroEnabled\.main\+xml$/.test(t) || t === CTM + 'template.main+xml') { o.setAttribute('ContentType', CTM + 'sheet.main+xml'); typed = true } }
    for (const d of [...cts.getElementsByTagNameNS(CT, 'Default')]) if (/vbaProject/.test(d.getAttribute('ContentType') || '')) { d.setAttribute('ContentType', CTM + 'printerSettings'); typed = true }
    const orphans = sweep(files, cts); if (orphans) { say(removed, 'Hidden part that nothing in the workbook used', orphans); typed = true }

    for (const rp of Object.keys(files).filter(k => k.endsWith('.rels'))) {
      if (!files[rp]) continue
      const part = rp.replace(/_rels\/([^/]*)\.rels$/, '$1'), rels = parse(files[rp], rp), gone = new Set()
      for (const r of [...rels.getElementsByTagNameNS(PR, 'Relationship')]) {
        const type = (r.getAttribute('Type') || '').split('/').pop(), target = r.getAttribute('Target') || '', ext = r.getAttribute('TargetMode') === 'External', to = ext ? null : real(files, resolve(part, target))
        let why = (DROP.find(d => d[0].test(type)) || [])[1]
        if (!why && ext && type === 'hyperlink') { if (!safeHref(target)) why = 'Link to a local file, network share or script' } else if (!why && ext) why = 'Content loaded from outside the file'
        if (!why && type === 'customXml' && files[to] && /DataMashup/.test(decode(files[to]))) why = 'Power Query'
        if (why) { say(removed, why); gone.add(r.getAttribute('Id')); r.remove(); if (to) { delete files[to]; delete files[relsPath(to)] } } else if (type === 'oleObject' || type === 'package') say(noted, 'Embedded object, kept but never opened here')
      }
      if (!gone.size) continue
      files[rp] = print(rels); typed = true
      if (!files[part] || !/\.(xml|vml)$/.test(part)) continue
      let x; try { x = parse(files[part], part) } catch (e) { if (/\.vml$/.test(part)) continue; throw e }
      const tabs = all(x, 'sheet').filter(e => e.parentNode.localName === 'sheets')
      for (const e of all(x, '*')) for (const a of [...e.attributes]) if ((a.namespaceURI === R || a.name === 'o:relid') && gone.has(a.value)) {
        if (ELEMENTS.includes(e.localName)) e.remove(); else if (e.localName === 'hyperlink' && !e.getAttribute('location')) e.remove(); else e.removeAttributeNode(a)
      }
      if (tabs.some(e => !e.parentNode)) { const left = tabs.filter(e => e.parentNode); for (const e of all(x, 'definedName')) if (e.hasAttribute('localSheetId')) { const i = left.indexOf(tabs[int(e.getAttribute('localSheetId'))]); if (i < 0) e.remove(); else e.setAttribute('localSheetId', i) } for (const v of all(x, 'workbookView')) { v.removeAttribute('activeTab'); v.removeAttribute('firstSheet') } }
      for (const n of ['externalReferences', 'oleObjects', 'controls', 'tableParts', 'hyperlinks', 'dataRefs', 'dataConsolidate']) for (const e of all(x, n)) if (!e.children.length) { const p = e.parentNode; e.remove(); if (p && p.localName === 'Choice' && !p.children.length) { const alt = p.parentNode; if (alt && alt.localName === 'AlternateContent') alt.remove() } }
      for (const n of ['AlternateContent']) for (const e of all(x, n)) if (!kids(e, 'Choice').some(c => c.children.length)) e.remove()
      files[part] = print(x)
    }
    for (const k of Object.keys(files)) {
      if (/\/(drawings|ctrlProps|diagrams)\/[^/]*\.(xml|vml)$/i.test(k)) {
        const s = decode(files[k]); if (!/macro/i.test(s) && !/o:href=/i.test(s)) continue
        const t = s.replace(/\smacro="[^"]+"/g, () => { say(removed, 'Macro assigned to a button or shape'); return ' macro=""' }).replace(/\sfmlaMacro="[^"]*"/g, () => { say(removed, 'Macro assigned to a button or shape'); return '' }).replace(/<x:FmlaMacro>[^<]*<\/x:FmlaMacro>/g, () => { say(removed, 'Macro assigned to a button or shape'); return '' }).replace(/\so:href="[^"]*"/gi, () => { say(removed, 'Content loaded from outside the file'); return '' })
        if (t !== s) files[k] = enc.encode(t)
      } else if (/\/tables\/[^/]*\.xml$/i.test(k)) {
        const x = parse(files[k], k), r = x.documentElement; if (r.getAttribute('tableType') === 'queryTable' || r.hasAttribute('connectionId')) { r.removeAttribute('tableType'); r.removeAttribute('connectionId'); for (const c of all(x, 'tableColumn')) c.removeAttribute('queryTableFieldId'); files[k] = print(x) }
      } else if (/\/xmlMaps\.xml$/i.test(k)) { const x = parse(files[k], k), b = all(x, 'DataBinding'); if (b.length) { b.forEach(e => e.remove()); files[k] = print(x) } } else if (/\/charts\/chart[^/]*\.xml$/i.test(k)) {
        const s = decode(files[k]); if (!/<c:f>[^<]*\[/.test(s)) continue
        const x = parse(files[k], k); let n = 0                          // series drawn from another workbook keep their numbers as plain values
        for (const f of all(x, 'f')) { if (!Calc.inspect(f.textContent).ext) continue; const ref = f.parentNode, cache = kids(ref).find(c => /Cache$/.test(c.localName)), C = ref.namespaceURI, inTx = ref.parentNode.localName === 'tx'; n++; if (inTx) { const v = x.createElementNS(C, 'c:v'); v.textContent = cache ? all(cache, 'v').map(e => e.textContent).join(' ') : ''; ref.replaceWith(v) } else { const lit = x.createElementNS(C, ref.localName === 'numRef' ? 'c:numLit' : 'c:strLit'); if (cache) lit.append(...cache.childNodes); ref.replaceWith(lit) } }
        if (n) { say(removed, 'Chart data linked to another workbook'); files[k] = print(x) }
      }
    }
    // Pivot tables fed from outside: their figures are already ordinary cells, so only the feed goes.
    for (const k of Object.keys(files).filter(k => /pivotCacheDefinition[^/]*\.xml$/i.test(k))) {
      const x = parse(files[k], k), src = kid(x.documentElement, 'cacheSource'), ws = kid(src, 'worksheetSource'); if (src && src.getAttribute('type') === 'worksheet' && ws && !ws.hasAttributeNS(R, 'id')) { if (x.documentElement.getAttribute('refreshOnLoad') === '1') { x.documentElement.removeAttribute('refreshOnLoad'); files[k] = print(x) } continue }
      say(removed, 'Pivot table fed from outside, now plain figures')
      const victims = new Set([k]); for (const rp of Object.keys(files).filter(q => /pivotTables\/_rels\//.test(q))) { const p = rp.replace(/_rels\/([^/]*)\.rels$/, '$1'); if (relList(files, p).some(r => r.part === k)) victims.add(p) }
      for (const rp of Object.keys(files).filter(q => q.endsWith('.rels'))) { const part = rp.replace(/_rels\/([^/]*)\.rels$/, '$1'), y = parse(files[rp], rp), ids = []; for (const r of [...y.getElementsByTagNameNS(PR, 'Relationship')]) if (r.getAttribute('TargetMode') !== 'External' && victims.has(real(files, resolve(part, r.getAttribute('Target'))))) { ids.push(r.getAttribute('Id')); r.remove() } if (!ids.length) continue; files[rp] = print(y); if (/workbook\.xml$/.test(part)) { const w = parse(files[part], part); for (const p of all(w, 'pivotCache')) if (ids.includes(p.getAttributeNS(R, 'id'))) p.remove(); for (const p of all(w, 'pivotCaches')) if (!p.children.length) p.remove(); files[part] = print(w) } }
      typed = true
    }
    if (typed) { sweep(files, cts); files['[Content_Types].xml'] = print(cts) }
    return { removed, noted, say }
  }

  // --- cells, read as text because a workbook can hold a million of them ---
  const ATTRS = `((?:\\s+[\\w:.-]+\\s*=\\s*(?:"[^"<]*"|'[^'<]*'))*)`
  const attrs = s => { const o = {}; for (const m of s.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/g)) o[m[1]] = unesc(m[2] ?? m[3]); return o }
  const setAttr = (s, k, v) => { const re = new RegExp(`(\\s)${k}\\s*=\\s*(?:"[^"]*"|'[^']*')`); return v == null ? s.replace(re, '') : re.test(s) ? s.replace(re, `$1${k}="${v}"`) : s + ` ${k}="${v}"` }
  const rawAttr = (raw, k, v) => { const e = /^<[\w.:-]+(?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*/.exec(raw)[0]; return setAttr(e, k, v) + raw.slice(e.length) }
  const isoSerial = s => { const n = Calc.readNumber(s.replace(/Z$/, '').replace('T', ' ')); return n ? n.v : null }
  const readCells = (xml, name, book, sh) => {
    if (/<!--|<!\[CDATA\[|<\?(?!xml\s)/.test(xml)) { const x = parse(xml, name), w = x.createTreeWalker(x, 128 | 64 | 8), drop = []; while (w.nextNode()) { const n = w.currentNode; if (n.nodeType === 4) drop.push([n, x.createTextNode(n.data)]); else drop.push([n]) } drop.forEach(([n, t]) => t ? n.replaceWith(t) : n.remove()); xml = text(x) }
    const m = new RegExp(`<((?:[A-Za-z_][\\w.-]*:)?)sheetData${ATTRS}\\s*(/?)>`).exec(xml); if (!m) throw new Error('Damaged file: ' + name + ' has no cells section.')
    const P = m[1], start = m.index + m[0].length, end = m[3] ? start : xml.indexOf(`</${P}sheetData>`, start); if (end < 0) throw new Error('Damaged file: ' + name + ' is cut short.')
    const rest = xml.slice(0, m.index) + `<${P}sheetData/>` + xml.slice(m[3] ? end : end + P.length + 12)
    const rows = new Map(), ROW = new RegExp(`\\s*<${P}row${ATTRS}\\s*(/?)>`, 'y'), CELL = new RegExp(`\\s*<${P}c${ATTRS}\\s*(/?)>`, 'y'), RE = new RegExp(`\\s*</${P}row>`, 'y')
    const FX = new RegExp(`<${P}f${ATTRS}\\s*(?:/>|>([^<]*)</${P}f>)`), VX = new RegExp(`<${P}v${ATTRS}\\s*(?:/>|>([^<]*)</${P}v>)`), IS = new RegExp(`<${P}is>[^]*?</${P}is>|<${P}is/>`), EXT = new RegExp(`<${P}extLst>[^]*?</${P}extLst>`), SHUT = `</${P}c>`, PLAIN = new RegExp(`^<${P}is>\\s*<${P}t${ATTRS.replace('(', '(?:')}\\s*(?:/>|>([^<]*)</${P}t>)\\s*</${P}is>$`)
    const body = xml.slice(start, end), shared = new Map(), wait = []; let at = 0, r = 0
    const eat = re => { re.lastIndex = at; const q = re.exec(body); if (q) at = re.lastIndex; return q }
    for (let rm; (rm = eat(ROW));) {
      const ra = rm[1] ? attrs(rm[1]) : {}; const n = ra.r ? +ra.r : r + 1; if (!(n > r && n <= ROWS)) throw new Odd('row order'); r = n
      const row = { a: setAttr(setAttr(rm[1], 'r', null), 'spans', null), hidden: on(ra.hidden), ht: ra.ht ? +ra.ht : null, own: on(ra.customHeight), s: on(ra.customFormat) ? int(ra.s) : null, cells: new Map() }; rows.set(r, row)
      if (rm[2]) continue
      let c = 0
      for (let cm; (cm = eat(CELL));) {
        const from = at, ca = attrs(cm[1]); let inner = ''
        if (!cm[2]) { const z = body.indexOf(SHUT, at); if (z < 0) throw new Odd('cell'); inner = body.slice(at, z); at = z + SHUT.length }
        if (ca.r) { const p = /^([A-Z]{1,3})(\d{1,7})$/.exec(ca.r); if (!p || +p[2] !== r) throw new Odd('cell reference'); const k = Calc.colNum(p[1]); if (k <= c || k > COLS) throw new Odd('cell order'); c = k } else c++
        const cell = { s: int(ca.s), v: null, f: null, raw: (ca.r ? '' : null) }
        let left = inner, t = ca.t || 'n', v = null
        const fm = inner && FX.exec(left); if (fm) left = left.replace(fm[0], ''); const vm = inner && VX.exec(left); if (vm) { left = left.replace(vm[0], ''); v = vm[2] === undefined ? '' : unesc(vm[2]) }
        if (t === 'inlineStr') { const im = IS.exec(left); if (im) { left = left.replace(im[0], ''); const sm = PLAIN.exec(im[0]); if (sm) cell.v = unx(unesc(sm[1] || '')); else { const x = parse(`<x xmlns="${M}"${P ? ` xmlns:${P.slice(0, -1)}="${M}"` : ''}>${im[0]}</x>`, name); cell.v = unx(all(x, 't').filter(e => !e.closest('rPh')).map(e => e.textContent).join('')) } } }
        if (left && /\S/.test(left)) { const em = EXT.exec(left); if (!em || /\S/.test(left.replace(em[0], ''))) throw new Odd('cell content') }
        if (vm || t === 'inlineStr') {
          if (t === 'n') cell.v = v === '' ? null : Number.isFinite(+v) ? +v : (() => { throw new Odd('number') })()
          else if (t === 's') { const i = +v, si = book.sst[i]; if (!si) throw new Error('Damaged file: ' + name + ' points at text that is not there.'); cell.v = si.t; cell.ss = i } else if (t === 'b') cell.v = on(v.trim()); else if (t === 'e') cell.v = ERR[v] || ERR['#VALUE!']; else if (t === 'str') cell.v = unx(v); else if (t === 'd') cell.v = isoSerial(v)
        }
        if (ca.cm) cell.cm = ca.cm
        if (fm) {
          const fa = attrs(fm[1]), f = fm[2] === undefined ? '' : unesc(fm[2]).replace(/\r?\n/g, ' ')
          if (!vm || (t === 'n' && v === '')) cell.v = undefined
          if (fa.t === 'shared') { cell.sh = fa.si; if (f) { cell.f = f; cell.shref = fa.ref; shared.set(fa.si, { f, r, c }) } else { const g = shared.get(fa.si); if (g) cell.f = Calc.shift(g.f, r - g.r, c - g.c); else wait.push([cell, r, c]) } } else if (fa.t === 'dataTable') { cell.f = ''; cell.keep = 'a what-if data table' } else if (f) { cell.f = f; if (fa.t === 'array' && fa.ref) cell.arr = fa.ref }
        }
        cell.raw = (ca.r ? '' : '\u0000') + body.slice(body.lastIndexOf('<', from - 1), at)
        if (cell.raw[0] === '\u0000') cell.raw = rawAttr(cell.raw.slice(1), 'r', a1(r, c))
        row.cells.set(c, cell)
      }
      if (!eat(RE)) throw new Odd('row')
    }
    if (/\S/.test(body.slice(at))) throw new Odd('sheet data')
    for (const [cell, y, x] of wait) { const g = shared.get(cell.sh); if (!g) throw new Odd('shared formula'); cell.f = Calc.shift(g.f, y - g.r, x - g.c) }
    Object.assign(sh, { P, rows, dom: parse(rest, name) })
  }

  // --- styles -------------------------------------------------------------
  const INDEXED = '000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF 000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF 800000 008000 000080 808000 800080 008080 C0C0C0 808080 9999FF 993366 FFFFCC CCFFFF 660066 FF8080 0066CC CCCCFF 000080 FF00FF FFFF00 00FFFF 800080 800000 008080 0000FF 00CCFF CCFFFF CCFFCC FFFF99 99CCFF FF99CC CC99FF FFCC99 3366FF 33CCCC 99CC00 FFCC00 FF9900 FF6600 666699 969696 003366 339966 003300 333300 993300 993366 333399 333333'.split(' ')
  const THEME = 'FFFFFF 000000 E7E6E6 44546A 4472C4 ED7D31 A5A5A5 FFC000 5B9BD5 70AD47 0563C1 954F72'.split(' ')
  const FONT = 'b i strike condense extend outline shadow u vertAlign sz color name family charset scheme'.split(' ')
  const tint = (hex, t) => {
    if (!t) return hex; let [r, g, b] = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16) / 255); const mx = Math.max(r, g, b), mn = Math.min(r, g, b); let l = (mx + mn) / 2, s = 0, h = 0
    if (mx !== mn) { const d = mx - mn; s = l > .5 ? d / (2 - mx - mn) : d / (mx + mn); h = (mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4) / 6 }
    l = t < 0 ? l * (1 + t) : l * (1 - t) + t; const q = l < .5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q, k = x => { x = (x + 1) % 1; return x < 1 / 6 ? p + (q - p) * 6 * x : x < .5 ? q : x < 2 / 3 ? p + (q - p) * (2 / 3 - x) * 6 : p }
    return [h + 1 / 3, h, h - 1 / 3].map(x => Math.round((s ? k(x) : l) * 255).toString(16).padStart(2, '0')).join('').toUpperCase()
  }
  class Styles {
    constructor (book) {
      const files = book.files; this.book = book; this.x = files[book.stylePath] ? parse(files[book.stylePath], 'Styles') : parse(BLANK_STYLES, 'Styles'); this.touched = !files[book.stylePath]
      this.theme = THEME; const tp = book.wbRels.find(r => r.type === 'theme'); if (tp && files[tp.part]) { const cs = all(parse(files[tp.part], 'Theme'), 'clrScheme')[0]; if (cs) { const g = n => { const e = kid(cs, n), c = e && e.children[0]; const v = c && (c.getAttribute('lastClr') || c.getAttribute('val')); return /^[0-9a-fA-F]{6}$/.test(v || '') ? v.toUpperCase() : null }; this.theme = ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'].map((n, i) => g(n) || THEME[i]) } }
      this.indexed = INDEXED; const ic = all(this.x, 'indexedColors')[0]; if (ic) this.indexed = kids(ic).map(c => (c.getAttribute('rgb') || 'FF000000').slice(-6))
      const root = this.x.documentElement, box = n => kid(root, n) || (() => { const e = this.el(n); const order = ['numFmts', 'fonts', 'fills', 'borders', 'cellStyleXfs', 'cellXfs', 'cellStyles', 'dxfs', 'tableStyles', 'colors', 'extLst'], i = order.indexOf(n); root.insertBefore(e, kids(root).find(k => order.indexOf(k.localName) > i) || null); return e })()
      this.box = { numFmts: kid(root, 'numFmts'), fonts: box('fonts'), fills: box('fills'), borders: box('borders'), cellXfs: box('cellXfs') }; this.mk = box
      this.fonts = kids(this.box.fonts); this.fills = kids(this.box.fills); this.borders = kids(this.box.borders); this.xfs = kids(this.box.cellXfs); this.dxfs = kids(kid(root, 'dxfs'), 'dxf')
      this.codes = new Map(kids(this.box.numFmts).map(n => [int(n.getAttribute('numFmtId')), n.getAttribute('formatCode') || 'General'])); this.cache = []; this.patched = new Map(); this.sigs = {}
    }
    el (n, a) { const p = this.x.documentElement.prefix, e = this.x.createElementNS(M, (p ? p + ':' : '') + n); for (const k in a) if (a[k] != null) e.setAttribute(k, a[k]); return e }
    color (e) {
      if (!e || on(e.getAttribute('auto'))) return null; let h = e.getAttribute('rgb'); if (h && /^[0-9a-fA-F]{6,8}$/.test(h)) h = h.slice(-6).toUpperCase(); else if (e.hasAttribute('theme')) h = this.theme[int(e.getAttribute('theme'))]; else if (e.hasAttribute('indexed')) { const i = int(e.getAttribute('indexed')); if (i >= 64) return null; h = this.indexed[i] } else return null
      return h ? '#' + tint(h, parseFloat(e.getAttribute('tint')) || 0) : null
    }
    font (e) { const flag = n => { const k = kid(e, n); return !!k && !['0', 'false', 'none'].includes(k.getAttribute('val')) }, g = n => { const k = kid(e, n); return k ? k.getAttribute('val') : null }; return { b: flag('b'), i: flag('i'), u: flag('u'), strike: flag('strike'), sz: parseFloat(g('sz')) || null, name: g('name'), color: this.color(kid(e, 'color')) } }
    fill (e) { const p = kid(e, 'patternFill'); if (!p) { const g = kid(e, 'gradientFill'), s = g && kid(g, 'stop'); return s ? this.color(kid(s, 'color')) : null } const t = p.getAttribute('patternType'); if (!t || t === 'none') return null; return this.color(kid(p, t === 'solid' ? 'fgColor' : 'bgColor')) || (t === 'solid' ? '#000000' : '#D9D9D9') }
    border (e) { const o = {}; if (e) for (const [k, n] of [['l', 'left'], ['r', 'right'], ['t', 'top'], ['b', 'bottom']]) { const s = kid(e, n) || kid(e, { left: 'start', right: 'end' }[n]), y = s && s.getAttribute('style'); if (y && y !== 'none') o[k] = { y, c: this.color(kid(s, 'color')) || '#000000' } } return o }
    code (id) { return this.codes.get(id) || V.SSF.get_table()[id] || 'General' }
    look (s) {
      let k = this.cache[s]; if (k) return k; const e = this.xfs[s] || this.xfs[0]; if (!e) return this.cache[s] = { b: false, i: false, u: false, strike: false, sz: 11, name: 'Calibri', color: null, fill: null, border: {}, id: 0, code: 'General', h: null, v: 'bottom', wrap: false, indent: 0, rot: 0, locked: true }
      const n = a => int(e.getAttribute(a)), al = kid(e, 'alignment'), pr = kid(e, 'protection'), f = this.font(this.fonts[n('fontId')]), id = n('numFmtId'), g = a => al && al.getAttribute(a)
      return this.cache[s] = { ...f, sz: f.sz || 11, name: f.name || 'Calibri', fill: this.fill(this.fills[n('fillId')]), border: this.border(this.borders[n('borderId')]), id, code: this.code(id), h: g('horizontal') && g('horizontal') !== 'general' ? g('horizontal') : null, v: g('vertical') || 'bottom', wrap: on(g('wrapText')), indent: int(g('indent')), rot: int(g('textRotation')), locked: !(pr && pr.getAttribute('locked') === '0') }
    }
    dxf (i) { const e = this.dxfs[i]; if (!e) return {}; const f = kid(e, 'font') ? this.font(kid(e, 'font')) : {}, fl = kid(e, 'fill'), p = fl && kid(fl, 'patternFill'), o = {}; for (const k of ['b', 'i', 'u', 'strike', 'color']) if (f[k]) o[k] = f[k]; if (p) o.fill = this.color(kid(p, 'bgColor')) || this.color(kid(p, 'fgColor')); const b = kid(e, 'border'); if (b) o.border = this.border(b); return o }
    intern (kind, list, e) { const sig = text({ documentElement: e }), m = this.sigs[kind] || (this.sigs[kind] = new Map(list.map((q, i) => [text({ documentElement: q }), i]).reverse())); if (m.has(sig)) return m.get(sig); this.box[kind].appendChild(e); list.push(e); this.box[kind].setAttribute('count', list.length); m.set(sig, list.length - 1); this.touched = true; return list.length - 1 }
    // A style like s with the given changes. Existing styles are never altered.
    patch (s, p) {
      const sig = s + JSON.stringify(p); if (this.patched.has(sig)) return this.patched.get(sig)
      const src = this.xfs[s] || this.xfs[0], e = src ? src.cloneNode(true) : this.el('xf', { numFmtId: 0, fontId: 0, fillId: 0, borderId: 0, xfId: 0 }), n = a => int(e.getAttribute(a)), has = k => Object.hasOwn(p, k)
      if (['b', 'i', 'u', 'strike', 'sz', 'name', 'color'].some(has)) {
        const f = (this.fonts[n('fontId')] || this.el('font')).cloneNode(true), put = (k, a) => { const q = kid(f, k); if (q) q.remove(); if (a) f.appendChild(this.el(k, a)) }
        for (const k of ['b', 'i', 'u', 'strike']) if (has(k)) put(k, p[k] ? {} : null)
        if (has('sz')) put('sz', { val: p.sz }); if (has('name')) { put('name', { val: p.name }); put('scheme', null); put('family', null) } if (has('color')) put('color', p.color ? { rgb: 'FF' + p.color } : null)
        ;[...f.children].sort((a, b) => FONT.indexOf(a.localName) - FONT.indexOf(b.localName)).forEach(k => f.appendChild(k)); e.setAttribute('fontId', this.intern('fonts', this.fonts, f)); e.setAttribute('applyFont', 1)
      }
      if (has('fill')) { const f = this.el('fill'), q = this.el('patternFill', { patternType: p.fill ? 'solid' : 'none' }); f.appendChild(q); if (p.fill) { q.appendChild(this.el('fgColor', { rgb: 'FF' + p.fill })); q.appendChild(this.el('bgColor', { indexed: 64 })) } e.setAttribute('fillId', p.fill ? this.intern('fills', this.fills, f) : 0); e.setAttribute('applyFill', 1) }
      if (has('border')) { const b = (this.borders[n('borderId')] || this.el('border')).cloneNode(true); for (const [k, nm] of [['l', 'left'], ['r', 'right'], ['t', 'top'], ['b', 'bottom']]) if (Object.hasOwn(p.border, k)) { let q = kid(b, nm); if (!q) b.appendChild(q = this.el(nm)); q.replaceChildren(); q.removeAttribute('style'); if (p.border[k]) { q.setAttribute('style', p.border[k]); q.appendChild(this.el('color', { auto: 1 })) } } const o = ['start', 'end', 'left', 'right', 'top', 'bottom', 'diagonal', 'vertical', 'horizontal']; [...b.children].sort((a, c) => o.indexOf(a.localName) - o.indexOf(c.localName)).forEach(k => b.appendChild(k)); e.setAttribute('borderId', this.intern('borders', this.borders, b)); e.setAttribute('applyBorder', 1) }
      if (has('code')) { const t = V.SSF.get_table(); let id = -1; for (let i = 0; i < 50 && id < 0; i++) if (t[i] === p.code && !this.codes.has(i)) id = i; if (p.code === 'date') id = 14; if (id < 0) for (const [i, c] of this.codes) if (c === p.code) id = i; if (id < 0) { id = Math.max(163, ...this.codes.keys()) + 1; this.codes.set(id, p.code); if (!this.box.numFmts) this.box.numFmts = this.mk('numFmts'); this.box.numFmts.appendChild(this.el('numFmt', { numFmtId: id, formatCode: p.code })); this.box.numFmts.setAttribute('count', this.box.numFmts.children.length) } e.setAttribute('numFmtId', id); e.setAttribute('applyNumberFormat', 1) }
      if (has('quote')) e.setAttribute('quotePrefix', 1)
      if (['h', 'v', 'wrap'].some(has)) { let a = kid(e, 'alignment'); if (!a) e.insertBefore(a = this.el('alignment'), e.firstElementChild); const set = (k, v) => v == null ? a.removeAttribute(k) : a.setAttribute(k, v); if (has('h')) set('horizontal', p.h); if (has('v')) set('vertical', p.v); if (has('wrap')) set('wrapText', p.wrap ? 1 : null); e.setAttribute('applyAlignment', 1) }
      const id = this.intern('cellXfs', this.xfs, e); this.patched.set(sig, id); return id
    }
  }
  const BLANK_STYLES = H + `<styleSheet xmlns="${M}"><fonts count="1"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`

  // --- number formats ---
  const localDate = v => { const d = Calc.ymd(v); return new Date(Date.UTC(d.y, d.m - 1, d.d)).toLocaleDateString(undefined, { timeZone: 'UTC', day: '2-digit', month: '2-digit', year: 'numeric' }) }
  const sections = code => { const o = ['']; let q = false; for (let i = 0; i < code.length; i++) { const c = code[i]; if (c === '\\') { o[o.length - 1] += c + (code[++i] || ''); continue } if (c === '"') q = !q; if (c === ';' && !q) o.push(''); else o[o.length - 1] += c } return o }
  const INK = { black: '#000000', blue: '#0000ff', cyan: '#00a0a0', green: '#008000', magenta: '#c000c0', red: '#ff0000', white: '#ffffff', yellow: '#b8a000' }
  const isDate = l => l.id === 14 || V.SSF.is_date(l.code)
  const show = (v, l, d1904) => {
    if (v == null) return { t: '' }; if (v instanceof XErr) return { t: v.code }; if (typeof v === 'boolean') return { t: v ? 'TRUE' : 'FALSE' }
    if (typeof v === 'string') { if (!l.code.includes('@') || l.code === '@') return { t: v }; try { return { t: V.SSF.format(l.code, v) } } catch { return { t: v } } }
    let ink = null
    if (l.code.includes('[')) { const s = sections(l.code), m = /\[(black|blue|cyan|green|magenta|red|white|yellow)\]/i.exec(s[v < 0 && s.length > 1 ? 1 : v === 0 && s.length > 2 ? 2 : 0]); if (m) ink = INK[m[1].toLowerCase()] }
    try { if (l.id === 14) return { t: v < 0 ? '#####' : localDate(v) }; if (l.id === 22) return { t: v < 0 ? '#####' : localDate(v) + ' ' + V.SSF.format('h:mm', v, { date1904: d1904 }) }; const t = V.SSF.format(l.code, v, { date1904: d1904 }); return { t: t === '' && v < 0 && isDate(l) ? '#####' : t, ink } } catch { return { t: Calc.general(v) } }
  }

  // --- the workbook -------------------------------------------------------
  const ORDER = 'sheetPr dimension sheetViews sheetFormatPr cols sheetData sheetCalcPr sheetProtection protectedRanges scenarios autoFilter sortState dataConsolidate customSheetViews mergeCells phoneticPr conditionalFormatting dataValidations hyperlinks printOptions pageMargins pageSetup headerFooter rowBreaks colBreaks customProperties cellWatches ignoredErrors smartTags drawing legacyDrawing legacyDrawingHF drawingHF picture oleObjects controls webPublishItems tableParts extLst'.split(' ')
  const WORDER = 'fileVersion fileSharing workbookPr workbookProtection AlternateContent revisionPtr bookViews sheets functionGroups externalReferences definedNames calcPr oleSize customWorkbookViews pivotCaches smartTagPr smartTagTypes webPublishing fileRecoveryPr webPublishObjects extLst'.split(' ')
  const FX = ['formula', 'formula1', 'formula2', 'f', 'calculatedColumnFormula', 'totalsRowFormula']
  const areasOf = s => (s || '').trim().split(/\s+/).filter(Boolean).map(t => { const a = readArea(t); return a && box(a) }).filter(Boolean)
  const box = a => ({ r1: a.kind === 'cols' ? 1 : Math.min(a.a.r, a.b.r), c1: a.kind === 'rows' ? 1 : Math.min(a.a.c, a.b.c), r2: a.kind === 'cols' ? ROWS : Math.max(a.a.r, a.b.r), c2: a.kind === 'rows' ? COLS : Math.max(a.a.c, a.b.c) })
  const hits = (p, q) => p.r1 <= q.r2 && q.r1 <= p.r2 && p.c1 <= q.c2 && q.c1 <= p.c2, inside = (p, q) => p.r1 >= q.r1 && p.r2 <= q.r2 && p.c1 >= q.c1 && p.c2 <= q.c2
  let ids = 1

  class Book {
    constructor (bytes) {
      this.bytes = bytes; this.files = unzip(bytes); const rep = scrub(this.files); this.report = { removed: rep.removed, noted: rep.noted }; this.say = rep.say
      this.undoList = []; this.redoList = []; this.gen = 0; this.rec = null; this.urls = new Map()
      const main = relList(this.files, '').find(r => r.type === 'officeDocument'); if (!main || !this.files[main.part]) throw new Error('Damaged file: the workbook part is missing.')
      this.wbPath = main.part; this.wb = parse(this.files[this.wbPath], 'Workbook'); const root = this.wb.documentElement
      if (/purl\.oclc\.org/.test(root.namespaceURI)) throw new Error('This file uses the “Strict Open XML” format. Save it as a normal .xlsx in Excel first.')
      if (root.namespaceURI !== M || root.localName !== 'workbook') throw new Error('This is not an Excel workbook.')
      this.readRels(); this.date1904 = on((kid(root, 'workbookPr') || root).getAttribute('date1904')); Calc.setEpoch(this.date1904)
      this.wbTouched = false; this.gonePlain = new Set(); this.cleanNames(); this.readStrings(); this.styles = new Styles(this)
      this.sheets = []
      for (const e of kids(kid(root, 'sheets'), 'sheet')) {
        const rel = this.wbRels.find(r => r.id === e.getAttributeNS(R, 'id'))
        const sh = { id: ids++, el: e, name: e.getAttribute('name') || 'Sheet', state: e.getAttribute('state') || 'visible', part: rel && rel.part, kind: rel && rel.type === 'worksheet' ? 'sheet' : 'chart', rows: null, touched: false, unshare: false }
        if (!rel || !this.files[sh.part]) throw new Error('Damaged file: the sheet “' + sh.name + '” is missing.')
        this.sheets.push(sh)
      }
      if (!this.sheets.length) throw new Error('This workbook has no sheets.')
      this.readNames(); for (const sh of this.sheets) if (sh.kind === 'sheet') this.readSheet(sh)
      this.readTables(); this.changed = this.report.removed.length > 0; this.engine = new Calc.Engine(this); this.engine.all(true)
    }
    close () { for (const u of this.urls.values()) URL.revokeObjectURL(u.url); this.urls.clear(); this.undoList = []; this.redoList = [] }
    readRels () { this.wbRels = relList(this.files, this.wbPath); const f = t => (this.wbRels.find(r => r.type === t) || {}).part; const dir = this.wbPath.replace(/[^/]*$/, ''); this.stylePath = f('styles') || dir + 'styles.xml'; this.sstPath = f('sharedStrings') || dir + 'sharedStrings.xml' }
    sheetByName (n) { n = n.toLowerCase(); return this.sheets.find(s => s.name.toLowerCase() === n) || null }

    // --- reading ---
    readStrings () {
      this.sst = []; this.sstMap = new Map(); this.sstX = this.files[this.sstPath] ? parse(this.files[this.sstPath], 'Shared text') : parse(H + `<sst xmlns="${M}"/>`, 'Shared text')
      for (const si of kids(this.sstX.documentElement, 'si')) { const rich = !!kid(si, 'r'), t = unx((rich ? kids(si, 'r').map(r => { const q = kid(r, 't'); return q ? q.textContent : '' }) : kids(si, 't').map(q => q.textContent)).join('')); if (!rich && !this.sstMap.has(t)) this.sstMap.set(t, this.sst.length); this.sst.push({ t, el: si, rich }) }
    }
    string (t) { let i = this.sstMap.get(t); if (i === undefined) { const p = this.sstX.documentElement.prefix, q = n => this.sstX.createElementNS(M, (p ? p + ':' : '') + n), si = q('si'), e = q('t'); if (/^\s|\s$|[\n\t]/.test(t)) e.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve'); e.textContent = inx(t); si.appendChild(e); this.sstX.documentElement.appendChild(si); i = this.sst.length; this.sst.push({ t, el: si, rich: false, fresh: true }); this.sstMap.set(t, i) } return i }
    cleanNames () {
      const bad = new Set(), els = all(this.wb, 'definedName')
      for (const e of els) { const q = Calc.inspect(e.textContent), run = ['xlm', 'function', 'vbProcedure', 'macro'].some(a => on(e.getAttribute(a))) || /auto_(open|close|activate|deactivate)/i.test(e.getAttribute('name')); if (!run && !q.ext && !q.banned.length) continue; this.say(this.report.removed, run ? 'Macro name' : q.banned.length ? 'Named formula that calls outside the workbook' : 'Name linked to another workbook'); bad.add((e.getAttribute('name') || '').toLowerCase()); e.remove(); this.wbTouched = true }
      const box = all(this.wb, 'definedNames')[0]; if (box && !box.children.length) box.remove(); for (const e of all(this.wb, 'webPublishObjects')) { e.remove(); this.wbTouched = true }
      this.gonePlain = bad
    }
    readNames () { this.names = all(this.wb, 'definedName').map(e => ({ name: e.getAttribute('name') || '', sheet: e.hasAttribute('localSheetId') ? this.sheets[int(e.getAttribute('localSheetId'))] || null : null, f: e.textContent, el: e })) }
    // A formula that would reach outside becomes the value it last had.
    outside (f) { if (!/[\[|(!]/.test(f) && !this.gonePlain.size) return null; if (!this.gonePlain.size && !/\[\d|\||_xll|WEBSERVICE|IMAGE|RTD|DDE|CALL|REGISTER|EXEC|INITIATE|POKE|REQUEST|EVALUATE|RUN|FOPEN|FWRITE|FREAD|SQL|STOCK|PY\(|COPILOT|TRANSLATE|DETECT|CUBE|IMPORT|GOOGLE|QUERY/i.test(f)) return null; const q = Calc.inspect(f); if (q.banned.length) return 'Formula that calls outside the workbook (' + q.banned[0] + ')'; if (q.ext) return 'Formula linked to another workbook'; if (this.gonePlain.size && !q.bad && Calc.tokenise(f).some(t => t.t === 'name' && this.gonePlain.has(t.name.toLowerCase()))) return 'Formula that used a removed name'; return null }
    readSheet (sh) {
      const s = noDtd(decode(this.files[sh.part]), sh.name)
      try { readCells(s, sh.name, this, sh) } catch (e) { if (!(e instanceof Odd)) throw e; try { readCells(text(parse(s, sh.name)), sh.name, this, sh) } catch (y) { if (y instanceof Odd) throw new Error('Damaged file: the cells of “' + sh.name + '” are not laid out as Excel would (' + y.message + ').'); throw y } }
      for (const row of sh.rows.values()) for (const cell of row.cells.values()) if (cell.f != null) { const why = this.outside(cell.f); if (why) { this.say(this.report.removed, why); this.plain(cell); sh.touched = sh.unshare = true } }
      for (const e of all(sh.dom, '*')) if (FX.includes(e.localName) && this.outside(e.textContent)) { const rule = e.closest('cfRule,dataValidation') || (function up (n) { while (n && !/^(cfRule|dataValidation|sparkline)$/.test(n.localName)) n = n.parentNode; return n })(e); if (rule && rule.parentNode) { const p = rule.parentNode; rule.remove(); if (!p.children.length) p.remove(); this.say(this.report.removed, 'Rule that reaches outside the workbook'); sh.touched = true } }
      this.derive(sh)
    }
    plain (cell) { cell.f = null; cell.arr = cell.sh = cell.shref = cell.cm = undefined; if (cell.v === undefined) cell.v = null; cell.raw = null }
    // Everything about a sheet that is worked out from its XML.
    derive (sh) {
      const x = sh.dom.documentElement, g = n => kid(x, n)
      this.measure(sh)
      const fp = g('sheetFormatPr'); sh.defH = fp && parseFloat(fp.getAttribute('defaultRowHeight')) || 15; sh.defW = fp && parseFloat(fp.getAttribute('defaultColWidth')) || (fp && int(fp.getAttribute('baseColWidth'), 8) || 8) + .7109375; sh.zeroH = !!fp && on(fp.getAttribute('zeroHeight'))
      sh.cols = kids(g('cols'), 'col').map(c => ({ min: int(c.getAttribute('min')), max: Math.min(COLS, int(c.getAttribute('max'))), a: Object.fromEntries([...c.attributes].filter(a => a.name !== 'min' && a.name !== 'max').map(a => [a.name, a.value])) })).sort((p, q) => p.min - q.min)
      sh.merges = kids(g('mergeCells'), 'mergeCell').flatMap(m => areasOf(m.getAttribute('ref')))
      const sv = kid(g('sheetViews'), 'sheetView'), pane = kid(sv, 'pane'); sh.frozen = pane && /^frozen/.test(pane.getAttribute('state') || '') ? { r: int(pane.getAttribute('ySplit')), c: int(pane.getAttribute('xSplit')) } : { r: 0, c: 0 }; sh.lines = !(sv && sv.getAttribute('showGridLines') === '0')
      const af = g('autoFilter'); sh.filtered = af && kids(af, 'filterColumn').length ? areasOf(af.getAttribute('ref'))[0] : null
      const pr = g('sheetProtection'); sh.locked = !!pr && on(pr.getAttribute('sheet'))
      sh.cf = kids(x, 'conditionalFormatting').map(c => ({ areas: areasOf(c.getAttribute('sqref')), rules: kids(c, 'cfRule').map(r => ({ type: r.getAttribute('type'), op: r.getAttribute('operator'), pr: int(r.getAttribute('priority'), 999), stop: on(r.getAttribute('stopIfTrue')), dxf: r.hasAttribute('dxfId') ? int(r.getAttribute('dxfId')) : null, f: kids(r, 'formula').map(f => f.textContent), el: r })) })).filter(c => c.areas.length)
      sh.dv = kids(g('dataValidations'), 'dataValidation').map(d => ({ areas: areasOf(d.getAttribute('sqref')), type: d.getAttribute('type'), hide: on(d.getAttribute('showDropDown')), stop: on(d.getAttribute('showErrorMessage')) && (d.getAttribute('errorStyle') || 'stop') === 'stop', msg: d.getAttribute('error'), f: (kid(d, 'formula1') || { textContent: '' }).textContent }))
      const rel = relList(this.files, sh.part); sh.rel = rel
      sh.links = kids(g('hyperlinks'), 'hyperlink').map(h => { const r = rel.find(q => q.id === h.getAttributeNS(R, 'id')); return { areas: areasOf(h.getAttribute('ref')), href: r ? safeHref(r.target + (h.getAttribute('location') ? '#' + h.getAttribute('location') : '')) : null, to: r ? null : h.getAttribute('location') } })
      sh.pivots = rel.filter(r => r.type === 'pivotTable' && this.files[r.part]).flatMap(r => areasOf((kid(parse(this.files[r.part], 'Pivot table').documentElement, 'location') || x).getAttribute('ref')))
      sh.notes = new Map(); for (const r of rel) { if (r.type === 'comments' && this.files[r.part]) for (const c of all(parse(this.files[r.part], 'Notes'), 'comment')) sh.notes.set(c.getAttribute('ref'), all(c, 't').map(t => t.textContent).join('')); if (r.type === 'threadedComment' && this.files[r.part]) { const by = {}; for (const c of all(parse(this.files[r.part], 'Comments'), 'threadedComment')) { const k = c.getAttribute('ref'), t = (kid(c, 'text') || { textContent: '' }).textContent; (by[k] = by[k] || []).push(t) } for (const k in by) sh.notes.set(k, by[k].join('\n')) } }
      sh.art = this.readArt(sh); this.scanArrays(sh)
    }
    measure (sh) { let r = 0, c = 0; for (const [y, row] of sh.rows) { let any = false; for (const [x, cell] of row.cells) if (cell.v != null || cell.f != null || cell.s) { any = true; if (x > c) c = x } if (any && y > r) r = y } sh.maxR = r; sh.maxC = c }
    scanArrays (sh) { sh.arrays = []; for (const row of sh.rows.values()) for (const cell of row.cells.values()) if (cell.arr) { const a = readArea(cell.arr); if (a) sh.arrays.push(box(a)) } }
    readArt (sh) {
      const out = [], d = sh.rel.find(r => r.type === 'drawing'); if (!d || !this.files[d.part]) return out
      const rel = relList(this.files, d.part), x = parse(this.files[d.part], 'Drawing'), pos = e => e && { c: int((kid(e, 'col') || {}).textContent), cx: int((kid(e, 'colOff') || {}).textContent) / 9525, r: int((kid(e, 'row') || {}).textContent), rx: int((kid(e, 'rowOff') || {}).textContent) / 9525 }
      for (const an of kids(x.documentElement)) {
        if (!/Anchor$/.test(an.localName)) continue; const ext = kid(an, 'ext'), p = kid(an, 'pos'), o = { from: pos(kid(an, 'from')) || { c: 0, cx: p ? int(p.getAttribute('x')) / 9525 : 0, r: 0, rx: p ? int(p.getAttribute('y')) / 9525 : 0 }, to: pos(kid(an, 'to')), w: ext && int(ext.getAttribute('cx')) / 9525, h: ext && int(ext.getAttribute('cy')) / 9525, label: 'Drawing' }
        const pic = kid(an, 'pic'), blip = pic && all(pic, 'blip')[0], ch = all(an, 'chart')[0]
        if (blip) { const r = rel.find(q => q.id === blip.getAttributeNS(R, 'embed')); o.img = r && r.part; o.label = 'Picture' } else if (ch) { const r = rel.find(q => q.id === ch.getAttributeNS(R, 'id')); o.label = 'Chart'; if (r && this.files[r.part]) { const t = kid(all(parse(this.files[r.part], 'Chart'), 'chart')[0], 'title'), s = t ? all(t, 't').map(q => q.textContent).join('') : ''; if (s) o.label = 'Chart: ' + s } } else { const t = all(an, 't').map(q => q.textContent).join(' ').trim(); if (t) o.label = t.slice(0, 200); if (!t && all(an, 'cxnSp').length) o.line = true }
        out.push(o)
      }
      return out
    }
    image (part, ready) { let u = this.urls.get(part); if (!u) { const t = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp' }[(part.split('.').pop() || '').toLowerCase()]; if (!t || !this.files[part]) return null; u = { url: URL.createObjectURL(new Blob([this.files[part]], { type: t })), img: new Image(), ok: false }; u.img.onload = () => { u.ok = true; ready() }; u.img.src = u.url; this.urls.set(part, u) } return u.ok ? u.img : null }
    readTables () {
      this.tables = []; this.tableX = new Map()
      for (const sh of this.sheets) if (sh.rel) for (const r of sh.rel) if (r.type === 'table' && this.files[r.part]) { const x = parse(this.files[r.part], 'Table'), e = x.documentElement, a = areasOf(e.getAttribute('ref'))[0]; if (!a) continue; const t = { name: e.getAttribute('displayName') || e.getAttribute('name') || '', sh, ...a, head: int(e.getAttribute('headerRowCount'), 1), tot: int(e.getAttribute('totalsRowCount')), cols: all(x, 'tableColumn').map(c => unx(c.getAttribute('name') || '')), part: r.part, style: (kid(e, 'tableStyleInfo') || e).getAttribute('name') || '', stripes: on((kid(e, 'tableStyleInfo') || e).getAttribute('showRowStripes')) }; this.tables.push(t) }
    }
    colAt (sh, c) { for (const k of sh.cols) { if (c < k.min) return null; if (c <= k.max) return k.a } return null }
    cell (sh, r, c) { const row = sh.rows.get(r); return row ? row.cells.get(c) || null : null }
    styleAt (sh, r, c) { const row = sh.rows.get(r), cell = row && row.cells.get(c); if (cell) return cell.s; if (row && row.s != null) return row.s; const k = this.colAt(sh, c); return k && k.style ? int(k.style) : 0 }
    format (v, s) { return show(v, this.styles.look(s), this.date1904) }
    // What the formula bar shows, and what typing it again would give back.
    source (sh, r, c) {
      const cell = this.cell(sh, r, c); if (!cell) return ''; if (cell.f != null && !cell.keep) return '=' + Calc.toShow(cell.f); const v = cell.v, l = this.styles.look(cell.s)
      if (v == null) return ''; if (typeof v === 'number') { if (isDate(l)) { try { if (v >= 0) { const hasD = l.id === 14 || /[yd]/i.test(l.code.replace(/"[^"]*"|\[[^\]]*\]/g, '')), t = Math.abs(v % 1) > 1e-9 ? V.SSF.format(Math.round(v % 1 * 86400) % 60 ? 'h:mm:ss' : 'h:mm', v % 1) : ''; const d = hasD || v >= 1 ? localDate(v) : ''; return (d + (d && t ? ' ' : '') + t) || localDate(v) } } catch {} } if (/%/.test(l.code)) return Calc.general(+(v * 100).toPrecision(15)) + '%'; return Calc.general(v) }
      if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE'; if (v instanceof XErr) return v.code; return l.code !== '@' && this.looksLive(v) ? "'" + v : v
    }

    // Text that would turn into something else if it were typed again.
    looksLive (t) { const s = t.trim(); return /^[=']/.test(t) || ERR[s.toUpperCase()] || /^(true|false)$/i.test(s) || (!/^[-+]?\d{16,}$|^0\d+$/.test(s) && !!Calc.readNumber(t)) }

    // --- editing: every change goes through edit(), so it can be undone ---
    snapshot (which) {
      const vals = []; for (const n of new Set(this.engine.nodes.values())) { const push = c => c && vals.push([c, c.v, c.stale, c.raw]); if (n.arr) { for (let r = n.arr.r1; r <= n.arr.r2; r++) for (let c = n.arr.c1; c <= n.arr.c2; c++) push(this.cell(n.sh, r, c)) } else push(n.cell) }
      return { files: { ...this.files }, wb: this.wb.cloneNode(true), order: this.sheets.map(s => s), vals, size: which.reduce((n, s) => n + (s.rows ? s.rows.size : 0), 0) * 6 + vals.length, sheets: which.filter(s => s.rows).map(sh => ({ sh, name: sh.name, state: sh.state, part: sh.part, dom: sh.dom.cloneNode(true), rows: new Map([...sh.rows].map(([r, row]) => [r, { ...row, cells: new Map(row.cells) }])), unshare: sh.unshare })), names: this.sheets.map(s => [s, s.name, s.state]) }
    }
    restore (snap) {
      this.files = Object.assign(Object.create(null), snap.files); this.wb = snap.wb; this.wbTouched = true; this.sheets = snap.order; this.readRels()
      const els = kids(kid(this.wb.documentElement, 'sheets'), 'sheet'); this.sheets.forEach((s, i) => { s.el = els[i] }); for (const [s, n, st] of snap.names) { s.name = n; s.state = st }
      for (const p of snap.sheets) Object.assign(p.sh, { dom: p.dom, rows: p.rows, part: p.part, touched: true, unshare: p.sh.unshare || p.unshare })
      for (const [c, v, st, raw] of snap.vals) { c.v = v; c.stale = st; c.raw = raw }
      this.readNames(); for (const s of this.sheets) if (s.rows) this.derive(s); this.readTables(); this.engine.rebuild()
    }
    edit (fn, big, info) {
      const rec = this.rec = { cells: new Map(), snap: big ? this.snapshot(Array.isArray(big) ? big : this.sheets) : null, info }; let out
      try { out = fn() } catch (e) { this.rec = null; if (rec.snap) this.restore(rec.snap); else { for (const x of rec.cells.values()) this.place(x.sh, x.r, x.c, x.before); for (const f of (rec.fix || []).reverse()) this.heading(f[0], f[1], f[2]) } throw e }
      this.rec = null; const list = [...rec.cells.values()]; if (!rec.snap && !list.length) return out
      for (const x of list) x.after = this.cell(x.sh, x.r, x.c)
      if (rec.snap) { for (const s of this.sheets) if (s.rows) this.derive(s); this.readTables(); this.engine.rebuild() } else this.settle(list)
      this.lastRun = this.engine.edit(rec.snap ? list : this.moved(list))
      this.undoList.push(rec); this.redoList = []; this.done(); let n = 0; for (let i = this.undoList.length - 1; i >= 0; i--) { n += this.undoList[i].snap ? this.undoList[i].snap.size : this.undoList[i].cells.size; if (n > 3e6 || this.undoList.length - i > 200) { this.undoList.splice(0, i + 1); break } }
      return out
    }
    // Cells whose content changed. Where only the look changed, nothing needs working out again.
    moved (list) { return list.filter(({ sh, r, c, before: p, after: q }) => { const same = p && q && p.f === q.f && p.arr === q.arr && q.v !== undefined && (q.f != null || p.v === q.v); if (same && q.f != null) { const n = this.engine.nodes.get(Calc.key(sh, r, c)); if (n && n.r === r && n.c === c) n.cell = q; else return true } return !same }) }
    settle (list) { const seen = new Set(list.map(x => x.sh)); for (const s of seen) { let grow = false; for (const x of list) if (x.sh === s) { if (x.after) { s.maxR = Math.max(s.maxR, x.r); s.maxC = Math.max(s.maxC, x.c) } else if (x.r === s.maxR || x.c === s.maxC) grow = true; if ((x.before && x.before.arr) || (x.after && x.after.arr)) grow = true } if (grow) { this.measure(s); this.scanArrays(s) } } }
    done () { this.changed = true; this.edited = true; this.gen++; for (const s of this.sheets) s.touched = s.touched || false }
    back (from, to) { const rec = from.pop(); if (!rec) return null; if (rec.snap) { const now = this.snapshot(rec.snap.sheets.map(s => s.sh).concat(this.sheets.filter(s => !rec.snap.order.includes(s)))); this.restore(rec.snap); rec.snap = now } else { const list = [], un = from === this.undoList; for (const f of un ? [...rec.fix || []].reverse() : rec.fix || []) this.heading(f[0], f[1], un ? f[2] : f[3]); for (const x of rec.cells.values()) { this.place(x.sh, x.r, x.c, from === this.undoList ? x.before : x.after); list.push({ sh: x.sh, r: x.r, c: x.c, before: x.after, after: this.cell(x.sh, x.r, x.c) }) } this.settle(list); this.engine.edit(this.moved(list)) } to.push(rec); this.done(); return rec }
    // Several entries made by one action are one step to undo.
    group (fn) { const n = this.undoList.length; try { fn() } finally { const g = this.undoList.splice(n); if (g.length > 1 && g.every(r => !r.snap)) { const m = g[0]; for (const r of g.slice(1)) { for (const [k, x] of r.cells) m.cells.has(k) ? m.cells.get(k).after = x.after : m.cells.set(k, x); if (r.fix) m.fix = (m.fix || []).concat(r.fix) } this.undoList.push(m) } else this.undoList.push(...g) } }
    undo () { return this.back(this.undoList, this.redoList) }
    redo () { return this.back(this.redoList, this.undoList) }
    place (sh, r, c, cell) { let row = sh.rows.get(r); if (!cell) { if (row) row.cells.delete(c) } else { if (!row) sh.rows.set(r, row = { a: '', hidden: false, ht: null, own: false, s: null, cells: new Map() }); row.cells.set(c, cell) } sh.touched = true }
    set (sh, r, c, cell) {
      const before = this.cell(sh, r, c), k = Calc.key(sh, r, c)
      if ((before && before.sh != null) || (before && before.shref)) sh.unshare = true
      const t = this.tables.find(t => t.sh === sh && t.head && r === t.r1 && c >= t.c1 && c <= t.c2)
      if (t && (cell ? cell.v : null) !== (before ? before.v : null)) this.renameColumn(t, c - t.c1, cell && cell.f == null ? cell.v : null)
      if (!this.rec.cells.has(k)) this.rec.cells.set(k, { sh, r, c, before }); if (cell && cell.v == null && cell.f == null && !cell.s && !(sh.rows.get(r) || {}).s && !this.colAt(sh, c)) cell = null; this.place(sh, r, c, cell)
    }
    // A table's column names live in its own part as well, and Excel calls the file damaged if they differ.
    renameColumn (t, i, v) {
      const name = v == null ? '' : typeof v === 'string' ? v : Calc.general(+v); if (!name.trim()) throw new Error('A table heading cannot be empty, or a formula.'); if (t.cols.some((n, j) => j !== i && n.toLowerCase() === name.toLowerCase())) throw new Error('Another column of this table already has that heading.')
      const used = this.sheets.some(s => s.rows && [...s.rows.values()].some(row => [...row.cells.values()].some(c => c.f && /\[/.test(c.f) && Calc.tokenise(c.f).some(q => q.t === 'tbl' && (!q.table || q.table.toLowerCase() === t.name.toLowerCase()) && q.inner.toLowerCase().includes(t.cols[i].toLowerCase()))))); if (used) throw new Error('Formulas refer to this heading by name. Rename it in Excel, which updates them.')
      const x = parse(this.files[t.part], 'Table'); all(x, 'tableColumn')[i].setAttribute('name', inx(name)); this.files[t.part] = print(x); const old = t.cols[i]; t.cols[i] = name; this.rec.fix = (this.rec.fix || []).concat([[t.part, i, old, name]])
    }
    heading (part, i, name) { const x = parse(this.files[part], 'Table'), t = this.tables.find(t => t.part === part); all(x, 'tableColumn')[i].setAttribute('name', inx(name)); this.files[part] = print(x); if (t) t.cols[i] = name }
    guard (sh, a, clearing) {
      if (sh.kind !== 'sheet') throw new Error('A chart sheet is kept, but cannot be edited here.')
      if (sh.locked) for (let r = a.r1; r <= Math.min(a.r2, Math.max(sh.maxR, a.r1)); r++) for (let c = a.c1; c <= Math.min(a.c2, Math.max(sh.maxC, a.c1)); c++) if (this.styles.look(this.styleAt(sh, r, c)).locked) throw new Error('This sheet is protected. Unprotect it in Excel to change these cells.')
      if (sh.pivots.some(p => hits(p, a))) throw new Error('This is part of a pivot table, which is kept but cannot be edited here.')
      if (sh.arrays.some(p => hits(p, a) && !(inside(p, a) && (clearing || (p.r1 === p.r2 && p.c1 === p.c2))))) throw new Error('This is part of a formula that fills several cells. Select all of it to clear it.')
    }
    // New content for a cell, from typed text. Throws Calc.Bad for a formula that does not read.
    typed (sh, r, c, raw) {
      const s0 = this.styleAt(sh, r, c), l = this.styles.look(s0); let t = clean(raw.replace(/\r\n?/g, '\n')); if (t === '') return { s: s0, v: null, f: null, raw: null }; if (t.length > 32767) throw new Error('A cell holds up to 32,767 characters.')
      if (l.code === '@' && t[0] !== '=') return { s: s0, v: t, f: null, raw: null }
      if (t[0] === "'") return { s: this.styles.patch(s0, { quote: 1 }), v: t.slice(1), f: null, raw: null }
      if (/^[=]/.test(t) && t.length > 1) {
        let f = t.slice(1).trim().replace(/\n/g, ' '); const open = (f.replace(/"[^"]*"|'[^']*'/g, '').match(/\(/g) || []).length - (f.replace(/"[^"]*"|'[^']*'/g, '').match(/\)/g) || []).length; if (open > 0 && open < 20) f += ')'.repeat(open)
        const q = Calc.inspect(f); if (q.banned.length) throw new Error(q.banned[0] + ' reaches outside the workbook, so it is not allowed here.'); if (q.ext) throw new Error('Links to other workbooks are not allowed here.')
        Calc.parse(f); f = Calc.toFile(f); return { s: s0, v: undefined, f, raw: null }
      }
      const up = t.trim().toUpperCase(); if (up === 'TRUE' || up === 'FALSE') return { s: s0, v: up === 'TRUE', f: null, raw: null }; if (ERR[up]) return { s: s0, v: ERR[up], f: null, raw: null }
      const digits = t.trim(); if (/^[-+]?\d{16,}$/.test(digits) || /^0\d+$/.test(digits)) return { s: s0, v: t, f: null, raw: null }     // Excel would drop digits from these
      const n = Calc.readNumber(t); if (!n) return { s: s0, v: t, f: null, raw: null }
      let s = s0; if (l.code === 'General') { const code = n.kind === 'pct' ? (n.dp ? '0.00%' : '0%') : n.kind === 'cur' ? `"${n.sym}"#,##0${n.dp ? '.00' : ''}` : n.kind === 'date' ? 'date' : n.kind === 'dt' ? (Calc.dayFirst ? 'dd/mm/yyyy h:mm' : 'mm/dd/yyyy h:mm') : n.kind === 'time' ? (n.ap ? 'h:mm AM/PM' : n.sec ? 'h:mm:ss' : 'h:mm') : n.sep ? (n.dp ? '#,##0.00' : '#,##0') : null; if (code) s = this.styles.patch(s0, { code }) } else if (/%/.test(l.code) && n.kind === 'n') return { s, v: +(n.v / 100).toPrecision(15), f: null, raw: null }
      return { s, v: n.v, f: null, raw: null }
    }
    enter (sh, r, c, raw) {
      this.guard(sh, { r1: r, c1: c, r2: r, c2: c }); const cell = this.typed(sh, r, c, raw); let warn = null
      const list = sh.dv.find(d => d.stop && d.type === 'list' && d.areas.some(a => r >= a.r1 && r <= a.r2 && c >= a.c1 && c <= a.c2)); if (list && cell.v != null && cell.f == null) { const o = this.options(sh, r, c); if (o && !o.some(x => x.toLowerCase() === this.format(cell.v, cell.s).t.toLowerCase())) throw new Error(list.msg || 'This cell only takes a value from its list.') }
      if (cell.f != null) {
        const e = this.engine; e.crossed = e.spilled = false
        try { const v = e.probe(cell.f, sh, r, c); if (v instanceof Calc.Arr || (v instanceof Calc.Rng && !v.one)) e.spilled = true; else e.one(v, { sh, r, c }) } catch (x) { if (x instanceof Calc.Bad) throw x }
        if (e.crossed || e.spilled) { let v = null; try { v = e.probe(cell.f, sh, r, c, true) } catch (x) { if (x instanceof Calc.Bad) throw x } if (v instanceof Calc.Rng ? !v.one : v instanceof Calc.Arr && (v.d.length > 1 || v.d[0].length > 1)) throw new Error('This formula gives several values, and filling several cells is not supported here. Wrap it in something that gives one, such as SUM or INDEX.'); cell.arr = a1(r, c) }
        const no = Calc.inspect(cell.f).fns.filter(n => !Calc.F[n]); if (no.length) warn = no[0] + ' cannot be worked out here. Excel will do it when the file is opened there.'
        const src = [...new Set(this.formulaCells(cell.f, sh, r, c))]; const l = this.styles.look(cell.s); if (l.code === 'General' && src.length) { const p = this.styles.look(src[0]); if (p.code !== 'General' && p.code !== '@' && !/^\s*(COUNT|LEN|ROWS?|COLUMNS?|MATCH|YEAR|MONTH|DAY|WEEK|DATEDIF|DAYS|NETWORK|TEXT|IS)/i.test(Calc.toShow(cell.f)) && !(isDate(p) && /[-*\/]/.test(cell.f))) cell.s = this.styles.patch(cell.s, p.id === 14 ? { code: 'date' } : { code: p.code }) }
      }
      this.edit(() => this.set(sh, r, c, cell), null, { sh, r1: r, c1: c, r2: r, c2: c }); const now = this.cell(sh, r, c)
      if (now && now.stale === 'loop') { this.undo(); this.redoList.pop(); throw new Error('This formula depends on itself.') }
      return warn
    }
    formulaCells (f, sh, r, c) { const o = []; try { for (const t of Calc.tokenise(f)) if (t.t === 'ref' && !t.d3 && t.kind !== 'cols' && t.kind !== 'rows') { const s = t.sheet ? this.sheetByName(t.sheet) : sh; if (s && s.rows) { const x = this.styleAt(s, t.a.r, t.a.c); if (x) o.push(x) } break } } catch {} return o }
    options (sh, r, c) {
      const d = sh.dv.find(d => d.type === 'list' && !d.hide && d.areas.some(a => r >= a.r1 && r <= a.r2 && c >= a.c1 && c <= a.c2)); if (!d) return null
      if (/^".*"$/s.test(d.f)) return d.f.slice(1, -1).replace(/""/g, '"').split(',').map(s => s.trim())
      try { const v = this.engine.probe(Calc.shift(d.f, r - d.areas[0].r1, c - d.areas[0].c1), sh, r, c, true); if (!(v instanceof Calc.Rng)) return null; const s = this.engine.flat(v), o = []; s.v.forEach((x, i) => { if (x != null && x !== '') o.push(this.format(x, this.styleAt(v.sh, v.r1 + Math.floor(i / s.w), v.c1 + i % s.w)).t) }); return o } catch { return null }
    }
    clear (sh, a) { this.guard(sh, a, true); this.edit(() => { for (const [r, row] of [...sh.rows]) if (r >= a.r1 && r <= a.r2) for (const [c, cell] of [...row.cells]) if (c >= a.c1 && c <= a.c2 && (cell.v != null || cell.f != null)) this.set(sh, r, c, { s: cell.s, v: null, f: null, raw: null }) }, null, { sh, ...a }) }
    // Whole rows and columns keep their style on the row or column, as Excel does.
    restyle (sh, a, patch) {
      this.guard(sh, a, true); if (sh.locked) throw new Error('This sheet is protected. Unprotect it in Excel to change it.')
      const wholeC = a.r1 === 1 && a.r2 === ROWS, wholeR = a.c1 === 1 && a.c2 === COLS, st = this.styles, pf = typeof patch === 'function' ? patch : () => patch
      const one = (r, c, cell) => { const s0 = this.styleAt(sh, r, c), p = pf(r, c, st.look(s0)); if (!p) return; const s = st.patch(s0, p); if (s === s0 && cell) return; this.set(sh, r, c, cell ? { ...cell, s, raw: cell.raw && rawAttr(cell.raw, 's', s) } : { s, v: null, f: null, raw: null }) }
      if (!wholeC && !wholeR && (a.r2 - a.r1 + 1) * (a.c2 - a.c1 + 1) > 200000) throw new Error('That is too many cells at once. Select whole rows or columns instead.')
      this.edit(() => {
        if (wholeC || wholeR) {
          for (const [r, row] of [...sh.rows]) if (r >= a.r1 && r <= a.r2) for (const [c, cell] of [...row.cells]) if (c >= a.c1 && c <= a.c2) one(r, c, cell)
          if (wholeC) { this.setCols(sh, a.c1, a.c2, k => ({ style: st.patch(int(k.style), pf(1, a.c1, st.look(int(k.style))) || {}) })); for (const [r, row] of sh.rows) if (row.s != null) for (let c = a.c1; c <= Math.min(a.c2, sh.maxC + 1); c++) if (!row.cells.has(c)) one(r, c, null) } else for (let r = a.r1; r <= Math.min(a.r2, a.r1 + 5000); r++) this.setRow(sh, r, row => { const s = st.patch(row.s || 0, pf(r, 1, st.look(row.s || 0)) || {}); row.s = s; row.a = setAttr(setAttr(row.a, 's', s), 'customFormat', 1) })
        } else for (let r = a.r1; r <= a.r2; r++) for (let c = a.c1; c <= a.c2; c++) one(r, c, this.cell(sh, r, c))
      }, wholeC || wholeR ? [sh] : null, { sh, ...a })
    }
    setRow (sh, r, fn) { let row = sh.rows.get(r); if (!row) { row = { a: '', hidden: false, ht: null, own: false, s: null, cells: new Map() }; sh.rows.set(r, row) } fn(row); sh.touched = true }
    setCols (sh, c1, c2, fn) {
      const out = [], base = () => ({ width: String(sh.defW) }); let at = c1
      for (const k of sh.cols) { if (k.max < c1 || k.min > c2) { out.push(k); continue } if (k.min < c1) out.push({ min: k.min, max: c1 - 1, a: k.a }); const lo = Math.max(k.min, c1), hi = Math.min(k.max, c2); if (lo > at) out.push({ min: at, max: lo - 1, a: { ...base(), ...fn(base()) } }); out.push({ min: lo, max: hi, a: { ...k.a, ...fn(k.a) } }); at = hi + 1; if (k.max > c2) out.push({ min: c2 + 1, max: k.max, a: k.a }) }
      if (at <= c2) out.push({ min: at, max: c2, a: { ...base(), ...fn(base()) } }); sh.cols = out.sort((p, q) => p.min - q.min); this.writeCols(sh)
    }
    node (sh, name, make = true) { const x = sh.dom.documentElement; let e = kid(x, name); if (e || !make) return e; e = sh.dom.createElementNS(M, sh.P + name); const i = ORDER.indexOf(name); x.insertBefore(e, kids(x).find(k => ORDER.indexOf(k.localName) > i) || null); return e }
    writeCols (sh) { const old = this.node(sh, 'cols', false); if (old) old.remove(); if (sh.cols.length) { const e = this.node(sh, 'cols'); for (const k of sh.cols) { const q = sh.dom.createElementNS(M, sh.P + 'col'); q.setAttribute('min', k.min); q.setAttribute('max', k.max); for (const n in k.a) if (k.a[n] != null && !n.includes(':')) q.setAttribute(n, k.a[n]); e.appendChild(q) } } sh.touched = true }
    writeMerges (sh) { const old = this.node(sh, 'mergeCells', false); if (old) old.remove(); if (sh.merges.length) { const e = this.node(sh, 'mergeCells'); e.setAttribute('count', sh.merges.length); for (const m of sh.merges) { const q = sh.dom.createElementNS(M, sh.P + 'mergeCell'); q.setAttribute('ref', area(m.r1, m.c1, m.r2, m.c2)); e.appendChild(q) } } sh.touched = true }
    lock (sh) { if (sh.locked) throw new Error('This sheet is protected. Unprotect it in Excel to change it.') }
    width (sh, c1, c2, px) { this.lock(sh); this.edit(() => this.setCols(sh, c1, c2, () => px > 0 ? { width: String(Math.round((px / 7) * 256) / 256), customWidth: '1', hidden: null } : { hidden: '1' }), [sh]) }
    height (sh, r1, r2, pt) { this.lock(sh); this.edit(() => { for (let r = r1; r <= Math.min(r2, r1 + 20000); r++) this.setRow(sh, r, row => { if (pt > 0) { row.ht = pt; row.own = true; row.hidden = false; row.a = setAttr(setAttr(setAttr(row.a, 'ht', +pt.toFixed(2)), 'customHeight', 1), 'hidden', null) } else { row.hidden = true; row.a = setAttr(row.a, 'hidden', 1) } }) }, [sh]) }
    unhide (sh, axis, a, b) { this.lock(sh); this.edit(() => { if (axis === 'c') this.setCols(sh, a, b, () => ({ hidden: null })); else for (let r = a; r <= Math.min(b, a + 20000); r++) if (sh.rows.has(r)) this.setRow(sh, r, row => { row.hidden = false; row.a = setAttr(row.a, 'hidden', null) }) }, [sh]) }
    // Row height that follows its content, without marking it as set by hand.
    softHeight (sh, r, pt) { const row = sh.rows.get(r); if (!row || row.own || (row.ht || sh.defH) === pt) return false; row.ht = pt; row.a = setAttr(row.a, 'ht', +pt.toFixed(2)); sh.touched = true; return true }
    merge (sh, a) {
      this.guard(sh, a); if (this.tables.some(t => t.sh === sh && hits(t, a))) throw new Error('Cells in a table cannot be merged.'); if (a.r2 - a.r1 > 5000 || a.c2 - a.c1 > 500) throw new Error('That is too large to merge.')
      this.edit(() => { let first = true; for (let r = a.r1; r <= a.r2; r++) for (let c = a.c1; c <= a.c2; c++) { const k = this.cell(sh, r, c); if (first) { first = false; continue } if (k && (k.v != null || k.f != null)) this.set(sh, r, c, { s: k.s, v: null, f: null, raw: null }) } sh.merges = sh.merges.filter(m => !hits(m, a)).concat([a]); this.writeMerges(sh) }, [sh], { sh, ...a })
    }
    unmerge (sh, a) { this.lock(sh); this.edit(() => { sh.merges = sh.merges.filter(m => !hits(m, a)); this.writeMerges(sh) }, [sh], { sh, ...a }) }
    freeze (sh, r, c) {
      this.edit(() => {
        const vs = this.node(sh, 'sheetViews'); let v = kid(vs, 'sheetView'); if (!v) { v = sh.dom.createElementNS(M, sh.P + 'sheetView'); v.setAttribute('workbookViewId', 0); vs.appendChild(v) }
        kids(v, 'pane').concat(kids(v, 'selection')).forEach(e => e.remove()); if (r || c) { const p = sh.dom.createElementNS(M, sh.P + 'pane'); if (c) p.setAttribute('xSplit', c); if (r) p.setAttribute('ySplit', r); p.setAttribute('topLeftCell', a1(r + 1, c + 1)); p.setAttribute('activePane', r && c ? 'bottomRight' : r ? 'bottomLeft' : 'topRight'); p.setAttribute('state', 'frozen'); v.insertBefore(p, v.firstChild) } sh.touched = true
      }, [sh])
    }
    // Copies cells with their formulas adjusted. src: { sh, a, cells: [[r, c, cell]] } taken earlier.
    paste (sh, r0, c0, src, { cut, reps = [1, 1] } = {}) {
      const h = src.a.r2 - src.a.r1 + 1, w = src.a.c2 - src.a.c1 + 1, a = { r1: r0, c1: c0, r2: r0 + h * reps[0] - 1, c2: c0 + w * reps[1] - 1 }; if (a.r2 > ROWS || a.c2 > COLS) throw new Error('There is not enough room there.')
      this.guard(sh, a); if (cut) this.guard(src.sh, src.a, true)
      this.edit(() => {
        const got = new Map(src.cells.map(([r, c, k]) => [(r - src.a.r1) * w + c - src.a.c1, k])); if (cut) for (const [r, c] of src.cells) if (this.cell(src.sh, r, c)) this.set(src.sh, r, c, null)
        for (let r = a.r1; r <= a.r2; r++) for (let c = a.c1; c <= a.c2; c++) { const k = got.get((r - r0) % h * w + (c - c0) % w); if (!k) { if (this.cell(sh, r, c)) this.set(sh, r, c, null); continue } const n = { s: k.s, v: k.v, f: k.f, ss: k.ss, raw: null }; if (k.f != null && k.keep) n.f = null; else if (k.f != null) { n.f = cut ? k.f : Calc.shift(k.f, r - (src.a.r1 + (r - r0) % h), c - (src.a.c1 + (c - c0) % w)); if (k.arr) { const q = box(readArea(k.arr)); if (q.r1 === q.r2 && q.c1 === q.c2) n.arr = a1(r, c); else n.f = null } } this.set(sh, r, c, n) }
        if (cut) this.follow(src.sh, src.a, sh, r0 - src.a.r1, c0 - src.a.c1)
      }, null, { sh, ...a }); return a
    }
    // After a cut and paste, formulas elsewhere follow the cells that moved.
    follow (from, a, to, dr, dc) { for (const s of this.sheets) if (s.rows) for (const [r, row] of [...s.rows]) for (const [c, k] of [...row.cells]) if (k.f && !k.keep) { const f = Calc.rewrite(k.f, t => { if (t.t !== 'ref' || t.ext || t.d3 || (t.kind !== 'cell' && t.kind !== 'area')) return null; const on = t.sheet ? this.sheetByName(t.sheet) : s; if (on !== from) return null; const b = box(t); if (!inside(b, a)) return null; const mv = e => ({ ...e, r: e.r + dr, c: e.c + dc }); return (to === s && !t.sheet ? '' : Calc.quoteSheet(to.name) + '!') + Calc.showArea({ kind: t.kind, a: mv(t.a), b: mv(t.b) }) }); if (f !== k.f) this.set(s, r, c, { ...k, f, raw: null }) } }
    pasteText (sh, r0, c0, grid, literal) { const a = { r1: r0, c1: c0, r2: r0 + grid.length - 1, c2: c0 + Math.max(...grid.map(r => r.length)) - 1 }; if (a.r2 > ROWS || a.c2 > COLS) throw new Error('There is not enough room there.'); this.guard(sh, a); this.edit(() => grid.forEach((row, i) => row.forEach((t, j) => { let k; try { k = literal && /^[=+@-]/.test(t) && !Calc.readNumber(t) ? { s: this.styles.patch(this.styleAt(sh, r0 + i, c0 + j), { quote: 1 }), v: t, f: null, raw: null } : this.typed(sh, r0 + i, c0 + j, t) } catch { k = { s: this.styleAt(sh, r0 + i, c0 + j), v: t, f: null, raw: null } } this.set(sh, r0 + i, c0 + j, k) })), null, { sh, ...a }); return a }
    fill (sh, src, to) {
      const down = to.r2 > src.r2 || to.r1 < src.r1, fwd = down ? to.r2 > src.r2 : to.c2 > src.c2; this.guard(sh, down ? { ...to, r1: fwd ? src.r2 + 1 : to.r1, r2: fwd ? to.r2 : src.r1 - 1 } : { ...to, c1: fwd ? src.c2 + 1 : to.c1, c2: fwd ? to.c2 : src.c1 - 1 })
      const n = down ? src.r2 - src.r1 + 1 : src.c2 - src.c1 + 1, lanes = down ? [src.c1, src.c2] : [src.r1, src.r2]
      this.edit(() => {
        for (let q = lanes[0]; q <= lanes[1]; q++) {
          const at = i => down ? this.cell(sh, src.r1 + i, q) : this.cell(sh, q, src.c1 + i), seed = Array.from({ length: n }, (_, i) => at(i)), nums = seed.map(k => k && k.f == null && typeof k.v === 'number' ? k.v : null), num = nums.every(v => v != null); let stepv = 0
          if (num) { if (n > 1) { const d = nums.slice(1).map((v, i) => v - nums[i]); stepv = d.every(v => Math.abs(v - d[0]) < 1e-9) ? d[0] : null } else stepv = isDate(this.styles.look(seed[0].s)) ? 1 : 0 }
          const tail = seed.map(k => k && k.f == null && typeof k.v === 'string' ? /^([^]*?)(\d{1,9})$/.exec(k.v) : null), LISTS = [['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'], ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']], word = n === 1 && seed[0] && seed[0].f == null && typeof seed[0].v === 'string' ? LISTS.flatMap(l => [l, l.map(w => w.slice(0, 3))]).find(l => l.some(w => w.toLowerCase() === seed[0].v.toLowerCase())) : null
          const total = down ? to.r2 - to.r1 + 1 - n : to.c2 - to.c1 + 1 - n
          for (let i = 1; i <= total; i++) {
            const off = fwd ? n - 1 + i : -i, m = ((off % n) + n) % n, k = seed[m], r = down ? src.r1 + off : q, c = down ? q : src.c1 + off; if (!k) { if (this.cell(sh, r, c)) this.set(sh, r, c, null); continue }
            const o = { s: k.s, v: k.v, f: null, ss: k.ss, raw: null }
            if (k.f != null && !k.keep) { o.f = Calc.shift(k.f, down ? off - m : 0, down ? 0 : off - m); if (k.arr) { const z = box(readArea(k.arr)); if (z.r1 === z.r2 && z.c1 === z.c2) o.arr = a1(r, c); else o.f = null } } else if (num && stepv) { o.v = +((stepv * off) + nums[0]).toPrecision(15) } else if (word) { const w0 = word.findIndex(w => w.toLowerCase() === seed[0].v.toLowerCase()); o.v = word[(((w0 + off) % word.length) + word.length) % word.length]; o.ss = undefined } else if (n === 1 && tail[0]) { const z = +tail[0][2] + off; o.v = tail[0][1] + (z < 0 ? 0 : String(z).padStart(/^0/.test(tail[0][2]) ? tail[0][2].length : 0, '0')); o.ss = undefined }
            this.set(sh, r, c, o)
          }
        }
      }, null, { sh, ...to })
    }
    sort (sh, a, c, desc) {
      this.guard(sh, a); a = { ...a, r2: Math.min(a.r2, sh.maxR), c2: Math.min(a.c2, sh.maxC) }; if (a.r2 <= a.r1) return; if (sh.merges.some(m => hits(m, a))) throw new Error('Unmerge the cells in this range before sorting.')
      if (this.tables.some(t => t.sh === sh && hits(t, a) && ((t.head && a.r1 <= t.r1) || (t.tot && a.r2 >= t.r2)))) throw new Error('Select only the table’s data rows, without its headings or totals.')
      this.edit(() => { const rows = []; for (let r = a.r1; r <= a.r2; r++) { const m = new Map(); for (let k = a.c1; k <= a.c2; k++) { const q = this.cell(sh, r, k); if (q) m.set(k, q) } rows.push({ r, m, v: m.get(c) ? m.get(c).v : null }) } const s = desc ? -1 : 1; const sorted = [...rows].sort((p, q) => (p.v == null || q.v == null ? (p.v == null ? 1 : 0) - (q.v == null ? 1 : 0) : Calc.order(p.v, q.v) * s) || p.r - q.r); sorted.forEach((p, i) => { const r = a.r1 + i; if (p.r === r) return; for (let k = a.c1; k <= a.c2; k++) { const q = p.m.get(k); this.set(sh, r, k, q ? { ...q, raw: null, sh: undefined, shref: undefined, f: q.f != null ? Calc.shift(q.f, r - p.r, 0) : null, arr: q.arr ? a1(r, k) : undefined } : null) } }) }, null, { sh, ...a })
    }

    // --- rows, columns and sheets -------------------------------------------
    parts (re) { return Object.keys(this.files).filter(k => re.test(k)) }
    // Applies fx to every formula held outside cells, and ref to positions on the sheet itself.
    outer (sh, fx, ref) {
      for (const e of all(this.wb, 'definedName')) { const id = e.getAttribute('localSheetId'), t = fx(e.textContent, id != null && this.sheets[+id] ? this.sheets[+id].name : ''); if (t !== e.textContent) { e.textContent = t; this.wbTouched = true } }
      const dom = (x, here, own) => { let n = 0; for (const e of all(x, '*')) { if (FX.includes(e.localName)) { const t = fx(e.textContent, here); if (t !== e.textContent) { e.textContent = t; n++ } } if (!own || !ref) continue; if (e.localName === 'sqref') { const t = ref(e.textContent); if (t !== e.textContent) { n++; if (t) e.textContent = t; else (function up (q) { while (q.parentNode && !/^(conditionalFormatting|dataValidation|sparkline)$/.test(q.localName)) q = q.parentNode; q.remove() })(e) } } for (const k of ['ref', 'sqref', 'topLeftCell', 'activeCell']) if (e.hasAttribute(k)) { const v = e.getAttribute(k), t = ref(v); if (t === v) continue; n++; if (t) e.setAttribute(k, t); else if (k === 'topLeftCell' || k === 'activeCell') e.setAttribute(k, 'A1'); else e.remove() } } return n }
      for (const s of this.sheets) if (s.rows) { if (dom(s.dom, s.name, s === sh)) s.touched = true; for (const n of ['mergeCells', 'hyperlinks', 'dataValidations', 'conditionalFormatting', 'ignoredErrors', 'protectedRanges']) for (const e of all(s.dom, n)) { if (!e.children.length) e.remove(); else if (e.hasAttribute('count')) e.setAttribute('count', e.children.length) } }
      const file = (k, here, own) => { let x; try { x = parse(this.files[k], k) } catch (e) { if (/\.vml$/.test(k)) return; throw e } if (dom(x, here, own)) this.files[k] = print(x) }
      for (const k of this.parts(/\/(charts|chartex)\/[^/]*\.xml$/i)) if (/<(c:|cx:)?f[ >]/.test(decode(this.files[k]))) file(k, '', false)
      for (const s of this.sheets) if (s.rel) for (const r of s.rel) if (['table', 'comments', 'threadedComment', 'pivotTable'].includes(r.type) && this.files[r.part]) file(r.part, s.name, s === sh)
    }
    lines (sh, axis, at, n) {
      const R0 = axis === 'r', lo = R0 ? 'r1' : 'c1', hi = R0 ? 'r2' : 'c2', word = R0 ? 'rows' : 'columns', end = n < 0 ? at - n - 1 : at; this.lock(sh); if (sh.kind !== 'sheet') throw new Error('A chart sheet cannot be edited here.')
      if (n > 0 && (R0 ? sh.maxR + n > ROWS : sh.maxC + n > COLS)) throw new Error('There is no room for more ' + word + '.')
      const cuts = p => n > 0 ? at > p[lo] && at <= p[hi] : at <= p[hi] && end >= p[lo]
      if ([...sh.rows.values()].some(w => [...w.cells.values()].some(k => k.keep))) throw new Error('This sheet has a what-if data table, which cannot be moved here.'); if (sh.pivots.some(cuts)) throw new Error('This would cut through a pivot table. Change it in Excel.'); if (sh.arrays.some(p => p[lo] !== p[hi] && cuts(p) && !(n < 0 && at <= p[lo] && end >= p[hi]))) throw new Error('This would cut through a formula that fills several cells.')
      for (const t of this.tables) if (t.sh === sh && cuts(t)) { if (!R0) throw new Error('This would change the columns of the table “' + t.name + '”. Do that in Excel.'); if (n < 0 && (at <= t.r1 + t.head - 1 || end >= t.r2 - t.tot + 1 && t.tot || end - at + 1 >= t.r2 - t.r1 + 1 - t.head - t.tot && at <= t.r1 + t.head)) throw new Error('This would remove the headings, totals or all the rows of the table “' + t.name + '”. Do that in Excel.') }
      const vml = sh.rel.filter(r => r.type === 'vmlDrawing' && this.files[r.part]).map(r => { try { return [r.part, parse(this.files[r.part], r.part)] } catch { throw new Error('This sheet’s notes are in an old format that cannot be moved here. Change it in Excel.') } })
      this.edit(() => {
        const ref = s => s.trim().split(/\s+/).map(t => { const a = readArea(t); if (!a) return t; const k = Calc.restructure(t, sh.name, sh.name, axis, at, n); return k.includes('#REF!') ? '' : k }).filter(Boolean).join(' '), fx = (f, here) => Calc.restructure(f, here, sh.name, axis, at, n), touched = []
        const mv = i => i < at ? i : n > 0 ? i + n : i <= end ? 0 : i + n
        if (R0) { const rows = new Map(); for (const [r, row] of [...sh.rows].sort((p, q) => p[0] - q[0])) { const k = mv(r); if (k) rows.set(k, row) } if (n > 0 && at > 1) { const up = sh.rows.get(at - 1); if (up) for (let i = 0; i < Math.min(n, 5000); i++) { const cells = new Map(); for (const [c, k] of up.cells) if (k.s) cells.set(c, { s: k.s, v: null, f: null, raw: null }); if (cells.size || up.s != null) rows.set(at + i, { a: up.s != null ? ` s="${up.s}" customFormat="1"` : '', hidden: false, ht: null, own: false, s: up.s, cells }) } } sh.rows = rows } else {
          for (const row of sh.rows.values()) { const cells = new Map(); for (const [c, k] of [...row.cells].sort((p, q) => p[0] - q[0])) { const j = mv(c); if (j) cells.set(j, k) } if (n > 0 && at > 1) { const l = row.cells.get(at - 1); if (l && l.s) for (let i = 0; i < Math.min(n, 200); i++) cells.set(at + i, { s: l.s, v: null, f: null, raw: null }) } row.cells = cells }
          const cols = []; for (const k of sh.cols) { const s = Calc.span(k.min, k.max, at, n); if (s && s[0] <= COLS) cols.push({ min: s[0], max: Math.min(COLS, s[1]), a: k.a }) } sh.cols = cols; this.writeCols(sh)
        }
        sh.touched = true; sh.unshare = true
        for (const s of this.sheets) if (s.rows) for (const [r, row] of s.rows) for (const [c, k] of row.cells) if (k.f != null) { const f = k.keep ? k.f : fx(k.f, s.name), arr = k.arr && s === sh ? ref(k.arr) : k.arr; if (f === k.f && arr === k.arr) continue; row.cells.set(c, { ...k, f, arr, raw: null }); s.touched = s.unshare = true; touched.push([s, r, c]) }
        this.outer(sh, fx, ref)
        for (const e of kids(kid(sh.dom.documentElement, R0 ? 'rowBreaks' : 'colBreaks'), 'brk')) { const k = mv(int(e.getAttribute('id'))); k ? e.setAttribute('id', k) : e.remove() }
        for (const r of sh.rel) if (r.type === 'drawing' && this.files[r.part]) { const x = parse(this.files[r.part], 'Drawing'); for (const an of kids(x.documentElement)) for (const w of ['from', 'to']) { const e = kid(kid(an, w), R0 ? 'row' : 'col'); if (e) { const i = int(e.textContent) + 1; e.textContent = (mv(i) || at) - 1 } } this.files[r.part] = print(x) }
        for (const [part, x] of vml) { for (const e of all(x, R0 ? 'Row' : 'Column')) { const k = mv(int(e.textContent) + 1); if (k) e.textContent = k - 1; else { let q = e; while (q && q.localName !== 'shape') q = q.parentNode; if (q) q.remove() } } for (const e of all(x, 'Anchor')) { const v = e.textContent.split(',').map(s => int(s)), i = R0 ? [2, 6] : [0, 4]; for (const j of i) v[j] = (mv(v[j] + 1) || at) - 1; e.textContent = v.join(', ') } this.files[part] = print(x) }
        for (const k of this.parts(/pivotCacheDefinition[^/]*\.xml$/i)) { const x = parse(this.files[k], k), w = all(x, 'worksheetSource')[0]; if (w && w.getAttribute('ref') && (w.getAttribute('sheet') || '').toLowerCase() === sh.name.toLowerCase()) { const t = ref(w.getAttribute('ref')); if (t && t !== w.getAttribute('ref')) { w.setAttribute('ref', t); this.files[k] = print(x) } } }
        this.readNames(); for (const [s, r, c] of touched) this.rec.cells.set(Calc.key(s, r, c), { sh: s, r, c })
      }, true, { sh })
    }
    checkName (n, but) { n = n.trim(); if (!n || n.length > 31) throw new Error('A sheet name has 1 to 31 characters.'); if (/[\\/?*[\]:]/.test(n) || /^'|'$/.test(n)) throw new Error('A sheet name cannot contain \\ / ? * [ ] : or start or end with an apostrophe.'); if (/^history$/i.test(n)) throw new Error('Excel reserves the name History.'); if (this.sheets.some(s => s !== but && s.name.toLowerCase() === n.toLowerCase())) throw new Error('Another sheet already has that name.'); return n }
    structure () { const p = kid(this.wb.documentElement, 'workbookProtection'); if (p && on(p.getAttribute('lockStructure'))) throw new Error('This workbook’s structure is protected. Unprotect it in Excel to add, rename or remove sheets.') }
    rename (sh, name) {
      this.structure(); name = this.checkName(name, sh); if (name === sh.name) return; const old = sh.name
      this.edit(() => { const fx = f => Calc.renameSheet(f, old, name); for (const s of this.sheets) if (s.rows) for (const row of s.rows.values()) for (const [c, k] of row.cells) if (k.f && !k.keep) { const f = fx(k.f); if (f !== k.f) { row.cells.set(c, { ...k, f, raw: null }); s.touched = s.unshare = true } } this.outer(sh, fx, null); for (const s of this.sheets) if (s.rows) for (const h of all(s.dom, 'hyperlink')) if (h.getAttribute('location')) { const f = fx(h.getAttribute('location')); if (f !== h.getAttribute('location')) { h.setAttribute('location', f); s.touched = true } } for (const k of this.parts(/pivotCacheDefinition[^/]*\.xml$/i)) { const x = parse(this.files[k], k), w = all(x, 'worksheetSource')[0]; if (w && (w.getAttribute('sheet') || '').toLowerCase() === old.toLowerCase()) { w.setAttribute('sheet', name); this.files[k] = print(x) } } sh.name = name; sh.el.setAttribute('name', name); this.wbTouched = true; this.titles(); this.readNames() }, true, { sh })
    }
    titles () { const p = 'docProps/app.xml'; if (!this.files[p]) return; const x = parse(this.files[p], 'Properties'); let n = 0; for (const k of ['HeadingPairs', 'TitlesOfParts']) for (const e of all(x, k)) { e.remove(); n++ } if (n) this.files[p] = print(x) }
    relocal (order) { const was = this.sheets; for (const e of all(this.wb, 'definedName')) if (e.hasAttribute('localSheetId')) { const s = was[int(e.getAttribute('localSheetId'))], i = order.indexOf(s); if (i < 0) e.remove(); else e.setAttribute('localSheetId', i) } const v = all(this.wb, 'workbookView')[0]; if (v) { const s = was[int(v.getAttribute('activeTab'))], i = order.indexOf(s); v.setAttribute('activeTab', i >= 0 && s.state === 'visible' ? i : Math.max(0, order.findIndex(q => q.state === 'visible'))); v.removeAttribute('firstSheet') } this.sheets = order; const box = kid(this.wb.documentElement, 'sheets'); order.forEach(s => box.appendChild(s.el)); this.wbTouched = true; this.readNames() }
    addSheet (at, given) {
      this.structure(); let i = 1; while (this.sheetByName('Sheet' + i)) i++; const name = given ? this.checkName(given) : 'Sheet' + i, dir = this.wbPath.replace(/[^/]*$/, ''); let k = 1; while (this.files[`${dir}worksheets/sheet${k}.xml`]) k++; const part = `${dir}worksheets/sheet${k}.xml`; let made
      this.edit(() => {
        this.files[part] = enc.encode(H + `<worksheet xmlns="${M}" xmlns:r="${R}"><sheetFormatPr defaultRowHeight="15"/><sheetData/></worksheet>`); const cts = parse(this.files['[Content_Types].xml'], 'Content types'), o = cts.createElementNS(CT, 'Override'); o.setAttribute('PartName', '/' + part); o.setAttribute('ContentType', CTM + 'worksheet+xml'); cts.documentElement.appendChild(o); this.files['[Content_Types].xml'] = print(cts)
        const id = this.addRel(this.wbPath, 'worksheet', `worksheets/sheet${k}.xml`), box = kid(this.wb.documentElement, 'sheets'), p = this.wb.documentElement.prefix, e = this.wb.createElementNS(M, (p ? p + ':' : '') + 'sheet'); e.setAttribute('name', name); e.setAttribute('sheetId', Math.max(0, ...this.sheets.map(s => int(s.el.getAttribute('sheetId')))) + 1); e.setAttributeNS(R, 'r:id', id); box.appendChild(e)
        made = { id: ids++, el: e, name, state: 'visible', part, kind: 'sheet', touched: true, unshare: false }; this.readRels(); this.readSheet(made); const order = [...this.sheets]; order.splice(at ?? order.length, 0, made); this.relocal(order); this.titles()
      }, true, {}); return made
    }
    addRel (part, type, target) { const p = relsPath(part), x = this.files[p] ? parse(this.files[p], p) : parse(H + `<Relationships xmlns="${PR}"/>`, p), ids = new Set([...x.getElementsByTagNameNS(PR, 'Relationship')].map(r => r.getAttribute('Id'))); let i = 1; while (ids.has('rId' + i)) i++; const r = x.createElementNS(PR, 'Relationship'); r.setAttribute('Id', 'rId' + i); r.setAttribute('Type', REL + type); r.setAttribute('Target', target); x.documentElement.appendChild(r); this.files[p] = print(x); return 'rId' + i }
    // Everything only this sheet used goes with it, so its contents are really gone.
    dropSheet (sh) {
      this.structure(); if (this.sheets.filter(s => s.state === 'visible' && s !== sh).length < 1) throw new Error('A workbook needs at least one visible sheet.')
      this.edit(() => {
        const fx = f => Calc.dropSheet(f, sh.name), touched = []; for (const s of this.sheets) if (s.rows && s !== sh) for (const [r, row] of s.rows) for (const [c, k] of row.cells) if (k.f && !k.keep) { const f = fx(k.f); if (f !== k.f) { row.cells.set(c, { ...k, f, raw: null }); s.touched = s.unshare = true; touched.push([s, r, c]) } }
        this.outer(sh, fx, null); const p = relsPath(this.wbPath), x = parse(this.files[p], p); for (const r of [...x.getElementsByTagNameNS(PR, 'Relationship')]) if (r.getAttribute('Id') === sh.el.getAttributeNS(R, 'id')) r.remove(); this.files[p] = print(x); sh.el.remove(); this.relocal(this.sheets.filter(s => s !== sh)); this.titles()
        const cts = parse(this.files['[Content_Types].xml'], 'Content types'); sweep(this.files, cts); this.files['[Content_Types].xml'] = print(cts); this.readRels(); for (const [s, r, c] of touched) this.rec.cells.set(Calc.key(s, r, c), { sh: s, r, c })
      }, true, {})
    }
    moveSheet (sh, d) { this.structure(); const i = this.sheets.indexOf(sh), j = Math.max(0, Math.min(this.sheets.length - 1, i + d)); if (i === j) return; this.edit(() => { const o = this.sheets.filter(s => s !== sh); o.splice(j, 0, sh); this.relocal(o); this.titles() }, [], { sh }) }
    showSheet (sh, vis) { this.structure(); if (!vis && this.sheets.filter(s => s.state === 'visible' && s !== sh).length < 1) throw new Error('A workbook needs at least one visible sheet.'); this.edit(() => { sh.state = vis ? 'visible' : 'hidden'; vis ? sh.el.removeAttribute('state') : sh.el.setAttribute('state', 'hidden'); this.relocal([...this.sheets]) }, [], {}) }

    // --- writing ---
    sheetXml (sh) {
      const P = sh.P, o = []
      const val = (k, inF) => { const v = k.v; if (v === undefined || v === null) return ['', '']; if (typeof v === 'number') return ['', `<${P}v>${String(v)}</${P}v>`]; if (typeof v === 'boolean') return [' t="b"', `<${P}v>${+v}</${P}v>`]; if (v instanceof XErr) return [' t="e"', `<${P}v>${esc(v.code)}</${P}v>`]; if (inF) return [' t="str"', `<${P}v>${esc(inx(v))}</${P}v>`]; const i = k.ss != null && this.sst[k.ss].t === v ? k.ss : this.string(v); k.ss = i; return [' t="s"', `<${P}v>${i}</${P}v>`] }
      for (const r of [...sh.rows.keys()].sort((a, b) => a - b)) {
        const row = sh.rows.get(r), cs = [...row.cells.keys()].sort((a, b) => a - b); if (!cs.length && !row.a.trim()) continue; const nm = String(r)
        o.push(`<${P}row r="${r}"${row.a}>`)
        for (const c of cs) {
          const k = row.cells.get(c), ref = Calc.colName(c) + nm
          if (k.raw && !(sh.unshare && k.sh != null)) { o.push(k.raw.startsWith(`<${P}c r="${ref}"`) ? k.raw : rawAttr(k.raw, 'r', ref)); continue }
          const member = k.f == null && k.v !== null && this.inArray(sh, r, c), [t, v] = val(k, k.f != null || member), at = ` r="${ref}"` + (k.s ? ` s="${k.s}"` : '') + t + (k.cm ? ` cm="${k.cm}"` : '')
          let f = ''; if (k.f != null) { if (k.keep) f = ''; else if (k.sh != null && !sh.unshare) f = k.shref ? `<${P}f t="shared" ref="${k.shref}" si="${k.sh}">${esc(k.f)}</${P}f>` : `<${P}f t="shared" si="${k.sh}"/>`; else f = `<${P}f${k.arr ? ` t="array" ref="${k.arr}"` : ''}>${esc(k.f)}</${P}f>` }
          o.push(f || v ? `<${P}c${at}>${f}${v}</${P}c>` : `<${P}c${at}/>`)
        }
        o.push(`</${P}row>`)
      }
      const d = this.node(sh, 'dimension'); d.setAttribute('ref', sh.maxR ? area(1, 1, sh.maxR, Math.max(1, sh.maxC)) : 'A1')
      const s = text(sh.dom), m = new RegExp(`<${P}sheetData\\s*/>`).exec(s); return enc.encode(H + s.slice(0, m.index) + `<${P}sheetData>` + o.join('') + `</${P}sheetData>` + s.slice(m.index + m[0].length))
    }
    // Charts carry a copy of their data. It is brought up to date, so old figures do not travel in it.
    chartData (x) {
      let n = 0
      for (const f of all(x, 'f')) {
        const ref = f.parentNode, cache = kids(ref).find(c => /^(num|str)Cache$/.test(c.localName)); for (const m of kids(ref, 'multiLvlStrCache')) { m.remove(); n++ } if (!cache) continue
        let g = null; try { g = this.engine.probe(f.textContent.replace(/^\((.*)\)$/, '$1'), this.sheets.find(s => s.rows), 1, 1, true) } catch {} if (!(g instanceof Calc.Rng)) { cache.remove(); n++; continue }
        const { v } = this.engine.flat(g), str = cache.localName === 'strCache', want = []; v.forEach((y, i) => { if (y == null || (!str && typeof y !== 'number')) return; const w = g.c2 - g.c1 + 1; want.push([i, str ? this.format(y, this.styleAt(g.sh, g.r1 + Math.floor(i / w), g.c1 + i % w)).t : String(y)]) })
        const pts = kids(cache, 'pt'), size = String((g.r2 - g.r1 + 1) * (g.c2 - g.c1 + 1)), pc = kid(cache, 'ptCount'), same = pc && pc.getAttribute('val') === size && pts.length === want.length && pts.every((p, i) => p.getAttribute('idx') === String(want[i][0]) && (kid(p, 'v') || {}).textContent === want[i][1]); if (same) continue
        n++; const C = cache.namespaceURI, q = (cache.prefix ? cache.prefix + ':' : ''), tail = kid(cache, 'extLst'); pts.forEach(p => p.remove()); let c = pc; if (!c) { c = x.createElementNS(C, q + 'ptCount'); cache.insertBefore(c, tail) } c.setAttribute('val', size)
        for (const [i, t] of want) { const p = x.createElementNS(C, q + 'pt'), e = x.createElementNS(C, q + 'v'); p.setAttribute('idx', i); e.textContent = inx(t); p.appendChild(e); cache.insertBefore(p, tail) }
      }
      return n
    }
    inArray (sh, r, c) { return sh.arrays.some(a => r >= a.r1 && r <= a.r2 && c >= a.c1 && c <= a.c2) }
    build ({ level = 6, strip = false } = {}) {
      if (!this.changed && !strip) return this.bytes
      const files = Object.assign(Object.create(null), this.files), cts = parse(files['[Content_Types].xml'], 'Content types'), type = (part, t) => { if ([...cts.getElementsByTagNameNS(CT, 'Override')].some(o => o.getAttribute('PartName') === '/' + part)) return; const o = cts.createElementNS(CT, 'Override'); o.setAttribute('PartName', '/' + part); o.setAttribute('ContentType', CTM + t); cts.documentElement.appendChild(o) }
      const rels = relList(files, this.wbPath), drop = t => { const p = relsPath(this.wbPath), x = parse(files[p], p); for (const r of [...x.getElementsByTagNameNS(PR, 'Relationship')]) if ((r.getAttribute('Type') || '').endsWith('/' + t)) r.remove(); files[p] = print(x) }, link = (t, part) => { if (!rels.some(r => r.type === t)) { const keep = this.files; this.files = files; try { this.addRel(this.wbPath, t, part.slice(this.wbPath.replace(/[^/]*$/, '').length)) } finally { this.files = keep } } }
      for (const sh of this.sheets) if (sh.rows && sh.touched) files[sh.part] = this.sheetXml(sh)
      // Text that no cell uses any more is blanked, so what was deleted does not travel in the file.
      const used = new Set(); for (const sh of this.sheets) if (sh.rows) for (const row of sh.rows.values()) for (const k of row.cells.values()) if (k.ss != null && typeof k.v === 'string') used.add(k.ss)
      if (this.sst.some((s, i) => s.fresh || (s.t && !used.has(i)))) { const x = this.sstX.cloneNode(true), root = x.documentElement; kids(root, 'si').forEach((si, i) => { if (!used.has(i)) { const t = x.createElementNS(M, si.tagName.replace(/si$/, 't')); si.replaceChildren(t) } }); let n = kids(root, 'si'); for (let i = n.length - 1; i >= 0 && !used.has(i); i--) n[i].remove(); root.removeAttribute('count'); root.setAttribute('uniqueCount', kids(root, 'si').length); files[this.sstPath] = print(x); type(this.sstPath, 'sharedStrings+xml'); link('sharedStrings', this.sstPath) }
      if (this.styles.touched) { files[this.stylePath] = print(this.styles.x); type(this.stylePath, 'styles+xml'); link('styles', this.stylePath) }
      const wb = this.wb.cloneNode(true)
      if (this.edited && this.engine.nodes.size) { let c = kid(wb.documentElement, 'calcPr'); if (!c) { const p = wb.documentElement.prefix; c = wb.createElementNS(M, (p ? p + ':' : '') + 'calcPr'); const i = WORDER.indexOf('calcPr'); wb.documentElement.insertBefore(c, kids(wb.documentElement).find(k => WORDER.indexOf(k.localName) > i) || null) } c.setAttribute('fullCalcOnLoad', 1) }
      if (rels.some(r => r.type === 'calcChain')) drop('calcChain')
      for (const k of this.parts(/\/charts\/chart[^/]*\.xml$/i)) if (files[k]) { const x = parse(files[k], k); if (this.chartData(x)) files[k] = print(x) }
      { const p = '_rels/.rels', x = parse(files[p], p); let n = 0; for (const r of [...x.getElementsByTagNameNS(PR, 'Relationship')]) if (/\/thumbnail$/.test(r.getAttribute('Type') || '')) { r.remove(); n++ } if (n) files[p] = print(x) }                    // a picture of how it used to look
      files[this.wbPath] = print(wb); if (strip) this.anonymise(files)
      const was = text(parse(files['[Content_Types].xml'], 'Content types')); sweep(files, cts); if (text(cts) !== was) files['[Content_Types].xml'] = print(cts); return zip(files, level)
    }
    anonymise (files) {
      const DC = 'http://purl.org/dc/elements/1.1/', core = relList(files, '').find(r => r.type === 'core-properties'); if (core && files[core.part]) { const x = parse(files[core.part], 'Properties'); for (const e of [...x.documentElement.children]) if (!(e.localName === 'title' && e.namespaceURI === DC)) e.remove(); files[core.part] = print(x) }
      for (const r of relList(files, '')) if (['extended-properties', 'custom-properties'].includes(r.type) && files[r.part]) { const x = parse(files[r.part], 'Properties'); if (r.type === 'custom-properties') x.documentElement.replaceChildren(); else for (const e of [...x.documentElement.children]) if (!['Application', 'AppVersion', 'DocSecurity'].includes(e.localName)) e.remove(); files[r.part] = print(x) }
      const w = parse(files[this.wbPath], 'Workbook'); for (const e of all(w, '*')) { if (e.localName === 'AlternateContent' && all(e, 'absPath').length) e.remove(); else if (['revisionPtr', 'fileSharing'].includes(e.localName)) e.remove(); for (const a of [...e.attributes]) if (/^xr\d*:uid$/.test(a.name)) e.removeAttributeNode(a) } files[this.wbPath] = print(w)
      for (const k of Object.keys(files)) {
        if (/\/worksheets\/[^/]*\.xml$/.test(k)) { let s = decode(files[k]); const ps = relList(files, k).filter(r => r.type === 'printerSettings'); let t = s.replace(/(<[\w:]*worksheet\b[^>]*?)\sxr\d*:uid="[^"]*"/, '$1'); for (const p of ps) t = t.replace(new RegExp(`(<[\\w:]*pageSetup\\b[^>]*?)\\s\\w+:id="${p.id}"`), '$1'); if (ps.length) { const rp = relsPath(k), x = parse(files[rp], rp); for (const r of [...x.getElementsByTagNameNS(PR, 'Relationship')]) if (/\/printerSettings$/.test(r.getAttribute('Type'))) r.remove(); files[rp] = print(x) } if (t !== s) files[k] = enc.encode(t) } else if (/\/comments\d*\.xml$|\/comments\/[^/]*\.xml$/i.test(k)) { const x = parse(files[k], k); all(x, 'author').forEach((a, i) => { if (!/^tc=/.test(a.textContent)) a.textContent = 'Author ' + (i + 1) }); files[k] = print(x) } else if (/\/persons\/[^/]*\.xml$/i.test(k)) { const x = parse(files[k], k); all(x, 'person').forEach((p, i) => { p.setAttribute('displayName', 'Person ' + (i + 1)); if (p.hasAttribute('userId')) p.setAttribute('userId', 'Person ' + (i + 1)); if (p.hasAttribute('providerId')) p.setAttribute('providerId', 'None') }); files[k] = print(x) } else if (/pivotCacheDefinition[^/]*\.xml$/i.test(k)) { const x = parse(files[k], k); if (x.documentElement.hasAttribute('refreshedBy')) { x.documentElement.removeAttribute('refreshedBy'); files[k] = print(x) } }
      }
      const p = relsPath(this.wbPath), x = parse(files[p], p); let n = 0; for (const r of [...x.getElementsByTagNameNS(PR, 'Relationship')]) if (/\/(revisionHeaders|usernames)$/.test(r.getAttribute('Type') || '')) { r.remove(); n++ } if (n) files[p] = print(x)
    }

    // --- what is in here that a reader might not notice ---
    unseen () {
      const o = [], add = (what, n) => n && o.push(what), S = (n, one, many) => n === 1 ? '1 ' + one : n + ' ' + many
      const hid = this.sheets.filter(s => s.state !== 'visible'); if (hid.length) o.push(S(hid.length, 'hidden sheet', 'hidden sheets') + ': ' + hid.map(s => s.name + (s.state === 'veryHidden' ? ' (hidden from Excel’s menu too)' : '')).join(', '))
      for (const s of this.sheets) if (s.rows) { let r = 0; for (const [y, row] of s.rows) if (row.hidden && y <= s.maxR && [...row.cells.values()].some(k => k.v != null)) r++; let c = 0; for (const k of s.cols) if (on(k.a.hidden)) for (let x = k.min; x <= Math.min(k.max, s.maxC); x++) if ([...s.rows.values()].some(row => row.cells.get(x) && row.cells.get(x).v != null)) c++; if (r || c) o.push([r && S(r, 'hidden row', 'hidden rows'), c && S(c, 'hidden column', 'hidden columns')].filter(Boolean).join(' and ') + ' with content in ' + s.name); if (s.notes.size) o.push(S(s.notes.size, 'note or comment', 'notes or comments') + ' in ' + s.name) }
      const pv = this.parts(/pivotCacheRecords[^/]*\.xml$/i).length; if (pv) o.push('A pivot table’s own full copy of its source data, even if you delete the source')
      const hn = this.names.filter(n => on(n.el.getAttribute('hidden')) && !/^_xlnm/.test(n.name)).length; if (hn) o.push(S(hn, 'hidden name', 'hidden names')); add('An embedded file or object', this.parts(/\/embeddings\//).length); return o
    }
    stale () { const m = new Map(); for (const s of this.sheets) if (s.rows) for (const [r, row] of s.rows) for (const [c, k] of row.cells) if (k.stale) { const w = k.stale === 'input' ? 'a cell that could not be worked out' : k.stale === 'loop' ? 'a formula that depends on itself' : k.stale, e = m.get(w) || { what: w, n: 0, at: s.name + '!' + a1(r, c) }; e.n++; m.set(w, e) } return [...m.values()] }
    // Cell by cell difference between two versions of a workbook.
    static diff (a, b, max = 400) {
      const out = []; let total = 0; const add = x => { total++; if (out.length < max) out.push(x) }, sh = k => k == null ? '' : k, src = (B, s, r, c) => sh(B.source(s, r, c))
      for (const s of a.sheets) if (!b.sheetByName(s.name)) add({ sheet: s.name, what: 'Sheet removed' })
      for (const s of b.sheets) { const p = a.sheetByName(s.name); if (!p) { add({ sheet: s.name, what: 'Sheet added' }); continue } if (!s.rows || !p.rows) continue; if (p.state !== s.state) add({ sheet: s.name, what: s.state === 'visible' ? 'Sheet unhidden' : 'Sheet hidden' }); for (const r of [...new Set([...p.rows.keys(), ...s.rows.keys()])].sort((x, y) => x - y)) { const u = p.rows.get(r), w = s.rows.get(r), cs = new Set([...(u ? u.cells.keys() : []), ...(w ? w.cells.keys() : [])]); for (const c of [...cs].sort((x, y) => x - y)) { const k = u && u.cells.get(c), q = w && w.cells.get(c), kf = k ? k.f : null, qf = q ? q.f : null; if (kf === qf && (kf != null || (k ? k.v : null) === (q ? q.v : null) || ((k ? k.v : null) == null && (q ? q.v : null) == null))) continue; add({ sheet: s.name, r, c, was: src(a, p, r, c), now: src(b, s, r, c) }) } } }
      return { out, total }
    }
    csv (sh, guard = true) { const rows = []; for (let r = 1; r <= sh.maxR; r++) { const o = []; for (let c = 1; c <= sh.maxC; c++) { const k = this.cell(sh, r, c); let t = k ? this.format(k.v, k.s).t : ''; if (guard && k && typeof k.v === 'string' && /^[=+\-@\t\r]/.test(t)) t = "'" + t; o.push(/[",\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t) } rows.push(o.join(',')) } return enc.encode('\uFEFF' + rows.join('\r\n') + '\r\n') }
  }

  const readTable = (s, sep) => { const rows = [[]]; let i = 0, cur = ''; const end = () => { rows[rows.length - 1].push(cur); cur = '' }; while (i < s.length) { const c = s[i]; if (c === '"' && cur === '') { i++; for (; i < s.length; i++) { if (s[i] === '"') { if (s[i + 1] === '"') { cur += '"'; i++ } else break } else cur += s[i] } i++; continue } if (c === sep) end(); else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; end(); rows.push([]) } else cur += c; i++ } end(); if (rows.length > 1 && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === '') rows.pop(); return rows }
  const blank = (name = 'Sheet1') => V.zipSync({
    '[Content_Types].xml': enc.encode(H + `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${CTM}sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${CTM}worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${CTM}styles+xml"/></Types>`),
    '_rels/.rels': enc.encode(H + `<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${REL}officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    'xl/workbook.xml': enc.encode(H + `<workbook xmlns="${M}" xmlns:r="${R}"><bookViews><workbookView/></bookViews><sheets><sheet name="${escA(name)}" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': enc.encode(H + `<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${REL}worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}styles" Target="styles.xml"/></Relationships>`),
    'xl/styles.xml': enc.encode(BLANK_STYLES), 'xl/worksheets/sheet1.xml': enc.encode(H + `<worksheet xmlns="${M}" xmlns:r="${R}"><sheetFormatPr defaultRowHeight="15"/><sheetData/></worksheet>`)
  })
  // Text from a .csv never becomes a formula.
  const fromCsv = u8 => { const s = decode(u8).replace(/^\uFEFF/, ''), line = s.slice(0, (s + '\n').indexOf('\n')), sep = ['\t', ';', ','].sort((a, b) => line.split(b).length - line.split(a).length)[0], g = readTable(s, sep); if (g.length > ROWS || g.some(r => r.length > COLS)) throw new Error('That file has more rows or columns than a sheet can hold.'); const b = new Book(blank()); b.pasteText(b.sheets[0], 1, 1, g, true); const out = b.build(); b.close(); return out }
  return { Book, blank, fromCsv, readTable, safeHref, isDate, hits, inside, box }
})()
