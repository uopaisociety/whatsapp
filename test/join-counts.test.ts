import { afterEach, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WAMessageStubType as Stub } from 'baileys';
import { openJoinCounts, readJoinCounts } from '../apps/rotator/join-counts';

const tmp: string[] = [];
afterEach(() => { for (const dir of tmp.splice(0)) rmSync(dir,{recursive:true,force:true}); });
it('stores only counted add notifications for the two allowed scopes, ignores replay and expires old counts', () => {
    const dir = mkdtempSync(join(tmpdir(),'join-counts-')); tmp.push(dir);
    const path = join(dir,'counts.sqlite'), now=Date.now(), time=Math.floor(now/1000);
    const c = openJoinCounts(path,'society','general',now-2000);
    const event = (remoteJid='society',id='notice',stamp=time,kind=Stub.GROUP_PARTICIPANT_ADD) => ({
        key:{id,remoteJid},messageTimestamp:stamp,messageStubType:kind,messageStubParameters:['participant-A','participant-B']
    });
    try {
        c.observe({type:'append',messages:[event(),event(),event('elsewhere'),event('general'),event('society','old',time-120),event('society','remove',time,Stub.GROUP_PARTICIPANT_REMOVE)]},now);
        c.observe({type:'notify',requestId:'replay',messages:[event('society','replay')]},now);
        const result=readJoinCounts(path);
        expect(result.map(r=>[r.scope,r.additions])).toEqual([['community',2],['general',2]]);
        expect(Object.keys(result[0])).toEqual(['minute_utc','scope','additions']);
        c.sweep(now+15*86400000); expect(readJoinCounts(path)).toEqual([]);
    } finally { c.close(); }
});
it('counts successful browser handoffs and email redemptions without duplicating daily totals, retaining identifiers or inventing a ref', () => {
    const db = new DatabaseSync(':memory:');
    try {
        for(const file of ['0001','0002_mail','0003_join_minute_counts']) db.exec(readFileSync('apps/worker/migrations/'+file+'.sql','utf8'));
        const hit=db.prepare("INSERT INTO metrics VALUES(date('now'),?,1) ON CONFLICT(day,event) DO UPDATE SET count=count+1");
        for (const event of ['redirect','redirect:qr','redirect','redirect:qr','redirect:direct','limited:inbox','redirect:made-up','unrelated:qr']) hit.run(event);
        db.exec("INSERT INTO mail_links VALUES('secret','person','gateway',0,0);UPDATE mail_links SET used=1;UPDATE mail_links SET used=1");
        const rows=db.prepare('SELECT event,source,count FROM join_activity_utc ORDER BY event,source').all();
        expect(rows.map(x=>[x.event,x.source,x.count])).toEqual([['email_redeemed','unattributed',1],['limited','inbox',1],['redirect','qr',2],['redirect','unattributed',1]]);
        db.exec("INSERT INTO join_minute_counts VALUES(0,'redirect','qr',9);UPDATE current_invite SET heartbeat=1");
        expect(db.prepare('SELECT 1 FROM join_minute_counts WHERE minute=0').get()).toBeUndefined();
        expect(db.prepare('SELECT name FROM pragma_table_info(\'join_minute_counts\')').all().map(x=>x.name)).toEqual(['minute','event','source','n']);
    } finally { db.close(); }
});
