/**
 * extract-claude-design-video.js
 *
 * Pass 1 — Observe: measure controls bar height and animation duration.
 *
 * Pass 2 — Record at 2× resolution (2560×2000).
 *   - Controls are hidden from frame 1 via a position-based setInterval
 *     (survives document.documentElement.replaceWith).
 *   - After the animation starts, we detect its current time from the
 *     (hidden but still DOM-present) time display, compute exactly when
 *     t=0 was in the recording, and wait only as long as the animation
 *     needs to complete.
 *
 * Post-process: ffmpeg trims the raw recording to exactly one reel length
 * (-ss animStartOffset -t durationSecs) and crops to the content area.
 *
 * USAGE:
 *   node extract-claude-design-video.js <html-file-or-url> <output-name>
 */

const { chromium } = require("playwright");
const path = require("path");
const fs = require("fs");
const { execSync } = require("child_process");

const FFMPEG = (() => { try { return require("ffmpeg-static"); } catch { return "ffmpeg"; } })();

const PROBE_W = 1280;
const PROBE_H = 1000;
const REC_W   = 2560;   // 2× probe — SVG content renders at ~1080p
const REC_H   = 2000;
const BOTTOM_SAFETY_PX = 12;

// ── helpers ───────────────────────────────────────────────────────────────────

function resolveTargetUrl(inputArg) {
  if (/^https?:\/\//i.test(inputArg)) return inputArg;
  const abs = path.resolve(inputArg);
  if (!fs.existsSync(abs)) { console.error(`File not found: ${abs}`); process.exit(1); }
  return "file://" + abs;
}

// ── pass 1: observe ───────────────────────────────────────────────────────────

async function observe(page) {
  await page.waitForTimeout(2000);
  return await page.evaluate(() => {
    const TIME_RE = /\b\d+:\d{2}\b/;
    function isControlBar(el) {
      const r = el.getBoundingClientRect();
      if (r.width < 50 || r.height < 4 || r.height > 200) return false;
      if (!el.querySelector("button")) return false;
      return TIME_RE.test(el.textContent);
    }
    let controlsHeight = 0, durationSecs = 0;
    function findControls(el, depth) {
      if (depth > 12) return;
      if (isControlBar(el)) {
        controlsHeight = Math.round(el.getBoundingClientRect().height);
        for (const node of el.querySelectorAll("*")) {
          if (node.children.length > 0) continue;
          const m = (node.textContent || "").trim().match(/^(\d+):(\d{2}(?:\.\d+)?)$/);
          if (m) { const s = parseInt(m[1]) * 60 + parseFloat(m[2]); if (s > durationSecs) durationSecs = s; }
        }
        return;
      }
      for (const c of el.children) findControls(c, depth + 1);
    }
    findControls(document.body, 0);
    return { controlsHeight, durationSecs: durationSecs || 30, controlsFound: controlsHeight > 0 };
  });
}

// ── animation start detector ──────────────────────────────────────────────────
// Elements with display:none still expose textContent — so we can read the
// time display even after the position-based hider has hidden the controls.

async function waitForAnimationStart(page) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const t = await page.evaluate(() => {
      for (const el of document.querySelectorAll("*")) {
        if (el.children.length > 0) continue;
        const m = (el.textContent || "").trim().match(/^(\d+):(\d{2}(?:\.\d+)?)$/);
        if (m) {
          const s = parseInt(m[1]) * 60 + parseFloat(m[2]);
          if (s > 0 && s < 10) return s;
        }
      }
      return 0;
    });
    if (t > 0) return t;
    await page.waitForTimeout(80);
  }
  return 0; // timed out — animation start not detected
}

// ── content bounds detection ──────────────────────────────────────────────────

async function detectBounds(page) {
  return await page.evaluate(() => {
    const fo = document.querySelector("foreignObject > *");
    if (fo) {
      const r = fo.getBoundingClientRect();
      if (r.width > 10 && r.height > 10)
        return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
    }
    let best = null;
    for (const el of document.querySelectorAll("*")) {
      const r = el.getBoundingClientRect();
      if (r.width > 100 && r.height > 200 && r.width < window.innerWidth) {
        if (!best || r.width * r.height > best.w * best.h)
          best = { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
      }
    }
    return best || { x: 0, y: 0, w: window.innerWidth, h: window.innerHeight };
  });
}

// ── pass 2: record ────────────────────────────────────────────────────────────

async function record(browser, targetUrl, outDir, observed) {
  const { controlsHeight, durationSecs } = observed;
  const yThreshold = REC_H - controlsHeight - 5;

  const before = new Set(fs.readdirSync(outDir).filter((f) => f.endsWith(".webm")));

  const ctx = await browser.newContext({
    viewport: { width: REC_W, height: REC_H },
    recordVideo: { dir: outDir, size: { width: REC_W, height: REC_H } },
  });
  const page = await ctx.newPage();

  // Position-based hider — survives document.documentElement.replaceWith()
  await page.addInitScript(({ yThreshold }) => {
    setInterval(function () {
      try {
        var els = document.querySelectorAll("*");
        for (var i = 0; i < els.length; i++) {
          var r = els[i].getBoundingClientRect();
          if (r.top >= yThreshold && r.height > 0 && r.height < 300)
            els[i].style.setProperty("display", "none", "important");
        }
      } catch (e) {}
    }, 20);
  }, { yThreshold });

  const gotoStartMs = Date.now();
  console.log("Recording pass: loading page...");
  await page.goto(targetUrl, { waitUntil: "networkidle" });

  // Wait for animation to start playing; read its current time.
  // display:none elements still have readable textContent.
  const currentTimeAtDetect = await waitForAnimationStart(page);
  const detectedAtMs = Date.now();

  if (currentTimeAtDetect > 0) {
    console.log(`Animation detected at t=${currentTimeAtDetect.toFixed(2)}s`);
  } else {
    console.warn("Animation start not detected — using fallback timing.");
  }

  // Measure content bounds now that controls are hidden and content has reflowed
  const bounds = await detectBounds(page);
  console.log(`Content bounds: ${bounds.w}×${bounds.h} at (${bounds.x},${bounds.y})`);

  // Wait for the remaining duration of this animation iteration
  const remainingMs = Math.max(0, (durationSecs - currentTimeAtDetect) * 1000) + 500;
  console.log(`Waiting ${(remainingMs / 1000).toFixed(1)}s to finish reel...`);
  await page.waitForTimeout(remainingMs);

  await ctx.close();

  // ssSeconds = how far into the raw recording the animation was at t=0
  // = (moment animation was at t=0) - (recording start)
  // = (detectedAtMs - currentTimeAtDetect*1000) - gotoStartMs
  const ssSeconds = Math.max(0, (detectedAtMs - currentTimeAtDetect * 1000 - gotoStartMs) / 1000);
  console.log(`Animation starts at ${ssSeconds.toFixed(2)}s into the raw recording`);

  const after = fs.readdirSync(outDir).filter((f) => f.endsWith(".webm") && !before.has(f));
  if (!after.length) throw new Error("Playwright produced no .webm file.");
  return { rawPath: path.join(outDir, after[0]), bounds, ssSeconds, durationSecs };
}

// ── ffmpeg post-process ───────────────────────────────────────────────────────

function postProcess(rawWebm, mp4Out, { bounds, ssSeconds, durationSecs }) {
  const cropH = bounds.h - BOTTOM_SAFETY_PX;
  const crop = `crop=${bounds.w}:${cropH}:${bounds.x}:${bounds.y}`;

  console.log(
    `Encoding: trim ${ssSeconds.toFixed(2)}s–${(ssSeconds + durationSecs).toFixed(2)}s  ` +
    `crop ${bounds.w}×${cropH}`
  );

  execSync(
    `"${FFMPEG}" -y -ss ${ssSeconds.toFixed(3)} -i "${rawWebm}" -t ${durationSecs.toFixed(3)} ` +
    `-vf "${crop}" -c:v libx264 -pix_fmt yuv420p -crf 16 -preset slow ` +
    `-movflags +faststart -c:a aac "${mp4Out}"`,
    { stdio: "inherit" }
  );
}

// ── main ──────────────────────────────────────────────────────────────────────

async function main() {
  const [, , inputArg, outNameArg] = process.argv;
  if (!inputArg) {
    console.error("Usage: node extract-claude-design-video.js <html-file-or-url> <output-name>");
    process.exit(1);
  }

  const outName = outNameArg || "claude-design-video";
  const outDir = path.join(__dirname, "output");
  fs.mkdirSync(outDir, { recursive: true });
  const targetUrl = resolveTargetUrl(inputArg);

  const browser = await chromium.launch({
    args: [
      "--disable-frame-rate-limit",
      "--disable-gpu-vsync",
      "--run-all-compositor-stages-before-draw",
      "--enable-gpu-rasterization",
      "--enable-zero-copy",
    ],
  });

  // Pass 1 — observe
  console.log("Observe pass: detecting layout...");
  const probeCtx = await browser.newContext({ viewport: { width: PROBE_W, height: PROBE_H } });
  const probePage = await probeCtx.newPage();
  await probePage.goto(targetUrl, { waitUntil: "networkidle" });
  const observed = await observe(probePage);
  await probeCtx.close();

  console.log(
    `Controls: ${observed.controlsHeight}px  Duration: ${observed.durationSecs}s` +
    (observed.controlsFound ? "" : "  [WARNING: controls not detected]")
  );

  // Pass 2 — record
  const result = await record(browser, targetUrl, outDir, observed);
  await browser.close();

  const webmOut = path.join(outDir, `${outName}.webm`);
  if (result.rawPath !== webmOut) fs.renameSync(result.rawPath, webmOut);
  console.log(`Raw recording: ${webmOut}`);

  // Post-process — trim to exact reel length + crop
  const mp4Out = path.join(outDir, `${outName}.mp4`);
  try {
    postProcess(webmOut, mp4Out, result);
    console.log(`Final video:   ${mp4Out}`);
  } catch (e) {
    console.warn("ffmpeg failed:", e.message);
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
