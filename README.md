# pseudoradio

Radio for all, pseudonymously!

## Set it up

Needs Node 22+ and Cloudflare

```sh
npm install
npx wrangler login

npx wrangler d1 create pseudoradio   # paste the printed database_id into wrangler.jsonc
npm run db:remote                    # creates the tables
npm run deploy                       # creates the Worker and the radio.omotara.me record

npx wrangler secret put YOUTUBE_API_KEY     # Google Cloud > YouTube Data API v3 > API key
npx wrangler secret put YOUTUBE_API_KEY_2   # optional: a second key, in a different Google Cloud project
npx wrangler secret put GEMINI_API_KEY      # aistudio.google.com/apikey
npx wrangler secret put RESEND_API_KEY      # resend.com > API Keys
```

**Admin login.** It's a link emailed through Resend. In Resend, check that `omotara.me` is a verified domain, then set `MAIL_FROM` in `wrangler.jsonc` to an address on it (it's `login@omotara.me` to start with). `ADMIN_EMAILS` in the same file lists who may sign in. Run `npm run deploy` again, then visit `radio.omotara.me/admin`, enter your email, and press the link you're sent. You land on the radio with an **Admin** badge, and stay signed in on that device for 30 days. Admins can take the theme pick and remove anyone's song or shoutout.

## Run it

```sh
npm run dev     # needs .dev.vars (copy .dev.vars.example) and: npm run db:local
npm test
```

To look at the page with fake data and no keys: `node --no-warnings tests/serve.mjs`, then http://localhost:8787. Add `ADMIN=1` for the admin view.

## Worth knowing

- **Tuning:** every number is in `settings.js`, and the wording the server sends is in `messages.js`.
- **Default playlist:** edit it in the Admin panel (the person button, top bar, when signed in as an admin). It plays when nothing else is queued. It does not seed the radio's own picks.
- **YouTube allowance:** 10,000 units a day per key, reset at midnight Pacific. A meter appears at 75%; song search pauses at 85% (pasted links still work, at 1 unit instead of 100).
- **Song picks:** Gemini suggests songs like a 2018 Spotify song radio; ListenBrainz is the backup. A song plays at most twice in 48 hours, and the same artist at most twice in a row.
- **Untested:** live Resend, YouTube, Gemini and ListenBrainz responses. See `HANDOFF.md`.