/* Has this order been visited before? (17 Dec 2026, user: "even if an order is not tagged as issue resolution on
 * OMS, the user should be able to identify it in the step scheduler from past Tookan visits, past schedules
 * and Slack.")
 *
 * fn_stepper_order_history gives, per order, the site visits and schedules before the day being planned, earlier
 * ISR reviews and ISR cards. slack-order-thread reads the order's Slack thread when the bot token is set up.
 * A card with such a history shows a "check" chip; the panel shows it all and lets the person mark the visit,
 * which saves to order_isr_review - the one record reports and the ISR messages already read.
 */
import { rpc, authedFetch } from "./api.js";
import { SB_URL } from "./config.js";

export const HIST = {};          // order id -> history, for the date last loaded
let loadedFor = "";
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const dd = (d) => (d ? new Date(String(d).slice(0, 10) + "T00:00:00").toLocaleDateString("en-GB", { day: "2-digit", month: "short" }) : "?");
const SLACK_HOME = "https://app.slack.com/client/T03932C91U6";

export async function loadHistory(orders, date) {
  if (loadedFor !== date) { Object.keys(HIST).forEach((k) => delete HIST[k]); loadedFor = date; }
  const want = [...new Set(orders)].filter((o) => o && !(o in HIST));
  if (!want.length) return false;
  const [r, cards] = await Promise.all([
    rpc("fn_stepper_order_history", { p_orders: want, p_date: date }).then((x) => x || {}),
    rpc("fn_stepper_card_notes", { p_orders: want }).then((x) => x || {})]);
  if (loadedFor !== date) return false;          // the person moved to another day meanwhile
  want.forEach((o) => { HIST[o] = { ...(r[o] || { visits: [], schedules: [], reviews: [], isr_cases: [], verdict: null }), card: cards[o] || null }; });
  return true;
}
/* Revised orders and special requirements (user, 24 Dec 2026): V2 / V3 ... and anything asked for on Slack or
 * email, in magenta so it does not read as Emaar (yellow), ISR (dotted), long vehicle (red) or ladder (orange).
 * Nothing at all for an order with neither. From fn_stepper_card_notes. */
const cardOf = (order) => (HIST[order] && HIST[order].card) || null;
export const isSpecial = (order) => (cardOf(order) ? "special" : "");
export function specialBadge(order) {
  const c = cardOf(order); if (!c) return "";
  const notes = c.notes || [];
  return (c.v > 1 ? `<span class="vbadge" title="${esc("Revised PO, version " + c.v + (c.changes ? ": " + c.changes : ""))}">V${esc(c.v)}</span>` : "") +
    (notes.length ? `<span class="vbadge" title="${esc(notes.map((n) => n.text).join(" | "))}">★</span>` : "");
}
export function specialBox(order) {
  const c = cardOf(order); if (!c) return "";
  const src = { slack: "Slack", email: "Email", other: "Note" };
  return `<div class="spbox">${c.v > 1 ? `<div><b>V${esc(c.v)} revised</b>${c.changes ? ": " + esc(c.changes) : ""}</div>` : ""}${(c.notes || [])
    .map((n) => `<div><b>★ ${esc(src[n.src] || n.src)}${n.on ? " " + esc(dd(n.on)) : ""}</b> ${esc(n.text)}</div>`).join("")}</div>`;
}

export const forgetHistory = (order) => { delete HIST[order]; };

// what a person (or the daily Slack check) has already decided for this visit: 'isr' | 'new' | 'return_visit' | null
export function reviewedVerdict(order) {
  const v = HIST[order] && HIST[order].verdict;
  return v && v.reviewed ? v.verdict : null;
}

// why this order may be an issue resolution although nobody tagged it ('' when there is no sign)
export function signs(order) {
  const h = HIST[order]; if (!h) return "";
  const out = [];
  if (h.visits.length) out.push(`visited ${dd(h.visits[0].day)}${h.visits.length > 1 ? ` (${h.visits.length} visits)` : ""}`);
  const open = h.isr_cases.find((c) => !/closed|done|cancel/i.test(c.status || ""));
  if (open) out.push("open ISR card");
  if (!h.visits.length && h.schedules.length) out.push(`scheduled before ${dd(h.schedules[0].day)}`);
  if (!out.length && h.verdict && h.verdict.verdict !== "new") out.push("records say " + h.verdict.verdict.replace("_", " "));
  return out.join(" · ");
}

export function historyChip(order, isIsr) {
  const h = HIST[order], decided = reviewedVerdict(order), why = signs(order);
  const btn = (label, cls) => `<button class="lnk histbtn ${cls || ""}" data-hist="${esc(order)}" draggable="false" title="Past visits, schedules and Slack for ${esc(order)}">${label}</button>`;
  if (decided) return `<span class="chip ${decided === "new" ? "good" : "warn"}" title="${esc(h.verdict.basis)}">${decided === "isr" ? "ISR · marked" : decided === "new" ? "New order · checked" : "Return visit · marked"}</span>${btn("history")}`;
  if (why && !isIsr) return `<span class="chip warn histwarn" title="Not tagged ISR - open the history and decide">↩ ${esc(why)}</span>${btn("check", "strong")}`;
  return btn("history");
}

/* The icons on a Stage 2 card (user, 17 Dec 2026).
 *   🔁 (green) the records say issue resolution OR return visit, but the schedule does not tag this order ISR
 *   📍≠     the GPS pin and the address are different places (f.loc_mismatch, stepper-locate.js)
 * sheetIsr = the order is already tagged ISR where the schedule came from, so there is nothing to point out. */
export function agentIssue(order, sheetIsr) {
  const v = HIST[order] && HIST[order].verdict;
  return !sheetIsr && v && (v.verdict === "isr" || v.verdict === "return_visit") ? v : null;
}
export function flagIcons(order, f, sheetIsr) {
  const v = agentIssue(order, sheetIsr), m = f && f.loc_mismatch;
  let out = "";
  if (v) {
    // one icon for both (user, 18 Dec 2026): issue resolution and return visit are the same thing to the planner
    const what = v.verdict === "isr" ? "Issue resolution" : "Return visit";
    out += `<button class="cflag fvisit" data-hist="${esc(order)}" draggable="false" aria-label="ISR / return visit, not tagged: ${esc(order)}" title="${what} - identified from the records, but not tagged on the schedule. ${esc(v.basis)}. Click to see the history.">🔁</button>`;
  }
  if (m) out += `<span class="cflag floc" role="img" aria-label="Address differs from GPS pin" title="The GPS pin is ${esc(m.km)} km (about ${esc(m.min)} min) from the address. The plan is using the address.">📍≠</span>`;
  return out;
}

export async function slackThread(order) {
  try {
    const r = await authedFetch(SB_URL + "/functions/v1/slack-order-thread",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ order_id: order }) });
    const j = await r.json().catch(() => ({}));
    return r.ok ? j : { error: j.error || "Slack could not be read (" + r.status + ")" };
  } catch (e) { return { error: (e && e.message) || "Slack could not be read" }; }
}

function slackHtml(order, s) {
  const open = `<a href="${SLACK_HOME}" target="_blank" rel="noopener" data-slackopen="${esc(order)}">Open Slack</a> <span class="muted">(the order number is copied: paste it in Slack's search)</span>`;
  if (!s) return `<div class="muted">Reading the Slack thread…</div>`;
  if (s.configured === false) return `<div class="muted">Slack is not connected to the app yet (no bot token). ${open}</div>`;
  if (s.error) return `<div class="muted">${esc(s.error)}. ${open}</div>`;
  if (!s.messages || !s.messages.length) return `<div class="muted">No Slack thread found for ${esc(order)}. ${open}</div>`;
  return `<div class="hslack">${s.messages.map((m) => `<p><b>${esc(m.who)}</b> <span class="muted">${esc(dd(m.at))}</span><br>${esc(m.text)}</p>`).join("")}</div>`;
}

export function panelHtml(order, fact, date, slack) {
  const h = HIST[order], f = fact || {};
  const table = (head, rows) => `<table class="htab"><thead><tr>${head.map((x) => `<th>${x}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>`;
  const visits = !h ? "" : h.visits.length
    ? table(["Date", "Team", "Who went", "Result", "From"], h.visits.map((v) => {
        const who = (v.technicians || []).length ? v.technicians : (v.members || []);
        return `<tr><td>${esc(dd(v.day))}</td><td>T${esc(v.team_no)}</td><td>${esc(who.join(" & ") || "not on file")}</td><td>${esc(v.outcome || "-")}</td><td>${esc(v.src)}</td></tr>`; }))
    : `<div class="muted">No site visit on record (Tookan since 21 Sep 2026, Korners, WhatsApp Team groups).</div>`;
  const sched = !h ? "" : h.schedules.length
    ? table(["Date", "Time", "Type", "Status", "Note", "From"], h.schedules.map((s, i) =>
        `<tr><td>${esc(dd(s.day))}</td><td>${esc(s.time || "-")}</td><td>${esc(String(s.type || "").replace(/_/g, " "))}</td><td>${esc(s.status || "-")}</td><td class="hnote">${i && s.note && s.note === h.schedules[i - 1].note ? '<span class="muted">same note</span>' : esc(s.note || "")}</td><td>${esc(s.src)}</td></tr>`))
    : `<div class="muted">Not scheduled before this date.</div>`;
  const notes = !h ? [] : [
    ...h.reviews.map((r) => `<li><b>${esc(r.verdict.replace("_", " "))}</b> ${r.visit_date ? "for " + esc(dd(r.visit_date)) : ""} · ${esc(r.reason || "")} <span class="muted">(${esc(r.by)}, ${esc(dd(r.at))})</span></li>`),
    ...h.isr_cases.map((c) => `<li>ISR card #${esc(c.id)} <span class="chip">${esc(c.status)}</span> ${esc(c.issue || "")}</li>`)];
  return `<div class="spread"><h2 style="margin:0">${esc(order)} ${esc(f.customer || "")}</h2><button class="btn small" data-histclose="1">Close</button></div>
    <div class="muted" style="font-size:12px">${esc(f.address || "")}</div>
    ${!h ? `<div class="muted">Loading the history…</div>` : `
      ${h.verdict ? `<div style="margin:6px 0">On record for ${esc(dd(date))}: <b>${esc(h.verdict.verdict.replace("_", " "))}</b> <span class="muted">${esc(h.verdict.basis)}</span></div>` : ""}
      <h3>Site visits before ${esc(dd(date))}</h3>${visits}
      <h3>Earlier schedules</h3>${sched}
      ${notes.length ? `<h3>Reviews and ISR cards</h3><ul class="hnotes">${notes.join("")}</ul>` : ""}`}
    <h3>Slack</h3>${slackHtml(order, slack)}
    <h3>What is this visit?</h3>
    <input id="stp-hist-reason" class="hreason" placeholder="Why? e.g. motor not working, short curtain (optional, shown in the ISR message)" maxlength="240">
    <div class="histacts"><button class="btn primary" data-histmark="isr">Issue resolution (ISR)</button>
      <button class="btn" data-histmark="return_visit">Return visit to finish</button>
      <button class="btn" data-histmark="new">New installation</button></div>
    <div class="muted" style="font-size:12px">Saved for everyone: this plan, the reports and the ISR messages.</div>`;
}
