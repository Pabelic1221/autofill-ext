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
  // Compare words in each column header with the words in a form field's name / id / label.
  // Every header word must be found, and the field must not be mostly something else
  // (so AGE does not land on "pMenopauseAge"). Ties between columns are left out.
  function suggestMappings(fields, headers, used) {
    const A = root.ACFConcepts;
    const toks = s => [...new Set(A.tokens(s).filter(t => !A.KEY_IGNORE.has(t)))];
    // smoke~smoker counts, but preg~preghist (a section tag) does not: the words may differ by at most 3 letters
    const sim = (a, b) => a === b ? 1 : (a.length >= 4 && b.length >= 4 && Math.abs(a.length - b.length) <= 3 && (a.startsWith(b) || b.startsWith(a)) ? 0.85 : 0);
    const cols = headers.map((h, i) => ({ h, i, t: toks(h) }))
      .filter(c => c.h && !c.h.startsWith("#") && c.t.length && (!used || used[c.i]));
    const out = [];
    for (const f of fields) {
      // compare against the field's name/id, its label, and both together; keep the best fit
      const variants = [toks([f.attrName, f.attrId].filter(Boolean).join(" ")), toks(f.label || ""),
        toks([f.attrName, f.attrId, f.label].filter(Boolean).join(" "))].filter(v => v.length);
      if (!variants.length) continue;
      let best = null, tie = false;
      for (const c of cols) {
        let bestDice = 0;
        for (const ft of variants) {
          let got = 0;
          for (const ht of c.t) got += Math.max(...ft.map(x => sim(ht, x)));
          if (got / c.t.length < 0.75) continue;                    // every header word must be found in the field
          bestDice = Math.max(bestDice, (2 * got) / (c.t.length + ft.length));
        }
        if (bestDice < (c.t.length === 1 ? 0.8 : 0.6)) continue;    // and the field must not be mostly something else
        const score = bestDice * 10 + c.t.length;
        if (!best || score > best.score + 1e-9) { best = { header: c.h, score, dice: bestDice }; tie = false; }
        else if (Math.abs(score - best.score) <= 1e-9 && c.h !== best.header) tie = true;
      }
      if (best && !tie) out.push({ field: f, header: best.header, dice: best.dice,
        key: f.type === "checks" ? (f.ruleKey || f.label) : (f.attrName || f.attrId || f.ruleKey || f.label) });
    }
    return out;
  }

  const labelOf = (row, cols) => cols.map(c => String(row[c] ?? "").trim()).filter(Boolean).join(", ") || "(blank)";

  const csvCell = s => (/[",\n\r]/.test(s) ? '"' + String(s).replace(/"/g, '""') + '"' : String(s));
  const toCsv = rows => "\ufeff" + rows.map(r => r.map(csvCell).join(",")).join("\r\n");

  root.DataCore = { rulesFromRow, guessLabelCols, labelOf, toCsv, suggestMappings };
})();
