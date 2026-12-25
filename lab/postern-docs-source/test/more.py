import asyncio, base64, json, os, subprocess, docx, zipfile
from lxml import etree
import importlib.util
from playwright.async_api import async_playwright
# LibreOffice-written file with footnote, nested lists, table, link
html='''<html><body><h1>LO doc</h1><p>Text<sup><a class="sdfootnoteanc" name="sdfootnote1anc" href="#sdfootnote1sym">1</a></sup> after.</p><ol><li>a<ol><li>b</li><li>c</li></ol></li><li>d</li></ol><table border=1><tr><td colspan=2>x</td></tr><tr><td>1</td><td>2</td></tr></table><p><a href="https://example.com">l</a></p><div id="sdfootnote1"><p class="sdfootnote"><a class="sdfootnotesym" name="sdfootnote1sym" href="#sdfootnote1anc">1</a>note body</p></div></body></html>'''
open('test/fx/lo.html','w').write(html)
subprocess.run('cd test/fx && soffice --headless --writer --convert-to odt lo.html && soffice --headless --convert-to docx lo.odt',shell=True,capture_output=True,timeout=120)
d=docx.Document()
for i in range(3000):
    d.add_paragraph(f'Paragraph {i} with a sentence that has some ordinary words in it, so the length is realistic for a long report.',style='List Bullet' if i%6==0 else None)
d.save('test/fx/big.docx')
UN="const un=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));const to=u=>{let s='';for(let i=0;i<u.length;i+=32768)s+=String.fromCharCode(...u.subarray(i,i+32768));return btoa(s)};"
b64=lambda p: base64.b64encode(open(p,'rb').read()).decode()
c=lambda e: etree.tostring(e,method='c14n',exclusive=True)
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox']); x=await b.new_context(); pg=await x.new_page(); L=[]
        pg.on('pageerror',lambda e:L.append(str(e))); pg.on('console',lambda m:L.append(m.text) if m.type=='error' else None)
        await pg.goto('file://'+os.path.abspath('dist/postern-docs.html')); await pg.wait_for_selector('#g-new'); print('file:// works')
        for f in ['lo.docx','a.docx']:
            r=await pg.evaluate("""async a=>{"""+UN+"""const d=new Docx.Doc(un(a));let pos=null;d.original.descendants((n,p)=>{if(pos===null&&n.isText)pos=p});
              const st=V.pmState.EditorState.create({doc:d.original});const e=st.apply(st.tr.insertText('ZZ',pos)).doc;const k={};d.original.descendants(n=>{k[n.type.name]=(k[n.type.name]||0)+1});return {o:to(d.build(e)),k,l:d.listLabels(d.original).map(x=>x.label)}}""",b64('test/fx/'+f))
            open('test/fx/o_'+f,'wb').write(base64.b64decode(r['o'])); A,B=[etree.fromstring(zipfile.ZipFile(q).read('word/document.xml'))[0] for q in('test/fx/'+f,'test/fx/o_'+f)]
            parts=[n for n in zipfile.ZipFile('test/fx/'+f).namelist() if zipfile.ZipFile('test/fx/'+f).read(n)!=zipfile.ZipFile('test/fx/o_'+f).read(n)]
            print(f,r['k'],r['l'],'blocks',len(A),len(B),'changed blocks',[i for i,(m,n) in enumerate(zip(A,B)) if c(m)!=c(n)],'changed parts',parts)
        P='correct horse battery 9'; await pg.fill('#g-name','T'); await pg.fill('#g-new',P); await pg.fill('#g-again',P); await pg.click('text=Create vault'); await pg.wait_for_selector('.empty')
        await pg.click('text=Try a sample policy'); await pg.wait_for_selector('.ProseMirror'); await pg.wait_for_timeout(500); await pg.screenshot(path='test/shots/sample.png')
        await pg.click('#tools [aria-label="Find and replace"]'); await pg.fill('#f-q','pass'); print('find',await pg.inner_text('#find [role=status]')); await pg.fill('#f-r','badge'); await pg.click('#find >> text=All'); print(await pg.inner_text('#toast'), await pg.evaluate("document.querySelector('.ProseMirror').innerText.match(/badge/g).length")); await pg.click('#find [aria-label=Close]')
        await pg.click('#tools [aria-label=Undo]'); print('undo ok', await pg.evaluate("!/badge/.test(document.querySelector('.ProseMirror').innerText)")); 
        await pg.click('.ProseMirror p >> nth=1'); await pg.click('#tools [aria-label="Text colour"]'); await pg.wait_for_timeout(100); await pg.screenshot(path='test/shots/pop.png'); await pg.keyboard.press('Escape')
        # paste hostile html
        await pg.evaluate("""()=>{const d=new DataTransfer();d.setData('text/html','<h2>Pasted</h2><p onclick=alert(1)>x<img src=x onerror="window.PWN=1"><b>bold</b> <a href="javascript:alert(1)">js</a> <a href="https://ok.example">ok</a></p><ul><li>li</li></ul><script>window.PWN=1<'+'/script>');document.querySelector('.ProseMirror').dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}))}"""); await pg.wait_for_timeout(300)
        print('pwn',await pg.evaluate('window.PWN'),await pg.evaluate("[...document.querySelectorAll('.ProseMirror a')].map(a=>a.dataset.href)"),'Pasted' in await pg.inner_text('.ProseMirror')); await pg.wait_for_timeout(1500); await pg.click('#back')
        async with pg.expect_file_chooser() as fc: await pg.click('text=Open a file')
        t=asyncio.get_event_loop().time(); await (await fc.value).set_files('test/fx/big.docx'); await pg.wait_for_selector('#edit:not([hidden]) .ProseMirror',timeout=60000); print('big open s',round(asyncio.get_event_loop().time()-t,2))
        await pg.click('.ProseMirror p >> nth=3'); t=asyncio.get_event_loop().time(); await pg.keyboard.type('abcdefghij'*2); print('ms/key',round((asyncio.get_event_loop().time()-t)*50)); t=asyncio.get_event_loop().time(); await pg.wait_for_timeout(30)
        while 'Encrypting' in await pg.inner_text('#saved'): await pg.wait_for_timeout(30)
        print('save s',round(asyncio.get_event_loop().time()-t,2))
        # network lockdown
        print('fetch:',await pg.evaluate("fetch('https://example.com').then(()=>'ALLOWED').catch(e=>'blocked')"),'| eval:',await pg.evaluate("(()=>{const s=document.createElement('script');try{s.textContent='window.Q=1'}catch(e){return 'tt-blocked'}document.head.append(s);return window.Q?'RAN':'blocked'})()"))
        print('logs',L[:6]); await b.close()
asyncio.run(main())
