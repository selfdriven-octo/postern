'use strict'
// /etc/postern/node.json: the few settings an operator may change. Anything else is a
// security parameter of the protocol and lives in the reference implementation, not here.
//
//   { "port": 51820, "host": "0.0.0.0", "redialSeconds": 60, "operator": "user" }
//
// port           the one UDP port. 51820 is also WireGuard's default; this OS runs no WireGuard.
// host           IPv4 address to bind (the reference node opens a udp4 socket)
// redialSeconds  how often to dial enrolled peers that have an address and no open channel;
//                0 turns it off (the reference node then dials only at start and on reload)
// operator       the account that owns the roster: the person PureDarwin's image logs in on the
//                console ("user" in the release images)

const fs = require('fs')
const net = require('net')

const DEFAULTS = { port: 51820, host: '0.0.0.0', redialSeconds: 60, operator: 'user' }

function readConfig (file) {
  let raw = {}
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (e) {
    if (e.code !== 'ENOENT') throw new Error(`${file}: ${e instanceof SyntaxError ? 'not valid JSON' : e.message}`)
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${file}: must be a JSON object`)
  for (const k of Object.keys(raw)) if (!(k in DEFAULTS)) throw new Error(`${file}: unknown setting "${k}"`)
  const c = { ...DEFAULTS, ...raw }
  if (!Number.isInteger(c.port) || c.port < 1 || c.port > 65535) throw new Error(`${file}: port must be 1-65535`)
  if (typeof c.host !== 'string' || !net.isIPv4(c.host)) throw new Error(`${file}: host must be an IPv4 address`)
  if (!Number.isInteger(c.redialSeconds) || (c.redialSeconds !== 0 && c.redialSeconds < 10)) {
    throw new Error(`${file}: redialSeconds must be 0 or at least 10`)
  }
  if (typeof c.operator !== 'string' || !/^[a-z_][a-z0-9_-]{0,31}$/.test(c.operator) || c.operator === 'root') {
    throw new Error(`${file}: operator must be an account name other than root`)
  }
  return c
}

module.exports = { readConfig, DEFAULTS }
