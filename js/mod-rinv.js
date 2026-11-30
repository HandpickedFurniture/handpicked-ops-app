/* Reverse Invoices (#/rinv). 30 Nov 2026 (user).
 *
 * Kurtains send every PO with a priced "Contractor Purchase Order" PDF (unit cost, cost without VAT,
 * PO total). The ingestion agent reads each one into reverse_invoice + reverse_invoice_line
 * (ingestion-agent/reverse_invoice.py, every 5 minutes) and keeps the PDF in Google Drive
 * "HI/Kurtains PO" as <order>_<PO>_v<n>.pdf. Finance works the list here: filter it, download it as
 * Excel, and set a status on many rows at once - New, Processed, Review, On hold, Cancelled - with an
 * optional note. Each row also takes finance's own invoice reference.
 *
 * Writes go through fn_rinv_set_status / fn_rinv_set_ref, which accept 'ops' and 'finance' accounts
 * only (the 'finance' role is read-only everywhere else). VAT is shown at the UAE 5%, computed in
 * v_reverse_invoice: the PDF prints the cost WITHOUT VAT only.
 * See supabase/sql/20261130_reverse_invoices.sql.
 */
import { apiAll, rpc, isSignedIn, isViewer, currentRole } from "./api.js";
import { esc, el, toast, loading, fmtDate, fmtDateTime, today, modal, downloadXlsx, chip } from "./ui.js";

const STATUS = {
  new:       { label: "New",       tone: "info" },
  processed: { label: "Processed", tone: "ok" },
  review:    { label: "Review",    tone: "warn" },
  on_hold:   { label: "On hold",   tone: "wait" },
  cancelled: { label: "Cancelled", tone: "bad" },
};
const money = (v) => v === null || v === undefined || v === "" ? "—"
  : Number(v).toLocaleString("en-AE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const n = (v) => Number(v || 0);
const isoShift = (iso, d) => { const [y, m, x] = iso.split("-").map(Number); return new Date(Date.UTC(y, m - 1, x + d)).toISOString().slice(0, 10); };
const canEdit = () => !isViewer() || currentRole() === "finance";

const BLANK = { q: "", status: [], from: "", to: "", ifrom: "", ito: "", city: "", supplier: "",
                version: "latest", check: "", ref: "", min: "", max: "", sku: "" };
let F = { ...BLANK };
let ROWS = [];
let SORT = { col: "po_date", dir: -1 };
const selected = new Set();
const open = new Set();
const lineCache = new Map();

export async function render(mount) {
  if (!isSignedIn()) return;
  mount.innerHTML = `<div class="sectionbar"><div class="subtabs"><a href="#/home">🏠 Home</a><button class="on">🧾 Reverse Invoices</button></div></div>
    <div class="card" id="rif"></div><div id="rib"></div>`;
  await load();
  paint(mount);
}

async function load() {
  loading(true, "Loading reverse invoices…");
  try {
    ROWS = await apiAll("/rest/v1/v_reverse_invoice?select=*&order=po_date.desc.nullslast,id.desc") || [];
  } catch (e) { toast(e.message || String(e), "bad"); ROWS = []; }
  loading(false);
  // forget selections that no longer exist
  [...selected].forEach((id) => { if (!ROWS.some((r) => r.id === id)) selected.delete(id); });
}

/* ---------------------------------------------------------------- filtering */
function match(r, skip) {
  const q = F.q.trim().toLowerCase();
  if (q && ![r.po_number, r.kurtains_po, r.order_id, r.kurtains_order, r.customer_name, r.customer_phone,
             r.install_site, r.finance_ref, r.status_note, r.skus].some((v) => String(v || "").toLowerCase().includes(q))) return false;
  if (skip !== "status" && F.status.length && !F.status.includes(r.status)) return false;
  if (F.from && (!r.po_date || r.po_date < F.from)) return false;
  if (F.to && (!r.po_date || r.po_date > F.to)) return false;
  if (F.ifrom && (!r.install_date || r.install_date < F.ifrom)) return false;
  if (F.ito && (!r.install_date || r.install_date > F.ito)) return false;
  if (F.city && (F.city === "(unknown)" ? r.city : r.city !== F.city)) return false;
  if (F.supplier && (r.production_supplier || "(none)") !== F.supplier && (r.installation_supplier || "") !== F.supplier) return false;
  if (F.version === "latest" && !r.is_latest) return false;
  if (F.version === "revised" && !(n(r.po_count) > 1)) return false;
  if (F.version === "superseded" && r.is_latest) return false;
  if (F.check === "bad" && r.parse_ok) return false;
  if (F.check === "zero" && !(n(r.zero_lines) > 0)) return false;
  if (F.check === "nopdf" && r.pdf_url) return false;
  if (F.ref === "yes" && !r.finance_ref) return false;
  if (F.ref === "no" && r.finance_ref) return false;
  if (F.min !== "" && n(r.total_ex_vat) < Number(F.min)) return false;
  if (F.max !== "" && n(r.total_ex_vat) > Number(F.max)) return false;
  if (F.sku && !String(r.skus || "").toLowerCase().includes(F.sku.toLowerCase())) return false;
  return true;
}
const filtered = () => sortRows(ROWS.filter((r) => match(r)));

const SORTERS = {
  po_number: (r) => r.po_number, order_id: (r) => Number(r.order_id) || 0, po_date: (r) => r.po_date || "",
  customer_name: (r) => (r.customer_name || "").toLowerCase(), city: (r) => r.city || "",
  install_date: (r) => r.install_date || "", line_count: (r) => n(r.line_count),
  total_ex_vat: (r) => n(r.total_ex_vat), total_inc_vat: (r) => n(r.total_inc_vat),
  status: (r) => Object.keys(STATUS).indexOf(r.status), finance_ref: (r) => r.finance_ref || "",
  email_at: (r) => r.email_at || "",
};
function sortRows(rows) {
  const f = SORTERS[SORT.col] || SORTERS.po_date;
  return rows.sort((a, b) => { const x = f(a), y = f(b); return (x < y ? -1 : x > y ? 1 : 0) * SORT.dir || b.id - a.id; });
}

/* ---------------------------------------------------------------- page */
function paint(mount) {
  paintFilters(mount);
  paintBody(mount);
}

function paintFilters(mount) {
  const fb = mount.querySelector("#rif");
  const cities = [...new Set(ROWS.map((r) => r.city).filter(Boolean))].sort();
  const suppliers = [...new Set(ROWS.flatMap((r) => [r.production_supplier, r.installation_supplier]).filter(Boolean))].sort();
  const base = ROWS.filter((r) => match(r, "status"));
  const cnt = (s) => base.filter((r) => r.status === s).length;
  fb.innerHTML = `
    <div class="fgrid">
      <div style="grid-column:span 2"><label class="f">Search</label><input type="text" name="q" value="${esc(F.q)}" placeholder="PO, order, ORD ref, customer, phone, SKU, finance ref, note"></div>
      <div><label class="f">PO date from</label><input type="date" name="from" value="${esc(F.from)}"></div>
      <div><label class="f">to</label><input type="date" name="to" value="${esc(F.to)}"></div>
      <div><label class="f">Install from</label><input type="date" name="ifrom" value="${esc(F.ifrom)}"></div>
      <div><label class="f">to</label><input type="date" name="ito" value="${esc(F.ito)}"></div>
      <div><label class="f">City</label><select name="city"><option value="">All</option>${cities.map((c) => `<option ${c === F.city ? "selected" : ""}>${esc(c)}</option>`).join("")}<option value="(unknown)" ${F.city === "(unknown)" ? "selected" : ""}>Unknown</option></select></div>
      <div><label class="f">Supplier</label><select name="supplier"><option value="">All</option>${suppliers.map((c) => `<option ${c === F.supplier ? "selected" : ""}>${esc(c)}</option>`).join("")}</select></div>
      <div><label class="f">PO versions</label><select name="version">
        ${[["latest", "Latest PO per order"], ["all", "All POs"], ["revised", "Orders with several POs"], ["superseded", "Superseded POs only"]]
          .map(([v, l]) => `<option value="${v}" ${F.version === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>
      <div><label class="f">Data check</label><select name="check">
        ${[["", "All"], ["bad", "Needs a check (figures)"], ["zero", "Has free (0.00) lines"], ["nopdf", "No PDF link"]]
          .map(([v, l]) => `<option value="${v}" ${F.check === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>
      <div><label class="f">Finance ref</label><select name="ref">
        ${[["", "Any"], ["yes", "Has a ref"], ["no", "No ref yet"]].map(([v, l]) => `<option value="${v}" ${F.ref === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>
      <div><label class="f">SKU</label><input type="text" name="sku" value="${esc(F.sku)}" placeholder="e.g. AC-17"></div>
      <div><label class="f">Ex-VAT from</label><input type="number" inputmode="decimal" name="min" value="${esc(F.min)}" placeholder="AED"></div>
      <div><label class="f">to</label><input type="number" inputmode="decimal" name="max" value="${esc(F.max)}" placeholder="AED"></div>
    </div>
    <div class="row" style="gap:6px;margin-top:10px;flex-wrap:wrap;align-items:center">
      <span class="muted" style="font-size:12px">Status</span>
      ${Object.entries(STATUS).map(([k, s]) => `<button class="btn sm ${F.status.includes(k) ? "primary" : ""}" data-st="${k}" aria-pressed="${F.status.includes(k)}">${esc(s.label)} <b>${cnt(k)}</b></button>`).join("")}
      ${F.status.length ? `<button class="btn ghost sm" data-st="">All statuses</button>` : ""}
    </div>
    <div class="row" style="gap:6px;margin-top:8px;flex-wrap:wrap;align-items:center">
      <span class="muted" style="font-size:12px">PO date</span>
      <button class="btn sm" data-r="today">Today</button><button class="btn sm" data-r="7">Last 7 days</button>
      <button class="btn sm" data-r="month">This month</button><button class="btn sm" data-r="lastmonth">Last month</button>
      <button class="btn sm" data-r="year">This year</button><button class="btn sm" data-r="all">Any date</button>
      <button class="btn ghost sm" data-reset style="margin-left:auto">Clear all filters</button>
    </div>`;
  fb.querySelectorAll("input,select").forEach((i) => i.addEventListener(["q", "sku", "min", "max"].includes(i.name) ? "input" : "change", () => {
    F[i.name] = i.value;
    if (i.name === "q" || i.name === "sku" || i.name === "min" || i.name === "max") paintBody(mount); else paint(mount);
  }));
  fb.querySelectorAll("[data-st]").forEach((b) => b.addEventListener("click", () => {
    const k = b.dataset.st;
    F.status = !k ? [] : F.status.includes(k) ? F.status.filter((x) => x !== k) : [...F.status, k];
    paint(mount);
  }));
  fb.querySelectorAll("[data-r]").forEach((b) => b.addEventListener("click", () => {
    const t = today(), r = b.dataset.r;
    if (r === "all") { F.from = ""; F.to = ""; }
    else if (r === "today") { F.from = t; F.to = t; }
    else if (r === "month") { F.from = t.slice(0, 8) + "01"; F.to = t; }
    else if (r === "year") { F.from = t.slice(0, 5) + "01-01"; F.to = t; }
    else if (r === "lastmonth") {
      const first = t.slice(0, 8) + "01"; const end = isoShift(first, -1);
      F.from = end.slice(0, 8) + "01"; F.to = end;
    } else { F.from = isoShift(t, -(Number(r) - 1)); F.to = t; }
    paint(mount);
  }));
  fb.querySelector("[data-reset]").addEventListener("click", () => { F = { ...BLANK, version: "all" }; paint(mount); });
}

function paintBody(mount) {
  const box = mount.querySelector("#rib");
  const rows = filtered();
  const sum = (k) => rows.reduce((a, r) => a + n(r[k]), 0);
  const ed = canEdit();
  box.innerHTML = "";

  box.appendChild(el(`<div class="card statrow" style="grid-template-columns:repeat(auto-fit,minmax(140px,1fr))">
    <div class="stat"><span class="sn">${rows.length}</span><span class="sl">POs shown (of ${ROWS.length})</span></div>
    <div class="stat"><span class="sn">${money(sum("total_ex_vat"))}</span><span class="sl">AED without VAT</span></div>
    <div class="stat"><span class="sn">${money(sum("vat_5"))}</span><span class="sl">VAT 5%</span></div>
    <div class="stat"><span class="sn">${money(sum("total_inc_vat"))}</span><span class="sl">AED with VAT</span></div>
    <div class="stat"><span class="sn">${rows.filter((r) => r.status === "new").length}</span><span class="sl">still New</span></div>
    <div class="stat"><span class="sn">${rows.filter((r) => !r.parse_ok).length}</span><span class="sl">need a check</span></div></div>`));

  const card = el(`<div class="card">
    <div class="spread" style="margin-bottom:8px;flex-wrap:wrap;gap:8px">
      <h4>Purchase orders from Kurtains</h4>
      <div class="row" style="gap:6px">
        <button class="btn sm" data-x="all">⬇ Excel (${rows.length} shown)</button>
        <button class="btn ghost sm" data-reload>↻ Refresh</button>
      </div>
    </div>
    <div class="muted" style="font-size:12px;margin-bottom:8px">Read from each PO email's PDF within 5 minutes of it arriving. Amounts are Kurtains' cost without VAT; VAT is added at 5%.
      ${ed ? "Tick rows to set a status on all of them at once." : "Your account can view this list but not change it."}</div>
    <div class="selbar" hidden>
      <b class="selcount"></b>
      ${Object.entries(STATUS).map(([k, s]) => `<button class="btn sm" data-set="${k}">${esc(s.label)}</button>`).join("")}
      <button class="btn sm" data-x="sel">⬇ Excel</button>
      <button class="btn ghost sm" data-none>Clear</button>
    </div>
    <div class="tablewrap scrollx"><table class="dense" id="ritable"><thead><tr>
      ${ed ? `<th class="selcol"><input type="checkbox" data-selall aria-label="Select all shown"></th>` : ""}
      ${th("po_number", "PO")}${th("order_id", "Order")}${th("po_date", "PO date")}${th("customer_name", "Customer")}
      ${th("city", "City")}${th("install_date", "Install")}${th("line_count", "Lines")}
      ${th("total_ex_vat", "Ex VAT", true)}${th("total_inc_vat", "With VAT", true)}${th("status", "Status")}${th("finance_ref", "Finance ref")}<th></th>
    </tr></thead><tbody></tbody></table></div>
    ${rows.length ? "" : `<div class="muted" style="padding:14px">No purchase orders match these filters.</div>`}
  </div>`);
  box.appendChild(card);

  const tbody = card.querySelector("tbody");
  rows.forEach((r) => {
    tbody.appendChild(el(`<table><tbody>${rowHtml(r, ed)}</tbody></table>`).querySelector("tr"));
    if (open.has(r.id)) tbody.appendChild(detailRow(r, ed));
  });

  const bar = card.querySelector(".selbar");
  const update = () => {
    bar.hidden = !ed || selected.size === 0;
    const shown = rows.filter((r) => selected.has(r.id));
    bar.querySelector(".selcount").textContent = `${selected.size} selected · AED ${money(shown.reduce((a, r) => a + n(r.total_ex_vat), 0))} ex VAT`;
    tbody.querySelectorAll("input[data-sel]").forEach((cb) => cb.closest("tr").classList.toggle("selected", cb.checked));
    const all = card.querySelector("input[data-selall]");
    if (all) all.checked = rows.length > 0 && rows.every((r) => selected.has(r.id));
  };
  card.querySelectorAll("input[data-sel]").forEach((cb) => cb.addEventListener("change", () => {
    const id = Number(cb.dataset.sel); cb.checked ? selected.add(id) : selected.delete(id); update();
  }));
  const all = card.querySelector("input[data-selall]");
  if (all) all.addEventListener("change", () => {
    rows.forEach((r) => (all.checked ? selected.add(r.id) : selected.delete(r.id)));
    tbody.querySelectorAll("input[data-sel]").forEach((cb) => { cb.checked = all.checked; });
    update();
  });
  card.querySelector("[data-none]").addEventListener("click", () => { selected.clear(); paintBody(mount); });
  card.querySelectorAll("[data-set]").forEach((b) => b.addEventListener("click", () => statusModal(mount, b.dataset.set)));
  card.querySelector('[data-x="all"]').addEventListener("click", () => exportXlsx(rows));
  card.querySelector('[data-x="sel"]').addEventListener("click", () => exportXlsx(ROWS.filter((r) => selected.has(r.id))));
  card.querySelector("[data-reload]").addEventListener("click", async () => { lineCache.clear(); await load(); paint(mount); });
  card.querySelectorAll("th[data-sort]").forEach((h) => h.addEventListener("click", () => {
    SORT = { col: h.dataset.sort, dir: SORT.col === h.dataset.sort ? -SORT.dir : (h.dataset.num ? -1 : 1) };
    paintBody(mount);
  }));
  card.querySelectorAll("[data-open]").forEach((b) => b.addEventListener("click", () => {
    const id = Number(b.dataset.open); open.has(id) ? open.delete(id) : open.add(id); paintBody(mount);
  }));
  card.querySelectorAll("[data-ref]").forEach((b) => b.addEventListener("click", () => refModal(mount, ROWS.find((r) => r.id === Number(b.dataset.ref)))));
  update();
}

function th(key, label, numeric) {
  const on = SORT.col === key;
  return `<th data-sort="${key}" ${numeric ? 'data-num="1" style="text-align:right"' : ""} tabindex="0">${esc(label)}<span class="sarrow" style="${on ? "opacity:1" : ""}">${on ? (SORT.dir > 0 ? "▲" : "▼") : "↕"}</span></th>`;
}

function rowHtml(r, ed) {
  const s = STATUS[r.status] || { label: r.status, tone: "mute" };
  const flags = [
    !r.parse_ok ? chip("Check figures", "bad") : "",
    n(r.po_count) > 1 ? chip(r.is_latest ? `v${r.po_seq} of ${r.po_count}` : `old v${r.po_seq}`, r.is_latest ? "info" : "mute") : "",
  ].join(" ");
  return `<tr>
    ${ed ? `<td class="selcol"><input type="checkbox" data-sel="${r.id}" ${selected.has(r.id) ? "checked" : ""} aria-label="Select ${esc(r.po_number)}"></td>` : ""}
    <td style="white-space:nowrap">${r.pdf_url ? `<a href="${esc(r.pdf_url)}" target="_blank" rel="noopener" title="Open the PO PDF">📄 ${esc(r.po_number)}</a>` : esc(r.po_number)}
      <div class="muted" style="font-size:11px">${esc(r.kurtains_order || "")}</div></td>
    <td><b>${esc(r.order_id)}</b></td>
    <td style="white-space:nowrap">${esc(fmtDate(r.po_date))}</td>
    <td>${esc(r.customer_name || "—")}${flags ? `<div style="margin-top:3px">${flags}</div>` : ""}</td>
    <td>${esc(r.city || "—")}</td>
    <td style="white-space:nowrap">${esc(fmtDate(r.install_date))}<div class="muted" style="font-size:11px">${esc(r.install_slot || "")}</div></td>
    <td style="text-align:center">${esc(r.line_count ?? "—")}</td>
    <td style="text-align:right;white-space:nowrap"><b>${money(r.total_ex_vat)}</b></td>
    <td style="text-align:right;white-space:nowrap">${money(r.total_inc_vat)}</td>
    <td>${chip(s.label, s.tone)}${r.status_note ? `<div class="muted" style="font-size:11px;max-width:180px">${esc(r.status_note)}</div>` : ""}</td>
    <td>${esc(r.finance_ref || "")}${ed ? ` <button class="btn ghost sm" data-ref="${r.id}" title="Set finance ref / note">✎</button>` : ""}</td>
    <td><button class="btn ghost sm" data-open="${r.id}" aria-expanded="${open.has(r.id)}">${open.has(r.id) ? "▲" : "▼"} Lines</button></td>
  </tr>`;
}

function detailRow(r, ed) {
  const span = ed ? 13 : 12;
  const tr = el(`<table><tbody><tr class="detail"><td colspan="${span}" style="background:#f7fafb"><div class="muted">Loading lines…</div></td></tr></tbody></table>`).querySelector("tr");
  const td = tr.querySelector("td");
  loadLines(r.id).then(({ lines, events }) => {
    td.innerHTML = `
      <div class="row" style="gap:18px;flex-wrap:wrap;font-size:12px;margin-bottom:8px">
        <span><b>Site:</b> ${esc(r.install_site || "—")}</span>
        <span><b>Phone:</b> ${esc(r.customer_phone || "—")}</span>
        <span><b>Production:</b> ${esc(r.production_supplier || "—")} · <b>Installation:</b> ${esc(r.installation_supplier || "—")}</span>
        <span><b>Email:</b> ${esc(fmtDateTime(r.email_at))}</span>
        ${r.parse_note ? `<span style="color:var(--bad,#b3261e)"><b>Note from reading the PDF:</b> ${esc(r.parse_note)}</span>` : ""}
      </div>
      <table class="dense"><thead><tr><th>#</th><th>SKU</th><th>Product</th><th>Window / area</th><th>Unit</th>
        <th style="text-align:right">Qty</th><th style="text-align:right">Unit cost</th><th style="text-align:right">Ex VAT</th></tr></thead><tbody>
        ${lines.map((l) => `<tr><td>${l.line_no}</td><td>${esc(l.sku || "")}</td><td>${esc(l.product || "")}
            ${l.details ? `<div class="muted" style="font-size:11px">${esc(l.details)}</div>` : ""}</td>
          <td>${esc(l.window_name || "")}</td><td>${esc(l.unit || "")}</td>
          <td style="text-align:right">${esc(l.quantity ?? "")}</td><td style="text-align:right">${money(l.unit_cost)}</td>
          <td style="text-align:right"><b>${money(l.amount)}</b></td></tr>`).join("")}
        <tr><td colspan="7" style="text-align:right"><b>Total without VAT (PDF)</b></td><td style="text-align:right"><b>${money(r.total_ex_vat)}</b></td></tr>
      </tbody></table>
      ${events.length ? `<div style="margin-top:8px;font-size:12px"><b>History</b><ul style="margin:4px 0 0 18px;padding:0">
        ${events.map((e) => `<li>${esc(fmtDateTime(e.at))} · ${esc(e.by_email || "")} · ${e.from_status === e.to_status ? "" : `${esc(STATUS[e.from_status]?.label || e.from_status || "")} → ${esc(STATUS[e.to_status]?.label || e.to_status)}`}${e.note ? ` · ${esc(e.note)}` : ""}</li>`).join("")}</ul></div>` : ""}`;
  }).catch((e) => { td.innerHTML = `<div class="muted">Could not load the lines: ${esc(e.message || String(e))}</div>`; });
  return tr;
}

async function loadLines(id) {
  if (!lineCache.has(id)) {
    const [lines, events] = await Promise.all([
      apiAll(`/rest/v1/reverse_invoice_line?invoice_id=eq.${id}&select=*&order=line_no`),
      apiAll(`/rest/v1/reverse_invoice_event?invoice_id=eq.${id}&select=*&order=at.desc`),
    ]);
    lineCache.set(id, { lines: lines || [], events: events || [] });
  }
  return lineCache.get(id);
}

/* ---------------------------------------------------------------- writes */
function statusModal(mount, status) {
  const ids = [...selected];
  const s = STATUS[status];
  const m = modal(`<h3 style="margin-top:0">Mark ${ids.length} PO${ids.length === 1 ? "" : "s"} as ${esc(s.label)}</h3>
    <label class="f">Note (optional, saved on every selected PO)</label>
    <textarea name="note" rows="3" style="width:100%" placeholder="e.g. invoiced in batch 12, waiting for Kurtains to confirm the price"></textarea>
    <div class="row" style="gap:8px;margin-top:12px;justify-content:flex-end">
      <button class="btn ghost" data-cancel>Cancel</button><button class="btn primary" data-ok>Mark ${esc(s.label)}</button></div>`);
  const root = m.root;
  root.querySelector("[data-cancel]").addEventListener("click", m.close);
  root.querySelector("[data-ok]").addEventListener("click", async (ev) => {
    ev.target.disabled = true;
    try {
      const changed = await rpc("fn_rinv_set_status", { p_ids: ids, p_status: status, p_note: root.querySelector("[name=note]").value || null });
      toast(`${changed} PO${changed === 1 ? "" : "s"} marked ${s.label}`, "ok");
      root.remove();
      selected.clear(); ids.forEach((id) => lineCache.delete(id));
      await load(); paint(mount);
    } catch (e) { toast(e.message || String(e), "bad"); ev.target.disabled = false; }
  });
}

function refModal(mount, r) {
  if (!r) return;
  const m = modal(`<h3 style="margin-top:0">${esc(r.po_number)} · order ${esc(r.order_id)}</h3>
    <label class="f">Finance reference (your invoice number)</label><input type="text" name="ref" value="${esc(r.finance_ref || "")}" style="width:100%">
    <label class="f" style="margin-top:8px">Note</label><textarea name="note" rows="3" style="width:100%">${esc(r.status_note || "")}</textarea>
    <div class="row" style="gap:8px;margin-top:12px;justify-content:flex-end">
      <button class="btn ghost" data-cancel>Cancel</button><button class="btn primary" data-ok>Save</button></div>`);
  const root = m.root;
  root.querySelector("[data-cancel]").addEventListener("click", m.close);
  root.querySelector("[data-ok]").addEventListener("click", async (ev) => {
    ev.target.disabled = true;
    try {
      await rpc("fn_rinv_set_ref", { p_id: r.id, p_ref: root.querySelector("[name=ref]").value, p_note: root.querySelector("[name=note]").value });
      toast("Saved", "ok"); root.remove(); lineCache.delete(r.id);
      await load(); paint(mount);
    } catch (e) { toast(e.message || String(e), "bad"); ev.target.disabled = false; }
  });
}

/* ---------------------------------------------------------------- Excel */
async function exportXlsx(rows) {
  if (!rows.length) { toast("Nothing to export", "warn"); return; }
  loading(true, "Building the Excel…");
  try {
    const ids = rows.map((r) => r.id);
    const lines = [];
    for (let i = 0; i < ids.length; i += 150) {
      lines.push(...(await apiAll(`/rest/v1/reverse_invoice_line?invoice_id=in.(${ids.slice(i, i + 150).join(",")})&select=*&order=invoice_id,line_no`) || []));
    }
    const byId = new Map(rows.map((r) => [r.id, r]));
    const inv = rows.map((r) => ({
      "PO number": r.po_number, "Kurtains ORD": r.kurtains_order || "", "Order ID": r.order_id,
      "PO version": r.po_seq ?? "", "Latest PO": r.is_latest ? "Yes" : "No", "PO date": r.po_date || "",
      "Customer": r.customer_name || "", "Phone": r.customer_phone || "", "Site": r.install_site || "", "City": r.city || "",
      "Install date": r.install_date || "", "Install slot": r.install_slot || "",
      "Production supplier": r.production_supplier || "", "Installation supplier": r.installation_supplier || "",
      "Lines": r.line_count ?? "", "SKUs": r.skus || "", "Currency": r.currency || "AED",
      "Total ex VAT": n(r.total_ex_vat), "VAT 5%": n(r.vat_5), "Total with VAT": n(r.total_inc_vat),
      "Status": STATUS[r.status]?.label || r.status, "Status note": r.status_note || "", "Status by": r.status_by || "",
      "Status at": r.status_at ? fmtDateTime(r.status_at) : "", "Finance ref": r.finance_ref || "",
      "Figures check": r.parse_ok ? "OK" : "CHECK", "Reading note": r.parse_note || "",
      "PDF": r.pdf_url || "", "Email received": r.email_at ? fmtDateTime(r.email_at) : "",
    }));
    const ln = lines.map((l) => {
      const r = byId.get(l.invoice_id) || {};
      return { "PO number": r.po_number, "Order ID": r.order_id, "Customer": r.customer_name || "", "Status": STATUS[r.status]?.label || "",
        "Line": l.line_no, "SKU": l.sku || "", "Product": l.product || "", "Window / area": l.window_name || "",
        "Unit": l.unit || "", "Quantity": n(l.quantity), "Unit cost": n(l.unit_cost), "Amount ex VAT": n(l.amount), "Details": l.details || "" };
    });
    await downloadXlsx(`Reverse_Invoices_${today()}.xlsx`, [{ name: "Purchase orders", rows: inv }, { name: "Lines", rows: ln }]);
  } catch (e) { toast(e.message || String(e), "bad"); }
  loading(false);
}
