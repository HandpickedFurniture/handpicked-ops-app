# Handpicked Operations Management

Mobile + desktop web app for production coordinators, installation coordinators, the workshop floor
and management, over the `handpicked-curtains` Supabase project (`jrevqijbzzwdcwxcnwfa`).

| | |
|---|---|
| Stack | Hand-written HTML/CSS/vanilla JS as native ES modules. **No npm, no bundler, no framework.** |
| Hosting (LIVE) | **https://handpickedfurniture.github.io/handpicked-ops-app/** — GitHub Pages, repo `HandpickedFurniture/handpicked-ops-app`. Update = commit + push to `main`. |
| Local preview | `python -m http.server 8124 --directory ops-app` → http://localhost:8124 (also `.claude/launch.json`) |
| Why Pages | Cloud Run is blocked by the GCP org policy (403 on allUsers) and Supabase cannot serve HTML; Pages also gives HTTPS, which the camera and microphone require |
| Auth | Supabase Auth, email + password, **one account per person** |
| Languages | English / Hindi / Bengali |
| Theme | Light only — `Context_overview.docx` says avoid dark mode |

> **ES modules do not work over `file://`.** Open the preview URL; double-clicking `index.html`
> gives a blank page.

### Deploying

Pages caches assets for 10 minutes, and `index.html` carries an **import map** that pins every
module to a versioned URL. Bump the version in all three places or the deploy half-lands:

| Where | How many |
|---|---|
| `index.html` — one import-map entry per file in `js/`, plus the CSS `<link>` and the `<script type="module" src>` | files in `js/` + 2 |
| `BUILD` in `js/config.js` — the footer label, and how you confirm what is live | 1 |

```bash
sed -i 's/<old-version>/<new-version>/g' index.html js/config.js
grep -o "2026-[0-9.-]*" index.html | sort | uniq -c    # must be ONE line
diff <(grep -oE '"\./js/[A-Za-z0-9._-]+\.js"' index.html | tr -d '"' | sed 's|\./js/||' | sort -u) \
     <(ls js/ | sort)                                   # must print nothing
```

Then `git commit && git push origin main`; Pages rebuilds in ~45s. Confirm the footer reads the new
build. A plain reload can still serve the cached `index.html` — hard-refresh, or open the site with a
throwaway document query (`…/?x=1`), which the hash router ignores.

**Why the import map.** A `?v=` on `app.js` alone versioned exactly one file: every
`import "./ui.js"` inside it resolved to an unversioned URL and came straight back out of cache, so
a redeploy served new HTML around old modules. The map fixes that for imports — and the `?v=` on the
`<script src>` is still needed, because a map governs module *specifiers*, not a script element's
`src`. **When you add or rename a file in `js/`, add it to the map** or it will silently never
update.

---

## The ribbon, and everything off it

Six tabs, in the order the day runs: **Home · Production · Planning · Installation · PO · Chotu**.
Seven is the most a phone shows without scrolling the strip sideways, which is how the last tabs
stop being used at all; on 18 Sep 2026 Planning took Preparation's place and Inventory moved off
the strip (both are one tap away on Home and on the launcher). Planning is not a route of its own —
it is the Reports page `?rep=production`, so its ribbon entry carries its own hash and its own "am I
active" test (`PLANNING_TAB` in `js/app.js`).

Everything else is a real route reached from **Home**, which is the full index: Preparation,
Inventory, Finance, Schedule, Transfers, Dashboard, Reports, End of day, Photo audit, Roles and (19 Nov 2026) Fabric calculation. The old `Insights` container is gone — it
bundled five unrelated read-only screens behind one tab and buried the line-by-line PO review, the
one screen coordinators work *through*, three clicks deep. That review is the **PO** tab now.

Old links still work. `#/insights…` and `#/production?sec=prep` redirect to wherever their screen
moved to, carrying their filters (see `redirectFor` in `js/app.js`), because those links are sitting
in people's WhatsApp.

Signing in lands on a **launcher** (`#/menu`) — nine big targets, once per sign-in only (the
ninth, since 18 Sep 2026, is **Planning**: the Reports page of that name, which is the Looker
"Production tracking" table — one row per order with fabric in, materials in, started, packed,
furthest stage, windows, curtains, metres — promoted to a target of its own and to a Home tile). A reload or
a shared link goes straight to the screen it names.

## Modules

**1. Production tracking** (`#/production`) — one row per order with installation date, city, PO
version, every fabric code with its meterage, and a count for each special requirement (roller
blinds, baton sticks, pelmet boxes, roman blinds, motors, tie backs, scaffolding…). Expand a row for
the drawer. Every column title sorts, ascending then descending — including the three built out of
several columns each (Fabrics by code, Special requirements by total, Tailors by ladder position).
The sort runs in the browser over the rows already fetched, so it costs no round trip and covers the
whole filtered set rather than a page.

**2. Installation** (`#/status`) — ready, team assigned, order status, **multiple visits**, the
Kurtains comment, and chargeable extras. The expanded panel is readiness, the order's own fields,
its visits, its extra work, and one button. It no longer carries links out to Transfers, Stock and
Photo audit: those were three ways to leave the screen somebody had just opened to record what
happened on site, and all three are one tap from Home.

**The status is a coloured pill beside the dropdown**, so the panel and the list say the same thing
the same way — a select only shows its value to someone who reads it.

**Alteration is counts, not a yes/no**, and the two kinds live where each is used. The panel carries
*Planned* — what the PO already covers, a property of the order as sold. *Adjustment* — what arose on
site — is in the charge sheet, next to the money it produces, because having it in both places meant
the same numbers were entered twice, a day apart, by the same person.

Each is entered as **windows by layer count** and the curtain total is derived beside it, because
**a 2 layer window is two curtains** and that doubling is the single most expensive mistake in this
business. `order_status.alteration` stays and is now **derived** from the four counts
(`fn_ops_save_visit` sets it when any count key is sent): it is read by the shared filter bar, the
dashboard tile, column and CSV, the production flag chips, Chotu's `order_edit` and the schedule
tags, and unpicking it from all of those is a change of its own. A caller that sends no count keys
keeps the explicit boolean it has always sent — which is what keeps Chotu working. Each screen sends
only its own pair, so neither can wipe the other's.

**One sheet adds a visit, a charge, or both.** There were two buttons, one at the foot of each
section, and they were two halves of a single event: the team went back, and while they were there
they did work that is over and above the PO. Two buttons made that two sheets and two saves, and the
second save is the one people did not come back for — which is how an order ends up with a revisit
recorded and no charge against it, or a charge with no visit to explain it. `+ Add visit or charge`
now sits below both lists, with a switch on each half; opening a visit from its own row is the same
sheet with the visit half fixed on.

**The charge is written first**, and the order is load-bearing: `fn_ops_save_visit` auto-proposes an
`additional_visit` charge on visit 2+ and skips it only when one already exists for that visit, so
writing the explicit charge first is what stops a hand-entered revisit charge and an auto-proposed
one both landing on the same visit. Any other charge type does not match that test and the automatic
one still arrives beside it, which is right: a return trip is billable on top of the work done on it.
**The eleventh visit does not refuse the sheet** — the visit half locks off at ten and the charge
half still works, because an order on its eleventh problem is exactly the one with money on it.

### The visit calculator

Visit date, visit outcome and the six installer dropdowns are **gone**: 0 of 120 visits ever carried
a status and nobody filled the names in, while the thing this screen is actually for — working out
what a return trip cost — was being done on paper. The two comment boxes are now one, saved to the
**Kurtains** channel.

In their place, a calculator that **never invents a rate**:

| Line | Where the money comes from |
|---|---|
| Extra visits | `adjustment_rate_card` via `fn_ops_rate_for`, the **unit** rate × the count |
| Adjustment alteration | same rate, entered here as 1-layer and 2-layer window counts and written back to `order_status` |
| **Other charges** | the remaining ten charge types as **tick boxes** — see below |
| Curtains remade | `remake_rate_card` through `v_ops_order_windows` — one tick-box per **window**, style, layers and width pre-filled and all three overridable |
| Additional materials | typed — there is no rate for it |
| Transport | typed — vehicle hire goes by distance and only the office sets that figure |

**The charge types are tick boxes, and their shape is derived from the card** rather than from a list
somebody has to keep in step with it. `additional_visit` and `alteration` are deliberately absent —
both already have a richer line above, and a tick box cannot express a visit count or the
1-layer/2-layer split that does the doubling.

| Shape | Rule | Types |
|---|---|---|
| Flat | one band, `per order`/`per visit`, rate above 0 | pickup · drop_off · scaffolding · tieback |
| Quantity | banded, or priced per metre | removal · extra_track · extra_wire · extra_trunking |
| Amount | the card carries rate 0, so there is nothing to apply | moving · other |

Six of the ten cannot price from a bare tick, so **ticking reveals a number box** for those. Without
it, Removal would add AED 0 (its first band is 1–2 curtains at nothing) and 10 m of wire would bill
as 1 m. A banded type shows its **range** beside the box — `AED 0.00 – AED 300.00` — because printing
`bands[0]` reads as "removal is free" when it runs to 300 at eight curtains.

`fn_ops_rate_for` returns the **flat** rate for a `per visit` unit whatever quantity it is asked
about, so the multiplication happens against `rate_aed` in the browser — asking it for three visits
would otherwise price as one.

**One comment box, not three.** There were a Summary for Slack, a Reason on the charge and a
Kurtains comment, all auto-filled from the same calculation — three copies of one sentence, three
chances for them to disagree, and two of them editable by somebody who did not know the others
existed. There is now one box, directly under the calculator because that is where it comes from.
It is built from the calculation, **edited or dictated** (the mic is on it), copied to the clipboard
for Slack, saved with the order on the Kurtains channel, and used as the charge's reason — which is
what `invoice_lines.adjustment_needs_comment` demands and what an accountant reads three weeks later.
A charge with an empty box is refused here rather than at invoicing time.

Touching it — typed or spoken, since `attachMic` fires an `input` event — stops it being rebuilt
underneath the writer, and a **Rebuild** button appears. So nothing written is ever silently
replaced, and nothing is ever stuck stale with no way back. *Charge this total* deliberately does not
touch it either: that button is about the money. Two details that were got wrong first time and are worth keeping: the remade line
prints the **doubled** rate (92, not 46) so it multiplies out to the amount beside it, and widths
keep **two** decimals — `num()` rounds to one, and 1.84 m shown as 1.8 m does not reproduce the
figure.

**The picker lists every window, not every priceable line.** `v_ops_order_curtains` holds only lines
with a width, which is right for pricing and wrong for a picker: 100 of the 2,742 windows in the book
carry no priceable line at all — a tie back, a remote, a velcro job — and were silently not offered,
though any of them can still have been reworked. `v_ops_order_windows` is every window, with its
**widest** priceable curtain attached when it has one. Window names are **whitespace-normalised**
(17 pairs in the book differ by nothing but a double space and would otherwise appear twice), a
window with no width says so and waits for one to be typed, and a window with more than one curtain
— 367 of them — says how many rather than quietly dropping the rest.

**Why the charge exists is a value now.** `accounting_alerts.reason_code` is a closed list beside the
free-text reason: client changed their mind, new work after the PO, consultation issue, supplier
issue, client not available, site not ready, client damaged the goods, production issue, installation
issue, missing item, other. The last three mean the work is **ours to put right** and is normally
absorbed at AED 0 — picking one says so in a banner, without refusing the charge, because a
coordinator who has agreed a figure with a client outranks a rule of thumb. **Supplier issue is
charged** and is deliberately not the same value as production issue: folding the two together is
where this business loses the most money. The list lives in `ADJ_REASONS` in `js/config.js` and is
guarded by `check_values.py` against `accounting_alerts_reason_code_check`, like every other
vocabulary. It reaches Finance through `v_ops_finance_adjustments`.

**The total IS the charge.** There is no *Add a charge* form any more: it asked for the amount, the
charge type and the visit all over again, in a different shape, right below a calculator that had
already worked all three out. Save writes one adjustment whenever the total is above zero and none
when it is not — the amount is the total, the reason is the comment, and the charge type is whichever
part was biggest, the same rule Chotu is given for an adjustment made of several parts. Now that the
ten types are tick boxes that rule can name the actual one instead of falling back to `other` for
everything that was not a visit or an alteration. A line under the total says which way it will go.

**Why is several causes, not one.** One charge rarely has a single cause — the client changed their
mind *and* the site was not ready — and a single-value field forced whoever captured it to pick the
one that felt biggest and lose the rest. `accounting_alerts.reason_codes` is a `text[]` whose CHECK
guards every element; the picks are written to the charge and spelled out in the comment. In Finance
the cell shows them as chips and opens a sheet of checkboxes to change them, because a
`<select multiple>` is unusable at that row height. Tick every box off and it stores `NULL` — nobody
has said, which is a real third state and not a cause called *other*.

Above the list sits an **outcome filter**: one dropdown, *Any* plus the ten statuses, narrowing the
board to the orders sitting on one of them. It rides outside the shared bar on its own `status`
param — the **same key the dashboard uses**, so a link filtered on one screen opens filtered on the
other — and it filters the moment it is picked rather than waiting for Apply, because it is one
control with one value. Apply on the shared bar carries it along; without that the bar would rebuild
the query string from the filter fields alone and drop it.

**3. Management dashboard** (`#/dashboard`, `#/eod`) — date-bucket tiles, every order-status field as
a filter, billing totals, and an end-of-day report at team **and** overall level. Downloads as CSV
or as a PDF of the page as drawn — headline numbers, both charts, the table, the filters in force
named in the header (`printSheet`, see Reports).

**4. Transfer of materials** (`#/transfer`) — two sub-tabs.

*Transfers* — the order manager marks each order **in progress / ready / returned / partially
returned / cancelled / issue**, with a location code and photos. Optional item lines record what went
out and what came back; posting them writes to the inventory ledger and **derives** the status from
what actually returned. Distinct from the dispatch stages in production tracking: those are outwork
stitching, this is materials going to site.

*Handovers* — who physically gave what to whom (`handover` / `handover_line`), of a whole **order**
or of loose **inventory** with no order at all. That second case is why it is a sibling table rather
than a column: `material_transfers.order_id` is `NOT NULL`, and an invented order id is how a ledger
starts lying. **Acknowledging is the load-bearing step** — for an inventory handover it is what posts
the lines through `fn_ops_inventory_move`, because "I put it in the van" and "I have it" are
different claims and stock should follow the second one.

**5. Inventory** (`#/inventory`) — items, stock on hand, movements, reorder alerts, location codes
and photos. Stock is the **sum of the movement ledger**, never a stored number, so no figure can
drift out of step with its own history. A **category** dropdown (Fixer Tools / Fixer Materials /
Tailors / Consumables / Others, plus *No category* for the items filed under nothing) rides in the
hash as `cat` beside the search box.

**6. Photo audit** (`#/audit`) — every photo ever taken, filterable by order, what it was attached
to, date range, uploader and location. Shows the checksum, which store holds the bytes, and the view
count. Removed photos are still listed with who removed them and why.

**7. Preparation** (`#/prep`) — the workshop's screen. Three panels per order and nothing else:

- **Stacking location** — floor / rack / shelf / zone, written per **window × layer** through
  `fn_ops_apply_prep`. Tick some windows, save a place, tick the rest, save another: that is how one
  order legitimately sits in two racks. Read back through `v_ops_prep_locations`, which takes the
  latest stacking event per unit so re-stacking reports where it is *now*.
- **Special requirements** — the order's non-fabric `receiving_expectations` (motors, remotes, roller
  blinds, cassettes, pull-cord tracks), ticked as they arrive. The **same** `fn_ops_set_receiving`
  the order drawer's Materials tab calls, so the two screens can never disagree.
- **Railing** — the cut list, ticked line by line into `rail_prep_mark` via `fn_ops_set_rail_mark`.
  Keyed on the **PO line**, not the window: one window routinely carries a rail line plus a tie-back
  line plus a "check special requirements" line (3,730 rows over 2,255 window pairs), and keying on
  the window would let one tick claim three different things.

**8. PO review** (`#/po`) — every PO line, with the 21 order-form columns coordinators read from, each
markable and each logged with who marked it. Filterable by marks, procurement requirement and **PO
version** — a revised PO is the one worth re-reading, so
*Revised* is a filter value of its own beside the version numbers. Also filterable by **Fabric
status** (not / partially / fully received, 25 Sep 2026) — the order roster's `fabric_recv_state`
carried onto every line, so it agrees with Production, and shown as a chip under the order number.

**9. Chotu** (`#/chotu`) — see below.

**Reports** (`#/reports`, 18 Sep 2026) — the Looker pages on live data, and the **Management
dashboard** that now leads them. Every page mounts the shared filter bar (installation date, order,
window ref, customer, commercial name, city, 3D-sheet status, and the four-valued **issue flag**),
which is why every report view carries the bar's columns (`report_views_filter_columns`). Numeric
columns are heat-shaded against the column's own maximum in the filtered set — one hue for
quantities, a second for money — and status-like columns are chips with a word, never colour alone.
Every column title sorts — ascending, descending, then back to the page's default — in the
browser over the whole filtered set, as Production does; Planning opens sorted by type (Order
first), city, order. The CSV and the PDF follow the sort on screen.

Planning also filters by **Fabric status** (not / partially / fully received, 25 Sep 2026) — the
roster's `fabric_recv_state`, passed through `v_ops_report_orders`. Ad hoc rows ignore it, as they
ignore every filter.

**Planning is the workshop's sheet, and it is live.** Its columns are the Looker page's: date, time,
city, type, order, customer, fabric in, materials in, then four stage **tick boxes** — Receive, Cut,
Marking, Fold — a **comment** (a box that grows with its text), then curtains, metres, metres
received. Hemming, Iron and Taping came off the sheet on 25 Sep 2026: their `planning_status`
columns stay, nothing ticks them any more. On screen every column fits one view — the widths are
shares of the window (percentages), not pixels — and scrolls sideways only below 960px. The
production team ticks the boxes here, per order: every tick asks first and the same box ticks again
to undo; the write is `fn_ops_planning_set` into `planning_status` through the offline queue, and
`v_ops_order_roster.production_state` reads those ticks alongside the unit-level data, so the
**Dashboard's "by production status" follows the sheet** (Fold → packed, Cut or Marking →
in production, Receive → fabric in; a tick moves an order forward, never back). A box the app's own
records already set — Receive when every fabric is received, Cut when preparation started, Fold when
packed — shows ticked and **locked**: what the Production and Preparation screens recorded per
window is not undone from a sheet at order grain. **Ad hoc orders** — a rework, a job the 3D sheet
does not carry — are added at the foot of the list for a date from the picker under the table
(`planning_extra`; number or customer name) and can be taken off again. Its PDF is **portrait A4 and
one page** (`print: { portrait, onePage }`; `printSheet` scales the sheet to fit, never below half
size), comments and ticks included. `tools/planning_onepager.py` in the project root produces the
paper sheet from the command line for any date. SQL: `supabase/sql/20260918_planning_live.sql`.

**Priority, as a colour and no column** (22 Sep 2026). Each row can be marked **High / Medium / Low**
from the small box in front of the order number: one tap moves to the next - none, High, Medium,
Low, none - and unlike a stage tick it asks nothing first, because a priority reaches nobody but
this sheet and the next tap takes it back. The mark colours the row's **left edge**, which is the
half of it that reads from across the workshop, and it is never colour alone: the box carries the
letter H / M / L and the title says the word, so a monochrome printout and a reader who cannot tell
the colours apart both still have it. Red / amber / **blue**, not red / amber / green - on this
sheet green already means a stage is done. A viewer sees the mark and not a button. It is written by
`fn_ops_planning_priority` into `planning_status.priority` through the same offline queue as the
ticks, so it survives a lift with no signal, and it rides in the view as `plan_priority`; the CSV
names it even though the sheet gives it no column. Nothing downstream reads it - it is the sheet's
own note about the order of the day's work, not a production state.
SQL: `supabase/sql/20260922_planning_priority.sql`.

**Frozen titles, city subtotals, tick to add up** (24 Sep 2026). The sheet scrolls inside its own
box (`.planscroll`, sized to the window by `fitPlan`), because a table that scrolls sideways cannot
pin its header to the window. Inside that box the column titles stay at the top and the foot stays
at the bottom. The foot is three **subtotal rows**, not one total: Abu Dhabi, Dubai, and Abu Dhabi +
Dubai, each adding curtains, fabric (m) and metres received. **ISR rows count in none of them**, and
rows with no city count in neither city (`subtotals` on the page). Each foot row sticks at its own
`bottom`, measured in `fitPlan`. A single sticky `<tfoot>` leaves gaps the body shows through, and
the `top` from `table.dense th` has to be cleared or it beats `bottom`. A **checkbox on every row**
(the header box ticks every row) adds up the ticked orders' fabric and received metres in a bar
above the sheet, with a Clear button. It writes nothing: the ticks belong to the device, are kept
per sheet for the session, and are taken off the printed sheet (`printableTable`).

**Planning works one day at a time** (19 Sep 2026). The workshop has several days' sheets in hand
at once and moves between them all shift, so the day is not a From / To with an Apply: a **date
strip** above the bar — previous / next, the week ahead as chips, a date box for any other day —
switches the sheet the moment it is touched. The day rides in the hash as `?date=` (like the
Schedule board's), so a link names a day and Back steps through the days visited; the bar's own
bucket row and From / To stay off this page (`caps.singleDate` in `js/filters.js`), and Apply and
Clear keep the day. The day is **remembered on the device** (`kops_plan_date`): opening Planning
from the ribbon, the launcher or Home lands on the day that phone was last working on, unless it
has passed. Every sheet fetched is **kept on the device** (`kops_plan_sheet_<day+filters>`, the last
14, in memory for the session and in localStorage across reloads): a day opens from that copy at
once — with the row it was scrolled to — while the server is asked again in the background, and is
repainted only if the two differ. With no signal the copy stays up and says so, and ticks and
comments still save through the offline queue. Rows fresh from the server are laid over with
whatever `fn_ops_planning_set` / `fn_ops_planning_comment` writes the queue still holds, which is
what stops a tick made in a lift from looking lost when its day is opened again; every tick and
comment also updates the device's copy as it is made. The background refresh is not awaited: the
router holds every navigation until a render resolves, and a request on a bad signal takes 20
seconds to give up.

Every table downloads as CSV or as **PDF**: the PDF is the table as drawn (chips, shading, totals,
the active filters in the header), printed through the browser's own engine (`printSheet` in
`js/ui.js`) — landscape A4, "Save as PDF" in the dialog — because that engine already lays out
Arabic, Hindi and Bengali text, which a client-side PDF library would not without a megabyte of
embedded fonts the app has no build step to bundle.

The **issue flag** is `fn_issue_flag(sheet status, HH:MM)` and has exactly four values, used by every
report, the dashboard and the 07:00 management alerts: **Order** (Material ordered / Order placed /
Endorsement done, inside 09:00–19:00), **ISR** (Issue resolution scheduled), **Odd Time** (an order
status outside 09:00–19:00 or with no time — the sheet's "not really scheduled" convention) and
**Others**. `ISSUE_FLAGS` in `js/config.js` is the vocabulary; `schedule_sync.issue_flag()` in the
ingestion agent is the Python twin.

The Management dashboard's first table is the 3D sheets **row by row** (`v_mgmt_schedule_rows` —
an order can be on a sheet twice, and only the row knows whether it is the installation or the
issue resolution), **Order-flagged rows from today onwards**, rolled up by date with a city split.
ISR and Odd Time rows are never counted. The second is order value on two bases, from
`fn_mgmt_order_value`, the same function the 07:00 WhatsApp message is built from, so the page and
the message cannot disagree: **year to date, month to date and the run rate are by the date the
order was received** (`v_mgmt_order_received` — the `PO-YYYYMMDD` date in the PO number, else the
July backfill's Order Received Date column; every order except cancelled, because a sales figure
has no business with the sheet's scheduling flag), while **today and the next five days are by
installation date, Order rows only**, like Table 1. One row per order either way, not narrowed by
the bar. The third table (24 Sep 2026) is **fabric metres for the next 7 days**, per date and city,
from `fn_mgmt_fabric`. That is the same function the fifth 07:00 message (`fn_mgmt_body_fabric`,
5/5) is built from. **Total** is the Planning sheet's Fabric (m): metres received where the fabric
is in, else metres ordered. **Received** is `received_meters`. **Ready** is the total of orders
whose `production_state` is `packed` (packed on Preparation, or Fold ticked on Planning). **Yet to
be done** is total minus ready. ISR and cancelled rows are left out. Ready only moves when the
workshop records finished work, so it reads 0 when nobody ticks Fold. SQL:
`supabase/sql/20260924_mgmt_fabric.sql`. Under the tables, the five 07:00 messages exactly as they
would read now (`fn_mgmt_body_*`): the production-status one (4/5) is about the **next working day** — tomorrow, or Monday when
tomorrow is a Sunday (`fn_mgmt_next_working_day`) — because at 07:00 today's vans are already
loaded. SQL: `supabase/sql/20260919_management_alerts_v2.sql`.

**Reports > Materials** (`#/reports?rep=materials`, since 24 Oct 2026) — one row per order with the
COUNTS of what goes on the van: blinds (roller + cassette + roman, big figure), motors, remotes, baton
sticks, bending track, trunking, scaffolding, curtain windows by layer, expected fabric metres. Grouped
by day with the day's totals on its header row, a grand total at the foot. Reads
`v_ops_report_materials` (`supabase/sql/20261024_report_materials.sql`: `v_ops_report_orders` + the
counts from `order_lines_final`, cancelled orders and removal lines excluded), so the shared bar
(customer, fabric received, production state) drives it. Its own strip above the bar carries the date
range (opens on today + 2 days), City and Type (Order / ISR / Odd time / Others) as one-tap buttons
that write the same hash fields as the bar, and "Only orders with …" (`need=` in the hash, applied
in the browser). Classification is by commercial-name keywords in the view — a new product family
needs a line there.

**10. Finance** (`#/finance`) — where the accounts team takes the figures for an invoice. Two grids
behind one route. **Orders** is one row per billable PO line: order number, the billing SKU beside
the PO SKU, description, quantity, adjusted width, price per unit, unit value and Credits, with an
expand button carrying the whole 93-column PO row. **Adjustments** is the chargeable extras in the
exact column order they get pasted into a sheet — City, Comment from Installation, Order name,
Customer name, Amount, Reason — with a Copy for Sheets that writes tab-separated text, because a
comma-separated paste lands in one column.

Both grids sort on any header, select by row / by order / by everything shown, export CSV, and mark
in bulk. Never-credit items (remotes, tie-backs, express-install freebies — the list is DATA, in
`finance_no_credit_item`) are faded and locked at zero rather than hidden: the accountant still has
to see the tie-back is on the order, they just must never bill it.

**Three columns that look alike and are not.** `price_per_unit` is what the catalog charges for one.
`unit_value` is what the system computed for the line. `credits_aed` is what will actually be
invoiced — the finance override if somebody typed one, else unit_value, and always zero for a
never-credit item. Unit value is read-only for exactly that reason.

Edits never touch `order_lines_final`. `fn_rebuild_order` recomputes that table wholesale on every
PO revision, so overrides live in `finance_line_edit` keyed by order + **version** + line. Including
the version is the point: a revised PO is precisely where last week's agreed figure should stop
applying rather than silently carry over.

Six review rules are computed in `v_ops_finance_lines`, never in the browser, so the chips, the
filter and the bright highlight cannot drift apart: unpriced lines, uncharged removals, a window
over 450 cm with no scaffolding, pull cord, a duplicate line that carries money, and a Roman blind
with no supplier type. The duplicate rule counts only paid lines — matching on window plus product
alone flagged 416, topped by "Tie Back FOC" nine times on one window, which is correct data and free
anyway.

### Where an adjustment's money came from, and what finance does with it after

**Propose amount** writes the rate card's figure onto adjustments that already exist. The arithmetic
is not in the browser: `fn_finance_propose_adjustment_amount` looks every row up through
`fn_ops_rate_for`, the same function the Installation capture sheet and Chotu call, so three screens
can never quote different money for the same work. The grid's `card_amount_aed` comes through that
same function inside `v_ops_finance_adjustments`, which is why the preview and the write cannot
disagree — and it is the **banded total** (rate × quantity, less the free-metre allowance), not
`card_rate_aed`, which is the per-unit rate.

**It shows before it writes.** The button opens the list of what would change, old → new, because
this restates money on rows somebody else captured, in bulk. An amount a person set is skipped by
default and only replaced behind an explicit tick — an agreed figure is a decision, not a
calculation — and the RPC reports what it left alone (`skipped_manual`, `skipped_no_rate`) rather
than silently doing less than the button implied.

**`amount_source` exists because the amounts cannot answer the question.** `fn_ops_add_adjustment`
stores `agreed_amount_aed = coalesce(typed, card rate)`, so the agreed column is *always* set — a
row where agreed equals suggested is either somebody accepting the card rate or somebody typing the
same number, and those are not the same thing when a client queries the invoice. The column records
which; the grid shows `∑ System calculated` when it is the card's. Typing over the amount flips it
to `manual`, and **clearing the box hands the row back to the rate card** rather than storing zero,
which is the only way to undo an override without knowing what the figure used to be.

**Three tick boxes per adjustment** — Updated on 3D sheet, Invoice created, Paid — each with an
`_at` / `_by` pair, on hover. The first two also have a **filter** and a **bulk button**: marking
forty rows one at a time after a sheet paste is how the ticking stops happening at all, and an
unticked box is indistinguishable from work nobody did. The bulk buttons only ever set a box TRUE
— un-ticking is a correction to one row and belongs on that row — and they deliberately leave the
selection intact, because the two are usually pressed one after the other on the same rows.
*Mark adjustment applied* is gone: it set an ORDER-level `finance_order_state.adjustment_status`,
all-or-nothing across every adjustment on the order, which the per-adjustment Invoice created box
now answers properly. `fn_finance_set_adjustment_status` still exists; nothing calls it.

**Updated on 3D sheet is ticked by the machine now (19 Sep 2026).** The ingestion agent's
`sheet_sync.py` appends every chargeable adjustment to the partner's Dubai or Abu Dhabi
*Adjustments* tab within five minutes of capture and ticks this box itself
(`sheet_updated_by = 'sheet-sync'`, plus `sheet_row_ref` = where it landed and `sheet_amount_aed`
= the amount as written). Routing is by `v_ops_order_roster.city`; an order with no city anywhere
is held and the Admin Alerts group hears about it. The Installations module's auto-proposed
revisit charge goes only once it is marked **reviewed** - the Chotu capture for the same day
usually already bills that visit. *Copy for sheet* and the bulk *Mark sheet updated* stay for the
exceptions. Un-ticking a synced row puts it back in the queue: the sync finds its `Ref HP-<id>`
on the sheet and re-ticks it rather than writing it twice; delete the sheet row first if a
re-copy is what you want. A row whose amount changes after it reached the sheet is NOT edited
there - `v_adjustment_sheet_drift` lists it and Admin Alerts asks for the sheet to be corrected by
hand. Rule and views: `supabase/sql/20260919_adjustment_sheet_sync.sql`; writer:
`ingestion-agent/sheet_sync.py`.

The **cause** (`reason_code`) is an editable dropdown in the grid — the person on site picks it in
the moment and the accounts team is the one who later has to explain the bill, so a wrong one used
to be stuck. A row whose cause is one of the three that mean the work is OURS, still carrying money,
gets an **Ours, but charged** chip beside it. They are deliberately independent rather than one three-step status:
an adjustment can be invoiced without ever reaching the 3D sheet, and paid work still has to be
reconciled onto it afterwards. Un-ticking clears the stamp; a timestamp left standing beside a
`false` is a record of something that is no longer true. Toggling does **not** repaint the grid —
redrawing under somebody working down a column moves the next box out from under their finger.

Migrations: `adjustment_amount_source_and_finance_flags`,
`finance_adjustment_amount_and_flag_rpcs`,
`expose_adjustment_amount_source_and_finance_flags_in_views` (22 Aug 2026).

**Tie backs changed again on 28 Sep 2026: 50 flat per order (card row 27; row 24 closed 27 Sep), and
always billed with a separate 150 `additional_visit` — 200 minimum.** Chotu's prompt (v12) says so;
`product_catalog` id 69 is 50 too, but that row reverts on the next Context_lookup re-import.

**The visit charge is per CITY from 4 Oct 2026: Dubai 100, Abu Dhabi 150** (user). `adjustment_rate_card`
has a nullable `city` (NULL = every city); `additional_visit` has a Dubai row and an Abu Dhabi row, and
row 3 (150, no city) is only the fallback for an order whose city is unknown. `fn_ops_rate_for` takes
`p_order_id` and resolves the city with `fn_order_city` (roster, then an alert's `city_override`) - so
**every caller that prices a charge must pass the order**, or a Dubai visit quietly prices at 150. The
capture sheet, Chotu's rate box, `fn_ops_add_adjustment` (and so the auto-proposed revisit),
`fn_ops_build_invoice`, Finance's Propose/Reset amount and both adjustment views all do. Tie backs are
therefore 150 Dubai / 200 Abu Dhabi in total. Chotu v13 reads the city off each rate row. Migration:
`supabase/sql/20261004_visit_charge_by_city.sql`. Booked amounts were not repriced.

**The card and the policy agreed at last on 22 Aug 2026.** `tieback` was 150 *per piece*, so four
tie backs priced at 600 where the policy is a flat 150 for the job — it is now `per order`, which is
what `fn_ops_rate_for` treats as flat. `pickup` and `drop_off` were both 100 and `pickup` was
labelled "Curtain pickup and drop-off", reading as a round trip for one charge; a **leg is 150**, so
both are 150 and a round trip is recorded as **both lines, 300**. Chotu had been carrying hand-written
corrections for both, which is exactly how the voice assistant came to quote different money from
every typed screen; those corrections are out of its prompt now.

The card is **effective-dated**, so the old rows were closed rather than overwritten — an adjustment
agreed last week still has a card row that explains its figure, and `agreed_amount_aed` is a snapshot
anyway, so nothing already captured moved.

## The offline write queue

Every write goes through `submit()` in `js/api.js` into a localStorage queue, because installers are
in vans and lifts. It is safe to replay: each RPC is set-state rather than incremental, and
`fn_ops_apply_prep` derives a deterministic `client_op_id` per unit so a replayed bulk apply collides
row-for-row and does nothing.

**`await submit(...)` genuinely waits.** It used to `return flush()`, and `flush()` returned
`undefined` the moment another flush was already running — so with two writes in quick succession the
second resolved instantly, before its request had gone. Every caller then read `queueDepth()` to
decide what to say, which produced two visible symptoms while perfectly online:

- the toast said **"Saved – will sync when back online"**, because the item really was still queued
  at the instant it looked; and
- the caller's `reload()` re-read the server before the write landed, so the row came back with its
  old value and **the tick appeared to bounce off**.

Nothing was usually lost — the queue drained a second later — but it looked exactly like lost input,
and the faster somebody ticked down a list the more often it happened. `flush()` now returns its
in-flight promise, so everyone waits on the same run; the loop re-reads the queue each pass, so an
item appended by a caller that joined a run in progress is still picked up by it.

**Failures are told apart, not lumped together.** They look identical from outside — a refusal thrown
before the request leaves the browser carries no HTTP status, and neither does a dead lift:

| Failure | Behaviour |
|---|---|
| `permanent` (a read-only account, marked at the throw site) | parked immediately — retrying cannot help |
| 4xx | parked — the server understood and said no |
| 5xx | retried, then parked after `MAX_TRIES`, so a broken write cannot hold the queue hostage |
| no status (fetch itself rejected — no signal) | retried indefinitely, **not** counted; being offline is not the write's fault |

**One bad write no longer strands the rest.** `drain()` walks the queue by index; a write that fails
for a reason specific to it steps aside and lets everything behind it through. Only a genuine network
failure stops the run, and it should — with no signal the next seventeen will not go either. This is
the head-of-line problem, and it is what leaves somebody staring at "18 waiting to sync" that never
moves.

**Retry cadence follows the queue:** 5s while anything is waiting, 30s when idle, plus a flush on
`online`, `focus`, `pageshow` and `visibilitychange`. A flat 20s meant a phone coming out of a lift
sat for up to another twenty seconds — which is exactly the moment somebody decides it is broken.

**Both badges are buttons.** Tapping either opens one tray: what is still waiting, what failed and
why, a **Sync now** that drains both, and **Discard** for the parked ones. A number you can only
watch is what makes people re-enter work they have already done. A parked write also fires a toast
the moment it happens, since that is the one case where input is genuinely gone unless a human acts.

## Roles

| Role | Writes | Sees |
|---|---|---|
| `ops` | everything | everything |
| `viewer` | **nothing** | every module |
| `prod_viewer` | **nothing** | Production only — no Home, no launcher |

**Only `ops` can write, and the database is what enforces it.** `fn_is_viewer()` tests
`role <> 'ops'`, so all 42 tables' write policies refuse anything else without a single policy
change — and a fourth role added later arrives read-only rather than arriving with write access
everywhere until somebody notices. `isViewer()` in `js/api.js` makes the same test, so the screen and
the database can never disagree about who is read-only. An **unknown** role (lookup failed, or no
`app_roles` row) resolves to `ops` on both sides; that is the one part that is not default-deny, and
it is deliberate — a failed request in a lift must not lock a coordinator out of their own job.

Which **tabs** a role sees is presentation (`ROLE_ROUTES` in `js/app.js`) and nothing more. Verified
by bypassing the app entirely — raw PostgREST calls with a `prod_viewer`'s own bearer token:

| Attempt | Result |
|---|---|
| `PATCH app_roles` to promote self to `ops` | `[]` — **zero rows changed** |
| `PATCH receiving_expectations` to tick a fabric received | `[]` — **zero rows changed** |
| `POST order_comments` | **403, `42501` row-level security violation** |
| `GET` the same rows | works — this role is meant to read |

Note the asymmetry: a blocked UPDATE matches zero rows and returns 200/204, while a blocked INSERT
raises 42501. Both mean nothing was written, but a bare 204 from PostgREST is **not** evidence that
anything changed — ask for `Prefer: return=representation` before concluding it did.

Adding a person: create the account in the Supabase dashboard (Authentication → Users), then set
their role on the Roles screen. There is no signup screen by design. The Roles screen also holds
the **WhatsApp senders** — who may talk to Chotu over WhatsApp, and which of the five capabilities
each has (see *Chotu over WhatsApp*).

## Chotu, and why you can trust what it records

One big circle. Tap it, say what happened in English, Hindi or Bengali, and either get an answer read
back or get a filled-in form to check. It exists because the people who know things first — the
tailor who just unwrapped a roll, the driver who just took two motors — are the people least able to
stop and type.

Speech in reuses `js/voice.js` unchanged (on-device Web Speech API on Android and desktop Chrome,
record-then-`transcribe` on iPhone, feature-detected). Speech out is `window.speechSynthesis` — no
key, and it already has Hindi and Bengali voices on these phones. **Answers are always on screen as
well as spoken**; a workshop is loud and a spoken-only answer is no answer.

**The model never writes anything.** Three guards, in order:

1. **Grounded.** `fn_chotu_context` runs first, *as the caller*, and returns the real candidate rows —
   this order's fabrics with their receiving ids, its panels, its rails, the stock list, the crew.
   The model picks from those; it has no database access of its own.
2. **Closed.** `intent` must be one of **sixteen** or the reply is downgraded to a plain answer.
   Every id in `fields` is checked against the facts and **removed** if it is not there, in
   `supabase/functions/chotu/index.ts`.
3. **Confirmed.** What arrives in the browser is a *proposal*, drawn as a form. The **Commit button**
   is what calls the RPC — the same `submit()` and the same replay-safe functions every other screen
   uses. Anything the model could not fill comes back in `need[]` and blocks the button.

So the worst a misheard sentence can do is put a wrong-looking card on screen, which somebody
declines. Speech is fast and unreliable, so the voice carries the speed and the button carries the
reliability. **Who said it comes from the signed-in account**, never a typed name — Chotu used to ask
and keep it in localStorage, which was a question with a better answer already on file, and a
free-text one at that, so the same person could be "Kausar", "kausar" and "Kausar M" on three
records.

**Sixteen intents.** Beyond receiving, prep, rails, status, tailors, issues, stock and handovers, it
can add a whole numbered visit, propose an adjustment against the live rate card, edit order-level
fields, and write a plain note. Adding a visit **always asks which outcome to mark** — a visit with
no outcome is a row nobody can act on, and assuming it went well is the one assumption never to
make. The visit number comes from `fn_chotu_context`, never from the model, because
`order_visits.visit_no` is capped at ten.

**An adjustment can carry the outcome with it.** "We went back, altered two curtains, and it is done
now" is one sentence with two writes in it, and the adjustment card has an **Order status** dropdown
so both commit on one tap. The field is **optional in a way the visit's outcome is not**: the model
is told to leave it out when they only described the work, it is never added to `need[]`, and blank
means the order keeps the status it had. Silence is not an outcome — a job being worked on is not a
job that finished.

**Charge types are DERIVED from `adjustment_rate_card`, not hardcoded.** They were a literal list of
ten; when two more were added to the CHECK and the app, Chotu silently could not propose either and
said only that it needed a charge type. Deriving them means a new charge reaches Chotu the moment it
has a rate.

**Every capture is written to `chotu_log`**, through the same offline queue, whether or not it also
reached a real table — and **an order number that matches nothing still lands there**, flagged, with
Chotu saying so out loud rather than silently attaching the note to a different order. Chotu can
read that log back: `fn_chotu_context` carries the last 30 entries, this order's history when an
order is in scope, so "what did anyone say about 63930" works.

**The confirmation card is a form.** Every field is editable and every field with a vocabulary is a
dropdown drawn from the same closed list the database checks, so a correction cannot invent a value
either. Photos attach, and so do files — the camera input is `capture="environment"`, which can only
ever open the camera, so a supplier's PDF or a photo already in the gallery needs the second button.

Verified against the live database: asking *"what fabrics are still pending for order 67813"* returns
the three real codes and meterages; saying *"fabric zz9999-plural-z-alpha arrived"* is refused, names
the three real options, and leaves Commit disabled.

**The order number is found in the browser, before the facts are fetched.** Every order id is exactly
five digits, so `orderIn()` in `js/mod-chotu.js` pulls it straight out
of the sentence. This is load-bearing rather than an optimisation: the facts are fetched *before* the
model runs, so an order that is not identified on the first pass is one the model was never shown —
and it then correctly reports that it cannot find it. Chotu used to depend on the model echoing the
number back so the browser could ask a second time, which works when the number is typed and is a
coin toss when it is spoken, because `70 770`, `70,770` and `7 0 7 7 0` all come out of the
transcriber and none of them is a five-digit token.

A number is only *adopted* once the facts confirm it is a real order — `facts.order` comes back null
otherwise — so "we used 12345 meters" does not leave a bogus order in scope for the next sentence.

Chotu sees **every live order**, not a slice: `facts.orders` is one compact row each (~64 kB for 700+)
and `facts.counts` holds the real totals, so "how many orders do you know about" answers from a count
and a customer name resolves to an order number. It used to see only the urgency slice and answered
"80". The browser's copy of the facts drops `orders`, `due` and `log` — the card is drawn from
fabrics, materials, rails, units, inventory and people, and the phone should not pay to download the
rest down mobile data.

The `due` list in `fn_chotu_context` is ordered by **urgency**, not by date: today, tomorrow, the day
after, then overdue most-recent-first. It was `order by installation_date limit 60`, which sounds
right and is exactly wrong — there are 390 overdue orders, so all 60 slots filled with the oldest of
them (late June) and nothing due this week ever appeared. That is how a live order due in two days
came back as "I have no details".

Adding an intent means adding it to `INTENTS`, to the `validate()` switch, to `INTENT_OPTIONS`, to
the card and to `commit()` in `js/mod-chotu.js`. If it does not map to an RPC that already exists, it
is the wrong shape.

### The shared filter bar

Production, Preparation, Installation, Transfers, the PO review and the dashboard all mount the same
bar (`js/filters.js`).
Every value filter is a **list of checkboxes**, so it takes any number of values at once: "Dubai and
Abu Dhabi", "today and tomorrow", "sent and received back". Values within a field are OR-ed and the
fields are AND-ed. Scalar columns become PostgREST `in.(…)`, array columns become `ov.{…}` (overlap,
ie "holds any of these"), and ticking *Unknown city* alongside a real one becomes a single
`or=(city.is.null,city.in.(…))` — as two predicates it would AND itself down to nothing.

Long lists get their own search box and draw at most 150 rows at a time: window ref has ~2,500
distinct values and fabric 1 has ~455. Whatever is already ticked is always drawn, however far the
search has narrowed past it.

**The open panel is `position: fixed`, deliberately.** `.filterbar` carries `overflow: hidden` (it is
what rounds the orange strip's corners), and an absolutely-positioned panel inside it was **clipped
by the card** — the fields drawn last, Marks and Procurement requirement, open lowest and were cut
off entirely. No amount of height fixed that, because the clip was upstream of the height. Out of
flow, no ancestor can clip it; `place()` in `js/filters.js` writes both offsets against the viewport,
clamps them to the screen, and flips the panel above the button when the list would not fit below.
The cost is that a fixed panel does not follow the page, so any scroll closes it.

Multi-values ride in the hash as a **repeated key** (`?city=Dubai&city=Sharjah`) rather than a joined
string — three option values contain a comma, and `URLSearchParams` gets the escaping right where a
separator of our own would need rules nobody would remember. One-value links written before any of
this still read back correctly, so a `#/production?bucket=overdue` sitting in somebody's WhatsApp
keeps working.

## The 14 stages, and where each one lives

The stages sit at three different grains, because they are about three different things.

| Stages | Grain | Table |
|---|---|---|
| 1 Ordered · 2 Received · 3 Out of stock · 4 Fabric quality check | order × fabric | `receiving_expectations` (`status`, plus an independent `qc_result` axis) |
| 5 Cutting · 6 Hemming · 7 Ironing · 8 Marking & measurement · 9 Taping · 10 Completed–folded & packed | order × window × layer | `preparation_events` |
| 11–14 Sent to Farooq / Jamal / Shahzad / Other, each **planned → sent → received back → quality check success → paid** | order | `order_dispatch` |

`paid` is a rung above `qc_passed`, not a state beside it: settling with the last tailor closes
production exactly as passing the check does. `order_dispatch` carries a payment axis of its own
(`payment_status` / `paid_at`, read by the MD report — labelled "Dragon Mart" until 20 Nov 2026; its id and `?rep=dragonmart` links are unchanged) and `fn_ops_set_dispatch` keeps the
two in step in both directions — moving a row back off `paid` returns it to `unpaid`.

QC is deliberately a separate axis from status: a fabric can be both `received` and quality-checked.

Every screen has bulk apply — the busiest order has 33 window×layer units, which would be 198 taps
across six stages otherwise.

## Adjustments are a billing artifact

An adjustment is **work done over and above the purchase order**, and it is chargeable to the client.
It lands on `accounting_alerts` — the table the ingestion agent already feeds automatically and that
`agent.py:399` describes as the one "the invoicing workflow is built on top of later".

- Amounts pre-fill from `adjustment_rate_card` via `fn_ops_rate_for`, **never hardcoded in JS**.
  The card is band-aware, so removing 2 curtains prices at AED 0 and 4 at AED 100.
- **A revisit is billable**, so recording visit 2+ auto-proposes an `additional_visit` charge at the
  current rate. It arrives as `new` for a human to confirm or drop — never billed silently.
- `agreed_amount_aed` is a **snapshot**. `product_catalog.price` feeds `v_invoice_po_lines` live with
  no effective-date join, so without the snapshot a later rate change would restate historical
  adjustments.
- A reason is mandatory, enforced in the UI, because `invoice_lines.adjustment_needs_comment` will
  reject a blank one at invoicing time.
- **Capture is always a charge.** There is no "charge the client" choice on the way in — the old
  dropdown asked at capture time a question the row already answers afterwards with **Confirm** and
  **Do not charge**, and two controls for one decision is how they end up disagreeing. Everything
  arrives `chargeable`, status `new`; dropping one sets `chargeable = false` and status `dropped` in
  the one place that decision lives.
- **The charge and the outcome commit together.** Both the Installation module's visit-or-charge
  sheet and Chotu's adjustment card carry an **Order status** dropdown, blank by default, meaning
  *leave it alone*. Pick one and the same button writes `fn_ops_add_adjustment` and then
  `fn_ops_save_visit`, queued in that order so a phone that lost signal replays both. This exists because an adjustment is
  almost always somebody reporting back from site with two things in their head at once — what
  happened and what it cost — and the second save was the one that got forgotten.
  The status write always sets `skip_visit_charge` (the charge is the one just captured, not a second
  auto-proposed revisit) and points at the **last recorded** visit, never the number typed against
  the charge: `fn_ops_save_visit` upserts an `order_visits` row, so aiming it at a visit that has not
  happened yet would invent one.
- `fn_ops_build_invoice(order_id)` produces a **draft** invoice: `as_per_po` lines from
  `v_invoice_po_lines` plus `adjustment` lines. Re-running rebuilds in place — it never creates a
  second invoice or doubles the lines — and it refuses to touch an invoice that is no longer `draft`.
  Issuing, numbering, VAT and PDF are out of scope.

## Photo evidence

A camera button sits on every status change: each receiving row, production, each dispatch
contractor, order status, each visit, each adjustment, transfers and inventory movements.
**Photos are always optional and upload out of band** — a slow or failed upload never blocks a
coordinator from marking work done.

**Storage is pluggable.** Bytes go to whichever backend is live:

| Backend | When | Setup |
|---|---|---|
| `supabase` | the default, working now | none — private `ops-photos` bucket, no public URL, reads need a 10-minute signed URL |
| `gcs` | once configured | private Google Cloud Storage bucket; the `photo-signed-url` Edge Function mints V4 signed PUT/GET so the browser talks to Google directly and never holds a GCP credential |

The app **probes once a day** and switches on its own. `storage_backend` is recorded per photo, so
photos already in Supabase keep resolving after the switch — no migration, no broken links.

> While GCS is unconfigured the Edge Function is not deployed, so you will see **one benign console
> error mentioning `photo-signed-url` per device per day**. Photos still upload, to Supabase.

Setup commands for the Google Cloud path are in the header of
[`supabase/functions/photo-signed-url/index.ts`](supabase/functions/photo-signed-url/index.ts).
`gcloud` needs an interactive `gcloud auth login` on your own machine.

### What makes it auditable

- **Nothing is ever hard-deleted.** `fn_ops_delete_photo` soft-deletes: the row, the stored object
  and the stated reason all survive. Since 18 Sep 2026 the lightbox itself carries the **Remove
  photo** button (asked for on Production, present wherever the photo strip is — production,
  preparation, installation, transfers, inventory), with the same required reason; Photo audit was
  the only place before. `DELETE` is revoked from `authenticated` on `order_photos`, and
  the storage policies grant insert and select only — verified returning **403**. A photo that can be
  quietly erased proves nothing.
- **A reason is required** to remove one, and is shown in the audit view alongside who removed it.
- **sha256 captured in the browser at upload**, so the stored bytes can be shown to be the bytes that
  were taken.
- **Every view is logged** to `photo_access_log` — a signed URL is minted at the moment someone
  actually looks, so the view count is real.
- `fn_audit` writes every insert and update to `audit_log` as well.

## Voice input

Feature-detected, never UA-sniffed:

- **Web Speech API** on Android Chrome and desktop Chrome/Edge — free, on-device, streams interim text.
- **MediaRecorder → the `transcribe` Edge Function → Gemini** on iOS Safari, which has no
  `webkitSpeechRecognition` at all.

Both record `input_method` and `lang` on the resulting `order_comments` row.
`getUserMedia` needs a secure context, so **path B must be tested on the deployed HTTPS URL** — a LAN
IP will not do, though `http://localhost:8124` counts as secure.

## Files

```
index.html              shell only
css/app.css             all styling, light theme
js/config.js            Supabase keys, and every canonical vocabulary the app writes
js/i18n.js              en / hi / bn labels
js/api.js               auth-aware fetch, single-flight refresh, offline write queue
js/auth.js              sign-in screen
js/ui.js                DOM + formatting helpers
js/filters.js           the shared filter bar
js/voice.js             speech to text
js/photos.js            pluggable photo upload, signed-URL viewing, location picker
js/drawer.js            per-order drawer (stages 1-14, alerts, comments, emails)
js/mod-production.js    module 1
js/mod-status.js        module 2 + adjustments
js/mod-dashboard.js     module 3 + end-of-day
js/mod-transfer.js      module 4 - transfer of materials
js/mod-inventory.js     module 5 - inventory
js/mod-audit.js         module 6 - photo audit
js/mod-expenses.js      Expense tracking: crew float, bills, advances, fuel, audit (ops only)
js/mod-comments.js      module 8 - the line-by-line PO review
js/mod-chotu.js         module 9 - the voice screen
js/mod-finance.js       module 10 - the two finance grids
js/mod-schedule.js      the schedule board
js/mod-fabcalc.js       Fabric calculation: the screen (cards, fabric dropdown, totals, WhatsApp, Excel)
js/fabric-calc-core.js  THE fabric rules + calc(), shared with Chotu (byte copy) and the fabricCalculation skill
js/app.js               hash router
check_i18n.py           key parity across the three languages
check_values.py         every written value still matches its CHECK constraint
tools/check_columns.py  every column the app SELECTs still exists
```

Run all three checkers after touching strings, vocabularies, a module or a view:

```bash
python check_i18n.py && python check_values.py && python tools/check_columns.py && python tools/check_fabric_core.py
```

`supabase/sql/` keeps the SQL applied outside the app's own migrations (issue flag, management
views and alerts, the anon lock-down), one dated file per change, so the database's business logic
is readable here even though it lives in unversioned `fn_*` functions.

`check_columns.py` runs automatically on a Stop hook and blocks on failure. It exists because a
migration dropped two columns from `v_ops_order_roster` and nothing failed until the next morning,
for the staff, on four screens at once — PostgREST refuses the WHOLE request when one column in the
select list is missing. It needs no credentials: the select list is resolved before RLS, so an
unauthenticated request carrying the publishable key gets 400 for a bad column and 200 for a good
one, which is the same code path the browser takes.

## Traps worth knowing

- **`anon` has no privileges in `public` at all — and must never get them back.** Until 18 Sep 2026
  it held SELECT on every view, and the ten SECURITY DEFINER views (roster, reports, status board,
  finance) bypass RLS, so a request carrying nothing but the publishable key returned real orders.
  Every anon grant and the default privileges were revoked (`revoke_anon_from_public_schema`).
  An unauthenticated read now returns **401 `permission denied`**; a read with a *wrong* bearer is
  rejected by the gateway. `api()` refuses to run without an access token, and `check_columns.py`
  reads that 401 as "every column exists", because Postgres resolves the select list (42703)
  before it checks privileges (42501). Do not fix a red hook by granting anon.
- **Translate the label, keep the value English.** `data-*` attributes and select `value`s carry
  canonical snake_case. Translate one and its CHECK constraint rejects the write. `check_values.py`
  guards this.
- **Never write to `order_lines_final`.** `fn_rebuild_order` recomputes it wholesale on every PO
  revision, `production_comment` and `optional_comment` included. Captured text goes to
  `order_comments` / `receiving_expectations.ops_note` / `preparation_events.note`.
- **`installation_schedule` is read-only here, and currently unreliable.** It last synced 29 Jul 2026
  and `_row_key()` in `schedule_sync.py` includes `source_row_no`, so 90 of 109 orders have duplicate
  rows. Every read goes through `DISTINCT ON (order_id) … ORDER BY synced_at DESC`, and the app shows
  a staleness banner past 24 h.
- **Supabase rotates refresh tokens.** Concurrent refreshes invalidate each other, so `api.js` uses a
  single-flight promise. Do not remove it.
- **`order_visits.visit_no` is capped at 10** and `v_order_status_wide` pivots exactly 1..10. The UI
  blocks visit 11 with a message; raising the cap would silently drop visits from that view.
- **`verify_jwt = true` does NOT reject a request with no Authorization header at all.** It validates
  the header only when one is present. A caller holding just the publishable key — which ships inside
  this app and is public — reached `chotu` and got real order data, and reached `sched-ask` and got
  live Gemini output on our own bill. Both functions now check for a bearer token themselves. **Any
  new Edge Function must do the same**; the platform will not do it for you.
- **Use `authedFetch` for anything that does not go through `api()`.** A proactive token refresh is
  not enough on its own: `freshToken()` renews only when `session.expires_at` says the token is
  nearly up, and a session restored from an older localStorage shape has no `expires_at`, so that
  branch never fires. What rescues it is the refresh triggered BY a 401 — which `api()` has always
  done and which is why every other screen kept working while Chotu answered "unavailable (401)".
- **A dropped view column takes down four screens at once**, silently, until somebody opens the tab.
  See `tools/check_columns.py` above, and run it after any migration that touches a view.
- **Adding a charge type touches five places** — the CHECK on `accounting_alerts` and on
  `adjustment_rate_card`, a rate-card row, `CHARGE_TYPES` in `js/config.js`, and its `chg.*` labels in
  all three languages. Chotu's vocabulary is no longer one of them: it derives from the rate card.

## Setup still required

1. **Create the user accounts** in the Supabase dashboard (Authentication → Users) and **disable
   public sign-up** (Authentication → Providers → Email → "Enable sign ups" off). There is no signup
   screen by design.
2. **`GEMINI_API_KEY` is already set** on this project, so iPhone voice input and Chotu both work.
   If it ever has to be replaced, the ingestion agent's key lives in GCP Secret Manager where
   Supabase cannot read it, so it needs setting here in its own right:
   ```bash
   supabase secrets set GEMINI_API_KEY=<key>
   ```

## Chotu over WhatsApp (18 Sep 2026)

**Tailors have their own door** (18 Sep 2026, `can_tailor_log`): a tailor sends the order number
and the window — "73806 master bedroom hemming and lead band", by text or voice, in English, Hindi or
Bengali — and wa-inbound's **tailor path** (not Chotu) matches the window against the order's own
window list (`fn_wa_order_windows`: names, layers, fabrics, metres), reads the work types (hemming,
taping, tie belts, lead band; three scripts, the model only when the words did not settle it), and
asks "which window?" with a numbered list when none was named — a reply of "2" or "2 and 3" picks.
YES writes `tailor_work` through `fn_wa_tailor_log`, with the **window's metres from the order
lines** (fabric sent per layer, else the PO figure) — a tailor never types a quantity — and replies
with the day's running total. Reports → **Tailor work** lists it, summed per tailor above the table,
which is how "who stitched how much" is answered.

`supabase/functions/wa-inbound` is a second door into the same brain. Whapi posts every message the
business number receives to it; for a sender on **the allowlist** (`whatsapp_sender`, edited on the
Roles screen) it runs the `chotu` function over their text or **voice note** (transcribed by Gemini),
replies with the proposed card, and commits **only when they answer YES** — the same
`fn_ops_set_receiving` / `fn_ops_save_visit` / `fn_ops_add_adjustment` RPCs the app calls, then
`fn_chotu_log`. Five capabilities, each its own tick box, all off until somebody ticks them: ask
about orders, fabric received, materials received, order status / visits, adjustments. Everything
else Chotu can do is refused with "use the app".

**The allowlist is the boundary.** The function writes with the service role, which bypasses RLS;
in the app `fn_is_viewer()` is the gate, over WhatsApp nothing but that table is. An unlisted
number gets **no reply at all**. It listens in 1:1 chats with the business number, and in a group
only when the message quotes an alert we sent (which names the order). `verify_jwt` is off — Whapi
cannot sign a Supabase JWT — so the webhook URL carries a shared secret generated inside Vault
(`wa_webhook_secret`) and compared in constant time; the Whapi token comes from the same Vault via
`fn_wa_secret`, service role only. `wa_inbound_log` is every message and what became of it;
`wa_pending` is the one open card per sender (30 minutes, then forgotten).

Operate it from SQL, never by pasting the secret anywhere:

```sql
select public.fn_wa_inbound_admin('{"action":"show"}');       -- Whapi's current webhook settings
select public.fn_wa_inbound_admin('{"action":"register"}');   -- (re)point Whapi at wa-inbound
select public.fn_wa_inbound_test('{"messages":[...]}');        -- simulate a delivery; no reply is sent
```
(`wa-register` is the tiny sibling function that does the PATCH pg_net cannot.) Rotate the secret
by updating `wa_webhook_secret` in Vault and running `register` again.

## Expense tracking (4 Nov 2026)

`#/expenses`, a Home tile for ops accounts only. Everything else is refused by RLS: unlike the other
modules, `viewer` roles cannot read these tables, because this is staff money.

**Where the numbers come from.** `expense-capture` (Edge Function, pg_cron
`handpicked-expense-capture`, every 20 minutes 06:00-07:40 Dubai, or the Refresh button) reads two
places on WhatsApp and never posts: the group "Bills to be uploaded" into `exp_message`, and the
coordinators' day posts in the Team N groups into `exp_team_post`. Each bill goes to the private
`team-bills` bucket and Gemini reads it into `exp_message.ocr`. Several runs each morning are
deliberate: one run gets through about six bills in its time budget and the next finishes the rest.

**Everything derived is SQL**, rebuilt by `fn_exp_after_capture()` from those raw copies, so a parsing
rule can change and be re-applied to history:
- `fn_exp_parse_statement` reads the crews' typed statements. Two formats exist, and an opening can
  be `350.54`, `38.79+500=538.79` or `500--157.90=\n342.10`. `70:00` means 70.00.
- `fn_exp_rebuild_teams` turns the day posts into `exp_team_day` and `exp_team_stop`. The header's
  date and "Assigned personnel" open a day; cards, the summary and the checklist file names give the
  orders. The Team group is the record of who went where, not the schedule draft.
- Coordinates come from `live_order`, then `sched_stop`, then the sheet pin. Stops with none are
  counted as orders but add no km, and the day says so.

**The ledger is per cash holder (`exp_holder`), not per team.** Book balance = first opening +
confirmed advances - the real sum of each statement's lines. Claimed balance is what the person last
wrote. The difference is the audit question.

**Advances.** Paid by Ashmeet or Elysha. A payment proof posted by a number in `exp_payer` becomes a
`to_confirm` row and counts for nothing until a person confirms it, because a model read it from a
screenshot. Advances are voided with a reason, never deleted.

**Fuel.** Estimate = road km (`fn_exp_route_km`: base, each stop, back; straight line times the
`geo_speed` road factor) / km per litre x the month's price. The price is a typed `exp_fuel_price`
row, else the median of that month's fuel receipts. The km/L default of 10 is an ASSUMPTION until set
per vehicle. The estimate leaves out pickups and private trips and crews fill up in lumps, so nearly
every claim sits above it. So an OUTLIER (`v_exp_fuel_week`) needs a finished week with routes every
day, above the estimate, AND well above the fleet's own AED per km. Above the estimate only is WATCH,
which is amber and raises no flag. Do not loosen this: a list that names everyone gets ignored.

**Audit.** `v_exp_flags` is one row per finding with a stable `flag_key`, so a verdict in
`exp_flag_review` survives every rebuild.

**Drive.** `ingestion-agent/team_bills_drive.py` runs inside the 5-minute agent and copies stored
bills to the app's own "Team bills" folder. The token is `drive.file`, so it cannot see a folder made
by hand; see `drive-pdf-exports-folder` in the project notes.

## 10 Nov 2026: shared step scheduler, ISR, MD Tailors, receiving without a PO

SQL: `supabase/sql/20261110_stepper_shared_plans.sql`, `supabase/sql/20261110_live_isr_receipts_tailors.sql`
(both applied). Every new table is read-only to the browser; writes go through SECURITY DEFINER
functions that call `fn_live_guard()` (refuses read-only roles, records the caller's email).

| What | Where |
|---|---|
| **Shared step-scheduler plan** - one row per date + city in `stepper_plan`; saved a second after each change with a change-log line per person (`stepper_change`); optimistic revisions, merged per order / per team on a clash; versions in `stepper_plan_version`; who else is on the day (`stepper_presence`, 15 s ping) | `js/stepper-sync.js` (+ `save(summary)` in `js/mod-stepper.js`) |
| **Unknown location** - the resolver's city-centre fallback (confidence `none`) is never drawn as a location; "📍 pick on map" sets a pin, remembered for the address in `geo_place` (`fn_stepper_set_pin`) | `locHtml` / `startPick` in `js/mod-stepper.js` |
| **Emaar** - tick box on every Stage 1 row, Stage 2 card and tray card; the tick is remembered per address (`emaar_address_mark`, read first by `fn_sched_is_emaar`); ~110 more Emaar names in `emaar_property` | `js/mod-stepper.js`, SQL |
| **Schedule source** (7 Dec 2026) - a toggle beside the city: *Korners: teams + times* (orders, times AND team assignments from Kurtains' Korners OMS, plan pre-filled with Korners' teams, named as Korners shows them e.g. "Dubai - Team 1" / Handpicked), *Korners: orders + times* (stepper assigns teams as before, Korners team names), *3D sheet* (unchanged). The PLAN owns its source (`state.source`; a plan without one is a 3D plan); switching a day that has work takes two clicks, saves a version first, then starts the plan again. Every mode stays fully editable. Floorz teams are never shown (user: floors get their own module). Data: edge function `korners-sync` signs in to https://oms.kurtains.app with the Edge Function secrets `KORNERS_EMAIL` / `KORNERS_PASSWORD` (set in the Supabase dashboard, never in this repo), reads `/api/teams` + `/api/tasks?dateFrom&dateTo`, writes `korners_team` / `korners_task`; the stepper calls it on every Korners load / check, then reads `fn_sched_day_raw_korners(date)` (same shape as `fn_sched_day_raw`, + `teams`). Korners' `woocommerceOrderId` = our `order_id`; REVISIT = ISR (held); times are `scheduledStart` in Dubai time. **ISR on a Korners day (9 Dec 2026, user: Korners does not show an issue resolution):** `fn_sched_day_raw_korners` also reads the 3D sheet the old way - the sheet's row for the same order + date with `entry_type = 'issue_resolution'` AND status 'Issue resolution scheduled' (a stale 'Material ordered' row is NOT taken) makes the visit an ISR (held, flat ISR time); a sheet ISR Korners lacks comes in as a held row. Rows carry `isr_src` (korners / sheet / both / sheet_only), `sheet_issue`, `sheet_status`, shown as a chip. **ISR technicians button** (Stage 1 strip, Stage 2 tray, ISR cards): `fn_order_site_visits(orders, before)` = who visited before - Tookan arrivals (`punctuality_job`) first, then completed/failed Korners tasks, then WhatsApp Team-group posts (`exp_team_stop`) only when Tookan has nothing for that order+day; crew names = that day's WhatsApp group (`exp_team_day`, only from 27 Oct 2026), split technician / driver by `team_members.role`; result kept per day+city in localStorage. Browser tab title now starts with the module name (`setTabTitle` in `js/app.js`) | `SOURCES` / `freshKorners` / `switchSource` / `loadDay` in `js/mod-stepper.js`, `supabase/functions/korners-sync`, `supabase/sql/20261207_korners_schedule.sql` |
| **Tookan from the cloud** (7 Dec 2026) - Stage 3: tick *Tookan* and press Run. Edge function `tookan-dispatch` reads the day's FOS tasks with the official Tookan API (key in the Edge Function secret `TOOKAN_API_KEY`, set in the Supabase dashboard, never in this repo; Tookan > Settings > API Keys, V2) and lists per order: right agent / move to the team's agent (the number in the team name -> agent "Handpicked T<N>") / no task: create one / can't touch (started or finished elsewhere, two tasks, no agent). Nothing changes until someone presses *Apply ticked*; Apply recomputes on the server, reassigns per agent (`reassign_open_tasks`, falls back to `assign_task`), creates missing tasks (layout_type 2, timezone -240, window >= 2 h), re-reads Tookan and shows what is still wrong. Times are never edited (shown as *differs*). Tasks not in the plan are never touched. Only `app_roles.role = 'ops'` may call it; every change goes to `tookan_dispatch_log`. Action `check` returns agent/task counts and one task's field names (no customer data) to prove the key | `js/stepper-tookan.js`, `supabase/functions/tookan-dispatch`, `supabase/sql/20261207_tookan_dispatch.sql` |
| **Check the 3D sheet again** - a panel of differences: time (Use 3D time / Keep plan time), on the plan but gone from the sheet (kept in `state.sheetGone` until Remove / Keep), on the sheet but not the plan | `checkSheet` / `renderDiff` in `js/mod-stepper.js` |
| **ISR** (`#/isr`, in Installation since 13 Nov - see below) - `isr_case` + `isr_event`; type, source, issue, what comes back / what is new, received / ready / return-to-supplier ticks; Stage 2 shows the open cards by readiness with what the 3D sheet says, drag onto a team (`fn_isr_schedule`) | `js/mod-isr.js`, `renderIsrTray` in `js/mod-stepper.js` |
| **Stage 4** - a separate "Today's note" (`live_order.live_note`), "🧾 Adjustment / status" opens the Installation panel (`openInstallationPanel` in `js/mod-status.js`; its charges are linked by `fn_live_link_adjustments`), the daily invoicing confirmation (`fn_live_set_invoice`), and "⬇ Invoicing list" for Finance over any range (`v_live_invoicing`) | `js/mod-stepper-live.js` |
| **Receiving before the PO** - `manual_receipt`; a deferred trigger on `receiving_expectations` matches typed lines to the PO when it arrives (fabric by code ignoring case/spaces/dashes, materials by description) and marks them received through `fn_ops_set_receiving` | `js/receive-nopo.js` (bar on top of Production) |
| **MD Tailors** (`#/tailors`) - tailor per order (also a dropdown on Planning), American / Wave counts from the PO's stitched metres (editable), rates in `tailor_rate` (Ali 4 / 6, everyone else 5 / 7), payment status, SOA per tailor | `js/mod-tailors.js`, `v_md_tailors` |
| Planning date range | `?until=` beside the day, `planUntil` in `js/mod-reports.js` |
| PO tick box "Finance action done" | `line_review_mark` CHECK + `LINE_REVIEW_STATUSES` |
| Production drawer: Status, Tailors First Floor and Production alerts tabs removed; Documents hide the rail and PO checklists | `js/drawer.js`, `js/docs.js` |

## 13 Nov 2026: ISR moves to Installation, Production's fabric & ready view, Stage 2 scratch notes

SQL: `supabase/sql/20261113_isr_fabric_ready.sql` (applied). `isr_case` gains `fabric_received` (null = not
answered, false = No, true = Yes), `fabric_name`, `fabric_at`, `fabric_by`; written only by `fn_isr_fabric`.
`order_photos` accepts context `isr` (context_id = ISR id); `v_isr_cases` gains `photo_count`.

| What | Where |
|---|---|
| **ISR list** moved from Production to the Installation module: `#/status?view=isr` (old `#/isr` links redirect; the Home tile points there). The order's ISR cards are in the Installation panel (`openInstallationPanel`), which Stage 4's "Adjustment / status" also opens. The Production drawer's ISR tab is gone | `render` / `isrBoard` / `orderIsrPanel` in `js/mod-isr.js`, `js/mod-status.js` |
| **Production > ISR · fabric & ready** (`#/production?view=isr`): one card per open ISR, four steps - fabric received Yes / No, which fabric, take a picture, Report ready (`fn_isr_flag` 'ready'; asks first if the fabric is not marked received). Saves on a card are queued: a blur save and a Yes tap fired together used to land out of order and wipe the Yes | `renderProduction` in `js/mod-isr.js` |
| Production's answer on every ISR card: Stage 2 tray cards and team-card chips ("ISR #n · ready / fabric in / no fabric"), Stage 4 order chips, Stage 4's own ISR list for the day's city (under the live teams, `#stp-s4isr`), Installation ISR list | `productionLine` / `fabricState` in `js/mod-isr.js`, `isrProdHtml` in `js/mod-stepper.js`, `isrHtml` in `js/mod-stepper-live.js` |
| **Stage 2 scratch notes**: a box under the crew names on each team card, internal only (never on WhatsApp, the PDF or Excel); kept in the shared plan as `notes.scratch[team]`, merged per team like the other notes | `textarea[data-tscratch]` in `js/mod-stepper.js` |

## 13 Nov 2026: Step scheduler travel model, next order per team, optimiser

SQL: `supabase/sql/20261113_geo_gazetteer_more.sql` (applied).

**Why legs showed 5 minutes.** Half the 3D-sheet addresses (50 of 99 over 75 days) matched no community and
had no pin, so `fn_sched_resolve_location` put them all on the city centre; two of them were 0 km apart and
the same-place rule (5 min) fired. Two different addresses on one community centre did the same.

| What | Where |
|---|---|
| ~80 more communities / buildings in `geo_community` (Springs, Palm, Boulevard Central, Serena, Radiant, Shakhbout ...): 82 of those 99 addresses now resolve. The resolver only takes a community from the order's own emirate ("Marina Heights" is in both) | SQL above |
| Travel model: a leg to or from an UNKNOWN location = `travel.unknown_min` (35); different addresses on the same community centre = `same_community_min` (12); same address or two exact pins < 300 m = `same_place_min` (5); rush hour (`travel.peak`, 07:00-09:30, 16:30-19:30) x `peak_factor` (1.3). Every leg says which assumption it used ("location unknown", "same community", "rush hour") | `drive` / `baseLeg` in `js/mod-stepper.js`, settings in `sched_settings.stepper_rules.travel` |
| **Next order for each team** (Stage 1): each team's last job end + drive (rush hour included) → the nearest order it can reach in time; teams served in the order they come free, so no order is offered twice; Assign one or all | `nextForTeams` |
| **🧠 Best plan** (Stage 1): ~1,500-3,000 plans in 4 s - the plan on screen, appointment-order greedy, nearest-next, shuffled greedy - each improved by moving / swapping orders between teams, then the best shaken and improved again; seeded by date + city. Cost per team: time change x20/min, free-hour start x2, past day end x50, driving x1 (home x0.5), waiting x0.3, Emaar crew 25, scaffolding 10, named-crew people rule 200. Shows the plan on screen vs the top 3; "Use this plan" replaces the assignments (one Undo puts them back) | `optimise` / `optHtml` / `useOptPlan` |

Still not real road data: travel is straight line x road factor by distance band, plus a 15-minute buffer. A routing
service (Google / OSRM) would need the addresses or pins sent out, which has not been agreed.

## Reviews (10 Nov 2026)

`#/reviews`, a Home tile (⭐). When a customer leaves a 5-star review, a team member posts in the WhatsApp
group **Fixer** (`120363427089622464@g.us`) the order number and the names of the people on that order,
usually with a photo of the review. SQL: `supabase/sql/20261110_reviews.sql` (applied).

| Step | Where |
|---|---|
| Copy the group every 5 minutes (pg_cron `handpicked-review-capture`, or "↻ Check Fixer now") into `review_message`; images to the private bucket `reviews`; Gemini reads each message (text + photo) into fixed fields only | Edge Function `review-capture` (gate: Vault `review_capture_secret`, via `fn_rev_run_capture`) |
| Messages → reviews, one per order: a report is a message with an order number that the model calls a review, or (without the model) has a review word, or sits within 15 min of a review screenshot from the same sender. Each image goes to the nearest report from its sender; a screenshot nobody wrote an order for still becomes a review, "no order number" | `fn_rev_rebuild()`, re-runnable over all history |
| Names → people: `team_members` (name, display name, first word), then `review_alias` ("Names to check" on the screen) | `fn_rev_person` |
| Customer / city copied from `v_ops_order_roster` when the order is set | `fn_rev_fill_orders` |
| Photos → Google Drive `Reviews/<YYYY-MM Month>/` (the app's own folder, drive.file scope) | `ingestion-agent/reviews_drive.py` in the 5-minute agent |
| Screen: per-day line chart, people × months table + Excel, review list (photo, edit order / people / date / stars, ✓ lock, ✕ reject, add by hand) | `js/mod-reviews.js`, `v_review`, `v_review_person` |

Counted = not rejected and 5 stars; a review whose stars nobody stated counts as 5. A review with two people
counts once for each of them in the person table. Status: `auto` (the rebuild owns it), `confirmed` (a person
changed or ticked it: the rebuild only refreshes its photos), `manual` (added by hand), `rejected`. Writes go
through `fn_review_set` / `fn_review_add` / `fn_review_alias_set`, which refuse read-only roles (`fn_live_guard`).

## Punctuality (18 Nov 2026)

`#/punctuality`, a Home tile (⏱️). How early or late each installation team arrives against the time the job
was scheduled for, as **Punctuality30** (arrived no later than 30 min after the scheduled time) and
**Punctuality60** (60 min), each for **all orders** and for each team's **first order of the day**, overall and
by vertical (Kurtains / Floorz), city and team: a table by date (Day or Week), a summary, and the late arrivals task by task.
Source is three tabs of one Google Sheet (`1Abnk3vT…`, "anyone with the link") that are a Tookan export, one row
per task. SQL: `supabase/sql/20261118_punctuality.sql` (applied).

| Step | Where |
|---|---|
| Read the tabs every 3 h (pg_cron `handpicked-punctuality-sync` at :10, or "↻ Refresh from sheets", which waits for the new run row) and upsert on `(source, job_id)`; rows that left the sheet are deleted unless more vanished than remain (thin read) | Edge Function `punctuality-sync` (gate: Vault `punctuality_sync_secret`, via `fn_punct_run_sync`; added to the `fn_wa_secret` allow-list) |
| Tabs to read = rows, not code: a new tab (say Floorz Abu Dhabi) is an `insert into punctuality_source` | `punctuality_source` |
| One row per task; `punctuality_sync_run` logs each run and the screen shows the last read time and any error | `punctuality_job`, `punctuality_sync_run` |
| **The rules, in one place** | `v_punctuality` (`counted`, `p30`, `p60`, `first_order`) |
| Screen: stat tiles, Overall / By vertical / By city / By team, summary table (sortable, + Excel of everything), table by date, exceptions list | `js/mod-punctuality.js` |

**Charts removed, exceptions added (5 Dec 2026, user).** The two line charts and the team buttons that picked their lines are gone.
At the bottom, *Exceptions: late arrivals by task* lists every counted job over 30 (or 60) min late: date, order ID (opens Installation),
customer and address, team, vertical, expected time, arrival time (+Nd when marked a later day), late by, outcome, first order, Tookan task,
and a check note (booked before 07:00 = probably a PM slot read as AM, so the delay is 12 h too high). It follows the filters at the top, adds its own first-order / team / search,
and has its own Excel. View `v_punctuality_late` (`supabase/sql/20261205_punctuality_late.sql`, applied). Some late jobs have no customer
because the order is not in `order_lines_final`.

**What counts.** A job is counted when the team reached site: outcome Successful, Failed or Arrived, with a
`minutes_late`. Not counted: Declined, Assigned, Accepted, Started (no arrival time yet) and **Cancelled** — it
carries an "arrived" time, but 15 of 50 are more than 5 hours off the slot, and the sheet itself marks Cancelled
`first_visit = n/a`. `p30` / `p60` = `minutes_late <= 30 / 60`; early counts as punctual. `p30` agrees with the sheet's
own `on_time` on all 1,493 rows. **`minutes_late` is the figure to use, not the HH:MM `arrived` column**: it is a
difference of full date-times, so a task marked arrived days later is correctly thousands of minutes late, while its
`arrived` shows a small clock time.

**Outcome filter (19 Nov 2026, user).** Toggle chips under the date/vertical/city filters, with live counts: *All*,
*Successful*, *Failed*, *Arrived*. Nothing ticked = all; a first click narrows to that one, further clicks add or remove, and
ticking every option (or un-ticking the last) returns to all. Only the three COUNTED outcomes are offered — Declined, Assigned,
Accepted, Started and Cancelled have no real arrival time, so `v_punctuality` leaves them out whatever is ticked. The filter narrows
the counted jobs only (tiles, both tables, the exceptions list, Excel; the Excel summary carries an "Outcomes counted" column); the "left out"
note still counts what the view excluded. It is browser-side (`F.outcomes`, `outcomeOk`), not a database change.

**First order = the sheet's `first_visit = 'yes'`**, which is the team's earliest job of the day (jobs booked at the same
earliest slot all count). It is NOT "first visit to an order" despite the name; verified against "earliest slot among
Successful / Failed / Arrived jobs of that fleet and day" on every counted row. Slots read "2:00" / "3:00" for PM.

**Teams** are Tookan agents tidied to T1, T2… / Floorz1 (`labelOf`): "Handpicked  T1", "handpicked t10", "Handpicked 11"
merge, and an agent named after a person ("Ejaz Ahmad") takes the label its own `fleet_id` carries elsewhere (T5). Dubai T1
and Abu Dhabi T1 are different `fleet_id`s, so different teams; the screen writes them "T1 · Dubai" / "T1 · Abu Dhabi".

**Design notes.** A team does only 1-4 jobs a day, so a daily team line can jump 0% ↔ 100%. **By team still opens by Day** like every
other view (USER 20 Nov 2026: "I need it by date"; it briefly opened by Week on its own, 18-19 Nov) and says so in a one-line hint; Week is one
click and is kept across views. Figures are verified to 0.1 pt against an independent
calculation from the raw CSVs; display rounding of an exact .5 differs from Python's (10/16 shows 63%, not 62%).

## Fabric calculation (19 Nov 2026)

`#/fabcalc`, a Home tile (📐) beside Planning. A calculator, not a report: the sizes are typed in (adjusted width,
adjusted height, style, lead band or hemming), and **nothing is written to the database**. One card per curtain
(Window / room label, Fabric code, Quantity), a total across them and per fabric code, **Copy for WhatsApp** and
**Excel**. The cards are kept in this browser only (`localStorage` `kops_fabcalc_v1`), so a reload does not lose them;
Clear all empties them.

**Fabric code is a searchable dropdown that also takes free entry (20 Nov 2026, user), and it fills the roll width.**
The list is `v_fabric_master` (codes with a supplier prefix, most-used first by `order_lines`) merged with
`fabric_roll_widths` (138 roll widths whose code has no supplier prefix, e.g. `304-39`, are not in the view): about
4,900 codes, 4,473 with a roll width. Search ignores case, spaces, hyphens and dots ("fd533 3" finds FD533-3),
starts-with before contains, 40 shown at a time. A code not in the list can be used as typed ("Use …"); it is
upper-cased and stays on that card. Picking a code from the list **fills the roll width, which stays editable**: the
hint under it says "✓ From the fabric list", or "Fabric list says 320 cm · Use it" once edited, or "New code" / "No roll
width on file". Only a *different* code refills it; leaving the field on the same code keeps a hand-typed width. Excel
carries both the roll width used and the list's. The list is cached in the browser (`kops_fabcalc_fabrics_v1`) so the
dropdown works at once and offline, and re-read on every visit; the status line under the title says which copy is
showing. **Read-only on purpose**: `fabric_roll_widths` feeds the cut sheets and panel plans on the next order rebuild,
so neither a new code nor an edited width is ever written back from here.

**The rules (user, 19–20 Nov 2026)** live in `js/fabric-calc-core.js` and nowhere else — a pure ES module (no
imports, no DOM) that runs in the browser, in Deno and in Node. The screen imports it and its "How it is worked out"
card is written from it. Since 20 Nov 2026 it is also the **fabricCalculation skill** (user: "I will require this on
Chotu, in the chat and in the PFC order app"):

| Where | How it uses the rules |
|---|---|
| This screen | imports `js/fabric-calc-core.js` |
| **Chotu** (voice tab and WhatsApp) | intent `fabric_calc`. The model only copies the sizes AS SAID into fields; `supabase/functions/chotu/fabric-answer.js` converts units (a bare number under 20 is metres, and it says so), looks the roll width up as the caller (`fabric_roll_widths`, then `v_fabric_master` for "known, no width"), runs the rules and writes the reply in English, Hindi or Bengali. It goes back as a plain `answer`: nothing to confirm, nothing saved. Chotu deploys `fabric-calc-core.js` as a **byte copy** — `tools/check_fabric_core.py` fails if it drifts |
| Chat | `~/.claude/skills/fabricCalculation/` — `calc.mjs` imports this file by path; `cases.json` holds 34 worked cases every implementation must pass; `chotu_test.mjs` tests Chotu's answers |
| PFC sales app | its own `fabricPlan()` and SQL `fabric_plan()`, checked against the same cases (`calc.mjs --pfc`, `--pfc-sql`) |

The core also takes the PFC inputs: **Roman** (×1) and a **blackout** layer are always hemmed (lead band is for sheers
only), and it returns `flags` (`noSpare`, `leadNotPossible`, `reducedHem`, `hemForced`, `wouldFitReduced`,
`invertedLess`) beside the English warnings, so a caller can say them in its own words. To change a rule: edit the
core, add a case, copy it to the Chotu folder, run the skill's checks, redeploy Chotu (MCP, `verify_jwt: true`), mirror
it in PFC — the skill's SKILL.md has the full list.

**Proving a Chotu deploy.** Chotu is deployed by pasting its files into the Supabase MCP tool, so the probe now carries
evidence: `POST {"probe":true}` (publishable key as Bearer + apikey) returns `system_sha` — the first 12 hex of the
SHA-256 of the SYSTEM prompt — and `fabric_selftest` (8 known answers through the deployed fabric code).
`node tools/chotu_deploy_check.mjs` prints what they must be for the repo copy. Version 14 (20 Nov 2026):
`be592344b284`, 8/8, 17 intents.

| | |
|---|---|
| Gathering (× adjusted width) | American / Pinch pleat / Eyelet / Ring **2.1**, Wave / Ripplefold **2.3** — editable per card |
| Hemming | bottom 8 cm, sides 4 cm (sides are a listed term; no formula adds them) |
| Round up | to the next **whole metre** (7.35 m → 8 m), straight and inverted alike (user, 20 Nov 2026) |
| Straight · lead band | only if height **≤** roll width − 14 cm (14 cm tape at the top). Fabric = round up (width × gathering) |
| Straight · hemming | only if height **≤** roll width − 30 cm (16 cm hemming + 14 cm tape); relaxed to − 25 cm by reducing the hem, exceptional only (a tick box on the card). Fabric = same formula |
| Inverted | no lead band. Panels = ceil(width × gathering ÷ roll width); each panel = height + 30 cm; fabric = round up (panels × panel length), e.g. 3 × 282 cm = 8.46 m → 9 m |

**Direction: Auto** = straight when it fits, otherwise inverted; Straight / Inverted can be forced per card. Asked for a
lead band on a curtain too tall for straight, it falls back to inverted with hemming and says so (inverted cannot take a
lead band). A table on each card shows every option at that height, with its limit and metres, the chosen one marked; a
note appears when inverted would use less than straight (small widths), or when reduced hemming would make straight fit.
**A height exactly on a limit fits, with a warning** (user, 20 Nov 2026): the rule was written "less than", but at the
limit the 14 / 30 / 25 cm allowances already hold the tape and hem, and strict would send a lead-band curtain to
inverted (hemmed, ~1 m more) over a 0 cm difference. The card says "Exactly at the limit: no spare fabric. Check the
roll's real width before cutting" and the table cell reads "⚠ fits, no spare". About 1 curtain layer in 130 on file
(46 of 5,967) sits exactly on the lead-band limit, 37 on the hemming limit.

Rounding settled with the user on 20 Nov 2026: whole metres for both directions (it was 0.5 m for a day). `calc()` is
exported and pure; 26 hand-worked cases (including heights on, just under and just over each limit) (including 500 × 2.0 = 1,000 cm → 10 m, which a float ceil turns into 11 m) were
run in Node on 20 Nov 2026.

**The gathering multipliers match the order pipeline** since 20 Nov 2026, when Ring went from 2.2 to 2.1 in
`fn_rebuild_order` (`supabase/sql/20261120_ring_multiplier_2_1.sql`): American 2.1, Ring 2.1, Wave 2.3. Stored lines
change only when their order is rebuilt.

## Fabric stock status page (17 Nov 2026)

`fabric-stock.html` — a standalone public page (NOT part of the ribbon app, no login yet) where suppliers
and staff feed fabric availability: pick a supplier code (FD / ST / MCJ / FC ...), see every fabric of
that supplier, tap Yes / No and/or type the metres in stock, Save. Or upload an Excel / CSV (code column +
available and/or quantity column; "Download your list as a template" gives the right layout). Filter by
availability and last-update age, sort by code / last update / availability / quantity.
Link: `https://handpickedfurniture.github.io/handpicked-ops-app/fabric-stock.html?supplier=FD`.

| Piece | Where |
|---|---|
| Fabric list = codes in `fabric_roll_widths` + codes ever ordered (`v_order_fabrics`); supplier = letter prefix (`fn_fabric_supplier_of`), named collections (HAVEN-AMBER ...) under OTHER | `v_fabric_master` |
| Current status, one row per fabric; every save also appended to the log (undo a bad write from there) | `fabric_stock_status`, `fabric_stock_status_log` |
| Read / save | `fn_fabric_stock_suppliers`, `fn_fabric_stock_list`, `fn_fabric_stock_save` (service_role only; unknown codes are skipped, max 5000 rows, name required) |
| The only door for the public page: verify_jwt OFF, calls the three functions with the service role | Edge Function `fabric-stock` |

anon has no grant on any of it (see the anon definer-view leak). Anyone with the link can write today — the
"Your name / company" box is self-declared. Access control is the planned next step.
SQL: `supabase/sql/20261117_fabric_stock_status.sql` (applied).

## Ready-made curtains register (23 Nov 2026)

`ready-curtains.html` — a standalone public page (NOT part of the ribbon app, no login) for registering
ready-made curtains from a phone. Required: type (American / Wave / Eyelet / Others + text), colour,
and a **size block** per curtain: width (left), height (right), quantity, optional height variation (free text, e.g. "300, 299, 298").
The + icon next to Size adds Curtain B, C ... (up to 20) under the same reference, each with its own size; two curtains with the
same width, height and variation are refused (raise the quantity instead). Also required: fabric (Blackout / Semi-blackout / Sheer), bottom finish (Lead band / Hemming),
condition (New / Good / Fair / Damaged), rack number, reference number, at least 1 photo. Optional: order no.,
window no., fabric no., one video (up to 150 MB). Up to 20 photos (shrunk to 2560 px JPEG in the browser).

Files are named `<REFERENCE>_A`, `_B`, … (reference is upper-cased, spaces become `-`); photos first, the video
continues the sequence (3 photos + video = `_A` `_B` `_C` and `_D.mp4`). A reference can be used once: a second
different submit with the same reference is refused, a retry of the same submit is accepted (`submission_id`).

| Piece | Where |
|---|---|
| One row per registration (`ready_curtains`), one row per curtain size (`ready_curtain_items`; flat view `v_ready_curtains` = one row per size with the details beside it), one row per file (with Drive copy state `drive_synced_at`, `drive_error`) | `ready_curtains`, `ready_curtain_files` |
| Private bucket, one-time signed upload URLs, 150 MB cap, image + video MIME only | Storage `ready-curtains` |
| The only door: verify_jwt OFF, `start` (validates, inserts, mints upload URLs) → browser uploads → `finish` (checks every file arrived) → copy to Drive | Edge Function `ready-curtains` |
| Drive copy: folder **Ready_Curtains** in My Drive, created by the app (drive.file scope, so it can only see folders it made) — resumable upload in 8 MB chunks; runs after every finish and from pg_cron every 2 min for retries | `syncDrive()` in the function, `fn_rc_run_sync()`, cron `handpicked-ready-curtains-sync` |
| Drive-only OAuth token + cron key live in Vault (`ready_curtains_drive_token`, `ready_curtains_cron_key`), set by `tools/ready_curtains_drive_auth.py` (re-run it to replace the token) | `fn_rc_secret`, `fn_rc_set_secret` (service role only) |

**Tie back** (25 Nov 2026): required chip - No tie back / Velcro tie back / Hook style tie back (`ready_curtains.tieback`).
The **pictures** show only two tie backs (user rule, 25 Nov 2026, second round): registered as Velcro -> the velcro belt of the user's own
photos (panel hangs straight, hourglass, level plain belt about 60 % down, nothing on its front, not touching the wall); anything else,
Hook style included -> the silver-grey rope with two faceted blocks (Temu goods 601102866045658), always in its own colours.
Every window shows one sharp, real-looking garden (never blurred, no flower field).

**Sign-in** (25 Nov 2026, third round): only approved email addresses. Own credential store (`rc_people`, `rc_sessions`, `rc_login_log`; `auth.ts`)
**on purpose**: a Supabase Auth account here is `authenticated` and can read about 100 ops tables, so curtain staff must not get one. Admin approves an
email on the page (People) -> one-time link, 7 days -> the person chooses a password (PBKDF2, 8+ characters). Sessions 30 days, only hashes are stored;
six wrong passwords lock that email for 15 minutes; removing a person signs them out at once. First admin / forgotten admin password:
`python tools/ready_curtains_add_admin.py <ingestion-agent> <email>` (opens the link in the browser, prints nothing).
`rc_settings.login_required` = `on` closes start / finish / create_image / feedback to everyone not signed in (15 s cache); set it to `off` to open the old no-login way.

**Create images** (25 Nov 2026): third button beside Discard and Save; needs type, fabric, tie back and **a photo of the fabric**.
USER RULE: the colour comes ONLY from the photo, the typed colour name is never used. Phones expose plain cloth to mid-grey (all five register photos
have a median of about 155, white cloth included), so a **light check** comes first: the cleaned cloth with Lighter / Darker / Warmer / Cooler, matched to the
real cloth by hand. Seven AI pictures (closed, open, tied back, tie belt close-up, bottom, two angles) plus the first two photos cleaned up.

**Modify images**: spoken (Hindi, English or mixed; 45 s, sent as 16 kHz WAV) or typed feedback -> `feedback` returns what to change in which picture ->
the person confirms -> a new **version** with only those pictures changed (blue frame); earlier versions stay. A change edits the picture shown (`previous`);
"draw again" starts from the golden picture; "it should be whiter" corrects the cloth once and redraws all seven from it. Logged in `rc_image_feedback`.

**Approve images**: shows the names first, then private Storage `_approved/<REF>/<approval id>/` -> Google Drive **Approved images / <REF> / `<REF>_A.jpg`, `_B` ...**
(folder made by the app, id in `rc_settings.approved_folder_id`; pictures left out take no letter). Approving a reference again asks first and
keeps the earlier folder as `<REF> (replaced <date time>)`. `rc_approvals`, `rc_approved_files`, `approve.ts`. Not approved = not saved.

| Piece | Where |
|---|---|
| One call = one picture: `create_image` edits an approved golden picture (private Storage `_templates/golden_<style>_<shot>.jpg`; the two tie-back shots exist once per tie back, `..._velcro.jpg` / `..._temu.jpg`; 27 in all) so only cloth and opacity change; a vision check compares it with the fabric photo, one redraw, remaining faults are returned and shown under the picture | `images.ts` |
| Every drawing rule, the change rule and the feedback rule, shared with the **CurtainsImages** skill | `rules.json` -> `python tools/build_curtain_rules.py` -> `rules.ts` -> redeploy (index, images, auth, approve, rules) |
| Fabric close-ups: real pixels only, in the browser (AI changed colour and weave); colour = median of the well lit 60 % of the whole photo | `prepare()` / `retouch()` in the page; same steps in the skill |
| Gemini key in Vault (`ready_curtains_gemini_key`), golden pictures upload | `tools/ready_curtains_image_setup.py` |
| Spending limit: 150 pictures / hour / person, 400 / day in total. The key is the SAME Gemini project as the ingestion agent: on 25 Nov 2026 Google throttled it near its **monthly spending cap** (429), so pictures can starve the agent | `rc_image_log`, constants in `images.ts` |

The tailors' template photos show customers' homes: they stay out of git and off the page.

anon has no grant on any of it (see the anon definer-view leak). With the login on, only approved
people can register (`ready_curtains.registered_by`). Storage keeps a copy of every file after the Drive copy (nothing is deleted automatically).
Files that failed to copy show `drive_error` and are retried by the cron.
SQL: `supabase/sql/20261123_ready_curtains.sql` (applied; plus the helper functions `fn_rc_set_secret` / `fn_rc_run_sync`).

## Reverse Invoices (30 Nov 2026)

`#/rinv`, a Home tile (🧮). From 30 Nov 2026 Kurtains send each PO with a priced **Contractor Purchase Order**
PDF (unit cost, cost without VAT, PO total). Finance bills from those, so each PO PDF is a reverse invoice.
SQL: `supabase/sql/20261130_reverse_invoices.sql` (applied).

| Step | Where |
|---|---|
| PO email imported; the priced PDF goes to Drive `HI/Kurtains PO` as `<order>_<PO>_v<n>.pdf` (n = the order's 1st, 2nd… PO) and to Storage `checklists/<order>/<PO>-po.pdf` | `ingestion-agent/agent.py` `save_po_pdf` |
| Every 5-minute pass: each imported `PO-CON-…` PO without a row is re-read from its email, the PDF parsed (header, priced lines, total) and written; line amounts must add up to the printed total or the row is marked **Check figures** | `ingestion-agent/reverse_invoice.py` `sweep` → `reverse_invoice`, `reverse_invoice_line` |
| Screen: filters, stat tiles (ex VAT, VAT 5%, with VAT), sortable table, lines + history per PO, bulk status, finance ref, Excel (sheets *Purchase orders* + *Lines*) | `js/mod-rinv.js`, `v_reverse_invoice` |

**Statuses:** New (default), Processed, Review, On hold, Cancelled - set on any number of ticked rows at once, with an
optional note, through `fn_rinv_set_status`; every change is in `reverse_invoice_event` (who, when, from → to, note).
The ✎ on a row sets finance's own invoice reference and the note (`fn_rinv_set_ref`). A re-read of a PO never resets
status, note or reference.

**Who can change them:** `ops` and the **`finance`** role (added 30 Nov 2026). `finance` reads every screen and writes
nothing else - `fn_is_viewer()` still says `role <> 'ops'` - but `fn_rinv_guard()` lets it through on these two functions.
Both are in `VIEWER_ALLOWED` in `js/api.js` so the client lets the call out; the database decides.

**Filters:** search (PO, order, ORD ref, customer, phone, SKU, finance ref, note), status chips with counts, PO date
and install date ranges (+ quick ranges), city, supplier, PO versions (latest per order / all / orders with several POs /
superseded only), data check (figures to check / free 0.00 lines / no PDF), finance ref yes/no, SKU, amount range.

**Price check (30 Nov 2026, user).** Every PO is compared with *our* price for the same order before
finance processes it: `v_invoice_po_lines` (the product catalog applied the way billing applies it — per metre
of adjusted width, per piece, roman stitching + fixing), line by line on the shared line number, in the view
`v_reverse_invoice_check`; `v_reverse_invoice` adds `our_total`, `price_diff` (PDF − ours), `price_check`
(match / mismatch / not_priced / superseded / no_order) and `price_issues`. A view, so it is always current and
nothing has to run. Only the order's current version can be compared (`order_lines_final` holds that one only), so
an older PO of a revised order shows *Older PO version*. Line checks: Same, Kurtains higher / lower, Different
SKU, Not in our order, No price in our list. The PO total is also checked against our whole order, which catches a
line we would bill that the PDF left out. The screen shows an *Our price* column, a *Price check* filter, two stat
tiles, both sides per line in the expanded row, a warning in the Processed dialog, and both sets of columns in
the Excel. The lateral joins carry `limit 1` on purpose: without it Postgres flattened the per-line lookup into a
whole-table hash join (270 ms for 8 POs instead of 2 ms).

**VAT** is computed at 5% in the view; the PDF only prints the cost without VAT. Only curtains POs are read: Floorz
(flooring) POs come from info@floorz.ae and the agent never fetches them.

## Edge Functions

The functions in `supabase/functions/` live in **this** repo because they exist only to serve this
app — `js/voice.js` calls `transcribe`, `js/mod-chotu.js` calls `chotu`, `js/mod-schedule.js` calls
`sched-ask`, `js/photos.js` calls `photo-signed-url`, and `wa-inbound` / `wa-register` are Chotu's
WhatsApp door (above). `expense-capture` is the morning copy behind Expense tracking, and `review-capture` the 5-minute copy of the Fixer group behind Reviews; `punctuality-sync` reads the Tookan arrival sheets behind Punctuality (deployed 18 Nov 2026, version 2). Deploy from the repo root, which is where the `supabase/` directory sits:

```bash
supabase functions deploy chotu --project-ref jrevqijbzzwdcwxcnwfa
```

`chotu`, `sched-ask`, `wa-inbound` and `wa-register` are deployed; `transcribe` and
`photo-signed-url` are 404 on the project. Without the CLI, deploy through the Supabase MCP
(`deploy_edge_function`), which is how the two `wa-*` functions went live.

They pass the caller's own bearer token through to PostgREST, so a function can never become a way
around RLS — and each one checks for that token itself before doing any work, because `verify_jwt`
does not (see Traps).

**Keep this directory in step with what is deployed.** `sched-ask` was recovered into the repo on
18 Aug 2026 having never been in it: it existed only on Supabase, so nobody reading this project
could see what the Schedule question box did, and a deploy from source would have replaced it with
nothing. If you edit a function in the dashboard, bring the change back here — the dashboard is a
deploy target, not where code is written.
