import {it,expect,vi} from 'vitest';
import {transitionReset} from '../apps/rotator/admission';
it('verifies a changed code before acknowledging; recovery never resends the same reset',async()=>{
    let code='A'.repeat(22);
    let checkpoint: {generation:number,before:string}|undefined;
    const p={previous:()=>checkpoint,save:(generation:number,before:string)=>{checkpoint={generation,before}},
        read:async()=>code,revoke:vi.fn(async()=>{throw Error('unknown result')}),confirm:vi.fn(async()=>{})};
    await expect(transitionReset(1,p)).rejects.toThrow('not confirmed');
    await expect(transitionReset(1,p)).rejects.toThrow('not confirmed');
    expect(p.confirm).not.toHaveBeenCalled();
    code='B'.repeat(22);
    await transitionReset(1,p);
    expect(p.confirm).toHaveBeenCalledWith(code);
    expect(p.revoke).toHaveBeenCalledTimes(1);
    await expect(transitionReset(2,p)).rejects.toThrow('not confirmed');
    await expect(transitionReset(1,p)).rejects.toThrow('Stale');
});
