/* ---------------------------------------------------------------------------
   DOCX engine. Edits the original package in place:
   - every part except the ones an edit needs is copied through byte for byte
   - a paragraph or table that was not edited is written back as its original XML
   - anything the editor does not model (drawings, fields, footnotes, equations)
     stays in the text as a locked item holding its original XML
   Active content (macros, remote templates, remote includes) is removed on open.
--------------------------------------------------------------------------- */
const Docx = (() => {
  const { Schema, Fragment } = V.pmModel
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const PR = 'http://schemas.openxmlformats.org/package/2006/relationships'
  const CT = 'http://schemas.openxmlformats.org/package/2006/content-types'
  const XMLNS = 'http://www.w3.org/XML/1998/namespace'
  const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/'
  const enc = new TextEncoder()
  const LIMIT = { entries: 5000, total: 300e6, part: 120e6 }

  // --- small XML helpers ---
  const policy = self.trustedTypes ? trustedTypes.createPolicy('pdoc-xml', { createHTML: s => s }) : { createHTML: s => s }
  const decode = u8 => new TextDecoder(u8[0] === 0xFF && u8[1] === 0xFE ? 'utf-16le' : u8[0] === 0xFE && u8[1] === 0xFF ? 'utf-16be' : 'utf-8').decode(u8)
  const parse = (u8, name) => {
    const s = typeof u8 === 'string' ? u8 : decode(u8)
    if (/<!DOCTYPE|<!ENTITY/i.test(s)) throw new Error('Refused: ' + name + ' declares a DTD. Word never writes one.')
    const x = new DOMParser().parseFromString(policy.createHTML(s), 'application/xml')   // XML, never HTML: nothing in it can run
    if (x.getElementsByTagName('parsererror').length) throw new Error('Damaged file: ' + name + ' is not valid XML.')
    return x
  }
  const print = x => enc.encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + new XMLSerializer().serializeToString(x.documentElement))
  const is = (e, n) => e.namespaceURI === W && e.localName === n
  const kids = (e, n) => e ? [...e.children].filter(c => !n || is(c, n)) : []
  const kid = (e, n) => e ? [...e.children].find(c => is(c, n)) || null : null
  const at = (e, n) => e ? e.getAttributeNS(W, n) : null
  const val = (e, n) => { const c = kid(e, n); return c ? at(c, 'val') : null }
  const flag = (e, n) => { const c = kid(e, n); if (!c) return null; const v = at(c, 'val'); return !(v === '0' || v === 'false' || v === 'off' || v === 'none') }
  const all = (e, n) => [...e.getElementsByTagNameNS(W, n)]
  const int = (s, d = 0) => { const n = parseInt(s, 10); return Number.isFinite(n) ? n : d }
  const clean = s => s.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, '').replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
  const hex = s => /^[0-9a-fA-F]{6}$/.test(s || '') ? '#' + s : null
  const family = s => s && /^[\p{L}\p{N} ._-]{1,60}$/u.test(s) ? s : null

  const RPR = 'rStyle rFonts b bCs i iCs caps smallCaps strike dstrike outline shadow emboss imprint noProof snapToGrid vanish webHidden color spacing w kern position sz szCs highlight u effect bdr shd fitText vertAlign rtl cs em lang eastAsianLayout specVanish oMath'.split(' ')
  const PPR = 'pStyle keepNext keepLines pageBreakBefore framePr widowControl numPr suppressLineNumbers pBdr shd tabs suppressAutoHyphens kinsoku wordWrap overflowPunct topLinePunct autoSpaceDE autoSpaceDN bidi adjustRightInd snapToGrid spacing ind contextualSpacing mirrorIndents suppressOverlap jc textDirection textAlignment textboxTightWrap outlineLvl divId cnfStyle rPr sectPr pPrChange'.split(' ')
  const sortKids = (e, order) => { const rank = c => { const i = c.namespaceURI === W ? order.indexOf(c.localName) : -1; return i < 0 ? 900 : i }; [...e.children].map((c, i) => [rank(c), i, c]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).forEach(x => e.appendChild(x[2])) }

  // --- editor schema ------------------------------------------------------
  // The document being shown. toDOM reads images and style classes from it.
  let cur = null
  const refAttr = d => { const [t, r] = (d.getAttribute('data-ref') || '').split(':'); return cur && t === cur.token && cur.refs[+r] ? +r : null }
  const dref = r => r == null ? null : cur.token + ':' + r
  const HL = { yellow: '#fff27a', green: '#8df28d', cyan: '#8ff0f0', magenta: '#ff9cf5', blue: '#9db4ff', red: '#ff9a94', darkYellow: '#d9c65a', lightGray: '#dcdcdc', darkGray: '#b0b0b0', darkGreen: '#7fc48a', darkCyan: '#7cc4c4', darkBlue: '#8f9ad6', darkRed: '#d98c8c', darkMagenta: '#cf8fcf', black: '#555555' }
  const J = JSON.stringify
  const headingOf = n => cur ? cur.headingStyle(n) : null

  const schema = new Schema({
    nodes: {
      doc: { content: 'block+' },
      paragraph: {
        content: 'inline*', group: 'block',
        attrs: { pid: { default: null }, style: { default: null }, align: { default: null }, num: { default: null }, ind: { default: null }, src: { default: null } },
        parseDOM: [
          { tag: 'p[data-p]', getAttrs: d => { try { const a = JSON.parse(d.getAttribute('data-p')); return cur && a.t === cur.token ? { pid: null, style: a.style, align: a.align, num: a.num, ind: a.ind } : { align: ['center', 'right', 'both'].includes(a.align) ? a.align : null } } catch { return {} } } },
          ...[1, 2, 3].map(n => ({ tag: 'h' + n, getAttrs: () => ({ style: headingOf(n) }) })),
          { tag: 'h4,h5,h6', getAttrs: () => ({ style: headingOf(3) }) },
          { tag: 'li', getAttrs: d => ({ num: { id: d.parentElement && d.parentElement.tagName === 'OL' ? 'number' : 'bullet', lvl: 0 } }) },
          { tag: 'p' }
        ],
        toDOM: n => ['p', {
          class: 'ps ' + (cur ? cur.styleClass(n.attrs.style) : ''),
          'data-p': J({ t: cur && cur.token, style: n.attrs.style, align: n.attrs.align, num: n.attrs.num, ind: n.attrs.ind }),
          style: [n.attrs.align && 'text-align:' + ({ both: 'justify', center: 'center', right: 'right', end: 'right' }[n.attrs.align] || 'left'), n.attrs.ind != null && !n.attrs.num && 'margin-left:' + n.attrs.ind / 20 + 'pt'].filter(Boolean).join(';') || null
        }, 0]
      },
      kept_block: {
        group: 'block', atom: true, selectable: true, attrs: { ref: {}, label: {}, text: { default: '' } },
        parseDOM: [{ tag: 'div.keptb', getAttrs: d => { const r = refAttr(d); return r == null ? false : { ref: r, label: d.getAttribute('data-l'), text: d.getAttribute('data-x') } } }],
        toDOM: n => ['div', { class: 'keptb', 'data-ref': dref(n.attrs.ref), 'data-l': n.attrs.label, 'data-x': n.attrs.text }, ['b', n.attrs.label], ...n.attrs.text.split('\n').slice(0, 40).map(t => ['span', t])]
      },
      control: {   // block content control: its wrapper is kept, its text is editable
        content: 'block+', group: 'block', attrs: { ref: {} },
        parseDOM: [{ tag: 'div.ctl', getAttrs: d => { const r = refAttr(d); return r == null ? false : { ref: r } } }],
        toDOM: n => ['div', { class: 'ctl', 'data-ref': dref(n.attrs.ref) }, 0]
      },
      table: {
        content: 'row+', group: 'block', isolating: true, attrs: { ref: { default: null }, lines: { default: true } },
        parseDOM: [{ tag: 'table', getAttrs: d => ({ ref: refAttr(d), lines: true }) }],
        toDOM: n => ['div', { class: 'tw' }, ['table', { 'data-ref': dref(n.attrs.ref), class: n.attrs.lines ? 'lined' : 'bare' }, ['tbody', 0]]]
      },
      row: { content: 'cell+', attrs: { ref: { default: null } }, parseDOM: [{ tag: 'tr', getAttrs: d => ({ ref: refAttr(d) }) }], toDOM: n => ['tr', { 'data-ref': dref(n.attrs.ref) }, 0] },
      cell: {
        content: 'block+', isolating: true, attrs: { ref: { default: null }, span: { default: 1 }, vm: { default: null }, fill: { default: null }, w: { default: null } },
        parseDOM: [{ tag: 'td,th', getAttrs: d => ({ ref: refAttr(d), span: Math.min(60, Math.max(1, d.colSpan || 1)) }) }],
        toDOM: n => ['td', { 'data-ref': dref(n.attrs.ref), colspan: n.attrs.span > 1 ? n.attrs.span : null, class: n.attrs.vm === 'continue' ? 'cont' : null, style: [n.attrs.fill && 'background:' + n.attrs.fill, n.attrs.w && 'width:' + n.attrs.w / 20 + 'pt'].filter(Boolean).join(';') || null }, 0]
      },
      text: { group: 'inline' },
      br: { group: 'inline', inline: true, selectable: false, parseDOM: [{ tag: 'br' }], toDOM: () => ['br'] },
      page_break: { group: 'inline', inline: true, atom: true, attrs: { kind: { default: 'page' } }, parseDOM: [{ tag: 'span.pgbr' }], toDOM: n => ['span', { class: 'pgbr' }, n.attrs.kind === 'column' ? 'Column break' : 'Page break'] },
      kept: {
        group: 'inline', inline: true, atom: true, attrs: { ref: {}, label: {}, text: { default: '' }, look: { default: 'chip' } },
        parseDOM: [{ tag: 'span.kept', getAttrs: d => { const r = refAttr(d); return r == null ? false : { ref: r, label: d.title, text: d.textContent, look: d.getAttribute('data-look') || 'chip' } } }],
        toDOM: n => ['span', { class: 'kept ' + n.attrs.look, title: n.attrs.label, 'data-look': n.attrs.look, 'data-ref': dref(n.attrs.ref) }, n.attrs.text || n.attrs.label]
      },
      image: {
        group: 'inline', inline: true, atom: true, draggable: true, attrs: { ref: { default: null }, part: {}, w: {}, h: {}, alt: { default: '' } },
        parseDOM: [{ tag: 'img[data-part]', getAttrs: d => { const p = d.getAttribute('data-part'); return cur && cur.files[p] && d.getAttribute('data-tok') === cur.token ? { ref: refAttr(d), part: p, w: int(d.getAttribute('data-w'), 100), h: int(d.getAttribute('data-h'), 100), alt: d.alt } : false } }],
        toDOM: n => ['img', { src: cur ? cur.mediaUrl(n.attrs.part) : '', alt: n.attrs.alt, 'data-part': n.attrs.part, 'data-tok': cur && cur.token, 'data-ref': dref(n.attrs.ref), 'data-w': n.attrs.w, 'data-h': n.attrs.h, style: `width:${n.attrs.w}px;aspect-ratio:${n.attrs.w}/${n.attrs.h}` }]
      }
    },
    marks: {
      wrap: {   // hyperlink, tracked insertion or inline content control around runs
        inclusive: false, attrs: { kind: {}, ref: { default: null }, href: { default: null } },
        parseDOM: [{ tag: 'a[href]', getAttrs: d => { const h = safeHref(d.getAttribute('data-href') || d.getAttribute('href')); return h ? { kind: 'link', ref: null, href: h } : false } }],
        toDOM: m => m.attrs.kind === 'link' ? ['a', { 'data-href': m.attrs.href, title: m.attrs.href, href: safeHref(m.attrs.href) || null, rel: 'noopener noreferrer nofollow' }, 0] : ['span', { class: 'w-' + m.attrs.kind }, 0]
      },
      raw: { attrs: { xml: {}, cls: { default: '' } }, toDOM: m => ['span', { class: m.attrs.cls || null }, 0] },   // run properties the toolbar does not cover
      font: { attrs: { name: {}, xml: { default: null } }, parseDOM: [{ tag: 'span[data-font]', getAttrs: d => { const f = family(d.dataset.font); return f ? { name: f } : false } }], toDOM: m => ['span', { 'data-font': m.attrs.name, style: 'font-family:' + stack(m.attrs.name) }, 0] },
      size: { attrs: { hp: {} }, parseDOM: [{ tag: 'span[data-size]', getAttrs: d => ({ hp: Math.min(400, Math.max(2, int(d.dataset.size, 22))) }) }], toDOM: m => ['span', { 'data-size': m.attrs.hp, style: 'font-size:' + m.attrs.hp / 2 + 'pt' }, 0] },
      color: { attrs: { hex: {}, xml: { default: null } }, parseDOM: [{ tag: 'span[data-color]', getAttrs: d => hex(d.dataset.color) ? { hex: d.dataset.color } : false }], toDOM: m => ['span', { 'data-color': m.attrs.hex, style: 'color:' + (hex(m.attrs.hex) || 'inherit') }, 0] },
      hl: { attrs: { name: {} }, parseDOM: [{ tag: 'mark', attrs: { name: 'yellow' } }], toDOM: m => ['mark', { style: 'background:' + (HL[m.attrs.name] || HL.yellow) }, 0] },
      b: { attrs: { on: { default: true } }, parseDOM: [{ tag: 'strong' }, { tag: 'b' }, { style: 'font-weight', getAttrs: v => /^(bold|[6-9]00)$/.test(v) && null }], toDOM: m => ['span', { style: 'font-weight:' + (m.attrs.on ? 700 : 400) }, 0] },
      i: { attrs: { on: { default: true } }, parseDOM: [{ tag: 'em' }, { tag: 'i' }, { style: 'font-style=italic' }], toDOM: m => ['span', { style: 'font-style:' + (m.attrs.on ? 'italic' : 'normal') }, 0] },
      u: { attrs: { on: { default: 'single' } }, parseDOM: [{ tag: 'u' }], toDOM: m => ['span', { class: m.attrs.on === 'none' ? 'u-none' : 'u' }, 0] },
      s: { attrs: { on: { default: true } }, parseDOM: [{ tag: 's' }, { tag: 'del' }, { tag: 'strike' }], toDOM: m => ['span', { class: m.attrs.on ? 's' : 'u-none' }, 0] },
      vert: { attrs: { to: {} }, parseDOM: [{ tag: 'sup', attrs: { to: 'superscript' } }, { tag: 'sub', attrs: { to: 'subscript' } }], toDOM: m => [m.attrs.to === 'subscript' ? 'sub' : m.attrs.to === 'superscript' ? 'sup' : 'span', 0] }
    }
  })
  const M = schema.marks, N = schema.nodes

  function safeHref (h) {
    if (typeof h !== 'string') return null
    if (/^#[\w.-]+$/.test(h)) return h
    try { const u = new URL(h); return ['http:', 'https:', 'mailto:'].includes(u.protocol) ? u.href : null } catch { return null }
  }
  const ALT = { calibri: 'Carlito', cambria: 'Caladea', arial: 'Liberation Sans,Helvetica', 'times new roman': 'Liberation Serif,Times', 'courier new': 'Liberation Mono,Courier', aptos: 'Carlito,Calibri' }
  const SERIF = /times|cambria|georgia|garamond|serif|book|palatino|baskerville|minion|caladea/i, MONO = /courier|consolas|mono|menlo/i
  const stack = n => { const f = family(n); if (!f) return 'sans-serif'; const a = ALT[f.toLowerCase()]; return `"${f}"` + (a ? ',' + a.split(',').map(x => `"${x}"`).join() : '') + (MONO.test(f) ? ',monospace' : SERIF.test(f) && !/sans/i.test(f) ? ',serif' : ',sans-serif') }

  // --- packages -----------------------------------------------------------
  const unzip = u8 => {
    if (u8[0] === 0xD0 && u8[1] === 0xCF) throw new Error('This is an old .doc or a password-protected file. Save it as an unprotected .docx in Word first.')
    if (u8[0] !== 0x50 || u8[1] !== 0x4B) throw new Error('This is not a .docx file.')
    let n = 0, total = 0
    const seen = new Set()
    let files
    try {
      files = V.unzipSync(u8, { filter: f => {
        total += f.originalSize
        if (++n > LIMIT.entries || f.originalSize > LIMIT.part || total > LIMIT.total) throw new Error('Refused: the file unpacks to far more than a document should.')
        if (/(^|[\\/])\.\.([\\/]|$)|^[\\/]|\\/.test(f.name) || seen.has(f.name.toLowerCase())) throw new Error('Refused: the file has unsafe or duplicate part names.')
        seen.add(f.name.toLowerCase())
        return !f.name.endsWith('/')
      } })
    } catch (e) { throw /^Refused/.test(e.message) ? e : new Error('Damaged file: the .docx could not be unpacked.') }
    return Object.assign(Object.create(null), files)
  }
  const zip = files => {
    const names = Object.keys(files).sort((a, b) => (b === '[Content_Types].xml') - (a === '[Content_Types].xml'))
    const o = {}
    for (const k of names) o[k] = [files[k], { level: /\.(png|jpe?g|gif|zip|xlsx|docx|mp4|emz|wmz)$/i.test(k) ? 0 : 6, mtime: new Date(1980, 0, 1, 12) }]
    return V.zipSync(o)
  }
  const relsPath = part => part.replace(/([^/]*)$/, '_rels/$1.rels')
  const resolve = (from, target) => { if (target[0] === '/') return target.slice(1); const p = from.split('/').slice(0, -1); for (const s of target.split('/')) s === '..' ? p.pop() : s !== '.' && p.push(s); return p.join('/') }

  // --- active content -----------------------------------------------------
  const REMOTE_FIELD = /^\s*(DDEAUTO|DDE|INCLUDETEXT|INCLUDEPICTURE|IMPORT|LINK)\b/i
  const flattenFields = root => {
    let n = 0
    for (const f of all(root, 'fldSimple')) if (REMOTE_FIELD.test(at(f, 'instr') || '')) { f.replaceWith(...f.childNodes); n++ }
    const stackF = []
    for (const r of all(root, 'r')) for (const c of [...r.children]) {
      const top = stackF[stackF.length - 1]
      if (is(c, 'fldChar')) {
        const t = at(c, 'fldCharType')
        if (t === 'begin') stackF.push({ code: '', parts: [c], sep: false })
        else if (top) { top.parts.push(c); if (t === 'separate') top.sep = true; else if (t === 'end') { stackF.pop(); if (REMOTE_FIELD.test(top.code)) { top.parts.forEach(p => p.remove()); n++ } } }
      } else if (is(c, 'instrText') && top && !top.sep) { top.code += c.textContent; top.parts.push(c) }
    }
    return n
  }
  const scrub = files => {
    const removed = [], noted = [], say = (list, what) => { const e = list.find(x => x.what === what); e ? e.n++ : list.push({ what, n: 1 }) }
    const cts = parse(files['[Content_Types].xml'], 'Content types'); let typed = false
    const dropPart = p => { delete files[p]; delete files[relsPath(p)]; for (const o of [...cts.getElementsByTagNameNS(CT, 'Override')]) if (o.getAttribute('PartName').toLowerCase() === '/' + p.toLowerCase()) { o.remove(); typed = true } }
    for (const o of cts.getElementsByTagNameNS(CT, 'Override')) {
      const t = o.getAttribute('ContentType')
      if (/macroEnabled(Template)?\.main\+xml|template\.main\+xml/.test(t)) o.setAttribute('ContentType', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'), typed = true
    }
    for (const rp of Object.keys(files).filter(k => k.endsWith('.rels'))) {
      const part = rp.replace(/_rels\/([^/]*)\.rels$/, '$1'), rels = parse(files[rp], rp), gone = new Set()
      for (const r of [...rels.getElementsByTagNameNS(PR, 'Relationship')]) {
        const type = (r.getAttribute('Type') || '').split('/').pop(), target = r.getAttribute('Target') || '', ext = r.getAttribute('TargetMode') === 'External'
        let why = null
        if (/^vbaProject$|^wordVbaData$|^keyMapCustomizations$|^attachedToolbars$/i.test(type)) why = 'Macro project'
        else if (type === 'attachedTemplate') why = 'Link to an outside template'
        else if (/^control$|activeX/i.test(type)) why = 'ActiveX control'
        else if (type === 'aFChunk') why = 'Embedded foreign document (altChunk)'
        else if (ext && type === 'hyperlink') { if (!safeHref(target)) why = 'Link to a local file, network share or script' }
        else if (ext) why = 'Content loaded from outside the file'
        if (why) { say(removed, why); gone.add(r.getAttribute('Id')); r.remove(); if (!ext) dropPart(resolve(part, target)) }
        else if (type === 'oleObject') say(noted, 'Embedded object, kept but never opened here')
      }
      if (!gone.size) continue
      files[rp] = print(rels)
      if (!files[part] || !/\.xml$/.test(part)) continue
      const x = parse(files[part], part)
      for (const e of [...x.getElementsByTagName('*')]) for (const a of [...e.attributes]) if (a.namespaceURI === R && gone.has(a.value)) {
        if (['attachedTemplate', 'OLEObject', 'altChunk', 'subDoc', 'control', 'frame'].includes(e.localName)) e.remove(); else e.removeAttributeNode(a)
        if (is(e, 'hyperlink') && !at(e, 'anchor')) e.replaceWith(...e.childNodes)
      }
      files[part] = print(x)
    }
    for (const k of Object.keys(files)) if (/vbaProject\.bin$|vbaData\.xml$|\/activeX\//i.test(k)) { dropPart(k); if (!removed.some(x => /Macro|ActiveX/.test(x.what))) say(removed, 'Macro project') }
    for (const k of Object.keys(files)) if (/^word\/[^/]+\.xml$/.test(k)) {
      const s = decode(files[k])
      if (!/instrText|fldSimple/.test(s) || !/DDE|INCLUDE|IMPORT|LINK/i.test(s)) continue
      const x = parse(s, k), n = flattenFields(x)
      if (n) { files[k] = print(x); for (let i = 0; i < n; i++) say(removed, 'Field that pulls in outside data (DDE, INCLUDE or LINK)') }
    }
    if (typed) files['[Content_Types].xml'] = print(cts)
    return { removed, noted }
  }

  // --- numbering display --------------------------------------------------
  const roman = n => { let s = ''; for (const [v, t] of [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']]) while (n >= v) { s += t; n -= v } return s }
  const alpha = n => { const c = String.fromCharCode(97 + (n - 1) % 26); return c.repeat(Math.min(5, Math.floor((n - 1) / 26) + 1)) }
  const FMT = { lowerLetter: alpha, upperLetter: n => alpha(n).toUpperCase(), lowerRoman: roman, upperRoman: n => roman(n).toUpperCase(), decimalZero: n => String(n).padStart(2, '0'), none: () => '' }
  const BULLET = { '\uF0B7': '•', '\uF0A7': '▪', '\uF0D8': '➢', '\uF0FC': '✓', '\uF076': '❖', '\uF0A8': '□', '\uF02D': '–', o: '◦', '·': '•', '§': '▪' }
  const SYMBOLIC = { bullet: l => ({ fmt: 'bullet', text: '•◦▪'[l % 3], start: 1, left: 720 + 360 * l }), number: l => ({ fmt: ['decimal', 'lowerLetter', 'lowerRoman'][l % 3], text: `%${l + 1}.`, start: 1, left: 720 + 360 * l }) }

  // ------------------------------------------------------------------------
  class Doc {
    constructor (u8) {
      this.token = Keri.b64u(crypto.getRandomValues(new Uint8Array(9)))
      this.files = unzip(u8)
      if (!this.files['[Content_Types].xml'] || !this.files['_rels/.rels']) throw new Error('This is not a Word document.')
      this.report = scrub(this.files)
      const root = parse(this.files['_rels/.rels'], '_rels/.rels')
      const main = [...root.getElementsByTagNameNS(PR, 'Relationship')].find(r => /\/officeDocument$/.test(r.getAttribute('Type')))
      this.main = main ? resolve('', main.getAttribute('Target')) : 'word/document.xml'
      if (!this.files[this.main]) throw new Error('This is not a Word document.')
      this.xml = parse(this.files[this.main], 'The document body')
      this.body = kid(this.xml.documentElement, 'body')
      if (!this.body) throw new Error(this.xml.documentElement.namespaceURI === W ? 'The document has no body.' : 'This file uses the Strict Open XML format. Save it as a normal .docx in Word first.')
      this.rels = this.files[relsPath(this.main)] ? parse(this.files[relsPath(this.main)], 'Relationships') : parse(`<Relationships xmlns="${PR}"/>`, 'rels')
      this.refs = []; this.pids = []; this.before = new Map(); this.tables = new Map(); this.urls = new Map(); this.sheet = null
      this.readTheme(); this.readStyles(); this.readNumbering()
      const prev = cur; cur = this
      try { this.original = N.doc.create(null, this.blocks([...this.body.children].filter(c => !(is(c, 'sectPr'))))) } catch (e) { cur = prev; throw e }
      this.original.check()
      const s = kid(this.body, 'sectPr'), sz = kid(s, 'pgSz'), mar = kid(s, 'pgMar')
      this.page = { w: int(at(sz, 'w'), 11906) / 20, l: Math.min(200, Math.max(0, int(at(mar, 'left'), 1440) / 20)), r: Math.min(200, Math.max(0, int(at(mar, 'right'), 1440) / 20)), t: Math.min(140, Math.abs(int(at(mar, 'top'), 1440)) / 20) }
      this.kept = { headers: Object.keys(this.files).filter(k => /word\/(header|footer)\d*\.xml$/.test(k)).length, comments: !!this.files['word/comments.xml'], notes: !!this.files['word/footnotes.xml'] && /footnoteReference/.test(decode(this.files[this.main])) }
    }
    use () { cur = this; return this }
    close () { for (const u of this.urls.values()) URL.revokeObjectURL(u); this.urls.clear(); if (cur === this) cur = null }

    rel (id) { return [...this.rels.getElementsByTagNameNS(PR, 'Relationship')].find(r => r.getAttribute('Id') === id) || null }
    mediaUrl (part) {
      if (!this.urls.has(part)) {
        const ext = part.split('.').pop().toLowerCase(), type = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp' }[ext]
        this.urls.set(part, type && this.files[part] ? URL.createObjectURL(new Blob([this.files[part]], { type })) : '')
      }
      return this.urls.get(part)
    }

    // --- styles ---
    readTheme () {
      this.theme = {}
      const p = Object.keys(this.files).find(k => /^word\/theme\/theme\d*\.xml$/.test(k)); if (!p) return
      const x = parse(this.files[p], p), f = n => { const e = x.getElementsByTagNameNS('*', n)[0], l = e && e.getElementsByTagNameNS('*', 'latin')[0]; return l && family(l.getAttribute('typeface')) }
      this.theme = { major: f('majorFont'), minor: f('minorFont') }
    }
    fontOf (rf) { if (!rf) return null; const t = at(rf, 'asciiTheme'); return (t && this.theme[/^major/.test(t) ? 'major' : 'minor']) || family(at(rf, 'ascii') || at(rf, 'hAnsi')) }
    readStyles () {
      this.styles = new Map(); this.stylesPart = 'word/styles.xml'
      const r = [...this.rels.getElementsByTagNameNS(PR, 'Relationship')].find(r => /\/styles$/.test(r.getAttribute('Type')))
      if (r) this.stylesPart = resolve(this.main, r.getAttribute('Target'))
      this.stylesXml = this.files[this.stylesPart] ? parse(this.files[this.stylesPart], 'Styles') : null
      const read = (p, r) => {
        const o = {}, sp = kid(p, 'spacing'), ind = kid(p, 'ind'), np = kid(p, 'numPr')
        if (r) { const f = this.fontOf(kid(r, 'rFonts')); if (f) o.font = f; const sz = val(r, 'sz'); if (sz) o.sz = int(sz, 20); for (const k of ['b', 'i', 'strike', 'caps', 'smallCaps']) { const v = flag(r, k); if (v !== null) o[k] = v } const u = val(r, 'u'); if (u) o.u = u !== 'none'; const c = val(r, 'color'); if (c) o.color = hex(c) || 'inherit' }
        if (p) { const j = val(p, 'jc'); if (j) o.jc = j; if (sp) { for (const [k, a] of [['bef', 'before'], ['aft', 'after'], ['line', 'line']]) if (at(sp, a)) o[k] = int(at(sp, a)); if (at(sp, 'lineRule')) o.rule = at(sp, 'lineRule') } if (ind && (at(ind, 'left') || at(ind, 'start'))) o.left = int(at(ind, 'left') || at(ind, 'start')); if (kid(p, 'contextualSpacing')) o.ctx = flag(p, 'contextualSpacing'); if (np) o.num = { id: val(np, 'numId') || null, lvl: int(val(np, 'ilvl')) } }
        return o
      }
      const root = this.stylesXml && this.stylesXml.documentElement, dd = kid(root, 'docDefaults')
      this.defaults = { sz: 20, ...read(kid(kid(dd, 'pPrDefault'), 'pPr'), kid(kid(dd, 'rPrDefault'), 'rPr')) }
      for (const s of kids(root, 'style')) {
        const id = at(s, 'styleId'); if (!id) continue
        this.styles.set(id, { id, type: at(s, 'type') || 'paragraph', name: val(s, 'name') || id, base: val(s, 'basedOn'), def: at(s, 'default') === '1' || at(s, 'default') === 'true', hidden: !!kid(s, 'semiHidden'), own: read(kid(s, 'pPr'), kid(s, 'rPr')), i: this.styles.size })
      }
      this.normal = [...this.styles.values()].find(s => s.type === 'paragraph' && s.def) || null
    }
    chain (id) { const out = []; let s = this.styles.get(id); while (s && !out.includes(s) && out.length < 20) { out.unshift(s); s = this.styles.get(s.base) } return out }
    look (id) { return Object.assign({}, this.defaults, ...this.chain(id || (this.normal && this.normal.id)).map(s => s.own)) }
    styleClass (id) { const s = this.styles.get(id) || (id ? null : this.normal); return s ? 'ps' + s.i : '' }
    headingStyle (n) { const names = ['heading ' + n]; const s = [...this.styles.values()].find(s => s.type === 'paragraph' && names.includes(s.name.toLowerCase())); return s ? s.id : this.addStyle('Heading' + n) }
    // Styles offered in the picker: the usual ones plus whatever the document already uses.
    styleList () {
      const used = new Set(); this.original.descendants(n => { if (n.attrs.style) used.add(n.attrs.style) })
      const want = ['normal', 'title', 'subtitle', 'heading 1', 'heading 2', 'heading 3', 'quote'], out = []
      for (const w of want) { const s = [...this.styles.values()].find(s => s.type === 'paragraph' && s.name.toLowerCase() === w); out.push(s ? { id: s === this.normal ? '' : s.id, name: nice(s.name) } : w === 'normal' ? { id: '', name: 'Normal' } : { id: '+' + STYLE_IDS[w], name: nice(w) }) }
      for (const id of used) { const s = this.styles.get(id); if (s && s !== this.normal && !out.some(o => o.id === id)) out.push({ id, name: nice(s.name) }) }
      return out
    }
    addStyle (id) {
      if (this.styles.has(id)) return id
      if (!this.stylesXml) { this.stylesXml = parse(`<w:styles xmlns:w="${W}"/>`, 'styles'); this.link(this.stylesPart, 'styles', 'application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml') }
      const e = parse(`<w:styles xmlns:w="${W}">${STYLE_XML[id](this.normal ? `<w:basedOn w:val="${esc(this.normal.id)}"/>` : '')}</w:styles>`, 'style').documentElement.firstElementChild
      this.stylesXml.documentElement.appendChild(this.stylesXml.importNode(e, true))
      this.files[this.stylesPart] = print(this.stylesXml); this.readStyles(); this.paint()
      return id
    }
    // Style rules go through the CSSOM with whitelisted values, never as text from the file.
    paint () {
      const css = [], decl = o => [
        o.font && 'font-family:' + stack(o.font), 'font-size:' + (o.sz || 20) / 2 + 'pt', 'font-weight:' + (o.b ? 700 : 400), 'font-style:' + (o.i ? 'italic' : 'normal'),
        o.u ? 'text-decoration:underline' : o.strike ? 'text-decoration:line-through' : '', o.caps ? 'text-transform:uppercase' : o.smallCaps ? 'font-variant:small-caps' : '', o.color && 'color:' + o.color
      ].filter(Boolean)
      css.push(`.page{${decl(this.look()).join(';')}}`)
      for (const s of this.styles.values()) {
        if (s.type === 'paragraph') {
          const o = this.look(s.id), lh = o.line ? (o.rule === 'exact' || o.rule === 'atLeast' ? o.line / 20 + 'pt' : (o.line / 240 * 1.17).toFixed(3)) : 1.17
          css.push(`.page .ps${s.i}{${[...decl(o), 'margin:' + (o.bef || 0) / 20 + 'pt 0 ' + (o.aft || 0) / 20 + 'pt ' + (o.num ? 0 : o.left || 0) / 20 + 'pt', 'line-height:' + lh, 'text-align:' + ({ both: 'justify', center: 'center', right: 'right', end: 'right' }[o.jc] || 'left')].join(';')}}`)
          if (o.ctx) css.push(`.page .ps${s.i}+.ps${s.i}{margin-top:0}.page .ps${s.i}:has(+.ps${s.i}){margin-bottom:0}`)
        } else if (s.type === 'character') {
          const o = Object.assign({}, ...this.chain(s.id).map(x => x.own)), d = []
          if (o.font) d.push('font-family:' + stack(o.font)); if (o.sz) d.push('font-size:' + o.sz / 2 + 'pt'); if ('b' in o) d.push('font-weight:' + (o.b ? 700 : 400)); if ('i' in o) d.push('font-style:' + (o.i ? 'italic' : 'normal')); if (o.u) d.push('text-decoration:underline'); if (o.color) d.push('color:' + o.color)
          if (d.length) css.push(`.page .cs${s.i}{${d.join(';')}}`)
        }
      }
      if (!this.sheet) this.sheet = new CSSStyleSheet()
      this.sheet.replaceSync(css.join('\n'))
      document.adoptedStyleSheets = [this.sheet]
    }

    // --- numbering ---
    readNumbering () {
      this.nums = new Map(); this.numPart = 'word/numbering.xml'
      const r = [...this.rels.getElementsByTagNameNS(PR, 'Relationship')].find(r => /\/numbering$/.test(r.getAttribute('Type')))
      if (r) this.numPart = resolve(this.main, r.getAttribute('Target'))
      this.numXml = this.files[this.numPart] ? parse(this.files[this.numPart], 'Numbering') : null
      if (!this.numXml) return
      const abs = new Map(), level = l => ({ fmt: val(l, 'numFmt') || 'decimal', text: val(l, 'lvlText') || '', start: int(val(l, 'start'), 1), left: int(at(kid(kid(l, 'pPr'), 'ind'), 'left') || at(kid(kid(l, 'pPr'), 'ind'), 'start'), 720) })
      for (const a of kids(this.numXml.documentElement, 'abstractNum')) { const m = {}; for (const l of kids(a, 'lvl')) m[int(at(l, 'ilvl'))] = level(l); abs.set(at(a, 'abstractNumId'), m) }
      for (const n of kids(this.numXml.documentElement, 'num')) {
        const aid = val(n, 'abstractNumId'), m = { ...(abs.get(aid) || {}) }; let key = 'a' + aid
        for (const o of kids(n, 'lvlOverride')) { const i = int(at(o, 'ilvl')), l = kid(o, 'lvl'), so = val(o, 'startOverride'); if (l) m[i] = level(l); if (so && m[i]) { m[i] = { ...m[i], start: int(so, 1) }; key = 'n' + at(n, 'numId') } }
        this.nums.set(at(n, 'numId'), { key, levels: m })
      }
    }
    numOf (node) { const a = node.attrs, n = a.num || this.look(a.style).num; return n && n.id && n.id !== '0' ? n : null }
    level (n) { const s = SYMBOLIC[n.id]; if (s) return s(n.lvl); const d = this.nums.get(n.id); return d ? d.levels[n.lvl] || null : null }
    // Labels for every list paragraph, in document order.
    listLabels (doc) {
      const out = [], count = {}; let lastSym = null, inst = 0
      doc.descendants((node, pos) => {
        if (node.type !== N.paragraph) return node.type !== N.kept_block
        const n = this.numOf(node), l = n && this.level(n)
        if (!l) { if (node.content.size) lastSym = null; return false }
        const key = SYMBOLIC[n.id] ? n.id : (this.nums.get(n.id) || {}).key
        if (n.id === 'number' && lastSym !== 'number') { delete count.number; inst++ }
        lastSym = n.id
        const c = count[key] = count[key] || []
        c[n.lvl] = c[n.lvl] == null ? l.start : c[n.lvl] + 1; c.length = n.lvl + 1
        const label = l.fmt === 'bullet' ? (BULLET[l.text] || (/^[\uE000-\uF8FF]/.test(l.text) ? '•' : l.text)) : l.text.replace(/%(\d)/g, (_, d) => { const li = this.level({ id: n.id, lvl: d - 1 }), v = c[d - 1] ?? (li ? li.start : 1); return ((li && FMT[li.fmt]) || String)(v) })
        out.push({ pos, end: pos + node.nodeSize, label, left: l.left, sym: SYMBOLIC[n.id] ? n.id + (n.id === 'number' ? inst : '') : null })
        return false
      })
      return out
    }

    // --- XML to editor ---
    ref (els) { this.refs.push(els); return this.refs.length - 1 }
    preview (els) { return els.map(e => (is(e, 'p') ? [e] : all(e, 'p')).map(p => textOf(p)).filter(Boolean).join('\n') || textOf(e)).filter(Boolean).join('\n').slice(0, 4000) }
    blocks (els) {
      const out = []; let pending = [], open = null, depth = 0
      const push = (node, key) => { if (pending.length) { this.before.set(key, pending); pending = [] } out.push(node) }
      const keep = (list, label) => { const ref = this.ref(list); push(N.kept_block.create({ ref, label, text: this.preview(list) }), 'r' + ref) }
      for (const e of els) {
        let bal = 0; for (const f of (e.getElementsByTagNameNS(W, 'fldChar'))) { const t = at(f, 'fldCharType'); bal += t === 'begin' ? 1 : t === 'end' ? -1 : 0 }
        if (open || bal > 0) {            // a field that runs over several paragraphs, such as a contents table
          open = open || []; open.push(e); depth += bal
          if (depth <= 0) { keep(open, 'Generated field, kept as it is'); open = null; depth = 0 }
          continue
        }
        if (is(e, 'p')) { const pid = this.pids.length; this.pids.push(null); const n = this.paragraph(e, pid); this.pids[pid] = { el: e, node: n }; push(n, 'p' + pid) }
        else if (is(e, 'tbl')) { const t = this.table(e); t ? push(t, 'r' + t.attrs.ref) : keep([e], 'Complex table, kept as it is') }
        else if (is(e, 'sdt')) {
          const pr = kid(e, 'sdtPr'), c = kid(e, 'sdtContent')
          if (!c || kid(pr, 'docPartObj') || kid(pr, 'dataBinding') || kid(pr, 'lock') || ![...c.children].length) { keep([e], kid(pr, 'docPartObj') ? 'Generated section, kept as it is' : 'Linked content control, kept as it is'); continue }
          const ref = this.ref([e]); push(N.control.create({ ref }, this.blocks([...c.children])), 'r' + ref)
        }
        else if (/^(bookmark|comment|move|perm|customXml(Ins|Del|Move)).*(Start|End)$|^proofErr$/.test(e.localName)) { if (e.localName !== 'proofErr') pending.push(e) }
        else keep([e], 'Kept as it is')
      }
      if (open) keep(open, 'Generated field, kept as it is')
      if (pending.length) this.before.set('end' + this.before.size, pending)
      if (!out.length) out.push(N.paragraph.create())
      return out
    }
    table (e) {
      const rows = []
      for (const r of [...e.children]) {
        if (is(r, 'tblPr') || is(r, 'tblGrid')) continue
        if (/^(bookmark|comment).*(Start|End)$/.test(r.localName)) continue
        if (!is(r, 'tr')) return null
        const cells = []
        for (const c of [...r.children]) {
          if (['trPr', 'tblPrEx'].includes(c.localName)) continue
          if (/^(bookmark|comment).*(Start|End)$/.test(c.localName)) continue
          if (!is(c, 'tc')) return null
          const pr = kid(c, 'tcPr'), vm = kid(pr, 'vMerge'), w = kid(pr, 'tcW')
          cells.push(N.cell.create({ ref: this.ref([c]), span: Math.max(1, Math.min(60, int(val(pr, 'gridSpan'), 1))), vm: vm ? at(vm, 'val') || 'continue' : null, fill: hex(at(kid(pr, 'shd'), 'fill')), w: at(w, 'type') === 'dxa' ? int(at(w, 'w')) || null : null }, this.blocks([...c.children].filter(x => !is(x, 'tcPr')))))
        }
        if (!cells.length) return null
        rows.push(N.row.create({ ref: this.ref([r]) }, cells))
      }
      if (!rows.length) return null
      const pr = kid(e, 'tblPr'), st = this.styles.get(val(pr, 'tblStyle')), b = kid(pr, 'tblBorders')
      const lines = b ? [...b.children].some(x => !['nil', 'none'].includes(at(x, 'val'))) : !!st && !st.def
      const ref = this.ref([e]), t = N.table.create({ ref, lines }, rows)
      this.tables.set(ref, t)
      return t
    }
    paragraph (p, pid) {
      const pr = kid(p, 'pPr'), np = kid(pr, 'numPr'), ind = kid(pr, 'ind'), left = ind && (at(ind, 'left') || at(ind, 'start'))
      const attrs = { pid, style: val(pr, 'pStyle') || null, align: val(pr, 'jc') || null, num: np ? { id: val(np, 'numId') || (this.look(val(pr, 'pStyle')).num || {}).id || '0', lvl: Math.min(8, int(val(np, 'ilvl'))) } : null, ind: left ? int(left) : null }
      return N.paragraph.create(attrs, Fragment.from(this.inline([...p.children].filter(c => !is(c, 'pPr')), null, 0)))
    }
    inline (els, wrap, depth) {
      const out = [], add = n => out.push(wrap ? n.mark(wrap.addToSet(n.marks)) : n)
      const keep = (list, label, look, text) => add(N.kept.create({ ref: this.ref(list), label, text: (text ?? list.map(textOf).join('')).slice(0, 2000), look: look || 'chip' }))
      let field = null, bal = 0
      const delta = e => { let d = 0; for (const f of e.getElementsByTagNameNS(W, 'fldChar')) { const t = at(f, 'fldCharType'); d += t === 'begin' ? 1 : t === 'end' ? -1 : 0 } return d }
      for (const e of els) {
        const d = delta(e), hasField = d !== 0 || (is(e, 'r') && kid(e, 'fldChar'))
        if (field || hasField) {
          field = field || []; field.push(e); bal += d
          if (bal <= 0) { keep(field, 'Field, kept as it is', 'field'); field = null; bal = 0 }
          continue
        }
        const nested = [...e.children].some(c => ['hyperlink', 'ins', 'sdt', 'del'].includes(c.localName) || (is(c, 'sdtContent') && [...c.children].some(x => !is(x, 'r'))))
        if (is(e, 'r')) this.run(e).forEach(add)
        else if (is(e, 'hyperlink') && depth < 1 && !nested) {
          const rid = e.getAttributeNS(R, 'id'), rel = rid && this.rel(rid), anchor = at(e, 'anchor')
          const href = rel ? rel.getAttribute('Target') + (anchor ? '#' + anchor : '') : anchor ? '#' + anchor : ''
          out.push(...this.inline([...e.children], M.wrap.create({ kind: 'link', ref: this.ref([e]), href }), depth + 1))
        }
        else if (is(e, 'ins') && depth < 1 && !nested) out.push(...this.inline([...e.children], M.wrap.create({ kind: 'ins', ref: this.ref([e]) }), depth + 1))
        else if (is(e, 'sdt') && depth < 1 && !nested && kid(e, 'sdtContent') && !['dataBinding', 'lock', 'dropDownList', 'comboBox', 'date', 'checkbox', 'picture', 'docPartObj'].some(n => [...(kid(e, 'sdtPr') || e).children].some(c => c.localName === n)))
          out.push(...this.inline([...kid(e, 'sdtContent').children], M.wrap.create({ kind: 'sdt', ref: this.ref([e]) }), depth + 1))
        else if (is(e, 'smartTag') || is(e, 'customXml')) out.push(...this.inline([...e.children].filter(c => !/Pr$/.test(c.localName)), wrap, depth))
        else if (is(e, 'del') || is(e, 'moveFrom')) keep([e], 'Tracked deletion, kept as it is', 'del', [...e.getElementsByTagNameNS(W, 'delText')].map(t => t.textContent).join('') || textOf(e) || 'deleted')
        else if (is(e, 'fldSimple')) keep([e], 'Field, kept as it is', 'field')
        else if (/Math|oMath/.test(e.localName)) keep([e], 'Equation, kept as it is', 'chip', e.textContent)
        else if (EDGE.test(e.localName) || is(e, 'proofErr')) continue          // re-attached around the paragraph on save
        else keep([e], 'Kept as it is')
      }
      if (field) keep(field, 'Field, kept as it is', 'field')
      return out
    }
    run (r) {
      const marks = this.marks(kid(r, 'rPr')), out = []; let buf = ''
      const flush = () => { if (buf) out.push(schema.text(buf, marks)); buf = '' }
      const solo = c => { const x = r.cloneNode(false), p = kid(r, 'rPr'); if (p) x.appendChild(p.cloneNode(true)); x.appendChild(c.cloneNode(true)); return x }
      for (const c of r.children) {
        if (c.namespaceURI === W) {
          const n = c.localName
          if (n === 't') { buf += c.textContent; continue }
          if (n === 'tab') { buf += '\t'; continue }
          if (n === 'noBreakHyphen') { buf += '\u2011'; continue }
          if (n === 'softHyphen') { buf += '\u00AD'; continue }
          if (n === 'rPr' || n === 'lastRenderedPageBreak') continue
          flush()
          if (n === 'br' || n === 'cr') { const t = at(c, 'type'); out.push(t === 'page' || t === 'column' ? N.page_break.create({ kind: t }, null, marks) : N.br.create(null, null, marks)); continue }
          if (n === 'drawing' || n === 'pict' || n === 'object') { out.push(this.picture(c, solo(c))); continue }
          const label = { footnoteReference: 'Footnote', endnoteReference: 'Endnote', commentReference: 'Comment', sym: 'Symbol', ptab: 'Tab', instrText: 'Field code' }[n] || 'Kept as it is'
          out.push(N.kept.create({ ref: this.ref([solo(c)]), label: label + ', kept as it is', text: /note/.test(label) ? at(c, 'id') || '*' : label, look: /note/.test(label) ? 'note' : 'chip' }))
        } else { flush(); out.push(this.picture(c, solo(c))) }
      }
      flush()
      return out
    }
    picture (c, asRun) {
      const ref = this.ref([asRun]), blips = c.getElementsByTagNameNS('*', 'blip'), blip = blips[0], im = c.getElementsByTagNameNS('*', 'imagedata')[0]
      const shape = c.getElementsByTagNameNS('*', 'txbxContent').length > 0 || blips.length > 1
      const rel = !shape && this.rel((blip && blip.getAttributeNS(R, 'embed')) || (im && im.getAttributeNS(R, 'id')))
      const part = rel && resolve(this.main, rel.getAttribute('Target')), ext = c.getElementsByTagNameNS('*', 'extent')[0], pr = c.getElementsByTagNameNS('*', 'docPr')[0]
      if (part && this.files[part] && this.mediaUrl(part)) {
        const st = c.querySelector('[style]'), css = st ? st.getAttribute('style') : '', pt = k => { const m = new RegExp('(?:^|;)' + k + ':([\\d.]+)pt').exec(css); return m ? m[1] * 4 / 3 : null }
        const w = ext ? int(ext.getAttribute('cx')) / 9525 : pt('width'), h = ext ? int(ext.getAttribute('cy')) / 9525 : pt('height')
        return N.image.create({ ref, part, w: Math.round(Math.min(3000, w || 300)), h: Math.round(Math.min(3000, h || 200)), alt: (pr && pr.getAttribute('descr')) || '' })
      }
      const t = all(c, 'txbxContent').slice(0, 1).map(x => all(x, 'p').map(textOf).join(' ')).join('')
      return N.kept.create({ ref, label: t ? 'Text box, kept as it is' : 'Drawing, kept as it is', text: t || 'Drawing' })
    }
    marks (rp) {
      if (!rp) return []
      const out = [], left = []
      for (const c of rp.children) {
        const n = c.namespaceURI === W ? c.localName : '', v = at(c, 'val')
        if (n === 'b') out.push(M.b.create({ on: flag(rp, 'b') }))
        else if (n === 'i') out.push(M.i.create({ on: flag(rp, 'i') }))
        else if (n === 'bCs' || n === 'iCs' || n === 'szCs') continue
        else if (n === 'u' && c.attributes.length === 1 && v) out.push(M.u.create({ on: v }))
        else if (n === 'strike') out.push(M.s.create({ on: flag(rp, 'strike') }))
        else if (n === 'vertAlign' && v) out.push(M.vert.create({ to: v }))
        else if (n === 'highlight' && v && v !== 'none') out.push(M.hl.create({ name: v }))
        else if (n === 'sz' && int(v)) out.push(M.size.create({ hp: int(v) }))
        else if (n === 'color' && hex(v)) out.push(M.color.create({ hex: v, xml: str(c) }))
        else if (n === 'rFonts' && this.fontOf(c)) out.push(M.font.create({ name: this.fontOf(c), xml: str(c) }))
        else left.push(c)
      }
      if (left.length) { const rs = val(rp, 'rStyle'), s = rs && this.styles.get(rs); out.push(M.raw.create({ xml: left.map(str).join(''), cls: s ? 'cs' + s.i : '' })) }
      return out.reduce((set, m) => m.addToSet(set), [])
    }

    // --- editor to XML ---
    build (pm, { stripPersonal = false } = {}) {
      const files = Object.assign(Object.create(null), this.files), x = this.xml.cloneNode(true), body = kid(x.documentElement, 'body')
      const sect = kid(body, 'sectPr'), S = { x, seen: new Set(), emitted: new Set(), last: new Map(), lists: this.listLabels(pm).filter(l => l.sym).map(l => l.sym), docPr: 9000 }
      pm.descendants(n => { if (n.attrs.pid != null) S.last.set(n.attrs.pid, n) })
      while (body.firstChild) body.firstChild.remove()
      this.S = S
      const els = this.outBlocks(pm)
      if (!els.length || els[els.length - 1].localName === 'tbl') els.push(this.el('p'))
      for (const e of els) body.appendChild(e)
      for (const [k, list] of this.before) if (k.startsWith('end')) list.forEach(e => body.appendChild(x.importNode(e, true)))
      if (sect) body.appendChild(sect)
      // Range markers whose other half was deleted
      for (const [a, b, k] of [['bookmarkStart', 'bookmarkEnd', 'id'], ['commentRangeStart', 'commentRangeEnd', 'id'], ['permStart', 'permEnd', 'id']]) {
        const A = new Set(all(body, a).map(e => at(e, k))), B = new Set(all(body, b).map(e => at(e, k)))
        for (const e of all(body, a)) if (!B.has(at(e, k))) e.remove(); for (const e of all(body, b)) if (!A.has(at(e, k))) e.remove()
      }
      files[this.main] = print(x)
      files[relsPath(this.main)] = this.files[relsPath(this.main)] && !this.relsDirty ? this.files[relsPath(this.main)] : print(this.rels)
      if (this.numDirty) files[this.numPart] = print(this.numXml)
      if (this.ctNew) { const c = parse(files['[Content_Types].xml'], 'Content types'); this.applyTypes(c); files['[Content_Types].xml'] = print(c) }
      if (stripPersonal) this.anonymise(files)
      this.S = null
      return zip(files)
    }
    el (n, attrs) { const e = this.S.x.createElementNS(W, 'w:' + n); for (const k in attrs) if (attrs[k] != null) e.setAttributeNS(W, 'w:' + k, attrs[k]); return e }
    copy (e, deep = true) { return this.S.x.importNode(e, deep) }
    lead (key) { if (this.S.emitted.has(key) || !this.before.has(key)) return []; this.S.emitted.add(key); return this.before.get(key).map(e => this.copy(e)) }
    outBlocks (parent) {
      const out = []
      parent.forEach(n => {
        if (n.type === N.paragraph) { if (n.attrs.pid != null) out.push(...this.lead('p' + n.attrs.pid)); out.push(this.outParagraph(n)) }
        else if (n.type === N.kept_block) { out.push(...this.lead('r' + n.attrs.ref)); out.push(...this.refs[n.attrs.ref].map(e => this.copy(e))) }
        else if (n.type === N.control) {
          out.push(...this.lead('r' + n.attrs.ref)); const src = this.refs[n.attrs.ref][0], e = this.copy(src, false)
          for (const c of src.children) { if (is(c, 'sdtContent')) { const sc = this.copy(c, false); this.outBlocks(n).forEach(b => sc.appendChild(b)); e.appendChild(sc) } else e.appendChild(this.copy(c)) }
          out.push(e)
        }
        else if (n.type === N.table) { if (n.attrs.ref != null) out.push(...this.lead('r' + n.attrs.ref)); out.push(this.outTable(n)) }
      })
      return out
    }
    outTable (n) {
      const src = n.attrs.ref != null ? this.refs[n.attrs.ref][0] : null, orig = this.tables.get(n.attrs.ref)
      if (orig && n.eq(orig) && !this.dup('tbl' + n.attrs.ref)) return this.copy(src)
      const t = src ? this.copy(src, false) : this.el('tbl')
      const width0 = t => { let m = 0; t.forEach(r => { let c = 0; r.forEach(k => { c += k.attrs.span }); m = Math.max(m, c) }); return m }
      const cols = width0(n), same = orig && width0(orig) === cols
      const pr = kid(src, 'tblPr'), grid = kid(src, 'tblGrid')
      if (pr) t.appendChild(this.copy(pr)); else {
        const p = this.el('tblPr'); p.appendChild(this.el('tblW', { w: '0', type: 'auto' })); const b = this.el('tblBorders')
        for (const s of ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']) b.appendChild(this.el(s, { val: 'single', sz: '4', space: '0', color: 'auto' }))
        p.appendChild(b); t.appendChild(p)
      }
      const usable = (this.page.w - this.page.l - this.page.r) * 20, total = grid ? kids(grid, 'gridCol').reduce((a, c) => a + int(at(c, 'w')), 0) || 0 : 0
      const width = Math.round((total || usable) / cols), resize = !!src && !same
      if (grid && same) t.appendChild(this.copy(grid)); else { const g = this.el('tblGrid'); for (let i = 0; i < cols; i++) g.appendChild(this.el('gridCol', { w: String(width) })); t.appendChild(g) }
      n.forEach(r => {
        const rs = r.attrs.ref != null ? this.refs[r.attrs.ref][0] : null, tr = rs ? this.copy(rs, false) : this.el('tr')
        if (rs && this.dup('row' + r.attrs.ref)) for (const a of [...tr.attributes]) if (/paraId|textId/.test(a.localName)) tr.removeAttributeNode(a)
        for (const k of ['tblPrEx', 'trPr']) if (kid(rs, k)) tr.appendChild(this.copy(kid(rs, k)))
        r.forEach(c => {
          const cs = c.attrs.ref != null ? this.refs[c.attrs.ref][0] : null, tc = cs ? this.copy(cs, false) : this.el('tc'), p0 = kid(cs, 'tcPr'), cp = p0 ? this.copy(p0) : this.el('tcPr')
          if (!p0) cp.appendChild(this.el('tcW', { w: String(width * c.attrs.span), type: 'dxa' })); else if (resize && kid(cp, 'tcW')) { kid(cp, 'tcW').setAttributeNS(W, 'w:w', String(width * c.attrs.span)); kid(cp, 'tcW').setAttributeNS(W, 'w:type', 'dxa') }
          if (c.attrs.vm == null && kid(cp, 'vMerge')) kid(cp, 'vMerge').remove()
          tc.appendChild(cp)
          const inner = this.outBlocks(c); if (!inner.length || inner[inner.length - 1].localName !== 'p') inner.push(this.el('p'))
          inner.forEach(b => tc.appendChild(b)); tr.appendChild(tc)
        })
        t.appendChild(tr)
      })
      return t
    }
    dup (k) { const d = this.S.seen.has(k); this.S.seen.add(k); return d }
    outParagraph (n) {
      const a = n.attrs, o = a.pid != null ? this.pids[a.pid] : null, first = a.pid == null || !this.dup('p' + a.pid)
      if (o && first && n.eq(o.node) && this.S.last.get(a.pid) === n) return this.copy(o.el)
      const tpl = o || (a.src != null ? this.pids[a.src] : null)        // where paragraph properties come from
      const p = o ? this.copy(o.el, false) : this.el('p'), final = !o || this.S.last.get(a.pid) === n
      if (!first) for (const at of [...p.attributes]) if (/paraId|textId/.test(at.localName)) p.removeAttributeNode(at)
      const pr = tpl && kid(tpl.el, 'pPr') ? this.copy(kid(tpl.el, 'pPr')) : this.el('pPr'), was = tpl ? tpl.node.attrs : { style: null, align: null, num: null, ind: null }
      const set = (name, e) => { const c = kid(pr, name); if (c) c.remove(); if (e) pr.appendChild(e) }
      if (a.style !== was.style) set('pStyle', a.style ? this.el('pStyle', { val: a.style }) : null)
      if (a.align !== was.align) set('jc', a.align ? this.el('jc', { val: a.align }) : null)
      if (JSON.stringify(a.num) !== JSON.stringify(was.num)) {
        if (a.num) { const e = this.el('numPr'); e.appendChild(this.el('ilvl', { val: String(a.num.lvl) })); e.appendChild(this.el('numId', { val: this.realNum(a.num.id) })); set('numPr', e) } else set('numPr', null)
        if (a.ind === was.ind) set('ind', null)
      }
      if (a.ind !== was.ind) { const e = kid(pr, 'ind') || this.el('ind'); e.removeAttributeNS(W, 'start'); if (a.ind != null) e.setAttributeNS(W, 'w:left', String(a.ind)); else e.removeAttributeNS(W, 'left'); set('ind', e.attributes.length ? e : null) }
      if ((!final || !o) && kid(pr, 'sectPr')) kid(pr, 'sectPr').remove()       // a section break stays with the last part of a split paragraph
      if (pr.children.length) { sortKids(pr, PPR); p.appendChild(pr) }
      const edge = o ? [...o.el.children].filter(c => EDGE.test(c.localName)) : []
      if (first) edge.filter(c => /Start$/.test(c.localName)).forEach(c => p.appendChild(this.copy(c)))
      this.outInline(n, p)
      if (final) edge.filter(c => /End$/.test(c.localName)).forEach(c => p.appendChild(this.copy(c)))
      return p
    }
    outInline (n, p) {
      let host = p, wrap = null
      n.forEach(c => {
        const w = M.wrap.isInSet(c.marks) || null
        if (!(w && wrap && w.eq(wrap))) {
          wrap = w; host = p
          if (w) {
            const src = w.attrs.ref != null ? this.refs[w.attrs.ref][0] : null
            let e = src ? this.copy(src, false) : this.el('hyperlink'), inner = e
            if (src && is(src, 'sdt')) { for (const k of ['sdtPr', 'sdtEndPr']) if (kid(src, k)) e.appendChild(this.copy(kid(src, k))); inner = this.copy(kid(src, 'sdtContent'), false); e.appendChild(inner) }
            if (!src) { if (w.attrs.href[0] === '#') e.setAttributeNS(W, 'w:anchor', w.attrs.href.slice(1)); else e.setAttributeNS(R, 'r:id', this.addRel('hyperlink', w.attrs.href, true)) }
            p.appendChild(e); host = inner
          }
        }
        if (c.type === N.kept) { this.refs[c.attrs.ref].forEach(e => host.appendChild(this.copy(e))); return }
        if (c.type === N.image) { host.appendChild(c.attrs.ref != null ? this.copy(this.refs[c.attrs.ref][0]) : this.newPicture(c.attrs)); return }
        const r = this.el('r'), rp = this.outMarks(c.marks); if (rp) r.appendChild(rp)
        if (c.type === N.br) r.appendChild(this.el('br'))
        else if (c.type === N.page_break) r.appendChild(this.el('br', { type: c.attrs.kind }))
        else for (const part of clean(c.text).split(/([\t\n\u2011\u00AD])/)) {
          if (!part) continue
          const special = { '\t': 'tab', '\n': 'br', '\u2011': 'noBreakHyphen', '\u00AD': 'softHyphen' }[part]
          if (special) { r.appendChild(this.el(special)); continue }
          const t = this.el('t'); t.textContent = part; if (/^\s|\s$|\s\s/.test(part)) t.setAttributeNS(XMLNS, 'xml:space', 'preserve'); r.appendChild(t)
        }
        host.appendChild(r)
      })
    }
    outMarks (marks) {
      const rp = this.el('rPr'), put = xml => { const f = parse(`<x xmlns:w="${W}">${xml}</x>`, 'run properties').documentElement; [...f.children].forEach(c => rp.appendChild(this.copy(c))) }
      for (const m of marks) {
        const a = m.attrs, k = m.type.name
        if (k === 'raw') put(a.xml)
        else if (k === 'b' || k === 'i') { rp.appendChild(this.el(k, a.on ? {} : { val: '0' })); rp.appendChild(this.el(k + 'Cs', a.on ? {} : { val: '0' })) }
        else if (k === 'u') rp.appendChild(this.el('u', { val: a.on }))
        else if (k === 's') rp.appendChild(this.el('strike', a.on ? {} : { val: '0' }))
        else if (k === 'vert') rp.appendChild(this.el('vertAlign', { val: a.to }))
        else if (k === 'hl') rp.appendChild(this.el('highlight', { val: a.name }))
        else if (k === 'size') { rp.appendChild(this.el('sz', { val: String(a.hp) })); rp.appendChild(this.el('szCs', { val: String(a.hp) })) }
        else if (k === 'color') a.xml ? put(a.xml) : rp.appendChild(this.el('color', { val: a.hex }))
        else if (k === 'font') a.xml ? put(a.xml) : rp.appendChild(this.el('rFonts', { ascii: a.name, hAnsi: a.name, cs: a.name }))
        else if (k === 'wrap' && a.kind === 'link' && a.ref == null && !marks.some(x => x.type === M.color || x.type === M.u || x.type === M.raw)) { rp.appendChild(this.el('color', { val: '0563C1' })); rp.appendChild(this.el('u', { val: 'single' })) }
      }
      if (!rp.children.length) return null
      sortKids(rp, RPR)
      return rp
    }

    // --- new parts ---
    addRel (type, target, external) {
      const list = [...this.rels.getElementsByTagNameNS(PR, 'Relationship')], hit = list.find(r => r.getAttribute('Type') === REL + type && r.getAttribute('Target') === target)
      if (hit) return hit.getAttribute('Id')
      let i = 1; while (list.some(r => r.getAttribute('Id') === 'rIdP' + i)) i++
      const r = this.rels.createElementNS(PR, 'Relationship'); r.setAttribute('Id', 'rIdP' + i); r.setAttribute('Type', REL + type); r.setAttribute('Target', target); if (external) r.setAttribute('TargetMode', 'External')
      this.rels.documentElement.appendChild(r); this.relsDirty = true
      return 'rIdP' + i
    }
    link (part, type, contentType) { this.addRel(type, '/' + part); (this.ctNew = this.ctNew || []).push([part, contentType]) }
    applyTypes (c) {
      for (const [part, type] of this.ctNew) {
        if (type.startsWith('image/')) { const ext = part.split('.').pop(); if (![...c.getElementsByTagNameNS(CT, 'Default')].some(d => d.getAttribute('Extension').toLowerCase() === ext)) { const d = c.createElementNS(CT, 'Default'); d.setAttribute('Extension', ext); d.setAttribute('ContentType', type); c.documentElement.insertBefore(d, c.documentElement.firstChild) } }
        else if (![...c.getElementsByTagNameNS(CT, 'Override')].some(o => o.getAttribute('PartName') === '/' + part)) { const o = c.createElementNS(CT, 'Override'); o.setAttribute('PartName', '/' + part); o.setAttribute('ContentType', type); c.documentElement.appendChild(o) }
      }
    }
    // Lists started in this editor share one definition per kind; each numbered list gets its own restart.
    realNum (id) {
      if (!SYMBOLIC[id]) return id
      const key = this.S.lists.shift() || id
      this.symNum = this.symNum || {}; this.symAbs = this.symAbs || {}
      if (this.symNum[key]) return this.symNum[key]
      if (!this.numXml) { this.numXml = parse(`<w:numbering xmlns:w="${W}"/>`, 'numbering'); this.link(this.numPart, 'numbering', 'application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml') }
      const root = this.numXml.documentElement, next = (n, k) => String(Math.max(0, ...kids(root, n).map(e => int(at(e, k)))) + 1)
      const make = xml => this.numXml.importNode(parse(`<w:numbering xmlns:w="${W}">${xml}</w:numbering>`, 'numbering').documentElement.firstElementChild, true)
      if (!this.symAbs[id]) {
        const aid = this.symAbs[id] = next('abstractNum', 'abstractNumId'), last = kids(root, 'abstractNum').pop()
        const lv = Array.from({ length: 9 }, (_, i) => { const l = SYMBOLIC[id](i); return `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${l.fmt}"/><w:lvlText w:val="${l.text}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${l.left}" w:hanging="360"/></w:pPr></w:lvl>` }).join('')
        root.insertBefore(make(`<w:abstractNum w:abstractNumId="${aid}"><w:multiLevelType w:val="hybridMultilevel"/>${lv}</w:abstractNum>`), last ? last.nextSibling : kids(root, 'num')[0] || null)
      }
      const nid = next('num', 'numId'), lastNum = kids(root, 'num').pop()
      const restart = id === 'number' ? '<w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride>' : ''
      root.insertBefore(make(`<w:num w:numId="${nid}"><w:abstractNumId w:val="${this.symAbs[id]}"/>${restart}</w:num>`), lastNum ? lastNum.nextSibling : kids(root, 'numIdMacAtCleanup')[0] || null)
      this.numDirty = true
      return this.symNum[key] = nid
    }
    addImage (bytes, type) {
      const ext = type === 'image/png' ? 'png' : 'jpeg'; let i = 1; while (this.files[`word/media/pdoc${i}.${ext}`]) i++
      const part = `word/media/pdoc${i}.${ext}`; this.files[part] = bytes; (this.ctNew = this.ctNew || []).push([part, type])
      return part
    }
    newPicture (a) {
      const id = this.addRel('image', '/' + a.part), cx = Math.round(a.w * 9525), cy = Math.round(a.h * 9525), n = ++this.S.docPr
      const D = 'http://schemas.openxmlformats.org/drawingml/2006/'
      return this.copy(parse(`<w:r xmlns:w="${W}" xmlns:r="${R}"><w:drawing><wp:inline xmlns:wp="${D}wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${n}" name="Picture ${n}" descr="${esc(a.alt)}"/><a:graphic xmlns:a="${D}main"><a:graphicData uri="${D}picture"><pic:pic xmlns:pic="${D}picture"><pic:nvPicPr><pic:cNvPr id="${n}" name="Picture ${n}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`, 'picture').documentElement)
    }
    // Names, company, template path, revision ids and edit times out of the exported copy.
    anonymise (files) {
      for (const [p, tags] of [['docProps/core.xml', ['creator', 'lastModifiedBy', 'created', 'modified', 'lastPrinted', 'revision']], ['docProps/app.xml', ['Manager', 'Company', 'Template', 'TotalTime']]]) {
        if (!files[p]) continue
        const x = parse(files[p], p); for (const t of tags) for (const e of [...x.getElementsByTagNameNS('*', t)]) e.remove(); files[p] = print(x)
      }
      for (const p of Object.keys(files)) if (/^word\/(document|header\d*|footer\d*|footnotes|endnotes|comments|settings)\.xml$/.test(p) || p === this.main) {
        const x = parse(files[p], p)
        for (const e of [...x.getElementsByTagName('*')]) { for (const a of [...e.attributes]) if (a.namespaceURI === W && /^rsid/.test(a.localName)) e.removeAttributeNode(a); else if (a.namespaceURI === W && (a.localName === 'author' || a.localName === 'initials')) a.value = 'Author'.slice(0, a.localName === 'initials' ? 1 : 6) }
        for (const e of all(x, 'rsids')) e.remove()
        files[p] = print(x)
      }
    }
  }
  const EDGE = /^(bookmark|commentRange|perm|moveFromRange|moveToRange|customXml\w*Range)(Start|End)$/
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
  const str = e => new XMLSerializer().serializeToString(e)
  const textOf = e => { let s = ''; const walk = n => { for (const c of n.children) { if (c.namespaceURI === W && c.localName === 't') s += c.textContent; else if (is(c, 'tab')) s += '\t'; else if (!is(c, 'instrText') && !is(c, 'delText') && c.localName !== 'Fallback') walk(c) } }; walk(e); return s }
  const nice = s => s.replace(/^./, c => c.toUpperCase())
  const STYLE_IDS = { title: 'Title', subtitle: 'Subtitle', 'heading 1': 'Heading1', 'heading 2': 'Heading2', 'heading 3': 'Heading3', quote: 'Quote' }
  const mk = (id, name, p, r) => base => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/>${base}<w:next w:val="Normal"/><w:qFormat/><w:pPr>${p}</w:pPr><w:rPr>${r}</w:rPr></w:style>`
  const STYLE_XML = {
    Title: mk('Title', 'Title', '<w:spacing w:before="0" w:after="160"/>', '<w:b/><w:sz w:val="52"/><w:szCs w:val="52"/>'),
    Subtitle: mk('Subtitle', 'Subtitle', '<w:spacing w:after="240"/>', '<w:color w:val="595959"/><w:sz w:val="28"/><w:szCs w:val="28"/>'),
    Heading1: mk('Heading1', 'heading 1', '<w:keepNext/><w:spacing w:before="360" w:after="120"/><w:outlineLvl w:val="0"/>', '<w:b/><w:sz w:val="34"/><w:szCs w:val="34"/>'),
    Heading2: mk('Heading2', 'heading 2', '<w:keepNext/><w:spacing w:before="280" w:after="100"/><w:outlineLvl w:val="1"/>', '<w:b/><w:sz w:val="27"/><w:szCs w:val="27"/>'),
    Heading3: mk('Heading3', 'heading 3', '<w:keepNext/><w:spacing w:before="220" w:after="80"/><w:outlineLvl w:val="2"/>', '<w:b/><w:sz w:val="23"/><w:szCs w:val="23"/>'),
    Quote: mk('Quote', 'Quote', '<w:spacing w:before="120" w:after="200"/><w:ind w:left="567" w:right="567"/>', '<w:i/><w:color w:val="404040"/>')
  }
  // A new A4 document
  const blank = () => {
    const base = '<w:basedOn w:val="Normal"/>', H = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', O = 'application/vnd.openxmlformats-officedocument.wordprocessingml.'
    return zip({
      '[Content_Types].xml': enc.encode(H + `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${O}document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${O}styles+xml"/></Types>`),
      '_rels/.rels': enc.encode(H + `<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${REL}officeDocument" Target="word/document.xml"/></Relationships>`),
      'word/_rels/document.xml.rels': enc.encode(H + `<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${REL}styles" Target="styles.xml"/></Relationships>`),
      'word/styles.xml': enc.encode(H + `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri" w:eastAsia="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-AU"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="140" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>${Object.values(STYLE_XML).map(f => f(base)).join('')}</w:styles>`),
      'word/document.xml': enc.encode(H + `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body><w:p/><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1304" w:bottom="1440" w:left="1304" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`)
    })
  }
  return { Doc, schema, blank, safeHref, HL }
})()
