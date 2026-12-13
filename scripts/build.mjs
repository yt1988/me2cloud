#!/usr/bin/env node
// Builds the site in public/ from src/page.html (template + app code + endpoint and rule data) and src/i18n/*.mjs:
//   index.html, <lang>/index.html          one page per translated language
//   <provider>/, <lang>/<provider>/        a landing page per provider and language
//   app.<hash>.js                          the app code, shared and cached by every page
//   assets/app.<hash>.css                  the styles, shared and cached by every page
//   assets/l.<lang>.<hash>.js              one language's texts, shared by every page in it
//   endpoints.json, rules/*                public data: endpoint registry and proxy rule sets
//   sitemap.xml, robots.txt, _headers      SEO and security headers (CSP)
// Usage: node scripts/build.mjs          write the files
//        node scripts/build.mjs --check  exit 1 if anything is out of date, or the app code does not parse (used in CI)
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { transform } from "esbuild";

// canonical address for SEO tags, sitemap and rule-set headers; self-hosters set SITE_URL=https://your.domain
const SITE = (process.env.SITE_URL || "https://m2c.1ms.dog").replace(/\/+$/, "");
const pub = new URL("../public/", import.meta.url), src = new URL("../src/", import.meta.url);
// language, URL folder, og:locale; the first is the root
// Taiwan's name in every language, the same table as src/page.html
const TW = { "zh-CN": "中国台湾", "zh-TW": "中國台灣", en: "Taiwan, China", ja: "中国台湾", ko: "중국 대만", es: "Taiwán, China", fr: "Taïwan, Chine", de: "Taiwan, China", pt: "Taiwan, China", ru: "Тайвань, Китай" };
const LANGS = [["en", "", "en_US"], ["zh-CN", "zh-cn", "zh_CN"], ["zh-TW", "zh-tw", "zh_TW"], ["ja", "ja", "ja_JP"], ["ko", "ko", "ko_KR"],
  ["es", "es", "es_ES"], ["fr", "fr", "fr_FR"], ["de", "de", "de_DE"], ["pt", "pt", "pt_BR"], ["ru", "ru", "ru_RU"]];

const hash = s => createHash("sha256").update(s).digest("hex").slice(0, 10);
const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const fill = (s, v) => { for (const k in v) s = s.split("{" + k + "}").join(v[k]); return s; };
const sha = s => createHash("sha256").update(s).digest("base64");
const strip = h => h.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const block = (text, name, decl) => {
  const B = `/* ${name}:BEGIN */`, E = `/* ${name}:END */`, a = text.indexOf(B), b = text.indexOf(E);
  if (a < 0 || b < 0) throw new Error(`${name} markers not found in src/page.html`);
  return JSON.parse(text.slice(a + B.length, b).trim().replace(new RegExp(`^const ${decl} =\\s*`), "").replace(/;$/, ""));
};

// Rule sets carry no policy; the user's config attaches DIRECT. They list exact hosts only: every endpoint
// (IPv6 hosts included) and the network check, with one comment per provider, so nothing else goes direct.
function ruleSets(E, detect) {
  const items = [], seen = new Set(), add = r => { if (!seen.has(r.d)) { seen.add(r.d); items.push(r); } };
  for (const e of E.endpoints) for (const u of [e.url, e.url6]) if (u) add({ v: e.vendor, d: new URL(u).hostname });
  for (const c of E.cdns || []) add({ v: c.vendor, d: new URL(c.url).hostname });          // CDN test hosts, exact
  detect.forEach(add);
  const note = r => r.v === "_detect" ? "Me2Cloud network check (Cloudflare, ipify, ident.me)"
    : E.vendors[r.v] ? [E.vendors[r.v].name, E.vendors[r.v].kind].join(" · ") : E.cdns.find(c => c.vendor === r.v).name + " · CDN";
  const head = c => `${c} Me2Cloud: hosts used by the latency test, to be sent DIRECT. ${items.length} exact hosts, generated ${E.verified}.\n${c} ${SITE}/ · https://github.com/yt1988/me2cloud\n`;
  const list = (c, line) => items.map((r, k) => (k && note(items[k - 1]) === note(r) ? "" : `${c}# ${note(r)}\n`) + line(r.d)).join("\n") + "\n";
  return {
    "clash.yaml": head("#") + "payload:\n" + list("  ", d => `  - DOMAIN,${d}`),
    "surge.list": head("#") + list("", d => `DOMAIN,${d}`),
    "loon.list": head("#") + list("", d => `DOMAIN,${d}`),
    "quanx.list": head("#") + list("", d => `host, ${d}, direct`),
    "singbox.json": JSON.stringify({ version: 2, rules: [{ domain: items.map(r => r.d) }] }, null, 2) + "\n"
  };
}

async function loadI18n() {
  const out = {};
  for (const f of (await readdir(new URL("i18n/", src))).filter(f => f.endsWith(".mjs")))
    out[f.slice(0, -4)] = (await import(new URL("i18n/" + f, src).href + "?" + Date.now())).default;
  return out;
}

// Visible text is a brand (the same everywhere) or translated into every language: the page falls back to English
// for a missing key or city, which nobody notices, so a gap fails the build instead. Checked: every key of en.mjs
// (nested ones and list lengths too) in every language, every vendor's kind and note, every city name the page
// shows, every text key the template names, and no literal English in aria-label / title / alt / placeholder.
const BRAND_ATTR = new Set(["GitHub", "URL", "1ms"]);
function i18nGaps(tpl, I, E, langs) {
  const gaps = [], en = I.en;
  const walk = (a, b, at, lang) => {
    if (Array.isArray(a)) { if (!Array.isArray(b) || b.length !== a.length) gaps.push(`${lang}: ${at} (list)`); return; }
    if (a && typeof a === "object") { for (const k of Object.keys(a)) walk(a[k], b?.[k], at + "." + k, lang); return; }
    if (b == null || b === "") gaps.push(`${lang}: ${at}`);
  };
  for (const v of Object.keys(E.vendors)) for (const k of ["kind", "note"]) if (E.vendors[v][k] && !en.vendors?.[v]?.[k]) gaps.push(`en: vendors.${v}.${k}`);
  const enRegion = new Intl.DisplayNames(["en"], { type: "region" });
  const cities = new Set(E.endpoints.filter(e => e.city && e.city !== "?" && e.city !== enRegion.of(e.country)).map(e => /^(.*?)( \d)?$/.exec(e.city)[1]).filter(c => c !== "Taiwan"));
  for (const [lang] of langs) {
    if (lang === "en") continue;
    // plural forms (key_one, key_few …) belong to each language's own grammar, so en having one asks nothing of the others
    for (const k of Object.keys(en)) if (!/_(zero|one|two|few|many)$/.test(k)) walk(en[k], I[lang][k], k, lang);
    for (const c of cities) if (!I[lang].cities?.[c]) gaps.push(`${lang}: cities.${c}`);
  }
  const used = new Set([...tpl.matchAll(/\bdata-(?:i|ph|al)="(\w+)"/g), ...tpl.matchAll(/\bt\("(\w+)"\s*[,)]/g)].map(m => m[1]));
  for (const k of used) if (en[k] == null) gaps.push(`en: ${k} (used in page.html)`);
  for (const m of tpl.matchAll(/<[a-z]+\b[^>]*>/g)) for (const [, a, v] of m[0].matchAll(/\s(aria-label|title|alt|placeholder)="([^"$]*[A-Za-z][^"$]*)"/g))
    if (!BRAND_ATTR.has(v) && !/^https:\/\//.test(v) && !(a === "aria-label" && /\sdata-al="/.test(m[0])) && !(a === "placeholder" && /\sdata-ph="/.test(m[0]))) gaps.push(`page.html: ${a}="${v}"`);
  return gaps;
}

// The browser's copy of the page texts: this language with the English fallback already filled in, so every page
// ships one dictionary instead of two. Plural forms keep the order t() used to ask in (own plural form, own base
// key, English plural form, English base key): a language that has its own base key keeps it rather than picking
// up an English plural form it never wrote.
function runtimeTexts(en, own) {
  const out = { ...en, ...own };
  for (const k of Object.keys(en)) {
    const m = /^(.*)_(zero|one|two|few|many|other)$/.exec(k);
    if (m && m[1] in own && !(k in own)) delete out[k];
  }
  // the questions and answers are in every page already (the help dialog is rendered here); nothing reads them at
  // runtime, and they are a third of a language's text
  delete out.docs;
  return out;
}

export async function build({ check = false } = {}) {
  const tpl = await readFile(new URL("page.html", src), "utf8");
  // the page's styles: the shared base.css (tokens, reset, top bar, shared components — kept in step with the suite by
  // `npm run design` in 1ms-shell) in front of this page's own rules, as one content-hashed file every page caches
  const cssSource = (await readFile(new URL("base.css", src), "utf8")) + "\n" + (await readFile(new URL("style.css", src), "utf8"));
  const css = (await transform(cssSource, { loader: "css", minify: true, legalComments: "none" })).code;
  const cssName = `app.${hash(css)}.css`;
  const I = await loadI18n();
  const E = block(tpl, "ENDPOINTS", "ENDPOINTS"), spec = block(tpl, "RULES", "RULE_SPEC");
  // a region with no known place keeps an empty country and a "?" city, which the page draws as the region code; any
  // other value would reach the page as text (AWS's "--" showed up as a dangling separator on 2026-11-11)
  const badGeo = E.endpoints.filter(e => !e.city || !/^([A-Z]{2})?$/.test(e.country));
  if (badGeo.length) throw new Error(`city/country missing or not ISO: ${badGeo.slice(0, 5).map(e => `${e.id} (${e.city}/${e.country})`).join(", ")}`);
  const langs = LANGS.filter(([l]) => I[l] && I[l].heroT);            // languages with a translation
  const vids = Object.keys(E.vendors);
  // the region chart is drawn after the first paint: its height for the default picks (every provider and CDN) and for
  // a provider page (one lane) goes into the page, so the first paint already holds the lanes' space
  const vizLanes = vids.length + (E.cdns || []).length, vizLh = vizLanes <= 2 ? 84 : vizLanes <= 5 ? 60 : 46;
  const vizHeights = { home: vizLanes * vizLh + 94, one: 84 + 94 };
  const gaps = i18nGaps(tpl, I, E, langs);
  if (gaps.length) throw new Error(`untranslated text (${gaps.length}): ${gaps.slice(0, 12).join(" | ")}${gaps.length > 12 ? " …" : ""}`);
  // every inline icon says it is SVG (#146 一.3). The parser puts a bare <svg> in the SVG namespace by itself, so the
  // attribute looks redundant and is easy to drop — but the namespace is not an attribute, `outerHTML` leaves it out,
  // and an extension that reloads the icon as an image can't decode it (Safari's Dark Reader did this to every icon on
  // the page). The shell writes it on for the markup it sends; this page's own icons, in the markup and in the app
  // code that builds them at runtime, must carry it themselves, and nothing else here would notice it going away.
  const bareSvg = [...tpl.matchAll(/<svg\b[^>]*>/g)].map(m => m[0]).filter(t => !t.includes('xmlns="http://www.w3.org/2000/svg"'));
  if (bareSvg.length) throw new Error(`${bareSvg.length} inline <svg> without xmlns: ${bareSvg.slice(0, 3).join(" | ")}`);

  // app code: the big inline script becomes a shared, content-hashed file
  const scripts = [...tpl.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  if (scripts.length !== 2) throw new Error("expected the pre-paint script and the app script in src/page.html");
  // the app's own language list, [code, native name], read here so the menu the page ships cannot drift from it
  const langNames = JSON.parse(/const LANGS = (\[[\s\S]*?\]);/.exec(scripts[1][1])[1]);
  // the exit verdict has one implementation for the whole site: src/egress.js is a copy of the shell's file (its
  // rules are docs/egress-contract.md), filled into the page's EGRESS block with the `export` keywords stripped, so
  // the page and the shell judge a connection the same way without a second request
  const egress = await readFile(new URL("egress.js", src), "utf8");
  if (!/^\/\/ vendored from 1ms\.dog\/src\/egress\.js VERSION \d+/.test(egress))
    throw new Error("src/egress.js lost its vendored-from header: copy 1ms.dog/src/egress.js again");
  const EGRESS_BLOCK = /\/\* EGRESS:BEGIN[\s\S]*?EGRESS:END \*\//;
  if (!EGRESS_BLOCK.test(scripts[1][1])) throw new Error("the app script has no EGRESS block for src/egress.js");
  const source = scripts[1][1].replace(EGRESS_BLOCK, () => `/* EGRESS:BEGIN (from src/egress.js) */\n${egress.replace(/^export (?=(?:const|function)\b)/gm, "")}  /* EGRESS:END */`);
  new Function(source);                                                 // must parse
  // down to ES2019 (old in-app browsers, Chrome 70 and Safari 12 era, can not parse ?. or ??: one unparsable token and
  // the whole script does nothing). Not minified, so the shipped code reads like the source.
  const app = (await transform(source, { loader: "js", target: ["es2019", "chrome70", "safari12", "firefox68", "edge79"],
    // template literals stay: Safari 12 runs them (only tagged templates have its caching bug), and 1ms-shell's check
    // reads the tool-address lookup `meta[name="${id}"]` in them
    supported: { "template-literal": true }, legalComments: "inline" })).code;
  // (a crude check, strings and regular expressions included: rewrite any text that trips it)
  if (/\?\.(?![0-9])|\?\?/.test(app)) throw new Error("the app script still has ?. or ?? after the ES2019 transform");
  const appName = `app.${hash(app)}.js`;
  const shell = tpl.replace(scripts[1][0], `<script type="application/json" id="me2-data">{{data}}</script>\n<script src="/assets/{{strings}}"></script>\n<script src="/${appName}"></script>`);

  const path = (slug, sub) => "/" + (slug ? slug + "/" : "") + (sub ? sub + "/" : "");
  const pages = [], langFiles = {};                                     // { lang, slug, sub, html }; the per-language strings
  for (const [lang, slug, locale] of langs) {
    const d = I[lang], en = I.en, T = k => d[k] ?? en[k] ?? k;
    // one strings file per language, shared by its home page and all of its provider pages
    const sjs = `window.ME2_I18N=${JSON.stringify(runtimeTexts(en, d)).replace(/</g, "\\u003c")};\n`;
    const sName = `l.${lang.toLowerCase()}.${hash(sjs)}.js`;
    langFiles["assets/" + sName] = sjs;
    // a sentence with a count: key_one, key_few … for the count's plural category when the language has one, as on the page
    const PR = new Intl.PluralRules(lang), PRen = new Intl.PluralRules("en");
    const TN = (k, n) => d[k + "_" + PR.select(n)] ?? d[k] ?? en[k + "_" + PRen.select(n)] ?? en[k] ?? k;
    const vn = v => ((d.vendors || {})[v] || {}).name || ((en.vendors || {})[v] || {}).name || E.vendors[v].name;
    const vk = v => ((d.vendors || {})[v] || {}).kind || ((en.vendors || {})[v] || {}).kind || E.vendors[v].kind;
    // a description has room for the name's short form: "Akamai (Linode)" is 15 characters of a 150–160 character
    // meta description, and the provider pages' names alone would spread their descriptions over 12 characters,
    // wider than the window a search engine shows. The registry's parenthetical keeps the name for the title.
    const dv = v => { const m = /\(([^()]+)\)$/.exec(vn(v)); return m ? m[1] : vn(v); };
    // a region placed by country only ("Germany") shows that country's name, as on the page
    const enRegion = cc => { try { return new Intl.DisplayNames(["en"], { type: "region" }).of(cc); } catch (e) { return ""; } };
    // the browser's name for each country in this language, as on the page (Taiwan's fixed name included)
    const country = cc => { if (cc === "TW") return TW[lang] || TW.en; try { return new Intl.DisplayNames([lang], { type: "region" }).of(cc); } catch (e) { return cc; } };
    const city = c => { const m = /^(.*?)( \d)?$/.exec(c), C = d.cities || {}; return (C[m[1]] || (m[1] === "Taiwan" ? country("TW") : m[1])) + (m[2] || ""); };
    for (const sub of ["", ...vids]) {
      const v = sub || null, n = v ? E.endpoints.filter(e => e.vendor === v).length : E.endpoints.length;
      const url = SITE + path(slug, sub);
      const title = v ? fill(TN("lp_title", n), { v: vn(v), n }) : T("seo_title");
      const desc = v ? fill(TN("lp_desc", n), { v: dv(v), n }) : T("seo_desc");
      const alts = langs.map(([l, s]) => `<link rel="alternate" hreflang="${l}" href="${SITE + path(s, sub)}">`).join("\n") +
        `\n<link rel="alternate" hreflang="x-default" href="${SITE + path("", sub)}">`;
      const docs = d.docs || en.docs;
      const ld = { "@context": "https://schema.org", "@graph": [
        { "@type": "WebApplication", name: "Me2Cloud", url, applicationCategory: "UtilitiesApplication", operatingSystem: "Any", browserRequirements: "Requires JavaScript",
          description: desc, inLanguage: lang, isAccessibleForFree: true, offers: { "@type": "Offer", price: "0", priceCurrency: "USD" } },
        { "@type": "FAQPage", mainEntity: docs.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: strip(a).slice(0, 600) } })) }] };
      const head = [
        `<title>${esc(title)}</title>`,
        `<meta name="description" content="${esc(desc)}">`,
        `<meta name="keywords" content="${esc(v ? [vn(v), E.vendors[v].name, T("seo_kw")].join(", ") : T("seo_kw"))}">`,
        `<meta name="robots" content="index, follow, max-image-preview:large">`,
        `<meta name="application-name" content="Me2Cloud">`,
        `<meta name="theme-color" content="#f6f6f7" media="(prefers-color-scheme: light)">`,
        `<meta name="theme-color" content="#1c1c1c" media="(prefers-color-scheme: dark)">`,
        `<link rel="canonical" href="${url}">`, alts,
        `<link rel="icon" href="/favicon.ico" sizes="any">`, `<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png">`, `<link rel="apple-touch-icon" href="/apple-touch-icon.png">`,
        `<meta property="og:type" content="website">`, `<meta property="og:site_name" content="Me2Cloud">`,
        `<meta property="og:title" content="${esc(title)}">`, `<meta property="og:description" content="${esc(desc)}">`, `<meta property="og:url" content="${url}">`,
        `<meta property="og:image" content="${SITE}/og/${lang.toLowerCase()}.png">`, `<meta property="og:image:width" content="1200">`, `<meta property="og:image:height" content="630">`,
        `<meta property="og:locale" content="${locale}">`,
        `<meta name="twitter:card" content="summary_large_image">`, `<meta name="twitter:title" content="${esc(title)}">`, `<meta name="twitter:description" content="${esc(desc)}">`,
        `<meta name="twitter:image" content="${SITE}/og/${lang.toLowerCase()}.png">`,
        `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, "\\u003c")}</script>`
      ].join("\n");
      // static text: every data-i element, placeholder and data-al aria-label already in this language, so crawlers read it without JS
      let body = shell
        .replace(/(<(\w+)\b[^>]*\sdata-i="(\w+)"[^>]*>)([^<]*)(<\/\2>)/g, (m, open, tag, k, inner, close) => open + esc(T(k)) + close)
        .replace(/(<[^>]*\sdata-ph="(\w+)"[^>]*>)/g, (m, el, k) => el.replace(/placeholder="[^"]*"/, `placeholder="${esc(T(k))}"`))
        .replace(/(<[^>]*\sdata-al="(\w+)"[^>]*>)/g, (m, el, k) => el.replace(/aria-label="[^"]*"/, `aria-label="${esc(T(k))}"`));
      if (v) body = body.replace(/<h1 data-i="heroT">[^<]*<\/h1>/, `<h1>${esc(fill(T("lp_h1"), { v: vn(v) }))}</h1>`);
      const helpNav = docs.map(([q], i) => `<button type="button" role="tab" data-hq="${i}" aria-selected="${i === 0}">${esc(q)}</button>`).join("");
      const helpSel = docs.map(([q], i) => `<option value="${i}">${i + 1} / ${docs.length} · ${esc(q)}</option>`).join("");
      const helpC = docs.map(([q, a], i) => `<article data-hqb="${i}"${i ? " hidden" : ""}><h2>${esc(q)}</h2><div class="dbody">${a}</div></article>`).join("");
      // landing content: the provider's regions, readable without JS
      let landing = "";
      if (v) {
        const eps = E.endpoints.filter(e => e.vendor === v);
        const groups = ["as", "na", "eu", "oc", "sa", "me", "af", "xx"].map(c => [c, eps.filter(e => e.continent === c)]).filter(([, l]) => l.length);
        landing = `<section class="card lp" id="lpRegions"><h2>${esc(fill(TN("lp_h2", n), { v: vn(v), n }))}</h2><p>${esc(fill(T("lp_intro"), { v: vn(v), k: vk(v) }))}</p>` +
          groups.map(([c, l]) => `<div class="lp-ct"><h3>${esc(T("ct_" + c))}</h3><ul class="lp-rs">${l.map(e => `<li>${esc(e.city === "?" ? e.region : e.city === enRegion(e.country) ? country(e.country) : city(e.city))}${e.country && e.country !== "--" && e.city !== enRegion(e.country) ? " · " + esc(country(e.country)) : ""}<code>${esc(e.region)}</code></li>`).join("")}</ul></div>`).join("") + `</section>`;
      }
      // a provider's page tests that provider only; the whole comparison is one link away, on the home page in this language
      const allCta = v ? `<p class="all-cta"><a class="btn" href="${path(slug, "")}">${esc(fill(T("lp_all"), { v: vids.length, n: E.endpoints.length }))} →</a></p>` : "";
      const vendorNav = `<nav class="vlinks" aria-label="${esc(T("nav_h"))}"><b>${esc(T("nav_h"))}</b>${vids.map(x => `<a href="${path(slug, x)}"${x === v ? ' aria-current="page"' : ""}>${esc(vn(x))}</a>`).join("")}</nav>`;
      const paths = Object.fromEntries(langs.map(([l, s]) => [l, path(s, sub)]));
      const data = { lang, paths, page: v ? { vendor: v } : {} };
      // the language menu is filled before the app runs: an empty <select> is narrower, and at 520 px the header wrapped
      // when the app filled it, moving the page down. The names come from the app's own LANGS line, so they cannot drift
      const langOptions = langNames.filter(([l]) => paths[l]).map(([l, n]) => `<option value="${l}"${l === lang ? " selected" : ""}>${n}</option>`).join("");
      const html = body
        .replace("{{lang}}", lang).replace("{{pathsAttr}}", esc(JSON.stringify(paths))).replace("{{rootAttr}}", slug ? "" : " data-root")
        .replace("{{langOptions}}", langOptions)
        .replace("{{head}}", head).replace("{{helpNav}}", helpNav).replace("{{helpSel}}", helpSel).replace("{{helpC}}", helpC)
        .replace("{{homeHref}}", path(slug, "")).replace("{{homeCur}}", sub ? "" : ' aria-current="page"')
        .replace("{{landing}}", landing).replace("{{allCta}}", allCta).replace("{{vendorNav}}", vendorNav)
        .replace("{{data}}", JSON.stringify(data).replace(/</g, "\\u003c"))
        .replace("{{strings}}", sName)
        .replace("{{cssName}}", cssName)
        .replace("{{vizHeights}}", JSON.stringify(vizHeights));
      if (/\{\{\w+\}\}/.test(html)) throw new Error("unfilled placeholder in " + path(slug, sub) + ": " + /\{\{\w+\}\}/.exec(html)[0]);
      pages.push({ file: (slug ? slug + "/" : "") + (sub ? sub + "/" : "") + "index.html", url, lang, slug, sub, html });
    }
  }

  // sitemap with language alternates; robots points at it
  const today = E.verified;
  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n` +
    pages.map(p => `  <url>\n    <loc>${p.url}</loc>\n    <lastmod>${today}</lastmod>\n    <priority>${p.sub ? "0.8" : "1.0"}</priority>\n` +
      langs.map(([l, s]) => `    <xhtml:link rel="alternate" hreflang="${l}" href="${SITE + path(s, p.sub)}"/>`).join("\n") + `\n    <xhtml:link rel="alternate" hreflang="x-default" href="${SITE + path("", p.sub)}"/>\n  </url>`).join("\n") + "\n</urlset>\n";
  const robots = `User-agent: *\nAllow: /\n\nSitemap: ${SITE}/sitemap.xml\n`;

  // Security headers. The only inline script is the pre-paint snippet, identical on every page, so one hash covers the
  // site — the hash of the script as shipped, taken from a page rather than from the template: hashing the template
  // (which still holds {{vizHeights}}) made every page's hash differ from the header, and the browser refused to run the
  // snippet (found on the live site 2026-11-12). A page that makes the snippet differ now fails the build instead.
  // connect-src and img-src allow any https host: the test itself fetches provider and custom endpoints from the browser.
  const preHashes = new Set(pages.map(p => sha(/<script>([\s\S]*?)<\/script>/.exec(p.html)[1])));
  if (preHashes.size !== 1) throw new Error(`the pre-paint script differs between pages (${preHashes.size} versions)`);
  const csp = ["default-src 'self'", `script-src 'self' 'sha256-${[...preHashes][0]}'`, "style-src 'self' 'unsafe-inline'",
    "font-src 'self'", "img-src 'self' data: blob: https:", "connect-src 'self' https:", "manifest-src 'self'",
    "object-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"].join("; ");
  const headers = `# Generated by scripts/build.mjs
/*
  Content-Security-Policy: ${csp}
  Referrer-Policy: strict-origin-when-cross-origin
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Cross-Origin-Opener-Policy: same-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()
  Cache-Control: public, max-age=60
/app.*
  ! Cache-Control
  Cache-Control: public, max-age=31536000, immutable
/assets/*
  ! Cache-Control
  Cache-Control: public, max-age=604800
/assets/app.*
  ! Cache-Control
  Cache-Control: public, max-age=31536000, immutable
/assets/l.*
  ! Cache-Control
  Cache-Control: public, max-age=31536000, immutable
/assets/share/*
  ! Cache-Control
  Cache-Control: public, max-age=0, must-revalidate
/assets/fonts/*
  ! Cache-Control
  Cache-Control: public, max-age=31536000, immutable
/flags/*
  ! Cache-Control
  Cache-Control: public, max-age=2592000
/endpoints.json
  Access-Control-Allow-Origin: *
  ! Cache-Control
  Cache-Control: public, max-age=0, must-revalidate
/sitemap.xml
  ! Cache-Control
  Cache-Control: public, max-age=0, must-revalidate
/robots.txt
  ! Cache-Control
  Cache-Control: public, max-age=0, must-revalidate
/e/*
  Access-Control-Allow-Origin: *
  ! Cache-Control
  Cache-Control: public, max-age=86400
/llms.txt
  Access-Control-Allow-Origin: *
  Content-Type: text/plain; charset=utf-8
  ! Cache-Control
  Cache-Control: public, max-age=0, must-revalidate
/rules/*
  Content-Type: text/plain; charset=utf-8
  ! Cache-Control
  Cache-Control: public, max-age=3600
`;

  const files = {
    [appName]: app,
    ["assets/" + cssName]: css,
    ...langFiles,
    "endpoints.json": JSON.stringify({ schema: 1, verified: E.verified, source: "https://github.com/yt1988/me2cloud",
      howTo: "From a browser: fetch(url + '?_=' + random, { method, mode: 'no-cors', cache: 'no-store', credentials: 'omit' }). Send one warm-up request (not counted), then time each request on the reused connection. method IMG means new Image().src = url and timing onerror/onload. method CORS means a GET with mode 'cors' whose body is read to the end (await res.arrayBuffer()) before the time is taken; outside a browser, a plain GET that drains the body. cdns (kind cdn) are one global address per CDN, answered by the edge nearest the client: nobust means send the URL exactly as given, with no added query (a cache-buster sends some CDNs to the origin), relying on cache: 'no-store' (outside a browser, no query and no cache), GET only.",
      vendors: E.vendors, endpoints: E.endpoints, cdns: E.cdns || [] }, null, 1) + "\n",
    "sitemap.xml": sitemap, "robots.txt": robots, "_headers": headers
  };
  // the endpoint list again under its fingerprint, as the command-line version (vps2cloud) names the list in its share
  // links: SHA-256 over the region ids in order, each followed by a newline, first 6 bytes, base64url. Files already in
  // public/e/ stay, so links made with an older list keep decoding.
  const fp = createHash("sha256").update(E.endpoints.map(e => e.id + "\n").join("")).digest().subarray(0, 6).toString("base64url");
  files["e/" + fp + ".json"] = files["endpoints.json"];
  for (const [name, text] of Object.entries(ruleSets(E, spec))) files["rules/" + name] = text;
  for (const p of pages) files[p.file] = p.html;

  const stale = [];
  for (const [name, text] of Object.entries(files)) {
    const url = new URL(name, pub);
    const current = await readFile(url, "utf8").catch(() => null);
    if (current === text) continue;
    if (check) { stale.push(name); continue; }
    await mkdir(new URL(".", url), { recursive: true });
    await writeFile(url, text);
  }
  // old app bundles, stylesheets and strings files, and pages of languages that no longer build
  const keep = new Set([cssName, ...Object.keys(langFiles).map(f => f.slice("assets/".length))]);
  const old = [
    ...(await readdir(pub)).filter(f => /^app\.[0-9a-f]+\.js$/.test(f) && f !== appName),
    ...(await readdir(new URL("assets/", pub)).catch(() => [])).filter(f => !keep.has(f) && (/^app\.[0-9a-f]+\.css$/.test(f) || /^l\.[a-z-]+\.[0-9a-f]+\.js$/.test(f))).map(f => "assets/" + f),
  ];
  if (check && old.length) stale.push(...old.map(f => f + " (old)"));
  else for (const f of old) await rm(new URL(f, pub));
  if (check && stale.length) { console.error(`Out of date: ${stale.slice(0, 8).join(", ")}${stale.length > 8 ? " …" : ""}. Run: node scripts/build.mjs`); process.exitCode = 1; return; }
  console.log(`${check ? "up to date" : "built"}: ${pages.length} pages (${langs.map(l => l[0]).join(", ")}), ${appName}, ${cssName}, ${Object.keys(langFiles).length} strings files, endpoints.json (${E.endpoints.length}), ${Object.keys(files).filter(f => f.startsWith("rules/")).length} rule sets, sitemap, _headers`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await build({ check: process.argv.includes("--check") });
}
