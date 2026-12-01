// Static site: dist/site. Relative links (404.html uses base-absolute ones), hashed assets, search index, sitemap, _headers.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, extname } from "node:path";
import { htmlWriter, esc, makeUrl, pageHref, pageDir } from "./write-html.mjs";
import { plain, visit } from "./parse.mjs";
import { designRelease, graphicSvg, logos, packageRoot, pkgDir, readCss } from "./resolve.mjs";

const hash = (buf) => createHash("sha256").update(buf).digest("hex").slice(0, 10);
const THEME_SCRIPT = `(function(){try{var q=new URLSearchParams(location.search).get("theme");var m=q||localStorage.getItem("jp-theme");if(m==="light"||m==="dark")document.documentElement.setAttribute("data-theme",m);if(localStorage.getItem("jp-density")==="compact")document.documentElement.setAttribute("data-density","compact")}catch(e){}})();`;

function emit(out, rel, data) { const f = join(out, rel); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, data); }
function hashed(out, assets, name, data) { const ext = extname(name); const rel = `assets/${name.slice(0, -ext.length)}.${hash(data)}${ext}`; emit(out, rel, data); assets[name] = rel; return rel; }

async function logoFiles(project) {
  const { config, root } = project; const L = await logos(root);
  if (config.logo === "none" || !L) return null;
  const svg = (v) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${v.viewBox}" role="img" aria-label="jupiter.au">${v.inner}</svg>`;
  const ink = (v) => /<g fill="none" stroke="(#[0-9a-f]{6})"/i.exec(v.inner)?.[1]; const mark = (v) => /<g fill="none"[\s\S]*?<\/g>/.exec(v.inner)?.[0].replace(/<g fill="none" stroke="#[0-9a-f]{6}"/i, '<g fill="none"');
  const fav = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-6 -4 136 132"><style>g{stroke:${ink(L.light)}}@media (prefers-color-scheme:dark){g{stroke:${ink(L.dark)}}}</style>${mark(L.light)}</svg>`;
  return { light: svg(L.light), dark: svg(L.dark), fav };
}

export async function buildSite(project) {
  const { config, root, pages, projects } = project; const hub = projects[0]; const others = projects.filter((p) => !p.local); const out = join(root, config.siteOut); const assets = {};
  rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });

  // ---- CSS: fonts + tokens + components + graphics + site layout (read from the packages, not copied into the repo)
  let fontCss = ""; const preload = []; const fontsDir = pkgDir("@belikh/jupiter-fonts", root);
  if (fontsDir && existsSync(join(fontsDir, "fonts.css"))) {
    for (const line of readFileSync(join(fontsDir, "fonts.css"), "utf8").split("\n")) {
      if (!line.startsWith("@font-face")) continue;
      const m = /url\("\.\/files\/([^"]+)"\)/.exec(line); const file = m && join(fontsDir, "files", m[1]);
      if (m && !existsSync(file)) continue;
      if (!m) { fontCss += line + "\n"; continue; }
      const buf = readFileSync(file); const ext = extname(m[1]); const rel = `assets/fonts/${m[1].slice(0, -ext.length)}.${hash(buf)}${ext}`; emit(out, rel, buf);
      if (/sgi-text-(400|700)\.woff2$/.test(m[1])) preload.push(rel);
      fontCss += line.replace(m[0], `url("fonts/${rel.split("/").pop()}")`) + "\n";
    }
  }
  if (!preload.length) console.warn("warning: SGI fonts are not installed (@belikh/jupiter-fonts/files); the site falls back to system fonts");
  const css = [fontCss, readCss("@belikh/jupiter-tokens/tokens.css", root), readCss("@belikh/jupiter-tokens/components.css", root), readCss("@belikh/jupiter-graphics/css", root), readFileSync(join(packageRoot, "assets/site.css"), "utf8")].join("\n");
  hashed(out, assets, "docs.css", css);
  hashed(out, assets, "docs.js", readFileSync(join(packageRoot, "assets/site.js")));
  const logo = await logoFiles(project);
  if (logo) { hashed(out, assets, "logo-light.svg", logo.light); hashed(out, assets, "logo-dark.svg", logo.dark); hashed(out, assets, "favicon.svg", logo.fav); }

  // ---- search index
  const sectionOf = (p) => p.project.sections.find((s) => s.id === p.meta.section);
  const dirOf = (p) => (pageDir(p.id) ? `${pageDir(p.id)}/` : "");
  const textOf = (p) => { const parts = []; visit(p.tree, (n) => { if (["paragraph", "heading"].includes(n.type)) parts.push(plain(n.children)); if (n.type === "codeblock") parts.push(n.text); }); return parts.join(" ").replace(/\s+/g, " ").slice(0, 6000); };
  const index = pages.map((p) => ({ u: dirOf(p), t: p.meta.title, s: p.meta.summary, sec: [p.project.local ? "" : p.project.title, p === p.project.index ? "" : sectionOf(p)?.title].filter(Boolean).join(" / "), h: p.headings.filter((h) => h.depth > 1).map((h) => h.text), x: textOf(p) }));
  hashed(out, assets, "search.json", JSON.stringify(index));

  // PDFs: a project links to its own PDFs (one, or one per document) when they exist in pdfOut (built by jupiter-docs build --pdf
  // before the site). pdfs: project -> its documents that have a file.
  const pdfRel = (pr, doc) => (pr.local ? doc.file : `${pr.id}/${doc.file}`);
  const pdfs = new Map(projects.map((pr) => [pr, pr.documents.filter((doc) => existsSync(join(root, config.pdfOut, doc.file)))]));
  for (const [pr, docs] of pdfs) for (const doc of docs) emit(out, pdfRel(pr, doc), readFileSync(join(root, config.pdfOut, doc.file)));
  // the PDF a page is in: the document that holds its section; a landing page is in every document, so it has a link only when there is one
  const pdfOf = (page) => { const docs = pdfs.get(page.project) ?? []; return docs.find((d) => d.nav.some((s) => s.pages.includes(page))) ?? (page === page.project.index && page.project.documents.length === 1 ? docs[0] : null); };
  const w = htmlWriter({ pages, config, root }); const version = config.version ? `v${config.version}` : "";
  const design = designRelease(root);
  const spot = (ref, cls = "") => { const s = graphicSvg(ref, root); return s ? `<span class="${cls}">${s}</span>` : ""; };

  function layout({ page, title, desc, main, toc = [], wide = false, url, rootRel }) {
    const a = (k) => url(assets[k]); const home = url(""); const logoTo = config.mainUrl ? config.mainUrl.replace(/\/$/, "") : home;
    // the top bar names the project of the page: its PDF (not on the home page) and its repository
    const here = page?.project ?? hub; const repo = here.local ? config.repo : here.url; const docHere = page && page.id !== "index" ? pdfOf(page) : null;
    const topLinks = `${docHere ? `<a class="jp-btn jp-btn--ghost jp-btn--sm" href="${esc(url(pdfRel(here, docHere)))}"${docHere.id ? ` title="${esc(docHere.title)}"` : ""}>PDF</a>` : ""}${repo ? `<a class="jp-btn jp-btn--ghost jp-btn--sm" href="${esc(repo)}" rel="noopener">Source</a>` : ""}`;
    // the navigation of the page's project, then the list of projects
    const pr = page?.project ?? hub; const cur = (on, v = "page") => (on ? ` aria-current="${v}"` : "");
    const navHtml = [
      pr.local || !pr.index ? "" : `<p class="dx-nav__proj"><a href="${pageHref(url, pr.index.id)}"${cur(page === pr.index)}>${esc(pr.title)}</a></p>`,
      ...pr.nav.map((s) => `<p class="jp-label dx-nav__sec">${esc(s.title)}</p>\n<ul>${s.pages.map((p) => `<li><a href="${pageHref(url, p.id)}"${cur(page && p.id === page.id)}>${esc(p.meta.title)}</a></li>`).join("")}</ul>`),
      others.length ? `<p class="jp-label dx-nav__sec">Projects</p>\n<ul>${others.filter((o) => o.index).map((o) => `<li><a href="${pageHref(url, o.index.id)}"${cur(o === pr, "true")}>${esc(o.title)}</a></li>`).join("")}</ul>` : "",
    ].filter(Boolean).join("\n");
    const tocHtml = toc.length > 1 ? `<aside class="dx-toc" aria-label="On this page"><p class="jp-label">On this page</p><ol>${toc.map((h) => `<li${h.depth > 2 ? ' class="dx-sub"' : ""}><a href="#${h.id}">${esc(h.text)}</a></li>`).join("")}</ol></aside>` : "";
    const canonical = config.siteUrl && page ? `<link rel="canonical" href="${esc(config.siteUrl.replace(/\/$/, "") + config.base + dirOf(page))}">` : "";
    return `<!doctype html>
<html lang="en" data-root="${esc(url(""))}" data-search="${esc(a("search.json"))}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<meta name="color-scheme" content="light dark">
${canonical}
${logo ? `<link rel="icon" type="image/svg+xml" href="${a("favicon.svg")}">` : ""}
${preload.map((f) => `<link rel="preload" href="${url(f)}" as="font" type="font/woff2" crossorigin>`).join("\n")}
<script>${THEME_SCRIPT}</script>
<link rel="stylesheet" href="${a("docs.css")}">
</head>
<body>
<a class="jp-btn jp-btn--primary dx-skip" href="#main">Skip to content</a>
<header class="dx-top"><div class="jp-container dx-top__in">
<a class="dx-brand" href="${home}"><span class="dx-brand__name">${esc(config.project)}</span></a>
<span class="dx-top__sp"></span>
<form class="dx-search" role="search" onsubmit="return false"><input type="search" aria-label="Search the docs" placeholder="Search" autocomplete="off"><kbd aria-hidden="true">/</kbd><div class="dx-results" role="region" aria-label="Search results" aria-live="polite" hidden></div></form>
<button class="jp-btn jp-btn--ghost jp-btn--sm" type="button" data-theme-toggle>Auto</button>
${topLinks}
${logo ? `<a class="dx-logo dx-top__logo" href="${esc(logoTo)}" aria-label="${esc(config.project)}: home"><img class="dx-logo__light" src="${a("logo-light.svg")}" alt=""><img class="dx-logo__dark" src="${a("logo-dark.svg")}" alt=""></a>` : ""}
</div></header>
<div class="jp-container dx-shell${wide ? " dx-shell--wide" : ""}">
${wide ? "" : `<details class="dx-nav" open><summary>Menu</summary><nav class="dx-nav__body" aria-label="Documentation">\n${navHtml}\n</nav></details>`}
<main id="main" class="dx-main" tabindex="-1">
${main}
</main>
${wide ? "" : tocHtml}
</div>
<footer class="dx-foot"><div class="jp-container dx-foot__in"><span>${esc(config.project)} ${esc(version)}</span><span>Built with jupiter-docs${design?.tag ? ` and the Jupiter design system ${esc(design.tag)}` : ""}</span></div></footer>
<script src="${a("docs.js")}" defer></script>
</body>
</html>
`;
  }

  const titleOf = (p) => (p.id === "index" ? config.project : [p === p.project.index ? "" : p.meta.title, p.project.local ? "" : p.project.title, config.project].filter(Boolean).join(" · "));
  const badge = (p) => [p.meta.status && `<span class="jp-badge jp-badge--${{ stable: "ok", draft: "warn", deprecated: "danger" }[p.meta.status]}">${esc(p.meta.status)}</span>`, p.meta.audience && `<span class="jp-badge jp-badge--info">${esc(p.meta.audience)}</span>`].filter(Boolean).join("");
  const icon = (name) => (name ? graphicSvg(`icon/${name}`, root) ?? "" : "");
  const nPages = (n) => `${n} ${n === 1 ? "page" : "pages"}`;
  const release = (pr) => (pr.version ? `v${pr.version}` : pr.ref === "HEAD" ? "unreleased" : pr.ref && pr.ref !== "local" ? pr.ref : "");
  const sectionCards = (pr, url) => pr.nav.map((s) => `<section class="dx-card"><h2>${icon(s.icon)}${esc(s.title)}</h2>${s.summary ? `<p>${esc(s.summary)}</p>` : ""}<ul>${s.pages.map((p) => `<li><a href="${pageHref(url, p.id)}">${esc(p.meta.title)}</a></li>`).join("")}</ul></section>`).join("\n");
  const projectCards = (url) => others.filter((o) => o.index).map((o) => `<section class="dx-card"><h3>${icon(o.icon)}<a href="${pageHref(url, o.index.id)}">${esc(o.title)}</a></h3>${o.summary ? `<p>${esc(o.summary)}</p>` : ""}<p class="dx-card__meta">${esc([release(o), nPages(o.pages.length - 1)].filter(Boolean).join(" · "))}</p></section>`).join("\n");
  const body = (page, url) => (page.tree.length ? `<div class="dx-prose">${w.body(page, url)}</div>` : "");
  let files = 0; const write = (rel, data) => { emit(out, rel, data); files++; };

  for (const page of pages) {
    const url = makeUrl(config.base, page.id); const pr = page.project; let main;
    if (page.id === "index") {
      // the home page: the projects first, then the sections of this repository
      const first = hub.nav[0]?.pages[0] ?? others.find((o) => o.index)?.index; const art = config.hero ? graphicSvg(config.hero, root) : "";
      main = `<div class="dx-hero"><div><p class="jp-eyebrow">${esc(others.length ? nPages(pages.length - 1) + " in " + others.length + (others.length === 1 ? " project" : " projects") : version || "documentation")}</p><h1 class="dx-hero__title">${esc(config.project)}</h1><p class="dx-hero__lead">${esc(config.description || page.meta.summary)}</p><div class="dx-hero__act">${first ? `<a class="jp-btn jp-btn--primary" href="${pageHref(url, first.id)}">Start reading</a>` : ""}${config.repo ? `<a class="jp-btn jp-btn--secondary" href="${esc(config.repo)}" rel="noopener">Source</a>` : ""}</div></div>${art ? `<div class="dx-hero__art" aria-hidden="true">${art}</div>` : ""}</div>
<div class="dx-rule" aria-hidden="true">${graphicSvg("rule/end", root) ?? ""}</div>
${others.length ? `<h2 class="dx-group">Projects</h2>\n<div class="dx-cards">${projectCards(url)}</div>` : ""}
${others.length && hub.nav.length ? `<h2 class="dx-group">${esc(config.project)}</h2>` : ""}
<div class="dx-cards">${sectionCards(hub, url)}</div>
${page.tree.length ? `<div class="dx-landing-body">${body(page, url)}</div>` : ""}`;
      write("index.html", layout({ page, title: titleOf(page), desc: config.description || page.meta.summary, main, wide: true, url }));
      continue;
    }
    if (page === pr.index) {
      // the landing page of a project: what it is, where it comes from, its sections
      const meta = [release(pr) && `<span class="jp-badge jp-badge--info">${esc(release(pr))}</span>`, pr.url && `<a href="${esc(pr.url)}" rel="noopener">${esc(pr.repo)}</a>`].filter(Boolean).join("");
      main = `<nav class="dx-crumbs" aria-label="Breadcrumb"><ol><li><a href="${url("")}">Docs</a></li><li aria-current="page">${esc(pr.title)}</li></ol></nav>
<header class="dx-head"><h1 class="dx-title">${esc(pr.title)}</h1><p class="dx-lead">${esc(pr.summary || page.meta.summary)}</p>${meta ? `<div class="dx-meta">${meta}</div>` : ""}${pdfs.get(pr).length ? `<div class="dx-hero__act">${pdfs.get(pr).map((doc) => `<a class="jp-btn jp-btn--secondary" href="${esc(url(pdfRel(pr, doc)))}"${doc.summary ? ` title="${esc(doc.summary)}"` : ""}>${doc.id ? `${esc(doc.title)} (PDF)` : "Download the PDF"}</a>`).join("")}</div>` : ""}<div class="dx-graphic dx-graphic--rule" aria-hidden="true">${graphicSvg("rule/underline", root) ?? ""}</div></header>
<div class="dx-cards">${sectionCards(pr, url)}</div>
${page.tree.length ? `<div class="dx-landing-body">${body(page, url)}</div>` : ""}`;
      write(`${pageDir(page.id)}/index.html`, layout({ page, title: titleOf(page), desc: pr.summary || page.meta.summary, main, url }));
      continue;
    }
    const flat = pr.nav.flatMap((s) => s.pages); const i = flat.indexOf(page); const prev = flat[i - 1]; const next = flat[i + 1]; const sec = sectionOf(page);
    const crumbs = `<nav class="dx-crumbs" aria-label="Breadcrumb"><ol><li><a href="${url("")}">Docs</a></li>${!pr.local && pr.index ? `<li><a href="${pageHref(url, pr.index.id)}">${esc(pr.title)}</a></li>` : ""}${sec ? `<li>${esc(sec.title)}</li>` : ""}<li aria-current="page">${esc(page.meta.title)}</li></ol></nav>`;
    const pager = prev || next ? `<nav class="dx-pager" aria-label="Previous and next page">${prev ? `<a class="dx-prev" href="${pageHref(url, prev.id)}" rel="prev"><small>Previous</small><b>${esc(prev.meta.title)}</b></a>` : "<span></span>"}${next ? `<a class="dx-next" href="${pageHref(url, next.id)}" rel="next"><small>Next</small><b>${esc(next.meta.title)}</b></a>` : ""}</nav>` : "";
    const src = page.meta.source;
    main = `${crumbs}
<article>
<header class="dx-head"><h1 class="dx-title">${esc(page.meta.title)}</h1><p class="dx-lead">${esc(page.meta.summary)}</p>${badge(page) ? `<div class="dx-meta">${badge(page)}</div>` : ""}<div class="dx-graphic dx-graphic--rule" aria-hidden="true">${graphicSvg("rule/underline", root) ?? ""}</div></header>
<div class="dx-prose">
${w.body(page, url)}
</div>
</article>
${pager}
${src ? (src.url ? `<p class="dx-edit"><a href="${esc(src.url)}" rel="noopener">Source: ${esc(src.repo)} ${esc(src.ref)}</a></p>` : "") : config.repo ? `<p class="dx-edit"><a href="${esc(`${config.repo}/edit/${config.repoBranch}/${page.file}`)}" rel="noopener">Edit this page on the source repository</a></p>` : ""}`;
    write(`${pageDir(page.id)}/index.html`, layout({ page, title: titleOf(page), desc: page.meta.summary, main, toc: page.headings.filter((h) => h.depth <= 3 && h.depth > 1), url }));
  }

  // redirects: a small page at each old address that sends the reader (and a search engine, through the canonical link) to the new one
  for (const [from, to] of Object.entries(config.redirects ?? {})) {
    const target = pages.find((p) => p.id === to || p.id === `${to}/index`); const dir = from.replace(/^\/|\/$/g, ""); if (!target || !dir) continue;
    const rel = pageHref(makeUrl(config.base, dir), target.id); const abs = config.siteUrl ? config.siteUrl.replace(/\/$/, "") + config.base + dirOf(target) : rel;
    write(`${dir}/index.html`, `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>${esc(target.meta.title)}</title>\n<meta http-equiv="refresh" content="0; url=${esc(rel)}">\n<link rel="canonical" href="${esc(abs)}">\n<meta name="robots" content="noindex">\n</head>\n<body>\n<p>This page moved to <a href="${esc(rel)}">${esc(target.meta.title)}</a>.</p>\n</body>\n</html>\n`);
  }

  // 404: base-absolute URLs because it is served at any depth
  const u404 = makeUrl(config.base, null);
  write("404.html", layout({ page: null, title: `Page not found · ${config.project}`, desc: "Page not found", url: u404, wide: true, main: `<div class="dx-404"><p class="jp-eyebrow">404</p><h1 class="dx-title">Page not found</h1><p class="dx-lead">There is no page at this address. Search for it, or start from the <a href="${u404("")}">home page</a>.</p><div class="dx-graphic dx-graphic--spot" aria-hidden="true">${graphicSvg("spot/not-found", root) ?? ""}</div></div>` }));
  if (config.siteUrl) {
    const site = config.siteUrl.replace(/\/$/, "") + config.base;
    write("sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${pages.map((p) => `<url><loc>${esc(site + dirOf(p))}</loc></url>`).join("\n")}\n</urlset>\n`);
    write("robots.txt", `User-agent: *\nAllow: /\nSitemap: ${site}sitemap.xml\n`);
  }
  // llms.txt: every page with its summary, grouped by project, for agents that read the site
  const abs = config.siteUrl ? config.siteUrl.replace(/\/$/, "") + config.base : config.base;
  const lines = (pr) => pr.nav.flatMap((s) => s.pages).map((p) => `- [${p.meta.title}](${abs}${dirOf(p)}): ${p.meta.summary}`).join("\n");
  write("llms.txt", `# ${config.project}\n\n> ${config.description ?? ""}\n${[hub, ...others].filter((pr) => pr.nav.length).map((pr) => `\n## ${pr.local ? config.project : `${pr.title}${release(pr) ? ` ${release(pr)}` : ""}`}\n\n${pr.local || !pr.summary ? "" : `${pr.summary}\n\n`}${lines(pr)}\n`).join("")}`);
  write("_headers", `${config.base}assets/*\n  Cache-Control: public, max-age=31536000, immutable\n${config.base}*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n`);
  const count = (d) => readdirSync(d).reduce((n, f) => { const p = join(d, f); return n + (statSync(p).isDirectory() ? count(p) : 1); }, 0);
  return { out: config.siteOut, files: count(out) };
}
