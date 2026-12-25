"""Two people, two bridges, real IMAP and SMTP over TLS. Run test/servers.mjs first (test/run.sh does)."""
import json, os, re, subprocess, sys, time, glob, pathlib, base64
from playwright.sync_api import sync_playwright
D=pathlib.Path(__file__).resolve().parent; R=D.parent; SHOT=os.environ.get('SHOTS')
ok=0
def check(c,what):
    global ok
    if not c: print('FAIL',what); raise SystemExit(1)
    ok+=1; print('  ok ',what)
def bridge(port):
    p=subprocess.Popen(['node',str(R/'dist/postern-mail.mjs'),'--port',str(port)],stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,env={**os.environ,'NODE_EXTRA_CA_CERTS':str(D/'tls/ca.pem')})
    while True:
        l=p.stdout.readline(); m=re.search(r'http://\S+',l)
        if m: return p,m[0]
        if not l: raise SystemExit('bridge did not start')
PASS='correct horse battery 42'
def person(b,url,name,errs,**kw):
    c=b.new_context(viewport=kw.get('vp',{'width':1280,'height':820}),accept_downloads=True); pg=c.new_page(); log=[]
    pg.on('pageerror',lambda e:errs.append(name+': '+str(e))); pg.on('console',lambda m:(log.append(m.text), errs.append(name+': '+m.text) if m.type=='error' else None)); pg.on('request',lambda r:log.append('REQ '+r.url))
    pg.goto(url); pg.fill('#g-name',name); pg.fill('#g-new',PASS); pg.fill('#g-again',PASS); pg.click('text=Create vault'); pg.wait_for_selector('#home:not([hidden])',timeout=90000); return pg,log
def tab(pg,t): pg.click(f'#tabs >> text="{t}"')
def shot(pg,n):
    if SHOT: pg.screenshot(path=f'{SHOT}/{n}.png')
def connect(pg,user,port,pw=None):
    tab(pg,'This device'); pg.click('text=Connect a mailbox'); pg.fill('#m-addr',f'{user}@mail.example'); pg.fill('#m-pass',pw or f'app-pass-{user}'); pg.fill('#m-user',user)
    pg.fill('#m-ih','localhost'); pg.fill('#m-ip',str(port)); pg.fill('#m-sh','localhost'); pg.fill('#m-sp','465'); pg.fill('#m-sp','14650'); pg.click('dialog button.go')
def fp(pg): tab(pg,'People'); return pg.inner_text('.fp').strip()
def card(pg,path):
    tab(pg,'People')
    with pg.expect_download() as d: pg.click('text=Save card')
    d.value.save_as(path); return path
def enrol(pg,path,label,code):
    tab(pg,'People'); pg.click('text=Enrol someone'); pg.set_input_files('#e-file',path); pg.click('dialog button.go'); pg.wait_for_selector('#e-fp'); pg.fill('#e-label',label); pg.fill('#e-fp',code); pg.click('dialog button.go')
def state(): return json.loads((D/'wire/state.json').read_text())
def write(pg,to,subj,text,files=None):
    pg.click('#write'); pg.wait_for_selector('#c-to')
    for t in to: pg.fill('#c-to',t); pg.wait_for_selector('.sug button'); pg.press('#c-to','Enter')
    pg.fill('#c-subject',subj); pg.fill('#c-text',text)
    if files:
        with pg.expect_file_chooser() as f: pg.click('text=Attach')
        f.value.set_files(files); pg.wait_for_selector('.compose .files')
def send(pg): pg.click('text=Seal and send'); pg.wait_for_selector('text=Sealed and sent.',timeout=20000)
def checknow(pg):
    tab(pg,'Mail'); pg.wait_for_selector('#link >> text=Check now',timeout=20000); pg.click('#link >> text=Check now'); pg.wait_for_timeout(300); pg.wait_for_selector('#link >> text=Check now',timeout=20000)
def folder(pg,f): pg.click(f'#boxes >> text="{f}"')

with sync_playwright() as p:
    b=p.chromium.launch(executable_path=os.environ.get('CHROME') or None); errs=[]
    p1,u1=bridge(8125); p2,u2=bridge(8126)
    try:
        ana,la=person(b,u1,'Ana, laptop',errs); ben,lb=person(b,u2,'Ben, desk',errs)
        check(ana.evaluate('location.hash')=='' and 'token' not in ana.url,'bridge key is taken out of the address bar')
        connect(ana,'ana',19931,'wrong'); ana.wait_for_selector('text=refused that user name or password'); check(True,'wrong mailbox password is reported plainly')
        ana.fill('#m-pass','app-pass-ana'); ana.fill('#m-sp','14651'); ana.click('dialog button.go'); ana.wait_for_selector('text=does not offer encryption on that port'); check(not (D/'wire/LEAKED').exists(),'server with encryption stripped is refused before the password is sent'); ana.click('dialog >> text=Cancel')
        connect(ana,'ana',19931); ana.wait_for_selector('text=1 new message',timeout=20000); connect(ben,'ben',19932); ben.wait_for_selector('#link >> text=checked',timeout=20000)
        # --- hostile ordinary mail
        folder(ana,'Outside'); ana.click('.msg'); ana.wait_for_selector('.sheet.dark'); t=ana.inner_text('.sheet'); shot(ana,'outside')
        check('Dear Ana' in t and 'Harmless plain part' not in t and 'hidden preheader' not in t,'HTML part is shown as text, hidden text is left out')
        check('goes to evil.example' in t and 'different place: collect@elsewhere.example' in t and '1 remote picture was not loaded' in t,'lying link, reply address and tracker are pointed out')
        check(ana.evaluate('window.PWNED')is None and not any('evil.example' in x or 'track.example' in x for x in la if x.startswith('REQ')),'nothing in the message ran or loaded')
        check('can run code' in t and 'invoice.pdf.exe' in t,'risky attachment is marked')
        ana.wait_for_timeout(2600); check('\\Seen' in state()['ana@mail.example']['INBOX'][0]['flags'],'reading marks the server copy as read')
        # --- enrolment
        fa,fb=fp(ana),fp(ben); ca,cb=card(ana,'/tmp/ana.card.json'),card(ben,'/tmp/ben.card.json')
        enrol(ana,cb,'Ben','0000-0000-0000-0000'); ana.wait_for_selector('text=That does not match'); check(True,'wrong fingerprint is refused'); ana.fill('#e-fp',fb.lower().replace('-',' ')); ana.click('dialog button.go'); ana.wait_for_selector('text=Ben is enrolled')
        j=json.loads(open(cb).read()); j['m']['a']['addr']='evil@evil.example'; open('/tmp/bad.card.json','w').write(json.dumps(j,separators=(',',':')))
        tab(ana,'People'); ana.click('text=Enrol someone'); ana.set_input_files('#e-file','/tmp/bad.card.json'); ana.click('dialog button.go'); ana.wait_for_selector('text=altered after it was signed'); check(True,'card with a changed address is refused'); ana.click('dialog >> text=Cancel')
        # --- sealed mail from someone Ben has not enrolled
        SECRET='The vault code is 7741 zebra'; blob=os.urandom(300000); open('/tmp/plans.bin','wb').write(blob)
        write(ana,['ben'],'Quarterly zebra',SECRET+'\nSee https://example.com/a.',['/tmp/plans.bin']); shot(ana,'compose'); send(ana)
        wire=open(D/'wire/1.eml','rb').read(); parts=re.findall(rb'\r\n\r\n([A-Za-z0-9+/=\r\n]+)\r\n--',wire); plain=wire+b''.join(base64.b64decode(x) for x in parts)
        check(b'zebra' not in plain and b'7741' not in plain and b'plans.bin' not in plain and b'Ana, laptop' not in plain,'subject, text, attachment name and sender label are not on the wire')
        check(b'Subject: Sealed message' in wire,'outer subject is fixed')
        checknow(ben); folder(ben,'Held'); ben.click('.msg'); t=ben.inner_text('.sheet'); check('have not enrolled this sender' in t and 'zebra' not in t,'unknown sender is held unopened'); shot(ben,'held')
        ben.click('text=Enrol the sender'); ben.fill('#e-label','Ana'); ben.fill('#e-fp',fa); ben.click('dialog button.go'); ben.wait_for_selector('.sheet.lit',timeout=10000); t=ben.inner_text('.sheet'); shot(ben,'sealed')
        check(SECRET in t and 'Quarterly zebra' in t and 'Signed by Ana' in t,'after enrolment the held message opens')
        with ben.expect_download() as d: ben.click('[aria-label="Save plans.bin"]')
        d.value.save_as('/tmp/got.bin'); check(open('/tmp/got.bin','rb').read()==blob,'attachment arrives byte for byte')
        # --- reply
        ben.click('text="Reply"'); check('> '+SECRET in ben.input_value('#c-text') and ben.input_value('#c-subject')=='Re: Quarterly zebra','reply quotes the message'); ben.fill('#c-text','Got it, thanks.'); send(ben)
        checknow(ana); folder(ana,'Inbox'); ana.wait_for_selector('.msg.new'); ana.click('.msg'); ana.wait_for_selector('text=Got it, thanks.'); check('Signed by Ben' in ana.inner_text('.sheet'),'reply arrives in the inbox, verified')
        # --- altered in transit, replayed, and signed with a replaced key
        def inject(raw,box='ben'): subprocess.run(['node','-e',"""const n=require('nodemailer');n.createTransport({host:'localhost',port:14650,requireTLS:true,auth:{user:'ana',pass:'app-pass-ana'}}).sendMail({envelope:{from:'x@mail.example',to:[process.argv[1]]},raw:require('fs').readFileSync(0)}).then(()=>process.exit(0),e=>{console.error(e);process.exit(1)})""",box+'@mail.example'],input=raw,cwd=R,check=True,env={**os.environ,'NODE_EXTRA_CA_CERTS':str(D/'tls/ca.pem')})
        n0=len(ben.query_selector_all('.msg')); inject(wire); checknow(ben); folder(ben,'Inbox'); check(len(ben.query_selector_all('.msg'))==1,'a replayed message is dropped')
        sealed=json.loads(base64.b64decode(parts[1])); 
        def wrap(o): body=base64.encodebytes(json.dumps(o,separators=(',',':')).encode()); return b'From: <ana@mail.example>\r\nTo: <ben@mail.example>\r\nSubject: Sealed message\r\nMIME-Version: 1.0\r\nContent-Type: application/json; name="message.sealed.json"\r\nContent-Disposition: attachment; filename="message.sealed.json"\r\nContent-Transfer-Encoding: base64\r\n\r\n'+body.replace(b'\n',b'\r\n')
        x=json.loads(json.dumps(sealed)); x['ct']=('B' if x['ct'][0]!='B' else 'C')+x['ct'][1:]; inject(wrap(x))
        y=json.loads(json.dumps(sealed)); y['m']['dt']=y['m']['dt'].replace('2026','2027'); inject(wrap(y))
        z=json.loads(json.dumps(sealed)); z['sig']=z['sig'][:-3]+('AAA' if z['sig'][-3:]!='AAA' else 'BBB'); inject(wrap(z))
        checknow(ben); folder(ben,'Held'); t=ben.inner_text('#list'); check('content was altered' in t and 'message was altered' in t and ('signature is not valid' in t or 'malformed' in t),'altered content, time and signature are each held')
        # --- delete moves the server copy to Trash
        before=len(state()['ben@mail.example']['Trash']); ben.click('.msg'); ben.click('.sheet >> text=Delete'); ben.click('dialog button.go'); ben.wait_for_timeout(3500); check(len(state()['ben@mail.example']['Trash'])==before+1,'delete moves the server copy to Trash')
        # --- rotation
        write(ana,['ben'],'Before rotation','Written with the first key.'); send(ana); late=sorted(glob.glob(str(D/'wire/*.eml')),key=os.path.getmtime)[-1]; late=open(late,'rb').read()
        tab(ana,'This device'); ana.click('text=Rotate keys'); ana.click('dialog button.go'); ana.wait_for_selector('text=Keys rotated'); write(ana,['ben'],'After rotation','Written with the second key.'); send(ana)
        checknow(ben); folder(ben,'Inbox'); ben.click('text=After rotation'); ben.wait_for_selector('text=Written with the second key.'); check('rotated keys since' in ben.inner_text('.sheet'),'a rotated key is accepted from the log')
        check('Before rotation' in ben.inner_text('#list'),'mail sent before the rotation, collected in order, still opens')
        ben.click('text="Reply"'); ben.fill('#c-text','To your new key'); send(ben); checknow(ana); folder(ana,'Inbox'); ana.click('text=Re: After rotation'); ana.wait_for_selector('text=To your new key'); check(True,'reply is sealed to the new key and opens')
        # --- drafts, search, lock, unlock, revoke
        write(ana,['ben'],'Half done','An unfinished walrus thought'); ana.wait_for_selector('text=Draft saved'); ana.click('#lock'); ana.wait_for_selector('#g-pass'); check('walrus' not in ana.content(),'locking clears the page')
        raw=ana.evaluate("""async()=>{const d=await new Promise(r=>{const q=indexedDB.open('postern-mail');q.onsuccess=()=>r(q.result)});const s=d.transaction('r').objectStore('r');const v=await new Promise(r=>{const q=s.getAll();q.onsuccess=()=>r(q.result)});return v.map(x=>x instanceof Uint8Array?new TextDecoder('latin1').decode(x):JSON.stringify(x)).join('')}""")
        check(all(w not in raw for w in ['walrus','zebra','app-pass','ben@mail','Ben']) ,'nothing readable is stored on disk')
        ana.fill('#g-pass','wrong passphrase'); ana.click('text=Unlock'); ana.wait_for_selector('text=does not open this vault',timeout=60000); ana.fill('#g-pass',PASS); ana.click('text=Unlock'); ana.wait_for_selector('#home:not([hidden])',timeout=60000); ana.wait_for_selector('#link >> text=checked',timeout=20000); check(True,'unlock reconnects the mailbox by itself')
        ana.fill('#q','walrus'); ana.wait_for_timeout(700); check('Half done' in ana.inner_text('#list'),'search finds text inside encrypted messages'); ana.click('.msg'); ana.wait_for_selector('#c-text'); check(ana.input_value('#c-text')=='An unfinished walrus thought','draft survives lock and unlock')
        tab(ben,'People'); ben.click('text=Revoke'); ben.wait_for_timeout(200); ana.click('text=Seal and send'); ana.wait_for_selector('text=Sealed and sent.'); checknow(ben); folder(ben,'Held'); check('You revoked Ana' in ben.inner_text('#list'),'mail from a revoked person is held')
        # --- bridge restart
        p1.terminate(); p1.wait(); ana.wait_for_timeout(300); checknow(ana); check('bridge is not answering' in ana.inner_text('#link'),'a stopped bridge is reported'); 
        real=[e for e in errs if 'refused' not in e.lower() and 'ERR_' not in e and '400' not in e and 'not open this vault' not in e and 'not match' not in e and 'altered' not in e]
        check(not real,'no script or policy errors '+str(real[:3])); foreign=[x for x in la+lb if x.startswith('REQ') and not re.match(r'REQ (http://127\.0\.0\.1:812[56]/|blob:|data:)',x)]; check(not foreign,'the page contacted nothing but its own bridge '+str(foreign[:2]))
        json.dump(sealed,open('/tmp/sealed.json','w'),separators=(',',':'))
        print(ok,'checks passed')
    finally:
        if SHOT:
            for n,g in (('ana_end',locals().get('ana')),('ben_end',locals().get('ben'))):
                try: g.screenshot(path=f'{SHOT}/{n}.png')
                except Exception: pass
        p1.kill(); p2.kill(); b.close()
