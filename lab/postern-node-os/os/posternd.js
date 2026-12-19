'use strict'
// posternd: the one service of a Postern node.
//
// launchd starts it as root (network.postern.node). It provisions the node, drops to the
// _postern account for good, and then runs the reference mesh node, src/peer.js, unchanged:
// the same guard, rate limit, Noise_IK handshake, enrolment gate, AEAD, replay window and
// fixed handler table. This file adds only what an unattended box needs around it:
//
//   - a pid file and a status snapshot for the console (local files, no new network surface)
//   - roster reload when the operator installs a new roster: the reference node's own SIGHUP
//     path, triggered by the file changing, so the console needs no right to signal the daemon
//   - restart on request: a newer roster/restart file than the daemon's start makes it exit,
//     and launchd starts it again
//   - redial: every redialSeconds, dial enrolled peers that have an address and no channel,
//     through the reference node's own connect(). Without it a peer that was down when this
//     node booted is never dialled again.
//   - a clean stop on SIGTERM, which is what launchd sends

const fs = require('fs')
const path = require('path')
const P = require('./paths')
const { readConfig } = require('./config')
const { provision } = require('./provision')
const { snapshot } = require('./status')

const STATUS_EVERY_MS = 5000
const WATCH_MS = 2000

function log (msg) {
  console.log(`[posternd] ${msg}`)
}

// setgroups, then setgid, then setuid: once the uid is not 0 the others cannot be changed.
// Then prove it cannot be undone.
function dropPrivileges (uid, gid) {
  process.setgroups([gid])
  process.setgid(gid)
  process.setuid(uid)
  if (process.getuid() !== uid || process.geteuid() !== uid || process.getgid() !== gid || process.getegid() !== gid) {
    throw new Error('privilege drop did not take')
  }
  let regained = false
  try { process.setuid(0); regained = true } catch {}
  if (regained) throw new Error('privilege drop is not permanent')
}

function writeAtomic (file, data) {
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, data, { mode: 0o640 })
  fs.chmodSync(tmp, 0o640)
  fs.renameSync(tmp, file)
}

async function main () {
  const cfg = readConfig(P.CONF)

  if (process.getuid() === 0) {
    provision(P, cfg, null, log)
    dropPrivileges(P.UID, P.GID)
    log(`running as ${P.USER} (uid ${P.UID})`)
  } else if (process.getuid() !== P.UID) {
    throw new Error(`posternd runs as root (from launchd) or as ${P.USER}, not uid ${process.getuid()}`)
  }
  process.umask(0o027)
  process.chdir(P.DB)

  const { startPeer } = require(path.join(P.APP, 'src', 'peer.js'))
  const node = await startPeer({ identityPath: P.KEY, rosterPath: P.ROSTER, port: cfg.port, host: cfg.host })
  const roster = node.roster
  const startedAt = Date.now()

  writeAtomic(P.PID, process.pid + '\n')

  const publish = () => {
    try {
      writeAtomic(P.STATUS, JSON.stringify(snapshot({ node, roster, cfg, startedAt }), null, 2) + '\n')
    } catch (e) {
      log(`status not written: ${e.message}`)
    }
  }
  publish()
  const timers = [setInterval(publish, STATUS_EVERY_MS)]
  if (cfg.redialSeconds > 0) timers.push(setInterval(() => node.connectAll(), cfg.redialSeconds * 1000))

  // after the reference SIGHUP handler (registered first, inside startPeer) has reloaded the roster
  process.on('SIGHUP', () => setImmediate(publish))

  // The console installs a roster by renaming a new file into place, so the inode changes.
  // Hand that to the reference handler exactly as a SIGHUP would.
  fs.watchFile(P.ROSTER, { interval: WATCH_MS }, (cur, prev) => {
    if (cur.ino === prev.ino && cur.mtimeMs === prev.mtimeMs && cur.size === prev.size) return
    if (cur.nlink === 0) return // between unlink and rename; the next poll sees the new file
    process.emit('SIGHUP', 'SIGHUP')
  })

  const stop = (why) => {
    log(`${why}: stopping`)
    for (const t of timers) clearInterval(t)
    fs.unwatchFile(P.ROSTER)
    fs.unwatchFile(P.RESTART)
    try { node.stop() } catch {}
    for (const f of [P.PID, P.STATUS]) { try { fs.unlinkSync(f) } catch {} }
    process.exit(0)
  }

  fs.watchFile(P.RESTART, { interval: WATCH_MS }, (cur) => {
    if (cur.mtimeMs > startedAt) stop('restart requested')
  })
  process.on('SIGTERM', () => stop('SIGTERM'))
  process.on('SIGINT', () => stop('SIGINT'))

  const peers = roster.peersOf(node.selfPub).length
  if (roster.version === 0 && peers === 0) {
    log('no peers enrolled: every packet is dropped until a roster is installed (postern help)')
  }
}

// Never a stack, and never a JSON parse message: V8 quotes the text it failed on, and that
// text could be the identity file. launchd restarts the daemon after ThrottleInterval.
function fatal (e) {
  const msg = e instanceof SyntaxError ? 'a JSON file did not parse (run: postern check)' : (e && e.message) || String(e)
  console.error(`[posternd] fatal: ${msg}`)
  process.exit(1)
}

module.exports = { dropPrivileges }

if (require.main === module) {
  process.on('uncaughtException', fatal)
  main().catch(fatal)
}
