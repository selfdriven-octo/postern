/* ---------------------------------------------------------------------------
   Vault: everything this browser keeps, encrypted at rest.
   passphrase --Argon2id--> wrapping key --AES-256-GCM--> vault key --AES-256-GCM--> records
   Each record is bound to its own name, so records cannot be swapped around on disk.
--------------------------------------------------------------------------- */
const Vault = (() => {
  const { enc, dec, b64u, unb64u } = Keri
  const KDF = { m: 65536, t: 3, p: 4 }            // RFC 9106, second recommended option: 64 MiB
  const DB = 'postern-mail'
  const rand = n => crypto.getRandomValues(new Uint8Array(n))

  // --- AES-256-GCM through WebCrypto; random 96-bit nonce in front of the ciphertext ---
  const aesKey = (raw, extractable = false) => crypto.subtle.importKey('raw', raw, 'AES-GCM', extractable, ['encrypt', 'decrypt'])
  const aesSeal = async (key, name, bytes) => {
    const iv = rand(12)
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(name) }, key, bytes))
    const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12)
    return out
  }
  const aesOpen = async (key, name, box) => new Uint8Array(await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: box.subarray(0, 12), additionalData: enc.encode(name) }, key, box.subarray(12)))

  // --- storage: IndexedDB, or memory when the browser refuses it ---
  let idb = null
  const mem = new Map()
  let durable = false
  const openStore = () => new Promise(res => {
    try {
      const r = indexedDB.open(DB, 1)
      r.onupgradeneeded = () => r.result.createObjectStore('r')
      r.onsuccess = () => { idb = r.result; durable = true; res() }
      r.onerror = r.onblocked = () => res()
    } catch { res() }
  })
  const tx = (mode, fn) => new Promise((res, rej) => {
    const t = idb.transaction('r', mode, { durability: 'strict' }), s = t.objectStore('r'), r = fn(s)
    t.oncomplete = () => res(r && r.result); t.onabort = t.onerror = () => rej(t.error || new Error('Storage failed'))
  })
  const get = k => idb ? tx('readonly', s => s.get(k)) : Promise.resolve(mem.get(k))
  const keys = () => idb ? tx('readonly', s => s.getAllKeys()) : Promise.resolve([...mem.keys()])
  // All puts and deletes in one call land together or not at all.
  const write = (puts, dels = []) => {
    if (!idb) { puts.forEach(([k, v]) => mem.set(k, v)); dels.forEach(k => mem.delete(k)); return Promise.resolve() }
    return tx('readwrite', s => { puts.forEach(([k, v]) => s.put(v, k)); dels.forEach(k => s.delete(k)) })
  }

  // --- key hierarchy ---
  const checkKdf = k => {
    const ok = k && Number.isInteger(k.m) && Number.isInteger(k.t) && Number.isInteger(k.p) &&
      k.m >= 65536 && k.m <= 262144 && k.t >= 3 && k.t <= 8 && k.p >= 1 && k.p <= 4 && typeof k.salt === 'string'
    if (!ok) throw new Error('Vault header has unacceptable key-derivation settings')
  }
  const wrapKey = async (pass, kdf, tick) => {
    checkKdf(kdf)
    const raw = await V.argon2idAsync(enc.encode(pass.normalize('NFKC')), unb64u(kdf.salt), { m: kdf.m, t: kdf.t, p: kdf.p, dkLen: 32, onProgress: tick })
    const key = await aesKey(raw); raw.fill(0)
    return key
  }
  const makeHeader = async (pass, rawVaultKey, tick) => {
    const kdf = { ...KDF, salt: b64u(rand(16)) }
    const kek = await wrapKey(pass, kdf, tick)
    return { v: 'pmail-vault/1', kdf, wrapped: b64u(await aesSeal(kek, 'vault-key', rawVaultKey)) }
  }
  const openHeader = async (pass, header, tick) => {
    if (!header || header.v !== 'pmail-vault/1') throw new Error('Not a vault')
    const kek = await wrapKey(pass, header.kdf, tick)
    try { return await aesOpen(kek, 'vault-key', unb64u(header.wrapped)) } catch { throw new Error('That passphrase does not open this vault.') }
  }

  // --- session. The vault key is a non-extractable CryptoKey; secrets stay encrypted until the moment of use. ---
  let vk = null, state = null
  const api = {
    get state() { return state }, get open() { return !!vk }, get durable() { return durable },
    aesKey, aesSeal, aesOpen, rand,
    init: openStore,
    exists: async () => !!(await get('header')),

    async create (pass, label, tick) {
      const raw = rand(32), header = await makeHeader(pass, raw, tick)
      vk = await aesKey(raw); raw.fill(0)
      const sign = Keri.newSeed(), next = Keri.newSeed(), kem = Keri.newSeed()
      const kel = [Keri.sign(Keri.incept(sign, next, kem), sign)]
      const secrets = { sign: b64u(sign), next: b64u(next), kem: { [Keri.kemPublic(kem)]: b64u(kem) } }
      ;[sign, next, kem].forEach(k => k.fill(0))
      state = { v: 1, label, addr: '', kel: Keri.toStream(kel), contacts: [], msgs: [], seen: [], todo: [], sync: null, account: null, lockMinutes: 10 }
      await write([['header', header], await api.sealSecrets(secrets), await api.sealState()])
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {})
    },
    async unlock (pass, tick) {
      const raw = await openHeader(pass, await get('header'), tick)
      const key = await aesKey(raw); raw.fill(0)
      const box = await get('state')
      state = JSON.parse(dec.decode(await aesOpen(key, 'state', box)))
      vk = key
      Keri.verify(Keri.fromStream(state.kel))
    },
    lock () { vk = null; state = null },

    sealState: async () => ['state', await aesSeal(vk, 'state', enc.encode(JSON.stringify(state)))],
    sealSecrets: async s => ['secrets', await aesSeal(vk, 'secrets', enc.encode(JSON.stringify(s)))],
    save: async () => write([await api.sealState()]),
    // Runs fn with the private keys, then lets go of them. JavaScript cannot promise memory is wiped.
    async withSecrets (fn) { return fn(JSON.parse(dec.decode(await aesOpen(vk, 'secrets', await get('secrets'))))) },

    // Message records. commit() writes them in the same transaction as the state that points to them.
    async sealBlob (bytes) { const id = 'b:' + b64u(rand(16)); return [id, await aesSeal(vk, id, bytes)] },
    async readBlob (id) {
      const box = await get(id); if (!box) throw new Error('That record is missing from this browser.')
      return aesOpen(vk, id, box)
    },
    commit: async (puts, dels = []) => write([...puts, await api.sealState()], dels),

    async changePassphrase (oldPass, newPass, tick) {
      const raw = await openHeader(oldPass, await get('header'), f => tick(f / 2))
      const header = await makeHeader(newPass, raw, f => tick(.5 + f / 2)); raw.fill(0)
      await write([['header', header]])
    },
    // A backup is the encrypted records as they are; it opens only with the passphrase.
    async backup () {
      const records = {}
      for (const k of await keys()) if (k !== 'header') records[k] = b64u(await get(k))
      return enc.encode(JSON.stringify({ v: 'pmail-backup/1', header: await get('header'), records }))
    },
    async restore (bytes, pass, tick) {
      let f; try { f = JSON.parse(dec.decode(bytes)) } catch { f = null }
      if (!f || f.v !== 'pmail-backup/1' || !f.records || typeof f.records !== 'object') throw new Error('That is not a Postern Mail backup.')
      const raw = await openHeader(pass, f.header, tick), key = await aesKey(raw); raw.fill(0)
      const puts = [['header', f.header]]
      for (const k of Object.keys(f.records)) {
        if (k !== 'state' && k !== 'secrets' && !/^b:[\w-]{22}$/.test(k)) throw new Error('The backup holds a record this app did not write.')
        const box = unb64u(f.records[k]); await aesOpen(key, k, box)       // proves each record is intact before anything is written
        puts.push([k, box])
      }
      if (!f.records.state || !f.records.secrets) throw new Error('The backup is incomplete.')
      await write(puts, (await keys()).filter(k => !(k in f.records) && k !== 'header'))
      await api.unlock(pass, () => {})
    },
    async wipe () { api.lock(); await write([], await keys()) }
  }
  return api
})()
