/* History: a list of past days (with each day's theme), and inside each one the songs queued that day.
   Uses helpers from radio.js: api, isAdmin, poll, L, openSheet, closeSheet, modal, esc, nameOf, state, P. */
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
  
    /* admins: refresh from the server, then show the same day again (or the list if that day is gone) */
    async function reload(sh, day) {
      try {
        ({ days } = await api("/api/history"));
      } catch (e) {}
      if (!(modal && modal.sh === sh)) return;
      const i = days.findIndex((d) => d.day === day);
      if (i < 0) showList(sh);
      else showDay(sh, i);
    }
  
    function editTheme(sh, i) {
      const d = days[i],
        t = d.theme || { title: "", description: "" };
      sh.innerHTML =
        `<h2 id="mt">${d.theme ? "Edit theme" : "Add a theme"}</h2><p class="sub">${esc(dayLabel(d.day))}</p>` +
        `<label class="fld"><span>Title</span><input id="eT" maxlength="${L.titleLen}" autocomplete="off" value="${esc(t.title)}"></label>` +
        `<label class="fld"><span>Description</span><textarea id="eD" maxlength="${L.descLen}">${esc(t.description)}</textarea></label>` +
        `<p class="msg" id="eM" role="status"></p>` +
        `<div class="row"><button class="btn ghost" type="button" id="eX">Cancel</button><button class="btn" type="button" id="eS">Save</button></div>`;
      sh.querySelector("#eT").focus();
      sh.querySelector("#eX").onclick = () => showDay(sh, i);
      sh.querySelector("#eS").onclick = async () => {
        const M = sh.querySelector("#eM"),
          title = sh.querySelector("#eT").value;
        if (!title.trim()) {
          M.textContent = "Give the theme a title.";
          M.className = "msg err";
          return;
        }
        sh.querySelector("#eS").disabled = true;
        try {
          await api("/api/history/theme", { method: "POST", body: { day: d.day, title, description: sh.querySelector("#eD").value } });
          poll();
          reload(sh, d.day);
        } catch (e) {
          sh.querySelector("#eS").disabled = false;
          M.textContent = e.message || "Something went wrong. Try again.";
          M.className = "msg err";
        }
      };
    }
  
    function showDay(sh, i) {
      const d = days[i];
      const t = d.theme;
      const admin = isAdmin();
      sh.innerHTML =
        `<button class="btn ghost hback" type="button" id="hB">← All days</button>` +
        `<h2 id="mt">${esc(t ? t.title : "No theme")}</h2>` +
        `<p class="sub">${esc(dayLabel(d.day))}${t && t.description ? `<br>${esc(t.description)}` : ""}</p>` +
        (admin
          ? `<div class="hadmin"><button class="btn ghost" type="button" id="hE">${t ? "Edit theme" : "Add a theme"}</button><button class="btn ghost" type="button" id="hD">Delete this day</button></div>`
          : "") +
        (d.songs.length
          ? `<ul class="list">${d.songs
              .map((s) => {
                const { artist, song } = nameOf(s);
                return `<li><span>${esc(song || "YouTube video")}${artist ? `<small class="hsm">${esc(artist)}</small>` : ""}</span>${admin ? `<button type="button" data-h="${s.id}" aria-label="Remove ${esc(song || "song")} from History">Remove</button>` : ""}</li>`;
              })
              .join("")}</ul>`
          : '<p class="sub">No songs played.</p>') +
        `<div class="row"><button class="btn ghost" type="button" data-close>Close</button></div>`;
      wire(sh);
      const back = sh.querySelector("#hB");
      back.onclick = () => showList(sh);
      back.focus();
      if (!admin) return;
      sh.querySelector("#hE").onclick = () => editTheme(sh, i);
      const del = sh.querySelector("#hD");
      del.onclick = () => {
        if (!del.classList.contains("danger")) {
          del.classList.add("danger"); /* press twice to confirm */
          del.textContent = "Press again to delete";
          setTimeout(() => {
            del.classList.remove("danger");
            del.textContent = "Delete this day";
          }, 4000);
          return;
        }
        api("/api/history/day/" + d.day, { method: "DELETE" })
          .then(() => poll())
          .catch(() => {})
          .finally(() => reload(sh, d.day));
      };
      sh.querySelectorAll("[data-h]").forEach(
        (b) =>
          (b.onclick = () =>
            api("/api/history/song/" + b.dataset.h, { method: "DELETE" })
              .catch(() => {})
              .finally(() => reload(sh, d.day))),
      );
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