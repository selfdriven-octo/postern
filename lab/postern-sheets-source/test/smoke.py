# Every button and menu entry once, with the mouse, watching for errors.
import sys
from app import *
bad = []
def ok(n, c, x=''):
    print(('ok   ' if c else 'FAIL ') + n + (' ' + str(x) if x != '' and not c else ''))
    if not c: bad.append(n)
with sync_playwright() as pw:
    b = pw.chromium.launch(channel='chrome'); a = Person(b, 'Sam', (1500, 860)); a.create(); P = a.p; K = P.keyboard; P.click('text=Try a sample budget'); P.wait_for_selector('#edit:not([hidden])'); P.wait_for_timeout(500); bx = P.locator('#grid').bounding_box(); X, Y = bx['x'], bx['y']
    for name in ['Bold', 'Italic', 'Underline', 'Strikethrough', 'Align left', 'Align centre', 'Align right', 'Wrap text', 'More decimals', 'Fewer decimals']: a.go('B6:C8'); P.click(f'[aria-label="{name}"]')
    ok('format buttons', not a.err, a.err[:2]); K.press('Control+z')
    for name in ['Text colour', 'Fill colour']: a.go('H5:J6'); P.click(f'[aria-label="{name}"]'); P.click('.sw button >> nth=2')
    for i in range(6): a.go('H9:J11'); P.click('[aria-label="Borders"]'); P.click(f'.menu button >> nth={i}')
    for v in P.evaluate("[...document.getElementById('fmt').options].map(o=>o.value).filter(Boolean)"): a.go('D5'); P.select_option('#fmt', v); P.wait_for_timeout(20)
    P.select_option('#fmt', '"$"#,##0'  if False else '#,##0.00'); P.select_option('#font', 'Georgia'); P.select_option('#size', '16'); ok('formats, fonts and borders', not a.err, a.err[:2]); a.go('D5'); ok('the format list shows the cell’s format', P.evaluate("document.getElementById('fmt').value") == '#,##0.00')
    a.go('A17:C18'); P.click('[aria-label="Merge cells"]'); ok('merge', P.get_attribute('[aria-label="Merge cells"]', 'aria-pressed') == 'true'); P.click('[aria-label="Merge cells"]')
    P.mouse.dblclick(X + 60, Y + 26 + 36 + 20 * 3 + 30); P.wait_for_timeout(100); ok('double click opens a cell', P.evaluate("document.activeElement.id") == 'cell' and P.input_value('#cell') != '', P.input_value('#cell')); K.press('Escape')
    P.click('#fx'); K.press('End'); K.type(' x'); ok('the formula bar edits the same text', P.input_value('#cell') == P.input_value('#fx')); K.press('Enter'); P.wait_for_timeout(80); K.press('Control+z')
    a.go('A1'); w0 = P.evaluate("document.getElementById('plane').offsetWidth"); P.mouse.move(X + 46 + 149, Y + 12); P.mouse.down(); P.mouse.move(X + 46 + 229, Y + 12, steps=4); P.mouse.up(); P.wait_for_timeout(100); w = P.evaluate("document.getElementById('plane').offsetWidth"); P.mouse.dblclick(X + 46 + 229, Y + 12); P.wait_for_timeout(150); w2 = P.evaluate("document.getElementById('plane').offsetWidth"); ok('column edges drag, and double click fits', w == w0 + 80 and w2 not in (w0, w), [w0, w, w2])
    a.go('C5:E7'); P.click('[aria-label="Rows and columns"]'); n = P.locator('.menu button').count(); K.press('Escape'); names = []
    for i in range(n):
        a.go('C6:D7'); P.click('[aria-label="Rows and columns"]'); t = P.locator('.menu button').nth(i); names.append(t.inner_text()); t.click(); P.wait_for_timeout(60)
        if P.locator('dialog').count(): P.fill('#z-n', '80'); P.click('dialog button.go'); P.wait_for_selector('dialog', state='detached')
        K.press('Control+z'); P.wait_for_timeout(30)
    ok('rows and columns menu: ' + ', '.join(names), not a.err, a.err[:2]); ok('all undone', '=E13+E14' in a.val('E15'), a.val('E15'))
    P.click('[aria-label="Freeze panes"]'); P.click('.menu button >> nth=2'); P.click('[aria-label="Freeze panes"]'); P.click('.menu button:has-text("Unfreeze")'); a.go('E12'); P.click('[aria-label="Add up"]'); P.wait_for_timeout(80); ok('add up proposes the range above', P.input_value('#cell') == '=SUM(E5:E11)', P.input_value('#cell')); K.press('Escape'); a.go('C5:E11'); P.click('[aria-label="Add up"]'); ok('add up a block', '=SUM(D5:D11)' in a.val('D12'), a.val('D12')); K.press('Control+z'); ok('one undo takes back the whole block', all('empty' in a.val(c) for c in ('C12', 'D12', 'E12')))
    P.click('#addsheet'); a.type('A1', '=Budget!E15*2'); P.click('#stabs button:has-text("Budget")'); P.click('#stabs button:has-text("Budget")'); P.click('.menu button:has-text("Delete")'); P.click('dialog button.go'); P.wait_for_selector('dialog', state='detached'); ok('deleting a sheet breaks formulas visibly', '#REF!' in a.val('A1'), a.val('A1')); K.press('Control+z'); P.wait_for_timeout(100); P.click('#stabs button:has-text("Sheet1")'); ok('and undo brings both back', 'Budget!E15' in a.val('A1') and '#REF' not in a.val('A1'), a.val('A1'))
    for m in ['Move left', 'Move right', 'Hide']: P.click('#stabs [aria-selected=true]'); P.click(f'.menu button:has-text("{m}")'); P.wait_for_timeout(60)
    P.click('#stabs [aria-selected=true]'); P.click('.menu button:has-text("Unhide Sheet1")'); P.wait_for_timeout(60); ok('sheet menu', P.inner_text('#stabs [aria-selected=true]') == 'Sheet1' and not a.err, a.err[:2])
    P.click('#stabs button:has-text("Budget")'); a.go('A5'); K.press('Control+ArrowDown'); ok('Ctrl and an arrow jump to the edge', P.inner_text('#where') == 'A11', P.inner_text('#where')); K.press('Shift+Control+ArrowRight'); K.press('Control+a'); ok('select all', P.inner_text('#where') == 'All'); K.press('Control+b'); K.press('Control+z'); a.go('D5'); K.type('=E5'); K.press('F4'); ok('F4 pins a reference', P.input_value('#cell') == '=$E$5', P.input_value('#cell')); K.press('Escape'); [P.click('[aria-label="Larger"]') for _ in range(3)]; P.wait_for_timeout(100); a.shot('zoom'); P.click('#zoom .z')
    for t in ['Versions', 'Changes', 'Share', 'Checks']:
        if P.locator('#panel').is_hidden(): P.click('#side')
        P.click(f'#panel .tabs button:has-text("{t}")')
    a.go('A5'); K.type('half typed'); P.evaluate("document.getElementById('lock')"); P.click('#back'); P.wait_for_selector('#home:not([hidden])'); P.click('.item .open'); P.wait_for_selector('#edit:not([hidden])'); P.wait_for_timeout(300); P.click('#stabs button:has-text("Budget")'); ok('leaving a cell half typed keeps it', 'half typed' in a.val('A5'), a.val('A5')); ok('no errors, no network', not a.err and not a.net, a.err[:3])
print(len(bad), 'failed', bad); sys.exit(1 if bad else 0)
