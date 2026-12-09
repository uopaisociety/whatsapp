// Deploy from the Society mailbox as a web app executing as the owner.
// Replace the placeholder with SHA-256 of the random hex MAIL_KEY, never the key.
function doPost(e) {
  const reply = s => ContentService.createTextOutput(s);
  try {
    if (!e || !e.postData || e.postData.length > 1024) return reply('denied');
    const {key,to,token} = JSON.parse(e.postData.contents);
    if (typeof key !== 'string' || !/^[0-9a-f]{64}$/.test(key)) return reply('denied');
    const hash = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, key).map(b => ('0'+(b&255).toString(16)).slice(-2)).join('');
    if (hash !== 'REPLACE_WITH_SHA256_HEX') return reply('denied');
    if (typeof to !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}@(myport|port)\.ac\.uk$/.test(to) || typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return reply('denied');
    const link = 'https://uopaisociety.github.io/join/whatsapp/#invite=' + token;
    MailApp.sendEmail({to, name:'AI Society • University of Portsmouth', subject:'Your AI Society WhatsApp invite', body:'Hi!\n\nHere’s your link to join the AI Society on WhatsApp. Open it and tap “Open WhatsApp” within 15 minutes. This link works once, so please keep it private.\n\n'+link+'\n\nIf you didn’t request this, you can ignore this email.\n\nSee you soon,\nThe AI Society committee'});
    return reply('sent');
  } catch (_) { return reply('failed'); }
}
