// The AES-GCM master key is a separate server secret (32 random bytes, hex).
// The plaintext is only created when provisioning or issuing a provider request.
const keyPattern=/^sk-[A-Za-z0-9_-]{12,500}$/;
const masterPattern=/^[0-9a-f]{64}$/i;
export const validVaultMaster=value=>typeof value==='string'&&masterPattern.test(value);
const utf8=value=>new TextEncoder().encode(value);
const decode=bytes=>new TextDecoder('utf-8',{fatal:true}).decode(bytes);
const hex=bytes=>Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,'0')).join('');
const unhex=value=>Uint8Array.from(value.match(/../g),x=>parseInt(x,16));
const aad=(userId,id)=>utf8(JSON.stringify(['astragents-vault-v1',userId,id,'OPENAI']));
async function importMaster(master){
 if(!validVaultMaster(master))throw new Error('VAULT_NOT_CONFIGURED');
 return crypto.subtle.importKey('raw',unhex(master),'AES-GCM',false,['encrypt','decrypt']);
}
export class WebResearchVault{
 constructor(db,master){this.db=db;this.master=master;}
 async status(userId){
  const row=await this.db.prepare(`SELECT r.id FROM web_research_credential_refs r JOIN web_research_vault v ON v.credential_id=r.id
   JOIN users u ON u.id=r.user_id WHERE r.user_id=? AND r.state='ACTIVE' AND u.status='ACTIVE'`).bind(userId).first();
  return row?.id??null;
 }
 async add(userId,secret,now){
  if(typeof secret!=='string'||!keyPattern.test(secret))throw new Error('API_KEY_INVALID');
  if(await this.status(userId))throw new Error('API_KEY_ALREADY_CONFIGURED');
  const id=crypto.randomUUID(),iv=crypto.getRandomValues(new Uint8Array(12)),key=await importMaster(this.master);
  const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(userId,id),tagLength:128},key,utf8(secret));
  try{
   const results=await this.db.batch([
    this.db.prepare("INSERT INTO web_research_credential_refs(id,user_id,provider,state,created_at) VALUES(?,?,'OPENAI','ACTIVE',?)").bind(id,userId,now),
    this.db.prepare("INSERT INTO web_research_vault(credential_id,nonce,ciphertext,version) VALUES(?,?,?,1)").bind(id,hex(iv),hex(encrypted))
   ]);
   if(results.some(r=>!r.success))throw new Error('VAULT_WRITE_FAILED');
  }catch{throw new Error('VAULT_WRITE_FAILED')}
  return id;
 }
 async revoke(userId){
  // No secrets or identifiers are returned. The next provider call rechecks state.
  const results=await this.db.batch([
   this.db.prepare("DELETE FROM web_research_vault WHERE credential_id IN (SELECT id FROM web_research_credential_refs WHERE user_id=? AND state='ACTIVE')").bind(userId),
   this.db.prepare("UPDATE web_research_credential_refs SET state='REVOKED' WHERE user_id=? AND state='ACTIVE'").bind(userId)
  ]);
  if(results.some(r=>!r.success))throw new Error('VAULT_REVOKE_FAILED');
 }
 async getKey(userId,id){
  const row=await this.db.prepare(`SELECT v.nonce,v.ciphertext,v.version FROM web_research_vault v
   JOIN web_research_credential_refs r ON r.id=v.credential_id JOIN users u ON u.id=r.user_id
   WHERE r.id=? AND r.user_id=? AND r.state='ACTIVE' AND u.status='ACTIVE'`).bind(id,userId).first();
  if(!row||row.version!==1)return null;
  try{
   const key=await importMaster(this.master);
   const secret=decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:unhex(row.nonce),additionalData:aad(userId,id),tagLength:128},key,unhex(row.ciphertext)));
   return keyPattern.test(secret)?secret:null;
  }catch{return null}
 }
}
