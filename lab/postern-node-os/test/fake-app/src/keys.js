'use strict'
// Test double for the reference src/keys.js: same API and file format, no cryptography.
const fs = require('fs')
const crypto = require('crypto')

function generateIdentity () {
  const secret = crypto.randomBytes(32)
  return {
    publicKey: crypto.createHash('sha256').update(secret).digest('hex'),
    secretKey: secret.toString('hex')
  }
}

function loadIdentity (path) {
  const j = JSON.parse(fs.readFileSync(path, 'utf8'))
  return { publicKey: Buffer.from(j.publicKey, 'hex'), secretKey: Buffer.from(j.secretKey, 'hex') }
}

function saveIdentity (path, id) {
  fs.writeFileSync(path, JSON.stringify(id, null, 2), { mode: 0o600 })
  fs.chmodSync(path, 0o600)
}

module.exports = { generateIdentity, loadIdentity, saveIdentity }
