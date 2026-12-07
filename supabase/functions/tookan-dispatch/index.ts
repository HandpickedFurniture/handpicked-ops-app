/* tookan-dispatch: put a Step-scheduler plan on Tookan from the cloud (7 Dec 2026).
 *
 * Replaces "download the plan JSON and ask Claude to click through Tookan". Stage 3 of #/stepper sends its
 * plan here; this function reads the day's Tookan tasks through the official API and says, per order, what
 * has to change: the task is on the wrong agent (assign), there is no task yet (create), it is fine (ok),
 * or it cannot be touched (started / finished / two tasks / no agent for the team). A person looks at that
 * list and presses Apply; only then does anything change on Tookan.
 *
 *   action "check"   -> how many agents and tasks the key sees for a date, and the FIELD NAMES of one task
 *                       (no customer data). For proving the key and the API shapes.
 *   action "preview" -> the per-order list. Changes nothing.
 *   action "apply"   -> recomputes the list here (the browser's list is never trusted), then reassigns
 *                       (the orders in `assign`) and creates (the orders in `create`), re-reads Tookan and
 *                       returns what is still not right. Every call is written to tookan_dispatch_log.
 *
 * Team -> agent: the number in the team's name ("Team 3 Ikbal & Kaleem", "Dubai - Team 3") -> the agent
 * named "Handpicked T3". Tasks of the day that are not in the plan (Abu Dhabi, Floorz, other days' moves)
 * are never touched.
 *
 * The key lives in the Edge Function secret TOOKAN_API_KEY, set by the user in the Supabase dashboard
 * (Tookan > Settings > API Keys, the V2 key). It is never in the app, the repo, a response or a log line.
 * Callers: signed-in people with the 'ops' role only (verify_jwt does not reject a MISSING header, so the
 * function asks Supabase Auth itself).
 */
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const TOOKAN = "https://api.tookanapp.com/v2/";
const DUBAI_TZ = "-240";            // Tookan: minutes from UTC, sign inverted (UTC+4 -> -240)
const FOS = 3;                      // job_type of a Field Workforce task (the Makan import and hand-made ones)
const MIN_WINDOW_MIN = 120;         // a task's window is at least 2 h from the booked time

const ALLOWED_ORIGINS = ["https://handpickedfurniture.github.io", "http://localhost:8124", "http://127.0.0.1:8124"];
function cors(origin: string | null) {
  const allow = origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}
const fail = (status: number, msg: string) => Object.assign(new Error(msg), { status });

const sbHeaders = { apikey: SERVICE_KEY, Authorization: "Bearer " + SERVICE_KEY, "Content-Type": "application/json" };
async function sb(path: string, init: RequestInit = {}) {
  const r = await fetch(SUPABASE_URL + "/rest/v1/" + path, { ...init, headers: { ...sbHeaders, ...(init.headers as Record<string, string> ?? {}) } });
  const t = await r.text();
  if (!r.ok) throw new Error("db " + r.status + " " + path.slice(0, 40) + ": " + t.slice(0, 200));
  return t ? JSON.parse(t) : null;
}

const str = (v: unknown, max = 300): string => (v === null || v === undefined ? "" : String(v).replace(/\s+/g, " ").trim().slice(0, max));
const isoDay = (v: unknown): string | null => { const s = String(v ?? ""); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null; };
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/* Tookan dates come as "2026-12-08 09:30:00", "12/08/2026 09:30 am" or ISO with Z (UTC): give HH:MM Dubai. */
function hm(v: unknown): string | null {
  const s = str(v, 40);
  if (!s) return null;
  if (/Z$|[+-]\d\d:\d\d$/.test(s) && s.includes("T")) {
    const d = new Date(s); if (isNaN(d.getTime())) return null;
    const x = new Date(d.getTime() + 4 * 3600e3);
    return String(x.getUTCHours()).padStart(2, "0") + ":" + String(x.getUTCMinutes()).padStart(2, "0");
  }
  const m = s.match(/(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?/i);
  if (!m) return null;
  let h = Number(m[1]); const ap = (m[3] || "").toLowerCase();
  if (ap === "pm" && h < 12) h += 12; if (ap === "am" && h === 12) h = 0;
  return String(h).padStart(2, "0") + ":" + m[2];
}
function addMin(date: string, time: string, min: number): string {
  const d = new Date(`${date}T${time}:00Z`); d.setUTCMinutes(d.getUTCMinutes() + min);
  return d.toISOString().slice(0, 10) + " " + d.toISOString().slice(11, 16) + ":00";
}

async function tk(path: string, body: Record<string, unknown>) {
  const key = Deno.env.get("TOOKAN_API_KEY");
  if (!key) throw fail(503, "Tookan is not set up yet: the TOOKAN_API_KEY secret is missing.");
  const r = await fetch(TOOKAN + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, api_key: key }) });
  const t = await r.text();
  let j: any; try { j = JSON.parse(t); } catch { throw fail(502, `Tookan sent something that is not JSON on ${path} (${r.status})`); }
  const status = Number(j?.status ?? j?.Status);
  if (status === 101) throw fail(502, "Tookan refused the key (INVALID_KEY). Check the TOOKAN_API_KEY secret.");
  return { status, message: str(j?.message, 200), data: j?.data ?? j?.Data, raw: j };
}

type Agent = { fleet_id: string; name: string; team_no: number | null };
async function agents(): Promise<Agent[]> {
  const r = await tk("get_all_fleets", { include_team_id: 1 });
  if (r.status !== 200) throw fail(502, "Tookan agents: " + (r.message || r.status));
  const list: any[] = Array.isArray(r.data) ? r.data : [];
  return list.map((a) => {
    const name = str(a.name || a.username || [a.first_name, a.last_name].filter(Boolean).join(" "), 80);
    const m = name.match(/^handpicked\s*t\s*(\d+)$/i);
    return { fleet_id: str(a.fleet_id, 20), name, team_no: m ? Number(m[1]) : null };
  }).filter((a) => a.fleet_id);
}

type Task = { job_id: string; order_id: string; fleet_id: string; fleet_name: string; status: number; start: string | null; team_id: string };
async function tasks(date: string): Promise<{ list: Task[]; raw: any[] }> {
  const raw: any[] = [];
  for (let page = 1; page <= 20; page++) {
    const r = await tk("get_all_tasks", { job_type: FOS, start_date: date, end_date: date, is_pagination: 1, requested_page: page, custom_fields: 0 });
    if (r.status !== 200) { if (page === 1 && r.status !== 201) throw fail(502, "Tookan tasks: " + (r.message || r.status)); break; }
    const items: any[] = Array.isArray(r.data) ? r.data : Array.isArray(r.data?.data) ? r.data.data : [];
    raw.push(...items);
    const pages = Number(r.raw?.total_page_count ?? r.data?.total_page_count ?? 0);
    if (!items.length || !(pages > page)) break;
  }
  const list = raw.map((t) => ({
    job_id: str(t.job_id, 20), order_id: str(t.order_id ?? t.partner_order_id, 30), fleet_id: str(t.fleet_id, 20),
    fleet_name: str(t.fleet_name, 80), status: Number(t.job_status), start: hm(t.job_pickup_datetime ?? t.job_time ?? t.started_datetime),
    team_id: str(t.team_id, 20),
  })).filter((t) => t.job_id && t.status !== 9 && t.status !== 10);   // 9 cancelled, 10 deleted
  return { list, raw };
}

type PlanOrder = { order_id: string; time?: string; est_min?: number; customer?: string; phone?: string; address?: string; lat?: number; lng?: number; note?: string };
type PlanTeam = { name: string; orders: PlanOrder[] };
const LOCKED = new Set([1, 2, 3, 4]);   // started, successful, failed, in progress: never moved

async function buildRows(date: string, teams: PlanTeam[]) {
  const [ag, tk_] = await Promise.all([agents(), tasks(date)]);
  const byNo = new Map(ag.filter((a) => a.team_no !== null).map((a) => [a.team_no!, a]));
  const byOrder = new Map<string, Task[]>();
  for (const t of tk_.list) if (t.order_id) byOrder.set(t.order_id, [...(byOrder.get(t.order_id) ?? []), t]);
  const inPlan = new Set<string>();
  const rows = [];
  for (const team of teams) {
    const m = str(team.name, 120).match(/team\s*(\d+)/i);
    const agent = m ? byNo.get(Number(m[1])) : undefined;
    for (const o of team.orders ?? []) {
      const id = str(o.order_id, 30); if (!id) continue;
      inPlan.add(id);
      const found = byOrder.get(id) ?? [];
      const t = found[0];
      const time = str(o.time, 5);
      let action: string, why = "";
      if (!agent) { action = "no_agent"; why = m ? `no agent "Handpicked T${m[1]}" on Tookan` : "the team's name has no number"; }
      else if (found.length > 1) { action = "duplicate"; why = `${found.length} tasks for this order: tidy them on Tookan`; }
      else if (!t) action = HHMM.test(time) ? "create" : "no_time";
      else if (LOCKED.has(t.status)) { action = t.fleet_id === agent.fleet_id ? "ok" : "locked"; why = t.fleet_id === agent.fleet_id ? "" : "already started or finished on another agent"; }
      else action = t.fleet_id === agent.fleet_id ? "ok" : "assign";
      rows.push({
        order_id: id, team: str(team.name, 80), agent: agent?.name ?? null, fleet_id: agent?.fleet_id ?? null,
        job_id: t?.job_id ?? null, now_agent: t ? (t.fleet_name || (t.fleet_id ? "agent " + t.fleet_id : "unassigned")) : null,
        tookan_time: t?.start ?? null, plan_time: HHMM.test(time) ? time : null,
        time_differs: !!(t?.start && HHMM.test(time) && t.start !== time), action, why,
        _task: t ?? null, _order: o,
      });
    }
  }
  const others = tk_.list.filter((t) => !inPlan.has(t.order_id)).length;
  return { rows, others, agents: ag.length, tasks: tk_.list.length };
}
const pub = (rows: any[]) => rows.map(({ _task, _order, ...r }) => r);

async function log(rows: Record<string, unknown>[]) {
  if (rows.length) await sb("tookan_dispatch_log", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify(rows) }).catch(() => {});
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin");
  const headers = { ...cors(origin), "Content-Type": "application/json" };
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers });
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(origin) });
  if (req.method !== "POST") return reply(405, { error: "POST only" });

  const authz = req.headers.get("Authorization") ?? "";
  if (!/^bearer\s+\S+/i.test(authz)) return reply(401, { error: "Not signed in" });
  const who = await fetch(SUPABASE_URL + "/auth/v1/user", { headers: { apikey: ANON_KEY || SERVICE_KEY, Authorization: authz } });
  const user = who.ok ? await who.json().catch(() => null) : null;
  if (!user || !user.id) return reply(401, { error: "Not signed in" });
  const role = await sb(`app_roles?user_id=eq.${user.id}&select=role`).catch(() => []);
  if (!(Array.isArray(role) && role[0]?.role === "ops")) return reply(403, { error: "Only the ops team can put a plan on Tookan." });
  const actor = str(user.email, 120) || user.id;

  let body: any = {};
  try { body = await req.json(); } catch { /* empty */ }
  const action = str(body.action, 20) || "preview";
  const date = isoDay(body.date);
  if (!date) return reply(400, { error: "date (YYYY-MM-DD) is required" });
  const city = str(body.city, 40);
  const teams: PlanTeam[] = Array.isArray(body.teams) ? body.teams.slice(0, 30) : [];

  try {
    if (action === "check") {
      const [ag, t] = await Promise.all([agents(), tasks(date)]);
      return reply(200, { ok: true, date, agents: ag.length, handpicked_agents: ag.filter((a) => a.team_no !== null).map((a) => a.name),
        tasks: t.list.length, with_order_id: t.list.filter((x) => x.order_id).length,
        task_fields: t.raw[0] ? Object.keys(t.raw[0]).sort() : [] });
    }
    if (!teams.length) return reply(400, { error: "the plan has no teams" });
    const plan = await buildRows(date, teams);
    if (action === "preview") return reply(200, { ok: true, date, city, ...plan, rows: pub(plan.rows) });
    if (action !== "apply") return reply(400, { error: "action must be check, preview or apply" });

    const wantAssign = new Set((Array.isArray(body.assign) ? body.assign : []).map((x: unknown) => str(x, 30)));
    const wantCreate = new Set((Array.isArray(body.create) ? body.create : []).map((x: unknown) => str(x, 30)));
    const stamp = new Date().toISOString();
    const L: Record<string, unknown>[] = [];
    const base = { at: stamp, actor, plan_date: date, city };

    // reassign, one agent at a time (same as Bulk Assign on the Tookan screen)
    const toAssign = plan.rows.filter((r) => r.action === "assign" && wantAssign.has(r.order_id));
    const byFleet = new Map<string, any[]>();
    for (const r of toAssign) byFleet.set(r.fleet_id!, [...(byFleet.get(r.fleet_id!) ?? []), r]);
    for (const [fleet, rs] of byFleet) {
      const ids = rs.map((r) => Number(r.job_id));
      let res = await tk("reassign_open_tasks", { fleet_id: Number(fleet), job_ids: ids });
      if (res.status === 200) { for (const r of rs) L.push({ ...base, kind: "assign", order_id: r.order_id, job_id: r.job_id, agent: r.agent, ok: true, message: res.message }); continue; }
      // fall back to one call per task
      for (const r of rs) {
        res = await tk("assign_task", { job_id: Number(r.job_id), fleet_id: Number(fleet), team_id: r._task?.team_id ? Number(r._task.team_id) : undefined, job_status: 0 });
        L.push({ ...base, kind: "assign", order_id: r.order_id, job_id: r.job_id, agent: r.agent, ok: res.status === 200, message: res.message || String(res.status) });
      }
    }

    // create missing tasks, assigned to the team's agent at the booked time
    const teamIds = [...new Set(plan.rows.map((r) => r._task?.team_id).filter(Boolean))];
    for (const r of plan.rows.filter((r) => r.action === "create" && wantCreate.has(r.order_id))) {
      const o: PlanOrder = r._order;
      const win = Math.max(MIN_WINDOW_MIN, Number(o.est_min) || 0);
      const res = await tk("create_task", {
        order_id: r.order_id, has_pickup: "0", has_delivery: "0", layout_type: "2", timezone: DUBAI_TZ, auto_assignment: "0",
        fleet_id: r.fleet_id, team_id: teamIds.length === 1 ? teamIds[0] : "",
        job_pickup_datetime: `${date} ${r.plan_time}:00`, job_delivery_datetime: addMin(date, r.plan_time, win),
        customer_username: str(o.customer, 120), customer_phone: str(o.phone, 40), customer_address: str(o.address, 400) || city,
        latitude: o.lat ? String(o.lat) : undefined, longitude: o.lng ? String(o.lng) : undefined,
        job_description: [str(o.address, 400), str(o.note, 300)].filter(Boolean).join(" | "),
      });
      L.push({ ...base, kind: "create", order_id: r.order_id, job_id: str(res.data?.job_id, 20) || null, agent: r.agent, ok: res.status === 200, message: res.message || String(res.status) });
    }
    await log(L);

    // read Tookan again: what is still not right
    const after = await buildRows(date, teams);
    return reply(200, { ok: true, date, city, done: L.map(({ at, actor, ...x }) => x), rows: pub(after.rows), others: after.others });
  } catch (e) {
    const status = (e as any)?.status ?? 500;
    return reply(status, { error: String((e as Error)?.message ?? e) });
  }
});
