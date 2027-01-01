# Postern HTTP

An HTTP port for a Postern mesh node: a page for you, and a JSON API for programs
on the same computer. They use the node's channels without touching its keys.

It is a separate package. It runs the node in `../postern-0.0.2-p2p` and changes no
file there. Nothing to install.

```bash
cd lab/postern-http
POSTERN_KEY=ana.key.json POSTERN_ROSTER=roster.json node src/http.js
```

```
[postern] ana/ana-laptop listening udp/51820
[postern] roster v3  fingerprint BP9B-M5T4-PDDG  (7 peers)
[postern] http on this computer only, tcp/51880

  Open  http://127.0.0.1:51880/#<key>
```

Run it in place of the node's own `src/peer.js`, not beside it: it starts that same
node, with the same settings, and adds the port. Make the key and roster with that
folder's `enroll.js` and `roster-cli.js`, as before. Peers need nothing new.

**Nothing changes on the network.** The node still shows one UDP port that answers
only enrolled keys. The HTTP port is bound to `127.0.0.1`, and no setting changes
that. To use it from elsewhere, go through SSH with the same port number at both
ends: `ssh -L 51880:127.0.0.1:51880 you@node`.

---

## Calling it

Each start makes a new key and writes it to `postern-51880.http-key` (mode `0600`)
as a ready-made header. The file is removed when the node stops.

```bash
curl -H @postern-51880.http-key http://127.0.0.1:51880/api/peers

curl -H @postern-51880.http-key -H 'Content-Type: application/json' \
  -d '{"to":"ben-laptop","op":"ping"}' http://127.0.0.1:51880/api/request
# {"ok":true,"id":"5f0c…","result":{"pong":true}}

curl -N -H @postern-51880.http-key http://127.0.0.1:51880/api/inbound
```

| Route | What it does |
|---|---|
| `GET /` | The page |
| `GET /api/node` | This node: name, public key, UDP port, roster version and fingerprint, and the operations this port may call |
| `GET /api/peers` | Every live device: its grants, its channel (`open`, `dialling`, `closed`), and when it was last heard |
| `POST /api/request` `{to, op, args}` | Opens a channel if needed, asks the peer, and returns its answer |
| `POST /api/dial` `{to}` | Opens a new channel, replacing the old one only if the peer answers |
| `GET /api/inbound` | Calls peers make of this node, as they happen, one JSON object per line. Blank lines are keep-alives. |

`to` is a device id, `person/device`, or a public key.

**200 means the peer answered**, and the body is its answer, yes or no. A peer that
refuses returns 200 with `"ok": false` and `forbidden`. Any other status comes from
this port:

| Status | Code | Meaning |
|---|---|---|
| 400, 413, 415 | `bad_…`, `…too_large` | The call is malformed or over a limit |
| 403 | `op_not_allowed` | This port was not given that operation |
| 404 | `unknown_peer` | No live device has that name. A revoked device counts as gone. |
| 409 | `ambiguous_peer`, `no_address` | Two devices share the name, or the device can only call us |
| 429 | `busy` | Over 32 calls or 8 readers at once |
| 500 | `failed` | Something broke in this node |
| 503 | `not_sent` | The channel closed first. Safe to retry. |
| 504 | `not_open` | The peer did not answer a dial. Nothing was sent, and nothing will be later. Safe to retry. |
| 504 | `no_reply` | It was sent and no answer came. **The peer may have acted on it.** |

---

## Settings

| Variable | Default | |
|---|---|---|
| `POSTERN_HTTP_PORT` | `51880` | 1024 to 65535 |
| `POSTERN_HTTP_OPS` | every operation in the node's `src/app.js` | The operations this port may call, such as `ping,roster`. Set but empty means none. |
| `POSTERN_HTTP_KEY` | `postern-<port>.http-key` | Where to write the key |
| `POSTERN_DIR` | `../postern-0.0.2-p2p` | The Postern peer-to-peer code to run |

`POSTERN_KEY`, `POSTERN_ROSTER` and `POSTERN_PORT` mean what they do for `peer.js`.

The key is printed only to a terminal. When output goes to a log, the log gets the
file's name instead.

To add the port to a node your own program runs:

```js
const { startHttp } = require('../postern-http')
const web = await startHttp(node, { port: 51880, ops: ['ping', 'roster'] })
console.log(web.link)
```

The node must come from the copy of Postern that `POSTERN_DIR` names.

---

## Who gets in

- **The key is needed for everything except the page.** The page is the same for
  everyone and says nothing about the node.
- **Another website in your browser gets nothing.** The `Host` must be this port's
  own, which stops DNS rebinding, and so must any `Origin`.
- **Everyone else gets a closed connection**, with no status line, error or banner.

There is no route to enrol, grant, revoke or read a key. Trust is still changed with
`roster-cli.js` and `SIGHUP`, by a person.

---

## Limits

- **Whoever holds the key speaks as this node.** Peers cannot tell a program on this
  port from you. Give the port only the operations it needs.
- **It does not protect you from your own account.** A program running as you can
  read the key file, and your identity key as well.
- **Other users of the computer can tell the port is there**, because the page loads.
- **"Open" does not prove a peer is up.** It means a channel was made. Ping to find out.
- **An operation the peer's build lacks ends as `no_reply`.** The peer's error carries
  no request id, so it cannot be matched to the call.
- **It is not a tunnel.** It serves one page and this API. It does not publish files,
  and it does not reach web servers on other peers.

---

## Replies are never answered

`postern-0.0.2-p2p` treats a reply nobody is waiting for as a request, and answers it
with an error. The peer answers that error, and the two never stop: about 75,000
packets a second between two nodes on one computer. A call that times out is enough
to start it.

`src/postern.js` stops that for the node it runs, by giving replies no answer. One side
is enough, so it also holds with a peer that runs plain 0.0.2-p2p. Two plain nodes can
still loop with each other. That needs a one-line fix in `src/node.js` itself.

---

## Files

```
src/http.js      the port: who gets in, the routes, the program
src/http.html    the page
src/postern.js   finds the peer-to-peer code, and the reply guard above
test.js          npm test, 73 checks
```
