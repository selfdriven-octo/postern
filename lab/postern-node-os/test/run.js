'use strict'
// Tests for the OS layer (os/), on Linux, with test doubles in place of the reference
// implementation (test/fake-app). They exercise provisioning, the privilege drop, the daemon's
// status/reload/restart/stop, and the console's roster handling as the operator account. The
// protocol itself is the reference implementation's, tested by its own suites (npm test,
// npm run test:mesh).
//
//   sudo node test/run.js      everything (the operator is played by uid 501, gid 20)
//   node test/run.js           without root: only what needs no root

const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const dgram = require('dgram')
const { spawn, spawnSync } = require('child_process')

const OS_DIR = path.join(__dirname, '..', 'os')
const ROOTFS = path.join(__dirname, '..', 'rootfs')
const FAKE_APP = path.join(__dirname, 'fake-app')
const NODE_FLAGS = ['--disallow-code-generation-from-strings', '--disable-proto=delete']
const IS_ROOT = process.getuid() === 0
const UID = 290
const OPERATOR = { uid: 501, gid: 20 }
const STRANGER = { uid: 502, gid: 502 }

let passed = 0
let skipped = 0
const tests = []
const test = (name, fn, { root = false } = {}) => tests.push({ name, fn, root })
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

async function until (what, fn, ms = 8000) {
  const end = Date.now() + ms
  for (;;) {
    let v
    try { v = await fn() } catch {}
    if (v) return v
    if (Date.now() > end) throw new Error('timed out waiting for ' + what)
    await sleep(100)
  }
}

// A throwaway system root shaped like PureDarwin's release image: its accounts, the console
// person in dslocal, /etc/postern/node.json, and the fake app (readable by _postern).
function makeRoot (port, cfg = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'postern-os-'))
  fs.chmodSync(root, 0o755)
  const etc = path.join(root, 'etc')
  fs.mkdirSync(path.join(etc, 'postern'), { recursive: true })
  fs.writeFileSync(path.join(etc, 'passwd'),
    'root:*:0:0:System Administrator:/var/root:/bin/sh\n_trustd:*:282:282:trustd:/var/empty:/usr/bin/false\n' +
    '_pdirisdec:*:284:284:Video Decoder:/var/empty:/usr/bin/false\nnobody:*:-2:-2:Unprivileged User:/var/empty:/usr/bin/false\n')
  fs.writeFileSync(path.join(etc, 'master.passwd'),
    'root:*:0:0::0:0:System Administrator:/var/root:/bin/sh\n_trustd:*:282:282::0:0:trustd:/var/empty:/usr/bin/false\n', { mode: 0o600 })
  fs.writeFileSync(path.join(etc, 'group'), 'wheel:*:0:root\n_trustd:*:282:\nstaff:*:20:root\n')
  fs.writeFileSync(path.join(etc, 'postern', 'node.json'), JSON.stringify({ port, host: '127.0.0.1', redialSeconds: 10, ...cfg }))
  const dslocal = path.join(root, 'var', 'db', 'dslocal', 'nodes', 'Default')
  fs.mkdirSync(dslocal, { recursive: true })
  fs.writeFileSync(path.join(dslocal, 'users.passwd'), 'user:*:501:20:User:/Users/user:/bin/zsh\n')
  fs.mkdirSync(path.join(root, 'var', 'log'), { recursive: true })
  for (const d of ['var', 'var/db']) fs.chmodSync(path.join(root, d), 0o755)
  const app = path.join(root, 'app')
  fs.cpSync(FAKE_APP, app, { recursive: true })
  return { root, app, at: (...p) => path.join(root, ...p) }
}

function env (r) {
  return { ...process.env, POSTERN_OS_ROOT: r.root, POSTERN_APP: r.app, HOME: '/tmp' }
}

function freePort () {
  return new Promise((resolve) => {
    const s = dgram.createSocket('udp4')
    s.bind(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) })
  })
}

// the console, as the operator unless told otherwise (null: as root)
function cli (r, args, input, as = OPERATOR) {
  return spawnSync(process.execPath, [path.join(OS_DIR, 'postern.js'), ...args], {
    env: env(r), input, encoding: 'utf8', timeout: 15000, cwd: '/', ...(as ? { uid: as.uid, gid: as.gid } : {})
  })
}

function startDaemon (r) {
  const logFd = fs.openSync(r.at('var', 'log', 'postern.log'), 'a')
  const child = spawn(process.execPath, [...NODE_FLAGS, path.join(OS_DIR, 'posternd.js')], {
    env: env(r), stdio: ['ignore', logFd, logFd]
  })
  fs.closeSync(logFd)
  child.exited = new Promise(resolve => child.on('exit', (code, signal) => resolve({ code, signal })))
  return child
}

const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'))
const lines = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean)
const procIds = (pid, field) => fs.readFileSync(`/proc/${pid}/status`, 'utf8').split('\n').find(l => l.startsWith(field + ':')).split(/\s+/).slice(1).filter(Boolean)
const fakeKeys = () => require(path.join(FAKE_APP, 'src', 'keys.js'))
const cfgFor = (operator = 'user') => ({ port: 51820, host: '127.0.0.1', redialSeconds: 10, operator })
const st = (p) => { const s = fs.lstatSync(p); return [s.mode & 0o7777, s.uid, s.gid] }
const pathsFor = (r) => {
  const saved = { root: process.env.POSTERN_OS_ROOT, app: process.env.POSTERN_APP }
  process.env.POSTERN_OS_ROOT = r.root
  process.env.POSTERN_APP = r.app
  delete require.cache[require.resolve(path.join(OS_DIR, 'paths.js'))]
  const P = require(path.join(OS_DIR, 'paths.js'))
  delete require.cache[require.resolve(path.join(OS_DIR, 'paths.js'))]
  if (saved.root === undefined) delete process.env.POSTERN_OS_ROOT; else process.env.POSTERN_OS_ROOT = saved.root
  if (saved.app === undefined) delete process.env.POSTERN_APP; else process.env.POSTERN_APP = saved.app
  return P
}
const hex64 = (c) => c.repeat(64)
const normalise = (fp) => fp.toLowerCase().replace(/-/g, '')

// ------------------------------------------------------------------ no root needed

test('config: defaults, and every bad value refused', () => {
  const { readConfig } = require(path.join(OS_DIR, 'config.js'))
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'postern-cfg-'))
  const f = path.join(dir, 'node.json')
  assert.deepStrictEqual(readConfig(f), { port: 51820, host: '0.0.0.0', redialSeconds: 60, operator: 'user' })
  const bad = [
    [{ port: 0 }, /port/], [{ port: 70000 }, /port/], [{ port: '51820' }, /port/],
    [{ host: 'example.com' }, /host/], [{ host: '::' }, /host/],
    [{ redialSeconds: 5 }, /redialSeconds/], [{ redialSeconds: -1 }, /redialSeconds/],
    [{ operator: 'root' }, /operator/], [{ operator: 'a b' }, /operator/], [{ operator: 7 }, /operator/],
    [{ maxPacket: 9000 }, /unknown setting/], [[], /object/]
  ]
  for (const [v, re] of bad) {
    fs.writeFileSync(f, JSON.stringify(v))
    assert.throws(() => readConfig(f), re, JSON.stringify(v))
  }
  fs.writeFileSync(f, '{ "port": SECRET')
  assert.throws(() => readConfig(f), (e) => /not valid JSON/.test(e.message) && !e.message.includes('SECRET'))
  fs.writeFileSync(f, JSON.stringify({ port: 40000, redialSeconds: 0, operator: 'mark' }))
  assert.deepStrictEqual(readConfig(f), { port: 40000, host: '0.0.0.0', redialSeconds: 0, operator: 'mark' })
})

test('roster validation catches what the reference Roster would accept', () => {
  process.env.POSTERN_APP = FAKE_APP
  const { validateRoster } = require(path.join(OS_DIR, 'postern.js'))
  const dev = (o) => ({ id: 'a-laptop', pub: hex64('a'), ops: ['ping'], ips: [], addr: null, revoked: false, ...o })
  const doc = (devices, extra = {}) => ({ roster: 'postern', version: 2, people: [{ name: 'ana', devices }], ...extra })
  assert.deepStrictEqual(validateRoster(doc([dev()])).errors, [])
  const cases = [
    [doc([dev({ pub: 'abc' })]), /64 hex/],
    [doc([dev(), dev({ pub: hex64('b') })]), /used twice/],
    [doc([dev(), dev({ id: 'other' })]), /enrolled twice/],
    [doc([dev({ ops: 'ping' })]), /ops must be/],
    [doc([dev({ ops: ['rm -rf'] })]), /ops must be/],
    [doc([dev({ addr: 'nowhere' })]), /host:port/],
    [doc([dev({ revoked: 'no' })]), /true or false/],
    [doc([dev()], { version: -1 }), /version/],
    [doc([dev()], { version: '3' }), /version/],
    [{ version: 1, people: 'x' }, /people/],
    [null, /object/]
  ]
  for (const [d, re] of cases) assert.match(validateRoster(d).errors.join('\n'), re)
  assert.match(validateRoster(doc([dev({ ops: ['launch'] })])).warnings.join(), /does not have/)
})

test('roster diff names revocations, re-activations, grants and addresses', () => {
  const { diffRosters } = require(path.join(OS_DIR, 'postern.js'))
  const a = { people: [{ name: 'ana', devices: [{ id: 'a1', pub: hex64('a'), ops: ['ping'], revoked: false }, { id: 'a2', pub: hex64('b'), ops: [], revoked: true }] }] }
  const b = { people: [{ name: 'ana', devices: [{ id: 'a1', pub: hex64('a'), ops: ['ping', 'status'], addr: '192.0.2.1:51820', revoked: true }, { id: 'a2', pub: hex64('b'), ops: [], revoked: false }] }, { name: 'ben', devices: [{ id: 'b1', pub: hex64('c'), ops: [] }] }] }
  const d = diffRosters(a, b).join('\n')
  assert.match(d, /x ana\/a1 revoked/)
  assert.match(d, /! ana\/a2 was revoked and is ACTIVE again/)
  assert.match(d, /~ ana\/a1 ops \[ping\] -> \[ping,status\]/)
  assert.match(d, /~ ana\/a1 address - -> 192\.0\.2\.1:51820/)
  assert.match(d, /\+ ben\/b1/)
  assert.match(diffRosters(b, a).join('\n'), /- ben\/b1 removed/)
})

test('shipped files: the launchd job, the console wrapper, the default settings', () => {
  const plist = fs.readFileSync(path.join(ROOTFS, 'System/Library/LaunchDaemons/network.postern.node.plist'), 'utf8')
  for (const s of ['network.postern.node', '/usr/local/postern/node/bin/node', '/usr/local/postern/os/posternd.js',
    '--disallow-code-generation-from-strings', '<key>KeepAlive</key>', '/var/log/postern.log',
    '<key>PD_DYLD_MISSING_OK</key>']) assert.ok(plist.includes(s), s)
  assert.ok(!/UserName/.test(plist), 'the daemon drops privileges itself; launchd must start it as root')
  const wrapper = fs.readFileSync(path.join(ROOTFS, 'usr/bin/postern'), 'utf8')
  const code = wrapper.split('\n').filter(l => !l.startsWith('#')).join('\n')
  assert.ok(!/sudo/.test(code), 'the console needs no root')
  assert.match(code, /PD_DYLD_MISSING_OK=1/)
  assert.ok(spawnSync('sh', ['-n', path.join(ROOTFS, 'usr/bin/postern')]).status === 0, 'wrapper parses')
  const profile = path.join(ROOTFS, '..', 'rootfs-append', 'etc', 'profile')
  assert.ok(spawnSync('sh', ['-n', profile]).status === 0, 'the profile hook parses')
  const shown = spawnSync('sh', ['-c', `postern () { echo BANNER; }; . ${profile}; . ${profile}`], { encoding: 'utf8', env: { PATH: process.env.PATH } })
  assert.strictEqual(shown.stdout, '', 'a non-interactive shell shows nothing')
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOTFS, 'etc/postern/node.json'), 'utf8'))
  assert.deepStrictEqual(cfg, { port: 51820, host: '0.0.0.0', redialSeconds: 60, operator: 'user' })
})

// ------------------------------------------------------------------ root

test('provisioning: account, directories, identity and empty roster, idempotently', async () => {
  const r = makeRoot(await freePort())
  const P = pathsFor(r)
  const { provision } = require(path.join(OS_DIR, 'provision.js'))
  const first = provision(P, cfgFor(), fakeKeys())
  assert.match(first.pub, /^[0-9a-f]{64}$/)
  assert.strictEqual(first.operatorUid, 501)

  assert.ok(lines(r.at('etc/passwd')).includes('_postern:*:290:290:Postern node:/var/empty:/usr/bin/false'))
  assert.ok(lines(r.at('etc/master.passwd')).includes('_postern:*:290:290::0:0:Postern node:/var/empty:/usr/bin/false'))
  assert.ok(lines(r.at('etc/group')).includes('_postern:*:290:'))
  assert.strictEqual(fs.statSync(r.at('etc/master.passwd')).mode & 0o777, 0o600)

  assert.deepStrictEqual(st(P.DB), [0o751, 0, UID])
  assert.deepStrictEqual(st(P.ROSTER_DIR), [0o2750, 501, UID])
  assert.deepStrictEqual(st(P.RUN), [0o2750, UID, 20])
  assert.deepStrictEqual(st(P.KEY), [0o600, UID, UID])
  assert.deepStrictEqual(st(P.PUB), [0o644, 0, 0])
  assert.deepStrictEqual(st(P.ROSTER), [0o640, 501, UID])
  assert.strictEqual(fs.readFileSync(P.PUB, 'utf8').trim(), first.pub)
  assert.deepStrictEqual(readJson(P.ROSTER), { roster: 'postern', version: 0, people: [] })

  // again, after someone loosened the modes: same identity, no duplicate lines, modes put back
  fs.chmodSync(P.KEY, 0o644)
  fs.chmodSync(P.ROSTER, 0o666)
  fs.chmodSync(P.RUN, 0o777)
  const second = provision(P, cfgFor(), fakeKeys())
  assert.strictEqual(second.pub, first.pub)
  assert.strictEqual(lines(r.at('etc/passwd')).filter(l => l.startsWith('_postern:')).length, 1)
  assert.strictEqual(lines(r.at('etc/group')).filter(l => l.startsWith('_postern:')).length, 1)
  assert.deepStrictEqual(st(P.KEY), [0o600, UID, UID])
  assert.deepStrictEqual(st(P.ROSTER), [0o640, 501, UID])
  assert.deepStrictEqual(st(P.RUN), [0o2750, UID, 20])
}, { root: true })

test('provisioning refuses a missing operator, an id clash, a symlinked key, and never quotes a bad key', async () => {
  const { provision } = require(path.join(OS_DIR, 'provision.js'))

  const r0 = makeRoot(await freePort())
  assert.throws(() => provision(pathsFor(r0), cfgFor('nobody-here'), fakeKeys()), /operator account "nobody-here" not found/)

  const r1 = makeRoot(await freePort())
  fs.appendFileSync(r1.at('etc/passwd'), 'someone:*:290:20:Someone:/var/empty:/usr/bin/false\n')
  assert.throws(() => provision(pathsFor(r1), cfgFor(), fakeKeys()), /id 290 already belongs to someone/)

  const r2 = makeRoot(await freePort())
  const P2 = pathsFor(r2)
  fs.mkdirSync(P2.DB, { recursive: true })
  fs.symlinkSync('/etc/hostname', P2.KEY)
  assert.throws(() => provision(P2, cfgFor(), fakeKeys()), /symlink/)

  const r3 = makeRoot(await freePort())
  const P3 = pathsFor(r3)
  fs.mkdirSync(P3.DB, { recursive: true })
  const secret = 'SECRETSECRETSECRET'
  fs.writeFileSync(P3.KEY, `{"publicKey": ${secret}`, { mode: 0o600 })
  let err
  try { provision(P3, cfgFor(), fakeKeys()) } catch (e) { err = e }
  assert.ok(err, 'a malformed identity stops provisioning')
  assert.ok(!err.message.includes(secret), 'the message does not quote the file')
  assert.match(err.message, /left untouched/)
  assert.strictEqual(fs.readFileSync(P3.KEY, 'utf8'), `{"publicKey": ${secret}`, 'the file is not replaced')
}, { root: true })

test('dropPrivileges: the uid cannot be taken back', () => {
  const code = `const { dropPrivileges } = require(${JSON.stringify(path.join(OS_DIR, 'posternd.js'))});
    dropPrivileges(${UID}, ${UID});
    let back = false; try { process.setuid(0); back = true } catch {}
    console.log(JSON.stringify({ uid: process.getuid(), euid: process.geteuid(), gid: process.getgid(), groups: process.getgroups(), back }))`
  const res = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8' })
  assert.strictEqual(res.status, 0, res.stderr)
  assert.deepStrictEqual(JSON.parse(res.stdout), { uid: UID, euid: UID, gid: UID, groups: [UID], back: false })
}, { root: true })

test('the daemon: provisions, drops to _postern, publishes status, reloads, redials, restarts on request', async () => {
  const r = makeRoot(await freePort())
  const P = pathsFor(r)
  const d = startDaemon(r)
  try {
    const st0 = await until('status.json', () => fs.existsSync(P.STATUS) && readJson(P.STATUS))
    const pid = Number(fs.readFileSync(P.PID, 'utf8'))
    assert.strictEqual(pid, d.pid)
    assert.deepStrictEqual(procIds(pid, 'Uid'), ['290', '290', '290', '290'])
    assert.deepStrictEqual(procIds(pid, 'Gid'), ['290', '290', '290', '290'])
    assert.deepStrictEqual(procIds(pid, 'Groups'), ['290'])
    assert.strictEqual(st0.schema, 'postern-node-os/status/1')
    assert.strictEqual(st0.self.pub, fs.readFileSync(P.PUB, 'utf8').trim())
    assert.strictEqual(st0.self.enrolled, false)
    assert.deepStrictEqual([st0.roster.version, st0.peers], [0, []])
    assert.deepStrictEqual(st(P.STATUS), [0o640, UID, 20], 'readable by the operator through staff, by no one else')
    assert.ok(!JSON.stringify(st0).includes(readJson(P.KEY).secretKey), 'no secret in the status')
    const log = fs.readFileSync(P.LOG, 'utf8')
    assert.match(log, /running as _postern \(uid 290\)/)
    assert.match(log, /no peers enrolled/)
    assert.ok(!log.includes(readJson(P.KEY).secretKey), 'no secret in the log')

    // the configured port is bound, and nothing in the OS layer answers on it
    const s = dgram.createSocket('udp4')
    let answered = false
    s.on('message', () => { answered = true })
    await new Promise(resolve => s.bind(0, '127.0.0.1', resolve))
    s.send(Buffer.from([0x01, 0, 0, 0, 1, 2, 3]), st0.listen.port, '127.0.0.1')
    await until('the fake node to see the datagram', () => readJson(r.at('var/run/postern/fake.json')).received >= 1)
    await sleep(300)
    s.close()
    assert.strictEqual(answered, false)

    // the console as the operator: status, pub, check, banner; the identity stays out of reach
    const status = cli(r, ['status'])
    assert.strictEqual(status.status, 0, status.stderr)
    assert.match(status.stdout, /not in the roster/)
    assert.match(status.stdout, new RegExp(st0.self.pub))
    assert.match(status.stdout, /roster\s+v0/)
    assert.strictEqual(cli(r, ['pub']).stdout.trim(), st0.self.pub)
    const check = cli(r, ['check'])
    assert.strictEqual(check.status, 0, check.stdout + check.stderr)
    assert.match(check.stdout, /identity file mode 600/)
    assert.match(check.stdout, /readable by _postern only/)
    assert.match(check.stdout, /daemon running/)
    assert.match(cli(r, ['banner']).stdout, /Not enrolled yet/)
    const cat = spawnSync('cat', [P.KEY], { ...OPERATOR, encoding: 'utf8' })
    assert.ok(cat.status !== 0 && cat.stdout === '', 'the operator cannot read the identity')

    // another account gets nothing
    const stranger = cli(r, ['roster', 'add-device', 'eve', 'eve-box', hex64('e')], undefined, STRANGER)
    assert.notStrictEqual(stranger.status, 0)
    assert.match(stranger.stderr, /permission denied/)
    assert.match(cli(r, ['status'], undefined, STRANGER).stdout, /NOT RUNNING/, 'a stranger cannot read the status')

    // keeper role: the operator enrols this node and a peer; the daemon notices and reloads
    const peer = hex64('b')
    let res = cli(r, ['roster', 'add-device', 'ana', 'ana-node', st0.self.pub, '--ops', 'ping,status,roster'])
    assert.strictEqual(res.status, 0, res.stdout + res.stderr)
    res = cli(r, ['roster', 'add-device', 'ben', 'ben-laptop', peer, '--addr', '127.0.0.1:9', '--ops', 'ping'])
    assert.strictEqual(res.status, 0, res.stdout + res.stderr)
    assert.match(res.stdout, /reloads it within 2s/)
    const reloaded = await until('reloaded status', () => { const x = readJson(P.STATUS); return x.roster.version === 2 && x })
    assert.strictEqual(reloaded.self.label, 'ana/ana-node')
    assert.deepStrictEqual(reloaded.peers.map(p => [p.label, p.state, p.ops.join(',')]), [['ben/ben-laptop', 'down', 'ping']])
    assert.deepStrictEqual(st(P.ROSTER), [0o640, 501, UID], 'owned by the operator, read by _postern through the group')
    assert.ok(!fs.existsSync(P.ROSTER + '.edit'), 'no edit copy left behind')

    // a failing edit changes nothing
    const before = fs.readFileSync(P.ROSTER, 'utf8')
    res = cli(r, ['roster', 'add-device', 'eve', 'eve-box', 'nothex'])
    assert.notStrictEqual(res.status, 0)
    assert.strictEqual(fs.readFileSync(P.ROSTER, 'utf8'), before)

    // routing-only edit keeps the version
    res = cli(r, ['roster', 'addr', 'ben-laptop', '127.0.0.1:10'])
    assert.strictEqual(res.status, 0, res.stderr)
    assert.strictEqual(readJson(P.ROSTER).version, 2)

    // root may run the console too; what it installs still belongs to the operator
    res = cli(r, ['roster', 'grant', 'ben-laptop', 'ping,status'], undefined, null)
    assert.strictEqual(res.status, 0, res.stderr)
    assert.deepStrictEqual(st(P.ROSTER), [0o640, 501, UID])

    // redial runs on its interval (10 s here) through the node's own connectAll
    const calls0 = readJson(r.at('var/run/postern/fake.json')).connectAll
    await until('a redial', () => readJson(r.at('var/run/postern/fake.json')).connectAll > calls0, 14000)

    // restart on request: the daemon exits cleanly (launchd would start it again)
    res = cli(r, ['restart'])
    assert.match(res.stdout, /restart requested/)
    const ex = await Promise.race([d.exited, sleep(6000).then(() => 'still running')])
    assert.deepStrictEqual(ex, { code: 0, signal: null })
    assert.ok(!fs.existsSync(P.PID) && !fs.existsSync(P.STATUS))
    assert.match(fs.readFileSync(P.LOG, 'utf8'), /restart requested: stopping/)
    assert.match(cli(r, ['status']).stdout, /NOT RUNNING/)

    // the next start keeps the identity and ignores the old request
    const d2 = startDaemon(r)
    const st2 = await until('status after restart', () => fs.existsSync(P.STATUS) && readJson(P.STATUS))
    assert.strictEqual(st2.self.pub, st0.self.pub)
    assert.strictEqual(st2.roster.version, 3)
    await sleep(3000)
    assert.strictEqual(d2.exitCode, null, 'a restart request older than the daemon is ignored')
    assert.strictEqual(lines(r.at('etc/passwd')).filter(l => l.startsWith('_postern:')).length, 1)
    d2.kill('SIGTERM')
    assert.deepStrictEqual(await d2.exited, { code: 0, signal: null })
  } finally {
    try { d.kill('SIGKILL') } catch {}
  }
}, { root: true })

test('roster import as the operator: fingerprint typed or given, rollback and conflicts refused', async () => {
  const r = makeRoot(await freePort())
  const P = pathsFor(r)
  const d = startDaemon(r)
  try {
    const st0 = await until('status.json', () => fs.existsSync(P.STATUS) && readJson(P.STATUS))
    const { fingerprint } = require(path.join(FAKE_APP, 'src', 'roster.js'))
    const mk = (version, extra = []) => ({
      roster: 'postern',
      version,
      people: [{ name: 'ana', devices: [{ id: 'ana-node', pub: st0.self.pub, ops: ['ping'], ips: [], addr: null, revoked: false }] },
        { name: 'ben', devices: [{ id: 'ben-laptop', pub: hex64('b'), ops: ['ping', 'status'], ips: [], addr: '127.0.0.1:9', revoked: false }, ...extra] }]
    })
    const write = (doc) => {
      const f = r.at(`roster-v${doc.version}-${Math.random()}.json`)
      fs.writeFileSync(f, JSON.stringify(doc))
      fs.chmodSync(f, 0o644)
      return f
    }

    const v3 = mk(3)
    let res = cli(r, ['roster', 'import', write(v3), '--fingerprint', 'AAAA-BBBB-CCCC'])
    assert.notStrictEqual(res.status, 0)
    assert.match(res.stderr, /does not match: nothing installed/)
    assert.strictEqual(readJson(P.ROSTER).version, 0)

    // typed at the prompt, lower case and without dashes is fine
    res = cli(r, ['roster', 'import', write(v3)], normalise(fingerprint(v3)) + '\n')
    assert.strictEqual(res.status, 0, res.stdout + res.stderr)
    assert.match(res.stdout, /this node is ana\/ana-node/)
    assert.match(res.stdout, /\+ ben\/ben-laptop/)
    await until('v3 loaded', () => readJson(P.STATUS).roster.version === 3)

    res = cli(r, ['roster', 'import', write(v3), '--fingerprint', fingerprint(v3)])
    assert.match(res.stdout, /already installed/)

    const v2 = mk(2, [{ id: 'ben-phone', pub: hex64('c'), ops: [], ips: [], addr: null, revoked: false }])
    res = cli(r, ['roster', 'import', write(v2), '--fingerprint', fingerprint(v2)])
    assert.notStrictEqual(res.status, 0)
    assert.match(res.stderr, /older than the installed v3: installing it could undo a revocation/)

    const v3b = mk(3, [{ id: 'ben-phone', pub: hex64('c'), ops: [], ips: [], addr: null, revoked: false }])
    res = cli(r, ['roster', 'import', write(v3b), '--fingerprint', fingerprint(v3b)])
    assert.notStrictEqual(res.status, 0)
    assert.match(res.stderr, /same version \(v3\)/)

    // pasted on stdin, read as soon as the JSON is complete, then the fingerprint on the next line
    const v4 = mk(4)
    v4.people[1].devices[0].revoked = true
    res = cli(r, ['roster', 'import', '-'], JSON.stringify(v4, null, 2) + '\n' + fingerprint(v4) + '\n')
    assert.strictEqual(res.status, 0, res.stdout + res.stderr)
    assert.match(res.stdout, /x ben\/ben-laptop revoked/)
    const st4 = await until('v4 loaded', () => { const x = readJson(P.STATUS); return x.roster.version === 4 && x })
    assert.deepStrictEqual(st4.peers, [], 'a revoked device is no longer a peer')

    // a roster without this node still installs, with a warning
    const v5 = { roster: 'postern', version: 5, people: [{ name: 'ben', devices: [{ id: 'ben-laptop', pub: hex64('b'), ops: [], revoked: false }] }] }
    res = cli(r, ['roster', 'import', write(v5), '--fingerprint', fingerprint(v5)])
    assert.match(res.stdout, /this node's key is not in this roster/)
    await until('v5 loaded', () => readJson(P.STATUS).roster.version === 5)

    // malformed input is refused before any fingerprint is asked for
    res = cli(r, ['roster', 'import', write({ version: 9, people: [{ name: 'x', devices: [{ id: 'y', pub: 'z' }] }] }), '--fingerprint', 'x'])
    assert.match(res.stderr, /roster refused/)
    assert.strictEqual(readJson(P.ROSTER).version, 5)

    // a roster the daemon cannot parse (put there behind the console's back) keeps the old one loaded
    fs.writeFileSync(P.ROSTER + '.x', '{ broken')
    fs.renameSync(P.ROSTER + '.x', P.ROSTER)
    await until('the failed reload in the log', () => /roster reload failed/.test(fs.readFileSync(P.LOG, 'utf8')))
    assert.strictEqual(readJson(P.STATUS).roster.version, 5)
  } finally {
    d.kill('SIGTERM')
    await d.exited
  }
}, { root: true })

// ------------------------------------------------------------------ run

;(async () => {
  for (const t of tests) {
    if (t.root && !IS_ROOT) { skipped++; console.log(`  skip  ${t.name} (needs root)`); continue }
    try {
      const v = await t.fn()
      if (v === 'skip') { skipped++; console.log(`  skip  ${t.name}`); continue }
      passed++
      console.log(`  ok    ${t.name}`)
    } catch (e) {
      console.log(`  FAIL  ${t.name}\n${e.stack}`)
      process.exit(1)
    }
  }
  console.log(`\n${passed} passed, ${skipped} skipped`)
  process.exit(0)
})()
