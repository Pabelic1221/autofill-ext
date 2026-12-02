// Minimal .xlsx / .csv reader (no libraries). Handles shared strings, inline strings, booleans, dates.
(() => {
  const root = typeof self !== "undefined" ? self : window;

  // ---------- helpers ----------
  const decode = s => (s || "")
    .replace(/&(#x?[0-9a-fA-F]+|amp|lt|gt|quot|apos);/g, (m, e) =>
      e[0] === "#" ? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10))
        : ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" })[e])
    .replace(/_x([0-9A-Fa-f]{4})_/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
  const attrs = tag => { const o = {}; for (const m of tag.matchAll(/([\w:.-]+)\s*=\s*(["'])(.*?)\2/g)) o[m[1]] = m[3]; return o; };
  const numStr = v => (/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(v) && Number.isFinite(+v)) ? String(+(+v).toPrecision(15)) : decode(v);
  const textOf = s => [...s.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(m => decode(m[1])).join("");

  // ---------- zip ----------
  async function inflateRaw(data) {
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  function unzip(buf) {
    const u8 = new Uint8Array(buf), dv = new DataView(buf);
    let e = u8.length - 22;
    while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
    if (e < 0) throw new Error("This doesn't look like an Excel (.xlsx) file.");
    const count = dv.getUint16(e + 10, true);
    let p = dv.getUint32(e + 16, true);
    const files = {};
    for (let i = 0; i < count; i++) {
      if (dv.getUint32(p, true) !== 0x02014b50) throw new Error("The Excel file looks damaged.");
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
      const nlen = dv.getUint16(p + 28, true), elen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
      const lho = dv.getUint32(p + 42, true);
      const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nlen));
      const start = lho + 30 + dv.getUint16(lho + 26, true) + dv.getUint16(lho + 28, true);
      files[name] = { method, data: u8.subarray(start, start + csize) };
      p += 46 + nlen + elen + clen;
    }
    return files;
  }
  const readText = async f => new TextDecoder().decode(f.method === 0 ? f.data : await inflateRaw(f.data));

  // ---------- workbook parts ----------
  const parseShared = xml => !xml ? [] :
    [...xml.matchAll(/<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g)]
      .map(m => textOf((m[1] || "").replace(/<rPh\b[\s\S]*?<\/rPh>/g, "")));

  const BUILTIN_DATE = id => (id >= 14 && id <= 22) || (id >= 27 && id <= 36) || (id >= 45 && id <= 47) || (id >= 50 && id <= 58);
  function isDateFmt(id, code) {
    if (code != null && code !== "") {
      const c = code.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "").replace(/\\./g, "");
      return /[dmyhs]/i.test(c);
    }
    return BUILTIN_DATE(id);
  }
  function parseStyles(xml) {          // style index -> is this a date format?
    const out = {};
    if (!xml) return out;
    const custom = {};
    for (const m of xml.matchAll(/<numFmt\b[^>]*>/g)) { const a = attrs(m[0]); custom[a.numFmtId] = decode(a.formatCode || ""); }
    const block = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml);
    if (!block) return out;
    let i = 0;
    for (const m of block[1].matchAll(/<xf\b[^>]*>/g)) { const id = +attrs(m[0]).numFmtId || 0; out[i++] = isDateFmt(id, custom[id]); }
    return out;
  }

  const colIndex = ref => { let n = 0; for (const ch of /^[A-Za-z]+/.exec(ref)[0].toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };

  function parseSheet(xml, shared, dateXf) {
    const rows = []; let last = -1;
    for (const rm of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const ra = attrs(rm[1] || "");
      const ri = ra.r ? +ra.r - 1 : last + 1; last = ri;
      const row = []; let lastCol = -1;
      for (const cm of (rm[2] || "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ca = attrs(cm[1]);
        const ci = ca.r ? colIndex(ca.r) : lastCol + 1; lastCol = ci;
        const inner = cm[2] || "";
        const v = (/<v>([\s\S]*?)<\/v>/.exec(inner) || [])[1];
        let val = "";
        if (ca.t === "s") val = shared[+v] ?? "";
        else if (ca.t === "inlineStr") val = textOf(inner);
        else if (ca.t === "str") val = decode(v ?? "");
        else if (ca.t === "b") val = v === "1" ? "TRUE" : "FALSE";
        else if (ca.t === "e") val = "";
        else if (v != null && v !== "") val = dateXf[+ca.s] ? { serial: parseFloat(v) } : numStr(v);
        row[ci] = val;
      }
      for (let i = 0; i < row.length; i++) if (row[i] === undefined) row[i] = "";
      rows[ri] = row;
    }
    for (let i = 0; i < rows.length; i++) if (!rows[i]) rows[i] = [];
    return rows;
  }

  async function readXlsx(buf) {
    const files = unzip(buf);
    const get = async n => (files[n] ? readText(files[n]) : null);
    const wb = await get("xl/workbook.xml");
    if (!wb) throw new Error("This doesn't look like an Excel (.xlsx) file.");
    const relMap = {};
    for (const m of ((await get("xl/_rels/workbook.xml.rels")) || "").matchAll(/<Relationship\b[^>]*>/g)) { const a = attrs(m[0]); relMap[a.Id] = a.Target; }
    const shared = parseShared(await get("xl/sharedStrings.xml"));
    const dateXf = parseStyles(await get("xl/styles.xml"));
    const sheets = [];
    for (const m of wb.matchAll(/<sheet\b[^>]*>/g)) {
      const a = attrs(m[0]);
      const t = (relMap[a["r:id"]] || "").replace(/^\//, "");
      const xml = await get(t.startsWith("xl/") ? t : "xl/" + t);
      if (xml) sheets.push({ name: decode(a.name || "Sheet"), rows: parseSheet(xml, shared, dateXf) });
    }
    if (!sheets.length) throw new Error("No sheets found in this Excel file.");
    return { sheets };
  }

  // ---------- csv ----------
  function parseCsv(text) {
    text = text.replace(/^\ufeff/, "");
    const first = text.split(/\r?\n/, 1)[0] || "";
    const delim = [",", ";", "\t"].map(d => [d, first.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
    const rows = []; let row = [], cur = "", q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
      else if (c === '"') q = true;
      else if (c === delim) { row.push(cur); cur = ""; }
      else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cur); rows.push(row); row = []; cur = ""; }
      else cur += c;
    }
    if (cur !== "" || row.length) { row.push(cur); rows.push(row); }
    return rows;
  }

  async function read(file) {
    const name = file.name || "";
    if (/\.(csv|tsv|txt)$/i.test(name)) return { sheets: [{ name: "CSV", rows: parseCsv(await file.text()) }] };
    if (/\.xls$/i.test(name)) throw new Error("Old .xls files aren't supported. In Excel use Save As → .xlsx or .csv.");
    return readXlsx(await file.arrayBuffer());
  }

  // ---------- dates + table ----------
  function fmtDate(serial, fmt) {
    const days = Math.floor(serial), frac = serial - days;
    const mins = Math.round(frac * 1440), hh = String(Math.floor(mins / 60) % 24).padStart(2, "0"), mm = String(mins % 60).padStart(2, "0");
    if (days < 1) return `${hh}:${mm}`;
    const d = new Date(Date.UTC(1899, 11, 30) + days * 86400000);
    const y = d.getUTCFullYear(), mo = String(d.getUTCMonth() + 1).padStart(2, "0"), da = String(d.getUTCDate()).padStart(2, "0");
    const date = fmt === "dmy" ? `${da}/${mo}/${y}` : fmt === "iso" ? `${y}-${mo}-${da}` : `${mo}/${da}/${y}`;
    return mins ? `${date} ${hh}:${mm}` : date;
  }

  // rows -> { headers, rows } as plain trimmed strings
  function toTable(rows, { headerRow = 0, dateFmt = "mdy" } = {}) {
    const cell = v => (v && typeof v === "object" ? fmtDate(v.serial, dateFmt) : String(v ?? "")).trim();
    const head = (rows[headerRow] || []).map(cell);
    let w = head.length;
    while (w > 0 && head[w - 1] === "") w--;
    const data = rows.slice(headerRow + 1)
      .map(r => head.slice(0, w).map((_, i) => cell(r[i])))
      .filter(r => r.some(x => x !== ""));
    return { headers: head.slice(0, w), rows: data };
  }

  root.XlsxLite = { read, readXlsx, parseCsv, toTable, fmtDate };
})();
