import { Hono } from "hono";
import { dayKey, parseYT, fill, cleanName, trackKey } from "../lib.js";
import TEXT from "../messages.js";
import NAMES from "../names.js";
import defaultSettings from "../settings.js";
import * as D from "./db.js";
import { createYouTube } from "./youtube.js";
import { createGemini } from "./gemini.js";
import { createEngine } from "./engine.js";
import * as A from "./admin.js";

/* Everything shared lives in D1, so any Worker instance can serve any request.
   `deps` lets the tests swap in a fake clock and fake network. */
export function createApp(S = defaultSettings, deps = {}) {
  const now = deps.now || (() => Date.now());
  const f = (...a) => (deps.fetch || fetch)(...a);
  const app = new Hono();
  app.pending = []; // background work, so tests can wait for it

  const cfg = {
    gapMs: S.radio.gapSeconds * 1000,
    shuffleDaily: S.radio.shuffleDaily,
    playlistRefreshHours: S.radio.playlistRefreshHours,
    playlistRetrySeconds: S.radio.playlistRetrySeconds,
    maxQueued: S.queue.maxPerPerson,
    maxShouts: S.shoutouts.maxPerPerson,
    shoutMaxLength: S.shoutouts.maxLength,
    shoutHours: S.shoutouts.hoursVisible,
    titleMax: S.theme.titleMaxLength,
    descMax: S.theme.descriptionMaxLength,
    claimIdleSeconds: S.theme.claimIdleSeconds,
    claimMaxMinutes: S.theme.claimMaxMinutes,
  };
  const clip = (t, n = 60) => {
    t = String(t || "this video");
    return t.length > n ? t.slice(0, n - 1) + "…" : t;
  };
  const send = (c, status, error, message) => c.json({ error, message }, status);
  const bg = (c, p) => {
    p = Promise.resolve(p).catch((e) => console.warn("Background task:", e.message));
    try {
      c.executionCtx.waitUntil(p);
    } catch {
      app.pending.push(p);
    }
  };

  /* services, built once per request */
  const svc = (c) => {
    let s = c.get("svc");
    if (!s) {
      const db = c.env.DB,
        env = c.env;
      const yt = createYouTube({ db, env, S, fetchFn: f });
      const gemini = createGemini({ env, fetchFn: f });
      const engine = createEngine({ db, env, S, yt, gemini, fetchFn: f });
      s = { db, env, yt, gemini, engine, tz: env.DAY_TIMEZONE || "UTC" };
      c.set("svc", s);
    }
    return s;
  };
  const today = (c) => dayKey(svc(c).tz, new Date(now()), S.dayStartHour);

  /* the default playlist: what's saved in the database (editable from the page), else the starting link from the config */
  async function playlistSource(c) {
    const { db, env } = svc(c);
    return (await D.getPlaylist(db)).source || env.DEFAULT_PLAYLIST_URL || "";
  }
  async function loadPlaylist(c, source) {
    const { db, yt } = svc(c);
    const p = parseYT(source);
    if (!p) throw new Error("The default playlist is not a YouTube link");
    const items = await yt.loadPlaylistItems(p);
    if (!items.length)
      throw new Error(
        "The default playlist has no playable videos" +
          (items.skipped && items.skipped[0] ? ` (${clip(items.skipped[0].title)}: ${items.skipped[0].reason})` : ""),
      );
    await D.savePlaylist(db, source, items, now());
  }

  /* moves the radio on if the current track has ended; safe to call from many requests at once */
  async function advance(c, skipSeq = null) {
    const { db } = svc(c);
    const a = { nowMs: now(), source: await playlistSource(c), day: today(c), cfg, fresh: true, skipSeq };
    let r = await D.advanceRadio(db, a);
    if (r && r.need === "playlist") {
      if (await D.playlistTryLock(db, now(), cfg.playlistRetrySeconds)) {
        try {
          await loadPlaylist(c, a.source);
        } catch (e) {
          console.error("Playlist load failed:", e.message);
        }
      }
      r = await D.advanceRadio(db, { ...a, fresh: false, nowMs: now() });
    }
    return r && !r.need ? r : null;
  }

  app.onError((e, c) => {
    console.error(e);
    if (e.code === "quota") return send(c, 503, "quota", TEXT.quota);
    if (e.code === "yt") return send(c, 502, "youtube", TEXT.youtubeDown);
    return c.json({ error: "server" }, 500);
  });

  /* ----------------------------- public pages ----------------------------- */
  app.get("/config.js", (c) =>
    c.body(
      `window.RADIO=${JSON.stringify({
        limits: {
          shoutSeconds: S.shoutouts.secondsEach,
          queueMax: S.queue.maxPerPerson,
          shoutMax: S.shoutouts.maxPerPerson,
          shoutLen: S.shoutouts.maxLength,
          shoutHours: S.shoutouts.hoursVisible,
          titleLen: S.theme.titleMaxLength,
          descLen: S.theme.descriptionMaxLength,
          refreshSeconds: S.page.refreshSeconds,
          refreshHiddenSeconds: S.page.refreshSecondsHidden,
          themeSeconds: S.page.themeSeconds,
          idleUntuneHours: S.page.idleUntuneHours || 0,
          pausePercent: S.youtube.userSearchesStopAtPercent,
        },
        text: { failed: TEXT.failed, queueFull: TEXT.queueFull },
        names: NAMES,
      })};`,
      200,
      { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store" },
    ),
  );
  app.get("/healthz", (c) => c.text("ok"));
  /* ----------------------------- admin sign-in (emailed link) ----------------------------- */
  const page = (c, body, status = 200) =>
    c.html(
      `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>pseudoradio admin</title><link rel="stylesheet" href="/style.css"></head><body><div class="sheet" style="margin:12vh auto;max-width:420px">${body}</div></body></html>`,
      status,
    );
  const secure = (c) => new URL(c.req.url).protocol === "https:";
  const origin = (c) => (c.env.SITE_URL || new URL(c.req.url).origin).replace(/\/$/, "");
  const loginForm = (note = "") =>
    `<h2>Admin sign-in</h2><p class="sub">Enter your admin email and we’ll send you a sign-in link.</p>${note}<form method="post" action="/admin/login"><label class="fld"><span>Email</span><input name="email" type="email" required autocomplete="email" autofocus></label><div class="row"><button class="btn" type="submit">Email me a link</button></div></form>`;

  app.get("/admin", async (c) => {
    if (await A.adminEmail(c.req.raw, c.env, c.env.DB, now())) return c.redirect("/", 302);
    return page(c, loginForm());
  });
  app.post("/admin/login", async (c) => {
    const body = await c.req.parseBody().catch(() => ({}));
    const email = String(body.email || "").trim().toLowerCase().slice(0, 200);
    const ip = c.req.header("cf-connecting-ip") || "local";
    const sent = page(c, `<h2>Check your email</h2><p class="sub">If that address is allowed, a sign-in link is on its way. It works once and lasts ${A.LINK_MINUTES} minutes.</p>`);
    if ((await D.rateHit(c.env.DB, "login-ip:" + ip, 36e5, now())) > 10)
      return page(c, `<h2>Too many tries</h2><p class="sub">Wait a while and try again.</p>`, 429);
    if (!A.isAllowed(c.env, email)) return sent; // same answer either way, so nobody can find out who is an admin
    if ((await D.rateHit(c.env.DB, "login-email:" + email, 36e5, now())) > 5) return sent;
    try {
      await A.sendLink({ db: c.env.DB, env: c.env, email, origin: origin(c), fetchFn: f, nowMs: now() });
    } catch (e) {
      console.error("Sign-in email failed:", e.message);
    }
    return sent;
  });
  /* Opening the link only shows a button: email scanners that pre-open links can't use the token up. */
  app.get("/admin/verify", (c) => {
    const t = c.req.query("token") || "";
    if (!/^[a-f0-9]{64}$/.test(t)) return page(c, `<h2>Link not valid</h2><p class="sub"><a href="/admin">Ask for a new one.</a></p>`, 400);
    return page(c, `<h2>Sign in</h2><p class="sub">Press the button to finish signing in on this device.</p><form method="post" action="/admin/verify"><input type="hidden" name="token" value="${t}"><div class="row"><button class="btn" type="submit">Sign in</button></div></form>`);
  });
  app.post("/admin/verify", async (c) => {
    const t = String((await c.req.parseBody().catch(() => ({}))).token || "");
    const session = /^[a-f0-9]{64}$/.test(t) ? await A.redeem({ db: c.env.DB, env: c.env, token: t, nowMs: now() }) : null;
    if (!session) return page(c, `<h2>Link expired</h2><p class="sub">It may have been used already. <a href="/admin">Ask for a new one.</a></p>`, 400);
    c.header("Set-Cookie", A.cookieHeader(session, secure(c)));
    return c.redirect("/", 303);
  });
  app.post("/admin/logout", async (c) => {
    const t = new RegExp(`(?:^|;\\s*)${A.COOKIE}=([a-f0-9]{64})`).exec(c.req.header("cookie") || "")?.[1];
    if (t) await A.endSession(c.env.DB, t);
    c.header("Set-Cookie", A.cookieHeader("", secure(c), true));
    return c.redirect("/", 303);
  });

  /* ----------------------------- who is asking ----------------------------- */
  /* Listeners are anonymous: a random id kept in their browser. Admins are the people who have signed in by emailed link. */
  app.use("/api/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    const dev = c.req.header("x-device") || "";
    if (!/^[\w-]{16,64}$/.test(dev)) return c.json({ error: "device" }, 400);
    let name = "";
    try {
      name = cleanName(decodeURIComponent(c.req.header("x-name") || ""));
    } catch {}
    const email = await A.adminEmail(c.req.raw, c.env, c.env.DB, now());
    c.set("admin", !!email);
    c.set("owner", email ? "admin:" + email : dev); // an admin is the same person on every device
    c.set("name", email ? A.adminName(c.env, email) || name || "Admin" : name || "pseudo"); // an admin's name is fixed in ADMIN_EMAILS
    await next();
  });

  app.get("/api/state", async (c) => {
    const { db, yt, engine, gemini } = svc(c);
    const owner = c.get("owner"),
      admin = c.get("admin"),
      day = today(c);
    const snapArgs = () => ({
      day,
      owner,
      name: c.get("name"),
      nowMs: now(),
      cfg,
      admin,
      radioPicksShown: S.queue.radioPicksShown,
    });
    let snap = await D.snapshot(db, snapArgs());
    const n = snap.now;
    /* Only a page that is tuned in keeps the radio moving and lines up its next songs. Pages that are just open
       (or forgotten in a tab) only look, so nobody spends YouTube searches on an empty room. The very first
       track of a new radio is the one exception. */
    const listening = c.req.header("X-Listening") === "1";
    if ((listening || !n) && (!n || now() >= n.startedAt + n.duration * 1000)) {
      try {
        if (await advance(c)) snap = await D.snapshot(db, snapArgs());
      } catch (e) {
        console.error("Could not start a track:", e.message);
      }
    }
    if (listening && (await engine.needsRefill())) bg(c, engine.refill({ theme: snap.theme, nowMs: now() }));
    /* tempo, energy and colours for the picture: from the cache, or asked of Gemini in the background (once per song per 10 minutes) */
    let feel = null;
    const cur = snap.now;
    if (cur && cur.artist && cur.track) {
      const key = trackKey(cur.artist, cur.track);
      const row = await D.one(db, "select bpm, energy, c1, c2 from track_feel where key = ?", key);
      if (row) feel = row;
      else if (gemini.enabled && (await D.rateHit(db, "feel:" + key, 600000, now())) === 1)
        bg(
          c,
          gemini.feel(cur.artist, cur.track).then((f) =>
            f
              ? D.run(
                  db,
                  "insert or replace into track_feel (key, bpm, energy, c1, c2, at) values (?,?,?,?,?,?)",
                  key,
                  f.bpm,
                  f.energy,
                  f.c1,
                  f.c2,
                  now(),
                )
              : null,
          ),
        );
    }
    const u = await yt.usage();
    c.header("Cache-Control", "no-store");
    return c.json({
      serverNow: now(),
      day,
      me: { name: c.get("name"), admin },
      now: snap.now
        ? {
            seq: snap.now.seq,
            videoId: snap.now.videoId,
            title: snap.now.title,
            author: snap.now.author,
            artist: snap.now.artist,
            track: snap.now.track,
            duration: snap.now.duration,
            startedAt: snap.now.startedAt,
            src: snap.now.src,
            failed: snap.now.failed ? { code: snap.now.failed.code } : null,
          }
        : null,
      feel,
      queue: snap.queue,
      shouts: snap.shouts,
      theme: snap.theme,
      claim: snap.claim,
      choosing: snap.choosing,
      quota: admin ? { percent: u.percent, show: u.percent >= S.youtube.meterFromPercent } : { show: false }, // the allowance is for admins only
    });
  });

  /* ----------------------------- queueing ----------------------------- */
  const cantQueueText = (v, p, yt) =>
    `${fill(TEXT.cantQueue, { title: clip(v.title), reason: yt.reasonText(p) })} ${TEXT.tips[p.code] || ""}`.trim();

  /* find a track from a YouTube link, or from song + artist; if it can't be used, say exactly why */
  app.post("/api/resolve", async (c) => {
    const { db, yt } = svc(c);
    const body = await c.req.json().catch(() => ({}));
    const link = String(body.link || "").trim(),
      song = String(body.song || "").trim(),
      artist = String(body.artist || "").trim();
    let t;
    if (link) {
      const p = parseYT(link);
      if (!p || !p.vid) {
        if (/spotify\.com|^spotify:/i.test(link)) return send(c, 400, "spotify", TEXT.spotify);
        if (p && p.list) return send(c, 400, "playlist", TEXT.playlist);
        return send(c, 400, "badLink", TEXT.badLink);
      }
      [t] = await yt.videoDetails([p.vid]);
      if (!t) return send(c, 404, "notFound", TEXT.notFound);
      const pr = yt.problem(t);
      if (pr) return send(c, 422, pr.code, cantQueueText(t, pr, yt));
    } else {
      if (!song || !artist) return send(c, 400, "both", TEXT.both);
      /* a search costs 100 units, so it is limited per person, and pauses to leave allowance for the radio's own picks */
      if (!c.get("admin")) {
        const hits = await D.rateHit(db, "search:" + c.get("owner"), 36e5, now());
        if (hits > S.youtube.searchesPerPersonPerHour) return send(c, 429, "rate", TEXT.rateSearch);
        if ((await yt.usage()).percent >= S.youtube.userSearchesStopAtPercent)
          return send(c, 503, "paused", TEXT.searchPaused);
      }
      const r = await yt.searchTrack(artist.slice(0, 80), song.slice(0, 80));
      if (r.none) return send(c, 404, "nf", fill(TEXT.searchNothing, { song, artist }));
      if (r.blocked)
        return send(
          c,
          422,
          r.problem.code,
          `${fill(TEXT.searchBlocked, { title: clip(r.blocked.title), reason: yt.reasonText(r.problem) })} ${TEXT.tips.search}`,
        );
      t = r.track;
    }
    return c.json({ track: { id: t.id, title: t.title, author: t.author, duration: t.duration } });
  });

  app.post("/api/queue", async (c) => {
    const { db, yt } = svc(c);
    const id = String((await c.req.json().catch(() => ({}))).videoId || "");
    if (!/^[\w-]{11}$/.test(id)) return send(c, 400, "badLink", TEXT.badLink);
    const [t] = await yt.videoDetails([id]);
    if (!t) return send(c, 404, "notFound", TEXT.notFound);
    const pr = yt.problem(t);
    if (pr) return send(c, 422, pr.code, cantQueueText(t, pr, yt));
    const r = await D.queueAdd(db, t, c.get("owner"), now(), cfg);
    if (r === "cap") return send(c, 429, "cap", fill(TEXT.queueFull, { max: S.queue.maxPerPerson }));
    return c.json({ ok: true });
  });
  app.delete("/api/queue/:id", async (c) => {
    const ok = await D.queueRemove(svc(c).db, Number(c.req.param("id")), c.get("owner"), c.get("admin"));
    return ok ? c.json({ ok: true }) : c.json({ error: "nf" }, 404);
  });

  /* ----------------------------- shoutouts ----------------------------- */
  app.post("/api/shout", async (c) => {
    const text = String((await c.req.json().catch(() => ({}))).text || "")
      .trim()
      .slice(0, S.shoutouts.maxLength);
    if (!text) return c.json({ error: "empty" }, 400);
    const r = await D.shoutAdd(svc(c).db, text, c.get("owner"), c.get("name"), now(), cfg);
    return r === "cap" ? c.json({ error: "cap" }, 429) : c.json({ ok: true });
  });
  app.delete("/api/shout/:id", async (c) => {
    const ok = await D.shoutRemove(svc(c).db, Number(c.req.param("id")), c.get("owner"), c.get("admin"));
    return ok ? c.json({ ok: true }) : c.json({ error: "nf" }, 404);
  });

  /* ----------------------------- a song that can't be played ----------------------------- */
  /* a listener's player could not play the current song: everyone is told, and anyone may then skip it */
  app.post("/api/fail", async (c) => {
    const { db, engine } = svc(c);
    const b = await c.req.json().catch(() => ({}));
    const seq = Number(b.seq);
    if (!Number.isInteger(seq)) return send(c, 400, "bad", "");
    const code =
      String(b.code ?? "other")
        .replace(/[^\w-]/g, "")
        .slice(0, 12) || "other";
    const recorded = await D.reportFailure(db, seq, code, now());
    if (recorded && code !== "153") {
      // the radio won't pick this song again (153 is a site setup problem, not the song's fault)
      const st = await D.one(db, "select now from radio_state where id = 1");
      const cur = st && st.now ? JSON.parse(st.now) : null;
      if (cur && cur.artist && cur.track) await engine.markBad(cur.artist, cur.track);
    }
    return c.json({ ok: true, recorded });
  });
  app.post("/api/skip", async (c) => {
    const seq = Number((await c.req.json().catch(() => ({}))).seq);
    if (!Number.isInteger(seq)) return send(c, 400, "bad", "");
    const r = await advance(c, seq);
    if (!r) return send(c, 502, "youtube", TEXT.youtubeDown);
    if (r.seq === seq) return send(c, 409, "notFailed", TEXT.failed.notFailed); // still the same track: it hadn't failed
    return c.json({ ok: true }); // also fine if someone else skipped it a moment ago
  });

  /* ----------------------------- the day's theme ----------------------------- */
  app.post("/api/theme", async (c) => {
    const { db, gemini } = svc(c);
    const b = await c.req.json().catch(() => ({}));
    const title = String(b.title || "")
        .trim()
        .slice(0, S.theme.titleMaxLength),
      description = String(b.description || "")
        .trim()
        .slice(0, S.theme.descriptionMaxLength);
    if (!title) return c.json({ error: "title" }, 400);
    const day = today(c),
      owner = c.get("owner"),
      admin = c.get("admin");
    const status = await D.themeStatus(db, day, owner, now(), cfg, admin);
    if (status === "forbidden") return c.json({ error: "forbidden" }, 403);
    if (status === "claim") return c.json({ error: "claim" }, 409);
    const palette = await gemini.pickPalette(title, description);
    const r = await D.setTheme(db, {
      day,
      owner,
      name: c.get("name"),
      title,
      desc: description,
      palette,
      nowMs: now(),
      cfg,
      admin,
    });
    if (r === "forbidden") return c.json({ error: "forbidden" }, 403);
    if (r === "claim") return c.json({ error: "claim" }, 409);
    return c.json({ ok: true, palette });
  });
  app.post("/api/theme/dismiss", async (c) => {
    await D.themeDismiss(svc(c).db, today(c), c.get("owner"));
    return c.json({ ok: true });
  });
  app.post("/api/theme/take", async (c) => {
    const r = await D.themeTake(svc(c).db, today(c), c.get("owner"), c.get("name"), now(), cfg, c.get("admin"));
    if (r === "set") return c.json({ error: "set" }, 409);
    if (r !== "ok") return c.json({ error: "claim" }, 409);
    return c.json({ ok: true });
  });

  /* past days: each day's theme and the songs that played */
  app.get("/api/history", async (c) => c.json({ days: await D.history(svc(c).db, S.history.daysShown) }));

  /* ----------------------------- the default playlist ----------------------------- */
  app.get("/api/playlist", async (c) => {
    const p = await D.getPlaylist(svc(c).db);
    return c.json({ source: p.source || c.env.DEFAULT_PLAYLIST_URL || "", count: p.items.length });
  });
  /* only admins change the default playlist */
  const adminOnly = (c, text = TEXT.adminOnly) => (c.get("admin") ? null : send(c, 403, "forbidden", text));
  app.post("/api/playlist", async (c) => {
    const denied = adminOnly(c, TEXT.playlistAdmin);
    if (denied) return denied;
    const { db, yt } = svc(c);
    const url = String((await c.req.json().catch(() => ({}))).url || "")
      .trim()
      .slice(0, 300);
    const p = parseYT(url);
    if (!p || (!p.vid && !p.list)) return send(c, 400, "playlistBad", TEXT.playlistBad);
    const items = await yt.loadPlaylistItems(p);
    if (!items.length) {
      const why = items.skipped && items.skipped[0] ? " " + fill(TEXT.playlistWhy, { title: clip(items.skipped[0].title), reason: items.skipped[0].reason }) : "";
      return send(c, 422, "playlistBad", TEXT.playlistBad + why);
    }
    await D.savePlaylist(db, url, items, now(), true);
    return c.json({ ok: true, count: items.length });
  });

  /* ----------------------------- admin: History, theme of any day, queue order ----------------------------- */
  app.get("/api/blocked", async (c) => {
    const denied = adminOnly(c);
    if (denied) return denied;
    return c.json({ artists: await D.blockedArtists(svc(c).db) });
  });
  app.post("/api/blocked", async (c) => {
    const denied = adminOnly(c);
    if (denied) return denied;
    const b = await c.req.json().catch(() => ({}));
    const name = String(b.name || "").replace(/\s+/g, " ").trim().slice(0, 80);
    if (!(await D.blockArtist(svc(c).db, name, now()))) return send(c, 400, "bad", TEXT.artistBad);
    return c.json({ artists: await D.blockedArtists(svc(c).db) });
  });
  app.delete("/api/blocked/:key", async (c) => {
    const denied = adminOnly(c);
    if (denied) return denied;
    await D.unblockArtist(svc(c).db, c.req.param("key"));
    return c.json({ artists: await D.blockedArtists(svc(c).db) });
  });
  app.delete("/api/history/song/:id", async (c) => {
    const denied = adminOnly(c);
    if (denied) return denied;
    return (await D.historyRemoveSong(svc(c).db, Number(c.req.param("id")))) ? c.json({ ok: true }) : c.json({ error: "nf" }, 404);
  });
  app.delete("/api/history/day/:day", async (c) => {
    const denied = adminOnly(c);
    if (denied) return denied;
    const day = c.req.param("day");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return c.json({ error: "bad" }, 400);
    return (await D.historyRemoveDay(svc(c).db, day)) ? c.json({ ok: true }) : c.json({ error: "nf" }, 404);
  });
  app.post("/api/history/theme", async (c) => {
    const denied = adminOnly(c);
    if (denied) return denied;
    const { db, gemini } = svc(c);
    const b = await c.req.json().catch(() => ({}));
    const day = String(b.day || "");
    const title = String(b.title || "").trim().slice(0, S.theme.titleMaxLength);
    const description = String(b.description || "").trim().slice(0, S.theme.descriptionMaxLength);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return c.json({ error: "bad" }, 400);
    if (!title) return c.json({ error: "title" }, 400);
    const palette = await gemini.pickPalette(title, description);
    await D.setTheme(db, { day, owner: c.get("owner"), name: c.get("name"), title, desc: description, palette, nowMs: now(), cfg, admin: true });
    return c.json({ ok: true });
  });
  app.post("/api/queue/:id/move", async (c) => {
    const denied = adminOnly(c);
    if (denied) return denied;
    const dir = (await c.req.json().catch(() => ({}))).dir;
    if (dir !== "up" && dir !== "down") return c.json({ error: "bad" }, 400);
    return (await D.queueMove(svc(c).db, Number(c.req.param("id")), dir)) ? c.json({ ok: true }) : c.json({ error: "nf" }, 404);
  });

  app.notFound((c) => c.json({ error: "nf" }, 404));
  return app;
}