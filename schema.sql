-- pseudoradio database (Cloudflare D1, which is SQLite).
-- Run once, and again after any update (it is safe to re-run):
--   npx wrangler d1 execute pseudoradio --remote --file=schema.sql
-- Everything shared lives here: the radio clock, queue, shoutouts, the day's theme, what has played,
-- and the caches that keep YouTube and ListenBrainz calls to a minimum.

-- The radio clock: one row. `seq` counts tracks, and a track only advances if its seq still matches,
-- so when many requests notice a track has ended at once, exactly one wins.
create table if not exists radio_state (
  id integer primary key check (id = 1),
  seq integer not null default 0,
  now text,                       -- JSON of the track playing now
  default_idx integer not null default 0,
  default_day text
);
insert or ignore into radio_state (id) values (1);

-- The default playlist (editable from the page). `source` is the link it was loaded from.
create table if not exists default_playlist (
  id integer primary key check (id = 1),
  source text not null default '',
  items text not null default '[]',
  fetched_at integer,
  failed_at integer
);
insert or ignore into default_playlist (id) values (1);

-- Songs waiting to play. kind 'user' = queued by a listener; 'auto' = lined up by the radio.
-- User songs always play first.
create table if not exists queue (
  id integer primary key autoincrement,
  kind text not null default 'user',
  video_id text not null,
  title text,
  author text,
  artist text,
  track text,
  duration integer not null,
  owner text,
  played integer not null default 0,
  created_at integer not null
);
create index if not exists queue_next on queue (played, kind, id);
create index if not exists queue_owner on queue (owner, played);

-- Every song that has played: History, the repeat rules and "similar to what just played" all read this.
create table if not exists plays (
  id integer primary key autoincrement,
  day text not null,
  video_id text,
  title text,
  author text,
  artist text,
  track text,
  src text,
  played_at integer not null
);
create index if not exists plays_day on plays (day, id);

create table if not exists shoutouts (
  id integer primary key autoincrement,
  text text not null,
  owner text not null,
  name text,
  created_at integer not null
);

create table if not exists themes (
  day text primary key,
  title text not null,
  description text not null default '',
  palette text not null,
  author text not null,
  author_name text,
  created_at integer not null,
  updated_at integer not null
);

create table if not exists theme_claims (
  day text primary key,
  owner text not null,
  name text,
  claimed_at integer not null,
  last_seen integer not null
);

create table if not exists theme_declines (
  day text not null,
  owner text not null,
  primary key (day, owner)
);

-- Caches: a ListenBrainz answer or a YouTube match is looked up once, then remembered.
create table if not exists api_cache (
  key text primary key,
  json text not null,
  fetched_at integer not null
);
create table if not exists track_cache (
  key text primary key,          -- "artist|track", normalised
  ok integer not null,           -- 1 = found a playable video, 0 = looked and found none
  video_id text,
  title text,
  author text,
  duration integer,
  fetched_at integer not null
);

-- Tempo, energy and two colours for each song (a Gemini estimate), used for the bouncing-sand picture.
create table if not exists track_feel (
  key text primary key,          -- "artist|track", normalised
  bpm integer not null,
  energy real not null,          -- 0 to 1
  c1 text not null,              -- hex colours
  c2 text not null,
  at integer not null
);

-- Songs that failed to play: the radio will not pick them again.
create table if not exists bad_tracks (
  key text primary key,
  at integer not null
);

-- YouTube units used today (Pacific time, when YouTube resets), per key.
create table if not exists quota (
  day text not null,
  slot integer not null,
  used integer not null default 0,
  exhausted integer not null default 0,
  primary key (day, slot)
);

-- One refill of the radio's picks at a time.
create table if not exists engine_lock (
  id integer primary key check (id = 1),
  until integer not null default 0
);
insert or ignore into engine_lock (id) values (1);

-- Simple per-device rate limits.
create table if not exists rate (
  key text primary key,
  win integer not null,
  n integer not null
);

-- Admin sign-in by emailed link. Only hashes are stored, never the tokens themselves.
create table if not exists admin_tokens (
  hash text primary key,
  email text not null,
  expires integer not null
);
create table if not exists admin_sessions (
  hash text primary key,
  email text not null,
  expires integer not null
);

-- How many YouTube views each matched video has (used to keep "niche" picks from being huge songs).
create table if not exists track_views (
  video_id text primary key,
  views integer not null
);

-- Artists the radio must never pick (an admin sets these). People can still queue their songs.
create table if not exists blocked_artists (
  key text primary key,          -- norm(name)
  name text not null,
  at integer not null
);