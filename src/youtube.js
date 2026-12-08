// YouTube Data API access, with two keys and a running count of the day's units.
// A search costs 100 units and almost everything else costs 1, so the rest of the app is built to search rarely.
import { iso, fmtLen, fill, pacificDay } from "../lib.js";
import TEXT from "../messages.js";
import { all, one, run } from "./db.js";

export function createYouTube({ db, env, S, fetchFn = fetch }) {
  const keys = [env.YOUTUBE_API_KEY, env.YOUTUBE_API_KEY_2].filter(Boolean);
  const perKey = S.youtube.unitsPerKeyPerDay - S.youtube.reserveUnits;
  const countryCode = (S.radio.countryCode || "").toUpperCase();
  const countryName = (() => {
    try {
      return countryCode ? new Intl.DisplayNames(["en"], { type: "region" }).of(countryCode) : "";
    } catch {
      return countryCode;
    }
  })();

  /** How much of today's allowance is used, across all keys. */
  async function usage() {
    const rows = await all(db, "select slot, used, exhausted from quota where day = ?", pacificDay());
    let used = 0;
    for (let i = 0; i < keys.length; i++) {
      const r = rows.find((x) => x.slot === i);
      used += r ? (r.exhausted ? S.youtube.unitsPerKeyPerDay : Math.min(r.used, S.youtube.unitsPerKeyPerDay)) : 0;
    }
    const total = keys.length * S.youtube.unitsPerKeyPerDay;
    return { used, total, percent: total ? Math.round((used / total) * 100) : 100, keys: keys.length };
  }

  async function reserve(cost) {
    const day = pacificDay();
    const rows = await all(db, "select slot, used, exhausted from quota where day = ?", day);
    for (let i = 0; i < keys.length; i++) {
      const r = rows.find((x) => x.slot === i);
      if (r && (r.exhausted || r.used + cost > perKey)) continue;
      await run(
        db,
        "insert into quota (day, slot, used) values (?, ?, ?) on conflict (day, slot) do update set used = used + ?",
        day,
        i,
        cost,
        cost,
      );
      return i;
    }
    return -1;
  }

  async function call(path, params, cost) {
    for (;;) {
      const slot = await reserve(cost);
      if (slot < 0) throw Object.assign(new Error("YouTube allowance used up"), { code: "quota" });
      const u = new URL("https://www.googleapis.com/youtube/v3" + path);
      Object.entries({ ...params, key: keys[slot] }).forEach(([k, v]) => u.searchParams.set(k, v));
      const r = await fetchFn(u);
      const j = await r.json();
      if (!r.ok || j.error) {
        const msg = j.error?.message || String(r.status);
        if (/quota/i.test(msg)) {
          // this key is spent for today: mark it and try the other one
          await run(
            db,
            "insert into quota (day, slot, used, exhausted) values (?, ?, 0, 1) on conflict (day, slot) do update set exhausted = 1",
            pacificDay(),
            slot,
          );
          continue;
        }
        throw Object.assign(new Error("YouTube API: " + msg), { code: "yt" });
      }
      return j;
    }
  }

  async function videoDetails(ids) {
    const out = [];
    for (let i = 0; i < ids.length; i += 50) {
      const j = await call(
        "/videos",
        { part: "snippet,contentDetails,status,statistics", id: ids.slice(i, i + 50).join(","), maxResults: 50 },
        1,
      );
      for (const v of j.items || []) {
        const rr = v.contentDetails.regionRestriction;
        out.push({
          id: v.id,
          title: v.snippet.title,
          author: v.snippet.channelTitle,
          duration: iso(v.contentDetails.duration),
          views: v.statistics && v.statistics.viewCount != null ? Number(v.statistics.viewCount) : null,
          privacy: v.status.privacyStatus,
          embeddable: v.status.embeddable !== false,
          live: !!v.snippet.liveBroadcastContent && v.snippet.liveBroadcastContent !== "none",
          age: v.contentDetails.contentRating?.ytRating === "ytAgeRestricted",
          unavailable: ["deleted", "failed", "rejected"].includes(v.status.uploadStatus),
          regionBlocked: !!(
            countryCode &&
            rr &&
            ((rr.blocked || []).includes(countryCode) || (rr.allowed && !rr.allowed.includes(countryCode)))
          ),
        });
      }
    }
    return out;
  }

  /** Why a video can't be used, or null if it can. */
  function problem(v, range = { min: S.radio.minTrackSeconds, max: S.radio.maxTrackSeconds }) {
    if (v.privacy === "private") return { code: "private" };
    if (v.unavailable) return { code: "unavailable" };
    if (v.live) return { code: "live" };
    if (!v.embeddable) return { code: "embed" };
    if (v.age) return { code: "age" };
    if (v.regionBlocked) return { code: "region", vars: { country: countryName } };
    if (v.duration < range.min)
      return { code: "short", vars: { length: fmtLen(v.duration), min: fmtLen(range.min) } };
    if (v.duration > range.max)
      return { code: "long", vars: { length: fmtLen(v.duration), max: fmtLen(range.max) } };
    return null;
  }
  const reasonText = (p) => fill(TEXT.problems[p.code] || TEXT.problems.unavailable, p.vars);

  const searchRange = { min: S.radio.searchMinSeconds, max: S.radio.searchMaxSeconds };

  /** A listener's song + artist search. Looks at several results so that, if none work, it can say why. */
  async function searchTrack(artist, song) {
    const s = await call("/search", { part: "snippet", type: "video", maxResults: 8, q: `${artist} ${song} audio` }, 100);
    const ids = (s.items || []).map((i) => i.id.videoId).filter(Boolean);
    if (!ids.length) return { none: true };
    const d = await videoDetails(ids);
    const ordered = ids.map((id) => d.find((v) => v.id === id)).filter(Boolean);
    const good = ordered.find((v) => !problem(v, searchRange));
    if (good) return { track: good };
    return ordered.length ? { blocked: ordered[0], problem: problem(ordered[0], searchRange) } : { none: true };
  }

  /** The radio's own search for a song it has chosen: music category, embeddable only, best title match. */
  async function findForRadio(artist, track, nk) {
    const s = await call(
      "/search",
      {
        part: "snippet",
        type: "video",
        videoCategoryId: "10",
        videoEmbeddable: "true",
        maxResults: 5,
        q: `${artist} ${track}`,
      },
      100,
    );
    const ids = (s.items || []).map((i) => i.id.videoId).filter(Boolean);
    if (!ids.length) return null;
    const d = await videoDetails(ids);
    const usable = ids.map((id) => d.find((v) => v.id === id)).filter((v) => v && !problem(v, searchRange));
    const t = nk.track,
      a = nk.artist;
    const score = (v) => {
      const h = (v.title + " " + v.author).toLowerCase();
      return (h.includes(t) ? 2 : 0) + (h.includes(a) ? 2 : 0) + (/official|audio|topic/.test(h) ? 1 : 0);
    };
    usable.sort((x, y) => score(y) - score(x));
    return usable[0] || null;
  }

  /** The videos in a playlist (or a single video), already filtered to those that can be played. */
  async function loadPlaylistItems(p) {
    let ids = [];
    if (p.list) {
      let tok = "";
      do {
        const j = await call(
          "/playlistItems",
          { part: "contentDetails", playlistId: p.list, maxResults: 50, ...(tok ? { pageToken: tok } : {}) },
          1,
        );
        ids.push(...(j.items || []).map((i) => i.contentDetails.videoId));
        tok = j.nextPageToken || "";
      } while (tok && ids.length < 300);
    } else if (p.vid) ids = [p.vid];
    const all_ = await videoDetails(ids);
    const items = [],
      skipped = [];
    for (const v of all_) {
      const pr = problem(v);
      if (pr) skipped.push({ title: v.title, id: v.id, reason: reasonText(pr) });
      else items.push({ videoId: v.id, title: v.title, author: v.author, duration: v.duration });
    }
    items.skipped = skipped; // so the caller can say why nothing could be used
    return items;
  }

  return { videoDetails, problem, reasonText, searchTrack, findForRadio, loadPlaylistItems, usage, keyCount: keys.length };
}