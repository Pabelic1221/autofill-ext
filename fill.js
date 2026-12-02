(() => {
  if (window.__acf) return;

  const norm = s => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const txt = el => (el?.textContent || "").replace(/\s+/g, " ").trim();
  const SKIP = ["hidden", "submit", "button", "file", "password", "image", "reset"];
  let filled = new WeakSet();
  let undoStack = [];

  // ---------- storage ----------
  const KEYS = ["profiles", "activeProfile", "flows", "autoSites", "skipFilled", "highlight", "smart", "hiddenSections", "activeRecord"];
  const store = () => new Promise(r => chrome.storage.local.get(KEYS, r));   // not the big Excel dataset
  async function load(profileId) {
    const d = await store();
    const ps = d.profiles || [];
    const p = ps.find(p => p.id === profileId) || ps.find(p => p.id === d.activeProfile) || ps[0];
    const profileRules = (p?.rules || [])
      .filter(r => r.enabled !== false && r.keys?.length)
      .map(r => ({ id: r.id, keys: r.keys, value: r.value ?? "", concepts: conceptsOfRule(r.keys) }));
    // the selected Excel / CSV record comes first, so it wins over the profile's defaults
    const rec = d.activeRecord && d.activeRecord.enabled !== false ? d.activeRecord.rules || [] : [];
    const recRules = rec.map((r, i) => ({ id: "rec" + i, src: "record", keys: r.keys, value: r.value, concepts: conceptsOfRule(r.keys) }));
    return { rules: [...recRules, ...profileRules], d };
  }

  // ---------- describing fields ----------
  const labelsOf = el => (el.labels ? [...el.labels].map(txt) : []);
  const byIds = ids => (ids || "").split(" ").filter(Boolean).map(id => txt(document.getElementById(id)));

  // raw strings that describe a field / a radio group (id, name, label, placeholder…)
  const fieldRaw = el => [el.id, el.name, el.placeholder, el.title, el.autocomplete,
    el.getAttribute("aria-label"), ...labelsOf(el), ...byIds(el.getAttribute("aria-labelledby"))].filter(Boolean);
  const groupRaw = el => {
    const rg = el.closest('[role="radiogroup"]');
    return [el.name, txt(el.closest("fieldset")?.querySelector("legend")),
      rg?.getAttribute("aria-label"), ...byIds(rg?.getAttribute("aria-labelledby"))].filter(Boolean);
  };
  const labelOf = el =>
    (labelsOf(el).find(Boolean) || el.getAttribute("aria-label") || el.placeholder ||
      el.name || el.id || "field").slice(0, 60);
  const groupLabelOf = el =>
    (txt(el.closest("fieldset")?.querySelector("legend")) ||
      el.closest('[role="radiogroup"]')?.getAttribute("aria-label") || el.name || "radio group").slice(0, 60);
  // every text that could name one radio option (native <input> or custom role="radio")
  function radioLabels(r) {
    const out = [];
    if (r.tagName === "INPUT") {
      out.push(...labelsOf(r), r.getAttribute("aria-label"));
      let n = r.nextSibling;                                   // <input> Male   (text right after it)
      while (n && n.nodeType === 3 && !n.textContent.trim()) n = n.nextSibling;
      if (n) out.push(n.nodeType === 3 ? n.textContent : (n.tagName === "INPUT" ? "" : txt(n)));
      const par = r.parentElement;                             // <div><input><span>Male</span></div>
      if (par && par.querySelectorAll("input").length === 1) out.push(txt(par));
    } else {
      out.push(r.getAttribute("aria-label"), txt(r), r.getAttribute("data-value"), r.getAttribute("data-answer-value"));
    }
    return out.map(x => (x || "").replace(/\s+/g, " ").trim()).filter(x => x && x.length <= 80);
  }
  const rValue = r => (r.tagName === "INPUT" ? r.value : (r.getAttribute("data-value") || r.getAttribute("aria-label") || txt(r)));
  const rChecked = r => (r.tagName === "INPUT" ? r.checked : r.getAttribute("aria-checked") === "true");
  const optLabel = r => radioLabels(r)[0] || rValue(r);
  const mk = raw => {
    const pieces = raw.map(norm);
    const ntok = new Set(raw.flatMap(ACFConcepts.tokens).filter(w => !ACFConcepts.KEY_IGNORE.has(w))).size;   // how many meaningful words describe this field
    const quals = [...new Set(raw.flatMap(ACFConcepts.tokens).filter(w => ACFConcepts.QUALIFIERS.has(w)))];
    return { raw, pieces, hay: pieces.join(" "), ntok, quals };
  };

  // ---------- smart matching: synonyms, autocomplete hints, typos ----------
  const { CONCEPTS, SENSITIVE, tokens, runsOf, scoreConcepts } = ACFConcepts;   // see concepts.js

  function conceptsOf(t) {
    if (t.fc) return t.fc;
    const runs = runsOf(t.raw);
    if (SENSITIVE.some(x => runs.has(x))) return (t.fc = { win: new Set(), via: new Map() });
    const ac = (t.el.getAttribute("autocomplete") || "").toLowerCase().split(/\s+/);
    return (t.fc = scoreConcepts(runs, ac, (t.el.type || "").toLowerCase(), t.kind === "text", t.ntok, t.quals.length > 0));
  }

  function conceptsOfRule(keys) {
    const out = new Set();
    for (const k of keys) {
      if (/^css:/i.test(k)) continue;
      ACFConcepts.keyWin(k).forEach(c => out.add(c));
    }
    return out;
  }

  function lev(a, b, max) {
    if (Math.abs(a.length - b.length) > max) return max + 1;
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i]; let rowMin = i;
      for (let j = 1; j <= b.length; j++) {
        const c = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        cur[j] = c; if (c < rowMin) rowMin = c;
      }
      if (rowMin > max) return max + 1;
      prev = cur;
    }
    return prev[b.length];
  }

  // key (≥6 chars) appears in piece allowing 1–2 typos; first letter must agree ("gender" ≠ "sender")
  function fuzzyIn(key, piece) {
    const max = key.length >= 11 ? 2 : 1;
    for (let L = key.length - max; L <= key.length + max; L++)
      for (let i = 0; i + L <= piece.length; i++) {
        if (piece[i] !== key[0]) continue;
        if (lev(key, piece.slice(i, i + L), max) <= max) return true;
      }
    return false;
  }

  // length of the longest rule key found in the field's text (0 = no match)
  function directLen(r, t) {
    let best = 0;
    for (const k of r.keys) {
      if (/^css:/i.test(k)) continue;
      const n = norm(k);
      if (!n || !t.hay.includes(n)) continue;
      if (n.length <= 4 && t.ntok > 2) continue;                       // a short key like "age" must not hit "Menopause Age"
      const kq = ACFConcepts.tokens(k).filter(w => ACFConcepts.QUALIFIERS.has(w));
      if (t.quals.some(q => !kq.includes(q))) continue;                 // field is about someone else ("Mother's first name")
      best = Math.max(best, n.length);
    }
    return best;
  }
  const directHit = (r, t) => directLen(r, t) > 0;

  function similarHit(r, t) {
    const fieldToks = new Set(t.raw.flatMap(tokens));
    return r.keys.some(k => {
      if (/^css:/i.test(k)) return false;
      const tk = tokens(k), n = norm(k);
      if (tk.length >= 2 && tk.every(x => fieldToks.has(x))) return true;   // same words, other order
      return n.length >= 6 && t.pieces.some(p => fuzzyIn(n, p));            // small typos
    });
  }

  // the field is clearly something else than what the rule is about
  const conflicts = (r, fc) => r.concepts.size && fc.win.size && ![...r.concepts].some(c => fc.win.has(c));

  // returns { rule, how } where how = selector | autocomplete | type | name | synonym | similar
  function findRule(rules, t, smart) {
    for (const r of rules)
      for (const k of r.keys)
        if (/^css:/i.test(k)) { try { if (t.el.matches(k.slice(4).trim())) return { rule: r, how: "selector" }; } catch {} }

    if (!smart) {
      const r = rules.find(r => directHit(r, t));
      return r ? { rule: r, how: "name" } : null;
    }
    const fc = conceptsOf(t);
    // Excel record first, then the profile. Within each: the most specific field-name match, then synonyms.
    const lists = [rules.filter(r => r.src === "record"), rules.filter(r => r.src !== "record")];
    for (const list of lists) {
      let best = null, len = 0;
      for (const r of list) {
        if (conflicts(r, fc)) continue;
        const L = directLen(r, t);
        if (L > len) { best = r; len = L; }
      }
      if (best) return { rule: best, how: "name" };
      for (const r of list) for (const c of r.concepts) if (fc.win.has(c)) return { rule: r, how: fc.via.get(c) };
    }
    for (const list of lists) for (const r of list) if (!conflicts(r, fc) && similarHit(r, t)) return { rule: r, how: "similar" };
    return null;
  }

  // ---------- targets ----------
  // remembered per scan so the popup can say what was left out and why
  let curOpts = {}, skipEls = { disabled: new Set(), readonly: new Set(), hidden: new Set(), sections: new Set() };
  const SECTION = 'fieldset, details, [role="tabpanel"], .collapse, .collapsed, .tab-pane, .accordion-body, .accordion-collapse, .panel-collapse, .panel-body, .collapsible';

  function eligible(el) {
    const t = (el.type || "").toLowerCase();
    if (SKIP.includes(t)) return false;
    let off = el.disabled;
    try { off = off || el.matches(":disabled"); } catch {}                 // also true inside <fieldset disabled>
    if (off) { skipEls.disabled.add(el); return false; }
    if (el.readOnly) { skipEls.readonly.add(el); return false; }
    if (t !== "radio" && t !== "checkbox" && !el.getClientRects().length) {
      // Hidden because a fieldset / <details> / tab / accordion is collapsed = a real section, scan it.
      // Hidden any other way is often a bot trap, skip it.
      let hid = null;
      for (let n = el; n && n.nodeType === 1; n = n.parentElement) { if (!n.getClientRects().length) hid = n; else break; }
      const inSection = hid && (hid.matches(SECTION) || hid.closest(SECTION));
      if (curOpts.hiddenSections !== false && inSection) { skipEls.sections.add(el); return true; }
      skipEls.hidden.add(el);
      return false;
    }
    return true;
  }

  // ---------- checkbox groups (many options under one heading, e.g. "Disease Code") ----------
  const JUNK = new Set(["check", "uncheck", "select", "deselect", "all", "clear", "toggle"]);
  const cleanHead = s => (s || "").replace(/\s+/g, " ").replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "").trim();
  const junkText = s => { const tk = tokens(s); return !tk.length || tk.every(w => JUNK.has(w)); };

  // text between two neighbouring checkboxes that is NOT the options' own labels = a new heading
  function gapText(a, b) {
    try {
      const r = document.createRange();
      r.setStartAfter(a); r.setEndBefore(b);
      let t = r.toString();
      for (const x of [...radioLabels(a), ...radioLabels(b)]) t = t.split(x).join(" ");
      t = t.replace(/\([^)]*\)/g, " ");                      // "(specify)" doesn't count
      return t.replace(/[^A-Za-z0-9]/g, "").length >= 3 ? t : "";
    } catch { return ""; }
  }

  function clusterBoxes(boxes) {
    const out = []; let cur = [];
    for (const b of boxes) {
      const last = cur[cur.length - 1];
      if (last && (last.form !== b.form || gapText(last, b))) { out.push(cur); cur = []; }
      cur.push(b);
    }
    if (cur.length) out.push(cur);
    return out;
  }

  // nearest meaningful texts above the first checkbox: "Disease Code:" then "» PAST MEDICAL HISTORY «"
  function headingsBefore(first, optionTexts, max) {
    const out = [];
    try {
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
      w.currentNode = first;
      for (let steps = 0, n; steps < 80 && out.length < max && (n = w.previousNode()); steps++) {
        if (n.nodeType === 1) {
          const ty = (n.type || "").toLowerCase();
          if (n.tagName === "SELECT" || n.tagName === "TEXTAREA" ||
              (n.tagName === "INPUT" && !["button", "submit", "reset", "image", "hidden"].includes(ty))) break;   // another field
          continue;
        }
        if (n.parentElement && /^(SCRIPT|STYLE|NOSCRIPT)$/.test(n.parentElement.tagName)) continue;
        const t = cleanHead(n.textContent);
        if (!t || junkText(t) || optionTexts.has(t.toLowerCase())) continue;
        if (t.length > 80) break;
        out.push(t);
      }
    } catch {}
    return out;
  }

  // one ordinary field (select / text / single checkbox)
  const legendOf = el => {
    const fs = el.closest && el.closest("fieldset");
    const lg = fs && (fs.querySelector(":scope > legend") || fs.querySelector("legend"));
    return lg ? cleanHead(txt(lg)) : "";
  };

  function single(el) {
    const type = (el.type || "").toLowerCase();
    const kind = type === "checkbox" ? "checkbox" : el.tagName === "SELECT" ? "select" : "text";
    let raw = kind === "checkbox" ? [...new Set([...fieldRaw(el), ...radioLabels(el)])] : fieldRaw(el);
    const legend = legendOf(el);
    if (!raw.length && legend) raw = [legend];                     // an unlabeled field is named by its fieldset
    const t = { kind, el, ...mk(raw), label: kind === "checkbox" ? optLabel(el) : labelOf(el), legend, itype: type || el.tagName.toLowerCase() };
    if (t.label === "field" && legend) t.label = legend;
    if (kind === "select")
      t.options = [...el.options].filter(o => o.value !== "" && !o.disabled).map(o => txt(o)).filter(Boolean);
    if (kind === "checkbox") t.options = ["Yes", "No"];
    return t;
  }

  function groupTarget(els, optionTexts) {
    const heads = headingsBefore(els[0], optionTexts, 2);
    const label = heads[0] || "checkbox group", section = heads[1] || "";
    return {
      kind: "checks", el: els[0], els, ...mk([label, section].filter(Boolean)),
      label: (section ? `${section} · ${label}` : label).slice(0, 70),
      ruleKey: section || heads[0] || "", options: els.map(optLabel), members: els.map(single)
    };
  }

  function targets(d) {
    curOpts = d || {};
    skipEls = { disabled: new Set(), readonly: new Set(), hidden: new Set(), sections: new Set() };
    const out = [], seen = new Set();

    // groups of 3+ checkboxes under one heading
    const inGroup = new Map();
    const boxes = [...document.querySelectorAll('input[type="checkbox"]')].filter(eligible);
    let optionTexts = null;
    for (const cl of clusterBoxes(boxes)) {
      if (cl.length < 3) continue;
      optionTexts ||= new Set([...document.querySelectorAll('input[type="checkbox"], input[type="radio"]')]
        .flatMap(radioLabels).map(s => s.toLowerCase()));
      const g = groupTarget(cl, optionTexts);
      cl.forEach(b => inGroup.set(b, g));
    }

    for (const el of document.querySelectorAll("input, select, textarea")) {
      if (!eligible(el)) continue;
      const type = (el.type || "").toLowerCase();
      if (type === "checkbox" && inGroup.has(el)) {
        const g = inGroup.get(el);
        if (!g.pushed) { g.pushed = true; out.push(g); }
        continue;
      }
      if (type === "radio") {
        if (!el.name) continue;
        const key = [...document.forms].indexOf(el.form) + "|" + el.name;
        if (seen.has(key)) continue;
        seen.add(key);
        const els = [...document.querySelectorAll('input[type="radio"]')]
          .filter(r => r.name === el.name && r.form === el.form);
        out.push({ kind: "radio", el, els, ...mk(groupRaw(el)), label: groupLabelOf(el), legend: legendOf(el), options: els.map(optLabel) });
      } else {
        out.push(single(el));
      }
    }
    // custom radio groups built from <div role="radio"> (Google Forms and similar)
    for (const rg of document.querySelectorAll('[role="radiogroup"]')) {
      const els = [...rg.querySelectorAll('[role="radio"]')].filter(e => e.tagName !== "INPUT");
      if (!els.length || !rg.getClientRects().length) continue;
      const raw = [rg.getAttribute("aria-label"), ...byIds(rg.getAttribute("aria-labelledby")), rg.id].filter(Boolean);
      out.push({ kind: "radio", el: rg, els, ...mk(raw), label: (raw[0] || "radio group").slice(0, 60), options: els.map(optLabel) });
    }
    return out;
  }

  // ---------- applying ----------
  function pickBest(items, answer) {
    const a = norm(answer);
    if (!a) return null;
    return items.find(i => i.names.includes(a)) ||
      items.find(i => i.names.some(n => n && n.startsWith(a))) ||
      (a.length >= 3 ? items.find(i => i.names.some(n => n && (n.includes(a) || (n.length >= 3 && a.includes(n))))) : null);
  }

  function setValue(el, value) {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set;
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function flash(el, d) {
    if (d.highlight === false) return;
    const o = el.style.outline, off = el.style.outlineOffset;
    el.style.outline = "2px solid #6366f1";
    el.style.outlineOffset = "2px";
    setTimeout(() => { el.style.outline = o; el.style.outlineOffset = off; }, 1500);
  }

  function apply(t, value, d) {
    const skip = !!d.skipFilled;

    if (t.kind === "text" || t.kind === "select") {
      const el = t.el, prev = el.value;
      if (skip && t.kind === "text" && prev.trim()) return false;
      if (t.kind === "select") {
        const best = pickBest([...el.options].map(o => ({ o, names: [norm(o.value), norm(o.text)] })), value);
        if (!best) return false;
        setValue(el, best.o.value);
      } else setValue(el, value);
      undoStack.push(() => setValue(el, prev));
      flash(el, d);
      return true;
    }

    if (t.kind === "checks") {
      if (skip && t.els.some(e => e.checked)) return false;
      const items = checkItems(t), v = value.trim();
      const setBox = (el, want) => {
        if (el.checked === want) return;
        const was = el.checked;
        el.click();
        undoStack.push(() => { if (el.checked !== was) el.click(); });
      };
      if (/^(clear|uncheck all)$/i.test(v) && !pickBest(items, v)) { t.els.forEach(e => setBox(e, false)); return true; }
      if (/^all$/i.test(v) && !pickBest(items, v)) { t.els.forEach(e => setBox(e, true)); flash(t.els[0], d); return true; }
      let n = 0;
      for (const p of splitAnswers(v)) {
        const best = pickBest(items, p);
        if (best) { setBox(best.r, true); flash((best.r.labels && best.r.labels[0]) || best.r, d); n++; }
      }
      return n > 0;
    }

    if (t.kind === "checkbox") {
      const el = t.el;
      const want = /^(yes|true|1|on|check|checked)$/i.test(value.trim());
      if (skip && el.checked) return false;
      if (el.checked !== want) {
        el.click();
        undoStack.push(() => el.click());
      }
      flash(el.labels?.[0] || el, d);
      return true;
    }

    // radio group
    if (skip && t.els.some(rChecked)) return false;
    const best = pickBest(
      t.els.map(r => ({ r, names: [norm(rValue(r)), ...radioLabels(r).map(norm)] })), value);
    if (!best) return false;
    const prev = t.els.find(rChecked);
    best.r.click();
    undoStack.push(() => {
      if (prev) prev.click();
      else if (best.r.tagName === "INPUT") { best.r.checked = false; best.r.dispatchEvent(new Event("change", { bubbles: true })); }
    });
    flash((best.r.labels && best.r.labels[0]) || best.r, d);
    return true;
  }

  // would this answer pick a real option? (dry run, changes nothing)
  const splitAnswers = v => String(v).split(/[,;|\n]+/).map(s => s.trim()).filter(Boolean);
  const checkItems = t => t.els.map(r => ({ r, names: [norm(rValue(r)), ...radioLabels(r).map(norm)] }));
  // answers in a checkbox-group rule that match none of the options
  function checksMissing(t, value) {
    const v = String(value).trim();
    if (/^(clear|uncheck all|all)$/i.test(v)) return [];
    const items = checkItems(t);
    return splitAnswers(v).filter(p => !pickBest(items, p));
  }

  function resolves(t, value) {
    if (t.kind === "checks") return checksMissing(t, value).length === 0;
    if (t.kind === "select")
      return !!pickBest([...t.el.options].map(o => ({ names: [norm(o.value), norm(o.text)] })), value);
    if (t.kind === "radio")
      return !!pickBest(t.els.map(r => ({ names: [norm(rValue(r)), ...radioLabels(r).map(norm)] })), value);
    return true;
  }

  // ---------- public API ----------
  async function fill(opts) {
    const auto = !!opts?.auto;
    const { rules, d } = await load(opts?.profileId);
    let count = 0;
    const done = new Set();
    for (let pass = 0; pass < 3; pass++) {
      let added = 0;
      for (const t of targets(d)) {
        if (done.has(t.el) || (auto && filled.has(t.el))) continue;
        const hit = findRule(rules, t, d.smart !== false);
        if (hit && apply(t, hit.rule.value, d)) { filled.add(t.el); done.add(t.el); count++; added++; }
        else if (t.members && !hit) {                    // no rule for the whole group: try each option's own rule
          for (const m of t.members) {
            if (done.has(m.el) || (auto && filled.has(m.el))) continue;
            const h2 = findRule(rules, m, d.smart !== false);
            if (h2 && apply(m, h2.rule.value, d)) { filled.add(m.el); done.add(m.el); count++; added++; }
          }
        }
      }
      if (!added) break;
      await new Promise(r => setTimeout(r, 150));        // let the page react: a "Yes" may reveal or enable more fields
    }
    return { count };
  }

  function undo() {
    let count = 0;
    while (undoStack.length) { try { undoStack.pop()(); count++; } catch {} }
    filled = new WeakSet();
    return { count };
  }

  async function scan() {
    const { rules, d } = await load();
    return targets(d).map(t => {
      const hit = findRule(rules, t, d.smart !== false);
      const c = [...conceptsOf(t).win][0];
      return {
        label: t.label, type: t.kind, itype: t.itype || "", options: t.options || null,
        current: t.kind === "radio" ? (() => { const c = t.els.find(rChecked); return c ? optLabel(c) : null; })()
          : t.kind === "checks" ? (t.els.filter(rChecked).map(optLabel).join(", ") || null) : null,
        ruleKey: t.ruleKey || null,
        attrName: t.el.name || "", attrId: t.el.id || "", legend: t.legend || "",
        missing: t.kind === "checks" && hit ? checksMissing(t, hit.rule.value) : null,
        partial: t.members && !hit ? t.members.filter(m => findRule(rules, m, d.smart !== false)).length : 0,
        concept: c ? CONCEPTS[c].label : null,
        matched: !!hit, how: hit?.how || null, ruleId: hit?.rule.id || null, source: hit?.rule.src || null,
        value: hit ? hit.rule.value : null,
        resolved: hit ? resolves(t, hit.rule.value) : null
      };
    });
  }

  // what the last scan left out (disabled / read-only / hidden) and how many collapsed-section fields it included
  async function skipsInfo() {
    const { d } = await load();
    targets(d);
    const pack = set => ({ count: set.size, labels: [...set].slice(0, 12).map(labelOf) });
    return { disabled: pack(skipEls.disabled), readonly: pack(skipEls.readonly), hidden: pack(skipEls.hidden), sections: skipEls.sections.size };
  }

  window.__acf = { fill, undo, scan, buttons: listButtons, skips: skipsInfo };

  // ---------- auto-fill on chosen sites ----------
  function topHost() {
    try {
      const o = location.ancestorOrigins;
      return new URL(o && o.length ? o[o.length - 1] : location.href).hostname;
    } catch { return location.hostname; }
  }
  function siteHit(site) {
    site = (site || "").trim();
    if (!site) return false;
    if (site.includes("/")) return location.href.includes(site);
    const h = topHost();
    return h === site || h.endsWith("." + site);
  }

  // ---------- clickable buttons (for "then click Next") ----------
  const CLICKABLE = 'button, input[type=submit], input[type=button], [role=button], a';
  const clickLabel = el =>
    (txt(el) || el.value || el.getAttribute("aria-label") || el.title || "").trim();

  function findClickable(spec) {
    spec = (spec || "").trim();
    if (!spec) return null;
    if (spec.toLowerCase().startsWith("css:")) {
      try { return document.querySelector(spec.slice(4).trim()); } catch { return null; }
    }
    const q = norm(spec);
    const els = [...document.querySelectorAll(CLICKABLE)].filter(e => e.getClientRects().length && !e.disabled);
    return els.find(e => norm(clickLabel(e)) === q) || els.find(e => norm(clickLabel(e)).includes(q));
  }

  function listButtons() {
    const seen = new Set();
    return [...document.querySelectorAll('button, input[type=submit], input[type=button], [role=button]')]
      .filter(e => e.getClientRects().length)
      .map(clickLabel)
      .filter(l => l && l.length <= 40 && !seen.has(l) && seen.add(l))
      .slice(0, 15);
  }

  // ---------- flows: fill each page in turn, optionally click Next ----------
  const sget = k => { try { return sessionStorage.getItem(k); } catch { return null; } };
  const sset = (k, v) => { try { sessionStorage.setItem(k, v); } catch {} };
  const badge = n => { try { chrome.runtime.sendMessage({ type: "badge", n }); } catch {} };

  function scheduleClick(flow, step) {
    const key = `acf:${flow.id}:${step.id}`;
    let st; try { st = JSON.parse(sget(key)) || {}; } catch { st = {}; }
    const now = Date.now();
    if (now - (st.t || 0) > 60000) st.n = 0;                    // fresh attempt after a pause
    if (now - (st.t || 0) < 4000 || (st.n || 0) >= 3) return;   // loop guards
    sset(key, JSON.stringify({ t: now, n: (st.n || 0) + 1 }));
    setTimeout(() => {
      const b = findClickable(step.click);
      if (b && !b.disabled) b.click();
    }, Math.max(200, +step.delay || 1000));
  }

  async function tick() {
    const { d } = await load();
    const flow = (d.flows || []).find(f => f.enabled !== false && (f.steps || []).length && siteHit(f.site));
    // most specific matching step wins (longest URL fragment)
    const step = flow && flow.steps
      .filter(s => !s.url || location.href.includes(s.url))
      .sort((a, b) => (b.url || "").length - (a.url || "").length)[0];
    let count = 0;
    if (step) {
      count = (await fill({ auto: true, profileId: step.profileId })).count;
      if (count && step.click) scheduleClick(flow, step);
    } else if ((d.autoSites || []).some(siteHit)) {
      count = (await fill({ auto: true })).count;
    }
    if (count) badge(count);
  }

  (async () => {
    const { d } = await load();
    const watch = (d.autoSites || []).some(siteHit) ||
      (d.flows || []).some(f => f.enabled !== false && siteHit(f.site));
    if (!watch) return;
    await tick();
    let t;
    const later = () => { clearTimeout(t); t = setTimeout(tick, 400); };
    new MutationObserver(later).observe(document.documentElement, { childList: true, subtree: true });
    addEventListener("popstate", later);
    addEventListener("hashchange", later);
  })();
})();
