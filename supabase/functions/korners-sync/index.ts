/* korners-sync: copies Korners OMS teams and visits into korners_team / korners_task (7 Dec 2026).
 *
 * Korners (https://oms.kurtains.app) is Kurtains' own OMS. Its Team Availability screen reads two JSON
 * endpoints, and so does this function:
 *   GET /api/teams?perPage=200
 *   GET /api/tasks?datePreset=custom&dateFrom=YYYY-MM-DD&dateTo=YYYY-MM-DD&perPage=1000[&page=N]
 * Korners has no API key: it signs in with POST /api/auth/login {email, password} and a session cookie.
 * The account lives in the Edge Function secrets KORNERS_EMAIL / KORNERS_PASSWORD, which the user sets in
 * the Supabase dashboard. They are never in the app, the repo, a response or a log line.
 *
 * 11 Dec 2026: ALSO called on a schedule by pg_cron through fn_korners_run_sync(), which sends the Vault secret
 * korners_sync_secret in an x-sync-key header (the same pattern as punctuality-sync). Every scheduled run writes
 * one row to korners_sync_run. Keep verify_jwt = true (the cron sends the public anon key as its Bearer).
 *
 * Caller: a signed-in person of the ops app (the Step scheduler, when it opens a day in a Korners mode or
 * on its Refresh button). verify_jwt does not reject a MISSING Authorization header, so the function
 * asks Supabase Auth who the token belongs to and refuses anything that is not a real user.
 *
 * Korners' answer is untrusted text: every field is parsed to a fixed type. Visits that left the window
 * (moved to another date, deleted) are removed, but never on a thin read.
 */
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const KORNERS = "https://oms.kurtains.app";
const MAX_DAYS = 31;

const ALLOWED_ORIGINS = ["https://handpickedfurniture.github.io", "http://localhost:8124", "http://127.0.0.1:8124"];
function cors(origin: string | null) {
  const allow = origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-sync-key",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

const sbHeaders = { apikey: SERVICE_KEY, Authorization: "Bearer " + SERVICE_KEY, "Content-Type": "application/json" };
async function sb(path: string, init: RequestInit = {}) {
  const r = await fetch(SUPABASE_URL + "/rest/v1/" + path, {
    ...init, headers: { ...sbHeaders, ...(init.headers as Record<string, string> ?? {}) },
  });
  const t = await r.text();
  if (!r.ok) throw new Error("db " + r.status + " " + path.slice(0, 40) + ": " + t.slice(0, 200));
  return t ? JSON.parse(t) : null;
}

const sameSecret = (a: string, b: string) => {
  if (!a || !b || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
};

const str = (v: unknown, max = 300): string | null => {
  if (v === null || v === undefined) return null;
  const s = String(v).replace(/\s+/g, " ").trim();
  return s ? s.slice(0, max) : null;
};
const int = (v: unknown): number | null => { const n = Number(v); return Number.isFinite(n) ? Math.round(n) : null; };
const isoDay = (v: unknown): string | null => { const s = String(v ?? ""); return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null; };
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
// UTC ISO -> HH:MM in Dubai (UTC+4 all year, no daylight saving)
function dubaiHm(v: unknown): string | null {
  const d = new Date(String(v ?? ""));
  if (isNaN(d.getTime())) return null;
  const x = new Date(d.getTime() + 4 * 3600 * 1000);
  return String(x.getUTCHours()).padStart(2, "0") + ":" + String(x.getUTCMinutes()).padStart(2, "0");
}
// the Dubai calendar day of a scheduledStart, else the scheduledDate's own day
function dubaiDay(start: unknown, date: unknown): string | null {
  const d = new Date(String(start ?? ""));
  if (!isNaN(d.getTime())) return new Date(d.getTime() + 4 * 3600 * 1000).toISOString().slice(0, 10);
  return isoDay(date);
}

async function signIn(): Promise<string> {
  const email = Deno.env.get("KORNERS_EMAIL"), password = Deno.env.get("KORNERS_PASSWORD");
  if (!email || !password) throw Object.assign(new Error("Korners is not set up yet: the KORNERS_EMAIL / KORNERS_PASSWORD secrets are missing."), { status: 503 });
  const r = await fetch(KORNERS + "/api/auth/login", {
    method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ email, password }), redirect: "manual",
  });
  await r.text();
  if (!r.ok) throw Object.assign(new Error("Korners refused the sign-in (" + r.status + "). Check the KORNERS_EMAIL / KORNERS_PASSWORD secrets."), { status: 502 });
  const parts = (r.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).filter(Boolean);
  if (!parts.length) throw Object.assign(new Error("Korners signed in but sent no session."), { status: 502 });
  return parts.join("; ");
}

async function kget(cookie: string, path: string) {
  const r = await fetch(KORNERS + path, { headers: { Cookie: cookie, Accept: "application/json" } });
  const t = await r.text();
  if (!r.ok) throw Object.assign(new Error("Korners " + r.status + " on " + path.split("?")[0]), { status: 502 });
  try { return JSON.parse(t); } catch { throw Object.assign(new Error("Korners sent something that is not JSON on " + path.split("?")[0]), { status: 502 }); }
}

// 'Handpicked · Dubai - Team 1' -> label 'Dubai - Team 1'
function teamRow(t: Record<string, any>, stamp: string) {
  const name = str(t.name, 120) ?? "";
  const label = name.includes("·") ? name.split("·").slice(1).join("·").trim() : name;
  const m = label.match(/team\s*(\d+)/i);
  const sched = t.schedule && typeof t.schedule === "object" ? t.schedule : {};
  const start = str(t.startingTime ?? sched.start, 5), end = str(sched.end, 5);
  return {
    id: str(t.id, 64), name, label: label || name,
    supplier: str(t.installationSupplier?.name, 80), vertical: str(t.vertical?.code, 40),
    city: str(t.city, 40), team_no: m ? Number(m[1]) : null, active: t.active !== false,
    starting_time: start && HHMM.test(start) ? start : null, end_time: end && HHMM.test(end) ? end : null,
    capacity_min: int(t.maxCapacityMinsPerDay), synced_at: stamp,
  };
}

function taskRow(t: Record<string, any>, stamp: string) {
  const o = t.order && typeof t.order === "object" ? t.order : {};
  const c = o.customer && typeof o.customer === "object" ? o.customer : {};
  const st = str(t.startTime, 5);
  const start = t.scheduledStart ? dubaiHm(t.scheduledStart) : (st && HHMM.test(st) ? st : null);
  const woo = str(o.woocommerceOrderId, 20);
  return {
    id: str(t.id, 64), number: str(t.number, 40), task_type: str(t.taskType, 40), status: str(t.status, 40),
    order_id: woo && /^\d+$/.test(woo) ? woo : null, order_ref: str(o.number, 40),
    city: str(o.city ?? c.city, 40), team_id: str(t.teamId, 64),
    scheduled_date: dubaiDay(t.scheduledStart, t.scheduledDate),
    start_local: start, end_local: t.scheduledEnd ? dubaiHm(t.scheduledEnd) : null,
    est_min: int(t.estDurationMin), schedule_held: !!t.scheduleHeld, items_held: !!t.itemsHeld, is_issue: !!t.issueId,
    customer_name: str(c.fullName, 120), phone: str(c.phone, 40), address: str(c.address, 400),
    notes: str(typeof t.notes === "string" ? t.notes : null, 1000), synced_at: stamp,
  };
}

async function upsert(table: string, rows: unknown[]) {
  for (let i = 0; i < rows.length; i += 500) {
    await sb(table + "?on_conflict=id", {
      method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify(rows.slice(i, i + 500)),
    });
  }
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin");
  const headers = { ...cors(origin), "Content-Type": "application/json" };
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers });
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(origin) });
  if (req.method !== "POST") return reply(405, { error: "POST only" });

  // who is calling: either the scheduled job (x-sync-key = Vault secret korners_sync_secret, held only by
  // fn_korners_run_sync) or a real signed-in user. Never the public key alone and never nobody.
  const syncKey = req.headers.get("x-sync-key") ?? "";
  let byCron = false;
  if (syncKey) {
    try {
      const want = String(await sb("rpc/fn_wa_secret", { method: "POST", body: JSON.stringify({ p_name: "korners_sync_secret" }) }) ?? "");
      byCron = sameSecret(syncKey, want);
    } catch { byCron = false; }
    if (!byCron) return reply(403, { error: "forbidden" });
  } else {
    const authz = req.headers.get("Authorization") ?? "";
    if (!/^bearer\s+\S+/i.test(authz)) return reply(401, { error: "Not signed in" });
    const who = await fetch(SUPABASE_URL + "/auth/v1/user", { headers: { apikey: ANON_KEY || SERVICE_KEY, Authorization: authz } });
    const user = who.ok ? await who.json().catch(() => null) : null;
    if (!user || !user.id) return reply(401, { error: "Not signed in" });
  }

  let body: { from?: string; to?: string; trigger?: string } = {};
  try { body = await req.json(); } catch { /* empty is fine */ }
  // every scheduled run leaves one row (korners_sync_run), so a silent failure shows up
  const logRun = async (result: unknown, error: string | null) => {
    if (!byCron) return;
    try {
      await sb("korners_sync_run", {
        method: "POST", headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ at: new Date().toISOString(), trigger: String(body.trigger ?? "cron").slice(0, 40), result, error }),
      });
    } catch { /* the response still carries it */ }
  };
  const today = new Date(Date.now() + 4 * 3600 * 1000).toISOString().slice(0, 10);
  const from = isoDay(body.from) ?? today;
  const to = isoDay(body.to) ?? from;
  const span = (Date.parse(to) - Date.parse(from)) / 86400000;
  if (!(span >= 0 && span < MAX_DAYS)) return reply(400, { error: `from..to must be 0 to ${MAX_DAYS - 1} days apart` });

  try {
    const cookie = await signIn();
    const stamp = new Date().toISOString();

    const tj = await kget(cookie, "/api/teams?perPage=200");
    const teams = (Array.isArray(tj?.items) ? tj.items : []).map((t: any) => teamRow(t, stamp)).filter((t: any) => t.id && t.name);
    if (teams.length) await upsert("korners_team", teams);

    const items: any[] = [];
    for (let page = 1; page <= 10; page++) {
      const q = `/api/tasks?datePreset=custom&dateFrom=${from}&dateTo=${to}&perPage=1000` + (page > 1 ? `&page=${page}` : "");
      const j = await kget(cookie, q);
      if (Array.isArray(j?.items)) items.push(...j.items);
      if (!(Number(j?.totalPages) > page)) break;
    }
    const tasks = items.map((t) => taskRow(t, stamp)).filter((t) => t.id && t.scheduled_date);
    if (tasks.length) await upsert("korners_task", tasks);

    // visits stored for this window that Korners no longer lists there (moved or deleted); skipped on a thin read
    const window = `scheduled_date=gte.${from}&scheduled_date=lte.${to}`;
    const stale = await sb(`korners_task?${window}&synced_at=lt.${encodeURIComponent(stamp)}&select=id&limit=5000`) ?? [];
    let removed = 0, kept = "";
    if (stale.length) {
      if (stale.length > tasks.length) kept = `left ${stale.length} older visits in place: Korners returned only ${tasks.length}`;
      else { await sb(`korners_task?${window}&synced_at=lt.${encodeURIComponent(stamp)}`, { method: "DELETE" }); removed = stale.length; }
    }
    const out = { ok: true, from, to, teams: teams.length, tasks: tasks.length, removed, note: kept || undefined, synced_at: stamp };
    await logRun(out, null);
    return reply(200, out);
  } catch (e) {
    const status = (e as any)?.status ?? 500;
    const msg = String((e as Error)?.message ?? e);
    await logRun(null, msg.slice(0, 300));
    return reply(status, { error: msg });
  }
});
