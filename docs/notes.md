# Design notes

Technical reasons behind choices the code does not explain, and what was measured.

- **Timeout rate, not packet loss.** A browser request or TCP handshake that does not finish in time is not
  necessarily a lost packet: the endpoint may be slow or blocking, or the browser may still be queueing the
  request. So the page says "timeout rate".
  - Only a vps2cloud result measured with ICMP says "packet loss", since an echo with no reply is a lost packet. The
    share link carries the mode, and the page picks the word from it.
  - Labels may use a shorter form that fits at 375 px ("Max timeouts"); sentences use the full term.
  - The field names (`loss`, `loss_pct`, `need=`) did not change, so old links keep working.
- **The watcher measures TCP handshakes only.** HTTPS requests like the browser's would cost about ten times the
  traffic: TCP for 392 regions over both IP families every 15 minutes is about 2 GB a month. ICMP would need NET_RAW
  for a resident service. The page uses only the 24-hour median, the share of runs that answered, and
  "unreachable since". That mark appears after 4 runs (1 hour) with no answer. The server's latency is not the
  visitor's, and the page says so.
- **IPv6 entries follow the watcher, but only on a refusal.** `scripts/endpoints/ipv6.mjs` drops the IPv6 entry of a
  host whose IPv6 connection is refused. A timeout is not enough, since it may be the route.
- **`/tokyo.json` answers browsers with `max-age=0, must-revalidate`.** The Worker keeps the cut-down summary 5
  minutes in its own cache. A Cloudflare zone with a Browser Cache TTL raises any shorter `max-age` (300, say) to
  that TTL, 4 hours on 1ms.dog. `max-age=0, must-revalidate` is left alone. The page also asks with
  `cache: "no-cache"`.
- **Route Trace link only fills in the target.** The link passes the endpoint host as `?t=`. The trace starts only
  when the visitor presses start, because the target is sent to a third party (Globalping). Custom endpoints get no
  link.
- **No bandwidth, UDP or traceroute in the page.** A static page cannot measure upload reliably without endpoints of
  its own. no-cors downloads can be timed but not read.
- **The page does not jump while it tests (layout shift).** 2026-11-11, from the shell's weekly smoke: the home page
  scored CLS 0.68. Measured with `PerformanceObserver({ type: "layout-shift", buffered: true })`, one entry made up
  almost all of it (0.62, at ~630 ms): the region chart is drawn by the app after the first paint, so the card went
  from 71 px (header only) to 1420 px (28 provider and CDN lanes plus axis and legend) and the centred "no results
  yet" hint travelled down the page. The test run itself did not move anything — the rows and podium slots are drawn
  when Start is pressed.
  - The chart's height is now reserved before the first paint. The pre-paint script turns the visitor's saved picks
    (or `?vendors=`, or the build's default of every provider and CDN) into the same lane count `renderViz` will draw,
    using the same `lh` rule (84/60/46 px) plus 94 px of padding, axis and legend, and sets `--viz-h`; `.viz` carries
    it as `min-height`. `renderViz` updates the same variable when the picks change on the page.
  - A share link (`#s=`) is decoded after the first paint, so the chart draws nothing until then (no lanes from the
    picks that would be replaced) and one lane is reserved. Its banner and picks are reserved too (2026-11-12): the
    results section is shown from the first paint with the three pending slots the markup now carries, the banner's
    56 px and its 14 px margin held by a `#resWrap::before` block, and `#data-share` dropped in the same frame the
    banner is inserted. The banner is passed `at: $("#sharedT")`, inside the section, so the section's own top and
    height never change (a banner before the section moved it 90 px, worth 0.018).
  - The progress row keeps its height too: the bar row stays in the layout while hidden, and the "which endpoints are
    on the wire" chips sit on one line (clipped on a phone) instead of wrapping, so starting, finishing or the chips
    changing never moves the cards below the hero.
  - Measured after the change: CLS 0 on the home page at 1280 px and at 375 px, with and without a click on Start;
    a share link 0 at both widths (0.139 before the reservation, 0.018 when the banner still landed outside the
    section); 0.02 at 375 px before the progress-row part of the fix.
- **A block that ships empty reserves nothing.** The network bar, the language menu and the filter chips were drawn
  by the app script, which reaches a slow visitor ~600 ms after the first paint: until then the bar was 20 px, the menu
  narrow and the chips empty, and filling them moved the page 0.26 at 1280 px and up to 0.3 on a tablet (measured live
  2026-11-12). They now ship in their final shape — the bar with the "checking" row it is drawn with, the chips with the
  default picks' labels and values (a visitor's own picks re-wrap the row once), the menu with its options, whose names
  `build.mjs` reads from the app's own `LANGS` line so the two cannot drift. An empty chip summary also sat on the text
  baseline, and its line's descender added 6 px that the row lost once the summary had content: `vertical-align: top`.
  To see these moves at all, hold the app script back while measuring (`page.route` + 900 ms); on a fast local server
  the app runs before the first paint and every number is 0.
- **The pre-paint script must stay byte-identical on every page.** The CSP carries one hash for the inline snippet,
  and `build.mjs` took it from the template — where the snippet still holds `{{vizHeights}}` — while each page ships
  it with the value filled in. From 7aac7589 to 0df791cd the browser refused the snippet on the live site: no
  `--viz-h` reservation, no theme and no language redirect before the first paint. It is invisible in a build that
  only compares files, so the hash is now taken from a built page and the build fails when two pages' snippets differ.
  Anything substituted into that script (a height, a path) breaks the hash: put page data in an attribute
  (`data-paths`) and read it from the script instead.
- **`data-root` marks every English page, not just home.** The home/provider decision before the first paint now asks
  whether `location.pathname` is one of the language home paths in `data-paths`: with `data-root`, English provider
  pages reserved 28 lanes for a one-lane chart and the other languages' home pages reserved one for 28 (found while
  measuring a share link on `/zh-cn/`, 2026-11-12).
- **A share link opens on the result, not on the tool's pitch.** The hero (title, filter chips, start button) is what a
  visitor needs on their own page, and on someone else's result it pushed what they came for below the fold: at
  375×667 the hero was 502 px and the banner with the result started at 820 px (2026-11-13). The banner the shared
  component inserts already carries "Test mine", which runs the shared picks on the visitor's own line, so on a share
  page the hero keeps only the network bar (the visitor's own line, 112 px) and the rest comes back with that test.
  The command-line block goes with it: it is a second way to run a test, and its 196 px was enough to keep the picks
  off the first screen. Measured at 375×667: banner 820 → 254, picks 1044 → 478; at 1280×900 the picks end at 438.
  - The state is a root attribute of its own, `data-view="share"`, because `data-share` is only the pre-paint skeleton
    and the app drops it as soon as the banner is in the page; a rule keyed on it came back to life one frame later.
    `data-view` is set by the pre-paint (and by `renderShared` when a link is pasted into an open page) and cleared by
    `leaveShareView()` when the visitor leaves the result.
  - Hiding the hero in CSS rather than letting the app collapse it keeps the result's place fixed from the first paint.
    The exception is a link that does not decode: the hero returns there without any input, one shift of about the
    hero's own height, and the "This result can't be read" note is shown with it.
  - What the decode draws below the picks is reserved as well, or it slides the page: the speed-test line under the
    picks (`#speedL`, 19.5 px plus its 10 px margin) is shown empty from the first paint; on a phone the banner
    (84 px + margin) and the picks' heading (which wraps to 59 px) are reserved at the height they really take.
    Live 2026-11-13 before this: 0.067–0.098 on a share link, from `#resWrap` growing 264→293 and the table below it.
  - **The all-regions table cannot be reserved, and showing it late is accepted.** Its height follows how many regions
    the link carries (226 px for three rows, thousands for a link from a full run), so no skeleton matches it. Folding
    it behind one row took the share page to 0.002 but hides a result, and the owner ruled that out (2026-11-13:
    "功能和结果展现是第一优先的。不能为了单纯的数据指标好看"). Only its card head is laid out from the first paint,
    so the rows grow into a card the reader already sees. Measured locally with the app script held back 900 ms:
    0.010 at 1280×900, 0.024 at 375×667 — the second one is the network bar losing 30 px when the check finishes,
    which happens on every page and is not part of this.
  - `[hidden]` in base.css is `display: none !important`, so a rule that shows a hidden element from CSS needs
    `!important` and enough specificity to beat it; without them it loses silently.
- **Styles and texts are cached files, not inline.** Until 2026-11-21 every page carried about 70 KB of `<style>`
  and 60 KB of `me2-data` (the page language's texts plus the whole English dictionary behind them), and neither can
  be cached: the page is `no-cache` and the next language or provider page sends all of it again. The home page was
  242 KB raw / 67 KB compressed where the other tools are 20–36 KB (audit #136, item 2). Now `build.mjs` writes
  `assets/app.<hash>.css` (the same `base.css` + `style.css`, minified) and one `assets/l.<lang>.<hash>.js` of texts
  per language, both `immutable` in `_headers`; `me2-data` holds only the page's own data (`paths`, `page`). The page
  goes to 49 KB raw / 13 KB compressed, the stylesheet and the language file are fetched once per visitor and shared
  by every page (25 per language). Two details worth keeping:
  - **The English fallback is resolved at build time**, in `runtimeTexts()`: the browser gets one dictionary. It keeps
    `t()`'s old order (own plural form, own base key, English plural form, English base key), so a language that has
    its own base key does not pick up an English plural form it never wrote.
  - **`docs` is not shipped** (a third of a language's text): the questions and answers are rendered into each page
    by the build, and nothing reads them at runtime. `scripts/i18n-tool.mjs missing` still lists only plural forms.
  The share component's stylesheet was also asked for twice, as `?v=9` by the pre-paint and `?v=10` by the component;
  both use the component's `VERSION` now.
- **`<main id="main">`, and no skip link of our own (2026-11-21, audit #136 item 3).** The content column is
  `<main class="app" id="main">`, as on dig, so the skip link skips the shell's navigation bar in front of the tool;
  the header with the language and settings buttons stays inside it, as the page's own controls. `tabindex="-1"` is
  there so Enter really moves focus, not just the scroll position (`document.activeElement` is `main`). The link
  itself is the shell's: it shipped `ms-skip` suite-wide the same day (1ms-shell 46c5382), prepended before the bar,
  and `npm run check` fails a tool that writes its own. A local copy was tried first and removed: it only became
  reachable after the shell's seven tab stops, and two links doing one job is worse than one.
- **The exit verdict is the shell's file, filled in at build time (2026-11-23).** The network check no longer carries
  its own data-centre regex and WARP/ASN reading: `src/egress.js` is a copy of 1ms.dog's `src/egress.js` (VERSION 6;
  its rules are `docs/egress-contract.md` there), and `scripts/build.mjs` fills it into the page's `EGRESS` block with
  the `export` keywords stripped, so there is one implementation and no extra request. The page decides *what to feed
  it*: the main exit is the tests' path (`/meta`, else the trace, else `/_ms/me`) and the single-stack checks and
  WebRTC's address go in as `stack: true`, so core compares each with the reference exit of its own family (a `/16` or
  `/64`) — never the two families with each other, which read every dual-stack line as two exits. iCloud Private Relay
  stays here, as agreed: it is a Safari behaviour, not an exit rule. The VERSION 1 report to the shell (cross-family
  `r_fam`, a short `TZ_CC`, an unreachable `why: "warp"`, a sentence for `r_vpn`, an exact-address `r_rtc`) is fixed
  in VERSION 2 and 3, so this page has no table or rule of its own left: the time-zone line, the "your country"
  filter and the VPN line all come from core. The time-zone table maps a zone to the country of its place, not of
  the zone it shares clocks with (tzdb links Amsterdam to Brussels, Stockholm and Oslo to Berlin, and a table built
  from those targets flagged every Dutch or Swedish line as a proxy); VERSION 5 did that and was held back, VERSION 6
  restores the place-based table. `npm run shared` in 1ms-shell compares the copy with the shell's
  (allowing the `// vendored from …` first line) and fails if a tool writes one of the shared tables itself.
- **Every icon says it is SVG (#146 一.3, 2026-11-26).** Safari's Dark Reader serializes each `<svg>` with
  `outerHTML` and reloads the copy as an image; the namespace is not an attribute, so a copy without `xmlns` is not a
  decodable SVG document and the console fills with `Unable to load image data:image/svg+xml…`. m2c was the worst tool
  in the log (19 `ms-chev`, 6 `ms-slash`). The shell writes the attribute on for markup it sends, but a script's
  `innerHTML` never passes through HTMLRewriter, so this page's own icons carry it: 31 in the markup and 18 in the
  string-built ones the app draws (caret, sparkline, playback icons, the CLI dialog's). In a page the attribute is
  invisible, so nothing would notice it going away — `scripts/build.mjs` now fails on any bare `<svg>`. Measured in
  WebKit on the live page before the change, 103 of 103 icons failed a dark-reader-style decode; on the new build, 0 of
  52, and 0 of 52 with the CLI dialog's runtime icons in the DOM. What remains live after this is the shell's own icons
  (`ms-slash`, `ms-chev`, the tool-list glyphs, `ms-tg-arrow`), which its rewrite covers once it ships.
  **The share component's two `import()`s catch.** `/assets/share/share.js` is a separate file fetched when the visitor
  shares or opens a shared result; a failed fetch used to leave the button doing nothing and the banner's reserved
  space empty, with only an unhandled rejection in the console. Both call sites now say so: `window.msShareDown()` where
  the shell is in front (the sentence and the language are the shell's), and this page's own `share_loadFail` where
  there is no shell. That fallback is not decoration: the shell's embed branch (`?embed=`, used by connection-checkup)
  and a self-hosted copy ship neither the helper nor its `<p id="ms-share-down">`, so a page there would fall back into
  silence. A shared result also releases its skeleton before saying anything. Nothing about the shared file changes, so
  its `VERSION` and the 19 copies stay as they are (issue #146 reported 8 such failures, all one device in one hour).
- **A vendoring commit ships its build (2026-11-26).** `src/egress.js` reaching VERSION 8 went in without the
  regenerated `public/`, so Deploy stopped at `npm test` ("Out of date: app.3b733e3fd8.js") and the live site stayed on
  the old bundle — the same shape as the VERSION 4 incident, caught by CI this time instead of by a 404. `npm test`
  locally before the push is what says `public/` matches `src/`; the egress version alone does not change the page's
  markup, so the only visible trace is the script hash a page names.
- **The first-screen h1 waited for the stylesheet, not the font or the script (2026-11-29).** #150 item 4: desktop LCP
  p75 read 3.0 s and 95% of desktop LCP elements were `#main>section.hero>h1`. Neither the app script nor the font
  holds the heading back — the script runs after the first paint, and the face declares `font-display: swap`, so text
  paints in the fallback at once. The render-blocking `assets/app.<hash>.css` is the gate. What made it worse was the
  Geist preload in the head: it started beside the stylesheet at the same priority, both split the pipe, and the h1
  waited ~400 ms longer for its styles. Measured on a local mirror of the live bytes, 4x CPU: 400 kbps/400 ms LCP
  1776 → 1376 ms; 800 kbps/200 ms 1016 → 764 ms; 2 Mbps/80 ms 508 → 408 ms; a warm cache does not change (the sheet
  is cached and the swap already happened). The preload is gone: the font now loads when the stylesheet reaches it and
  swaps in as before. Inlining the above-the-fold rules would buy more on a cold load (~1070 ms at 400 kbps) but costs
  ~100 ms on every warm one, since HTML was then served `no-cache` (now `max-age=60`, see the next bullet); that trade
  is not taken here.
- **The HTML is cached for a minute (2026-12-13, #180 item 2).** #180 found m2c the only tool whose LCP p75 was over
  2.5 s (2,544 ms; 91 loads a day, a third of them on phones; 92% of desktop loads name the hero `h1`, p75 2,768 ms).
  The render-blocking stylesheet is still the gate; this step stops the page from being re-fetched on every visit, so
  a visitor who comes back within the minute reuses the HTML and goes straight to the cached stylesheet and script.
  `_headers` serves every page `public, max-age=60` from the `/*` rule, which means each later block that sets
  `Cache-Control` of its own has to clear it first with `! Cache-Control`; without that the asset server would send two
  values for one header. A deployment can be up to a minute old for such a visitor. Inlining the above-the-fold rules
  is the bigger lever and is Public's call, not this change's.
- **A description names the provider without its parenthetical (2026-11-30).** Bing Webmaster Tools flagged 50 pages for
  a too-short meta description, the seven provider pages among them (57–69 Chinese characters). They now say what the
  page is for — pick a region or data center, see which one your ISP reaches fastest, compare clouds — around the
  page's own region count, which puts all seven inside 150–160 English characters and 75–85 Chinese ones. The names
  alone spread them over 12 characters (`AWS` to `Akamai (Linode)`), wider than that 10-character window, so
  `build.mjs` fills the description with the name's short form, the parenthetical's inner text where the registry has
  one, and leaves the full name to the title. The count is the page's own `endpoints.json` count, not a number in the
  text.
- **The deploy's live check asks the page, not one file (2026-11-30).** Twice a deployment was red for the edge's sake,
  not the build's: the check compared the served `app.<hash>.js` with the build's, and that hash does not change when
  only the texts (`assets/l.<lang>.<hash>.js`), the styles or the markup do. It then passed on the still-old page and
  failed on a file this deployment had deleted, a 404 gone a minute later (the `c7268244` window, and again with
  14971ab4). It now fetches `/` and `/zh-cn/`, requires the hashed files each page names to be exactly the ones the
  built page names — an old page names the deleted file, so the set differs — and requires every one to answer 200,
  asking again every 10 s for 2 minutes. The set is what says the page itself was replaced; the retry is what an edge
  cache purge needs. What it still does not prove: a change that only alters the HTML, with no new hashed file, passes
  on the old page, because the old page names the same assets. A build stamp (the commit in every page) would close
  that, at the price of all 230 pages changing on every build and the deploy size, the CDN cache and `npm run check`
  moving with it, for a gap that only lasts the propagation window; it waits until a deployment is actually seen
  serving an old page while green.
