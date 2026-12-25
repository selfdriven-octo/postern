import asyncio, json, http.server, threading, base64, os, re
from playwright.async_api import async_playwright
class Q(http.server.SimpleHTTPRequestHandler):
    def __init__(s,*a,**k): super().__init__(*a,directory='dist',**k)
    def log_message(s,*a): pass
threading.Thread(target=http.server.ThreadingHTTPServer(('127.0.0.1',8124),Q).serve_forever,daemon=True).start()
U='http://127.0.0.1:8124/postern-docs.html'; P='correct horse battery 9'
os.makedirs('test/shots',exist_ok=True)
async def new(b,name,**k):
    c=await b.new_context(accept_downloads=True,**k); pg=await c.new_page(); pg.L=[]
    pg.on('console',lambda m: pg.L.append(m.text) if m.type in('error','warning') else None); pg.on('pageerror',lambda e: pg.L.append('PAGEERROR '+str(e)))
    await pg.goto(U); await pg.wait_for_selector('#g-new'); await pg.wait_for_timeout(300)
    await pg.screenshot(path=f'test/shots/{name}-gate.png')
    await pg.fill('#g-name',name); await pg.fill('#g-new',P); await pg.fill('#g-again',P); await pg.click('text=Create vault'); await pg.wait_for_selector('#home:not([hidden])',timeout=20000)
    return pg
async def dl(pg,act):
    async with pg.expect_download() as d: await act()
    f=await d.value; p='test/dl/'+f.suggested_filename; await f.save_as(p); return p
async def openf(pg,p):
    async with pg.expect_file_chooser() as c: await pg.click('text=Open a file')
    await (await c.value).set_files(p)
toast=lambda pg: pg.inner_text('#toast')
async def card(pg): 
    await pg.click('role=tab[name="People"]'); return await dl(pg,lambda: pg.click('text=Save card')), await pg.inner_text('.fp')
async def enrol(pg,cardp,label,fp):
    await pg.click('text=Enrol someone'); await pg.set_input_files('#e-file',cardp); await pg.click('dialog >> text=Next'); await pg.wait_for_selector('#e-fp')
    await pg.fill('#e-label',label); await pg.fill('#e-fp','AAAA-BBBB-CCCC-DDDD'); await pg.click('dialog button.go'); await pg.wait_for_selector('dialog .err:not([hidden])'); print('wrong fp:',await pg.inner_text('dialog .err'))
    await pg.fill('#e-fp',fp.lower()); await pg.click('dialog button.go'); await pg.wait_for_selector('dialog',state='detached')
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox'])
        ana=await new(b,'Ana',viewport={'width':1280,'height':820}); ben=await new(b,'Ben',viewport={'width':390,'height':800},device_scale_factor=2,has_touch=True,is_mobile=True)
        await ana.screenshot(path='test/shots/ana-empty.png')
        ca,fa=await card(ana); cb,fb=await card(ben); print(fa,fb)
        await enrol(ana,cb,'Ben, phone',fb); await enrol(ben,ca,'Ana, laptop',fa)
        await ben.screenshot(path='test/shots/ben-people.png')
        # Ana opens the fixture and edits
        await ana.click('role=tab[name="Documents"]'); await openf(ana,'test/fx/a.docx'); await ana.wait_for_selector('.ProseMirror'); await ana.wait_for_timeout(500)
        print('toast',await toast(ana)); await ana.screenshot(path='test/shots/ana-checks.png')
        await ana.click('#side'); await ana.click('.ProseMirror p >> text=Plain start'); await ana.keyboard.press('Home'); await ana.keyboard.type('EDIT '); await ana.keyboard.press('End'); await ana.keyboard.press('Enter'); await ana.keyboard.type('New para '); await ana.keyboard.press('Control+b'); await ana.keyboard.type('strong'); await ana.keyboard.press('Control+b'); await ana.keyboard.type(' tail')
        await ana.click('.ProseMirror p >> text=Second bullet'); await ana.keyboard.press('End'); await ana.keyboard.press('Enter'); await ana.keyboard.type('Third bullet'); await ana.keyboard.press('Tab')
        await ana.click('td >> text=r1c1'); await ana.click('#tools [aria-label=Table]'); await ana.click('text=Row below'); await ana.keyboard.type('ROWNEW')
        await ana.click('td >> text=r1c1'); await ana.click('#tools [aria-label=Table]'); await ana.click('text=Column right'); await ana.keyboard.type('COLNEW')
        await ana.click('.ProseMirror p >> text=Last paragraph'); await ana.keyboard.press('End'); await ana.keyboard.press('Enter'); await ana.keyboard.type('Styled'); await ana.select_option('#style',label='Heading 2')
        await ana.keyboard.press('End'); await ana.keyboard.press('Enter'); await ana.click('[aria-label="Numbered list"]'); await ana.keyboard.type('alpha'); await ana.keyboard.press('Enter'); await ana.keyboard.type('beta'); await ana.keyboard.press('Enter'); await ana.keyboard.press('Enter'); await ana.keyboard.type('between'); await ana.keyboard.press('Enter'); await ana.click('[aria-label="Numbered list"]'); await ana.keyboard.type('gamma')
        await ana.keyboard.press('Enter'); await ana.keyboard.press('Enter'); await ana.keyboard.press('Control+k'); await ana.fill('#l-url','example.org/x'); await ana.fill('#l-text','a link'); await ana.click('dialog button.go')
        async with ana.expect_file_chooser() as c: await ana.click('[aria-label="Insert picture"]')
        await (await c.value).set_files('test/fx/p.png'); await ana.fill('#i-alt','Green box'); await ana.click('dialog button.go')
        await ana.click('.ProseMirror p >> text=Bookmarked line'); await ana.keyboard.press('End'); await ana.keyboard.type(' more')
        await ana.wait_for_timeout(1800); print('status',await ana.inner_text('#saved'),'|',await ana.inner_text('#words'))
        await ana.screenshot(path='test/shots/ana-edit.png'); await ana.evaluate("document.querySelector('#desk').scrollTop=1e5"); await ana.wait_for_timeout(150); await ana.screenshot(path='test/shots/ana-edit2.png')
        await ana.click('#side'); await ana.click('role=tab[name="Share"]'); x=await dl(ana,lambda: ana.click('text=Export .docx')); os.replace(x,'test/fx/exported.docx')
        # seal to Ben
        await ana.click('#seal'); await ana.fill('#s-note','First issue'); await ana.click('dialog >> text=Ben, phone'); await ana.screenshot(path='test/shots/ana-seal.png'); await ana.click('dialog button.go'); await ana.wait_for_selector('dialog',state='detached'); print(await toast(ana))
        await ana.click('text=Verify'); await ana.wait_for_timeout(200); print(await ana.inner_text('.ver')); await ana.screenshot(path='test/shots/ana-versions.png')
        v1=await dl(ana,lambda: ana.click('.ver >> text=Save file')); print(v1)
        # Ben opens, edits, seals back
        await ben.click('role=tab[name="Documents"]'); await openf(ben,v1); await ben.wait_for_selector('.ProseMirror'); await ben.wait_for_timeout(400); print('ben',await toast(ben)); await ben.screenshot(path='test/shots/ben-edit.png')
        await ben.click('.ProseMirror p >> text=New para'); await ben.keyboard.press('End'); await ben.keyboard.type(' [Ben]'); await ben.wait_for_timeout(1500)
        await ben.click('#seal'); print('author pre-ticked:',await ben.locator('dialog .pick',has_text='Ana, laptop').locator('input').is_checked()); await ben.click('dialog button.go'); await ben.wait_for_selector('dialog',state='detached'); await ben.screenshot(path='test/shots/ben-versions.png'); v2=await dl(ben,lambda: ben.click('.ver >> text=Save file')); 
        await ana.click('#back'); await openf(ana,v2); await ana.wait_for_timeout(600); print('ana',await toast(ana), '| has edit', '[Ben]' in await ana.inner_text('.ProseMirror')); await ana.click('#back')
        # tampering
        j=json.load(open(v1))
        def t(name,f):
            k=json.loads(json.dumps(j)); f(k); open('test/fx/t_'+name+'.json','w').write(json.dumps(k,separators=(',',':'))); return name
        flip=lambda s,i: s[:i]+('A' if s[i]!='A' else 'B')+s[i+1:]
        def restamp(k): pass
        names=[t('ct',lambda k:k.update(ct=flip(k['ct'],500))),t('n',lambda k:k['m'].update(n=9)),t('to',lambda k:k['m']['to'].pop()),t('sig',lambda k:k.update(kel=k['kel'][:-20]+flip(k['kel'][-20:],3))),t('kelcut',lambda k:k.update(kel=k['kel'][:k['kel'].rfind('{"v":')])),t('extra',lambda k:k['m'].update(x=1)),t('proto',lambda k:k['m'].update(to=[]))]
        await ben.click('#side') if await ben.is_visible('#panel') else None
        await ben.click('#back')
        for n in names: await openf(ben,f'test/fx/t_{n}.json'); await ben.wait_for_timeout(350); print('tamper',n,'->',await toast(ben), '| opened' if await ben.is_visible('#edit') else '| refused')
        # stranger
        eve=await new(b,'Eve'); await openf(eve,v1); await eve.wait_for_selector('#e-fp'); print('stranger:',(await eve.inner_text('dialog h2')))
        await eve.fill('#e-label','Ana'); await eve.fill('#e-fp',fa); await eve.click('dialog button.go'); await eve.wait_for_timeout(500); print('not a recipient ->',await toast(eve))
        # rotation, then revoke
        await ana.click('role=tab[name="This device"]'); await ana.click('text=Rotate keys'); await ana.click('dialog button.go'); await ana.wait_for_timeout(500); await ana.screenshot(path='test/shots/ana-device.png',full_page=True); print(await toast(ana))
        await ana.click('role=tab[name="Documents"]'); await ana.click('.item .open'); await ana.wait_for_selector('.ProseMirror'); await ana.click('#seal'); await ana.click('dialog button.go'); await ana.wait_for_selector('dialog',state='detached'); await ana.click('#side') if not await ana.is_visible('#panel') else None; await ana.click('role=tab[name="Versions"]'); v3=await dl(ana,lambda: ana.click('.ver >> nth=0 >> text=Save file')); print(v3)
        await openf(ben,v3); await ben.wait_for_timeout(700); print('after rotation:',await toast(ben)); await ben.click('#back')
        await ben.click('role=tab[name="People"]'); await ben.click('text=Revoke'); await ben.click('role=tab[name="Documents"]'); await openf(ben,v1); await ben.wait_for_timeout(400); print('revoked ->',await toast(ben))
        # lock, wrong pass, unlock, backup and restore
        await ana.click('#back'); bk=await dl(ana,lambda: ana.click('text=Save a backup')); await ana.click('#lock'); await ana.wait_for_selector('#g-pass'); print('locked; plaintext left in page:', 'r0c0' in await ana.content(), 'EDIT' in await ana.content())
        await ana.screenshot(path='test/shots/ana-locked.png'); await ana.fill('#g-pass','wrong pass wrong 1'); await ana.click('text=Unlock'); await ana.wait_for_selector('#door .err:not([hidden])'); print(await ana.inner_text('#door .err')); await ana.fill('#g-pass',P); await ana.click('text=Unlock'); await ana.wait_for_selector('.item'); await ana.screenshot(path='test/shots/ana-docs.png')
        raw=await ana.evaluate("""()=>new Promise(r=>{const q=indexedDB.open('postern-docs');q.onsuccess=()=>{const s=q.result.transaction('r').objectStore('r'),a=s.getAll(),k=s.getAllKeys();k.onsuccess=()=>{r(k.result.map((x,i)=>[x,a.result[i] instanceof Uint8Array?a.result[i].length:JSON.stringify(a.result[i])]))}}})"""); print('at rest:',raw[:3],len(raw))
        c=await b.new_context(); r=await c.new_page(); await r.goto(U); await r.click('text=Restore from a backup'); await r.set_input_files('#g-file',bk); await r.fill('#g-pass',P); await r.click('#door button.go'); await r.wait_for_selector('.item'); await r.click('.item .open'); await r.wait_for_selector('.ProseMirror'); print('restored doc ok', 'EDIT Plain' in await r.inner_text('.ProseMirror'))
        r2=await c.new_page(); await r2.goto(U); await r2.wait_for_timeout(500); print('second tab:',await r2.inner_text('#gatemsg'))
        # fork: restored copy and original both seal
        for pg in (r,ana):
            if pg is ana: await ana.click('.item .open'); await ana.wait_for_selector('.ProseMirror')
            await pg.click('.ProseMirror p >> text=Last paragraph'); await pg.keyboard.type('Z'); await pg.click('#seal'); await pg.click('dialog button.go'); await pg.wait_for_selector('dialog',state='detached')
        await r.click('#side') if not await r.is_visible('#panel') else None; f1=await dl(r,lambda: r.click('.ver >> nth=0 >> text=Save file')); os.replace(f1,'test/fx/fork.json'); await ana.click('#back'); await openf(ana,'test/fx/fork.json'); await ana.wait_for_timeout(400); print('fork ->',await toast(ana))
        for n,pg in (('ana',ana),('ben',ben),('eve',eve),('restore',r)): print(n,'logs',pg.L if hasattr(pg,'L') else '')
        await b.close()
asyncio.run(main())
