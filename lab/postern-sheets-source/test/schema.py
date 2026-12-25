# Checks every part this app wrote against the ISO 29500 schema. Usage: schema.py <folder holding sml.xsd> files…
import sys, zipfile, os, re
from lxml import etree
D = sys.argv[1]; load = lambda n: etree.XMLSchema(etree.parse(os.path.join(D, n)))
S = {'main': load('sml.xsd'), 'chart': load('dml-chart.xsd'), 'draw': load('dml-spreadsheetDrawing.xsd')}
NS = {'http://schemas.openxmlformats.org/spreadsheetml/2006/main': 'main', 'http://schemas.openxmlformats.org/drawingml/2006/chart': 'chart', 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing': 'draw'}
MC = '{http://schemas.openxmlformats.org/markup-compatibility/2006}'; bad = 0
for f in sys.argv[2:]:
    z = zipfile.ZipFile(f); n = 0; es = []
    for p in z.namelist():
        if not p.endswith('.xml'): continue
        t = etree.fromstring(z.read(p)); k = NS.get(etree.QName(t).namespace)
        if not k: continue
        # The schema leaves out xml:space on text, which Excel itself writes.
        ig = ['http://www.w3.org/XML/1998/namespace'] + [t.nsmap.get(x) for x in t.get(MC + 'Ignorable', '').split()] + [MC[1:-1]]                    # extensions a reader may ignore
        for e in list(t.iter()):
            for a in list(e.attrib):
                if etree.QName(a).namespace in ig: del e.attrib[a]
            if isinstance(e.tag, str) and etree.QName(e).namespace in ig and e.getparent() is not None: e.getparent().remove(e)
        n += 1
        if not S[k].validate(etree.fromstring(etree.tostring(t))): es += [(p, x.line, re.sub(r'\{[^}]*\}', '', x.message)[:230]) for x in list(S[k].error_log)[:4]]
    print(os.path.basename(f), n, 'parts', 'valid' if not es else ''); [print('   ', *e) for e in es]; bad += len(es)
sys.exit(1 if bad else 0)
