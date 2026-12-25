# Every function, worked out here and by LibreOffice, must agree.
import openpyxl, subprocess, os, sys, datetime, json
from engine import Engine
os.makedirs('test/fx', exist_ok=True)
wb = openpyxl.Workbook(); d = wb.active; d.title = 'Data'
rows = [('Item','Qty','Price','Date','Region','Flag'),('Apple',3,1.25,datetime.date(2024,1,31),'North',True),('Banana',12,0.5,datetime.date(2024,2,29),'South',False),('cherry',7,3.1,datetime.date(2024,3,15),'North',True),('Date',None,4.75,datetime.date(2023,12,1),'East',False),('apple pie',5,12.4,datetime.date(2025,7,4),'North',True),('Fig',-2,2.2,datetime.date(2024,11,30),'South',True),('Grape',12,0.1,datetime.date(2022,2,28),'East',False),('A*c',9,7.77,datetime.date(2024,6,30),'West',True)]
for r in rows: d.append(r)
d['H1']='k'; d['I1']='v'
for i,(k,v) in enumerate([(0,'zero'),(10,'ten'),(20,'twenty'),(30,'thirty'),(40,'forty')]): d.cell(2+i,8,k); d.cell(2+i,9,v)
for i,v in enumerate([-1000,200,250,300,350,400]): d.cell(2+i,11,v); d.cell(2+i,12,datetime.date(2024,1,1)+datetime.timedelta(days=97*i))
for i,v in enumerate([2.5,3.7,4.1,5.9,7.2,8.8,9.4]): d.cell(2+i,14,v); d.cell(2+i,15,v*1.7+(-1)**i*.6)
d['Q1']='5'; d['Q2']='abc'; d['Q3']=True; d['Q5']=0; d['Q6']='=1/0'; d['Q7']='=NA()'; d['Q8']='=""'
f = """SUM(Data!B2:B9) SUM(Data!B2:B9,5,"3",TRUE) SUM(Data!Q1:Q5) SUM(Data!B:B) AVERAGE(Data!B2:B9) AVERAGE(Data!Q1:Q5) COUNT(Data!A1:F9) COUNT(Data!Q1:Q8) COUNTA(Data!A1:F9) COUNTA(Data!Q1:Q8) COUNTBLANK(Data!A1:F9) COUNTBLANK(Data!Q1:Q9) MAX(Data!B2:B9) MIN(Data!B2:B9) MAXA(Data!Q1:Q5) MINA(Data!Q1:Q5) AVERAGEA(Data!Q1:Q5) MEDIAN(Data!B2:B9) MODE(Data!B2:B9) STDEV(Data!B2:B9) STDEVP(Data!B2:B9) VAR(Data!B2:B9) VARP(Data!B2:B9) PRODUCT(Data!B2:B4) SUMSQ(Data!B2:B4) DEVSQ(Data!B2:B9) AVEDEV(Data!B2:B9) GEOMEAN(Data!C2:C9) HARMEAN(Data!C2:C9)
LARGE(Data!B2:B9,2) SMALL(Data!B2:B9,3) LARGE(Data!B2:B9,20) SUM(LARGE(Data!B2:B9,{1,2,3})) RANK(7,Data!B2:B9) RANK(7,Data!B2:B9,1) RANK(99,Data!B2:B9) PERCENTILE(Data!B2:B9,0.3) PERCENTILE.EXC(Data!C2:C9,0.3) QUARTILE(Data!B2:B9,1) QUARTILE.EXC(Data!C2:C9,3) PERCENTRANK(Data!C2:C9,2.2) RANK.AVG(12,Data!B2:B9)
CORREL(Data!N2:N8,Data!O2:O8) RSQ(Data!O2:O8,Data!N2:N8) SLOPE(Data!O2:O8,Data!N2:N8) INTERCEPT(Data!O2:O8,Data!N2:N8) FORECAST(10,Data!O2:O8,Data!N2:N8) COVAR(Data!N2:N8,Data!O2:O8) COVARIANCE.S(Data!N2:N8,Data!O2:O8) NORMSDIST(1.3) NORMSDIST(-6) NORMSINV(0.9) NORMSINV(0.001) NORMDIST(5,4,2,TRUE) NORMDIST(5,4,2,FALSE) NORMINV(0.3,4,2) STANDARDIZE(5,3,2)
SUMIF(Data!E2:E9,"North",Data!B2:B9) SUMIF(Data!B2:B9,">5") SUMIF(Data!A2:A9,"a*",Data!C2:C9) SUMIF(Data!A2:A9,"A~*c",Data!C2:C9) SUMIF(Data!A2:A9,"????",Data!C2:C9) SUMIF(Data!E2:E9,"<>North",Data!B2:B9) SUMIFS(Data!C2:C9,Data!E2:E9,"North",Data!B2:B9,">=5") COUNTIF(Data!B2:B9,12) COUNTIF(Data!B2:B9,"<=5") COUNTIF(Data!A2:A9,"*e") COUNTIF(Data!B2:B9,"<>12") COUNTIF(Data!F2:F9,TRUE) COUNTIF(Data!A2:A9,">c") COUNTIFS(Data!E2:E9,"North",Data!F2:F9,TRUE) AVERAGEIF(Data!E2:E9,"East",Data!C2:C9) AVERAGEIFS(Data!C2:C9,Data!B2:B9,">0",Data!E2:E9,"South") AVERAGEIF(Data!E2:E9,"Nope",Data!C2:C9) MAXIFS(Data!C2:C9,Data!E2:E9,"North") MINIFS(Data!C2:C9,Data!E2:E9,"North") COUNTIF(Data!D2:D9,">="&DATE(2024,3,1)) COUNTIF(Data!Q1:Q8,"abc") SUM(COUNTIF(Data!E2:E9,{"North","South"}))
SUMPRODUCT(Data!B2:B9,Data!C2:C9) SUMPRODUCT((Data!E2:E9="North")*(Data!B2:B9>4)*Data!C2:C9) SUMPRODUCT(--(Data!B2:B9>5)) SUBTOTAL(9,Data!B2:B9) SUBTOTAL(1,Data!B2:B9) SUBTOTAL(103,Data!A2:A9) AGGREGATE(9,6,Data!Q1:Q8) AGGREGATE(14,6,Data!B2:B9,2)
ABS(-3.2) INT(-3.2) INT(3.999) TRUNC(-3.78,1) SIGN(-4) SQRT(2) SQRT(-1) EXP(1) LN(10) LN(0) LOG(8,2) LOG(100) LOG10(1000) PI() SIN(1) COS(1) TAN(1) ASIN(0.5) ACOS(0.5) ATAN(1) ATAN2(1,2) SINH(1) DEGREES(PI()) RADIANS(180) ROUND(2.345,2) ROUND(-2.5,0) ROUND(1234.5,-2) ROUND(1.005,2) ROUNDUP(2.341,2) ROUNDUP(-2.341,1) ROUNDDOWN(2.349,2) MROUND(10,3) MROUND(-10,-3) CEILING(4.3,0.5) CEILING(-4.3,-2) FLOOR(4.7,0.5) CEILING.MATH(-4.3,2) FLOOR.MATH(-4.3,2) FLOOR.MATH(4.7) MOD(10,3) MOD(-10,3) MOD(10,-3) MOD(5.5,1.1) MOD(1,0) QUOTIENT(-7,2) POWER(2,10) 2^0.5 0^0 EVEN(3.1) EVEN(-3.1) ODD(2.1) ODD(0) ODD(-2) FACT(6) FACTDOUBLE(7) COMBIN(10,3) PERMUT(10,3) GCD(24,36,60) LCM(4,6,10) BASE(255,16) BASE(5,2,8) DECIMAL("FF",16) SUM(MMULT({1,2;3,4},{5,6;7,8}))
1+2*3 -2^2 (1+2)*3 2^3^2 10% 50%*200 1/3 1/0 5-5.1+0.1 0.1+0.2=0.3 0.1+0.2-0.3 "a"&1&TRUE "5"+3 "abc"+1 1=1 "A"="a" "a"<"b" 1<"a" "a"<TRUE 3>=3 3<>4 --"12.5" +5 -(-5) 1E3+1 1.5e-3*2 {1,2,3}+0 1&"" 0.000001&"" 1234567890123&"" 1E+20&"" 1/3&"" -0.5&""
IF(1>2,"y","n") IF(0,1) IF(TRUE,,5) IF("x"="x",1/0,2) IFERROR(1/0,"err") IFERROR(5,"err") IFNA(NA(),"na") IFNA(1/0,"na") IFS(FALSE,1,TRUE,2) IFS(FALSE,1) SWITCH(3,1,"a",3,"c","z") SWITCH(9,1,"a","z") CHOOSE(2,"a","b","c") CHOOSE(5,"a") AND(TRUE,1,Data!F2) AND(Data!F2:F9) OR(Data!F2:F9) OR(FALSE,0) XOR(TRUE,TRUE,TRUE) NOT(0) SUM(IF({1,0,1},{10,20,30},0)) LET(x,5,y,x*2,x+y)
ISBLANK(Data!B5) ISBLANK(Data!Q8) ISNUMBER(Data!B2) ISNUMBER("5") ISTEXT(Data!A2) ISLOGICAL(Data!F2) ISERROR(Data!Q6) ISERR(Data!Q7) ISNA(Data!Q7) ISNONTEXT(5) ISEVEN(4) ISODD(4) ERROR.TYPE(Data!Q6) TYPE("a") N(TRUE) N("a") T("a") T(5) ISFORMULA(Data!Q6) ISREF(A1)
VLOOKUP(20,Data!H2:I6,2,FALSE) VLOOKUP(25,Data!H2:I6,2) VLOOKUP(25,Data!H2:I6,2,FALSE) VLOOKUP("CHERRY",Data!A2:C9,3,FALSE) VLOOKUP("app*",Data!A2:C9,2,FALSE) VLOOKUP(20,Data!H2:I6,3,FALSE) VLOOKUP(-5,Data!H2:I6,2) HLOOKUP("Price",Data!A1:F9,4,FALSE) MATCH(30,Data!H2:H6,0) MATCH(35,Data!H2:H6) MATCH(35,Data!H2:H6,0) MATCH("Fig",Data!A2:A9,0) INDEX(Data!A2:C9,3,2) INDEX(Data!A2:A9,4) INDEX(Data!A2:C9,99,1) SUM(INDEX(Data!A2:C9,0,2)) INDEX(Data!C2:C9,MATCH("Fig",Data!A2:A9,0)) SUM(Data!B2:INDEX(Data!B2:B9,3)) LOOKUP(25,Data!H2:H6,Data!I2:I6) LOOKUP(2,1/(Data!E2:E9="North"),Data!A2:A9) XLOOKUP(20,Data!H2:H6,Data!I2:I6) XLOOKUP(21,Data!H2:H6,Data!I2:I6,"none") XLOOKUP(21,Data!H2:H6,Data!I2:I6,,-1) XLOOKUP(21,Data!H2:H6,Data!I2:I6,,1) XMATCH(30,Data!H2:H6) SUM(OFFSET(Data!B2,1,0,3,1)) SUM(OFFSET(Data!B2:B4,0,1)) INDIRECT("Data!C"&4) SUM(INDIRECT("Data!B2:B4")) INDIRECT("zz!!") ROW(Data!B7) COLUMN(Data!D1) ROWS(Data!A1:C9) COLUMNS(Data!A1:C9) ADDRESS(3,4) ADDRESS(3,4,4) ADDRESS(3,4,1,TRUE,"My Sheet") SUM(FILTER(Data!C2:C9,Data!E2:E9="North")) COUNTA(UNIQUE(Data!E2:E9)) TEXTJOIN("|",TRUE,SORT(Data!A2:A9)) TEXTJOIN(",",TRUE,UNIQUE(Data!E2:E9)) SUM(SEQUENCE(4,2,1,3)) TEXTJOIN("|",TRUE,SORTBY(Data!A2:A9,Data!C2:C9,-1)) INDEX(TRANSPOSE(Data!A2:C4),2,3)
CONCATENATE("a",1,TRUE) CONCAT(Data!A2:A4) TEXTJOIN("-",FALSE,Data!B2:B6) LEFT("hello",2) LEFT("hello") RIGHT("hello",3) MID("hello",2,3) MID("hello",9,3) LEN("hello world") FIND("l","hello") FIND("L","hello") SEARCH("L","hello") SEARCH("l?o","hello") SUBSTITUTE("a-b-c","-","+") SUBSTITUTE("a-b-c","-","+",2) REPLACE("abcdef",2,3,"X") UPPER("aBc") LOWER("aBc") PROPER("hello wORLD o'neil") TRIM("__a___b__") CLEAN("a"&CHAR(7)&"b") EXACT("a","A") REPT("ab",3) CHAR(65) CODE("A") UNICHAR(8364) UNICODE("a") VALUE("1,234.5") VALUE("12%") NUMBERVALUE("1.234,5",",",".") FIXED(1234.567,1) FIXED(1234.567,0,TRUE) DOLLAR(1234.567) DOLLAR(-5,1) TEXTBEFORE("a-b-c","-") TEXTAFTER("a-b-c","-",2) ENCODEURL("a_b&c")
TEXT(1234.567,"#,##0.00") TEXT(0.256,"0.0%") TEXT(45000,"yyyy-mm-dd") TEXT(45000,"dddd,_d_mmmm_yyyy") TEXT(0.75,"h:mm_AM/PM") TEXT(-5,"0;(0)") TEXT(5,"000") TEXT(1.5,"#_?/?") TEXT(45000.5,"d/m/yy_h:mm") TEXT(1234,"0.00E+00") TEXT("abc","@@") TEXT(1.26,"[h]:mm") TEXT(12345678,"#,##0,") TEXT(5,"General")
DATE(2024,2,29) DATE(2024,14,1) DATE(2023,2,31) DATE(2024,1,0) DATE(1900,1,1) DATE(1900,3,1) YEAR(45000) MONTH(45000) DAY(45000) HOUR(0.75) MINUTE(0.7604) SECOND(0.76045) TIME(14,30,15) WEEKDAY(45000) WEEKDAY(45000,2) WEEKDAY(45000,3) WEEKNUM(45000) WEEKNUM(45000,2) WEEKNUM(DATE(2021,1,3),21) ISOWEEKNUM(DATE(2021,1,3)) EDATE(DATE(2024,1,31),1) EDATE(DATE(2024,3,31),-1) EOMONTH(DATE(2024,1,15),0) EOMONTH(DATE(2024,1,15),-2) DAYS(DATE(2024,3,1),DATE(2024,2,1)) DAYS360(DATE(2024,1,31),DATE(2024,3,31)) DAYS360(DATE(2024,2,29),DATE(2024,8,31)) DATEDIF(DATE(2020,2,15),DATE(2024,1,10),"Y") DATEDIF(DATE(2020,2,15),DATE(2024,1,10),"M") DATEDIF(DATE(2020,2,15),DATE(2024,1,10),"D") DATEDIF(DATE(2020,2,15),DATE(2024,1,10),"YM") DATEDIF(DATE(2020,2,15),DATE(2024,1,10),"YD") YEARFRAC(DATE(2024,1,1),DATE(2024,7,1)) YEARFRAC(DATE(2023,1,1),DATE(2024,7,1),1) YEARFRAC(DATE(2023,1,1),DATE(2024,7,1),2) YEARFRAC(DATE(2023,1,1),DATE(2024,7,1),3) YEARFRAC(DATE(2023,1,31),DATE(2024,7,31),4) NETWORKDAYS(DATE(2024,1,1),DATE(2024,3,31)) NETWORKDAYS(DATE(2024,1,1),DATE(2024,3,31),Data!D2:D4) NETWORKDAYS.INTL(DATE(2024,1,1),DATE(2024,3,31),7) NETWORKDAYS.INTL(DATE(2024,1,1),DATE(2024,3,31),"0000011") WORKDAY(DATE(2024,1,1),20) WORKDAY(DATE(2024,1,1),-5) WORKDAY(DATE(2024,1,26),3,Data!D2:D3) WORKDAY.INTL(DATE(2024,1,1),10,11) DATEVALUE("2024-03-15") TIMEVALUE("14:30")
PMT(0.05/12,360,-300000) PMT(0,10,-1000) PMT(0.01,12,-1000,100,1) PV(0.05,10,-100) PV(0.05,10,-100,50,1) FV(0.05,10,-100) FV(0.05,10,-100,-1000,1) NPER(0.01,-100,1000) RATE(12,-90,1000) IPMT(0.01,3,12,-1000) PPMT(0.01,3,12,-1000) IPMT(0.01,3,12,-1000,0,1) CUMIPMT(0.01,12,1000,1,6,0) CUMPRINC(0.01,12,1000,1,6,0) NPV(0.1,Data!K2:K7) IRR(Data!K2:K7) MIRR(Data!K2:K7,0.1,0.12) XNPV(0.1,Data!K2:K7,Data!L2:L7) XIRR(Data!K2:K7,Data!L2:L7) SLN(1000,100,5) SYD(1000,100,5,2) DDB(1000,100,5,2) DDB(1000,100,5,5) DB(1000,100,5,2) DB(1000,100,5,6,6) EFFECT(0.05,12) NOMINAL(0.05,12) RRI(5,100,150)"""
def tok(line):
    out=[];cur='';dep=0;q=False
    for ch in line:
        if ch=='"': q=not q
        if ch in '({' and not q: dep+=1
        if ch in ')}' and not q: dep-=1
        if ch==' ' and not q and dep==0:
            if cur: out.append(cur)
            cur=''
        else: cur+=ch
    return out+([cur] if cur else [])
fs=[x.replace('_',' ') if x.startswith('TEXT(') or x.startswith('TRIM') else x for l in f.split('\n') for x in tok(l)]
NEW='IFNA IFS SWITCH XOR LET CONCAT TEXTJOIN MAXIFS MINIFS XLOOKUP XMATCH UNIQUE SEQUENCE SORTBY TEXTBEFORE TEXTAFTER DAYS ISOWEEKNUM ISFORMULA NUMBERVALUE UNICHAR UNICODE ENCODEURL BASE DECIMAL RRI CEILING.MATH FLOOR.MATH RANK.AVG PERCENTILE.EXC QUARTILE.EXC COVARIANCE.S'.split()
import re
def store(x):
    x=re.sub(r'(?<![\w.])('+'|'.join(re.escape(n) for n in NEW)+r')\(',r'_xlfn.\1(',x); x=re.sub(r'(?<![\w.])(FILTER|SORT)\(',r'_xlfn._xlws.\1(',x)
    if 'LET(' in x: x=re.sub(r'(?<![\w.])([xy])(?![\w(])',r'_xlpm.\1',x)
    return x
s=wb.create_sheet('F')
for i,x in enumerate(fs): s.cell(i+1,1,'='+store(x))
wb.save('test/fx/formulas.xlsx')
subprocess.run(['soffice','--headless','--convert-to','xlsx:Calc MS Excel 2007 XML','--outdir','test/fx/lo','test/fx/formulas.xlsx'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=True)
lo=openpyxl.load_workbook('test/fx/lo/formulas.xlsx',data_only=True)['F']
def norm(v):
    if isinstance(v,(datetime.datetime,datetime.date)): v=(v-datetime.datetime(1899,12,30)).total_seconds()/86400
    if isinstance(v,datetime.time): v=(v.hour*3600+v.minute*60+v.second)/86400
    if isinstance(v,datetime.timedelta): v=v.total_seconds()/86400
    return v
with Engine() as e:
    got=e.run("const b=new Xlsx.Book(F[0]),s=b.sheetByName('F');return [...s.rows].map(([r,w])=>{const k=w.cells.get(1);return [r,k.v instanceof Calc.XErr?k.v.code:k.v,k.stale||null]})",'test/fx/formulas.xlsx')
    assert not e.errors, e.errors
# Where LibreOffice differs from Excel (or lacks the function), the answer Excel documents.
EXCEL={'SUM(Data!B2:B9,5,"3",TRUE)':55,'SUM(Data!Q1:Q5)':0,'AVERAGE(Data!Q1:Q5)':0,'COUNT(Data!A1:F9)':23,'COUNT(Data!Q1:Q8)':1,'LARGE(Data!B2:B9,20)':'#NUM!','PERCENTRANK(Data!C2:C9,2.2)':0.428,'AGGREGATE(9,6,Data!Q1:Q8)':0,'AGGREGATE(14,6,Data!B2:B9,2)':12,'SQRT(-1)':'#NUM!','LN(0)':'#NUM!','0^0':'#NUM!','"a"&1&TRUE':'a1TRUE','"a"<TRUE':True,'1E+20&""':'100000000000000000000','LET(x,5,y,x*2,x+y)':15,'VLOOKUP(20,Data!H2:I6,3,FALSE)':'#REF!','XLOOKUP(20,Data!H2:H6,Data!I2:I6)':'twenty','XLOOKUP(21,Data!H2:H6,Data!I2:I6,"none")':'none','XLOOKUP(21,Data!H2:H6,Data!I2:I6,,-1)':'twenty','XLOOKUP(21,Data!H2:H6,Data!I2:I6,,1)':'thirty','XMATCH(30,Data!H2:H6)':4,'SUM(FILTER(Data!C2:C9,Data!E2:E9="North"))':16.75,'COUNTA(UNIQUE(Data!E2:E9))':4,'TEXTJOIN("|",TRUE,SORT(Data!A2:A9))':'A*c|Apple|apple pie|Banana|cherry|Date|Fig|Grape','TEXTJOIN(",",TRUE,UNIQUE(Data!E2:E9))':'North,South,East,West','SUM(SEQUENCE(4,2,1,3))':92,'TEXTJOIN("|",TRUE,SORTBY(Data!A2:A9,Data!C2:C9,-1))':'apple pie|A*c|Date|cherry|Fig|Apple|Banana|Grape','CONCATENATE("a",1,TRUE)':'a1TRUE','TEXTBEFORE("a-b-c","-")':'a','TEXTAFTER("a-b-c","-",2)':'c','DATE(1900,1,1)':1}
G={r:(v,st) for r,v,st in got}; bad=0; un=0
for i,x in enumerate(fs):
    v,st=G[i+1]; w=EXCEL.get(x,norm(lo.cell(i+1,1).value))
    if st: un+=1; print('UNSUPPORTED',x,st); continue
    if w is None: w=''
    if isinstance(v,bool) or isinstance(w,bool): ok=v==w
    elif isinstance(v,(int,float)) and isinstance(w,(int,float)): ok=abs(v-w)<=1e-9*max(1,abs(v),abs(w))
    else: ok=v==w
    if not ok: bad+=1; print('DIFF',x,'here',repr(v),'LibreOffice',repr(w))
print(len(fs),'formulas,',bad,'different,',un,'unsupported'); sys.exit(1 if bad or un else 0)
