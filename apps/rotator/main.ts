import { parseCampaigns } from "./campaigns";
import { openOutbox } from "./outbox";
import { networkConfig, prepareNetwork } from "./society-network";
import { openLedger } from "./society-ledger";
import {
  makeWASocket,
  DisconnectReason,
  jidNormalizedUser,
  type WASocket,
} from "baileys";
import { resolve } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import QRCode from "qrcode";
import pino from "pino";
import { reviewConfig } from "./review";
import { moderator } from "./moderation";
import { openStore } from "./store";
import { openJoinCounts, readJoinCounts } from "./join-counts";
import { reconcile, next } from "./engine";
import { transitionReset } from "./admission";
import { assertGeneral, tickGeneral } from "./general-invite";
import { requireCode } from "../shared";
import { publish, heartbeat, stats, admission, acknowledge } from "./api";
process.umask(0o077);
if (existsSync(".env")) process.loadEnvFile(".env");
const [cmd = "help", target] = process.argv.slice(2);
const jid = process.env.COMMUNITY_JID || "";
const dir = resolve(process.env.STATE_DIR || "state");
const daemon = cmd === "serve";
const test = cmd === "reset-test";
const terminal = process.stdin.isTTY && process.stdout.isTTY;
const logger = pino({ level: "silent" });
function isOwnAdmin(
  sock: WASocket,
  meta: Awaited<ReturnType<WASocket["groupMetadata"]>>,
) {
  const own = [sock.user?.id, sock.user?.lid, sock.authState.creds.me?.lid]
    .filter(Boolean)
    .map((v) => jidNormalizedUser(v!));
  return meta.participants.some(
    (p) =>
      [p.id, p.phoneNumber, p.lid].some(
        (id) => id && own.includes(jidNormalizedUser(id)),
      ) &&
      (p.admin === "admin" || p.admin === "superadmin"),
  );
}
async function check(sock: WASocket) {
  const meta = await sock.groupMetadata(jid);
  if (
    meta.id !== jid ||
    !meta.isCommunity ||
    meta.isCommunityAnnounce ||
    !isOwnAdmin(sock, meta)
  )
    throw Error("Wrong target or missing admin");
  return meta;
}
async function run() {
  if (cmd === 'check-roster') {
    const path=process.env.SOCIETY_ROSTER;
    if(!path){console.log('AI Society only. No partner roster configured.');return;}
    const config=networkConfig(path,jid,process.env.SPAM_DELETE_GENERAL_JID||'');
    console.log(JSON.stringify(config.map(({name,localModeration,policy,acceptFrom})=>({name,localModeration,policy,acceptFrom})),null,2));return;
  }
  if (cmd==='society-report'||cmd==='society-list'||cmd==='society-withdraw'||cmd==='society-add') {
    const id=process.argv[4],path=resolve(dir,'society-cases.sqlite');
    if(!target||!/^[a-z][a-z0-9-]{0,39}$/.test(target)||!existsSync(path)) throw Error('Missing ledger or society');
    const ledger=openLedger(path);
    try {
      if(cmd==='society-report') console.log(JSON.stringify({local:ledger.origins(target),incoming:ledger.report(target)},null,2));
      else if(cmd==='society-list') console.log(JSON.stringify(ledger.list(target),null,2));
      else if(cmd==='society-add') {
        if(!id||!/^[a-f0-9]{16}$/.test(id)||process.stdin.isTTY) throw Error('Provide a private incident reference and phone via stdin');
        const config=networkConfig(process.env.SOCIETY_ROSTER,jid,process.env.SPAM_DELETE_GENERAL_JID||'');
        if(!config.some(s=>s.name===target&&s.localModeration))throw Error('Unknown source');
        const phone=readFileSync(0,'utf8').trim();
        if(!/^\+[1-9]\d{6,14}$/.test(phone))throw Error('Expected one international number');
        console.log(ledger.register(target,id,phone.slice(1)+'@s.whatsapp.net',Math.floor(Date.now()/1000),'committee-confirmed')?'Recorded confirmed case.':'Already listed or incident reference already used.');
      }else {
        if(!id||!/^[a-f0-9]{16}$/.test(id)) throw Error('Invalid incident');
        if(!ledger.withdraw(target,id)) throw Error('Unknown incident');
        console.log('Case withdrawn. Check affected committee reports for any removals needing follow-up.');
        console.log(JSON.stringify(ledger.affected(target,id),null,2));
      }
    }finally{ledger.close();}
    return;
  }
  if (cmd === "join-counts") {
    console.log(JSON.stringify(readJoinCounts(resolve(dir,"join-counts.sqlite")), null, 2));
    return;
  }
  if (cmd === "stats") {
    console.log(await stats());
    return;
  }
  if (!["pair", "list", "inspect", "serve", "reset-test"].includes(cmd)) {
    console.log(
      "Use pair, list, inspect, reset-test <test-jid>, serve or stats. Default performs no network calls.",
    );
    return;
  }
  if (!daemon && !terminal) throw Error("Interactive terminal required");
  if (!["pair", "list"].includes(cmd) && !/^\d+(-\d+)?@g\.us$/.test(jid))
    throw Error("Missing community");
  if (
    daemon &&
    (process.env.ENABLE_ROTATION !== jid ||
      !process.env.SERVICE_KEY ||
      !process.env.WORKER_URL)
  )
    throw Error("Service locked");
  if (
    test &&
    (target !== jid ||
      process.env.TEST_COMMUNITY_JID !== jid ||
      process.env.ENABLE_ROTATION)
  )
    throw Error("Test locked");
  const store = openStore(dir);
  if (cmd !== "pair" && !store.auth.creds.me) {
    console.error("Pair the spare account in an interactive terminal first.");
    process.exitCode = 2;
    return;
  }
  const general = process.env.SPAM_DELETE_GENERAL_JID;
  let counts: ReturnType<typeof openJoinCounts> | undefined;
  if (daemon && general && process.env.ENABLE_JOIN_COUNTS === "1") {
    try {
      counts = openJoinCounts(resolve(dir,"join-counts.sqlite"), jid, general);
      setInterval(() => { try { counts?.sweep(); } catch { console.warn("Join count cleanup unavailable"); } }, 300000).unref();
    } catch { console.warn("Anonymous join counts unavailable"); }
  }
  const resetGeneral =
    daemon && process.env.ENABLE_GENERAL_INVITE_RESET === "1";
  if (
    resetGeneral &&
    (!general || !/^\d+(-\d+)?@g\.us$/.test(general) || general === jid)
  )
    throw Error("Missing or invalid General group");
  const remote = daemon && general && reviewConfig(process.env);
  const queue = remote
    ? openOutbox(resolve(dir, "moderation.sqlite"), remote)
    : undefined;
  const seeds = queue
    ? parseCampaigns(readFileSync(resolve(dir, "campaigns.json"), "utf8"))
    : [];
  if (queue) setInterval(() => void queue.drain(), 1000).unref();
  let network: ReturnType<typeof prepareNetwork> | undefined;
  if(daemon && queue && general) {
    try {
      const config=networkConfig(process.env.SOCIETY_ROSTER,jid,general);
      network=prepareNetwork(config,dir,seeds,queue.review);
      console.info('Confirmed-spam list ready. Enrolled communities:',config.length);
    } catch { console.warn('Society list unavailable. Check private roster and storage.'); }
  }
  let force = false;
  if (daemon)
    process.on("SIGUSR2", () => {
      force = true;
    });
  let delay = 2000;
  for (;;) {
    const sock = makeWASocket({
      auth: store.auth,
      logger,
      markOnlineOnConnect: false,
      syncFullHistory: false,
      shouldSyncHistoryMessage: () => false,
      defaultQueryTimeoutMs: 25000,
      connectTimeoutMs: 30000,
    });
    sock.ev.on("creds.update", store.saveCreds);
    let closed = false,
      reason = 0;
    const opened = await new Promise<boolean>((done) => {
      sock.ev.on("connection.update", async (event) => {
        if (event.qr) {
          if (cmd !== "pair") {
            console.error("Session needs pairing.");
            process.exit(2);
          }
          console.log(
            await QRCode.toString(event.qr, { type: "terminal", small: true }),
          );
        }
        if (event.connection === "open") done(true);
        if (event.connection === "close") {
          closed = true;
          reason =
            (event.lastDisconnect?.error as any)?.output?.statusCode ?? 0;
          done(false);
        }
      });
    });
    if (opened) {
      delay = 2000;
      if (cmd === "pair") {
        store.saveCreds();
        console.log("Account linked. No invite was read or changed.");
        process.exit(0);
      }
      if (cmd === "list") {
        const groups = await sock.groupFetchAllParticipating();
        for (const g of Object.values(groups))
          if (g.isCommunity) console.log(g.id, JSON.stringify(g.subject));
        process.exit(0);
      }
      const read = async () => {
        await check(sock);
        return sock.communityInviteCode(jid);
      };
      if (!daemon) {
        const meta = await check(sock);
        const before = requireCode(await sock.communityInviteCode(jid));
        console.log(
          "Verified parent Community, admin role and readable invite:",
          JSON.stringify(meta.subject),
          jid,
        );
        if (test) {
          const { createInterface } = await import("node:readline/promises");
          const rl = createInterface({
            input: process.stdin,
            output: process.stdout,
          });
          if (
            (await rl.question(
              "This invalidates the disposable invite. Type RESET " +
                jid +
                " to proceed: ",
            )) !==
            "RESET " + jid
          )
            process.exit(2);
          rl.close();
          await check(sock);
          await sock.communityRevokeInvite(jid);
          const after = requireCode(await read());
          if (before === after) throw Error("No change");
          console.log(
            "New invite observed. Check old and new links and notifications on the test phones.",
          );
        }
        process.exit(0);
      }
      if (counts) {
        sock.ev.on("messages.upsert", batch => {
          try { counts.observe(batch); } catch { console.warn("Anonymous join count unavailable"); }
        });
        console.info("Anonymous join counts enabled for Community and General.");
      }
      const partners=network?.(sock,()=>!closed);
      if (general && queue) {
        if(partners) sock.ev.on('messages.upsert',partners.partner);
        sock.ev.on(
          "messages.upsert",
          moderator(
            sock,
            jid,
            general,
            queue.review,
            undefined,
            undefined,
            seeds,
            partners?.home,
          ),
        );
        console.info(
          "General moderation enabled: 14 days, private Sheet sync. Campaigns:",
          seeds.length,
        );
      } else if (general)
        console.warn("Moderation disabled: incomplete review configuration.");
      let sync = 0,
        beat = 0,
        generalCheck = 0, policyCheck = 0;
      let nextCases=0;
      while (!closed) {
        if(partners && Date.now()>=nextCases){nextCases=Date.now()+60000;void partners.drain();}
        if (Date.now() >= policyCheck) {
          policyCheck=Date.now()+30000;
          try {
            const p=await admission();
            if (!Number.isSafeInteger(p.generation) || p.generation<0 ||
                ![0,1].includes(p.parent_done) || ![0,1].includes(p.general_done)) throw Error('Invalid policy');
            for(const scope of ['parent','general'] as const) {
              if(scope==='parent'?p.parent_done:p.general_done) continue;
              const id=scope==='parent'?jid:general;
              if(!id) continue;
              const guard=async()=>{
                if(scope==='parent'){await check(sock);return;}
                const meta=await sock.groupMetadata(id); assertGeneral(meta,id,jid,isOwnAdmin(sock,meta));
              };
              try {
                await transitionReset(p.generation,{
                  previous:()=>store.transition(id),
                  save:(g,b)=>store.saveTransition(id,g,b),
                  read:async()=>{await guard();return scope==='parent'?sock.communityInviteCode(id):sock.groupInviteCode(id);},
                  revoke:async()=>{await guard();return scope==='parent'?sock.communityRevokeInvite(id):sock.groupRevokeInvite(id);},
                  confirm:async(code)=>{
                    const now=Date.now(),due=next(now);
                    if(scope==='parent'){
                      await publish({status:'active',code,changed:now});
                      store.save(jid,{code,changed:now,phase:'ready',due});
                      sync=Math.min(due,now+900000);
                    }else{store.saveGeneralDue(id,due);generalCheck=due;}
                    await acknowledge(scope,p.generation);
                  }
                });
              }catch{console.warn('Admission reset still pending:',scope);}
            }
          }catch{console.warn('Admission policy unavailable');}
        }
        try {
          const now = Date.now();
          const last = store.load(jid);
          if (
            force ||
            now >= sync ||
            !last ||
            now >= last.due ||
            last.phase !== "ready"
          ) {
            const requested = force;
            force = false;
            const s = await reconcile(
              {
                read,
                revoke: async () => {
                  await check(sock);
                  return sock.communityRevokeInvite(jid);
                },
                save: (s) => store.save(jid, s),
                publish,
              },
              last,
              now,
              requested,
            );
            sync = Math.min(s.due, now + 900000);
            console.log(
              "Invite synchronised. Next scheduled rotation:",
              new Date(s.due).toISOString(),
            );
          }
          if (now >= beat) {
            await heartbeat();
            beat = now + 300000;
          }
        } catch {
          console.error(
            "Sync failed. Check connectivity, admin role and pending reset state.",
          );
          await sleep(45000);
        }
        if (!closed && resetGeneral && general && Date.now() >= generalCheck) {
          try {
            const result = await tickGeneral(
              {
                due: () => store.generalDue(general),
                saveDue: (value) => store.saveGeneralDue(general, value),
                check: async () => {
                  const meta = await sock.groupMetadata(general);
                  assertGeneral(meta, general, jid, isOwnAdmin(sock, meta));
                },
                revoke: () => sock.groupRevokeInvite(general),
              },
              Date.now(),
            );
            const due = store.generalDue(general)!;
            if (!generalCheck || result !== "waiting")
              console.info(
                "General invite schedule:",
                result,
                "next",
                new Date(due).toISOString(),
              );
            generalCheck = due;
          } catch {
            console.error(
              "General invite reset unconfirmed. Check group permissions and the stored schedule.",
            );
            generalCheck = Date.now() + 60000;
          }
        }
        await sleep(15000);
      }
    }
    if (
      reason === DisconnectReason.loggedOut ||
      reason === DisconnectReason.connectionReplaced ||
      reason === DisconnectReason.badSession
    ) {
      console.error("Session invalid or replaced. Check linked devices.");
      process.exit(2);
    }
    if (!daemon && reason !== DisconnectReason.restartRequired)
      throw Error("Disconnected");
    await sleep(delay);
    delay = Math.min(60000, delay * 2);
  }
}
run().catch(() => {
  console.error(
    "Stopped safely. Check the command, pairing, target admin permissions and configuration.",
  );
  process.exit(1);
});
