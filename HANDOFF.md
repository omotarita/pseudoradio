# Handoff

State: the Worker, D1 schema, engine, front end and tests are written. `npm test` passes (63 checks) and the page was checked in Chrome against fake services. Not yet deployed.

Decisions
- Hosting: one Cloudflare Worker (Hono) at radio.omotara.me, static files from `public/`, database in D1, no Supabase or Vercel.
- Audio: YouTube through the hidden iframe player. Spotify is not used.
- Listeners are anonymous (device id in localStorage, optional display name, random "pseudo alfa"-style name). Names show on shoutouts only.
- Admins: emailed sign-in link sent through Resend (`src/admin.js`). Link is single use and lasts 15 minutes; the session cookie lasts 30 days. Only hashes are stored in D1. Allowed addresses are `ADMIN_EMAILS`.
- Songs when nothing is queued: Gemini suggestions imitating a 2018 Spotify song radio; ListenBrainz as the backup. Last.fm was dropped because its API now needs a Pro subscription.
- YouTube: two keys, daily allowance counted per key per Pacific day, meter from 75%, searches pause at 85%.

Unverified
- ListenBrainz's live response shape and endpoint paths (the parser is tolerant; README step 5 checks it).
- Resend delivery: the sending domain must be verified in Resend, and `MAIL_FROM` must use it. Failures are logged (`wrangler tail`), never shown on the page.
- Tempo, energy and colours are Gemini estimates; the bounce is a simulated pattern counted from the server clock, not real audio analysis.

Kept from the owner's own edits: theme label and layout, `shoutouts.hoursVisible: 1`, `secondsEach: 14`, `history.daysShown: 5`, the `duration()` helper, the empty-shoutout message, favicon, `.gitignore`.

- Radio reach: `engine.reach` in `settings.js` sets the mix of huge / known / niche picks. Gemini tags each suggestion; each slot draws a level and takes the best-ordered song of that level. A niche pick with more than `nicheMaxViews` YouTube views is moved to "known". The ListenBrainz backup derives levels from listen counts relative to the other similar artists (untested against the live API).