// Bus-list stop names are typed by riders, so one stop often appears under several spellings ("Paper mill circle",
// "Pepper mill circle"). These pure helpers spot names that look like the same place, and stops whose pin looks out of
// road order, so the office can check them. They only suggest; nothing is changed without the office.

const filler = new Set(["circle", "cicrle", "circel", "stop", "bus", "busstop", "stand", "near", "to", "the", "mysore", "mysuru", "road", "rd",
  "main", "signal", "signel", "arch", "point", "opp", "opposite", "nagara", "layout", "of", "and", "in", "at", "college", "engg", "engineering",
  "depo", "depot"]);

/** A stop name reduced to the part that names the place, with common spelling differences removed. */
export function stopNameKey(label: string): string {
  const words = label.toLowerCase().normalize("NFKD").replace(/[^a-z\s]/g, " ").split(/\s+/).filter(w => w && !filler.has(w));
  return words.join("").replace(/(.)\1+/g, "$1").replace(/h/g, "").replace(/aa/g, "a").replace(/ee/g, "i").replace(/oo/g, "u");
}

function distance(a: string, b: string) {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]!; row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const here = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = here;
    }
  }
  return row[b.length]!;
}

/** True when two stop names look like the same place. */
export function sameStopName(a: string, b: string): boolean {
  const x = stopNameKey(a), y = stopNameKey(b);
  if (x.length < 3 || y.length < 3) return false;
  if (x === y) return true;
  // One name inside the other counts only when it is most of it ("Taralabalu" in "Taralabalu school"), not a shared area name.
  if ((x.includes(y) || y.includes(x)) && Math.min(x.length, y.length) >= 0.7 * Math.max(x.length, y.length)) return true;
  return distance(x, y) <= Math.max(1, Math.floor(Math.min(x.length, y.length) * 0.15));
}

/** Kilometres between two points. */
export function km(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

/** Ids of placed stops that look out of road order: a bus moves away from its first stop, so a stop that is clearly
 * closer to the first stop than an earlier stop was probably listed in the wrong place. Stops in pickup order. */
export function outOfOrderStops(stops: { id: string; lat: number | null; lon: number | null }[], slackKm = 1.5): Set<string> {
  const placed = stops.filter((s): s is { id: string; lat: number; lon: number } => s.lat !== null && s.lon !== null);
  const flagged = new Set<string>();
  if (placed.length < 3) return flagged;
  let farthest = 0;
  for (const s of placed) {
    const d = km(placed[0]!, s);
    if (d < farthest - slackKm) flagged.add(s.id);
    farthest = Math.max(farthest, d);
  }
  return flagged;
}
