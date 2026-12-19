'use strict'
// Test double for the reference src/roster.js: the interface the OS layer uses, and a
// fingerprint over the same trust fields (not the reference algorithm).
const fs = require('fs')
const crypto = require('crypto')

function canonical (raw) {
  const people = (raw.people || []).map(p => ({
    name: String(p.name),
    devices: (p.devices || []).map(d => ({
      id: String(d.id), pub: String(d.pub).toLowerCase(), ops: [...(d.ops || [])].sort(),
      ips: [...(d.ips || [])].sort(), revoked: !!d.revoked
    })).sort((a, b) => a.pub.localeCompare(b.pub))
  })).sort((a, b) => a.name.localeCompare(b.name))
  return JSON.stringify({ version: Number(raw.version) || 0, people })
}

function fingerprint (raw) {
  const h = crypto.createHash('sha256').update(canonical(raw)).digest('hex').toUpperCase().slice(0, 12)
  return h.slice(0, 4) + '-' + h.slice(4, 8) + '-' + h.slice(8, 12)
}

class Roster {
  constructor (path) { this.path = path; if (path) this.reload() }
  reload () { return this.load(JSON.parse(fs.readFileSync(this.path, 'utf8'))) }
  load (raw) {
    this.raw = raw
    this.version = Number(raw.version) || 0
    this.byPub = new Map()
    for (const p of raw.people || []) for (const d of p.devices || []) this.byPub.set(String(d.pub).toLowerCase(), { ...d, person: p.name })
    this.fingerprint = fingerprint(raw)
    return this
  }

  authorisedPeer (pub) { const d = this.byPub.get(String(pub).toLowerCase()); return d && !d.revoked ? d : null }
  peersOf (self) {
    const out = []
    for (const [pub, d] of this.byPub) if (pub !== String(self).toLowerCase() && !d.revoked) out.push({ pub, ...d })
    return out
  }
}

module.exports = { Roster, fingerprint, canonical }
