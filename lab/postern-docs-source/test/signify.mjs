import fs from 'fs'
import signify from 'signify-ts'
const { ready, Verfer, Siger, Serder, Diger, MtrDex } = signify
await ready()
const s=fs.readFileSync('test/fx/kel.cesr','utf8'); const b=Buffer.from(s); let at=0,n=0,key
while(at<b.length){const size=parseInt(b.subarray(at+16,at+22).toString(),16);const body=b.subarray(at,at+size);const ked=JSON.parse(body);const sd=new Serder(ked);if(sd.raw!==body.toString()&&Buffer.from(sd.raw).compare(body))throw Error('raw');
 if(ked.k)key=new Verfer({qb64:ked.k[0]});const sig=new Siger({qb64:b.subarray(at+size+4,at+size+92).toString()});if(!key.verify(sig.raw,body))throw Error('sig '+n);at+=size+92;n++}
console.log('signify-ts verified',n,'events')
