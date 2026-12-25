# Postern Docs

A Word (.docx) editor that runs entirely in the browser and keeps documents encrypted at rest and in transit.
One HTML file, no server, no account, no network access.

    npm ci && node build.js
    dist/postern-docs.html        standalone, strict CSP: connect-src 'none', hash-pinned scripts, Trusted Types
    dist/artifact/index.html      same app without the CSP tag, for a host that sets its own

## What protects what

| Layer | How |
|---|---|
| Identity | KERI 1.0 self-addressing AID, single-signature Ed25519, BLAKE3 digests, pre-rotated next key. Events are CESR streams. |
| Encryption key | X25519 public key carried in each establishment event's `a` field (`{"kem": "C…"}`), so rotating signing keys rotates it too. |
| Versions | AES-256-GCM under a fresh key per version. The key is wrapped to each recipient with HPKE (RFC 9180, X25519, HKDF-SHA256, AES-256-GCM). |
| Signature | The version's manifest is self-addressed (SAID) and its digest is anchored by an `ixn` event in the author's log. |
| At rest | Argon2id (64 MiB, t=3, p=4) wraps a random vault key; every record is AES-256-GCM, bound to its own name. |
| Opening a .docx | Macros, remote templates, ActiveX, altChunk, outside content, DDE/INCLUDE/LINK fields and file: links are removed. DTDs and zip bombs are refused. |

Primitives come from @noble, @hpke and WebCrypto. `src/keri.js` does encoding and log rules only.

## Sealed file (`*.sealed.json`)

    { "v": "pdoc/1", "m": manifest, "kel": CESR stream, "ct": base64url }
    manifest = { v, d, i, doc, n, p, dt, suite, iv, ct, to: [{ i, k, ek, wk }] }

A reader checks, in order: shape, manifest SAID, ciphertext digest, full log replay, anchor, then trust
(enrolled, not revoked, log extends the pinned one). Only then does it decrypt. A log that conflicts with the
pinned one is refused as duplicity. Senders who are not enrolled are refused until their fingerprint is typed in.

## Limits

- An unlocked session is readable by anything that controls the browser, extensions included.
- A sealed file shows identities, version numbers, claimed time and rough size.
- No witnesses, delegation or multi-signature. A stolen key works until each recipient sees the rotation.
- Revocation is local, and does not recall versions already sent.
- One copy of an identity at a time. Two restored copies that both seal will fork the log and be refused.
- No independent audit.

## Tests

    python3 test/fixtures.py      sample files, including hostile ones
    python3 test/run.py           engine, refusal of DTD and zip bomb, writes a key log
    python3 test/keripy.py        replays that log in keripy; a flipped signature must stop it
    node test/signify.mjs         checks it with signify-ts
    python3 test/ui.py            two people: enrol, seal, reply, tamper, rotate, revoke, restore, fork
    python3 test/more.py          untouched-block fidelity, speed, hostile paste, network lockdown

Needs Chrome, Playwright, python-docx, keri 1.1.17 and LibreOffice.
