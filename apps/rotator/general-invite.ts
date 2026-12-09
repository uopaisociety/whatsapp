import type { GroupMetadata } from "baileys";
import { day, requireCode } from "../shared";
import { next } from "./engine";

type Target = Pick<
  GroupMetadata,
  "id" | "linkedParent" | "isCommunity" | "isCommunityAnnounce"
>;
export function assertGeneral(
  meta: Target,
  general: string,
  parent: string,
  admin: boolean,
) {
  if (
    !general ||
    general === parent ||
    meta.id !== general ||
    meta.linkedParent !== parent ||
    meta.isCommunity ||
    meta.isCommunityAnnounce ||
    !admin
  )
    throw Error("General invite target or admin role could not be verified");
}

interface Ports {
  due(): number | undefined;
  saveDue(value: number): void;
  check(): Promise<void>;
  revoke(): Promise<string | undefined>;
}

export async function tickGeneral(p: Ports, now: number) {
  const due = p.due();
  const windowStart = next(now) - day;
  if (due === undefined || (due <= now && now >= windowStart + 10 * 60_000)) {
    p.saveDue(next(now));
    return "armed";
  }
  if (now < due) return "waiting";
  await p.check();
  // A timeout or crash after sending can leave the outcome unknown. Do not send twice.
  p.saveDue(next(now));
  requireCode(await p.revoke());
  return "reset";
}
