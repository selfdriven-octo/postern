# Postern Mail

An email client that seals every message it sends. You enrol people by fingerprint, write to them, and read mail sorted
by whether its sender was proven. Companion to Postern Docs, with the same identity, vault and sealing design.

    node postern-mail.mjs            the app, for you: then open the link it prints
    node postern-mail.mjs --port N   the vault belongs to the port it was made on, so keep using the same one
    node postern-mail.mjs server     a mail server, for a group: no Gmail, Office 365 or domain needed

One file, Node 20 or later, nothing to install.

## Parts

| Part | Job |
|---|---|
| App (browser) | Keys, vault, sealing, checking, reading and writing. All cryptography happens here. |
| Bridge (Node, 127.0.0.1) | Speaks IMAP, SMTP and the mail server's channel, which a browser cannot. Moves raw messages. Never sees a private key or the text of a sealed message. Writes nothing to disk. |
| Mail server (Node, optional) | Holds sealed messages for its members until they collect them. |

The app also works without the bridge (`dist/postern-mail.html`, or the hosted copy): it has no mailbox there, but sealed
messages can be saved, carried by any channel and opened as files.

## Rules it keeps

- **There is no way to send an unsealed message.** The one exception is your card (public keys, name, address), which is shown to you first.
- **Inbox holds only proven mail:** sealed to you, signed by someone you enrolled, with a key log that extends the one you hold.
- **Outside holds ordinary email.** It is shown as text. Nothing in it runs or loads. Links that lie, remote pictures, odd reply addresses and people posing as someone you enrolled are pointed out.
- **Held keeps sealed mail that failed a check**, still encrypted, with the reason. The sender gets no reply.
- **Enrolment is by a person.** A card or a message can start it. Only typing the fingerprint they read to you finishes it.

## What protects what

| Layer | How |
|---|---|
| Identity | KERI 1.0 self-addressing AID, single-signature Ed25519, BLAKE3 digests, pre-rotated next key. The log is a CESR stream. |
| Encryption key | X25519 public key in each establishment event's `a` field (`{"kem": "C…"}`), so rotating signing keys rotates it too. |
| Message | AES-256-GCM under a fresh key per message. The key is wrapped to each recipient, and to you, with HPKE (RFC 9180, X25519, HKDF-SHA256, AES-256-GCM). Padded with Padmé, 4 KiB at least. |
| Signature | A KERI `exn` on route `/postern/mail`, with a `-FAB` attachment naming the event that set the signing key. keripy accepts it unchanged. |
| At rest | Argon2id (64 MiB, t=3, p=4) wraps a random vault key. Every record, the mailbox password included, is AES-256-GCM bound to its own name. |
| Bridge | Loopback only. Needs the key in its link, its own Host and its own Origin; anything else gets a closed connection. Fixed operations. For IMAP and SMTP, TLS 1.2+ with certificate checks, always. Forgets the password on lock, or after 15 idle minutes. |

Postern Docs anchors each version in the author's log. Mail does not, on purpose: the log travels with every message, so
anchoring would tell every recipient how many messages you send to everyone. The cost is that a signature made with a
replaced key can be backdated, so Mail holds anything signed with a replaced key and opens it only if you ask.

## Sealed file (`message.sealed.json`)

    { "v": "pmail/1", "m": exn, "sig": CESR attachment, "kel": CESR stream, "ct": base64url }
    exn.a = { suite, iv, ct: digest, to: [{ i, k, ek, wk }] }

Checked in order: shape, full log replay, message SAID and signature, ciphertext digest, seen before, enrolled, not
revoked, log against the pinned one, current key. Only then is it decrypted. Card files are an `exn` on `/postern/card`.

On the wire it is a normal email with the subject “Sealed message” and this file attached.

## Mail server

    node postern-mail.mjs server [--public <name or address>] [--port 51820] [--dir postern-mail-server]
    node postern-mail.mjs server add <join code>
    node postern-mail.mjs server list
    node postern-mail.mjs server revoke <name>

1. The operator starts it on a machine that stays on, with the TCP port open to its members, and passes on the `pmail://` address it prints.
2. Each person chooses This device, then Join a mail server, pastes the address and sends back their join code.
3. The operator runs `server add` and types the fingerprint that person reads to them. The app connects by itself.

Members still enrol each other by fingerprint. The operator lets people onto the server, not into each other's inboxes.

- **Channel:** `Noise_IK_25519_ChaChaPoly_BLAKE2b` from `noise-handshake`, as in Postern, over TCP because mail does not fit in datagrams. Prologue `pmail-post/1`. No certificates or domain: the server's key is in its address.
- **Strangers get silence.** Nothing is written to a connection until an enrolled key completes the handshake. A port scan can still see that the TCP port is open, unlike Postern's UDP. The first message carries the time, so a recorded one cannot be played back.
- **Only sealed mail.** Each message must verify and be signed by the member sending it. Recipients are read from the signed message. If one recipient is not a member, nobody gets it.
- **Forgets.** A message is deleted once the recipient's vault has stored it, or after 30 days. Each member can have 500 messages or 200 MB waiting.
- **Four operations:** `put`, `list`, `get`, `drop`. Each acts on the caller's own box, apart from `put`.
- **Revoking** cuts the connection, and deletes what was waiting for them.

The mesh guide advises against a hub that ends every channel, because it would see all plaintext and metadata. This one
sees no plaintext, since mail is sealed end to end before it arrives. It does see who writes to whom, when, and rough
sizes, and whoever controls it can delay or delete mail. That is the price of delivery while the other person is offline.

It is not an internet mail server. It does not exchange mail with other servers, of any kind.

## Email accounts

Any provider with IMAP and SMTP that accepts a password or app password. Microsoft mailboxes need OAuth, which is not built yet.

## Limits

- An unlocked session is readable by anything that controls the browser, extensions included.
- Any mail server sees who writes to whom, the time, the rough size and the identities involved.
- On a Postern mail server, collected mail exists only in your vault. A restored backup lacks anything collected since it was made.
- One mailbox at a time: a Postern mail server or an email account, not both.
- No forward secrecy. Old encryption keys are kept so old mail opens, so a copied vault plus its passphrase opens everything.
- No witnesses, delegation or multi-signature. A stolen key works until each recipient sees the rotation.
- Revocation is local. One copy of an identity at a time.
- Sent mail is kept in the vault only, not on the server. No blind copy, since the recipient list is signed and visible to all recipients.
- INBOX only. Text only, no rich formatting. Attachments up to 12 MB in total.
- No independent audit.

## Build and test

    npm ci && npm run build
    npm test       the bridge and the mail server probed as an outsider, with callers on the real libsodium,
                   two people over the mail server, then over IMAP and SMTP with TLS,
                   forged and forked key logs, backup and restore, then keripy
