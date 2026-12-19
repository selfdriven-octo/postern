'use strict'
// Test double for the reference src/peer.js: binds a real UDP socket and answers nothing,
// keeps the session tables the status snapshot reads, and reloads the roster on SIGHUP as
// the reference does. It records what the daemon asks of it in /var/run/postern/fake.json.
const fs = require('fs')
const path = require('path')
const dgram = require('dgram')
const { loadIdentity } = require('./keys')
const { Roster } = require('./roster')

async function startPeer (opts) {
  const identity = loadIdentity(opts.identityPath)
  const roster = new Roster(opts.rosterPath)
  const sock = dgram.createSocket('udp4')
  await new Promise(resolve => sock.bind(opts.port, opts.host, resolve))
  const record = { connectAll: 0, received: 0, uid: process.getuid() }
  const recFile = path.join(process.env.POSTERN_OS_ROOT, 'var', 'run', 'postern', 'fake.json')
  const save = () => { try { fs.writeFileSync(recFile, JSON.stringify(record)) } catch {} }
  sock.on('message', () => { record.received++; save() }) // silence: never a reply

  const node = {
    selfPub: identity.publicKey.toString('hex'),
    roster,
    port: sock.address().port,
    byPeer: new Map(),
    pending: new Map(),
    connectAll () { record.connectAll++; save(); return 0 },
    stop () { sock.close() }
  }
  console.log(`[postern] ${node.selfPub.slice(0, 8)} listening udp/${node.port}`)
  node.connectAll()
  process.on('SIGHUP', () => {
    try { roster.reload(); console.log(`[postern] roster reloaded: v${roster.version}`) } catch (e) { console.error('[postern] roster reload failed') }
    node.connectAll()
  })
  return node
}

module.exports = { startPeer }
