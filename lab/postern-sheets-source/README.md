# Postern Sheets

An Excel (.xlsx) editor that runs entirely in the browser and keeps workbooks encrypted at rest and in transit.
One HTML file, no server, no account, no network access. Companion to Postern Docs and Postern Mail, with the same
identity, vault and sealing design.

    npm ci && node build.js
    dist/postern-sheets.html      standalone, strict CSP: connect-src 'none', hash-pinned scripts, Trusted Types
    dist/artifact/index.html      same app without the CSP tag, for a host that sets its own

## What protects what

| Layer | How |
|---|---|
| Identity | KERI 1.0 self-addressing AID, single-signature Ed25519, BLAKE3 digests, pre-rotated next key. Events are CESR streams. |
| Encryption key | X25519 public key carried in each establishment event's `a` field (`{"kem": "C…"}`), so rotating signing keys rotates it too. |
| Versions | AES-256-GCM under a fresh key per version. The key is wrapped to each recipient with HPKE (RFC 9180, X25519, HKDF-SHA256, AES-256-GCM). Padded with Padmé, 4 KiB at least. |
| Signature | The version's manifest is self-addressed (SAID) and its digest is anchored by an `ixn` event in the author's log. |
| At rest | Argon2id (64 MiB, t=3, p=4) wraps a random vault key; every record is AES-256-GCM, bound to its own name. |
| Opening a file | See below. DTDs and zip bombs are refused. |

Primitives come from @noble, @hpke and WebCrypto. `src/keri.js` does encoding and log rules only, and is the Postern Docs
file with a different fingerprint label.

## What is specific to spreadsheets

- **Removed on open:** VBA and Excel 4 macros, links to other workbooks, DDE, data connections, queries, Power Query, add-ins,
  custom ribbons, ActiveX, and pivot tables fed from outside. Cells keep their last values.
- **Formulas that call out** (WEBSERVICE, IMAGE, RTD, CUBE…, IMPORTDATA and similar, `_xll.`) become their last value, and cannot be typed in.
- **Text from a .csv never becomes a formula.** On .csv export, text that would run as one gets an apostrophe.
- **Deleted text is really gone.** Excel keeps unused text in the file, and charts keep a copy of old figures. Both are cleaned on save. A deleted sheet takes its charts, pictures and notes with it.
- **Hidden content is pointed out** before you share: hidden sheets, rows and columns, notes, and a pivot table's own copy of its source.
- **Changes** compares two signed versions cell by cell, on this device. It covers cell content and sheets, not formatting.

## Formulas

About 250 functions. An edit recalculates only what depends on it. A formula that cannot be worked out here keeps the
value Excel saved, is marked with a green corner and listed under Checks, and so is everything that reads it. The saved
file asks Excel to recalculate when it opens.

## Sealed file (`*.sealed.json`)

    { "v": "psheet/1", "m": manifest, "kel": CESR stream, "ct": base64url }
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
- Each Postern app has its own identity, so people are enrolled separately in Sheets, Docs and Mail.
- Everyone a workbook is sealed to gets all of it. There is no per-sheet access.
- Charts are kept and follow their cells, but are not drawn. Pivot tables are kept but not refreshed.
- No filters, no new charts, no formulas that spill over several cells, no live co-editing or merging.
- .xls, .xlsb, Strict Open XML and password-protected files are refused.
- Not tested in Excel itself. No independent audit.

## Tests

    python3 test/formulas.py      395 formulas against LibreOffice, or Excel's documented answer where they differ
    python3 test/fixtures.py      sample files, including hostile ones
    python3 test/package.py       fidelity, removal, row and column moves, undo, speed
    python3 test/schema.py DIR F… written files against the ISO 29500 schema (DIR holds sml.xsd)
    python3 test/ui.py            two people: enrol, edit, seal, reply, compare, tamper, rotate, revoke, restore, fork
    python3 test/keripy.py        replays the key log from ui.py in keripy; an altered signature must stop it
    python3 test/phone.py         touch, a 300,000-cell workbook, network lockdown
    python3 test/smoke.py         every button and menu entry

Needs Chrome, Playwright, openpyxl, Pillow, lxml, keri 1.1.17 and LibreOffice.
