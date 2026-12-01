// Turns a spreadsheet row into fill rules
(() => {
  const root = typeof self !== "undefined" ? self : window;

  // header = field name(s) ("first name | fname"), cell = answer; empty cells and #columns are skipped
  // map[i] (optional) replaces the header with the field names the user picked for that column
  function rulesFromRow(headers, row, map) {
    const rules = [];
    headers.forEach((hd, i) => {
      const h = (map && map[i]) || hd;
      const v = String(row[i] ?? "").trim();
      if (!h || h.startsWith("#") || !v) return;
      const keys = h.split("|").map(k => k.trim()).filter(Boolean);
      if (keys.length) rules.push({ keys, value: v });
    });
    return rules;
  }

  function guessLabelCols(headers) {
    const idx = re => headers.findIndex(h => re.test(h));
    const ln = idx(/(last ?name|surname|family|lname)/i), fn = idx(/(first ?name|given|fname)/i), nm = idx(/^(full ?name|name|patient)/i);
    if (ln >= 0 && fn >= 0) return [ln, fn];
    if (nm >= 0) return [nm];
    if (fn >= 0) return [fn];
    const first = headers.findIndex(h => h);
    return [first >= 0 ? first : 0];
  }
  const labelOf = (row, cols) => cols.map(c => String(row[c] ?? "").trim()).filter(Boolean).join(", ") || "(blank)";

  const csvCell = s => (/[",\n\r]/.test(s) ? '"' + String(s).replace(/"/g, '""') + '"' : String(s));
  const toCsv = rows => "\ufeff" + rows.map(r => r.map(csvCell).join(",")).join("\r\n");

  root.DataCore = { rulesFromRow, guessLabelCols, labelOf, toCsv };
})();
