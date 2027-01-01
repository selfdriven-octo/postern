'use strict'
// HTTP port tests: what a caller with the key can do, and that everyone else
// gets a closed connection with not one byte in it.

const fs = require('fs')
const os = require('os')
const net = require('net')
const path = require('path')
const crypto = require('crypto')
const { spawn } = require('child_process')
const { dir, keys, Roster, Node, Guard } = require('./src/postern')
const { startHttp, settings } = require('./src/http')
const { generateIdentity, saveIdentity } = keys

let pass = 0, fail = 0
function ok (name, cond, extra) {
  cond ? (pass++, console.log('  ok  -', name))
       : (fail++, console.log('FAIL  -', name, extra === undefined ? '' : '→ ' + JSON.stringify(extra)))
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
const idBuf = (i) => ({ publicKey: Buffer.from(i.publicKey, 'hex'), secretKey: Buffer.from(i.secretKey, 'hex') })
const looseGuard = () => new Guard({ maxPacket: 1500, hsCapacity: 500, hsPerSec: 500 })
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'postern-http-'))

async function buildTeam (names, opsFor = () => ['ping', 'status', 'roster', 'echo']) {
  const ids = names.map(() => generateIdentity())
  const nodes = []
  for (const i of ids) {
    const n = new Node({ identity: idBuf(i), roster: new Roster().load({ people: [] }), host: '127.0.0.1', guard: looseGuard() })
    nodes.push(await n.start())
  }
  const doc = {
    version: 1,
    people: names.map((name, k) => ({
      name,
      devices: [{ id: name + '-laptop', pub: ids[k].publicKey, addr: '127.0.0.1:' + nodes[k].port, ops: opsFor(name), ips: [], revoked: false }]
    }))
  }
  const roster = new Roster().load(doc)
  nodes.forEach(n => { n.roster = roster })
  return { ids, nodes, doc, roster, pubs: ids.map(i => i.publicKey) }
}

function caller (web) {
  return async (method, route, body, headers = {}) => {
    const res = await fetch(web.origin + route, {
      method,
      headers: { 'X-Postern': web.key, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
    })
    return { status: res.status, body: await res.json() }
  }
}

// Send raw bytes and return every byte that comes back before the close.
function raw (port, text, waitMs = 1500) {
  return new Promise((resolve) => {
    const got = []
    const s = net.connect(port, '127.0.0.1', () => s.write(text))
    const done = (closed) => { clearTimeout(t); s.destroy(); resolve({ closed, text: Buffer.concat(got).toString('latin1') }) }
    const t = setTimeout(() => done(false), waitMs)
    s.on('data', d => got.push(d)); s.on('error', () => {}); s.on('close', () => done(true))
  })
}

async function main () {
  // ------------------------------------------------------ 1. calls that work
  {
    const { nodes, roster, pubs } = await buildTeam(['ana', 'ben'], n => n === 'ana' ? ['ping', 'echo', 'roster'] : ['ping'])
    const [A, B] = nodes
    const web = await startHttp(A, { port: 0 })
    const call = caller(web)

    const n = await call('GET', '/api/node')
    ok('GET /api/node names this node and its roster', n.status === 200 && n.body.node === 'ana/ana-laptop' &&
      n.body.pub === pubs[0] && n.body.udpPort === A.port && n.body.roster.fingerprint === roster.fingerprint, n.body)

    const before = (await call('GET', '/api/peers')).body.peers
    ok('GET /api/peers lists the others, not itself', before.length === 1 && before[0].device === 'ben-laptop' && before[0].channel === 'closed', before)

    const r = await call('POST', '/api/request', { to: 'ben-laptop', op: 'echo', args: { text: 'héllo' } })
    ok('a request opens the channel and returns the peer\'s answer', r.status === 200 && r.body.ok === true && r.body.result.text === 'héllo', r)

    const after = (await call('GET', '/api/peers')).body.peers[0]
    ok('the peer now shows an open channel, opened by us, and when it was heard',
      after.channel === 'open' && after.openedBy === 'us' && !!after.heard && !!after.since, after)

    const byName = await call('POST', '/api/request', { to: 'ben/ben-laptop', op: 'ping' })
    const byKey = await call('POST', '/api/request', { to: pubs[1].toUpperCase(), op: 'ping' })
    ok('a peer can be named by person/device or by key', byName.body.ok && byKey.body.ok)

    const no = await call('POST', '/api/request', { to: 'ben-laptop', op: 'status' })
    ok('a peer\'s refusal is its answer: 200 with ok false', no.status === 200 && no.body.ok === false && no.body.error.code === 'forbidden', no)

    ok('one session, not one per call', A.byPeer.size === 1 && B.byPeer.size === 1)

    await web.close(); nodes.forEach(x => x.stop())
  }

  // ------------------------------------------------ 2. everyone else: silence
  {
    const { nodes, pubs } = await buildTeam(['ana', 'ben'])
    const web = await startHttp(nodes[0], { port: 0 })
    const H = `Host: 127.0.0.1:${web.port}\r\n`; const K = `X-Postern: ${web.key}\r\n`
    const J = 'Content-Type: application/json\r\n'
    const probes = {
      'no key': `GET /api/node HTTP/1.1\r\n${H}\r\n`,
      'a wrong key of the right length': `GET /api/node HTTP/1.1\r\n${H}X-Postern: ${'A'.repeat(web.key.length)}\r\n\r\n`,
      'a wrong key of another length': `GET /api/node HTTP/1.1\r\n${H}X-Postern: x\r\n\r\n`,
      'the key sent twice': `GET /api/node HTTP/1.1\r\n${H}${K}${K}\r\n`,
      'the key in the address': `GET /api/node?${web.key} HTTP/1.1\r\n${H}\r\n`,
      'another Host, with the key (DNS rebinding)': `GET /api/node HTTP/1.1\r\nHost: evil.example:${web.port}\r\n${K}\r\n`,
      'another Host, for the page': `GET / HTTP/1.1\r\nHost: evil.example:${web.port}\r\n\r\n`,
      'our Host on another port': `GET / HTTP/1.1\r\nHost: 127.0.0.1:1\r\n\r\n`,
      'no Host': `GET / HTTP/1.1\r\n\r\n`,
      'another Origin, with the key': `GET /api/node HTTP/1.1\r\n${H}${K}Origin: https://evil.example\r\n\r\n`,
      'Origin null, with the key': `GET /api/node HTTP/1.1\r\n${H}${K}Origin: null\r\n\r\n`,
      'a browser asking permission first (CORS preflight)': `OPTIONS /api/request HTTP/1.1\r\n${H}Origin: https://evil.example\r\nAccess-Control-Request-Method: POST\r\nAccess-Control-Request-Headers: x-postern\r\n\r\n`,
      'an address that is not there': `GET /admin HTTP/1.1\r\n${H}\r\n`,
      'Expect: 100-continue without the key': `POST /api/request HTTP/1.1\r\n${H}${J}Expect: 100-continue\r\nContent-Length: 2\r\n\r\n`,
      'an unknown Expect': `POST /api/request HTTP/1.1\r\n${H}Expect: tea\r\nContent-Length: 2\r\n\r\n`,
      'an upgrade': `GET /api/node HTTP/1.1\r\n${H}Connection: Upgrade\r\nUpgrade: websocket\r\n\r\n`,
      'CONNECT': `CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n`,
      'not HTTP': 'SSH-2.0-probe\r\n\r\n',
      'headers that never fit': `GET / HTTP/1.1\r\n${H}X-Pad: ${'a'.repeat(20000)}\r\n\r\n`
    }
    for (const [name, text] of Object.entries(probes)) {
      const r = await raw(web.port, text)
      ok('silence: ' + name, r.closed && r.text === '', { closed: r.closed, got: r.text.slice(0, 80) })
    }

    const page = await raw(web.port, `GET / HTTP/1.1\r\n${H}Connection: close\r\n\r\n`)
    ok('the page is served without the key', /^HTTP\/1\.1 200 /.test(page.text))
    ok('and says nothing about the node', ![web.key, pubs[0], pubs[1], 'ana', nodes[0].roster.fingerprint, String(nodes[0].port)].some(x => page.text.includes(x)))
    const script = /<script>([\s\S]*?)<\/script>/.exec(fs.readFileSync(path.join(__dirname, 'src/http.html'), 'utf8'))[1]
    const hash = crypto.createHash('sha256').update(script).digest('base64')
    ok('its policy allows its own script and no other', page.text.includes(`script-src 'sha256-${hash}';`) && !/unsafe/.test(page.text.split('\r\n\r\n')[0]))

    const lh = await raw(web.port, `GET / HTTP/1.1\r\nHost: localhost:${web.port}\r\nConnection: close\r\n\r\n`)
    ok('localhost is sent on to 127.0.0.1', /^HTTP\/1\.1 302 /.test(lh.text) && lh.text.includes(`Location: http://127.0.0.1:${web.port}/\r\n`))

    ok('it is bound to loopback', web.address().address === '127.0.0.1')
    const lan = Object.values(os.networkInterfaces()).flat().find(i => i.family === 'IPv4' && !i.internal)
    if (lan) {
      const reached = await new Promise(resolve => {
        const s = net.connect({ port: web.port, host: lan.address, timeout: 1000 }, () => { s.destroy(); resolve(true) })
        s.on('error', () => resolve(false)); s.on('timeout', () => { s.destroy(); resolve(false) })
      })
      ok('and refused on this computer\'s network address', reached === false)
    }
    await web.close(); nodes.forEach(x => x.stop())
  }

  // --------------------------------------------- 3. bad calls, with the key
  {
    const { nodes, doc } = await buildTeam(['ana', 'ben', 'cho'])
    doc.people[1].devices[0].addr = null
    doc.people.push({ name: 'dot', devices: [{ id: 'cho-laptop', pub: 'ab'.repeat(32), addr: null, ops: [], ips: [], revoked: false }] })
    nodes[0].roster = new Roster().load(doc)
    const web = await startHttp(nodes[0], { port: 0 })
    const call = caller(web)
    const expect = async (name, status, code, body, headers) => {
      const r = await call('POST', '/api/request', body, headers)
      ok(`${name}: ${status} ${code}`, r.status === status && r.body.ok === false && r.body.error.code === code, r)
    }
    await expect('no such device', 404, 'unknown_peer', { to: 'eve-laptop', op: 'ping' })
    await expect('itself', 404, 'unknown_peer', { to: 'ana-laptop', op: 'ping' })
    await expect('two devices with one name', 409, 'ambiguous_peer', { to: 'cho-laptop', op: 'ping' })
    await expect('a peer with no address', 409, 'no_address', { to: 'ben-laptop', op: 'ping' })
    await expect('an op this build does not have', 400, 'bad_op', { to: 'ben-laptop', op: 'constructor' })
    await expect('args that are not an object', 400, 'bad_args', { to: 'ben-laptop', op: 'echo', args: [1] })
    await expect('args over 512 bytes', 413, 'args_too_large', { to: 'ben-laptop', op: 'echo', args: { text: 'a'.repeat(600) } })
    await expect('a field it does not know', 400, 'bad_shape', { to: 'ben-laptop', op: 'ping', timeout: 1 })
    await expect('a body that is not an object', 400, 'bad_shape', '[]')
    await expect('a body that is not JSON', 400, 'bad_json', '{')
    await expect('a form post', 415, 'bad_type', 'to=ben-laptop', { 'Content-Type': 'application/x-www-form-urlencoded' })
    await expect('a body over 4 KB', 413, 'too_large', JSON.stringify({ to: 'x'.repeat(5000) }))
    const gone = await call('GET', '/api/nothing')
    ok('an address that is not there: 404 no_route', gone.status === 404 && gone.body.error.code === 'no_route')
    const proto = await call('GET', '/__proto__')
    ok('nor is anything inherited', proto.status === 404, proto)
    await web.close(); nodes.forEach(x => x.stop())
  }

  // --------------------------------------------------- 4. narrowing the port
  {
    const { nodes } = await buildTeam(['ana', 'ben'])
    const web = await startHttp(nodes[0], { port: 0, ops: ['ping'] })
    const call = caller(web)
    const yes = await call('POST', '/api/request', { to: 'ben-laptop', op: 'ping' })
    const no = await call('POST', '/api/request', { to: 'ben-laptop', op: 'echo' })
    ok('a port narrowed to ping calls ping', yes.body.ok === true)
    ok('and nothing else', no.status === 403 && no.body.error.code === 'op_not_allowed', no)
    await web.close(); nodes.forEach(x => x.stop())

    ok('POSTERN_HTTP_OPS unset means every op', settings({}).ops === undefined)
    ok('set but empty means none, not all', JSON.stringify(settings({ POSTERN_HTTP_OPS: '' }).ops) === '[]')
    const throws = (env) => { try { settings(env); return false } catch { return true } }
    ok('an unknown op or a bad port stops the start', throws({ POSTERN_HTTP_OPS: 'ping,pong' }) && throws({ POSTERN_HTTP_PORT: '80' }) && throws({ POSTERN_HTTP_PORT: 'x' }))
  }

  // ------------------------------------------------------------ 5. revocation
  {
    const { nodes, doc } = await buildTeam(['ana', 'ben'])
    const [A, B] = nodes
    const web = await startHttp(A, { port: 0 })
    const call = caller(web)
    await call('POST', '/api/request', { to: 'ben-laptop', op: 'ping' })
    let got = 0
    const onData = B._onData.bind(B); B._onData = (b, i) => { got++; onData(b, i) }
    doc.version = 2; doc.people[1].devices[0].revoked = true
    A.roster = new Roster().load(doc)
    const r = await call('POST', '/api/request', { to: 'ben-laptop', op: 'ping' })
    await sleep(100)
    ok('a revoked device cannot be called, even on a live channel', r.status === 404 && got === 0, { r, got })
    ok('and is not listed', (await call('GET', '/api/peers')).body.peers.length === 0)
    await web.close(); nodes.forEach(x => x.stop())
  }

  // ------------------------------------- 6. a peer that is away, or goes quiet
  {
    const { ids, nodes, roster } = await buildTeam(['ana', 'ben'])
    const [A, B] = nodes
    const web = await startHttp(A, { port: 0 })
    const call = caller(web)
    const port = B.port
    B.stop()
    const away = await call('POST', '/api/request', { to: 'ben-laptop', op: 'echo', args: { text: 'late' } })
    ok('a peer that is away: 504 not_open', away.status === 504 && away.body.error.code === 'not_open', away)

    const B2 = new Node({ identity: idBuf(ids[1]), roster, host: '127.0.0.1', port, guard: looseGuard() })
    const asked = []
    B2.onMessage = (pt) => asked.push(JSON.parse(pt).op)
    await B2.start()
    const back = await call('POST', '/api/request', { to: 'ben-laptop', op: 'ping' })
    await sleep(200)
    ok('when it returns it gets the new call, not the failed one', back.body.ok === true && asked.join() === 'ping', asked)

    // ben restarts and loses his table. We still hold a channel he has forgotten.
    await sleep(1600)
    B2.byPeer.clear(); B2.sessions.clear()
    const request = A.request.bind(A)
    A.request = (p, o, a) => request(p, o, a, 300)
    const quiet = await call('POST', '/api/request', { to: 'ben-laptop', op: 'ping' })
    ok('a channel the peer has forgotten: 504 no_reply', quiet.status === 504 && quiet.body.error.code === 'no_reply', quiet)
    const dial = await call('POST', '/api/dial', { to: 'ben-laptop' })
    const again = await call('POST', '/api/request', { to: 'ben-laptop', op: 'ping' })
    ok('dialling again repairs it', dial.status === 200 && dial.body.channel === 'open' && again.body.ok === true, { dial, again })
    ok('and leaves one session', A.sessions.size === 1 && A.byPeer.size === 1)

    // ben roams: the roster's address is stale, but the live channel works
    await sleep(1600)
    const moved = JSON.parse(JSON.stringify(roster.raw)); moved.people[1].devices[0].addr = '127.0.0.1:9'
    A.roster = new Roster().load(moved)
    const lost = await call('POST', '/api/dial', { to: 'ben-laptop' })
    const still = await call('POST', '/api/request', { to: 'ben-laptop', op: 'ping' })
    ok('a dial that fails does not cost a working channel', lost.status === 504 && still.body.ok === true, { lost, still })
    await web.close(); A.stop(); B2.stop()
  }

  // ---------------------------------------------------- 7. calls made of us
  {
    const { nodes, pubs } = await buildTeam(['ana', 'ben'], n => n === 'ben' ? ['echo'] : ['ping'])
    const [A, B] = nodes
    let chained = 0
    A.onMessage = () => { chained++ }
    const web = await startHttp(A, { port: 0 })
    const res = await fetch(web.origin + '/api/inbound', { headers: { 'X-Postern': web.key } })
    const reader = res.body.getReader()
    let text = ''
    const reading = (async () => { for (;;) { const { done, value } = await reader.read(); if (done) return; text += Buffer.from(value).toString() } })().catch(() => {})
    await B.request(pubs[0], 'echo', { text: 'hi' })
    await B.request(pubs[0], 'status', { secret: 'x' })
    await sleep(200)
    const lines = text.split('\n').filter(Boolean).map(l => JSON.parse(l))
    ok('a granted call is shown with its args', lines[0] && lines[0].from === 'ben/ben-laptop' && lines[0].op === 'echo' && lines[0].granted === true && lines[0].args.text === 'hi', lines)
    ok('a refused call is named without its args', lines[1] && lines[1].op === 'status' && lines[1].granted === false && !('args' in lines[1]), lines)
    ok('the node\'s own onMessage still runs', chained === 2)
    await web.close(); await reading
    await B.request(pubs[0], 'echo', { text: 'after' })
    ok('closing the port ends the stream and leaves the node running', chained === 3 && lines.length === 2)
    nodes.forEach(x => x.stop())
  }

  // --------------------------------- 8. run as a program, with files and signals
  {
    const ids = [generateIdentity(), generateIdentity()]
    saveIdentity(path.join(tmp, 'node.key.json'), ids[0])
    fs.writeFileSync(path.join(tmp, 'roster.json'), JSON.stringify({
      version: 1, people: [{ name: 'ana', devices: [{ id: 'ana-laptop', pub: ids[0].publicKey, ops: [], ips: [], revoked: false }] }]
    }))
    const free = await new Promise(resolve => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) }) })
    const env = { ...process.env, POSTERN_PORT: '0', POSTERN_HTTP_PORT: String(free) }
    const run = () => {
      const p = spawn(process.execPath, [path.join(__dirname, 'src/http.js')], { cwd: tmp, env })
      p.out = ''; p.stdout.on('data', d => { p.out += d }); p.stderr.on('data', d => { p.out += d })
      p.done = new Promise(resolve => p.on('exit', resolve))
      return p
    }
    const p = run()
    const keyFile = path.join(tmp, `postern-${free}.http-key`)
    for (let i = 0; i < 100 && !p.out.includes('http key in'); i++) await sleep(50)
    const line = fs.readFileSync(keyFile, 'utf8').trim()
    ok('the key file is readable by its owner only', (fs.statSync(keyFile).mode & 0o777) === 0o600)
    const [h, v] = line.split(': ')
    const r = await fetch(`http://127.0.0.1:${free}/api/node`, { headers: { [h]: v } }).then(x => x.json())
    ok('and holds a header that works as it is', r.node === 'ana/ana-laptop', r)
    ok('a log gets the file\'s name, never the key', p.out.includes(keyFile) && !p.out.includes(v) && !p.out.includes(ids[0].secretKey), p.out)
    const second = run()
    ok('a second node on the same port stops and says why', await second.done === 1 && /in use; set POSTERN_HTTP_PORT/.test(second.out), second.out)
    ok('without touching the first one\'s key', fs.readFileSync(keyFile, 'utf8').trim() === line)
    p.kill('SIGTERM')
    ok('SIGTERM stops it and removes the key', await p.done === 0 && !fs.existsSync(keyFile))
  }

  // ------------- 9. with an ordinary 0.0.2-p2p peer, in a process of its own
  {
    const ids = [generateIdentity(), generateIdentity()]
    const A = new Node({ identity: idBuf(ids[0]), roster: new Roster().load({ people: [] }), host: '127.0.0.1', guard: looseGuard() })
    await A.start()
    const doc = {
      version: 1,
      people: ['ana', 'ben'].map((name, k) => ({
        name, devices: [{ id: name, pub: ids[k].publicKey, addr: k ? null : '127.0.0.1:' + A.port, ops: ['ping'], ips: [], revoked: false }]
      }))
    }
    A.roster = new Roster().load(doc)
    saveIdentity(path.join(tmp, 'ben.key.json'), ids[1])
    fs.writeFileSync(path.join(tmp, 'ben-roster.json'), JSON.stringify(doc))
    const web = await startHttp(A, { port: 0 })
    let packets = 0
    const onData = A._onData.bind(A); A._onData = (b, i) => { packets++; onData(b, i) }
    // The peer never loads this package. It sends one call it does not wait on,
    // as chat.js in the team messaging guide does.
    const ben = spawn(process.execPath, ['-e', `
      const src = process.argv[1]
      const { startPeer } = require(src + '/peer')
      startPeer({ identityPath: 'ben.key.json', rosterPath: 'ben-roster.json', port: 0, host: '127.0.0.1' }).then((n) => {
        n.send(process.argv[2], Buffer.from(JSON.stringify({ op: 'ping', id: 'x', args: {} })))
      })`, path.join(dir, 'src'), ids[0].publicKey], { cwd: tmp, stdio: 'ignore' })
    for (let i = 0; i < 100 && !packets; i++) await sleep(50)
    await sleep(500)
    ok('a call the peer does not wait on ends, instead of looping', packets >= 1 && packets <= 2, packets)
    packets = 0
    A.send(ids[1].publicKey, Buffer.from(JSON.stringify({ op: 'ping', id: 'y', args: {} })))
    await sleep(500)
    ok('so does an answer that comes too late for us', packets === 1, packets)
    const r = await caller(web)('POST', '/api/request', { to: 'ben', op: 'ping' })
    ok('and the peer still answers calls', r.body.ok === true, r)
    ben.kill(); await web.close(); A.stop()

    let refused = false
    try { startHttp({ byPeer: new Map() }) } catch (e) { refused = /POSTERN_DIR/.test(e.message) }
    ok('a node from another copy of Postern is refused', refused)
  }

  fs.rmSync(tmp, { recursive: true, force: true })
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
}

main().catch(e => { console.error(e); process.exit(1) })
