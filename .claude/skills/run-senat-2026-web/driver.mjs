// Drives the Astro dev server: home page -> click district 33 on the inline SVG
// map -> district detail page, screenshotting both.
//
//   node .claude/skills/run-senat-2026-web/driver.mjs
//
// Exits 0 on success, 1 on the first failed assertion. Takes ~40s.
//
// Env:
//   KEEP_OPEN=1     leave the dev server running after the run
//   HEADED=1        run Chromium headed
//   DEBUG=1         stream the dev server's own output
//   PORT=4399       use a different port (4321 is the default)
//   PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH   pin a specific Chromium (mirrors
//                                         playwright.config.ts); otherwise
//                                         resolveExecutablePath() picks one

import { chromium } from "@playwright/test";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SKILL_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SKILL_DIR, "../../..");
const SHOTS = path.join(SKILL_DIR, "screenshots");
const HOME = process.env.HOME ?? "";

// Override with PORT= to drive a second server while a dev server you are
// looking at keeps 4321.
const PORT = Number(process.env.PORT) || 4321;
const BASE = `http://localhost:${PORT}/project-senat/`;

// District 33 = Děčín — a small district that exercises every card feature:
// 3 candidates, 3 party logos, one "Podepsal deklaraci" badge, two
// "Zapojit se do kampaně" buttons.
const DISTRICT_ID = "33";
const DISTRICT_SLUG = "decin";
const DISTRICT_NAME = "Děčín";

const EXPECTED_DISTRICTS = 27;

// --- helpers ---------------------------------------------------------------

const log = (...a) => console.log("›", ...a);
const fail = (msg) => {
  throw new Error(msg);
};

function check(cond, msg) {
  if (!cond) fail(msg);
  log(`ok: ${msg}`);
}

// --- browser resolution ---------------------------------------------------
//
// On a normal dev machine this is all a no-op: `chromium.launch()` finds the
// browser that `playwright install` put in the default cache.
//
// In the Linux sandbox two things are different, and both are handled here so
// the skill runs unattended:
//   1. Playwright 1.49's pinned Chromium (revision 1148 / M131) crashes on
//      startup on Ubuntu 26.04 (SIGILL for even `chrome --version`). Any build
//      from M133 on is fine, so we pick the newest revision in the cache rather
//      than the pinned one.
//   2. There is no root, so Chromium's system libraries and fonts live in an
//      unpacked prefix at ~/pw-libs instead of /usr. Without the font path
//      every text node lays out at zero height — locators report "element is
//      not visible" and innerText comes back empty, which looks like a selector
//      bug but is not.

function resolveExecutablePath() {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }
  if (process.platform !== "linux") return undefined; // let Playwright decide

  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(HOME, ".cache/ms-playwright");
  const revisions = (fs.existsSync(cache) ? fs.readdirSync(cache) : [])
    .map((d) => /^chromium-(\d+)$/.exec(d))
    .filter(Boolean)
    .map((m) => Number(m[1]))
    .sort((a, b) => b - a);

  for (const rev of revisions) {
    const exe = path.join(cache, `chromium-${rev}`, "chrome-linux", "chrome");
    // 1148 is Playwright 1.49's pinned build and does not run here — see above.
    if (rev > 1148 && fs.existsSync(exe)) return exe;
  }
  return undefined;
}

function browserEnv() {
  const prefix = path.join(HOME, "pw-libs");
  if (process.platform !== "linux" || !fs.existsSync(prefix)) return process.env;

  const libs = [
    path.join(prefix, "usr/lib/aarch64-linux-gnu"),
    path.join(prefix, "usr/lib/x86_64-linux-gnu"),
    path.join(prefix, "lib/aarch64-linux-gnu"),
    path.join(prefix, "lib/x86_64-linux-gnu"),
  ].filter((p) => fs.existsSync(p));

  return {
    ...process.env,
    LD_LIBRARY_PATH: [...libs, process.env.LD_LIBRARY_PATH].filter(Boolean).join(":"),
    FONTCONFIG_FILE: process.env.FONTCONFIG_FILE ?? path.join(prefix, "fonts.conf"),
  };
}

function nodeEnv() {
  const bin = path.join(HOME, "node24/bin");
  if (!fs.existsSync(bin)) return process.env;
  return { ...process.env, PATH: `${bin}:${process.env.PATH}` };
}

async function waitForServer(url, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  fail(`dev server did not answer ${url} within ${timeoutMs}ms`);
}

// --- dev server ------------------------------------------------------------

function startDevServer() {
  log("starting `pnpm dev`…");
  const child = spawn("pnpm", ["dev", "--host", "0.0.0.0", "--port", String(PORT)], {
    cwd: REPO_ROOT,
    // Own process group: `pnpm` does not forward SIGTERM to the `astro` child it
    // spawns, so killing only `pnpm` leaves the server holding port 4321 and
    // this script never exits. stopDevServer() signals the whole group.
    detached: true,
    // node24 is required: the repo's .ts CLI/tooling needs Node's type stripping.
    // In the sandbox it is unpacked at ~/node24; elsewhere the PATH already has it.
    env: nodeEnv(),
    stdio: ["ignore", "pipe", "pipe"],
  });

  const tail = [];
  const keep = (buf) => {
    const s = buf.toString();
    tail.push(s);
    if (tail.length > 50) tail.shift();
    if (process.env.DEBUG) process.stderr.write(s);
  };
  child.stdout.on("data", keep);
  child.stderr.on("data", keep);

  child.on("exit", (code) => {
    if (code !== 0 && code !== null) {
      console.error("--- dev server output ---\n" + tail.join(""));
    }
  });

  return child;
}

function stopDevServer(child) {
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    // already gone
  }
}

// --- the run ---------------------------------------------------------------

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true });

  const server = startDevServer();
  let browser;
  try {
    await waitForServer(BASE);
    log(`dev server up at ${BASE}`);

    const executablePath = resolveExecutablePath();
    if (executablePath) log(`browser: ${executablePath}`);
    browser = await chromium.launch({
      headless: !process.env.HEADED,
      env: browserEnv(),
      ...(executablePath ? { executablePath } : {}),
    });
    log(`chromium ${browser.version()}`);
    const page = await browser.newPage({ viewport: { width: 1280, height: 1400 } });

    // The Astro dev toolbar floats over the middle of the page and covered part
    // of the district legend in the first screenshots taken here. Hide it so the
    // shots show only the app.
    await page.addInitScript(() => {
      const hide = () => {
        const style = document.createElement("style");
        style.textContent = "astro-dev-toolbar { display: none !important }";
        document.head.appendChild(style);
      };
      if (document.head) hide();
      else document.addEventListener("DOMContentLoaded", hide);
    });

    // The header logo is hot-linked from milionchvilek.cz. Behind the sandbox's
    // MITM proxy it fails with ERR_CERT_AUTHORITY_INVALID, and offline it fails
    // outright — neither is an app bug, so third-party resource failures are
    // warnings and only same-origin/script errors fail the run.
    const errors = [];
    const warnings = [];
    const isThirdParty = (url) => !!url && !url.includes(`localhost:${PORT}`);

    page.on("console", (m) => {
      if (m.type() !== "error") return;
      const from = m.location()?.url;
      if (/Failed to load resource/.test(m.text()) && isThirdParty(from)) {
        warnings.push(`${m.text()} — ${from}`);
      } else {
        errors.push(m.text());
      }
    });
    page.on("pageerror", (e) => errors.push(String(e)));

    // ---- home page ----
    log("loading home page");
    await page.goto(BASE, { waitUntil: "networkidle" });

    const paths = page.locator("[data-district-id]");
    check(
      (await paths.count()) === EXPECTED_DISTRICTS,
      `inline SVG map has ${EXPECTED_DISTRICTS} data-district-id paths`,
    );

    const legend = page.locator('a[href*="/obvody/"]');
    check(
      (await legend.count()) >= EXPECTED_DISTRICTS,
      `legend lists ${EXPECTED_DISTRICTS} district links`,
    );

    // CzechMap.astro adds .s-active after a random delay of up to 1000ms, so this
    // doubles as proof the client script ran and wired up the click handlers.
    const target = page.locator(`[data-district-id="${DISTRICT_ID}"]`);
    await target.waitFor({ state: "visible" });
    await page.waitForFunction(
      (id) => document.querySelector(`[data-district-id="${id}"]`)?.classList.contains("s-active"),
      DISTRICT_ID,
      { timeout: 5000 },
    );
    check(true, "map path became .s-active (client script hydrated)");

    check(
      (await target.getAttribute("aria-label"))?.includes(DISTRICT_NAME) === true,
      `district ${DISTRICT_ID} aria-label names ${DISTRICT_NAME}`,
    );

    // Hover popover — only the 27 active districts get one; the ~94 grey
    // background paths carry no data-district-id and must stay inert.
    const popover = page.locator("#district-popover");
    check(await popover.isHidden(), "district popover starts hidden");

    await target.hover();
    await popover.waitFor({ state: "visible" });
    const popoverText = (await popover.innerText()).replace(/\s+/g, " ").trim();
    check(
      popoverText.includes(DISTRICT_ID) && popoverText.includes(DISTRICT_NAME),
      `hover popover reads "${popoverText}"`,
    );

    // Containment, not just visibility: the popover first shipped clipped by the
    // map wrapper's overflow-hidden. Playwright still called it "visible" — it
    // had a bounding box — and only the screenshot showed it was not painted.
    const popBox = await popover.boundingBox();
    const mapBox = await page.locator("#map-wrap").boundingBox();
    check(
      popBox.y >= mapBox.y - 1 &&
        popBox.y + popBox.height <= mapBox.y + mapBox.height + 1 &&
        popBox.x >= mapBox.x - 1 &&
        popBox.x + popBox.width <= mapBox.x + mapBox.width + 1,
      "popover sits inside the map wrapper (not clipped)",
    );

    await page.screenshot({ path: path.join(SHOTS, "01-home.png"), fullPage: true });
    log("saved 01-home.png");

    // A grey, non-district part of the map must not trigger the popover.
    await page.mouse.move(5, 5);
    await popover.waitFor({ state: "hidden" });
    check(true, "popover hides when the cursor leaves the district");

    // ---- click through the map ----
    log(`clicking district ${DISTRICT_ID} on the map`);
    await Promise.all([page.waitForURL(`**/obvody/${DISTRICT_SLUG}/`), target.click()]);

    // ---- district page ----
    check(
      page.url().endsWith(`/obvody/${DISTRICT_SLUG}/`),
      `navigated to /obvody/${DISTRICT_SLUG}/`,
    );

    const h1 = await page.locator("h1").first().innerText();
    check(h1.trim() === DISTRICT_NAME, `h1 reads "${DISTRICT_NAME}" (got "${h1.trim()}")`);

    const countLine = await page
      .getByText(/kandidát/)
      .first()
      .innerText();
    log(`candidate count line: "${countLine.trim()}"`);

    const cards = page.locator("div.border-blue-900");
    const cardCount = await cards.count();
    check(cardCount > 0, `district page rendered ${cardCount} candidate cards`);

    // formatCzechName() output: "Firstname Surname", never the raw CSV
    // "Surname Firstname Titles" order.
    const firstName = (
      await cards.first().locator("span.font-semibold").first().innerText()
    ).trim();
    log(`first candidate as rendered: "${firstName}"`);

    const declarations = await page.getByText(/Podepsals?a? deklaraci/).count();
    log(`declaration buttons: ${declarations}`);

    const joinButtons = await page.getByRole("link", { name: "Zapojit se do kampaně" }).count();
    log(`"Zapojit se do kampaně" buttons: ${joinButtons}`);

    // Party logos were dropped in favour of the plain party name.
    check((await page.locator('img[src*="/logos/"]').count()) === 0, "no party logo images remain");

    const mediaButtons = page.getByRole("link", { name: /^Média \d+$/ });
    log(`"Média N" buttons: ${await mediaButtons.count()}`);

    const declaration = page.getByRole("link", { name: /Podepsals?a? deklaraci/ });
    check((await declaration.count()) > 0, "declaration button present");
    check(
      ((await declaration.first().getAttribute("href")) ?? "").endsWith(".pdf"),
      "declaration button links to the PDF",
    );

    await page.screenshot({ path: path.join(SHOTS, "02-district.png"), fullPage: true });
    log("saved 02-district.png");

    // ---- warning triangle -> modal ----
    const triangles = page.locator("button.js-warning");
    const triangleCount = await triangles.count();
    log(`warning triangles: ${triangleCount}`);
    if (triangleCount > 0) {
      const dialog = page.locator("dialog#warning-dialog");
      check(await dialog.isHidden(), "warning dialog starts closed");
      await triangles.first().click();
      await dialog.waitFor({ state: "visible" });
      check(true, "clicking the triangle opens the warning dialog");
      await page.screenshot({ path: path.join(SHOTS, "03-warning.png"), fullPage: false });
      log("saved 03-warning.png");
      await page.getByRole("button", { name: "Zavřít" }).click();
      await dialog.waitFor({ state: "hidden" });
      check(true, "the dialog closes again");
    }

    // ---- back to the overview ----
    await page
      .getByRole("link", { name: /Přehled obvodů/ })
      .first()
      .click();
    await page.waitForURL((u) => u.pathname.replace(/\/$/, "").endsWith("/project-senat"));
    check(true, "back link returned to the overview");

    if (warnings.length) {
      log(`${warnings.length} third-party resource failure(s), ignored:`);
      for (const w of new Set(warnings)) log("    " + w);
    }

    if (errors.length) {
      console.error("--- browser console errors ---");
      for (const e of errors) console.error("  " + e);
      fail(`${errors.length} browser console error(s)`);
    }
    check(true, "no first-party browser console errors");

    log(`\nscreenshots in ${SHOTS} — LOOK AT THEM, do not just trust the assertions.`);
  } finally {
    if (browser) await browser.close();
    if (process.env.KEEP_OPEN) {
      log(`KEEP_OPEN=1 — dev server still serving ${BASE} (pid ${server.pid})`);
      server.unref();
    } else {
      stopDevServer(server);
    }
  }
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error("\nFAILED:", err.message);
    process.exit(1);
  },
);
