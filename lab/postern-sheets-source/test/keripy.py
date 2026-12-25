# keripy, the reference implementation, replays a key log this app wrote (from test/ui.py). One flipped signature bit must stop it.
import json, sys
from keri.core import eventing, parsing, serdering
from keri.db import basing
from keri.db.dbing import openLMDB
kel = json.load(open('/tmp/ps/kel.json'))['kel'].encode()
def replay(raw):
    with openLMDB(cls=basing.Baser, name='t') as db:
        kvy = eventing.Kevery(db=db, lax=True, local=False); parsing.Parser().parse(ims=bytearray(raw), kvy=kvy)
        return [(k.sn, k.serder.said, [v.qb64 for v in k.verfers], [d.qb64 for d in k.ndigers]) for k in kvy.kevers.values()]
r = replay(kel); n = kel.count(b'"t":"'); print(n, 'events; keripy reached', r and r[0][0]); ok = len(r) == 1 and r[0][0] == n - 1
i = kel.rindex(b'-AAB') + 40; bad = kel[:i] + (b'A' if kel[i:i+1] != b'A' else b'B') + kel[i+1:]; s = replay(bad); print('with the last signature altered it stops at', s and s[0][0]); ok = ok and s[0][0] == n - 2
print('ok' if ok else 'FAIL'); sys.exit(0 if ok else 1)
