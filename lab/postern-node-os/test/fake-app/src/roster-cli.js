'use strict'
// Test double for the reference src/roster-cli.js: the subcommands the console passes
// through, with the same arguments and the same version bump.
const fs = require('fs')
const { fingerprint } = require('./roster')

const [cmd, file, ...rest] = process.argv.slice(2)
const read = () => JSON.parse(fs.readFileSync(file, 'utf8'))
const write = (doc, bump = true) => {
  if (bump) doc.version = (Number(doc.version) || 0) + 1
  fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n')
  console.log(`roster v${doc.version}   fingerprint ${fingerprint(doc)}`)
}
const flag = (n) => { const i = rest.indexOf('--' + n); return i === -1 ? null : rest[i + 1] }
const find = (doc, id) => { for (const p of doc.people) for (const d of p.devices) if (d.id === id) return d; return null }
const die = (m) => { console.error(m); process.exit(1) }

switch (cmd) {
  case 'add-device': {
    const [person, id, pub] = rest
    if (!/^[0-9a-f]{64}$/i.test(pub || '')) die('public key must be 64 hex characters')
    const doc = read()
    if (find(doc, id)) die('device id already in roster: ' + id)
    let p = doc.people.find(x => x.name === person)
    if (!p) { p = { name: person, devices: [] }; doc.people.push(p) }
    p.devices.push({ id, pub: pub.toLowerCase(), addr: flag('addr'), ops: (flag('ops') || '').split(',').filter(Boolean), ips: [], revoked: false })
    write(doc)
    break
  }
  case 'revoke': {
    const doc = read()
    const d = find(doc, flag('device'))
    if (!d) die('nothing matched')
    d.revoked = true
    write(doc)
    break
  }
  case 'grant': {
    const doc = read()
    const d = find(doc, rest[0])
    if (!d) die('no such device')
    d.ops = (rest[1] || '').split(',').filter(Boolean)
    write(doc)
    break
  }
  case 'addr': {
    const doc = read()
    const d = find(doc, rest[0])
    if (!d) die('no such device')
    d.addr = rest[1]
    write(doc, false)
    break
  }
  case 'list': console.log(`roster v${read().version}   fingerprint ${fingerprint(read())}`); break
  case 'fingerprint': console.log(fingerprint(read())); break
  default: die('commands: add-device | revoke | grant | addr | list | fingerprint')
}
