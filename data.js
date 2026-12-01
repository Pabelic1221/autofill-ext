const $ = s => document.querySelector(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const msg = (t, kind = "") => { const m = $("#msg"); m.textContent = t; m.className = kind; };
let parsed = null, fileName = "", table = null;

async function showCurrent() {
  const { dataMeta } = await chrome.storage.local.get("dataMeta");
  const box = $("#current");
  if (!dataMeta) { box.textContent = "No data loaded yet."; return; }
  box.replaceChildren(el("p", "", `Loaded now: ${dataMeta.name}${dataMeta.sheet && dataMeta.sheet !== "CSV" ? " · " + dataMeta.sheet : ""}`),
    el("p", "hint", `${dataMeta.count} record(s) · ${dataMeta.headers.length} column(s). Pick the record in the extension popup.`));
}

async function loadFile(file) {
  if (!file) return;
  if (file.size > 20 * 1024 * 1024) return msg("That file is too large.", "bad");
  try { parsed = await XlsxLite.read(file); fileName = file.name; }
  catch (e) { parsed = null; $("#setup").hidden = true; return msg(e.message || "Couldn't read that file.", "bad"); }
  $("#sheet").replaceChildren(...parsed.sheets.map((s, i) => { const o = el("option", "", s.name); o.value = i; return o; }));
  $("#fname").textContent = fileName;
  $("#setup").hidden = false;
  msg("");
  rebuild();
}

function labelCols() {
  const v = $("#labelCol").value;
  return v === "auto" ? DataCore.guessLabelCols(table.headers) : [+v];
}

function rebuild() {
  const sh = parsed.sheets[+$("#sheet").value];
  table = XlsxLite.toTable(sh.rows, { headerRow: Math.max(0, (+$("#headerRow").value || 1) - 1), dateFmt: $("#dateFmt").value });
  const keep = $("#labelCol").value || "auto";
  $("#labelCol").replaceChildren(...[["auto", "Automatic"], ...table.headers.map((h, i) => [String(i), h || `(column ${i + 1})`])]
    .map(([v, t]) => { const o = el("option", "", t); o.value = v; return o; }));
  $("#labelCol").value = [...$("#labelCol").options].some(o => o.value === keep) ? keep : "auto";

  const used = table.headers.filter(h => h && !h.startsWith("#")).length;
  $("#stats").replaceChildren(el("span", "stat", `${table.rows.length} record(s)`), el("span", "stat", `${used} usable column(s)`));
  showRecognition();

  const thead = el("tr"); thead.append(el("th", "", "#"), ...table.headers.map(h => el("th", "", h || "(blank)")));
  const body = table.rows.slice(0, 8).map((r, i) => { const tr = el("tr"); tr.append(el("td", "", String(i + 1)), ...r.map(c => el("td", "", c))); return tr; });
  $("#preview").replaceChildren(thead, ...body);
  if (!table.rows.length) msg("No records found under that header row.", "bad"); else msg("");
}

["sheet", "headerRow", "dateFmt"].forEach(id => $("#" + id).addEventListener("change", rebuild));

$("#save").onclick = async () => {
  if (!table || !table.rows.length) return msg("Nothing to save.", "bad");
  const cols = labelCols();
  const labels = table.rows.map(r => DataCore.labelOf(r, cols));
  const old = (await chrome.storage.local.get("dataMeta")).dataMeta;
  const sheetName = parsed.sheets[+$("#sheet").value].name;
  const meta = { name: fileName, sheet: sheetName, headers: table.headers, count: table.rows.length, labels, idx: 0, done: {}, autoAdvance: !!old?.autoAdvance };
  const { colMap = {} } = await chrome.storage.local.get("colMap");
  const map = table.headers.map(h => colMap[h] || "");
  meta.used = table.headers.map((h, i) => table.rows.some(r => String(r[i] ?? "").trim() !== ""));
  const rec = { idx: 0, label: labels[0], enabled: true, rules: DataCore.rulesFromRow(table.headers, table.rows[0], map) };
  try {
    await chrome.storage.local.set({ dataset: { name: fileName, sheet: sheetName, headers: table.headers, rows: table.rows }, dataMeta: meta, activeRecord: rec });
  } catch (e) { return msg("Couldn't save: " + e.message, "bad"); }
  msg(`✔ Saved ${meta.count} record(s). Open the extension popup, pick a record and click Fill this page.`, "ok");
  
// which columns will be matched automatically, and which need a field name?
function showRecognition() {
  const box = $("#recog");
  const ok = [], need = [], empty = [];
  table.headers.forEach((h, i) => {
    if (!h || h.startsWith("#")) return;
    if (!table.rows.some(r => String(r[i] ?? "").trim() !== "")) return empty.push(h);
    const g = ACFConcepts.guess(h.split("|")[0]);
    (g ? ok : need).push([h, g]);
  });
  const group = (title, items, fmt) => {
    const d = el("details"); d.open = fmt === "need";
    d.append(el("summary", "", `${title} (${items.length})`));
    const wrap = el("div", "chips");
    items.forEach(it => wrap.append(el("span", "chip", fmt === "ok" ? `${it[0]} → ${it[1]}` : fmt === "need" ? it[0] : it)));
    d.append(wrap); return d;
  };
  box.replaceChildren(
    group("Recognized automatically", ok, "ok"),
    group("Need a field name (map them from the Detected tab)", need, "need"),
    group("Empty columns (ignored)", empty, "empty"));
}
$("#clearMap").onclick = async () => { await chrome.storage.local.remove("colMap"); msg("Column mappings cleared.", "ok"); };

showCurrent();
};

$("#choose").onclick = () => $("#file").click();
$("#file").onchange = e => loadFile(e.target.files[0]);
const drop = $("#drop");
["dragenter", "dragover"].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add("over"); }));
["dragleave", "drop"].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove("over"); }));
drop.addEventListener("drop", e => loadFile(e.dataTransfer.files[0]));

// template: one column per rule in the active profile (first field name), with the rule's answer as the example row
$("#template").onclick = async e => {
  e.preventDefault();
  const s = await chrome.storage.local.get(["profiles", "activeProfile"]);
  const p = (s.profiles || []).find(x => x.id === s.activeProfile) || (s.profiles || [])[0];
  const rules = (p?.rules || []).filter(r => r.keys?.length);
  const rows = rules.length ? [rules.map(r => r.keys[0]), rules.map(r => r.value)]
    : [["last name", "first name", "birthdate", "gender", "phone"], ["Dela Cruz", "Juan", "01/15/1990", "Male", "09123456789"]];
  const blob = new Blob([DataCore.toCsv(rows)], { type: "text/csv" });
  const a = el("a"); a.href = URL.createObjectURL(blob); a.download = "autofill-data-template.csv";
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
};

showCurrent();
