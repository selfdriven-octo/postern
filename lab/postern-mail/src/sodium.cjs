// noise-handshake asks sodium-universal for these primitives. That package ships a native addon, which cannot live
// inside one file, so the build points it here: ChaCha20-Poly1305 from Node's OpenSSL, X25519 and BLAKE2b from @noble.
// test/post.mjs checks this against the real libsodium build by talking to it.
const crypto = require('node:crypto')
const { x25519 } = require('@noble/curves/ed25519.js')
const { blake2b } = require('@noble/hashes/blake2.js')
const TAG = 16, hash = (out, parts) => { const h = blake2b.create({ dkLen: out.length }); for (const p of parts) h.update(p); out.set(h.digest()) }
module.exports = {
  crypto_aead_chacha20poly1305_ietf_ABYTES: TAG, crypto_aead_chacha20poly1305_ietf_NPUBBYTES: 12,
  crypto_aead_chacha20poly1305_ietf_encrypt (c, m, ad, nsec, nonce, key) { const e = crypto.createCipheriv('chacha20-poly1305', key, nonce, { authTagLength: TAG }); e.setAAD(ad, { plaintextLength: m.length }); c.set(e.update(m)); e.final(); c.set(e.getAuthTag(), m.length) },
  crypto_aead_chacha20poly1305_ietf_decrypt (m, nsec, c, ad, nonce, key) { const n = c.length - TAG, d = crypto.createDecipheriv('chacha20-poly1305', key, nonce, { authTagLength: TAG }); d.setAAD(ad, { plaintextLength: n }); d.setAuthTag(c.subarray(n)); const p = d.update(c.subarray(0, n)); d.final(); m.set(p) },
  crypto_generichash (out, input) { hash(out, [input]) }, crypto_generichash_batch (out, parts) { hash(out, parts) }, sodium_memzero (b) { b.fill(0) },
  crypto_kx_SEEDBYTES: 32, crypto_scalarmult_BYTES: 32, crypto_scalarmult_SCALARBYTES: 32,
  crypto_kx_keypair (pk, sk) { crypto.randomFillSync(sk); pk.set(x25519.getPublicKey(sk)) }, crypto_kx_seed_keypair () { throw new Error('not used') },
  crypto_scalarmult_base (pk, sk) { pk.set(x25519.getPublicKey(sk)) }, crypto_scalarmult (out, sk, pk) { out.set(x25519.getSharedSecret(sk, pk)) }
}
