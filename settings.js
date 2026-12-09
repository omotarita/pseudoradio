// ---------------------------------------------------------------------------
// pseudoradio settings: every tunable number lives here.
// Edit a value, save, and redeploy (npm run deploy). Nothing else needs to change.
// Secrets and keys are NOT here; they are Worker secrets (see the README).
// ---------------------------------------------------------------------------
export default {
  // The radio's "day" (and the theme pick) starts at this hour, in DAY_TIMEZONE.
  dayStartHour: 5,

  radio: {
    shuffleDaily: true, // play the default playlist in a new random order each day
    gapSeconds: 3, // silence between tracks
    minTrackSeconds: 30, // ignore videos shorter than this (when queueing or in the playlist)
    maxTrackSeconds: 900, // ...or longer than this (15 minutes)
    countryCode: "GB", // two-letter country your listeners are in; videos blocked there are rejected when queued ('' to skip the check)
    searchMinSeconds: 60, // song + artist search: shortest result accepted
    searchMaxSeconds: 720, // song + artist search: longest result accepted (12 minutes)
    playlistRefreshHours: 12, // how often the default playlist is re-read from YouTube
    playlistRetrySeconds: 30, // wait this long before retrying a failed playlist load
  },

  queue: {
    maxPerPerson: 7, // tracks one person can have waiting at a time
    radioPicksShown: 3, // how many of the radio's own upcoming picks show in the queue
  },

  // What plays when nobody has queued anything: songs similar to what has just played (Gemini, with ListenBrainz as a backup),
  // ranked by Gemini to fit the day's theme and flow smoothly from one song to the next.
  engine: {
    enabled: true,
    bufferSize: 3, // radio picks kept lined up (and found on YouTube) ahead of time
    seedSongs: 5, // how many of the latest songs people queued to look for similar ones to. The default playlist and the radio's own picks are never seeds, and with nothing queued the radio makes no picks of its own
    themeShare: 0.33, // about this share of picks are led by the day's theme (what the lyrics are about), the rest by sound
    vibe: {
      maxStep: 2, // each song's energy and mood (each 0 to 10) may differ from the song before by at most this much. Genre can change freely
      genreRunMax: 2, // at most this many songs of one genre in a row
    },
    // Each refill picks one of these at random and tells Gemini to lean on it, so the picks don't all come from one circle
    lenses: [
      "the voice: similar vocal tone, delivery or timbre",
      "the same era or moment in time, but from a different genre",
      "the same lyrical subject matter or emotional situation",
      "the producers, songwriters and session musicians behind the seeds, and who else they worked with",
      "the same energy and pace, from artists in other scenes",
      "what fans of the seed artists recommend to each other on forums, subreddits and listener-made lists",
      "the same instrumentation or production texture",
      "artists the seeds cite as influences, or who cite them",
    ],
    geminiSuggest: 30, // songs Gemini is asked for each time (with the reach mix below)
    minCandidates: 10, // if Gemini gives fewer than this, ListenBrainz fills in
    listenBrainz: true, // the free backup source
    lbSeeds: 2, // recent songs the backup looks up
    lbSimilarPool: 30, // the backup looks this far down the similar-artists list...
    lbSimilarArtists: 8, // ...and takes this many from it, spread from near to far
    lbTracksPerArtist: 3, // most-listened songs taken from each (niche artists give deeper cuts, not their biggest song)
    rankCandidates: 40, // backup picks sent to Gemini for ordering (if it is available)
    rankPick: 6, // songs Gemini returns, in order
    maxPlaysPer48h: 2, // a song plays at most this many times in repeatWindowHours
    repeatWindowHours: 48,
    recentSongsBlocked: 12, // never repeat any of the last N songs
    artistRunLimit: 2, // the same artist at most this many times in a row...
    artistDominantOf: 5, // ...unless this many of the last five songs were already by them
    artistDominantCount: 3,
    // How famous the radio's picks should be. Each pick is drawn from these shares (they needn't add up to 1).
    //   huge  = household names (tens of millions of monthly listeners, e.g. Ariana Grande)
    //   known = well known in their scene (a few hundred thousand to a few million listeners)
    //   niche = small artists (roughly 10,000 to 150,000 listeners)
    reach: {
      huge: 0.25,
      known: 0.35,
      niche: 0.4,
      nicheMaxViews: 3000000, // a niche pick whose YouTube video has more views than this is moved to "known" and not used in a niche slot
    },
    cacheDays: 7, // ListenBrainz answers and YouTube matches are remembered this long
    lockSeconds: 60, // only one refill runs at a time
  },

  // YouTube's free allowance is 10,000 units per key per day (a search costs 100, most other calls 1).
  youtube: {
    unitsPerKeyPerDay: 10000,
    reserveUnits: 300, // stop short of the limit by this much
    meterFromPercent: 75, // the usage meter appears once this much of the day's allowance is used
    radioStopsAtPercent: 70, // the radio stops looking for its own picks here (the default playlist plays instead), so people can still search
    userSearchesStopAtPercent: 85, // song + artist searches pause here, leaving the rest for the radio's own picks
    searchesPerPersonPerHour: 15, // song + artist searches one device can make
  },

  shoutouts: {
    maxPerPerson: 3, // active shoutouts per person
    maxLength: 140, // characters
    hoursVisible: 1, // how long a shoutout stays up
    secondsEach: 14, // seconds each shoutout shows in the banner before the next one
  },

  theme: {
    titleMaxLength: 50, // characters
    descriptionMaxLength: 200, // characters
    claimIdleSeconds: 45, // the person choosing is replaced if their page goes quiet this long
    claimMaxMinutes: 15, // ...or if they sit on the prompt this long
  },

  history: {
    daysShown: 5, // how many past days the History list shows
  },

  page: {
    refreshSeconds: 15, // how often an open page checks for changes (it also refreshes instantly on updates)
    themeSeconds: 8, // how long "Now playing" and today's theme each show in the top bar before swapping
    refreshSecondsHidden: 60, // ...while its tab is in the background
    idleUntuneHours: 4, // a tuned-in tab nobody has touched for this long stops playing (0 = never). The radio only runs while someone is tuned in
  },
};
