"use strict";

/* ============================================================
   Config (stored in localStorage)
   ============================================================ */
const CFG_KEY = "ynp-config";

// Built-in default ListenBrainz username (override per device via ?user= or
// Settings). ListenBrainz's "playing now" read API is free and needs no key.
const DEFAULTS = {
  user: "gogom222",
};

const cfg = loadConfig();

function loadConfig() {
  let stored = {};
  try { stored = JSON.parse(localStorage.getItem(CFG_KEY)) || {}; }
  catch (e) { stored = {}; }
  const merged = { ...DEFAULTS, ...stored };
  // Point a device at an account by URL, e.g. ?user=someaccount — the API key
  // is shared (it reads any public account), so usually only `user` is needed.
  // Persist it so it sticks even if the query string is later dropped (e.g. a
  // Home-Screen web app). Precedence: URL > saved > default.
  try {
    const p = new URLSearchParams(location.search);
    const u = (p.get("user") || "").trim();
    const k = (p.get("key") || "").trim();
    if (u) merged.user = u;
    if (k) merged.key = k;
    if (u || k) localStorage.setItem(CFG_KEY, JSON.stringify(merged));
  } catch (e) {}
  return merged;
}
function saveConfig() { localStorage.setItem(CFG_KEY, JSON.stringify(cfg)); }

/* ============================================================
   DOM
   ============================================================ */
const $ = (id) => document.getElementById(id);
const els = {
  backdrop: $("backdrop"), player: $("player"), art: $("art"), eq: $("eq"),
  title: $("title"), titleWrap: $("title-wrap"), subtitle: $("subtitle"),
  layoutToggle: $("layout-toggle"), screensaver: $("screensaver"),
  mosaic: $("mosaic"), clock: $("clock"), date: $("date"),
  settings: $("settings"),
  cfgUser: $("cfg-user"),
};

/* ============================================================
   State
   ============================================================ */
let currentKey = null;                  // identity of the track currently shown
let artCache = [];                      // recent cover art URLs for the mosaic
let libraryArt = [];                    // top-album covers for the screensaver wall
const yearCache = {};
let layout = cfg.layout || "fullbleed"; // "fullbleed" | "albumart"
let view = "screensaver";               // "player" | "screensaver"
let idleTimer = null;                   // grace timer before falling back to screensaver

const IDLE_DELAY_MS = 25000;            // keep last track up this long after it stops

/* ============================================================
   ListenBrainz "now playing" polling
   (Last.fm locked its API behind paid Pro; ListenBrainz is free & open)
   ============================================================ */
const POLL_MS = 7000;
const STALL_RELOAD_MS = 600000;    // if no successful poll for 10 min, reload
// Smaller artwork on phones/tablets — decodes far faster on older GPUs
const ART_SIZE = (("ontouchstart" in window) || window.innerWidth < 900)
  ? "600x600bb" : "1000x1000bb";
let lastPollOk = Date.now();        // timestamp of the last successful poll

const LB_BASE = "https://api.listenbrainz.org/1/";

// ListenBrainz sometimes answers with a "Verifying your browser" page instead
// of JSON (it can't be passed from a script). Retry a few times before giving up.
async function listenbrainz(path) {
  let err = null;
  for (let i = 0; i < 3; i++) {
    try { return await listenbrainzOnce(path); }
    catch (e) { err = e; await new Promise(r => setTimeout(r, 800 + i * 700)); }
  }
  throw err;
}

async function listenbrainzOnce(path) {
  if (!cfg.user) return null;
  // cache-bust: iOS Safari ignores cache:no-store on GETs
  const url = LB_BASE + path + (path.indexOf("?") >= 0 ? "&" : "?") + "_=" + Date.now();
  const ctrl = new AbortController();           // abort hung requests
  const t = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: "no-store" });
    if (!res.ok) throw new Error("ListenBrainz " + res.status);
    const text = await res.text();
    if (text.charAt(0) !== "{") throw new Error("ListenBrainz sent a browser check, not data");
    return JSON.parse(text);
  } finally {
    clearTimeout(t);
  }
}

// Cover Art Archive thumbnail from a ListenBrainz mbid_mapping / release object.
function caaArt(m) {
  if (!m) return "";
  const mbid = m.caa_release_mbid, id = m.caa_id;
  if (!mbid || id === undefined || id === null) return "";
  return "https://archive.org/download/mbid-" + mbid +
         "/mbid-" + mbid + "-" + id + "_thumb500.jpg";
}

async function poll() {
  if (!cfg.user) { toScreensaver(); return; }
  try {
    const data = await listenbrainz("user/" + encodeURIComponent(cfg.user) + "/playing-now");
    lastPollOk = Date.now();
    const listens = (data && data.payload && data.payload.listens) || [];
    const now = listens[0];                      // playing-now returns 0 or 1
    if (now && now.track_metadata) {
      const m = now.track_metadata;
      clearIdle();
      await showTrack({
        artist: m.artist_name || "",
        title: m.track_name || "",
        album: m.release_name || "",
        art: caaArt(m.mbid_mapping),
      });
    } else {
      scheduleIdle();
    }
  } catch (e) {
    console.error(e);
  }
}

/* ============================================================
   Show a track
   ============================================================ */
async function showTrack(np) {
  const title = np.title;
  const artist = np.artist;
  const album = np.album;
  const key = artist + " — " + title;

  toPlayer();

  if (key === currentKey) return; // same track, nothing to refresh
  currentKey = key;

  // 1) Update text + any art we already have IMMEDIATELY (ListenBrainz often
  //    includes a Cover Art Archive thumb) so the change feels instant.
  els.title.textContent = title;
  els.subtitle.textContent = artist;
  retrigger(els.title); retrigger(els.subtitle);
  applyTitleScroll();

  const lbArt = np.art || "";
  if (lbArt) {
    els.art.style.backgroundImage = "";
    els.art.src = lbArt;
    els.backdrop.style.backgroundImage = `url("${lbArt}")`;
    applyAccent(lbArt);
  }

  // 2) Resolve the best-matching hi-res cover + release year in the background.
  //    Bail out if the track has changed again while we were waiting.
  const resolved = await resolveArt(artist, title, album, lbArt);
  if (currentKey !== key) return;

  const art = resolved.art || "";
  if (art) addToWall(art);
  if (art) {
    els.art.style.backgroundImage = "";
    els.art.src = art;
    els.backdrop.style.backgroundImage = `url("${art}")`;
    applyAccent(art);
  } else {
    setNoArt(key);          // DJ mixes etc. — themed gradient, not a broken icon
  }

  let year = resolved.meta && resolved.meta.releaseDate
    ? resolved.meta.releaseDate.slice(0, 4) : "";
  if (!year) year = await fetchYear(artist, title, album);
  if (currentKey !== key) return;
  els.subtitle.textContent = [artist, year].filter(Boolean).join(" · ");
}

function retrigger(node) {
  node.style.animation = "none";
  void node.offsetWidth;
  node.style.animation = "";
}

// Marquee long titles that overflow their container
function applyTitleScroll() {
  els.title.classList.remove("scroll");
  els.title.style.removeProperty("--scroll-dist");
  requestAnimationFrame(() => {
    const overflow = els.title.scrollWidth - els.titleWrap.clientWidth;
    if (overflow > 4) {
      els.title.style.setProperty("--scroll-dist", overflow + 24 + "px");
      els.title.classList.add("scroll");
    }
  });
}

// Full-bleed vs album-art layout
const layoutButtons = els.layoutToggle.querySelectorAll("button");
function applyLayout() {
  const album = layout === "albumart";
  els.player.classList.toggle("albumart", album);
  document.body.classList.toggle("albumart", album);
  layoutButtons.forEach(b => b.classList.toggle("active", b.dataset.layout === layout));
  applyTitleScroll();
}
layoutButtons.forEach(b => b.addEventListener("click", () => {
  layout = b.dataset.layout;
  cfg.layout = layout; saveConfig();
  applyLayout();
}));


/* ============================================================
   High-res artwork + year via iTunes Search (free, no key)
   Tries title first, then album — "feat." strings often fail.
   ============================================================ */
const LASTFM_PLACEHOLDER = "2a96cbd8b46e442fc41c2b86b821562f";
function isPlaceholderArt(url) {
  return !url || url.includes(LASTFM_PLACEHOLDER);
}

/* ============================================================
   Accent color extracted from cover art (tints title + bar)
   Reads pixels via a CORS-enabled image proxy (weserv), then
   picks the most vivid colour and lightens it for legibility.
   Falls back to white if extraction fails.
   ============================================================ */
function setAccent(hex) {
  const c = hex || "#fff";
  document.documentElement.style.setProperty("--accent", c);
  document.documentElement.style.setProperty("--accent-dark", darkTint(c));
  document.documentElement.style.setProperty("--accent-2", hueShift(c, 55));
}

function hexToRgbArr(hex) {
  let h = hex;
  if (h.length === 4) h = "#" + h[1] + h[1] + h[2] + h[2] + h[3] + h[3];
  return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
}

// A very dark tint of the accent — used as the contained-view backdrop.
function darkTint(hex) {
  const [r, g, b] = hexToRgbArr(hex);
  const hsl = rgbToHsl(r, g, b);
  const s = hsl[1] < 0.08 ? 0 : Math.min(0.6, Math.max(0.32, hsl[1]));
  return rgbToHex(hslToRgb(hsl[0], s, 0.07));   // very low lightness
}

// A hue-shifted sibling of the accent — gives the bars a themed multi-hue
// sweep (accent → shifted → white) without leaving the album's palette.
function hueShift(hex, deg) {
  const [r, g, b] = hexToRgbArr(hex);
  const hsl = rgbToHsl(r, g, b);
  if (hsl[1] < 0.08) return hex;                 // grayscale accent → no shift
  let h = (hsl[0] + deg / 360) % 1;
  if (h < 0) h += 1;
  const s = Math.min(0.95, Math.max(0.55, hsl[1]));
  return rgbToHex(hslToRgb(h, s, 0.68));
}

// Stable vivid colour derived from a string — gives cover-less tracks a
// consistent look instead of a random or blank one.
function hueColorFromString(s) {
  let h = 0;
  for (let i = 0; i < (s || "").length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return rgbToHex(hslToRgb((h % 360) / 360, 0.72, 0.6));
}

// 1x1 transparent pixel — a valid src so the <img> shows no broken icon
const TRANSPARENT_PX =
  "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";

// No cover found (common for DJ mixes / long uploads) — show a clean themed
// gradient instead of a broken image, and colour the UI from the title.
function setNoArt(seed) {
  const c = hueColorFromString(seed || "mix");
  setAccent(c);
  const a2 = getComputedStyle(document.documentElement)
               .getPropertyValue("--accent-2").trim() || c;
  const grad = "linear-gradient(135deg, " + c + ", " + a2 + ")";
  els.art.style.backgroundImage = grad;
  els.art.src = TRANSPARENT_PX;      // valid pixel → no broken icon; gradient shows behind
  els.backdrop.style.backgroundImage = grad;
}

function applyAccent(artUrl) {
  const proxied = "https://images.weserv.nl/?w=40&h=40&url=" +
    encodeURIComponent(artUrl.replace(/^https?:\/\//, ""));
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.onload = () => {
    try {
      const s = 40, cv = document.createElement("canvas");
      cv.width = s; cv.height = s;
      const ctx = cv.getContext("2d");
      ctx.drawImage(img, 0, 0, s, s);
      const d = ctx.getImageData(0, 0, s, s).data;
      let best = null, bestScore = -1;
      for (let i = 0; i < d.length; i += 4) {
        const r = d[i], g = d[i + 1], b = d[i + 2];
        const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
        const sat = mx === 0 ? 0 : (mx - mn) / mx;
        const score = sat * mx;            // vivid AND bright
        if (score > bestScore) { bestScore = score; best = [r, g, b]; }
      }
      setAccent(best ? vividHex(best) : null);
    } catch (e) { setAccent(null); }            // tainted canvas → white
  };
  img.onerror = () => setAccent(null);
  img.src = proxied;
}

function vividHex([r, g, b]) {
  let [h, s, l] = rgbToHsl(r, g, b);
  if (s < 0.12) return "#fff";              // near-grayscale art → keep white
  s = Math.min(0.95, Math.max(0.6, s));
  l = 0.72;                                 // bright enough for text on dark
  return rgbToHex(hslToRgb(h, s, l));
}

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  let h = 0, s = 0, l = (mx + mn) / 2;
  if (mx !== mn) {
    const d = mx - mn;
    s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    if (mx === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
  }
  return [h, s, l];
}
function hslToRgb(h, s, l) {
  if (s === 0) { const v = Math.round(l * 255); return [v, v, v]; }
  const hue = (p, q, t) => {
    if (t < 0) t += 1; if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [hue(p, q, h + 1 / 3), hue(p, q, h), hue(p, q, h - 1 / 3)]
    .map(x => Math.round(x * 255));
}
function rgbToHex([r, g, b]) {
  return "#" + [r, g, b].map(x => x.toString(16).padStart(2, "0")).join("");
}

// Normalise a title/artist for fuzzy comparison: drop "(feat…)", "[remaster]",
// edit/mix suffixes and punctuation so real matches line up.
function normStr(s) {
  return (s || "").toLowerCase()
    .replace(/[\(\[][^\)\]]*[\)\]]/g, " ")
    .replace(/\b(feat|ft|featuring|remaster(ed)?|radio edit|extended mix|original mix|deluxe|single)\b.*$/i, " ")
    .replace(/[^a-z0-9]+/g, " ").trim();
}
function artistMatches(want, got) {
  const a = normStr(want), b = normStr(got);
  if (!a || !b) return false;
  if (a === b || b.indexOf(a) >= 0 || a.indexOf(b) >= 0) return true;
  const t = a.split(" ")[0];                       // primary artist token
  return t.length >= 3 && b.split(" ").indexOf(t) >= 0;
}
function nameMatches(want, got) {
  const a = normStr(want), b = normStr(got);
  if (!a || !b) return false;
  return a === b || a.indexOf(b) >= 0 || b.indexOf(a) >= 0;
}
function bigArt(url) { return url ? url.replace("100x100bb", ART_SIZE) : ""; }

// Search iTunes and return the first result whose artist (and name) actually
// match — avoids the wrong-cover mismatches from blind top-result matching.
async function itunesSearch(term, entity, wantArtist, wantName, isAlbum) {
  try {
    const url = new URL("https://itunes.apple.com/search");
    url.search = new URLSearchParams({ term, entity, limit: "8" }).toString();
    const res = await fetch(url);
    const j = await res.json();
    const results = (j && j.results) || [];
    for (const r of results) {
      if (!r.artworkUrl100) continue;
      if (!artistMatches(wantArtist, r.artistName)) continue;
      const name = isAlbum ? r.collectionName : r.trackName;
      if (wantName && !nameMatches(wantName, name)) continue;
      return r;
    }
  } catch (e) {}
  return null;
}

// Resolve the best cover for a track. Prefer the exact album cover (matches
// what YouTube shows), then a validated song match, then Last.fm's own art
// (comes from YouTube's metadata, so it's faithful — just lower resolution).
async function resolveArt(artist, title, album, lfArt) {
  const cleanAlbum = (album || "").replace(/\s*[\(\[](feat|ft)\.?[^\)\]]*[\)\]]/i, "").trim();
  if (cleanAlbum) {
    const alb = await itunesSearch(`${artist} ${cleanAlbum}`, "album", artist, cleanAlbum, true);
    if (alb) return { art: bigArt(alb.artworkUrl100), meta: alb };
  }
  const song = await itunesSearch(`${artist} ${title}`, "song", artist, title, false);
  if (song) return { art: bigArt(song.artworkUrl100), meta: song };
  if (lfArt && !isPlaceholderArt(lfArt)) return { art: lfArt, meta: null };
  return { art: null, meta: null };
}

/* ============================================================
   Year lookup: Last.fm track.getInfo -> MusicBrainz fallback
   ============================================================ */
async function fetchYear(artist, title, album) {
  const ck = artist + "|" + title;
  if (yearCache[ck]) return yearCache[ck];
  let year = "";
  try {
    const q = encodeURIComponent(`recording:"${title}" AND artist:"${artist}"`);
    const res = await fetch(
      `https://musicbrainz.org/ws/2/recording?query=${q}&fmt=json&limit=1`);
    const j = await res.json();
    const date = j && j.recordings && j.recordings[0] && j.recordings[0]["first-release-date"];
    if (date) year = date.slice(0, 4);
  } catch (e) {}
  yearCache[ck] = year;
  return year;
}

/* ============================================================
   Screensaver
   ============================================================ */
/* ---- View transitions (crossfade) + idle grace timer ---- */
function toPlayer() {
  view = "player";
  stopFlips();
  els.screensaver.classList.remove("visible");
  els.player.classList.add("visible");
}

function toScreensaver() {
  view = "screensaver";
  currentKey = null;
  setAccent(null);
  buildMosaic();
  startFlips();
  els.player.classList.remove("visible");
  els.screensaver.classList.add("visible");
}

function scheduleIdle() {
  if (view === "screensaver" || idleTimer) return; // already idle or counting down
  idleTimer = setTimeout(() => { idleTimer = null; toScreensaver(); }, IDLE_DELAY_MS);
}
function clearIdle() {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
}

/* ============================================================
   Equalizer bars — a simulated level meter (we have no audio
   signal, the music plays elsewhere). Staggered CSS animations
   keep it smooth on old hardware; colour comes from --accent.
   ============================================================ */
function buildEq() {
  const vw = window.innerWidth || 1280;
  const count = Math.max(24, Math.min(96, Math.round(vw / 14)));
  els.eq.innerHTML = "";
  for (let i = 0; i < count; i++) {
    const b = document.createElement("div");
    b.className = "bar";
    b.style.height = (42 + Math.random() * 58).toFixed(1) + "%";   // varied peaks
    const dur = (0.5 + Math.random() * 0.95).toFixed(2) + "s";
    const delay = "-" + (Math.random() * 1.4).toFixed(2) + "s";     // desync instantly
    b.style.animationDuration = dur;
    b.style.animationDelay = delay;
    b.style.webkitAnimationDuration = dur;
    b.style.webkitAnimationDelay = delay;
    els.eq.appendChild(b);
  }
}

// Pool of cover art for the wall: your top albums, plus recent tracks.
function artPool() {
  return libraryArt.length ? libraryArt : artCache;
}
function pickArt() {
  const pool = artPool();
  return pool.length ? pool[Math.floor(Math.random() * pool.length)] : "";
}

function buildMosaic() {
  const pool = artPool();
  els.mosaic.innerHTML = "";
  if (!pool.length) return;
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 720;
  const cols = Math.max(4, Math.round(vw / 175));
  const tileSize = Math.ceil(vw / cols);
  const rows = Math.ceil(vh / tileSize) + 1;
  // Explicit column count + row height — don't rely on grid 1fr sizing (iOS 12)
  els.mosaic.style.gridTemplateColumns = "repeat(" + cols + ", 1fr)";
  els.mosaic.style.gridAutoRows = tileSize + "px";
  const count = Math.min(cols * rows, 200);
  for (let i = 0; i < count; i++) {
    const tile = document.createElement("div");
    tile.className = "tile";
    tile.style.backgroundImage = `url("${pickArt()}")`;
    els.mosaic.appendChild(tile);
  }
}

// Flip a random tile to a new cover at random intervals (only while idle)
let flipTimer = null;
function startFlips() {
  stopFlips();
  const tick = () => {
    flipRandomTile();
    flipTimer = setTimeout(tick, 600 + Math.random() * 2200);
  };
  flipTimer = setTimeout(tick, 900);
}
function stopFlips() {
  if (flipTimer) { clearTimeout(flipTimer); flipTimer = null; }
}
function flipRandomTile() {
  if (view !== "screensaver") return;
  const tiles = els.mosaic.children;
  if (!tiles.length || !artPool().length) return;
  const tile = tiles[Math.floor(Math.random() * tiles.length)];
  if (tile.classList.contains("flipping")) return;   // already mid-swap
  const art = pickArt();
  tile.classList.add("flipping");                    // squish to an edge
  setTimeout(() => {
    tile.style.backgroundImage = `url("${art}")`;    // swap cover while thin
    tile.classList.remove("flipping");               // expand back
  }, 370);
}

// Your library: top albums (reliable art) folded in with recent tracks.
// Kept in localStorage so the wall still fills if ListenBrainz is being flaky.
function wallKey() { return "np_wall_" + (cfg.user || ""); }
function loadSavedWall() {
  try {
    const a = JSON.parse(localStorage.getItem(wallKey()) || "[]");
    if (a && a.length) libraryArt = a;
  } catch (e) {}
}
// Every cover the display shows also goes on the wall (and is saved), so the
// wall builds up from what you play even when ListenBrainz history won't load.
function addToWall(art) {
  art = (art || "").replace(/\/\d+x\d+bb\.jpg$/, "/300x300bb.jpg");   // small tiles
  if (!art || libraryArt.indexOf(art) >= 0) return;
  libraryArt = [art].concat(libraryArt).slice(0, 150);
  try { localStorage.setItem(wallKey(), JSON.stringify(libraryArt)); } catch (e) {}
}
let libraryRetry = null;
async function fetchLibrary() {
  clearTimeout(libraryRetry);
  const arts = [];
  let gotListens = false;
  try {
    const s = await listenbrainz("stats/user/" + encodeURIComponent(cfg.user) +
      "/releases?count=80&range=all_time");
    const rel = (s && s.payload && s.payload.releases) || [];
    rel.forEach(r => { const a = caaArt(r); if (a) arts.push(a); });
  } catch (e) {}
  if (arts.length < 12) {       // new account / little history → use recent listens
    try {
      const l = await listenbrainz("user/" + encodeURIComponent(cfg.user) + "/listens?count=100");
      const ls = (l && l.payload && l.payload.listens) || [];
      gotListens = true;
      ls.forEach(x => { const a = caaArt((x.track_metadata || {}).mbid_mapping); if (a) arts.push(a); });
    } catch (e) {}
  }
  const uniq = arts.filter((a, i) => arts.indexOf(a) === i);
  if (uniq.length) {
    libraryArt = uniq.concat(libraryArt.filter(a => uniq.indexOf(a) < 0)).slice(0, 150);
    try { localStorage.setItem(wallKey(), JSON.stringify(libraryArt)); } catch (e) {}
    if (view === "screensaver") { buildMosaic(); startFlips(); }
  } else if (!gotListens || arts.length === 0) {
    libraryRetry = setTimeout(fetchLibrary, 2 * 60 * 1000);   // try again soon
  }
}

function tickClock() {
  const now = new Date();
  let h = now.getHours(), m = now.getMinutes();
  const hh = ((h % 12) || 12);
  els.clock.textContent = `${hh}:${String(m).padStart(2, "0")}`;
  els.date.textContent = now.toLocaleDateString(undefined,
    { weekday: "long", day: "numeric", month: "long" });
}

/* ============================================================
   Settings + fullscreen
   ============================================================ */
$("settings-btn").addEventListener("click", openSettings);
$("cfg-close").addEventListener("click", () => els.settings.classList.add("hidden"));
$("cfg-save").addEventListener("click", () => {
  cfg.user = els.cfgUser.value.trim();
  saveConfig();
  els.settings.classList.add("hidden");
  poll();
});
function openSettings() {
  els.cfgUser.value = cfg.user || "";
  els.settings.classList.remove("hidden");
}

const docEl = document.documentElement;
const canFullscreen = !!(docEl.requestFullscreen || docEl.webkitRequestFullscreen);
function toggleFullscreen() {
  if (!canFullscreen) return;                    // iOS Safari: no element FS API
  const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
  try {
    if (fsEl) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    else (docEl.requestFullscreen || docEl.webkitRequestFullscreen).call(docEl);
  } catch (e) {}
}
// Double-click the artwork/player to toggle fullscreen (desktop)
els.player.addEventListener("dblclick", toggleFullscreen);

/* ============================================================
   Boot
   ============================================================ */
// If a cover URL fails to load, fall back to the themed gradient (no broken icon)
els.art.addEventListener("error", () => {
  if (view === "player" && currentKey) setNoArt(currentKey);
});

applyLayout();
loadSavedWall();
buildEq();
toScreensaver();
tickClock();
setInterval(tickClock, 1000);
poll();
setInterval(poll, POLL_MS);

// Library art for the screensaver wall (refresh every 30 min)
fetchLibrary();
setInterval(fetchLibrary, 30 * 60 * 1000);

// Rebuild the wall on resize/orientation change while idle
let resizeTimer = null;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    buildEq();
    if (view === "screensaver") { buildMosaic(); startFlips(); }
  }, 300);
});

// Kiosk resilience: poll immediately when the tab wakes, and if polling has
// stalled for too long (network drop, browser throttling), reload the page.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) poll();
});
setInterval(() => {
  if (cfg.user && Date.now() - lastPollOk > STALL_RELOAD_MS) {
    location.reload();
  }
}, 30000);

// Live dot: faint pulse while polling is healthy, solid red if it has stalled.
// (Healthy dot + frozen art means the scrobbler went quiet — reload YT Music.)
const liveDot = $("live-dot");
function updateLiveDot() {
  const configured = !!cfg.user;
  const healthy = configured && (Date.now() - lastPollOk < 25000);
  liveDot.classList.toggle("live", healthy);
  liveDot.classList.toggle("stale", configured && !healthy);
}
updateLiveDot();
setInterval(updateLiveDot, 5000);

if (!cfg.user) openSettings();
