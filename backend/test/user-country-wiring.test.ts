import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// What the Supabase admin client was asked, and what each test wants it to answer.
const profile = { row: { country: null as string | null, country_source: null as string | null } as any, selectError: null as any, updateError: null as any };
const asked: Array<{ op: string; table: string; arg?: any; eq?: [string, any]; cols?: string }> = [];
vi.mock("../src/lib/supabase.js", () => ({
  supabaseAdmin: {
    from: (table: string) => {
      const q: any = { _op: "select", _cols: "", _arg: undefined as any };
      q.select = (cols: string) => { q._cols = cols; return q; };
      q.update = (arg: any) => { q._op = "update"; q._arg = arg; return q; };
      q.eq = (c: string, v: any) => { q._eq = [c, v]; return q; };
      const done = (data: any, error: any) => { asked.push({ op: q._op, table, arg: q._arg, eq: q._eq, cols: q._cols }); return { data, error }; };
      q.maybeSingle = async () => done(profile.selectError ? null : profile.row, profile.selectError);
      q.then = (res: any, rej: any) => Promise.resolve(done(null, profile.updateError)).then(res, rej);
      return q;
    },
  },
}));

let getUserImpl: () => Promise<any>;
vi.mock("@supabase/supabase-js", () => ({ createClient: vi.fn(() => ({ auth: { getUser: () => getUserImpl() } })) }));
vi.mock("../src/config/index.js", () => ({ config: { SUPABASE_URL: "https://x.supabase.co", SUPABASE_ANON_KEY: "anon", AUTH_TIMEOUT_MS: 50 } }));

const { authenticate } = await import("../src/middleware/auth.js");
const { supabaseStore, ColumnMissingError, setIpDbForTests } = await import("../src/services/userCountry.js");
const { buildCountryDb } = await import("../src/lib/geoCountry.js");

// The recorder keeps a once-a-day memory per user, so every test signs in as a user of its own.
let n = 0;
let USER = "";
const IP = "192.0.2.10"; // documentation range

function call(headers: Record<string, string> = {}) {
  const req: any = { method: "GET", path: "/", headers: { authorization: "Bearer tok", ...headers } };
  const res: any = { statusCode: 200, body: undefined, status(c: number) { res.statusCode = c; return res; }, json(b: any) { res.body = b; return res; } };
  const next = vi.fn();
  return authenticate(req, res, next).then(() => ({ req, res, next }));
}
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };

beforeEach(() => {
  asked.length = 0;
  USER = `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
  profile.row = { country: null, country_source: null };
  profile.selectError = null;
  profile.updateError = null;
  const me = USER;
  getUserImpl = async () => ({ data: { user: { id: me, email: "a@b.c", role: "authenticated" } }, error: null });
  setIpDbForTests(buildCountryDb(["192.0.2.0,192.0.2.255,RU"]));
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); setIpDbForTests(null); });

describe("authenticate with the flag off (the default)", () => {
  it("behaves as before and touches nothing: no scheduling, no database call", async () => {
    const { req, res, next } = await call({ "fly-client-ip": IP, "x-mm-sim-country": "RU" });
    await settle();
    expect(req.user).toEqual({ id: USER, email: "a@b.c", role: "authenticated" });
    expect(res.statusCode).toBe(200);
    expect(next).toHaveBeenCalledTimes(1);
    expect(asked).toEqual([]);
  });
  it("still answers 401 for a bad token without looking at the country", async () => {
    getUserImpl = async () => ({ data: { user: null }, error: { name: "AuthApiError", status: 401, message: "bad" } });
    const { res, next } = await call({ "fly-client-ip": IP });
    await settle();
    expect(res.statusCode).toBe(401);
    expect(next).not.toHaveBeenCalled();
    expect(asked).toEqual([]);
  });
});

describe("authenticate with USER_COUNTRY_ENABLED=true", () => {
  beforeEach(() => { vi.stubEnv("USER_COUNTRY_ENABLED", "true"); });

  it("answers exactly as before, and the profile is updated afterwards with the code and source only", async () => {
    const { req, res, next } = await call({ "fly-client-ip": IP });
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.statusCode).toBe(200);
    expect(req.user.id).toBe(USER);
    expect(asked).toEqual([]); // nothing ran before authenticate returned
    await settle();
    const select = asked.find((a) => a.op === "select")!;
    expect(select.table).toBe("profiles");
    expect(select.cols).toBe("country, country_source");
    expect(select.eq).toEqual(["id", USER]);
    const update = asked.find((a) => a.op === "update")!;
    expect(Object.keys(update.arg).sort()).toEqual(["country", "country_source", "country_updated_at"]);
    expect(update.arg.country).toBe("RU");
    expect(update.arg.country_source).toBe("ip");
    expect(update.eq).toEqual(["id", USER]);
    expect(JSON.stringify(asked)).not.toContain(IP);
  });

  it("a request with no usable address or header does nothing", async () => {
    await call({ "x-forwarded-for": IP });
    await settle();
    expect(asked).toEqual([]);
  });

  // Last on purpose: a missing column pauses the shared recorder for 15 minutes.
  it("never fails or delays a request when the database errors, or the columns do not exist yet", async () => {
    profile.selectError = { code: "42703", message: 'column "country" does not exist' };
    const a = await call({ "fly-client-ip": IP });
    expect(a.next).toHaveBeenCalledTimes(1);
    expect(a.res.statusCode).toBe(200);
    await settle();
    expect(asked.map((x) => x.op)).toEqual(["select"]); // it did try, was told the column is missing, and stopped
  });
});

describe("supabaseStore", () => {
  it("read maps the row, a missing row, and errors", async () => {
    profile.row = { country: "UZ", country_source: "sim" };
    expect(await supabaseStore.read(USER)).toEqual({ country: "UZ", source: "sim" });
    profile.row = null;
    expect(await supabaseStore.read(USER)).toBeUndefined();
    profile.selectError = { code: "42703" };
    await expect(supabaseStore.read(USER)).rejects.toBeInstanceOf(ColumnMissingError);
    profile.selectError = { code: "PGRST204" };
    await expect(supabaseStore.read(USER)).rejects.toBeInstanceOf(ColumnMissingError);
    profile.selectError = { code: "57014" };
    await expect(supabaseStore.read(USER)).rejects.toThrow("57014");
  });
  it("write sets exactly three columns on the user's own row and maps errors", async () => {
    await supabaseStore.write(USER, { country: "NG", source: "ip" }, "2026-11-30T00:00:00.000Z");
    expect(asked.at(-1)).toMatchObject({ op: "update", table: "profiles", eq: ["id", USER], arg: { country: "NG", country_source: "ip", country_updated_at: "2026-11-30T00:00:00.000Z" } });
    profile.updateError = { code: "42703" };
    await expect(supabaseStore.write(USER, { country: "NG", source: "ip" }, "x")).rejects.toBeInstanceOf(ColumnMissingError);
    profile.updateError = { code: "23514" };
    await expect(supabaseStore.write(USER, { country: "NG", source: "ip" }, "x")).rejects.toThrow("23514");
  });
});
