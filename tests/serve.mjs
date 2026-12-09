// Serves public/ and the real Worker app locally (SQLite stands in for D1, fake YouTube/Gemini), for looking at the page in a browser.
// Usage: node --no-warnings tests/serve.mjs [port]   (add ADMIN=1 to be signed in as an admin)
import http from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { extname, join } from "node:path";
import { makeD1 } from "./d1.mjs";
import { createApp } from "../src/app.js";

const SONGS = [
  ["Khruangbin", "Maria También", 100],
  ["Four Tet", "Baby", 124],
  ["Black Sabbath", "Paranoid", 163],
].map(([a, t, bpm], i) => ({ id: "DEMOVID" + String(i).padStart(4, "0"), artist: a, track: t, bpm }));
const real = globalThis.fetch;
globalThis.fetch = async (u, o) => {
  const url = new URL(String(u)), p = url.pathname, json = (b) => Response.json(b);
  if (url.hostname === "www.googleapis.com") {
    if (p.endsWith("/playlistItems")) return json({ items: SONGS.map((s) => ({ contentDetails: { videoId: s.id } })) });
    if (p.endsWith("/videos"))
      return json({
        items: url.searchParams.get("id").split(",").map((id) => {
          const s = SONGS.find((x) => x.id === id) || SONGS[0];
          return { id, snippet: { title: `${s.artist} - ${s.track}`, channelTitle: s.artist + " - Topic", liveBroadcastContent: "none" }, contentDetails: { duration: "PT200S" }, status: { embeddable: true, privacyStatus: "public", uploadStatus: "processed" } };
        }),
      });
    return json({ items: [] });
  }
  if (url.hostname === "generativelanguage.googleapis.com") {
    const props = JSON.parse(o.body).generationConfig.responseSchema.properties;
    const text = props.palette ? { palette: "warm" } : props.bpm ? { bpm: 100, energy: 0.55, c1: "#d9822b", c2: "#28825a" } : props.songs ? { songs: [] } : { order: [] };
    return json({ candidates: [{ content: { parts: [{ text: JSON.stringify(text) }] } }] });
  }
  if (url.hostname.endsWith("listenbrainz.org") || url.hostname === "musicbrainz.org") return new Response("{}", { status: 404 });
  return real(u, o);
};

const db = makeD1();
// demo rows so the lists scroll and the radio's own picks show (set DEMO=0 to skip)
if (process.env.DEMO !== "0") {
  const NAMES = [["Khruangbin", "Maria También"], ["Four Tet", "Baby"], ["Black Sabbath", "Paranoid"], ["Bag Raiders", "Shooting Stars"], ["Confidence Man", "Boyfriend (Repeat)"], ["The xx", "Islands"], ["MGMT", "Electric Feel"], ["Radiohead", "No Surprises"], ["Radiohead", "Karma Police"], ["Coldplay", "The Scientist"], ["Tame Impala", "Feels Like We Only Go Backwards"], ["Mount Kimbie", "Blue Train Lines"]];
  const q = db.raw.prepare("insert into queue (kind, video_id, title, author, artist, track, duration, owner, created_at) values (?,?,?,?,?,?,?,?,?)");
  NAMES.forEach(([a, t], i) => q.run(i < 4 ? "user" : "auto", "DEMOVID" + String(i % 3).padStart(4, "0"), `${a} - ${t}`, a, a, t, 200, i < 4 ? "demo-owner" : null, Date.now() + i));
  const p = db.raw.prepare("insert into plays (day, video_id, title, author, artist, track, src, played_at) values (?,?,?,?,?,?,?,?)");
  NAMES.concat(NAMES).forEach(([a, t], i) => p.run("2026-01-01", "DEMOVID0000", `${a} - ${t}`, a, a, t, i % 3 === 0 ? "q" : "a", i + 1));
  db.raw.prepare("insert into themes (day, title, description, palette, author, author_name, created_at, updated_at) values ('2026-01-01','Rainy day','slow','mellow','x','n',1,1)").run();
  if (process.env.ADMIN) db.raw.prepare("insert into quota (day, slot, used) values (?, 0, 8000)").run(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date()));
}
const env = { DB: db, YOUTUBE_API_KEY: "k", GEMINI_API_KEY: "g", DEFAULT_PLAYLIST_URL: "https://www.youtube.com/playlist?list=PLdemo", DAY_TIMEZONE: "Europe/London", ...(process.env.ADMIN ? { DEV_ADMIN_EMAIL: "me@example.com" } : {}) };
const app = createApp();
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const port = +process.argv[2] || 8787;
http
  .createServer(async (req, res) => {
    const path = new URL(req.url, "http://x").pathname;
    if (/^\/(api\/|config\.js|healthz)/.test(path)) {
      const body = ["GET", "HEAD"].includes(req.method) ? undefined : await new Promise((r) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => r(b)); });
      const r = await app.fetch(new Request("http://localhost" + req.url, { method: req.method, headers: req.headers, body }), env);
      res.writeHead(r.status, Object.fromEntries(r.headers));
      return res.end(Buffer.from(await r.arrayBuffer()));
    }
    const f = join("public", path === "/" ? "index.html" : path);
    if (!existsSync(f)) return res.writeHead(404).end("not found");
    res.writeHead(200, { "Content-Type": TYPES[extname(f)] || "application/octet-stream" }).end(readFileSync(f));
  })
  .listen(port, () => console.log("http://localhost:" + port));
