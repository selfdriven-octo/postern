import asyncio, http.server, threading
from playwright.async_api import async_playwright
class Q(http.server.SimpleHTTPRequestHandler):
    def __init__(s,*a,**k): super().__init__(*a,directory='dist/artifact',**k)
    def log_message(s,*a): pass
threading.Thread(target=http.server.ThreadingHTTPServer(('127.0.0.1',8125),Q).serve_forever,daemon=True).start()
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox']); c=await b.new_context(viewport={'width':360,'height':700},has_touch=True,is_mobile=True); pg=await c.new_page(); L=[]
        pg.on('pageerror',lambda e:L.append(str(e))); pg.on('console',lambda m:L.append(m.text) if m.type=='error' else None)
        await pg.add_init_script("window.S=[];window.claude={use:async n=>n==='downloads'?{save:async o=>{S.push([o.filename,o.data.size]);return{status:'saved'}}}:null}")
        await pg.goto('http://127.0.0.1:8125/index.html'); await pg.wait_for_selector('#g-new'); await pg.fill('#g-name','T'); await pg.tap('text=Suggest a strong one'); await pg.wait_for_timeout(100); await pg.screenshot(path='test/shots/a1.png'); await pg.tap('text=Create vault'); await pg.wait_for_selector('.empty'); await pg.screenshot(path='test/shots/a2.png')
        await pg.tap('text=Try a sample policy'); await pg.wait_for_selector('.ProseMirror'); await pg.tap('#seal'); await pg.wait_for_timeout(100); await pg.screenshot(path='test/shots/a3.png'); await pg.tap('dialog button.go'); await pg.wait_for_selector('dialog',state='detached'); await pg.tap('#side'); await pg.wait_for_timeout(100); await pg.tap('text=Save file'); await pg.tap('role=tab[name="Share"]'); await pg.tap('text=Export .docx'); await pg.wait_for_timeout(300); await pg.screenshot(path='test/shots/a4.png')
        await pg.tap('#back'); await pg.tap('text=This device'); await pg.wait_for_timeout(100)
        print(await pg.evaluate('S'), 'overflow', await pg.evaluate("[document.documentElement.scrollWidth,document.querySelector('#view').scrollWidth]"), L)
        await pg.evaluate("document.querySelector('#view').scrollTop=0"); await pg.screenshot(path='test/shots/a5.png'); await b.close()
asyncio.run(main())
