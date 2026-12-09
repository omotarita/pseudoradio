// What plays when nobody has queued anything.
// 1. Gemini is asked for songs that listeners with the same taste would want next (see gemini.js).
// 2. If Gemini is unavailable or gives too few, ListenBrainz fills in: similar artists, then their most-listened songs.
// 3. Repeat rules are applied, then only the next few songs are found on YouTube (cheaply, remembering every match).
import { all, one, run } from "./db.js";
import { norm, trackKey, artistBlocked } from "../lib.js";

const changed = (r) => (r.meta ? r.meta.changes : r.changes) > 0;
const UA = "pseudoradio/3.0 ( https://radio.omotara.me )"; // MusicBrainz asks every app to identify itself
const LB_ALGORITHM = "session_based_days_7500_session_300_contribution_5_threshold_10_limit_100_filter_True_skip_30";

export function createEngine({ db, env, S, yt, gemini, fetchFn = fetch }) {
  const E = S.engine;
  const enabled = E.enabled && (!!(gemini && gemini.enabled) || E.listenBrainz);

  /** One cached web lookup (ListenBrainz and MusicBrainz answers don't change quickly). */
  async function cached(key, url) {
    const now = Date.now();
    const c = await one(db, "select json, fetched_at from api_cache where key = ?", key);
    if (c && now - c.fetched_at < E.cacheDays * 864e5) return JSON.parse(c.json);
    const r = await fetchFn(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(8000) });
    if (!r.ok && r.status !== 404) throw new Error(`${new URL(url).hostname} answered ${r.status}`);
    let out = null;
    try {
      out = r.ok ? await r.json() : null;
    } catch {}
    await run(
      db,
      "insert into api_cache (key, json, fetched_at) values (?, ?, ?) on conflict (key) do update set json = excluded.json, fetched_at = excluded.fetched_at",
      key,
      JSON.stringify(out),
      now,
    );
    return out;
  }

  /** Finds the first array of objects that have a name, wherever the service nests it. */
  const listIn = (j) => {
    if (Array.isArray(j)) {
      for (const x of j) if (x && typeof x === "object" && !Array.isArray(x) && (x.name || x.artist_name)) return j;
      for (const x of j) {
        const f = Array.isArray(x) || (x && typeof x === "object") ? listIn(x) : null;
        if (f) return f;
      }
    } else if (j && typeof j === "object") for (const v of Object.values(j)) {
      const f = listIn(v);
      if (f) return f;
    }
    return null;
  };

  /** ListenBrainz: the artist's id, similar artists, then each one's most-listened songs. */
  async function viaListenBrainz(artist) {
    const mb = await cached(
      "mb|" + norm(artist),
      `https://musicbrainz.org/ws/2/artist?query=${encodeURIComponent('artist:"' + artist.replace(/"/g, "") + '"')}&fmt=json&limit=1`,
    );
    const mbid = mb && mb.artists && mb.artists[0] && mb.artists[0].id;
    if (!mbid) return [];
    const sim = listIn(
      await cached(
        "lbsim|" + mbid,
        `https://labs.api.listenbrainz.org/similar-artists/json?artist_mbids=${mbid}&algorithm=${LB_ALGORITHM}`,
      ),
    );
    const pool = (sim || [])
      .map((a) => ({ name: a.name || a.artist_name, mbid: a.artist_mbid || a.mbid, score: +a.score || +a.match || 0 }))
      .filter((a) => a.name && a.mbid && a.mbid !== mbid)
      .slice(0, E.lbSimilarPool);
    // take some from near and some from far down the list, not just the closest few
    const n = Math.min(E.lbSimilarArtists, pool.length);
    const arts = Array.from({ length: n }, (_, i) => pool[Math.floor((i * pool.length) / n)]);
    const top = Math.max(1, ...arts.map((a) => a.score));
    const found = [];
    for (const a of arts) {
      const recs = (await cached("lbtop|" + a.mbid, `https://api.listenbrainz.org/1/popularity/top-recordings-for-artist/${a.mbid}`)) || [];
      const list = (Array.isArray(recs) ? recs : []).filter((r) => r.recording_name);
      found.push({ a, list, pop: Math.max(0, ...list.slice(0, 1).map((r) => +r.total_listen_count || 0)) });
    }
    // fame tiers, relative to the others found: the most-listened third are "huge", the least-listened third "niche"
    // (without listen counts everyone is just "known")
    const counted = found.filter((f) => f.pop > 0).sort((x, y) => y.pop - x.pop);
    const tierOf = (f) => {
      const i = counted.indexOf(f);
      if (i < 0 || counted.length < 3) return "known";
      return i < counted.length / 3 ? "huge" : i >= (2 * counted.length) / 3 ? "niche" : "known";
    };
    const out = [];
    for (const f of found) {
      const tier = tierOf(f);
      const picks = tier === "niche" && f.list.length > 1 ? f.list.slice(1) : f.list; // a niche artist's deeper cuts, not their biggest song
      for (const r of picks.slice(0, E.lbTracksPerArtist))
        out.push({ artist: r.artist_name || f.a.name, track: r.recording_name, match: 0.3 + 0.5 * (f.a.score / top), tier });
    }
    return out;
  }

  /** The same artist at most N times in a row, unless most of the last few songs were already theirs. */
  function artistAllowed(ctx, artist) {
    const a = norm(artist);
    let run_ = 0;
    for (let i = ctx.length - 1; i >= 0 && ctx[i] === a; i--) run_++;
    if (run_ < E.artistRunLimit) return true;
    return ctx.slice(-E.artistDominantOf).filter((x) => x === a).length >= E.artistDominantCount;
  }

  /** Finds a song on YouTube, spending units only if we've never looked for it before. */
  async function resolve(c) {
    const nk = { artist: norm(c.artist), track: norm(c.track) },
      key = nk.artist + "|" + nk.track;
    const hit = await one(db, "select * from track_cache where key = ?", key);
    if (hit && Date.now() - hit.fetched_at < E.cacheDays * 864e5)
      return hit.ok
        ? {
            id: hit.video_id,
            title: hit.title,
            author: hit.author,
            duration: hit.duration,
            views: (await one(db, "select views from track_views where video_id = ?", hit.video_id))?.views ?? null,
          }
        : null;
    const v = await yt.findForRadio(c.artist, c.track, nk);
    if (v && v.views != null)
      await run(db, "insert or replace into track_views (video_id, views) values (?, ?)", v.id, v.views);
    await run(
      db,
      `insert into track_cache (key, ok, video_id, title, author, duration, fetched_at) values (?, ?, ?, ?, ?, ?, ?)
       on conflict (key) do update set ok = excluded.ok, video_id = excluded.video_id, title = excluded.title,
         author = excluded.author, duration = excluded.duration, fetched_at = excluded.fetched_at`,
      key,
      v ? 1 : 0,
      v?.id ?? null,
      v?.title ?? null,
      v?.author ?? null,
      v?.duration ?? null,
      Date.now(),
    );
    return v;
  }

  /** Lines up more radio picks if fewer than bufferSize are waiting. Only one refill runs at a time. */
  async function refill({ theme = null, nowMs = Date.now() } = {}) {
    if (!enabled) return { skipped: "off" };
    // YouTube searches for the radio's own picks stop early, leaving the rest of the day's allowance for people (the free default playlist plays meanwhile)
    const stopAt = S.youtube && S.youtube.radioStopsAtPercent;
    if (stopAt && yt && (await yt.usage()).percent >= stopAt) return { skipped: "budget" };
    const lock = await run(db, "update engine_lock set until = ? where id = 1 and until < ?", nowMs + E.lockSeconds * 1000, nowMs);
    if (!changed(lock)) return { skipped: "busy" };
    try {
      const planned = await all(db, "select video_id, artist, track from queue where played = 0 and kind = 'auto' order by id");
      const need = E.bufferSize - planned.length;
      if (need <= 0) return { skipped: "full" };
      const recent = (
        await all(db, "select artist, track from plays order by id desc limit ?", Math.max(E.seedSongs, E.recentSongsBlocked))
      ).reverse(); // oldest first
      // seeds are what people chose (queued, or the default playlist), never the radio's own picks, so it can't feed on itself
      let seeds = (
        await all(db, "select artist, track from plays where src in ('q','d') order by id desc limit ?", E.seedSongs)
      ).filter((r) => r.artist && r.track);
      if (!seeds.length)
        seeds = recent
          .slice(-E.seedSongs)
          .reverse()
          .filter((r) => r.artist && r.track); // nothing chosen by people yet: use whatever played
      if (!seeds.length) return { skipped: "no seeds" };
      const tail = planned.length ? planned[planned.length - 1] : recent[recent.length - 1]; // the song the new picks will follow
      const lens = E.lenses && E.lenses.length ? E.lenses[Math.floor(Math.random() * E.lenses.length)] : "";

      // 1. candidates. Gemini first: its list is already in the order that flows best, so it keeps that order.
      const cand = new Map();
      const add = (list, f) =>
        list.forEach((t, i) => {
          const k = trackKey(t.artist, t.track);
          if (!cand.has(k)) cand.set(k, { artist: t.artist, track: t.track, ...f(t, i, list.length) });
        });
      let viaGemini = 0,
        viaLB = 0;
      const blockedRows = await all(db, "select key, name from blocked_artists");
      const blockedKeys = new Set(blockedRows.map((r) => r.key));
      const sug = gemini && gemini.enabled
        ? await gemini.suggest({
            theme,
            seeds: seeds.slice(0, E.seedSongs),
            avoid: recent.slice(-E.recentSongsBlocked),
            count: E.geminiSuggest,
            mix: E.reach,
            blocked: blockedRows.map((r) => r.name),
            lens,
            anchor: tail ? { artist: tail.artist, track: tail.track } : null,
            themeShare: E.themeShare || 0,
            step: (E.vibe && E.vibe.maxStep) ?? 2,
          })
        : null;
      if (sug) {
        add(sug, (t, i, n) => ({ score: 1 - (0.5 * i) / n, g: true, tier: t.tier, lead: t.lead, genre: t.genre, energy: t.energy, mood: t.mood }));
        viaGemini = sug.length;
      }
      if (cand.size < E.minCandidates && E.listenBrainz)
        for (const s of seeds.slice(0, E.lbSeeds))
          try {
            const l = await viaListenBrainz(s.artist);
            add(l, (t) => ({ score: t.match * 0.8, g: false, tier: t.tier }));
            viaLB += l.length;
          } catch (e) {
            console.warn("ListenBrainz:", e.message);
          }
      for (const s of seeds) cand.delete(trackKey(s.artist, s.track));
      if (!cand.size) return { skipped: "no candidates", viaGemini, viaLB };

      // 2. repeat rules: never the very recent, at most N plays in 48 hours, a gentle penalty for anything played this week
      const bad = new Set((await all(db, "select key from bad_tracks")).map((r) => r.key));
      const week = await all(db, "select artist, track, played_at from plays where played_at > ?", nowMs - 7 * 864e5);
      const c48 = new Map(),
        c7 = new Map();
      for (const p of week) {
        const k = trackKey(p.artist, p.track);
        c7.set(k, (c7.get(k) || 0) + 1);
        if (p.played_at > nowMs - E.repeatWindowHours * 36e5) c48.set(k, (c48.get(k) || 0) + 1);
      }
      const blocked = new Set(recent.slice(-E.recentSongsBlocked).map((r) => trackKey(r.artist, r.track)));
      for (const p of planned) blocked.add(trackKey(p.artist, p.track));
      const ranked = [];
      for (const [k, c] of cand) {
        const n48 = c48.get(k) || 0;
        if (bad.has(k) || blocked.has(k) || n48 >= E.maxPlaysPer48h || artistBlocked(blockedKeys, c.artist)) continue;
        const n7 = c7.get(k) || 0;
        c.score *= Math.pow(0.4, n48) * Math.pow(0.85, Math.max(0, n7 - n48)) * (c.g ? 1 : 0.9 + 0.2 * Math.random());
        ranked.push(c);
      }
      ranked.sort((a, b) => b.score - a.score);
      const top = ranked.slice(0, E.rankCandidates);
      if (!top.length) return { skipped: "all filtered" };

      // 3. Gemini's own suggestions are already ordered. For ListenBrainz picks, Gemini orders them for the theme and flow if it can; otherwise the score order stands.
      let order = null;
      if (!viaGemini && gemini && gemini.enabled) order = await gemini.rank({ theme, recent: recent.slice(-3), candidates: top, pick: E.rankPick });
      const picked = new Set(order || []);
      const ordered = [...(order || []).map((i) => top[i]), ...top.filter((_, i) => !picked.has(i))];

      // 4. find just the next few on YouTube
      const ctx = [...recent.map((r) => norm(r.artist)), ...planned.map((p) => norm(p.artist))];
      const have = new Set(planned.map((p) => p.video_id));
      const R = E.reach || {},
        wt = { huge: R.huge ?? 0, known: R.known ?? 1, niche: R.niche ?? 0 };
      const drawTier = () => {
        const tot = wt.huge + wt.known + wt.niche;
        if (tot <= 0) return null;
        let x = Math.random() * tot;
        for (const t of ["niche", "known", "huge"]) if ((x -= wt[t]) < 0) return t;
        return "known";
      };
      const pool = [...ordered];
      // the vibe of the song the next pick follows (Gemini scored the anchor on the same scale as its suggestions), and the genres just before
      const V = E.vibe || {},
        step = V.maxStep ?? 2;
      let ref = (sug && sug.anchor) || null;
      const genres = ref && ref.genre ? [ref.genre] : [];
      const dist = (c) => (ref && c.energy != null && c.mood != null ? Math.max(Math.abs(c.energy - ref.energy), Math.abs(c.mood - ref.mood)) : 0);
      const genreOK = (c) => !c.genre || !V.genreRunMax || genres.length < V.genreRunMax || !genres.slice(-V.genreRunMax).every((g) => g === c.genre);
      const drawLead = () => (theme && E.themeShare ? (Math.random() < E.themeShare ? "theme" : "sound") : null);
      let added = 0,
        tries = 0;
      while (pool.length && added < need && tries < need + 4) {
        // each slot draws a fame level and (if there is a theme) whether it is theme-led. The best-ordered song that suits, and keeps the vibe within a step of the last, fills it.
        const tier = drawTier(),
          lead = drawLead();
        const base = (c) => artistAllowed(ctx, c.artist) && genreOK(c);
        const find = (pred) => pool.findIndex((c) => base(c) && dist(c) <= step && pred(c));
        const isTier = (c) => (c.tier || "known") === tier,
          isLead = (c) => (c.lead || "sound") === lead;
        let i = -1;
        for (const pred of [
          (c) => (!tier || isTier(c)) && (!lead || isLead(c)),
          (c) => !lead || isLead(c),
          (c) => !tier || isTier(c),
          () => true,
        ])
          if ((i = find(pred)) >= 0) break;
        if (i < 0) {
          // nothing keeps the vibe within a step: take the closest one
          let best = Infinity;
          pool.forEach((c, j) => {
            if (base(c) && dist(c) < best) ((best = dist(c)), (i = j));
          });
        }
        if (i < 0) break;
        const [c] = pool.splice(i, 1);
        tries++;
        let v;
        try {
          v = await resolve(c);
        } catch (e) {
          console.warn("Radio pick stopped:", e.message);
          break; // out of YouTube allowance, or YouTube is down: try again later
        }
        if (!v || have.has(v.id)) continue;
        if ((c.tier || "known") === "niche" && R.nicheMaxViews && v.views != null && v.views > R.nicheMaxViews) {
          c.tier = "known"; // too well known to count as niche: keep it for a "known" slot
          pool.push(c);
          continue;
        }
        await run(
          db,
          `insert into queue (kind, video_id, title, author, artist, track, duration, owner, created_at)
           values ('auto', ?, ?, ?, ?, ?, ?, null, ?)`,
          v.id,
          v.title,
          v.author,
          c.artist,
          c.track,
          v.duration,
          nowMs,
        );
        have.add(v.id);
        ctx.push(norm(c.artist));
        if (c.energy != null && c.mood != null) ref = { energy: c.energy, mood: c.mood };
        if (c.genre) genres.push(c.genre);
        added++;
      }
      return { added, viaGemini, viaLB, candidates: top.length };
    } finally {
      await run(db, "update engine_lock set until = 0 where id = 1");
    }
  }

  const needsRefill = async () =>
    enabled &&
    (await one(db, "select count(*) as n from queue where played = 0 and kind = 'auto'")).n < E.bufferSize;
  const markBad = (artist, track) =>
    run(db, "insert or replace into bad_tracks (key, at) values (?, ?)", trackKey(artist, track), Date.now());

  return { enabled, refill, needsRefill, markBad, artistAllowed };
}
