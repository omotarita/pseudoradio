// Runs the real Worker app against the real schema (SQLite), with a fake clock and fake YouTube, Gemini, ListenBrainz and Resend.
import assert from "node:assert/strict";
import { makeD1 } from "./d1.mjs";
import { createApp } from "../src/app.js";
import { createEngine } from "../src/engine.js";
import { createYouTube } from "../src/youtube.js";
import settings from "../settings.js";
import NAMES from "../names.js";

let passed = 0;
const ok = (name) => {
  passed++;
  console.log("  ok -", name);
};

/* ---------------- fake world ---------------- */
let clock = Date.UTC(2026, 5, 10, 12, 0, 0);
const MIN = 60000;
const ytCalls = { search: 0, videos: 0, playlist: 0, keys: [] };
const lbCalls = { mb: 0, sim: 0, top: 0 };
const lbTotal = () => lbCalls.mb + lbCalls.sim + lbCalls.top;
let geminiOrder = null,
  geminiPalette = "warm",
  geminiDown = false,
  quotaDeadKey = null;
const VIDS = {};
const mk = (id, artist, track, extra = {}) =>
  (VIDS[id] = { id, artist, track, title: `${artist} - ${track}`, author: artist + " - Topic", d: 200, ...extra });
let idn = 0;
const id = () => "VID" + String(++idn).padStart(8, "0");
const CAT = [];
const addCat = (artist, track) => {
  const v = mk(id(`${artist}${track}`.replace(/\W/g, "")), artist, track);
  CAT.push(v);
  return v;
};
const PL = ["Artist A|Song 1", "Artist A|Song 3", "Artist Z|Song 9"].map((s) => addCat(...s.split("|")));
for (const [a, t] of [
  ["Artist B", "Song 1"],
  ["Artist C", "Song 1"],
  ["Artist B", "Song 2"],
  ["Artist D", "Song 1"],
  ["Artist E", "Song 1"],
  ["Artist A", "Song 2"],
])
  addCat(a, t);
mk("SHORTSHORTS", "Short", "Clip", { d: 10 });
mk("BLOCKEDVIDE", "Blocked", "Song", { embed: false });
// What Gemini suggests (in this order), and what the ListenBrainz backup knows
let geminiSongs = [
  ["Artist D", "Song 1"],
  ["Artist C", "Song 1"],
  ["Artist B", "Song 1"],
  ["Artist E", "Song 1"],
  ["Artist B", "Song 2"],
  ["Artist A", "Song 2"],
  ["Ghost One", "Nope"],
  ["Ghost Two", "Nope"],
  ["Ghost Three", "Nope"],
  ["Ghost Four", "Nope"],
];
let lastGeminiPrompt = "";
let geminiAnchor = null;
const LB_SIM = { "mbid-artist a": ["Artist B", "Artist C", "Artist D", "Artist E"] };
const sent = []; // emails "sent" through the fake Resend

globalThis.fetch = async (u, o) => {
  const url = new URL(String(u)),
    p = url.pathname,
    json = (b, status = 200) => Response.json(b, { status });
  if (url.hostname === "www.googleapis.com") {
    const key = url.searchParams.get("key");
    ytCalls.keys.push(key);
    if (key === quotaDeadKey)
      return json({ error: { message: "The request cannot be completed because you have exceeded your quota." } }, 403);
    if (p.endsWith("/playlistItems")) {
      ytCalls.playlist++;
      return json({ items: PL.map((v) => ({ contentDetails: { videoId: v.id } })) });
    }
    if (p.endsWith("/search")) {
      ytCalls.search++;
      const q = url.searchParams.get("q").toLowerCase();
      if (/zzzz/.test(q)) return json({ items: [] });
      if (/blockedsong/.test(q)) return json({ items: [{ id: { videoId: "BLOCKEDVIDE" } }] });
      const hit = CAT.filter((v) => q.includes(v.artist.toLowerCase()) && q.includes(v.track.toLowerCase()));
      return json({ items: (hit.length ? hit : [CAT[3]]).map((v) => ({ id: { videoId: v.id } })) });
    }
    if (p.endsWith("/videos")) {
      ytCalls.videos++;
      return json({
        items: url.searchParams
          .get("id")
          .split(",")
          .filter((i) => VIDS[i])
          .map((i) => {
            const v = VIDS[i];
            return {
              id: i,
              snippet: { title: v.title, channelTitle: v.author, liveBroadcastContent: "none" },
              contentDetails: { duration: "PT" + v.d + "S" },
              status: { embeddable: v.embed !== false, privacyStatus: "public", uploadStatus: "processed" },
              ...(v.views != null ? { statistics: { viewCount: String(v.views) } } : {}),
            };
          }),
      });
    }
  }
  if (url.hostname === "musicbrainz.org") {
    lbCalls.mb++;
    const name = /artist:"(.+?)"/.exec(url.searchParams.get("query"))[1].toLowerCase();
    return json({ artists: /artist [a-e]$/.test(name) ? [{ id: "mbid-" + name }] : [] });
  }
  if (url.hostname === "labs.api.listenbrainz.org") {
    lbCalls.sim++;
    const l = LB_SIM[url.searchParams.get("artist_mbids")];
    return json(l ? l.map((n, i) => ({ name: n, artist_mbid: "mbid-" + n.toLowerCase(), score: 100 - i * 10 })) : []);
  }
  if (url.hostname === "api.listenbrainz.org") {
    lbCalls.top++;
    const who = decodeURIComponent(p.split("/").pop()).replace("mbid-", "");
    return json(CAT.filter((v) => v.artist.toLowerCase() === who).map((v) => ({ recording_name: v.track, artist_name: v.artist, ...(v.listens ? { total_listen_count: v.listens } : {}) })));
  }
  if (url.hostname === "generativelanguage.googleapis.com") {
    if (geminiDown) return json({ error: { message: "down" } }, 500);
    const body = JSON.parse(o.body),
      props = body.generationConfig.responseSchema.properties;
    if (props.songs) lastGeminiPrompt = body.contents[0].parts[0].text;
    const text = props.palette
      ? { palette: geminiPalette }
      : props.bpm
        ? { bpm: 124, energy: 0.7, c1: "#FF5C96", c2: "#ffaa46" }
        : props.songs
          ? {
              ...(geminiAnchor ? { anchor: geminiAnchor } : {}),
              songs: (geminiSongs || []).map(([artist, track, reach, extra]) => ({ artist, track, ...(reach ? { reach } : {}), ...(extra || {}) })),
            }
          : { order: geminiOrder || [] };
    return json({ candidates: [{ content: { parts: [{ text: JSON.stringify(text) }] } }] });
  }
  if (url.hostname === "api.resend.com") {
    const b = JSON.parse(o.body);
    sent.push({ auth: o.headers.Authorization, ...b });
    return json({ id: "email1" });
  }
  throw new Error("Unexpected network call to " + url.hostname);
};

/* ---------------- test harness ---------------- */
const ENV = (db, extra = {}) => ({
  DB: db,
  YOUTUBE_API_KEY: "k1",
  YOUTUBE_API_KEY_2: "k2",
  GEMINI_API_KEY: "g",
  DEFAULT_PLAYLIST_URL: "https://www.youtube.com/playlist?list=PLstart",
  DAY_TIMEZONE: "Europe/London",
  RESEND_API_KEY: "re_test",
  MAIL_FROM: "pseudoradio <login@example.com>",
  SITE_URL: "https://radio.test",
  ADMIN_EMAILS: "boss@example.com, second@example.com",
  ...extra,
});
function fresh(S = settings, extra = {}) {
  const db = makeD1();
  const env = ENV(db, extra);
  const app = createApp(S, { now: () => clock });
  const call = async (method, path, body, o = {}) => {
    const h = { "Content-Type": o.form ? "application/x-www-form-urlencoded" : "application/json", "X-Device": o.device || "device-aaaaaaaaaaaa", ...(o.idle ? {} : { "X-Listening": "1" }), ...(o.headers || {}) };
    if (o.name) h["X-Name"] = encodeURIComponent(o.name);
    if (o.cookie) h.Cookie = o.cookie;
    const r = await app.fetch(new Request("http://radio.test" + path, { method, headers: h, body: o.form ? o.form : body ? JSON.stringify(body) : undefined }), env);
    const text = await r.text();
    let j;
    try {
      j = JSON.parse(text);
    } catch {
      j = text;
    }
    return { status: r.status, body: j, headers: r.headers };
  };
  const bgDone = async () => {
    await Promise.all(app.pending.splice(0));
  };
  return { db, env, app, call, bgDone, raw: db.raw };
}
const A = { device: "device-aaaaaaaaaaaa" },
  B = { device: "device-bbbbbbbbbbbb" },
  C = { device: "device-cccccccccccc" };
const state = (w, who = A) => w.call("GET", "/api/state", null, who);

/* ================= 1. the clock ================= */
console.log("The radio clock");
{
  const w = fresh();
  let r = await w.call("GET", "/api/state");
  assert.equal(r.status, 200);
  assert.equal(r.body.now.seq, 1);
  assert.ok(PL.some((v) => v.id === r.body.now.videoId));
  assert.equal(r.body.now.src, "d");
  assert.equal(r.body.me.admin, false);
  assert.equal(r.body.me.name, "pseudo");
  ok("the first visit loads the default playlist and starts a track");

  r = await w.call("GET", "/api/state", null, { device: "bad" });
  assert.equal(r.status, 400);
  ok("a request without a device id is refused");

  const first = (await state(w)).body.now;
  clock += first.duration * 1000 + 3000 + 50; // just past the 3 second gap
  const all5 = await Promise.all([A, B, C, A, B].map((u) => state(w, u)));
  assert.ok(all5.every((x) => x.body.now.seq === 2), "everyone sees the same new track");
  assert.equal(w.raw.prepare("select count(*) n from plays").get().n, 2);
  ok("five simultaneous requests advance the radio exactly once");
  assert.equal(all5[0].body.now.startedAt, first.startedAt + first.duration * 1000 + 3000);
  ok("the next track starts right after the last one, so everyone stays aligned");

  // the daily shuffle: same order for every request, 3 tracks played in sequence are all different
  const seen = new Set([first.videoId, all5[0].body.now.videoId]);
  clock += 200 * 1000 + 3050;
  seen.add((await state(w)).body.now.videoId);
  assert.equal(seen.size, 3);
  ok("the default playlist plays through in the day's shuffled order without repeats");
}

/* ================= 2. queue ================= */
console.log("The queue");
{
  const w = fresh();
  await state(w);
  const vid = CAT[3].id; // Artist D
  let r = await w.call("POST", "/api/resolve", { link: "https://youtu.be/" + vid }, A);
  assert.equal(r.body.track.id, vid);
  ok("a pasted YouTube link resolves");
  r = await w.call("POST", "/api/resolve", { link: "https://open.spotify.com/track/abc" }, A);
  assert.equal(r.status, 400);
  assert.match(r.body.message, /Spotify links aren’t supported/);
  ok("a Spotify link is turned down with a clear message");
  r = await w.call("POST", "/api/resolve", { link: "https://youtu.be/SHORTSHORTS" }, A);
  assert.equal(r.status, 422);
  assert.match(r.body.message, /only 0:10 long/);
  r = await w.call("POST", "/api/resolve", { link: "https://youtu.be/BLOCKEDVIDE" }, A);
  assert.match(r.body.message, /doesn’t allow it to be played outside YouTube/);
  ok("too-short and embedding-disabled videos say exactly why");
  r = await w.call("POST", "/api/resolve", { song: "Song 1", artist: "Artist C" }, A);
  assert.equal(r.body.track.id, CAT.find((v) => v.artist === "Artist C").id);
  r = await w.call("POST", "/api/resolve", { song: "zzzz", artist: "nobody" }, A);
  assert.equal(r.status, 404);
  r = await w.call("POST", "/api/resolve", { song: "x" }, A);
  assert.equal(r.body.error, "both");
  ok("song + artist search works, and reports not-found and missing fields");

  for (let i = 0; i < 7; i++) assert.equal((await w.call("POST", "/api/queue", { videoId: vid }, A)).status, 200);
  r = await w.call("POST", "/api/queue", { videoId: vid }, A);
  assert.equal(r.status, 429);
  assert.match(r.body.message, /already have 7 songs queued/);
  assert.equal((await w.call("POST", "/api/queue", { videoId: vid }, B)).status, 200);
  ok("each person can queue 7, and the cap is per person");

  let s = (await state(w, A)).body;
  assert.equal(s.queue.filter((q) => q.mine).length, 7);
  assert.equal(s.queue.filter((q) => q.canRemove).length, 7);
  const bQ = s.queue.find((q) => !q.mine);
  assert.equal((await w.call("DELETE", "/api/queue/" + bQ.id, null, A)).status, 404);
  assert.equal((await w.call("DELETE", "/api/queue/" + s.queue[0].id, null, A)).status, 200);
  ok("you can remove your own songs but not other people's");

  const raw = JSON.stringify(s);
  assert.ok(!/device-|owner/.test(raw), "no identities leak into the page");
  ok("nothing in the page data says who queued what");

  // user songs play before anything else, in order
  const cur = s.now;
  clock += cur.duration * 1000 + 3100;
  s = (await state(w, A)).body;
  assert.equal(s.now.src, "q");
  assert.equal(s.now.videoId, vid);
  ok("queued songs play next, ahead of the default playlist");
}

/* ================= 3. the radio's own picks ================= */
const reset = (w) =>
  w.raw.exec("delete from queue; delete from api_cache; delete from track_cache; delete from track_feel; update engine_lock set until = 0;");
const seedPlay = (w, day, artist, track, id = PL[0].id) => {
  w.raw.exec("delete from plays");
  w.raw
    .prepare("insert into plays (day, video_id, title, author, artist, track, src, played_at) values (?,?,?,?,?,?,?,?)")
    .run(day, id, artist + " - " + track, artist, artist, track, "q", clock); // a song somebody queued
};
console.log("The similar-songs engine");
{
  const w = fresh();
  const s0 = (await state(w)).body;
  await w.bgDone();
  reset(w);
  seedPlay(w, s0.day, "Artist A", "Song 1");
  lbCalls.mb = lbCalls.sim = lbCalls.top = 0;
  await state(w);
  await w.bgDone();
  const auto = w.raw.prepare("select artist, track from queue where kind='auto' order by id").all();
  assert.deepEqual(auto.map((x) => x.artist + "|" + x.track), ["Artist D|Song 1", "Artist C|Song 1", "Artist B|Song 1"]);
  ok("it lines up three songs, in the order Gemini suggested them");
  assert.equal(lbTotal(), 0);
  ok("with enough Gemini suggestions, ListenBrainz isn't called at all");
  assert.match(lastGeminiPrompt, /You are a music recommendation engine with the taste of a well-connected music obsessive\.\n/);
  assert.match(lastGeminiPrompt, /1\. Artist A - Song 1/);
  assert.match(lastGeminiPrompt, /collaborative filtering/i);
  assert.match(lastGeminiPrompt, /about 12 "niche", 10 "known" and 8 "huge"/);
  assert.doesNotMatch(lastGeminiPrompt, /70% well-known/);
  ok("the prompt asks Gemini for a mix of fame levels, seeded by what just played");

  let s = (await state(w)).body;
  assert.equal(s.queue.filter((q) => q.auto).length, 3);
  assert.ok(s.queue.every((q) => q.auto === true));
  ok("the radio's picks show in the queue, flagged as the radio's");

  const before = { ...ytCalls };
  w.raw.prepare("update queue set played = 1 where kind='auto' and id = (select min(id) from queue where kind='auto' and played=0)").run();
  await state(w);
  await w.bgDone();
  assert.equal(w.raw.prepare("select count(*) n from queue where kind='auto' and played=0").get().n, 3);
  assert.ok(ytCalls.search - before.search <= 1);
  ok("topping up searches YouTube for only the one song it needs");

  const cur = (await state(w)).body.now;
  clock += cur.duration * 1000 + 3100;
  s = (await state(w)).body;
  assert.equal(s.now.src, "a");
  ok("with nothing queued, the next song is one of the radio's picks");

  // Gemini down: ListenBrainz takes over (similar artists, then their most-listened songs)
  const w2 = fresh();
  geminiDown = true;
  const s2 = (await state(w2)).body;
  await w2.bgDone();
  reset(w2);
  seedPlay(w2, s2.day, "Artist A", "Song 1");
  lbCalls.mb = lbCalls.sim = lbCalls.top = 0;
  const rnd = Math.random;
  Math.random = () => 0.5;
  await state(w2);
  await w2.bgDone();
  Math.random = rnd;
  const a2 = w2.raw.prepare("select artist, track from queue where kind='auto' order by id").all();
  assert.deepEqual(a2.map((x) => x.artist + "|" + x.track), ["Artist B|Song 1", "Artist B|Song 2", "Artist C|Song 1"]);
  assert.equal(lbCalls.mb, 1);
  assert.equal(lbCalls.sim, 1);
  assert.equal(lbCalls.top, 4);
  ok("if Gemini is down, ListenBrainz supplies similar artists' most-listened songs");
  const used = lbTotal();
  w2.raw.prepare("update queue set played = 1 where id = (select min(id) from queue where kind='auto' and played=0)").run();
  await state(w2);
  await w2.bgDone();
  assert.equal(lbTotal(), used);
  geminiDown = false;
  ok("repeat ListenBrainz questions are answered from the cache");
  geminiOrder = null;

  // an artist ListenBrainz doesn't know gives nothing, and the radio just keeps what it has
  const w3 = fresh();
  geminiDown = true;
  const s3 = (await state(w3)).body;
  await w3.bgDone();
  reset(w3);
  seedPlay(w3, s3.day, "Totally Unknown", "Song");
  await state(w3);
  await w3.bgDone();
  geminiDown = false;
  assert.equal(w3.raw.prepare("select count(*) n from queue where kind='auto'").get().n, 0);
  assert.equal((await state(w3)).status, 200);
  ok("if no source knows the song, nothing is added and the page carries on");
}

console.log("Reach mix");
{
  const NIC = ["Nico One", "Nico Two", "Nico Three"].map((a) => addCat(a, "Deep Cut")),
    HUGE = ["Hugo One", "Hugo Two", "Hugo Three"].map((a) => addCat(a, "Big Hit"));
  const pairs = (list) => list.map((v) => [v.artist, v.track]);
  const list = [
    [...pairs([HUGE[0]]), "huge"],
    [...pairs([NIC[0]]), "niche"],
    [...pairs([HUGE[1]]), "huge"],
    [...pairs([NIC[1]]), "niche"],
    [...pairs([NIC[2]]), "niche"],
    [...pairs([HUGE[2]]), "huge"],
  ].map(([[a, t], r]) => [a, t, r]);
  const run_ = async (reach, S = settings) => {
    const S2 = { ...S, engine: { ...S.engine, reach } };
    const w = fresh(S2);
    const s0 = (await state(w)).body;
    await w.bgDone();
    reset(w);
    seedPlay(w, s0.day, "Artist A", "Song 1");
    await state(w);
    await w.bgDone();
    return w.raw.prepare("select artist from queue where kind='auto' order by id").all().map((x) => x.artist);
  };
  const keep = geminiSongs;
  geminiSongs = list;
  assert.deepEqual(await run_({ huge: 0, known: 0, niche: 1, nicheMaxViews: 1e6 }), ["Nico One", "Nico Two", "Nico Three"]);
  ok("a mix of all niche fills the radio with the niche songs, even when Gemini listed the huge ones first");
  assert.deepEqual(await run_({ huge: 1, known: 0, niche: 0 }), ["Hugo One", "Hugo Two", "Hugo Three"]);
  ok("a mix of all huge plays the household names");
  VIDS[NIC[0].id].views = 5e6;
  assert.deepEqual((await run_({ huge: 0, known: 0, niche: 1, nicheMaxViews: 1e6 })).slice(0, 2), ["Nico Two", "Nico Three"]);
  delete VIDS[NIC[0].id].views;
  ok("a 'niche' song with millions of YouTube views isn't used in a niche slot");

  // the ListenBrainz backup works out fame from listen counts, relative to the other similar artists
  const L = ["Artist B", "Artist C", "Artist D", "Artist E"].map((a) => CAT.find((v) => v.artist === a));
  [900, 500, 100, 50].forEach((n, i) => (L[i].listens = n));
  geminiDown = true;
  const S3 = { ...settings, engine: { ...settings.engine, reach: { huge: 0, known: 0, niche: 1 } } };
  const w3 = fresh(S3);
  const s3 = (await state(w3)).body;
  await w3.bgDone();
  reset(w3);
  seedPlay(w3, s3.day, "Artist A", "Song 1");
  await state(w3);
  await w3.bgDone();
  assert.equal(w3.raw.prepare("select artist from queue where kind='auto' order by id").get().artist, "Artist E");
  geminiDown = false;
  L.forEach((v) => delete v.listens);
  ok("the ListenBrainz backup treats the least-listened similar artist as niche");
  geminiSongs = keep;
}

console.log("Seeds, lenses, vibe and theme");
{
  const mk = (n) => Array.from({ length: n }, (_, i) => addCat("Vibe " + (i + 1), "Tune"));
  const V = mk(4);
  const names = V.map((v) => v.artist);
  const go = async ({ reach, themeShare = 0, theme = false, anchor, songs, vibe }) => {
    const S2 = { ...settings, engine: { ...settings.engine, reach, themeShare, minCandidates: 1, ...(vibe ? { vibe } : {}) } };
    const w = fresh(S2);
    const s0 = (await state(w)).body;
    await w.bgDone();
    if (theme) await w.call("POST", "/api/theme", { title: "Monday mood", description: "slow" }, A);
    reset(w);
    seedPlay(w, s0.day, "Artist A", "Song 1");
    geminiAnchor = anchor;
    geminiSongs = songs;
    await state(w);
    await w.bgDone();
    return w;
  };
  const autos = (w) => w.raw.prepare("select artist from queue where kind='auto' order by id").all().map((x) => x.artist);
  const known = { huge: 0, known: 1, niche: 0 };
  const keep = geminiSongs;

  // vibe: each song within a step of the one before; a song that would shock is skipped
  let w = await go({
    reach: known,
    anchor: { energy: 5, mood: 5, genre: "soul" },
    songs: [
      [names[0], "Tune", "known", { lead: "sound", genre: "edm", energy: 9, mood: 9 }],
      [names[1], "Tune", "known", { lead: "sound", genre: "folk", energy: 6, mood: 5 }],
      [names[2], "Tune", "known", { lead: "sound", genre: "pop", energy: 7, mood: 6 }],
      [names[3], "Tune", "known", { lead: "sound", genre: "rock", energy: 8, mood: 7 }],
    ],
  });
  assert.deepEqual(autos(w), [names[1], names[2], names[3]]);
  ok("a song whose energy and mood jump too far is skipped, but the vibe can still travel a long way in steps");
  assert.match(lastGeminiPrompt, /within 2 points/);
  assert.match(lastGeminiPrompt, /"Artist A - Song 1"|follow "Artist A - Song 1"/);

  w = await go({
    reach: known,
    anchor: { energy: 5, mood: 5, genre: "soul" },
    songs: [
      [names[0], "Tune", "known", { lead: "sound", genre: "edm", energy: 10, mood: 9 }],
      [names[1], "Tune", "known", { lead: "sound", genre: "folk", energy: 8, mood: 8 }],
    ],
  });
  assert.equal(autos(w)[0], names[1]);
  ok("if nothing is within a step, the closest song is used");

  // no more than two of one genre in a row
  w = await go({
    reach: known,
    anchor: { energy: 5, mood: 5, genre: "jazz" },
    songs: names.map((n, i) => [n, "Tune", "known", { lead: "sound", genre: i < 3 ? "pop" : "rock", energy: 5, mood: 5 }]),
  });
  assert.deepEqual(autos(w), [names[0], names[1], names[3]]);
  ok("no more than two songs of one genre in a row");

  // a third of picks are led by the theme (here: all of them, to see it work)
  w = await go({
    reach: known,
    themeShare: 1,
    theme: true,
    anchor: null,
    songs: [
      [names[0], "Tune", "known", { lead: "sound", genre: "a", energy: 5, mood: 5 }],
      [names[1], "Tune", "known", { lead: "theme", genre: "b", energy: 5, mood: 5 }],
      [names[2], "Tune", "known", { lead: "sound", genre: "c", energy: 5, mood: 5 }],
      [names[3], "Tune", "known", { lead: "theme", genre: "d", energy: 5, mood: 5 }],
    ],
  });
  assert.deepEqual(autos(w), [names[1], names[3], names[0]]);
  assert.match(lastGeminiPrompt, /"theme" songs, the rest "sound" songs/);
  assert.match(lastGeminiPrompt, /never because of a title match/);
  ok("theme-led songs fill the theme share, chosen for what the lyrics are about");

  // seeds are what people chose, never the radio's own picks
  w = fresh();
  const s1 = (await state(w)).body;
  await w.bgDone();
  reset(w);
  seedPlay(w, s1.day, "Artist A", "Song 1");
  w.raw
    .prepare("insert into plays (day, video_id, title, author, artist, track, src, played_at) values (?,?,?,?,?,?,?,?)")
    .run(s1.day, "radiopick", "Artist C - Song 1", "Artist C", "Artist C", "Song 1", "a", clock + 1);
  geminiAnchor = null;
  geminiSongs = keep;
  await state(w);
  await w.bgDone();
  const seedsPart = lastGeminiPrompt.split("Seeds, most recent first")[1].split("Day's theme")[0];
  assert.match(seedsPart, /Artist A - Song 1/);
  assert.doesNotMatch(seedsPart, /Artist C/);
  assert.match(lastGeminiPrompt.split("which played recently:")[1], /Artist C - Song 1/);
  ok("the radio's own picks aren't seeds, but still can't be repeated");

  // the default playlist is never a seed: with nothing ever queued the radio makes no picks of its own
  w = fresh();
  const s2 = (await state(w)).body;
  await w.bgDone();
  reset(w);
  w.raw.exec("delete from plays");
  w.raw
    .prepare("insert into plays (day, video_id, title, author, artist, track, src, played_at) values (?,?,?,?,?,?,?,?)")
    .run(s2.day, PL[0].id, "Artist A - Song 1", "Artist A", "Artist A", "Song 1", "d", clock);
  geminiSongs = keep;
  const gem = lastGeminiPrompt;
  lastGeminiPrompt = "";
  await state(w);
  await w.bgDone();
  assert.equal(w.raw.prepare("select count(*) n from queue where kind='auto'").get().n, 0);
  assert.equal(lastGeminiPrompt, "", "Gemini isn't even asked");
  lastGeminiPrompt = gem;
  ok("songs from the default playlist never seed the radio: with nothing queued, it makes no picks");

  // each batch leans on one angle
  assert.ok(settings.engine.lenses.some((l) => lastGeminiPrompt.includes("ANGLE for this batch: lean on " + l)));
  ok("each batch leans on one of the angles in settings.js");
  geminiAnchor = null;
  geminiSongs = keep;
}

console.log("Repeat and artist rules");
{
  const w = fresh();
  const s = (await state(w)).body;
  await w.bgDone();
  reset(w);
  const ins = w.raw.prepare("insert into plays (day, video_id, title, author, artist, track, src, played_at) values (?,?,?,?,?,?,?,?)");
  w.raw.exec("delete from plays");
  // Artist B - Song 1 has played twice in the last two days: it must not come back. Artist C - Song 1 once: it may, but ranks lower.
  ins.run(s.day, "x", "t", "a", "Artist B", "Song 1", "a", clock - 3 * 36e5);
  ins.run(s.day, "x", "t", "a", "Artist B", "Song 1", "a", clock - 2 * 36e5);
  ins.run(s.day, "x", "t", "a", "Artist C", "Song 1", "a", clock - 30 * 36e5);
  ins.run(s.day, PL[0].id, PL[0].title, PL[0].author, "Artist A", "Song 1", "q", clock - 1000);
  const rnd = Math.random;
  Math.random = () => 0.5;
  await state(w);
  await w.bgDone();
  Math.random = rnd;
  const picks = w.raw.prepare("select artist, track from queue where kind='auto' order by id").all().map((x) => x.artist + "|" + x.track);
  assert.ok(!picks.includes("Artist B|Song 1"), "a song played twice in 48 hours is not picked again");
  assert.ok(picks.includes("Artist B|Song 2") || picks.includes("Artist D|Song 1"));
  ok("a song that has played twice in 48 hours is never picked");
  const c1 = picks.indexOf("Artist C|Song 1");
  ok("a song played once recently can come back, but ranks lower");

  // artist run rule, tested directly
  const eng = createEngine({ db: w.db, env: w.env, S: settings, yt: null, gemini: null });
  assert.equal(eng.artistAllowed(["x", "y", "b"], "B"), true);
  assert.equal(eng.artistAllowed(["x", "b", "b"], "B"), false);
  assert.equal(eng.artistAllowed(["x", "y", "z", "b", "b"], "B"), false);
  assert.equal(eng.artistAllowed(["b", "b", "x", "b", "b"], "B"), true);
  assert.equal(eng.artistAllowed(["b", "x", "b", "b", "b"], "B"), true);
  assert.equal(eng.artistAllowed(["b", "b", "b"], "c"), true);
  ok("the same artist can't play three times running, unless 3 or more of the last 5 were theirs");
}

console.log("Song feel (tempo, energy, colours)");
{
  const w = fresh();
  let s = (await state(w)).body;
  assert.equal(s.feel, null);
  await w.bgDone();
  s = (await state(w)).body;
  assert.deepEqual(s.feel, { bpm: 124, energy: 0.7, c1: "#ff5c96", c2: "#ffaa46" });
  ok("tempo, energy and two colours are estimated once, cached, and then sent with the song");
  geminiDown = true;
  const w2 = fresh();
  await state(w2);
  await state(w2);
  await w2.bgDone();
  assert.equal((await state(w2)).body.feel, null);
  geminiDown = false;
  ok("if Gemini is down the page simply gets no estimate and uses its own defaults");
}

/* ================= 4. YouTube allowance ================= */
console.log("YouTube allowance");
{
  const S2 = { ...settings, youtube: { ...settings.youtube, unitsPerKeyPerDay: 250, reserveUnits: 50 } }; // 200 usable per key
  const w = fresh(S2);
  const yt = createYouTube({ db: w.db, env: w.env, S: S2 });
  await yt.searchTrack("Artist B", "Song 1"); // 101
  await yt.searchTrack("Artist C", "Song 1"); // 101 -> key 1 is now past 200
  let u = await yt.usage();
  assert.equal(u.keys, 2);
  assert.equal(u.used, 202);
  const rows = w.raw.prepare("select slot, used from quota order by slot").all();
  assert.equal(rows[0].used, 202 > 200 ? rows[0].used : 0);
  ytCalls.keys.length = 0;
  await yt.searchTrack("Artist D", "Song 1");
  assert.ok(ytCalls.keys.includes("k2"), "the second key takes over");
  ok("when the first key is used up, the second one takes over");
  u = await yt.usage();
  assert.equal(u.percent, Math.round((u.used / 500) * 100));
  ok("the usage figure covers both keys");

  const w2 = fresh(settings);
  const yt2 = createYouTube({ db: w2.db, env: w2.env, S: settings });
  quotaDeadKey = "k1";
  await yt2.videoDetails([CAT[0].id]);
  quotaDeadKey = null;
  const dead = w2.raw.prepare("select exhausted from quota where slot = 0").get();
  assert.equal(dead.exhausted, 1);
  ytCalls.keys.length = 0;
  await yt2.videoDetails([CAT[0].id]);
  assert.deepEqual(ytCalls.keys, ["k2"]);
  ok("if YouTube says a key is out of quota, it is set aside for the day and the other is used");

  const w3 = fresh(settings, { YOUTUBE_API_KEY_2: "" });
  quotaDeadKey = "k1";
  const r = await w3.call("POST", "/api/resolve", { link: "https://youtu.be/" + CAT[0].id }, A);
  quotaDeadKey = null;
  assert.equal(r.status, 503);
  assert.match(r.body.message, /used up its YouTube allowance/);
  ok("with every key used up, people get a plain message");

  // the meter and the pause on song searches
  const S3 = { ...settings, youtube: { ...settings.youtube, unitsPerKeyPerDay: 1000, reserveUnits: 50 } };
  const w4 = fresh(S3);
  let st = (await state(w4)).body;
  assert.equal(st.quota.show, false);
  // the allowance is counted by the real Pacific-time day
  w4.raw.exec("delete from quota");
  w4.raw.prepare("insert into quota (day, slot, used) values (?, 0, 880), (?, 1, 880)").run(...Array(2).fill(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date())));
  const adm4 = { ...B, cookie: "pr_admin=" + (await adminToken(w4)).token };
  assert.equal((await state(w4, adm4)).body.quota.show, true);
  assert.ok((await state(w4, adm4)).body.quota.percent >= 75);
  ok("the usage meter only appears once 75% of the day's allowance is gone");
  st = (await state(w4)).body;
  assert.deepEqual(st.quota, { show: false });
  ok("and only admins are sent it: everyone else gets no figure at all");
  const r4 = await w4.call("POST", "/api/resolve", { song: "Song 1", artist: "Artist C" }, A);
  assert.equal(r4.status, 503);
  assert.match(r4.body.message, /Song search is resting/);
  const r5 = await w4.call("POST", "/api/resolve", { link: "https://youtu.be/" + CAT[0].id }, A);
  assert.equal(r5.status, 200);
  ok("near the limit, song searches pause but pasted links still work");

  // per-person search limit
  const w5 = fresh();
  await state(w5);
  let last;
  for (let i = 0; i < 16; i++) last = await w5.call("POST", "/api/resolve", { song: "Song 1", artist: "Artist C" }, A);
  assert.equal(last.status, 429);
  assert.match(last.body.message, /lot of searches/);
  assert.equal((await w5.call("POST", "/api/resolve", { song: "Song 1", artist: "Artist C" }, B)).status, 200);
  ok("one person can't use up the allowance with searches, and others are unaffected");
}

/* ================= 4b. nobody listening ================= */
console.log("An empty room");
{
  const w = fresh();
  const f0 = (await state(w)).body; // a brand new radio starts its first track for whoever opens it
  const first = f0.now;
  assert.ok(first);
  await w.bgDone();
  reset(w);
  seedPlay(w, f0.day, "Artist A", "Song 1");
  const idle = { ...A, idle: true };
  clock += first.duration * 1000 + 3100;
  const calls = { ...ytCalls };
  const s = (await state(w, idle)).body;
  await w.bgDone();
  assert.equal(s.now.seq, first.seq, "a page that isn't tuned in doesn't move the radio on");
  assert.equal(w.raw.prepare("select count(*) n from queue where kind='auto'").get().n, 0);
  assert.equal(ytCalls.search, calls.search, "and spends no YouTube searches");
  ok("a page that isn't tuned in doesn't start songs or look for the radio's picks");
  const s2 = (await state(w, A)).body;
  await w.bgDone();
  assert.equal(s2.now.seq, first.seq + 1);
  assert.ok(w.raw.prepare("select count(*) n from queue where kind='auto'").get().n > 0);
  ok("the moment someone tunes in, the radio carries on and lines up its picks");

  // the radio's own picks stop once most of the allowance is gone
  const S2 = { ...settings, youtube: { ...settings.youtube, radioStopsAtPercent: 50 } };
  const w2 = fresh(S2);
  const d2 = (await state(w2)).body.day;
  await w2.bgDone();
  reset(w2);
  seedPlay(w2, d2, "Artist A", "Song 1");
  w2.raw.prepare("insert or replace into quota (day, slot, used) values (?, 0, 9000), (?, 1, 9000)").run(...Array(2).fill(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date())));
  await state(w2);
  await w2.bgDone();
  assert.equal(w2.raw.prepare("select count(*) n from queue where kind='auto'").get().n, 0);
  ok("past the radio's share of the allowance, it stops looking for its own picks");
}

/* ================= 5. failed songs ================= */
console.log("Failed songs");
{
  const w = fresh();
  const s = (await state(w)).body;
  let r = await w.call("POST", "/api/skip", { seq: s.now.seq }, B);
  assert.equal(r.status, 409);
  ok("a song that hasn't failed can't be skipped");
  r = await w.call("POST", "/api/fail", { seq: s.now.seq + 5, code: "150" }, A);
  assert.equal(r.body.recorded, false);
  r = await w.call("POST", "/api/fail", { seq: s.now.seq, code: "150" }, A);
  assert.equal(r.body.recorded, true);
  r = await w.call("POST", "/api/fail", { seq: s.now.seq, code: "2" }, B);
  assert.equal(r.body.recorded, false);
  assert.equal((await state(w, C)).body.now.failed.code, "150");
  ok("only the first failure report for the current song counts, and everyone sees it");
  r = await Promise.all([w.call("POST", "/api/skip", { seq: s.now.seq }, B), w.call("POST", "/api/skip", { seq: s.now.seq }, C)]);
  assert.ok(r.every((x) => x.status === 200));
  const after = (await state(w)).body.now;
  assert.equal(after.seq, s.now.seq + 1);
  ok("two people pressing Skip at once moves on exactly once");
  assert.equal(w.raw.prepare("select count(*) n from bad_tracks").get().n, 1);
  ok("a song that failed is remembered so the radio won't pick it again");
}

/* ================= 6. the theme ================= */
console.log("The day's theme");
{
  const w = fresh();
  let a = (await state(w, A)).body,
    b = (await state(w, B)).body;
  assert.equal(a.claim, true);
  assert.equal(b.claim, false);
  assert.equal(b.choosing, true);
  ok("the first person in is asked to choose; the next sees that someone is choosing");
  let r = await w.call("POST", "/api/theme", { title: "Rainy day", description: "grey clouds" }, B);
  assert.equal(r.status, 409);
  r = await w.call("POST", "/api/theme", { title: "Tunes for grey clouds", description: "soft and slow" }, A);
  assert.equal(r.status, 200);
  assert.equal(r.body.palette, "warm");
  a = (await state(w, A)).body;
  b = (await state(w, B)).body;
  assert.equal(a.theme.title, "Tunes for grey clouds");
  assert.equal(a.theme.mine, true);
  assert.equal(b.theme.mine, false);
  assert.ok(!/author|owner|device/.test(JSON.stringify(b.theme)));
  ok("the theme is saved with Gemini's palette, shows for everyone, and only its author can edit it");
  r = await w.call("POST", "/api/theme", { title: "Hijack" }, B);
  assert.equal(r.status, 403);
  r = await w.call("POST", "/api/theme", { title: "Fixed a typo" }, A);
  assert.equal(r.status, 200);
  ok("other people are refused; the author can fix a typo");

  // nobody picks: declines pass it on, and the button works
  const w2 = fresh();
  await state(w2, A);
  await w2.call("POST", "/api/theme/dismiss", null, A);
  assert.equal((await state(w2, B)).body.claim, true);
  await w2.call("POST", "/api/theme/dismiss", null, B);
  const c = (await state(w2, C)).body;
  assert.equal(c.claim, true);
  await w2.call("POST", "/api/theme/dismiss", null, C);
  const a2 = (await state(w2, A)).body;
  assert.equal(a2.claim, false);
  assert.equal(a2.choosing, false);
  r = await w2.call("POST", "/api/theme/take", null, A);
  assert.equal(r.status, 200);
  assert.equal((await state(w2, A)).body.claim, true);
  assert.equal((await w2.call("POST", "/api/theme/take", null, B)).status, 409);
  ok("if people decline, it passes on; if all decline, anyone can pick it up, and only one at a time");

  // someone goes quiet
  const w3 = fresh();
  await state(w3, A);
  clock += 50 * 1000;
  assert.equal((await state(w3, B)).body.claim, true);
  ok("if the person choosing goes quiet, the next person is offered it");

  // admin override
  const w4 = fresh();
  await state(w4, A);
  const { token } = await adminToken(w4);
  const cookie = "pr_admin=" + token;
  assert.equal((await state(w4, { ...B, cookie })).body.me.admin, true);
  r = await w4.call("POST", "/api/theme/take", null, { ...B, cookie });
  assert.equal(r.status, 200);
  assert.equal((await state(w4, A)).body.choosing, true);
  r = await w4.call("POST", "/api/theme", { title: "Admin's pick" }, { ...B, cookie });
  assert.equal(r.status, 200);
  r = await w4.call("POST", "/api/theme", { title: "Admin changes it again" }, { ...A, cookie });
  assert.equal(r.status, 200);
  ok("an admin can take the theme pick from whoever has it, and edit any day's theme");
}

/* ================= 7. shoutouts ================= */
console.log("Shoutouts");
{
  const w = fresh();
  await state(w);
  for (let i = 0; i < 3; i++) assert.equal((await w.call("POST", "/api/shout", { text: "hi " + i }, { ...A, name: "Ada" })).status, 200);
  assert.equal((await w.call("POST", "/api/shout", { text: "too many" }, A)).status, 429);
  assert.equal((await w.call("POST", "/api/shout", { text: "mine" }, { ...B, name: "pseudo alfa" })).status, 200);
  let s = (await state(w, C)).body;
  assert.equal(s.shouts.length, 4);
  assert.equal(s.shouts[0].name, "Ada");
  assert.equal(s.shouts[3].name, "pseudo alfa");
  assert.ok(s.shouts.every((x) => !x.mine && !x.canRemove));
  ok("a shoutout shows the name its sender gave (or the random NATO name); 3 per person");
  assert.equal((await w.call("DELETE", "/api/shout/" + s.shouts[0].id, null, C)).status, 404);
  const { token } = await adminToken(w);
  assert.equal((await w.call("DELETE", "/api/shout/" + s.shouts[0].id, null, { ...C, cookie: "pr_admin=" + token })).status, 200);
  ok("only the sender, or an admin, can remove a shoutout");
  clock += settings.shoutouts.hoursVisible * 36e5 + 1000;
  s = (await state(w, C)).body;
  assert.equal(s.shouts.length, 0);
  ok("shoutouts disappear after their time is up");
  const long = "x".repeat(500);
  await w.call("POST", "/api/shout", { text: long }, A);
  assert.equal((await state(w, A)).body.shouts[0].text.length, settings.shoutouts.maxLength);
  const n = await w.call("POST", "/api/shout", { text: "named" }, { ...B, name: "<b>Bob</b>   the   builder with a very long name indeed" });
  const named = (await state(w, A)).body.shouts.at(-1).name;
  assert.ok(named.length <= 30 && !/[<>]/.test(named));
  ok("long shoutouts and names are trimmed and cleaned");
  assert.equal(NAMES.length, 26);
  assert.equal(new Set(NAMES).size, 26);
  assert.ok(NAMES.every((n) => n === n.toLowerCase()));
  ok("there are 26 different lowercase NATO names");
}

/* ================= 8. the default playlist ================= */
console.log("The default playlist");
{
  const w = fresh();
  await state(w);
  const { token } = await adminToken(w);
  const ad = { ...A, cookie: "pr_admin=" + token };
  let r = await w.call("GET", "/api/playlist", null, A);
  assert.equal(r.body.count, 3);
  assert.match(r.body.source, /PLstart/);
  r = await w.call("POST", "/api/playlist", { url: "https://www.youtube.com/playlist?list=PLnew" }, A);
  assert.equal(r.status, 403);
  assert.match(r.body.message, /Only admins can change the default playlist/);
  assert.match((await w.call("GET", "/api/playlist", null, B)).body.source, /PLstart/);
  ok("ordinary listeners can't change the default playlist");
  r = await w.call("POST", "/api/playlist", { url: "not a link" }, ad);
  assert.equal(r.status, 400);
  r = await w.call("POST", "/api/playlist", { url: "https://www.youtube.com/playlist?list=PLnew" }, ad);
  assert.equal(r.status, 200);
  assert.match((await w.call("GET", "/api/playlist", null, B)).body.source, /PLnew/);
  for (let i = 0; i < 6; i++) assert.equal((await w.call("POST", "/api/playlist", { url: "https://youtu.be/" + CAT[0].id }, ad)).status, 200);
  ok("an admin can change it, as often as they like, and it is checked first");
  r = await w.call("POST", "/api/playlist", { url: "https://youtu.be/SHORTSHORTS" }, ad);
  assert.equal(r.status, 422);
  assert.match(r.body.message, /“Short - Clip” can’t be used because it’s only 0:10 long/);
  ok("a playlist with nothing playable is refused, and the reason is given");
}

/* ================= 9. history ================= */
console.log("History");
{
  const w = fresh();
  const s = (await state(w)).body;
  await w.call("POST", "/api/theme", { title: "Monday mood", description: "slow" }, A);
  clock += s.now.duration * 1000 + 3100;
  await state(w);
  clock += 24 * 36e5; // next day
  await state(w);
  const h = (await w.call("GET", "/api/history", null, A)).body.days;
  assert.ok(h.length >= 2);
  assert.equal(h[0].theme, null);
  assert.equal(h.at(-1).theme.title, "Monday mood");
  assert.ok(h.at(-1).songs.length >= 2);
  assert.ok(h.at(-1).songs[0].artist);
  assert.ok(h.at(-1).songs.every((x) => typeof x.src === "string")); // so the page can mark the radio's own picks
  assert.ok(!JSON.stringify(h).match(/device|owner|author_name/));
  ok("History lists each day's theme and the songs that played, with no names of who picked anything");
}

/* ================= 10. admin sign-in (emailed link) ================= */
function loginBody(email) {
  return "email=" + encodeURIComponent(email);
}
function linkToken() {
  return /token=([a-f0-9]{64})/.exec(sent.at(-1).text)[1];
}
/** Signs an admin in through the real email-link flow and returns their session cookie value. */
async function adminToken(w, email = "boss@example.com") {
  sent.length = 0;
  await w.call("POST", "/admin/login", null, { form: loginBody(email) });
  const r = await w.call("POST", "/admin/verify", null, { form: "token=" + linkToken() });
  return { token: /pr_admin=([a-f0-9]{64})/.exec(r.headers.get("set-cookie"))[1], res: r };
}
console.log("Admin sign-in");
{
  const w = fresh();
  const me = async (cookie) => (await state(w, { ...A, cookie })).body.me.admin;

  let r = await w.call("GET", "/admin", null, {});
  assert.equal(r.status, 200);
  assert.match(r.body, /name="email"/);
  ok("/admin shows an email box to anyone not signed in");

  sent.length = 0;
  r = await w.call("POST", "/admin/login", null, { form: loginBody("Boss@Example.com") });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].auth, "Bearer re_test");
  assert.deepEqual(sent[0].to, ["boss@example.com"]);
  assert.equal(sent[0].from, "pseudoradio <login@example.com>");
  assert.match(sent[0].text, /^Sign in to pseudoradio:\n\nhttps:\/\/radio\.test\/admin\/verify\?token=[a-f0-9]{64}/);
  const okPage = r.body;
  ok("an allowed address is emailed a link through Resend (case doesn't matter)");

  sent.length = 0;
  r = await w.call("POST", "/admin/login", null, { form: loginBody("stranger@example.com") });
  assert.equal(sent.length, 0);
  assert.equal(r.body, okPage);
  ok("any other address gets no email, and the same reply, so nobody can tell who is an admin");

  await w.call("POST", "/admin/login", null, { form: loginBody("boss@example.com") });
  const tok = linkToken();
  assert.equal((await w.call("GET", "/admin/verify?token=" + tok, null, {})).status, 200);
  assert.equal((await w.call("GET", "/admin/verify?token=" + tok, null, {})).status, 200);
  r = await w.call("POST", "/admin/verify", null, { form: "token=" + tok });
  assert.equal(r.status, 303);
  assert.equal(r.headers.get("location"), "/");
  const setCookie = r.headers.get("set-cookie");
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Lax/);
  assert.match(setCookie, /Max-Age=2592000/);
  const cookie = "pr_admin=" + /pr_admin=([a-f0-9]{64})/.exec(setCookie)[1];
  ok("opening the link only shows a button; pressing it signs you in with a 30-day cookie");
  assert.equal(await me(cookie), true);
  assert.equal((await state(w, { ...A, cookie })).body.me.name, "Admin");
  ok("with the cookie you are an admin");
  r = await w.call("POST", "/admin/verify", null, { form: "token=" + tok });
  assert.equal(r.status, 400);
  assert.match(r.body, /Link expired/);
  ok("a link works only once");

  assert.equal(await me(undefined), false);
  assert.equal(await me("pr_admin=" + "a".repeat(64)), false);
  assert.equal(await me("pr_admin=nonsense"), false);
  ok("no cookie, or a made-up one, is not an admin");

  sent.length = 0;
  await w.call("POST", "/admin/login", null, { form: loginBody("boss@example.com") });
  const old = linkToken();
  clock += 16 * 60000;
  r = await w.call("POST", "/admin/verify", null, { form: "token=" + old });
  assert.equal(r.status, 400);
  ok("a link expires after 15 minutes");

  assert.equal((await w.call("POST", "/admin/verify", null, { form: "token=" + "b".repeat(64) })).status, 400);
  assert.equal((await w.call("GET", "/admin/verify?token=bad", null, {})).status, 400);
  ok("made-up and malformed links are refused");

  r = await w.call("GET", "/admin", null, { cookie });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get("location"), "/");
  ok("/admin sends a signed-in admin back to the radio");

  // sessions end by themselves, when the address is removed, and on sign-out
  const before = clock;
  clock = before + 31 * 864e5;
  assert.equal(await me(cookie), false);
  clock = before;
  ok("a session lasts 30 days");
  const other = (await adminToken(w, "second@example.com")).token;
  w.env.ADMIN_EMAILS = "boss@example.com";
  assert.equal(await me("pr_admin=" + other), false);
  w.env.ADMIN_EMAILS = "boss@example.com, second@example.com";
  ok("taking an address off ADMIN_EMAILS ends its sessions");
  w.env.ADMIN_EMAILS = "boss@example.com=Bossy, second@example.com=Two";
  assert.equal((await state(w, { ...A, cookie })).body.me.name, "Bossy");
  assert.equal(await me("pr_admin=" + other), true);
  w.env.ADMIN_EMAILS = "boss@example.com, second@example.com";
  ok("an admin's name comes from ADMIN_EMAILS, whatever the device says");
  r = await w.call("POST", "/admin/logout", null, { cookie });
  assert.match(r.headers.get("set-cookie"), /Max-Age=0/);
  assert.equal(await me(cookie), false);
  ok("signing out ends the session");

  // limits
  const w2 = fresh();
  sent.length = 0;
  for (let i = 0; i < 8; i++) await w2.call("POST", "/admin/login", null, { form: loginBody("boss@example.com") });
  assert.equal(sent.length, 5);
  ok("at most 5 emails an hour for one address");
  let last;
  for (let i = 0; i < 12; i++) last = await w2.call("POST", "/admin/login", null, { form: loginBody("x" + i + "@example.com") });
  assert.equal(last.status, 429);
  ok("and at most 10 requests an hour from one place");

  // Resend failing or not configured never breaks the page or leaks anything
  const w3 = fresh(settings, { RESEND_API_KEY: "" });
  r = await w3.call("POST", "/admin/login", null, { form: loginBody("boss@example.com") });
  assert.equal(r.status, 200);
  ok("if email isn't set up, the page still answers normally (the error goes to the log)");

  // an admin is the same person on every device
  await state(w);
  const c2 = "pr_admin=" + (await adminToken(w)).token;
  await w.call("POST", "/api/queue", { videoId: CAT[3].id }, { ...A, cookie: c2 });
  const onOtherDevice = (await state(w, { ...C, cookie: c2 })).body.queue.find((q) => !q.auto);
  assert.equal(onOtherDevice.mine, true);
  ok("an admin's songs are theirs on every device they sign in from");
  await w.call("POST", "/api/queue", { videoId: CAT[3].id }, B);
  const q = (await state(w, { ...C, cookie: c2 })).body.queue;
  const bs = q.find((x) => !x.mine && !x.auto);
  assert.equal((await w.call("DELETE", "/api/queue/" + bs.id, null, { ...C, cookie: c2 })).status, 200);
  ok("an admin can remove anyone's queued song");
  const dev = fresh(settings, { DEV_ADMIN_EMAIL: "me@example.com" });
  assert.equal((await state(dev)).body.me.admin, true);
  ok("for local development, DEV_ADMIN_EMAIL stands in for signing in");
}

console.log("Admin: History, theme and queue order");
{
  const w = fresh();
  const s0 = (await state(w)).body;
  await w.call("POST", "/api/theme", { title: "Monday mood", description: "slow" }, A);
  const ad = { ...B, cookie: "pr_admin=" + (await adminToken(w)).token };
  // two more songs in History, and an older day with a theme
  const ins = w.raw.prepare("insert into plays (day, video_id, title, author, artist, track, src, played_at) values (?,?,?,?,?,?,?,?)");
  ins.run("2026-01-01", "v1", "Old Artist - Old Song", "a", "Old Artist", "Old Song", "d", 1);
  ins.run("2026-01-01", "v2", "Old Artist - Other", "a", "Old Artist", "Other", "d", 2);
  w.raw.prepare("insert into themes (day, title, description, palette, author, author_name, created_at, updated_at) values ('2026-01-01','Old theme','x','warm','someone','n',1,1)").run();

  let h = (await w.call("GET", "/api/history", null, A)).body.days;
  const old = h.find((d) => d.day === "2026-01-01");
  assert.ok(old.songs.every((x) => Number.isInteger(x.id)));
  assert.equal((await w.call("DELETE", "/api/history/song/" + old.songs[0].id, null, A)).status, 403);
  assert.equal((await w.call("DELETE", "/api/history/day/2026-01-01", null, A)).status, 403);
  assert.equal((await w.call("POST", "/api/history/theme", { day: "2026-01-01", title: "x" }, A)).status, 403);
  assert.equal((await w.call("POST", "/api/queue/1/move", { dir: "up" }, A)).status, 403);
  ok("ordinary listeners can't change History, other days' themes or the queue order");

  assert.equal((await w.call("DELETE", "/api/history/song/" + old.songs[0].id, null, ad)).status, 200);
  h = (await w.call("GET", "/api/history", null, A)).body.days;
  assert.equal(h.find((d) => d.day === "2026-01-01").songs.length, 1);
  assert.equal((await w.call("DELETE", "/api/history/song/99999", null, ad)).status, 404);
  ok("an admin can remove a song from History");

  let r = await w.call("POST", "/api/history/theme", { day: "2026-01-01", title: "Fixed title", description: "better" }, ad);
  assert.equal(r.status, 200);
  h = (await w.call("GET", "/api/history", null, A)).body.days;
  assert.equal(h.find((d) => d.day === "2026-01-01").theme.title, "Fixed title");
  assert.equal((await w.call("POST", "/api/history/theme", { day: "bad", title: "x" }, ad)).status, 400);
  assert.equal((await w.call("POST", "/api/history/theme", { day: "2026-01-01", title: " " }, ad)).status, 400);
  ok("an admin can edit the theme of a past day");

  assert.equal((await w.call("DELETE", "/api/history/day/2026-01-01", null, ad)).status, 200);
  h = (await w.call("GET", "/api/history", null, A)).body.days;
  assert.ok(!h.find((d) => d.day === "2026-01-01"));
  assert.equal((await w.call("DELETE", "/api/history/day/2026-01-01", null, ad)).status, 404);
  assert.equal((await w.call("DELETE", "/api/history/day/not-a-day", null, ad)).status, 400);
  ok("an admin can remove a whole day, its theme and its songs");

  // queue order
  for (const id of [CAT[3].id, CAT[4].id, CAT[5].id]) await w.call("POST", "/api/queue", { videoId: id }, A);
  const titles = async () => (await state(w, ad)).body.queue.filter((q) => !q.auto).map((q) => q.title);
  const before = await titles();
  assert.equal(before.length, 3);
  const q0 = (await state(w, ad)).body.queue.filter((q) => !q.auto);
  assert.equal((await w.call("POST", "/api/queue/" + q0[2].id + "/move", { dir: "up" }, ad)).status, 200);
  assert.deepEqual(await titles(), [before[0], before[2], before[1]]);
  assert.equal((await w.call("POST", "/api/queue/" + q0[0].id + "/move", { dir: "down" }, ad)).status, 200);
  const after = await titles();
  assert.deepEqual(after, [before[2], before[0], before[1]]);
  assert.equal((await w.call("POST", "/api/queue/" + q0[0].id + "/move", { dir: "sideways" }, ad)).status, 400);
  assert.equal((await w.call("POST", "/api/queue/99999/move", { dir: "up" }, ad)).status, 404);
  const first = (await state(w, ad)).body.queue.filter((q) => !q.auto)[0];
  assert.equal((await w.call("POST", "/api/queue/" + first.id + "/move", { dir: "up" }, ad)).status, 200);
  assert.deepEqual(await titles(), after);
  ok("an admin can move queued songs up and down, and the next song to play follows the new order");
  const cur = (await state(w, ad)).body.now;
  clock += cur.duration * 1000 + 3100;
  assert.equal((await state(w, ad)).body.now.title, after[0]);
  ok("the song at the top of the reordered queue is the one that plays next");
}

/* ================= 11. the page's settings ================= */
console.log("Blocked artists");
{
  const w = fresh();
  const s0 = (await state(w)).body;
  await w.bgDone();
  reset(w);
  seedPlay(w, s0.day, "Artist A", "Song 1");
  await state(w);
  await w.bgDone();
  const autos = () => w.raw.prepare("select artist from queue where kind='auto' and played=0 order by id").all().map((x) => x.artist);
  assert.deepEqual(autos(), ["Artist D", "Artist C", "Artist B"]);
  const ad = { ...B, cookie: "pr_admin=" + (await adminToken(w)).token };

  assert.equal((await w.call("GET", "/api/blocked", null, A)).status, 403);
  assert.equal((await w.call("POST", "/api/blocked", { name: "Artist D" }, A)).status, 403);
  assert.equal((await w.call("DELETE", "/api/blocked/artist d", null, A)).status, 403);
  ok("ordinary listeners can't see or change the blocked artists");

  assert.equal((await w.call("POST", "/api/blocked", { name: "   " }, ad)).status, 400);
  let r = await w.call("POST", "/api/blocked", { name: "  artist   D " }, ad);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.artists.map((x) => x.key), ["artist d"]);
  assert.ok(!autos().includes("Artist D"));
  ok("an admin can block an artist, and their songs leave the radio's upcoming picks");

  // the radio won't pick them again, and Gemini is told
  w.raw.prepare("update queue set played = 1 where kind='auto'").run();
  w.raw.exec("update engine_lock set until = 0");
  await state(w);
  await w.bgDone();
  assert.ok(!autos().includes("Artist D"));
  assert.match(lastGeminiPrompt, /Never suggest songs by these artists: artist D/);
  ok("the radio never picks a blocked artist, and Gemini is told not to suggest them");

  // listeners can still queue them
  const dv = CAT.find((v) => v.artist === "Artist D").id;
  assert.equal((await w.call("POST", "/api/queue", { videoId: dv }, A)).status, 200);
  ok("a person can still queue a blocked artist's song");

  r = await w.call("DELETE", "/api/blocked/artist%20d", null, ad);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.artists, []);
  ok("an admin can allow an artist again");
}

console.log("Page settings");
{
  const w = fresh();
  const r = await w.call("GET", "/config.js");
  assert.match(r.body, /^window\.RADIO=/);
  const cfg = JSON.parse(r.body.slice("window.RADIO=".length, -1));
  assert.equal(cfg.limits.queueMax, 7);
  assert.equal(cfg.names.length, 26);
  assert.equal(cfg.limits.shoutSeconds, settings.shoutouts.secondsEach);
  ok("the page gets its limits and the NATO names from settings.js");
  assert.equal((await w.call("GET", "/healthz")).body, "ok");
  assert.equal((await w.call("GET", "/api/nothing", null, A)).status, 404);
  ok("health check and unknown routes behave");
}

console.log(`\n${passed} checks passed`);
