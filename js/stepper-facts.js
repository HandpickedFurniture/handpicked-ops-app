/* Day facts for the Step-by-step Scheduler.
 *
 * A line-for-line port of the Schedule skill's build_facts.py (~/.claude/skills/Schedule/scripts),
 * so the app and the skill time an order the same way: windows, layers, pelmets, bend rails, motors,
 * scaffolding and removals -> install minutes, using the rules in sched_settings 'stepper_rules'
 * (the skill's rules.json). Input is fn_sched_day_raw(date): the 3D-sheet rows with the resolver's
 * location, and the PO lines. Change a rule in the settings row, never here; change the counting
 * here AND in build_facts.py, or the two will disagree about how long a job takes.
 *
 * Travel is not built here: the scheduler measures it from the coordinates with the same speed bands.
 */
export const CITY_CENTRE = { "Dubai": [25.2048, 55.2708], "Abu Dhabi": [24.4539, 54.3773],
  "Sharjah": [25.3463, 55.4209], "Ajman": [25.4052, 55.5136], "Al Ain": [24.2075, 55.7447] };

const mins = (s) => { const [h, m] = String(s).slice(0, 5).split(":").map(Number); return h * 60 + m; };
const num = (v) => (v === null || v === undefined || v === "" ? null : Number(v));

/* ---------- Google plus codes, short codes recovered against the city centre ---------- */
const OLC = "23456789CFGHJMPQRVWX";
const PLUS = /\b([23456789CFGHJMPQRVWX]{4,8})\+([23456789CFGHJMPQRVWX]{2,3})\b/i;
function olcDecode(code) {
  code = code.replace("+", "").toUpperCase();
  let lat = 0, lng = 0, res = 20, lastLat = 0, lastLng = 0;
  for (let i = 0; i < Math.min(code.length, 10); i += 2) {
    lat += OLC.indexOf(code[i]) * res; lng += OLC.indexOf(code[i + 1]) * res;
    lastLat = lastLng = res; res /= 20;
  }
  if (code.length > 10) {
    const v = OLC.indexOf(code[10]), row = Math.floor(v / 4), col = v % 4;
    lastLat /= 5; lastLng /= 4; lat += row * lastLat; lng += col * lastLng;
  }
  return [lat - 90 + lastLat / 2, lng - 180 + lastLng / 2];
}
function olcEncodePrefix(lat, lng, n) {
  lat += 90; lng += 180; let out = "", res = 20;
  while (out.length < n) {
    const dl = Math.floor(lat / res), dg = Math.floor(lng / res);
    out += OLC[dl] + OLC[dg]; lat -= dl * res; lng -= dg * res; res /= 20;
  }
  return out.slice(0, n);
}
function olcRecover(short, ref) {
  const [head, tail] = short.toUpperCase().split("+"), pad = 8 - head.length;
  if (pad <= 0) return olcDecode(head + tail);
  const resolution = 20 ** (2 - pad / 2);
  let [lat, lng] = olcDecode(olcEncodePrefix(ref[0], ref[1], pad) + head + tail);
  if (ref[0] + resolution / 2 < lat) lat -= resolution; else if (ref[0] - resolution / 2 > lat) lat += resolution;
  if (ref[1] + resolution / 2 < lng) lng -= resolution; else if (ref[1] - resolution / 2 > lng) lng += resolution;
  return [lat, lng];
}

/* ---------- lines ---------- */
const lower = (l) => (l.commercial_name || "").toLowerCase();
function isBlind(l) {
  /* A cassette line is an add-on of the roller blind on the same window, not a second blind: it is timed on its
   * own at cassette_min (5, user 21 Dec 2026). Until then it matched "roller" and was timed as a 20-minute blind
   * AND counted as one (84500: 15 "windows"). A line the sheet itself marks as a blind (ob > 0) stays a blind. */
  if (!(l.ob || 0) && (l.commercial_name || "").toLowerCase().includes("cassette")) return false;
  const t = ["commercial_name", "product_name", "curtain_type"].map((k) => l[k] || "").join(" ").toLowerCase();
  return (l.ob || 0) > 0 || t.includes("roller") || t.includes("roman") || (t.includes("blind") && !t.includes("tie"));
}
const isCurtain = (l) => (l.oc || 0) > 0 && !isBlind(l);
const stem = (n) => (n || "").trim().replace(/\s*\((sheer|blackout)\)\s*$/i, "").toLowerCase();
const WHOLE = /\b(all|whole|entire|every|complete)\b/i;
/* stairs in a window name or comment -> the crew takes the 4 m ladder (user, 17 Dec 2026). "upstairs" and
 * "up stair" are rooms, not stairs. Keep in step with STAIRS in the OrderDispatch skill's dispatch_lib.py. */
export const STAIRS = /(?<!up )(?<!up-)(?<!down )(?<!down-)\bstair(?:s|case|cases|way|ways|well|wells)?\b/i;
export const LADDER = "Take 4 meter ladder";
const title = (s) => s.replace(/\b\w/g, (c) => c.toUpperCase());

/* limits for the red long-vehicle chips (user, 19 Dec 2026), in cm */
export const LONG_BLIND_CM = 300, LONG_TRACK_1WAY_CM = 300, LONG_TRACK_2WAY_CM = 600;

/* How many windows an order has = the DISTINCT window names on the PO (user, 21 Dec 2026). Counting the
 * timing entries overcounted: every line of a blind package (Roller Blind + Roller Blind Cassette) is a
 * "blind" entry, so 84500 - 8 windows on the PO - showed 15. The entries still drive the minutes (below);
 * only the headline count uses the names. A sheer + blackout pair shares one stem, so it is one window;
 * a line with no usable name has nothing to merge on and counts on its own. Keep in step with
 * count_windows() in the Schedule skill's build_facts.py. */
function countWindows(wins) {
  const names = new Set();
  let unnamed = 0;
  for (const w of wins) {
    if (w.kind === "sample") continue;
    const s = stem(w.name);
    if (!s || s === "0") unnamed += 1; else names.add(s);
  }
  return names.size + unnamed;
}

function orderWork(ls, R) {
  const c = { blinds: 0, curt_1l: 0, curt_2l: 0, pelmet: 0, cassette: 0, flex: 0, motor_windows: 0, remote: 0, removal: 0,
              w_over_std: 0, h_over_tall: 0, h_over_scaffold: 0, max_w: 0, max_h: 0,
              track_cm: 0, track_two_way: false, blind_cm: 0, blind_h: 0,
              // curtain windows by width: [under 300 cm, 300 to 600, over 600], per layer count (user, 22 Dec 2026)
              width_1l: [0, 0, 0], width_2l: [0, 0, 0] };
  const wins = [], groups = new Map();
  for (const l of ls) if (isCurtain(l)) {
    const k = stem(l.window_name) + "|" + l.w;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(l);
  }
  for (const g of groups.values()) {
    const split = g.length === 2 && g.every((x) => /\((sheer|blackout)\)/i.test(x.window_name || ""));
    for (const it of (split ? [g] : g.map((x) => [x]))) {
      const layers = split ? 2 : (it[0].lay || 1);
      const w = Math.max(...it.map((x) => x.w || 0)), h = Math.max(...it.map((x) => x.h || 0));
      const m = (layers >= 2 ? R.curtain_2layer_min : R.curtain_1layer_min) +
                R.width_step_min * Math.ceil(Math.max(w - R.standard_width_cm, 0) / R.width_step_cm);
      // an American or Wave window wider than 600 cm takes double time (user, 22 Dec 2026)
      const wide = w > (R.double_width_cm || 600) && it.some((x) => /american|wave|ripple/i.test(x.st || ""));
      const sample = /just for (the|thr) client to see|\bsample\b/i.test(it[0].cmt || "");
      for (let q = 0; q < (split ? 1 : it[0].qty); q++) {
        wins.push({ kind: sample ? "sample" : "curtain", name: split ? title(stem(it[0].window_name)) : it[0].window_name,
                    layers, w, h, minutes: wide ? m * 2 : m,
                    note: [split ? "split sheer+blackout lines = one 2-layer window" : sample ? "fabric sample on an existing window: hung, not counted as a window" : "",
                           wide ? "wider than 600 cm: double time" : ""].filter(Boolean).join("; ") });
        if (sample) continue;
        c[layers >= 2 ? "curt_2l" : "curt_1l"] += 1;
        if (w > 0) c[layers >= 2 ? "width_2l" : "width_1l"][w < 300 ? 0 : w <= 600 ? 1 : 2] += 1;   // no width on the PO: in no band
        c.w_over_std += w > R.standard_width_cm; c.h_over_tall += h > R.tall_flag_cm; c.h_over_scaffold += h > R.scaffold_height_cm;
        c.max_w = Math.max(c.max_w, w); c.max_h = Math.max(c.max_h, h);
      }
    }
  }
  for (const l of ls) {
    if (!isBlind(l)) continue;
    for (let q = 0; q < l.qty; q++) {
      wins.push({ kind: "blind", name: l.window_name, layers: null, w: l.w || 0, h: l.h || 0, minutes: R.blind_min, note: l.commercial_name || "" });
      c.blinds += 1;
      c.h_over_tall += (l.h || 0) > R.tall_flag_cm; c.h_over_scaffold += (l.h || 0) > R.scaffold_height_cm;
      c.max_w = Math.max(c.max_w, l.w || 0); c.max_h = Math.max(c.max_h, l.h || 0);
    }
  }
  const curtainWindows = c.curt_1l + c.curt_2l;
  const sumQty = (pred) => ls.filter(pred).reduce((a, l) => a + l.qty, 0);
  c.cassette = sumQty((l) => lower(l).includes("cassette"));
  c.pelmet = ls.reduce((a, l) => a + (l.pelmet || 0) * l.qty, 0) || sumQty((l) => lower(l).includes("pelmet"));
  c.flex = sumQty((l) => (l.bend || 0) > 0 || lower(l).includes("bending track") || lower(l).includes("flexible"));
  const motorLines = ls.filter((l) => (l.motor || 0) > 0 || (lower(l).includes("motor") && !lower(l).includes("trunking")));
  c.motor_windows = new Set(motorLines.map((l) => stem(l.window_name))).size;
  c.remote = sumQty((l) => lower(l).includes("remote"));
  /* Long items, for choosing a vehicle (user, 18 Dec 2026). Motorised track: the line's adjusted width, halved on a
   * 2-way opening (two halves of the track), the longest on the order. Blind: the widest blind, a motorised blind
   * (pull-cord "(Blinds)" opening) included. Needs 'opening' on the lines from fn_sched_day_raw(_korners). */
  /* 19 Dec 2026 (user): the red chips only appear for really long items - a blind wider than 300 cm, a 1-way
   * motorised track longer than 300 cm, a 2-way motorised track longer than 600 cm. The track chip now carries the
   * full track length (not the half), so it can be read against those limits. */
  const TWO_WAY = /\b2[\s-]?way\b/i, BLINDISH = /blind/i;
  let trackEff = 0;
  for (const l of motorLines) {
    if ((l.opening || "").match(BLINDISH)) continue;
    const two = TWO_WAY.test(l.opening || ""), len = l.w || 0, eff = len / (two ? 2 : 1);
    if (len > (two ? LONG_TRACK_2WAY_CM : LONG_TRACK_1WAY_CM) && eff > trackEff) { trackEff = eff; c.track_cm = len; c.track_two_way = two; }
  }
  for (const l of ls) {
    if (!(isBlind(l) || ((l.opening || "").match(BLINDISH) && motorLines.includes(l)))) continue;
    if ((l.w || 0) > LONG_BLIND_CM && (l.w || 0) > c.blind_cm) { c.blind_cm = l.w || 0; c.blind_h = l.h || 0; }
  }
  const rmNotes = [];
  for (const l of ls) {
    if (!l.rm) continue;
    const wn = (l.window_name || "").trim();
    const whole = WHOLE.test(l.cmt || "") || !wn || wn === "0";
    const n = whole ? Math.max(curtainWindows, 1) : l.qty;
    c.removal += n;
    rmNotes.push(`${n} removal${n > 1 ? "s" : ""} from '${(l.cmt || l.commercial_name || "").trim().slice(0, 60)}'`);
  }
  const existingMotor = ls.some((l) => /motori[sz]ed/i.test(l.cmt || "")) && !c.motor_windows;
  const poScaffold = ls.some((l) => (l.scaffolding || 0) > 0 || lower(l).includes("scaffold"));
  /* Scaffolding is needed when the PO carries it (a "Scaffolding Rental" line, the scaffolding column, or
   * the word in the product) OR a window is taller than scaffold_height_cm (400). Until 10 Nov 2026 only
   * the height counted, so 80161 - scaffolding on the PO, every window 290 cm - showed none (user). A
   * tall window with no scaffolding on the PO is tagged "Follow up accounts - Scaffolding suggested" by
   * fn_auto_accounts_followups (called when the day loads). Windows over tall_flag_cm (350) only need
   * the tall ladder. */
  const scaf = c.h_over_scaffold > 0 || poScaffold;
  const scafMissing = scaf && !poScaffold;
  const extraTall = Math.max(c.h_over_scaffold - 1, 0);
  const bd = { windows: wins.reduce((a, w) => a + w.minutes, 0), flex_track: R.flex_track_min * c.flex, pelmet: R.pelmet_min * c.pelmet,
               cassette: R.cassette_min * c.cassette, motor: R.motor_per_window_min * c.motor_windows,
               scaffolding: scaf ? R.scaffold_order_min + R.scaffold_extra_window_min * extraTall : 0,
               removal: R.removal_min * c.removal };
  const stairs = ls.some((l) => STAIRS.test(l.window_name || "") || STAIRS.test(l.cmt || ""));
  return { stairs, counts: c, windows: countWindows(wins), window_detail: wins, breakdown: bd,
           minutes: Object.values(bd).reduce((a, b) => a + b, 0), scaffolding: scaf, po_scaffolding: poScaffold,
           scaffold_missing: scafMissing, tall_ladder: c.h_over_tall > 0,
           motor: c.motor_windows > 0, existing_motor_track: existingMotor, removal_notes: rmNotes,
           extras: [...new Set(ls.filter((l) => !isCurtain(l) && !isBlind(l)).map((l) => l.commercial_name || ""))].sort(),
           comments: [...new Set(ls.map((l) => (l.cmt || "").trim()).filter(Boolean))].sort() };
}

const EMPTY_WORK = { stairs: false, counts: null, windows: 0, window_detail: [], breakdown: null, minutes: null, scaffolding: false,
                     po_scaffolding: false, scaffold_missing: false, tall_ladder: false, motor: false, existing_motor_track: false, removal_notes: [], extras: [], comments: [] };
const FLAT = /\b(apt|apartment|unit|flat|tower|residences?|building|bldg|floor)\b|\bap\s?\d/i;
const MAPQ = /https?:\/\/\S*?[?&](?:q|query)=(-?\d+\.\d+)(?:,|%2C)(-?\d+\.\d+)\S*/i;

/* raw = fn_sched_day_raw(date). Returns {facts, held, synced_at}: facts are the jobs to place, held are
 * ISR / odd-time rows (kept aside, addable by hand), keyed by order id, or "<id>-<Kind>" when the same
 * order is also being installed that day. */
export function buildDay(raw, R) {
  const lines = new Map();
  for (const l0 of raw.lines || []) {
    const l = { ...l0 };
    for (const k of ["w", "h"]) l[k] = num(l[k]);
    for (const k of ["lay", "pelmet", "bend", "motor", "scaffolding", "oc", "ob", "wc", "line_no"]) l[k] = l[k] == null ? null : Math.trunc(Number(l[k]));
    l.qty = Math.max(1, Math.trunc(Number(l.quantity)) || 1);
    if (!lines.has(l.order_id)) lines.set(l.order_id, []);
    lines.get(l.order_id).push(l);
  }
  const facts = {}, heldList = [], seen = new Set();
  const oddLo = mins(R.odd_time_before), oddHi = mins(R.odd_time_after);
  let synced = "";
  for (const row of raw.rows || []) {
    if ((row.synced_at || "") > synced) synced = row.synced_at;
    const oid = row.order_id, et = row.entry_type || "installation";
    if (seen.has(oid + "|" + et)) continue;
    seen.add(oid + "|" + et);
    let addr = row.address || "";
    let lat = num(row.lat), lng = num(row.lng), conf = row.confidence;
    let locNote = row.anomaly_reason || (row.community ? `${row.community} (${conf})` : "");
    if (row.anomaly_reason && /Pin is \d+ km from/.test(row.anomaly_reason) && row.pin_lat)
      locNote += ` | sheet pin ${Number(row.pin_lat).toFixed(4)},${Number(row.pin_lng).toFixed(4)} - CHECK which is right`;
    const mq = addr.match(MAPQ), pc = addr.match(PLUS);
    if (mq) {
      lat = Number(mq[1]); lng = Number(mq[2]); locNote = "pin from the maps link in the address"; conf = "link";
      addr = addr.replace(MAPQ, "").trim().replace(/^[ ,]+|[ ,]+$/g, "");
    } else if (pc) {
      const ref = CITY_CENTRE[(row.city || "Dubai").trim()] || CITY_CENTRE.Dubai;
      const [plat, plng] = olcRecover(pc[0], ref);
      const off = lat != null ? Math.hypot(plat - lat, plng - lng) * 111 : 0;
      locNote = off > 2 ? `plus code ${pc[0]} used (resolver said ${row.community || "pin"}, ${Math.round(off)} km away)` : `plus code ${pc[0]}`;
      lat = Math.round(plat * 1e6) / 1e6; lng = Math.round(plng * 1e6) / 1e6; conf = "plus code";
    }
    const villa = (/\bvilla\b|townhouse|town house/i.test(addr) && !/\bapartment\b|\bapt\b/i.test(addr)) ||
                  (row.property_type === "villa" && ["high", "medium"].includes(row.confidence) && !FLAT.test(addr));
    const slot = (row.install_time || "").slice(0, 5) || null, t = slot ? mins(slot) : null;
    const ls = lines.get(oid) || [];
    const w = ls.length ? orderWork(ls, R) : { ...EMPTY_WORK };
    const rec = { order_id: oid, city: row.city, slot, customer: (row.customer_name || "").trim(), phone: row.phone,
                  address: addr, lat, lng, loc_note: locNote, loc_confidence: conf, emaar: !!row.emaar_db, emaar_maybe: !!row.emaar_maybe && !row.emaar_db, villa,
                  entry_type: et, status: row.status, sheet_notes: row.notes, sheet_duration: row.sheet_duration_min, ...w };
    // Korners OMS source (7 Dec 2026): which Korners team has the visit; the 3D sheet's rows carry none of this
    if (row.korners_task) rec.korners = { task: row.korners_task, ref: row.order_ref || "", status: row.korners_status || "",
      team_id: row.korners_team_id || null, team: row.korners_team || "", team_no: row.korners_team_no == null ? null : Number(row.korners_team_no),
      end: row.korners_end || null };
    // ISR marking on a Korners day (9 Dec 2026): where the ISR call came from (korners | sheet | both | sheet_only)
    if (row.isr_src) { rec.isr_src = row.isr_src; rec.sheet_issue = (row.sheet_issue || "").trim(); rec.sheet_status = row.sheet_status || ""; }
    // Korners flags some INSTALLATION tasks as an issue visit ("Remaining scope from TSK-…", 29 Dec 2026). The order
    // stays with the day's orders (a held row drops off a saved plan); the ISR box is ticked for it (applyTimes).
    if (row.oms_issue && et === "installation") { rec.oms_issue = true; rec.isr_src = "korners_issue"; rec.sheet_status = "";
      rec.sheet_issue = (row.notes || "").trim().split("\n")[0]; }
    const odd = row.time_unscheduled || t === null || t < oddLo || t >= oddHi;
    if (et !== "installation" || odd) {
      rec.kind = et === "issue_resolution" ? "ISR" : (et !== "installation" ? et.replace(/_/g, " ").replace(/\b\w/g, (x) => x.toUpperCase()) : "Odd time");
      if (et !== "installation") {
        // a visit installs nothing: keep the PO numbers for reference only
        Object.assign(rec, { po_windows: rec.windows, po_counts: rec.counts, windows: 0, counts: null, breakdown: null, window_detail: [],
                             motor: false, scaffolding: false, existing_motor_track: false, minutes: R.isr_flat_min });
      } else if (rec.minutes == null) rec.minutes = R.isr_flat_min;
      rec.note = (row.notes || "").trim().split("\n")[0].slice(0, 220);
      heldList.push(rec);
    } else {
      if (rec.minutes == null) { rec.minutes = R.isr_flat_min; rec.note = "No PO lines found: flat estimate used."; }
      facts[oid] = rec;
    }
  }
  const held = {};
  for (const h of heldList) {
    const k = facts[h.order_id] ? `${h.order_id}-${h.kind.replace(/ /g, "")}` : h.order_id;
    h.key = k; held[k] = h;
  }
  return { facts, held, synced_at: synced || raw.synced_at || "" };
}
