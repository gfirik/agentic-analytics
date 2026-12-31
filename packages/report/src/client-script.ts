// The only JavaScript in report.html: citation highlighting, chart tooltips and the "explain this number" panel.
// Plain ES2020, inlined, no dependencies, no network. Text is written with textContent only, so report
// strings can never become markup.
export const CLIENT_SCRIPT = String.raw`(function () {
  "use strict";
  var dataEl = document.getElementById("aa-data");
  if (!dataEl) return;
  var data = JSON.parse(dataEl.textContent || "{}");
  var facts = {};
  (data.facts || []).forEach(function (f) { facts[f.id] = f; });
  var panel = document.getElementById("aa-fact-panel");
  var texts = data.texts || [];
  var tip = document.getElementById("aa-tip");
  var note = document.getElementById("aa-ev-note");
  var back = document.getElementById("aa-ev-back");
  var lastTrigger = null;
  var lastCite = null;

  function all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function clearHighlights() {
    all(".hl").forEach(function (e) { e.classList.remove("hl"); });
    all(".cite[aria-pressed='true']").forEach(function (b) { b.setAttribute("aria-pressed", "false"); });
  }

  function showSource(id) {
    var shown = null;
    all(".ev").forEach(function (e) {
      var match = e.getAttribute("data-source") === id;
      e.hidden = !match;
      if (match) shown = e;
    });
    var side = document.getElementById("aa-evidence");
    if (side) side.hidden = !shown;
    if (note) note.hidden = true;
    if (back) back.hidden = !shown;
    return shown;
  }

  function highlightCitation(btn) {
    var wasPressed = btn.getAttribute("aria-pressed") === "true";
    clearHighlights();
    if (wasPressed) { showSource(""); return; }
    btn.setAttribute("aria-pressed", "true");
    var source = btn.getAttribute("data-source");
    var box = showSource(source);
    if (!box) return;
    lastCite = btn;
    var rows = (btn.getAttribute("data-rows") || "").split(",").filter(Boolean);
    var found = 0;
    rows.forEach(function (r) {
      var hit = all("tr[data-row='" + r + "']", box);
      if (hit.length) found += 1;
      hit.forEach(function (e) { e.classList.add("hl"); });
    });
    // The excerpt holds a few rows of each citation: say so instead of letting a citation light up nothing.
    if (note && found < rows.length) {
      note.textContent = found
        ? "Showing " + found + " of the " + rows.length + " cited rows. The rest are in the file."
        : "The cited rows are not in this excerpt. Look them up in the file: " + (btn.title || btn.textContent) + ".";
      note.hidden = false;
    }
    (btn.getAttribute("data-cells") || "").split(",").filter(Boolean).forEach(function (c) {
      all("td[data-cell='" + c + "']", box).forEach(function (e) { e.classList.add("hl"); });
    });
    var q = btn.getAttribute("data-q");
    if (q) all("mark[data-q='" + q + "']", box).forEach(function (e) { e.classList.add("hl"); });
    if (box.scrollIntoView) box.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  function openFact(id, trigger) {
    var f = facts[id];
    if (!f || !panel) return;
    lastTrigger = trigger;
    var body = panel.querySelector(".fp-body");
    body.textContent = "";
    body.appendChild(el("p", "fp-value", f.display));
    body.appendChild(el("p", "fp-label", f.name));
    var dl = el("dl", "kv");
    function row(k, v) { if (v == null || v === "") return; dl.appendChild(el("dt", null, k)); dl.appendChild(el("dd", null, v)); }
    row("Exact value", f.exact);
    if (f.metric != null) row("Meaning", texts[f.metric]);
    row("Checked", f.verified ? "yes, worked out a second time from your files" : "no");
    // A change says what it is between, right away; a total of many numbers keeps its list in the details.
    var from = (f.computation.inputs || []).filter(function (i) { return facts[i]; });
    if (from.length && from.length <= 3) row("From", from.map(function (i) { return facts[i].name + ": " + facts[i].display; }).join("; "));
    body.appendChild(dl);
    var more = el("details", "tech");
    more.appendChild(el("summary", "hint", "Technical details"));
    dl = el("dl", "kv");
    row("Computed by", f.computation.kind === "sql" ? "SQL in DuckDB" : "function " + f.computation.fn);
    if (f.computation.params) row("Parameters", JSON.stringify(f.computation.params));
    if (f.computation.inputs && f.computation.inputs.length) {
      row("Inputs", f.computation.inputs.map(function (i) { return facts[i] ? facts[i].name + " (" + i + ") = " + facts[i].display : i + " = ?"; }).join(", "));
    }
    row("Fact", f.id + " · " + f.label);
    more.appendChild(dl);
    if (f.sql != null) more.appendChild(el("pre", "sql mono", texts[f.sql]));
    if (f.cites && f.cites.length) {
      var holder = el("div", "chips");
      f.cites.forEach(function (c) {
        var b = el("button", "cite", c.label);
        b.type = "button";
        b.title = c.label;
        b.setAttribute("aria-pressed", "false");
        b.setAttribute("data-source", c.source);
        if (c.rows) b.setAttribute("data-rows", c.rows);
        if (c.cells) b.setAttribute("data-cells", c.cells);
        if (c.q) b.setAttribute("data-q", c.q);
        holder.appendChild(b);
      });
      body.appendChild(holder);
      // A long citation is cut; the number itself is worked out from every row.
      var used = f.computation.params && f.computation.params.input_rows;
      var listed = f.cites.reduce(function (n, c) { return n + (c.rows ? String(c.rows).split(",").length : 0); }, 0);
      if (listed && used > listed) body.appendChild(el("p", "hint", "Worked out from " + used + " rows. The first " + listed + " are listed here."));
    }
    body.appendChild(more);
    panel.hidden = false;
    var close = panel.querySelector("[data-close]");
    if (close && close.focus) close.focus();
  }

  function closeFact() {
    if (!panel || panel.hidden) return;
    panel.hidden = true;
    if (lastTrigger && lastTrigger.focus) lastTrigger.focus();
  }

  document.addEventListener("click", function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    // Scrolled here, not followed: the app shows the report in a frame, where following a link to a part of the page
    // loads an empty one.
    var link = t.closest("a[href^='#']");
    if (link) { e.preventDefault(); reveal(link.getAttribute("href"), true); return; }
    if (t.closest("[data-print]")) { window.print(); return; }
    var cite = t.closest(".cite");
    if (cite) { highlightCitation(cite); return; }
    if (back && t.closest("#aa-ev-back")) {
      // A citation in the number panel is gone once the panel closes: go back to the number that opened it.
      var from = lastCite && lastCite.isConnected && !lastCite.closest("[hidden]") ? lastCite : lastTrigger;
      if (from && from.isConnected) { from.scrollIntoView({ block: "center" }); from.focus({ preventScroll: true }); }
      return;
    }
    var num = t.closest("[data-fact]");
    if (num) { openFact(num.getAttribute("data-fact"), num); return; }
    if (t.closest("[data-close]")) closeFact();
  });
  function hideTip() { if (tip) tip.hidden = true; }
  document.addEventListener("pointermove", function (e) {
    var at = e.target && e.target.closest ? e.target.closest("[data-tip]") : null;
    if (!tip || !at) { hideTip(); return; }
    tip.textContent = at.getAttribute("data-tip");
    tip.hidden = false;
    var w = tip.offsetWidth;
    tip.style.left = Math.max(8, Math.min(e.clientX - w / 2, window.innerWidth - w - 8)) + "px";
    tip.style.top = Math.max(8, e.clientY - tip.offsetHeight - 14) + "px";
  });
  document.addEventListener("scroll", hideTip, { passive: true });
  // A link to a section inside a closed part opens it first.
  function reveal(hash, go) {
    var target = hash.length > 1 ? document.getElementById(decodeURIComponent(hash.slice(1))) : null;
    if (!target) return;
    var closed = target.closest("details:not([open])");
    if (closed) closed.open = true;
    if (closed || go) target.scrollIntoView();
  }
  window.addEventListener("hashchange", function () { reveal(location.hash); });
  reveal(location.hash);

  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape") { closeFact(); clearHighlights(); }
  });
})();`;
