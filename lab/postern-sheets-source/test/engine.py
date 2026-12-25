# Loads the engine in Chrome without the interface. Used by the other tests.
import base64, os
from playwright.sync_api import sync_playwright
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
def rd(f): return open(os.path.join(ROOT, f), encoding='utf-8').read()
class Engine:
    def __enter__(self):
        self.p = sync_playwright().start(); self.b = self.p.chromium.launch(channel='chrome')
        self.c = self.b.new_context(locale='en-AU', timezone_id='Australia/Sydney'); self.page = self.c.new_page(); self.errors = []
        self.page.on('pageerror', lambda e: self.errors.append(str(e))); self.page.goto('file:///' + os.path.join(ROOT, 'test/blank.html').lstrip('/'))
        self.page.add_script_tag(content=rd('build/vendor.js')); self.page.add_script_tag(content='\n'.join(rd('src/%s.js' % n) for n in ('keri', 'vault', 'seal', 'calc', 'xlsx')))
        self.page.evaluate("()=>{window.b64=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));window.to64=u=>{let s='';for(let i=0;i<u.length;i+=32768)s+=String.fromCharCode.apply(null,u.subarray(i,i+32768));return btoa(s)}}")
        return self
    def __exit__(self, *a): self.b.close(); self.p.stop()
    def run(self, js, *files, arg=None):
        return self.page.evaluate('async a=>{const F=a.files.map(b64),X=a.arg;' + js + '}', {'files': [base64.b64encode(open(f, 'rb').read()).decode() for f in files], 'arg': arg})
