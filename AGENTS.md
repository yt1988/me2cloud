# AGENTS.md

For anyone, human or AI agent, who maintains this repository. The README is for visitors and self-hosters; this file is
for working on the code. The operations notes for 1ms.dog itself (accounts, the server, other tools) are in the private
repository 1ms-shell.

## What this is

Me2Cloud (https://m2c.1ms.dog) measures latency, jitter and timeout rate from the visitor's own browser to 392 regions of
22 cloud providers. It is a static site served by a Cloudflare Worker with static assets:

- `src/page.html`: the page, including the app code, the styles and the endpoint registry (the `ENDPOINTS` block).
- `src/egress.js`: the exit verdict the page shows (direct or proxied), a copy of 1ms.dog's `src/egress.js`;
  `scripts/build.mjs` fills it into the page's `EGRESS` block. Copy the shell's file again rather than editing rules
  here, and keep its `vendored from … VERSION` line at the top.
- `src/i18n/*.mjs`: the text, in 10 languages (en, zh-CN, zh-TW, ja, ko, es, fr, de, pt, ru). Missing keys fall back to `en.mjs`.
- `scripts/build.mjs`: builds `public/` from those: one page per language, a landing page per provider and language,
  `app.<hash>.js`, `assets/app.<hash>.css`, one `assets/l.<lang>.<hash>.js` of texts per language, `endpoints.json`,
  proxy rule sets, the sitemap and `_headers`.
- `src/worker.js`: sees only paths that are not files in `public/`. It serves the command-line version
  ([vps2cloud](https://github.com/yt1988/vps2cloud)): its installers (`/i`, `/i.ps1`), its release files (`/dl/…`),
  the latest version (`/v`), share-link entry (`/r`) and `/tokyo.json` (below).
- `server/watch/`: a Go program for a server of your own that checks every region every 15 minutes (below).
- `scripts/endpoints/`: how the endpoint registry is made and checked.

`public/` is generated and committed: what is in it is what gets deployed.

## Run it locally

Node 22. Run `npm ci` once: the build uses esbuild to bring the app script down to ES2019 (old in-app browsers can't parse `?.` or `??`).

```bash
node scripts/build.mjs        # regenerate public/ after any change in src/ or scripts/
node scripts/dev.mjs 8789     # http://localhost:8789 with the production headers (CSP included)
```

The local preview has no 1ms.dog navigation bar and no `<meta name="<tool>">` tags. On the live site, 1ms-shell adds
both in front of the Worker. Links to other 1ms.dog tools (`toolUrl()` in the page) therefore do not show locally. To
check them, add the meta tags in the browser console, for example `<meta name="trace" content="https://trace.1ms.dog">`.

## Test

Pick by what you changed:

- **Anything**: `npm test`. It rebuilds in memory and fails if `public/` is stale or the app script does not parse.
  CI (`.github/workflows/check.yml`) runs the same on every push.
- **Text**: `node scripts/i18n-tool.mjs missing` lists keys a language lacks. A label must fit at phone width (375 px),
  so check the page there. Long words wrap and push the inputs or the stats grid out of line. Labels may use a
  shorter form than sentences; the terms come from the glossary in 1ms-shell `docs/translation.md`.
- **Page logic or layout**: open the local preview at 375 px and at desktop width, light and dark. Run a test or open a
  share link. vps2cloud prints one with `--long-link`; replace its host with localhost and `/r#` with `/<lang>/#`.
- **Endpoints** (`scripts/endpoints/`): see "Endpoints" below. The weekly `health.yml` probes every endpoint and keeps
  one issue labeled `endpoint-health` open while any fail.
- **Worker**: there is no local Worker runtime here. Deploy, then check the route with `curl -I`.
- **Watcher** (`server/watch/`): `go vet ./...` and a cross-compile there; run it once on the server after deploying.

## Deploy

Every push to `main` deploys: `.github/workflows/deploy.yml` runs `npm test`, `wrangler deploy` (uploads `public/` and
the Worker), then purges `m2c.1ms.dog` from the edge cache, since a zone cache rule also caches HTML. It needs the
repository secrets `CLOUDFLARE_API_TOKEN` (Workers edit and Zone Cache Purge) and `CLOUDFLARE_ACCOUNT_ID`. Forks skip
the job. Watch it with `gh run watch`, then check the live page serves the new `app.<hash>.js`.

The Worker reads the results directory from `DATA_URL` (`/tokyo.json`, its `/me2cloud/` part). Set it as a
secret with `wrangler secret put DATA_URL` (or in the dashboard), never in `wrangler.toml`: a plain `[vars]` value is
wiped by the next Workers Builds deploy. Without it `/tokyo.json` answers 502 and the page hides that block.

Changes to `server/watch/` on `main` also publish a watcher release (`.github/workflows/watch.yml`, see below).
The page has no releases.

There is no staging. Build and check locally first.

## Endpoints

```bash
node scripts/endpoints/verify.mjs          # check every candidate in candidates.mjs (DNS through Cloudflare DoH)
node scripts/endpoints/ipv6.mjs            # IP families per host, IPv6 alternatives
node scripts/endpoints/build-registry.mjs  # write the ENDPOINTS block in src/page.html
node scripts/build.mjs
```

- DNS goes through DoH because a local fake-ip resolver (a proxy client) answers for any name.
- `ipv6.mjs` also reads the watcher's `latest.json`. A host whose IPv6 the watcher finds refused loses its IPv6 entry;
  a timeout does not count.
- Per-provider request methods, tiers and notes are in `VENDORS` in `build-registry.mjs`. They come from tests in a
  real browser.
- `excluded.json` lists endpoints that were tried and dropped, with the reason.
- vps2cloud copies `public/endpoints.json` daily, so a change here reaches the command line within a day.

## Things that are easy to break

- **Share links.** Old links must keep opening. The fields in a link (`loss`, `loss_pct`, `need=…` and the vps2cloud
  binary format in vps2cloud `docs/share-format.md`) keep their names and meaning, even when the visible words change.
- **Shared 1ms.dog files.** Only 1ms-shell changes them; this repository copies them verbatim.
  - `public/assets/share/` (`share.js`, `share.css`, `qr.js`) is the share component. 1ms-shell's check compares
    the copies by checksum.
  - The theme, language cookie and navigation bar are added by 1ms-shell in front of the Worker.
- **Privacy.** Results stay in the browser unless the visitor shares them. Share links never carry the IP address or
  custom endpoints. Nothing is logged.
- **The exit verdict.** The page does not judge "direct or proxied" itself: `src/egress.js` (vendored, the rules are
  `docs/egress-contract.md` in 1ms-shell) decides it from the addresses the page saw, and the page turns its
  reasons into text. Do not grow a second data-centre regex or time-zone table here.
- **Words.** "Packet loss" is used only for ICMP results from vps2cloud. A request or handshake that did not finish in
  time is a timeout. See `docs/notes.md`.

## The watcher (server/watch)

A small Go program, run by a systemd timer on a server of your own, that checks every region with
[vps2cloud](https://github.com/yt1988/vps2cloud) every 15 minutes. It runs in TCP mode: 3 handshakes per region over
IPv4 and IPv6, with no TLS and no ICMP. It keeps 7 days of medians in its state directory and writes `latest.json`
and `summary.json` into a directory that a web server publishes read-only. The Worker's `/tokyo.json` fetches
`summary.json` (from `DATA_URL`, its `/me2cloud/` part) and keeps it 5 minutes. It cuts the file down to what the
page shows: a reference line in each region's details, and a mark on regions the server cannot reach either. The
file formats are in `server/watch/README.md`. The page works without the watcher; the reference line simply does
not appear.

### From nothing

1. Download the watcher; no Go is needed on the server. When `server/watch/` changes on `main`,
   `.github/workflows/watch.yml` builds it for linux/amd64 (static) and publishes a release tagged
   `watch-<short commit>`, marked latest, with the unit files and `SHA256SUMS`:
   ```sh
   base=https://github.com/yt1988/me2cloud/releases/latest/download
   for f in me2cloud-watch 1ms-me2cloud-watch.service 1ms-me2cloud-watch.timer SHA256SUMS; do curl -fsSLO "$base/$f"; done
   sha256sum -c SHA256SUMS
   ```
   A fork that changes `server/watch/` gets the same releases in its own repository. To build it yourself instead:
   `cd server/watch && GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o me2cloud-watch .`
   (Go version from `server/watch/go.mod`).
2. Download `vps2cloud-linux-<arch>` from the latest vps2cloud release and check it against that release's
   `checksums.txt`.
3. On the server, as root:
   - Create a system user for it with no login shell.
   - Make a program directory (`/opt/<app>/`, root-owned) and a published directory (`/srv/<data>/me2cloud/`,
     owned by that user). Serve the published directory read-only over HTTPS (`https://<data-host>/me2cloud/`).
4. Copy in the two binaries (`me2cloud-watch`, and `vps2cloud` renamed), mode 755, and the unit files from
   `server/watch/` into `/etc/systemd/system/`. Change their paths and user to yours with `-bin`, `-out` and `-state`
   (see `main.go`), and keep `ReadWritePaths=` in step.
5. `systemctl daemon-reload && systemctl enable --now <unit>.timer`. systemd creates the state directory
   (`StateDirectory=`).
6. Verify:
   - `systemctl start <unit>` and `journalctl -u <unit> -n 20`. A run takes about 25 s and peaks near 25 MB.
   - `curl -s https://<data-host>/me2cloud/summary.json | head -c 300`.
   - Set `DATA_URL` to that address (a secret), deploy, and check `/tokyo.json`.

It needs no keys or certificates of its own; the HTTPS certificate belongs to the web server in front. The unit sets
these limits:

- It runs with no capabilities. ICMP would need NET_RAW, which a resident service should not have.
- `MemoryMax=128M`. It writes only its state directory and the published directory.
- `StandardOutput=null`, and it keeps no access log.

What a lost server takes with it:

- `history.json` in the state directory, 7 days of medians. Without it the 24-hour and 7-day figures start over and
  fill in within a day and a week.
- Everything else comes back on its own. The endpoint list is fetched again from the site's `/endpoints.json`, and the
  published files come back after one run.

The unit files in `server/watch/` carry the paths used on 1ms.dog. How it runs there is in the private 1ms-shell
repository.

## Commits

Small commits, with a message that says what changed for the visitor. Technical reasons the code does not show go in
`docs/notes.md`.

`public/` is generated and committed: stage it with `git add -A public`, not `git add -u`. New hashed files (an
`app.<hash>.js`, a language's `l.<lang>.<hash>.js`) are untracked and `-u` skips them, leaving the pages pointing at a
file that is not in the repository. `npm test` catches that, but only after the push, and the deploy has then already
failed. That `-A` belongs to its path: stage with it for `public/` and by name everywhere else. A bare `git add -A`
takes whatever else the working tree holds — another session's edits, a scratch file — into the commit.

## 提交说明

- 用英文，一句话说清改了什么。
- 引用站内 issue 时只写 `#<数字>`，不要写 `yt1988/<私有仓库>#<数字>`，也不要写出私有仓库的名字；公开仓库的历史里不该出现内部仓库。
