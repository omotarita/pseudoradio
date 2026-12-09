# Handoff

State: the Worker, D1 schema, engine, front end and tests are written. `npm test` passes (63 checks) and the page was checked in Chrome against fake services. Not yet deployed.

Decisions
- Hosting: one Cloudflare Worker (Hono) at radio.omotara.me, static files from `public/`, database in D1, no Supabase or Vercel.
- Audio: YouTube through the hidden iframe player. Spotify is not used.
- Listeners are anonymous (device id in localStorage, optional display name, random "pseudo alfa"-style name). Names show on shoutouts only.
- Admins: emailed sign-in link sent through Resend (`src/admin.js`). Link is single use and lasts 15 minutes; the session cookie lasts 30 days. Only hashes are stored in D1. Allowed addresses are `ADMIN_EMAILS`.
- Songs when nothing is queued: Gemini suggestions based on collaborative filtering and fan knowledge; ListenBrainz as the backup. Last.fm was dropped because its API now needs a Pro subscription.
- YouTube: two keys, daily allowance counted per key per Pacific day, meter from 75%, searches pause at 85%.

Unverified
- ListenBrainz's live response shape and endpoint paths (the parser is tolerant; README step 5 checks it).
- Resend delivery: the sending domain must be verified in Resend, and `MAIL_FROM` must use it. Failures are logged (`wrangler tail`), never shown on the page.
- Tempo, energy and colours are Gemini estimates; the bounce is a simulated pattern counted from the server clock, not real audio analysis.

Kept from the owner's own edits: theme label and layout, `shoutouts.hoursVisible: 1`, `secondsEach: 14`, `history.daysShown: 5`, the `duration()` helper, the empty-shoutout message, favicon, `.gitignore`.

- Radio reach: `engine.reach` in `settings.js` sets the mix of huge / known / niche picks. Gemini tags each suggestion; each slot draws a level and takes the best-ordered song of that level. A niche pick with more than `nicheMaxViews` YouTube views is moved to "known". The ListenBrainz backup derives levels from listen counts relative to the other similar artists (untested against the live API).

- Radio picks, round two: seeds are only songs people queued, never the default playlist or the radio's own picks (with nothing ever queued the radio makes no picks and the default playlist just plays). Each refill leans on one random lens from `engine.lenses`. About `engine.themeShare` of picks are theme-led (lyrical subject, never title matching). Gemini scores every song's energy and mood (0 to 10) and the song the new picks follow (the "anchor") on one scale; the engine keeps each pick within `engine.vibe.maxStep` of the song before it (closest one if none fits) and allows at most `genreRunMax` of one genre in a row. ListenBrainz backup picks have no scores, so they skip these checks. Reddit isn't used: its API is closed to new apps, so the prompt asks Gemini to draw on fan-community knowledge instead.

- Empty room: only a tuned-in page (it sends `X-Listening: 1`) moves the radio on and lines up the radio's picks. Open or background pages only look, so they spend no YouTube searches. A brand new radio still starts its first track for whoever opens it. A tab nobody has touched for `page.idleUntuneHours` (4) stops playing. The radio's own picks also stop at `youtube.radioStopsAtPercent` (70) of the day's allowance, and the default playlist plays instead.
- The YouTube allowance meter is sent to admins only (`quota` in `/api/state`). On phones the shoutout ticker has its own header row and the meter shows as a bar without its label.
- Sand: rebuilding the grains while tuned in (resize, browser bars sliding) keeps them in wave mode instead of spelling "Tune in" again. Lists (Up next, History, blocked artists) keep their scroll position when an item is removed. Radio picks use one shared row (`songRow` in `radio.js`), dotted in both Up next and History.
- Not done: device media-key pause/resume handling for the YouTube player. Not reproduced here, so left alone.
