import json, sys

import keri.app.habbing
from keri.core import parsing, eventing
from keri.db import basing
from keri import kering
raw=open('test/fx/kel.cesr','rb').read(); want=json.load(open('test/fx/kel.json'))
def load(b):
    with basing.openDB(name='t',temp=True) as db:
        kvy=eventing.Kevery(db=db,lax=True,local=False)
        parsing.Parser().parse(ims=bytearray(b),kvy=kvy)
        k=kvy.kevers.get(want['i'])
        return k and (k.sn,k.serder.said,k.verfers[0].qb64,k.ndigers[0].qb64)
r=load(raw); print('keripy replay',r); assert r==(want['s'],want['d'],want['k'],want['n'])
# flip one signature character in the 6th event; keripy must stop there
i=raw.find(b'"s":"5"'); j=raw.find(b'-AAB',i); t=bytearray(raw); t[j+20]=ord('A') if t[j+20]!=ord('A') else ord('B')
print('tampered stops at sn',load(bytes(t))[0])
