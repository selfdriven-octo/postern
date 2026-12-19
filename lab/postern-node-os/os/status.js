'use strict'
// The status the daemon publishes for the console: a snapshot of the running node, written
// to /var/run/postern/status.json (readable by root and _postern only). Public keys, labels,
// grants and addresses; never key material.

function snapshot ({ node, roster, cfg, startedAt, now = Date.now() }) {
  const pendingFor = new Set([...node.pending.values()].map(p => p.peerPub))
  const peers = roster.peersOf(node.selfPub).map(d => {
    const s = node.byPeer.get(d.pub)
    let state
    if (s) state = 'open'
    else if (pendingFor.has(d.pub)) state = 'opening'
    else if (d.addr) state = 'down'
    else state = 'waiting' // no address: only they can open the channel
    return {
      label: `${d.person}/${d.id}`,
      pub: d.pub,
      ops: [...(d.ops || [])],
      addr: d.addr || null,
      state,
      via: s ? `${s.addr.address}:${s.addr.port}` : null,
      // Session.touched moves on send as well as receive, so this is the channel's last
      // activity in either direction, not proof the peer is still there
      lastActivity: s ? new Date(s.touched).toISOString() : null,
      initiatedByUs: s ? !!s.initiatedByUs : null
    }
  })
  const self = roster.authorisedPeer(node.selfPub)
  const selfRecord = roster.byPub.get(node.selfPub)
  return {
    schema: 'postern-node-os/status/1',
    writtenAt: new Date(now).toISOString(),
    startedAt: new Date(startedAt).toISOString(),
    pid: process.pid,
    runtime: { node: process.version, platform: process.platform, arch: process.arch },
    self: {
      pub: node.selfPub,
      label: selfRecord ? `${selfRecord.person}/${selfRecord.id}` : null,
      enrolled: !!self,
      revoked: !!(selfRecord && selfRecord.revoked)
    },
    listen: { host: cfg.host, port: node.port },
    redialSeconds: cfg.redialSeconds,
    roster: { version: roster.version, fingerprint: roster.fingerprint, devices: roster.byPub.size },
    peers
  }
}

module.exports = { snapshot }
