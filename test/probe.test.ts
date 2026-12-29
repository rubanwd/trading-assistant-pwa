import { describe, expect, it } from "vitest";
import { PROBE_REGIONS, probeTable, type ProbeRow } from "../src/worker/probe";

describe("пробник регіонів", () => {
  const row = (hint: string, colo: string, binance: number | null): ProbeRow => ({
    hint,
    colo,
    hits: [
      { target: "binance", status: binance, ms: 120, note: binance === 200 ? "" : "Request blocked" },
      { target: "testnet", status: 200, ms: 90, note: "" },
      { target: "bybit", status: 200, ms: 80, note: "" },
    ],
  });

  it("США не перевіряються: там блокування за країною, а не за мережею", () => {
    expect(PROBE_REGIONS).not.toContain("wnam");
    expect(PROBE_REGIONS).not.toContain("enam");
    expect(PROBE_REGIONS).toContain("apac-ne");
    expect(PROBE_REGIONS).toContain("weur"); // контроль: тут уже відомо, що 403
  });

  it("таблиця показує код кожної цілі й причину відмови", () => {
    const out = probeTable([row("apac-ne", "NRT", 200), row("weur", "FRA", 403)]);
    expect(out).toContain("apac-ne");
    expect(out).toContain("NRT");
    expect(out).toContain("403");
    expect(out).toContain("weur/binance: Request blocked");
    // у рядка, що відповів, примітки немає
    expect(out).not.toContain("apac-ne/binance:");
  });

  it("збій регіону не ламає таблицю", () => {
    const out = probeTable([{ hint: "oc", colo: null, hits: [], error: "Error: no instance" }]);
    expect(out).toContain("oc");
    expect(out).toContain("no instance");
  });
});
