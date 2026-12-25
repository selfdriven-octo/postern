# The whole app, two people: edit, seal, send, check, compare, tamper, rotate, revoke, restore, fork.
import sys, json, re, base64, openpyxl, os
from app import *
FX = ROOT + '/test/fx/'; TMP = '/tmp/ps/'; os.makedirs(TMP, exist_ok=True); bad = []
def ok(n, c, x=''):
    print(('ok   ' if c else 'FAIL ') + n + (' ' + str(x) if x != '' and not c else ''))
    if not c: bad.append(n)
def card(p): p.tab('People'); return p.save(lambda: p.p.click('text=Save card'), TMP + p.name.split(',')[0] + '-card.json')
def enrol(p, cardfile, fp, wrong=False):
    p.tab('People'); p.p.click('text=Enrol someone'); p.p.set_input_files('#e-file', cardfile); p.p.click('dialog button:has-text("Next")'); p.p.fill('#e-fp', fp); p.p.click('dialog button.go')
def seal(p, who, path, note='note'):
    p.p.click('#seal'); p.p.fill('#s-note', note)
    for w in who: p.p.locator('dialog label.pick', has_text=w).locator('input').check()
    p.p.click('dialog button.go'); p.p.wait_for_selector('dialog', state='detached', timeout=30000); p.p.wait_for_timeout(200); return p.save(lambda: p.p.locator('.ver').first.locator('text=Save file').click(), path)
MOD = 'Control'
with sync_playwright() as pw:
    b = pw.chromium.launch(channel='chrome'); w = Person(b, 'weak'); w.p.fill('#g-name', 'x'); w.p.fill('#g-new', 'short'); w.p.fill('#g-again', 'short'); w.p.click('text=Create vault'); ok('a weak passphrase cannot make a vault', 'at least 14' in w.p.inner_text('#gateform .err')); w.c.close(); a = Person(b, 'Ana, laptop'); B = Person(b, 'Ben, desk'); a.create(); B.create()
    ca, cb = card(a), card(B); fa, fb = a.p.inner_text('.fp'), B.p.inner_text('.fp')
    enrol(a, cb, 'AAAA-AAAA-AAAA-AAAA'); ok('a wrong fingerprint does not enrol', 'does not match' in a.p.inner_text('dialog .err')); a.p.fill('#e-fp', fb.lower().replace('-', ' ')); a.p.click('dialog button.go'); a.p.wait_for_selector('dialog', state='detached'); ok('the right one does', 'Ben, desk' in a.p.inner_text('#view'))

    # --- editing ---
    a.tab('Workbooks'); a.open(FX + 'rich.xlsx'); a.p.wait_for_selector('#edit:not([hidden])'); a.p.wait_for_timeout(500); P = a.p; K = P.keyboard
    a.type('C2', '50'); ok('a formula follows', '$475.00' in a.val('E2'), a.val('E2')); a.go('H12'); K.type('=C2+1'); K.press('Tab'); K.type('=H12*2'); K.press('Enter'); ok('Tab then Enter returns to the first column', P.inner_text('#where') == 'H13', P.inner_text('#where')); ok('formulas chain', '102' in a.val('I12'), a.val('I12'))
    a.go('H14'); K.type('=SUM('); bx = P.locator('#grid').bounding_box()
    def at(ref):  # centre of a cell on screen
        c = re.match(r'([A-Z]+)(\d+)', ref); return P.evaluate("([c,r])=>{const s=Grid.sheet;return null}", [c[1], int(c[2])])
    x, y = bx['x'] + 260, bx['y'] + 26 + 32 + 10; P.mouse.move(x, y); P.mouse.down(); P.mouse.move(x, y + 40, steps=4); P.mouse.up(); t = P.input_value('#cell'); ok('pointing at cells writes the reference', t == '=SUM(C2:C4', t); K.press('Enter'); ok('a missing bracket is closed', '=SUM(C2:C4)' in a.val('H14'), a.val('H14'))
    a.go('H15'); K.type('=1+'); K.press('Enter'); ok('a broken formula stays open with a reason', 'stops too early' in a.toast() and P.input_value('#cell') == '=1+', a.toast()); K.press('Escape')
    a.go('H15'); K.type('=WEBSERVICE("http://x/")'); K.press('Enter'); ok('a formula that calls out is refused', 'reaches outside' in a.toast(), a.toast()); K.press('Escape'); a.go('H15'); K.type('=H15+1'); K.press('Enter'); ok('a loop is refused', 'depends on itself' in a.toast(), a.toast()); K.press('Escape')
    a.type('A3', 'Mars'); ok('a value outside the list is refused', 'only takes a value' in a.toast(), a.toast()); K.press('Escape'); a.go('A3'); P.click('#drop'); P.click('.menu button:has-text("West")'); ok('the list picks a value', 'West' in a.val('A3'))
    a.go('C2:C4'); K.press(MOD + '+c'); a.go('K12'); K.press(MOD + '+v'); ok('copy and paste', 'K14, 11' in a.val('K14'), a.val('K14')); a.go('H12'); K.press(MOD + '+c'); a.go('H20'); K.press(MOD + '+v'); ok('pasted formulas shift', '=C10+1' in a.val('H20'), a.val('H20'))
    P.evaluate("navigator.clipboard&&0"); a.go('K16'); P.evaluate("()=>{const d=new DataTransfer();d.setData('text/plain','1\\t2,500\\n\"a\"\"b\"\\t=1+1');document.getElementById('cell').dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}))}"); ok('paste from another app', 'L16, 2,500' in a.val('L16') and 'a"b' in a.val('K17') and 'L17, 2' in a.val('L17'), [a.val('L16'), a.val('K17'), a.val('L17')])
    a.go('K12'); K.type('10'); K.press('Enter'); K.type('20'); K.press('Enter'); a.go('K12:K13'); P.wait_for_timeout(200); g = P.evaluate("()=>{const c=document.getElementById('k2').style;return [parseFloat(c.left),parseFloat(c.top)]}"); P.mouse.move(bx['x'] + g[0], bx['y'] + g[1]); P.mouse.down(); P.mouse.move(bx['x'] + g[0] - 10, bx['y'] + g[1] + 50, steps=5); P.mouse.up(); ok('dragging the corner continues a series', 'K15, 40' in a.val('K15'), a.val('K15'))
    for _ in range(3): K.press(MOD + '+z')
    ok('undo', 'K15' in a.val('K15') and '40' not in a.val('K15'), a.val('K15')); K.press(MOD + '+y'); K.press(MOD + '+y'); K.press(MOD + '+y'); ok('redo', '40' in a.val('K15'), a.val('K15'))
    a.go('B2'); K.press(MOD + '+b'); ok('bold shows on the button', P.get_attribute('[aria-label=Bold]', 'aria-pressed') == 'true'); a.go('6:6'); P.mouse.click(bx['x'] + 20, bx['y'] + 26 + 32 + 20 * 4 + 10, button='right'); P.click('.menu button:has-text("Insert row above")'); ok('insert a row', 'B7' in a.val('B7') and 'Rep 5' in a.val('B7') and '=SUM(E2:E22)' in a.val('E24'), [a.val('B7'), a.val('E24')])
    a.go('C5'); P.click('[aria-label=Sort]'); P.click('.menu button:has-text("Largest")'); ok('sort', 'Sorted rows 2 to' in a.toast(), a.toast()); ok('the largest comes first', ', 50' in a.val('C2'), a.val('C2'))
    P.click('[aria-label="Find and replace"]'); P.fill('#f-q', 'Rep 1'); ok('find counts', 'of 11' in P.inner_text('#find'), P.inner_text('#find')); P.fill('#f-r', 'Agent 1'); P.click('#find button:has-text("All")'); ok('replace', '11 cells' in a.toast(), a.toast()); P.click('#find [aria-label=Close]')
    P.click('#stabs button:has-text("Stock list")'); P.click('#stabs button:has-text("Stock list")'); P.click('.menu button:has-text("Rename")'); P.fill('#n-name', 'Parts'); P.click('dialog button.go'); P.wait_for_selector('dialog', state='detached'); P.click('#stabs button:has-text("Summary")'); ok('formulas follow a renamed sheet', 'Parts!C2:C9' in a.val('A2'), a.val('A2'))
    P.click('#addsheet'); K.type('2/3/2027'); K.press('Enter'); ok('dates are read day first', '02/03/2027' in a.val('A1'), a.val('A1')); a.type('A2', '=EDATE(A1,1)'); ok('dates work in formulas', '02/04/2027' in a.val('A2'), a.val('A2')); a.type('A3', '0412345678'); ok('leading zeros are kept', '0412345678' in a.val('A3')); P.wait_for_timeout(2200); ok('the draft is saved', 'Draft encrypted' in P.inner_text('#saved'), P.inner_text('#saved'))
    raw = P.evaluate("""()=>new Promise(r=>{const q=indexedDB.open('postern-sheets');q.onsuccess=()=>{const t=q.result.transaction('r').objectStore('r'),a=t.getAll(),k=t.getAllKeys();a.onsuccess=()=>k.onsuccess=()=>{let s='';for(const v of a.result)s+=v instanceof Uint8Array?new TextDecoder('latin1').decode(v):JSON.stringify(v);r([k.result.length,s])}}})""")
    ok('nothing readable is stored', raw[0] >= 4 and not re.search(r'Rep 1|Agent|Parts|worksheet|PK\x03\x04|Ana, laptop', raw[1]))

    # --- seal, send, open ---
    s1 = seal(a, ['Ben'], TMP + 'v1.json', 'First cut'); f = open(s1).read(); ok('the sealed file shows no content', not re.search('Agent|Sales|First cut|rich', f)); x = P.inner_text('dialog') if P.locator('dialog').count() else ''
    B.tab('Workbooks'); B.open(s1); B.p.wait_for_selector('dialog'); ok('an unknown author is not opened', 'not enrolled' in B.p.inner_text('dialog h2')); B.p.fill('#e-label', 'Ana'); B.p.fill('#e-fp', fa); B.p.click('dialog button.go'); B.p.wait_for_selector('#edit:not([hidden])', timeout=20000); B.p.wait_for_timeout(600); ok('verified and opened', 'Verified' in B.toast(), B.toast()); B.p.click('#stabs button:has-text("Sales")'); ok('Ben sees the figures', ', 50' in B.val('C2'), B.val('C2'))
    B.type('D3', '99'); B.type('B3', 'Swapped'); enrol_back = None; s2 = seal(B, ['Ana'], TMP + 'v2.json', 'Checked'); a.back(); a.open(s2); P.wait_for_selector('.diffs', timeout=20000); P.wait_for_timeout(400); d = P.inner_text('#panel'); a.shot('diff'); ok('Ana sees which cells Ben changed', 'Sales D3' in d and '99' in d and 'Swapped' in d and 'Ben' in d, d[:400])
    P.click('#panel .tabs button:has-text("Versions")'); P.locator('.ver').first.locator('text=Verify').click(); P.wait_for_timeout(300); ok('a version verifies', 'Valid. Signature' in P.inner_text('.ver'), P.inner_text('.ver')[:300])

    # --- attacks ---
    a.back(); j = json.loads(f)
    def refuse(name, change, want):
        k = json.loads(open(s2).read()); change(k); open(TMP + 'bad.json', 'w').write(json.dumps(k, separators=(',', ':'), ensure_ascii=False)); a.open(TMP + 'bad.json'); P.wait_for_timeout(500); ok(name, want in a.toast() and P.locator('#edit').is_hidden(), a.toast())
    flip = lambda s, i: s[:i] + ('A' if s[i] != 'A' else 'B') + s[i + 1:]
    refuse('altered cells are refused', lambda k: k.update(ct=flip(k['ct'], 900)), 'content was altered'); refuse('an altered recipient list is refused', lambda k: k['m']['to'].pop(), 'manifest was altered'); refuse('an altered key log is refused', lambda k: k.update(kel=flip(k['kel'], k['kel'].index('-AAB') + 30)), 'signature is not valid')
    a.tab('People'); P.click('button:has-text("Revoke")'); a.tab('Workbooks'); a.open(s2); P.wait_for_timeout(500); ok('files from a revoked person are refused', 'revoked' in a.toast(), a.toast()); a.tab('People'); P.click('button:has-text("Reinstate")')

    # --- rotation, backup, fork ---
    bk = a.save(lambda: (a.tab('This device'), P.click('text=Save a backup')), TMP + 'backup.json'); P.wait_for_timeout(300); P.click('text=Rotate keys'); P.click('dialog button.go'); P.wait_for_timeout(800); a.tab('Workbooks'); P.locator('.item .open').first.click(); P.wait_for_selector('#edit:not([hidden])'); a.type('A1', 'After rotation') if P.inner_text('#where') else None; K.press('Escape'); a.p.click('#stabs button:has-text("Summary")'); a.type('C1', '7'); s3 = seal(a, ['Ben'], TMP + 'v3.json', 'New keys')
    B.back(); B.open(s3); B.p.wait_for_selector('#edit:not([hidden])', timeout=20000); B.p.wait_for_timeout(700); ok('Ben accepts the rotated key', 'Verified' in B.toast() or 'rotated' in B.toast(), B.toast()); B.back()
    C = Person(b, 'copy'); C.p.click('text=Restore from a backup'); C.p.set_input_files('#g-file', bk); C.p.fill('#g-pass', PASS); C.p.click('button:has-text("Restore")'); C.p.wait_for_selector('#home:not([hidden])', timeout=90000); C.p.locator('.item .open').first.click(); C.p.wait_for_selector('#edit:not([hidden])'); C.p.wait_for_timeout(300); C.p.click('#stabs button:has-text("Summary")'); C.type('C2', '8'); s4 = seal(C, ['Ben'], TMP + 'v4.json', 'forked'); B.open(s4); B.p.wait_for_timeout(600); ok('two histories for one identity are refused', 'conflicts' in B.toast(), B.toast())

    # --- lock, export, CSV ---
    a.p.wait_for_timeout(1800); out = a.save(lambda: (P.click('#panel .tabs button:has-text("Share")') if P.locator('#panel').is_visible() else (P.click('#side'), P.click('#panel .tabs button:has-text("Share")')), P.click('text=Export .xlsx')), TMP + 'out.xlsx'); w = openpyxl.load_workbook(out); ok('the exported file opens elsewhere', w['Summary']['C1'].value == 7 and w['Sales']['B3'].value == 'Swapped', w.sheetnames); ok('the share pane warns of hidden content', 'hidden sheet: Rates' in P.inner_text('#panel')); a.back()
    open(TMP + 'in.csv', 'w').write('Name,Phone,Sum\n"=cmd|\'/c calc\'!A0",0412000111,"1,200"\n=1+1,+61 2 5550 0100,-5\n'); a.open(TMP + 'in.csv'); P.wait_for_selector('#edit:not([hidden])'); P.wait_for_timeout(400); ok('formulas in a .csv arrive as text', 'formula' not in a.val('A2') and 'formula' not in a.val('A3') and '=1+1' in a.val('A3') and '1,200' in a.val('C2') and '0412000111' in a.val('B2'), [a.val('A2'), a.val('A3')]); a.back()
    P.click('#lock'); P.wait_for_selector('#g-pass'); ok('locking clears the page', not re.search('Swapped|Agent|Rep |Ben', P.evaluate("document.body.innerText+[...document.querySelectorAll('input,textarea')].map(e=>e.value).join()"))); P.fill('#g-pass', 'wrong wrong wrong 1'); P.click('button:has-text("Unlock")'); P.wait_for_selector('#gateform .err:not([hidden])', timeout=60000); ok('a wrong passphrase does not open it', 'does not open' in P.inner_text('#gateform .err')); a.unlock(); ok('the right one does', P.locator('.item').count() == 2)
    for p in (a, B, C): ok(p.name + ': no errors, no network', not p.err and not p.net, (p.err[:4], p.net[:3]))
    json.dump({'kel': json.loads(open(s3).read())['kel']}, open(TMP + 'kel.json', 'w'))
print(len(bad), 'failed', bad); sys.exit(1 if bad else 0)
