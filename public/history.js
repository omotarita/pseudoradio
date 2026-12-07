/* History: a list of past days (with each day's theme), and inside each one the songs queued that day.
   Uses helpers from radio.js: api, openSheet, closeSheet, modal, esc, nameOf, state, P. */
(() => {
  let days = [];

  const dayLabel = (day) => {
    if (state && day === state.day) return "Today";
    return new Date(day + "T12:00:00").toLocaleDateString(undefined, {
      weekday: "short",
      day: "numeric",
      month: "short",
    });
  };
  const count = (n) => (n === 1 ? "1 song" : `${n} songs`);
  const dot = (t) =>
    t && P[t.palette]
      ? `<i class="hdot" style="background:${P[t.palette].c1}"></i>`
      : '<i class="hdot none"></i>';
  const wire = (sh) =>
    sh
      .querySelectorAll("[data-close]")
      .forEach((b) => (b.onclick = closeSheet));

  function showList(sh) {
    sh.innerHTML =
      `<h2 id="mt">History</h2><p class="sub">Past themes, and the songs that played each day.</p>` +
      (days.length
        ? `<ul class="hlist">${days
            .map(
              (d, i) =>
                `<li><button type="button" class="hrow" data-i="${i}">${dot(d.theme)}<span class="hm"><span class="hd">${esc(dayLabel(d.day))}</span><b>${esc(d.theme ? d.theme.title : "No theme")}</b></span><span class="hc">${count(d.songs.length)}</span></button></li>`,
            )
            .join("")}</ul>`
        : '<p class="sub">Nothing here yet.</p>') +
      `<div class="row"><button class="btn ghost" type="button" data-close>Close</button></div>`;
    wire(sh);
    sh.querySelectorAll(".hrow").forEach(
      (b) => (b.onclick = () => showDay(sh, +b.dataset.i)),
    );
    const first = sh.querySelector(".hrow");
    if (first) first.focus();
  }

  function showDay(sh, i) {
    const d = days[i];
    const t = d.theme;
    sh.innerHTML =
      `<button class="btn ghost hback" type="button" id="hB">← All days</button>` +
      `<h2 id="mt">${esc(t ? t.title : "No theme")}</h2>` +
      `<p class="sub">${esc(dayLabel(d.day))}${t && t.description ? `<br>${esc(t.description)}` : ""}</p>` +
      (d.songs.length
        ? `<ul class="list">${d.songs
            .map((s) => {
              const { artist, song } = nameOf(s);
              return `<li><span>${esc(song || "YouTube video")}${artist ? `<small class="hsm">${esc(artist)}</small>` : ""}</span></li>`;
            })
            .join("")}</ul>`
        : '<p class="sub">No songs played.</p>') +
      `<div class="row"><button class="btn ghost" type="button" data-close>Close</button></div>`;
    wire(sh);
    const back = sh.querySelector("#hB");
    back.onclick = () => showList(sh);
    back.focus();
  }

  async function openHistory() {
    openSheet(
      `<h2 id="mt">History</h2><p class="sub">Loading…</p><div class="row"><button class="btn ghost" type="button" data-close>Close</button></div>`,
      () => {},
    );
    const sh = modal && modal.sh;
    try {
      ({ days } = await api("/api/history"));
    } catch (e) {
      if (e.code !== "auth" && modal && modal.sh === sh)
        sh.querySelector(".sub").textContent =
          "Couldn’t load the history. Try again.";
      return;
    }
    if (modal && modal.sh === sh) showList(sh); // skip if it was closed while loading
  }

  document.getElementById("bH").onclick = openHistory;
})();
