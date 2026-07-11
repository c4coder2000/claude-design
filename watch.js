/**
 * watch.js
 *
 * Watches the Windows Downloads folder for newly-downloaded reel HTML
 * exports (Claude Design "Export HTML" files) and automatically runs
 * extract-claude-design-video.js on each one. Finished MP4s land in
 * output/ a few seconds later — no manual command, no button click.
 *
 * Usage:
 *   node watch.js
 *
 * Leave this running in a terminal (minimized is fine). Ctrl+C to stop.
 */

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const os = require("os");

const WATCH_DIR = path.join(os.homedir(), "Downloads");
const SCRIPT = path.join(__dirname, "extract-claude-design-video.js");
const OUT_DIR = path.join(__dirname, "output");

// How long a file's size must stay unchanged before we treat the download
// as finished (guards against processing a half-written file).
const STABLE_CHECKS = 3;
const STABLE_INTERVAL_MS = 700;

// fs.watch on Windows can silently stop delivering events after the
// directory handle has been open a long time (known Node/Windows flakiness).
// Polling the directory listing is slower to notice a new file but never
// goes deaf, so it's the primary detection mechanism; fs.watch is kept only
// as a fast-path nudge.
const POLL_INTERVAL_MS = 3000;

// abs path -> mtimeMs of the version already queued/processed. Keyed by
// mtime (not just presence) so a re-download that overwrites the same
// filename — same path, new content — is detected as a new version instead
// of being silently ignored forever.
const lastSeenMtime = new Map();
let queue = Promise.resolve(); // serialize processing — one recording at a time

function isReelHtml(filePath) {
  return /\.html?$/i.test(filePath);
}

function mtimeOf(filePath) {
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return null;
  }
}

async function waitUntilStable(filePath) {
  let lastSize = -1;
  let stableCount = 0;
  while (stableCount < STABLE_CHECKS) {
    await new Promise((r) => setTimeout(r, STABLE_INTERVAL_MS));
    let size;
    try {
      size = fs.statSync(filePath).size;
    } catch {
      return false; // file vanished (e.g. renamed/removed) — bail
    }
    if (size === lastSize && size > 0) {
      stableCount++;
    } else {
      stableCount = 0;
      lastSize = size;
    }
  }
  return true;
}

function outNameFor(filePath) {
  const base = path.basename(filePath, path.extname(filePath));
  const safe = base.replace(/[^a-z0-9_-]+/gi, "-").replace(/^-+|-+$/g, "");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return `${safe || "reel"}-${stamp}`;
}

function runExtract(filePath) {
  return new Promise((resolve) => {
    const outName = outNameFor(filePath);
    console.log(`\n[watch] Processing: ${filePath}`);
    console.log(`[watch] Output name: ${outName}`);

    const child = spawn(process.execPath, [SCRIPT, filePath, outName], {
      cwd: __dirname,
      stdio: "inherit",
    });

    child.on("exit", (code) => {
      if (code === 0) {
        console.log(`[watch] Done: output/${outName}.mp4`);
      } else {
        console.error(`[watch] extract-claude-design-video.js exited with code ${code}`);
      }
      resolve();
    });

    child.on("error", (err) => {
      console.error("[watch] Failed to start extract script:", err);
      resolve();
    });
  });
}

function handleNewFile(filePath) {
  const abs = path.resolve(filePath);
  const mtime = mtimeOf(abs);
  if (mtime == null) return; // vanished between listing and stat

  const prev = lastSeenMtime.get(abs);
  if (prev !== undefined && mtime <= prev) return; // this exact version already handled
  lastSeenMtime.set(abs, mtime); // mark immediately so concurrent polls don't double-queue

  queue = queue.then(async () => {
    if (!fs.existsSync(abs)) return;
    const stable = await waitUntilStable(abs);
    if (!stable || !fs.existsSync(abs)) {
      console.warn(`[watch] Skipping (never stabilized): ${abs}`);
      return;
    }
    // File may have been touched further during the stabilization wait —
    // record the final mtime so we don't miss a subsequent overwrite.
    const finalMtime = mtimeOf(abs);
    if (finalMtime != null) lastSeenMtime.set(abs, finalMtime);
    await runExtract(abs);
  });
}

function scanOnce() {
  let entries;
  try {
    entries = fs.readdirSync(WATCH_DIR);
  } catch {
    return; // folder momentarily unavailable — try again next tick
  }
  for (const filename of entries) {
    if (!isReelHtml(filename)) continue;
    const full = path.join(WATCH_DIR, filename);
    handleNewFile(full);
  }
}

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  if (!fs.existsSync(WATCH_DIR)) {
    console.error(`Watch folder not found: ${WATCH_DIR}`);
    process.exit(1);
  }

  console.log(`[watch] Watching for new HTML exports in: ${WATCH_DIR}`);
  console.log(`[watch] Finished videos will appear in: ${OUT_DIR}`);
  console.log(`[watch] Press Ctrl+C to stop.\n`);

  // Baseline anything already sitting in Downloads at startup by its current
  // mtime — so we don't reprocess old files immediately, but a later
  // overwrite (re-download to the same filename) still bumps mtime past the
  // baseline and gets picked up.
  try {
    for (const filename of fs.readdirSync(WATCH_DIR)) {
      if (!isReelHtml(filename)) continue;
      const abs = path.resolve(path.join(WATCH_DIR, filename));
      const mtime = mtimeOf(abs);
      if (mtime != null) lastSeenMtime.set(abs, mtime);
    }
  } catch {}

  // Primary detection: poll. Immune to fs.watch's tendency to silently stop
  // delivering events after long uptimes on Windows.
  setInterval(scanOnce, POLL_INTERVAL_MS);

  // Fast-path nudge: react immediately when fs.watch does fire.
  try {
    const watcher = fs.watch(WATCH_DIR, { persistent: true }, (eventType, filename) => {
      if (!filename) return;
      if (!isReelHtml(filename)) return;
      const full = path.join(WATCH_DIR, filename);
      if (!fs.existsSync(full)) return; // e.g. rename-away / delete event
      handleNewFile(full);
    });
    watcher.on("error", (err) => {
      console.warn("[watch] fs.watch error (continuing on polling only):", err.message);
    });
  } catch (err) {
    console.warn("[watch] fs.watch unavailable (continuing on polling only):", err.message);
  }
}

main();
