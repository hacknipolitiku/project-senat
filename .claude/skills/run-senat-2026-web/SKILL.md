---
name: run-senat-2026-web
description: Build, run, and drive senat-2026-web. Use when asked to start the site, run its tests, build it, take a screenshot of a page, or interact with the running app.
---

An Astro static site (Czech Senate elections 2026). To see it actually working, run
`node .claude/skills/run-senat-2026-web/driver.mjs` — it starts the dev server, drives
headless Chromium through home → district page, and writes screenshots. Most of this
repo's logic is pure functions in `src/lib`, so the unit and CLI layers below prove as
much as the browser layer does; run the cheap ones first.

## Prerequisites

Node 24 — the CLI runs `.ts` files directly via Node's type stripping, so an older Node
fails with a syntax error, not a nice message.

```bash
node --version   # must be v24.x
```

In the sandbox Node 24 is unpacked at `~/node24` and put on PATH by the single line in
`/etc/sandbox-persistent.sh`. That lives in the sandbox's own filesystem, not the mounted
repo: it survives a restart, a recreate wipes it. If `node --version` is not 24.x,
reinstall from the `.tar.gz` build (there is no `xz` here) and re-add
`export PATH="$HOME/node24/bin:$PATH"`. Never add a shell-completion script to that file —
it is sourced before every Bash call and will break the Bash tool entirely.

## Setup

```bash
pnpm install
```

### Browser (only needed for the driver / e2e)

On a normal machine `pnpm exec playwright install chromium` is the whole story.

In the sandbox there is no root, so the browser needs two extra pieces. Both already exist
at the paths below — check before rebuilding them.

```bash
ls ~/.cache/ms-playwright/   # want a chromium-<rev> with rev > 1148
ls ~/pw-libs/fonts.conf      # want this to exist
```

1. **A Chromium newer than Playwright 1.49's pinned build.** Revision 1148 (M131) crashes
   on this host — see Gotchas. Any build from M133 on works:

   ```bash
   npx -y playwright-core@latest install chromium
   # exits non-zero on the host-requirements check; the download still succeeded
   ```

2. **System libs + fonts, unpacked without root** into `~/pw-libs`:

   ```bash
   mkdir -p /tmp/debs && cd /tmp/debs
   PKGS="fonts-liberation fonts-dejavu-core libasound2t64 libatk-bridge2.0-0t64 \
   libatk1.0-0t64 libatspi2.0-0t64 libcairo2 libcups2t64 libdbus-1-3 libdrm2 libegl1 \
   libgbm1 libglib2.0-0t64 libgtk-3-0t64 libnspr4 libnss3 libpango-1.0-0 libx11-6 \
   libx11-xcb1 libxcb1 libxcomposite1 libxdamage1 libxext6 libxfixes3 libxrandr2 \
   libxshmfence1 libxkbcommon0"
   apt-get install --print-uris -y --no-install-recommends -o Debug::NoLocking=1 $PKGS \
     | grep -oE "'[^']+\.deb'" | tr -d "'" | grep -v systemd > urls.txt
   xargs -P 8 -n 1 curl -sSL -O < urls.txt
   for d in *.deb; do dpkg -x "$d" ~/pw-libs; done

   cat > ~/pw-libs/fonts.conf <<EOF
   <?xml version="1.0"?>
   <!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
   <fontconfig>
     <dir>$HOME/pw-libs/usr/share/fonts</dir>
     <cachedir>$HOME/.cache/fontconfig</cachedir>
     <include ignore_missing="yes">$HOME/pw-libs/etc/fonts/conf.d</include>
   </fontconfig>
   EOF
   ```

   `apt-get download` and `--print-uris` both work as a normal user; only `apt-get install`
   needs root, and `sudo` is blocked by the permission layer here. `dpkg -x` on the two
   `libheif*` packages fails — ignore it, Chromium does not need them.

   The driver picks all of this up on its own (`resolveExecutablePath()` / `browserEnv()`).
   Nothing needs to be exported for it. `pnpm test:e2e` does need it exported — see Test.

## Build

```bash
pnpm run build         # → dist/, reads the committed data/candidates.json
pnpm run build:all     # data:prepare + build, if the CSV changed
```

## Run (agent path)

```bash
node .claude/skills/run-senat-2026-web/driver.mjs
```

~40s. Starts `pnpm dev` on port 4321, drives it, tears the server down, exits 0 on success
and 1 on the first failed assertion. It asserts:

- the home page inlines the SVG map with 27 `data-district-id` paths and ≥27 legend links
- the client script hydrated (a map path gains `.s-active`)
- hovering district 33 opens the popover reading "33 Děčín", it sits **inside** the map
  wrapper (not clipped), and it hides again when the cursor leaves
- clicking district 33 on the map navigates to `/obvody/decin/`
- the district page renders `h1` "Děčín" and its candidate cards
- no party logo images remain (logos were dropped in favour of the party name)
- the declaration badge is present and points at the PDF
- clicking a warning triangle opens `dialog#warning-dialog`, and "Zavřít" closes it
- no first-party console errors

and logs (without asserting) the candidate-count line, the first candidate's rendered name,
and the declaration / join-button / "Média N" / warning-triangle counts — the numbers that
change when the data changes.

Screenshots → `.claude/skills/run-senat-2026-web/screenshots/` (`01-home.png`,
`02-district.png` full-page, `03-warning.png` viewport). **Read them.** The assertions cannot
see layout, and this has bitten twice here: the run that first went green still had the Astro
dev toolbar sitting on top of the district legend, and the map popover shipped clipped by the
wrapper's `overflow-hidden` while Playwright happily called it "visible" (it had a bounding
box). Both were caught only by looking. The popover now has a containment assertion; the
general lesson stands.

| env var                               | effect                                                                |
| ------------------------------------- | --------------------------------------------------------------------- |
| `KEEP_OPEN=1`                         | leave the dev server up at `http://localhost:4321/project-senat/`     |
| `HEADED=1`                            | run Chromium headed                                                   |
| `DEBUG=1`                             | stream the dev server's own output                                    |
| `PORT=4399`                           | use another port, e.g. while a dev server you are watching holds 4321 |
| `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` | pin a specific Chromium                                               |

To drive a different district, change `DISTRICT_ID` / `DISTRICT_SLUG` / `DISTRICT_NAME` at
the top of the driver — 33/decin was picked because it is small and still exercises every
card feature (logos, a declaration badge, join buttons).

## Run (human path)

```bash
pnpm dev     # → http://localhost:4321/project-senat/ — ctrl-C to stop
```

Note the `/project-senat/` base path; a bare `http://localhost:4321/` 404s.

## Test

Cheapest and most informative first — most of the logic under test is pure.

```bash
pnpm run test:unit          # node --test src/lib/*.test.ts — 13 tests, ~90ms, no deps, no network
pnpm cli data:preprocess    # → "Wrote 116 candidates → data/candidates.json"; idempotent
pnpm run test:e2e           # playwright, needs the browser setup above
```

`data:preprocess` rewrites a committed file, so `git diff data/candidates.json` after it is
the actual check — it should be empty unless `data-raw/` changed.

`test:e2e` needs the sandbox browser env exported (the driver does this internally, the
Playwright runner cannot):

```bash
export LD_LIBRARY_PATH="$HOME/pw-libs/usr/lib/aarch64-linux-gnu:$HOME/pw-libs/lib/aarch64-linux-gnu"
export FONTCONFIG_FILE="$HOME/pw-libs/fonts.conf"
export PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH="$(ls -d ~/.cache/ms-playwright/chromium-1[2-9]* | tail -1)/chrome-linux/chrome"
pnpm run test:e2e
```

Two known failures, both pre-existing and unrelated to the browser setup:

- **`webServer` times out after 120s.** `playwright.config.ts` runs
  `pnpm run preview -- --port 4322`; pnpm swallows the `--`, so astro never sees the flag and
  serves 4321 while Playwright waits on 4322. Dropping the `--` fixes it. Until then, start
  `pnpm run preview --port 4322` yourself first — `reuseExistingServer` is on outside CI, so
  the runner will attach to it.
- **`district.spec.ts:11` fails.** It asserts Cheb lists "Sedláček", who is no longer in
  `data/candidates.json` at all (Cheb is now Černá / Keblúšek / Plevný / Tsoukernik), and
  `#1`, which the card no longer renders. Stale test, not a regression. The other 10 pass.

## Gotchas

- **Playwright 1.49's own Chromium does not run on this host.** Revision 1148 (M131) dies
  with SIGILL on `chrome --version` under Ubuntu 26.04 / glibc 2.43; the headless shell
  segfaults. M133 and M151 are both fine. `resolveExecutablePath()` therefore skips 1148 and
  takes the newest revision in the cache.
- **No fonts ⇒ everything looks like a selector bug.** Without `FONTCONFIG_FILE`, Chromium
  lays every text node out at zero height: `innerText` returns `""`, `boundingBox()` comes
  back with `height: 0`, and every locator times out with "element is not visible". The page
  is fine; there is just nothing to lay out. This costs an hour if you chase it as a selector
  problem.
- **`pnpm` does not forward SIGTERM to `astro`.** Killing the `pnpm dev` pid leaves the
  server holding 4321 and the script hanging forever. The driver spawns it `detached` and
  signals the whole process group.
- **Do not `pkill -f 'astro preview'`.** The pattern matches the agent's own command line and
  kills the shell (exit 144). Kill by pid from `ps -eo pid,args`, or by port listener.
- **The header logo is hot-linked from `milionchvilek.cz`** and fails behind the sandbox
  proxy with `ERR_CERT_AUTHORITY_INVALID` — one console error per page load, and a broken
  image in every screenshot. The driver reports third-party resource failures as warnings so
  they cannot mask a real error.
- **`playwright install` exits 0 even when every download 403s.** Read its output, not its
  exit code. (`playwright.download.prss.microsoft.com` is allowed in this sandbox now, so
  plain installs work; the old `PLAYWRIGHT_DOWNLOAD_HOST=https://cdn.playwright.dev`
  workaround is no longer needed.)
- **`pnpm install` will not fix a platform mismatch.** If `node_modules` was populated on
  macOS, both `pnpm install` and `pnpm install --force` report "Already up to date" while
  the darwin binaries stay in place. Only `rm -rf node_modules && pnpm install` fixes it.

## Troubleshooting

- **`Cannot find module @rollup/rollup-linux-arm64-gnu`**: darwin `node_modules`.
  `rm -rf node_modules && pnpm install`.
- **`SyntaxError` from `src/bin/cli.ts`**: Node is older than 24. See Prerequisites.
- **`chrome: error while loading shared libraries: libglib-2.0.so.0`**: `~/pw-libs` is
  missing or `LD_LIBRARY_PATH` is not set. Rebuild it per Setup.
- **Chromium exits with signal 4 (SIGILL) or 11 (SIGSEGV) on `--version`**: you are on
  revision 1148. Use a newer one.
- **Every locator "not visible", `innerText` empty**: fonts. Set `FONTCONFIG_FILE`.
- **`Timed out waiting 120000ms from config.webServer`**: the `--` bug in
  `playwright.config.ts`. See Test.
