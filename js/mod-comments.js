/* Comments - per-line review, and the default screen under Insights.
 *
 * A coordinator is expected to read every line of every order. Before this there was no way to
 * record that they had, so the only evidence of a line having been looked at was that nothing had
 * gone wrong yet. This page is the record: 4,409 lines, each carrying the order-form columns the
 * coordinators actually read from, and each markable.
 *
 * Marks are MULTIPLE per line and Unread is the absence of them - see LINE_REVIEW_STATUSES. Every
 * change is logged with who made it (line_review_event), because "who signed this off" is the
 * question this page exists to answer.
 *
 * Three things fight for attention here and each gets a distinct treatment:
 *   * which order you are in    - alternating bands BY ORDER, never by row
 *   * what you have done        - read lines fade back
 *   * what procurement must act on - roman blinds we produce, pelmet boxes, eyelet/ring, in a
 *                                    bright cell that also names the requirement in words
 */
import { apiAll, isSignedIn, submit, currentActor, queueDepth, isViewer } from "./api.js";
import { tr, tv } from "./i18n.js";
import { LINE_REVIEW_STATUSES, PROCUREMENT_REQS, FABRIC_RECV_STATES, PAGE_SIZE } from "./config.js";
import {
  $, esc, el, chip, num, toast, loading, modal, downloadCsv, today, progressBar,
  selectHtml, confirmSheet,
} from "./ui.js";
import { renderFilterBar, toQuery, deriveOptions, activeCount, vals } from "./filters.js";
import { syncBar } from "./sync.js";

/* v_ops_line_review is the only view carrying the last three. fabstatus is the roster's
 * fabric_recv_state carried onto every line (25 Sep 2026), so it answers for the whole order. */
const CAPS = { prodstate: true, procurement: true, review: true, poversion: true, fabstatus: true };

/* The 22 columns the coordinators asked for, in the order they read them - which is the order of
 * the order form itself, not of the database. `wide` marks the free-text ones that need room. */
const COLS = [
  { k: "issue_flag", key: "rev.issueFlag",
    fmt: (v) => chip(v || "—", v === "Issue" ? "warn" : "mute") },
  { k: "window_ref", key: "f.windowRef", bold: 1 },
  { k: "linkage", key: "rev.linkage" },
  { k: "supplier_type", key: "rev.supplierType" },
  { k: "commercial_name", key: "f.commercial", wide: 1 },
  { k: "window_name", key: "rev.windowName" },
  { k: "optional_comment", key: "f.comment", wide: 1 },
  { k: "remark", key: "rev.remarks", remark: 1 },        // free text per line, typed here (28 Oct 2026)
  { k: "installation_notes", key: "col.installNotes", wide: 1 },
  { k: "fabric_1_bottom_stitch", key: "rev.f1Bottom" },
  { k: "fabric_2_bottom_stitch", key: "rev.f2Bottom" },
  { k: "quantity", key: "rev.quantity" },
  { k: "adjusted_width", key: "rev.adjWidth" },
  { k: "adjusted_height", key: "rev.adjHeight" },
  { k: "height_variation", key: "rev.heightVar" },
  { k: "brackets", key: "rep.brackets" },
  { k: "opening", key: "rev.opening" },
  { k: "pooling", key: "rev.pooling" },
  { k: "fabric_1_new", key: "rev.f1New" },
  { k: "fabric_1_quantity", key: "rev.f1Qty" },
  { k: "fabric_2_new", key: "rev.f2New" },
  { k: "fabric_2_quantity", key: "rev.f2Qty" },
];

const SELECT = ["line_id", "order_id", "line_no", "marks", "marks_actioned", "is_read",
  "open_follow_ups", "procurement_req", "customer_name", "installation_date", "version_no",
  "fabric_recv_state", ...COLS.map((c) => c.k)].join(",");

/* Which procurement requirement, if any, a given column is evidence of - so the highlight lands on
 * the cell that explains it rather than washing the whole row. */
const PROC_COL = {
  commercial_name: ["roman_production", "pelmet", "eyelet"],
  supplier_type: ["roman_production"],
};

let OPTIONS = null;
let SHOWN = 300;     // rows drawn at once; the rest come on demand - see the Show more button

/* Apply one mark to a set of lines. Shared by "Mark all" and by the selection bar, so the two can
 * never drift into behaving differently.
 *
 * Sent as ONE call per chunk rather than one per line: 4,000 lines as 4,000 queued RPCs is several
 * minutes of round trips. Still queued like every other write, so it survives a van with no signal. */
const MARK_CHUNK = 1000;

function markSheet(targetRows, after, syncRows) {
  const n = targetRows.length;
  if (!n) return;
  const m = modal(`
    <h3>${esc(tr("rev.markAll", { n }))}</h3>
    <p class="muted" style="margin:4px 0 12px">${esc(tr("rev.markAllBody", { n }))}</p>
    <div style="margin-bottom:10px"><label class="f">${esc(tr("rev.marks"))}</label>
      ${selectHtml("bulkstatus",
          LINE_REVIEW_STATUSES.map((s) => ({ value: s.value, label: tr(s.key) })), "read")}</div>
    <label style="display:flex;gap:8px;align-items:center;margin-bottom:10px">
      <input type="checkbox" name="bulkoff"> ${esc(tr("rev.markAllRemove"))}</label>
    <div class="row" style="justify-content:flex-end">
      <button class="btn ghost" data-no>${esc(tr("act.cancel"))}</button>
      <button class="btn primary" data-yes>${esc(tr("act.save"))}</button>
    </div>`);

  m.sheet.querySelector("[data-no]").onclick = m.close;
  m.sheet.querySelector("[data-yes]").onclick = async () => {
    const status = m.sheet.querySelector('[name="bulkstatus"]').value;
    const on = !m.sheet.querySelector('[name="bulkoff"]').checked;
    m.close();
    if (!await confirmSheet(tr("rev.markAll", { n }), tr("rev.markAllConfirm", { n }))) return;
    await applyMark(targetRows, status, on, after, syncRows ? () => syncRows(targetRows, status, on) : null);
  };
}

/* The write behind every bulk path. The toast used to say "{n} updated" whatever happened - the
 * requested count, never checked against submit()'s answer - so a Mark all that changed nothing, or
 * one the server parked, read exactly like success. It now says how many lines actually move (from
 * the marks the rows already carry) and says so plainly when a chunk queued or failed. */
async function applyMark(targetRows, status, on, after, local) {
  const n = targetRows.length;
  const changes = targetRows.filter((r) => (r.marks || []).includes(status) !== on).length;
  const results = [];
  loading(true, tr("rev.linesWorking", { n }));
  try {
    for (let i = 0; i < n; i += MARK_CHUNK) {
      results.push(await submit("fn_ops_set_line_review_bulk", {
        p_line_ids: targetRows.slice(i, i + MARK_CHUNK).map((r) => r.line_id),
        p_status: status, p_on: on,
        p_actor: currentActor(), p_op: crypto.randomUUID(),
      }));
    }
  } finally { loading(false); }
  if (after) after();

  const failed = results.filter((r) => r.status === "failed");
  if (failed.length) toast(failed[0].error || tr("t.failed", { n: failed.length }), "bad");
  else if (results.some((r) => r.status === "queued")) toast(tr("t.queued"), "");
  else if (!changes) toast(tr("rev.linesNoop", { n }), "");
  else toast(tr("rev.linesDone", { c: changes, n }), "ok");
  /* A full re-render refetches 4,000 lines and puts the page back at the top, which is where the
   * coordinator was NOT working (28 Oct 2026). When the page can update the rows it already holds,
   * it does so in place; a failed chunk still re-renders so the screen shows what the server holds. */
  if (local && !failed.length) local();
  else window.dispatchEvent(new CustomEvent("ops:rerender"));
}

export async function render(mount, state, setFilters) {
  if (!isSignedIn()) return;

  /* The queue indicator used to come from the Insights container this screen sat inside. It is its
   * own tab now, and marking lines is a write like any other - somebody in a lift needs to see that
   * their ticks are queued rather than lost. */
  mount.innerHTML = `<div class="sectionbar"><span class="seg" id="pocity" role="group" aria-label="${esc(tr("f.city"))}"></span><span id="posync"></span></div>
                     <div id="cfbar"></div><div id="cbody"></div>`;
  $("#posync", mount).appendChild(syncBar());

  /* City, in view without opening the filters (user, 17 Dec 2026). Same filter as the City field in the bar. */
  const cities = vals(state.filters, "city");
  const pocity = $("#pocity", mount);
  pocity.innerHTML = ["", "Dubai", "Abu Dhabi"].map((c) => {
    const on = c ? cities.length === 1 && cities[0] === c : !cities.length;
    return `<button type="button" data-city="${esc(c)}" class="${on ? "on" : ""}" aria-pressed="${on}">${esc(c || tr("f.allCities"))}</button>`;
  }).join("");
  pocity.addEventListener("click", (e) => {
    const b = e.target.closest("[data-city]");
    if (b) setFilters({ ...state.filters, city: b.dataset.city ? [b.dataset.city] : [] });
  });

  if (!OPTIONS) {
    try {
      const all = await apiAll("/rest/v1/v_ops_order_roster?select=city,sheet_status,stitching_types,commercial_names,window_refs,fabric_1_codes,fabric_2_codes,version_no");
      OPTIONS = deriveOptions(all);
    } catch (e) { OPTIONS = deriveOptions([]); }
  }

  const bar = $("#cfbar", mount);
  const box = $("#cbody", mount);
  const paintBar = () => renderFilterBar(bar, state, OPTIONS, (f) => setFilters(f), CAPS);
  paintBar();

  loading(true, tr("t.loading"));
  let rows = [];
  try {
    /* The line view only carries the city printed on the PO, which is empty on most lines. The order list
     * also takes it from the installation sheet, so the city filter is applied from there (17 Dec 2026). */
    const [lines, orderCity] = await Promise.all([
      apiAll(
        `/rest/v1/v_ops_line_review?select=${SELECT}` +
        `&order=installation_date.desc.nullslast,order_id.desc,line_no.asc` +
        toQuery({ ...state.filters, city: [] }, CAPS), PAGE_SIZE),
      cities.length ? apiAll("/rest/v1/v_ops_order_roster?select=order_id,city&order=order_id.asc") : null,
    ]);
    const cityOf = new Map((orderCity || []).map((r) => [String(r.order_id), r.city]));
    rows = !cities.length ? lines
      : lines.filter((r) => cities.includes(cityOf.get(String(r.order_id)) || "__none__"));
  } catch (e) {
    loading(false);
    box.innerHTML = `<div class="card"><span class="err">${esc(e.message)}</span></div>`;
    return;
  }
  loading(false);

  state.count = rows.length;
  paintBar();

  if (!rows.length) {
    const msg = activeCount(state.filters, CAPS) ? tr("t.empty") : tr("t.emptyUnfiltered");
    box.innerHTML = `<div class="card"><span class="muted">${esc(msg)}</span></div>`;
    return;
  }

  /* ---- how far the reading has got, over the filtered set */
  const readCount = () => rows.filter((r) => r.is_read).length;
  const openCount = () => rows.reduce((a, r) => a + (Number(r.open_follow_ups) || 0), 0);
  const head = el(`
    <div class="card row" style="justify-content:space-between;gap:10px;flex-wrap:wrap">
      <span class="revprogress">${progressBar(readCount(), rows.length)}
        <span data-progress>${esc(tr("rev.progress", { n: readCount(), m: rows.length }))}</span>
        <span data-open>${openCount() ? chip(tr("rev.open", { n: openCount() }), "warn", "!") : ""}</span>
      </span>
      <span class="row" style="gap:6px">
        ${isViewer() ? "" : `<button class="btn sm primary" data-markall
             >${esc(tr("rev.markAll", { n: rows.length }))}</button>`}
        <button class="btn sm" data-expand>${esc(tr("rev.expandAll"))}</button>
        <button class="btn sm" data-collapse>${esc(tr("rev.collapseAll"))}</button>
        <button class="btn sm" data-csv>${esc(tr("dash.csv"))}</button>
      </span>
    </div>`);
  box.appendChild(head);

  /* Mark every line the filter returned, in one go.
   *
   * This acts on the WHOLE filtered set, not on what is drawn - 300 rows are on screen and 4,409 may
   * match, and "select all" meaning "the first 300" is how a coordinator ends up believing they have
   * read an order they never saw. The count in the button is the real number, and the confirmation
   * repeats it. */
  const markAllBtn = head.querySelector("[data-markall]");
  if (markAllBtn) markAllBtn.addEventListener("click", () => markSheet(rows, null, syncRows));

  const refreshHead = () => {
    head.querySelector("[data-progress]").textContent =
      tr("rev.progress", { n: readCount(), m: rows.length });
    head.querySelector("[data-open]").innerHTML =
      openCount() ? chip(tr("rev.open", { n: openCount() }), "warn", "!") : "";
    const bar2 = head.querySelector(".progress");
    if (bar2) bar2.outerHTML = progressBar(readCount(), rows.length);
  };

  head.querySelector("[data-csv]").addEventListener("click", () =>
    downloadCsv(`line_review_${today()}.csv`, rows.map((r) => {
      const o = { order_id: r.order_id, [tr("col.version")]: r.version_no,
                  [tr("f.fabricStatus")]: tv(FABRIC_RECV_STATES, r.fabric_recv_state) };
      COLS.forEach((c) => { o[tr(c.key)] = r[c.k]; });
      o[tr("rev.marks")] = (r.marks || []).map((s) => tv(LINE_REVIEW_STATUSES, s)).join(" | ");
      o[tr("rev.actioned")] = (r.marks_actioned || []).map((s) => tv(LINE_REVIEW_STATUSES, s)).join(" | ");
      o[tr("proc.title")] = (r.procurement_req || []).map((p) => tv(PROCUREMENT_REQS, p)).join(" | ");
      return o;
    })));

  /* Row selection, for marking a subset rather than the whole filter.
   *
   * The tick box in the header selects the rows CURRENTLY DRAWN, which is not the same as the rows
   * the filter matched - 300 against 4,463 here. Conflating the two is how somebody ends up believing
   * they signed off an order they never saw, so the bar says which of the two it is holding and
   * offers to widen it explicitly. */
  const selected = new Set();
  let wholeFilter = false;

  const selbar = el(`
    <div class="selbar" hidden>
      <b class="selcount"></b>
      <button class="btn sm" data-act="all">${esc(tr("rev.selectMatching", { n: rows.length }))}</button>
      <button class="btn sm primary" data-act="mark">${esc(tr("rev.markSelected"))}</button>
      <button class="btn ghost sm" data-act="none">${esc(tr("bulk.clear"))}</button>
    </div>`);
  box.appendChild(selbar);

  const selCount = () => (wholeFilter ? rows.length : selected.size);
  const updateSel = () => {
    selbar.hidden = selCount() === 0 || isViewer();
    selbar.querySelector(".selcount").textContent = tr("act.selected", { n: selCount() });
    // widening only makes sense while a partial set is held
    selbar.querySelector('[data-act="all"]').hidden = wholeFilter || rows.length === selected.size;
    selbar.querySelectorAll("tr");
  };

  const clearSel = () => {
    selected.clear(); wholeFilter = false;
    box.querySelectorAll("input[data-sel], input[data-selall]").forEach((cb) => { cb.checked = false; });
    box.querySelectorAll("table.rev tbody tr.selected").forEach((t) => t.classList.remove("selected"));
    updateSel();
  };

  selbar.querySelector('[data-act="none"]').addEventListener("click", clearSel);
  selbar.querySelector('[data-act="all"]').addEventListener("click", () => {
    wholeFilter = true;
    updateSel();
    toast(tr("rev.selectedMatching", { n: rows.length }), "");
  });
  selbar.querySelector('[data-act="mark"]').addEventListener("click", () =>
    markSheet(wholeFilter ? rows : rows.filter((r) => selected.has(String(r.line_id))), clearSel, syncRows));

  const wrap = el(`<div class="card revwrap" style="padding:0"></div>`);
  const table = el(`
    <table class="rev">
      <thead><tr>
        ${isViewer() ? "" : `<th class="selcol"><input type="checkbox" data-selall
              aria-label="${esc(tr("bulk.selectAll"))}" title="${esc(tr("bulk.selectAll"))}"></th>`}
        <th>${esc(tr("col.order"))}</th>
        ${isViewer() ? "" : `<th>${esc(tr("rev.read"))}</th>`}
        <th>${esc(tr("rev.marks"))}</th>
        ${COLS.map((c) => `<th>${esc(tr(c.key))}</th>`).join("")}
      </tr></thead>
      <tbody></tbody>
    </table>`);
  const tb = table.querySelector("tbody");
  wrap.appendChild(table);
  box.appendChild(wrap);

  const more = el(`<div class="row" style="justify-content:center;margin-top:10px"></div>`);
  box.appendChild(more);

  /* Alternating bands are assigned by ORDER, walking the rows in the order they are drawn, so an
   * order stays one colour however many lines it has. */
  const bandOf = new Map();
  let band = 0, lastOrder = null;
  rows.forEach((r) => {
    if (r.order_id !== lastOrder) { band ^= 1; lastOrder = r.order_id; }
    bandOf.set(r.line_id, band);
  });

  const cellValue = (c, r) => {
    const v = r[c.k];
    if (c.fmt) return c.fmt(v, r);
    if (v === null || v === undefined || v === "") return `<span class="muted">—</span>`;
    return esc(String(v));
  };

  // the order's fabric state, shown once on its first row so the filter's answer is visible
  const fabChip = (r) => {
    const s = FABRIC_RECV_STATES.find((x) => x.value === r.fabric_recv_state);
    return s ? `<div style="margin-top:3px">${chip(tr(s.key), s.tone)}</div>` : "";
  };

  const procChips = (r) => (r.procurement_req || [])
    .map((p) => chip(tv(PROCUREMENT_REQS, p), "warn", "!")).join(" ");

  /* Mark a whole order read from its first row, without filtering down to it first. It covers the
   * order's lines in the FILTERED set, drawn or not - the same rule as Mark all - and the confirm
   * says how many are still unread, so it is never a blind tick. */
  const orderRows = new Map();
  rows.forEach((r) => {
    if (!orderRows.has(r.order_id)) orderRows.set(r.order_id, []);
    orderRows.get(r.order_id).push(r);
  });

  const orderMarkHtml = (orderId) => {
    if (isViewer()) return "";
    const lines = orderRows.get(orderId) || [];
    return lines.every((x) => x.is_read)
      ? `<div style="margin-top:4px">${chip(tr("rev.orderAllRead"), "ok", "✓")}</div>`
      : `<button class="btn sm" data-markorder="${esc(orderId)}" style="margin-top:4px"
           >${esc(tr("rev.markOrder"))}</button>`;
  };

  /* ---- expand / collapse. An order's first row always shows; collapsing hides the rest of its lines. */
  const collapsed = new Set();
  const paintOrder = (o) => {
    const closed = collapsed.has(o);
    tb.querySelectorAll(`tr[data-order="${CSS.escape(o)}"]`).forEach((t) => {
      if (!t.classList.contains("firstofblock")) t.classList.toggle("collapsed", closed);
      const tg = t.querySelector("[data-toggle]");
      if (tg) { tg.textContent = closed ? "▸" : "▾"; tg.setAttribute("aria-expanded", closed ? "false" : "true"); }
    });
  };
  head.querySelector("[data-collapse]").addEventListener("click", () => {
    orderRows.forEach((l, o) => { if (l.length > 1) collapsed.add(o); });
    orderRows.forEach((l, o) => paintOrder(o));
  });
  head.querySelector("[data-expand]").addEventListener("click", () => {
    collapsed.clear();
    orderRows.forEach((l, o) => paintOrder(o));
  });

  /* ---- in-place update after a bulk mark, so the page stays where the coordinator is working */
  function syncRows(targetRows, status, on) {
    const touched = new Set();
    targetRows.forEach((r) => {
      const m = new Set(r.marks || []), a = new Set(r.marks_actioned || []);
      if (on) m.add(status); else { m.delete(status); a.delete(status); }
      r.marks = Array.from(m); r.marks_actioned = Array.from(a);
      r.is_read = m.has("read");
      r.open_follow_ups = r.marks.filter((x) => x !== "read" && !a.has(x)).length;
      touched.add(r.order_id);
      const t = tb.querySelector(`tr[data-line="${CSS.escape(String(r.line_id))}"]`);
      if (t && t.sync) t.sync();
    });
    touched.forEach((o) => {
      const cell = tb.querySelector(`tr[data-order="${CSS.escape(o)}"] [data-ordmark]`);
      if (cell) cell.innerHTML = orderMarkHtml(o);
    });
    refreshHead();
  }

  wrap.addEventListener("click", async (e) => {
    const tg = e.target.closest("[data-toggle]");
    if (tg) {
      const o = tg.dataset.toggle;
      if (collapsed.has(o)) collapsed.delete(o); else collapsed.add(o);
      paintOrder(o);
      return;
    }
    const b = e.target.closest("[data-markorder]");
    if (!b) return;
    const o = b.dataset.markorder;
    const lines = orderRows.get(o) || [];
    const u = lines.filter((x) => !x.is_read).length;
    if (!await confirmSheet(tr("rev.markOrder"),
        tr("rev.markOrderConfirm", { n: lines.length, o, u }))) return;
    await applyMark(lines, "read", true, null, () => syncRows(lines, "read", true));
  });

  function drawRow(r, isFirstOfOrder) {
    const marks = new Set(r.marks || []);
    const actioned = new Set(r.marks_actioned || []);
    const tr1 = el(`
      <tr class="ord${bandOf.get(r.line_id) ? "B" : "A"}${r.is_read ? " isread" : ""}${
          isFirstOfOrder ? " firstofblock" : collapsed.has(r.order_id) ? " collapsed" : ""}"
          data-line="${esc(r.line_id)}" data-order="${esc(r.order_id)}">
        ${isViewer() ? "" : `<td class="selcol"><input type="checkbox" data-sel
              value="${esc(r.line_id)}" aria-label="${esc(r.window_ref || r.line_id)}"></td>`}
        <td>${isFirstOfOrder
              ? `${(orderRows.get(r.order_id) || []).length > 1
                    ? `<button class="revtoggle" data-toggle="${esc(r.order_id)}" aria-expanded="${collapsed.has(r.order_id) ? "false" : "true"}"
                         title="${esc(tr("rev.collapseAll"))} / ${esc(tr("rev.expandAll"))}">${collapsed.has(r.order_id) ? "▸" : "▾"}</button>` : ""}<b>${esc(r.order_id)}</b>${
                  // a revised PO is the one worth re-reading, so it is called out rather than left
                  // to the filter; v1 is every other order and would be noise on 4,000 rows
                  Number(r.version_no) > 1 ? " " + chip("v" + r.version_no, "warn") : ""
                }<div class="muted">${esc(r.customer_name || "")}</div>${fabChip(r)}<div data-ordmark>${orderMarkHtml(r.order_id)}</div>`
              : `<span class="muted">${esc(r.order_id)}</span>`}</td>
        ${isViewer() ? "" : `<td><input type="checkbox" data-read${marks.has("read") ? " checked" : ""}
              aria-label="${esc(tr("rev.read"))} ${esc(r.window_ref || r.line_id)}"
              style="width:19px;height:19px;accent-color:var(--brand);cursor:pointer"></td>`}
        <td><span class="revmarks" data-markcell></span></td>
        ${COLS.map((c) => {
          if (c.remark) {
            return `<td class="remarkcell">${isViewer()
              ? esc(r.remark || "")
              : `<textarea data-remark rows="1" placeholder="${esc(tr("rev.remarks"))}"
                   aria-label="${esc(tr("rev.remarks"))} ${esc(r.window_ref || r.line_id)}">${esc(r.remark || "")}</textarea>`}</td>`;
          }
          const hit = (PROC_COL[c.k] || []).filter((p) => (r.procurement_req || []).includes(p));
          return `<td class="${c.wide ? "wide " : ""}${hit.length ? "procreq" : ""}">${
            c.bold ? "<b>" : ""}${cellValue(c, r)}${c.bold ? "</b>" : ""}${
            hit.length ? `<div style="margin-top:3px">${procChips(r)}</div>` : ""}</td>`;
        }).join("")}
      </tr>`);

    const markCell = tr1.querySelector("[data-markcell]");
    const paintMarks = () => {
      const others = LINE_REVIEW_STATUSES.filter((s) => s.value !== "read" && marks.has(s.value));
      markCell.innerHTML = others.map((s) =>
        `<button data-mark="${esc(s.value)}" class="on${actioned.has(s.value) ? " done" : ""}"
                 title="${esc(actioned.has(s.value) ? tr("rev.actioned") : tr("rev.markActioned"))}"
        >${actioned.has(s.value) ? "✓ " : ""}${esc(tr(s.key))}</button>`).join("")
        + (isViewer() ? "" : `<button data-open-marks title="${esc(tr("rev.markLine"))}">⋯</button>`);
    };
    paintMarks();

    /* One RPC per change through the offline queue, like every other write here. fn_ops_set_line_review
     * is set-state, so a replay in a van does nothing the second time. */
    const send = async (status, on, act) => {
      await submit("fn_ops_set_line_review", {
        p_line_id: r.line_id, p_status: status, p_on: on,
        p_actioned: act === undefined ? null : act,
        p_actor: currentActor(), p_op: crypto.randomUUID(),
      });
    };

    const readBox = tr1.querySelector("[data-read]");
    if (readBox) {
      readBox.addEventListener("change", async () => {
        const on = readBox.checked;
        if (on) marks.add("read"); else marks.delete("read");
        r.is_read = on;
        r.marks = Array.from(marks);
        tr1.classList.toggle("isread", on);
        refreshHead();
        await send("read", on);
        if (queueDepth()) toast(tr("t.queued"), "");
      });
    }

    /* A bulk mark changes r.marks from outside; this redraws the row from r so nothing here is stale. */
    tr1.sync = () => {
      marks.clear(); (r.marks || []).forEach((s) => marks.add(s));
      actioned.clear(); (r.marks_actioned || []).forEach((s) => actioned.add(s));
      if (readBox) readBox.checked = marks.has("read");
      tr1.classList.toggle("isread", marks.has("read"));
      paintMarks();
    };

    // the remark is saved when the box loses focus with a changed value, through the same offline queue
    const remarkBox = tr1.querySelector("[data-remark]");
    if (remarkBox) remarkBox.addEventListener("change", async () => {
      r.remark = remarkBox.value;
      await submit("fn_ops_set_line_remark", {
        p_line_id: r.line_id, p_remark: remarkBox.value, p_actor: currentActor(), p_op: crypto.randomUUID(),
      });
      toast(queueDepth() ? tr("t.queued") : tr("t.saved"), "ok");
    });

    // tapping a follow-up chip toggles whether it has been actioned; the ⋯ button adds and removes
    markCell.addEventListener("click", async (e) => {
      const b = e.target.closest("button");
      if (!b || isViewer()) return;
      if (b.hasAttribute("data-open-marks")) { openMarkSheet(); return; }
      const s = b.dataset.mark;
      const nowActioned = !actioned.has(s);
      if (nowActioned) actioned.add(s); else actioned.delete(s);
      r.marks_actioned = Array.from(actioned);
      r.open_follow_ups = Array.from(marks).filter((x) => x !== "read" && !actioned.has(x)).length;
      paintMarks();
      refreshHead();
      await send(s, true, nowActioned);
    });

    function openMarkSheet() {
      const m = modal(`
        <h3>${esc(tr("rev.markLine"))}</h3>
        <p class="muted" style="margin:4px 0 12px">${esc(r.order_id)} · ${esc(r.window_ref || "")}</p>
        <div class="memgrid">
          ${LINE_REVIEW_STATUSES.map((s) => `
            <label class="cbrow"><input type="checkbox" value="${esc(s.value)}"${
              marks.has(s.value) ? " checked" : ""}> ${esc(tr(s.key))}</label>`).join("")}
        </div>
        <div class="row" style="justify-content:flex-end;margin-top:14px">
          <button class="btn ghost" data-no>${esc(tr("act.cancel"))}</button>
          <button class="btn primary" data-yes>${esc(tr("act.save"))}</button>
        </div>`);
      m.sheet.querySelector("[data-no]").onclick = m.close;
      m.sheet.querySelector("[data-yes]").onclick = async () => {
        const want = new Set(Array.from(m.sheet.querySelectorAll("input:checked")).map((i) => i.value));
        m.close();
        const changes = [];
        LINE_REVIEW_STATUSES.forEach((s) => {
          if (want.has(s.value) && !marks.has(s.value)) changes.push([s.value, true]);
          if (!want.has(s.value) && marks.has(s.value)) changes.push([s.value, false]);
        });
        changes.forEach(([s, on]) => { if (on) marks.add(s); else { marks.delete(s); actioned.delete(s); } });
        r.marks = Array.from(marks);
        r.marks_actioned = Array.from(actioned);
        r.is_read = marks.has("read");
        r.open_follow_ups = Array.from(marks).filter((x) => x !== "read" && !actioned.has(x)).length;
        if (readBox) readBox.checked = r.is_read;
        tr1.classList.toggle("isread", r.is_read);
        paintMarks();
        refreshHead();
        for (const [s, on] of changes) await send(s, on);
        toast(queueDepth() ? tr("t.queued") : tr("t.saved"), "ok");
      };
    }

    return tr1;
  }

  /* Ticking is delegated, so it keeps working as Show more appends rows. The header box covers the
   * DRAWN rows only - widening to the whole filter is a separate, explicit choice in the bar. */
  wrap.addEventListener("change", (e) => {
    const t = e.target;
    if (t.matches("input[data-selall]")) {
      wrap.querySelectorAll("input[data-sel]").forEach((cb) => {
        cb.checked = t.checked;
        cb.closest("tr").classList.toggle("selected", t.checked);
        if (t.checked) selected.add(cb.value); else selected.delete(cb.value);
      });
      wholeFilter = false;
    } else if (t.matches("input[data-sel]")) {
      if (t.checked) selected.add(t.value); else selected.delete(t.value);
      t.closest("tr").classList.toggle("selected", t.checked);
      wholeFilter = false;
    } else return;
    updateSel();
  });

  let drawn = 0;
  function draw() {
    const upto = Math.min(rows.length, drawn + SHOWN);
    for (let i = drawn; i < upto; i++) {
      const r = rows[i];
      tb.appendChild(drawRow(r, i === 0 || rows[i - 1].order_id !== r.order_id));
    }
    drawn = upto;
    const left = rows.length - drawn;
    more.innerHTML = "";
    if (left > 0) {
      const b = el(`<button class="btn">${esc(tr("rev.showMore", { n: left }))}</button>`);
      b.addEventListener("click", draw);
      more.appendChild(b);
    }
  }
  draw();
}
