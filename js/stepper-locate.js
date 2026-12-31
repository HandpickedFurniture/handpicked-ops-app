/* Where an order really is (17 Dec 2026, user: "whenever the location pin is missing, read the address and
 * identify a location" and "compare GPS with the address; flag a mismatch of more than a few minutes").
 *
 * Signals per order, from fn_stepper_locations:
 *   manual     a pin somebody put on the map for this address (always wins)
 *   found      the point read from the address itself (edge function geocode-address, Google Maps)
 *              precision building | street | area | none
 *   community  the centre of the community named in the address (our gazetteer)
 *   pin        the GPS pin on the 3D sheet - often wrong
 * plus a maps link or plus code written inside the address, which stepper-facts.js has already applied.
 *
 * chooseLocation() picks the point the scheduler plans with and says when the GPS pin and the address are
 * more than travel.mismatch_min (5) minutes' drive apart. Pure functions: no DOM, no network.
 */
export const locKey = (f) => `${f.order_id}|${f.city}|${f.address || ""}`;

export function distKm(a, b) {
  const r = Math.PI / 180;
  const h = Math.sin((b.lat - a.lat) * r / 2) ** 2 +
    Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin((b.lng - a.lng) * r / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}
// driving minutes for a straight-line distance, with the scheduler's own speed bands (no buffer)
export function driveMin(km, travel) {
  const band = travel.bands.find((x) => x.max_km == null || km <= x.max_km);
  return (km * band.road_factor) / band.kmh * 60;
}

const num = (p) => (p && p.lat != null && p.lng != null ? { ...p, lat: Number(p.lat), lng: Number(p.lng) } : null);

/* f = the order's fact (lat/lng/loc_confidence/loc_note from the resolver and the address text).
 * Returns the fields to put on it: {lat, lng, loc_confidence, loc_note, loc_mismatch}. */
export function chooseLocation(f, sig, travel) {
  const s = sig || {};
  const manual = num(s.manual), pin = num(s.pin), community = num(s.community);
  const found = s.found && s.found.precision !== "none" ? num(s.found) : null;
  const inText = ["link", "plus code"].includes(f.loc_confidence) ? num({ lat: f.lat, lng: f.lng }) : null;
  const to = (p, conf, note, mismatch) =>
    ({ lat: p.lat, lng: p.lng, loc_confidence: conf, loc_note: note, loc_mismatch: mismatch || null });

  if (manual) return to(manual, "manual", "Pin set by hand on the map" + (manual.by ? " by " + manual.by : ""));

  // what the address says, best first
  const exactFound = found && ["building", "street"].includes(found.precision) ? found : null;
  // a "building" that is far from the community the address names is a wrong match: trust the community
  const astray = exactFound && community && distKm(exactFound, community) > (travel.astray_km ?? 8);
  let addr = null;
  if (inText) addr = { p: inText, conf: f.loc_confidence, note: f.loc_note, exact: true };
  else if (exactFound && !astray) addr = { p: exactFound, conf: "address", note: `Found from the address: ${exactFound.name || exactFound.precision}`, exact: true };
  else if (community) addr = { p: community, conf: "area", note: `Area from the address: ${community.name}`, exact: false };
  else if (found) addr = { p: found, conf: "area", note: `Area from the address: ${found.name || ""}`, exact: false };

  if (!addr) {
    if (pin) return to(pin, "low", "The address could not be placed - using the GPS pin, which is often wrong");
    if (f.lat != null && f.loc_confidence !== "none")
      return { lat: f.lat, lng: f.lng, loc_confidence: f.loc_confidence, loc_note: f.loc_note, loc_mismatch: null };
    return { lat: f.lat, lng: f.lng, loc_confidence: "none", loc_note: "Neither the address nor a GPS pin places this order", loc_mismatch: null };
  }
  if (!pin) return to(addr.p, addr.conf, addr.note + " (no GPS pin)");

  // an area is a few km across: only the distance beyond its radius counts against the pin
  const km = distKm(pin, addr.p);
  const beyond = addr.exact ? km : Math.max(0, km - (travel.area_radius_km ?? 2.5));
  const min = driveMin(beyond, travel);
  if (min > (travel.mismatch_min ?? 5)) {
    return to(addr.p, addr.conf, addr.note, {
      min: Math.round(min), km: Math.round(km * 10) / 10, using: "address",
      pin: { lat: pin.lat, lng: pin.lng }, addr: { lat: addr.p.lat, lng: addr.p.lng },
    });
  }
  // they agree: a building found from the address stays; otherwise the pin is the more exact of the two
  if (addr.conf === "address" && found.precision === "building") return to(addr.p, addr.conf, addr.note + " · GPS pin agrees");
  if (inText) return to(addr.p, addr.conf, addr.note + " · GPS pin agrees");
  return to(pin, "gps", "GPS pin, checked against the address");
}
