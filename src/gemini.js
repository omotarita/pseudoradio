// Gemini (a free model). It only ever sees song names and the theme text, and every use has a plain fallback.
export function createGemini({ env, fetchFn = fetch }) {
  const model = env.GEMINI_MODEL || "gemini-3.1-flash-lite";
  const enabled = !!env.GEMINI_API_KEY;

  async function json(prompt, schema, temperature = 0) {
    const r = await fetchFn(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature, responseMimeType: "application/json", responseSchema: schema },
      }),
      signal: AbortSignal.timeout(10000),
    });
    const j = await r.json();
    const txt = (j.candidates?.[0]?.content?.parts || []).find((p) => p.text && !p.thought)?.text;
    return JSON.parse(txt);
  }

  const PALETTES = {
    mellow: "calm, soft, folk, acoustic, ambient, jazz, classical, chill, rainy day, focus",
    warm: "soul, funk, R&B, reggae, blues, motown, sunset, cosy, nostalgic",
    electric: "house, techno, dance, electronic, futuristic, late night, club",
    bright: "pop, upbeat, summer, party, happy, feel-good, throwback hits",
    bold: "rock, metal, punk, grunge, loud, gritty, high energy",
    street: "hip-hop, rap, trap, urban, gold, swagger",
  };

  /** One of the six palettes for a theme: Gemini if it's available, otherwise a keyword match. */
  async function pickPalette(title, desc) {
    const keys = Object.keys(PALETTES);
    if (enabled) {
      try {
        const prompt = `Choose the colour palette that best fits this music theme for a radio.\nPalettes:\n${keys.map((k) => `- ${k}: ${PALETTES[k]}`).join("\n")}\n\nTheme title: ${title}\nTheme description: ${desc || "(none)"}\n\nAnswer with JSON: {"palette":"<one key>"}`;
        const j = await json(prompt, {
          type: "OBJECT",
          properties: { palette: { type: "STRING", enum: keys } },
          required: ["palette"],
        });
        if (keys.includes(j.palette)) return j.palette;
        throw new Error("unexpected reply");
      } catch (e) {
        console.warn("Gemini palette pick failed, using fallback:", e.message);
      }
    }
    const text = (title + " " + desc).toLowerCase();
    for (const k of keys) if (PALETTES[k].split(", ").some((w) => text.includes(w.toLowerCase()))) return k;
    return keys[[...text].reduce((a, c) => a + c.charCodeAt(0), 0) % keys.length];
  }

  /** Orders candidate songs so they fit the theme and flow from what just played. Returns indexes, best first, or null. */
  async function rank({ theme, recent, candidates, pick }) {
    if (!enabled) return null;
    try {
      const prompt = `You are the music programmer for a shared radio station. Choose and order the next ${pick} songs.
Rules: the songs must suit the day's theme and follow smoothly from what has just played (similar tempo and mood, changing gradually, never jarring). Do not put the same artist twice in a row. Prefer variety of artists.

Theme: ${theme ? `${theme.title}. ${theme.description || ""}` : "none set today"}
Just played (oldest first): ${recent.map((r) => `${r.artist} - ${r.track}`).join("; ") || "nothing yet"}

Candidates:
${candidates.map((c, i) => `${i}: ${c.artist} - ${c.track}`).join("\n")}

Answer with JSON: {"order":[<candidate numbers, best first>]}`;
      const j = await json(prompt, {
        type: "OBJECT",
        properties: { order: { type: "ARRAY", items: { type: "INTEGER" } } },
        required: ["order"],
      });
      const seen = new Set();
      return (j.order || []).filter((i) => Number.isInteger(i) && i >= 0 && i < candidates.length && !seen.has(i) && seen.add(i));
    } catch (e) {
      console.warn("Gemini ranking failed, using the score order:", e.message);
      return null;
    }
  }

  /** The radio's main source of "songs like these", based on collaborative filtering and fan knowledge.
      Returns [{artist, track}] best-first (ordered to flow from what has just played), or null. */
  async function suggest({ theme, seeds, avoid, count, mix = null, blocked = [], lens = "", anchor = null, themeShare = 0, step = 2 }) {
    if (!enabled) return null;
    try {
      // how many songs of each fame level to ask for
      const w = { huge: 0, known: 1, niche: 0, ...(mix || {}) },
        tot = Math.max(1e-9, w.huge + w.known + w.niche),
        nHuge = Math.round((count * w.huge) / tot),
        nNiche = Math.round((count * w.niche) / tot),
        nKnown = Math.max(0, count - nHuge - nNiche);
      const nTheme = theme ? Math.round(count * themeShare) : 0;
      const prompt = `You are a music recommendation engine with the taste of a well-connected music obsessive.
Seeds are songs that listeners chose. Choose what a listener with this exact taste would want next:
- Collaborative filtering: songs that real listeners put in the same playlists and listening sessions as the seeds.
- Fan knowledge: favour songs that fans of the seed artists genuinely recommend to one another (fan forums, subreddits, listener-made lists) over songs that merely share a genre tag.
- Similarity of FEEL, not of genre label: texture, production, mood, tempo, energy, voice, and the scene or community the artists come from. Cross genres freely when the feeling carries across.
- The most recent seeds count most.${lens ? `\n- ANGLE for this batch: lean on ${lens}.` : ""}
- Variety: use each artist at most once. At most two songs in total may be by a seed artist.
- VIBE: score every song for "energy" (0 calm to 10 intense) and "mood" (0 dark or sad to 10 bright or joyful), on one consistent scale, and give a short "genre" (one or two words).${anchor ? ` The new songs will follow "${anchor.artist} - ${anchor.track}": score that song too, as "anchor".` : ""} Listeners must never be shocked: each song's energy and mood must be within ${step} points of the song before it. Different genres are welcome, but the vibe must not jump. Don't put more than two songs of one genre in a row.
- Ordered so each song follows smoothly from the one before it.
- REACH: the radio must be a balanced mix of fame levels, whatever the fame of the seeds. Of the ${count} songs, give about ${nNiche} "niche", ${nKnown} "known" and ${nHuge} "huge", and tag each song with its level in "reach":
  * niche: an artist with roughly 10,000 to 150,000 monthly listeners, such as a small or emerging artist, or a well-loved name in a small scene. Prefer a good album track or a lesser single, never the artist's best-known song.
  * known: an artist with a few hundred thousand to a few million monthly listeners, popular in their scene but not a household name.
  * huge: a household name with tens of millions of monthly listeners (think Ariana Grande, Dua Lipa), a song that still fits the feeling.
  Spread the three levels through the list rather than grouping them. Don't guess an artist is niche unless you are sure that song exists.
${
  nTheme
    ? `- THEME: about ${nTheme} of the ${count} songs are "theme" songs, the rest "sound" songs; tag each in "lead". Choose a theme song because its lyrics deal with the day's theme (its subject, imagery or emotion), never because of a title match; it must still obey the vibe rule. Choose sound songs purely by similarity to the seeds.`
    : `- Every song is a "sound" song (tag "lead": "sound"): there is no theme today.`
}

Seeds, most recent first (weight the first ones most):
${seeds.map((r, i) => `${i + 1}. ${r.artist} - ${r.track}`).join("\n")}

Day's theme: ${theme ? `${theme.title}. ${theme.description || ""}` : "none set today"}

Do not suggest any of these, which played recently:
${avoid.map((r) => `${r.artist} - ${r.track}`).join("; ") || "(nothing)"}

Never suggest songs by these artists: ${blocked.join("; ") || "(none)"}

Rules: original studio recordings only (no live versions, remixes, covers, karaoke or tribute versions). Only real, released songs you are sure exist, with the artist and song title spelled exactly as released.
Give ${count} songs.
Answer with JSON: {${anchor ? '"anchor":{"genre":"...","energy":0,"mood":0},' : ""}"songs":[{"artist":"...","track":"...","reach":"niche|known|huge","lead":"theme|sound","genre":"...","energy":0,"mood":0}]}`;
      const num = { type: "INTEGER" };
      const j = await json(
        prompt,
        {
          type: "OBJECT",
          properties: {
            anchor: { type: "OBJECT", properties: { genre: { type: "STRING" }, energy: num, mood: num } },
            songs: {
              type: "ARRAY",
              items: {
                type: "OBJECT",
                properties: {
                  artist: { type: "STRING" },
                  track: { type: "STRING" },
                  reach: { type: "STRING", enum: ["niche", "known", "huge"] },
                  lead: { type: "STRING", enum: ["theme", "sound"] },
                  genre: { type: "STRING" },
                  energy: num,
                  mood: num,
                },
                required: ["artist", "track", "reach", "lead", "genre", "energy", "mood"],
              },
            },
          },
          required: ["songs"],
        },
        0.7,
      );
      const score = (v) => (Number.isFinite(Number(v)) && v !== null && v !== "" ? Math.max(0, Math.min(10, Number(v))) : null);
      const genre = (v) => String(v || "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 30);
      const out = (j.songs || [])
        .map((x) => ({
          artist: String(x.artist || "").trim().slice(0, 80),
          track: String(x.track || "").trim().slice(0, 100),
          tier: ["niche", "known", "huge"].includes(x.reach) ? x.reach : "known",
          lead: x.lead === "theme" ? "theme" : "sound",
          genre: genre(x.genre),
          energy: score(x.energy),
          mood: score(x.mood),
        }))
        .filter((x) => x.artist && x.track);
      if (!out.length) return null;
      const an = j.anchor && score(j.anchor.energy) != null && score(j.anchor.mood) != null;
      out.anchor = an ? { energy: score(j.anchor.energy), mood: score(j.anchor.mood), genre: genre(j.anchor.genre) } : null;
      return out;
    } catch (e) {
      console.warn("Gemini suggestions failed, using ListenBrainz:", e.message);
      return null;
    }
  }

  /** Estimated tempo, energy and two colours for a song (drives the picture; never affects what plays). Null if unavailable. */
  async function feel(artist, track) {
    if (!enabled) return null;
    try {
      const j = await json(
        `For the song "${track}" by ${artist}, estimate: its tempo in beats per minute (a whole number, 50 to 200), its energy from 0 (very calm) to 1 (very intense), and two hex colours that capture its mood or album artwork. Both colours must be saturated and dark enough to read against a white background.\nAnswer with JSON: {"bpm":n,"energy":n,"c1":"#rrggbb","c2":"#rrggbb"}`,
        {
          type: "OBJECT",
          properties: {
            bpm: { type: "INTEGER" },
            energy: { type: "NUMBER" },
            c1: { type: "STRING" },
            c2: { type: "STRING" },
          },
          required: ["bpm", "energy", "c1", "c2"],
        },
      );
      const hex = /^#[0-9a-f]{6}$/i;
      if (!hex.test(j.c1) || !hex.test(j.c2) || !Number.isFinite(j.bpm) || !Number.isFinite(j.energy)) return null;
      return {
        bpm: Math.min(200, Math.max(50, Math.round(j.bpm))),
        energy: Math.min(1, Math.max(0, j.energy)),
        c1: j.c1.toLowerCase(),
        c2: j.c2.toLowerCase(),
      };
    } catch (e) {
      console.warn("Gemini feel failed:", e.message);
      return null;
    }
  }

  return { enabled, pickPalette, rank, suggest, feel };
}
