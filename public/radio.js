/* ======================= HELPERS ======================= */
const $ = (s) => document.querySelector(s),
  R = window.RADIO,
  L = R.limits,
  X = R.text;
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
const fill = (t, v = {}) => String(t).replace(/\{(\w+)\}/g, (m, k) => v[k] ?? m);
const errText = (e) => e.message || ERR[e.code] || ERR.server; /* the server says exactly what's wrong; ERR is the fallback */
let toastT;
function toast(m) {
  const t = $("#toast");
  t.textContent = m;
  t.classList.add("on");
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove("on"), 3500);
}
function splitTitle(title, author) {
  const t = String(title || "")
    .replace(/\s*[\(\[][^\)\]]*(official|video|audio|lyrics?|visuali[sz]er|remaster)[^\)\]]*[\)\]]/gi, "")
    .trim();
  const m = t.match(/^(.+?)\s[-–—]\s(.+)$/);
  return m ? { artist: m[1], song: m[2] } : { artist: String(author || "").replace(/\s*-\s*Topic$|VEVO$/i, "").trim(), song: t };
}
/* the server works out artist and song; older rows without them fall back to the title */
const nameOf = (x) => (x.artist && x.track ? { artist: x.artist, song: x.track } : splitTitle(x.title, x.author));
const duration = (hours) => {
  const mins = Math.round(hours * 60);
  if (mins < 60) return mins === 1 ? "minute" : `${mins} minutes`;
  const h = Math.round((mins / 60) * 10) / 10; // keeps values like 1.5
  return h === 1 ? "hour" : `${h} hours`;
};
/* dot colours for History: the day's theme palette */
const P = {
  mellow: { c1: "#2e6a70" },
  warm: { c1: "#b4492a" },
  electric: { c1: "#4b35c4" },
  bright: { c1: "#c81e5a" },
  bold: { c1: "#ff2b2b" },
  street: { c1: "#ffc400" },
};
/* colours the sand uses until a song's own colours arrive */
const FALLBACK = {
  mellow: ["#2e6a70", "#3b5b90"],
  warm: ["#b4492a", "#9e3556"],
  electric: ["#4b35c4", "#9b2c93"],
  bright: ["#c81e5a", "#d9480f"],
  bold: ["#ff2b2b", "#ff8a00"],
  street: ["#d9a400", "#ff8c42"],
};

/* ======================= WHO YOU ARE =======================
   Nobody signs in. Your browser keeps a random id, and an optional display name that only appears on your shoutouts.
   Without a name you're given a random one, such as "pseudo alfa". Admins sign in by emailed link at /admin. */
const store = {
  get: (k) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set: (k, v) => {
    try {
      localStorage.setItem(k, v);
    } catch {}
  },
};
let device = store.get("pr.device");
if (!/^[\w-]{16,64}$/.test(device || "")) {
  device = (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36) + "0000000000").slice(0, 64);
  store.set("pr.device", device);
}
let anon = store.get("pr.anon");
if (!anon || !anon.startsWith("pseudo ")) { /* also replaces an old "Anonymous ..." name */
  anon = "pseudo " + R.names[Math.floor(Math.random() * R.names.length)];
  store.set("pr.anon", anon);
}
const myName = () => (state && state.me && state.me.admin && state.me.name) || (store.get("pr.name") || "").trim() || anon; /* an admin's name is set on the server */

/* ======================= API ======================= */
let state = null,
  off = 0,
  hasOff = false,
  pollT;
const sNow = () => Date.now() + off;
async function api(path, opt = {}) {
  const t0 = Date.now();
  const r = await fetch(path, {
    method: opt.method || "GET",
    headers: { "Content-Type": "application/json", "X-Device": device, "X-Name": encodeURIComponent(myName()), ...(tuned ? { "X-Listening": "1" } : {}) } /* only a tuned-in page moves the radio on */,
    body: opt.body ? JSON.stringify(opt.body) : undefined,
  });
  const t1 = Date.now(),
    j = await r.json().catch(() => ({}));
  if (!r.ok) throw { code: j.error || "server", message: j.message };
  if (j.serverNow) {
    const o = j.serverNow - (t0 + t1) / 2;
    off = hasOff ? off * 0.7 + o * 0.3 : o;
    hasOff = true;
  }
  return j;
}
const isAdmin = () => !!(state && state.me && state.me.admin);

/* ======================= PLAYER (follows the server's clock) ======================= */
let yt,
  ytReady = false,
  loadedSeq = null,
  tuned = false,
  waitT;
const ytAPI = new Promise((res) => {
  window.onYouTubeIframeAPIReady = res;
});
function loadYT() {
  const s = document.createElement("script");
  s.src = "https://www.youtube.com/iframe_api";
  s.onerror = () => toast("Couldn’t load the YouTube player.");
  document.head.append(s);
  ytAPI.then(() => {
    yt = new YT.Player("ytp", {
      width: 200,
      height: 200,
      playerVars: { playsinline: 1, controls: 0, disablekb: 1, fs: 0, rel: 0, iv_load_policy: 3, origin: location.origin },
      events: {
        onReady: () => {
          ytReady = true;
          syncPlayback();
        },
        onError: (e) => reportFailure(e.data),
      },
    });
  });
}
function syncPlayback() {
  clearTimeout(waitT);
  if (!tuned || !ytReady || !state || !state.now) return;
  const n = state.now;
  if (n.failed) return; /* it already failed for someone: don't try again, wait for the skip */
  if (loadedSeq === n.seq) return;
  const off_ = (sNow() - n.startedAt) / 1000;
  if (off_ < -0.1) {
    waitT = setTimeout(syncPlayback, Math.max(50, -off_ * 1000));
    return;
  } /* the short gap between tracks */
  if (off_ > n.duration + 1) return; /* stale: the server is about to move on */
  loadedSeq = n.seq;
  yt.loadVideoById({ videoId: n.videoId, startSeconds: off_ > 0.3 ? off_ : 0 }); /* offset applied once at load, never corrected mid-track */
  yt.setVolume(100);
}

/* ======================= A SONG THAT CAN'T BE PLAYED =======================
   When a listener's player can't play the current song, the server is told. Everyone then sees a notice
   with the reason, and anyone can skip it. The Skip button only exists while a song is in that state. */
const failReason = (code) => X.failed.reasons[code] || fill(X.failed.reasons.other, { code });
const songName = (n) => nameOf(n).song || n.title || "This song";
let reportedSeq = null,
  prevFailed = null;
async function reportFailure(code) {
  const seq = loadedSeq;
  if (seq == null || reportedSeq === seq) return;
  reportedSeq = seq;
  try {
    await api("/api/fail", { method: "POST", body: { seq, code: String(code) } });
  } catch (e) {}
  poll();
}
const notice = document.createElement("div");
notice.className = "notice";
notice.hidden = true;
notice.setAttribute("role", "status");
notice.innerHTML = '<span class="nmsg"></span><button class="btn" type="button"></button>';
$("header").after(notice);
const noticeMsg = notice.querySelector(".nmsg"),
  skipBtn = notice.querySelector("button");
skipBtn.textContent = X.failed.skip;
skipBtn.onclick = async () => {
  if (!state || !state.now) return;
  skipBtn.disabled = true;
  try {
    await api("/api/skip", { method: "POST", body: { seq: state.now.seq } });
  } catch (e) {
    toast(errText(e));
  }
  skipBtn.disabled = false;
  poll();
};
function showFailure(s) {
  const n = s.now,
    f = n && n.failed;
  if (f) {
    const k = n.seq + "|" + f.code;
    if (noticeMsg.dataset.k !== k) {
      noticeMsg.dataset.k = k;
      const b = document.createElement("b");
      b.textContent = fill(X.failed.notice, { title: songName(n) });
      noticeMsg.replaceChildren(b, " " + failReason(f.code));
    }
  }
  notice.hidden = !f;
  /* everyone is told when a failed song has been moved past */
  if (prevFailed && (!n || n.seq !== prevFailed.seq)) toast(fill(X.failed.movedOn, { title: prevFailed.title }));
  prevFailed = f ? { seq: n.seq, title: songName(n) } : null;
}

/* ======================= SHEETS ======================= */
let modal = null;
function openSheet(html, mount, opt = {}) {
  closeSheet();
  const ov = document.createElement("div");
  ov.className = "ov";
  ov.innerHTML = `<div class="wrap"><button class="x" type="button" data-close aria-label="Close"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button><div class="sheet" role="dialog" aria-modal="true" aria-labelledby="mt">${html}</div></div>`;
  document.body.append(ov);
  const sh = ov.querySelector(".sheet");
  ov.querySelector(".x").onclick = closeSheet;
  modal = { ov, prev: document.activeElement, sh, rerender: null, kind: opt.kind || "", sticky: !!opt.sticky, onClose: null, done: false };
  ov.addEventListener("mousedown", (e) => {
    if (e.target === ov && !modal.sticky) closeSheet();
  });
  sh.querySelectorAll("[data-close]").forEach((b) => (b.onclick = closeSheet));
  mount(sh);
  (sh.querySelector("input,textarea") || sh.querySelector("button") || ov.querySelector(".x")).focus();
}
function closeSheet() {
  if (!modal) return;
  const m = modal;
  modal = null;
  m.ov.remove();
  if (m.onClose) m.onClose(m);
  if (m.prev && m.prev.focus) m.prev.focus();
}
addEventListener("keydown", (e) => {
  if (e.key === "Escape" && modal) closeSheet();
});
const say = (el, t, c) => {
  el.textContent = t;
  el.className = "msg " + (c || "");
};
const ERR = {
  bad: "That doesn’t look like a YouTube link.",
  both: "Enter both the song and the artist.",
  nf: "Couldn’t find that track. Check the spelling or try a link.",
  emb: "That video can’t be played here. Try another version.",
  quota: "The radio has used up its YouTube allowance for today. Try again tomorrow.",
  cap: "You’ve reached your limit. A slot frees up each time one of yours plays or goes.",
  server: "Something went wrong. Try again.",
  empty: "Write something first.",
  title: "Give the theme a title.",
  claim: "Someone else is picking today’s theme.",
  forbidden: "Only the person who picked today’s theme can change it.",
  set: "Today’s theme has just been set.",
};
const LOST = "Someone else is choosing right now. Your text is kept here, and you’ll be offered it again if it frees up.";
const myS = () => (state ? state.shouts : []).filter((x) => x.mine);
const myQ = () => (state ? state.queue : []).filter((x) => x.mine);

/* ---- queue a track ---- */
function openQueue() {
  openSheet(
    `<h2 id="mt">Queue a track</h2><p class="sub">Paste a YouTube link, or enter a song and artist</p>
  <label class="fld"><span>YouTube link</span><input id="qL" type="url" placeholder="https://" autocomplete="off"></label>
  <div class="or">or</div>
  <div class="two"><label class="fld"><span>Song</span><input id="qS" autocomplete="off"></label><label class="fld"><span>Artist</span><input id="qA" autocomplete="off"></label></div>
  <div id="qR"></div><p class="msg" id="qM" role="status"></p>
  <div class="row"><button class="btn" type="button" id="qF">Find track</button></div>`,
    (sh) => {
      const Li = sh.querySelector("#qL"),
        S = sh.querySelector("#qS"),
        A = sh.querySelector("#qA"),
        Rs = sh.querySelector("#qR"),
        M = sh.querySelector("#qM"),
        F = sh.querySelector("#qF");
      const find = async () => {
        say(M, "");
        Rs.innerHTML = "";
        if (!isAdmin() && myQ().length >= L.queueMax) {
          say(M, fill(X.queueFull, { max: L.queueMax }), "err");
          return;
        }
        F.disabled = true;
        say(M, "Looking…");
        try {
          const { track: t } = await api("/api/resolve", { method: "POST", body: { link: Li.value, song: S.value, artist: A.value } });
          say(M, "");
          Rs.innerHTML = `<div class="res"><img alt="" src="https://i.ytimg.com/vi/${esc(t.id)}/mqdefault.jpg"><div><b>${esc(t.title)}</b><small>${esc(t.author)}</small></div><button class="btn" type="button" id="qQ">Queue</button></div>`;
          const Q = Rs.querySelector("#qQ");
          Q.focus();
          Q.onclick = async () => {
            Q.disabled = true;
            try {
              await api("/api/queue", { method: "POST", body: { videoId: t.id } });
              Rs.innerHTML = "";
              Li.value = S.value = A.value = "";
              say(M, "Queued", "ok");
              Li.focus();
              poll();
            } catch (e) {
              Q.disabled = false;
              say(M, errText(e), "err");
            }
          };
        } catch (e) {
          say(M, errText(e), "err");
        }
        F.disabled = false;
      };
      F.onclick = find;
      sh.querySelectorAll("input").forEach((i) =>
        i.addEventListener("keydown", (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            find();
          }
        }),
      );
    },
  );
}

/* ---- shoutout ---- */
function openShout() {
  openSheet(
    `<h2 id="mt">Drop a shoutout</h2><p class="sub">It shows in the banner for the next ${duration(L.shoutHours)}, with your name: <b>${esc(myName())}</b></p>
  <label class="fld"><span>Your shoutout</span><textarea id="sT" maxlength="${L.shoutLen}"></textarea></label><p class="count" id="sC">0 / ${L.shoutLen}</p>
  <p class="msg" id="sM" role="status"></p>
  <div class="row"><button class="btn" type="button" id="sB">Shoutout</button></div>`,
    (sh) => {
      const T = sh.querySelector("#sT"),
        C = sh.querySelector("#sC"),
        M = sh.querySelector("#sM"),
        B = sh.querySelector("#sB");
      T.oninput = () => (C.textContent = T.value.length + " / " + L.shoutLen);
      B.onclick = async () => {
        if (!T.value.trim()) {
          say(M, ERR.empty, "err");
          return;
        }
        if (!isAdmin() && myS().length >= L.shoutMax) {
          say(M, `You already have ${L.shoutMax} shoutouts up. Remove one in Up next.`, "err");
          return;
        }
        B.disabled = true;
        try {
          await api("/api/shout", { method: "POST", body: { text: T.value } });
          T.value = "";
          C.textContent = "0 / " + L.shoutLen;
          say(M, "Shoutout added.", "ok");
          poll();
        } catch (e) {
          say(M, e.code === "cap" ? `You already have ${L.shoutMax} shoutouts up. Remove one in Up next.` : errText(e), "err");
        }
        B.disabled = false;
      };
    },
  );
}

/* One song row, used by Up next and History so the radio's own picks look the same in both (dotted, lighter). */
function songRow(x, { auto = false, buttons = "" } = {}) {
  const { artist, song } = nameOf(x);
  return `<li class="${auto ? "auto" : ""}"><span>${esc(song || x.title || "YouTube video")}<small>${esc(artist)}${auto ? (artist ? " · " : "") + "radio pick" : ""}</small></span>${buttons}</li>`;
}
/* Redraw a sheet's contents without losing how far it is scrolled. */
function keepScroll(sh, fn) {
  const y = sh.scrollTop;
  fn();
  sh.scrollTop = y;
}

/* ---- up next: the queue, the radio's own picks (dotted), and shoutouts you can remove (admins: all of them) ---- */
function openUpNext() {
  const html = () => {
    const q = state ? state.queue : [],
      s = (state ? state.shouts : []).filter((x) => x.canRemove);
    const item = (x) => {
      const mv = isAdmin()
        ? `<button type="button" class="mv" data-mv="${x.id}:up" aria-label="Move ${esc(x.title)} up">↑</button><button type="button" class="mv" data-mv="${x.id}:down" aria-label="Move ${esc(x.title)} down">↓</button>`
        : "";
      return songRow(x, {
        auto: x.auto,
        buttons: mv + (x.canRemove ? `<button type="button" data-q="${x.id}" aria-label="Remove ${esc(x.title)}">Remove</button>` : ""),
      });
    };
    return `<h2 id="mt">Up next</h2><p class="sub">Queued songs play first, then song radio</p>
    ${q.length ? `<ul class="list">${q.map(item).join("")}</ul>` : '<p class="sub">Nothing lined up yet.</p>'}
    ${s.length ? `<h3>${isAdmin() ? "Shoutouts" : "Your shoutouts"}</h3><ul class="list">${s.map((x) => `<li><span>${esc(x.text)}<small>${esc(x.name)}</small></span><button type="button" data-s="${x.id}" aria-label="Remove shoutout">Remove</button></li>`).join("")}</ul>` : ""}
    `;
  };
  openSheet(html(), (sh) => {
    const bind = () => {
      sh.querySelectorAll("[data-q]").forEach((b) => (b.onclick = () => api("/api/queue/" + b.dataset.q, { method: "DELETE" }).then(() => poll()).catch(() => poll())));
      sh.querySelectorAll("[data-mv]").forEach((b) => {
        const [id, dir] = b.dataset.mv.split(":");
        b.onclick = () => api("/api/queue/" + id + "/move", { method: "POST", body: { dir } }).then(() => poll()).catch(() => poll());
      });
      sh.querySelectorAll("[data-s]").forEach((b) => (b.onclick = () => api("/api/shout/" + b.dataset.s, { method: "DELETE" }).then(() => poll()).catch(() => poll())));
      sh.querySelectorAll("[data-close]").forEach((b) => (b.onclick = closeSheet));
    };
    bind();
    modal.rerender = () =>
      keepScroll(sh, () => {
        sh.innerHTML = html();
        bind();
      });
  });
}

/* ---- default playlist (plays when nothing is queued and the radio has no picks; it also seeds the radio) ---- */
async function openPlaylist() {
  openSheet(
    `<h2 id="mt">Default playlist</h2><p class="sub">Plays when the queue is empty</p>
  <label class="fld"><span>YouTube playlist or video link</span><input id="pU" type="url" placeholder="https://" autocomplete="off"></label>
  <p class="msg" id="pM" role="status"></p>
  <div class="row"><button class="btn" type="button" id="pS">Save playlist</button></div>`,
    (sh) => {
      const U = sh.querySelector("#pU"),
        M = sh.querySelector("#pM"),
        S = sh.querySelector("#pS");
      say(M, "Loading…");
      api("/api/playlist")
        .then((p) => {
          U.value = p.source || "";
          say(M, p.count ? `${p.count} songs in it now.` : "");
        })
        .catch(() => say(M, ""));
      S.onclick = async () => {
        S.disabled = true;
        say(M, "Checking the playlist…");
        try {
          const r = await api("/api/playlist", { method: "POST", body: { url: U.value } });
          say(M, `Saved. ${r.count} songs.`, "ok");
          poll();
        } catch (e) {
          say(M, errText(e), "err");
        }
        S.disabled = false;
      };
    },
  );
}

/* ---- admin: who you are, and artists the radio never picks ---- */
function openAdmin() {
  openSheet(
    `<h2 id="mt">Admin</h2><p class="sub">You’re signed in as <b>${esc(myName())}</b>. Your name is set in <code>ADMIN_EMAILS</code>, so it’s the same on every device.</p>
  <h3>Never queue these artists</h3>
  <ul class="list" id="bL"></ul>
  <p class="msg" id="bM" role="status"></p>`,
    (sh) => {
      const List = sh.querySelector("#bL"),
        M = sh.querySelector("#bM");
      let add;
      const paint = (artists, clear = false) => {
        const old = List.querySelector("#bN"),
          typed = old && !clear ? old.value : "",
          focused = !old || document.activeElement === old; /* keep what's typed, and the cursor, when the list redraws */
        const y = List.closest(".sheet").scrollTop;
        List.innerHTML =
          artists.map((a) => `<li><span>${esc(a.name)}</span><button type="button" data-k="${esc(a.key)}" aria-label="Allow ${esc(a.name)} again">Remove</button></li>`).join("") +
          `<li class="add"><input id="bN" maxlength="80" autocomplete="off" placeholder="Add an artist" aria-label="Add an artist"><button type="button" id="bAdd">Add</button></li>`;
        List.querySelectorAll("[data-k]").forEach(
          (b) =>
            (b.onclick = () =>
              api("/api/blocked/" + encodeURIComponent(b.dataset.k), { method: "DELETE" })
                .then((r) => paint(r.artists))
                .catch((e) => say(M, errText(e), "err"))),
        );
        const In = List.querySelector("#bN");
        In.value = typed;
        List.closest(".sheet").scrollTop = y;
        if (focused) In.focus({ preventScroll: true });
        List.querySelector("#bAdd").onclick = () => add();
        List.querySelector("#bN").addEventListener("keydown", (e) => {
          if (e.key === "Enter") add();
        });
      };
      add = async () => {
        const In = List.querySelector("#bN");
        if (!In.value.trim()) return;
        say(M, "");
        try {
          const r = await api("/api/blocked", { method: "POST", body: { name: In.value } });
          paint(r.artists, true);
          poll(); /* their songs leave the radio's upcoming picks straight away */
        } catch (e) {
          say(M, errText(e), "err");
        }
      };
      paint([]);
      api("/api/blocked")
        .then((r) => paint(r.artists))
        .catch((e) => say(M, errText(e), "err"));
    },
  );
}

/* ---- your name ---- */
function openName() {
  if (isAdmin()) return openAdmin();
  openSheet(
    `<h2 id="mt">Your name</h2><p class="sub">What shows on your shoutouts. Stay anonymous and it'll show <b>${esc(anon)}</b>.</p>
  <label class="fld"><span>Display name</span><input id="nN" maxlength="30" autocomplete="off" value="${esc(store.get("pr.name") || "")}" placeholder="${esc(anon)}"></label>
  <p class="msg" id="nM" role="status"></p>
  <div class="row">${isAdmin() ? "" : '<a class="sub" style="margin:0 auto 0 0" href="/admin">Admin sign-in</a>'}<button class="btn" type="button" id="nS">Save</button></div>`,
    (sh) => {
      sh.querySelector("#nS").onclick = () => {
        store.set("pr.name", sh.querySelector("#nN").value.trim());
        toast("Name saved.");
        closeSheet();
      };
      sh.querySelector("#nN").addEventListener("keydown", (e) => {
        if (e.key === "Enter") sh.querySelector("#nS").click();
      });
    },
  );
}

/* ---- the day's theme ---- */
let dismissing = false;
const pickBtn = $("#tPick");
async function takeTheme(b) {
  b.disabled = true;
  try {
    await api("/api/theme/take", { method: "POST" });
    await poll();
  } catch (e) {
    if (e.code === "claim") toast("Someone else just picked it up.");
    else if (e.code === "set") toast(ERR.set);
    else toast(ERR.server);
    poll();
  }
  b.disabled = false;
}
pickBtn.onclick = () => takeTheme(pickBtn);
function openTheme(mode) {
  const t = state && state.theme,
    edit = mode === "edit";
  openSheet(
    `<h2 id="mt">${edit ? "Edit today’s theme" : "Choose today’s theme"}</h2><p class="sub">${edit ? "Fix or change it" : "First in, okay keeno! You get to pick the theme"}</p>
  <label class="fld"><span>Title</span><input id="tt" maxlength="${L.titleLen}" autocomplete="off" value="${esc(edit && t ? t.title : "")}"></label><p class="count" id="c1">0 / ${L.titleLen}</p>
  <label class="fld"><span>Description</span><textarea id="td" maxlength="${L.descLen}">${esc(edit && t ? t.description : "")}</textarea></label><p class="count" id="c2">0 / ${L.descLen}</p>
  <p class="msg" id="tm" role="status"></p>
  <div class="row"><button class="btn" type="button" id="ts">${edit ? "Save changes" : "Set theme"}</button></div>`,
    (sh) => {
      const Ti = sh.querySelector("#tt"),
        De = sh.querySelector("#td"),
        c1 = sh.querySelector("#c1"),
        c2 = sh.querySelector("#c2"),
        M = sh.querySelector("#tm"),
        S = sh.querySelector("#ts");
      const cnt = () => {
        c1.textContent = Ti.value.length + " / " + L.titleLen;
        c2.textContent = De.value.length + " / " + L.descLen;
      };
      cnt();
      Ti.oninput = De.oninput = cnt;
      S.onclick = async () => {
        if (!Ti.value.trim()) {
          say(M, ERR.title, "err");
          return;
        }
        S.disabled = true;
        say(M, "Saving…");
        try {
          await api("/api/theme", { method: "POST", body: { title: Ti.value, description: De.value } });
          modal.done = true;
          closeSheet();
          toast(edit ? "Theme updated." : "Theme set for today.");
          poll();
        } catch (e) {
          S.disabled = false;
          if (e.code === "claim") {
            modal.lost = true;
            say(M, LOST, "err");
            poll();
          } else if (e.code === "set") {
            modal.done = true;
            closeSheet();
            toast(ERR.set);
            poll();
          } else say(M, errText(e), "err");
        }
      };
    },
    { kind: edit ? "edit" : "choose", sticky: !edit },
  );
  if (!edit)
    modal.onClose = (m) => {
      if (m.done) return;
      dismissing = true;
      api("/api/theme/dismiss", { method: "POST" })
        .catch(() => {})
        .finally(() => {
          dismissing = false;
        });
    };
}

/* ======================= PAGE UPDATES ======================= */
let themeOn = false;
function paintSlot() {
  if (!(state && state.theme)) themeOn = false;
  $("#np").classList.toggle("off", themeOn);
  $("#thm").classList.toggle("off", !themeOn);
}
setInterval(() => {
  if (state && state.theme && !document.hidden) {
    themeOn = !themeOn;
    paintSlot();
  }
}, L.themeSeconds * 1000);

let songKey = "",
  shoutKey = "",
  feelKey = "",
  si = 0,
  endT;
function applyState() {
  const s = state;
  /* today's theme: shares the top bar's first slot with "Now playing" */
  const has = !!s.theme,
    pend = !has && s.choosing,
    canPick = !has && !s.choosing && !s.claim;
  pickBtn.hidden = !(canPick || (pend && isAdmin())); /* an admin needn't wait for whoever is choosing */
  pickBtn.textContent = pend ? "Take over" : "Pick theme";
  $("#thm").hidden = !has;
  if (has) {
    $("#tT").textContent = s.theme.title;
    $("#tD").textContent = s.theme.description ? " · " + s.theme.description : "";
    $("#tE").hidden = !s.theme.mine;
  } else $("#tE").hidden = true;
  paintSlot();
  /* admin and allowance badges */
  $("#adm").hidden = !isAdmin();
  $("#bA").setAttribute("aria-label", isAdmin() ? "Admin" : "Your name");
  $("#bP").hidden = !isAdmin(); /* only admins change the default playlist */
  const q = s.quota || { percent: 0, show: false },
    meter = $("#meter");
  meter.hidden = !q.show;
  if (q.show) {
    $("#meterFill").style.width = Math.min(100, q.percent) + "%";
    meter.classList.toggle("hot", q.percent >= L.pausePercent);
    meter.title = `${q.percent}% of today’s YouTube allowance is used. ${q.percent >= L.pausePercent ? "Song search is paused until it resets. Pasted links still work." : `Song search pauses at ${L.pausePercent}%.`}`;
    meter.setAttribute("aria-label", meter.title);
  }
  /* now playing */
  const n = s.now,
    key = n ? n.seq + "|" + n.title : "";
  if (key !== songKey) {
    songKey = key;
    const np = $("#np");
    np.classList.add("out");
    setTimeout(
      () => {
        const el = $("#song");
        if (!n) el.textContent = "Nothing playing yet";
        else {
          const { artist, song } = nameOf(n),
            b = document.createElement("b");
          b.textContent = song;
          el.replaceChildren(b, artist ? " · " + artist : "");
        }
        np.classList.remove("out");
      },
      reduce ? 0 : 300,
    );
  }
  /* the sand takes the song's colours and tempo (or the day's palette until Gemini's estimate arrives) */
  if (n) {
    const fb = FALLBACK[s.theme && FALLBACK[s.theme.palette] ? s.theme.palette : "mellow"];
    const f = s.feel || { c1: fb[0], c2: fb[1], bpm: 108, energy: 0.5 };
    const k = [n.seq, f.c1, f.c2, f.bpm, f.energy].join("|");
    if (k !== feelKey) {
      feelKey = k;
      Sand.setFeel(f);
    }
  }
  showFailure(s);
  const sk = s.shouts.map((x) => x.id).join(",");
  if (sk !== shoutKey) {
    shoutKey = sk;
    si = -1;
    showShout();
  }
  const c = s.queue.length;
  $("#cnt").textContent = c;
  $("#cnt").hidden = !c;
  /* theme prompt for the first person in today */
  if (s.claim && !modal && !dismissing) openTheme("choose");
  if (modal && modal.kind === "choose" && !modal.done) {
    const M = modal.sh.querySelector("#tm"),
      typed = ["#tt", "#td"].some((q) => modal.sh.querySelector(q) && modal.sh.querySelector(q).value.trim());
    if (s.theme) {
      modal.done = true;
      closeSheet();
      toast(ERR.set);
    } /* someone else got there first */ else if (!s.claim) {
      if (typed) {
        modal.lost = true;
        say(M, LOST, "err");
      } else {
        modal.done = true;
        closeSheet();
        toast(ERR.claim);
      }
    } /* keep what they typed */ else if (modal.lost) {
      modal.lost = false;
      say(M, "You’re up again. Go ahead.", "ok");
    }
  }
  if (modal && modal.rerender) modal.rerender();
  /* look again right when this track ends, so the next one starts on time */
  clearTimeout(endT);
  if (n) {
    const ms = n.startedAt + n.duration * 1000 - sNow();
    /* a page that isn't tuned in doesn't start the next song, so there is nothing to wait for once this one has ended */
    if (tuned || ms > 0) endT = setTimeout(poll, Math.max(ms < 0 ? 4000 : 500, ms + 400));
  }
  syncPlayback();
}
/* The page refreshes when the current track ends, when you come back to the tab, and otherwise on the interval set in settings.js. */
let polling = false,
  again = false;
async function poll() {
  if (polling) {
    again = true;
    return;
  }
  polling = true;
  clearTimeout(pollT);
  try {
    state = await api("/api/state");
    applyState();
  } catch (e) {
    console.warn(e);
  }
  polling = false;
  if (again) {
    again = false;
    return poll();
  }
  pollT = setTimeout(poll, (document.hidden ? L.refreshHiddenSeconds : L.refreshSeconds) * 1000 + Math.random() * 2000);
}
const sh = $("#shout");
function showShout() {
  const l = state ? state.shouts : [];
  sh.classList.add("out");
  setTimeout(
    () => {
      if (!l.length) sh.textContent = "No shoutouts right now. Drop the next one.";
      else {
        si = (si + 1) % l.length;
        const b = document.createElement("b");
        b.textContent = l[si].name + ": ";
        sh.replaceChildren(b, l[si].text);
      }
      sh.classList.remove("out");
    },
    reduce ? 0 : 500,
  );
}

/* ======================= START ======================= */
Sand.setClock(() => (state && state.now ? (sNow() - state.now.startedAt) / 1000 : 0));
loadYT();
poll();
setInterval(showShout, L.shoutSeconds * 1000);
showShout();
let lastAct = Date.now();
for (const ev of ["pointerdown", "keydown", "touchstart"]) addEventListener(ev, () => (lastAct = Date.now()), { passive: true });
/* a tab left tuned in for hours with nobody there stops after a while (the radio only runs while someone is tuned in) */
setInterval(() => {
  if (tuned && L.idleUntuneHours && Date.now() - lastAct > L.idleUntuneHours * 36e5) {
    setTuned(false);
    toast("Still there? Press to keep jamming.");
  }
}, 60000);
$("#cta").onclick = () => setTuned(!tuned);
function setTuned(on) {
  tuned = on;
  const b = $("#cta");
  b.setAttribute("aria-pressed", tuned);
  b.setAttribute("aria-label", tuned ? "Tuned in. Press to stop listening." : "Tune in to pseudoradio");
  $("#hint").classList.toggle("off", tuned);
  Sand.setTuned(tuned);
  loadedSeq = null;
  if (tuned) {
    lastAct = Date.now();
    poll(); /* starts the radio if it was resting while nobody listened */
    syncPlayback();
  } else {
    clearTimeout(waitT);
    if (yt && yt.pauseVideo) yt.pauseVideo();
  }
}
$("#bQ").onclick = openQueue;
$("#bS").onclick = openShout;
$("#bM").onclick = openUpNext;
$("#bP").onclick = openPlaylist;
$("#bA").onclick = openName;
$("#tE").onclick = () => openTheme("edit");
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) poll();
});