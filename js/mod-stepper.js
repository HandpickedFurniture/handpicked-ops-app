/* Step-by-step Scheduler (#/stepper), 24 Oct 2026.
 *
 * Plan ONE city's installation day by hand, order by order, with the map showing only each team's
 * latest job and a ranked suggestion (or Play, which places every order and says why out loud).
 * Stage 2 is the whole plan on the map with drag-and-drop between teams and crew names; Stage 3 is
 * the dispatch checklist with the WhatsApp text (appointment times from the 3D sheet, the user's
 * notes, and each order's installation alert from order_install_alerts).
 *
 * Built from the user-approved prototype (schedules/Step_Scheduler.html). It is deliberately NOT the
 * fn_sched_* engine behind #/schedule: this timing model is the Schedule skill's (rules.json ->
 * sched_settings 'stepper_rules', counting in stepper-facts.js), which is what the user plans with.
 * The plan is SHARED since 10 Nov 2026 (stepper_plan, one row per date + city, see stepper-sync.js):
 * everybody who opens a day sees and edits the same plan, every change is logged against the person,
 * and versions can be saved and restored. localStorage keeps a copy so the screen opens at once and
 * works offline. Stage 3 only previews - window.STEPPER_HOOKS is where real senders plug in.
 */
import { rpc, api, isSignedIn, currentActor, authedFetch } from "./api.js";
import { STORAGE_PREFIX, SB_URL } from "./config.js";
import { el, loading, toast, downloadXlsx } from "./ui.js";
import { buildDay, CITY_CENTRE, STAIRS, LADDER } from "./stepper-facts.js";
import { chooseLocation, locKey } from "./stepper-locate.js";   // address vs GPS pin (17 Dec 2026)
import { planDay, movesFor, canMove, retime } from "./stepper-resched.js";   // rescheduling allowance (17 Dec 2026)
import * as hist from "./stepper-history.js";                    // past visits, schedules, Slack (17 Dec 2026)
import * as live from "./mod-stepper-live.js";   // Stage 4: the live day
import * as sync from "./stepper-sync.js";       // the plan is shared between people (10 Nov 2026)
import { isrBoard, fabricState } from "./mod-isr.js";   // ISR list in Stage 4, Production's answer on Stage 2 cards (13 Nov 2026)
import * as tookan from "./stepper-tookan.js";          // Stage 3 Tookan runs in the cloud (7 Dec 2026)

let R = null, BASE = null, ROSTER = null;                    // sched_settings stepper_rules / stepper_roster
const DAYS = {};                                              // date -> {facts, held, inst, date_label, synced_at}
let ROOT = null;                                              // this screen's element; every listener hangs off it
const HANDLERS = [];
const on = (type, fn) => HANDLERS.push([type, fn]);
let F = {}, T = {}, KM = {}, DAY = null, IDS = [];
const UIKEY = STORAGE_PREFIX + "stepper-ui";
let UI = {date: null, city: "Dubai", split: 42, sort: "time", voice: true, rate: 1, source: "korners_teams"};
try { Object.assign(UI, JSON.parse(localStorage.getItem(UIKEY) || "{}")); } catch(e){}
// 22 Dec 2026 (user): a new plan starts from the OMS everywhere. A "3D sheet" choice remembered from before is
// dropped once; picking 3D sheet again afterwards is kept. Saved plans keep the source they were made from.
if (!UI.omsDefault){ UI.source = "korners_teams"; UI.omsDefault = true; }
const saveUI = () => { try{ localStorage.setItem(UIKEY, JSON.stringify(UI)); }catch(e){} };
const scopeKey = () => UI.date + "|" + UI.city;
const KEY = () => STORAGE_PREFIX + "stepper-" + UI.date + "-" + UI.city;
const idOf = (x) => (x && x.id || "").replace(/^stp-/, "");
const PALETTE = ["#1f6fb4","#d6392b","#2e9447","#8a4fc7","#e08a12","#138e9c","#9b5a34","#d64d9f","#5b6c7d","#8f9a1c","#3a4ec2","#c23a6a"];
let FREE_LATE = 60, FREE_EARLY = 120;                      // set from the rules once they have loaded
const $ = id => ROOT ? ROOT.querySelector("#stp-" + id) : null;
const mins = s => { const [h, m] = String(s).slice(0, 5).split(":").map(Number); return h * 60 + m; };
const hm = m => { m = Math.round(m); return String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0"); };
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const clone = o => JSON.parse(JSON.stringify(o));
const teamColor = n => PALETTE[(Number(n) - 1 + PALETTE.length * 10) % PALETTE.length];
const slotsNow = () => [...new Set(IDS.map(i => F[i].sheet_slot))].sort();
// F[i].sheet_slot is the 3D sheet's time; F[i].slot is the (editable) working time
/* ---------------- schedule source (user, 7 Dec 2026) ----------------
 * Where the day's orders, times and (optionally) teams come from. The PLAN owns its source (state.source,
 * shared with everybody on that day + city); UI.source is only what a NEW plan starts with. A plan saved
 * before this existed has no source and is a 3D-sheet plan. In every mode the plan stays fully editable.
 *   korners_teams  Korners OMS: orders, times AND its team assignments (the plan starts pre-filled)
 *   korners        Korners OMS: orders and times; the stepper assigns teams as it always has
 *   3d             the 3D sheet, exactly as before */
const SOURCES = [
  {id: "korners_teams", label: "Korners: teams + times", tip: "Orders, times and team assignments as Korners has them. You can still change everything."},
  {id: "korners", label: "Korners: orders + times", tip: "Orders and times from Korners; you assign the teams step by step, as before."},
  {id: "3d", label: "3D sheet", tip: "Orders and times from the 3D sheet, as before."},
];
const isK = src => src === "korners" || src === "korners_teams";
const srcOf = () => (state && state.source) || "3d";
const SRCN = (src) => isK(src || srcOf()) ? "Korners OMS" : "3D sheet";
const SRCS = (src) => isK(src || srcOf()) ? "K" : "3D";
const dk = (date, src) => date + "|" + (isK(src) ? "k" : "3d");     // both Korners modes read the same day
// the source a day + city will open with: its saved plan's, else this person's choice for new plans
function planSrc(){ const s = load(); return s ? (s.source || "3d") : (UI.source || "3d"); }
// Korners' own team name for team number n in this city ('Dubai - Team 1'), else 'Team n'
function kName(n){ const t = ((DAY && DAY.kteams) || []).find(x => x.city === UI.city && x.team_no === Number(n)); return t ? t.label : "Team " + n; }
function kSupplier(n){ const t = ((DAY && DAY.kteams) || []).find(x => x.city === UI.city && x.team_no === Number(n)); return t ? (t.supplier || "") : ""; }
// the Korners team an order is on, as a chip (Korners modes only)
function kchip(id){ const k = F[id] && F[id].korners; if (!k || !isK(srcOf())) return "";
  return k.team ? ` <span class="chip" title="Korners ${esc(k.task)} · ${esc(k.ref)} · ${esc(k.status)}">K: ${esc(k.team)}</span>` : ` <span class="chip warn" title="Korners ${esc(k.task)} · ${esc(k.status)}">K: no team</span>`; }
/* ---------------- ISR: where it was called from, and who went to the site before (user, 9 Dec 2026) ----------------
 * Korners does not show that a visit is an issue resolution (only some REVISIT tasks are), so on a Korners day
 * fn_sched_day_raw_korners also reads the 3D sheet the old way: a visit the sheet calls ISR that day becomes an
 * ISR here too (isr_src), and a sheet ISR Korners lacks comes in as a held row. The "ISR technicians" button asks
 * fn_order_site_visits who visited the site earlier (Tookan arrivals first, then Korners, then the WhatsApp
 * Team-group posts); the crew names come from the WhatsApp group names of that day. */
const TECH = {};   // order id -> [{day, team_no, outcome, first_visit, src, members, technicians, drivers}] (this day + city)
let techBusy = false;
const TKEY = () => STORAGE_PREFIX + "stepper-tech-" + UI.date + "-" + UI.city;
function loadTech(){ Object.keys(TECH).forEach(k => delete TECH[k]);
  try { Object.assign(TECH, JSON.parse(localStorage.getItem(TKEY()) || "{}")); } catch (e) {} }
const ISR_FROM = {korners: ["ISR in Korners", ""], korners_issue: ["ISR: unfinished work (Korners)", "warn"], sheet: ["ISR per 3D sheet", "warn"], both: ["ISR: Korners + 3D sheet", ""], sheet_only: ["ISR per 3D sheet - not in Korners", "warn"]};
function isrInfoF(f){
  if (!f || f.kind !== "ISR") return "";
  const from = f.isr_src && ISR_FROM[f.isr_src];
  const chip = from ? ` <span class="chip ${from[1]}" title="${esc((f.sheet_status ? "3D sheet: " + f.sheet_status + ". " : "") + (f.sheet_issue || ""))}">${esc(from[0])}</span>` : "";
  const v = TECH[f.order_id];
  if (v === undefined) return chip;
  const dd = d => new Date(d + "T00:00:00").toLocaleDateString("en-GB", {day: "2-digit", month: "short"});
  const one = x => {
    const names = (x.technicians || []).length ? x.technicians : (x.members || []);
    const rest = (x.members || []).filter(m => !names.includes(m));
    const who = names.length ? `<b>${esc(names.join(" & "))}</b>${rest.length ? " (+ " + esc(rest.join(", ")) + ")" : ""}` : `<span class="muted">crew not on file</span>`;
    const src = {tookan: "Tookan", korners: "Korners", whatsapp: "WhatsApp only (planned)"}[x.src] || x.src;
    return `<span title="${esc("Team " + x.team_no + " · " + (x.outcome || "no outcome") + " · from " + src + (x.first_visit ? " · first visit" : ""))}">${who} · T${x.team_no} · ${dd(x.day)}${x.outcome === "Failed" ? " ✗" : ""}</span>`;
  };
  return chip + `<div class="isrtech" style="font-size:12px;margin-top:2px">👷 ${v.length ? "Visited before: " + v.slice(0, 2).map(one).join(" · ") : '<span class="muted">no earlier site visit found (Tookan / Korners / WhatsApp)</span>'}</div>`;
}
const isrInfo = id => isrInfoF(F[id]);
const techBtn = `<button class="btn small" data-isrtech="1" title="Find who visited the site before, for every ISR on this day: Tookan, Korners and the WhatsApp Team groups">👷 ISR technicians</button>`;
async function fetchTechs(){
  if (techBusy) return;
  const ids = new Set();
  Object.values(F).forEach(f => { if (f.city === UI.city && f.kind === "ISR") ids.add(f.order_id); });
  Object.values((DAY && DAY.held) || {}).forEach(h => { if (h.city === UI.city) ids.add(h.order_id); });
  if (!ids.size){ toast("No ISR order on " + UI.date + " for " + UI.city); return; }
  techBusy = true; toast("Looking up who visited " + ids.size + " ISR order" + (ids.size > 1 ? "s" : "") + " before…");
  try {
    const r = await rpc("fn_order_site_visits", {p_orders: [...ids], p_before: UI.date}) || {};
    ids.forEach(i => { TECH[i] = r[i] || []; });
    try { localStorage.setItem(TKEY(), JSON.stringify(TECH)); } catch (e) {}
    const found = [...ids].filter(i => TECH[i].length).length;
    toast(`Technicians: ${found} of ${ids.size} ISR order${ids.size > 1 ? "s" : ""} had an earlier site visit on record`);
  } catch (e) { toast((e && e.message) || "Could not look up the technicians", "bad"); }
  finally { techBusy = false; if (ROOT && ROOT.isConnected) paint(); }
}
function buildF(){
  LEG.clear();                                   // locations may have changed (pins, refreshed sheet)
  F = clone(DAY.facts);
  (state.added || []).forEach(i => { if (DAY.held[i]) { F[i] = clone(DAY.held[i]); F[i].hold = true; } });
  Object.entries(state.extra || {}).forEach(([i, f]) => { F[i] = clone(f); F[i].manual = true; });
  // on the plan but no longer on the 3D sheet: kept, flagged, until the user decides (see checkSheet)
  Object.entries(state.sheetGone || {}).forEach(([i, f]) => { if (!F[i]) { F[i] = clone(f); F[i].gone3d = true; } });
  Object.entries(state.isrMap || {}).forEach(([i, n]) => { if (F[i]) F[i].isr_id = n; });
  Object.keys(F).forEach(i => { F[i].sheet_slot = F[i].slot; });
  /* Location (user, 10 Nov 2026: "if you don't have location, say Unknown location and let me pick it on
   * the map"). The resolver falls back to the city centre when it knows nothing (confidence 'none') -
   * that point is NOT a location, so it is never drawn as one. A pin picked by hand wins (state.pins),
   * and is also remembered for the address in geo_place (fn_stepper_set_pin). */
  /* 17 Dec 2026 (user): read the address and locate it, and compare that with the GPS pin (stepper-locate.js).
   * Runs once fn_stepper_locations has answered for the order; a pin typed into a hand-made order stays. */
  Object.values(F).forEach(f => { const sig = LOC[locKey(f)];
    if (sig && !(f.manual && f.loc_confidence !== "none")) Object.assign(f, chooseLocation(f, sig, R.travel)); });
  Object.entries(state.pins || {}).forEach(([i, p]) => { if (F[i]) { F[i].lat = p.lat; F[i].lng = p.lng; F[i].loc_confidence = "manual";
    F[i].loc_note = "Pin set by hand on the map" + (p.by ? " by " + p.by : ""); F[i].loc_mismatch = null; } });
  Object.keys(F).forEach(i => { const f = F[i];
    f.loc_unknown = f.lat == null || f.loc_confidence === "none";
    f.loc_doubt = !f.loc_unknown && (f.loc_confidence === "low" || /CHECK|km from/.test(f.loc_note || "")); });
  IDS = Object.keys(F).filter(i => F[i].city === UI.city && !(state.removed || []).includes(i));
  // a saved plan can name an order the refreshed 3D sheet no longer has; drop it instead of crashing on F[id]
  if (state.assign){
    for (const t in state.assign) state.assign[t] = state.assign[t].filter(i => F[i]);
    state.waveIds = (state.waveIds || []).filter(i => F[i]); state.history = (state.history || []).filter(h => h.bulk || F[h.id]);
  }
}
let hadLocal = false;
function enterScope(){
  const saved = load(); hadLocal = !!saved;
  const src = saved ? (saved.source || "3d") : (UI.source || "3d");
  DAY = DAYS[dk(UI.date, src)] || DAYS[dk(UI.date, "3d")]; T = {}; KM = {};
  state = saved || {added: [], extra: {}, removed: [], source: src};
  state.added = state.added || []; state.extra = state.extra || {}; state.removed = state.removed || [];
  loadTech();
  buildF();
  if (!saved) { state = fresh(undefined, src); buildF(); }
  else if (!(state.teams || []).length){ state.teams = [{team: 1, name: "Team 1", members: []}]; state.assign[1] = state.assign[1] || []; }   // plan saved by the crashing build
  applyTimes(); fitKey = ""; hiddenTeams.clear(); timeSel.clear(); hot = null; DIFF = null; picking = null;
  sync.open();
}
/* the shared plan came in (on opening, from somebody else's save, a merge, or a restored version):
 * take it, keeping what is this person's own view (stage, order in hand, map options, Undo) */
function normalise(){
  state.added = state.added || []; state.extra = state.extra || {}; state.removed = state.removed || [];
  state.times = state.times || {}; state.assign = state.assign || {}; state.history = state.history || [];
  if (!(state.teams || []).length){ state.teams = [{team: 1, name: "Team 1", members: []}]; }
  state.teams.forEach(t => { state.assign[t.team] = state.assign[t.team] || []; });
}
function adopt(remote, by){
  const rsrc = (remote && remote.source) || "3d", scope = scopeKey();
  if (!DAYS[dk(UI.date, rsrc)]){
    loadDay(UI.date, rsrc).then(() => { if (scope === scopeKey()) adopt(remote, by); })
      .catch(e => toast(((e && e.message) || "Could not load the day") + " (" + SRCN(rsrc) + ")", "bad"));
    return;
  }
  DAY = DAYS[dk(UI.date, rsrc)];
  const keep = {};
  sync.LOCAL_KEYS.forEach(k => { if (state && k in state) keep[k] = state[k]; });
  state = Object.assign({stage: 1, history: []}, clone(remote), keep);
  normalise(); buildF(); applyTimes(); saveLocal();
  if (ROOT && ROOT.isConnected) paint();
  if (by) toast(`Plan updated by ${String(by).split("@")[0]}`);
}
sync.init({
  scope: () => scopeKey(), day: () => UI.date, city: () => UI.city, stage: () => state && state.stage,
  state: () => state, adopt, hasLocal: () => hadLocal, root: () => ROOT,
  status: (html) => { const x = $("sync"); if (x) x.innerHTML = html; },
});
function restart(wave, keepOrders){
  haltPlay();
  const src = srcOf();
  const keep = keepOrders ? {added: state.added, extra: state.extra, removed: state.removed, source: src} : {added: [], extra: {}, removed: [], source: src};
  if (state && state.buffer != null) keep.buffer = state.buffer;
  state = keep; buildF();                        // the order list first, so the first wave is taken from it
  const nw = fresh(wave, src);
  if (keepOrders) nw.added = [...new Set([...(keep.added || []), ...(nw.added || [])])];
  if (keep.buffer != null) nw.buffer = keep.buffer;
  state = Object.assign(nw, keepOrders ? {extra: keep.extra, removed: keep.removed} : {}); buildF(); applyTimes();
  hiddenTeams.clear(); timeSel.clear(); hot = null; caption = ""; fitKey = ""; resetArmed = false; save("Started the plan again (cleared every assignment)"); paint();
}
// a two-press confirm on the button itself: the browser's confirm() box is blocked silently in some
// embedded views, which made the button look dead
let resetArmed = false, resetTimer = null;
// Is the ISR box ticked when nobody has touched it? A saved review decides; else the source's own ISR, or
// an installation Korners flags as an issue visit (unfinished work).
const isrByDefault = f => { const said = hist.reviewedVerdict(f.order_id); return said ? said === "isr" : f.kind_base === "ISR" || !!f.oms_issue; };
function applyTimes(){
  IDS.forEach(i => F[i].slot = (state.times && state.times[i]) || F[i].sheet_slot);
  /* ISR tick box (28 Oct 2026): the user can tag any order ISR, or untag one. A tagged installation takes
   * the flat ISR time; untagging puts back what the order had. An order the sheet already calls ISR keeps
   * its (flat) minutes when untagged - the real install time is not known for it. */
  IDS.forEach(i => { const f = F[i];
    if (f.kind_base === undefined){ f.kind_base = f.kind || ""; f.minutes_base = f.minutes; }
    // a decision saved from the history panel (or by the daily Slack check) counts when nobody ticked the box here
    const want = state.isr && i in state.isr ? state.isr[i] : isrByDefault(f);
    if (want){ f.kind = "ISR"; f.minutes = f.kind_base === "ISR" ? f.minutes_base : R.isr_flat_min; }
    else { f.kind = f.kind_base === "ISR" ? "" : f.kind_base; f.minutes = f.minutes_base; }
  });
  // Emaar: what the address says (emaar_auto), unless the user switched it for this order
  IDS.forEach(i => { if (F[i].emaar_auto === undefined) F[i].emaar_auto = !!F[i].emaar || !!F[i].emaar_maybe;
    F[i].emaar = state.emaarSet && i in state.emaarSet ? state.emaarSet[i] : F[i].emaar_auto;
    F[i].maybe = !!F[i].emaar_maybe && !(state.emaarSet && i in state.emaarSet); });
}

/* ---------------- state ---------------- */
// assign: team number -> order ids in visit order. history: [{id, team}] so Undo works one step at a time.
function fresh(wave, src){
  src = src || srcOf();
  if (src === "korners_teams") return freshKorners(wave);
  const slots = slotsNow(); wave = wave || (slots.includes("10:00") ? "10:00" : slots[0]);
  const first = IDS.filter(i => F[i].sheet_slot === wave)
    .sort((a, b) => (F[a].city === "Dubai" ? 0 : 1) - (F[b].city === "Dubai" ? 0 : 1) || a.localeCompare(b));
  const s = {stage: 1, source: src, wave, waveIds: first, times: {}, added: [], extra: {}, removed: [], teams: [], assign: {}, history: [], cur: null, allowEarly: false, autoZoom: true, showAll: false, showRest: false};
  // Korners modes name the teams as Korners does ('Dubai - Team 1'); the 3D sheet keeps 'Team N'
  first.forEach((id, i) => { s.teams.push({team: i + 1, name: isK(src) ? kName(i + 1) : "Team " + (i + 1), supplier: isK(src) ? kSupplier(i + 1) : undefined, members: []}); s.assign[i + 1] = [id]; });
  // no order in the first wave (e.g. a day whose orders all start later): still open with one empty team,
  // otherwise candidates() is empty and the page crashes on best.team
  if (!s.teams.length){ s.teams.push({team: 1, name: "Team 1", members: []}); s.assign[1] = []; }
  return s;
}
/* Korners: teams + times. Every active Korners curtain team of this city, numbered and named as Korners has
 * them, each with the visits Korners gave it in time order. A held ISR / revisit row that Korners put on a
 * team with a time joins the plan too. Visits with no team or no time wait under Not on a team / held. */
function freshKorners(wave){
  const slots = slotsNow(); wave = wave || (slots.includes("10:00") ? "10:00" : slots[0] || "10:00");
  const s = {stage: 1, source: "korners_teams", wave, waveIds: IDS.filter(i => F[i].sheet_slot === wave), times: {}, added: [], extra: {}, removed: [], teams: [], assign: {}, history: [], cur: null, allowEarly: false, autoZoom: true, showAll: false, showRest: false};
  ((DAY && DAY.kteams) || []).filter(t => t.city === UI.city && t.team_no).sort((a, b) => a.team_no - b.team_no)
    .forEach(t => { s.teams.push({team: t.team_no, name: t.label, supplier: t.supplier || "", members: []}); s.assign[t.team_no] = []; });
  const put = (id, f) => { const n = f && f.korners && f.korners.team_no; if (!n || !f.slot) return false;
    if (!s.assign[n]){ s.teams.push({team: n, name: f.korners.team || ("Team " + n), supplier: "", members: []}); s.assign[n] = []; }
    s.assign[n].push(id); return true; };
  IDS.forEach(i => put(i, F[i]));
  Object.values(DAY.held).filter(h => h.city === UI.city && !IDS.includes(h.key)).forEach(h => { if (put(h.key, h)) s.added.push(h.key); });
  const slotOf = id => (F[id] || DAY.held[id] || {}).slot || "99:99";
  Object.keys(s.assign).forEach(n => s.assign[n].sort((a, b) => slotOf(a).localeCompare(slotOf(b))));
  s.teams.sort((a, b) => a.team - b.team);
  if (!s.teams.length){ s.teams.push({team: 1, name: "Team 1", members: []}); s.assign[1] = []; }
  return s;
}
function load(){ try{ const s = JSON.parse(localStorage.getItem(KEY()) || "null"); return s && s.assign ? s : null; }catch(e){ return null; } }
function saveLocal(){ try{ localStorage.setItem(KEY(), JSON.stringify(state)); }catch(e){} }
// every change to the plan: kept on this device and pushed to the shared plan; `summary` is the line the
// change log shows against the person's name ("" for a change that needs no line)
function save(summary, kind){ follow(); saveLocal(); if (state) sync.changed(summary || "", kind); }
let state = null;

const assignedIds = () => new Set(Object.values(state.assign).flat());
function queue(){
  const done = assignedIds();
  return IDS.filter(i => !done.has(i)).sort((a, b) => F[a].slot.localeCompare(F[b].slot) || (F[a].city === "Dubai" ? 0 : 1) - (F[b].city === "Dubai" ? 0 : 1) || a.localeCompare(b));
}
function curId(){ return IDS.includes(state.cur) ? state.cur : (queue()[0] || null); }
const teamOf = n => state.teams.find(t => t.team === Number(n));
const tname = n => (teamOf(n) || {}).name || ("Team " + n);

/* ---------------- travel: the day's matrix where it exists, else straight-line + the same speed bands ----------------
 * 13 Nov 2026 (user: "many times the distance between two locations is assumed to be just 5 minutes").
 * The 5 minutes was the same-place rule firing for points that are NOT one place:
 *   - every address the resolver could not place sits on the city centre, so two of them were 0 km apart.
 *     Now a leg to or from an UNKNOWN location is a typical city leg (travel.unknown_min, 35), flagged;
 *   - two different addresses resolved to the same community centre were also 0 km apart. Now that is a
 *     short drive inside the community (travel.same_community_min, 12); only the same address, or two exact
 *     pins under 300 m apart, is the same place (5);
 *   - rush hour (travel.peak, 07:00-09:30 and 16:30-19:30) makes the drive slower (travel.peak_factor 1.3).
 * drive() returns [minutes, km, note]; note says which assumption made the number. */
const tkOf = x => x === "BASE" ? "BASE" : (F[x].manual ? null : (F[x].hold ? "H" + x : x));
const ptOf = x => x === "BASE" ? [BASE.lat, BASE.lng] : (F[x].lat != null ? [F[x].lat, F[x].lng] : (CITY_CENTRE[F[x].city] || [BASE.lat, BASE.lng]));
const normAddr = s => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const EXACT = new Set(["manual", "link", "plus code", "low", "gps", "address"]);   // a real point, not a community centre
const LEG = new Map();                                                 // a -> b without rush hour; cleared by buildF
function baseLeg(a, b){
  const k = a + ">" + b; if (LEG.has(k)) return LEG.get(k);
  const tr = R.travel; let out;
  if (a === b) out = [0, 0, ""];
  else if ((a !== "BASE" && F[a].loc_unknown) || (b !== "BASE" && F[b].loc_unknown))
    out = [tr.unknown_min ?? 35, tr.unknown_km ?? 18, "location unknown"];
  else {
    const A = ptOf(a), B = ptOf(b), rad = Math.PI / 180, dl = (B[0] - A[0]) * rad, dg = (B[1] - A[1]) * rad;
    const h = Math.sin(dl / 2) ** 2 + Math.cos(A[0] * rad) * Math.cos(B[0] * rad) * Math.sin(dg / 2) ** 2;
    const d = 2 * 6371 * Math.asin(Math.sqrt(h));
    if (d < tr.same_place_km){
      const same = a !== "BASE" && b !== "BASE" && normAddr(F[a].address) && normAddr(F[a].address) === normAddr(F[b].address);
      const exact = (a === "BASE" || EXACT.has(F[a].loc_confidence)) && (b === "BASE" || EXACT.has(F[b].loc_confidence));
      out = same || exact ? [tr.same_place_min, 0, "same place"] : [tr.same_community_min ?? 12, 1, "same community"];
    } else {
      const band = tr.bands.find(x => x.max_km == null || d <= x.max_km), road = d * band.road_factor;
      out = [road / band.kmh * 60, Math.round(road * 10) / 10, ""];      // driving only; the buffer is added in drive()
    }
  }
  LEG.set(k, out); return out;
}
function inPeak(clock){
  return clock != null && (R.travel.peak || []).some(([s, e]) => clock >= mins(s) && clock < mins(e));
}
function drive(a, b, clock){
  const ka = tkOf(a), kb = tkOf(b);
  if (ka && kb && T[ka] && T[ka][kb] != null) return [T[ka][kb], (KM[ka] || {})[kb] || 0, ""];
  const [m, km, note] = baseLeg(a, b);
  if (note) return [m, km, note];                                      // flat assumptions: no buffer, no rush hour
  const pk = inPeak(clock) ? (R.travel.peak_factor || 1) : 1;
  return [Math.round(m * pk + R.travel.buffer_min), km, pk > 1 ? "rush hour" : ""];
}
/* 30 minutes spare between one order and the next, on top of the drive (user, 17 Dec 2026). Not before the
 * first job or on the way back. Kept out of drive() so it never counts as driving when plans are compared.
 * The Stage 1 slider sets it for the day (state.buffer, shared with the plan); without that,
 * sched_settings stepper_rules.between_orders_min, else 30. */
const bufferMin = () => (state && state.buffer != null ? state.buffer : R.between_orders_min ?? 30);
const spare = prev => prev === "BASE" ? 0 : bufferMin();
const legNote = s => s.tnote ? ` · ${s.tnote === "location unknown" ? "location unknown, assumed" : s.tnote}` : "";

/* ---------------- timing (same model as the Team Board / sched_eval.py) ---------------- */
// Nothing is ever moved EARLIER than its appointment unless "allow earlier" is on, and the first-wave
// orders are never advanced at all (user rule, 24 Oct 2026).
function earliest(id){
  const f = F[id];
  if (f.flex || !f.slot) return mins(R.work_start);
  const early = state.allowEarly && !(state.waveIds || []).includes(id) ? FREE_EARLY : 0;
  return Math.max(mins(f.slot) - early, mins(R.work_start));
}
function simulate(seq){
  const stops = []; let prev = "BASE", clock = null, travel = 0, km = 0;
  if (seq.length){     // leave early enough for the first job, rush hour included (17 Dec 2026)
    const due = earliest(seq[0]), floor = mins(BASE.depart_earliest || "07:00");
    clock = Math.max(floor, due - drive("BASE", seq[0])[0]);
    clock = Math.max(floor, Math.min(clock, due - drive("BASE", seq[0], clock)[0]));
  }
  const depart = clock;
  for (const id of seq){
    const f = F[id], [tr, dkm, tnote] = drive(prev, id, clock); travel += tr; km += dkm;
    /* ETA typed by the user: the team is on site at that time, whatever the drive and appointment say */
    const gap = spare(prev), eo = state.eta && state.eta[id], arrive0 = clock + tr + gap;
    const start = eo ? mins(eo) : Math.max(arrive0, earliest(id)), arrive = eo ? start : arrive0;
    const delay = f.slot && !f.flex ? start - mins(f.slot) : 0;          // + = later than the appointment
    const late = delay > FREE_LATE ? delay : 0, minor = delay > 0 && !late ? delay : 0;
    const end = start + f.minutes, limit = f.villa ? mins(R.villa_work_end) : mins(R.work_end);
    stops.push({id, eta_set: !!eo, from: prev, gap, travel: tr, km: dkm, tnote, arrive, start, end, wait: start - arrive, delay, late, minor, over: Math.max(0, end - limit)});
    clock = end; prev = id;
  }
  const back = seq.length ? drive(prev, "BASE", clock)[0] : 0;
  return {stops, depart, home: seq.length ? clock + back : null, back, travel, km,
    orders: seq.length, windows: seq.reduce((a, i) => a + F[i].windows, 0), work: seq.reduce((a, i) => a + F[i].minutes, 0),
    free: seq.length ? clock : null, cities: [...new Set(seq.map(i => F[i].city))]};
}
const pen = s => s.stops.reduce((a, x) => a + x.late * 20 + x.minor * 2 + x.over * 50, 0);
const driveOut = s => s.stops.reduce((a, x) => a + x.travel, 0);
function insertAt(seq, id){                       // keep a team's day in appointment order
  const sl = F[id].slot; let i = seq.length;
  for (let k = 0; k < seq.length; k++) if (F[seq[k]].slot > sl){ i = k; break; }
  return seq.slice(0, i).concat([id], seq.slice(i));
}
function bestInsert(seq, id){
  if (state.follow) return followInsert(seq, id);
  let best = null, bc = Infinity;
  for (let i = 0; i <= seq.length; i++){
    const c2 = seq.slice(0, i).concat([id], seq.slice(i)), s = simulate(c2), c = pen(s) + driveOut(s);
    if (c < bc){ bc = c; best = c2; }
  }
  return best;
}

/* ---------------- Stage 1: ranking the teams for the order in hand ---------------- */
function candidates(id){
  const f = F[id], out = [];
  const emaarTeams = Object.keys(state.assign).filter(t => state.assign[t].some(i => F[i].emaar));
  const scafTeams = Object.keys(state.assign).filter(t => state.assign[t].some(i => F[i].scaffolding));
  for (const t of state.teams){
    const seq = (state.assign[t.team] || []).filter(i => i !== id), before = simulate(seq);
    const nseq = insertAt(seq, id), after = simulate(nseq), idx = nseq.indexOf(id), st = after.stops[idx];
    const prevId = idx > 0 ? nseq[idx - 1] : null, prevStop = idx > 0 ? after.stops[idx - 1] : null;
    let score = (driveOut(after) - driveOut(before)) + 0.5 * st.wait + (pen(after) - pen(before)) + 3 * seq.length;
    const why = [];
    if (prevId) why.push(`${st.travel} min drive (${st.km} km${st.tnote ? ", " + st.tnote : ""}) + ${st.gap} min spare from ${prevId}, free ${hm(prevStop.end)}`);
    else why.push(`first job of the day, leaves ${hm(after.depart)}`);
    why.push(`arrives ${hm(st.arrive)}`);
    let verdict = "good", vtxt = "on time";
    if (st.late){ verdict = "bad"; vtxt = `TIME CHANGE +${st.late} min`; }
    else if (st.minor){ verdict = "warn"; vtxt = `+${st.minor} min`; }
    else if (st.wait > 15){ vtxt = `waits ${Math.round(st.wait)} min`; if (st.wait > 45) verdict = "warn"; }
    else if (st.delay < 0){ vtxt = `${-st.delay} min early`; }
    if (st.over){ verdict = "bad"; why.push(`ends ${hm(st.end)}, ${Math.round(st.over)} min after the day limit`); }
    // downstream damage when the order is inserted before a later stop
    if (idx < nseq.length - 1){ const worse = after.stops.slice(idx + 1).filter((x, k) => x.late > before.stops[idx + k].late || x.over > before.stops[idx + k].over); if (worse.length){ verdict = "bad"; why.push(`pushes ${worse.length} later job(s) past their time`); } }
    if (f.emaar && emaarTeams.length){ const has = emaarTeams.includes(String(t.team)); score += has ? -20 : 20; why.push(has ? "already on an Emaar job (keeps Emaar on few crews)" : "would add another Emaar crew"); }
    if (f.scaffolding && scafTeams.length){ const has = scafTeams.includes(String(t.team)); score += has ? -10 : 10; why.push(has ? "already has scaffolding today" : "needs scaffolding kit too"); }
    if (seq.length >= 4) why.push(`already ${seq.length} jobs`);
    out.push({team: t.team, seq, after, st, prevId, score, why, verdict, vtxt, bad: verdict === "bad"});
  }
  out.sort((a, b) => (a.bad - b.bad) || (a.score - b.score));
  out.forEach((c, i) => c.rank = i + 1);
  return out;
}

function assignTo(id, team){
  const was = Object.keys(state.assign).find(t => state.assign[t].includes(id));
  for (const t in state.assign) state.assign[t] = state.assign[t].filter(i => i !== id);
  if (team !== "") state.assign[team] = insertAt(state.assign[team] || [], id);
  state.history.push({id, team, was: was ? Number(was) : null}); state.cur = null; hot = null;
  save(team === "" ? `${id} taken off ${was ? tname(was) : "its team"}` : `${id} → ${tname(team)}`); paint();
}
function undo(){
  const h = state.history.pop(); if (!h) return;
  // a whole plan put in by the optimiser comes back out in one step
  if (h.bulk){ state.assign = h.bulk;
    if ("follow" in h) state.follow = h.follow;
    if (h.times){ state.times = h.times; state.planFrom = h.planFrom; applyTimes(); }
    state.teams.forEach(t => { state.assign[t.team] = (state.assign[t.team] || []).filter(i => F[i]); });
    state.cur = null; save("Undo: the optimised plan taken back out"); paint(); return; }
  for (const t in state.assign) state.assign[t] = state.assign[t].filter(i => i !== h.id);
  if (h.was) state.assign[h.was] = insertAt(state.assign[h.was] || [], h.id);
  state.cur = h.id; save(`Undo: ${h.id} back to ${h.was ? tname(h.was) : "no team"}`); paint();
}
function refreshOrders(then, summary){ buildF(); applyTimes(); state.cur = then || null; save(summary); paint(); }
function removeOrder(id){
  for (const t in state.assign) state.assign[t] = state.assign[t].filter(i => i !== id);
  state.history = state.history.filter(h => h.id !== id); delete state.times[id];
  if (state.extra[id]) delete state.extra[id];                       // a hand-made order is deleted outright
  else if (state.added.includes(id)) state.added = state.added.filter(i => i !== id);
  else state.removed.push(id);
  if (state.sheetGone && state.sheetGone[id]) delete state.sheetGone[id];
  const isrId = F[id] && F[id].isr_id;
  if (isrId) rpc("fn_isr_schedule", {p_id: isrId, p_day: null}).catch(() => {});
  refreshOrders(null, `Removed ${id} from the plan`);
}
function restoreOrder(id){ state.removed = state.removed.filter(i => i !== id); refreshOrders(id, `Restored ${id}`); }
function addHeld(id){ if (!state.added.includes(id)) state.added.push(id); refreshOrders(id, `Added ${id} from the held list (ISR / odd time)`); }
function addManual(v){
  const id = String(v.id || "").trim();
  if (!id) return "Give the order a number.";
  if (F[id] || (DAY.held[id] && !state.added.includes(id)) || DAY.facts[id]) return `Order ${id} is already known for this date.`;
  const centre = CITY_CENTRE[UI.city];
  const lat = parseFloat(v.lat), lng = parseFloat(v.lng), hasPin = !isNaN(lat) && !isNaN(lng);
  state.extra[id] = {order_id: id, city: UI.city, slot: v.slot || "10:00", customer: v.customer || "Added order", phone: "", address: v.address || "",
    lat: hasPin ? lat : centre[0], lng: hasPin ? lng : centre[1], loc_note: hasPin ? "Pin typed in by hand" : "Location not set - using the city centre",
    emaar: !!v.emaar, villa: false, entry_type: "manual", status: "Added by hand", minutes: Math.max(5, parseInt(v.minutes, 10) || 60),
    windows: Math.max(0, parseInt(v.windows, 10) || 0), counts: {}, scaffolding: false, motor: false, comments: []};
  if (!hasPin) state.extra[id].loc_confidence = "none";
  refreshOrders(id, `Added order ${id} by hand`); return "";
}
function addTeam(){ const t = pushTeam(); save(`Added ${t.name}`); paint(); }
function pushTeam(){
  const n = Math.max(0, ...state.teams.map(t => t.team)) + 1;
  // named after the first "Team K" no other team is called (crews keep their WhatsApp numbers in the name)
  let k = 1; while (state.teams.some(t => new RegExp("^team\\s*" + k + "(?!\\d)", "i").test(t.name))) k++;
  if (isK(srcOf())){                     // Korners modes: the next Korners team number not in the plan yet
    k = 1; while (state.teams.some(t => t.team === k || t.name === kName(k))) k++;
    const nm = kName(k), nn = state.teams.some(t => t.team === k) ? n : k;
    const made = {team: nn, name: nm, supplier: kSupplier(k), members: []}; state.teams.push(made); state.assign[nn] = []; return made;
  }
  const made = {team: n, name: "Team " + k, members: []}; state.teams.push(made); state.assign[n] = []; return made;
}
// its orders go back to "Not on a team"; the last team cannot go (Stage 1 needs one to suggest)
function deleteTeam(n){
  n = Number(n); if (state.teams.length <= 1) return;
  const gone = tname(n);
  state.teams = state.teams.filter(t => t.team !== n); delete state.assign[n];
  state.history.forEach(h => { if (Number(h.was) === n) h.was = null; });
  if (state.notes){ delete state.notes.team[n]; if (state.notes.scratch) delete state.notes.scratch[n]; }
  hiddenTeams.delete(n); delArmed = null; save(`Deleted ${gone}`); paint();
}
let delArmed = null, delTimer = null;            // same two-press confirm as Start again
let crewOpen = null;                             // the card whose crew-names box was opened with "+ crew"

/* ---------------- location: unknown / to confirm, and the pick-on-the-map button ---------------- */
/* short = a Stage 2 card. It carries no pin symbols (user, 17 Dec 2026), so the 📍≠ icon stands out: the map
 * button shows only when there is something to fix, and the "from address" / "pinned by hand" notes are left out. */
function locHtml(id, short){
  const f = F[id]; if (!f) return "";
  const m = f.loc_mismatch;
  const pick = `<button class="lnk pickpin" data-pickpin="${esc(id)}" draggable="false" title="Click, then click the map where the customer is">${short ? "" : "📍 "}${f.loc_unknown || f.loc_doubt || m ? "pick on map" : "move pin"}</button>`;
  if (m) return `<span class="chip bad locchip" title="${esc(f.loc_note || "")}. The plan is using the address.">⚠ GPS pin is ~${m.min} min (${m.km} km) from the address</span>
    <button class="lnk" data-useloc="addr" data-id="${esc(id)}" draggable="false" title="The address is right: keep it for this address">use address</button>
    <button class="lnk" data-useloc="gps" data-id="${esc(id)}" draggable="false" title="The GPS pin is right: plan with it and keep it for this address">use GPS pin</button>${pick}`;
  const from = !short && (f.loc_confidence === "address" || f.loc_confidence === "area")
    ? `<span class="muted" style="font-size:11px" title="${esc(f.loc_note || "")}">📍 ${f.loc_confidence === "area" ? "area only" : "from address"}</span>` : "";
  if (f.loc_unknown) return `<span class="chip bad locchip" title="${esc(f.loc_note || "")}">Unknown location</span>${pick}`;
  if (f.loc_doubt) return `<span class="chip warn locchip" title="${esc(f.loc_note || "")}">Location to confirm</span>${pick}`;
  if (short) return "";
  return f.loc_confidence === "manual" ? `<span class="muted" style="font-size:11px" title="${esc(f.loc_note)}. This is the LOCATION link the crew gets in the WhatsApp message.">📍 pinned by hand</span>${pick}` : from + pick;
}
let picking = null;
function startPick(id){
  picking = id; state.cur = state.stage === 1 ? id : state.cur;
  if (map){ map.getContainer().classList.add("picking"); if (ll(id)) map.panTo(ll(id), {animate: false}); }
  renderMapBar();
  toast(`Click the map where ${id} ${F[id] ? F[id].customer : ""} is`);
  const mw = $("mapwrap"); if (mw && mw.scrollIntoView) mw.scrollIntoView({block: "nearest"});
}
function endPick(){ picking = null; if (map) map.getContainer().classList.remove("picking"); renderMapBar(); }
async function setPin(id, lat, lng){
  if (!F[id]) { endPick(); return; }
  state.pins = state.pins || {};
  state.pins[id] = {lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6, by: String(currentActor() || "").split("@")[0]};
  T = {}; KM = {};
  endPick(); buildF(); applyTimes(); save(`${id} pin set on the map`); paint();
  const f = F[id];
  if (f.address && !f.manual){
    try { await rpc("fn_stepper_set_pin", {p_address: f.address, p_city: f.city, p_lat: lat, p_lng: lng, p_order: String(id)});
          toast(`Pin saved for ${id} - remembered for this address from now on`); }
    catch (e) { toast((e && e.message) || "The pin is on this plan, but could not be remembered for the address", "bad"); }
  }
}

/* Curtain windows of one layer count by width (user, 22 Dec 2026): "<300: 2 · 300–600: 1 · >600: 1". Empty bands
 * are left out. Screen only - workLine(), which goes into the messages and is read back by the one-pager, is unchanged. */
const WIDTH_BANDS = ["<300", "300–600", ">600"];
const widthBands = a => (a || []).map((n, i) => n ? `${WIDTH_BANDS[i]}: ${n}` : "").filter(Boolean).join(" · ");
const withBands = (label, a) => { const b = widthBands(a); return b ? `${label} <small title="Window widths in cm">(${esc(b)} cm)</small>` : label; };

/* ---------------- render: stage 1 ---------------- */
let hot = null;                                   // team number under the mouse in the suggestion table
function chipsFor(f){
  const c = f.counts || {}, o = [];
  if (f.emaar) o.push(f.maybe ? `<span class="chip emaar maybe" title="The address might be Emaar">EMAAR?</span>` : `<span class="chip emaar">EMAAR</span>`);
  if (f.villa) o.push(`<span class="chip">villa · to ${esc(R.villa_work_end)}</span>`);
  o.push(`<span class="chip">${f.windows} win</span>`);
  if (c.blinds) o.push(`<span class="chip">${c.blinds} blind${c.blinds > 1 ? "s" : ""}</span>`);
  if (c.curt_1l) o.push(`<span class="chip">${withBands(`${c.curt_1l}× 1-layer`, c.width_1l)}</span>`);
  if (c.curt_2l) o.push(`<span class="chip">${withBands(`${c.curt_2l}× 2-layer`, c.width_2l)}</span>`);
  if (c.pelmet) o.push(`<span class="chip hot">${c.pelmet} pelmet</span>`);
  if (c.flex) o.push(`<span class="chip hot">${c.flex} flex track</span>`);
  if (f.scaffolding) o.push(`<span class="chip bad">scaffolding</span>`);
  if (c.h_over_tall) o.push(`<span class="chip ladder" title="${c.h_over_tall} window(s) taller than ${R.tall_flag_cm / 100} m, tallest ${Math.round(c.max_h)} cm">🪜 TALL LADDER ×${c.h_over_tall}</span>`);
  if (f.motor) o.push(`<span class="chip hot">motor ×${c.motor_windows}</span>`);
  if (c.removal) o.push(`<span class="chip hot">${c.removal} removal${c.removal > 1 ? "s" : ""}</span>`);
  if (c.w_over_std) o.push(`<span class="chip hot">W&gt;${R.standard_width_cm} (max ${Math.round(c.max_w)})</span>`);
  return o.join("") + longChips(f);
}
/* longest motorised track and widest blind, bright red, so the long-vehicle orders stand out (user, 18 Dec 2026) */
const cmTxt = v => `${Math.round(v * 10) / 10} cm`;
function longChips(f){
  const c = f.counts || {}, o = [];
  /* only filled when over the limits in stepper-facts.js: blind > 300, 1-way motor track > 300, 2-way > 600 */
  if (c.track_cm) o.push(`<span class="vlong" title="Longest motorised track on this order: ${c.track_two_way ? "2-way, over 600 cm" : "1-way, over 300 cm"}">Track ${c.track_two_way ? "2-way " : ""}${cmTxt(c.track_cm)}</span>`);
  if (c.blind_cm) o.push(`<span class="vlong" title="Widest blind on this order, over 300 cm: ${cmTxt(c.blind_cm)} wide${c.blind_h ? " × " + cmTxt(c.blind_h) + " high" : ""}">Blind ${cmTxt(c.blind_cm)}</span>`);
  return o.join("");
}
const DAY0 = 7 * 60, DAY1 = 20 * 60;
const pct = m => Math.max(0, Math.min(100, (m - DAY0) / (DAY1 - DAY0) * 100));
const seg = (a, b, cls, tip, color) => b > a ? `<i class="seg ${cls}" title="${esc(tip)}" style="left:${pct(a)}%;width:${Math.max(0.8, pct(b) - pct(a))}%;${color ? "background:" + color : ""}"></i>` : "";
// one square per window (blinds hollow, curtains solid), with the count
function winViz(f){
  const n = f.windows || 0, c = f.counts || {};
  if (!n) return `<span class="muted" style="font-size:12px">visit only</span>`;
  const blinds = Math.min(n, c.blinds || 0), glyphs = Math.min(n, 12);
  let g = "";
  for (let k = 0; k < glyphs; k++) g += `<i class="wg ${k < blinds ? "bl" : ""}"></i>`;
  return `<div class="wins"><b class="nwin">${n}</b><span class="wgs">${g}${n > 12 ? "+" : ""}</span></div>
    <div class="muted" style="font-size:11px">${[c.curt_2l ? withBands(c.curt_2l + "×2L", c.width_2l) : "", c.curt_1l ? withBands(c.curt_1l + "×1L", c.width_1l) : "", c.blinds ? c.blinds + " blind" : ""].filter(Boolean).join(" · ")}</div>`;
}
// day bar: grey = drive, hatched = waiting at the door, solid = on site (team colour), black tick = the appointment
function etaViz(oid, st, tn){
  const f = F[oid], a = mins(f.slot);
  let segs, label;
  if (st){
    segs = seg(st.arrive - st.gap - st.travel, st.arrive - st.gap, "drv", `drive ${st.travel} min`) + seg(st.arrive - st.gap, st.arrive, "spare", `${st.gap} min spare`) + seg(st.arrive, st.start, "wait", `waits ${Math.round(st.wait)} min`) +
           seg(st.start, st.end, "work", `on site ${hm(st.start)}–${hm(st.end)}`, teamColor(tn));
    label = `<b>ETA ${hm(st.arrive)}</b> · on site ${hm(st.start)}–${hm(st.end)}`;
  } else {
    segs = seg(a, a + f.minutes, "work ghost", `${f.minutes} min if on time`);
    label = `${f.minutes} min · not on a team`;
  }
  return `<div class="trk">${segs}<i class="appt" title="appointment ${esc(f.slot)}" style="left:${pct(a)}%"></i></div><div class="etalab">${label}</div>`;
}
function renderStage1(){
  const tw0 = $("tw"), keep = tw0 ? tw0.scrollTop : 0;
  const q = queue(), id = curId(), total = IDS.length, done = total - q.length;
  const cands = id ? candidates(id) : [], best = cands[0];
  const teamOfId = {}, stopOf = {};
  state.teams.forEach(t => { const r = simulate(state.assign[t.team] || []); (state.assign[t.team] || []).forEach(i => teamOfId[i] = t.team); r.stops.forEach(x => stopOf[x.id] = x); });
  const rows = sortedIds(teamOfId, stopOf);
  const edited = Object.keys(state.times).filter(i => F[i] && state.times[i] && state.times[i] !== F[i].sheet_slot).length;   // F[i] is gone when the order left the day

  const head = `<div class="panel strip">
    <b>${done} of ${total}</b> assigned
    <span class="progress"><i style="width:${Math.round(done / total * 100)}%"></i></span>
    <button class="btn small" id="stp-b-undo" ${state.history.length ? "" : "disabled"}>↶ Undo</button>
    <button class="btn small" id="stp-b-addteam">+ Team</button>
    <button class="btn small" id="stp-b-addorder">+ Add order</button>
    ${techBtn}
    <button class="btn small ${resetArmed ? "danger" : ""}" id="stp-b-reset" title="Clears every assignment, edited time, added or removed order and note for this date and city">${resetArmed ? "Press again to clear everything" : "Start again"}</button>
    <label class="muted">First wave <select id="stp-wave">${slotsNow().map(x => `<option ${x === state.wave ? "selected" : ""}>${x}</option>`).join("")}</select></label>
    <label class="muted"><input type="checkbox" id="stp-early" ${state.allowEarly ? "checked" : ""}> later orders may start 2 h early</label>
    ${sortSel()}
    ${playCtl()}
    <button class="btn small ${q.length ? "" : "primary"}" data-go="2" style="margin-left:auto">Stage 2 →</button></div>`;

  let focus = "";
  if (id && !best) focus = `<div class="panel focus"><b>No team yet.</b> Press + Team, then place the orders.</div>`;
  else if (id){
    const f = F[id];
    focus = `<div class="panel focus"><div style="display:flex;flex-wrap:wrap;gap:6px 12px;align-items:baseline">
      <span class="muted">${teamOfId[id] ? "Re-checking" : "Placing next"}:</span><b style="font-size:16px">${esc(id)}</b> ${esc(f.customer)}
      <span class="chip">${esc(f.city)}</span><b>${esc(f.slot)}</b><span class="muted">${f.minutes} min</span>${chipsFor(f)}</div>${hist.specialBox(f.order_id)}
      <div style="margin-top:4px">Suggested: <b style="color:var(--good)"><span class="sw" style="background:${teamColor(best.team)}"></span>${esc(tname(best.team))}</b> —
        ${esc(best.why.join("; "))}. <span class="chip ${best.verdict}">${esc(best.vtxt)}</span>
        <button class="btn small primary" data-assign="${best.team}">Assign to ${esc(tname(best.team))}</button></div>
      <div class="alts">Others: ${cands.slice(1, 5).map(c => `<button class="btn small" data-assign="${c.team}" data-hot="${c.team}"><span class="sw" style="background:${teamColor(c.team)}"></span>${esc(tname(c.team))} · ${c.st.travel} min · ${hm(c.st.start)} <span class="chip ${c.verdict}">${esc(c.vtxt)}</span></button>`).join(" ")}</div></div>`;
  } else focus = `<div class="panel focus">${IDS.length ? "<b>Every order is on a team.</b> Continue to Stage 2 to review them on the map." : `<b>No ${esc(UI.city)} orders on this date.</b> Use + Add order, or pick another date.`}</div>`;

  const optsFor = oid => {
    const cs = candidates(oid), by = {}; cs.forEach(c => by[c.team] = c);
    return `<option value="">Assign team…</option>` + state.teams.map(t => { const c = by[t.team];
      const star = c.rank === 1 ? "★ " : "", flag = c.verdict === "bad" ? " ⚠ " + c.vtxt : c.verdict === "warn" ? " (" + c.vtxt + ")" : "";
      return `<option value="${t.team}" ${teamOfId[oid] === t.team ? "selected" : ""}>${star}${esc(t.name)} · ${c.prevId ? c.st.travel + " min from " + c.prevId : "first job"} · starts ${hm(c.st.start)}${flag}</option>`; }).join("");
  };
  const table = `<div id="stp-tw"><table><thead><tr><th>Order</th><th>Customer · address</th><th>Start</th><th>Windows</th><th>ETA · day 07:00–20:00</th><th>Ends</th><th>Team</th></tr></thead><tbody>
    ${rows.map(oid => { const f = F[oid], st = stopOf[oid], tn = teamOfId[oid];
      const endTxt = st ? hm(st.end) : hm(mins(f.slot) + f.minutes);
      const note = st ? (st.late ? `<span class="chip bad">TIME CHANGE +${st.late}</span>` : st.minor ? `<span class="chip warn">starts ${hm(st.start)} (+${st.minor})</span>` : st.wait > 15 ? `<span class="chip">waits ${Math.round(st.wait)} min</span>` : "") + (st.over ? `<span class="chip bad">ends after limit</span>` : "") : "";
      return `<tr class="orow ${hist.isSpecial(f.order_id)} ${f.emaar ? (f.maybe ? "emaar maybe" : "emaar") : ""} ${f.kind === "ISR" ? "isr" : ""} ${oid === id ? "focused" : ""}" data-focus="${oid}" style="${tn ? `border-left:6px solid ${teamColor(tn)}` : "border-left:6px solid transparent"}">
        <td><b>${esc(oid)}</b> ${hist.specialBadge(f.order_id)}<button class="lnk" data-remove="${oid}" title="Remove from this list" aria-label="Remove ${oid}">✕</button>${f.hold ? ' <span class="chip warn">ISR / odd time</span>' : f.manual ? ' <span class="chip">added</span>' : ""}<div class="muted" style="font-size:12px">${esc(f.city)} · <label class="etog ${f.emaar ? "on" : ""}" title="${f.maybe ? "The address MIGHT be Emaar: tick or untick to decide" : f.emaar_auto ? "The address looks like Emaar" : "The address does not look like Emaar"}${state.emaarSet && oid in state.emaarSet ? " - you changed it" : ""}"><input type="checkbox" data-emaar="${oid}" ${f.emaar ? "checked" : ""}>Emaar${state.emaarSet && oid in state.emaarSet ? "*" : ""}</label> · <label class="etog ${f.kind === "ISR" ? "on" : ""}" title="Tag this order as an ISR (issue resolution): flat ${R.isr_flat_min} min, dotted border"><input type="checkbox" data-isr="${oid}" ${f.kind === "ISR" ? "checked" : ""}>ISR</label>${f.scaffolding ? " · scaffolding" : ""}${f.motor ? " · motor" : ""}</div></td>
        <td>${esc(f.customer)}${hist.specialBox(f.order_id)}<div class="muted" style="font-size:12px">${esc(f.address)}</div><div>${locHtml(oid)}${kchip(oid)}${f.gone3d ? ` <span class="chip bad" title="It was on the ${SRCN()} when it was planned">not on the ${SRCN()} now</span>` : ""}${isrInfo(oid)}</div><div>${hist.historyChip(f.order_id, f.kind === "ISR")}${ladderChip(oid)}</div></td>
        <td><input type="time" step="300" value="${esc(f.slot)}" data-time="${oid}" aria-label="Start time of ${oid}">${st ? `<div class="muted" style="font-size:11px;white-space:nowrap">ETA <input type="time" step="300" class="tin" value="${hm(st.arrive)}" data-eta="${oid}" aria-label="ETA of ${oid}" title="Change when the team arrives and starts">${st.eta_set ? ` <button class="lnk" data-etareset="${oid}">reset</button>` : ""}</div>` : ""}${f.slot !== f.sheet_slot ? `<div class="muted" style="font-size:11.5px">sheet ${esc(f.sheet_slot)} <button class="lnk" data-treset="${oid}">reset</button></div>` : ""}</td>
        <td>${winViz(f)}</td>
        <td>${etaViz(oid, st, tn)}</td>
        <td><b>${endTxt}</b>${st ? "" : ' <span class="muted" style="font-size:11.5px">if on time</span>'}<div>${note}</div></td>
        <td><select data-team-for="${oid}" aria-label="Team for ${oid}">${optsFor(oid)}</select></td></tr>`; }).join("")}
    </tbody></table></div>`;
  const gone = state.removed.map(i => DAY.facts[i] || DAY.held[i]).filter(f => f && f.city === UI.city);
  $("s1").innerHTML = head + captionHtml() + bufferBar() + rsBar() + `<div id="stp-rsbox">${rsHtml()}</div><div id="stp-optbox">${optHtml()}</div>` + focus + nextHtml() + `<div class="panel" style="padding:0;margin-top:8px">${table}</div>
    ${gone.length ? `<div class="muted" style="font-size:12px;margin-top:6px">Removed from this list: ${gone.map(f => `<span class="chip">${esc(f.order_id)} ${esc(f.customer)} <button class="lnk" data-restore="${esc(f.order_id)}">restore</button></span>`).join(" ")}</div>` : ""}
    <div class="muted" style="font-size:12px;margin-top:6px">Start times come from the ${SRCN()}${DAY.synced_at ? " (synced " + String(DAY.synced_at).slice(0, 16).replace("T", " ") + " UTC)" : ""}${edited ? `; ${edited} edited here` : ""}. Edit a time and the end time and team options update. The first-wave (${state.wave}) orders are never moved earlier.</div>`;
  const tw = $("tw"); if (tw) tw.scrollTop = keep;
}

/* ---------------- people rules (stage 2, once crews are named) ---------------- */
const people = () => ROSTER.people;
function crewRules(t, seq){
  const mem = (t.members || []).map(n => people().find(p => p.name === n) || {name: n});
  const out = [];
  if (!mem.length){ if (seq.length) out.push(["soft", "Crew not named yet"]); return out; }
  const has = k => seq.some(i => F[i][k]);
  if (has("emaar") && !mem.some(m => m.emaar)) out.push(["bad", "Emaar order, but nobody here is Emaar-cleared"]);
  if (has("motor") && mem.some(m => m.no_motor)) out.push(["bad", `${mem.filter(m => m.no_motor).map(m => m.name).join(" & ")} should not get motor orders`]);
  if (has("scaffolding") && mem.some(m => m.no_scaffolding)) out.push(["bad", `${mem.filter(m => m.no_scaffolding).map(m => m.name).join(" & ")} should not get scaffolding`]);
  return out;
}

/* ---------------- Stage 2 ---------------- */
function crewLabel(c){ return `Team ${c.team} ${c.members.join(" & ")}`; }
function renderStage2(){
  const res = {}; state.teams.forEach(t => res[t.team] = simulate(state.assign[t.team] || []));
  const items = [];
  const q = queue();
  if (q.length) items.push(["bad", `${q.length} order${q.length > 1 ? "s are" : " is"} not on any team yet (see Not on a team).`]);
  for (const t of state.teams){
    for (const s of res[t.team].stops){
      if (s.late) items.push(["bad", `TIME CHANGE: ${s.id} on ${t.name} starts ${hm(s.start)} for a ${F[s.id].slot} appointment (+${s.late} min).`]);
      if (s.over) items.push(["bad", `${s.id} on ${t.name} ends ${hm(s.end)}, ${Math.round(s.over)} min past the limit.`]);
    }
    for (const [lv, tx] of crewRules(t, state.assign[t.team] || [])) if (lv !== "soft") items.push([lv, `${t.name}: ${tx}`]);
  }
  const off = IDS.filter(i => F[i].loc_mismatch);
  if (off.length) items.push(["bad", `📍≠ GPS pin and address disagree: ${off.map(i => `${i} (~${F[i].loc_mismatch.min} min)`).join(", ")}. Check the card and pick the right one.`]);
  const said = i => hist.agentIssue(F[i].order_id, F[i].kind_base === "ISR");
  const visits = IDS.filter(i => said(i));
  if (visits.length) items.push([visits.some(i => said(i).verdict === "isr") ? "bad" : "soft",
    `🔁 ISR / return visit but not tagged: ${visits.map(i => i + (said(i).verdict === "isr" ? "" : " (return visit)")).join(", ")}.`]);
  const check = IDS.filter(i => F[i].kind !== "ISR" && !said(i) && !hist.reviewedVerdict(F[i].order_id) && hist.signs(F[i].order_id));
  if (check.length) items.push(["soft", `Not tagged ISR but seen before: ${check.join(", ")}. Press "check" on the card.`]);
  const unnamed = state.teams.filter(t => (state.assign[t.team] || []).length && !(t.members || []).length).length;
  if (unnamed) items.push(["soft", `${unnamed} team${unnamed > 1 ? "s have" : " has"} no crew named yet. Press "+ crew" on a card to type the names; the Emaar / motor / scaffolding checks run once a crew is named.`]);
  const minor = state.teams.reduce((a, t) => a + res[t.team].stops.filter(s => s.minor).length, 0);
  if (!items.some(i => i[0] === "bad")) items.unshift(["ok", "No rule breaks and no appointment changes."]);
  if (minor) items.push(["soft", `${minor} start${minor > 1 ? "s are" : " is"} up to ${FREE_LATE} min after the appointment (inside the free window).`]);
  $("checks").innerHTML = items.map(([c, x]) => `<li class="${c}">${esc(x)}</li>`).join("");

  const gone2 = state.removed.map(i => DAY.facts[i] || DAY.held[i]).filter(f => f && f.city === UI.city);
  $("tray").classList.toggle("waiting", q.length > 0);
  $("tray").innerHTML = `<div class="trh"><h2>Not on a team${q.length ? ` (${q.length})` : ""}</h2>
      <span class="trb"><button class="btn small" id="stp-b-addteam" title="A new, empty team on the end; drag orders onto it">+ Team</button><button class="btn small" id="stp-b-addorder" title="Add an ISR / odd-time order or a new one; it lands here, then drag it onto a team">+ Add order</button>${techBtn}<button class="btn small" id="stp-b-resx" ${retimed().length ? "" : "disabled"} title="${retimed().length ? "Save and copy the list: order | current time --> new time" : "No order has a new time yet"}">⬇ Rescheduled orders (${retimed().length})</button><label class="followbox" title="Move a job by hand and the new times are worked out again. A time or ETA you type is never changed."><input type="checkbox" id="stp-follow" ${state.follow ? "checked" : ""}> New times follow my changes</label></span></div>
    ${gone2.length ? `<div class="muted" style="font-size:11.5px">Removed: ${gone2.map(f => `<span class="chip">${esc(f.order_id)} ${esc(f.customer)} <button class="lnk" data-restore="${esc(f.order_id)}">restore</button></span>`).join(" ")}</div>` : ""}
    <div class="trr">` + (q.length
    ? `<div class="tray">${q.map(i => `<span class="qcard ${hist.isSpecial(F[i].order_id)} ${F[i].emaar ? (F[i].maybe ? "emaar maybe" : "emaar") : ""} ${F[i].kind === "ISR" ? "isr" : ""}" draggable="true" data-id="${i}" title="Drag onto a team">${flagsOf(i)}${esc(F[i].slot)} · <b>${i}</b> ${hist.specialBadge(F[i].order_id)}${esc(F[i].customer)} <span class="muted">· ${F[i].windows} win</span> ${longChips(F[i])}<label class="etog ${F[i].emaar ? "on" : ""}" draggable="false"><input type="checkbox" data-emaar="${i}" draggable="false" ${F[i].emaar ? "checked" : ""}>E</label>${F[i].loc_unknown ? ` <button class="lnk pickpin" data-pickpin="${esc(i)}" draggable="false" title="Unknown location: pick it on the map">map?</button>` : ""}</span>`).join("")}<span class="muted" style="font-size:11px">drag onto a team</span></div>`
    : `<span class="muted">✓ Every order is on a team.</span>`) +
    `<div class="legend"><span class="kit motor">motor</span><span class="kit pelmet">pelmet box</span><span class="kit bend">bend rail</span><span class="kit scaf">scaffolding (&gt;4 m)</span><span class="kit ladder">tall ladder (&gt;3.5 m)</span><span class="kit isrkey">ISR</span><span class="cfkey"><span class="cflag fvisit">🔁</span> ISR / return visit, not tagged</span><span class="cfkey"><span class="vlong">Track 416 cm</span> / <span class="vlong">Blind 320 cm</span> long item: needs a long vehicle</span><span class="cfkey"><span class="vbadge">V2</span><span class="vbadge">★</span> revised order / special requirement</span><span class="cfkey"><span class="cflag floc">📍≠</span> address differs from GPS pin</span></div></div>`;

  $("crews").innerHTML = ROSTER.teams.filter(c => c.members.length).map(c => `<option value="${esc(crewLabel(c))}">`).join("") +
    people().map(p => `<option value="${esc(p.name)}">`).join("");

  const teamsHtml = sortedTeams().map(t => {
    const r = res[t.team], seq = state.assign[t.team] || [], tc = teamColor(t.team);
    const rules = crewRules(t, seq);
    let body = seq.length ? "" : `<div class="empty">No orders. Drag one here.</div>`;
    r.stops.forEach((s, i) => {
      const f = F[s.id];
      body += `<p class="drv">${i === 0 ? `leave ${hm(r.depart)} · ` : ""}🚐 ${s.travel} min · ${s.km} km${legNote(s)}${s.gap ? ` · +${s.gap} min spare` : ""}</p>
      <div class="stop ${hist.isSpecial(f.order_id)} ${f.emaar ? (f.maybe ? "emaar maybe" : "emaar") : ""} ${f.kind === "ISR" ? "isr" : ""}" draggable="true" data-id="${s.id}" data-team="${t.team}" style="--tc:${tc}">
        <div class="l1"><span class="sheett" title="Time on the ${SRCN()}"><span>${SRCS()}</span><b>${esc(f.sheet_slot)}</b></span>${f.slot !== f.sheet_slot ? `<em class="youset" title="You changed the time">→ ${esc(f.slot)}</em>` : ""}${flagsOf(s.id)}<span class="who" title="${esc(s.id + " " + f.customer)}"><span class="oid">${s.id}</span> ${hist.specialBadge(f.order_id)}${esc(f.customer)}</span><button class="lnk rmx" data-remove="${s.id}" title="Remove from this day's plan (you can restore it above)" aria-label="Remove ${s.id}">✕</button></div>
        <div class="pt">Appt <input type="time" step="300" class="tin" value="${esc(f.slot)}" data-time="${s.id}" draggable="false" title="Change the appointment time" aria-label="Start time of ${s.id}"> · Planned <b>${hm(s.start)}–${hm(s.end)}</b> · ETA <input type="time" step="300" class="tin" value="${hm(s.arrive)}" data-eta="${s.id}" draggable="false" title="Change when the team arrives and starts" aria-label="ETA of ${s.id}">${s.eta_set ? ` <button class="lnk" data-etareset="${s.id}" draggable="false">reset</button>` : ""} <label class="isrtog"><input type="checkbox" data-isr="${s.id}" draggable="false" ${f.kind === "ISR" ? "checked" : ""}>ISR</label>${s.delay > 0 ? ` <span class="chip ${s.late ? "bad" : "warn"}">+${s.delay}</span>` : ""}${s.over ? ` <span class="chip bad">after limit</span>` : ""}</div>
        ${hist.specialBox(f.order_id)}
        <div class="ad" title="${esc(f.address)}">${esc(f.address)}</div>
        <div class="locl">${locHtml(s.id, true)}${kchip(s.id)}${f.gone3d ? ` <span class="chip bad">not on the ${SRCN()} now</span>` : ""}${f.isr_id ? ` ${isrChip(f.isr_id)}` : ""}${isrInfo(s.id)}</div>
        <div class="locl">${hist.historyChip(f.order_id, f.kind === "ISR")}${ladderChip(s.id)}${longChips(f)}</div>
        <div class="jw2"><label class="etog ${f.emaar ? "on" : ""}" draggable="false" title="${f.maybe ? "The address MIGHT be Emaar: tick or untick to decide" : "Tick if this is an Emaar property (the card turns yellow; remembered for the address)"}"><input type="checkbox" data-emaar="${s.id}" draggable="false" ${f.emaar ? "checked" : ""}>${f.maybe ? "Emaar?" : "Emaar"}</label> · ${workLineHtml(s.id)}</div>
        ${specialsHtml(s.id)}
        <input class="onote2" data-onote="${s.id}" data-team="${t.team}" draggable="false" value="${esc(notes().order[s.id] || "")}" placeholder="Note (goes on WhatsApp)" aria-label="Note for ${s.id}"></div>`;
    });
    const armed = delArmed === t.team;
    // no empty names row: it shows once a crew is named, or after "+ crew" (user, 30 Dec 2026)
    const showCrew = (t.members || []).length > 0 || crewOpen === t.team;
    return `<article class="team" data-team="${t.team}" style="--tc:${tc}">
      <div class="th"><input class="nm" list="stp-crews" value="${esc(t.name)}" data-tname="${t.team}" aria-label="Name of team ${t.team}" placeholder="Type a name, or pick a crew">${t.supplier ? `<span class="muted tsup" style="font-size:11.5px">${esc(t.supplier)}</span>` : ""}${state.teams.length > 1 ? `<button class="lnk tdel ${armed ? "armed" : ""}" data-delteam="${t.team}" title="Delete this team${seq.length ? "; its orders go back to Not on a team" : ""}" aria-label="Delete ${esc(t.name)}">${armed ? `Delete? ${seq.length} order${seq.length > 1 ? "s" : ""} go back` : "✕"}</button>` : ""}</div>${showCrew ? `
      <input class="mem" list="stp-crews" value="${esc((t.members || []).join(" & "))}" data-tmem="${t.team}" aria-label="Members of team ${t.team}" placeholder="Names, e.g. Ikbal & Kaleem">` : ""}
      <textarea class="scratch" data-tscratch="${t.team}" rows="2" draggable="false" placeholder="Internal scratch notes (only here - never sent to the team)" aria-label="Internal scratch notes for team ${t.team}">${esc((notes().scratch || {})[t.team] || "")}</textarea>
      <div class="metrics"><span><b>${r.orders}</b> jobs</span><span><b class="nwin">${r.windows}</b> win</span><span><b>${(r.work / 60).toFixed(1)}</b> h</span>${r.orders ? `<span><b>${hm(r.depart)}</b>–<b>${hm(r.home)}</b></span>` : ""}${showCrew ? "" : `<button class="lnk addcrew" data-addcrew="${t.team}" title="Type the crew names by hand">+ crew</button>`}</div>
      ${rules.map(([lv, tx]) => `<div><span class="chip ${lv === "bad" ? "bad" : "warn"}">${esc(tx)}</span></div>`).join("")}
      ${body}</article>`;
  }).join("");
  $("teams").innerHTML = teamsHtml;
  renderIsrTray();
  // the team cards' "ISR #n · ready" chips need the rows too: redraw once they land, unless somebody is typing there
  if (!ISRC.rows || Date.now() - ISRC.at > 60000) loadIsr().then(() => {
    if (state.stage !== 2) return;
    const tm = $("teams");
    if (tm && !tm.contains(document.activeElement) && Object.values(F).some(f => f.isr_id)) renderStage2(); else renderIsrTray();
  });
}

/* ---------------- ISR cards (Production > ISR), in Stage 2 (user, 10 Nov 2026) ----------------
 * Every open ISR of this city, filtered by how ready it is, with what the 3D sheet says about the order on
 * this day. Drag a card onto a team: it joins the plan (the 3D sheet's own ISR row when there is one, else
 * a new ISR job) and the case is marked scheduled for this day. */
const ISRC = {rows: null, at: 0, err: "", filter: "all"};
const ISR_TYPE = {on_the_spot: "On the spot", new_fabric: "New fabric", planned_alteration: "Planned alteration", unplanned_alteration: "Unplanned alteration", others: "Others"};
const ISR_SRC = {production: "Production issue", installation: "Installation issue", consultation: "Consultation issue", client_change_of_mind: "Client change of mind", fabric: "Fabric issue", others_kurtains: "Others - Kurtains"};
async function loadIsr(){
  try {
    ISRC.rows = await api(`/rest/v1/v_isr_cases?select=id,order_id,customer_any,city_any,address,isr_type,source,issue,expected_back,expected_new,readiness,return_supplier,status,sched_day,sched_city,sched_team,ready,ready_by,ready_at,fabric_received,fabric_name,fabric_by,fabric_at,photo_count&status=in.(open,scheduled)&order=id.desc`) || [];
    ISRC.at = Date.now(); ISRC.err = "";
  } catch (e) { ISRC.err = (e && e.message) || "Could not load the ISR cards"; ISRC.rows = ISRC.rows || []; }
}
/* Production's answer (Production > ISR · fabric & ready): fabric yes / no, which fabric, pictures, ready */
const who1 = e => String(e || "").split("@")[0];
function isrProdHtml(r){
  const f = fabricState(r), tone = {ok: "good", bad: "bad", mute: "", info: "", warn: "warn"};
  return `<div class="isrprod"><span class="chip ${tone[f.tone]}" title="${esc(r.fabric_by ? who1(r.fabric_by) + " " + String(r.fabric_at || "").slice(0, 16).replace("T", " ") : "Production has not answered yet")}">${esc(f.text)}</span>${r.fabric_name ? ` <b>${esc(r.fabric_name)}</b>` : ""}${Number(r.photo_count) ? ` <span class="chip" title="Pictures from Production - open the ISR list to see them">📷 ${r.photo_count}</span>` : ""} ${r.ready ? `<span class="chip good" title="${esc(String(r.ready_at || "").slice(0, 16).replace("T", " "))}">✓ ready · ${esc(who1(r.ready_by))}</span>` : `<span class="chip warn">not reported ready</span>`}</div>`;
}
function isrChip(id){
  const r = (ISRC.rows || []).find(x => x.id === id);
  if (!r) return `<span class="chip">ISR #${id}</span>`;
  const f = fabricState(r);
  return `<span class="chip ${r.ready ? "good" : f.tone === "bad" ? "bad" : "warn"}" title="${esc(f.text + (r.fabric_name ? ": " + r.fabric_name : "") + (r.ready ? " · reported ready" : " · not reported ready"))}">ISR #${id} · ${r.ready ? "ready" : f.tone === "ok" ? "fabric in" : f.tone === "bad" ? "no fabric" : "waiting"}</span>`;
}
function isrOnPlan(id){ return Object.keys(F).find(i => F[i].isr_id === id) || null; }
function renderIsrTray(){
  const box = $("isrtray"); if (!box) return;
  if (!ISRC.rows){ box.innerHTML = `<div class="trh"><h2>ISR cards</h2><span class="muted">loading…</span></div>`; return; }
  const mine = ISRC.rows.filter(r => !r.city_any || r.city_any === UI.city);
  const f = ISRC.filter, show = mine.filter(r => f === "all" || (f === "return" ? r.return_supplier : r.readiness === f));
  const cnt = k => mine.filter(r => k === "return" ? r.return_supplier : r.readiness === k).length;
  const on3d = r => {
    const h = Object.values(DAY.held).find(x => x.order_id === r.order_id && x.city === UI.city);
    if (h) return `<span class="chip good" title="${esc(h.note || "")}">on the ${SRCN()} ${esc(h.slot || "")} (${esc(h.kind || "held")})</span>`;
    if (DAY.facts[r.order_id]) return `<span class="chip good">installation on the ${SRCN()} ${esc(DAY.facts[r.order_id].slot || "")}</span>`;
    return `<span class="chip warn">not on the ${SRCN()} for this day</span>`;
  };
  const RD = {waiting: ["waiting", "warn"], received: ["received back", ""], ready: ["ready", "good"]};
  box.innerHTML = `<div class="trh"><h2>ISR cards (${show.length}${show.length !== mine.length ? " of " + mine.length : ""})</h2>
      <span class="trb"><label class="muted">Readiness <select id="stp-isrfilter">
        ${[["all", "All"], ["waiting", "Waiting"], ["received", "Received back"], ["ready", "Ready"], ["return", "To return to supplier"]].map(([v, l]) => `<option value="${v}" ${f === v ? "selected" : ""}>${l}${v === "all" ? "" : " (" + cnt(v) + ")"}</option>`).join("")}</select></label>
      ${techBtn} <button class="btn small" data-isrreload="1">↻</button> <a class="btn small" href="#/status?view=isr" target="_blank" rel="noopener">Open ISR list ↗</a></span></div>
    ${ISRC.err ? `<div class="chip bad">${esc(ISRC.err)}</div>` : ""}
    <div class="isrcards">${show.length ? show.map(r => { const on = isrOnPlan(r.id), rd = RD[r.readiness] || RD.waiting;
      return `<div class="isrcard ${on ? "onplan" : ""}" draggable="${on ? "false" : "true"}" data-id="isr:${r.id}" title="${on ? "Already on the plan" : "Drag onto a team"}">
        <div><b>ISR #${r.id} · ${esc(r.order_id)}</b> ${esc(r.customer_any || "")} <span class="chip ${rd[1]}">${rd[0]}</span>${r.return_supplier ? ' <span class="chip bad">return to supplier</span>' : ""}</div>
        <div class="muted" style="font-size:11.5px">${esc(ISR_TYPE[r.isr_type] || r.isr_type)} · ${esc(ISR_SRC[r.source] || r.source)}${r.sched_day ? ` · scheduled ${esc(r.sched_day)}${r.sched_city ? " " + esc(r.sched_city) : ""}` : ""}</div>
        <div class="isrissue">${esc(r.issue)}</div>
        ${r.expected_back || r.expected_new ? `<div class="muted" style="font-size:11.5px">${r.expected_back ? "Back from site: " + esc(r.expected_back) : ""}${r.expected_back && r.expected_new ? " · " : ""}${r.expected_new ? "New: " + esc(r.expected_new) : ""}</div>` : ""}
        ${isrProdHtml(r)}
        <div>${on3d(r)}${on ? ` <span class="chip good">on the plan (${esc(on)})</span>` : ""}</div></div>`; }).join("")
      : `<span class="muted">No ${f === "all" ? "" : "such "}open ISR for ${esc(UI.city)}.</span>`}</div>`;
}
async function addIsrToTeam(isrId, team){
  const r = (ISRC.rows || []).find(x => x.id === isrId); if (!r) return;
  if (isrOnPlan(isrId)){ toast(`ISR #${isrId} is already on the plan`); return; }
  const h = Object.values(DAY.held).find(x => x.order_id === r.order_id && x.city === UI.city);
  let id;
  if (h && !Object.values(state.isrMap || {}).includes(isrId) && !Object.keys(state.isrMap || {}).includes(h.key)){
    id = h.key; if (!state.added.includes(id)) state.added.push(id);
  } else {
    id = F[r.order_id] ? `${r.order_id}-ISR${r.id}` : r.order_id;
    let lat = null, lng = null, conf = "none", note = "ISR card - location not known yet";
    if (r.address){ try { const g = await rpc("fn_sched_resolve_location", {p_address: r.address, p_city: UI.city}); const x0 = Array.isArray(g) ? g[0] : g;
      if (x0 && x0.confidence && x0.confidence !== "none"){ lat = Number(x0.lat); lng = Number(x0.lng); conf = x0.confidence; note = x0.community || x0.anomaly_reason || ""; } } catch (e) {} }
    state.extra[id] = {order_id: r.order_id, city: UI.city, slot: "10:00", customer: r.customer_any || "ISR", phone: "", address: r.address || "",
      lat, lng, loc_note: note, loc_confidence: conf, emaar: false, villa: false, entry_type: "issue_resolution", status: "ISR", kind: "ISR",
      minutes: R.isr_flat_min, windows: 0, counts: {}, scaffolding: false, motor: false, comments: [r.issue]};
  }
  state.isrMap = state.isrMap || {}; state.isrMap[id] = isrId;
  buildF(); applyTimes();
  for (const t in state.assign) state.assign[t] = state.assign[t].filter(i => i !== id);
  state.assign[team] = bestInsert(state.assign[team] || [], id);
  save(`ISR #${isrId} (${r.order_id}) → ${tname(team)}`); paint();
  try { await rpc("fn_isr_schedule", {p_id: isrId, p_day: UI.date, p_city: UI.city, p_team: team}); await loadIsr(); if (state.stage === 2) renderIsrTray(); }
  catch (e) { toast((e && e.message) || "On the plan, but the ISR case could not be marked scheduled", "bad"); }
}

/* actions on the schedule (stage 2) */
function removeAll(id){ for (const t in state.assign) state.assign[t] = state.assign[t].filter(i => i !== id); }
function moveOrder(id, team){
  removeAll(id);
  if (team !== "un") state.assign[team] = bestInsert(state.assign[team] || [], id);
  state.history = state.history.filter(h => h.id !== id); save(team === "un" ? `${id} taken off the schedule` : `${id} → ${tname(team)}`); paint();
}
function shift(team, idx, d){
  const s = state.assign[team], j = idx + d; if (j < 0 || j >= s.length) return;
  [s[idx], s[j]] = [s[j], s[idx]]; save(`Changed the order of ${tname(team)}'s jobs`); paint();
}
function setName(team, v){
  const t = teamOf(team), crew = ROSTER.teams.find(c => c.members.length && crewLabel(c) === v);
  t.name = v.trim() || ("Team " + team);
  if (crew) t.members = crew.members.slice();
  save(`Team ${team} named "${t.name}"`); paint();
}
function setMembers(team, v){
  const crew = ROSTER.teams.find(c => c.members.length && crewLabel(c) === v);
  const t = teamOf(team);
  if (crew){ t.members = crew.members.slice(); t.name = crewLabel(crew); }
  else t.members = v.split(/&|,/).map(x => x.trim()).filter(Boolean);
  crewOpen = null;
  save(`${t.name} crew: ${t.members.join(" & ") || "none"}`); paint();
}

/* ---------------- sorting (Stage 1 table, Stage 2 cards) ---------------- */
const natural = (a, b) => String(a).localeCompare(String(b), undefined, {numeric: true, sensitivity: "base"});
function sortedIds(teamOfId, stopOf){
  const byTime = (a, b) => F[a].slot.localeCompare(F[b].slot) || a.localeCompare(b);
  if ((UI.sort || "time") === "time") return IDS.slice().sort(byTime);
  // by team name; within a team in visit order; orders not on a team last
  return IDS.slice().sort((a, b) => {
    const ta = teamOfId[a], tb = teamOfId[b];
    if (!ta !== !tb) return ta ? -1 : 1;
    if (ta && tb && ta !== tb) return natural(tname(ta), tname(tb));
    if (ta && tb) return (stopOf[a] ? stopOf[a].start : 0) - (stopOf[b] ? stopOf[b].start : 0);
    return byTime(a, b);
  });
}
// Stage 2 columns go Team 1, Team 2, Team 3 ... (user, 7 Dec 2026; was: earliest first job first, or by
// name, from the Sort box). The number is the one in the team's name ("Team 3", "Dubai - Team 3",
// "Team 3 Ikbal & Kaleem"), else the team's own number. Worked out when Stage 2 opens and when a team is
// added or deleted, then kept: renaming a team or moving an order must not make the columns jump
// (user, 25 Oct 2026).
const teamNo = t => { const m = String(t.name || "").match(/team\s*(\d+)/i); return m ? Number(m[1]) : Number(t.team); };
function sortedTeams(){
  const nums = state.teams.map(t => t.team), key = "teamno:" + nums.slice().sort((a, b) => a - b).join(",");
  if (!state.colOrder || state.colSort !== key){
    const t = state.teams.slice().sort((a, b) => teamNo(a) - teamNo(b) || a.team - b.team || natural(a.name, b.name));
    state.colOrder = t.map(x => x.team); state.colSort = key; save();
  }
  return state.colOrder.filter(n => nums.includes(n)).concat(nums.filter(n => !state.colOrder.includes(n))).map(teamOf);
}
const sortSel = () => `<label class="muted">Sort <select id="stp-sortSel"><option value="time" ${UI.sort !== "team" ? "selected" : ""}>by time</option><option value="team" ${UI.sort === "team" ? "selected" : ""}>by team name</option></select></label>`;

/* ---------------- special requirements (Stage 2) ---------------- */
function specials(id){
  const f = F[id], c = f.counts || {}, out = [];
  const add = (lvl, txt, detail) => out.push({lvl, txt, detail});
  const extrasLike = re => (f.extras || []).filter(x => re.test(x));
  if (f.motor || c.motor_windows) add("hot", `Motor ×${c.motor_windows || 1}`, extrasLike(/motor|somfy|movelite|glydea|track|charger/i).join(" · "));
  if (c.remote) add("hot", `Remote ×${c.remote}`, extrasLike(/remote|situo|telis|channel/i).join(" · "));
  if (f.existing_motor_track) add("hot", "Client's existing motorised track");
  if (c.pelmet) add("hot", `Pelmet box ×${c.pelmet}`);
  if (c.flex) add("hot", `Bend / flexible rail ×${c.flex}`);
  if (c.cassette) add("", `Cassette ×${c.cassette}`);
  if (f.scaffolding) add("bad", "Scaffolding", c.max_h ? `tallest window ${Math.round(c.max_h)} cm` : "");
  if (f.scaffold_missing) add("bad", "Scaffolding not in PO", "tagged Follow up accounts: Scaffolding suggested");
  if (c.h_over_tall) add("hot", `Tall ladder ×${c.h_over_tall}`, `windows over ${R.tall_flag_cm / 100} m, tallest ${Math.round(c.max_h)} cm`);
  if (c.w_over_std) add("", `Wide window ×${c.w_over_std}`, `max ${Math.round(c.max_w)} cm, extra time added`);
  if (c.removal) add("hot", `Remove existing ×${c.removal}`, (f.removal_notes || []).join(" · "));
  if (f.emaar) add("emaar", "Emaar permit needed");
  if (f.villa) add("", `Villa, may run to ${R.villa_work_end}`);
  if (f.loc_note && /unknown|confirm|wrong|centre|center|check|area only|not set/i.test(f.loc_note)) add("warn", "Location to confirm", f.loc_note);
  if (f.sheet_notes && !/not captured/i.test(f.sheet_notes)) add("", "Sheet note", f.sheet_notes);
  return out;
}
// shown on the Stage 2 card under the work line, so only what that line does not already say -
// motor / remote / removal / scaffolding appear here only when there is detail worth hovering for
const IN_WORKLINE = /^(Pelmet box|Bend \/ flexible rail|Villa)/;
function specialsHtml(id){
  const sp = specials(id).filter(x => !IN_WORKLINE.test(x.txt) && (!/^(Motor|Remote|Remove existing|Scaffolding)/.test(x.txt) || x.detail));
  const f = F[id], cm = [...new Set((f.comments || []).filter(Boolean))];
  if (!sp.length && !cm.length) return "";
  const short = t => t.replace(/^Tall window/, "tall").replace(/^Wide window/, "wide").replace(/^Location to confirm$/, "location?")
    .replace(/^Client's existing motorised track$/, "existing motor track").replace(/^Emaar permit needed$/, "Emaar permit").replace(/^Remove existing/, "remove")
    .replace(/^Sheet note$/, "sheet note").replace(/^Cassette/, "cassette").replace(/^Motor/, "motor").replace(/^Remote/, "remote");
  return `<div class="specs">${sp.length ? `<span class="spl">⚠ ${sp.map(x => `<span class="sp ${x.lvl}" title="${esc(x.detail || x.txt)}">${esc(short(x.txt))}${x.detail ? "ⓘ" : ""}</span>`).join(" · ")}</span>` : ""}
    ${cm.length ? `<details><summary>PO comments (${cm.length})</summary><ul class="cm">${cm.map(x => `<li>${esc(x)}</li>`).join("")}</ul></details>` : ""}</div>`;
}

/* ---------------- Play: place every order on the suggested team, explained out loud ---------------- */
let playing = false, playTimer = null, caption = "", playGen = 0;
const sayId = id => String(id).split("").join(" ");
const canSpeak = () => "speechSynthesis" in window;
// spoken times: 13:00 -> "1 pm", 13:30 -> "1:30 pm", 12:00 -> "12 noon" (user, 25 Oct 2026)
const say12 = m => {
  m = Math.round(m); const h = Math.floor(m / 60) % 24, mm = m % 60;
  if (h === 12 && mm === 0) return "12 noon";
  if (h === 0 && mm === 0) return "midnight";
  const h12 = h % 12 || 12, ap = h < 12 ? "am" : "pm";
  return mm ? `${h12}:${String(mm).padStart(2, "0")} ${ap}` : `${h12} ${ap}`;
};
function narrate(id, cands){
  const f = F[id], b = cands[0], st = b.st, parts = [];
  parts.push(`Order ${sayId(id)}, ${f.customer}. Appointment ${say12(mins(f.slot))}, about ${f.minutes} minutes on site, ${f.windows} window${f.windows === 1 ? "" : "s"}.`);
  parts.push(`Best choice: ${tname(b.team)}.`);
  if (b.prevId){
    const prev = b.after.stops[b.after.stops.findIndex(s => s.id === b.prevId)];
    parts.push(`It finishes order ${sayId(b.prevId)} at ${say12(prev.end)}, then drives ${st.travel} minutes, ${st.km} kilometres.`);
  } else parts.push(`It has no job yet and leaves the depot at ${say12(b.after.depart)}.`);
  parts.push(`Arrives at ${say12(st.arrive)}, starts at ${say12(st.start)}` + (st.late ? `, which is ${st.late} minutes after the appointment, so the customer must be told.` : st.minor ? `, ${st.minor} minutes after the appointment, inside the free hour.` : st.wait > 15 ? `, after waiting ${Math.round(st.wait)} minutes for the appointment.` : ", on time.") + ` It ends at ${say12(st.end)}.`);
  if (st.over) parts.push(`Warning: that is after the end of the working day.`);
  if (f.emaar){
    const has = b.why.some(w => /already on an Emaar job/.test(w));
    parts.push(has ? `This is an Emaar order. ${tname(b.team)} already has an Emaar permit job, so the permits stay with fewer crews.` : `This is an Emaar order and needs an Emaar permit for this crew.`);
  }
  if (f.scaffolding) parts.push("Scaffolding is needed.");
  const alt = cands[1];
  if (alt) parts.push(`Next best is ${tname(alt.team)}, ${alt.st.travel} minutes away, starting at ${say12(alt.st.start)}${alt.st.late ? `, ${alt.st.late} minutes late` : ""}.`);
  return parts.join(" ");
}
function speak(text, done){
  if (!UI.voice || !canSpeak()){ playTimer = setTimeout(done, Math.max(2500, text.length * 30 / (UI.rate || 1))); return; }
  speechSynthesis.cancel();
  let fired = false;
  const once = () => { if (fired) return; fired = true; clearTimeout(watchdog); done(); };
  const watchdog = setTimeout(() => { speechSynthesis.cancel(); once(); }, text.length * 110 / (UI.rate || 1) + 5000);
  const u = new SpeechSynthesisUtterance(text);
  const v = speechSynthesis.getVoices().find(x => /^en(-|_)(GB|US|IN|AE)/i.test(x.lang)) || speechSynthesis.getVoices().find(x => /^en/i.test(x.lang));
  if (v) u.voice = v;
  u.lang = "en-GB"; u.rate = UI.rate || 1;
  u.onend = () => { playTimer = setTimeout(once, 600); };
  u.onerror = () => { playTimer = setTimeout(once, 1500); };
  speechSynthesis.speak(u);
}
function stepOnce(auto){
  const gen = playGen, q = queue();
  if (!q.length){ caption = "All orders are on a team."; stopPlay(); if (UI.voice && canSpeak()){ speechSynthesis.speak(new SpeechSynthesisUtterance(caption)); } paint(); return; }
  const id = q[0]; state.cur = id; const cands = candidates(id), best = cands[0];
  caption = narrate(id, cands); hot = best.team; paint();
  speak(caption, () => {
    if (gen !== playGen || (!playing && auto)) return;
    if (!queue().includes(id)) return;            // placed by hand meanwhile
    assignTo(id, best.team);
    if (playing) stepOnce(true);
  });
}
function startPlay(){ if (playing) return; playing = true; stepOnce(true); }
function haltPlay(){ playing = false; playGen++; clearTimeout(playTimer); if (canSpeak()) speechSynthesis.cancel(); }
function stopPlay(){ haltPlay(); paint(); }
const captionHtml = () => (playing || caption) ? `<div class="panel caption ${playing ? "live" : ""}"><span class="cl">${playing ? "▶ Playing" : "Last explanation"}</span> ${esc(caption)}</div>` : "";
function assignAllSuggested(){
  haltPlay(); caption = "";
  let n = 0;
  for (let id = queue()[0]; id && n < 500; id = queue()[0], n++){
    const best = candidates(id)[0];
    const was = null;
    state.assign[best.team] = insertAt(state.assign[best.team] || [], id);
    state.history.push({id, team: best.team, was});
  }
  state.cur = null; hot = null; save();
  go(2);
  return n;
}
/* ---------------- next order for each team (user, 13 Nov 2026) ----------------
 * "Look at the end time of the previous order, calculate the travel time, and match the closest order."
 * For every team: where its last job ends and when, the drive from there (rush hour included) to each order
 * still on no team, and the nearest one it can reach in time - no time change, inside the working day.
 * Teams are served in the order they come free, so two teams never get the same order. An order nobody can
 * reach in time is offered only when nothing else fits, and is marked. */
function nextForTeams(){
  const left = new Set(queue()), out = [];
  const teams = state.teams.map(t => { const seq = state.assign[t.team] || [], r = simulate(seq);
    return {t, seq, free: seq.length ? r.free : null, last: seq.length ? seq[seq.length - 1] : null}; })
    .sort((a, b) => (a.free ?? -1) - (b.free ?? -1) || a.t.team - b.t.team);
  for (const x of teams){
    let best = null;
    for (const id of left){
      const r = simulate(x.seq.concat([id])), st = r.stops[r.stops.length - 1];
      const ok = !st.late && !st.over;
      // nearest first; idle time at the door counts a quarter, so a close order four hours away does not win
      const cost = st.travel + 0.25 * Math.max(0, st.wait) + (ok ? 0 : 1000 + st.late * 20 + st.over * 50);
      if (!best || cost < best.cost) best = {id, st, ok, cost};
    }
    if (!best) break;
    left.delete(best.id);
    out.push({team: x.t.team, from: x.last, free: x.free, ...best});
  }
  return out.sort((a, b) => a.team - b.team);
}
function nextHtml(){
  if (!queue().length || !state.teams.length) return "";
  const nx = nextForTeams();
  if (!nx.length) return "";
  return `<div class="panel nextpanel"><div class="nph"><b>Next order for each team</b> <span class="muted">where its last job ends → drive → the nearest order it can reach in time</span>
      <button class="btn small" id="stp-b-nextall" title="Give every team its next order below, in one go">Assign all ${nx.length}</button></div>
    <div class="nprows">${nx.map(n => { const f = F[n.id], st = n.st;
      return `<div class="nprow" data-hot="${n.team}"><span class="sw" style="background:${teamColor(n.team)}"></span><b>${esc(tname(n.team))}</b>
        <span class="muted">${n.from ? `free ${hm(n.free)} at ${esc(n.from)}` : `no job yet, leaves ${hm(st.arrive - st.travel)}`}</span> →
        <b>${esc(n.id)}</b> ${esc(f.customer)} <span class="muted">appt ${esc(f.slot)}</span>
        · 🚐 ${st.travel} min${st.tnote ? ` <span class="muted">(${esc(st.tnote)})</span>` : ""} · arrives ${hm(st.arrive)}${st.wait > 15 ? `, waits ${Math.round(st.wait)} min` : ""}
        ${n.ok ? (st.minor ? `<span class="chip warn">+${st.minor} min</span>` : `<span class="chip good">on time</span>`) : `<span class="chip bad">${st.late ? "TIME CHANGE +" + st.late : "after the day limit"}</span>`}
        <button class="btn small" data-assignnext="${esc(n.id)}" data-team="${n.team}">Assign</button></div>`; }).join("")}</div></div>`;
}
function assignNextAll(){
  const nx = nextForTeams(); if (!nx.length) return;
  nx.forEach(n => { state.assign[n.team] = (state.assign[n.team] || []).concat([n.id]); state.history.push({id: n.id, team: n.team, was: null}); });
  state.cur = null; save(`Gave ${nx.length} team${nx.length > 1 ? "s" : ""} their next order`); paint();
}

/* ---------------- optimiser: many plans, the best one recommended (user, 13 Nov 2026) ----------------
 * "Make multiple permutations and iterations, and then recommend an optimum plan."
 * Several hundred starting plans are built - the plan on screen, appointment-order greedy, nearest-next per
 * team (the rule above), shuffled orders with random tie-breaks - and each is improved by local search: move
 * one order to its best place on any team, swap two orders between teams, until nothing improves. Then the
 * best few are shaken (a few random moves) and improved again. It runs for about 4 seconds, seeded by
 * date + city so the same day gives the same answer. Same number of teams as the plan on screen; a team
 * can end up empty.
 *
 * Cost of a plan, in minutes (lower is better), summed per team so a move only re-costs two teams:
 *   time change (start > 1 h after the appointment) x20 per minute, a start inside the free hour x2,
 *   past the end of the working day x50, driving x1 (the drive home x0.5), waiting at a door x0.3,
 *   each crew carrying an Emaar job 25, scaffolding 10, a named crew's people rule broken 200. */
const OPT = {busy: false, res: null, progress: "", show: null};
function rng(seed){ let a = seed >>> 0; return () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
function hashStr(s){ let h = 2166136261; for (const c of String(s)) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; }
async function optimise(budgetMs = 4000){
  if (OPT.busy) return; OPT.busy = true; OPT.res = null; OPT.show = null; paintOpt();
  const ids = IDS.slice(), teams = state.teams.map(t => t.team), rand = rng(hashStr(UI.date + UI.city));
  const SIM = new Map(), TC = new Map();
  const sim = seq => { const k = seq.join(","); let r = SIM.get(k); if (!r){ r = simulate(seq); SIM.set(k, r); } return r; };
  const teamCost = (tn, seq) => {
    if (!seq.length) return 0;
    const k = tn + "|" + seq.join(","); let c = TC.get(k); if (c != null) return c;
    const r = sim(seq);
    c = r.stops.reduce((a, x) => a + x.late * 20 + x.minor * 2 + x.over * 50 + x.travel + 0.3 * Math.max(0, x.wait), 0) + 0.5 * r.back;
    if (seq.some(i => F[i].emaar)) c += 25;
    if (seq.some(i => F[i].scaffolding)) c += 10;
    c += crewRules(teamOf(tn), seq).filter(x => x[0] === "bad").length * 200;
    TC.set(k, c); return c;
  };
  const total = P => teams.reduce((a, t) => a + teamCost(t, P[t]), 0);
  const bestPos = (tn, seq, id) => { let bp = null, bc = Infinity;
    for (let i = 0; i <= seq.length; i++){ const s2 = seq.slice(0, i).concat([id], seq.slice(i)), c = teamCost(tn, s2); if (c < bc){ bc = c; bp = s2; } }
    return [bp, bc]; };
  const insertAll = (P, order, noise) => { for (const id of order){ let bt = null, bs = null, bd = Infinity;
      for (const t of teams){ const [s2, c] = bestPos(t, P[t], id), d = c - teamCost(t, P[t]) + (noise ? noise * rand() * 30 : 0); if (d < bd){ bd = d; bt = t; bs = s2; } }
      P[bt] = bs; } return P; };
  const empty = () => Object.fromEntries(teams.map(t => [t, []]));
  const bySlot = () => ids.slice().sort((a, b) => F[a].slot.localeCompare(F[b].slot) || rand() - 0.5);
  const nearestNext = noise => {                 // the "next order for each team" rule, run to the end
    const P = empty(), left = new Set(ids);
    while (left.size){
      const tf = teams.map(t => [t, P[t].length ? sim(P[t]).free : -1]).sort((a, b) => a[1] - b[1]);
      let placed = false;
      for (const [t] of tf){ let best = null, bc = Infinity;
        for (const id of left){ const r = sim(P[t].concat([id])), st = r.stops[r.stops.length - 1];
          const c = st.travel + 0.25 * Math.max(0, st.wait) + (st.late || st.over ? 1000 + st.late * 20 + st.over * 50 : 0) + noise * rand() * 20;
          if (c < bc){ bc = c; best = id; } }
        if (best && bc < 1000){ P[t] = P[t].concat([best]); left.delete(best); placed = true; break; }
      }
      if (!placed){ insertAll(P, [...left], 0); break; }   // nobody reaches the rest in time: cheapest insertion
    }
    return P;
  };
  const improve = P => {                          // relocate + swap until no move helps
    let better = true, guard = 0;
    while (better && guard++ < 60){
      better = false;
      for (const id of ids.slice().sort(() => rand() - 0.5)){
        const from = teams.find(t => P[t].includes(id)); if (from == null) continue;
        const rest = P[from].filter(i => i !== id), saved = teamCost(from, P[from]) - teamCost(from, rest);
        let bt = null, bs = null, gain = 0.01;
        for (const t of teams){ const cur = t === from ? rest : P[t], [s2, c] = bestPos(t, cur, id), add = c - teamCost(t, cur);
          if (saved - add > gain){ gain = saved - add; bt = t; bs = s2; } }
        if (bt != null){ P[from] = rest; P[bt] = bs; better = true; }
      }
      for (let a = 0; a < teams.length; a++) for (let b = a + 1; b < teams.length; b++){
        const ta = teams[a], tb = teams[b];
        for (const x of P[ta].slice()) for (const y of P[tb].slice()){
          if (!P[ta].includes(x) || !P[tb].includes(y)) continue;
          const ra = P[ta].filter(i => i !== x), rb = P[tb].filter(i => i !== y);
          const [na, ca] = bestPos(ta, ra, y), [nb, cb] = bestPos(tb, rb, x);
          if (ca + cb < teamCost(ta, P[ta]) + teamCost(tb, P[tb]) - 0.01){ P[ta] = na; P[tb] = nb; better = true; }
        }
      }
    }
    return P;
  };
  const shake = (P, k) => { const Q = Object.fromEntries(teams.map(t => [t, P[t].slice()]));
    for (let i = 0; i < k; i++){ const id = ids[Math.floor(rand() * ids.length)], from = teams.find(t => Q[t].includes(id)), to = teams[Math.floor(rand() * teams.length)];
      if (from == null || to === from) continue; Q[from] = Q[from].filter(x => x !== id); Q[to] = bestPos(to, Q[to], id)[0]; }
    return Q; };
  const sig = P => teams.map(t => P[t].slice().sort().join(",")).filter(Boolean).sort().join(" | ");
  const pool = new Map();                         // signature (who is with whom) -> best version of that plan
  const keep = P => { const c = total(P), s = sig(P), o = pool.get(s); if (!o || c < o.cost) pool.set(s, {P: Object.fromEntries(teams.map(t => [t, P[t].slice()])), cost: c}); };

  const t0 = performance.now(); let tries = 0;
  const current = Object.fromEntries(teams.map(t => [t, (state.assign[t] || []).filter(i => ids.includes(i))]));
  const placedNow = new Set(Object.values(current).flat());
  // the plan on screen is compared even when some orders are not on a team yet (it then looks cheaper than it is)
  const unplaced = ids.filter(i => !placedNow.has(i)).length, curCost = placedNow.size ? total(current) : null;
  const starts = [
    () => insertAll(Object.fromEntries(teams.map(t => [t, current[t].slice()])), ids.filter(i => !placedNow.has(i)), 0),
    () => insertAll(empty(), bySlot(), 0),
    () => nearestNext(0),
  ];
  try {
    while (ids.length && performance.now() - t0 < budgetMs * 0.7 && tries < 600){
      const k = tries++;
      const P = k < starts.length ? starts[k]()
        : k % 3 === 0 ? nearestNext(1) : k % 3 === 1 ? insertAll(empty(), bySlot(), 1) : insertAll(empty(), ids.slice().sort(() => rand() - 0.5), 0.5);
      keep(improve(P));
      if (k % 4 === 3){ OPT.progress = `Tried ${tries} plans…`; paintOpt(); await new Promise(r => setTimeout(r, 0)); }
    }
    let elite = [...pool.values()].sort((a, b) => a.cost - b.cost).slice(0, 5);
    while (performance.now() - t0 < budgetMs && elite.length){        // shake the best ones and improve again
      const e = elite[Math.floor(rand() * elite.length)];
      keep(improve(shake(e.P, 2 + Math.floor(rand() * 3)))); tries++;
      if (tries % 4 === 0){ elite = [...pool.values()].sort((a, b) => a.cost - b.cost).slice(0, 5); OPT.progress = `Tried ${tries} plans…`; paintOpt(); await new Promise(r => setTimeout(r, 0)); }
    }
    const top = [...pool.values()].sort((a, b) => a.cost - b.cost).slice(0, 3);
    OPT.res = {tries, ms: Math.round(performance.now() - t0), top: top.map(x => ({...x, m: planMetrics(x.P)})),
      cur: curCost != null ? {cost: curCost, m: planMetrics(current), unplaced} : null, unknown: ids.filter(i => F[i].loc_unknown), key: scopeKey()};
  } catch (e) { OPT.res = {err: (e && e.message) || String(e), key: scopeKey()}; }
  OPT.busy = false; OPT.progress = ""; paint();
}
function planMetrics(P){
  const m = {teams: 0, late: 0, lateMin: 0, minor: 0, over: 0, drive: 0, km: 0, wait: 0, emaar: 0, home: 0};
  for (const t of state.teams){ const seq = P[t.team] || []; if (!seq.length) continue;
    const r = simulate(seq); m.teams++;
    r.stops.forEach(x => { if (x.late){ m.late++; m.lateMin += x.late; } if (x.minor) m.minor++; m.over += x.over; m.wait += Math.max(0, x.wait); });
    m.drive += r.travel; m.km += r.km; m.home = Math.max(m.home, r.home || 0);
    if (seq.some(i => F[i].emaar)) m.emaar++;
  }
  m.km = Math.round(m.km); m.wait = Math.round(m.wait); m.over = Math.round(m.over);
  return m;
}
function useOptPlan(n){
  const o = OPT.res && OPT.res.top[n]; if (!o) return;
  state.history.push({bulk: clone(state.assign)});
  state.teams.forEach(t => { state.assign[t.team] = (o.P[t.team] || []).slice(); });
  state.cur = null; hot = null; OPT.res = null;
  save(`Used optimised plan ${n + 1} (${o.m.teams} teams, ${o.m.late} time change${o.m.late === 1 ? "" : "s"}, ${o.m.drive} min driving)`);
  go(2);
}
function optHtml(){
  if (OPT.busy) return `<div class="panel optpanel"><b>🧠 Finding the best plan…</b> <span class="muted">${esc(OPT.progress)}</span></div>`;
  const r = OPT.res; if (!r || r.key !== scopeKey()) return "";
  if (r.err) return `<div class="panel optpanel"><b>The optimiser stopped:</b> ${esc(r.err)} <button class="lnk" data-optclose="1">close</button></div>`;
  if (!r.top.length) return `<div class="panel optpanel">No ${esc(UI.city)} orders to plan. <button class="lnk" data-optclose="1">close</button></div>`;
  const cols = [...(r.cur ? [{label: r.cur.unplaced ? `Plan on screen (${r.cur.unplaced} not on a team)` : "Plan on screen", m: r.cur.m, cost: r.cur.cost}] : []),
    ...r.top.map((x, i) => ({label: i ? `Option ${i + 1}` : "★ Recommended", m: x.m, cost: x.cost, n: i}))];
  const row = (lbl, f, good) => `<tr><th>${lbl}</th>${cols.map(c => `<td class="${good && good(c.m) ? "good" : ""}">${f(c.m)}</td>`).join("")}</tr>`;
  const sh = OPT.show, U = r.unknown;
  return `<div class="panel optpanel"><div class="nph"><b>🧠 Best plan from ${r.tries} plans tried</b> <span class="muted">${(r.ms / 1000).toFixed(1)} s · each plan improved by moving and swapping orders between teams</span>
      <button class="lnk" data-optclose="1" style="margin-left:auto">close</button></div>
    ${U.length ? `<div class="optwarn">⚠ ${U.length} order${U.length > 1 ? "s have" : " has"} no known location (${U.map(esc).join(", ")}): every drive to or from ${U.length > 1 ? "them" : "it"} is assumed ${R.travel.unknown_min ?? 35} min. Pick ${U.length > 1 ? "them" : "it"} on the map (📍) and run again for a better plan.</div>` : ""}
    ${IDS.some(i => F[i].loc_mismatch) ? `<div class="optwarn">⚠ GPS pin and address disagree for ${IDS.filter(i => F[i].loc_mismatch).map(esc).join(", ")}: this plan used the address. Check those cards, then run again.</div>` : ""}
    <div class="optscroll"><table class="opttab"><thead><tr><th></th>${cols.map(c => `<th>${esc(c.label)}</th>`).join("")}</tr></thead><tbody>
      ${row("Teams used", m => m.teams)}
      ${row("Time changes (more than 1 h late)", m => m.late ? `${m.late} (${m.lateMin} min)` : "0", m => !m.late)}
      ${row("Starts inside the free hour", m => m.minor)}
      ${row("Past the end of the day", m => m.over ? m.over + " min" : "0", m => !m.over)}
      ${row("Driving", m => `${m.drive} min · ${m.km} km`)}
      ${row("Waiting at doors", m => m.wait + " min")}
      ${row("Emaar crews", m => m.emaar)}
      ${row("Last team home", m => m.home ? hm(m.home) : "—")}
    </tbody></table></div>
    <div class="optacts">${r.top.map((x, i) => `<span><b>${i ? "Option " + (i + 1) : "★ Recommended"}</b> score ${Math.round(x.cost)}${r.cur && !r.cur.unplaced ? ` (plan on screen ${Math.round(r.cur.cost)})` : ""}
      <button class="btn small ${i === 0 ? "primary" : ""}" data-optuse="${i}">Use this plan</button> <button class="lnk" data-optshow="${i}">${sh === i ? "hide" : "see"} teams</button></span>`).join("")}</div>
    ${sh != null && r.top[sh] ? `<div class="optteams">${state.teams.filter(t => (r.top[sh].P[t.team] || []).length).map(t => { const seq = r.top[sh].P[t.team], s = simulate(seq);
      return `<div><span class="sw" style="background:${teamColor(t.team)}"></span><b>${esc(t.name)}</b> <span class="muted">leave ${hm(s.depart)}, home ${hm(s.home)}</span> ${s.stops.map(x => `<span class="chip ${x.late ? "bad" : x.minor ? "warn" : ""}" title="${esc(F[x.id].customer + " · " + F[x.id].address)}">${esc(F[x.id].slot)} ${esc(x.id)} · 🚐${x.travel}${x.tnote === "location unknown" ? "?" : ""}</span>`).join(" → ")}</div>`; }).join("")}</div>` : ""}
    <div class="muted" style="font-size:11.5px;margin-top:4px">"Use this plan" replaces this day's team assignments and opens Stage 2; Undo puts the old plan back. Crew names stay on their team numbers.</div></div>`;
}
function paintOpt(){ const x = $("optbox"); if (x) x.innerHTML = optHtml(); }

/* ---------------- rescheduling allowance (user, 17 Dec 2026) ----------------
 * Two sliders say what share of the new orders and of the ISR orders may get a new time (user, 17 Dec 2026: new
 * orders can usually be re-timed, ISR usually cannot); stepper-resched.js then finds the fewest teams,
 * nearby jobs together, never starting a job before the last one plus the drive. Nothing changes until
 * "Use this plan". state.planFrom[id] remembers the time an order had before this tool moved it, so running it
 * again plans from the original times instead of piling moves on moves. */
const RS = {busy: false, res: null};
const RS_KEY = {new: "resched", isr: "reschedIsr"};              // where each slider is remembered, per device
const rsPct = g => Math.min(100, Math.max(0, Number(UI[RS_KEY[g]]) || 0));
// ISR for this purpose = tagged ISR, or found by the records to be an issue / return visit and not unticked by hand
const rsIsr = id => F[id].kind === "ISR" || (!(state.isr && id in state.isr) && !!hist.agentIssue(F[id].order_id, F[id].kind_base === "ISR"));
const rsBase = id => state.planFrom && id in state.planFrom ? (state.planFrom[id] || F[id].sheet_slot) : F[id].slot;
function rsOrders(){
  return IDS.map(id => { const f = F[id], base = rsBase(id), flex = !!f.flex || !base, eta = state.eta && state.eta[id];
    const fixed = !!(state.times && id in state.times) && !(state.planFrom && id in state.planFrom);   // typed by hand
    return {id, fixed, isr: rsIsr(id), slot: flex ? null : mins(base), minutes: f.minutes, flex, lock: eta ? mins(eta) : null, villa: !!f.villa,
      emaar: !!f.emaar, scaffolding: !!f.scaffolding, early: state.allowEarly && !(state.waveIds || []).includes(id) ? FREE_EARLY : 0}; });
}
const rsSig = () => JSON.stringify([scopeKey(), bufferMin(), rsOrders(), IDS.map(i => [F[i].lat, F[i].lng])]);
const rsGroup = (orders, g) => orders.filter(o => o.isr === (g === "isr"));
const rsMoves = orders => ({new: movesFor(rsPct("new"), rsGroup(orders, "new")), isr: movesFor(rsPct("isr"), rsGroup(orders, "isr"))});
const rsCount = g => { const o = rsGroup(rsOrders(), g), n = o.filter(canMove).length;
  return n ? `up to ${movesFor(rsPct(g), o)} of ${n}` : "none on this plan"; };
function rsSlider(g, id, label){
  return `<label>${label} <input type="range" id="stp-${id}" min="0" max="100" step="5" value="${rsPct(g)}" aria-label="Share of ${label.toLowerCase()} that may be rescheduled"> <b id="stp-${id}val">${rsPct(g)}%</b> <span class="muted" id="stp-${id}n">${rsCount(g)}</span></label>`;
}
function bufferBar(){
  return `<div class="panel rsbar"><b>⏱ Time buffer between jobs</b>
    <label><input type="range" id="stp-buf" min="0" max="90" step="5" value="${bufferMin()}" aria-label="Spare minutes between one job and the next"> <b id="stp-bufval">${bufferMin()} min</b></label>
    <span class="muted">spare time on top of the drive, for this day</span></div>`;
}
function rsBar(){
  return `<div class="panel rsbar"><b>🗓 Reschedule to use fewer teams</b><span class="muted">Share that may get a new time:</span>
    ${rsSlider("new", "rs", "New orders")}
    ${rsSlider("isr", "rsi", "ISR orders")}
    <button class="btn small primary" id="stp-b-resched" ${RS.busy || !IDS.length ? "disabled" : ""}>Plan with fewest teams</button></div>`;
}
const rsCfg = () => ({workStart: mins(R.work_start), departEarliest: mins(BASE.depart_earliest || "07:00"), dayEnd: mins(R.work_end),
  villaEnd: mins(R.villa_work_end), freeLate: FREE_LATE, grid: 30, gap: spare(null)});
const rsLeg = (a, b, clock) => { const [min, km] = drive(a, b, clock); return {min, km}; };

/* ---------------- new times follow the hand edits (user, 17 Dec 2026: "I often make some minor changes;
 * the reschedule should adapt to them") ----------------
 * state.follow = {new, isr}: which orders may be re-timed by itself. Set by "Use this plan" or the Stage 2 tick box.
 * After every saved change each team is re-timed in its visit order with as few new times as possible: an order
 * gets its original time back when the team can make it again, and a new one when it no longer can. A time or
 * ETA typed by hand is never touched. */
const followMoves = () => ({new: state.follow.new ? Infinity : 0, isr: state.follow.isr ? Infinity : 0});
function follow(){
  if (!state || !state.follow || !IDS.length) return;
  const orders = rsOrders(), known = new Set(orders.map(o => o.id)), at = {};   // at: id -> new start (min)
  state.teams.forEach(t => { const seq = (state.assign[t.team] || []).filter(i => known.has(i)); if (!seq.length) return;
    retime({seq, orders, leg: rsLeg, cfg: rsCfg(), moves: followMoves()}).stops.forEach(s => { if (s.moved) at[s.id] = s.start; }); });
  state.times = state.times || {}; state.planFrom = state.planFrom || {};
  orders.forEach(o => { const id = o.id; if (!canMove(o)) return;
    if (id in at){
      if (!(id in state.planFrom)) state.planFrom[id] = state.times[id] || "";
      if (hm(at[id]) === F[id].sheet_slot) delete state.times[id]; else state.times[id] = hm(at[id]); }
    else if (id in state.planFrom){
      if (state.planFrom[id]) state.times[id] = state.planFrom[id]; else delete state.times[id]; delete state.planFrom[id]; } });
  applyTimes();
}
// where a dragged order goes while times follow: the place that costs the fewest new times, then the least driving
function followInsert(seq, id){
  const orders = rsOrders(); let best = null, bc = Infinity;
  for (let i = 0; i <= seq.length; i++){
    const c2 = seq.slice(0, i).concat([id], seq.slice(i)), r = retime({seq: c2, orders, leg: rsLeg, cfg: rsCfg(), moves: followMoves()});
    // when the day is too full: the least lateness on times that may not change, then the least overtime
    const late = r.stops.reduce((a, x) => { const o = orders.find(q => q.id === x.id), due = o.lock != null ? o.lock : o.slot;
      return a + (due == null || (canMove(o) && followMoves()[o.isr ? "isr" : "new"]) ? 0 : Math.max(0, x.start - due - FREE_LATE)); }, 0);
    const c = (r.relaxed ? 1e6 : 0) + 200 * late + 100 * (r.over || 0) + r.k * 1000 + r.drive + 0.5 * r.back + 0.2 * r.wait;
    if (c < bc){ bc = c; best = c2; }
  }
  return best;
}
async function planTimes(){
  if (RS.busy) return; haltPlay(); RS.busy = true; RS.res = null; paintRs();
  const sig = rsSig(), orders = rsOrders(), moves = rsMoves(orders);
  const run = m => planDay({orders, cfg: {...rsCfg(), strictEnd: true}, moves: m, seed: hashStr(UI.date + UI.city), tick: () => new Promise(r => setTimeout(r, 0)),
    leg: rsLeg});
  try {
    await new Promise(r => setTimeout(r, 30));                 // let "working" show
    const fixed = await run({new: 0, isr: 0});
    let plan = moves.new || moves.isr ? await run(moves) : fixed;
    if (fixed.routes.length < plan.routes.length) plan = fixed;   // never worse than leaving every time alone
    RS.res = {sig, moves, total: orders.length, plan, fixed};
  } catch (e) { RS.res = {sig, err: (e && e.message) || String(e)}; }
  RS.busy = false; paint();
}
// which crew takes which route: the one whose people rules it breaks least, named crews first; null = a new team
function rsCrews(routes){
  const free = state.teams.slice().sort((a, b) => (!!(b.members || []).length - !!(a.members || []).length) || teamNo(a) - teamNo(b));
  const need = r => r.ids.reduce((a, i) => a + (F[i].emaar ? 4 : 0) + (F[i].motor ? 2 : 0) + (F[i].scaffolding ? 2 : 0), 0);
  const out = routes.map(() => null);
  routes.map((r, i) => i).sort((a, b) => need(routes[b]) - need(routes[a])).forEach(i => {
    if (!free.length) return;
    let best = 0, bc = Infinity;
    free.forEach((t, k) => { const c = crewRules(t, routes[i].ids).filter(x => x[0] === "bad").length; if (c < bc){ bc = c; best = k; } });
    out[i] = free.splice(best, 1)[0];
  });
  return out;
}
function rsHtml(){
  if (RS.busy) return `<div class="panel optpanel"><b>🗓 Working out the fewest teams…</b></div>`;
  const r = RS.res; if (!r) return "";
  const close = `<button class="lnk" data-rsclose="1" style="margin-left:auto">close</button>`;
  if (r.err) return `<div class="panel optpanel"><b>Could not work out a plan:</b> ${esc(r.err)} ${close}</div>`;
  if (r.sig !== rsSig()) return `<div class="panel optpanel">The orders, times or locations have changed since this plan was worked out. Press "Plan with fewest teams" again. ${close}</div>`;
  const p = r.plan, crews = rsCrews(p.routes), teams = p.routes.length, plural = n => n === 1 ? "" : "s";
  const onScreen = state.teams.filter(t => (state.assign[t.team] || []).length).length, waiting = queue().length;
  let fresh = 0;
  const names = crews.map(t => t ? t.name : `New team ${++fresh}`);
  const changes = p.routes.flatMap((x, i) => x.stops.filter(s => s.moved).map(s => ({s, i}))).sort((a, b) => a.s.start - b.s.start);
  const unknown = IDS.filter(i => F[i].loc_unknown), off = IDS.filter(i => F[i].loc_mismatch);
  // an order that keeps its time may still be reached a little after it (the scheduler's free window): say so
  const behind = s => { const b = !s.moved && rsBase(s.id); return b && !F[s.id].flex && s.start > mins(b) ? Math.round(s.start - mins(b)) : 0; };
  const lates = p.routes.flatMap(x => x.stops).filter(behind).length;
  // the plan keeps every job inside the working day (6 pm); one that cannot even alone is named here
  const pastEnd = p.routes.flatMap(x => x.stops).filter(s => s.end > mins(R.work_end));
  const broken = p.routes.flatMap((x, i) => crews[i] ? crewRules(crews[i], x.ids).filter(y => y[0] === "bad").map(y => `${crews[i].name}: ${y[1]}`) : []);
  return `<div class="panel optpanel"><div class="nph"><b>🗓 ${teams} team${plural(teams)} can do all ${r.total} order${plural(r.total)}</b>
      <span class="muted">${spare(null)} min spare between jobs, on top of the drive · ${p.moved.length} new time${plural(p.moved.length)} (new orders ${p.moved.filter(i => !rsIsr(i)).length} of ${r.moves.new} allowed, ISR ${p.moved.filter(rsIsr).length} of ${r.moves.isr} allowed) · ${Math.round(p.drive)} min driving, ${Math.round(p.km)} km${p.moved.length ? ` · with no new times it takes ${r.fixed.routes.length} team${plural(r.fixed.routes.length)}` : ""} · every job ends by ${esc(R.work_end)}${pastEnd.length ? " except those below" : ""} · plan on screen: ${onScreen} team${plural(onScreen)}${waiting ? `, ${waiting} not on a team` : ""}${lates ? ` · ${lates} kept time${plural(lates)} reached up to ${FREE_LATE} min after the appointment` : ""}</span>${close}</div>
    ${unknown.length ? `<div class="optwarn">⚠ No known location for ${unknown.map(esc).join(", ")}: drives to them are assumed.</div>` : ""}
    ${off.length ? `<div class="optwarn">⚠ GPS pin and address disagree for ${off.map(esc).join(", ")}: the address was used.</div>` : ""}
    ${broken.length ? `<div class="optwarn">⚠ ${broken.map(esc).join(" · ")}</div>` : ""}
    ${pastEnd.length ? `<div class="optwarn">⚠ Cannot finish by ${esc(R.work_end)} even with a team of its own: ${pastEnd.map(s => `${esc(s.id)} (ends ${hm(s.end)})`).join(", ")}.</div>` : ""}
    ${changes.length ? `<div class="optscroll"><table class="opttab"><thead><tr><th>Order</th><th>Customer</th><th>Time now</th><th>New time</th><th>Team</th></tr></thead><tbody>
      ${changes.map(({s, i}) => `<tr><td><b>${esc(s.id)}</b>${rsIsr(s.id) ? ' <span class="chip warn">ISR</span>' : ""}</td><td>${esc(F[s.id].customer)}</td><td>${esc(rsBase(s.id) || "-")}</td><td class="good">${hm(s.start)}</td><td>${esc(names[i])}</td></tr>`).join("")}
    </tbody></table></div>` : `<div class="muted">No order needs a new time.</div>`}
    <div class="optteams">${p.routes.map((x, i) => `<div><span class="sw" style="background:${teamColor(crews[i] ? crews[i].team : 0)}"></span><b>${esc(names[i])}</b> <span class="muted">leave ${hm(x.depart)}, home ${hm(x.home)}</span> ${x.stops.map(s => `<span class="muted">🚐 ${s.travel} min →</span> <span class="chip ${s.moved ? "warn" : ""}" title="${esc(F[s.id].customer + " · " + F[s.id].address)}">${hm(s.start)}–${hm(s.end)} ${esc(s.id)}${s.moved ? " · new time" : behind(s) ? ` · appt ${esc(rsBase(s.id))}` : ""}</span>`).join(" ")}</div>`).join("")}</div>
    <div class="optacts"><button class="btn small primary" data-rsuse="1">Use this plan</button>
      <span class="muted" style="font-size:11.5px">Puts these teams and new times on the day and opens Stage 2. Undo takes it back. Tell the customers before relying on a new time: Stage 3 lists every changed one.</span></div></div>`;
}
function paintRs(){ const x = $("rsbox"); if (x) x.innerHTML = rsHtml(); }
function useTimes(){
  const r = RS.res; if (!r || !r.plan || r.sig !== rsSig()){ paintRs(); return; }
  const p = r.plan, crews = rsCrews(p.routes);
  state.times = state.times || {}; state.planFrom = state.planFrom || {};
  state.history.push({bulk: clone(state.assign), times: clone(state.times), planFrom: clone(state.planFrom), follow: state.follow || null});
  state.follow = r.moves.new || r.moves.isr ? {new: r.moves.new > 0, isr: r.moves.isr > 0} : null;
  p.routes.flatMap(x => x.stops).forEach(s => { const id = s.id, sheet = F[id].sheet_slot;
    if (s.moved){ if (!(id in state.planFrom)) state.planFrom[id] = state.times[id] || "";
      if (hm(s.start) === sheet) delete state.times[id]; else state.times[id] = hm(s.start); }
    else if (id in state.planFrom){ if (state.planFrom[id]) state.times[id] = state.planFrom[id]; else delete state.times[id]; delete state.planFrom[id]; } });
  state.teams.forEach(t => { state.assign[t.team] = []; });
  p.routes.forEach((x, i) => { const t = crews[i] || pushTeam(); state.assign[t.team] = x.ids.slice(); });
  applyTimes(); state.cur = null; hot = null; RS.res = null;
  save(`Used the rescheduled plan (${p.routes.length} teams, ${p.moved.length} new times)`);
  go(2);
}

const playCtl = () => `<span class="playctl">
    ${playing ? `<button class="btn small primary" id="stp-b-pause">⏸ Pause</button>` : `<button class="btn small primary" id="stp-b-play" ${queue().length ? "" : "disabled"}>▶ Play</button>`}
    <button class="btn small" id="stp-b-step" ${playing || !queue().length ? "disabled" : ""} title="Place just the next order, with the explanation">⏭ Step</button>
    <button class="btn small" id="stp-b-allgo" ${!queue().length ? "disabled" : ""} title="Put every remaining order on its suggested team, without the narration, and open Stage 2">⏩ Assign all suggested → Stage 2</button>
    <button class="btn small primary" id="stp-b-opt" ${OPT.busy || !IDS.length ? "disabled" : ""} title="Try hundreds of plans (moving and swapping orders between the teams) and recommend the best one">🧠 Best plan</button>
    <label class="muted" title="Read the reasoning out loud"><input type="checkbox" id="stp-voice" ${UI.voice ? "checked" : ""}> 🔊 voice</label>
    <select id="stp-rate" aria-label="Speed">${[0.8, 1, 1.2, 1.5].map(r => `<option value="${r}" ${Number(UI.rate || 1) === r ? "selected" : ""}>${r}×</option>`).join("")}</select></span>`;

/* ---------------- Stage 3 ---------------- */
// Messages and Tookan use the APPOINTMENT time: the 3D sheet's, or the one the user typed in Stage 1.
// A typed time is listed at the end of this stage so the customer and the sheet can be told.
const ACTIONS = [
  {id: "tookan",   title: "Assign orders on Tookan", about: "Reads the day's Tookan tasks in the cloud and lists, per order, the move to the team's agent (Handpicked T<N>) or the missing task to create. Nothing changes until you press Apply."},
  {id: "groups",   title: "Create WhatsApp groups", about: "A group per team named like \"Team 3 Ikbal & Kaleem\"; skipped when the group already exists."},
  {id: "messages", title: "Send the schedule to WhatsApp", about: "Header, your note, one line per job with its installation alert and your job note."},
  {id: "checklist",title: "Send the checklist", about: "The checklist bucket PDFs for each team's jobs, posted after the schedule."},
  {id: "permits",  title: "Create Emaar permits", about: "One permit request for every Emaar order, using the crew's names.", needs: "emaar"},
  {id: "permitwa", title: "Send the Emaar permits to WhatsApp", about: "Each permit goes to the group of the team doing that order.", needs: "emaar"},
  {id: "pdf",      title: "Generate the one-page schedule PDF", about: "A single A4 landscape page: team, crew, order, customer, area, 3D-sheet time, scope counts (2L, 1L, blinds, scaffolding...) and notes. The same page goes to the Coordinators group. Runs last."},
];
let picked = new Set();
const notes = () => (state.notes = state.notes || {team: {}, order: {}});
const instAlerts = id => ((DAY.inst && DAY.inst[id]) || []).map(x => String(x).replace(/^•\s*/, ""));
/* stairs -> the 4 m ladder (user, 17 Dec 2026): in the window names or comments (stepper-facts), or in any
 * note the crew would read for this order */
function needsLadder(id){
  const f = F[id] || {};
  return !!f.stairs || [f.sheet_notes, f.sheet_issue, f.note, notes().order[id], ...instAlerts(id)].some(x => STAIRS.test(x || ""));
}
const withLadder = (id, note) => !needsLadder(id) || note.toLowerCase().includes(LADDER.toLowerCase()) ? note : note ? `${note} · ${LADDER}` : LADDER;
const flagsOf = id => F[id] ? hist.flagIcons(F[id].order_id, F[id], F[id].kind_base === "ISR") : "";
const ladderChip = id => needsLadder(id) ? ` <span class="kit ladder" title="Stairs in the window names or comments: added to the note the crew gets">🪜 ${esc(LADDER)}</span>` : "";
function teamPayload(t){
  const r = simulate(state.assign[t.team] || []);
  return {team: t.team, name: t.name, members: t.members, leave: hm(r.depart), note: notes().team[t.team] || "",
    orders: r.stops.map(s => { const f = F[s.id]; return {
      order_id: s.id, customer: f.customer, phone: f.phone, address: f.address, city: f.city,
      time: f.slot, sheet_time: f.sheet_slot, time_edited: f.slot !== f.sheet_slot,
      eta: hm(s.arrive), planned_start: hm(s.start), planned_end: hm(s.end), late_min: s.delay > 0 ? s.delay : 0, emaar: !!f.emaar,
      installation_alert: instAlerts(s.id), note: withLadder(s.id, notes().order[s.id] || ""), lat: f.lat, lng: f.lng, map_pin: handPinUrl(f), est_min: Math.round(f.minutes || 0), scope: workLine(s.id)}; })};
}
/* A pin the planner picked on the map (or confirmed for this address) becomes the LOCATION line of the crew's WhatsApp
 * message, in place of the 3D sheet's pin (user, 19 Dec 2026). Only hand-set pins are sent: an address or city-centre
 * guess is not. OrderDispatch (dispatch_lib.details) reads this field from the plan JSON. */
const handPinUrl = f => f.loc_confidence === "manual" && f.lat != null && f.lng != null
  ? `https://www.google.com/maps/search/?api=1&query=${Math.round(f.lat * 1e6) / 1e6},${Math.round(f.lng * 1e6) / 1e6}` : "";
/* ---------------- the re-timed orders, as a list to send round (user, 17 Dec 2026) ----------------
 * "<Order ID> | current time --> requested new time": every order whose appointment is no longer the sheet's,
 * whether the planner moved it or a person typed a new time. Saved as a text file and copied too. */
function newTime(i){
  const was = F[i].sheet_slot, eta = state.eta && state.eta[i];
  if (!was) return null;
  if (eta){ const d = mins(eta) - mins(was); return d < 0 || d > FREE_LATE ? eta : null; }
  return F[i].slot && F[i].slot !== was ? F[i].slot : null;
}
const retimed = () => IDS.filter(newTime).sort((a, b) => newTime(a).localeCompare(newTime(b)) || a.localeCompare(b));
function exportRetimed(){
  const ids = retimed(); if (!ids.length) return;
  const text = ids.map(i => `${F[i].order_id} | ${F[i].sheet_slot} --> ${newTime(i)}`).join("\r\n");
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], {type: "text/plain"}));
  a.download = `rescheduled_${UI.date}_${UI.city.replace(/ /g, "")}.txt`; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 400);
  const said = `${ids.length} rescheduled order${ids.length > 1 ? "s" : ""} saved as a file`;
  if (navigator.clipboard) navigator.clipboard.writeText(text).then(() => toast(said + " and copied"), () => toast(said));
  else toast(said);
}
function payload(){
  return {date: UI.date, city: UI.city, teams: state.teams.filter(t => (state.assign[t.team] || []).length).map(teamPayload)};
}
function waText(t){
  const d = new Date(UI.date + "T00:00:00");
  const lines = [`*Installation schedule, ${d.toLocaleDateString("en-GB", {weekday: "short", day: "numeric", month: "short", year: "numeric"})}*`,
    // a crew picked from the list is already named "Team 3 Ikbal & Kaleem": don't repeat the people
    `*${t.name}*${t.members.length && !t.members.every(m => t.name.includes(m)) ? " (" + t.members.join(" & ") + ")" : ""}, leave ${t.leave}`];
  if (t.note) lines.push(`📝 ${t.note}`);
  t.orders.forEach(o => {
    lines.push("", `*${o.time}*  ${o.order_id}  ${o.customer}, ${o.address}${o.emaar ? ((F[o.order_id] || {}).maybe ? "  (EMAAR?)" : "  (EMAAR)") : ""}`);
    if (o.installation_alert.length){ lines.push(`   ⚠ *Installation alert*`); o.installation_alert.forEach(a => lines.push(`   • ${a}`)); }
    if (o.note) lines.push(`   📝 ${o.note}`);
  });
  return lines.join("\n");
}
// one line of what the job is: windows by kind, then the things that need kit or time
function workLine(id){
  const f = F[id] || {}, c = f.counts || {}, p = [];
  if (f.windows) p.push(`${f.windows} win`); else if (f.kind) p.push(f.kind);
  if (c.curt_2l) p.push(`${c.curt_2l}×2L`);
  if (c.curt_1l) p.push(`${c.curt_1l}×1L`);
  if (c.blinds) p.push(`${c.blinds} blind${c.blinds > 1 ? "s" : ""}`);
  if (c.pelmet) p.push(`pelmet ×${c.pelmet}`);
  if (c.flex) p.push(`bend rail ×${c.flex}`);
  if (f.motor || c.motor_windows) p.push(`motor ×${c.motor_windows || 1}`);
  if (c.remote) p.push(`remote ×${c.remote}`);
  if (f.scaffolding) p.push("scaffolding");
  if (c.h_over_tall) p.push(`TALL LADDER ×${c.h_over_tall}`);
  if (c.removal) p.push(`remove ×${c.removal}`);
  if (f.villa) p.push("villa");
  const m = Math.round(f.minutes || 0);
  p.push(`≈ ${m >= 60 ? Math.floor(m / 60) + " h " : ""}${m % 60 ? (m % 60) + " min" : ""}`.trim());
  return p.join(" · ");
}
const durText = m => `${m >= 60 ? Math.floor(m / 60) + " h " : ""}${m % 60 ? (m % 60) + " min" : ""}`.trim();
// the card's scope line; noDur leaves the time off for places that show it on a line of its own
function workLineHtml(id, noDur){
  const f = F[id] || {}, c = f.counts || {}, p = [];
  const tag = (cls, txt) => `<span class="kit ${cls}">${txt}</span>`;
  if (f.windows) p.push(`<span class="nwin">${f.windows} win</span>`); else if (f.kind) p.push(esc(f.kind));
  if (c.curt_2l) p.push(withBands(`${c.curt_2l}×2L`, c.width_2l));
  if (c.curt_1l) p.push(withBands(`${c.curt_1l}×1L`, c.width_1l));
  if (c.blinds) p.push(`${c.blinds} blind${c.blinds > 1 ? "s" : ""}`);
  if (f.motor || c.motor_windows) p.push(tag("motor", `motor ×${c.motor_windows || 1}${c.remote ? ` · remote ×${c.remote}` : ""}`));
  else if (c.remote) p.push(tag("motor", `remote ×${c.remote}`));
  if (c.pelmet) p.push(tag("pelmet", `pelmet ×${c.pelmet}`));
  if (c.flex) p.push(tag("bend", `bend rail ×${c.flex}`));
  if (f.scaffolding) p.push(tag("scaf", "scaffolding"));
  if (c.h_over_tall) p.push(tag("ladder", `🪜 tall ladder ×${c.h_over_tall}`));
  if (c.removal) p.push(`remove ×${c.removal}`);
  if (f.villa) p.push("villa");
  if (!noDur) p.push(`≈ ${durText(Math.round(f.minutes || 0))}`);
  return p.join(" · ");
}
// scope + time on site, for a Stage 2 map popup (user, 31 Dec 2026)
const popScope = id => `<div class="popscope">${workLineHtml(id, true)}<br>Duration <b>≈ ${durText(Math.round(F[id].minutes || 0))}</b></div>`;
const ACT_SHORT = {tookan: "Tookan", groups: "WA groups", messages: "WA schedule", checklist: "Checklists", permits: "Emaar permits", permitwa: "Permits → WA", pdf: "One-page PDF"};
function renderStage3(){
  const P = payload(), emaarN = P.teams.reduce((a, t) => a + t.orders.filter(o => o.emaar).length, 0);
  const q = queue();
  const edited = P.teams.flatMap(t => t.orders.filter(o => o.time_edited).map(o => ({t, o})));
  const late = P.teams.flatMap(t => t.orders.filter(o => o.late_min > 0).map(o => ({t, o})));
  const jobs = P.teams.reduce((a, t) => a + t.orders.length, 0);
  $("s3").innerHTML = `
    <div class="panel s3bar">
      <b>${P.teams.length} teams · ${jobs} jobs</b>
      ${q.length ? `<span class="chip bad" title="${esc(q.join(", "))}">${q.length} not on a team — left out</span>` : ""}
      ${edited.length ? `<span class="chip bad">${edited.length} time${edited.length > 1 ? "s" : ""} changed from the ${SRCN()} ↓</span>` : ""}
      <span class="acts">${ACTIONS.map(a => { const off = a.needs === "emaar" && !emaarN;
        return `<label class="act ${off ? "off" : ""}" title="${esc(a.title + ": " + a.about)}"><input type="checkbox" data-act="${a.id}" ${off ? "disabled" : ""} ${picked.has(a.id) ? "checked" : ""}> ${esc(ACT_SHORT[a.id] || a.title)}${a.needs === "emaar" ? ` (${emaarN})` : ""}</label>`; }).join("")}</span>
      <button class="btn small primary" id="stp-b-run" ${picked.size ? "" : "disabled"}>Run ${picked.size || ""}</button>
      <button class="btn small" id="stp-b-dl" title="Download plan (JSON)">⬇ JSON</button>
      <button class="btn small" id="stp-b-pdf" title="One A4 page: every team's jobs, times, addresses and scope">📄 One-page PDF</button>
      <button class="btn small primary" id="stp-b-publish" title="Save this plan as the final schedule and open Stage 4 (live tracking)">📌 Publish → Stage 4</button>
      <span class="muted" style="font-size:11.5px">Tookan runs for real (after your Apply); the other senders only preview. Publish saves the schedule for live tracking.</span>
    </div>
    <div class="s3teams">${P.teams.map(t => `<div class="tcard" style="--tc:${teamColor(t.team)}">
      <div class="th"><b>${esc(t.name)}</b>${t.members.length && !t.members.every(m => t.name.includes(m)) ? ` <span class="muted">${esc(t.members.join(" & "))}</span>` : t.members.length ? "" : ` <span class="muted">crew not named</span>`}
        <span class="lv">leave ${t.leave} · ${t.orders.length} job${t.orders.length === 1 ? "" : "s"} · <span class="nwin">${t.orders.reduce((a, o) => a + ((F[o.order_id] || {}).windows || 0), 0)} win</span> · ${(t.orders.reduce((a, o) => a + ((F[o.order_id] || {}).minutes || 0), 0) / 60).toFixed(1)} h</span></div>
      <input class="tnote" data-tnote="${t.team}" value="${esc(t.note)}" placeholder="Note for the team (goes on WhatsApp)">
      <ul class="tjobs">${t.orders.map(o => `<li class="${o.emaar ? ((F[o.order_id] || {}).maybe ? "emaar maybe" : "emaar") : ""} ${(F[o.order_id] || {}).kind === "ISR" ? "isr" : ""}">
        <span class="tt ${o.time_edited ? "ed" : ""}" title="${o.time_edited ? SRCN() + " " + o.sheet_time : SRCN() + " time"}"><input type="time" step="300" class="tin" value="${esc(o.time)}" data-time="${o.order_id}" aria-label="Start time of ${o.order_id}"></span>
        <span class="tj">${o.order_id} ${esc(o.customer)}</span>${o.emaar ? ((F[o.order_id] || {}).maybe ? `<span class="chip emaar maybe">E?</span>` : `<span class="chip emaar">E</span>`) : ""}${o.late_min ? `<span class="chip warn" title="expected to start ${o.late_min} min after the appointment">+${o.late_min}</span>` : ""}
        <div class="jd"><div class="ja">${esc(o.address)}</div><div class="jw">${workLineHtml(o.order_id)}</div></div>
        <input class="onote" data-onote="${o.order_id}" data-team="${t.team}" value="${esc(o.note)}" placeholder="Note (goes on WhatsApp)" aria-label="Note for ${o.order_id}"></li>`).join("")}</ul>
      <details><summary>WhatsApp preview</summary><pre class="wa" id="stp-wa-${t.team}">${esc(waText(t))}</pre></details>
    </div>`).join("")}</div>
    <div class="log" id="stp-log" ${picked.size ? "" : "hidden"} style="margin-top:8px">Tick what you want and press Run.</div>
    <div class="panel" id="stp-tk" hidden style="margin-top:8px"></div>
    <div class="panel timealert ${edited.length ? "on" : ""}" style="margin-top:8px">
      <b>${edited.length ? `⚠ ${edited.length} appointment time${edited.length > 1 ? "s were" : " was"} changed from the ${SRCN()}` : "✓ Every appointment time is the " + SRCN() + "'s"}</b>
      ${edited.length ? `<div>${edited.map(({t, o}) => `<span class="chip">${o.order_id} ${esc(o.customer)} · ${esc(t.name)} · sheet ${o.sheet_time} → <b style="color:var(--bad)">${o.time}</b></span>`).join(" ")}</div>
        <div class="muted" style="font-size:12px">The messages and Tookan use your time. Confirm it with the customer and update the ${SRCN()}.</div>` : ""}
      ${late.length ? `<div class="muted" style="font-size:12px;margin-top:4px">Expected to start after the appointment: ${late.map(({t, o}) => `${o.order_id} (${esc(t.name)}, +${o.late_min} min)`).join(", ")}.</div>` : ""}
    </div>`;
  tookan.restore($("tk"), UI.date, UI.city);
}
function runPreview(){
  const P = payload(), L = [];
  const emaar = P.teams.flatMap(t => t.orders.filter(o => o.emaar).map(o => ({t, o})));
  const hooks = window.STEPPER_HOOKS;                  // the app plugs its real senders in here
  for (const a of ACTIONS) if (picked.has(a.id)){
    L.push(`> ${a.title}`);
    if (a.id === "pdf") { L.push("  generating the one-page PDF…"); pdfOnePager(); L.push(""); continue; }
    if (a.id === "tookan") { L.push("  reading the day's tasks on Tookan (cloud) - the list is in the Tookan box below."); tookan.open(P, $("tk")); L.push(""); continue; }
    if (hooks && hooks[a.id]) { L.push("  calling the app hook…"); hooks[a.id](P); continue; }
    if (a.id === "tookan") P.teams.forEach(t => L.push(`  [preview] ${t.orders.length} task(s) for ${t.name}: ${t.orders.map(o => o.order_id + "@" + o.time).join(", ")}`));
    if (a.id === "groups") P.teams.forEach(t => L.push(`  [preview] create group "${t.name}"`));
    if (a.id === "messages") P.teams.forEach(t => L.push(`  [preview] post to "${t.name}":\n` + waText(t).split("\n").map(x => "      " + x).join("\n")));
    if (a.id === "checklist") P.teams.forEach(t => L.push(`  [preview] checklist PDFs for ${t.orders.map(o => o.order_id).join(", ")} → "${t.name}"`));
    if (a.id === "permits") emaar.forEach(({t, o}) => L.push(`  [preview] Emaar permit for ${o.order_id} (${o.customer}) at ${o.time}, crew ${t.members.join(" & ") || "NOT NAMED"}`));
    if (a.id === "permitwa") emaar.forEach(({t, o}) => L.push(`  [preview] permit ${o.order_id} → "${t.name}"`));
    L.push("");
  }
  const edited = P.teams.flatMap(t => t.orders.filter(o => o.time_edited));
  if (edited.length) L.push(`⚠ ${edited.length} time(s) differ from the ${SRCN()}: ${edited.map(o => `${o.order_id} ${o.sheet_time}→${o.time}`).join(", ")}. See the box at the bottom.`);
  $("log").hidden = false; $("log").textContent = L.join("\n");
}

/* ---------------- downloads: Excel (every stage) and the one-page PDF (end of Stage 3) ---------------- */
const kindOf = id => (F[id] || {}).kind === "ISR" ? "ISR" : (F[id] || {}).hold ? ((F[id] || {}).kind || "Odd time") : "";

function xlsxPlan(){
  const P = payload(), stops = [];
  P.teams.forEach(t => t.orders.forEach((o, i) => { const f = F[o.order_id] || {}; stops.push({
    "Team": t.name, "Crew": (t.members || []).join(" & "), "Leave": t.leave, "Stop": i + 1, "Order": o.order_id, "Type": kindOf(o.order_id) || "Installation",
    "Customer": o.customer, "Phone": o.phone || "", "City": o.city, "Address": o.address, "Appointment": o.time, [SRCN() + " time"]: o.sheet_time,
    "ETA": o.eta, "Planned start": o.planned_start, "Planned end": o.planned_end, "Late (min)": o.late_min || 0, "Windows": f.windows || 0, "Scope": o.scope,
    "Emaar": o.emaar ? "Yes" : "", "Scaffolding (>4 m)": f.scaffolding ? "Yes" : "", "Tall ladder (>3.5 m)": f.tall_ladder ? "Yes" : "",
    "Installation alert": (o.installation_alert || []).join(" | "), "Note": o.note || "", "Team note": t.note || ""}); }));
  const unassigned = queue().map(id => { const f = F[id] || {}; return {"Order": id, "Type": kindOf(id) || "Installation", "Customer": f.customer, "City": f.city,
    "Address": f.address, "Appointment": f.slot, "Windows": f.windows || 0, "Scope": workLine(id)}; });
  const teams = P.teams.map(t => { const r = simulate(state.assign[t.team] || []); return {"Team": t.name, "Crew": (t.members || []).join(" & "),
    "Jobs": t.orders.length, "Windows": r.windows, "Work hours": Number((r.work / 60).toFixed(1)), "Leave": t.leave, "Back": r.orders ? hm(r.home) : ""}; });
  const sheets = [{name: "Schedule", rows: stops}, {name: "Not on a team", rows: unassigned}, {name: "Teams", rows: teams}].filter(s => s.rows.length);
  if (!sheets.length){ toast("Nothing to export yet - no orders on this day.", ""); return; }
  downloadXlsx(`schedule_${UI.date}_${UI.city.replace(/ /g, "")}_stage${state.stage}.xlsx`, sheets)
    .catch(e => toast("Excel export failed: " + e.message, "bad"));
}

/* Scope column of the one-pager: counts of work (user, 19 Nov 26: "instead of count of blackout, blinds, sheer put count of 2L, 1L,
 * blinds, scaffolding etc"; Blackout / Sheer counts are never shown, user 6 Nov 26). Windows, N×2L, N×1L, blinds, bend rail, motor,
 * remote, batons, pull cord, tall ladder, scaffolding, ISR. Layer counts come from the order's scope string (workLine); the rest from
 * the installation alerts, with the scope string as the fallback. Returns [{t: text, warn: bool}].
 * The OrderDispatch skill has the same logic in scripts/build_onepager.py (scope()): change one, change both. */
function scopeParts(o){
  const f = F[o.order_id] || {}, sc = String(o.scope || ""), alerts = (o.installation_alert || []).map(String), parts = [];
  const num = (re, txt) => { const m = re.exec(txt); return m ? Number(m[1]) : 0; };
  let bend = 0, motor = 0, remote = 0, blinds = 0, pull = 0, baton = 0, express = false;
  alerts.forEach(a => { let m;
    if (/^(Blackout|Sheer)\s*:/i.test(a)) return;                          // replaced by the layer counts
    if ((m = /^Bend rail:\s*(\d+)/i.exec(a))) bend += +m[1];
    else if ((m = /^Motors?:\s*(\d+)/i.exec(a))) motor += +m[1];
    else if ((m = /^Remotes?:\s*(\d+)/i.exec(a))) remote += +m[1];
    else if ((m = /^Blinds[^:]*:\s*(\d+)/i.exec(a))) blinds += +m[1];
    else if ((m = /^Hand baton[^:]*:\s*(\d+)/i.exec(a))) baton += +m[1];
    else if ((m = /^Pull cord tracks?:\s*(\d+)/i.exec(a))) pull += +m[1];
    else if (/express/i.test(a)) express = true; });
  bend = bend || num(/bend rail ×(\d+)/i, sc); motor = motor || num(/motor ×(\d+)/i, sc); remote = remote || num(/remote ×(\d+)/i, sc);
  blinds = blinds || num(/(\d+) blinds?/i, sc);
  const win = num(/^\s*(\d+)\s*win/, sc), two = num(/(\d+)×2L/, sc), one = num(/(\d+)×1L/, sc), lad = num(/TALL LADDER ×(\d+)/i, sc) || (f.tall_ladder ? 1 : 0);
  const add = (t, warn) => parts.push({t, warn: !!warn});
  if (/\bISR\b/.test(sc) || f.kind === "ISR") add("ISR");
  if (win && /^\s*\d/.test(String(o.order_id))) add(`${win} win`);          // a bare window count on a visit / added job is the planner's placeholder
  if (two) add(`${two}×2L`); if (one) add(`${one}×1L`);
  if (blinds) add(`${blinds} blind${blinds === 1 ? "" : "s"}`);
  if (bend) add(`bend rail ×${bend}`); if (motor) add(`motor ×${motor}`); if (remote) add(`remote ×${remote}`);
  if (baton) add(`batons ×${baton}`); if (pull) add(`pull cord ×${pull}`);
  if (lad) add(`tall ladder ×${lad}`, true);
  if (/SCAFFOLD/i.test(sc) || f.scaffolding) add("scaffolding", true);
  if (express) add("2-day express");
  return parts;
}
const scopeHtml = o => scopeParts(o).map(p => p.warn ? `<span class="warn">${esc(p.t)}</span>` : esc(p.t)).join(", ");

/* The one-page PDF uses the browser's print engine like every other PDF in this app (see printSheet in
 * ui.js): it lays out Arabic customer names and addresses, which an embedded-font PDF library cannot
 * without shipping fonts. A script shrinks the type until everything fits ONE landscape A4 page, then
 * calls print(); the person picks "Save as PDF".
 * Layout (user, 19 Nov 26: "the pdf that goes on coordinator whatsapp group is good - I want that on the application one pager"):
 * the OrderDispatch skill's page - Team | Crew / leave | Order | Customer | Area | Time (3D sheet) | Scope | Notes, one row per job
 * grouped by team, Emaar tag under the order, red "no pin", a Watch line under the table. Keep it in step with
 * ~/.claude/skills/OrderDispatch/scripts/build_onepager.py, which makes the copy that goes to the Coordinators group. */
function pdfOnePager(){
  const P = payload();
  if (!P.teams.length){ toast("No team has any orders yet.", ""); return; }
  const d = new Date(UI.date + "T00:00:00"), jobs = P.teams.reduce((a, t) => a + t.orders.length, 0);
  const hmOnly = (s) => String(s || "").slice(0, 5);
  const pinned = (o) => { const f = F[o.order_id] || {}; return f.lat != null && !f.loc_unknown; };
  const row = (o, first, last, span, t) => {
    const f = F[o.order_id] || {}, est = o.est_min || 0, st = String(o.time || "").split(/\s*[-–]\s*/)[0].slice(0, 5) || hmOnly(o.planned_start);
    /* user, 14 Nov 26: the PDF shows the 3D-sheet time (or the time edited in the app), never the plan ETA; end = that start + the estimate */
    const endM = est && /^\d{1,2}:\d{2}$/.test(st) ? (Number(st.split(":")[0]) * 60 + Number(st.split(":")[1]) + est) : null,
      endS = endM == null ? "" : String(Math.floor(endM / 60)).padStart(2, "0") + ":" + String(endM % 60).padStart(2, "0");
    const notes = [esc(o.note || ""), pinned(o) ? "" : `<span class="np">no pin</span>`].filter(Boolean).join("; ");
    let label = t.name; t.members.forEach(m => { label = label.split(m).join(""); }); label = label.replace(/\s*&\s*/g, " ").replace(/[:+]/g, " ").replace(/\s{2,}/g, " ").trim() || t.name;
    const teamCells = first ? `<td class="tm" rowspan="${span}">${esc(label)}</td><td class="cr" rowspan="${span}">${esc(t.members.join(" & "))}<div class="lv">leave ${esc(t.leave)}</div></td>` : "";
    return `<tr class="${first ? "first" : ""}${last ? " last" : ""}">${teamCells}<td class="oid">${esc(o.order_id)}${o.emaar ? `<div class="em">[${f.maybe ? "Emaar?" : "Emaar"}]</div>` : ""}</td>
      <td>${esc(o.customer || "")}</td><td>${esc(o.address || "")}</td><td class="tc">${esc(st)}${endS ? " - " + esc(endS) : ""}</td><td class="sc">${scopeHtml(o)}</td><td>${notes}</td></tr>`; };
  const rows = P.teams.map(t => t.orders.map((o, i) => row(o, i === 0, i === t.orders.length - 1, t.orders.length, t)).join("")).join("");
  const all = P.teams.flatMap(t => t.orders), emaar = all.filter(o => o.emaar).map(o => o.order_id);
  const watch = [["No map pin", all.filter(o => !pinned(o)).map(o => o.order_id)],
    ["Phone not in +971 format", all.filter(o => o.phone && !String(o.phone).startsWith("+")).map(o => o.order_id)]].filter(([, ids]) => ids.length);
  const html = (`<!doctype html><html><head><meta charset="utf-8"><title>Schedule ${esc(UI.date)} ${esc(UI.city)}</title><style>
    @page{size:A4 landscape;margin:6mm}
    *{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}
    html,body{margin:0}
    body{font:11px/1.25 "Noto Sans","Segoe UI",-apple-system,Roboto,"Noto Sans Arabic",Arial,sans-serif;color:#111827;width:285mm}
    h1{font-size:1.6em;margin:0 0 2px}.sub{color:#374151;font-size:.8em;margin-bottom:5px}
    table{width:100%;border-collapse:collapse}
    th{background:#1f2937;color:#fff;text-align:left;font-size:.8em;padding:4px 5px;font-weight:700}
    td{padding:2px 5px;border-bottom:1px solid #d1d5db;vertical-align:middle;overflow-wrap:anywhere;font-size:.85em}
    tr.last td{border-bottom:1.5px solid #6b7280}
    td.tm,td.cr{background:#f3f4f6}td.tm{font-weight:700;width:5%}td.cr{width:11%}.lv{color:#374151}
    td.oid{font-weight:700;width:7%}.em{color:#b45309;font-weight:400}
    td.tc{font-weight:700;white-space:nowrap;width:9%}td.sc{width:14%}
    .warn{color:#b91c1c;font-weight:700}.np{color:#b91c1c}.watch{margin-top:5px;font-size:.8em;color:#374151}
    .pbar{margin:0 0 6px;font-size:14px}.pbar button{font-size:14px;padding:6px 14px;cursor:pointer}
    @media print{.pbar{display:none}}
  </style></head><body>
    <div class="pbar"><button onclick="window.print()">Print / Save as PDF</button></div>
    <h1>Installation schedule - ${esc(d.toLocaleDateString("en-GB", {weekday: "long", day: "numeric", month: "long", year: "numeric"}))} (${esc(UI.city)})</h1>
    <div class="sub">${P.teams.length} teams, ${jobs} orders. 2L / 1L = windows with two / one layer. Times = ${SRCN()} booking; end = start + estimate. Emaar: ${emaar.length ? esc(emaar.join(", ")) : "none"}.</div>
    <table id="g"><thead><tr><th>Team</th><th>Crew / leave</th><th>Order</th><th>Customer</th><th>Area</th><th>Time (${SRCN()})</th><th>Scope</th><th>Notes</th></tr></thead><tbody>${rows}</tbody></table>
    ${watch.length ? `<div class="watch">Watch: ${watch.map(([k, ids]) => esc(k + ": " + ids.join(", "))).join(" | ")}</div>` : ""}
    <script>
      var fs = 12, max = 190 * 3.7795; // 190 mm of usable height, in CSS px
      function fit(){ document.body.style.fontSize = fs + "px";
        if (document.documentElement.scrollHeight > max && fs > 4){ fs -= 0.25; fit(); } }
      fit();
    <\/script></body></html>`);
  /* 8 Dec 2026: the page used to be written into window.open("") and print itself. That blank tab shares the app's
   * process, so Chrome's print dialog froze the app (Stage 3 "Run" with the PDF ticked looked hung). Now it opens
   * as its own blob page with noopener and prints only when the Print button there is pressed. */
  const url = URL.createObjectURL(new Blob([html], {type: "text/html"}));
  const a = Object.assign(document.createElement("a"), {href: url, target: "_blank", rel: "noopener"});
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/* ---------------- map ---------------- */
let map = null, layer = null, tiles = null, fitKey = "";
function initMap(){
  if (!window.L){ $("map").innerHTML = `<div class="empty">The map needs an internet connection.</div>`; return; }
  map = L.map($("map"), {scrollWheelZoom: true});
  layer = L.layerGroup().addTo(map);
  map.setView(CITY_CENTRE[UI.city] || [25.1, 55.2], 10);
  map.on("click", e => { if (picking) setPin(picking, e.latlng.lat, e.latlng.lng); });
  englishBase().then(ok => { if (!ok) rasterBase(); });
}
// every place label is rewritten to its English (or Latin-script) name, so no Arabic appears on the map
async function englishBase(){
  try{
    if (!L.maplibreGL) return false;
    const st = await (await fetch("https://tiles.openfreemap.org/styles/liberty")).json();
    const EN = ["coalesce", ["get", "name:en"], ["get", "name_en"], ["get", "name:latin"], ""];
    st.layers.forEach(l => { const tf = l.layout && l.layout["text-field"]; if (tf && JSON.stringify(tf).includes("name")) l.layout["text-field"] = EN; });
    tiles = L.maplibreGL({style: st, attribution: "&copy; OpenFreeMap &copy; OpenMapTiles &copy; OpenStreetMap contributors"}).addTo(map);
    return true;
  }catch(e){ return false; }
}
function rasterBase(){
  let fails = 0;
  tiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {maxZoom: 19, attribution: "&copy; OpenStreetMap contributors (labels may include Arabic)"}).addTo(map);
  tiles.on("tileerror", () => { if (++fails === 6){ map.removeLayer(tiles); L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}", {maxZoom: 19, attribution: "Tiles &copy; Esri"}).addTo(map); } });
}
const plab = (id, start, extra) => `<b>${id}</b> · ${hm(start)} · ${F[id].windows}w${extra ? `<small>${extra}</small>` : ""}`;
const pinIcon = (text, color, cls, label) => L.divIcon({className: "", iconSize: [30, 30], iconAnchor: [15, 15],
  html: `<div class="pin ${cls || ""}" style="background:${color}">${esc(text)}${label ? `<span class="lab">${label}</span>` : ""}</div>`});
const legLabel = (a, b, text, color) => L.marker([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], {interactive: false,
  icon: L.divIcon({className: "", iconSize: null, html: `<div class="leg-label" style="border-color:${color}">${esc(text)}</div>`})}).addTo(layer);
const ll = id => F[id].lat != null && !F[id].loc_unknown ? [F[id].lat, F[id].lng] : null;
function fit(points, key, force){
  if (!map || !points.length) return;
  if (!force && key === fitKey) return;
  fitKey = key; map.invalidateSize(); map.fitBounds(L.latLngBounds(points).pad(0.18), {maxZoom: 13, animate: false});
}
function drawMap(force){
  if (!map) return;
  layer.clearLayers();
  const stage = state.stage, noPin = [];
  if (stage === 1){
    const id = curId(), pts = [];
    if (state.showRest) for (const i of queue()){ if (i !== id && ll(i)) L.marker(ll(i), {icon: pinIcon("·", "#9aa5b3", "grey")}).addTo(layer).bindPopup(`<b>${i}</b> ${esc(F[i].customer)}<br>${F[i].slot}`); }
    const cands = id ? candidates(id) : [], rankOf = {}; cands.forEach(c => rankOf[c.team] = c);
    for (const t of state.teams){
      const seq = state.assign[t.team] || []; if (!seq.length) continue;
      const last = seq[seq.length - 1], p = ll(last); if (!p){ noPin.push(last); continue; }
      const r = simulate(seq), c = rankOf[t.team], isHot = hot === t.team;
      L.marker(p, {icon: pinIcon(t.team, teamColor(t.team), (F[last].emaar ? (F[last].maybe ? "emaar maybe " : "emaar ") : "") + (isHot ? "hot" : ""), plab(last, r.stops[r.stops.length - 1].start, "free " + hm(r.free))), zIndexOffset: isHot ? 900 : 300}).addTo(layer)
        .bindPopup(`<b>${esc(t.name)}</b> · last order <b>${last}</b><br>${esc(F[last].customer)}<br>${esc(F[last].address)}<br>Appointment ${F[last].slot} · finishes ${hm(r.free)} · ${seq.length} job(s)`);
      if (id && ll(id) && c){
        const best = c.rank === 1;
        L.polyline([p, ll(id)], {color: teamColor(t.team), weight: best || isHot ? 5 : 2.5, opacity: best || isHot ? 0.95 : 0.5, dashArray: best ? null : "6 7"}).addTo(layer);
        legLabel(p, ll(id), `${c.st.travel}m${c.st.tnote === "location unknown" ? "?" : ""} · ${c.st.km}km`, teamColor(t.team));
      }
      if (p) pts.push({p, rank: c ? c.rank : 99});
    }
    if (id && ll(id)){ L.marker(ll(id), {icon: pinIcon("★", "#14202e", "cur" + (F[id].emaar ? " emaar" : ""), plab(id, mins(F[id].slot))), zIndexOffset: 1000}).addTo(layer)
      .bindPopup(`<b>${id}</b> ${esc(F[id].customer)}<br>${esc(F[id].address)}<br>Appointment ${F[id].slot}`); }
    // frame the city once (and on "Fit to view"); after that only pan, and only when the order in hand is off screen
    const focusPt = id && ll(id) ? ll(id) : null, allPts = pts.map(x => x.p).concat(focusPt ? [focusPt] : []);
    if (force || fitKey !== scopeKey() + "|1"){
      if (allPts.length) fit(allPts, scopeKey() + "|1", true); else { fitKey = scopeKey() + "|1"; map.setView(CITY_CENTRE[UI.city], 10); }
    } else if (state.autoZoom && focusPt && !map.getBounds().pad(-0.08).contains(focusPt)) map.panTo(focusPt, {animate: false});
  } else {
    const all = [];
    for (const t of state.teams){
      if (hiddenTeams.has(t.team)) continue;
      const seq = state.assign[t.team] || [], r = simulate(seq), lines = [[]]; let last = null;
      r.stops.forEach((s, i) => {
        if (!timeShown(s.id)){ lines.push([]); last = null; return; }
        const p = ll(s.id); if (!p){ noPin.push(s.id); return; }
        lines[lines.length - 1].push(p); all.push(p);
        if (last) legLabel(last, p, `${s.travel}m${s.tnote === "location unknown" ? "?" : ""} · ${s.km}km`, teamColor(t.team));
        last = p;
        L.marker(p, {icon: pinIcon(i + 1, teamColor(t.team), F[s.id].emaar ? (F[s.id].maybe ? "emaar maybe" : "emaar") : "", plab(s.id, s.start)), zIndexOffset: 400}).addTo(layer)
          .bindPopup(`<b>${esc(t.name)} · stop ${i + 1}</b><br><b>${s.id}</b> ${esc(F[s.id].customer)}<br>${esc(F[s.id].address)}<br>${F[s.id].slot} → ${hm(s.start)}–${hm(s.end)}${popScope(s.id)}
            <select data-move="${s.id}"><option value="">Move to team…</option>${state.teams.filter(x => x.team !== t.team).map(x => `<option value="${x.team}">${esc(x.name)}</option>`).join("")}<option value="un">Take off the schedule</option></select>`);
      });
      lines.filter(l => l.length > 1).forEach(l => L.polyline(l, {color: teamColor(t.team), weight: 4, opacity: .85}).addTo(layer));
    }
    for (const i of queue()) if (ll(i) && timeShown(i)) { L.marker(ll(i), {icon: pinIcon("?", "#fff", "grey")}).addTo(layer).bindPopup(`<b>${i}</b> ${esc(F[i].customer)}<br>${esc(F[i].address)}<br>${F[i].slot} · not on a team${popScope(i)}`); all.push(ll(i)); }
    fit(all, scopeKey() + "|s2|" + state.teams.length + "|" + [...hiddenTeams].join(",") + "|" + [...timeSel].sort().join(","), !!force);
  }
  const unknown = IDS.filter(i => F[i].loc_unknown);
  $("map-nopin").innerHTML = unknown.length ? `<b style="color:var(--bad)">Unknown location (${unknown.length}):</b> ${unknown.map(i => `<span class="chip">${esc(i)} ${esc(F[i].customer)} <button class="lnk" data-pickpin="${esc(i)}">📍 pick on map</button></span>`).join(" ")}` : "";
}
const hiddenTeams = new Set();
/* Stage 2 map, filter by scheduled (appointment) time (user, 17 Dec 2026). Nothing picked = every time.
 * A view of the map only: the plan, the cards and the shared copy are not touched. */
const timeSel = new Set();
const timeKey = id => F[id].slot || "";                       // "" = no time on the order
const timeShown = id => !timeSel.size || timeSel.has(timeKey(id));
// the orders the map can show: on a team that is ticked, or not on a team
const mapIds = () => state.teams.filter(t => !hiddenTeams.has(t.team)).flatMap(t => (state.assign[t.team] || []).filter(i => F[i])).concat(queue());
function timeChips(){
  const n = {}; mapIds().forEach(i => { n[timeKey(i)] = (n[timeKey(i)] || 0) + 1; });
  [...timeSel].forEach(t => { if (!(t in n)) timeSel.delete(t); });          // that time is gone from the plan
  const chip = (v, label, on) => `<button class="tchip ${on ? "on" : ""}" data-mtime="${esc(v)}" aria-pressed="${on}">${label}</button>`;
  return `<span class="mtimes"><b>Time</b>${chip("all", "All", !timeSel.size)}${Object.keys(n).sort().map(t => chip(t, `${esc(t || "no time")} <small>${n[t]}</small>`, timeSel.has(t))).join("")}</span>`;
}

function renderMapBar(){
  if (picking && F[picking]){
    $("mapbar").innerHTML = `<b class="pickbar">📍 Click the map where <u>${esc(picking)}</u> ${esc(F[picking].customer)} is</b> <span class="muted" style="font-size:11.5px">${esc(F[picking].address || "")}</span> <button class="btn small" id="stp-b-pickcancel">Cancel</button>`;
    return;
  }
  setTimeout(() => { const a = $("maptoggleall"); if (a) a.indeterminate = state.teams.some(t => hiddenTeams.has(t.team)) && !state.teams.every(t => hiddenTeams.has(t.team)); }, 0);
  if (state.stage === 1){
    $("mapbar").innerHTML = `<b style="color:var(--ink)">Latest order of each team</b>
      <label title="Pans to the order you click if it is off screen. It never changes your zoom."><input type="checkbox" id="stp-autozoom" ${state.autoZoom ? "checked" : ""}>follow the order in hand</label>
      <label><input type="checkbox" id="stp-showrest" ${state.showRest ? "checked" : ""}>show orders still to place</label>
      <button class="btn small" id="stp-b-fit">Fit ${esc(UI.city)}</button>`;
  } else {
    // one box to show or hide every team on the map (user, 25 Oct 2026); half-ticked when some are hidden
    const allOn = !state.teams.some(t => hiddenTeams.has(t.team));
    $("mapbar").innerHTML = `<label class="allteams"><input type="checkbox" id="stp-maptoggleall" ${allOn ? "checked" : ""}><b>All teams</b></label>` +
      state.teams.map(t => `<label><input type="checkbox" data-maptoggle="${t.team}" ${hiddenTeams.has(t.team) ? "" : "checked"}><span class="sw" style="background:${teamColor(t.team)}"></span>${esc(t.name)}</label>`).join("") +
      `<button class="btn small" id="stp-b-fit">Fit ${esc(UI.city)}</button>` + timeChips();
  }
}

/* ---------------- header (date, city), add-order panel, map/table splitter ---------------- */
function renderHeader(){
  const d = $("dateSel"); if (d && d.value !== UI.date) d.value = UI.date;
  const cnt = c => Object.values(DAY.facts).filter(f => f.city === c).length;
  $("citySeg").innerHTML = ["Dubai", "Abu Dhabi"].map(c => `<button class="${c === UI.city ? "on" : ""}" data-setcity="${c}">${c} <span class="n2">${cnt(c)}</span></button>`).join("");
  const cur = srcOf();
  $("srcSeg").innerHTML = SOURCES.map(x => {
    const armed = srcArmed === x.id;
    return `<button class="${x.id === cur ? "on" : ""}${armed ? " armed" : ""}" data-setsrc="${x.id}" title="${esc(x.tip)}">${armed ? "Click again: start this plan again from " + esc(x.label) : esc(x.label)}</button>`; }).join("") +
    (isK(cur) ? `<button class="lnk" data-ksync="1" title="Read Korners again for this day">↻ Korners${DAY.k_err ? " ⚠" : ""}</button>` : "");
}
/* Switching the source of a day that already has a plan starts that plan again from the new source (two
 * presses, like Start again). The plan as it was is saved as a version first, so History can bring it back. */
let srcArmed = null, srcTimer = null;
async function switchSource(src){
  if (!SOURCES.some(x => x.id === src)) return;
  srcArmed = null; clearTimeout(srcTimer);
  haltPlay(); caption = "";
  await sync.flush();
  const from = srcOf();
  try { await rpc("fn_stepper_save_version", {p_day: UI.date, p_city: UI.city, p_label: `Before switching from ${SOURCES.find(x => x.id === from).label} to ${SOURCES.find(x => x.id === src).label}`}); } catch (e) { /* no saved plan yet: nothing to keep */ }
  UI.source = src; saveUI();
  try { await loadDay(UI.date, src); } catch (e) { toast((e && e.message) || "Could not load that day", "bad"); return; }
  DAY = DAYS[dk(UI.date, src)]; T = {}; KM = {}; DIFF = null;
  state = {added: [], extra: {}, removed: [], source: src}; buildF();
  state = fresh(undefined, src); buildF(); applyTimes();
  hiddenTeams.clear(); timeSel.clear(); hot = null; fitKey = ""; resetArmed = false;
  save(`Schedule source: ${SOURCES.find(x => x.id === src).label} (plan started again)`);
  paint();
}
function clickSource(src){
  if (src === srcOf()) return;
  const busy = Object.values(state.assign || {}).some(a => a.length) || (state.history || []).length;
  if (!busy || srcArmed === src){ switchSource(src); return; }
  // user, 7 Dec 2026: the orange label alone was missed - say what the second click does, and wait longer
  srcArmed = src; clearTimeout(srcTimer); srcTimer = setTimeout(() => { srcArmed = null; renderHeader(); }, 10000); renderHeader();
  toast(`Click "${SOURCES.find(x => x.id === src).label}" again to switch. This day already has a plan: it will start again from that source (the current plan is kept in History).`);
}
/* Korners first asks korners-sync to read Korners for that date (it signs in with the server's secrets), then
 * reads the stored copy. If the read fails the stored copy is still used, and the header says so. */
async function kornersSync(date){
  try {
    const r = await authedFetch(SB_URL + "/functions/v1/korners-sync", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({from: date, to: date})});
    const j = await r.json().catch(() => ({}));
    return r.ok ? "" : (j.error || ("Korners refresh failed (" + r.status + ")"));
  } catch (e) { return (e && e.message) || "Korners refresh failed"; }
}
async function loadDay(date, src){
  src = src || "3d";
  const key = dk(date, src);
  if (DAYS[key]) return DAYS[key];
  loading(true, "Loading the " + SRCN(src) + " for " + date + "…");
  try {
    const kErr = isK(src) ? await kornersSync(date) : "";
    const raw = await rpc(isK(src) ? "fn_sched_day_raw_korners" : "fn_sched_day_raw", {p_date: date});
    const day = buildDay(raw || {}, R);
    day.src = isK(src) ? "k" : "3d";
    day.kteams = (raw && raw.teams) || [];
    day.k_err = kErr;
    if (kErr) toast("Korners could not be read just now: " + kErr + (day.synced_at ? " Showing the copy from " + String(day.synced_at).slice(0, 16).replace("T", " ") + " UTC." : ""), "bad");
    const ids = [...new Set(Object.values(day.facts).concat(Object.values(day.held)).map(f => f.order_id))];
    day.inst = {};
    if (ids.length){
      const rows = await api(`/rest/v1/order_install_alerts?select=order_id,lines&order_id=in.(${ids.map(encodeURIComponent).join(",")})`) || [];
      rows.forEach(r => { day.inst[r.order_id] = r.lines || []; });
      Object.values(day.held).forEach(h => { if (day.inst[h.order_id] && h.key !== h.order_id) day.inst[h.key] = day.inst[h.order_id]; });
    }
    day.date_label = new Date(date + "T00:00:00").toLocaleDateString("en-GB", {weekday: "short", day: "2-digit", month: "short", year: "numeric"});
    DAYS[key] = day;
    // tall-motor / tall-window-without-scaffolding orders get "Follow up accounts" in the PO module;
    // the 10-minute cron does it too, this just makes it immediate. A failure must never block planning.
    rpc("fn_auto_accounts_followups", {}).catch(() => {});
    return day;
  } finally { loading(false); }
}
async function switchDate(date){
  if (!date) return;
  haltPlay(); caption = "";
  await sync.flush();
  UI.date = date; saveUI();
  try { await loadDay(date, planSrc()); } catch (e) { toast((e && e.message) || "Could not load that day", "bad"); return; }
  enterScope(); paint();
}
const addDays = (d, n) => { const x = new Date(d + "T00:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
function openAdd(){
  const held = Object.values(DAY.held).filter(h => h.city === UI.city && !state.added.includes(h.key));
  $("addbody").innerHTML = `
    <h2 style="margin:0 0 6px">Add an order to ${esc(UI.city)}</h2>
    <h3>From the held list (ISR / odd time)</h3>
    ${held.length ? held.map(h => `<div class="heldrow"><div><b>${esc(h.order_id)}</b> <span class="chip warn">${esc(h.entry_type === "issue_resolution" ? "ISR" : "odd time")}</span> ${esc(h.customer)} · sheet ${esc(h.slot)} · ${h.minutes} min${isrInfoF(h)}
        <div class="muted" style="font-size:12px">${esc(h.address)}</div></div><button class="btn small" data-addheld="${esc(h.key)}">Add</button></div>`).join("") : `<div class="muted">Nothing held back for ${esc(UI.city)} on this date.</div>`}
    <h3>A new order</h3>
    <div class="formgrid">
      <label>Order no.<input id="stp-na-id" placeholder="e.g. 79500"></label><label>Customer<input id="stp-na-cust"></label>
      <label class="wide">Address<input id="stp-na-addr"></label>
      <label>Start<input id="stp-na-slot" type="time" value="10:00"></label><label>Minutes on site<input id="stp-na-min" type="number" min="5" value="60"></label>
      <label>Windows<input id="stp-na-win" type="number" min="0" value="1"></label><label class="chk"><input id="stp-na-emaar" type="checkbox"> Emaar</label>
      <label>Latitude (optional)<input id="stp-na-lat" placeholder="25.20"></label><label>Longitude (optional)<input id="stp-na-lng" placeholder="55.27"></label>
    </div>
    <div class="muted" style="font-size:12px">Without a pin the order sits at the ${esc(UI.city)} centre, so drive times are rough until you give coordinates.</div>
    <div style="margin-top:8px;display:flex;gap:8px;align-items:center"><button class="btn primary" id="stp-b-addmanual">Add order</button><button class="btn" id="stp-b-addclose">Close</button><span id="stp-na-msg" style="color:var(--bad)"></span></div>`;
  $("addpanel").hidden = false;
}
const closeAdd = () => { $("addpanel").hidden = true; };
function setSplit(v, persist){
  UI.split = Math.max(20, Math.min(75, v)); $("main").style.setProperty("--mapw", UI.split + "%");
  if (map) map.invalidateSize(); if (persist) saveUI();
}
function wireSplit(){
  const sp = $("split"); let drag = false;
  sp.addEventListener("pointerdown", e => { drag = true; sp.setPointerCapture(e.pointerId); e.preventDefault(); });
  sp.addEventListener("pointermove", e => { if (!drag) return; const r = $("main").getBoundingClientRect(); setSplit((e.clientX - r.left) / r.width * 100, false); });
  sp.addEventListener("pointerup", () => { if (drag){ drag = false; saveUI(); } });
  sp.addEventListener("dblclick", () => setSplit(42, true));
  sp.addEventListener("keydown", e => { if (e.key === "ArrowLeft") setSplit(UI.split - 3, true); if (e.key === "ArrowRight") setSplit(UI.split + 3, true); });
}

/* ---------------- "Check the 3D sheet again": what differs, with a button per order (user, 10 Nov 2026) ----------------
 * The sheet is read again and compared with the plan, three ways:
 *   time    - the appointment on the sheet is not the plan's time. The plan keeps its time until the user
 *             picks: "Use 3D time" or "Keep plan time" (nothing changes silently any more).
 *   gone    - on the plan, no longer on the sheet. Kept on the plan (state.sheetGone) and flagged, until
 *             "Remove from plan" or "Keep on plan".
 *   fresh   - on the sheet, not on the plan: new orders (already waiting under Not on a team), held ISR /
 *             odd-time rows, orders removed here, and hand-made orders the sheet now carries. */
let DIFF = null;
function factSnap(f){ const g = clone(f); g.slot = f.sheet_slot || f.slot; ["kind_base", "minutes_base", "emaar_auto", "maybe", "gone3d", "manual", "loc_unknown", "loc_doubt", "loc_mismatch"].forEach(k => delete g[k]); return g; }
async function checkSheet(){
  await sync.flush();
  const before = {}; IDS.forEach(i => { before[i] = clone(F[i]); });
  delete DAYS[dk(UI.date, srcOf())];
  try { await loadDay(UI.date, srcOf()); } catch (e) { toast((e && e.message) || ("Could not read the " + SRCN()), "bad"); return; }
  DAY = DAYS[dk(UI.date, srcOf())];
  const sheetIds = new Set(Object.keys(DAY.facts).filter(i => DAY.facts[i].city === UI.city));
  const heldKeys = new Set(Object.keys(DAY.held));
  const D = {at: new Date(), time: [], gone: [], fresh: [], manual: []};
  state.sheetGone = state.sheetGone || {};
  for (const i of Object.keys(before)){
    const f = before[i];
    if (f.manual){ if (sheetIds.has(i)) D.manual.push(i); continue; }
    if (f.gone3d){ if (sheetIds.has(i) || heldKeys.has(i)) delete state.sheetGone[i]; else D.gone.push(i); continue; }
    const still = f.hold ? heldKeys.has(i) : sheetIds.has(i);
    if (!still){ state.sheetGone[i] = factSnap(f); D.gone.push(i); continue; }
    const nf = f.hold ? DAY.held[i] : DAY.facts[i];
    if (nf && nf.slot && f.slot && nf.slot !== f.slot){
      if (!state.times[i]) state.times[i] = f.slot;     // keep the plan's time until the user picks
      D.time.push({id: i, sheet: nf.slot, plan: f.slot});
    }
  }
  for (const i of sheetIds) if (!before[i] && !state.removed.includes(i)) D.fresh.push(i);
  DIFF = D; T = {}; KM = {};
  buildF(); applyTimes();
  const n = D.time.length + D.gone.length + D.fresh.length + D.manual.length;
  save(n ? `Checked the ${SRCN()}: ${D.time.length} time difference(s), ${D.gone.length} not on it any more, ${D.fresh.length} new on it` : `Checked the ${SRCN()}: it agrees with the plan`);
  paint();
}
const dfRow = (id, body, btns) => `<div class="dfr"><span><b>${esc(id)}</b> ${body}</span><span class="dfb">${btns}</span></div>`;
function renderDiff(){
  const box = $("diff"); if (!box) return;
  if (!DIFF){ box.innerHTML = ""; return; }
  const D = DIFF, cust = i => esc((F[i] || DAY.facts[i] || DAY.held[i] || {}).customer || "");
  const teamOfId = i => { const t = Object.keys(state.assign).find(t => state.assign[t].includes(i)); return t ? tname(t) : "not on a team"; };
  const held = Object.values(DAY.held).filter(h => h.city === UI.city && !state.added.includes(h.key));
  const gone = state.removed.map(i => DAY.facts[i] || DAY.held[i]).filter(f => f && f.city === UI.city);
  const n = D.time.length + D.gone.length + D.fresh.length + D.manual.length + held.length + gone.length;
  box.innerHTML = `<div class="panel diffp">
    <div class="spread"><b>${SRCN()} check · ${D.at.toLocaleTimeString("en-GB", {hour: "2-digit", minute: "2-digit"})}</b>
      <span><button class="lnk" data-refresh="1">↻ check again</button> <button class="lnk" data-diffclose="1" title="Hide">✕</button></span></div>
    ${!n ? `<div class="good">✓ The plan and the ${SRCN()} agree: same orders, same times.</div>` : ""}
    ${D.time.length ? `<h4>Time differs (${D.time.length}) <button class="btn small" data-dall="time">Use the ${SRCN()} time for all</button></h4>
      ${D.time.map(d => dfRow(d.id, `${cust(d.id)} · ${SRCN()} <b>${esc(d.sheet)}</b> · plan <b>${esc(d.plan)}</b>`,
        `<button class="btn small primary" data-dsheet="${esc(d.id)}">Use ${SRCN()} time ${esc(d.sheet)}</button><button class="btn small" data-dkeep="${esc(d.id)}">Keep plan time ${esc(d.plan)}</button>`)).join("")}` : ""}
    ${D.gone.length ? `<h4>On the plan, not on the ${SRCN()} (${D.gone.length})</h4>
      ${D.gone.map(i => dfRow(i, `${cust(i)} · ${esc(teamOfId(i))}`,
        `<button class="btn small danger" data-dgonerm="${esc(i)}">Remove from plan</button><button class="btn small" data-dgonekeep="${esc(i)}">Keep on plan</button>`)).join("")}` : ""}
    ${D.manual.length ? `<h4>Added by hand, now on the ${SRCN()} (${D.manual.length})</h4>
      ${D.manual.map(i => dfRow(i, cust(i), `<button class="btn small primary" data-dmanual="${esc(i)}">Use the ${SRCN()}'s row</button>`)).join("")}` : ""}
    ${D.fresh.length || held.length || gone.length ? `<h4>On the ${SRCN()}, not on the plan (${D.fresh.length + held.length + gone.length})</h4>
      ${D.fresh.map(i => dfRow(i, `${cust(i)} · new on the sheet, ${esc(DAY.facts[i].slot || "")} - waiting under Not on a team`,
        `<button class="btn small" data-dfreshok="${esc(i)}">OK, plan it</button><button class="btn small" data-dfreshrm="${esc(i)}">Don't plan it</button>`)).join("")}
      ${held.map(h => dfRow(h.order_id, `${esc(h.customer)} · ${esc(h.kind || "held")} ${esc(h.slot || "")}`, `<button class="btn small primary" data-addheld="${esc(h.key)}">+ Add to plan</button>`)).join("")}
      ${gone.map(f => dfRow(f.order_id, `${esc(f.customer)} · removed from this plan earlier`, `<button class="btn small primary" data-restore="${esc(f.order_id)}">Restore</button>`)).join("")}` : ""}
  </div>`;
}
function diffDrop(kind, id){ if (!DIFF) return; if (kind === "time") DIFF.time = DIFF.time.filter(d => d.id !== id); else DIFF[kind] = DIFF[kind].filter(i => i !== id); }
function diffClick(b){
  const d = b.dataset;
  if (d.diffclose){ DIFF = null; renderDiff(); return true; }
  if (d.dsheet){ const r = DIFF.time.find(x => x.id === d.dsheet); delete state.times[d.dsheet]; delete (state.planFrom || {})[d.dsheet]; diffDrop("time", d.dsheet); applyTimes();
    save(`${d.dsheet} time synced to the ${SRCN()}${r ? " (" + r.plan + " → " + r.sheet + ")" : ""}`); paint(); return true; }
  if (d.dkeep){ const r = DIFF.time.find(x => x.id === d.dkeep); diffDrop("time", d.dkeep);
    save(`${d.dkeep} keeps the plan time${r ? " " + r.plan + " (" + SRCN() + " says " + r.sheet + ")" : ""}`); paint(); return true; }
  if (d.dall === "time"){ DIFF.time.forEach(r => { delete state.times[r.id]; delete (state.planFrom || {})[r.id]; }); const n = DIFF.time.length; DIFF.time = []; applyTimes();
    save(`${n} time(s) synced to the ${SRCN()}`); paint(); return true; }
  if (d.dgonerm){ diffDrop("gone", d.dgonerm); removeOrder(d.dgonerm); return true; }
  if (d.dgonekeep){ const i = d.dgonekeep; if (state.sheetGone && state.sheetGone[i]){ state.extra[i] = state.sheetGone[i]; delete state.sheetGone[i]; }
    diffDrop("gone", i); buildF(); applyTimes(); save(`${i} kept on the plan although it is not on the ${SRCN()}`); paint(); return true; }
  if (d.dmanual){ delete state.extra[d.dmanual]; diffDrop("manual", d.dmanual); buildF(); applyTimes(); save(`${d.dmanual} now follows the ${SRCN()}'s row`); paint(); return true; }
  if (d.dfreshok){ diffDrop("fresh", d.dfreshok); state.cur = d.dfreshok; renderDiff(); return true; }
  if (d.dfreshrm){ diffDrop("fresh", d.dfreshrm); removeOrder(d.dfreshrm); return true; }
  return false;
}

/* ---------------- main ---------------- */
// everything the 3D sheet has for this date + city that the plan does not: held ISR / odd-time rows and
// orders removed here. One click puts it back; it then waits under "Not on a team" / in the table.
function renderRibbon(){
  const rb = $("ribbon"); if (!rb) return;
  const held = Object.values(DAY.held).filter(h => h.city === UI.city && !state.added.includes(h.key || h.order_id));
  const gone = state.removed.map(i => DAY.facts[i] || DAY.held[i]).filter(f => f && f.city === UI.city);
  const canRefresh = typeof loadDay === "function";
  if (!held.length && !gone.length){
    rb.innerHTML = `<span class="rbt">✓ Every ${esc(UI.city)} order on the ${SRCN()} for this day is in the plan.</span>${canRefresh ? ` <button class="lnk" data-refresh="1">↻ Check the ${SRCN()} again</button>` : ""}`;
    return;
  }
  const item = (f, act, key, kind) => `<span class="rbi" title="${esc((f.address || "") + (f.note ? " — " + f.note : ""))}"><b>${esc(f.order_id)}</b> <span class="muted">${esc(kind)} · sheet ${esc(f.slot || "—")}</span> ${esc(f.customer)} <button class="btn small" ${act}="${esc(key)}">+ Add</button></span>`;
  rb.innerHTML = `<span class="rbt">On the ${SRCN()}, not in this plan (${held.length + gone.length}):</span>` +
    held.map(h => item(h, "data-addheld", h.key || h.order_id, h.kind || "held")).join("") +
    gone.map(f => item(f, "data-restore", f.order_id, "removed here")).join("") +
    (canRefresh ? ` <button class="lnk" data-refresh="1">↻ Check the ${SRCN()} again</button>` : "");
}
/* Stage 4 ISR list (13 Nov 2026, user): the same list as Installation > ISR, this city only, under the
 * live teams. Its own element, made once per day + city, so the 20-second live repaint never touches it. */
let s4IsrKey = "";
function renderStage4Isr(){
  const host = $("s4isr"); if (!host) return;
  const k = UI.date + "|" + UI.city;
  if (s4IsrKey === k && host.firstChild){ return; }
  s4IsrKey = k; host.innerHTML = "";
  host.appendChild(isrBoard({city: UI.city, title: `ISR · issue resolution · ${UI.city}`}));
}
function renderStage4(){
  renderStage4Isr();
  live.render({root: ROOT, day: UI.date, city: UI.city, payload,
    held: () => Object.values(DAY.held).filter(h => h.city === UI.city),
    active: () => !!state && state.stage === 4 && /^#\/stepper/.test(location.hash)});
}
async function publishAndOpen(){
  try { const r = await live.publish(payload()); toast(`Published: ${r && r.new || 0} new, ${r && r.updated || 0} refreshed`); go(4); }
  catch (e) { toast((e && e.message) || "Could not publish the schedule", "bad"); }
}
function paint(){
  ROOT.dataset.stage = state.stage;
  ROOT.querySelectorAll(".steps button").forEach(b => b.classList.toggle("on", Number(b.dataset.stage) === state.stage));
  const heldN = Object.values(DAY.held).filter(h => h.city === UI.city && !state.added.includes(h.key)).length;
  $("sub").textContent = `${DAY.date_label} · ${UI.city} · ${IDS.length} orders · ${heldN} ISR / odd-time held back · leave ${BASE.name} from ${BASE.depart_earliest}` +
    (isK(srcOf()) ? ` · Korners${DAY.synced_at ? " read " + new Date(DAY.synced_at).toLocaleTimeString("en-GB", {hour: "2-digit", minute: "2-digit"}) : ""}${DAY.k_err ? " (refresh failed: " + DAY.k_err + ")" : ""}` : "");
  renderHeader();
  renderRibbon();
  renderDiff();
  renderMapBar();
  if (state.stage === 1) renderStage1();
  if (state.stage === 2) renderStage2();
  if (state.stage === 3) renderStage3();
  if (state.stage === 4) renderStage4(); else live.stop();
  drawMap();
  if (map) setTimeout(() => map.invalidateSize(), 0);
  enrich();
}

/* ---------------- locations and history, fetched after the screen is up (17 Dec 2026) ----------------
 * The day opens at once; then fn_stepper_locations says what is known about each address, addresses nobody
 * has read yet go to geocode-address (a few at a time, once ever), and fn_stepper_order_history says who
 * was there before. The screen is redrawn as answers arrive, never while somebody is typing. */
const LOC = {};                      // locKey(order) -> signals
const GEO_TRIED = new Set();         // addresses already sent for reading in this session
let enriching = false, laterT = null, finding = "", enrichFailedAt = 0;
function repaintSoon(){
  if (!ROOT || !ROOT.isConnected || !state) return;
  const a = document.activeElement;
  if (ROOT.querySelector(".dragging") || (a && ROOT.contains(a) && a.matches("input:not([type=checkbox]),textarea,select"))){
    clearTimeout(laterT); laterT = setTimeout(repaintSoon, 1500); return; }
  paint();
}
function rebuild(){ T = {}; KM = {}; buildF(); applyTimes(); repaintSoon(); }
const dayFacts = () => Object.values(F).concat(Object.values(DAY.held)).filter(f => f.city === UI.city);
const locItem = f => ({key: locKey(f), order_id: f.order_id, address: f.address || "", city: f.city});
async function askLocations(items){
  const r = await rpc("fn_stepper_locations", {p_items: items}) || {};
  items.forEach(i => { LOC[i.key] = r[i.key] || {}; });
}
async function enrich(){
  if (enriching || !DAY || !state || Date.now() - enrichFailedAt < 60000) return;
  const facts = dayFacts(), need = facts.filter(f => !LOC[locKey(f)]).map(locItem);
  const orders = [...new Set(facts.map(f => f.order_id))], date = UI.date;
  if (!need.length && orders.every(o => o in hist.HIST)) return;
  enriching = true;
  try {
    const [, gotHist] = await Promise.all([need.length ? askLocations(need) : null, hist.loadHistory(orders, date)]);
    if (need.length || gotHist) rebuild();
    // read the addresses nobody has read yet
    let todo = dayFacts().map(locItem).filter(i => LOC[i.key] && !LOC[i.key].found && !GEO_TRIED.has(i.key) &&
      i.address.trim().length > 3 && !/^not captured/i.test(i.address.trim()));
    todo.forEach(i => GEO_TRIED.add(i.key));
    for (let round = 0; todo.length && round < 15; round++){
      finding = `📍 reading ${todo.length} address${todo.length > 1 ? "es" : ""}…`; showFinding();
      const res = await authedFetch(SB_URL + "/functions/v1/geocode-address", {method: "POST", headers: {"Content-Type": "application/json"},
        body: JSON.stringify({items: todo.map(i => ({address: i.address, city: i.city}))})});
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || ("Could not read the addresses (" + res.status + ")"));
      await askLocations(todo);
      rebuild();
      todo = todo.filter(i => !LOC[i.key].found);
      if (!j.left && !j.failed) break;
      if (j.failed && j.failed === j.asked) break;            // the reader is failing: stop, try next time
    }
  } catch (e) { enrichFailedAt = Date.now(); toast((e && e.message) || "Could not check the locations", "bad"); }
  finally { enriching = false; finding = ""; showFinding(); }
}
function showFinding(){ const x = $("finding"); if (x) x.textContent = finding; }

/* ---------------- history panel ---------------- */
let histOpen = null, histSlack = null;
function drawHistory(){
  const box = $("histpanel"); if (!box) return;
  if (!histOpen){ box.hidden = true; return; }
  const f = dayFacts().find(x => x.order_id === histOpen) || {};
  const typed = ($("hist-reason") || {}).value || "";
  $("histbody").innerHTML = hist.panelHtml(histOpen, f, UI.date, histSlack);
  if (typed) $("hist-reason").value = typed;
  box.hidden = false;
}
async function openHistory(order){
  histOpen = order; histSlack = null; const r = $("hist-reason"); if (r) r.value = "";
  drawHistory();
  try { if (await hist.loadHistory([order], UI.date)) drawHistory(); } catch (e) { toast((e && e.message) || "Could not load the history", "bad"); }
  const s = await hist.slackThread(order);
  if (histOpen === order){ histSlack = s; drawHistory(); }
}
async function markVisit(verdict){
  const order = histOpen; if (!order) return;
  const reason = ($("hist-reason").value || "").trim();
  const label = {isr: "issue resolution (ISR)", return_visit: "return visit", new: "new installation"}[verdict];
  try {
    await rpc("fn_isr_review_save", {p_order: order, p_date: UI.date, p_verdict: verdict,
      p_reason: reason || `Marked as ${label} in the step scheduler`, p_evidence: {from: "stepper", signs: hist.signs(order)}, p_source: "stepper"});
  } catch (e) { toast((e && e.message) || "Could not save", "bad"); return; }
  state.isr = state.isr || {};
  Object.keys(F).filter(i => F[i].order_id === order).forEach(i => { delete state.isr[i]; });
  hist.forgetHistory(order);
  try { await hist.loadHistory([order], UI.date); } catch (e) { /* shown on the next open */ }
  histOpen = null; drawHistory();
  buildF(); applyTimes(); save(`${order} marked ${label}`); paint();
}
function go(n){ if (n === 2 && state.stage !== 2) state.colOrder = null; state.stage = n; fitKey = ""; save(); paint(); window.scrollTo({top: 0}); setTimeout(() => { if (map){ map.invalidateSize(); drawMap(true); } }, 60); }

on("click", e => {
  if (state && state.stage === 4 && live.onClick(e)) return;
  const row = e.target.closest ? e.target.closest("tr[data-focus]") : null;
  if (row && !e.target.closest("select,input,button") && state.stage === 1){ state.cur = row.dataset.focus; hot = null; save(); paint(); return; }
  const sl = e.target.closest("a[data-slackopen]");
  if (sl){ if (navigator.clipboard) navigator.clipboard.writeText(sl.dataset.slackopen).catch(() => {}); return; }
  if (idOf(e.target) === "histpanel"){ histOpen = null; drawHistory(); return; }
  const b = e.target.closest("button"); if (!b) return;
  if (b.dataset.hist){ openHistory(b.dataset.hist); return; }
  if (b.dataset.histclose){ histOpen = null; drawHistory(); return; }
  if (b.dataset.histmark){ markVisit(b.dataset.histmark); return; }
  if (b.dataset.useloc){ const id = b.dataset.id, m = F[id] && F[id].loc_mismatch; if (m){ const p = b.dataset.useloc === "gps" ? m.pin : m.addr; setPin(id, p.lat, p.lng); } return; }
  if (b.dataset.mtime !== undefined){ const v = b.dataset.mtime;
    if (v === "all") timeSel.clear(); else if (timeSel.has(v)) timeSel.delete(v); else timeSel.add(v);
    fitKey = ""; renderMapBar(); drawMap(); return; }
  if (b.dataset.stage) go(Number(b.dataset.stage));
  if (b.dataset.go) go(Number(b.dataset.go));
  if (b.dataset.assign) assignTo(curId(), Number(b.dataset.assign));
  if (b.dataset.treset){ delete state.times[b.dataset.treset]; delete (state.planFrom || {})[b.dataset.treset];
    if (state.follow && F[b.dataset.treset].sheet_slot) state.times[b.dataset.treset] = F[b.dataset.treset].sheet_slot;   // chosen by hand: keep it
    applyTimes(); save(`${b.dataset.treset} back to the ${SRCN()} time`); paint(); }
  if (b.dataset.etareset){ delete (state.eta || {})[b.dataset.etareset]; save(`${b.dataset.etareset} ETA reset`); paint(); }
  if (b.dataset.shift) shift(b.dataset.team, Number(b.dataset.idx), Number(b.dataset.shift));
  if (idOf(b) === "b-undo") undo();
  if (idOf(b) === "b-addteam") addTeam();
  if (b.dataset.addcrew){
    crewOpen = Number(b.dataset.addcrew); renderStage2();
    const box = $("teams").querySelector(`input[data-tmem="${crewOpen}"]`); if (box) box.focus();
  }
  if (b.dataset.delteam){
    const n = Number(b.dataset.delteam);
    if (!(state.assign[n] || []).length || delArmed === n){ clearTimeout(delTimer); deleteTeam(n); }
    else { delArmed = n; clearTimeout(delTimer); delTimer = setTimeout(() => { delArmed = null; paint(); }, 4000); paint(); }
  }
  if (idOf(b) === "b-reset"){
    if (!resetArmed){ resetArmed = true; clearTimeout(resetTimer); resetTimer = setTimeout(() => { resetArmed = false; paint(); }, 4000); paint(); }
    else { clearTimeout(resetTimer); restart(state.wave); }
  }
  if (idOf(b) === "b-fit") drawMap(true);
  if (b.dataset.dshift) switchDate(addDays(UI.date, Number(b.dataset.dshift)));
  if (b.dataset.setcity){ const c = b.dataset.setcity; haltPlay(); caption = ""; sync.flush().then(async () => { UI.city = c; saveUI();
    try { await loadDay(UI.date, planSrc()); } catch (e) { toast((e && e.message) || "Could not load that day", "bad"); }
    enterScope(); paint(); }); }
  if (b.dataset.setsrc){ clickSource(b.dataset.setsrc); return; }
  if (b.dataset.ksync){ checkSheet(); return; }
  if (idOf(b) === "b-history") sync.openHistory();
  if (b.dataset.remove) removeOrder(b.dataset.remove);
  if (b.dataset.restore) restoreOrder(b.dataset.restore);
  if (b.dataset.addheld) { addHeld(b.dataset.addheld); closeAdd(); toast && typeof toast === "function" && toast(`Added ${b.dataset.addheld} - it is in the plan, not on a team yet`); }
  if (b.dataset.refresh && typeof loadDay === "function"){ checkSheet(); return; }
  if (diffClick(b)) return;
  if (b.dataset.pickpin){ picking === b.dataset.pickpin ? endPick() : startPick(b.dataset.pickpin); return; }
  if (idOf(b) === "b-pickcancel"){ endPick(); return; }
  if (b.dataset.isrtech){ fetchTechs(); return; }
  if (b.dataset.isrreload){ loadIsr().then(renderIsrTray); return; }
  if (idOf(b) === "b-addorder") openAdd();
  if (idOf(b) === "b-addclose") closeAdd();
  if (idOf(b) === "b-addmanual"){ const g = k => $(k).value; const msg = addManual({id: g("na-id"), customer: g("na-cust"), address: g("na-addr"), slot: g("na-slot"), minutes: g("na-min"), windows: g("na-win"), emaar: $("na-emaar").checked, lat: g("na-lat"), lng: g("na-lng")}); if (msg) $("na-msg").textContent = msg; else closeAdd(); }
  if (idOf(b) === "b-run") runPreview();
  if (idOf(b) === "b-publish") publishAndOpen();
  if (b.dataset.noteopen){ const i = b.parentNode.querySelector("input[data-onote]"); if (i){ i.hidden = !i.hidden || false; if (!i.hidden) i.focus(); } }
  if (idOf(b) === "b-play") startPlay();
  if (idOf(b) === "b-pause") stopPlay();
  if (idOf(b) === "b-step"){ haltPlay(); stepOnce(false); }
  if (idOf(b) === "b-allgo") assignAllSuggested();
  // 13 Nov 2026: next order per team, and the optimiser
  if (idOf(b) === "b-opt"){ haltPlay(); optimise(); return; }
  if (idOf(b) === "b-resched"){ planTimes(); return; }
  if (b.dataset.rsuse){ useTimes(); return; }
  if (b.dataset.rsclose){ RS.res = null; paintRs(); return; }
  if (idOf(b) === "b-nextall"){ assignNextAll(); return; }
  if (b.dataset.assignnext){ const id = b.dataset.assignnext, tn = Number(b.dataset.team);
    state.assign[tn] = (state.assign[tn] || []).filter(i => i !== id).concat([id]); state.history.push({id, team: tn, was: null});
    state.cur = null; save(`${id} → ${tname(tn)} (next for the team)`); paint(); return; }
  if (b.dataset.optuse != null){ useOptPlan(Number(b.dataset.optuse)); return; }
  if (b.dataset.optshow != null){ const n = Number(b.dataset.optshow); OPT.show = OPT.show === n ? null : n; paintOpt(); return; }
  if (b.dataset.optclose){ OPT.res = null; paintOpt(); return; }
  if (idOf(b) === "b-xlsx") xlsxPlan();
  if (idOf(b) === "b-resx"){ exportRetimed(); return; }
  if (idOf(b) === "b-pdf") pdfOnePager();
  if (idOf(b) === "b-dl"){
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([JSON.stringify(payload(), null, 1)], {type: "application/json"}));
    a.download = `schedule_plan_${UI.date}_${UI.city.replace(/ /g, "")}.json`; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 400);
  }
});
on("change", e => {
  const el = e.target;
  if (state && state.stage === 4 && live.onChange(e)) return;
  if (el.matches("input[data-emaar]")){
    const id = el.dataset.emaar; state.emaarSet = state.emaarSet || {};
    if (el.checked === F[id].emaar_auto) delete state.emaarSet[id]; else state.emaarSet[id] = el.checked;
    // remembered for the address, so the next order there is tagged by itself (fn_sched_is_emaar)
    if (F[id].address) rpc("fn_stepper_mark_emaar", {p_address: F[id].address, p_emaar: el.checked}).catch(() => {});
    applyTimes(); save(`${id} ${el.checked ? "tagged" : "untagged"} Emaar`); paint();
  }
  if (el.matches("input[data-isr]")){
    const id = el.dataset.isr; state.isr = state.isr || {};
    if (el.checked === isrByDefault(F[id])) delete state.isr[id]; else state.isr[id] = el.checked;
    applyTimes(); save(`${id} ${el.checked ? "tagged" : "untagged"} ISR`); paint();
  }
  if (el.matches("input[data-eta]")){
    const id = el.dataset.eta; state.eta = state.eta || {};
    if (el.value) state.eta[id] = el.value; else delete state.eta[id];
    save(`${id} ETA ${el.value || "reset"}`); paint();
  }
  if (el.matches("input[data-time]")){ if (el.value) state.times[el.dataset.time] = el.value; else delete state.times[el.dataset.time]; delete (state.planFrom || {})[el.dataset.time]; applyTimes(); state.cur = el.dataset.time; save(`${el.dataset.time} appointment time ${el.value || "back to the " + SRCN() + "'s"}`); paint(); }
  if (el.matches("select[data-team-for]")){ if (playing) stopPlay(); assignTo(el.dataset.teamFor, el.value === "" ? "" : Number(el.value)); }
  if (idOf(el) === "wave") restart(el.value, true);
  if (idOf(el) === "sortSel"){ UI.sort = el.value; saveUI(); paint(); }
  if (idOf(el) === "voice"){ UI.voice = el.checked; saveUI(); if (!el.checked && canSpeak()) speechSynthesis.cancel(); }
  if (idOf(el) === "rate"){ UI.rate = Number(el.value); saveUI(); }
  if (idOf(el) === "dateSel") switchDate(el.value);
  if (idOf(el) === "buf"){ state.buffer = Number(el.value); save(`Buffer between jobs set to ${el.value} min`); paint(); }
  if (idOf(el) === "follow"){
    if (el.checked){ state.history.push({bulk: clone(state.assign), times: clone(state.times || {}), planFrom: clone(state.planFrom || {}), follow: null});
      state.follow = {new: true, isr: rsPct("isr") > 0}; }
    else state.follow = null;
    save(`New times ${el.checked ? "follow" : "no longer follow"} hand changes`); paint(); }
  if (idOf(el) === "early"){ state.allowEarly = el.checked; save(`Later orders ${el.checked ? "may" : "may not"} start 2 h early`); paint(); }
  if (idOf(el) === "autozoom"){ state.autoZoom = el.checked; fitKey = ""; save(); paint(); }
  if (idOf(el) === "showrest"){ state.showRest = el.checked; save(); paint(); }
  if (el.matches("select[data-move]") && el.value) moveOrder(el.dataset.move, el.value === "un" ? "un" : Number(el.value));
  if (el.matches("input[data-tname]")) setName(el.dataset.tname, el.value);
  if (el.matches("input[data-tmem]")) setMembers(el.dataset.tmem, el.value);
  if (el.matches("input[data-maptoggle]")){ const n = Number(el.dataset.maptoggle); el.checked ? hiddenTeams.delete(n) : hiddenTeams.add(n); fitKey = ""; renderMapBar(); drawMap(); }
  if (idOf(el) === "isrfilter"){ ISRC.filter = el.value; renderIsrTray(); }
  if (idOf(el) === "maptoggleall"){ if (el.checked) hiddenTeams.clear(); else state.teams.forEach(t => hiddenTeams.add(t.team)); fitKey = ""; renderMapBar(); drawMap(); }
  if (el.matches("input[data-act]")){ el.checked ? picked.add(el.dataset.act) : picked.delete(el.dataset.act); renderStage3(); }
});
// Stage 3 notes: saved as you type and shown in the message preview, without redrawing the page
on("input", e => {
  const el = e.target;
  if (idOf(el) === "buf"){ $("bufval").textContent = el.value + " min"; return; }   // applied when the slider is let go
  if (idOf(el) === "rs" || idOf(el) === "rsi"){ // a slider: only its labels change, nothing is saved to the plan
    const g = idOf(el) === "rs" ? "new" : "isr";
    UI[RS_KEY[g]] = Number(el.value); saveUI(); $(idOf(el) + "val").textContent = el.value + "%"; $(idOf(el) + "n").textContent = rsCount(g); return; }
  const n = notes();
  let line = "";
  // Stage 2 scratch notes (13 Nov 2026, user): internal, shared with whoever opens the day, never on WhatsApp
  if (el.matches("textarea[data-tscratch]")){ (n.scratch = n.scratch || {})[el.dataset.tscratch] = el.value; save(`Scratch note for ${tname(el.dataset.tscratch)}`, "note"); return; }
  if (el.matches("[data-tnote]")){ n.team[el.dataset.tnote] = el.value; line = `Note for ${tname(el.dataset.tnote)}: ${el.value}`; }
  else if (el.matches("input[data-onote]")){ n.order[el.dataset.onote] = el.value; line = `Note ${el.dataset.onote}: ${el.value}`; }
  else return;
  save(line, "note");
  const team = el.dataset.tnote || el.dataset.team, t = teamOf(team), pre = $("wa-" + team);
  if (t && pre) pre.textContent = waText(teamPayload(t));
});
// hovering a row in the suggestion table highlights that team on the map
on("mouseover", e => {
  const r = e.target.closest ? e.target.closest("[data-hot]") : null, n = r ? Number(r.dataset.hot) : null;
  if (n !== hot){ hot = n; if (state.stage === 1) drawMap(); }
});
// drag and drop between teams (stage 2)
let dragFrom = null;
on("dragstart", e => {
  const s = e.target.closest ? e.target.closest("[data-id][draggable]") : null; if (!s) return;
  dragFrom = s.dataset.team || null; e.dataTransfer.setData("text/plain", s.dataset.id); e.dataTransfer.effectAllowed = "move"; s.classList.add("dragging");
});
on("dragend", () => { dragFrom = null; ROOT.querySelectorAll(".dragging").forEach(x => x.classList.remove("dragging")); ROOT.querySelectorAll(".team.drop").forEach(x => x.classList.remove("drop")); });
on("dragover", e => {
  const t = e.target.closest ? e.target.closest(".team") : null; if (!t || (dragFrom && t.dataset.team === dragFrom)) return;
  e.preventDefault(); ROOT.querySelectorAll(".team.drop").forEach(x => x !== t && x.classList.remove("drop")); t.classList.add("drop");
});
on("dragleave", e => { const t = e.target.closest ? e.target.closest(".team") : null; if (t && !t.contains(e.relatedTarget)) t.classList.remove("drop"); });
on("drop", e => {
  const t = e.target.closest ? e.target.closest(".team") : null; if (!t) return;
  e.preventDefault(); t.classList.remove("drop");
  const id = e.dataTransfer.getData("text/plain");
  if (id && id.startsWith("isr:")){ addIsrToTeam(Number(id.slice(4)), Number(t.dataset.team)); return; }
  if (id && F[id] && t.dataset.team !== dragFrom) moveOrder(id, Number(t.dataset.team));
});



/* ---------------- route entry ---------------- */
const SKELETON = `<div class="stp" data-stage="1">
<div class="stp-hdr">
  <h1>Step-by-step Scheduler</h1>
  <span class="datebox"><button class="dbtn" data-dshift="-1" aria-label="Previous day">◀</button><input type="date" id="stp-dateSel" class="hsel" aria-label="Date"><button class="dbtn" data-dshift="1" aria-label="Next day">▶</button></span>
  <div class="cityseg" id="stp-citySeg" role="group" aria-label="City"></div>
  <div class="cityseg srcseg" id="stp-srcSeg" role="group" aria-label="Schedule source"></div>
  <span class="sub" id="stp-sub"></span>
  <span class="sub" id="stp-finding"></span>
  <span class="stpsync" id="stp-sync"></span>
  <button class="btn small" id="stp-b-xlsx" title="Download this day's plan as an Excel workbook (works in every stage)">⬇ Excel</button>
  <nav class="steps" aria-label="Stages">
    <button data-stage="1"><span class="n">1</span>Assign orders</button>
    <button data-stage="2"><span class="n">2</span>Review &amp; adjust</button>
    <button data-stage="3"><span class="n">3</span>Dispatch</button>
    <button data-stage="4"><span class="n">4</span>Live</button>
  </nav>
</div>
<div id="stp-ribbon" class="ribbon"></div>
<div id="stp-diff"></div>
<div class="stp-main" id="stp-main">
  <div id="stp-mapwrap">
    <div class="mapbar" id="stp-mapbar"></div>
    <div id="stp-map"></div>
    <div class="muted" id="stp-map-nopin" style="font-size:12px;margin-top:4px"></div>
  </div>
  <div id="stp-split" role="separator" aria-orientation="vertical" tabindex="0" title="Drag to resize the map and the table (double-click to reset)"></div>
  <section class="s1"><div id="stp-s1"></div></section>
  <section class="s2">
    <!-- order (user, 10 Nov 2026): Not on a team, the teams, the ISR cards, then the Checks at the very bottom -->
    <div class="panel" id="stp-tray" style="margin-top:10px"></div>
    <div class="teams" id="stp-teams"></div>
    <div class="panel isrtray" id="stp-isrtray" style="margin-top:10px"></div>
    <div class="panel checkspanel" style="margin-top:10px"><h2>Checks</h2><ul class="checks" id="stp-checks"></ul></div>
    <datalist id="stp-crews"></datalist>
  </section>
  <section class="s3" id="stp-s3" style="margin-top:12px"></section>
  <section class="s4" id="stp-s4" style="margin-top:12px"></section>
  <section class="s4 s4isr" id="stp-s4isr" style="margin-top:12px"></section>
</div>
<div id="stp-addpanel" class="smodal" hidden><div class="modalbox" id="stp-addbody"></div></div>
<div id="stp-histpanel" class="smodal" hidden><div class="modalbox histbox" id="stp-histbody"></div></div>
</div>`;

const LIBS = [
  ["css", "https://cdn.jsdelivr.net/npm/maplibre-gl@4.7.1/dist/maplibre-gl.css"],
  ["css", "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css"],
  ["js", "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js"],
  ["js", "https://cdn.jsdelivr.net/npm/maplibre-gl@4.7.1/dist/maplibre-gl.js"],
  ["js", "https://cdn.jsdelivr.net/npm/@maplibre/maplibre-gl-leaflet@0.0.22/leaflet-maplibre-gl.js"],
];
let libsReady = null;
function ensureLibs(){
  // loaded on first visit only, in order (the plugin needs both Leaflet and MapLibre); the rest of the
  // app never pays for a map library it does not use
  if (libsReady) return libsReady;
  libsReady = LIBS.reduce((p, [kind, url]) => p.then(() => new Promise(res => {
    if (document.querySelector(`[data-stplib="${url}"]`)) return res();
    const n = kind === "css" ? Object.assign(document.createElement("link"), {rel: "stylesheet", href: url})
                             : Object.assign(document.createElement("script"), {src: url});
    n.dataset.stplib = url; n.onload = res; n.onerror = res;           // offline: the screen still works without a map
    document.head.appendChild(n);
  })), Promise.resolve());
  return libsReady;
}
window.addEventListener("hashchange", () => { if (!/^#\/stepper/.test(location.hash)){ haltPlay(); live.stop(); sync.flush().finally(() => sync.stop()); } });

export async function render(mount, state){
  if (!isSignedIn()) return;
  haltPlay(); caption = "";
  ROOT = el(SKELETON);
  mount.innerHTML = ""; mount.appendChild(ROOT);
  HANDLERS.forEach(([type, fn]) => ROOT.addEventListener(type, fn));
  wireSplit();
  try {
    await ensureLibs();
    if (!R){
      const rows = await api("/rest/v1/sched_settings?select=key,value&key=in.(stepper_rules,stepper_roster)") || [];
      const v = Object.fromEntries(rows.map(r => [r.key, r.value]));
      if (!v.stepper_rules || !v.stepper_roster) throw new Error("The scheduler's settings are missing (sched_settings stepper_rules / stepper_roster).");
      R = v.stepper_rules; ROSTER = v.stepper_roster; BASE = ROSTER.base;
      FREE_LATE = R.free_shift_later_min || 60; FREE_EARLY = R.free_shift_earlier_min || 120;
    }
    const pd = state && state.params && state.params.get("date");
    if (pd) UI.date = pd;
    if (!UI.date || UI.date < new Date(Date.now() + 4 * 3600e3).toISOString().slice(0, 10)){
      try { UI.date = await rpc("fn_sched_next_working_day", {}); } catch (e) { UI.date = null; }
      if (!UI.date) UI.date = addDays(new Date(Date.now() + 4 * 3600e3).toISOString().slice(0, 10), 1);
    }
    const pc = state && state.params && state.params.get("city");
    if (pc === "Dubai" || pc === "Abu Dhabi") UI.city = pc;
    saveUI();
    await loadDay(UI.date, planSrc());
  } catch (e) {
    ROOT.querySelector("#stp-s1").innerHTML = `<div class="panel"><b>Could not open the scheduler.</b> ${esc((e && e.message) || e)}</div>`;
    return;
  }
  enterScope();
  setSplit(UI.split, false);
  map = null; initMap();
  paint();
}
