// Pure helpers (no side effects), kept separate so they can be tested.

/** Calendar day that starts at 05:00 in the given timezone, as YYYY-MM-DD. */
export function dayKey(tz, d = new Date(), startHour = 5) {
  const f = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  });
  const p = Object.fromEntries(
    f.formatToParts(d).map((x) => [x.type, x.value]),
  );
  let t = Date.UTC(+p.year, +p.month - 1, +p.day);
  if (+p.hour < startHour) t -= 864e5;
  return new Date(t).toISOString().slice(0, 10);
}

/** Pulls a video id and/or playlist id out of any common YouTube link. */
export function parseYT(u) {
  try {
    const x = new URL(String(u).trim());
    const h = x.hostname.replace(/^www\.|^m\./, "");
    let vid = null;
    if (h === "youtu.be") vid = x.pathname.slice(1).split("/")[0];
    else if (h.endsWith("youtube.com")) {
      if (x.pathname === "/watch") vid = x.searchParams.get("v");
      else {
        const m = x.pathname.match(/^\/(shorts|embed|live)\/([\w-]{11})/);
        if (m) vid = m[2];
      }
    } else return null;
    return {
      vid: /^[\w-]{11}$/.test(vid || "") ? vid : null,
      list: x.searchParams.get("list") || null,
    };
  } catch {
    return null;
  }
}

/** ISO-8601 duration (PT3M25S) to seconds. */
export function iso(s) {
  const m = /PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(s) || [];
  return (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0);
}

/** 205 -> "3:25", 3725 -> "1:02:05" */
export function fmtLen(sec) {
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600),
    m = Math.floor((sec % 3600) / 60),
    s = sec % 60;
  return h
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
}

/** Fills {name} placeholders in a message template. */
export function fill(template, vars = {}) {
  return String(template).replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m);
}

/** Stable 32-bit hash (FNV-1a), the same on every server. */
export function hash32(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** The track at position `pos` of the default playlist in the day's shuffled order (same for everyone). */
export function shuffledIndex(day, len, pos) {
  const order = [...Array(len).keys()].sort(
    (a, b) => hash32(day + ":" + a) - hash32(day + ":" + b) || a - b,
  );
  return order[pos % len];
}

/** Best guess at artist and song from a YouTube title and channel name. */
export function parseTrack(title, author) {
  const t = String(title || "")
    .replace(
      /\s*[\(\[][^\)\]]*(official|video|audio|lyrics?|visuali[sz]er|remaster|hd|4k)[^\)\]]*[\)\]]/gi,
      "",
    )
    .trim();
  const m = t.match(/^(.+?)\s[-–—]\s(.+)$/);
  if (m) return { artist: m[1].trim(), track: m[2].trim() };
  return {
    artist: String(author || "")
      .replace(/\s*-\s*Topic$|VEVO$/i, "")
      .trim(),
    track: t,
  };
}

/** Lower-case, accent-free key for matching songs and artists ("Beyoncé (feat. X)" -> "beyonce"). */
export function norm(s) {
  return String(s || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s*[\(\[][^\)\]]*[\)\]]/g, "")
    .replace(/\s+(feat|ft|featuring)\.?\s.*$/, "")
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}
/** Is this artist (or anyone credited alongside them, "A, B", "A & B", "A x B", "A feat. B") on the blocked list? `blocked` is a Set of norm() keys. */
export function artistBlocked(blocked, artist) {
  if (!blocked || !blocked.size) return false;
  if (blocked.has(norm(artist))) return true;
  return String(artist || "")
    .split(/\s*(?:,|;|&|\+|\bfeat\.?|\bft\.?|\bfeaturing\b|\bx\b|\bwith\b)\s*/i)
    .some((p) => p && blocked.has(norm(p)));
}
export const trackKey = (artist, track) => norm(artist) + "|" + norm(track);

/** A display name: letters, numbers and basic punctuation only, at most `max` characters. */
export function cleanName(s, max = 30) {
  return String(s || "")
    .replace(/[\u0000-\u001f<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

/** The Pacific-time calendar day. YouTube's daily allowance resets at midnight there. */
export function pacificDay(d = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
  }).format(d);
}