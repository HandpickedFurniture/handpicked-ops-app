/* Home page: the group headings (key + icon) and the app's own module tiles.
 *
 * The internal links themselves (Google Sheets, Apps Script web apps, Drive folders, forms) are NOT in
 * this file any more. This repo is public (GitHub Pages), and a URL committed here is readable by the
 * whole internet - on 10 Dec 2026 a third party found the team's sheets that way. The links now live in
 * the database table public.internal_links, which only signed-in staff can read; mod-home.js loads them
 * after login and files each row under the group whose `key` matches its `grp`.
 * Add or change a link in the Supabase table editor, never in this file. */

export const LINK_GROUPS = [
  { key: "grp.daily",     icon: "📋" },
  { key: "grp.capture",   icon: "📝" },
  { key: "grp.reference", icon: "📐" },
  { key: "grp.training",  icon: "🎓" },
  { key: "grp.admin",     icon: "🗂️" },
];

/* The app's own modules, shown first - this is an operations app, not a bookmark page.
 *
 * EVERY module is here, including the seven in the ribbon. Home is the full index: the ribbon holds
 * the seven screens used daily, and Schedule, Transfers, Dashboard, Reports, End of day, Photo audit
 * and Roles - real screens that are opened weekly rather than hourly - are reached from here. A
 * screen that is off the strip must still be one obvious click away, or it is gone.
 *
 * `ops` marks a tile only a full-access account sees; a viewer has nothing to do on Roles. */
export const APP_TILES = [
  { hash: "#/chotu",      key: "nav.chotu",      icon: "🗣️", desc: "home.dChotu" },
  { hash: "#/production", key: "nav.production", icon: "✂️",  desc: "home.dProduction" },
  { hash: "#/reports?rep=production", key: "nav.planning", icon: "🗂️", desc: "home.dPlanning" },
  { hash: "#/fabcalc",    key: "nav.fabcalc",    icon: "📐",  desc: "home.dFabcalc" },
  { hash: "#/prep",       key: "nav.prep",       icon: "🧵",  desc: "home.dPrep" },
  { hash: "#/status?view=isr", key: "nav.isr",   icon: "🔁",  desc: "home.dIsr" },
  { hash: "#/tailors",    key: "nav.tailors",    icon: "🪡",  desc: "home.dTailors" },
  { hash: "#/reviews",    key: "nav.reviews",    icon: "⭐",  desc: "home.dReviews" },
  { hash: "#/punctuality", key: "nav.punctuality", icon: "⏱️", desc: "home.dPunctuality" },
  { hash: "#/status",     key: "nav.status",     icon: "🚚",  desc: "home.dInstall" },
  { hash: "#/schedule",   key: "nav.schedule",   icon: "🗓️", desc: "home.dSchedule" },
  { hash: "#/stepper",    key: "nav.stepper",    icon: "🧭",  desc: "home.dStepper" },
  { hash: "#/transfer",   key: "nav.transfer",   icon: "📦",  desc: "home.dTransfer" },
  { hash: "#/inventory",  key: "nav.inventory",  icon: "🔩",  desc: "home.dInventory" },
  { hash: "#/po",         key: "nav.po",         icon: "📄",  desc: "home.dPo" },
  { hash: "#/finance",    key: "nav.finance",    icon: "🧾",  desc: "home.dFinance" },
  { hash: "#/rinv",       key: "nav.rinv",       icon: "🧮",  desc: "home.dRinv" },
  { hash: "#/expenses",   key: "nav.expenses",   icon: "⛽",  desc: "home.dExpenses", ops: true },
  { hash: "#/dashboard",  key: "nav.dashboard",  icon: "📊",  desc: "home.dDashboard" },
  { hash: "#/reports",    key: "nav.reports",    icon: "📈",  desc: "home.dReports" },
  { hash: "#/eod",        key: "nav.eod",        icon: "🌙",  desc: "home.dEod" },
  { hash: "#/audit",      key: "nav.audit",      icon: "📷",  desc: "home.dAudit" },
  { hash: "#/roles",      key: "nav.roles",      icon: "🔑",  desc: "home.dRoles", ops: true },
];

export const SITE_SOURCE = "https://sites.google.com/handpickedfurniture.com/links/home";
