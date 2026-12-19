'use strict'
// Where everything lives on a Postern node. One table, so the daemon, the console and the
// tests agree.
//
//   /usr/local/postern/node/bin/node        Node.js (the Node.js Foundation's darwin-x64 build, unchanged)
//   /usr/local/postern/app/                 Postern 0.0.2-p2p reference implementation, unchanged
//   /usr/local/postern/os/                  this OS layer
//   /etc/postern/node.json                  port, bind address, redial interval, operator account
//   /var/db/postern/                        root:_postern 0751
//     node.key.json                         this node's identity: secret, _postern 0600, never leaves the box
//     node.pub                              its public key: the only part that is sent to anyone
//     roster/                               operator:_postern 2750, the one place the operator writes
//       roster.json                         who this node will speak to, operator:_postern 0640
//       restart                             a restart request (its time is what counts)
//   /var/run/postern/                       _postern:staff 2750
//     status.json                           what the daemon is doing, for the console (0640)
//     posternd.pid
//   /var/log/postern.log                    the daemon's output (launchd writes it)
//
// No one needs root to run the console: the operator owns the roster, the daemon owns the
// identity, and each reads what it needs through a group.
//
// POSTERN_OS_ROOT and POSTERN_APP exist for the test suite only. launchd starts the daemon
// with neither set.

const path = require('path')

const ROOT = process.env.POSTERN_OS_ROOT || '/'
const at = (...p) => path.join(ROOT, ...p)

module.exports = {
  ROOT,
  APP: process.env.POSTERN_APP || path.join(__dirname, '..', 'app'),
  ETC: at('etc'),
  DSLOCAL_USERS: at('var', 'db', 'dslocal', 'nodes', 'Default', 'users.passwd'),
  CONF: at('etc', 'postern', 'node.json'),
  DB: at('var', 'db', 'postern'),
  KEY: at('var', 'db', 'postern', 'node.key.json'),
  PUB: at('var', 'db', 'postern', 'node.pub'),
  ROSTER_DIR: at('var', 'db', 'postern', 'roster'),
  ROSTER: at('var', 'db', 'postern', 'roster', 'roster.json'),
  RESTART: at('var', 'db', 'postern', 'roster', 'restart'),
  RUN: at('var', 'run', 'postern'),
  STATUS: at('var', 'run', 'postern', 'status.json'),
  PID: at('var', 'run', 'postern', 'posternd.pid'),
  LOG: at('var', 'log', 'postern.log'),
  SYSTEM_VERSION: at('System', 'Library', 'CoreServices', 'SystemVersion.plist'),
  AUTOLOGIN: at('usr', 'libexec', 'pd-autologin'),

  // The service account. 290 sits among the other system accounts PureDarwin's image writes
  // (_trustd 282, _pdirisdec 284) and is free in every PureDarwin image.
  USER: '_postern',
  UID: 290,
  GID: 290,
  // staff: the primary group of the person accounts PureDarwin makes (the operator's)
  STAFF_GID: 20
}
