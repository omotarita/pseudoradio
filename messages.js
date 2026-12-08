// ---------------------------------------------------------------------------
// Every message people see when a song can't be queued or can't be played.
// Edit the wording here and redeploy. {curly} words are filled in automatically.
// ---------------------------------------------------------------------------
export default {
  // ---- queueing: the link or the search can't be used ----
  badLink: "That doesn’t look like a YouTube link",
  spotify:
    "Spotify links aren’t supported. Paste a YouTube link, or enter the song and artist",
  playlist:
    "That’s a playlist link. Open the song itself on YouTube and copy its link",
  both: "Enter both the song and the artist",
  notFound:
    "Couldn’t find that video. It may have been removed, so check the link",
  searchNothing:
    "Couldn’t find “{song}” by {artist} on YouTube. Check the spelling, or paste a link",
  quota:
    "The radio has used up its YouTube allowance for today. Try again tomorrow",
  youtubeDown: "Couldn’t reach YouTube just now. Try again in a moment",
  rateSearch:
    "That’s a lot of searches. Give it a few minutes, or paste a YouTube link instead",
  searchPaused:
    "Song search is resting for today so the radio keeps enough allowance to pick its own songs. Paste a YouTube link instead",
  playlistBad:
    "That isn’t a YouTube playlist or video link, or none of its videos can be played here",
  playlistWhy: "For example, “{title}” can’t be used because {reason}",
  playlistAdmin: "Only admins can change the default playlist",
  adminOnly: "Only admins can do that",
  artistBad: "Enter an artist’s name",
  queueFull:
    "You already have {max} songs queued. A slot opens each time one of yours plays or you remove one",

  // ---- queueing: a video was found, but it can't be used ----
  cantQueue: "“{title}” can’t be queued because {reason}", // pasted link
  searchBlocked: "Found “{title}”, but {reason}", // song + artist search
  problems: {
    // the {reason}
    embed: "its owner doesn’t allow it to be played outside YouTube",
    private: "it’s private",
    age: "it’s age-restricted, so it can’t play here",
    region: "it isn’t available in {country}",
    live: "it’s a live stream or an upcoming premiere",
    short: "it’s only {length} long, and songs need to be at least {min}",
    long: "it’s {length} long, and songs can be up to {max}",
    unavailable: "YouTube says it isn’t available",
  },
  tips: {
    // added after the reason
    embed:
      "Try another upload of the song, such as a lyric video or a “Topic” channel version",
    age: "Try another upload of the song",
    region: "Try another upload of the song",
    search: "Try pasting a link to a different upload",
  },

  // ---- a song that has started but can't be played (shown to everyone) ----
  failed: {
    notice: "“{title}” couldn’t be played",
    reasons: {
      // keyed by YouTube's error code
      100: "The video has been removed or made private",
      101: "Its owner doesn’t allow it to be played outside YouTube",
      150: "Its owner doesn’t allow it to be played outside YouTube",
      2: "YouTube couldn’t read the video’s link",
      5: "The player ran into a problem playing it",
      153: "YouTube rejected the request from this site. Reach out to me at talk@omotara.me – I can fix it",
      other: "YouTube reported an error (code {code})",
    },
    skip: "Skip song",
    movedOn: "“{title}” couldn’t be played, so the radio moved on",
    notFailed: "That song hasn’t failed, so it can’t be skipped",
  },
};