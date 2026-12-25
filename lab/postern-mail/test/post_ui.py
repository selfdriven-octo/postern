"""Two people with no email account at all: one mail server, two apps."""
import json, os, re, subprocess, tempfile, pathlib, time
from playwright.sync_api import sync_playwright
D=pathlib.Path(__file__).resolve().parent; APP=str(D.parent/'dist/postern-mail.mjs'); SHOT=os.environ.get('SHOTS'); ok=0; PASS='correct horse battery 42'; W=tempfile.mkdtemp(); PORT='51991'
def check(c,what):
    global ok
    if not c: print('FAIL',what); raise SystemExit(1)
    ok+=1; print('  ok ',what)
def spawn(args,pat):
    p=subprocess.Popen(['node',APP,*args],stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True); out=''
    while True:
        l=p.stdout.readline(); out+=l; m=re.search(pat,out)
        if m: return p,m[1]
        if not l: raise SystemExit('did not start: '+out)
SRV=['server','--dir',W+'/srv','--port',PORT]
def cli(*a,**k): r=subprocess.run(['node',APP,'server',*a,'--dir',W+'/srv'],capture_output=True,text=True,**k); return r.returncode,r.stdout+r.stderr
def shot(pg,n):
    if SHOT: pg.screenshot(path=f'{SHOT}/{n}.png')
def tab(pg,t): pg.click(f'#tabs >> text="{t}"')
def folder(pg,f): tab(pg,'Mail'); pg.click(f'#boxes >> text="{f}"')
def checknow(pg): tab(pg,'Mail'); pg.click('#link >> text=Check now'); pg.wait_for_timeout(500)
def card(pg,path):
    tab(pg,'People'); fp=pg.inner_text('.fp').strip()
    with pg.expect_download() as d: pg.click('text=Save card')
    d.value.save_as(path); return fp
def enrol(pg,path,label,code): tab(pg,'People'); pg.click('text=Enrol someone'); pg.set_input_files('#e-file',path); pg.click('dialog button.go'); pg.fill('#e-label',label); pg.fill('#e-fp',code); pg.click('dialog button.go'); pg.wait_for_selector(f'text={label} is enrolled')
def write(pg,to,subj,text): pg.click('#write'); pg.fill('#c-to',to); pg.wait_for_selector('.sug button'); pg.press('#c-to','Enter'); pg.fill('#c-subject',subj); pg.fill('#c-text',text); pg.click('text=Seal and send')
with sync_playwright() as p:
    b=p.chromium.launch(executable_path=os.environ.get('CHROME') or None); errs=[]; srv,addr=spawn(SRV,r'(pmail://\S+)\n[\s\S]*fingerprint'); addr=re.sub(r'//[^:]+',r'//127.0.0.1',addr)
    b1,u1=spawn(['--port','8131'],r'(http://\S+)'); b2,u2=spawn(['--port','8132'],r'(http://\S+)')
    try:
        def person(url,name):
            pg=b.new_context(viewport={'width':1280,'height':820},accept_downloads=True).new_page(); pg.on('pageerror',lambda e:errs.append(str(e))); pg.on('console',lambda m:errs.append(m.text) if m.type=='error' and '400' not in m.text and 'not on your mail server' not in m.text and 'did not answer' not in m.text else None)
            pg.goto(url); pg.fill('#g-name',name); pg.fill('#g-new',PASS); pg.fill('#g-again',PASS); pg.click('text=Create vault'); pg.wait_for_selector('#home:not([hidden])',timeout=90000); return pg
        ana,ben=person(u1,'Ana'),person(u2,'Ben')
        def join(pg):
            tab(pg,'This device'); pg.click('text=Join a mail server'); pg.fill('#j-addr',addr); pg.click('dialog button.go'); pg.wait_for_selector('#j-code'); return pg.inner_text('#j-code').strip(),pg.inner_text('#j-print').strip()
        tab(ana,'This device'); shot(ana,'choose'); code,fp=join(ana); shot(ana,'join'); ana.click('text=I have been added'); ana.wait_for_selector('dialog .err:not([hidden])',timeout=20000); check('stays silent to anyone it does not know' in ana.inner_text('dialog'),'before being added, the server says nothing, and the app says why')
        ana.click('dialog >> text=Later'); check('Waiting to be let in' in ana.inner_text('#view'),'the app remembers it is waiting'); shot(ana,'waiting')
        c,o=cli('add',code,input=fp+'\n'); check(c==0 and 'Ana is on the server' in o,'the operator adds her by typing the fingerprint'); tab(ana,'Mail'); ana.wait_for_selector('#link >> text=checked',timeout=30000); check(True,'she is connected without doing anything more')
        c1,f1=join(ben); check(cli('add',c1,'--fingerprint',f1)[0]==0,'Ben is added'); ben.click('text=I have been added'); ben.wait_for_selector('#link >> text=checked',timeout=20000)
        fa,fb=card(ana,W+'/a.json'),card(ben,W+'/b.json'); enrol(ana,W+'/b.json','Ben',fb); enrol(ben,W+'/a.json','Ana',fa)
        write(ana,'Ben','No Gmail needed','This went through our own server.'); ana.wait_for_selector('text=Sealed and sent.'); checknow(ben); folder(ben,'Inbox'); ben.click('.msg'); ben.wait_for_selector('text=This went through our own server.'); check('Signed by Ana' in ben.inner_text('.sheet'),'sealed mail arrives, verified'); shot(ben,'post-mail')
        left=[f for f in pathlib.Path(W+'/srv').rglob('*.sealed')]; ben.wait_for_timeout(300); check(not [f for f in pathlib.Path(W+'/srv').rglob('*.sealed')],'the server has already forgotten it')
        # Ben is away; the server restarts in between
        ben.click('#lock'); ben.wait_for_selector('#g-pass'); write(ana,'Ben','While you were out','Waiting for you.'); ana.wait_for_function("document.querySelector('#toast').textContent.includes('Sealed and sent')&&!document.querySelector('#toast').hidden"); ana.wait_for_timeout(300); check(len(list(pathlib.Path(W+'/srv').rglob('*.sealed')))==1,'mail waits while he is away')
        srv.terminate(); srv.wait(); srv,_=spawn(SRV,r'(pmail://\S+)\n[\s\S]*fingerprint'); ben.fill('#g-pass',PASS); ben.click('text=Unlock'); ben.wait_for_selector('.msg.new',timeout=60000); check('While you were out' in ben.inner_text('#list'),'he gets it after unlocking, even though the server restarted')
        ben.click('.msg.new'); ben.click('text="Reply"'); ben.fill('#c-text','Back now.'); ben.click('text=Seal and send'); ben.wait_for_selector('text=Sealed and sent.'); folder(ana,'Inbox'); ana.wait_for_selector('.msg.new',timeout=30000); check('Back now.' in ana.inner_text('#list'),'the reply shows up by itself, after the server restart')
        check(cli('revoke','Ben')[0]==0,'the operator revokes Ben'); write(ana,'Ben','Too late','x'); ana.wait_for_selector('text=not on your mail server'); check(ana.input_value('#c-subject')=='Too late','Ana is told, and the draft is kept')
        ben.wait_for_timeout(500); checknow(ben); ben.wait_for_selector('#link >> text=stays silent',timeout=20000); check(True,'Ben gets silence')
        tab(ben,'This device'); ben.click('button:has-text("Leave")'); ben.click('dialog button.go'); ben.wait_for_selector('text=Join a mail server'); check(True,'leaving works')
        check(not errs,'no script or policy errors '+str(errs[:3])); print(ok,'checks passed')
    finally:
        if SHOT:
            for n,g in (('ana_end',locals().get('ana')),('ben_end',locals().get('ben'))):
                try: g.screenshot(path=f'{SHOT}/{n}.png')
                except Exception: pass
        for q in (srv,b1,b2): q.kill()
        b.close()
