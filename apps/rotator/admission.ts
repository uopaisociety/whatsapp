import {createHash} from 'node:crypto';
import {requireCode} from '../shared';
const digest=(code:string)=>createHash('sha256').update(code).digest('hex');
interface Reset {
    read():Promise<string|undefined>;
    revoke():Promise<unknown>;
    previous():{generation:number,before:string}|undefined;
    save(generation:number,before:string):void;
    confirm(code:string):Promise<void>;
}
// Unknown network results must not cause a second destructive call after restart.
export async function transitionReset(generation:number,p:Reset) {
    if (!Number.isSafeInteger(generation)||generation<1) throw Error('Invalid transition');
    const previous=p.previous();
    if(previous && previous.generation>generation) throw Error('Stale generation');
    let code=requireCode(await p.read());
    let before=previous?.before;
    if(previous?.generation!==generation) {
        before=digest(code);
        p.save(generation,before);
        try { await p.revoke(); } catch { /* only a subsequent read confirms the result */ }
        code=requireCode(await p.read());
    }
    if(digest(code)===before) throw Error('Reset not confirmed');
    await p.confirm(code);
}
