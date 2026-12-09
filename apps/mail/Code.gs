// Deploy from the Society mailbox as a web app executing as the owner.
function verify_(e,scope,limit,pin){
 try{
  if(!e||!e.postData||e.postData.length>limit||e.postData.contents.length>limit)return null;
  const x=JSON.parse(e.postData.contents);
  const hex=a=>a.map(b=>('0'+(b&255).toString(16)).slice(-2)).join('');
  const valid=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
  const lock=LockService.getScriptLock();
  if(valid(x.provision)&&Object.keys(x).length===1){
   if(hex(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,x.provision))!==pin)return null;
   lock.waitLock(5000);
   try{
    const db=PropertiesService.getScriptProperties();
    if(db.getProperty('HMAC_V1'))return null;
    db.setProperty('HMAC_V1',x.provision);
    return {action:'ping'};
   }finally{lock.releaseLock();}
  }
  const {ts,nonce,payload,sig}=x;
  const fresh=()=>ts<=Date.now()+5000&&Date.now()-ts<60000;
  if(Object.keys(x).length!==4||!Number.isSafeInteger(ts)||!fresh()||typeof nonce!=='string'||!/^[a-f0-9]{32}$/.test(nonce)||typeof payload!=='string'||!valid(sig))return null;
  const db=PropertiesService.getScriptProperties();
  const key=db.getProperty('HMAC_V1');
  if(!valid(key))return null;
  const msg=['v1',scope,ts,nonce,payload].join('\n');
  const expected=hex(Utilities.computeHmacSha256Signature(msg,key,Utilities.Charset.UTF_8));
  let diff=0;
  for(let i=0;i<64;i++)diff|=sig.charCodeAt(i)^expected.charCodeAt(i);
  if(diff)return null;
  const p=JSON.parse(payload);
  if(!p||typeof p!=='object'||Array.isArray(p))return null;
  lock.waitLock(5000);
  try{
   const all=db.getProperties(),id='used_'+nonce;
   if(!fresh()||all[id]||all.HMAC_V1!==key)return null;
   db.setProperty(id,String(ts+60000));
   for(const k in all)if(k.startsWith('used_')&&Number(all[k])<=Date.now())db.deleteProperty(k);
   return p;
  }finally{lock.releaseLock();}
 }catch(_){return null;}
}
function doPost(e) {
  const reply = s => ContentService.createTextOutput(s);
  try {
    const p=verify_(e,'mail',2048,'REPLACE_WITH_SHA256_HEX');
    if(!p)return reply('denied');
    if(p.action==='ping')return reply('ready');
    const {to,token}=p;
    if (typeof to !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}@(myport|port)\.ac\.uk$/.test(to) || typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return reply('denied');
    const link = 'https://uopaisociety.github.io/join/whatsapp/#invite=' + token;
    MailApp.sendEmail({to, name:'AI Society • University of Portsmouth', subject:'Your AI Society WhatsApp invite', body:'Hi!\n\nHere’s your link to join the AI Society on WhatsApp. Open it and tap “Open WhatsApp” within 15 minutes. This link works once, so please keep it private.\n\n'+link+'\n\nIf you didn’t request this, you can ignore this email.\n\nSee you soon,\nThe AI Society committee'});
    return reply('sent');
  } catch (_) { return reply('failed'); }
}
