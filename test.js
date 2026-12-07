import assert from "node:assert/strict";
import { dayKey, parseYT, iso, parseTrack, trackKey, cleanName, pacificDay, shuffledIndex } from "./lib.js";

// day starts at 05:00 local time
assert.equal(
  dayKey("Europe/London", new Date("2026-10-09T03:59:00Z")),
  "2026-10-08",
); // 04:59 BST
assert.equal(
  dayKey("Europe/London", new Date("2026-10-09T04:00:00Z")),
  "2026-10-09",
); // 05:00 BST
assert.equal(
  dayKey("America/New_York", new Date("2026-10-09T08:59:00Z")),
  "2026-10-08",
); // 04:59 EDT
assert.equal(
  dayKey("America/New_York", new Date("2026-10-09T09:00:00Z")),
  "2026-10-09",
); // 05:00 EDT
assert.equal(
  dayKey("Europe/London", new Date("2026-12-09T04:59:00Z")),
  "2026-12-08",
); // 04:59 GMT
assert.equal(
  dayKey("Europe/London", new Date("2026-12-09T05:00:00Z")),
  "2026-12-09",
); // 05:00 GMT

assert.deepEqual(parseYT("https://youtu.be/EcS2Qe2xgCY?si=K4CXPr6jZhHwjg3L"), {
  vid: "EcS2Qe2xgCY",
  list: null,
});
assert.deepEqual(
  parseYT("https://www.youtube.com/watch?v=EcS2Qe2xgCY&list=PL123"),
  { vid: "EcS2Qe2xgCY", list: "PL123" },
);
assert.deepEqual(parseYT("https://www.youtube.com/playlist?list=PL123"), {
  vid: null,
  list: "PL123",
});
assert.equal(parseYT("https://example.com/watch?v=EcS2Qe2xgCY"), null);
assert.equal(parseYT("not a url"), null);

assert.equal(iso("PT3M25S"), 205);
assert.equal(iso("PT1H2M"), 3720);
assert.equal(iso("P0D"), 0);

// artist and song from a YouTube title
assert.deepEqual(parseTrack("Four Tet - Baby (Official Video)", "FourTetVEVO"), { artist: "Four Tet", track: "Baby" });
assert.deepEqual(parseTrack("Maria También", "Khruangbin - Topic"), { artist: "Khruangbin", track: "Maria También" });
assert.equal(trackKey("The  Beatles ", "Help!"), trackKey("the beatles", "help!"));

// display names: no markup, no runs of spaces, at most 30 characters
assert.equal(cleanName("<b>Ada</b>   Lovelace"), "bAda/b Lovelace");
assert.ok(cleanName("x".repeat(100)).length <= 30);
assert.equal(cleanName("   "), "");

// YouTube's daily allowance resets at midnight Pacific time
assert.equal(pacificDay(new Date("2026-12-07T07:59:00Z")), "2026-12-06");
assert.equal(pacificDay(new Date("2026-12-07T08:00:00Z")), "2026-12-07");

// the daily shuffle: every position gives a different song, and the same day gives the same order
const order = (day) => [...Array(7).keys()].map((i) => shuffledIndex(day, 7, i));
assert.deepEqual([...order("2026-12-07")].sort(), [0, 1, 2, 3, 4, 5, 6]);
assert.deepEqual(order("2026-12-07"), order("2026-12-07"));
assert.notDeepEqual(order("2026-12-07"), order("2026-12-08"));
console.log("all tests passed");
