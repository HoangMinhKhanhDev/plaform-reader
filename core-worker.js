// DocCore worker — runs the Rust/WASM parsers off the main thread so opening
// or searching a large document never freezes scrolling, the loading spinner,
// or touch handling (native-app behaviour). PWA only: the single-file build
// falls back to the synchronous in-page core (see app.js loadSyncCore).
import init from "./doccore.js";

const dec = new TextDecoder();
let ex = null;

function unpack(packed) {
  const p = BigInt(packed);
  const ptr = Number(p & 0xffffffffn), len = Number(p >> 32n);
  if (!len) return new Uint8Array(0);
  const out = new Uint8Array(ex.memory.buffer).slice(ptr, ptr + len);
  ex.doc_free(ptr, len);
  return out;
}
const callStr = (packed) => dec.decode(unpack(packed));
// Validate the {"error":...} envelope, then forward the raw string (no re-encode).
function rawJSON(packed) {
  const t = callStr(packed);
  const j = JSON.parse(t);
  if (j && j.error) throw new Error(j.error);
  return t;
}
function writeIn(data) {
  const ptr = ex.doc_alloc(data.length);
  new Uint8Array(ex.memory.buffer).set(data, ptr);
  return ptr;
}
function openDoc(kindCode, bytes) {
  const ptr = writeIn(bytes);
  const id = ex.doc_open(kindCode, ptr, bytes.length);
  ex.doc_free(ptr, bytes.length);
  if (!id) {
    let msg = "Không đọc được tài liệu.";
    try { msg = JSON.parse(callStr(ex.doc_last_error())).error || msg; } catch {}
    throw new Error(msg);
  }
  return id;
}
function entry(id, name) {
  const nb = new TextEncoder().encode(name);
  const ptr = writeIn(nb);
  const packed = ex.doc_entry(id, ptr, nb.length);
  ex.doc_free(ptr, nb.length);
  return unpack(packed);
}

async function boot() {
  // instantiateStreaming compiles on a background thread while downloading;
  // fall back to arrayBuffer+instantiate if the server sends the wrong MIME.
  ex = await init(fetch(new URL("./doccore_bg.wasm", self.location.href).href));
  self.postMessage({ ready: true });
}
boot().catch((e) => self.postMessage({ ready: false, error: String(e && e.message || e) }));

self.onmessage = (ev) => {
  const m = ev.data || {};
  const reply = (extra, transfer) => self.postMessage({ seq: m.seq, ...extra }, transfer || []);
  if (!ex) return reply({ ok: false, error: "Lõi chưa sẵn sàng." });
  try {
    switch (m.op) {
      case "open": {
        const id = openDoc(m.kind, new Uint8Array(m.buf));
        reply({ ok: true, id });
        break;
      }
      case "meta": reply({ ok: true, text: rawJSON(ex.doc_meta(m.id)) }); break;
      case "text": reply({ ok: true, text: callStr(ex.doc_text(m.id)) }); break;
      case "rows": reply({ ok: true, text: rawJSON(ex.doc_rows(m.id, m.sheet, m.start, m.n)) }); break;
      case "entry": {
        let bytes = entry(m.id, m.name);
        if (/\.wmf$/i.test(m.name) && bytes.length && typeof ex.doc_wmf_svg === "function") {
          // Browsers cannot render WMF (Word/MathType equation previews):
          // convert to SVG in the core; empty result means "unconvertible".
          try {
            const ptr = writeIn(bytes);
            const packed = ex.doc_wmf_svg(ptr, bytes.length);
            ex.doc_free(ptr, bytes.length);
            const svg = callStr(packed);
            bytes = svg ? new TextEncoder().encode(svg) : new Uint8Array(0);
          } catch { bytes = new Uint8Array(0); }
        }
        const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        reply({ ok: true, buf }, [buf]);
        break;
      }
      case "find": {
        // Whole-workbook search in the worker: the main thread never parses
        // row JSON for non-matching rows (sheets can have 1.5M cells).
        const hits = [];
        const sheets = m.sheets || [];
        for (let s = 0; s < sheets.length && hits.length < 60; s++) {
          let start = 0;
          const stored = sheets[s] || 0;
          while (start < stored && hits.length < 60) {
            const rows = JSON.parse(rawJSON(ex.doc_rows(m.id, s, start, 400)));
            if (!rows.length) break;
            rows.forEach((row, ri) => {
              if (hits.length >= 60) return;
              row.forEach((c, ci) => {
                if (hits.length >= 60) return;
                const t = Array.isArray(c) ? String(c[0] ?? "") : String(c ?? "");
                if (t.toLowerCase().includes(m.q)) hits.push({ s, r: start + ri, c: ci });
              });
            });
            start += rows.length;
          }
        }
        reply({ ok: true, text: JSON.stringify(hits) });
        break;
      }
      case "close": try { ex.doc_close(m.id); } catch {} reply({ ok: true }); break;
      default: reply({ ok: false, error: "Lệnh lõi không rõ: " + m.op });
    }
  } catch (e) {
    reply({ ok: false, error: String(e && e.message || e) });
  }
};
