# Helpers that drive the real app, as built, in Chrome.
import os, json
from playwright.sync_api import sync_playwright
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); URL = 'file://' + ROOT + '/dist/postern-sheets.html'
PASS = 'correct-horse-Battery-9'
class Person:
    def __init__(self, br, name, size=(1280, 820), touch=False, url=URL):
        self.name = name; self.c = br.new_context(viewport={'width': size[0], 'height': size[1]}, accept_downloads=True, locale='en-AU', timezone_id='Australia/Sydney', has_touch=touch, is_mobile=touch, device_scale_factor=2 if touch else 1); self.p = self.c.new_page(); self.err = []; self.net = []
        self.p.on('pageerror', lambda e: self.err.append(str(e))); self.p.on('console', lambda m: self.err.append(m.text) if m.type == 'error' and 'Refused' not in m.text else None); self.p.on('request', lambda r: self.net.append(r.url) if not r.url.startswith(('file:', 'blob:', 'data:')) else None); self.p.goto(url)
    def create(self):
        p = self.p; p.fill('#g-name', self.name); p.fill('#g-new', PASS); p.fill('#g-again', PASS); p.click('text=Create vault'); p.wait_for_selector('#home:not([hidden])', timeout=90000)
    def unlock(self): self.p.fill('#g-pass', PASS); self.p.click('button:has-text("Unlock")'); self.p.wait_for_selector('#home:not([hidden])', timeout=90000)
    def tab(self, t): self.p.click(f'#tabs button:has-text("{t}")')
    def open(self, path):
        with self.p.expect_file_chooser() as f: self.p.click('button:has-text("Open a file")')
        f.value.set_files(path)
    def save(self, click, path):
        with self.p.expect_download() as d: click()
        d.value.save_as(path); return path
    def go(self, ref): self.p.click('#where'); self.p.fill('#o-ref', ref); self.p.click('dialog button:has-text("Go"):not([type=button])'); self.p.wait_for_selector('dialog', state='detached')
    def type(self, ref, text, key='Enter'): self.go(ref); self.p.keyboard.type(text); self.p.keyboard.press(key)
    def val(self, ref): self.go(ref); return self.p.get_attribute('#cell', 'aria-label')
    def toast(self): return self.p.inner_text('#toast')
    def back(self): self.p.click('#back'); self.p.wait_for_selector('#home:not([hidden])')
    def fp(self): self.tab('People'); return self.p.inner_text('.fp')
    def shot(self, n): self.p.screenshot(path=f'/tmp/{n}.png')
