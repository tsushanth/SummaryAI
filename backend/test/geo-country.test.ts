import { describe, it, expect, vi, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCountryDb, createCountryDbBuilder, dbipFileNames, isoCountry, loadCountryDb, parseIp } from "../src/lib/geoCountry.js";
import { ensureDbipFile } from "../src/lib/geoCountryDownload.js";

// Every address here is from a documentation range (RFC 5737 for IPv4, RFC 3849 for IPv6): none belongs to a real person.
const FIXTURE = [
  "first_ip,last_ip,country",
  "0.0.0.0,0.255.255.255,ZZ",
  "192.0.2.0,192.0.2.255,RU",
  "198.51.100.0,198.51.100.255,UZ",
  '"203.0.113.0","203.0.113.255","NG"',
  "203.0.114.0,203.0.114.255,ZZ",
  "2001:db8::,2001:db8:ffff:ffff:ffff:ffff:ffff:ffff,NG",
  "2001:db9::,2001:db9:ffff:ffff:ffff:ffff:ffff:ffff,RU",
  "not,a,range",
  "",
];

describe("isoCountry", () => {
  it("accepts assigned codes in any case and rejects everything else", () => {
    expect(isoCountry("ru")).toBe("RU");
    expect(isoCountry(" Uz ")).toBe("UZ");
    expect(isoCountry("XK")).toBe("XK");
    for (const bad of ["ZZ", "XX", "T1", "AA", "R", "RUS", "", "1A", null, undefined, 5, {}]) expect(isoCountry(bad as any)).toBeNull();
  });
});

describe("parseIp", () => {
  it("parses IPv4 and IPv6 and treats IPv4-mapped IPv6 as IPv4", () => {
    expect(parseIp("192.0.2.1")).toEqual({ v: 4, n: 3221225985 });
    expect(parseIp("::ffff:192.0.2.1")).toEqual({ v: 4, n: 3221225985 });
    expect(parseIp("::ffff:c000:201")).toEqual({ v: 4, n: 3221225985 });
    expect(parseIp("2001:db8::1")).toEqual({ v: 6, hi: 0x20010db800000000n });
    expect(parseIp("2001:0db8:0000:0000:0000:0000:0000:0001")).toEqual({ v: 6, hi: 0x20010db800000000n });
    expect(parseIp("::")).toEqual({ v: 6, hi: 0n });
    expect(parseIp("1:2:3:4:5:6:192.0.2.1")).toEqual({ v: 6, hi: 0x0001000200030004n });
  });
  it("rejects anything that is not a plain address", () => {
    for (const bad of ["", " ", "999.1.1.1", "1.2.3", "1.2.3.4.5", "01.2.3.4x", "::g", "1::2::3", "fe80::1%eth0", "2001:db8:::1", "http://1.2.3.4", "1.2.3.4, 5.6.7.8", "a".repeat(60), null, undefined, 7, ["1.2.3.4"]]) {
      expect(parseIp(bad as any), String(bad)).toBeNull();
    }
  });
});

describe("country lookup", () => {
  const db = buildCountryDb(FIXTURE);
  it("finds the country for addresses inside a range, at both edges", () => {
    expect(db.lookup("192.0.2.0")).toBe("RU");
    expect(db.lookup("192.0.2.99")).toBe("RU");
    expect(db.lookup("192.0.2.255")).toBe("RU");
    expect(db.lookup("198.51.100.7")).toBe("UZ");
    expect(db.lookup("203.0.113.200")).toBe("NG");
    expect(db.lookup("2001:db8::1")).toBe("NG");
    expect(db.lookup("2001:db9:1234::1")).toBe("RU");
    expect(db.lookup("::ffff:192.0.2.5")).toBe("RU");
  });
  it("answers null for unknown, out-of-range, unknown-country (ZZ) and junk input", () => {
    for (const ip of ["192.0.1.255", "192.0.3.0", "203.0.114.5", "0.0.0.5", "8.8.8.8", "2001:dba::1", "2001:db7::1", "nope", "", undefined, null]) {
      expect(db.lookup(ip as any), String(ip)).toBeNull();
    }
  });
  it("skips header, blank and malformed lines and reports the range counts", () => {
    expect(db.sizes).toEqual({ v4: 3, v6: 2 });
  });
  it("sorts a file that is not in order", () => {
    const shuffled = buildCountryDb(["198.51.100.0,198.51.100.255,UZ", "192.0.2.0,192.0.2.255,RU", "2001:db9::,2001:db9:ffff:ffff:ffff:ffff:ffff:ffff,RU", "2001:db8::,2001:db8:ffff:ffff:ffff:ffff:ffff:ffff,NG"]);
    expect(shuffled.lookup("192.0.2.1")).toBe("RU");
    expect(shuffled.lookup("198.51.100.1")).toBe("UZ");
    expect(shuffled.lookup("2001:db8::5")).toBe("NG");
  });
  it("an empty or hostile line never throws", () => {
    const b = createCountryDbBuilder();
    for (const l of ["", ",,", "1.2.3.4,1.2.3.1,RU", "1.2.3.4,::1,RU", "a,b,c", "\u0000,\u0000,RU"]) expect(() => b.add(l)).not.toThrow();
    expect(b.finish().sizes).toEqual({ v4: 0, v6: 0 });
  });
});

describe("loadCountryDb", () => {
  const dirs: string[] = [];
  const tmp = () => { const d = mkdtempSync(join(tmpdir(), "geo-test-")); dirs.push(d); return d; };
  afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });
  const text = FIXTURE.join("\n");

  it("reads a plain and a gzip file", async () => {
    const d = tmp();
    writeFileSync(join(d, "a.csv"), text);
    writeFileSync(join(d, "b.csv.gz"), gzipSync(text));
    for (const f of ["a.csv", "b.csv.gz"]) {
      const db = await loadCountryDb(join(d, f), { minV4: 3 });
      expect(db.lookup("198.51.100.1")).toBe("UZ");
    }
  });
  it("refuses a file with too few IPv4 ranges (a cut download must not replace a good database)", async () => {
    const d = tmp();
    writeFileSync(join(d, "a.csv"), text);
    await expect(loadCountryDb(join(d, "a.csv"))).rejects.toThrow(/too small/);
  });
  it("refuses a file over the size cap, a corrupt gzip file and a missing file", async () => {
    const d = tmp();
    writeFileSync(join(d, "a.csv"), text);
    await expect(loadCountryDb(join(d, "a.csv"), { minV4: 1, maxBytes: 50 })).rejects.toThrow(/too large/);
    writeFileSync(join(d, "bad.csv.gz"), "this is not gzip");
    await expect(loadCountryDb(join(d, "bad.csv.gz"), { minV4: 1 })).rejects.toBeTruthy();
    await expect(loadCountryDb(join(d, "missing.csv"), { minV4: 1 })).rejects.toBeTruthy();
  });
});

describe("DB-IP download", () => {
  const dirs: string[] = [];
  const tmp = () => { const d = mkdtempSync(join(tmpdir(), "geo-dl-")); dirs.push(d); return d; };
  afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });
  const big = Buffer.alloc(1_200_000, 1);
  const ok = () => new Response(big, { status: 200 });

  it("names this month's file first and last month's second, across a year boundary", () => {
    expect(dbipFileNames(new Date(Date.UTC(2026, 10, 30)))).toEqual(["dbip-country-lite-2026-11.csv.gz", "dbip-country-lite-2026-10.csv.gz"]);
    expect(dbipFileNames(new Date(Date.UTC(2027, 0, 1)))).toEqual(["dbip-country-lite-2027-01.csv.gz", "dbip-country-lite-2026-12.csv.gz"]);
  });
  it("downloads once and reuses the file afterwards without any network call", async () => {
    const dir = tmp();
    const fetchImpl = vi.fn(async () => ok());
    const now = () => new Date(Date.UTC(2026, 10, 30));
    const p1 = await ensureDbipFile({ fetchImpl: fetchImpl as any, now, dir });
    expect(p1.endsWith("dbip-country-lite-2026-11.csv.gz")).toBe(true);
    expect(fetchImpl.mock.calls[0][0]).toBe("https://download.db-ip.com/free/dbip-country-lite-2026-11.csv.gz");
    const p2 = await ensureDbipFile({ fetchImpl: fetchImpl as any, now, dir });
    expect(p2).toBe(p1);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(readdirSync(dir).filter((f) => f.endsWith(".part"))).toEqual([]);
  });
  it("falls back to last month's file when this month's is not published yet", async () => {
    const dir = tmp();
    const fetchImpl = vi.fn(async (url: string) => (url.includes("2026-12") ? new Response("", { status: 404 }) : ok()));
    const p = await ensureDbipFile({ fetchImpl: fetchImpl as any, now: () => new Date(Date.UTC(2026, 11, 1)), dir });
    expect(p.endsWith("2026-11.csv.gz")).toBe(true);
  });
  it("throws (and leaves nothing behind) when neither file can be had, or the body is too small", async () => {
    const dir = tmp();
    const now = () => new Date(Date.UTC(2026, 10, 30));
    await expect(ensureDbipFile({ fetchImpl: (async () => new Response("", { status: 500 })) as any, now, dir })).rejects.toThrow(/unavailable/);
    await expect(ensureDbipFile({ fetchImpl: (async () => new Response("tiny", { status: 200 })) as any, now, dir })).rejects.toThrow(/unavailable/);
    await expect(ensureDbipFile({ fetchImpl: (async () => { throw new Error("offline"); }) as any, now, dir })).rejects.toThrow(/unavailable/);
    expect(readdirSync(dir)).toEqual([]);
    expect(existsSync(dir)).toBe(true);
  });
});
