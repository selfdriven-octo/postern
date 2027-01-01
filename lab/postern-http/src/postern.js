'use strict'
// Finds the Postern peer-to-peer code this package runs on, and uses it as it is.
// POSTERN_DIR names another copy; the default is the one beside this folder.

const fs = require('fs')
const path = require('path')

const dir = path.resolve(process.env.POSTERN_DIR || path.join(__dirname, '../../postern-0.0.2-p2p'))
if (!fs.existsSync(path.join(dir, 'src/node.js'))) {
  throw new Error(`no Postern peer-to-peer code in ${dir}; set POSTERN_DIR`)
}
const load = (name) => require(path.join(dir, 'src', name))
const app = load('app')

// Postern 0.0.2-p2p treats a reply nobody is waiting for as a request, and answers
// it with an error. The peer then answers that error, and the pair never stops. A
// call that times out here would be enough to start it. A reply is never answered:
// handle() may return null for "say nothing", and one side doing so ends the loop.
// This does nothing on a copy where node.js already drops such replies.
const handle = app.handle
app.handle = (plaintext, ...rest) => (isReply(plaintext) ? null : handle(plaintext, ...rest))

function isReply (plaintext) {
  try { return typeof JSON.parse(plaintext.toString('utf8')).ok === 'boolean' } catch { return false }
}

module.exports = {
  dir,
  app,
  Node: load('node').Node,
  Roster: load('roster').Roster,
  Guard: load('guard').Guard,
  keys: load('keys'),
  startPeer: load('peer').startPeer
}
