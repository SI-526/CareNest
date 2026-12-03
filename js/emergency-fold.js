// "If something goes wrong" on Home (sitter index.html and parent.html): a folding section inside
// the Emergency Contacts card with the Call 911 callout and the family's emergency steps, the same
// content info.html?category=emergency shows. Closed by default; a link opens the full page.
// The callout and step markup are shared with info.html (js/app.js renderInfo) so both agree.
// Pure string builders: tests/emergency-fold.test.mjs requires this file under Node.
(function (root) {
  function esc(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  // The red "Call 911" callout. Empty when the category has none.
  function calloutHtml(callout) {
    if (!callout) return "";
    return `
      <section class="emergency-callout" aria-label="Call 911">
        <p>${esc(callout.text)}</p>
        <a class="emergency-call-btn" href="${esc(callout.href)}">${esc(callout.label)}</a>
      </section>`;
  }

  // Sample steps are strings; signed-in steps are care items ({ title, detail }).
  function stepHtml(step) {
    if (typeof step === "string") return esc(step);
    const title = `<strong>${esc(step && step.title)}</strong>`;
    return step && step.detail ? `${title} ${esc(step.detail)}` : title;
  }

  // The numbered steps, without a heading or card around them. Empty when there are none.
  function stepsListHtml(steps) {
    if (!steps || !steps.length) return "";
    return `<ol class="emergency-steps">${steps.map((step) => `<li>${stepHtml(step)}</li>`).join("")}</ol>`;
  }

  // The fold itself: a native <details> (keyboard and screen reader support for free), never
  // rendered open. Returns "" when there is no emergency category at all.
  function foldHtml(category, options) {
    if (!category) return "";
    const href = (options && options.href) || "info.html?category=emergency";
    const title = category.title || "If something goes wrong";
    const steps = stepsListHtml(category.steps);
    const body = steps
      ? `<h3 class="emergency-fold-subtitle">What to do</h3>${steps}`
      : `<p class="emergency-fold-empty">No emergency steps added yet.</p>`;
    return `
      <details class="emergency-fold" data-emergency-fold>
        <summary class="emergency-fold-summary">
          <span class="emergency-fold-icon" aria-hidden="true"><img src="assets/emergency.svg" alt="" width="20" height="20" /></span>
          <span class="emergency-fold-meta">
            <span class="emergency-fold-title">${esc(title)}</span>
            ${category.summary ? `<span class="emergency-fold-text">${esc(category.summary)}</span>` : ""}
          </span>
        </summary>
        <div class="emergency-fold-body">
          ${calloutHtml(category.callout)}
          ${body}
          <a class="panel-link emergency-fold-link" href="${esc(href)}">Full emergency page</a>
        </div>
      </details>`;
  }

  const api = { calloutHtml, stepsListHtml, foldHtml };
  if (root) root.CareNestEmergencyFold = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : null);
