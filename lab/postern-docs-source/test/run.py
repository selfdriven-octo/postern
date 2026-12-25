import asyncio, json, sys, base64, http.server, threading, functools, os
from playwright.async_api import async_playwright
H=functools.partial(http.server.SimpleHTTPRequestHandler,directory='dist')
class Q(http.server.SimpleHTTPRequestHandler):
    def __init__(s,*a,**k): super().__init__(*a,directory='dist',**k)
    def log_message(s,*a): pass
srv=http.server.ThreadingHTTPServer(('127.0.0.1',8123),Q); threading.Thread(target=srv.serve_forever,daemon=True).start()
b64=lambda p: base64.b64encode(open(p,'rb').read()).decode()
UN="const un=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));const to=u=>{let s='';for(let i=0;i<u.length;i+=32768)s+=String.fromCharCode(...u.subarray(i,i+32768));return btoa(s)};"
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox'])
        pg=await b.new_page()
        logs=[]; pg.on('console',lambda m: logs.append(m.text) if m.type in('error','warning') else None); pg.on('pageerror',lambda e: logs.append('PAGEERROR '+str(e)))
        await pg.goto('http://127.0.0.1:8123/postern-docs.html'); await pg.wait_for_selector('#g-new',timeout=8000)
        # --- docx engine ---
        r=await pg.evaluate("async a=>{"+UN+"""
          const src=un(a), d=new Docx.Doc(src); const same=d.build(d.original); const labels=d.listLabels(d.original).map(l=>l.label);
          const orig=V.unzipSync(src), out=V.unzipSync(same); const diff=Object.keys({...orig,...out}).filter(k=>!orig[k]||!out[k]||!Keri.same(orig[k],out[k]));
          const kinds={}; d.original.descendants(n=>{kinds[n.type.name]=(kinds[n.type.name]||0)+1});
          return {same:to(same),diff,labels,kinds,report:d.report,text:d.original.textBetween(0,d.original.content.size,'|','~')}}""",b64('test/fx/a.docx'))
        open('test/fx/a.same.docx','wb').write(base64.b64decode(r.pop('same'))); print(json.dumps(r,indent=0,ensure_ascii=False))
        for f in ['evil.docm','dtd.docx','bomb.docx']:
            r=await pg.evaluate("async a=>{"+UN+"try{const d=new Docx.Doc(un(a));return {report:d.report,out:to(d.build(d.original))}}catch(e){return {refused:e.message}}}",b64('test/fx/'+f))
            if 'out' in r: open('test/fx/evil.out.docx','wb').write(base64.b64decode(r.pop('out')))
            print(f,json.dumps(r))
        # --- KERI: logs for keripy ---
        r=await pg.evaluate("""async()=>{let s=Keri.newSeed(),n=Keri.newSeed(),k=Keri.newSeed();const kel=[Keri.sign(Keri.incept(s,n,k),s)];const add=(f)=>{const st=Keri.verify(kel);kel.push(f(st))};
          for(let i=0;i<3;i++)add(st=>Keri.sign(Keri.interact(st,[{d:Keri.digest(Keri.enc.encode('doc'+i))}]),s));
          add(st=>{const nn=Keri.newSeed(),kk=Keri.newSeed();const e=Keri.sign(Keri.rotate(st,n,nn,kk),n);s=n;n=nn;return e});
          for(let i=0;i<14;i++)add(st=>Keri.sign(Keri.interact(st,[{d:Keri.digest(Keri.enc.encode('é'+i))}]),s));
          const stream=Keri.toStream(kel);const st=Keri.verify(Keri.fromStream(stream));return {stream,st}}""")
        open('test/fx/kel.cesr','w').write(r['stream']); json.dump(r['st'],open('test/fx/kel.json','w')); print(r['st'])
        print('LOGS',logs)
        await b.close()
asyncio.run(main())
