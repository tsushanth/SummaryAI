import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildCountryDb } from "../src/lib/geoCountry.js";
import {
  ColumnMissingError, candidatesOf, countryEnabled, createCountryRecorder, readObserved, resolveIpDbPath, shouldWrite, topSource,
  trustedHeaderName, type CountryStore, type StoredCountry,
} from "../src/services/userCountry.js";

// Documentation ranges only (RFC 5737 / RFC 3849): no address below belongs to a real person.
const IP_RU = "192.0.2.10";
const IP_UZ = "198.51.100.20";
const IP_NG6 = "2001:db8::77";
const DB = buildCountryDb([
  "192.0.2.0,192.0.2.255,RU",
  "198.51.100.0,198.51.100.255,UZ",
  "203.0.113.0,203.0.113.255,NG",
  "2001:db8::,2001:db8:ffff:ffff:ffff:ffff:ffff:ffff,NG",
]);
const USER = "11111111-1111-4111-8111-111111111111";

/** A store that keeps one profile row per user, and records every call. */
function fakeStore(initial: Record<string, StoredCountry | undefined> = {}) {
  const rows = new Map<string, StoredCountry | undefined>(Object.entries(initial));
  const calls: Array<{ op: string; userId: string; payload?: unknown }> = [];
  const store: CountryStore & { fail?: () => Error | null } = {
    async read(userId) {
      calls.push({ op: "read", userId });
      const err = store.fail?.(); if (err) throw err;
      return rows.has(userId) ? rows.get(userId) : { country: null, source: null };
    },
    async write(userId, c, nowIso) {
      calls.push({ op: "write", userId, payload: { c, nowIso } });
      const err = store.fail?.(); if (err) throw err;
      rows.set(userId, { country: c.country, source: c.source });
    },
  };
  return { store, rows, calls, writes: () => calls.filter((c) => c.op === "write"), reads: () => calls.filter((c) => c.op === "read") };
}

function harness(opts: { enabled?: boolean; trusted?: string | null; ipDb?: typeof DB | null; initial?: Record<string, StoredCountry | undefined> } = {}) {
  const f = fakeStore(opts.initial);
  const queue: Array<() => void> = [];
  const warns: string[] = [];
  let clock = Date.UTC(2026, 10, 30, 12, 0, 0);
  const deps = {
    enabled: vi.fn(() => opts.enabled ?? true),
    trustedHeader: vi.fn(() => (opts.trusted === undefined ? null : opts.trusted)),
    ipDb: vi.fn(() => (opts.ipDb === undefined ? DB : opts.ipDb)),
    store: f.store,
    now: () => clock,
    schedule: vi.fn((fn: () => void) => { queue.push(fn); }),
    warn: (m: string) => { warns.push(m); },
  };
  const rec = createCountryRecorder(deps);
  const flush = async () => { while (queue.length) { queue.shift()!(); await new Promise((r) => setImmediate(r)); } };
  return { ...f, rec, deps, flush, warns, advance: (ms: number) => { clock += ms; } };
}

describe("flag and header names", () => {
  it("is off unless exactly 'true'", () => {
    expect(countryEnabled({})).toBe(false);
    for (const v of ["1", "TRUE", "yes", "false", ""]) expect(countryEnabled({ USER_COUNTRY_ENABLED: v })).toBe(false);
    expect(countryEnabled({ USER_COUNTRY_ENABLED: "true" })).toBe(true);
  });
  it("accepts only a plain header name for the trusted header", () => {
    expect(trustedHeaderName({})).toBeNull();
    expect(trustedHeaderName({ USER_COUNTRY_TRUSTED_HEADER: "CF-IPCountry" })).toBe("cf-ipcountry");
    for (const bad of ["a b", "x:y", "x\r\ny", "a".repeat(50)]) expect(trustedHeaderName({ USER_COUNTRY_TRUSTED_HEADER: bad })).toBeNull();
  });
});

describe("candidates", () => {
  it("reads only the headers it knows and ignores X-Forwarded-For entirely", () => {
    const o = readObserved({ "x-forwarded-for": IP_RU, "fly-client-ip": IP_UZ, "x-mm-sim-country": "ru", "x-mm-network-country": ["ru", "uz"], "cf-ipcountry": "NG" }, null);
    expect(o).toEqual({ trusted: undefined, sim: "ru", network: undefined, region: undefined, ip: IP_UZ });
    expect(readObserved({ "cf-ipcountry": "NG" }, "cf-ipcountry").trusted).toBe("NG");
  });
  it("orders sources header, sim, network, ip, region", () => {
    const all = candidatesOf({ trusted: "NG", sim: "ru", network: "uz", ip: IP_UZ, region: "us" }, DB);
    expect(all.map((c) => `${c.source}:${c.country}`)).toEqual(["header:NG", "sim:RU", "network:UZ", "ip:UZ", "region:US"]);
  });
  it("drops invalid and unknown values", () => {
    expect(candidatesOf({ trusted: "XX", sim: "ZZ", network: "AA", region: "T1", ip: "8.8.8.8" }, DB)).toEqual([]);
    expect(candidatesOf({ ip: IP_RU }, null)).toEqual([]);
    expect(candidatesOf({ ip: "not an ip" }, DB)).toEqual([]);
  });
  it("topSource decides without any lookup", () => {
    expect(topSource({ ip: IP_RU }, true)).toBe("ip");
    expect(topSource({ ip: IP_RU }, false)).toBeNull();
    expect(topSource({ ip: IP_RU, region: "RU" }, false)).toBe("region");
    expect(topSource({ sim: "ru", ip: IP_UZ }, true)).toBe("sim");
    expect(topSource({}, true)).toBeNull();
  });
});

describe("shouldWrite", () => {
  const s = (country: string | null, source: string | null): StoredCountry => ({ country, source });
  it("writes when nothing is stored", () => {
    expect(shouldWrite(null, { country: "RU", source: "ip" })).toBe(true);
    expect(shouldWrite(s(null, null), { country: "RU", source: "region" })).toBe(true);
  });
  it("a better source replaces a worse one, even with the same country; a worse one never replaces a better one", () => {
    expect(shouldWrite(s("RU", "region"), { country: "RU", source: "ip" })).toBe(true);
    expect(shouldWrite(s("NL", "ip"), { country: "RU", source: "sim" })).toBe(true);
    expect(shouldWrite(s("RU", "sim"), { country: "NL", source: "ip" })).toBe(false);
    expect(shouldWrite(s("RU", "sim"), { country: "NL", source: "region" })).toBe(false);
    expect(shouldWrite(s("RU", "header"), { country: "NL", source: "sim" })).toBe(false);
  });
  it("the same source writes only when the country changed", () => {
    expect(shouldWrite(s("RU", "ip"), { country: "RU", source: "ip" })).toBe(false);
    expect(shouldWrite(s("RU", "ip"), { country: "UZ", source: "ip" })).toBe(true);
  });
  it("an unknown stored source counts as the weakest", () => {
    expect(shouldWrite(s("RU", "legacy"), { country: "RU", source: "region" })).toBe(true);
  });
});

describe("recorder: flag off is identity", () => {
  it("does nothing at all: no scheduling, no lookup, no store call", async () => {
    const h = harness({ enabled: false });
    h.rec.observe({ "fly-client-ip": IP_RU, "x-mm-sim-country": "RU" }, USER);
    await h.flush();
    expect(h.deps.schedule).not.toHaveBeenCalled();
    expect(h.deps.ipDb).not.toHaveBeenCalled();
    expect(h.deps.trustedHeader).not.toHaveBeenCalled();
    expect(h.calls).toEqual([]);
  });
});

describe("recorder: sources", () => {
  it("looks the client address up offline and stores only the code and the source", async () => {
    const h = harness();
    h.rec.observe({ "fly-client-ip": IP_RU }, USER);
    expect(h.calls).toEqual([]); // nothing happens on the caller's path
    await h.flush();
    expect(h.rows.get(USER)).toEqual({ country: "RU", source: "ip" });
    const w = h.writes()[0].payload as { c: Record<string, unknown>; nowIso: string };
    expect(Object.keys(w.c).sort()).toEqual(["country", "source"]);
    expect(JSON.stringify(h.calls)).not.toContain(IP_RU);
  });
  it("works for IPv6", async () => {
    const h = harness();
    h.rec.observe({ "fly-client-ip": IP_NG6 }, USER);
    await h.flush();
    expect(h.rows.get(USER)).toEqual({ country: "NG", source: "ip" });
  });
  it("does not trust X-Forwarded-For, which the client controls", async () => {
    const h = harness();
    h.rec.observe({ "x-forwarded-for": `${IP_RU}, ${IP_UZ}` }, USER);
    await h.flush();
    expect(h.calls).toEqual([]);
  });
  it("uses the trusted header only when one is configured", async () => {
    const off = harness({ trusted: null });
    off.rec.observe({ "cf-ipcountry": "NG" }, USER);
    await off.flush();
    expect(off.calls).toEqual([]);
    const on = harness({ trusted: "cf-ipcountry" });
    on.rec.observe({ "cf-ipcountry": "ng", "fly-client-ip": IP_RU }, USER);
    await on.flush();
    expect(on.rows.get(USER)).toEqual({ country: "NG", source: "header" });
  });
  it("ignores CDN placeholders such as XX and T1 in the trusted header", async () => {
    const h = harness({ trusted: "cf-ipcountry" });
    h.rec.observe({ "cf-ipcountry": "XX" }, USER);
    h.rec.observe({ "cf-ipcountry": "T1" }, "22222222-2222-4222-8222-222222222222");
    await h.flush();
    expect(h.calls).toEqual([]);
  });
  it("takes the SIM country the Android app sends, upper-cased, ahead of the address", async () => {
    const h = harness();
    h.rec.observe({ "x-mm-sim-country": "ru", "fly-client-ip": IP_UZ }, USER);
    await h.flush();
    expect(h.rows.get(USER)).toEqual({ country: "RU", source: "sim" });
  });
  it("falls back to the network country, then the address, then the device region (low confidence)", async () => {
    const a = harness(); a.rec.observe({ "x-mm-network-country": "UZ", "fly-client-ip": IP_RU }, USER); await a.flush();
    expect(a.rows.get(USER)).toEqual({ country: "UZ", source: "network" });
    const b = harness({ ipDb: null }); b.rec.observe({ "fly-client-ip": IP_RU, "x-mm-device-region": "kz" }, USER); await b.flush();
    expect(b.rows.get(USER)).toEqual({ country: "KZ", source: "region" });
    const c = harness(); c.rec.observe({ "fly-client-ip": "8.8.8.8", "x-mm-device-region": "kz" }, USER); await c.flush();
    expect(c.rows.get(USER)).toEqual({ country: "KZ", source: "region" });
  });
  it("without a loaded range file the address is not looked at and nothing is written for it", async () => {
    const h = harness({ ipDb: null });
    h.rec.observe({ "fly-client-ip": IP_RU }, USER);
    await h.flush();
    expect(h.calls).toEqual([]);
  });
  it("junk values write nothing", async () => {
    const h = harness();
    h.rec.observe({ "x-mm-sim-country": "ZZ", "x-mm-network-country": "'; drop table", "x-mm-device-region": "419", "fly-client-ip": "not-an-ip" }, USER);
    await h.flush();
    expect(h.writes()).toEqual([]);
  });
  it("no user, no write", async () => {
    const h = harness();
    h.rec.observe({ "fly-client-ip": IP_RU }, undefined);
    await h.flush();
    expect(h.calls).toEqual([]);
  });
});

describe("recorder: when it writes", () => {
  it("never replaces a better source with a worse one", async () => {
    const h = harness({ initial: { [USER]: { country: "RU", source: "sim" } } });
    h.rec.observe({ "fly-client-ip": IP_UZ }, USER); // an address in UZ (a VPN, say)
    await h.flush();
    expect(h.writes()).toEqual([]);
    expect(h.rows.get(USER)).toEqual({ country: "RU", source: "sim" });
  });
  it("upgrades a weaker stored source", async () => {
    const h = harness({ initial: { [USER]: { country: "RU", source: "region" } } });
    h.rec.observe({ "fly-client-ip": IP_RU }, USER);
    await h.flush();
    expect(h.rows.get(USER)).toEqual({ country: "RU", source: "ip" });
  });
  it("writes nothing when the stored value is already right", async () => {
    const h = harness({ initial: { [USER]: { country: "RU", source: "ip" } } });
    h.rec.observe({ "fly-client-ip": IP_RU }, USER);
    await h.flush();
    expect(h.reads()).toHaveLength(1);
    expect(h.writes()).toEqual([]);
  });
  it("follows a real move: same source, new country", async () => {
    const h = harness({ initial: { [USER]: { country: "RU", source: "ip" } } });
    h.rec.observe({ "fly-client-ip": IP_UZ }, USER);
    await h.flush();
    expect(h.rows.get(USER)).toEqual({ country: "UZ", source: "ip" });
  });
  it("skips a user who has no profile row", async () => {
    const h = harness({ initial: { [USER]: undefined } });
    h.rec.observe({ "fly-client-ip": IP_RU }, USER);
    await h.flush();
    expect(h.writes()).toEqual([]);
  });
  it("looks at a user at most once per source per day, and again the next day", async () => {
    const h = harness();
    for (let i = 0; i < 5; i++) h.rec.observe({ "fly-client-ip": IP_RU }, USER);
    await h.flush();
    expect(h.deps.schedule).toHaveBeenCalledTimes(1);
    expect(h.reads()).toHaveLength(1);
    // The app's phone-status request carries the SIM country: a different source, so it gets its own look that day.
    h.rec.observe({ "x-mm-sim-country": "RU", "fly-client-ip": IP_RU }, USER);
    await h.flush();
    expect(h.reads()).toHaveLength(2);
    h.advance(24 * 3600_000);
    h.rec.observe({ "fly-client-ip": IP_RU }, USER);
    await h.flush();
    expect(h.reads()).toHaveLength(3);
    expect(h.writes()).toHaveLength(2); // ip, then sim; the next day nothing changed
  });
  it("two users do not share a throttle slot", async () => {
    const h = harness();
    h.rec.observe({ "fly-client-ip": IP_RU }, USER);
    h.rec.observe({ "fly-client-ip": IP_UZ }, "22222222-2222-4222-8222-222222222222");
    await h.flush();
    expect(h.writes()).toHaveLength(2);
  });
});

describe("recorder: failures never reach the request", () => {
  it("a store that throws is swallowed and the user is retried on the next request", async () => {
    const h = harness();
    let boom = true;
    h.store.fail = () => (boom ? new Error("db down") : null);
    expect(() => h.rec.observe({ "fly-client-ip": IP_RU }, USER)).not.toThrow();
    await h.flush();
    expect(h.rows.has(USER)).toBe(false);
    boom = false;
    h.rec.observe({ "fly-client-ip": IP_RU }, USER);
    await h.flush();
    expect(h.rows.get(USER)).toEqual({ country: "RU", source: "ip" });
  });
  it("pauses after repeated failures instead of hammering a broken database, then resumes", async () => {
    const h = harness();
    h.store.fail = () => new Error("db down");
    for (let i = 0; i < 5; i++) { h.rec.observe({ "fly-client-ip": IP_RU }, `00000000-0000-4000-8000-00000000000${i}`); await h.flush(); }
    expect(h.warns.filter((w) => /paused/.test(w))).toHaveLength(1);
    const readsBefore = h.reads().length;
    h.rec.observe({ "fly-client-ip": IP_RU }, "00000000-0000-4000-8000-0000000000aa");
    await h.flush();
    expect(h.reads().length).toBe(readsBefore);
    h.advance(11 * 60_000);
    h.store.fail = () => null;
    h.rec.observe({ "fly-client-ip": IP_RU }, "00000000-0000-4000-8000-0000000000aa");
    await h.flush();
    expect(h.rows.get("00000000-0000-4000-8000-0000000000aa")).toEqual({ country: "RU", source: "ip" });
  });
  it("missing columns (migration not applied) pause quietly with one line, no per-request noise, and recover", async () => {
    const h = harness();
    h.store.fail = () => new ColumnMissingError();
    for (let i = 0; i < 20; i++) { h.rec.observe({ "fly-client-ip": IP_RU }, `00000000-0000-4000-8000-0000000000${String(i).padStart(2, "0")}`); await h.flush(); }
    expect(h.warns).toHaveLength(1);
    expect(h.reads()).toHaveLength(1);
    h.advance(16 * 60_000);
    h.store.fail = () => null;
    h.rec.observe({ "fly-client-ip": IP_RU }, USER);
    await h.flush();
    expect(h.rows.get(USER)).toEqual({ country: "RU", source: "ip" });
  });
  it("a throwing flag, scheduler, lookup or header reader never throws out of observe()", async () => {
    const h1 = harness(); h1.deps.enabled.mockImplementation(() => { throw new Error("x"); });
    expect(() => h1.rec.observe({ "fly-client-ip": IP_RU }, USER)).not.toThrow();
    const h2 = harness(); h2.deps.schedule.mockImplementation(() => { throw new Error("x"); });
    expect(() => h2.rec.observe({ "fly-client-ip": IP_RU }, USER)).not.toThrow();
    const h3 = harness(); h3.deps.trustedHeader.mockImplementation(() => { throw new Error("x"); });
    expect(() => h3.rec.observe({ "fly-client-ip": IP_RU }, USER)).not.toThrow();
    const h4 = harness({ ipDb: { lookup: () => { throw new Error("x"); }, sizes: { v4: 0, v6: 0 } } });
    expect(() => h4.rec.observe({ "fly-client-ip": IP_RU }, USER)).not.toThrow();
    await h4.flush();
    expect(h4.writes()).toEqual([]);
  });
  it("hostile header values (arrays, huge strings, objects) are ignored without throwing", async () => {
    const h = harness();
    expect(() => h.rec.observe({ "fly-client-ip": ["a", "b"] as any, "x-mm-sim-country": "R".repeat(100_000) }, USER)).not.toThrow();
    await h.flush();
    expect(h.writes()).toEqual([]);
  });
});

describe("the address is never kept", () => {
  it("is not in any log, warning or store call, including during a failure", async () => {
    const logs: string[] = [];
    const spies = (["log", "warn", "error", "info", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { logs.push(a.map(String).join(" ")); }));
    const h = harness();
    h.store.fail = () => new Error(`insert failed for ${USER}`);
    h.rec.observe({ "fly-client-ip": IP_RU }, USER);
    await h.flush();
    h.store.fail = () => null;
    h.rec.observe({ "fly-client-ip": IP_RU }, USER);
    await h.flush();
    spies.forEach((s) => s.mockRestore());
    expect(JSON.stringify(h.calls) + logs.join("\n") + h.warns.join("\n")).not.toContain(IP_RU);
  });
  it("no console call in the country modules mentions an address or a request header", () => {
    for (const f of ["src/services/userCountry.ts", "src/lib/geoCountry.ts", "src/lib/geoCountryDownload.ts"]) {
      const text = readFileSync(join(__dirname, "..", f), "utf8");
      for (const line of text.split("\n").filter((l) => /console\.(log|warn|error|info|debug)/.test(l))) {
        expect(line, `${f}: ${line.trim()}`).not.toMatch(/\bip\b|headers|fly-client|\bo\./i);
      }
    }
  });
});

describe("range file location", () => {
  it("is unset by default, a path as given, or the free download for 'auto'", async () => {
    expect(await resolveIpDbPath({})).toBeNull();
    expect(await resolveIpDbPath({ USER_COUNTRY_IP_DB: "  " })).toBeNull();
    expect(await resolveIpDbPath({ USER_COUNTRY_IP_DB: "/data/x.csv.gz" })).toBe("/data/x.csv.gz");
    const ensureFile = vi.fn(async (dir: string) => `${dir}/dbip.csv.gz`);
    expect(await resolveIpDbPath({ USER_COUNTRY_IP_DB: "auto" }, { ensureFile, tmp: () => "/tmp/x" })).toBe("/tmp/x/dbip.csv.gz");
    expect(ensureFile).toHaveBeenCalledWith("/tmp/x");
  });
});
