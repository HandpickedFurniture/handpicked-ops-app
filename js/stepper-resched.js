/* Rescheduling planner (17 Dec 2026, user: "if we had an option to change the time of some orders, we would
 * schedule them clustered by nearby locations ... 0% means no orders can be rescheduled, 100% means all the orders
 * can be rescheduled so that the fewest teams complete the work. Always keep the gap between any two orders at
 * work time plus travel time").
 *
 * planDay() takes the day's orders and returns the plan with the FEWEST teams, then the least driving, in which
 * no more than moves.new new orders and moves.isr ISR orders (o.isr) get a new time - two allowances because
 * new orders can usually be re-timed and ISR usually cannot (user, 17 Dec 2026).
 * Pure: no DOM, no app state - travel comes in as leg().
 *
 * Rules
 *   - A job starts no sooner than the previous one ends plus the drive to it plus cfg.gap spare minutes.
 *     This holds by construction.
 *   - An order that keeps its time starts inside the scheduler's usual window: from the appointment (or up to
 *     `early` minutes before it) to `freeLate` minutes after it. A team that arrives sooner waits.
 *   - A rescheduled order starts on the next half hour after the team can be there, any time in the working day.
 *   - A typed ETA (lock) or a time typed by hand (fixed) is never moved. An order with no time (flex) is free
 *     and does not count.
 *   - The working day ends at dayEnd (villaEnd for a villa, unless cfg.strictEnd). An order that already runs past
 *     it on its own appointment is let through as it is, so every order can always be placed.
 *   - cfg.strictEnd (set by "Plan with fewest teams", user 21 Dec 2026: the teams' work must not stretch beyond
 *     6 pm): no job ends after dayEnd, a villa included - another team is used rather than working later. The one
 *     exception is an order that cannot end by then even alone (a team starting it at the first possible moment,
 *     or at its fixed time when it may not move).
 */
export const MOVE_COST = 15;          // one new time is only worth it if it saves about 15 minutes of driving
const TEAM_COST = 100000;             // a whole team outweighs any amount of driving
const EMAAR_COST = 25, SCAF_COST = 10;

export const canMove = (o) => !o.flex && o.lock == null && !o.fixed;
export const movesFor = (pct, orders) => Math.round((Math.min(100, Math.max(0, pct)) / 100) * orders.filter(canMove).length);

function seeded(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/* Times one team's sequence with as few new times as possible. null = it cannot be done.
 * relax: never null - an order that may not get a new time is simply late, and the day may overrun, but by as
 * little as possible: finishing sooner then comes before saving a new time. */
export function makeTimer(orders, leg, cfg, moves, relax = false) {
  const O = new Map();
  // when to leave the base for a first job due at `target`, rush hour included (the screen's simulate() does the same)
  const leave = (o, target) => {
    const d = Math.max(cfg.departEarliest, target - leg("BASE", o.id, null).min);
    return Math.max(cfg.departEarliest, Math.min(d, target - leg("BASE", o.id, d).min));
  };
  for (const o of orders) {
    const slot = o.flex ? null : o.slot, early = o.early || 0;
    const from = o.lock != null ? o.lock : slot == null ? cfg.workStart : Math.max(slot - early, cfg.workStart);
    const depart = leave(o, from);
    const solo = Math.max(depart + leg("BASE", o.id, depart).min, from);
    const latest = o.lock != null ? Math.max(o.lock, solo) : slot == null ? Infinity : Math.max(slot + cfg.freeLate, solo);
    const stuck = !canMove(o) || !(o.isr ? moves.isr : moves.new);
    // strictEnd (user, 21 Dec 2026, "Plan with fewest teams": the teams' work must not stretch beyond 6 pm): every job,
    // a villa too, must end by dayEnd. An order is let through later only when it cannot end by then even alone -
    // an order that may get a new time is judged from the start of the day, one that may not from where it stands.
    const g = cfg.grid || 30, first = Math.ceil(Math.max(cfg.departEarliest + leg("BASE", o.id, cfg.departEarliest).min, cfg.workStart) / g) * g;
    const limit = cfg.strictEnd
      ? Math.max(cfg.dayEnd, (stuck ? solo : Math.min(solo, first)) + o.minutes)
      : Math.max(o.villa ? cfg.villaEnd : cfg.dayEnd, solo + o.minutes);
    O.set(o.id, { ...o, from, latest: relax && stuck ? Infinity : latest, limit: relax ? Infinity : limit,
      movable: canMove(o) });
  }
  const grid = cfg.grid || 30, cache = new Map();

  function time(seq) {
    let states = [{ k: 0, ki: 0, kn: 0, end: null, wait: 0, drive: 0, km: 0, prev: null, stop: null }];
    for (let i = 0; i < seq.length; i++) {
      const o = O.get(seq[i]), next = new Map();      // one best state per (ISR moves, new-order moves)
      const put = (s, l, depart, arrive, start, moved) => {
        const ki = s.ki + (moved && o.isr ? 1 : 0), kn = s.kn + (moved && !o.isr ? 1 : 0), key = ki + "," + kn;
        const end = start + o.minutes;
        if (end > o.limit) return;
        const wait = s.wait + (i ? start - arrive : 0);
        const best = next.get(key);
        if (best && (best.end < end || (best.end === end && best.drive <= s.drive + l.min))) return;
        next.set(key, { k: ki + kn, ki, kn, end, wait, drive: s.drive + l.min, km: s.km + l.km, prev: s,
          stop: { id: o.id, depart, travel: l.min, km: l.km, arrive, start, end, moved } });
      };
      for (const s of states) {
        const go = (target) => {
          const depart = i ? s.end : leave(o, target);
          const l = leg(i ? seq[i - 1] : "BASE", o.id, depart);
          return { depart, l, arrive: depart + l.min + (i ? cfg.gap || 0 : 0) };
        };
        const keep = go(o.from), at = Math.max(keep.arrive, o.from);
        if (at <= o.latest) put(s, keep.l, keep.depart, keep.arrive, relax && o.lock != null ? o.lock : at, false);
        if (o.movable && (o.isr ? s.ki < moves.isr : s.kn < moves.new)) {
          const mv = go(cfg.workStart), start = Math.ceil(Math.max(mv.arrive, cfg.workStart) / grid) * grid;
          if (start < o.from || start > o.latest) put(s, mv.l, mv.depart, mv.arrive, start, true);
        }
      }
      if (!next.size) return null;
      states = [...next.values()];
    }
    // the fewest new times, then the fewest of them on ISR (an overfull day: the least overtime first)
    const overBy = (x) => (relax && seq.length ? Math.max(0, x.end - cfg.dayEnd) : 0);
    const s = states.reduce((a, b) => ((overBy(b) - overBy(a) || b.k - a.k || b.ki - a.ki || b.end - a.end) < 0 ? b : a));
    const stops = [];
    for (let x = s; x && x.stop; x = x.prev) stops.unshift(x.stop);
    const back = stops.length ? leg(seq[seq.length - 1], "BASE", s.end).min : 0;
    const cost = s.drive + 0.5 * back + 0.2 * s.wait + MOVE_COST * s.k +
      (seq.some((i) => O.get(i).emaar) ? EMAAR_COST : 0) + (seq.some((i) => O.get(i).scaffolding) ? SCAF_COST : 0);
    return { k: s.k, ki: s.ki, kn: s.kn, over: overBy(s), stops, drive: s.drive, km: s.km, wait: s.wait, back, cost,
      depart: stops.length ? stops[0].depart : null, home: stops.length ? s.end + back : null };
  }
  return (seq) => {
    const key = seq.join(",");
    let r = cache.get(key);
    if (r === undefined) { r = time(seq); cache.set(key, r); }
    return r;
  };
}

/* One team's times for an order of visits chosen by hand: as few new times as possible. */
export function retime({ seq, orders, leg, cfg, moves }) {
  const r = makeTimer(orders, leg, cfg, moves)(seq);
  return r || { ...makeTimer(orders, leg, cfg, moves, true)(seq), relaxed: true };
}

/* Ruin and recreate: take some orders out, put each back where it is cheapest (a new team only when nothing
 * else can take it), keep the result when it is better. Teams cost far more than driving, so they go first. */
export async function planDay({ orders, leg, cfg, moves, seed = 1, budgetMs = 5000, maxIter = 20000, tick }) {
  const ids = orders.map((o) => o.id), n = ids.length, rand = seeded(seed + moves.new * 7919 + moves.isr * 104729);
  if (!n) return { routes: [], moved: [], drive: 0, km: 0, wait: 0, tries: 0 };
  const timer = makeTimer(orders, leg, cfg, moves);
  const cap = { ki: moves.isr, kn: moves.new };
  const slotOf = new Map(orders.map((o) => [o.id, o.flex ? cfg.workStart : o.slot]));
  const total = (R) => R.reduce((a, r) => a + r.t.cost, TEAM_COST * R.length);
  const used = (R, g) => R.reduce((a, r) => a + r.t[g], 0);
  const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

  function recreate(R, pending, noise) {
    let ki = used(R, "ki"), kn = used(R, "kn");
    const spend = (t, was) => { ki += t.ki - (was ? was.ki : 0); kn += t.kn - (was ? was.kn : 0); };
    for (const id of pending) {
      let best = null;
      for (const r of R) {
        for (let i = 0; i <= r.seq.length; i++) {
          const seq = r.seq.slice(0, i).concat([id], r.seq.slice(i)), t = timer(seq);
          if (!t || ki - r.t.ki + t.ki > cap.ki || kn - r.t.kn + t.kn > cap.kn) continue;
          const add = t.cost - r.t.cost + noise * rand() * 20;
          if (!best || add < best.add) best = { r, seq, t, add };
        }
      }
      if (best) { spend(best.t, best.r.t); best.r.seq = best.seq; best.r.t = best.t; }
      else { const t = timer([id]); R.push({ seq: [id], t }); spend(t); }
    }
    return R;
  }

  function ruin(R) {
    const out = new Set(), how = rand();
    const some = (q) => shuffle(ids.slice()).slice(0, q).forEach((i) => out.add(i));
    if (how < 0.4) some(1 + Math.floor(rand() * Math.min(5, n)));
    else if (how < 0.7) {                               // empty a team, preferably a small one
      const a = R[Math.floor(rand() * R.length)], b = R[Math.floor(rand() * R.length)];
      (a.seq.length <= b.seq.length ? a : b).seq.forEach((i) => out.add(i));
      some(Math.floor(rand() * 3));
    } else {                                            // a neighbourhood: one order and its nearest
      const s = ids[Math.floor(rand() * n)];
      ids.slice().sort((a, b) => (a === s ? -1 : b === s ? 1 : leg(s, a, null).min - leg(s, b, null).min))
        .slice(0, 2 + Math.floor(rand() * 4)).forEach((i) => out.add(i));
    }
    const kept = [];
    for (const r of R) {
      const seq = r.seq.filter((i) => !out.has(i));
      if (!seq.length) continue;
      const t = seq.length === r.seq.length ? r.t : timer(seq);
      if (t) kept.push({ seq, t }); else seq.forEach((i) => out.add(i));
    }
    for (const g of ["ki", "kn"]) while (used(kept, g) > cap[g]) {      // never over either allowance
      kept.sort((a, b) => a.t[g] - b.t[g]);
      kept.pop().seq.forEach((i) => out.add(i));
    }
    const p = [...out], order = rand();
    if (order < 0.34) shuffle(p);
    else if (order < 0.67) p.sort((a, b) => slotOf.get(a) - slotOf.get(b) || rand() - 0.5);
    else p.sort((a, b) => leg("BASE", b, null).min - leg("BASE", a, null).min);
    return recreate(kept, p, rand() < 0.5 ? 1 : 0);
  }

  const bySlot = ids.slice().sort((a, b) => slotOf.get(a) - slotOf.get(b));
  let cur = recreate([], bySlot, 0), best = cur, curCost = total(cur), bestCost = curCost, tries = 0;
  const started = Date.now();
  while (tries < maxIter) {
    const gone = (Date.now() - started) / budgetMs;
    if (gone >= 1) break;
    const next = ruin(cur), cost = total(next);
    if (cost < curCost + 30 * (1 - tries / maxIter)) { cur = next; curCost = cost; }
    if (cost < bestCost) { best = next; bestCost = cost; }
    tries++;
    if (tick && tries % 500 === 0) await tick(tries);
  }

  const routes = best.map((r) => ({ ids: r.seq.slice(), ...r.t }))
    .sort((a, b) => a.stops[0].start - b.stops[0].start);
  return { routes, tries,
    moved: routes.flatMap((r) => r.stops.filter((s) => s.moved).map((s) => s.id)),
    drive: routes.reduce((a, r) => a + r.drive, 0), km: routes.reduce((a, r) => a + r.km, 0),
    wait: routes.reduce((a, r) => a + r.wait, 0) };
}
