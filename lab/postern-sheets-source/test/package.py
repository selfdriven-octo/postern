# Fidelity of the file, removal of active content, structural edits, speed.
import zipfile, io, base64, openpyxl, subprocess, os, sys, time, re
from engine import Engine
bad = []
def ok(name, c, extra=''):
    print(('ok   ' if c else 'FAIL ') + name + (' ' + str(extra) if extra != '' else ''))
    if not c: bad.append(name)
def parts(b): z = zipfile.ZipFile(io.BytesIO(b)); return {n: z.read(n) for n in z.namelist()}
def lo(b, name):
    p = f'test/fx/lo/{name}.xlsx'; open(f'test/fx/{name}.xlsx', 'wb').write(b); os.makedirs('test/fx/lo', exist_ok=True)
    subprocess.run(['soffice', '--headless', '--convert-to', 'xlsx:Calc MS Excel 2007 XML', '--outdir', 'test/fx/lo', f'test/fx/{name}.xlsx'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
    return openpyxl.load_workbook(p, data_only=True)
VALS = "const vals=b=>Object.fromEntries(b.sheets.map(s=>[s.name,Object.fromEntries([...s.rows].flatMap(([r,w])=>[...w.cells].filter(([c,k])=>k.v!=null).map(([c,k])=>[Calc.a1(r,c),k.v instanceof Calc.XErr?k.v.code:k.v])))]));const ref=(b,s,a)=>{const x=Calc.readArea(a);return b.cell(b.sheetByName(s),x.a.r,x.a.c)};"
def agree(name, mine, wbk):
    n = d = 0
    for sh, cells in mine.items():
        for a, v in cells.items():
            w = wbk[sh][a].value; n += 1
            if hasattr(w, 'year'): continue
            if isinstance(v, (int, float)) and isinstance(w, (int, float)): same = abs(v - w) < 1e-7 * max(1, abs(v))
            else: same = v == w or (v == '' and w is None)
            if not same: d += 1; print('   ', sh, a, repr(v), repr(w)) if d < 8 else None
    ok(name, d == 0, f'{n} cells')
with Engine() as e:
    src = parts(open('test/fx/rich.xlsx', 'rb').read())
    r = e.run("const b=new Xlsx.Book(F[0]);const same=b.build()===F[0];b.enter(b.sheets[0],3,3,'99');return [same,to64(b.build()),b.report]", 'test/fx/rich.xlsx')
    ok('unedited workbook is returned as it came', r[0]); out = base64.b64decode(r[1]); new = parts(out)
    changed = sorted(n for n in src if src[n] != new.get(n)); print('    parts changed by one edit:', changed)
    a, b = src['xl/worksheets/sheet1.xml'].decode(), new['xl/worksheets/sheet1.xml'].decode(); cells = lambda s: dict(re.findall(r'(<c r="([A-Z]+\d+)".*?(?:</c>|/>))', s)) ; A = {k: v for v, k in re.findall(r'(<c r="([A-Z]+\d+)"(?:[^>]*/>|.*?</c>))', a)}; B = {k: v for v, k in re.findall(r'(<c r="([A-Z]+\d+)"(?:[^>]*/>|.*?</c>))', b)}
    diff = [k for k in A if A[k] != B.get(k) and '<f>' not in A[k]]; ok('only the edited cell’s XML changed', diff == ['C3'], diff)
    w = lo(out, 'edited'); mine = e.run(VALS + "return vals(new Xlsx.Book(F[0]))", 'test/fx/edited.xlsx'); agree('LibreOffice recalculates the same values', mine, w)
    src = parts(open('test/fx/lo/edited.xlsx', 'rb').read()); r = e.run("const b=new Xlsx.Book(F[0]);b.enter(b.sheets[0],3,2,'Zed');b.enter(b.sheets[0],3,3,'77');return to64(b.build())", 'test/fx/lo/edited.xlsx'); new = parts(base64.b64decode(r)); changed = sorted(n for n in src if src[n] != new.get(n)); ok('one edit leaves the other parts byte for byte', set(changed) == {'xl/charts/chart1.xml', 'xl/sharedStrings.xml', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet3.xml', 'xl/workbook.xml'} and set(new) == set(src), changed); ok('text that was replaced is not left in the file', b'>Rep 2<' in src['xl/sharedStrings.xml'] and b'>Rep 2<' not in b''.join(new.values()))
    x = openpyxl.load_workbook('test/fx/edited.xlsx'); ok('charts, pictures, rules, notes and table survive', len(x['Sales']._charts) == 1 and len(x['Sales']._images) == 1 and len(x['Sales'].conditional_formatting) == 3 and x['Sales']['B5'].comment.text == 'Check this figure' and 'Stock' in x['Stock list'].tables)

    r = e.run(VALS + """const b=new Xlsx.Book(F[0]),s=b.sheets[0],v0=JSON.stringify(vals(b));b.lines(s,'r',5,3);const v1=vals(b);const f1=[ref(b,'Sales','E26').f,ref(b,'Summary','A1').f,b.names[0].f];b.enter(s,6,3,'1000');b.enter(s,6,4,'2');b.enter(s,6,5,'=C6*D6');
      b.lines(s,'c',2,1);const f2=[ref(b,'Sales','F26').f,ref(b,'Summary','A5').f];b.lines(s,'r',2,-1);const dom=new XMLSerializer().serializeToString(s.dom);const mid=vals(b);b.rename(b.sheets[1],"Bob's stock");const f3=ref(b,'Summary','A2').f;const file=to64(b.build());for(let i=0;i<8;i++)b.undo();const back=JSON.stringify(vals(b))===v0;const f=ref(b,'Summary','A2').f;for(let i=0;i<8;i++)b.redo();const fwd=JSON.stringify(vals(b));return {f1,f2,f3,back,f,fwd:fwd===JSON.stringify(Object.fromEntries(Object.entries(mid).map(([k,v])=>[k==='Stock list'?"Bob's stock":k,v]))),file,notes:[...s.notes.keys()],merges:s.merges,cf:s.cf.map(c=>c.areas),links:s.links.map(l=>l.areas),art:s.art.map(a=>[a.label,a.from.r,a.from.c])}""", 'test/fx/rich.xlsx')
    print('   ', r['f1'], r['f2'], r['f3'], r['notes'], r['merges'], r['art'])
    ok('formulas follow inserted rows and columns', r['f1'] == ['SUM(E2:E24)', 'SUM(Sales!E2:E24)', 'Rates!$A$1'] and r['f2'][0] == 'SUM(F2:F24)' and r['f3'] == "SUM('Bob''s stock'!C2:C9)"); ok('notes move', r['notes'] == ['C7'])
    ok('undo returns every value', r['back']); ok('redo returns every value', r['fwd'])
    out = base64.b64decode(r['file']); w = lo(out, 'moved'); mine = e.run(VALS + "return vals(new Xlsx.Book(F[0]))", 'test/fx/moved.xlsx'); agree('after moves, LibreOffice agrees', mine, w)
    chart = [v.decode() for k, v in parts(out).items() if 'charts/chart' in k][0]; ok('the chart follows its data', "'Sales'!$D$2:$D$23" in chart or 'Sales!$D$2:$D$23' in chart, re.findall(r'<(?:c:)?f>(.*?)</', chart))

    r = e.run(VALS + """const b=new Xlsx.Book(F[0]);b.dropSheet(b.sheetByName('Sales'));const f=[ref(b,'Summary','A1').f,ref(b,'Summary','A1').v.code];b.dropSheet(b.sheetByName('Rates'));const n=b.addSheet(1,'New one');b.enter(n,1,1,'=1+1');b.moveSheet(n,-1);return [f,to64(b.build()),b.sheets.map(s=>s.name)]""", 'test/fx/rich.xlsx')
    out = base64.b64decode(r[1]); names = parts(out); ok('a deleted sheet takes its chart, picture and text with it', r[0] == ['SUM(#REF!)', '#REF!'] or r[0][1] == '#REF!', r[0]); ok('nothing of it is left', not any('chart' in n or 'media' in n or 'comment' in n for n in names) and b'Rep 8' not in b''.join(names.values()) and b'confidential' not in b''.join(names.values()), r[2]); w = openpyxl.load_workbook(io.BytesIO(out)); ok('openpyxl opens it', w.sheetnames == r[2]); lo(out, 'dropped')

    r = e.run("const b=new Xlsx.Book(F[0]),s=b.sheets[0];b.restyle(s,{r1:2,c1:1,r2:3,c2:2},{b:true,color:'C00000',fill:'FFF27A',h:'center',border:{b:'thin'}});b.restyle(s,{r1:1,c1:3,r2:Calc.ROWS,c2:3},{code:'0.00'});b.sort(s,{r1:2,c1:1,r2:21,c2:6},3,true);b.fill(s,{r1:23,c1:3,r2:23,c2:3},{r1:23,c1:3,r2:23,c2:4});return [to64(b.build({strip:true})),[2,3,21].map(r=>[b.cell(s,r,3).v,b.cell(s,r,5).f,b.cell(s,r,5).v]),b.cell(s,23,4).f]", 'test/fx/rich.xlsx')
    out = base64.b64decode(r[0]); w = openpyxl.load_workbook(io.BytesIO(out)); s = w['Sales']; print('   ', r[1], r[2]); ok('styles', s.column_dimensions['C'].width > 0 and s['C10'].number_format == '0.00'); allb = b''.join(parts(out).values()); ok('names of people are stripped on request', b'Secret Author' not in allb and b'Jane Auditor' not in allb); ok('sorted, formulas moved with rows', r[1][0][0] >= r[1][1][0] >= r[1][2][0] and r[1][0][1] == 'C2*D2'); lo(out, 'styled')

    r = e.run(VALS + "const b=new Xlsx.Book(F[0]);return [b.report,b.sheets.map(s=>s.name),vals(b).Summary,to64(b.build()),b.names.map(n=>[n.name,n.sheet&&n.sheet.name])]", 'test/fx/evil.xlsm')
    print('   ', [(x['what'], x['n']) for x in r[0]['removed']]); print('   ', r[4]); out = base64.b64decode(r[3]); p = parts(out); allb = b''.join(p.values())
    ok('macros, links, queries and call-out formulas are gone', not re.search(rb'evil|vbaProject|WEBSERVICE|IMPORTDATA|cmd\||\[1\]|macroEnabled|ddeLink|DSN=|orphan|Auto_Open', allb), re.findall(rb'.{20}(?:evil|WEBSERVICE|\[1\]|macroEnabled|Auto_Open).{20}', allb)[:3]); ok('their last values stay', all(r[2].get('A%d' % (20 + i)) == 'kept %d' % i for i in range(9)), r[2]); ok('sheet-scoped names still point at their sheet', ['_xlnm.Print_Area', 'Sales'] in r[4]); lo(out, 'cleaned'); r2 = e.run("return new Xlsx.Book(F[0]).report.removed", 'test/fx/cleaned.xlsx'); ok('nothing left to remove the second time', r2 == [], r2)
    r = e.run("const b=new Xlsx.Book(F[0]);return [b.report.removed,to64(b.build()),b.sheets[0].pivots.length,b.sheets[0].art.length]", 'test/fx/rare.xlsx'); p = parts(base64.b64decode(r[1])); allb = b''.join(p.values()); print('   ', [(x['what'], x['n']) for x in r[0]])
    ok('Power Query, queries, ActiveX, add-ins, macro buttons and outside pivots are gone', not re.search(rb'evil|e\x00v\x00i\x00l|Evil|DataMashup|activeX|webextension|queryTable|pivotC|<controls', allb), re.findall(rb'.{0,40}(?:evil|Evil|activeX|webextension|queryTable|pivotC|<controls).{0,30}', allb)[:4]); ok('the picture and chart stay', r[3] == 2 and any('media/' in n for n in p)); lo(base64.b64decode(r[1]), 'rareout')
    for f, why in (('dtd', 'DTD'), ('bomb', 'unpacks')):
        m = e.run("try{new Xlsx.Book(F[0]);return 'opened'}catch(e){return e.message}", f'test/fx/{f}.xlsx'); ok(f + ' refused', why in m, m)
    m = e.run(VALS + "return vals(new Xlsx.Book(F[0])).Sales.A1", 'test/fx/odd.xlsx'); ok('cells hidden in XML comments are ignored', m == 'Region', m)

    r = e.run(VALS + '''const b=new Xlsx.Book(Xlsx.blank('First & last')),s=b.sheets[0],E=(r,c,t)=>b.enter(s,r,c,t);
      [['Item','Qty','Rate','Cost'],['Desk','4','$120.50'],['Chair','10','$45'],['Lamp','3','12.5%'],['  spaced  ','7','1/2/2027']].forEach((w,i)=>w.forEach((t,j)=>E(i+1,j+1,t)));E(2,4,'=B2*C2');b.fill(s,{r1:2,c1:4,r2:2,c2:4},{r1:2,c1:4,r2:4,c2:4});
      E(7,1,'=SUM(IF(B2:B5>3,B2:B5))');E(8,1,'=SUMIFS(B2:B5,A2:A5,"*a*")');E(9,1,'=TEXTJOIN("-",TRUE,A2:A4)');E(10,1,"'=not a formula");E(11,1,'line one\\nline two');E(12,1,'=IFERROR(1/0,"none")');E(13,1,'=TODAY()>1');E(14,1,'=1/0');
      const R=(r1,c1,r2,c2)=>({r1,c1,r2,c2});b.restyle(s,R(1,1,1,4),{b:true,i:true,u:true,strike:true,sz:14,name:'Arial',color:'FFFFFF',fill:'1B4D2B',h:'center',v:'center',wrap:true,border:{l:'thin',r:'thin',t:'medium',b:'double'}});b.restyle(s,R(1,3,Calc.ROWS,3),{fill:'FFF27A'});b.restyle(s,R(6,1,6,Calc.COLS),{b:true});b.merge(s,R(16,1,17,3));E(16,1,'Joined');b.freeze(s,1,1);b.width(s,2,3,120);b.height(s,2,2,30);b.width(s,6,6,0);b.height(s,20,21,0);
      const t=b.addSheet(1,"Bob's");b.enter(t,1,1,"='First & last'!D2*2");b.enter(t,2,1,'=SUM(A1:A1)');b.showSheet(b.addSheet(2,'Gone'),false);b.lines(s,'r',3,2);b.lines(s,'c',2,1);return [to64(b.build()),vals(b),b.cell(s,9,1).arr,b.source(s,12,1)]''')
    open('test/fx/made.xlsx', 'wb').write(base64.b64decode(r[0])); w = lo(base64.b64decode(r[0]), 'made'); print('   ', r[1]['First & last'].get('A9'), r[1]["Bob's"], r[2], r[3]); ok('an array formula is kept as one', r[2] == 'A9' and r[1]['First & last']['A9'] == 21); ok('text that looks like a formula stays text', r[3] == "'=not a formula"); r[1]['First & last'].pop('D5', 0); agree('a workbook made here agrees with LibreOffice', {k: v for k, v in r[1].items()}, w)
    t = e.run("""const T=[],t=n=>{const x=performance.now();T.push([n,Math.round(x-q)]);q=performance.now()};let q=performance.now();const b=new Xlsx.Book(F[0]);t('open 300,000 cells and work out 51,200 formulas');b.enter(b.sheets[0],50001,3,'5');t('edit last row');b.enter(b.sheets[0],2,3,'5');t('edit first row, 50,000 cells follow');const o=b.build({level:1});t('save');new Xlsx.Book(o);t('open again');b.lines(b.sheets[0],'r',10,1);t('insert a row');b.undo();t('undo it');return [T,to64(o),b.stale()]""", 'test/fx/big.xlsx')
    for n, ms in t[0]: print('    %6d ms  %s' % (ms, n))
    w = lo(base64.b64decode(t[1]), 'bigout'); mine = e.run("const b=new Xlsx.Book(F[0]);const s=b.sheets[1];return {Totals:Object.fromEntries([...s.rows].flatMap(([r,w])=>[...w.cells].map(([c,k])=>[Calc.a1(r,c),k.v]))),Ledger:Object.fromEntries([2,500,25000,50001].map(r=>['E'+r,b.cell(b.sheets[0],r,5).v]))}", 'test/fx/bigout.xlsx'); agree('the large workbook agrees with LibreOffice', mine, w); ok('nothing stale', t[2] == [], t[2])
    ok('no page errors', not e.errors, e.errors)
sys.exit(1 if bad else 0)
