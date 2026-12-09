import { describe, expect, it, vi } from "vitest";
import { assertGeneral, tickGeneral } from "../apps/rotator/general-invite";
import { day } from "../apps/shared";

const four = Date.UTC(2026, 11, 10, 4);
function fixture(initial?: number) {
  let due = initial;
  return {
    due: () => due,
    saveDue: (n: number) => {
      due = n;
    },
    check: vi.fn(async () => {}),
    revoke: vi.fn(async () => "x".repeat(22)),
  };
}
describe("scheduled General invite reset", () => {
  it("arms on installation without contacting WhatsApp, even at 04:00", async () => {
    for (const [now, due] of [
      [four - 3000, four],
      [four, four + day],
    ]) {
      const p = fixture();
      expect(await tickGeneral(p, now)).toBe("armed");
      expect(p.due()).toBe(due);
      expect(await tickGeneral(p, now)).toBe("waiting");
      expect(p.check).not.toHaveBeenCalled();
      expect(p.revoke).not.toHaveBeenCalled();
    }
  });
  it("resets once when due and preserves the schedule across restarts", async () => {
    const p = fixture(four);
    expect(await tickGeneral(p, four + 4000)).toBe("reset");
    expect(p.check).toHaveBeenCalledOnce();
    expect(p.revoke).toHaveBeenCalledOnce();
    const restarted = fixture(p.due());
    expect(await tickGeneral(restarted, four + 5000)).toBe("waiting");
    expect(restarted.revoke).not.toHaveBeenCalled();
    expect(await tickGeneral(restarted, four + day)).toBe("reset");
  });
  it("skips a missed window and resumes at the next scheduled time", async () => {
    const p = fixture(four);
    expect(await tickGeneral(p, four + 3600000)).toBe("armed");
    expect(p.revoke).not.toHaveBeenCalled();
    expect(await tickGeneral(p, four + 2 * day + 3000)).toBe("reset");
  });
  it("fails closed on a denied target and never retries an ambiguous mutation that day", async () => {
    const p = fixture(four);
    p.check.mockRejectedValueOnce(Error("wrong target"));
    await expect(tickGeneral(p, four)).rejects.toThrow();
    expect(p.revoke).not.toHaveBeenCalled();
    p.revoke.mockRejectedValueOnce(Error("timeout"));
    await expect(tickGeneral(p, four + 1000)).rejects.toThrow();
    expect(await tickGeneral(p, four + 2000)).toBe("waiting");
    expect(p.revoke).toHaveBeenCalledOnce();
  });
  it("requires the exact configured subgroup, linked parent and admin role", () => {
    const meta = { id: "general", linkedParent: "society" };
    expect(() => assertGeneral(meta, "general", "society", true)).not.toThrow();
    for (const changed of [
      { id: "committee" },
      { linkedParent: "elsewhere" },
      { isCommunity: true },
      { isCommunityAnnounce: true },
    ])
      expect(() =>
        assertGeneral({ ...meta, ...changed }, "general", "society", true),
      ).toThrow();
    expect(() => assertGeneral(meta, "general", "society", false)).toThrow();
    expect(() => assertGeneral(meta, "general", "general", true)).toThrow();
  });
});
