'use strict'
// An HTTP port on a mesh node, for a browser and programs on the same computer.
//
//   POSTERN_KEY=ana.key.json POSTERN_ROSTER=roster.json node src/http.js
//
// It runs the node from postern-0.0.2-p2p, unchanged, exactly as its peer.js does,
// and also listens on http://127.0.0.1:51880/.
// The network still sees one UDP port that answers only enrolled keys. This port
// cannot be reached from it, and there is no setting that changes that.
//
// The door on this side follows the same rules as the other one:
//   - loopback only
//   - every call needs the key made at this start; the page is the one exception,
//     and it says nothing about the node
//   - the Host must be ours (DNS rebinding) and any Origin must be ours (other sites)
//   - anything else gets a closed connection: no status line, no error, no banner
//
// A caller here can use this node's channels. It cannot change who the node
// trusts: enrolling, granting and revoking stay with roster-cli.js, and the
// identity key is never read here.

const http = require('http')
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { app, Node, dir, startPeer } = require('./postern')

const LOOPBACK = '127.0.0.1'
const DEFAULT_PORT = 51880
const MAX_BODY = 4096            // args are at most 512 bytes once parsed
const MAX_ARG_BYTES = 512        // the same bound the peer applies
const MAX_INFLIGHT = 32
const MAX_STREAMS = 8
const MAX_STREAM_LAG = 256 * 1024 // a reader this far behind is cut off
const OPEN_TIMEOUT = 5500        // longer than the node's own 5 s handshake timeout
const RACE_WINDOW_MS = 1500      // as in node.js: do not redial a channel this young
const HEARTBEAT_MS = 20000

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// A refusal the caller is told about. Only callers holding the key ever see one.
class Refused extends Error {
  constructor (status, code, message) { super(message); this.status = status; this.code = code }
}

function sameKey (given, key) {
  if (typeof given !== 'string' || given.length !== key.length) return false
  const a = Buffer.from(given); const b = Buffer.from(key)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

// The page is one file. Its script and style are pinned by hash, so nothing a
// peer sends can run even if it were ever placed in the page as markup.
function loadPage () {
  const html = fs.readFileSync(path.join(__dirname, 'http.html'), 'utf8')
  const pin = (tag) => {
    const body = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(html)[1]
    return `'sha256-${crypto.createHash('sha256').update(body).digest('base64')}'`
  }
  const csp = [
    "default-src 'none'", `script-src ${pin('script')}`, `style-src ${pin('style')}`,
    "connect-src 'self'", 'img-src data:', "base-uri 'none'", "form-action 'none'",
    "frame-ancestors 'none'", "require-trusted-types-for 'script'", "trusted-types 'none'"
  ].join('; ')
  return { html, csp }
}

// One line, ready for `curl -H @file`. Created fresh at 0600, then renamed into
// place, so it is never readable by others and never follows a planted link.
function writeKeyFile (file, key) {
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, `X-Postern: ${key}\n`, { mode: 0o600, flag: 'wx' })
  fs.renameSync(tmp, file)
}

function removeKeyFile (file, key) {
  try { if (fs.readFileSync(file, 'utf8').includes(key)) fs.unlinkSync(file) } catch {}
}

function startHttp (node, { port = DEFAULT_PORT, ops, keyFile = null } = {}) {
  // The operations and the reply guard belong to one loaded copy of Postern.
  if (!(node instanceof Node)) throw new Error(`this node is not from the Postern in ${dir}; set POSTERN_DIR to the copy it uses`)
  const callable = new Set(ops === undefined ? app.OPS : ops)
  for (const op of callable) if (!app.OPS.has(op)) throw new Error(`no such operation in this build: ${op}`)

  const key = crypto.randomBytes(24).toString('base64url')
  const page = loadPage()
  const heard = new Map()     // peerPub -> when a request or reply last arrived
  const streams = new Set()   // responses following /api/inbound
  const startedAt = Date.now()
  let inflight = 0
  let host, origin

  // ------------------------------------------------------------ what peers are

  const iso = (ms) => new Date(ms).toISOString()

  function channelOf (pub) {
    const s = node.byPeer.get(pub)
    if (s) return { channel: 'open', since: iso(s.createdAt), openedBy: s.initiatedByUs ? 'us' : 'them' }
    for (const p of node.pending.values()) {
      if (p.peerPub === pub && Date.now() - p.at < 5000) return { channel: 'dialling' }
    }
    return { channel: 'closed' }
  }

  // Live devices only. A revoked device is not listed and cannot be named.
  function listPeers () {
    return node.roster.peersOf(node.selfPub).map((d) => ({
      device: d.id,
      person: d.person,
      pub: d.pub,
      address: d.addr || null,
      mayCall: [...(d.ops || [])],
      ...channelOf(d.pub),
      heard: heard.has(d.pub) ? iso(heard.get(d.pub)) : null
    }))
  }

  // `to` is a device id, person/device, or a public key.
  function findPeer (to) {
    if (typeof to !== 'string' || to.length < 1 || to.length > 200) throw new Refused(400, 'bad_to', 'to must name a device')
    const hits = node.roster.peersOf(node.selfPub)
      .filter((d) => d.pub === to.toLowerCase() || d.id === to || `${d.person}/${d.id}` === to)
    if (hits.length === 0) throw new Refused(404, 'unknown_peer', 'no live device of that name in the roster')
    if (hits.length > 1) throw new Refused(409, 'ambiguous_peer', 'more than one device has that name; use person/device or the public key')
    return hits[0].pub
  }

  // ----------------------------------------------------------------- channels

  // Resolves once a channel is open. Nothing is ever queued for a peer that is
  // away: the node's own send() would hold the request and deliver it whenever
  // the peer came back, long after the caller had been told it failed.
  async function open (pub, { fresh = false } = {}) {
    const s = node.byPeer.get(pub)
    if (s && !fresh) return
    if (!node.roster.addressOf(pub)) {
      throw new Refused(409, 'no_address', 'this device has no address in the roster; it has to call us')
    }
    if (s) {
      if (Date.now() - s.createdAt < RACE_WINDOW_MS) return
      node.byPeer.delete(pub)   // set the old channel aside until the new one is open
    }
    node._sweep()   // forget a dial that has timed out, so this one is really sent
    if (node.connect(pub)) {
      for (const end = Date.now() + OPEN_TIMEOUT; Date.now() < end; await sleep(20)) {
        if (!node.byPeer.has(pub)) continue
        if (s) node.sessions.delete(s.localIdx)
        return
      }
    }
    // No answer there. The old channel may still work: a roaming peer is often
    // reachable where it last spoke from and not at the address in the roster.
    if (s && !node.byPeer.has(pub) && node.sessions.get(s.localIdx) === s) node.byPeer.set(pub, s)
    throw new Refused(504, 'not_open', 'that device did not answer; nothing was sent')
  }

  // ------------------------------------------------------------------- routes

  const ROUTES = {
    'GET /api/node': () => ({
      node: node.roster.labelOf(node.selfPub),
      pub: node.selfPub,
      udpPort: node.port,
      upSeconds: Math.round((Date.now() - startedAt) / 1000),
      roster: { version: node.roster.version, fingerprint: node.roster.fingerprint },
      callable: [...callable]
    }),

    'GET /api/peers': () => ({ peers: listPeers() }),

    'POST /api/dial': async (body) => {
      only(body, ['to'])
      const pub = findPeer(body.to)
      await open(pub, { fresh: true })
      return { ok: true, ...channelOf(pub) }
    },

    // 200 means the peer answered, and the body is its answer, yes or no.
    // Any other status means this port stopped the call or no answer came.
    'POST /api/request': async (body) => {
      only(body, ['to', 'op', 'args'])
      const { op, args = {} } = body
      if (typeof op !== 'string' || !app.OPS.has(op)) throw new Refused(400, 'bad_op', 'no such operation in this build')
      if (!callable.has(op)) throw new Refused(403, 'op_not_allowed', 'this port may not call that operation')
      if (args === null || typeof args !== 'object' || Array.isArray(args)) throw new Refused(400, 'bad_args', 'args must be an object')
      if (Buffer.byteLength(JSON.stringify(args), 'utf8') > MAX_ARG_BYTES) throw new Refused(413, 'args_too_large', `args are limited to ${MAX_ARG_BYTES} bytes`)
      const pub = findPeer(body.to)
      await open(pub)
      try {
        const reply = await node.request(pub, op, args)
        heard.set(pub, Date.now())
        return reply
      } catch (e) {
        if (e.message === 'timeout') throw new Refused(504, 'no_reply', 'sent, but no answer came; the peer may still have acted on it')
        throw new Refused(503, 'not_sent', 'the channel closed before this was sent')
      }
    }
  }

  function only (body, names) {
    if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new Refused(400, 'bad_shape', 'a JSON object is required')
    for (const k of Object.keys(body)) if (!names.includes(k)) throw new Refused(400, 'bad_shape', `unknown field: ${k.slice(0, 40)}`)
  }

  // ------------------------------------------------- requests peers make of us

  // The node answers these itself, under each peer's grants. This only shows
  // them, one JSON object per line, for as long as a caller stays connected.
  const previous = node.onMessage
  node.onMessage = (plaintext, peerPub, n) => {
    if (previous) previous(plaintext, peerPub, n)
    heard.set(peerPub, Date.now())
    if (!streams.size) return
    const { req } = app.parse(plaintext)
    if (!req) return
    const granted = node.roster.allowedOps(peerPub).has(req.op)
    const line = { at: iso(Date.now()), from: node.roster.labelOf(peerPub), op: req.op, granted }
    if (granted) line.args = req.args   // a refused request is named, not carried
    const text = JSON.stringify(line) + '\n'
    for (const res of streams) {
      if (res.writableLength > MAX_STREAM_LAG) res.destroy()
      else res.write(text)
    }
  }

  function follow (res) {
    if (streams.size >= MAX_STREAMS) throw new Refused(429, 'busy', 'too many readers')
    res.writeHead(200, { ...HEAD, 'Content-Type': 'application/x-ndjson' })
    res.write('\n')
    streams.add(res)
    res.on('close', () => streams.delete(res))
  }

  const heartbeat = setInterval(() => { for (const res of streams) res.write('\n') }, HEARTBEAT_MS)
  heartbeat.unref()

  // ----------------------------------------------------------------- the door

  const HEAD = {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin'
  }

  function json (res, status, obj) {
    if (res.destroyed) return
    res.writeHead(status, { ...HEAD, 'Content-Type': 'application/json' })
    res.end(JSON.stringify(obj) + '\n')
  }

  async function readJson (req) {
    if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] || '')) throw new Refused(415, 'bad_type', 'send application/json')
    const parts = []
    let n = 0
    for await (const d of req) {
      n += d.length
      if (n > MAX_BODY) throw new Refused(413, 'too_large', `the body is limited to ${MAX_BODY} bytes`)
      parts.push(d)
    }
    try { return JSON.parse(Buffer.concat(parts).toString('utf8')) } catch { throw new Refused(400, 'bad_json', 'not JSON') }
  }

  const silence = (req) => req.socket.destroy()

  async function onRequest (req, res) {
    const h = req.headers
    const isPage = req.method === 'GET' && req.url === '/'
    if (isPage && h.host === `localhost:${web.port}`) {
      res.writeHead(302, { ...HEAD, Location: origin + '/' })
      return res.end()
    }
    if (h.host !== host) return silence(req)
    if (h.origin !== undefined && h.origin !== origin) return silence(req)
    if (isPage) {
      res.writeHead(200, { ...HEAD, 'Content-Security-Policy': page.csp, 'Content-Type': 'text/html; charset=utf-8' })
      return res.end(page.html)
    }
    if (!sameKey(h['x-postern'], key)) return silence(req)

    let counted = false
    try {
      const name = `${req.method} ${req.url}`
      if (name === 'GET /api/inbound') return follow(res)
      if (!Object.hasOwn(ROUTES, name)) throw new Refused(404, 'no_route', 'nothing here')
      if (inflight >= MAX_INFLIGHT) throw new Refused(429, 'busy', 'too many requests at once')
      inflight++; counted = true
      json(res, 200, await ROUTES[name](req.method === 'POST' ? await readJson(req) : undefined))
    } catch (e) {
      const r = e instanceof Refused ? e : new Refused(500, 'failed', 'the node could not do that')
      if (!req.complete) res.setHeader('Connection', 'close')
      json(res, r.status, { ok: false, error: { code: r.code, message: r.message } })
    } finally {
      if (counted) inflight--
    }
  }

  // Node answers some bad requests itself, before any handler runs. Each of
  // those is turned into a closed connection too.
  const server = http.createServer({
    maxHeaderSize: 8192, headersTimeout: 10000, requestTimeout: 20000, requireHostHeader: false
  }, onRequest)
  server.maxConnections = 64
  server.on('clientError', (e, socket) => socket.destroy())
  server.on('checkContinue', silence)
  server.on('checkExpectation', silence)

  const web = {
    port: null,
    key,
    keyFile,
    get link () { return `${origin}/#${key}` },
    get origin () { return origin },
    address: () => server.address(),
    close () {
      clearInterval(heartbeat)
      node.onMessage = previous
      if (keyFile) removeKeyFile(keyFile, key)
      for (const res of streams) res.destroy()
      return new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections() })
    }
  }

  return new Promise((resolve, reject) => {
    server.once('error', (e) => {
      clearInterval(heartbeat)
      node.onMessage = previous
      reject(e.code === 'EADDRINUSE' ? new Error(`tcp/${port} on this computer is in use; set POSTERN_HTTP_PORT`) : e)
    })
    server.listen(port, LOOPBACK, () => {
      web.port = server.address().port
      host = `${LOOPBACK}:${web.port}`
      origin = `http://${host}`
      try {
        if (keyFile) writeKeyFile(keyFile, key)
      } catch (e) { web.close(); return reject(e) }
      resolve(web)
    })
  })
}

// Settings come from the environment, like peer.js. Set but empty means "none",
// so a slip in a script narrows what this port can do and never widens it.
function settings (env = process.env) {
  const port = Number(env.POSTERN_HTTP_PORT || DEFAULT_PORT)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('POSTERN_HTTP_PORT must be a number from 1024 to 65535')
  const ops = env.POSTERN_HTTP_OPS === undefined
    ? undefined
    : env.POSTERN_HTTP_OPS.split(',').map((s) => s.trim()).filter(Boolean)
  for (const op of ops || []) if (!app.OPS.has(op)) throw new Error(`POSTERN_HTTP_OPS: no such operation in this build: ${op}`)
  return { port, ops, keyFile: path.resolve(env.POSTERN_HTTP_KEY || `postern-${port}.http-key`) }
}

async function main () {
  const opts = settings()
  const node = await startPeer()
  const web = await startHttp(node, opts)
  console.log(`[postern] http on this computer only, tcp/${web.port}`)
  // A log is read by more people than a terminal, so the key goes to only one.
  if (process.stdout.isTTY) console.log(`\n  Open  ${web.link}\n\nThe link works until this node stops.`)
  else console.log(`[postern] http key in ${web.keyFile}`)

  const stop = async () => { await web.close(); node.stop(); process.exit(0) }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}

module.exports = { startHttp, settings, DEFAULT_PORT }

if (require.main === module) {
  main().catch((e) => { console.error(e.message); process.exit(1) })
}
