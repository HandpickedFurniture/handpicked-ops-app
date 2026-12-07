/* Stage 3 -> Tookan, from the cloud (7 Dec 2026).
 *
 * Tick "Tookan" and press Run: the plan goes to the edge function tookan-dispatch, which reads the day's
 * tasks with the official Tookan API (key in the TOOKAN_API_KEY secret) and answers per order: ok, move to
 * the team's agent, create the missing task, or why it can't be touched. Nothing changes on Tookan until
 * somebody presses Apply; then the function re-reads Tookan and this box shows what is still not right.
 * Replaces downloading the plan JSON and having Claude click through Tookan.
 */
import { authedFetch } from "./api.js";
import { SB_URL } from "./config.js";

const FN = SB_URL + "/functions/v1/tookan-dispatch";
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"}[c]));
let last = null;          // {key, P, res, done}
let busy = false;

const LABEL = {
  ok: ["✓ right agent", ""], assign: ["move to the team's agent", "warn"], create: ["no task: create one", "warn"],
  locked: ["started/finished on another agent", "bad"], duplicate: ["two tasks for this order", "bad"],
  no_agent: ["no Tookan agent for the team", "bad"], no_time: ["no task and no time", "bad"],
};

async function call(body){
  const r = await authedFetch(FN, {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body)});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Tookan check failed (${r.status})`);
  return j;
}
const slim = P => ({date: P.date, city: P.city, teams: P.teams.map(t => ({name: t.name, orders: t.orders.map(o => ({
  order_id: o.order_id, time: o.time, est_min: o.est_min, customer: o.customer, phone: o.phone, address: o.address,
  lat: o.lat, lng: o.lng, note: o.note}))}))});

function render(box){
  const {res, done} = last;
  const rows = res.rows || [];
  const todo = rows.filter(r => r.action === "assign" || r.action === "create");
  const n = k => rows.filter(r => r.action === k).length;
  const failed = (done || []).filter(d => !d.ok);
  box.innerHTML = `
    <b>Tookan, ${esc(res.date)}</b> <span class="muted">${rows.length} orders · ${n("ok")} right · ${n("assign")} to move · ${n("create")} to create${res.others ? ` · ${res.others} other task(s) that day left alone` : ""}</span>
    ${done ? `<div style="margin:6px 0"><b>${done.length - failed.length} of ${done.length} change(s) done on Tookan.</b>${failed.length ? ` <span class="chip bad">${failed.length} failed: ${failed.map(d => esc(d.order_id + " " + d.message)).join("; ")}</span>` : ""} The list below is Tookan read again.</div>` : ""}
    <table class="tk" style="width:100%;border-collapse:collapse;margin-top:6px;font-size:12.5px">
      <tr><th></th><th align="left">Order</th><th align="left">Team</th><th align="left">On Tookan now</th><th align="left">Time (Tookan / plan)</th><th align="left">What to do</th></tr>
      ${rows.map(r => { const [txt, cls] = LABEL[r.action] || [r.action, ""]; const can = r.action === "assign" || r.action === "create";
        return `<tr style="border-top:1px solid var(--line,#ddd)">
          <td>${can ? `<input type="checkbox" data-tkpick="${esc(r.action)}" value="${esc(r.order_id)}" checked>` : ""}</td>
          <td>${esc(r.order_id)}</td><td>${esc(r.team)}${r.agent ? ` <span class="muted">→ ${esc(r.agent)}</span>` : ""}</td>
          <td>${r.job_id ? esc(r.now_agent) : `<span class="muted">no task</span>`}</td>
          <td>${esc(r.tookan_time || "–")} / ${esc(r.plan_time || "–")}${r.time_differs ? ` <span class="chip warn" title="Tookan's time is not the plan's. Not changed here: fix it on Tookan if the plan is right.">differs</span>` : ""}</td>
          <td><span class="chip ${cls}">${esc(txt)}</span>${r.why ? ` <span class="muted">${esc(r.why)}</span>` : ""}</td></tr>`; }).join("")}
    </table>
    <div style="margin-top:8px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
      <button class="btn small primary" data-tk="apply" ${todo.length && !busy ? "" : "disabled"}>Apply ticked on Tookan</button>
      <button class="btn small" data-tk="reload" ${busy ? "disabled" : ""}>Read Tookan again</button>
      <span class="muted" style="font-size:11.5px">Moving or creating a task notifies the crew's Tookan app. Times are never changed here.</span>
    </div>`;
}

function wire(box){
  if (box.dataset.tkwired) return;
  box.dataset.tkwired = "1";
  box.addEventListener("click", async e => {
    const b = e.target.closest("button[data-tk]"); if (!b || busy || !last) return;
    const pick = k => [...box.querySelectorAll(`input[data-tkpick="${k}"]:checked`)].map(i => i.value);
    const body = {...slim(last.P)};
    if (b.dataset.tk === "apply"){
      const assign = pick("assign"), create = pick("create");
      if (!assign.length && !create.length) return;
      busy = true; b.textContent = `Working on Tookan… (${assign.length + create.length})`; b.disabled = true;
      try { const res = await call({...body, action: "apply", assign, create}); last.res = res; last.done = res.done || []; }
      catch (err) { last.done = [{order_id: "", ok: false, message: err.message}]; }
      busy = false; render(box);
    } else {
      busy = true; b.textContent = "Reading…";
      try { last.res = await call({...body, action: "preview"}); last.done = null; } catch (err) { box.insertAdjacentHTML("beforeend", `<div class="chip bad">${esc(err.message)}</div>`); }
      busy = false; render(box);
    }
  });
}

/* Run with Tookan ticked */
export async function open(P, box){
  if (!box) return;
  box.hidden = false; wire(box);
  box.innerHTML = `<b>Tookan</b> <span class="muted">reading the day's tasks…</span>`;
  try { last = {key: P.date + "|" + P.city, P, res: await call({action: "preview", ...slim(P)}), done: null}; render(box); }
  catch (e) { last = null; box.innerHTML = `<b>Tookan:</b> ${esc(e.message)}`; }
}
/* Stage 3 repaints often: put the last answer back for the same day and city */
export function restore(box, date, city){
  if (!box || !last || last.key !== date + "|" + city) return;
  box.hidden = false; wire(box); render(box);
}
