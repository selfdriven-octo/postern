"""The copy without a bridge, at phone size: sample mail, sealed files by hand, forged and late key logs, backup, large attachments."""
import json, os, re, pathlib, time
from playwright.sync_api import sync_playwright
R=pathlib.Path(__file__).resolve().parent.parent; SHOT=os.environ.get('SHOTS'); ok=0; PASS='correct horse battery 42'
def check(c,what):
    global ok
    if not c: print('FAIL',what); raise SystemExit(1)
    ok+=1; print('  ok ',what)
def shot(pg,n):
    if SHOT: pg.screenshot(path=f'{SHOT}/{n}.png')
def tab(pg,t): pg.click(f'#tabs >> text="{t}"')
def folder(pg,f):
    if pg.is_visible('.backb button'): pg.click('.backb button')
    tab(pg,'Mail'); pg.click(f'#boxes >> text="{f}"')
def upload(pg,path):
    if pg.is_visible('.backb button'): pg.click('.backb button')
    tab(pg,'Mail')
    with pg.expect_file_chooser() as f: pg.click('[aria-label="Open a sealed file, card or saved email"]')
    f.value.set_files(path)
def dl(pg,click,path):
    with pg.expect_download(timeout=60000) as d: pg.click(click)
    d.value.save_as(path); return path
with sync_playwright() as p:
    b=p.chromium.launch(executable_path=os.environ.get('CHROME') or None); errs=[]; reqs=[]
    def person(name,phone=True,make=True):
        c=b.new_context(viewport={'width':390,'height':780} if phone else {'width':1280,'height':820},accept_downloads=True,has_touch=phone); pg=c.new_page()
        pg.on('pageerror',lambda e:errs.append(name+': '+str(e))); pg.on('console',lambda m:errs.append(name+': '+m.text) if m.type=='error' else None); pg.on('request',lambda r:reqs.append(r.url))
        pg.goto('file://'+str(R/'dist/postern-mail.html'))
        if make:
            shot(pg,'gate-'+name); pg.fill('#g-name',name); pg.fill('#g-new',PASS); pg.fill('#g-again',PASS); pg.click('text=Create vault'); pg.wait_for_selector('#home:not([hidden])',timeout=90000)
        return pg
    ana=person('Ana'); shot(ana,'phone-empty'); ana.click('text=Try it with sample mail'); ana.wait_for_selector('.msg'); shot(ana,'phone-list')
    ana.click('.msg'); ana.wait_for_selector('.sheet.lit'); shot(ana,'phone-sealed'); check('Signed by Ben (sample)' in ana.inner_text('.sheet'),'sample message opens, verified')
    folder(ana,'Outside'); ana.click('.msg'); t=ana.inner_text('.sheet'); shot(ana,'phone-outside'); check('gives its sender as Ben' in t and 'goes to pay.ben-billing.example' in t and ana.title()!='owned','someone posing as an enrolled person is pointed out')
    ana.click('.text button'); ana.wait_for_selector('.fp.host'); check(ana.inner_text('.fp.host')=='pay.ben-billing.example','a link shows its real site before it opens'); shot(ana,'phone-link'); ana.click('dialog >> text=Cancel')
    folder(ana,'Held'); check('altered after it was signed' in ana.inner_text('#list'),'altered sample is held')
    folder(ana,'Inbox'); ana.click('.msg'); ana.click('text="Reply"'); ana.fill('#c-text','One two three'); shot(ana,'phone-compose'); ana.click('text=Seal and send'); ana.wait_for_selector('text=Ben (sample) replied',timeout=15000); folder(ana,'Inbox'); ana.click('.msg.new'); check('It had 3 words' in ana.inner_text('.sheet'),'sample correspondent opened the reply and answered')
    check(ana.evaluate('document.documentElement.scrollWidth')<=390,'nothing is wider than the phone')
    # --- by hand, as files
    ben=person('Ben',phone=False); fps={}
    for n,g in (('ana',ana),('ben',ben)): tab(g,'People') if not g.is_visible('.backb button') else (g.click('.backb button'),tab(g,'People')); fps[n]=g.inner_text('.fp'); dl(g,'text=Save card',f'/tmp/{n}2.json')
    shot(ana,'phone-people')
    for g,o,l in ((ana,'ben','Ben Real'),(ben,'ana','Ana')): upload(g,f'/tmp/{o}2.json'); g.fill('#e-label',l); g.fill('#e-fp',fps[o]); g.click('dialog button.go'); g.wait_for_selector(f'text={l} is enrolled')
    big=os.urandom(11_500_000); open('/tmp/big.bin','wb').write(big)
    ben.click('#write'); ben.fill('#c-to','ana'); ben.wait_for_selector('.sug button'); ben.press('#c-to','Enter'); ben.fill('#c-subject','Large'); ben.fill('#c-text','Unicode: Zoë, 日本, 🦉 and a lone \n> quote')
    with ben.expect_file_chooser() as f: ben.click('text=Attach')
    f.value.set_files('/tmp/big.bin'); ben.wait_for_selector('.compose .files'); t0=time.time(); ben.click('text=Seal and send'); ben.wait_for_selector('text=Send it as a file?'); dl(ben,'text=Save sealed file','/tmp/large.sealed.json'); t1=time.time()
    upload(ana,'/tmp/large.sealed.json'); ana.wait_for_selector('.sheet.lit >> text=Large',timeout=60000); t2=time.time(); check('Zoë, 日本, 🦉' in ana.inner_text('.sheet'),f'11.5 MB attachment sealed in {t1-t0:.1f} s and opened in {t2-t1:.1f} s')
    dl(ana,'[aria-label="Save big.bin"]','/tmp/big.out'); check(open('/tmp/big.out','rb').read()==big,'large attachment is identical'); check(os.path.getsize('/tmp/large.sealed.json')<16.5e6,'sealed size is as expected')
    upload(ana,'/tmp/large.sealed.json'); ana.wait_for_selector('text=You already have this message'); check(True,'the same file twice is recognised')
    # --- forged history: Ben's own stolen keys, used to rotate a second way
    dl_kel=lambda: None
    made=ben.evaluate("""async()=>{ // sign with Ben's keys outside the app's rules, as a thief would
      const sec=await Vault.withSecrets(k=>k), kel=Keri.fromStream(Vault.state.kel), st=Keri.verify(kel), aid=Vault.state.contacts[0].aid, kem=Keri.verify(Keri.fromStream(Vault.state.contacts[0].kel)).kem
      const mk=async(kelx,seed,text)=>{const s=Keri.verify(kelx);const r=await Sealed.make({me:s.i,kelStream:Keri.toStream(kelx),sign:m=>Keri.attach(m,s,seed),files:[],recipients:[{aid,kem}],meta:{subject:text,text,from:'',to:[],cc:[],re:''}});return new TextDecoder().decode(r.bytes)}
      const next=Keri.unb64u(sec.next), a=Keri.newSeed(), b=Keri.newSeed(), k1=Keri.newSeed()
      const one=[...kel,Keri.sign(Keri.rotate(st,next,a,k1),next)], two=[...kel,Keri.sign(Keri.rotate(st,next,b,k1),next)]
      const wrongNext=Keri.newSeed(); let bad=[...kel,Keri.sign(Keri.rotate(st,wrongNext,b,k1),wrongNext)]
      const old=await mk(kel,Keri.unb64u(sec.sign),'Old key'), r1=await mk(one,next,'New key'), r2=await mk(two,next,'Second history')
      let r3; {const real=Keri.verify; const s={i:st.i,s:st.s+1,d:bad[bad.length-1].ked.d}; const r=await Sealed.make({me:st.i,kelStream:Keri.toStream(bad),sign:m=>Keri.attach(m,s,wrongNext),files:[],recipients:[{aid,kem}],meta:{subject:'x',text:'x',from:'',to:[],cc:[],re:''}}); r3=new TextDecoder().decode(r.bytes)}
      const notmine=await Sealed.make({me:st.i,kelStream:Vault.state.kel,sign:m=>Keri.attach(m,st,Keri.unb64u(sec.sign)),files:[],recipients:[{aid:st.i,kem:st.kem}],meta:{subject:'x',text:'x',from:'',to:[],cc:[],re:''}})
      return {old,r1,r2,r3,other:new TextDecoder().decode(notmine.bytes)}}""")
    for k,v in made.items(): open(f'/tmp/f_{k}.json','w').write(v)
    upload(ana,'/tmp/f_r3.json'); ana.wait_for_selector('.sheet.dark'); check('not the one committed to in advance' in ana.inner_text('.sheet'),'rotation to a key that was not pre-committed is refused')
    upload(ana,'/tmp/f_other.json'); ana.wait_for_selector('.sheet.dark >> text=not sealed to you'); check(True,'a message sealed to someone else is not opened')
    upload(ana,'/tmp/f_r1.json'); ana.wait_for_selector('.sheet.lit >> text=New key'); upload(ana,'/tmp/f_r2.json'); ana.wait_for_selector('.sheet.dark >> text=Two histories exist'); check(True,'a second history for one identity is refused as duplicity')
    upload(ana,'/tmp/f_old.json'); ana.wait_for_selector('.sheet.dark >> text=has since replaced'); shot(ana,'phone-late'); ana.click('text=Open anyway'); ana.click('dialog button.go'); ana.wait_for_selector('.sheet.lit >> text=You chose to open it'); check(True,'a replaced key is held, and opens only on request, with a warning')
    # --- backup, wipe, restore, wrong passphrase, tampered backup
    ana.click('.backb button'); tab(ana,'This device'); shot(ana,'phone-device'); dl(ana,'text=Save a backup','/tmp/backup.json'); bk=open('/tmp/backup.json').read(); check(all(w not in bk for w in ('Ben (sample)','ben@example','equipment room','Unicode: ')),'backup shows nothing readable')
    ana.click('text=Erase this vault'); ana.fill('#w-word','erase'); ana.click('dialog button.go'); ana.wait_for_selector('#g-name'); check(ana.evaluate("new Promise(r=>{const q=indexedDB.open('postern-mail');q.onsuccess=()=>{const g=q.result.transaction('r').objectStore('r').count();g.onsuccess=()=>r(g.result)}})")==0,'erase leaves nothing behind')
    j=json.loads(bk); k=[x for x in j['records'] if x.startswith('b:')]; j['records'][k[0]],j['records'][k[1]]=j['records'][k[1]],j['records'][k[0]]; open('/tmp/backup_bad.json','w').write(json.dumps(j))
    ana.click('text=Restore from a backup'); ana.set_input_files('#g-file','/tmp/backup_bad.json'); ana.fill('#g-pass',PASS); ana.click('button:has-text("Restore")'); ana.wait_for_selector('#door .err:not([hidden])',timeout=60000); check(ana.is_visible('#gate'),'backup with swapped records is refused')
    ana.set_input_files('#g-file','/tmp/backup.json'); ana.click('button:has-text("Restore")'); ana.wait_for_selector('#home:not([hidden])',timeout=60000); folder(ana,'Inbox'); check('Large' in ana.inner_text('#list'),'restore brings everything back')
    tab(ana,'People'); ana.click('.item button:has-text("Remove")'); ana.wait_for_selector('text=Sample mail removed'); folder(ana,'Inbox'); t=ana.inner_text('#list'); check('Large' in t and 'equipment' not in t,'sample mail can be removed, real mail stays'); folder(ana,'Outside'); check('No ordinary mail' in ana.inner_text('#list'),'no sample left in Outside')
    fine=[e for e in errs if not re.search('altered|malformed|passphrase|OperationError|decrypt|backup',e)]; check(not fine,'no script or policy errors '+str(fine[:3])); net=[u for u in reqs if not re.match('file:|blob:|data:',u)]; check(not net,'no network requests at all'); print(ok,'checks passed'); b.close()
