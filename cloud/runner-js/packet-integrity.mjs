import {pythonFixed} from './timeline.mjs';
const encoder=new TextEncoder();
const hex=bytes=>Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,'0')).join('');
export async function verifyPacketMembers(files){
  const registry=files.get('SHA256SUMS');
  if(!registry)return {valid:false,checked:0,errors:[{file:'SHA256SUMS',error:'missing'}]};
  const errors=[],expectedFiles=new Set();let checked=0;
  const lines=new TextDecoder('utf-8',{fatal:true}).decode(registry).split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/u);
  for(let i=0;i<lines.length;i++){
    const line=lines[i];if(!line.trim())continue;
    const delimiter=line.indexOf('  ');
    if(delimiter<0){errors.push({line:i+1,error:'malformed_checksum_line'});continue;}
    const expected=line.slice(0,delimiter),rel=line.slice(delimiter+2);
    const parts=rel.replaceAll('\\','/').split('/');
    if(rel.startsWith('/')||rel.startsWith('\\')||/^[A-Za-z]:/u.test(rel)||parts.includes('..')){errors.push({file:rel,error:'unsafe_path'});continue;}
    const name=parts.filter(p=>p&&p!=='.').join('/');expectedFiles.add(name);
    const bytes=files.get(name);
    if(!bytes){errors.push({file:rel,error:'missing'});continue;}
    const actual=hex(await crypto.subtle.digest('SHA-256',bytes));checked++;
    if(actual!==expected)errors.push({file:rel,expected,actual});
  }
  for(const extra of [...files.keys()].filter(name=>name.split('/').at(-1)!=='SHA256SUMS'&&!expectedFiles.has(name)).sort())errors.push({file:extra,error:'unexpected_file'});
  return {valid:!errors.length,checked,errors};
}

// Archive path/size/duplicate checks must precede this verified member-map API.
export async function packetContentHash(files){
  const verification=await verifyPacketMembers(files);
  if(!verification.valid)throw new Error('packet integrity verification failed');
  return hex(await crypto.subtle.digest('SHA-256',files.get('SHA256SUMS')));
}
export async function opaquePacketId(secret,objectId,snapshotJd,triggerCandid=null){
  const identity=`${objectId}|${pythonFixed(snapshotJd,8)}${triggerCandid===null?'':`|${triggerCandid}`}`;
  const key=await crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return `agpkt_${hex(await crypto.subtle.sign('HMAC',key,encoder.encode(identity))).slice(0,16)}`;
}
export async function buildSha256Sums(files){
  // pathlib sorts path components, not the slash-delimited string. Python
  // strings compare Unicode code points rather than JavaScript UTF-16 units.
  const compareText=(a,b)=>{
    const x=Array.from(a,c=>c.codePointAt(0)),y=Array.from(b,c=>c.codePointAt(0));
    for(let i=0;i<Math.min(x.length,y.length);i++)if(x[i]!==y[i])return x[i]-y[i];
    return x.length-y.length;
  };
  const names=[...files.keys()].filter(name=>name.split('/').at(-1)!=='SHA256SUMS').sort((a,b)=>{
    const x=a.split('/'),y=b.split('/');
    for(let i=0;i<Math.min(x.length,y.length);i++){const order=compareText(x[i],y[i]);if(order)return order;}
    return x.length-y.length;
  });
  const lines=[];
  for(const name of names)lines.push(`${hex(await crypto.subtle.digest('SHA-256',files.get(name)))}  ${name}`);
  return lines.join('\n')+'\n';
}
