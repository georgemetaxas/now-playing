# Now Playing 🎵

A full-screen "now playing" display for whatever you're listening to on **YouTube Music**, designed to run on a standalone screen. Shows full-bleed cover art, the track / artist / year, a **music-video mode** toggle, and a clock **screensaver** when nothing's playing.

It's a pure static site — no backend — so it hosts free on GitHub Pages and works on any device.

## How it knows what you're playing

YouTube Music has no official now-playing API, so this app reads your **ListenBrainz** feed (free, open, no API key):

1. Create a free [ListenBrainz](https://listenbrainz.org) account.
2. Install the free **Web Scrobbler** browser extension ([Chrome/Edge/Brave](https://chromewebstore.google.com/detail/web-scrobbler/hhinaapppaileiechjoiifaancjggfjm) · [Firefox](https://addons.mozilla.org/en-US/firefox/addon/web-scrobbler/)) on any browser where you play YouTube Music. It detects YT Music playback and reports it in real time. In Web Scrobbler → Accounts, enable **ListenBrainz** and paste your user token (listenbrainz.org → Settings).
3. Open this app, hit ⚙ **Settings**, and enter your ListenBrainz username (or open the page with `?user=yourname`).

The app polls ListenBrainz every 10s and reflects your current track on any device showing the page.

## Features

- **Full-bleed cover art** (high-res via iTunes artwork lookup, falls back to Cover Art Archive)
- **Art ↔ Video** toggle — video mode embeds the matching YouTube result (no API key needed)
- **Year** from iTunes, falling back to MusicBrainz
- **Screensaver** — big clock + date over an animated mosaic of your recent cover art
- **Fullscreen** button for kiosk/standalone displays

## Run locally

Any static server works:

```bash
python3 -m http.server 8000
# open http://localhost:8000
```

## Deploy to GitHub Pages

1. Push this folder to a GitHub repo.
2. Repo **Settings → Pages → Source: Deploy from branch → `main` / root**.
3. Your display lives at `https://<you>.github.io/<repo>/`.

Settings (username/API key/mode) are stored in each device's `localStorage`.
