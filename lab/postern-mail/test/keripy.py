"""Checks a sealed message with keripy, the reference KERI implementation. e2e.py leaves one at /tmp/sealed.json."""
import json, sys, warnings; warnings.filterwarnings('ignore')
from keri.app import habbing
from keri.core import parsing, eventing, coring
from keri.peer import exchanging
s=json.load(open(sys.argv[1] if len(sys.argv)>1 else '/tmp/sealed.json'))
got=[]
class Handler:
    resource='/postern/mail'
    def verify(self,serder,attachments=None): return True
    def handle(self,serder,attachments=None): got.append(serder.said)
def run(m,sig):
    got.clear()
    with habbing.openHby(name='t',temp=True) as hby:
        exc=exchanging.Exchanger(hby=hby,handlers=[Handler()]); kvy=eventing.Kevery(db=hby.db,local=False,lax=True)
        p=parsing.Parser(kvy=kvy,exc=exc)
        p.parse(ims=bytearray(s['kel'].encode())); aid=m['i']; assert aid in kvy.kevers,'key log refused'
        msg=json.dumps(m,separators=(',',':'),ensure_ascii=False).encode()
        try: p.parseOne(ims=bytearray(msg+sig.encode()))
        except Exception as e: print('   keripy:',type(e).__name__)
        return list(got), kvy.kevers[aid].sn
g,sn=run(s['m'],s['sig']); assert g==[s['m']['d']],g; print('  ok  keripy accepts the key log (event',sn,') and the signed message',g[0][:12])
t=s['sig'][:-10]+('B' if s['sig'][-10]!='B' else 'C')+s['sig'][-9:]
g,_=run(s['m'],t); assert not g; print('  ok  keripy refuses it with one signature character changed')
