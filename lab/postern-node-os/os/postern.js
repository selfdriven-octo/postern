'use strict'
// postern: the operator's console for this node, run by the operator account (no root needed).
// Run `postern help` for the commands.
//
// It never reads or prints the secret key. It changes the roster only by renaming a whole new
// file into place; the daemon notices and reloads it through the reference node's SIGHUP path.

const fs = require('fs')
const path = require('path')
const readline = require('readline')
const { spawnSync } = require('child_process')
const P = require('./paths')
const { readConfig } = require('./config')
const { atomicWrite } = require('./provision')

const ref = (name) => require(path.join(P.APP, 'src', name))

const STALE_MS = 15000
const HEX64 = /^[0-9a-f]{64}$/i
const OP_NAME = /^[a-z][a-z0-9_]{0,31}$/

function out (s = '') { process.stdout.write(s + '\n') }
function die (msg, code = 1) { process.stderr.write(`postern: ${msg}\n`); process.exit(code) }

// ------------------------------------------------------------------ daemon state

function readStatus () {
  let st
  try { st = JSON.parse(fs.readFileSync(P.STATUS, 'utf8')) } catch { return null }
  st.ageMs = Date.now() - Date.parse(st.writtenAt)
  return st
}

// a process of another account answers EPERM, which still means it exists
function alive (pid) {
  try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' }
}

// The daemon's pid, only when the pid file, a fresh status snapshot and a live process agree.
// The console never signals it: it has no right to, and needs none.
function daemonPid () {
  let pid
  try { pid = Number(fs.readFileSync(P.PID, 'utf8').trim()) } catch { return null }
  const st = readStatus()
  if (!Number.isInteger(pid) || pid < 2 || !st || st.pid !== pid || st.ageMs > STALE_MS) return null
  return alive(pid) ? pid : null
}

// Writes in the roster directory, as the operator (or as root, on the operator's behalf).
// New files take the directory's group, _postern, which is how the daemon reads them.
function writeOperatorFile (file, data, mode) {
  let owner
  if (process.getuid() === 0) {
    const st = fs.statSync(P.ROSTER_DIR)
    owner = [st.uid, P.GID]
  }
  atomicWrite(file, data, mode, ...(owner || []))
}

function requestRestart () {
  if (!daemonPid()) { out('daemon not running; launchd starts it within 10s of a stop (postern log)'); return }
  writeOperatorFile(P.RESTART, new Date().toISOString() + '\n', 0o640)
  out('restart requested: the daemon stops within 2s and launchd starts it again within 10s')
}

// ------------------------------------------------------------------ formatting

function ago (iso) {
  if (!iso) return '-'
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000))
  if (s < 60) return `${s}s ago`
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  return `${Math.floor(s / 86400)}d ago`
}

function span (ms) {
  const s = Math.floor(ms / 1000)
  const d = Math.floor(s / 86400); const h = Math.floor(s / 3600) % 24; const m = Math.floor(s / 60) % 60
  if (d) return `${d}d${h}h`
  if (h) return `${h}h${m}m`
  if (m) return `${m}m`
  return `${s}s`
}

function pad (s, n) { s = String(s); return s.length >= n ? s.slice(0, n - 1) + ' ' : s + ' '.repeat(n - s.length) }

function readPub () {
  try { return fs.readFileSync(P.PUB, 'utf8').trim() } catch { return null }
}

function systemVersion () {
  try {
    const x = fs.readFileSync(P.SYSTEM_VERSION, 'utf8')
    const m = x.match(/<key>ProductUserVisibleVersion<\/key>\s*<string>([^<]+)<\/string>/)
    return m ? `PureDarwin ${m[1]}` : 'PureDarwin'
  } catch { return 'PureDarwin' }
}

// ------------------------------------------------------------------ status

function statusLines () {
  const st = readStatus()
  const pid = daemonPid()
  const lines = []
  if (!st || !pid) {
    lines.push('postern node   daemon NOT RUNNING')
    lines.push(`  key          ${readPub() || '(not made yet)'}`)
    lines.push('  see          postern log    postern check')
    return lines
  }
  const who = st.self.label || (st.self.revoked ? 'REVOKED in this roster' : 'not in the roster')
  lines.push(`postern node   ${who}`)
  lines.push(`  key          ${st.self.pub}`)
  lines.push(`  listening    udp/${st.listen.port} on ${st.listen.host}`)
  const open = st.peers.filter(p => p.state === 'open').length
  lines.push(`  roster       v${st.roster.version}   fingerprint ${st.roster.fingerprint}   ${open} of ${st.peers.length} peers open`)
  lines.push(`  daemon       pid ${st.pid}, up ${span(Date.now() - Date.parse(st.startedAt))}   node ${st.runtime.node} ${st.runtime.platform}/${st.runtime.arch}` +
    (st.ageMs > 7000 ? `   (status ${Math.round(st.ageMs / 1000)}s old)` : ''))
  if (st.peers.length) {
    lines.push('')
    lines.push('  ' + pad('PEER', 24) + pad('STATE', 9) + pad('VIA / ADDRESS', 24) + pad('ACTIVITY', 10) + 'OPS')
    for (const p of st.peers) {
      lines.push('  ' + pad(p.label, 24) + pad(p.state, 9) + pad(p.via || p.addr || '(calls us)', 24) +
        pad(p.state === 'open' ? ago(p.lastActivity) : '-', 10) + (p.ops.join(',') || '(none)'))
    }
  }
  return lines
}

function cmdStatus () { for (const l of statusLines()) out(l) }

function cmdWatch (args) {
  const every = Math.max(1, Number(args[0]) || 2) * 1000
  const draw = () => {
    process.stdout.write('\x1b[H\x1b[2J')
    out(`postern watch   every ${every / 1000}s   ctrl-c to leave\n`)
    for (const l of statusLines()) out(l)
  }
  draw()
  setInterval(draw, every)
}

// At boot the console can log in before the daemon has published its first status
// (Node.js starts in a second or two on hardware, longer under emulation): wait a little.
async function cmdBanner () {
  out('')
  out(`  postern node os   ${systemVersion()}`)
  if (!daemonPid()) {
    out('  waiting for posternd...')
    for (let i = 0; i < 40 && !daemonPid(); i++) await new Promise(resolve => setTimeout(resolve, 500))
  }
  const st = readStatus()
  const pid = daemonPid()
  if (!st || !pid) {
    out('  daemon    NOT RUNNING   (postern log, postern check)')
  } else {
    const open = st.peers.filter(p => p.state === 'open').length
    out(`  this node ${st.self.label || '(not in the roster yet)'}   key ${st.self.pub.slice(0, 16)}...`)
    out(`  roster    v${st.roster.version}  ${st.roster.fingerprint}   ${open} of ${st.peers.length} peers open   udp/${st.listen.port}`)
    if (st.roster.version === 0 && st.peers.length === 0) {
      out('')
      out('  Not enrolled yet. Every packet is dropped until a roster is installed:')
      out('    1. postern pub              send this key to your roster keeper, through a channel you trust')
      out('    2. postern roster import    paste the roster they send back, check the fingerprint aloud')
      out('  Or keep the roster here: postern roster add-device ...')
    }
  }
  // pd-autologin prints a name while the console logs that account in without a password. In the
  // minimal image (no accounts library) it is always root, and a password does not change that.
  if (fs.existsSync(P.AUTOLOGIN)) {
    const r = spawnSync(P.AUTOLOGIN, [], { encoding: 'utf8', timeout: 3000 })
    const who = r.status === 0 ? r.stdout.trim() : ''
    if (who === 'root') out('\n  The console logs root in without a password: whoever has the console has the node.')
    else if (who) out(`\n  The console logs ${who} in without a password. Run passwd to require one.`)
  }
  out('  postern help for commands')
  out('')
}

function cmdPub () {
  const pub = readPub()
  if (!pub) die('no identity yet: the daemon makes one when it first starts (postern log)')
  out(pub)
  process.stderr.write('send only this public key, through a channel you already trust\n')
}

// ------------------------------------------------------------------ roster

function readRosterDoc (file = P.ROSTER) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

// Structure check before anything is installed. The reference Roster accepts almost anything;
// a node should not.
function validateRoster (doc) {
  const errors = []
  const warnings = []
  const isStr = (v, max = 64) => typeof v === 'string' && v.length > 0 && v.length <= max
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) return { errors: ['not a JSON object'], warnings }
  if (!Number.isInteger(doc.version) || doc.version < 0) errors.push('version must be a whole number')
  if (!Array.isArray(doc.people)) return { errors: errors.concat('people must be a list'), warnings }
  let knownOps = null
  try { knownOps = ref('app.js').OPS } catch {}
  const ids = new Set()
  const pubs = new Set()
  for (const p of doc.people) {
    if (!p || !isStr(p.name)) { errors.push('every person needs a name'); continue }
    if (!Array.isArray(p.devices)) { errors.push(`${p.name}: devices must be a list`); continue }
    for (const d of p.devices) {
      const where = `${p.name}/${d && d.id}`
      if (!d || !isStr(d.id)) { errors.push(`${p.name}: a device without an id`); continue }
      if (ids.has(d.id)) errors.push(`${where}: device id used twice`)
      ids.add(d.id)
      if (typeof d.pub !== 'string' || !HEX64.test(d.pub)) errors.push(`${where}: pub must be 64 hex characters`)
      else if (pubs.has(d.pub.toLowerCase())) errors.push(`${where}: key enrolled twice`)
      else pubs.add(d.pub.toLowerCase())
      if (d.ops !== undefined && !(Array.isArray(d.ops) && d.ops.every(o => typeof o === 'string' && OP_NAME.test(o)))) {
        errors.push(`${where}: ops must be a list of operation names`)
      } else if (knownOps) {
        for (const o of d.ops || []) if (!knownOps.has(o)) warnings.push(`${where}: grants "${o}", which this node does not have`)
      }
      if (d.ips !== undefined && !(Array.isArray(d.ips) && d.ips.every(i => isStr(i, 45)))) errors.push(`${where}: ips must be a list of addresses`)
      if (d.addr !== undefined && d.addr !== null && !(isStr(d.addr, 260) && /:\d{1,5}$/.test(d.addr))) errors.push(`${where}: addr must be host:port`)
      if (d.revoked !== undefined && typeof d.revoked !== 'boolean') errors.push(`${where}: revoked must be true or false`)
    }
  }
  return { errors, warnings }
}

function devicesByPub (doc) {
  const m = new Map()
  for (const p of doc.people || []) for (const d of p.devices || []) m.set(String(d.pub).toLowerCase(), { ...d, person: p.name })
  return m
}

function diffRosters (oldDoc, newDoc) {
  const a = devicesByPub(oldDoc)
  const b = devicesByPub(newDoc)
  const lines = []
  for (const [pub, d] of b) {
    const label = `${d.person}/${d.id}`
    const o = a.get(pub)
    if (!o) { lines.push(`  + ${label}${d.revoked ? ' (revoked)' : ''}  ops=[${(d.ops || []).join(',')}]`); continue }
    if (!o.revoked && d.revoked) lines.push(`  x ${label} revoked`)
    if (o.revoked && !d.revoked) lines.push(`  ! ${label} was revoked and is ACTIVE again`)
    const oo = [...(o.ops || [])].sort().join(','); const no = [...(d.ops || [])].sort().join(',')
    if (oo !== no) lines.push(`  ~ ${label} ops [${oo}] -> [${no}]`)
    if ((o.addr || null) !== (d.addr || null)) lines.push(`  ~ ${label} address ${o.addr || '-'} -> ${d.addr || '-'}`)
  }
  for (const [pub, o] of a) if (!b.has(pub)) lines.push(`  - ${o.person}/${o.id} removed`)
  return lines
}

const normFp = (s) => String(s).toUpperCase().replace(/[^0-9A-Z]/g, '')

// Read a pasted roster line by line until it parses, then the confirmation from the same input.
async function readPasteThenConfirm (rl) {
  const it = rl[Symbol.asyncIterator]()
  let text = ''
  let doc = null
  for (;;) {
    const { value, done } = await it.next()
    if (done) break
    text += value + '\n'
    try { doc = JSON.parse(text); break } catch {}
  }
  if (!doc) { try { doc = JSON.parse(text) } catch (e) { die('that is not a roster (not JSON)') } }
  return { doc, nextLine: async (prompt) => { process.stdout.write(prompt); const r = await it.next(); return r.done ? '' : r.value } }
}

function installRoster (doc) {
  writeOperatorFile(P.ROSTER, JSON.stringify(doc, null, 2) + '\n', 0o640)
  if (daemonPid()) out('installed; the daemon reloads it within 2s')
  else out('installed; the daemon will read it when it starts')
}

async function cmdRosterImport (args) {
  const flag = (n) => { const i = args.indexOf('--' + n); if (i === -1) return null; const v = args[i + 1]; args.splice(i, 2); return v }
  const has = (n) => { const i = args.indexOf('--' + n); if (i === -1) return false; args.splice(i, 1); return true }
  const given = flag('fingerprint')
  const allowOlder = has('allow-older')
  const src = args[0] || '-'

  let doc
  let ask
  if (src === '-') {
    const rl = readline.createInterface({ input: process.stdin, terminal: false })
    if (process.stdin.isTTY) out('Paste the roster JSON. It is read as soon as it is complete.')
    const r = await readPasteThenConfirm(rl)
    doc = r.doc
    ask = async (q) => { const a = await r.nextLine(q); rl.close(); return a }
  } else {
    try { doc = readRosterDoc(src) } catch (e) { die(`${src}: ${e.code === 'ENOENT' ? 'no such file' : 'not JSON'}`) }
    ask = async (q) => {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
      const a = await new Promise(resolve => rl.question(q, resolve))
      rl.close()
      return a
    }
  }

  const { errors, warnings } = validateRoster(doc)
  if (errors.length) die('roster refused:\n  ' + errors.join('\n  '))

  const { Roster, fingerprint } = ref('roster.js')
  const fp = fingerprint(doc)
  let cur = null
  try { cur = readRosterDoc() } catch {}
  const curVersion = cur ? Number(cur.version) || 0 : 0
  const curFp = cur ? fingerprint(cur) : null
  const curEmpty = !cur || (curVersion === 0 && !(cur.people || []).length)

  if (cur && fp === curFp) { out(`already installed: roster v${doc.version} ${fp}`); return }
  if (!curEmpty && doc.version === curVersion) {
    die(`a different roster with the same version (v${doc.version}) is installed (${curFp}).\n` +
      '  Two rosters disagree: stop and find out why before installing either.')
  }
  if (!curEmpty && doc.version < curVersion && !allowOlder) {
    die(`v${doc.version} is older than the installed v${curVersion}: installing it could undo a revocation.\n` +
      '  If that is really what the team wants, add --allow-older.')
  }

  const pub = readPub()
  const r = new Roster().load(doc)
  const me = pub ? r.byPub.get(pub) : null
  out(`roster v${doc.version}   fingerprint ${fp}   ${r.byPub.size} devices` + (cur ? `   (installed: v${curVersion} ${curFp})` : ''))
  const diff = diffRosters(cur || { people: [] }, doc)
  if (diff.length) { out('changes:'); for (const l of diff) out(l) }
  for (const w of warnings) out(`warning: ${w}`)
  if (!me) out('warning: this node\'s key is not in this roster; enrolled peers will not accept it')
  else if (me.revoked) out('warning: this node is REVOKED in this roster')
  else out(`this node is ${me.person}/${me.id}`)

  let typed = given
  if (typed === null) {
    out('\nEveryone on the team reads the fingerprint aloud from their own screen.')
    typed = await ask('Type the fingerprint you all agreed on to install it: ')
  }
  if (normFp(typed) !== normFp(fp)) die('fingerprint does not match: nothing installed')
  installRoster(doc)
}

// The reference roster-cli edits a copy; the copy is checked and moved into place only if it succeeds.
function cmdRosterEdit (sub, args) {
  const cli = path.join(P.APP, 'src', 'roster-cli.js')
  if (sub === 'init') {
    const doc = readRosterDoc()
    if ((Number(doc.version) || 0) > 0 || (doc.people || []).length) die('a roster is already installed')
    out('this node already has an empty roster (v0); add devices with: postern roster add-device ...')
    return
  }
  const tmp = P.ROSTER + '.edit'
  try { fs.unlinkSync(tmp) } catch {}
  fs.copyFileSync(P.ROSTER, tmp)
  fs.chmodSync(tmp, 0o600)
  const r = spawnSync(process.execPath, [cli, sub, tmp, ...args], { stdio: 'inherit' })
  if (r.status !== 0) { try { fs.unlinkSync(tmp) } catch {}; process.exit(r.status || 1) }
  let doc
  try { doc = readRosterDoc(tmp) } catch { fs.unlinkSync(tmp); die('the edited roster did not parse; nothing changed') }
  fs.unlinkSync(tmp)
  const { errors } = validateRoster(doc)
  if (errors.length) die('the edited roster was refused, nothing changed:\n  ' + errors.join('\n  '))
  installRoster(doc)
}

async function cmdRoster (args) {
  const [sub, ...rest] = args
  const cli = path.join(P.APP, 'src', 'roster-cli.js')
  switch (sub) {
    case undefined:
    case 'list':
    case 'fingerprint': {
      const r = spawnSync(process.execPath, [cli, sub || 'list', P.ROSTER], { stdio: 'inherit' })
      process.exit(r.status || 0)
      break
    }
    case 'export':
      process.stdout.write(fs.readFileSync(P.ROSTER, 'utf8'))
      break
    case 'import':
      await cmdRosterImport(rest)
      break
    case 'init':
    case 'add-device':
    case 'revoke':
    case 'grant':
    case 'addr':
      cmdRosterEdit(sub, rest)
      break
    default:
      die('roster commands: list | fingerprint | export | import [file|-] | add-device | revoke | grant | addr')
  }
}

// ------------------------------------------------------------------ the rest

function cmdLog (args) {
  const follow = args.includes('-f')
  const n = Number(args.find(a => /^\d+$/.test(a))) || 40
  let text = ''
  try { text = fs.readFileSync(P.LOG, 'utf8') } catch { die(`no log yet at ${P.LOG}`) }
  const lines = text.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  for (const l of lines.slice(-n)) out(l)
  if (!follow) return
  let size = fs.statSync(P.LOG).size
  setInterval(() => {
    let st
    try { st = fs.statSync(P.LOG) } catch { return }
    if (st.size < size) size = 0 // rotated or truncated
    if (st.size === size) return
    const fd = fs.openSync(P.LOG, 'r')
    const buf = Buffer.alloc(st.size - size)
    fs.readSync(fd, buf, 0, buf.length, size)
    fs.closeSync(fd)
    size = st.size
    process.stdout.write(buf)
  }, 1000)
}

function cmdCheck () {
  let bad = 0
  const ok = (m) => out(`  ok    ${m}`)
  const no = (m) => { out(`  FAIL  ${m}`); bad++ }
  try { const c = readConfig(P.CONF); ok(`config: udp/${c.port} on ${c.host}, redial ${c.redialSeconds || 'off'}`) } catch (e) { no(e.message) }

  const passwd = (() => { try { return fs.readFileSync(path.join(P.ETC, 'passwd'), 'utf8') } catch { return '' } })()
  if (passwd.split('\n').some(l => l.startsWith(P.USER + `:*:${P.UID}:`))) ok(`account ${P.USER} (uid ${P.UID})`)
  else no(`account ${P.USER} missing (the daemon makes it when it starts as root)`)

  try {
    const st = fs.lstatSync(P.KEY)
    const mode = st.mode & 0o777
    if (!st.isFile()) no(`${P.KEY} is not a regular file`)
    else if (mode !== 0o600 || st.uid !== P.UID) no(`${P.KEY} is mode ${mode.toString(8)} uid ${st.uid}; want 600 uid ${P.UID}`)
    else ok('identity file mode 600, owned by ' + P.USER)
    if (process.getuid() === 0) {
      let pub = ''
      try { pub = Buffer.from(ref('keys.js').loadIdentity(P.KEY).publicKey).toString('hex') } catch {}
      if (!HEX64.test(pub)) no('identity file does not hold a valid identity (contents not shown)')
      else if (readPub() !== pub) no(`${P.PUB} does not match the identity`)
      else ok(`identity ${pub.slice(0, 16)}...`)
    } else {
      // the operator cannot read the identity, by design; the daemon checks it at every start
      const pub = readPub()
      if (!pub || !HEX64.test(pub)) no(`${P.PUB} is missing or not a public key`)
      else ok(`public key ${pub.slice(0, 16)}... (the identity itself is readable by ${P.USER} only)`)
    }
  } catch (e) {
    no(e.code === 'ENOENT' ? 'no identity yet (the daemon makes one when it starts)' : e.message)
  }

  try {
    const doc = readRosterDoc()
    const { errors, warnings } = validateRoster(doc)
    if (errors.length) for (const e of errors) no(`roster: ${e}`)
    else ok(`roster v${doc.version} ${ref('roster.js').fingerprint(doc)}`)
    for (const w of warnings) out(`  warn  roster: ${w}`)
  } catch (e) {
    no(e.code === 'ENOENT' ? 'no roster yet' : `roster: ${e.message}`)
  }

  const pid = daemonPid()
  if (pid) ok(`daemon running, pid ${pid}`)
  else no('daemon not running (postern log)')
  process.exit(bad ? 1 : 0)
}

const HELP = `postern: the console of this Postern node

  postern [status]          this node, the roster and every peer's channel
  postern watch [secs]      the same, redrawn until ctrl-c
  postern pub               this node's public key: the only part you ever send anyone
  postern fingerprint       the roster fingerprint the team reads aloud

  postern roster import [file|-]     install a roster from the roster keeper (type its fingerprint to accept)
                 [--fingerprint F]   non-interactive: install only if the fingerprint is F
                 [--allow-older]     accept a lower version (it could undo a revocation)
  postern roster list | export
  postern roster add-device <person> <device> <pubhex> [--addr host:port] [--ops ping,status] [--ip a.b.c.d]
  postern roster revoke --device <id> | --person <name>
  postern roster grant <device> <op1,op2>
  postern roster addr <device> <host:port>       routing only, fingerprint unchanged
  (the daemon reloads an installed roster within 2s)

  postern restart           ask the daemon to stop; launchd starts it again
  postern log [-f] [lines]  the daemon's log
  postern check             config, account, identity file, roster and daemon

Strangers get silence. Each enrolled device gets only the operations its roster entry grants.
Authenticated is not authorised: any real-world action needs its own check above the channel.`

async function main () {
  const [cmd, ...args] = process.argv.slice(2)
  switch (cmd) {
    case undefined: case 'status': return cmdStatus()
    case 'watch': return cmdWatch(args)
    case 'banner': return cmdBanner()
    case 'pub': return cmdPub()
    case 'fingerprint': return cmdRoster(['fingerprint'])
    case 'roster': return cmdRoster(args)
    case 'restart': return requestRestart()
    case 'log': return cmdLog(args)
    case 'check': return cmdCheck()
    case 'help': case '-h': case '--help': return out(HELP)
    default: die(`unknown command "${cmd}" (postern help)`)
  }
}

module.exports = { validateRoster, diffRosters, normFp }

if (require.main === module) {
  main().catch((e) => {
    if (e && (e.code === 'EACCES' || e.code === 'EPERM')) die(`permission denied on ${e.path || 'a node file'}: run postern as the operator account (node.json "operator")`)
    die(e instanceof SyntaxError ? 'a JSON file did not parse (postern check)' : e.message)
  })
}
