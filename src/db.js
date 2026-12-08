// Everything that reads or changes shared state. Each function takes the D1 database (`db`).
// Changes that must not collide (advancing the clock, caps, claiming the theme) are single
// statements or batches whose conditions are checked by the database itself.
import { parseTrack, shuffledIndex, norm, artistBlocked } from "../lib.js";

export const one = (db, sql, ...a) =>
  db
    .prepare(sql)
    .bind(...a)
    .first();
export const all = async (db, sql, ...a) =>
  (
    await db
      .prepare(sql)
      .bind(...a)
      .all()
  ).results;
export const run = (db, sql, ...a) =>
  db
    .prepare(sql)
    .bind(...a)
    .run();
const changed = (r) => (r.meta ? r.meta.changes : r.changes) > 0;
const rid = () => Math.random().toString(36).slice(2) + Date.now().toString(36);

/* ----------------------------- the clock ----------------------------- */

/** Moves the radio on if the current track has ended (or has failed and is being skipped).
    Safe to call from many requests at once. Returns the track playing, or { need: 'playlist' }. */
export async function advanceRadio(db, a) {
  const st = await one(db, "select seq, now, default_idx, default_day from radio_state where id = 1");
  const cur = st.now ? JSON.parse(st.now) : null;
  // a skip only counts for the current track, and only once someone has reported that it failed
  const skip = a.skipSeq != null && cur && cur.seq === a.skipSeq && !!cur.failed;
  if (cur && !skip && a.nowMs < cur.startedAt + cur.duration * 1000) return cur;

  let idx = st.default_idx;
  if (a.cfg.shuffleDaily && st.default_day !== a.day) idx = 0; // new day, new order

  let q = await one(db, "select * from queue where played = 0 and kind = 'user' order by id limit 1");
  if (!q) q = await one(db, "select * from queue where played = 0 and kind = 'auto' order by id limit 1");
  let nxt,
    qid = null;
  if (q) {
    nxt = {
      videoId: q.video_id,
      title: q.title,
      author: q.author,
      artist: q.artist,
      track: q.track,
      duration: q.duration,
      src: q.kind === "auto" ? "a" : "q",
    };
    qid = q.id;
  } else {
    const dp = await one(db, "select source, items, fetched_at from default_playlist where id = 1");
    const items = JSON.parse(dp.items || "[]");
    const stale =
      a.fresh && (!dp.fetched_at || dp.fetched_at < a.nowMs - a.cfg.playlistRefreshHours * 36e5);
    if (dp.source !== a.source || !items.length || stale) return { need: "playlist" };
    const pos = idx % items.length;
    const item = items[a.cfg.shuffleDaily ? shuffledIndex(a.day, items.length, pos) : pos];
    const p = parseTrack(item.title, item.author);
    nxt = { ...item, artist: p.artist, track: p.track, src: "d" };
    idx = (pos + 1) % items.length;
  }

  // the next track starts right after the last one ends (plus a short gap), so everyone stays aligned
  let start;
  if (!cur || skip) start = a.nowMs + 500;
  else {
    start = cur.startedAt + cur.duration * 1000 + a.cfg.gapMs;
    if (a.nowMs - start > 15000) start = a.nowMs + 500;
  }
  const seq = st.seq + 1,
    tok = rid();
  nxt = { ...nxt, startedAt: start, seq, tok };
  const ours = "(select json_extract(now, '$.tok') from radio_state where id = 1) = ?";
  const stmts = [
    db
      .prepare("update radio_state set seq = ?, now = ?, default_idx = ?, default_day = ? where id = 1 and seq = ?")
      .bind(seq, JSON.stringify(nxt), idx, a.day, st.seq),
    db
      .prepare(
        `insert into plays (day, video_id, title, author, artist, track, src, played_at)
         select ?, ?, ?, ?, ?, ?, ?, ? where ${ours}`,
      )
      .bind(a.day, nxt.videoId, nxt.title, nxt.author, nxt.artist, nxt.track, nxt.src, a.nowMs, tok),
  ];
  if (qid) stmts.push(db.prepare(`update queue set played = 1 where id = ? and ${ours}`).bind(qid, tok));
  const res = await db.batch(stmts);
  if (!changed(res[0])) {
    // someone else advanced first: use theirs
    const again = await one(db, "select now from radio_state where id = 1");
    return JSON.parse(again.now);
  }
  return nxt;
}

/** A listener's player couldn't play the current track. Only the first report counts. */
export async function reportFailure(db, seq, code, nowMs) {
  const r = await run(
    db,
    `update radio_state set now = json_set(now, '$.failed', json(?))
     where id = 1 and now is not null and seq = ? and json_extract(now, '$.failed') is null`,
    JSON.stringify({ code: String(code).slice(0, 12), at: nowMs }),
    seq,
  );
  return changed(r);
}

/* ----------------------------- default playlist ----------------------------- */

export const getPlaylist = async (db) => {
  const r = await one(db, "select source, items, fetched_at, failed_at from default_playlist where id = 1");
  return { ...r, items: JSON.parse(r.items || "[]") };
};
/** Only one request at a time refreshes the playlist; a failed refresh backs off before retrying. */
export async function playlistTryLock(db, nowMs, retrySeconds) {
  const r = await run(
    db,
    "update default_playlist set failed_at = ? where id = 1 and (failed_at is null or failed_at < ?)",
    nowMs,
    nowMs - retrySeconds * 1000,
  );
  return changed(r);
}
export async function savePlaylist(db, source, items, nowMs, restart = false) {
  await db.batch([
    db
      .prepare("update default_playlist set source = ?, items = ?, fetched_at = ?, failed_at = null where id = 1")
      .bind(source, JSON.stringify(items), nowMs),
    ...(restart ? [db.prepare("update radio_state set default_idx = 0 where id = 1")] : []),
  ]);
}

/* ----------------------------- queue and shoutouts ----------------------------- */

export async function queueAdd(db, t, owner, nowMs, cfg) {
  const p = parseTrack(t.title, t.author);
  const r = await run(
    db,
    `insert into queue (kind, video_id, title, author, artist, track, duration, owner, created_at)
     select 'user', ?, ?, ?, ?, ?, ?, ?, ?
     where (select count(*) from queue where played = 0 and kind = 'user' and owner = ?) < ?`,
    t.id,
    t.title,
    t.author,
    p.artist,
    p.track,
    t.duration,
    owner,
    nowMs,
    owner,
    cfg.maxQueued,
  );
  return changed(r) ? "ok" : "cap";
}
export async function queueRemove(db, id, owner, admin) {
  const r = admin
    ? await run(db, "delete from queue where id = ? and played = 0", id)
    : await run(db, "delete from queue where id = ? and played = 0 and kind = 'user' and owner = ?", id, owner);
  return changed(r);
}

export async function shoutAdd(db, text, owner, name, nowMs, cfg) {
  const r = await run(
    db,
    `insert into shoutouts (text, owner, name, created_at)
     select ?, ?, ?, ?
     where (select count(*) from shoutouts where owner = ? and created_at > ?) < ?`,
    text.slice(0, cfg.shoutMaxLength),
    owner,
    name,
    nowMs,
    owner,
    nowMs - cfg.shoutHours * 36e5,
    cfg.maxShouts,
  );
  return changed(r) ? "ok" : "cap";
}
export async function shoutRemove(db, id, owner, admin) {
  const r = admin
    ? await run(db, "delete from shoutouts where id = ?", id)
    : await run(db, "delete from shoutouts where id = ? and owner = ?", id, owner);
  return changed(r);
}

/* ----------------------------- the day's theme ----------------------------- */

const claimOk = (c, nowMs, cfg) =>
  nowMs - c.last_seen <= cfg.claimIdleSeconds * 1000 && nowMs - c.claimed_at <= cfg.claimMaxMinutes * 6e4;
const declined = async (db, day, owner) =>
  !!(await one(db, "select 1 as x from theme_declines where day = ? and owner = ?", day, owner));
const UPSERT_CLAIM = `insert into theme_claims (day, owner, name, claimed_at, last_seen) values (?, ?, ?, ?, ?)
  on conflict (day) do update set owner = excluded.owner, name = excluded.name,
    claimed_at = excluded.claimed_at, last_seen = excluded.last_seen`;
const STALE = `where theme_claims.last_seen < ? or theme_claims.claimed_at < ?
  or exists (select 1 from theme_declines d where d.day = theme_claims.day and d.owner = theme_claims.owner)`;

/** The "first person in each day picks the theme" hand-off, run whenever someone loads the page. */
export async function themeClaimState(db, day, owner, name, nowMs, cfg) {
  const idleCut = nowMs - cfg.claimIdleSeconds * 1000,
    maxCut = nowMs - cfg.claimMaxMinutes * 6e4;
  if (await one(db, "select 1 as x from themes where day = ?", day)) return { claim: false, choosing: false };
  const mine = await declined(db, day, owner);
  let c = await one(db, "select * from theme_claims where day = ?", day);
  const valid = c && !(await declined(db, day, c.owner)) && claimOk(c, nowMs, cfg);
  if (valid) {
    if (c.owner === owner) {
      if (nowMs - c.last_seen > 3000)
        await run(db, "update theme_claims set last_seen = ? where day = ? and owner = ?", nowMs, day, owner);
      return { claim: true, choosing: false };
    }
    return { claim: false, choosing: true };
  }
  if (mine) return { claim: false, choosing: false };
  if (c && c.owner === owner && nowMs - c.claimed_at > cfg.claimMaxMinutes * 6e4) {
    // held the prompt too long: pass it on
    await db.batch([
      db.prepare("insert or ignore into theme_declines (day, owner) values (?, ?)").bind(day, owner),
      db.prepare("delete from theme_claims where day = ?").bind(day),
    ]);
    return { claim: false, choosing: false };
  }
  await run(db, UPSERT_CLAIM + " " + STALE, day, owner, name, nowMs, nowMs, idleCut, maxCut);
  c = await one(db, "select * from theme_claims where day = ?", day);
  return c && c.owner === owner ? { claim: true, choosing: false } : { claim: false, choosing: true };
}

/** Quick read-only check, so a theme isn't sent to Gemini unless the person is allowed to set it. */
export async function themeStatus(db, day, owner, nowMs, cfg, admin) {
  const th = await one(db, "select author from themes where day = ?", day);
  if (th) return admin || th.author === owner ? "edit" : "forbidden";
  if (admin) return "create";
  const c = await one(db, "select * from theme_claims where day = ?", day);
  if (c && c.owner === owner && claimOk(c, nowMs, cfg) && !(await declined(db, day, owner))) return "create";
  return "claim";
}

export async function setTheme(db, a) {
  const { day, owner, name, palette, nowMs, cfg, admin } = a;
  const title = a.title.slice(0, cfg.titleMax),
    desc = a.desc.slice(0, cfg.descMax);
  const th = await one(db, "select author from themes where day = ?", day);
  if (th) {
    if (th.author !== owner && !admin) return "forbidden";
    await run(
      db,
      "update themes set title = ?, description = ?, palette = ?, updated_at = ? where day = ?",
      title,
      desc,
      palette,
      nowMs,
      day,
    );
    return "ok";
  }
  if (!admin) {
    const c = await one(db, "select * from theme_claims where day = ?", day);
    if (!c || c.owner !== owner || !claimOk(c, nowMs, cfg) || (await declined(db, day, owner))) return "claim";
  }
  const r = await run(
    db,
    `insert into themes (day, title, description, palette, author, author_name, created_at, updated_at)
     values (?, ?, ?, ?, ?, ?, ?, ?) on conflict (day) do nothing`,
    day,
    title,
    desc,
    palette,
    owner,
    name,
    nowMs,
    nowMs,
  );
  if (!changed(r)) return "claim"; // someone set it a moment ago
  await run(db, "delete from theme_claims where day = ?", day);
  return "ok";
}

export async function themeDismiss(db, day, owner) {
  await db.batch([
    db.prepare("insert or ignore into theme_declines (day, owner) values (?, ?)").bind(day, owner),
    db.prepare("delete from theme_claims where day = ? and owner = ?").bind(day, owner),
  ]);
}

/** Lets someone claim the theme prompt when there is no theme and nobody else is choosing.
    An admin can take it from whoever has it. Returns 'ok', 'taken' or 'set'. */
export async function themeTake(db, day, owner, name, nowMs, cfg, admin) {
  if (await one(db, "select 1 as x from themes where day = ?", day)) return "set";
  if (admin) await run(db, UPSERT_CLAIM, day, owner, name, nowMs, nowMs);
  else
    await run(
      db,
      UPSERT_CLAIM +
        ` where theme_claims.owner = excluded.owner or theme_claims.last_seen < ? or theme_claims.claimed_at < ?
          or exists (select 1 from theme_declines d where d.day = theme_claims.day and d.owner = theme_claims.owner)`,
      day,
      owner,
      name,
      nowMs,
      nowMs,
      nowMs - cfg.claimIdleSeconds * 1000,
      nowMs - cfg.claimMaxMinutes * 6e4,
    );
  const c = await one(db, "select owner from theme_claims where day = ?", day);
  if (c && c.owner === owner) {
    await run(db, "delete from theme_declines where day = ? and owner = ?", day, owner);
    return "ok";
  }
  return "taken";
}

/* ----------------------------- what the page shows ----------------------------- */

export async function snapshot(db, a) {
  const { day, owner, name, nowMs, cfg, admin, radioPicksShown } = a;
  const claim = await themeClaimState(db, day, owner, name, nowMs, cfg);
  const [st, userQ, autoQ, shouts, th] = await Promise.all([
    one(db, "select now from radio_state where id = 1"),
    all(db, "select id, title, author, artist, track, owner from queue where played = 0 and kind = 'user' order by id"),
    all(
      db,
      "select id, title, author, artist, track from queue where played = 0 and kind = 'auto' order by id limit ?",
      radioPicksShown,
    ),
    all(db, "select id, text, name, owner from shoutouts where created_at > ? order by id", nowMs - cfg.shoutHours * 36e5),
    one(db, "select title, description, palette, author from themes where day = ?", day),
  ]);
  return {
    now: st && st.now ? JSON.parse(st.now) : null,
    queue: [
      ...userQ.map((q) => ({
        id: q.id,
        title: q.title,
        author: q.author,
        artist: q.artist,
        track: q.track,
        mine: q.owner === owner,
        canRemove: q.owner === owner || admin,
      })),
      ...autoQ.map((q) => ({
        id: q.id,
        title: q.title,
        author: q.author,
        artist: q.artist,
        track: q.track,
        auto: true,
        mine: false,
        canRemove: admin,
      })),
    ],
    shouts: shouts.map((s) => ({
      id: s.id,
      text: s.text,
      name: s.name,
      mine: s.owner === owner,
      canRemove: s.owner === owner || admin,
    })),
    theme: th
      ? {
          title: th.title,
          description: th.description,
          palette: th.palette,
          mine: th.author === owner || admin,
        }
      : null,
    claim: claim.claim,
    choosing: claim.choosing,
  };
}

/** Past days: each day's theme (if any) and the songs that played that day. */
export async function history(db, days) {
  const ds = await all(
    db,
    "select day from (select day from plays union select day from themes) order by day desc limit ?",
    days,
  );
  const out = [];
  for (const { day } of ds) {
    const th = await one(db, "select title, description, palette from themes where day = ?", day);
    const songs = await all(
      db,
      "select id, title, author, artist, track, src from plays where day = ? order by id limit 600",
      day,
    );
    out.push({ day, theme: th || null, songs });
  }
  return out;
}

/** Admin: remove one song from History. */
export async function historyRemoveSong(db, id) {
  return changed(await run(db, "delete from plays where id = ?", id));
}
/** Admin: remove a whole day (its theme and its songs) from History. */
export async function historyRemoveDay(db, day) {
  const r = await db.batch([
    db.prepare("delete from plays where day = ?").bind(day),
    db.prepare("delete from themes where day = ?").bind(day),
    db.prepare("delete from theme_claims where day = ?").bind(day),
    db.prepare("delete from theme_declines where day = ?").bind(day),
  ]);
  return r.some(changed);
}
/** Admin: move a waiting song up or down among songs of the same kind (queued by people, or picked by the radio).
    Swaps the two rows' ids, which is what sets the order, in one atomic step. */
export async function queueMove(db, id, dir) {
  const me = await one(db, "select id, kind from queue where id = ? and played = 0", id);
  if (!me) return false;
  const nb =
    dir === "up"
      ? await one(db, "select id from queue where played = 0 and kind = ? and id < ? order by id desc limit 1", me.kind, me.id)
      : await one(db, "select id from queue where played = 0 and kind = ? and id > ? order by id limit 1", me.kind, me.id);
  if (!nb) return true; // already at the end
  await db.batch([
    db.prepare("update queue set id = -1 where id = ?").bind(me.id),
    db.prepare("update queue set id = ? where id = ?").bind(me.id, nb.id),
    db.prepare("update queue set id = ? where id = -1").bind(nb.id),
  ]);
  return true;
}

/* ----------------------------- small helpers ----------------------------- */

/** Counts a hit for `key` in the current window; returns how many so far (including this one). */
export async function rateHit(db, key, windowMs, nowMs) {
  const win = Math.floor(nowMs / windowMs);
  const r = await one(
    db,
    `insert into rate (key, win, n) values (?, ?, 1)
     on conflict (key) do update set n = case when rate.win = excluded.win then rate.n + 1 else 1 end, win = excluded.win
     returning n`,
    key,
    win,
  );
  return r.n;
}

/* ----------------------------- artists the radio never picks ----------------------------- */
export const blockedArtists = (db) => all(db, "select key, name from blocked_artists order by at desc, key");

/** Blocks an artist, and takes any of their songs out of the radio's own upcoming picks. Returns false if the name is empty. */
export async function blockArtist(db, name, nowMs) {
  const key = norm(name);
  if (!key) return false;
  await run(db, "insert or ignore into blocked_artists (key, name, at) values (?, ?, ?)", key, String(name).trim(), nowMs);
  const set = new Set([key]);
  const waiting = await all(db, "select id, artist from queue where played = 0 and kind = 'auto'");
  for (const q of waiting) if (artistBlocked(set, q.artist)) await run(db, "delete from queue where id = ?", q.id);
  return true;
}
export const unblockArtist = async (db, key) => changed(await run(db, "delete from blocked_artists where key = ?", String(key)));