// Platform Reader — document reader shell (no framework).
// Parsers run in a Rust/WebAssembly core (doccore) loaded lazily;
// PDF pages are rendered by pdf.js (also loaded lazily, only for PDFs).
// Single-file build: window.__SINGLE__ + embedded wasm (see tools/build.py).

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtSize = (n) => n < 1024 ? n + " B" : n < 1048576 ? (n / 1024).toFixed(1) + " KB" : (n / 1048576).toFixed(1) + " MB";
const fmtDate = (t) => { try { return new Date(t).toLocaleString("vi-VN"); } catch { return ""; } };

const SINGLE = !!window.__SINGLE__;
let docGen = 0;              // generation counter: async work checks it is still current
let cur = null;              // {kind,name,size,bytes,file,facade,tracker,urls:[],observers:[],zoom,applyZoom}
let coreEx = null, corePromise = null;

function toast(msg, ms = 3200) {
  const t = $("toast");
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast._h);
  toast._h = setTimeout(() => { t.hidden = true; }, ms);
}
function loading(on, text) {
  $("loading").hidden = !on;
  if (text) $("loadingText").textContent = text;
}
function nextFrame() { return new Promise((r) => requestAnimationFrame(r)); }

/* ================= theme ================= */
function applyDark(on) {
  document.documentElement.classList.toggle("dark", on);
  $("btnDark").textContent = on ? "Sáng" : "Tối";
  requestAnimationFrame(() => adjustDocContrast());
  const lds = $("libDarkState");
  if (lds) lds.textContent = on ? "Bật" : "Tắt";
  try { localStorage.setItem("reader-dark", on ? "1" : "0"); } catch {}
}
applyDark((() => { try { const v = localStorage.getItem("reader-dark"); if (v !== null) return v === "1"; } catch {} return matchMedia("(prefers-color-scheme: dark)").matches; })());
let themeName = (() => { try { return localStorage.getItem("reader-theme") || "warm"; } catch { return "warm"; } })();
let accentName = (() => { try { return localStorage.getItem("reader-accent") || "auto"; } catch { return "auto"; } })();
let bgPattern = (() => { try { return localStorage.getItem("reader-bgpattern") || "plain"; } catch { return "plain"; } })();
let frameStyle = (() => { try { return localStorage.getItem("reader-frame") || "standard"; } catch { return "standard"; } })();
function applyTheme() {
  document.documentElement.dataset.theme = themeName;
  document.querySelectorAll("[data-theme-val]").forEach((b) => b.classList.toggle("active", b.dataset.themeVal === themeName));
}
function applyAccent() {
  if (accentName === "auto") delete document.documentElement.dataset.accent;
  else document.documentElement.dataset.accent = accentName;
  document.querySelectorAll("[data-accent-val]").forEach((b) => b.classList.toggle("active", b.dataset.accentVal === accentName));
}
function applyFrame() {
  document.body.dataset.frame = frameStyle;
  document.querySelectorAll("[data-frame-val]").forEach((b) => b.classList.toggle("active", b.dataset.frameVal === frameStyle));
}
function applyBgPattern() {
  document.body.dataset.bg = bgPattern;
  document.querySelectorAll("[data-bg-val]").forEach((b) => b.classList.toggle("active", b.dataset.bgVal === bgPattern));
}
let bgParams = (() => {
  try {
    const v = JSON.parse(localStorage.getItem("reader-bg-params") || "null");
    if (v && isFinite(v.op) && isFinite(v.blur) && isFinite(v.bright)) return v;
  } catch {}
  return { op: 22, blur: 10, bright: 90 };
})();
let bgParamsRaf = false;
let bgSrcDataUrl = null, bgBakedKey = "", bgBakeTimer = null;
/* Bake blur+brightness into a downscaled bitmap once (debounced): a live CSS
   filter on a fullscreen fixed layer forces a GPU re-filter every scroll
   frame; a baked texture is composited for free, like a native layer. */
async function bakeBgImage() {
  const src = bgSrcDataUrl;
  if (!src) return;
  const key = bgParams.blur + "|" + bgParams.bright + "|" + src.length;
  if (key === bgBakedKey) return;
  try {
    const img = new Image();
    img.src = src;
    await (img.decode ? img.decode() : new Promise((r) => { img.onload = r; img.onerror = r; }));
    if (src !== bgSrcDataUrl) return;
    const maxW = Math.min(1280, Math.max(1, innerWidth || 1280), img.naturalWidth || 1280);
    const scale = maxW / Math.max(1, img.naturalWidth);
    const pad = Math.ceil(bgParams.blur * 2) + 2;
    const c = document.createElement("canvas");
    c.width = Math.round(img.naturalWidth * scale) + pad * 2;
    c.height = Math.round(img.naturalHeight * scale) + pad * 2;
    const ctx = c.getContext("2d");
    ctx.filter = `blur(${bgParams.blur}px) brightness(${bgParams.bright / 100})`;
    ctx.drawImage(img, pad, pad, img.naturalWidth * scale, img.naturalHeight * scale);
    const layer = $("bgLayer");
    if (!layer || src !== bgSrcDataUrl) return;
    bgBakedKey = key;
    layer.style.backgroundImage = `url(${c.toDataURL("image/jpeg", 0.85)})`;
    layer.style.filter = "none";
  } catch { /* keep the CSS-filter path */ }
}
function bgParamsKey() { return bgParams.blur + "|" + bgParams.bright + "|" + (bgSrcDataUrl ? bgSrcDataUrl.length : 0); }
function applyBgParams() {
  if (bgParamsRaf) return;
  bgParamsRaf = true;
  requestAnimationFrame(() => {
    bgParamsRaf = false;
    const l = $("bgLayer");
    if (l) {
      l.style.opacity = String(bgParams.op / 100);
      // Live filter only while the baked bitmap for these settings is stale.
      if (bgSrcDataUrl && bgBakedKey !== bgParamsKey()) {
        l.style.filter = `blur(${bgParams.blur}px) brightness(${bgParams.bright / 100})`;
      }
    }
    if (bgSrcDataUrl) { clearTimeout(bgBakeTimer); bgBakeTimer = setTimeout(bakeBgImage, 160); }
    document.documentElement.style.setProperty("--glass-blur", (6 + bgParams.blur) + "px");
    const setOut = (id, v) => { const o = $(id); if (o) o.textContent = v; };
    setOut("bgOpOut", bgParams.op + "%");
    setOut("bgBlurOut", bgParams.blur + "px");
    setOut("bgBrightOut", bgParams.bright + "%");
    for (const [id, key] of [["bgOp", "op"], ["bgBlur", "blur"], ["bgBright", "bright"]]) {
      const el = $(id);
      if (el && document.activeElement !== el) el.value = String(bgParams[key]);
    }
  });
}
function applyBgImage(dataUrl) {
  bgSrcDataUrl = dataUrl || null;
  bgBakedKey = "";
  const layer = $("bgLayer");
  const has = !!dataUrl;
  document.body.classList.toggle("has-bgimg", has);
  if (layer) {
    layer.hidden = !has;
    if (has) layer.style.backgroundImage = `url(${dataUrl})`;
  }
  const bl = $("btnBgImageLabel");
  if (bl) bl.textContent = has ? "Đổi ảnh nền…" : "Ảnh nền của bạn…";
  const bc = $("btnBgClear");
  if (bc) bc.hidden = !has;
  const fs = $("bgParams");
  if (fs) fs.disabled = !has;
  applyBgParams();
}
function applyThemePrefs() {
  applyTheme();
  applyAccent();
  applyFrame();
  applyBgPattern();
  try {
    const img = localStorage.getItem("reader-bg-img");
    if (img) applyBgImage(img);
  } catch {}
}
applyThemePrefs();
$("btnDark").onclick = () => applyDark(!document.documentElement.classList.contains("dark"));

/* ================= IndexedDB (recent files) ================= */
let idbDb = null;
function idbOpen() {
  if (idbDb) return Promise.resolve(idbDb);
  if (SINGLE || !window.indexedDB) return Promise.resolve(null);
  return new Promise((res) => {
    const rq = indexedDB.open("docreader", 1);
    rq.onupgradeneeded = () => { rq.result.createObjectStore("files", { keyPath: "id" }); };
    rq.onsuccess = () => { idbDb = rq.result; res(idbDb); };
    rq.onerror = () => res(null);
  });
}
async function idbAll() {
  const db = await idbOpen(); if (!db) return [];
  return new Promise((res) => {
    const tx = db.transaction("files", "readonly").objectStore("files").getAll();
    tx.onsuccess = () => res((tx.result || []).sort((a, b) => b.at - a.at).slice(0, 50));
    tx.onerror = () => res([]);
  });
}
async function idbPut(rec) {
  const db = await idbOpen(); if (!db) return;
  return new Promise((res) => {
    const tx = db.transaction("files", "readwrite");
    tx.objectStore("files").put(rec);
    tx.oncomplete = () => res(); tx.onerror = () => res();
  });
}
async function idbGet(id) {
  const db = await idbOpen(); if (!db) return null;
  return new Promise((res) => {
    const rq = db.transaction("files", "readonly").objectStore("files").get(id);
    rq.onsuccess = () => res(rq.result || null); rq.onerror = () => res(null);
  });
}
async function idbDelete(id) {
  const db = await idbOpen(); if (!db) return;
  return new Promise((res) => {
    const tx = db.transaction("files", "readwrite");
    tx.objectStore("files").delete(id);
    tx.oncomplete = () => res(); tx.onerror = () => res();
  });
}
async function saveRecent(file, forcedId) {
  if (file.size > 150 * 1024 * 1024) return; // too big for comfortable IDB storage
  try {
    const existing = await idbAll();
    for (const rec of existing) {
      if (rec.name === file.name && rec.size === file.size) await idbDelete(rec.id);
    }
  } catch {}
  const id = forcedId || (Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8));
  await idbPut({ id, name: file.name, size: file.size, type: file.type || "", at: Date.now(), blob: file });
}
async function saveThumb(value, isHtml) {
  if (!cur?.recordId || cur.thumbSaved) return;
  cur.thumbSaved = true;
  try {
    let rec = await idbGet(cur.recordId);
    if (!rec) {
      // the IDB record may still be being written by saveRecent (race on fast opens)
      await new Promise((r) => setTimeout(r, 350));
      rec = await idbGet(cur.recordId);
    }
    if (!rec) { cur.thumbSaved = false; return; }
    if (isHtml) rec.thumbHtml = value; else rec.thumb = value;
    await idbPut(rec);
    renderRecent();
  } catch {}
}
function makeCoverHtml(title, snippet, label) {
  return `<div class="tc-kind">${esc(label || "")}</div><div class="tc-title">${esc(title || "Tài liệu")}</div><div class="tc-snip">${esc(snippet || "")}</div>`;
}
function drawGridThumb(rowsRaw) {
  try {
    const rows = (rowsRaw || []).slice(0, 14);
    if (!rows.length) return null;
    const ncols = Math.max(1, Math.min(8, ...rows.map((r) => r.length)));
    const c = document.createElement("canvas");
    c.width = 360; c.height = 260;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, 360, 260);
    const cw = 360 / ncols, chh = 260 / rows.length;
    ctx.font = "9px sans-serif";
    rows.forEach((row, ri) => {
      for (let ci = 0; ci < ncols; ci++) {
        const raw = row[ci];
        const text = Array.isArray(raw) ? String(raw[0] ?? "") : String(raw ?? "");
        const code = Array.isArray(raw) ? String(raw[1] ?? "") : "";
        const bgTok = code.split(";").find((t) => t.startsWith("bg:"));
        ctx.fillStyle = bgTok ? bgTok.slice(3) : "#ffffff";
        ctx.fillRect(ci * cw, ri * chh, cw, chh);
        ctx.strokeStyle = "#d8d5cd";
        ctx.strokeRect(ci * cw + 0.5, ri * chh + 0.5, cw - 1, chh - 1);
        if (text) {
          ctx.fillStyle = "#222";
          ctx.fillText(text.slice(0, 18), ci * cw + 4, ri * chh + chh / 2 + 3, cw - 8);
        }
      }
    });
    return c.toDataURL("image/jpeg", 0.72);
  } catch { return null; }
}
function restoreScrollY() {
  const y = cur?.restorePos?.scrollY;
  if (y) setTimeout(() => scrollTo({ top: y, behavior: "instant" }), 120);
}
let progTimer = null;
function saveProgress(data, label, progress) {
  const rid = cur?.recordId;
  if (!rid) return;
  clearTimeout(progTimer);
  progTimer = setTimeout(async () => {
    try {
      const rec = await idbGet(rid);
      if (!rec) return;
      rec.pos = { ...(rec.pos || {}), ...data };
      if (label) rec.posLabel = label;
      if (progress != null) rec.progress = progress;
      rec.at = Date.now();
      await idbPut(rec);
    } catch {}
  }, 350);
}
function adjustDocContrast() {
  const dark = document.documentElement.classList.contains("dark");
  const marked = document.querySelectorAll("[data-darkfix]");
  if (!dark) {
    marked.forEach((el) => {
      const orig = el.dataset.origColor || "";
      delete el.dataset.darkfix;
      delete el.dataset.origColor;
      if (orig) el.style.color = orig; else el.style.color = "";
    });
    return;
  }
  const parseRgb = (str) => {
    const m = (str || "").match(/rgba?\(\s*(\d+)\D+(\d+)\D+(\d+)/);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  };
  const lum = (c) => {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
  };
  const paint = (el, decl) => {
    if (el.dataset.darkfix) return;
    el.dataset.darkfix = "1";
    el.dataset.origColor = el.style.color || "";
    el.style.color = decl;
  };
  // 1) light-shaded cells/blocks keep dark text (they stay light in dark mode)
  document.querySelectorAll('.page-sheet [style*="background"], .doc-body [style*="background"]').forEach((el) => {
    const bg = parseRgb(getComputedStyle(el).backgroundColor);
    if (bg && lum(bg) > 0.5 && !el.style.color) paint(el, "#1c1a17");
  });
  // 2) too-dark explicit text on the dark page gets lightened (hue preserved),
  //    unless it sits on a light shaded surface handled above
  document.querySelectorAll('.page-sheet span[style*="color:"], .doc-body span[style*="color:"]').forEach((el) => {
    if (el.dataset.darkfix) return;
    const surf = el.closest('[style*="background"]');
    if (surf) {
      const sbg = parseRgb(getComputedStyle(surf).backgroundColor);
      if (sbg && lum(sbg) > 0.5) return;
    }
    const c = parseRgb(getComputedStyle(el).color);
    if (!c || lum(c) >= 0.3) return;
    const m = (v) => Math.round(v + (255 - v) * 0.45);
    paint(el, `rgb(${m(c[0])}, ${m(c[1])}, ${m(c[2])})`);
  });
}
/* Scroll-position tracking without layout reads: an IntersectionObserver
   keeps cur.tracker.idx current, so the scroll handler never calls
   getBoundingClientRect over every page (forced reflow per scroll tick). */
function trackCurrentPage(els, kind) {
  if (!cur || !els.length) return;
  const tracker = { kind, total: els.length, idx: 0 };
  cur.tracker = tracker;
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (e.isIntersecting) tracker.idx = Number(e.target.dataset.trackIdx || 0);
    }
  }, { rootMargin: "-40% 0px -55% 0px", threshold: 0 });
  els.forEach((el, i) => { el.dataset.trackIdx = String(i); io.observe(el); });
  trackObserver(io);
}
function currentProgressInfo() {
  if (!cur) return null;
  const tk = cur.tracker;
  if (tk && (cur.kind === "docx" || cur.kind === "pdf" || cur.kind === "pptx")) {
    const idx = Math.min(tk.idx, tk.total - 1);
    const word = cur.kind === "pptx" ? "Slide" : "Trang";
    const key = cur.kind === "pptx" ? "slide" : "page";
    return { data: { [key]: idx, scrollY: scrollY }, label: `${word} ${idx + 1}/${tk.total}`, progress: tk.total > 1 ? idx / (tk.total - 1) : 1 };
  }
  const vh = innerHeight;
  const findIdx = (els) => {
    let idx = 0;
    els.forEach((el, i) => { const r = el.getBoundingClientRect(); if (r.top <= vh * 0.4) idx = i; });
    return idx;
  };
  if (cur.kind === "docx") {
    const sheets = [...document.querySelectorAll(".page-sheet")];
    if (!sheets.length) return null;
    const idx = findIdx(sheets);
    return { data: { page: idx, scrollY: scrollY }, label: `Trang ${idx + 1}/${sheets.length}`, progress: sheets.length > 1 ? idx / (sheets.length - 1) : 1 };
  }
  if (cur.kind === "pdf") {
    const pages = [...document.querySelectorAll(".pdf-page")];
    if (!pages.length) return null;
    const idx = findIdx(pages);
    return { data: { page: idx, scrollY: scrollY }, label: `Trang ${idx + 1}/${pages.length}`, progress: pages.length > 1 ? idx / (pages.length - 1) : 1 };
  }
  if (cur.kind === "pptx") {
    const secs = [...document.querySelectorAll(".slide")];
    if (!secs.length) return null;
    const idx = findIdx(secs);
    return { data: { slide: idx, scrollY: scrollY }, label: `Slide ${idx + 1}/${secs.length}`, progress: secs.length > 1 ? idx / (secs.length - 1) : 1 };
  }
  if (cur.kind === "epub") {
    const total = cur.epubTotal || 1;
    const ci = cur.epubChapter || 0;
    return { data: { chapter: ci, scrollY: scrollY }, label: `Chương ${ci + 1}`, progress: total > 1 ? ci / (total - 1) : 1 };
  }
  if (cur.kind === "xlsx") {
    const wrap = document.querySelector(".sheet-wrap");
    const st = cur.sheetState;
    if (!wrap || !st) return null;
    const max = Math.max(1, wrap.scrollHeight - wrap.clientHeight);
    return { data: { sheet: st.idx, sheetScroll: wrap.scrollTop }, label: st.sheets?.[st.idx]?.name || null, progress: max > 0 ? wrap.scrollTop / max : 0 };
  }
  if (scrollY > 0) return { data: { scrollY: scrollY }, label: null, progress: null };
  return null;
}
let lastProgAt = 0;
window.addEventListener("scroll", () => {
  if (!cur || !$("homeView").hidden) return;
  const now = Date.now();
  if (now - lastProgAt < 220) return;
  lastProgAt = now;
  const info = currentProgressInfo();
  if (info) saveProgress(info.data, info.label, info.progress);
}, { passive: true });

let backfillRunning = false;
let backfillAbort = false;
async function generateThumbForRecord(rec) {
  const fresh = (await idbGet(rec.id)) || rec;
  const blob = fresh.blob;
  if (!blob) return;
  const setT = async (v, isHtml) => {
    const r2 = await idbGet(rec.id);
    if (!r2) return;
    if (isHtml) r2.thumbHtml = v; else r2.thumb = v;
    await idbPut(r2);
  };
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const kind = detectKind(rec.name, bytes);
  try {
    if (kind === "image") {
      const bm = await createImageBitmap(blob);
      const tw = 360, th = Math.max(1, Math.round(tw * bm.height / Math.max(1, bm.width)));
      const c = document.createElement("canvas");
      c.width = tw; c.height = th;
      c.getContext("2d").drawImage(bm, 0, 0, tw, th);
      bm.close?.();
      await setT(c.toDataURL("image/jpeg", 0.72), false);
    } else if (kind === "pdf") {
      const pdfjs = await loadPdfJs();
      const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
      try {
        const page = await doc.getPage(1);
        const base = page.getViewport({ scale: 1 });
        const tvp = page.getViewport({ scale: 360 / base.width });
        const c = document.createElement("canvas");
        c.width = Math.floor(tvp.width); c.height = Math.floor(tvp.height);
        await page.render({ canvasContext: c.getContext("2d"), viewport: tvp }).promise;
        await setT(c.toDataURL("image/jpeg", 0.72), false);
      } finally { doc.destroy?.(); }
    } else if (kind === "xlsx") {
      const fac = await coreOpen(1, bytes);
      try {
        const rows = await fac.rows(0, 0, 14);
        const u = drawGridThumb(rows);
        if (u) await setT(u, false);
      } finally { fac.close(); }
    } else if (kind === "docx" || kind === "odt" || kind === "epub" || kind === "pptx") {
      const fac = await coreOpen(CORE_CODE[kind], bytes);
      try {
        if (backfillAbort) return;
        if (kind === "docx" || kind === "odt") {
          const html = await fac.text();
          const d = document.createElement("div");
          d.innerHTML = html;
          const title = d.querySelector("h1, h2")?.textContent?.trim() || rec.name.replace(/\.[^.]+$/, "");
          const snip = (d.querySelector("p")?.textContent || "").trim().slice(0, 220);
          await setT(makeCoverHtml(title, snip, kind.toUpperCase()), true);
        } else if (kind === "epub") {
          const j = await fac.textJSON();
          const ch = j.chapters?.[0];
          await setT(makeCoverHtml(ch?.title || rec.name.replace(/\.[^.]+$/, ""), (ch?.html || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 220), "EPUB"), true);
        } else {
          const j = await fac.textJSON();
          const d = document.createElement("div");
          d.innerHTML = j.slides?.[0] || "";
          const title = d.querySelector("h1")?.textContent?.trim() || rec.name.replace(/\.[^.]+$/, "");
          const snip = (d.querySelector("p")?.textContent || "").trim().slice(0, 220);
          await setT(makeCoverHtml(title, snip, "PowerPoint"), true);
        }
      } finally { fac.close(); }
    } else if (["txt", "md", "html", "rtf", "csv"].includes(kind)) {
      const text = decodeDocText(bytes);
      if (kind === "csv") {
        const u = drawGridThumb(csvParse(text).slice(0, 14).map((r) => r.map((c) => [c])));
        if (u) await setT(u, false);
      } else {
        const title = text.match(/^#\s+(.+)$/m)?.[1] || text.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1] || rec.name.replace(/\.[^.]+$/, "");
        await setT(makeCoverHtml(title, text.replace(/[#>*`]/g, " ").replace(/\s+/g, " ").trim().slice(0, 220), kind.toUpperCase()), true);
      }
    }
  } catch {}
}
async function backfillThumbs(items) {
  if (backfillRunning || cur) return;
  const missing = items.filter((r) => !r.thumb && !r.thumbHtml);
  if (!missing.length) return;
  backfillRunning = true;
  backfillAbort = false;
  for (const rec of missing) {
    if (cur || backfillAbort) break;
    await generateThumbForRecord(rec);
  }
  backfillRunning = false;
  if (!cur) renderRecent();
}

function thumbElFor(rec) {
  const thumb = document.createElement("div");
  thumb.className = "thumb";
  const ext0 = (rec.name.split(".").pop() || "").toLowerCase();
  const cat0 = { pdf: "pdf", docx: "docx", docm: "docx", xlsx: "xlsx", xlsm: "xlsx", xls: "xlsx", ods: "xlsx", csv: "xlsx", pptx: "pptx", ppsx: "pptx", epub: "epub", png: "img", jpg: "img", jpeg: "img", gif: "img", webp: "img", svg: "img" }[ext0] || "txt";
  thumb.classList.add("thumb-" + cat0);
  if (rec.thumb) {
    const im = document.createElement("img");
    im.src = rec.thumb; im.alt = "";
    im.loading = "lazy"; im.decoding = "async"; im.fetchPriority = "low";
    thumb.append(im);
  } else if (rec.thumbHtml) {
    const cov = document.createElement("div");
    cov.className = "thumb-cover";
    cov.innerHTML = rec.thumbHtml;
    thumb.append(cov);
  } else {
    const badge = document.createElement("span");
    const ext = (rec.name.split(".").pop() || "").toLowerCase();
    const bcat = { pdf: "pdf", docx: "docx", docm: "docx", xlsx: "xlsx", xlsm: "xlsx", xls: "xlsx", ods: "xlsx", csv: "xlsx", pptx: "pptx", ppsx: "pptx", epub: "epub", png: "img", jpg: "img", jpeg: "img", gif: "img", webp: "img", svg: "img" }[ext] || "txt";
    badge.className = "rbadge " + bcat;
    badge.textContent = (ext || "file").toUpperCase().slice(0, 5);
    thumb.append(badge);
  }
  if (rec.progress > 0.02) {
    const bar = document.createElement("div");
    bar.className = "prog";
    bar.innerHTML = `<i style="width:${Math.round(rec.progress * 100)}%"></i>`;
    thumb.append(bar);
  }
  const menuBtn = document.createElement("button");
  menuBtn.type = "button";
  menuBtn.className = "pin-menu";
  menuBtn.title = "Tùy chọn";
  menuBtn.setAttribute("aria-label", "Tùy chọn cho " + rec.name);
  menuBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="19" cy="12" r="1.9"/></svg>';
  menuBtn.onclick = (e) => {
    e.stopPropagation();
    openPinMenu(rec, menuBtn);
  };
  thumb.append(menuBtn);
  return thumb;
}
let pinRec = null;
function closePinMenu() {
  const m = $("pinMenu");
  if (m) m.hidden = true;
  pinRec = null;
}
let pinOpenedAt = 0;
function openPinMenu(rec, anchorBtn) {
  const m = $("pinMenu");
  if (!m) return;
  pinRec = rec;
  pinOpenedAt = Date.now();
  const resumeBtn = $("pinResume");
  if (resumeBtn) {
    const show = rec.progress > 0.02 && rec.progress < 0.98;
    resumeBtn.hidden = !show;
    resumeBtn.textContent = rec.posLabel ? `Đọc tiếp · ${rec.posLabel}` : "Đọc tiếp";
  }
  m.hidden = false;
  const r = anchorBtn.getBoundingClientRect();
  const mw = m.offsetWidth, mh = m.offsetHeight;
  let left = Math.min(Math.max(8, r.right - mw), Math.max(8, innerWidth - mw - 8));
  let top = r.bottom + 6;
  if (top + mh > innerHeight - 8) top = Math.max(8, r.top - mh - 6);
  m.style.left = left + "px";
  m.style.top = top + "px";
}
document.addEventListener("pointerdown", (e) => {
  const m = $("pinMenu");
  if (!m || m.hidden) return;
  if (!m.contains(e.target) && !e.target.closest?.(".pin-menu")) closePinMenu();
}, true);
window.addEventListener("scroll", () => {
  if (Date.now() - pinOpenedAt < 500) return; // ignore the focus-scroll right after opening
  closePinMenu();
}, { passive: true });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closePinMenu(); });
const pinMenuEl = $("pinMenu");
if (pinMenuEl) {
  pinMenuEl.addEventListener("click", async (e) => {
    const act = e.target.closest?.("button")?.dataset.act;
    if (!act || !pinRec) return;
    const rec = pinRec;
    closePinMenu();
    if (act === "open" || act === "resume") {
      openRecord(rec);
    } else if (act === "info") {
      toast(`${rec.name} · ${fmtSize(rec.size)}${rec.posLabel ? " · " + rec.posLabel : ""} · mở ${fmtDate(rec.at)}`, 6000);
    } else if (act === "del") {
      await idbDelete(rec.id);
      renderRecent();
    }
  });
}
async function openRecord(rec) {
  try {
    const fresh = (await idbGet(rec.id)) || rec;
    await openFile(new File([fresh.blob], fresh.name, { type: fresh.type }), { recordId: fresh.id, pos: fresh.pos });
  } catch (e) {
    toast("Không mở được: " + (e.message || e));
  }
}
function renderContinue(items) {
  const shelf = $("continueShelf");
  const row = $("continueRow");
  if (!shelf || !row) return;
  row.replaceChildren();
  const cont = items.filter((r) => r.progress > 0.03 && r.progress < 0.97);
  shelf.hidden = cont.length === 0;
  for (const rec of cont) {
    const card = document.createElement("div");
    card.className = "cont-card";
    card.append(thumbElFor(rec));
    const t = document.createElement("div");
    t.className = "cont-title"; t.textContent = rec.name;
    const m = document.createElement("div");
    m.className = "cont-meta";
    m.textContent = [rec.posLabel, fmtSize(rec.size)].filter(Boolean).join(" · ");
    card.append(t, m);
    card.title = rec.name;
    card.setAttribute("aria-label", rec.name);
    card.onclick = () => openRecord(rec);
    row.append(card);
  }
}
let viewMode = (() => { try { return localStorage.getItem("reader-list-mode") || "grid"; } catch { return "grid"; } })();
let libQuery = "";
async function renderRecent() {
  const list = $("recentList");
  if (!list) return;
  list.replaceChildren();
  list.classList.toggle("gridmode", viewMode === "grid");
  document.querySelectorAll("[data-vmode]").forEach((b) => b.classList.toggle("active", b.dataset.vmode === viewMode));
  const allItems = await idbAll();
  const items = libQuery ? allItems.filter((r) => r.name.toLowerCase().includes(libQuery)) : allItems;
  $("recentEmpty").hidden = items.length > 0;
  $("recentEmpty").textContent = libQuery ? "Không có tài liệu nào khớp với tìm kiếm." : "Chưa có file nào — file bạn mở sẽ hiện ở đây để mở lại nhanh, kể cả khi mất mạng.";
  renderContinue(libQuery ? [] : allItems);
  for (const rec of items) {
    const li = document.createElement("li");
    const thumb = thumbElFor(rec);
    thumb.style.cursor = "pointer";
    thumb.title = rec.name;
    const mid = document.createElement("div"); mid.className = "rname";
    const titleEl = document.createElement("div");
    titleEl.className = "rtitle"; titleEl.textContent = rec.name;
    const metaEl = document.createElement("div");
    metaEl.className = "rmeta";
    metaEl.textContent = [rec.posLabel, fmtSize(rec.size), fmtDate(rec.at)].filter(Boolean).join(" · ");
    mid.append(titleEl, metaEl);
    const del = document.createElement("button");
    del.className = "rdel"; del.type = "button"; del.textContent = "Xóa";
    del.setAttribute("aria-label", "Xóa khỏi danh sách: " + rec.name);
    del.onclick = async () => { await idbDelete(rec.id); renderRecent(); };
    const go = () => openRecord(rec);
    thumb.onclick = go;
    mid.onclick = go;
    li.append(thumb, mid, del);
    list.append(li);
  }
  setTimeout(() => backfillThumbs(allItems), 700);
}

/* ================= WASM core: Worker backend (PWA) + sync fallback =================
   Parsers run in a Web Worker so a big DOCX/XLSX parse never blocks scrolling,
   touch or the spinner. The single-file build (and any browser where Worker
   boot fails) uses the same facade over an in-page instance. WASM is compiled
   with instantiateStreaming/async init — never initSync on the hot path. */
const dec = new TextDecoder();
let coreWorker = null, coreWorkerReady = null, workerSeq = 0;
const workerPending = new Map();

function workerCall(msg, transfer) {
  return new Promise((resolve, reject) => {
    const seq = ++workerSeq;
    workerPending.set(seq, { resolve, reject });
    try { coreWorker.postMessage({ seq, ...msg }, transfer || []); }
    catch (e) { workerPending.delete(seq); reject(e); }
  });
}
function ensureWorker() {
  if (coreWorkerReady) return coreWorkerReady;
  coreWorkerReady = (async () => {
    if (SINGLE || typeof Worker === "undefined") throw new Error("worker-unavailable");
    const w = new Worker(new URL("./core-worker.js", import.meta.url), { type: "module" });
    coreWorker = w;
    w.onmessage = (ev) => {
      const m = ev.data || {};
      if (m.ready === true || m.ready === false) { w._ready(m); return; }
      const p = workerPending.get(m.seq);
      if (!p) return;
      workerPending.delete(m.seq);
      if (m.ok) p.resolve(m); else p.reject(new Error(m.error || "Lỗi lõi đọc tài liệu."));
    };
    w.onerror = (e) => {
      for (const p of workerPending.values()) p.reject(new Error("Lõi đọc tài liệu ngừng hoạt động."));
      workerPending.clear();
    };
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Lõi đọc tài liệu khởi động quá lâu.")), 15000);
      w._ready = (m) => { clearTimeout(timer); if (m.ready) resolve(); else reject(new Error(m.error || "Không khởi động được lõi đọc tài liệu.")); };
    });
    return w;
  })();
  coreWorkerReady.catch(() => { coreWorkerReady = null; coreWorker = null; });
  return coreWorkerReady;
}
async function gunzipB64(b64) {
  const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  if (typeof DecompressionStream !== "function") throw new Error("Trình duyệt này không giải nén được lõi tích hợp trong file. Hãy dùng bản PWA (link) thay thế.");
  const ds = new DecompressionStream("gzip");
  const readPromise = new Response(ds.readable).arrayBuffer();
  const w = ds.writable.getWriter();
  await w.write(bin); await w.close();
  return new Uint8Array(await readPromise);
}
/* In-page instance: single-file build, or fallback when the Worker cannot boot. */
async function loadSyncCore() {
  if (coreEx) return coreEx;
  if (!corePromise) {
    corePromise = (async () => {
      if (SINGLE) {
        const bytes = await gunzipB64(window.__WASM_GZ_B64__);
        coreEx = await window.__initCore(bytes);
      } else {
        const glue = await import("./doccore.js");
        // Async streaming compile (background thread); initSync only if that fails.
        try { coreEx = await glue.default(fetch("./doccore_bg.wasm")); }
        catch {
          const resp = await fetch("./doccore_bg.wasm");
          if (!resp.ok) throw new Error("Không tải được lõi đọc tài liệu (HTTP " + resp.status + ")");
          coreEx = glue.initSync({ module: await resp.arrayBuffer() });
        }
      }
      return coreEx;
    })();
  }
  return corePromise;
}
function unpack(ex, packed) {
  const p = BigInt(packed);
  const ptr = Number(p & 0xffffffffn), len = Number(p >> 32n);
  if (len === 0) return new Uint8Array(0);
  const out = new Uint8Array(ex.memory.buffer).slice(ptr, ptr + len);
  ex.doc_free(ptr, len);
  return out;
}
function coreStr(ex, packed) { return dec.decode(unpack(ex, packed)); }
function coreWrite(ex, data) { const ptr = ex.doc_alloc(data.length); new Uint8Array(ex.memory.buffer).set(data, ptr); return ptr; }
function parseCoreJSON(txt) {
  const j = JSON.parse(txt);
  if (j && j.error) throw new Error(j.error);
  return j;
}
/* Opens a document session. Returns a facade:
   { id, meta(), text(), textJSON(), rows(sheet,start,n), entry(name), close() } */
async function coreOpen(kindCode, bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  try {
    await ensureWorker();
  } catch { /* fall through to the in-page core below */ }
  if (coreWorker && coreWorkerReady) {
    let opened = null;
    try {
      // Transfer a copy: the caller keeps its own bytes (pdf.js, re-open).
      const copy = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
      opened = await workerCall({ op: "open", kind: kindCode, buf: copy }, [copy]);
    } catch (e) {
      if (!opened) throw e;
    }
    if (opened) {
      const id = opened.id;
      const fac = {
        id, closed: false,
        async meta() { return parseCoreJSON((await workerCall({ op: "meta", id })).text); },
        async text() { return (await workerCall({ op: "text", id })).text; },
        async textJSON() { return parseCoreJSON((await workerCall({ op: "text", id })).text); },
        async rows(sheet, start, n) { return parseCoreJSON((await workerCall({ op: "rows", id, sheet, start, n })).text); },
        async find(sheets, ql) { return parseCoreJSON((await workerCall({ op: "find", id, sheets: (sheets || []).map((s) => s.stored || 0), q: ql })).text); },
        async entry(name) { return new Uint8Array((await workerCall({ op: "entry", id, name })).buf); },
        close() { if (!fac.closed) { fac.closed = true; workerCall({ op: "close", id }).catch(() => {}); } },
      };
      return fac;
    }
  }
  const ex = await loadSyncCore();
  const ptr = coreWrite(ex, u8);
  const id = ex.doc_open(kindCode, ptr, u8.length);
  ex.doc_free(ptr, u8.length);
  if (!id) {
    let msg = "Không đọc được tài liệu.";
    try { msg = JSON.parse(coreStr(ex, ex.doc_last_error())).error || msg; } catch {}
    throw new Error(msg);
  }
  const fac = {
    id, closed: false,
    async meta() { return parseCoreJSON(coreStr(ex, ex.doc_meta(id))); },
    async text() { return coreStr(ex, ex.doc_text(id)); },
    async textJSON() { return parseCoreJSON(coreStr(ex, ex.doc_text(id))); },
    async rows(sheet, start, n) { return parseCoreJSON(coreStr(ex, ex.doc_rows(id, sheet, start, n))); },
    async find(sheets, ql) {
      const hits = [];
      for (let s = 0; s < (sheets || []).length && hits.length < 60; s++) {
        let start = 0;
        const stored = sheets[s].stored || 0;
        while (start < stored && hits.length < 60) {
          const rows = await fac.rows(s, start, 400);
          if (!rows.length) break;
          rows.forEach((row, ri) => row.forEach((c, ci) => {
            if (hits.length >= 60) return;
            const t = Array.isArray(c) ? String(c[0] ?? "") : String(c ?? "");
            if (t.toLowerCase().includes(ql)) hits.push({ s, r: start + ri, c: ci });
          }));
          start += rows.length;
        }
      }
      return hits;
    },
    async entry(name) {
      const nb = new TextEncoder().encode(name);
      const p = coreWrite(ex, nb);
      const packed = ex.doc_entry(id, p, nb.length);
      ex.doc_free(p, nb.length);
      let bytes = unpack(ex, packed);
      if (/\.wmf$/i.test(name) && bytes.length && typeof ex.doc_wmf_svg === "function") {
        try {
          const wp = coreWrite(ex, bytes);
          const sp = ex.doc_wmf_svg(wp, bytes.length);
          ex.doc_free(wp, bytes.length);
          const svg = coreStr(ex, sp);
          bytes = svg ? new TextEncoder().encode(svg) : new Uint8Array(0);
        } catch { bytes = new Uint8Array(0); }
      }
      return bytes;
    },
    close() { if (!fac.closed) { fac.closed = true; try { ex.doc_close(id); } catch {} } },
  };
  return fac;
}
/* Pre-boot the worker (+WASM compile) off the critical path: on an idle
   callback after first paint, and immediately on the user's first tap. */
let coreWarmed = false;
function warmCore() {
  if (coreWarmed || SINGLE) return;
  coreWarmed = true;
  ensureWorker().then(() => {}).catch(() => {});
  // If this user opens PDFs, pre-import pdf.js in the background too so the
  // first PDF on a phone does not stall on a ~660KB download + parse.
  try {
    if (localStorage.getItem("reader-pdf-seen") === "1") import("./vendor/pdfjs/pdf.mjs").catch(() => {});
  } catch {}
}
if (!SINGLE) {
  // On a metered/slow connection, do not spend data pre-warming in the
  // background — wait for the user's first tap (a clear intent signal) instead.
  const conn = navigator.connection;
  const slowConn = !!conn && (conn.saveData || /2g|3g/.test(conn.effectiveType || ""));
  addEventListener("pointerdown", warmCore, { once: true, passive: true });
  if (!slowConn) {
    if ("requestIdleCallback" in window) requestIdleCallback(warmCore, { timeout: 4000 });
    else setTimeout(warmCore, 2500);
  }
}
const MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp", svg: "image/svg+xml", tif: "image/tiff", tiff: "image/tiff", emf: "image/x-emf", wmf: "image/x-wmf" };
function mimeOf(path) {
  const ext = (path.split(".").pop() || "").toLowerCase();
  return MIME[ext] || "application/octet-stream";
}
/* .wmf entries come back from the core already converted to SVG bytes. */
function blobTypeFor(path) {
  return /\.wmf$/i.test(path) ? "image/svg+xml" : mimeOf(path);
}
function makeWmfPlaceholder(path, w, h) {
  const d = document.createElement("div");
  const tall = h && h > 48;
  d.className = "wmf-ph" + (tall ? " tall" : "");
  const ext = (path.split(".").pop() || "WMF").toUpperCase();
  d.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="8.5" cy="10" r="1.6"/><path d="M3 17l5-4 4 3 3-2 6 4"/></svg><span>' + esc(tall ? `Hình ${ext} (định dạng cũ)` : ext) + "</span>";
  if (w && w >= 56) d.style.width = w + "px";
  if (h) d.style.height = h + "px";
  return d;
}
async function resolveZipImages(container, fac, gen) {
  const imgs = [...container.querySelectorAll('img[data-zip]')];
  // Extract in batches without a frame wait per image (was: 1 rAF per image,
  // which alone added seconds on image-rich documents). Yield every 24 so
  // the spinner/touch stay responsive on the sync fallback path.
  for (let b = 0; b < imgs.length; b += 24) {
    if (gen !== docGen) return;
    const jobs = imgs.slice(b, b + 24).map(async (img) => {
      const path = img.getAttribute("data-zip");
      if (/\.emf$/i.test(path)) {
        const ph = makeWmfPlaceholder(path, parseFloat(img.style.width) || 0, parseFloat(img.style.height) || 0);
        if (img.style.width) ph.style.width = img.style.width;
        if (img.style.height) ph.style.height = img.style.height;
        if (img.alt) ph.title = img.alt;
        img.replaceWith(ph);
        return;
      }
      try {
        const bytes = await fac.entry(path);
        if (!bytes.length) {
          // WMF that could not be converted (or missing entry): placeholder box
          // beats a broken-image icon; other formats keep the old remove.
          if (/\.wmf$/i.test(path)) img.replaceWith(makeWmfPlaceholder(path, parseFloat(img.style.width) || 0, parseFloat(img.style.height) || 0));
          else img.remove();
          return;
        }
        const url = URL.createObjectURL(new Blob([bytes], { type: blobTypeFor(path) }));
        cur?.urls.push(url);
        img.src = url;
        img.decoding = "async";
      } catch {
        if (/\.wmf$/i.test(path)) img.replaceWith(makeWmfPlaceholder(path, parseFloat(img.style.width) || 0, parseFloat(img.style.height) || 0));
        else img.remove();
      }
    });
    await Promise.all(jobs);
    if (b + 24 < imgs.length) await nextFrame();
  }
}

/* ================= format detection ================= */
function extOf(name) { return (name.split(".").pop() || "").toLowerCase(); }
const EXT_KIND = {
  pdf: "pdf", docx: "docx", docm: "docx", dotx: "docx", xlsx: "xlsx", xlsm: "xlsx", xlsb: "xlsx", xls: "xlsx", ods: "xlsx",
  pptx: "pptx", ppsx: "pptx", potx: "pptx", odt: "odt", epub: "epub",
  txt: "txt", log: "txt", md: "md", markdown: "md", csv: "csv", tsv: "csv", rtf: "rtf", html: "html", htm: "html", json: "txt", xml: "txt",
  png: "image", jpg: "image", jpeg: "image", gif: "image", webp: "image", bmp: "image", avif: "image", svg: "image",
};
const CORE_CODE = { xlsx: 1, docx: 2, pptx: 3, pdf: 4, odt: 5, epub: 6 };
function detectKind(name, bytes) {
  const ext = extOf(name);
  const byExt = EXT_KIND[ext];
  const head = bytes.subarray(0, 8);
  const starts = (s) => [...s].every((c, i) => i >= head.length || head[i] === c.charCodeAt(0));
  if (head[0] === 0x25 && head[1] === 0x50) return "pdf";                       // %PDF
  if (head[0] === 0xd0 && head[1] === 0xcf) {                                    // OLE (xls/doc/ppt cũ)
    if (ext === "xls") return "xlsx";
    return "legacy-ole";
  }
  if (head[0] === 0x50 && head[1] === 0x4b) {                                    // PK zip / OOXML / ODF / EPUB
    if (byExt) return byExt;
    return "zip-unknown";
  }
  if (byExt === "image") return "image";
  if (byExt && ["txt", "md", "csv", "rtf", "html"].includes(byExt)) return byExt;
  return byExt || "unknown";
}
function decodeDocText(bytes) {
  // UTF-16 BOM (Excel "Unicode Text" exports) before the UTF-8 attempt.
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    try { return new TextDecoder("utf-16le").decode(bytes).replace(/^\uFEFF/, ""); } catch {}
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    try { return new TextDecoder("utf-16be").decode(bytes).replace(/^\uFEFF/, ""); } catch {}
  }
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/, ""); }
  catch { try { return new TextDecoder("windows-1258").decode(bytes).replace(/^\uFEFF/, ""); } catch { return new TextDecoder("utf-8").decode(bytes).replace(/^\uFEFF/, ""); } }
}

/* ================= sanitize ================= */
function sanitizeEl(e) {
  for (const a of [...e.attributes]) {
    const n = a.name.toLowerCase(), v = a.value.trim().toLowerCase();
    if (n.startsWith("on")) e.removeAttribute(a.name);
    else if ((n === "href" || n === "src" || n === "xlink:href" || n === "action") && (v.startsWith("javascript:") || v.startsWith("vbscript:") || v.startsWith("data:text/html"))) e.removeAttribute(a.name);
    else if (n === "style" && (v.includes("expression(") || v.includes("javascript:"))) e.removeAttribute(a.name);
  }
}
function sanitizeContainer(root) {
  root.querySelectorAll("script, iframe, object, embed, form, base, link, meta, title").forEach((e) => e.remove());
  root.querySelectorAll("*").forEach(sanitizeEl);
  return root;
}
/* Chunked variant for very large documents: sanitizing tens of thousands of
   nodes in one synchronous pass is a multi-hundred-ms long task on phones. */
async function sanitizeContainerChunked(root, gen) {
  root.querySelectorAll("script, iframe, object, embed, form, base, link, meta, title").forEach((e) => e.remove());
  const els = [...root.querySelectorAll("*")];
  for (let i = 0; i < els.length; i += 400) {
    if (gen !== docGen) return false;
    for (let j = i; j < Math.min(i + 400, els.length); j++) sanitizeEl(els[j]);
    if (i + 400 < els.length) await new Promise((r) => setTimeout(r, 0));
  }
  return true;
}
function trackObserver(o) { cur?.observers.push(o); return o; }
function revokeAll() {
  if (!cur) return;
  for (const u of cur.urls) URL.revokeObjectURL(u);
  cur.urls = [];
  for (const o of cur.observers) { try { o.disconnect(); } catch {} }
  cur.observers = [];
}

/* ================= reader shell ================= */
const ICON_HOME = '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/></svg>';
const ICON_BACK = '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5m0 0l6-6m-6 6l6 6"/></svg>';
function showReader(name, metaText, modeLabel) {
  document.body.classList.add("reader-open");
  $("btnHome").innerHTML = ICON_BACK;
  $("btnHome").title = "Quay lại thư viện";
  $("btnView").hidden = false;
  $("homeView").hidden = true;
  $("readerView").hidden = false;
  $("docTitle").hidden = false;
  $("docTitle").textContent = name;
  $("btnSearch").hidden = false;
  const mt = document.createElement("span");
  mt.id = "metaText";
  mt.textContent = [modeLabel, metaText].filter(Boolean).join(" · ");
  $("readerMeta").replaceChildren(mt);
  $("sheetTabs").hidden = true;
  $("sheetTabs").replaceChildren();
  $("content").replaceChildren();
  $("searchResults").replaceChildren();
  $("searchInfo").textContent = "";
  window.scrollTo(0, 0);
}
function hideReader() {
  document.body.classList.remove("reader-open");
  $("btnHome").innerHTML = ICON_HOME;
  $("btnHome").title = "Trang chủ";
  $("btnView").hidden = true;
  $("viewMenu").hidden = true;
  $("readerView").hidden = true;
  $("homeView").hidden = false;
  $("docTitle").hidden = true;
  $("btnSearch").hidden = true;
  closeSearch();
  window.scrollTo(0, 0);
}
async function closeCurrent() {
  const gen = ++docGen;
  try { cur?.facade?.close(); } catch {}
  revokeAll();
  cur = null;
  return gen;
}
function errorCard(title, msg, hint) {
  const d = document.createElement("div");
  d.className = "error-card";
  d.innerHTML = `<h3>${esc(title)}</h3><p>${esc(msg)}</p>` + (hint ? `<p>${esc(hint)}</p>` : "");
  return d;
}
function setMeta(extra) {
  if (!cur) return;
  const mt = $("metaText");
  if (mt) mt.textContent = extra;
  else $("readerMeta").textContent = extra;
}

/* ================= open dispatcher ================= */
async function openFile(file, opts = {}) {
  backfillAbort = true;
  const gen = await closeCurrent();
  loading(true, "Đang đọc " + file.name + "…");
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (gen !== docGen) return;
    if (bytes.length > 400 * 1024 * 1024) throw new Error("File quá lớn (>400 MB) để mở trên trình duyệt điện thoại.");
    const kind = detectKind(file.name, bytes);
    cur = { kind, name: file.name, size: file.size, bytes, file, facade: null, tracker: null, urls: [], observers: [], zoom: 1, gen, searchData: null, recordId: opts.recordId || null, restorePos: opts.pos || null, thumbSaved: false };
    if (!cur.recordId) cur.recordId = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
    saveRecent(file, cur.recordId).then(() => renderRecent()).catch(() => {});

    if (kind === "legacy-ole") {
      showReader(file.name, fmtSize(file.size), "Định dạng cũ");
      $("content").append(errorCard("Định dạng Office cũ chưa hỗ trợ", "File .doc/.ppt thế hệ cũ (Office 97–2003) chưa được đọc ở bản này để giữ ứng dụng siêu nhẹ.", "Hãy lưu lại file dưới dạng .docx/.pptx (Word/PowerPoint: Lưu thành) rồi mở lại. Riêng .xls cũ vẫn mở trực tiếp được."));
      return;
    }
    if (kind === "zip-unknown") {
      showReader(file.name, fmtSize(file.size), "Tập tin ZIP");
      $("content").append(errorCard("Không nhận dạng được gói ZIP này", "Đây là file nén ZIP nhưng không phải định dạng tài liệu đã biết (đuôi file có thể bị sai).", "Hãy đổi lại đuôi đúng (.docx, .xlsx, .pptx, .epub, .odt) rồi mở lại."));
      return;
    }
    if (kind === "unknown") {
      // last resort: readable text?
      const sample = decodeDocText(bytes.subarray(0, 4096));
      const printable = [...sample].filter((c) => c === "\n" || c === "\t" || c.charCodeAt(0) >= 32).length;
      if (sample.length && printable / sample.length > 0.95) return openTextLike("txt", bytes);
      showReader(file.name, fmtSize(file.size), "Chưa hỗ trợ");
      $("content").append(errorCard("Chưa hỗ trợ định dạng này", "Ứng dụng đọc được PDF, Word, Excel, PowerPoint, EPUB, ODT, văn bản và ảnh.", "Hãy thử đổi tên file sang đúng đuôi định dạng, hoặc lưu tài liệu dưới dạng PDF/DOCX."));
      return;
    }
    if (kind === "image") return openImage(file);
    if (["txt", "md", "csv", "rtf", "html"].includes(kind)) return openTextLike(kind, bytes);
    if (kind === "pdf") return openPdf(gen);
    if (kind === "xlsx") return openSheet(gen);
    if (kind === "docx" || kind === "odt") return openDocHtml(gen);
    if (kind === "pptx") return openSlides(gen);
    if (kind === "epub") return openEpub(gen);
    throw new Error("Định dạng chưa được hỗ trợ: " + kind);
  } catch (e) {
    if (gen !== docGen) return;
    showReader(file.name, fmtSize(file.size), "Lỗi khi mở");
    $("content").append(errorCard("Không mở được tài liệu này", e.message || String(e), "File có thể bị hỏng, bị mã hóa bằng mật khẩu mạnh, hoặc sai định dạng. Hãy thử mở bằng ứng dụng khác để kiểm tra file."));
  } finally {
    if (gen === docGen) loading(false);
  }
}

/* ================= image ================= */
function openImage(file) {
  showReader(cur.name, fmtSize(cur.size), "Hình ảnh");
  const url = URL.createObjectURL(file);
  cur.urls.push(url);
  const img = document.createElement("img");
  img.src = url; img.alt = cur.name; img.className = "zoomable";
  img.style.width = "100%";
  $("content").append(img);
  $("btnZoomIn").hidden = $("btnZoomOut").hidden = false;
  cur.applyZoom = () => { img.style.width = Math.round(100 * cur.zoom) + "%"; };
  if (window.createImageBitmap) {
    createImageBitmap(file).then((bm) => {
      try {
        const tw = 360, th = Math.max(1, Math.round(tw * bm.height / Math.max(1, bm.width)));
        const tc = document.createElement("canvas");
        tc.width = tw; tc.height = th;
        tc.getContext("2d").drawImage(bm, 0, 0, tw, th);
        bm.close?.();
        saveThumb(tc.toDataURL("image/jpeg", 0.72), false);
      } catch {}
    }).catch(() => {});
  }
}

/* ================= text family (JS) ================= */
function openTextLike(kind, bytes) {
  const text = decodeDocText(bytes);
  try {
    if (kind === "csv") {
      const u = drawGridThumb(csvParse(text).slice(0, 14).map((r) => r.map((c) => [c])));
      if (u) saveThumb(u, false);
    } else {
      const mdTitle = text.match(/^#\s+(.+)$/m)?.[1];
      const htmlTitle = text.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1];
      saveThumb(makeCoverHtml(mdTitle || htmlTitle || cur.name.replace(/\.[^.]+$/, ""), text.replace(/[#>*`]/g, " ").replace(/\s+/g, " ").trim().slice(0, 220), kind.toUpperCase()), true);
    }
  } catch {}
  const wrap = document.createElement("div");
  wrap.className = "doc-body";
  showReader(cur.name, fmtSize(cur.size), { txt: "Văn bản", md: "Markdown", csv: "Bảng CSV", rtf: "RTF", html: "Trang HTML" }[kind] || "Văn bản");
  if (kind === "txt") {
    const pre = document.createElement("pre"); pre.className = "text-view"; pre.textContent = text; wrap.append(pre);
  } else if (kind === "md") {
    wrap.innerHTML = renderMarkdown(text);
  } else if (kind === "csv") {
    wrap.innerHTML = "";
    wrap.append(csvTable(text));
  } else if (kind === "rtf") {
    const pre = document.createElement("pre"); pre.className = "text-view"; pre.textContent = renderRtf(bytes); wrap.append(pre);
  } else if (kind === "html") {
    const ifr = document.createElement("iframe");
    ifr.className = "html-view";
    ifr.setAttribute("sandbox", "");
    ifr.srcdoc = text.replace(/<script[\s\S]*?<\/script>/gi, "");
    $("content").append(ifr);
    return;
  }
  sanitizeContainer(wrap);
  $("content").append(wrap);
  restoreScrollY();
}
function csvDelimiter(text) {
  // Sniff , ; TAB | on the first lines (quoted spans ignored); most frequent wins.
  const lines = text.split(/\r\n|\r|\n/).slice(0, 30).filter((l) => l.trim());
  if (!lines.length) return ",";
  const candidates = [",", ";", "\t", "|"];
  let best = ",", bestScore = -1;
  for (const d of candidates) {
    let total = 0;
    const perLine = [];
    for (const line of lines) {
      const bare = line.replace(/"(?:[^"]|"")*"/g, "");
      const n = bare.split(d).length - 1;
      perLine.push(n); total += n;
    }
    // Consistency bonus: lines agreeing on the modal field count.
    const counts = new Map();
    for (const n of perLine) counts.set(n, (counts.get(n) || 0) + 1);
    const modal = Math.max(0, ...counts.values());
    const score = total + modal * 2;
    if (score > bestScore) { bestScore = score; best = d; }
  }
  return best;
}
function csvParse(text, delim) {
  const d = delim || csvDelimiter(text);
  const src = String(text).replace(/^\uFEFF/, "");
  const rows = []; let row = [], cell = "", q = false, quotedCell = false;
  const pushCell = () => { row.push(cell); cell = ""; quotedCell = false; };
  const pushRow = () => { pushCell(); rows.push(row); row = []; };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; continue; }
        q = false; continue;
      }
      cell += c; continue;
    }
    if (c === '"' && cell === "" && !quotedCell) { q = true; quotedCell = true; continue; }
    if (c === d) { pushCell(); continue; }
    if (c === "\r") { if (src[i + 1] === "\n") i++; pushRow(); continue; }
    if (c === "\n") { pushRow(); continue; }
    cell += c;
  }
  if (cell.length || quotedCell || row.length) pushRow();
  return rows.filter((r) => r.some((c) => String(c).trim() !== ""));
}
const CSV_MAX_COLS = 256, CSV_CHUNK = 250;
function isCsvNumeric(t) {
  let s = String(t).trim().replace(/^[(\[]/, "").replace(/[)\]]$/, "");
  s = s.replace(/^[₫$€£¥]+/, "").replace(/[₫$€£¥%]+$/, "").replace(/\s/g, "");
  return /^-?[\d\.,]+$/.test(s) && /\d/.test(s);
}
function csvTableRows(rows, delimLabel) {
  const wrap = document.createElement("div"); wrap.className = "sheet-inner-wrap";
  const maxCols = Math.max(1, ...rows.map((r) => r.length));
  const showCols = Math.min(maxCols, CSV_MAX_COLS);
  const note = document.createElement("p");
  note.className = "hint csv-note";
  note.textContent = `${rows.length} dòng · ${maxCols} cột · phân cách “${delimLabel === "\t" ? "Tab" : delimLabel}”${rows.length > CSV_CHUNK ? " · cuộn để tải thêm" : ""}${maxCols > showCols ? ` · chỉ hiển thị ${showCols} cột đầu` : ""}`;
  const scroll = document.createElement("div"); scroll.className = "sheet-wrap";
  const table = document.createElement("table"); table.className = "grid";
  const thead = document.createElement("thead"), tbody = document.createElement("tbody");
  table.append(thead, tbody);
  const sentinel = document.createElement("div");
  scroll.append(table, sentinel);
  wrap.append(note, scroll);
  // Header (first row) as sticky thead.
  if (rows.length) {
    const tr = document.createElement("tr");
    rows[0].slice(0, showCols).forEach((c) => {
      const th = document.createElement("th"); th.textContent = c; th.title = c; tr.append(th);
    });
    thead.append(tr);
  }
  let loaded = 0;
  const loadMore = () => {
    if (loaded >= rows.length) { sentinel.remove(); return; }
    const frag = document.createDocumentFragment();
    const end = Math.min(rows.length, loaded + CSV_CHUNK);
    for (let ri = loaded; ri < end; ri++) {
      if (ri === 0) continue; // header already in thead
      const tr = document.createElement("tr");
      rows[ri].slice(0, showCols).forEach((c) => {
        const td = document.createElement("td");
        td.textContent = c; td.title = c;
        if (isCsvNumeric(c)) td.className = "csv-num";
        tr.append(td);
      });
      frag.append(tr);
    }
    tbody.append(frag);
    loaded = end;
    if (loaded >= rows.length) sentinel.remove();
  };
  sentinel.dataset.csvSentinel = "1";
  // Chunked rendering: no silent row cap (previously sliced to 5000 rows × 64 cols).
  const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) loadMore(); }, { root: scroll, rootMargin: "800px" });
  trackObserver(io);
  io.observe(sentinel);
  loadMore();
  return wrap;
}
function csvTable(text) {
  const d = csvDelimiter(text);
  return csvTableRows(csvParse(text, d), d);
}
function inlineMd(s) {
  return esc(s)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_]+)__/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
}
function renderMarkdown(text) {
  const lines = text.split(/\r?\n/);
  let html = "", inList = false, inCode = false, codeBuf = [], inTable = false;
  const closeList = () => { if (inList) { html += "</ul>"; inList = false; } };
  const closeTable = () => { if (inTable) { html += "</tbody></table>"; inTable = false; } };
  for (const line of lines) {
    if (/^```/.test(line)) {
      if (inCode) { html += "<pre><code>" + esc(codeBuf.join("\n")) + "</code></pre>"; codeBuf = []; inCode = false; }
      else { closeList(); closeTable(); inCode = true; }
      continue;
    }
    if (inCode) { codeBuf.push(line); continue; }
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) { closeList(); closeTable(); const n = h[1].length; html += `<h${n}>${inlineMd(h[2])}</h${n}>`; continue; }
    const li = line.match(/^\s*[-*+]\s+(.*)$/) || line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (li) { closeTable(); if (!inList) { html += "<ul>"; inList = true; } html += `<li>${inlineMd(li[1])}</li>`; continue; }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      closeList();
      const cells = line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      if (/^:?-{2,}:?$/.test(cells.join("").replace(/[\s:|-]/g, "")) === false && cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
      if (!inTable) { html += '<table><tbody>'; inTable = true; }
      html += "<tr>" + cells.map((c) => `<td>${inlineMd(c)}</td>`).join("") + "</tr>";
      continue;
    }
    closeTable(); closeList();
    if (line.trim() === "") continue;
    if (/^>\s?/.test(line)) { html += `<blockquote>${inlineMd(line.replace(/^>\s?/, ""))}</blockquote>`; continue; }
    html += `<p>${inlineMd(line)}</p>`;
  }
  if (inCode) html += "<pre><code>" + esc(codeBuf.join("\n")) + "</code></pre>";
  closeList(); closeTable();
  return html;
}
function renderRtf(bytes) {
  const s = new TextDecoder("iso-8859-1").decode(bytes);
  const out = [];           // byte values, decoded at the end (cp1258 ~= ANSI)
  let i = 0, skipDepth = 0, skipNextGroup = false;
  const pushStr = (t) => { for (const ch of t) out.push(ch.charCodeAt(0) & 0xff); };
  while (i < s.length) {
    const c = s[i];
    if (c === "{") { i++; if (skipNextGroup) { skipDepth = 1; skipNextGroup = false; } else if (skipDepth > 0) skipDepth++; continue; }
    if (c === "}") { i++; if (skipDepth > 0) skipDepth--; continue; }
    if (skipDepth > 0) { i++; continue; }
    if (c === "\\") {
      const n = s[i + 1] || "";
      if (n === "'") {
        const hex = s.substr(i + 2, 2);
        const v = parseInt(hex, 16);
        if (!Number.isNaN(v)) out.push(v);
        i += 4; continue;
      }
      if ("*~{}|".includes(n)) { if (n !== "*") pushStr(n); else skipNextGroup = true; i += 2; continue; }
      const m = s.slice(i + 1).match(/^([a-zA-Z]+)(-?\d+)? ?/);
      if (m) {
        const word = m[1];
        if (["fonttbl", "colortbl", "stylesheet", "info", "pict", "object"].includes(word)) skipDepth = 1;
        else if (word === "par") pushStr("\n\n");
        else if (word === "line") pushStr("\n");
        else if (word === "tab") pushStr("\t");
        else if (word === "bullet") pushStr("• ");
        else if (word === "endash") pushStr("–");
        else if (word === "emdash") pushStr("—");
        else if (word === "u" && m[2] !== undefined) {
          let code = parseInt(m[2], 10); if (code < 0) code += 65536;
          pushStr(String.fromCharCode(code & 0xff));
          // skip the fallback char that follows
          let j = i + 1 + m[0].length;
          if (s[j] === "\\") j += 2; else if (j < s.length) j += 1;
          i = j; continue;
        }
        i += 1 + m[0].length; continue;
      }
      i += 2; continue;
    }
    if (c !== "\n" && c !== "\r") pushStr(c);
    i++;
  }
  return new TextDecoder("windows-1258").decode(new Uint8Array(out));
}

/* ================= PDF (pdf.js lazy) ================= */
// Compatibility polyfills for the bundled pdf.js on older Android WebViews.
// One source of truth: evaluated here for the main thread and prepended to
// the pdf.js worker wrapper (workers run in their own realm).
const PDF_POLYFILL_SRC = `
if (typeof Uint8Array !== "undefined" && !Uint8Array.prototype.toHex) {
  Uint8Array.prototype.toHex = function (options) {
    const start = (options && options.byteOffset) || 0;
    const len = options && typeof options.byteLength === "number" ? options.byteLength : this.length - start;
    let out = "";
    for (let i = start; i < start + len; i++) out += this[i].toString(16).padStart(2, "0");
    return out;
  };
}
if (typeof Uint8Array !== "undefined" && !Uint8Array.fromBase64) {
  Uint8Array.fromBase64 = function (str) {
    const bin = atob(str);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  };
}
if (typeof Promise !== "undefined" && !Promise.withResolvers) {
  Promise.withResolvers = function () {
    let resolve, reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
  };
}
if (typeof Promise !== "undefined" && !Promise.try) {
  Promise.try = function (fn, ...args) {
    return new Promise((resolve) => resolve(fn(...args)));
  };
}
if (typeof Map !== "undefined" && !Map.prototype.getOrInsertComputed) {
  Map.prototype.getOrInsert = function (key, defaultValue) {
    if (!this.has(key)) this.set(key, defaultValue);
    return this.get(key);
  };
  Map.prototype.getOrInsertComputed = function (key, callback) {
    if (!this.has(key)) this.set(key, callback(key));
    return this.get(key);
  };
}
if (typeof Array !== "undefined" && !Array.prototype.findLast) {
  Array.prototype.findLast = function (pred) {
    for (let i = this.length - 1; i >= 0; i--) if (pred(this[i], i, this)) return this[i];
    return undefined;
  };
}
if (typeof WeakMap !== "undefined" && !WeakMap.prototype.getOrInsertComputed) {
  WeakMap.prototype.getOrInsert = function (key, defaultValue) {
    if (!this.has(key)) this.set(key, defaultValue);
    return this.get(key);
  };
  WeakMap.prototype.getOrInsertComputed = function (key, callback) {
    if (!this.has(key)) this.set(key, callback(key));
    return this.get(key);
  };
}
if (typeof Array !== "undefined" && !Array.prototype.toSpliced) {
  Array.prototype.toSpliced = function (start, deleteCount, ...items) {
    const copy = this.slice();
    copy.splice(start, deleteCount, ...items);
    return copy;
  };
}
`;
try { new Function(PDF_POLYFILL_SRC)(); } catch {}
function pdfWorkerSrc(realWorkerUrl) {
  // The pdf.js worker runs in its own realm, so main-thread polyfills do not
  // apply there; wrap it in a blob module that installs them first.
  let abs = realWorkerUrl;
  try { abs = new URL(realWorkerUrl, location.href).href; } catch {}
  const code = PDF_POLYFILL_SRC + "\nimport " + JSON.stringify(abs) + ";\n";
  return URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
}
let pdfJsPromise = null;
async function loadPdfJs() {
  if (pdfJsPromise) return pdfJsPromise;
  pdfJsPromise = (async () => {
    // Single-file build: pdf.js is embedded (gzip+base64) and served from
    // blob URLs, so PDF page rendering works fully offline with no server.
    if (SINGLE && window.__PDFJS_GZ_B64__ && window.__PDFJS_WORKER_GZ_B64__) {
      const [pdfBytes, workerBytes] = await Promise.all([gunzipB64(window.__PDFJS_GZ_B64__), gunzipB64(window.__PDFJS_WORKER_GZ_B64__)]);
      const pdfUrl = URL.createObjectURL(new Blob([pdfBytes], { type: "text/javascript" }));
      // Inline the worker source into the wrapper blob (it has no imports):
      // nested blob imports fail on file:// opaque origins.
      const workerText = new TextDecoder().decode(workerBytes);
      const workerWrap = new Blob([PDF_POLYFILL_SRC + "\n" + workerText], { type: "text/javascript" });
      const workerUrl = URL.createObjectURL(workerWrap);
      const mod = await import(pdfUrl);
      mod.GlobalWorkerOptions.workerSrc = workerUrl;
      try { localStorage.setItem("reader-pdf-seen", "1"); } catch {}
      return mod;
    }
    const urls = ["./vendor/pdfjs/pdf.mjs"]; // bundled locally — no network dependency
    let lastErr = null;
    for (const u of urls) {
      try {
        const mod = await import(u);
        const worker = u.includes("vendor") ? "./vendor/pdfjs/pdf.worker.mjs" : u.replace("pdf.mjs", "pdf.worker.mjs");
        mod.GlobalWorkerOptions.workerSrc = pdfWorkerSrc(worker);
        try { localStorage.setItem("reader-pdf-seen", "1"); } catch {}
        return mod;
      } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error("Không tải được bộ đọc PDF");
  })();
  pdfJsPromise.catch(() => { pdfJsPromise = null; });
  return pdfJsPromise;
}
async function openPdf(gen) {
  showReader(cur.name, fmtSize(cur.size), "PDF");
  const meta = $("readerMeta");
  const toggle = document.createElement("span");
  toggle.innerHTML = ' <button type="button" class="tbtn" id="pdfModePages">Trang</button> <button type="button" class="tbtn" id="pdfModeText">Văn bản</button> <button type="button" class="tbtn" id="pdfBtnOutline" hidden>Mục lục</button> <button type="button" class="tbtn" id="pdfBtnRotate">Xoay</button> <span class="fitseg-wrap" role="group" aria-label="Chế độ vừa trang"><button type="button" class="tbtn fitseg active" data-fit="width">Vừa rộng</button><button type="button" class="tbtn fitseg" data-fit="page">Vừa trang</button><button type="button" class="tbtn fitseg" data-fit="100">100%</button></span>';
  meta.append(toggle);
  const outlineBox = document.createElement("div");
  outlineBox.className = "pdf-outline"; outlineBox.hidden = true;
  const pagesBox = document.createElement("div");
  const textBox = document.createElement("pre");
  textBox.className = "doc-body text-view"; textBox.hidden = true;
  $("content").append(outlineBox, pagesBox, textBox);
  $("pdfModePages").onclick = () => { pagesBox.hidden = false; textBox.hidden = true; };
  $("pdfModeText").onclick = async () => {
    pagesBox.hidden = true; textBox.hidden = false;
    if (!textBox.textContent) { textBox.textContent = "Đang trích xuất văn bản…"; await fillPdfText(gen, textBox); }
  };
  $("pdfBtnOutline").onclick = () => { outlineBox.hidden = !outlineBox.hidden; };

  let pdfjs, doc;
  try {
    pdfjs = await loadPdfJs();
  } catch {
    pagesBox.append(errorCard("Không tải được bộ hiển thị PDF", "Máy có thể đang offline và chưa từng tải bộ đọc PDF.", "Đang mở bằng chế độ văn bản trích xuất từ lõi Rust…"));
    await fillPdfText(gen, textBox, true);
    pagesBox.hidden = true; textBox.hidden = false;
    return;
  }
  if (gen !== docGen) return;
  const attempt = async (password) => {
    const params = { data: cur.bytes.slice(), ...(password ? { password } : {}) };
    return await pdfjs.getDocument(params).promise;
  };
  try {
    try { doc = await attempt(); }
    catch (e) {
      if (e && (e.name === "PasswordException" || /password/i.test(e.message || ""))) {
        const pw = prompt("Tài liệu PDF có mật khẩu. Nhập mật khẩu:");
        if (pw === null) throw new Error("Đã hủy mở PDF có mật khẩu.");
        doc = await attempt(pw);
      } else throw e;
    }
  } catch (e) {
    pagesBox.append(errorCard("Không hiển thị được PDF này", e.message || String(e), "Đang thử chế độ văn bản trích xuất…"));
    await fillPdfText(gen, textBox, true);
    pagesBox.hidden = true; textBox.hidden = false;
    return;
  }
  if (gen !== docGen) return;
  setMeta(`PDF · ${doc.numPages} trang · ${fmtSize(cur.size)}`);
  cur.pdfDoc = doc;
  cur.pdfRotate = 0;
  cur.pdfFit = "width"; // width | page | 100

  // ----- outline panel -----
  async function resolveDest(dest) {
    try {
      if (typeof dest === "string") dest = await doc.getDestination(dest);
      if (!Array.isArray(dest) || !dest.length) return null;
      const first = dest[0];
      if (typeof first === "number") return first + 1;
      const idx = await doc.getPageIndex(first);
      return idx + 1;
    } catch { return null; }
  }
  try {
    const outline = await doc.getOutline();
    if (outline && outline.length) {
      $("pdfBtnOutline").hidden = false;
      const addItems = (items, depth, host) => {
        for (const it of items || []) {
          const b = document.createElement("button");
          b.type = "button";
          b.className = "pdf-outline-item";
          b.style.paddingLeft = (10 + depth * 16) + "px";
          b.textContent = it.title || "(không tên)";
          b.onclick = async () => {
            const pageNum = it.dest ? await resolveDest(it.dest) : it.url ? null : null;
            if (it.url) window.open(it.url, "_blank", "noopener");
            if (pageNum) document.querySelector(`.pdf-page[data-page="${pageNum}"]`)?.scrollIntoView({ block: "start" });
          };
          host.append(b);
          if (it.count && it.items) addItems(it.items, depth + 1, host);
        }
      };
      addItems(outline, 0, outlineBox);
    }
  } catch {}

  const pageEls = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const wrap = document.createElement("div");
    wrap.className = "pdf-page"; wrap.dataset.page = String(p);
    const scroller = document.createElement("div");
    scroller.className = "pdf-scroll";
    const sheet = document.createElement("div");
    sheet.className = "pdf-sheet";
    const canvas = document.createElement("canvas");
    const textDiv = document.createElement("div");
    textDiv.className = "textLayer";
    const annDiv = document.createElement("div");
    annDiv.className = "annotationLayer";
    sheet.append(canvas, textDiv, annDiv);
    const pnum = document.createElement("div");
    pnum.className = "pnum"; pnum.textContent = `Trang ${p} / ${doc.numPages}`;
    scroller.append(sheet);
    wrap.append(scroller, pnum);
    pagesBox.append(wrap);
    pageEls.push({ wrap, sheet, scroller, canvas, textDiv, annDiv });
  }

  function rectStyle(rect, vp) {
    const [x1, y1] = vp.convertToViewportPoint(rect[0], rect[1]);
    const [x2, y2] = vp.convertToViewportPoint(rect[2], rect[3]);
    return {
      left: Math.min(x1, x2) + "px",
      top: Math.min(y1, y2) + "px",
      width: Math.abs(x2 - x1) + "px",
      height: Math.abs(y2 - y1) + "px",
    };
  }

  const rendered = new Set();
  let pdfEpoch = 0; // bumped on zoom/rotate/resize: in-flight renders are cancelled
  async function renderPage(p) {
    if (rendered.has(p) || gen !== docGen) return;
    rendered.add(p);
    const epoch = pdfEpoch;
    const el = pageEls[p - 1];
    try {
      const page = await doc.getPage(p);
      const rotation = (page.rotate || 0) + (cur.pdfRotate || 0);
      const containerW = pagesBox.clientWidth || innerWidth;
      const containerH = innerHeight;
      const baseVp = page.getViewport({ scale: 1, rotation });
      let fitScale;
      if (cur.pdfFit === "page") {
        fitScale = Math.min((containerW - 4) / baseVp.width, (containerH * 0.92) / baseVp.height, 2.2);
      } else if (cur.pdfFit === "100") {
        fitScale = 96 / 72;
      } else {
        fitScale = Math.min((containerW - 4) / baseVp.width, 2.2);
      }
      const cssScale = fitScale * cur.zoom;
      let dpr = Math.min(devicePixelRatio || 1, 2);
      const vpCss = page.getViewport({ scale: cssScale, rotation });
      // Cap backing-store pixels (zoom 4x on a dense screen otherwise allocates
      // a multi-thousand-pixel canvas per page — the classic mobile-PDF OOM).
      dpr = Math.min(dpr, 2560 / Math.max(1, vpCss.width), 2560 / Math.max(1, vpCss.height));
      const vpCanvas = page.getViewport({ scale: cssScale * dpr, rotation });
      el.canvas.width = Math.floor(vpCanvas.width);
      el.canvas.height = Math.floor(vpCanvas.height);
      el.canvas.style.width = Math.floor(vpCss.width) + "px";
      el.canvas.style.height = Math.floor(vpCss.height) + "px";
      el.sheet.style.width = Math.floor(vpCss.width) + "px";
      el.sheet.style.height = Math.floor(vpCss.height) + "px";
      const task = page.render({ canvasContext: el.canvas.getContext("2d"), viewport: vpCanvas });
      el._task = task;
      await task.promise;
      if (epoch !== pdfEpoch || gen !== docGen) return;
      if (p === 1 && !cur.thumbSaved) {
        try {
          // pdf.js may render via OffscreenCanvas (readback from the visible
          // canvas can be blank); render a dedicated small canvas instead.
          const baseVp = page.getViewport({ scale: 1, rotation });
          const tvp = page.getViewport({ scale: 360 / baseVp.width, rotation });
          const tc = document.createElement("canvas");
          tc.width = Math.floor(tvp.width); tc.height = Math.floor(tvp.height);
          await page.render({ canvasContext: tc.getContext("2d"), viewport: tvp }).promise;
          saveThumb(tc.toDataURL("image/jpeg", 0.72), false);
        } catch {}
      }

      // text layer (selectable/searchable text, như các trình đọc chuyên dụng)
      el.textDiv.replaceChildren();
      if (pdfjs.TextLayer) {
        try {
          const tl = new pdfjs.TextLayer({
            textContentSource: page.streamTextContent({ includeMarkedContent: true, disableNormalization: true }),
            container: el.textDiv,
            viewport: vpCss,
          });
          await tl.render();
        } catch {}
      }

      // annotations: links + form fields
      el.annDiv.replaceChildren();
      try {
        const annots = await page.getAnnotations({ intent: "display" });
        for (const a of annots || []) {
          if (!a.rect) continue;
          const st = rectStyle(a.rect, vpCss);
          if (a.subtype === "Link") {
            const link = document.createElement("a");
            link.className = "pdf-link";
            Object.assign(link.style, st);
            if (a.url) {
              link.href = a.url;
              link.target = "_blank";
              link.rel = "noopener noreferrer";
            } else if (a.dest) {
              link.href = "#";
              link.onclick = async (e) => {
                e.preventDefault();
                const pn = await resolveDest(a.dest);
                if (pn) document.querySelector(`.pdf-page[data-page="${pn}"]`)?.scrollIntoView({ block: "start" });
              };
            }
            el.annDiv.append(link);
          } else if (a.subtype === "Widget") {
            if (a.fieldType === "text") {
              const inp = document.createElement("input");
              inp.type = "text";
              inp.className = "pdf-field";
              inp.value = a.fieldValue || "";
              Object.assign(inp.style, st);
              el.annDiv.append(inp);
            } else if (a.fieldType === "checkbox") {
              const inp = document.createElement("input");
              inp.type = "checkbox";
              inp.className = "pdf-field";
              inp.checked = !!a.fieldValue;
              Object.assign(inp.style, st);
              el.annDiv.append(inp);
            }
          }
        }
      } catch {}

      page.cleanup();
      // Memory recycling: keep at most ~8 rendered pages' canvases/text in
      // RAM. Evicted pages re-render via the same IntersectionObserver when
      // scrolled back — a long PDF no longer grows without bound on phones.
      if (rendered.size > 8) {
        const curPage = (cur.tracker ? cur.tracker.idx + 1 : p);
        const far = [...rendered].map((pp) => ({ pp, d: Math.abs(pp - curPage) })).sort((a, b) => b.d - a.d);
        for (const { pp, d } of far) {
          if (rendered.size <= 8) break;
          if (d <= 1) continue;
          const fel = pageEls[pp - 1];
          if (!fel) continue;
          try { fel._task?.cancel?.(); } catch {}
          fel._task = null;
          fel.canvas.width = 0; fel.canvas.height = 0;
          fel.textDiv.replaceChildren(); fel.annDiv.replaceChildren();
          rendered.delete(pp);
        }
      }
    } catch (e) {
      // No silent blank pages: surface the failure on the page itself.
      if (epoch === pdfEpoch && gen === docGen && !el.wrap.querySelector(".pdf-error")) {
        const err = document.createElement("div");
        err.className = "pdf-error";
        err.textContent = `Không hiển thị được trang ${p}` + (e && e.message ? `: ${e.message}` : "");
        el.wrap.append(err);
      }
    }
  }

  // Bounded render queue (2 in flight): fast scroll no longer launches a
  // render per page that swept past the viewport.
  const renderQueue = [];
  let renderActive = 0;
  function pumpRenderQueue() {
    while (renderActive < 2 && renderQueue.length) {
      const p = renderQueue.shift();
      renderActive++;
      renderPage(p).finally(() => { renderActive--; pumpRenderQueue(); });
    }
  }
  const io = new IntersectionObserver((es) => {
    for (const e of es) if (e.isIntersecting) { renderQueue.push(Number(e.target.dataset.page)); pumpRenderQueue(); }
  }, { rootMargin: "600px 0px" });
  trackObserver(io);
  const clearRendered = () => {
    pdfEpoch++;
    renderQueue.length = 0;
    rendered.clear();
    for (const el of pageEls) {
      try { el._task?.cancel?.(); } catch {}
      el._task = null;
      el.canvas.width = 0; el.canvas.height = 0;
      el.textDiv.replaceChildren();
      el.annDiv.replaceChildren();
    }
    io.disconnect();
    pageEls.forEach((el) => io.observe(el.wrap));
  if (cur.restorePos?.page != null) {
    const rp = cur.restorePos.page;
    setTimeout(() => pageEls[rp]?.wrap.scrollIntoView({ behavior: "instant" }), 200);
  }
  };
  pageEls.forEach((el) => io.observe(el.wrap));
  trackCurrentPage(pageEls.map((el) => el.wrap), "pdf");

  $("btnZoomIn").hidden = $("btnZoomOut").hidden = false;
  cur.applyZoom = clearRendered;
  $("pdfBtnRotate").onclick = () => { cur.pdfRotate = ((cur.pdfRotate || 0) + 90) % 360; clearRendered(); };
  function setPdfFit(mode) {
    cur.pdfFit = mode;
    document.querySelectorAll(".fitseg").forEach((b) => b.classList.toggle("active", b.dataset.fit === mode));
    clearRendered();
  }
  document.querySelectorAll(".fitseg").forEach((b) => { b.onclick = () => setPdfFit(b.dataset.fit); });
  async function onDoubleTap(e, clientX) {
    const pageWrap = e.target.closest?.(".pdf-page");
    if (!pageWrap) return;
    const pnum = Number(pageWrap.dataset.page);
    const el = pageEls[pnum - 1];
    if (!el) return;
    const rect = el.sheet.getBoundingClientRect();
    const ratio = rect.width ? (clientX - rect.left) / rect.width : 0.5;
    const wasFit = (cur.pdfFit || "width") === "width";
    setPdfFit(wasFit ? "100" : "width");
    if (wasFit) {
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 120));
        if (el.canvas.width > 0) break;
      }
      el.scroller.scrollLeft = Math.max(0, ratio * el.sheet.offsetWidth - el.scroller.clientWidth / 2);
    }
  }
  pagesBox.addEventListener("dblclick", (e) => { onDoubleTap(e, e.clientX); });
  let lastTap = null;
  pagesBox.addEventListener("pointerup", (e) => {
    if (e.pointerType !== "touch") return;
    const now = Date.now();
    if (lastTap && now - lastTap.t < 350 && Math.abs(e.clientX - lastTap.x) < 28 && Math.abs(e.clientY - lastTap.y) < 28) {
      lastTap = null;
      onDoubleTap(e, e.clientX);
    } else {
      lastTap = { t: now, x: e.clientX, y: e.clientY };
    }
  });
  let lastW = pagesBox.clientWidth;
  const roPdf = new ResizeObserver(() => {
    const w = pagesBox.clientWidth;
    if (Math.abs(w - lastW) > 2) {
      lastW = w;
      if (cur.pdfFit !== "100") clearRendered();
    }
  });
  trackObserver(roPdf);
  roPdf.observe(pagesBox);
  try {
    const p1 = await doc.getPage(1);
    const v1 = p1.getViewport({ scale: 1 });
    if (v1.width > v1.height && innerWidth < innerHeight) {
      toast("Trang ngang trên màn hình dọc — chọn Vừa trang ở thanh trên, hoặc xoay máy để đọc lớn hơn.", 6000);
    }
  } catch {}
}
async function fillPdfText(gen, textBox, alreadyShown) {
  try {
    const fac = await coreOpen(CORE_CODE.pdf, cur.bytes);
    if (gen !== docGen) { fac.close(); return; }
    cur.facade = fac;
    const meta = await fac.meta();
    const j = await fac.textJSON();
    cur.searchData = { type: "pdf", pages: j.pages || [] };
    textBox.textContent = (j.pages || []).map((t, i) => `--- Trang ${i + 1} ---\n${t}`).join("\n\n") || "(PDF không có lớp văn bản — có thể là ảnh quét. Bản hiển thị trang vẫn đọc được.)";
    if (meta.pages) setMeta(`PDF · ${meta.pages} trang · ${meta.encrypted ? "có mã hóa (đã đọc được văn bản) · " : ""}${fmtSize(cur.size)}`);
  } catch (e) {
    textBox.textContent = "Không trích xuất được văn bản: " + (e.message || e);
  }
}

/* ================= spreadsheet (Rust core) ================= */
async function openSheet(gen) {
  showReader(cur.name, fmtSize(cur.size), "Bảng tính");
  const fac = await coreOpen(CORE_CODE.xlsx, cur.bytes);
  if (gen !== docGen) { fac.close(); return; }
  cur.facade = fac;
  const meta = await fac.meta();
  const sheets = meta.sheets || [];
  setMeta(`Bảng tính · ${sheets.length} sheet${sheets.some((s) => s.truncated) ? " · (file lớn: chỉ giữ một phần đầu, xem ghi chú)" : ""}`);
  cur.sheetState = { fac, sheets, idx: 0, loaded: 0 };

  const startIdx = (cur.restorePos?.sheet >= 0 && cur.restorePos.sheet < sheets.length) ? cur.restorePos.sheet : 0;
  const tabs = $("sheetTabs");
  sheets.forEach((s, i) => {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = s.name;
    if (i === startIdx) b.classList.add("active");
    b.onclick = () => { tabs.querySelectorAll("button").forEach((x) => x.classList.remove("active")); b.classList.add("active"); renderSheet(i); };
    tabs.append(b);
  });
  tabs.hidden = sheets.length <= 1;
  await renderSheet(startIdx);
}
async function renderSheet(idx) {
  const st = cur?.sheetState; if (!st) return;
  const gen = docGen;
  st.idx = idx; st.loaded = 0;
  const info = st.sheets[idx];
  const content = $("content");
  content.replaceChildren();

  const hiddenCols = new Set(info.hiddenCols || []);
  const hiddenRows = new Set(info.hiddenRows || []);
  const totalCols = Math.min(info.cols || 0, 256);
  const visibleCols = [];
  for (let c = 0; c < totalCols; c++) if (!hiddenCols.has(c)) visibleCols.push(c);
  const colPos = new Map(visibleCols.map((c, i) => [c, i]));
  const merges = info.merges || [];
  const spanMap = new Map();   // "r,c" -> [rowspan, colspan]
  const covered = new Set();   // "r,c" covered by a merge (not top-left)
  for (const [r1, c1, r2, c2] of merges) {
    const visibleSpan = visibleCols.filter((c) => c >= c1 && c <= c2).length;
    spanMap.set(r1 + "," + c1, [r2 - r1 + 1, Math.max(1, visibleSpan)]);
    for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) {
      if (!(r === r1 && c === c1)) covered.add(r + "," + c);
    }
  }
  const rowHeights = new Map((info.rowHeights || []).map(([r, h]) => [r, h]));
  const freezeRows = (info.freeze && info.freeze[0]) || 0;
  const freezeCols = (info.freeze && info.freeze[1]) || 0;
  const colPxOf = (cc) => { const w = (info.colWidths && info.colWidths[cc]) || 0; return w > 0 ? Math.min(560, Math.max(14, w * 7 + 5)) : 64; };
  // Visible columns before the freeze boundary get a sticky left offset.
  const frozenLeft = new Map();
  {
    let acc = 38; // row-number gutter
    for (const c of visibleCols) {
      if (c < freezeCols) frozenLeft.set(c, acc);
      acc += colPxOf(c);
    }
  }

  const wrap = document.createElement("div"); wrap.className = "sheet-wrap";
  const table = document.createElement("table"); table.className = "grid";
  const colgroup = document.createElement("colgroup");
  const cornerCol = document.createElement("col");
  cornerCol.style.width = "38px";
  colgroup.append(cornerCol);
  let totalTableW = 38;
  for (const c of visibleCols) {
    const col = document.createElement("col");
    const w = (info.colWidths && info.colWidths[c]) || 0;
    const px = w > 0 ? Math.min(560, Math.max(14, w * 7 + 5)) : 64;
    col.style.width = px + "px";
    totalTableW += px;
    colgroup.append(col);
  }
  table.style.width = totalTableW + "px";
  const thead = document.createElement("thead");
  const tbody = document.createElement("tbody");
  table.append(colgroup, thead, tbody);
  const sheetInner = document.createElement("div");
  sheetInner.className = "sheet-inner";
  sheetInner.append(table);
  wrap.append(sheetInner);
  const sentinel = document.createElement("div");
  content.append(wrap, sentinel);
  if (info.truncated) {
    const note = document.createElement("p");
    note.className = "hint";
    note.textContent = "File lớn: lõi chỉ giữ phần đầu của dữ liệu để tiết kiệm bộ nhớ (bộ nhớ giới hạn ~1,5 triệu ô). Hãy lưu lại file với ít dữ liệu hơn nếu cần xem toàn bộ.";
    content.prepend(note);
  }
  {
    const tr = document.createElement("tr");
    const corner = document.createElement("th"); corner.className = "rowno"; corner.textContent = "";
    tr.append(corner);
    for (const c of visibleCols) {
      const th = document.createElement("th");
      let s = "", n = c;
      do { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1; } while (n >= 0);
      th.textContent = s;
      if (frozenLeft.has(c)) { th.className = "frozencol"; th.style.left = frozenLeft.get(c) + "px"; }
      tr.append(th);
    }
    thead.append(tr);
  }

  const styleCache = new Map();
  function styleCss(code) {
    if (!code) return "";
    if (styleCache.has(code)) return styleCache.get(code);
    let css = "";
    for (const tok of code.split(";")) {
      if (tok === "b") css += "font-weight:700;";
      else if (tok === "i") css += "font-style:italic;";
      else if (tok === "u") css += "text-decoration:underline;";
      else if (tok === "t") css += "text-decoration:line-through;";
      else if (tok.startsWith("c:")) css += "color:" + tok.slice(2) + ";";
      else if (tok.startsWith("bg:")) css += "background:" + tok.slice(3) + ";";
      else if (tok.startsWith("al:")) css += "text-align:" + ({ c: "center", r: "right", j: "justify" }[tok.slice(3)] || "left") + ";";
      else if (tok.startsWith("va:")) css += "vertical-align:" + ({ t: "top", m: "middle" }[tok.slice(3)] || "bottom") + ";";
      else if (tok === "wr") css += "white-space:pre-wrap;word-break:break-word;";
      else if (tok.startsWith("fs:")) css += "font-size:" + tok.slice(3) + "pt;";
      else if (tok.startsWith("ff:")) css += "font-family:" + JSON.stringify(tok.slice(3)) + ";";
      else if (tok.startsWith("bd:")) {
        const parts = tok.split(":");
        const spec = parts[1] || "";
        const color = parts[2] || "#555555";
        const sides = ["left", "right", "top", "bottom"];
        const bw = ["none", "1px solid", "2px solid", "1px dashed", "1px dotted", "3px solid", "2px double", "1px solid", "2px dashed", "1px dashed", "2px dashed", "1px dashed", "2px dashed", "1px dashed", "1px solid", "none"];
        for (let i = 0; i < 4; i++) {
          const st = parseInt(spec[i] || "0", 16) || 0;
          css += `border-${sides[i]}:${bw[st] === "none" ? "none" : bw[st] + " " + color};`;
        }
      }
    }
    styleCache.set(code, css);
    return css;
  }
  const isNumericText = (t) => {
    let s = String(t).trim().replace(/^[(\[]/, "").replace(/[)\]]$/, "");
    s = s.replace(/^[₫$€£¥]+/, "").replace(/[₫$€£¥%]+$/, "").replace(/\s/g, "");
    return /^-?[\d\.,]+$/.test(s) && /\d/.test(s);
  };

  function applyFrozen() {
    if (!freezeRows) return;
    const headH = thead.offsetHeight || 0;
    let top = headH;
    for (const tr of tbody.children) {
      if (tr.dataset.frozen !== "1") continue;
      for (const cell of tr.children) {
        cell.style.position = "sticky";
        cell.style.top = top + "px";
        cell.style.zIndex = "2";
        if (!cell.style.backgroundColor) cell.style.backgroundColor = "#ffffff";
      }
      top += tr.offsetHeight || 24;
    }
  }

  const CHUNK = 250;
  let repositionSheetImages = null;
  async function loadMore() {
    if (gen !== docGen || st.idx !== idx) return;
    const start = st.loaded;
    const rows = await st.fac.rows(idx, start, CHUNK);
    if (!rows.length) { sentinel.remove(); return; }
    // Build the chunk as one HTML string + a single insertAdjacentHTML parse
    // instead of ~2000 createElement calls per chunk (measured several-fold
    // faster chunk insertion on phone CPUs; same escaping as the old path:
    // cell text/attrs always esc()'d, rich cell HTML comes from the core as before).
    let html = "";
    rows.forEach((row, ri) => {
      const r = start + ri;
      if (hiddenRows.has(r)) return;
      const ht = rowHeights.get(r);
      html += "<tr" + (r < freezeRows ? ' data-frozen="1"' : "") + (ht ? ` style="height:${ht * 1.333}px"` : "") + `><td class="rowno">${r + 1}</td>`;
      const overflowSkip = new Set();
      const colPx = (cc) => { const w = (info.colWidths && info.colWidths[cc]) || 0; return w > 0 ? Math.min(560, Math.max(14, w * 7 + 5)) : 64; };
      for (const c of visibleCols) {
        if (overflowSkip.has(c)) continue;
        const key = r + "," + c;
        if (covered.has(key)) continue;
        const raw = row[c];
        const text = Array.isArray(raw) ? String(raw[0] ?? "") : String(raw ?? "");
        const code = Array.isArray(raw) ? raw[1] : null;
        const richHtml = Array.isArray(raw) && raw.length > 2 ? raw[2] : null;
        let attrs = "";
        const span = spanMap.get(key);
        if (span) { if (span[0] > 1) attrs += ` rowspan="${span[0]}"`; if (span[1] > 1) attrs += ` colspan="${span[1]}"`; }
        if (!span && text && !(code && code.includes("wr"))) {
          // Excel-style overflow: extend over adjacent empty cells until the text fits
          let ext = 1, wsum = colPx(c);
          const pos = colPos.get(c);
          while (wsum < text.length * 7 && pos + ext < visibleCols.length) {
            const nc = visibleCols[pos + ext];
            const nkey = r + "," + nc;
            if (covered.has(nkey) || spanMap.has(nkey)) break;
            const nraw = row[nc];
            const ntext = Array.isArray(nraw) ? String(nraw[0] ?? "") : String(nraw ?? "");
            if (ntext.trim()) break;
            overflowSkip.add(nc);
            wsum += colPx(nc);
            ext++;
          }
          if (ext > 1) attrs += ` colspan="${ext}"`;
        }
        let css = "";
        if (code) css = styleCss(code);
        if ((!code || !code.includes("al:")) && isNumericText(text)) css += "text-align:right;";
        if (frozenLeft.has(c)) { attrs += ' class="frozencol"'; css += `left:${frozenLeft.get(c)}px;`; }
        if (css) attrs += ` style="${esc(css)}"`;
        if (richHtml || text) attrs += ` title="${esc(text)}"`;
        // (text overflow into empty neighbours handled via colspan above)
        html += `<td${attrs}>${richHtml || esc(text)}</td>`;
      }
      html += "</tr>";
    });
    tbody.insertAdjacentHTML("beforeend", html);
    st.loaded += rows.length;
    if (start === 0 && !cur.thumbSaved) {
      const u = drawGridThumb(rows);
      if (u) saveThumb(u, false);
    }
    applyFrozen();
    repositionSheetImages?.();
    if (st.loaded >= info.stored) sentinel.remove();
  }
  const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) loadMore(); }, { root: wrap, rootMargin: "800px" });
  trackObserver(io);
  io.observe(sentinel);
  await loadMore();
  // embedded sheet images: positioned over anchor cells, repositioned after
  // every chunk loads so anchors beyond the first chunk land correctly.
  if (info.images?.length) {
    const theadH = thead.offsetHeight || 30;
    const colPx = (cc) => { const w = (info.colWidths && info.colWidths[cc]) || 0; return w > 0 ? Math.min(560, Math.max(14, w * 7 + 5)) : 64; };
    const rowPx = (rr) => { const hh = rowHeights.get(rr); return hh ? hh * 1.333 : 20; };
    const cumCol = (c) => { let sum = 38; for (let i = 0; i < c; i++) sum += colPx(i); return sum; };
    const cumRow = (r) => { let sum = theadH; for (let i = 0; i < r; i++) sum += rowPx(i); return sum; };
    const records = info.images.map((im) => ({ im, el: null, gone: false }));
    repositionSheetImages = () => {
      for (const rec of records) {
        if (rec.gone) continue;
        const [c, r, ox, oy, wEmu, hEmu, tc, tr, tox, toy, path] = rec.im;
        const anchorCell = tbody.rows[r]?.cells[colPos.get(c) + 1];
        const x = (anchorCell ? anchorCell.offsetLeft : cumCol(c)) + (ox || 0) / 9525;
        const y = (anchorCell ? anchorCell.offsetTop : cumRow(r)) + (oy || 0) / 9525;
        let w, h;
        if (tc >= 0) {
          const endCell = tbody.rows[tr]?.cells[colPos.get(tc) + 1];
          const x2 = (endCell ? endCell.offsetLeft : cumCol(tc)) + (tox || 0) / 9525;
          const y2 = (endCell ? endCell.offsetTop : cumRow(tr)) + (toy || 0) / 9525;
          w = Math.max(10, x2 - x); h = Math.max(10, y2 - y);
        } else { w = Math.max(10, (wEmu || 0) / 9525); h = Math.max(10, (hEmu || 0) / 9525); }
        if (!rec.el) {
          if (/\.emf$/i.test(path)) {
            const ph = makeWmfPlaceholder(path, w, h);
            ph.style.position = "absolute";
            sheetInner.append(ph);
            rec.el = ph;
          } else {
            const imEl = document.createElement("img");
            imEl.className = "sheet-img";
            imEl.alt = "";
            sheetInner.append(imEl);
            rec.el = imEl;
            (async () => {
              try {
                const bytes = await st.fac.entry(path);
                if (!bytes.length) {
                  if (/\.wmf$/i.test(path) && rec.el === imEl) {
                    const ph = makeWmfPlaceholder(path, w, h);
                    ph.style.position = "absolute"; ph.style.left = x + "px"; ph.style.top = y + "px";
                    imEl.replaceWith(ph); rec.el = ph;
                  } else { imEl.remove(); rec.gone = true; }
                  return;
                }
                const url = URL.createObjectURL(new Blob([bytes], { type: blobTypeFor(path) }));
                cur.urls.push(url);
                imEl.src = url;
              } catch { imEl.remove(); rec.gone = true; }
            })();
          }
        }
        rec.el.style.left = x + "px"; rec.el.style.top = y + "px";
        if (!/\.emf$/i.test(path)) { rec.el.style.width = w + "px"; rec.el.style.height = h + "px"; }
        rec.el.style.position = "absolute";
        rec.el.style.zIndex = "2";
        if (rec.el.tagName === "IMG") rec.el.style.objectFit = "fill";
      }
    };
    repositionSheetImages();
  }
  if (!cur._restoredSheet) {
    cur._restoredSheet = true;
    const sy = cur.restorePos?.sheetScroll;
    saveProgress({ sheet: idx, sheetScroll: wrap.scrollTop }, info.name, null);
    if (sy) setTimeout(() => { wrap.scrollTop = sy; }, 80);
  }
}

/* ================= DOCX / ODT ================= */
function fontStackFor(font) {
  const f = (font || "").toLowerCase();
  if (f.includes("calibri")) return 'Calibri, Carlito, "Segoe UI", Roboto, "Noto Sans", sans-serif';
  if (f.includes("cambria")) return 'Cambria, Caladea, Georgia, serif';
  if (f.includes("times")) return '"Times New Roman", "Liberation Serif", Tinos, serif';
  if (f.includes("arial")) return 'Arial, "Liberation Sans", Arimo, Roboto, sans-serif';
  if (f.includes("georgia")) return 'Georgia, "Noto Serif", serif';
  if (f.includes("courier")) return '"Courier New", "Liberation Mono", monospace';
  if (f.includes("verdana")) return 'Verdana, "DejaVu Sans", sans-serif';
  if (f.includes("tahoma")) return 'Tahoma, "Noto Sans", sans-serif';
  return font ? `"${font.replace(/"/g, "")}", Roboto, "Noto Sans", sans-serif` : 'Roboto, "Noto Sans", sans-serif';
}

async function openDocHtml(gen) {
  const isDocx = cur.kind === "docx";
  showReader(cur.name, fmtSize(cur.size), isDocx ? "Word" : "Văn bản ODT");
  const fac = await coreOpen(CORE_CODE[cur.kind], cur.bytes);
  if (gen !== docGen) { fac.close(); return; }
  cur.facade = fac;
  const html = await fac.text();
  if (html.startsWith('{"error"')) throw new Error(JSON.parse(html).error || "Lỗi đọc tài liệu");
  if (!isDocx) {
    const body = document.createElement("div");
    body.className = "doc-body";
    body.innerHTML = html;
    sanitizeContainer(body);
    $("content").append(body);
    saveThumb(makeCoverHtml(body.querySelector("h1, h2")?.textContent?.trim() || cur.name.replace(/\.[^.]+$/, ""), (body.querySelector("p")?.textContent || "").trim().slice(0, 220), "ODT"), true);
    resolveZipImages(body, fac, gen);
    adjustDocContrast();
    restoreScrollY();
    return;
  }

  // ---- Print Layout: paginate like Word (measured, section page geometry) ----
  let meta = {};
  try { meta = await fac.meta(); } catch {}
  const pt2px = (v) => (v || 72) * 96 / 72;
  const sectsRaw = (meta.sections && meta.sections.length) ? meta.sections : [meta];
  const geoms = sectsRaw.map((s) => {
    const gPageWpx = pt2px(s.pageWpt || 595), gPageHpx = pt2px(s.pageHpt || 842);
    const gMT = pt2px(s.marginTop ?? 72), gMR = pt2px(s.marginRight ?? 72);
    const gMB = pt2px(s.marginBottom ?? 72), gML = pt2px(s.marginLeft ?? 72);
    return {
      pageWpx: gPageWpx, pageHpx: gPageHpx, mT: gMT, mR: gMR, mB: gMB, mL: gML,
      contentWpx: Math.max(200, gPageWpx - gML - gMR),
      contentHpx: Math.max(200, gPageHpx - gMT - gMB),
      headerDist: pt2px(s.headerDist ?? 36), footerDist: pt2px(s.footerDist ?? 36),
    };
  });
  // Active-section geometry (mutated at section breaks during pagination).
  let pageWpt = sectsRaw[0].pageWpt || 595, pageHpt = sectsRaw[0].pageHpt || 842;
  let mT = geoms[0].mT, mR = geoms[0].mR, mB = geoms[0].mB, mL = geoms[0].mL;
  let pageWpx = geoms[0].pageWpx, pageHpx = geoms[0].pageHpx;
  let contentWpx = geoms[0].contentWpx, contentHpx = geoms[0].contentHpx;
  let curSect = 0;

  const measurer = document.createElement("div");
  measurer.className = "doc-body pagemeasure";
  measurer.style.cssText = `position:absolute;left:-9999px;top:0;visibility:hidden;width:${contentWpx}px;`;
  measurer.style.fontFamily = fontStackFor(meta.font);
  measurer.style.fontSize = ((meta.fontSizePt || 11) * 96 / 72) + "px";
  measurer.style.lineHeight = "1.35";
  measurer.innerHTML = html;
  if (!(await sanitizeContainerChunked(measurer, gen))) { measurer.remove(); return; }
  document.body.append(measurer);
  try { await document.fonts.ready; } catch {}
  if (gen !== docGen) { measurer.remove(); return; }
  await resolveZipImages(measurer, fac, gen);
  await Promise.all([...measurer.querySelectorAll("img")].map((im) => (im.decode ? im.decode().catch(() => {}) : Promise.resolve())));
  if (gen !== docGen) { measurer.remove(); return; }

  const coverTitle = measurer.querySelector("h1, h2")?.textContent?.trim() || cur.name.replace(/\.[^.]+$/, "");
  const coverSnip = measurer.querySelector("p")?.textContent?.trim().slice(0, 220) || "";
  // Per-section header/footer elements (removed from flow, cloned per page).
  const hfBySect = {};
  measurer.querySelectorAll(".doc-header, .doc-footer").forEach((e) => {
    const si = Number(e.dataset.sect || 0);
    const key = e.classList.contains("doc-header") ? "header" : "footer";
    const h = e.offsetHeight || 0;
    e.remove();
    if (!hfBySect[si]) hfBySect[si] = {};
    hfBySect[si][key] = e;
    hfBySect[si][key + "H"] = h;
  });
  const headerEl = hfBySect[0]?.header || null;
  const footerEl = hfBySect[0]?.footer || null;
  const headerH = hfBySect[0]?.headerH || 0;
  const footerH = hfBySect[0]?.footerH || 0;

  let metricCache = new WeakMap();
  function metrics(el) {
    if (metricCache.has(el)) return metricCache.get(el);
    if (!measurer.contains(el)) measurer.append(el);
    const cs = getComputedStyle(el);
    const m = {
      h: el.getBoundingClientRect().height,
      mt: parseFloat(cs.marginTop) || 0,
      mb: parseFloat(cs.marginBottom) || 0,
    };
    metricCache.set(el, m);
    return m;
  }

  function splitByLines(el, availPx) {
    const totalTextLen = (el.textContent || "").length;
    if (totalTextLen > 20000) return [null, el];
    const range = document.createRange();
    range.selectNodeContents(el);
    const rects = [...range.getClientRects()].filter((r) => r.height > 0);
    if (!rects.length) return [null, el];
    const tops = [...new Set(rects.map((r) => Math.round(r.top)))].sort((a, b) => a - b);
    const firstTop = tops[0];
    const lineBottoms = tops.map((t) => Math.max(...rects.filter((r) => Math.round(r.top) === t).map((r) => r.bottom)));
    let fit = 0;
    for (let i = 0; i < tops.length; i++) {
      if (lineBottoms[i] - firstTop <= availPx + 1) fit = i + 1; else break;
    }
    if (fit === 0) return [null, el];
    if (fit >= tops.length) return [el, null];
    // widow/orphan control: never leave a single line behind or stranded alone
    if (fit === 1 && lineBottoms[lineBottoms.length - 1] - firstTop <= contentHpx) fit = 0;
    if (fit > 2 && tops.length - fit === 1) fit--;
    if (fit === 0) return [null, el];
    const targetTop = tops[fit];
    // Find the first character on the target line. Char line-tops are monotonic
    // within a text node, so binary-search each node (log n layout probes)
    // instead of building a Range per character — the old scan was a top
    // main-thread cost on long paragraphs over a slow phone CPU.
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const probe = document.createRange();
    const lineTopAt = (node, idx) => {
      probe.setStart(node, 0);
      probe.setEnd(node, idx + 1);
      const rs = probe.getClientRects();
      return rs.length ? rs[rs.length - 1].top : null;
    };
    let boundary = null;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const len = (node.nodeValue || "").length;
      if (!len) continue;
      let lo = 0, hi = len - 1, ans = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const t = lineTopAt(node, mid);
        if (t === null) break;
        if (t >= targetTop - 3) { ans = mid; hi = mid - 1; } else lo = mid + 1;
      }
      if (ans >= 0) {
        const t = lineTopAt(node, ans);
        if (t !== null && Math.abs(t - targetTop) < 3) { boundary = { node, idx: ans }; break; }
      }
    }
    if (!boundary) return [null, el];
    const headRange = document.createRange();
    headRange.setStart(el, 0);
    headRange.setEnd(boundary.node, boundary.idx);
    const frag = headRange.extractContents();
    const head = el.cloneNode(false);
    head.append(frag);
    return [head, el];
  }

  function splitByChildren(el, availPx) {
    const head = el.cloneNode(false);
    const kids = [...el.children];
    let used = 0, moved = 0;
    for (const kid of kids) {
      const m = metrics(kid);
      const need = m.mt + m.h + m.mb;
      if (moved > 0 && used + need > availPx) break;
      if (moved === 0 && need > availPx) break;
      head.append(kid);
      used += need;
      moved++;
    }
    if (!moved) return [null, el];
    if (moved >= kids.length) return [head, null];
    return [head, el];
  }

  function splitTable(el, availPx) {
    const head = el.cloneNode(false);
    const cg = el.querySelector("colgroup");
    if (cg) head.append(cg.cloneNode(true));
    const rows = [...el.querySelectorAll("tr")];
    const headerRow = el.querySelector("tr th")?.closest("tr") || null;
    // Read every row height first (one layout) before moving any row (each
    // append would invalidate layout and force a fresh reflow on a phone).
    const rowHeights = rows.map((r) => r.getBoundingClientRect().height);
    let used = 0, moved = 0;
    for (let ri = 0; ri < rows.length; ri++) {
      const row = rows[ri];
      const rh = rowHeights[ri];
      if (moved > 0 && used + rh > availPx) break;
      if (moved === 0 && rh > availPx) break;
      head.append(row);
      used += rh;
      moved++;
    }
    if (!moved) return [null, el];
    if (moved >= rows.length) return [head, null];
    if (headerRow) el.prepend(headerRow.cloneNode(true));
    return [head, el];
  }

  function splitNode(node, availPx) {
    const tag = node.tagName;
    if (tag === "TABLE") return splitTable(node, availPx);
    if (tag === "UL" || tag === "OL") return splitByChildren(node, availPx);
    if (tag === "DIV" || tag === "SECTION") {
      const hasBlockKids = [...node.children].some((c) => ["P", "TABLE", "UL", "OL", "DIV", "SECTION", "H1", "H2", "H3", "H4"].includes(c.tagName));
      if (hasBlockKids) return splitByChildren(node, availPx);
      return splitByLines(node, availPx);
    }
    return splitByLines(node, availPx);
  }

  const queue = [...measurer.children];
  const pages = [];
  const pageSects = [];
  let pageSectStart = 0;
  let curPage = [], remaining = contentHpx, prevMb = 0;
  const newPage = () => { pages.push(curPage); pageSects.push(pageSectStart); curPage = []; remaining = contentHpx; prevMb = 0; };

  let qi = 0;
  let paginateIter = 0;
  // Resumable pagination: stops after `pageLimit` completed pages so the
  // caller can display the first pages immediately, then resumes for the rest
  // (perceived open time on phones drops from whole-document to first-page).
  async function paginateUntil(pageLimit) {
  while (qi < queue.length && pages.length < pageLimit) {
    if (gen !== docGen) return false;
    // Time-slice pagination: a long document measured in one synchronous
    // block froze the UI for seconds on phone CPUs. Yield a macrotask every
    // 32 steps so the spinner, touch and paint stay alive (native-like).
    if ((++paginateIter & 31) === 0) {
      await new Promise((r) => setTimeout(r, 0));
      if (gen !== docGen) return false;
    }
    const node = queue[qi];
    if (node.classList?.contains("page-break")) {
      node.remove();
      if (curPage.length) newPage();
      qi++; continue;
    }
    if (node.classList?.contains("section-break")) {
      node.remove();
      if (curPage.length) newPage();
      curSect = Math.min(curSect + 1, geoms.length - 1);
      pageSectStart = curSect;
      const g = geoms[curSect];
      pageWpx = g.pageWpx; pageHpx = g.pageHpx;
      mT = g.mT; mR = g.mR; mB = g.mB; mL = g.mL;
      contentWpx = g.contentWpx; contentHpx = g.contentHpx;
      measurer.style.width = contentWpx + "px";
      metricCache = new WeakMap();
      remaining = contentHpx; prevMb = 0;
      qi++; continue;
    }
    if (!measurer.contains(node)) measurer.append(node);
    const m = metrics(node);
    const spaceBefore = curPage.length === 0 ? m.mt : Math.max(prevMb, m.mt);
    if (spaceBefore + m.h <= remaining + 1) {
      if (node.classList?.contains("keep-next") && curPage.length && qi + 1 < queue.length) {
        const nextNode = queue[qi + 1];
        if (nextNode && !nextNode.classList?.contains("page-break") && !nextNode.classList?.contains("section-break")) {
          if (!measurer.contains(nextNode)) measurer.append(nextNode);
          const nm = metrics(nextNode);
          const needNext = Math.max(m.mb, nm.mt) + nm.h;
          if (spaceBefore + m.h + needNext > remaining + 1) { newPage(); continue; }
        }
      }
      curPage.push(node);
      remaining -= spaceBefore + m.h;
      prevMb = m.mb;
      qi++; continue;
    }
    const avail = remaining - spaceBefore;
    if (avail <= 4) {
      if (curPage.length) { newPage(); continue; }
      curPage.push(node); qi++; newPage(); continue;
    }
    const [head, tail] = splitNode(node, avail);
    if (head && tail) {
      curPage.push(head);
      newPage();
      queue[qi] = tail;
      continue;
    }
    if (head && !tail) {
      curPage.push(head);
      node.remove();
      qi++; continue;
    }
    // nothing fits here
    if (curPage.length) { newPage(); continue; }
    curPage.push(node);
    qi++;
    newPage();
  }
  if (qi >= queue.length && (curPage.length || pages.length === 0)) {
    pages.push(curPage); pageSects.push(pageSectStart);
    curPage = []; remaining = contentHpx; prevMb = 0; // final page consumed; a resumed call must not push it again
  }
  return true;
  }

  // ---- build sheets ----
  const content = $("content");
  content.replaceChildren();
  content.style.setProperty("--page-w", geoms[0].pageWpx + "px");
  const builtMeta = []; // {wrap, pageWpx} per built page, for per-page scaling
  let sheetIdx = 0;
  async function buildSheets(fromIdx) {
  for (let pi = fromIdx; pi < pages.length; pi++) {
    const pageNodes = pages[pi];
    const g = geoms[pageSects[pi] || 0] || geoms[0];
    const hf = hfBySect[pageSects[pi] || 0] || {};
    // Time-slice DOM construction too (150 pages = one long task otherwise).
    if ((sheetIdx++ & 7) === 7) {
      await new Promise((r) => setTimeout(r, 0));
      if (gen !== docGen) return false;
    }
    const wrap = document.createElement("div");
    wrap.className = "page-scale-wrap";
    wrap.style.setProperty("--page-w", g.pageWpx + "px");
    wrap.style.setProperty("--page-h", g.pageHpx + "px");
    const sheet = document.createElement("div");
    sheet.className = "page-sheet";
    sheet.style.width = g.pageWpx + "px";
    sheet.style.height = g.pageHpx + "px";
    sheet.style.padding = `${g.mT}px ${g.mR}px ${g.mB}px ${g.mL}px`;
    const inner = document.createElement("div");
    inner.className = "doc-body paged";
    inner.style.fontFamily = measurer.style.fontFamily;
    inner.style.fontSize = measurer.style.fontSize;
    inner.style.lineHeight = "1.35";
    for (const n of pageNodes) inner.append(n);
    sheet.append(inner);
    if (hf.header) {
      const hc = hf.header.cloneNode(true);
      hc.className = "page-hf";
      hc.style.top = Math.max(2, (g.headerDist || Math.max(2, (g.mT - (hf.headerH || 0)) / 2)) ) + "px";
      hc.style.left = g.mL + "px";
      hc.style.width = g.contentWpx + "px";
      sheet.append(hc);
    }
    if (hf.footer) {
      const fc = hf.footer.cloneNode(true);
      fc.className = "page-hf";
      fc.style.bottom = Math.max(2, (g.footerDist || Math.max(2, (g.mB - (hf.footerH || 0)) / 2)) ) + "px";
      fc.style.left = g.mL + "px";
      fc.style.width = g.contentWpx + "px";
      sheet.append(fc);
    }
    // PAGE/NUMPAGES fields (header/footer clones included).
    sheet.querySelectorAll(".field-page").forEach((e) => { e.textContent = String(pi + 1); });
    sheet.querySelectorAll(".field-numpages").forEach((e) => { e.textContent = String(pages.length); });
    wrap.append(sheet);
    content.append(wrap);
    builtMeta.push({ wrap, pageWpx: g.pageWpx });
  }
  return true;
  }
  // Progressive display: show the first pages now, paginate/build the rest
  // behind the scenes (spinner off, user can start reading immediately).
  if (!(await paginateUntil(2))) { measurer.remove(); return; }
  if (!(await buildSheets(0))) { measurer.remove(); return; }
  loading(false);
  updateDocScale();
  if (!(await paginateUntil(Infinity))) { measurer.remove(); return; }
  if (!(await buildSheets(sheetIdx))) { measurer.remove(); return; }
  // NUMPAGES is only known once pagination is complete.
  content.querySelectorAll(".field-numpages").forEach((e) => { e.textContent = String(pages.length); });
  measurer.remove();
  trackCurrentPage([...content.querySelectorAll(".page-scale-wrap")], "docx");
  saveThumb(makeCoverHtml(coverTitle, coverSnip, `Word · ${pages.length} trang`), true);
  if (cur.restorePos?.page != null) {
    setTimeout(() => document.querySelectorAll(".page-scale-wrap")[cur.restorePos.page]?.scrollIntoView({ behavior: "instant" }), 100);
  } else if (cur.restorePos?.scrollY) {
    setTimeout(() => scrollTo({ top: cur.restorePos.scrollY, behavior: "instant" }), 100);
  }

  // zoom/scale: fit width x user zoom, kept in a CSS var so resize is cheap
  function updateDocScale() {
    const avail = content.clientWidth - 20;
    if (!avail) return;
    const zoom = cur?.zoom || 1;
    for (const m of builtMeta) {
      const fit = Math.min(1, avail / m.pageWpx);
      m.wrap.style.setProperty("--doc-scale", String(fit * zoom));
    }
    if (!builtMeta.length) {
      const fit = Math.min(1, avail / pageWpx);
      content.style.setProperty("--doc-scale", String(fit * zoom));
    }
    const zl = $("zoomLabel");
    if (zl) zl.textContent = Math.round(zoom * 100) + "%";
    const zr = $("zoomRange");
    if (zr) zr.value = String(Math.round(zoom * 100));
  }
  cur.applyZoom = updateDocScale;
  adjustDocContrast();
  const ro = new ResizeObserver(() => updateDocScale());
  ro.observe(content);
  trackObserver(ro);
  updateDocScale();
  setMeta(`Word · ${pages.length} trang · ${meta.font ? meta.font + " " + (meta.fontSizePt || "") + "pt · " : ""}${fmtSize(cur.size)}`);
}

/* ================= PPTX ================= */
function attachZoomPan(viewport, inner) {
  const state = { scale: 1, x: 0, y: 0 };
  const pointers = new Map();
  let pinch = null, lastTap = null, downInfo = null;
  const clampNum = (v, a, b) => Math.min(b, Math.max(a, v));
  function apply() {
    inner.style.transform = `translate(${state.x}px, ${state.y}px) scale(${state.scale})`;
    viewport.style.touchAction = state.scale > 1 ? "none" : "pan-y";
  }
  function clampPan() {
    const iw = inner.offsetWidth, ih = inner.offsetHeight;
    const vw = viewport.clientWidth, vh = viewport.clientHeight;
    state.x = clampNum(state.x, Math.min(0, vw - iw * state.scale), 0);
    state.y = clampNum(state.y, Math.min(0, vh - ih * state.scale), 0);
    if (state.scale <= 1.001) { state.x = 0; state.y = 0; }
  }
  function setScale(ns, fx, fy) {
    ns = clampNum(ns, 1, 4);
    const r = viewport.getBoundingClientRect();
    const cx = fx == null ? r.width / 2 : fx - r.left;
    const cy = fy == null ? r.height / 2 : fy - r.top;
    const old = state.scale;
    if (old > 0) {
      state.x = cx - (cx - state.x) * (ns / old);
      state.y = cy - (cy - state.y) * (ns / old);
    }
    state.scale = ns;
    clampPan();
    apply();
  }
  function reset() { state.scale = 1; state.x = 0; state.y = 0; apply(); }
  viewport.addEventListener("wheel", (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    setScale(state.scale * (e.deltaY < 0 ? 1.15 : 0.87), e.clientX, e.clientY);
  }, { passive: false });
  viewport.addEventListener("pointerdown", (e) => {
    if (document.getElementById("content")?.classList.contains("pptx-textmode")) return;
    viewport.setPointerCapture?.(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    downInfo = { t: Date.now(), x: e.clientX, y: e.clientY };
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = { d0: Math.hypot(a.x - b.x, a.y - b.y), s0: state.scale, x0: state.x, y0: state.y, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
    }
  });
  viewport.addEventListener("pointermove", (e) => {
    if (!pointers.has(e.pointerId)) return;
    const prev = pointers.get(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const ns = clampNum(pinch.s0 * (d / Math.max(1, pinch.d0)), 1, 4);
      const r = viewport.getBoundingClientRect();
      const cx = (a.x + b.x) / 2 - r.left, cy = (a.y + b.y) / 2 - r.top;
      const scx = pinch.cx - r.left, scy = pinch.cy - r.top;
      state.x = cx - (scx - pinch.x0) * (ns / pinch.s0);
      state.y = cy - (scy - pinch.y0) * (ns / pinch.s0);
      state.scale = ns;
      clampPan(); apply();
      return;
    }
    if (pointers.size === 1 && state.scale > 1) {
      state.x += e.clientX - prev.x;
      state.y += e.clientY - prev.y;
      clampPan(); apply();
    }
  });
  const endPointer = (e) => {
    const wasDown = downInfo;
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    if (pointers.size === 0 && wasDown && e.type === "pointerup") {
      const dt = Date.now() - wasDown.t;
      const moved = Math.hypot(e.clientX - wasDown.x, e.clientY - wasDown.y);
      if (dt < 300 && moved < 14 && !document.getElementById("content")?.classList.contains("pptx-textmode")) {
        if (lastTap && Date.now() - lastTap.t < 350) {
          if (state.scale > 1.05) reset(); else setScale(2.5, e.clientX, e.clientY);
          lastTap = null;
        } else {
          lastTap = { t: Date.now() };
        }
      }
      downInfo = null;
    }
  };
  viewport.addEventListener("pointerup", endPointer);
  viewport.addEventListener("pointercancel", endPointer);
  apply();
  return { state, setScale, reset, viewport, inner };
}

async function openSlides(gen) {
  showReader(cur.name, fmtSize(cur.size), "PowerPoint");
  const fac = await coreOpen(CORE_CODE.pptx, cur.bytes);
  if (gen !== docGen) { fac.close(); return; }
  cur.facade = fac;
  const meta = await fac.meta();
  const j = await fac.textJSON();
  setMeta(`PowerPoint · ${meta.slides} slide`);
  const holder = document.createElement("div");
  const controllers = [];
  cur.zoomPans = controllers;
  const metaSpan = document.createElement("span");
  metaSpan.innerHTML = ' <button type="button" class="tbtn" id="pptxBtnFit">Vừa màn hình</button> <button type="button" class="tbtn" id="pptxBtn100">100%</button> <button type="button" class="tbtn" id="pptxBtnText">Văn bản</button>';
  $("readerMeta").append(metaSpan);
  $("content").append(holder);
  const slidesArr = j.slides || [];
  for (let i = 0; i < slidesArr.length; i++) {
    const h = slidesArr[i];
    if ((i & 3) === 3) { await new Promise((r) => setTimeout(r, 0)); if (gen !== docGen) return; }
    const no = document.createElement("p"); no.className = "slide-no"; no.textContent = `Slide ${i + 1}/${slidesArr.length}`;
    const sec = document.createElement("section"); sec.className = "slide";
    if (j.width && j.height && !h.includes("slide-canvas")) sec.style.aspectRatio = `${j.width} / ${j.height}`;
    sec.innerHTML = h || "<p>(slide trống)</p>";
    sanitizeContainer(sec);
    const canvas = sec.querySelector(".slide-canvas");
    if (canvas) {
      const vp = document.createElement("div");
      vp.className = "zoom-viewport";
      canvas.parentNode.insertBefore(vp, canvas);
      vp.append(canvas);
      controllers.push(attachZoomPan(vp, canvas));
    }
    holder.append(no, sec);
  }
  $("pptxBtnFit").onclick = () => controllers.forEach((c) => c.reset());
  $("pptxBtn100").onclick = () => controllers.forEach((c) => {
    const target = j.width ? Math.min(4, Math.max(1, j.width / Math.max(1, c.inner.offsetWidth))) : 2;
    c.setScale(target);
  });
  $("pptxBtnText").onclick = (e) => {
    const content = $("content");
    const on = content.classList.toggle("pptx-textmode");
    e.target.textContent = on ? "Trang chiếu" : "Văn bản";
    if (on) controllers.forEach((c) => c.reset());
  };
  cur.applyZoom = () => controllers.forEach((c) => c.setScale(cur.zoom || 1));
  trackCurrentPage([...holder.querySelectorAll("section.slide")], "pptx");
  if (cur.restorePos?.slide != null) {
    const secs = [...holder.querySelectorAll("section.slide")];
    const si = cur.restorePos.slide;
    if (secs[si]) setTimeout(() => secs[si].scrollIntoView({ behavior: "instant" }), 120);
  }
  try {
      const canvasEl = holder.querySelector(".slide-canvas");
      if (canvasEl && canvasEl.offsetWidth) {
      const W = 400, H = Math.max(1, Math.round(W * (j.height || 540) / Math.max(1, j.width || 960)));
      const tc = document.createElement("canvas");
      tc.width = W; tc.height = H;
      const ctx = tc.getContext("2d");
      const bgc = getComputedStyle(canvasEl).backgroundColor;
      ctx.fillStyle = (!bgc || bgc === "rgba(0, 0, 0, 0)" || bgc === "transparent") ? "#ffffff" : bgc;
      ctx.fillRect(0, 0, W, H);
      const sx = W / canvasEl.offsetWidth;
      for (const sh of canvasEl.querySelectorAll(".pptx-shape")) {
        const bg = getComputedStyle(sh).backgroundColor;
        if (bg && bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent") {
          ctx.fillStyle = bg;
          ctx.fillRect(sh.offsetLeft * sx, sh.offsetTop * sx, sh.offsetWidth * sx, sh.offsetHeight * sx);
        }
        const txt = (sh.textContent || "").trim().replace(/\s+/g, " ");
        if (txt) {
          ctx.fillStyle = "#333333";
          ctx.font = "11px sans-serif";
          ctx.fillText(txt.slice(0, 42), sh.offsetLeft * sx + 4, sh.offsetTop * sx + 14, Math.max(10, sh.offsetWidth * sx - 8));
        }
      }
      saveThumb(tc.toDataURL("image/jpeg", 0.72), false);
      }
    } catch {}
  resolveZipImages(holder, fac, gen);
}

/* ================= EPUB ================= */
function normalizeJoin(baseDir, rel) {
  const parts = [];
  const joined = rel.startsWith("/") ? rel.slice(1) : (baseDir ? baseDir + "/" + rel : rel);
  for (const seg of joined.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") parts.pop(); else parts.push(seg);
  }
  return parts.join("/");
}
async function openEpub(gen) {
  showReader(cur.name, fmtSize(cur.size), "EPUB");
  const fac = await coreOpen(CORE_CODE.epub, cur.bytes);
  if (gen !== docGen) { fac.close(); return; }
  cur.facade = fac;
  const j = await fac.textJSON();
  const chapters = j.chapters || [];
  setMeta(`EPUB · ${chapters.length} chương`);
  const nav = document.createElement("div"); nav.className = "chapter-nav";
  const sel = document.createElement("select");
  sel.setAttribute("aria-label", "Chọn chương");
  chapters.forEach((c, i) => {
    const o = document.createElement("option");
    o.value = String(i);
    o.textContent = c.title ? `${i + 1}. ${c.title}` : `Chương ${i + 1}`;
    sel.append(o);
  });
  const prev = document.createElement("button"); prev.className = "tbtn"; prev.textContent = "‹ Trước";
  const next = document.createElement("button"); next.className = "tbtn"; next.textContent = "Sau ›";
  nav.append(prev, sel, next);
  const body = document.createElement("div"); body.className = "doc-body";
  $("content").append(nav, body);

  async function showChapter(i) {
    if (gen !== docGen || i < 0 || i >= chapters.length) return;
    cur.epubChapter = i;
    cur.epubTotal = chapters.length;
    sel.value = String(i);
    prev.disabled = i === 0; next.disabled = i === chapters.length - 1;
    const ch = chapters[i];
    body.innerHTML = ch.html || "";
    sanitizeContainer(body);
    // resolve relative images against the chapter's folder in the zip
    const dir = ch.path && ch.path.includes("/") ? ch.path.slice(0, ch.path.lastIndexOf("/")) : "";
    await Promise.all([...body.querySelectorAll("img")].map(async (img) => {
      const src = img.getAttribute("src");
      if (src && /\.emf([?#]|$)/i.test(src)) {
        img.replaceWith(makeWmfPlaceholder(src));
        return;
      }
      if (!src || /^(data:|https?:|blob:)/i.test(src)) return;
      const path = normalizeJoin(dir, decodeURIComponent(src.split("#")[0]));
      try {
        const bytes = await fac.entry(path);
        if (bytes.length) {
          const url = URL.createObjectURL(new Blob([bytes], { type: blobTypeFor(path) }));
          cur.urls.push(url);
          img.src = url;
          img.decoding = "async";
        } else if (/\.wmf$/i.test(path)) {
          img.replaceWith(makeWmfPlaceholder(path));
        }
      } catch {}
    }));
    window.scrollTo(0, 0);
  }
  sel.onchange = () => showChapter(Number(sel.value));
  prev.onclick = () => showChapter(Number(sel.value) - 1);
  next.onclick = () => showChapter(Number(sel.value) + 1);
  const startChapter = Math.min(chapters.length - 1, Math.max(0, cur.restorePos?.chapter || 0));
  await showChapter(startChapter);
  if (cur.restorePos?.scrollY) setTimeout(() => scrollTo(0, cur.restorePos.scrollY), 100);
  saveThumb(makeCoverHtml(chapters[0]?.title || cur.name.replace(/\.[^.]+$/, ""), (chapters[0]?.html || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 220), "EPUB"), true);
}

/* ================= search ================= */
let searchOrig = null;
function clearSearchMarks() {
  if (window.CSS?.highlights) { try { CSS.highlights.delete("find-q"); } catch {} }
}
function highlightInContainer(q) {
  clearSearchMarks();
  const root = $("content");
  if (!q.trim()) { $("searchInfo").textContent = ""; return 0; }
  if (window.CSS?.highlights && typeof Highlight === "function") {
    const ranges = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(n) { return n.nodeValue && n.nodeValue.toLowerCase().includes(q.toLowerCase()) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT; },
    });
    const ql = q.toLowerCase();
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const hay = node.nodeValue.toLowerCase();
      let idx = 0;
      while (true) {
        const f = hay.indexOf(ql, idx);
        if (f < 0) break;
        const range = document.createRange();
        range.setStart(node, f); range.setEnd(node, f + q.length);
        ranges.push(range);
        idx = f + q.length;
        if (ranges.length >= 500) break;
      }
      if (ranges.length >= 500) break;
    }
    if (ranges.length) {
      CSS.highlights.set("find-q", new Highlight(...ranges));
      ranges[0].startContainer.scrollIntoView?.({ block: "center" });
    }
    return ranges.length;
  }
  // fallback: native find
  const found = window.find?.(q);
  return found ? 1 : 0;
}
function styleHighlightApi() {
  if (document.getElementById("hlstyle")) return;
  const st = document.createElement("style");
  st.id = "hlstyle";
  st.textContent = "::highlight(find-q){background:#fde68a;color:#111}";
  document.head.append(st);
}
async function runSearch() {
  const q = $("searchInput").value.trim();
  const resBox = $("searchResults");
  resBox.replaceChildren();
  if (!q) { clearSearchMarks(); $("searchInfo").textContent = ""; return; }
  styleHighlightApi();
  const kind = cur?.kind;
  try {
    if (kind === "xlsx" && cur?.sheetState) {
      const st = cur.sheetState;
      const ql = q.toLowerCase();
      // Scan runs in the core worker — main thread only receives the ≤60 hits.
      const hits = await st.fac.find(st.sheets, ql);
      $("searchInfo").textContent = hits.length ? `${hits.length} kết quả (tối đa hiển thị 60)` : "Không thấy kết quả";
      for (const h of hits) {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = `${st.sheets[h.s].name} · hàng ${h.r + 1}`;
        b.onclick = async () => {
          $("sheetTabs").querySelectorAll("button")[h.s]?.click();
          await new Promise((r) => setTimeout(r, 80));
          // scroll the row into view (loaded rows are chunked; scroll sentinel area)
          const rowsEl = $("content").querySelectorAll("tbody tr");
          rowsEl[Math.min(h.r, rowsEl.length - 1)]?.scrollIntoView({ block: "center" });
        };
        resBox.append(b);
      }
      return;
    }
    if (kind === "pdf") {
      if (!cur.searchData) {
        const tb = document.querySelector("pre.text-view");
        if (tb) await fillPdfText(docGen, tb, true);
      }
      const pages = cur.searchData?.pages || [];
      const ql = q.toLowerCase();
      const hits = [];
      pages.forEach((t, i) => { if ((t || "").toLowerCase().includes(ql)) hits.push(i); });
      $("searchInfo").textContent = hits.length ? `${hits.length} trang có chứa` : "Không thấy kết quả trong văn bản PDF";
      for (const p of hits.slice(0, 60)) {
        const b = document.createElement("button");
        b.type = "button"; b.textContent = "Trang " + (p + 1);
        b.onclick = () => {
          $("pdfModePages")?.click();
          document.querySelector(`.pdf-page[data-page="${p + 1}"]`)?.scrollIntoView({ block: "start" });
        };
        resBox.append(b);
      }
      return;
    }
    const n = highlightInContainer(q);
    $("searchInfo").textContent = n ? `${n} chỗ khớp` : "Không thấy kết quả";
  } catch (e) {
    $("searchInfo").textContent = "Lỗi tìm kiếm: " + (e.message || e);
  }
}
function closeSearch() {
  $("searchBar").hidden = true;
  $("searchInput").value = "";
  $("searchResults").replaceChildren();
  $("searchInfo").textContent = "";
  clearSearchMarks();
}
$("btnSearch").onclick = () => {
  const bar = $("searchBar");
  bar.hidden = !bar.hidden;
  if (!bar.hidden) { $("searchInput").focus(); if ($("searchInput").value) runSearch(); }
  else closeSearch();
};
$("btnSearchClose").onclick = closeSearch;
$("searchInput").addEventListener("keydown", (e) => { if (e.key === "Enter") runSearch(); });
$("searchInput").addEventListener("input", () => { if (!$("searchInput").value) clearSearchMarks(); });

/* ================= chrome actions ================= */
$("btnHome").onclick = async () => { await closeCurrent(); hideReader(); renderRecent(); };
$("fileInput").addEventListener("change", async () => {
  const files = [...$("fileInput").files];
  $("fileInput").value = "";
  if (files.length) openFile(files[0]).catch((e) => toast("Không mở được file: " + (e.message || e)));
});
function syncZoomUI() {
  const pct = Math.round((cur?.zoom || 1) * 100);
  const zr = $("zoomRange"); if (zr) zr.value = String(Math.min(250, Math.max(40, pct)));
  const zl = $("zoomLabel"); if (zl) zl.textContent = pct + "%";
}
$("btnZoomIn").onclick = () => { if (cur) { cur.zoom = Math.min(cur.zoom * 1.25, 4); syncZoomUI(); cur.applyZoom?.(); } };
$("btnZoomOut").onclick = () => { if (cur) { cur.zoom = Math.max(cur.zoom / 1.25, 0.4); syncZoomUI(); cur.applyZoom?.(); } };
$("btnView").onclick = () => {
  const m = $("viewMenu");
  m.hidden = !m.hidden;
  if (!m.hidden) syncZoomUI();
};
$("zoomRange").addEventListener("input", (e) => {
  if (!cur) return;
  cur.zoom = Number(e.target.value) / 100;
  syncZoomUI();
  cur.applyZoom?.();
});
$("btnResetZoom").onclick = () => {
  if (!cur) return;
  cur.zoom = 1;
  syncZoomUI();
  cur.applyZoom?.();
};
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("readerView").hidden) $("btnHome").click();
  if ((e.key === "+" || e.key === "=") && cur?.applyZoom) $("btnZoomIn").click();
  if (e.key === "-" && cur?.applyZoom) $("btnZoomOut").click();
});
const dz = $("dropzone");
dz.addEventListener("click", () => $("fileInput").click());
dz.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); $("fileInput").click(); } });
["dragover", "dragenter"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add("drag"); }));
["dragleave", "drop"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove("drag"); }));
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => {
  e.preventDefault();
  const f = e.dataTransfer?.files?.[0];
  if (f) openFile(f).catch((err) => toast("Không mở được file: " + (err.message || err)));
});
/* PWA: install prompt + file handling from OS */
let deferredInstall = null;
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredInstall = e;
  $("btnInstall").hidden = false;
});
$("btnInstall").onclick = async () => {
  if (!deferredInstall) { toast("Hãy dùng menu trình duyệt → “Cài đặt ứng dụng” / “Thêm vào màn hình chính”."); return; }
  deferredInstall.prompt();
  await deferredInstall.userChoice.catch(() => {});
  deferredInstall = null;
  $("btnInstall").hidden = true;
};
if ("launchQueue" in window) {
  try {
    window.launchQueue.setConsumer(async (params) => {
      const handle = params?.files?.[0];
      if (!handle) return;
      try { const f = await handle.getFile(); openFile(f); } catch {}
    });
  } catch {}
}

/* Web Share Target payload (Android share sheet -> Platform Reader) */
if (new URLSearchParams(location.search).get("shared") === "1") {
  history.replaceState(null, "", location.pathname + location.hash);
  (async () => {
    try {
      const metaResp = await caches.match("./shared-meta", { ignoreSearch: true });
      const names = metaResp ? await metaResp.clone().json().catch(() => []) : [];
      let opened = false;
      for (let i = 0; i < names.length; i++) {
        const r = await caches.match("./shared-" + i, { ignoreSearch: true });
        if (!r) continue;
        const blob = await (r.clone ? r.clone() : r).blob();
        const f = new File([blob], names[i] || ("shared-" + i), { type: blob.type || "" });
        await caches.delete("./shared-" + i, { ignoreSearch: true });
        if (!opened) { openFile(f); opened = true; }
      }
      await caches.delete("./shared-meta", { ignoreSearch: true });
    } catch {}
  })();
}

/* debug/testing hook (harmless in production) */
window.__reader = { openFile, detectKind, _state: () => cur };

$("btnHome").innerHTML = ICON_HOME;
const libSearchEl = $("libSearch");
if (libSearchEl) {
  libSearchEl.addEventListener("input", () => {
    libQuery = libSearchEl.value.trim().toLowerCase();
    renderRecent();
  });
}
let libMenuOpenedAt = 0;
function closeLibMenu() {
  const m = $("libMenu");
  if (m) m.hidden = true;
}
function openLibMenu(anchorBtn) {
  const m = $("libMenu");
  if (!m) return;
  libMenuOpenedAt = Date.now();
  m.hidden = false;
  const r = anchorBtn.getBoundingClientRect();
  const mw = m.offsetWidth, mh = m.offsetHeight;
  let left = Math.min(Math.max(8, r.right - mw), Math.max(8, innerWidth - mw - 8));
  let top = r.bottom + 8;
  if (top + mh > innerHeight - 8) top = Math.max(8, r.top - mh - 8);
  m.style.left = left + "px";
  m.style.top = top + "px";
  document.querySelectorAll("[data-vmode]").forEach((b) => b.classList.toggle("active", b.dataset.vmode === viewMode));
}
const btnLibSettings = $("btnLibSettings");
if (btnLibSettings) {
  btnLibSettings.onclick = (e) => {
    e.stopPropagation();
    const m = $("libMenu");
    if (m && !m.hidden) closeLibMenu(); else openLibMenu(btnLibSettings);
  };
}
document.querySelectorAll("[data-vmode]").forEach((b) => {
  b.onclick = () => {
    viewMode = b.dataset.vmode;
    try { localStorage.setItem("reader-list-mode", viewMode); } catch {}
    document.querySelectorAll("[data-vmode]").forEach((x) => x.classList.toggle("active", x === b));
    closeLibMenu();
    renderRecent();
  };
});
const libDarkToggle = $("libDarkToggle");
if (libDarkToggle) {
  libDarkToggle.onclick = () => applyDark(!document.documentElement.classList.contains("dark"));
}
document.querySelectorAll("[data-theme-val]").forEach((b) => {
  b.onclick = () => {
    themeName = b.dataset.themeVal;
    try { localStorage.setItem("reader-theme", themeName); } catch {}
    applyTheme();
  };
});
document.querySelectorAll("[data-accent-val]").forEach((b) => {
  b.onclick = () => {
    accentName = b.dataset.accentVal;
    try { localStorage.setItem("reader-accent", accentName); } catch {}
    applyAccent();
  };
});
document.querySelectorAll("[data-bg-val]").forEach((b) => {
  b.onclick = () => {
    bgPattern = b.dataset.bgVal;
    try { localStorage.setItem("reader-bgpattern", bgPattern); } catch {}
    applyBgPattern();
  };
});
document.querySelectorAll("[data-frame-val]").forEach((b) => {
  b.onclick = () => {
    frameStyle = b.dataset.frameVal;
    try { localStorage.setItem("reader-frame", frameStyle); } catch {}
    applyFrame();
  };
});
const btnBgImage = $("btnBgImage");
if (btnBgImage) btnBgImage.onclick = () => $("bgInput")?.click();
const bgInput = $("bgInput");
if (bgInput) {
  bgInput.onchange = async () => {
    const f = bgInput.files?.[0];
    bgInput.value = "";
    if (!f) return;
    try {
      const bm = await createImageBitmap(f);
      const scale = Math.min(1, 1000 / Math.max(bm.width, bm.height));
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(bm.width * scale));
      c.height = Math.max(1, Math.round(bm.height * scale));
      c.getContext("2d").drawImage(bm, 0, 0, c.width, c.height);
      bm.close?.();
      const url = c.toDataURL("image/jpeg", 0.78);
      try {
        localStorage.setItem("reader-bg-img", url);
      } catch {
        toast("Ảnh nền quá lớn để lưu trên máy — sẽ chỉ dùng trong phiên này.");
      }
      applyBgImage(url);
    } catch {
      toast("Không đọc được ảnh đã chọn.");
    }
  };
}
applyBgParams();
for (const [id, key] of [["bgOp", "op"], ["bgBlur", "blur"], ["bgBright", "bright"]]) {
  const el = $(id);
  if (el) {
    el.addEventListener("input", () => {
      bgParams[key] = Number(el.value);
      try { localStorage.setItem("reader-bg-params", JSON.stringify(bgParams)); } catch {}
      applyBgParams();
    });
  }
}
const btnBgClear = $("btnBgClear");
if (btnBgClear) {
  btnBgClear.onclick = () => {
    try { localStorage.removeItem("reader-bg-img"); } catch {}
    applyBgImage(null);
  };
}
document.addEventListener("pointerdown", (e) => {
  const m = $("libMenu");
  if (!m || m.hidden) return;
  if (!m.contains(e.target) && !e.target.closest?.("#btnLibSettings")) closeLibMenu();
}, true);
window.addEventListener("scroll", () => {
  if (Date.now() - libMenuOpenedAt < 500) return;
  closeLibMenu();
}, { passive: true });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeLibMenu(); });
renderRecent();
if ("serviceWorker" in navigator && !SINGLE) {
  // Register after first paint so SW install never competes with startup.
  const regSW = () => navigator.serviceWorker.register("sw.js").catch(() => {});
  if (document.readyState === "complete") regSW();
  else addEventListener("load", regSW, { once: true });
  // Fully offline: if the activation-time extended precache (pdf.js) was
  // interrupted, ask the SW to finish it when the page is idle & online.
  const ensureOfflineBundle = async () => {
    try {
      const reg = await navigator.serviceWorker.ready;
      const hit = await caches.match("./vendor/pdfjs/pdf.mjs", { ignoreSearch: true });
      if (!hit && reg && reg.active) reg.active.postMessage({ type: "precache-extended" });
    } catch {}
  };
  if ("requestIdleCallback" in window) requestIdleCallback(ensureOfflineBundle, { timeout: 8000 });
  else setTimeout(ensureOfflineBundle, 4000);
  addEventListener("online", ensureOfflineBundle);
}
