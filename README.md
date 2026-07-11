# reel-export

Turns a Claude Design "Export HTML" file (or any URL with the same animated
export markup) into a cropped, trimmed MP4 — either on demand or automatically
by watching your Downloads folder.

- `extract-claude-design-video.js` — records one HTML export to MP4.
- `watch.js` — watches the Windows Downloads folder and runs the extractor on
  every new export automatically. This script assumes a local Windows
  filesystem (`%USERPROFILE%\Downloads`), so it's only meant for the local
  (non-Docker) setup below.

## Requirements

- [ffmpeg-static](https://www.npmjs.com/package/ffmpeg-static) and
  [Playwright](https://playwright.dev/) (installed as npm dependencies —
  Playwright also needs a Chromium browser binary, see setup below).

## Option 1: Local Node.js setup

```bash
npm install
npx playwright install chromium
```

Convert a single file:

```bash
node extract-claude-design-video.js path/to/export.html my-video
# -> output/my-video.mp4
```

Or run against a URL:

```bash
node extract-claude-design-video.js https://example.com/export my-video
```

Auto-process every export dropped into Downloads:

```bash
node watch.js
```

Leave it running in a terminal; finished MP4s appear in `output/`.

## Option 2: Docker

Build the image:

```bash
docker build -t reel-export .
```

Run it against an HTML file on your machine (mount the folder containing the
file, and mount `output/` to get the result back):

```bash
docker run --rm \
  -v "$(pwd)/output:/app/output" \
  -v "$(pwd)/samples:/app/samples" \
  reel-export /app/samples/export.html my-video
```

Or run it against a URL directly (no input volume needed):

```bash
docker run --rm -v "$(pwd)/output:/app/output" \
  reel-export https://example.com/export my-video
```

The finished MP4 lands in `./output/my-video.mp4` on the host.

> `watch.js` isn't wired up for Docker — it watches a Windows-specific
> Downloads path — so use the local Node.js setup for the auto-watch
> workflow, and Docker for one-off/CI-style conversions.
