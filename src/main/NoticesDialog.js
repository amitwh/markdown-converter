/**
 * Third-Party Notices window markup.
 *
 * A standalone data-URL BrowserWindow, so it never loads `styles/cams2-theme.css`
 * and cannot inherit the app shell theme. It therefore carries the light CAMS2
 * dialog surface itself: `#f7f8fa` background, white cards with `#e3e6ea`
 * borders, Inter typography and brand `#e5461f` accents.
 *
 * Pure string builder (no Electron imports) so the output is testable without
 * launching the app.
 */

const FONT_STACK = "'Inter', system-ui, -apple-system, 'Segoe UI', sans-serif";

function escapeHtml(value) {
  const text = value === null || value === undefined ? '' : value;
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Build the notices window HTML.
 * @param {{notices?: string, sources?: string}} docs raw markdown documents
 * @returns {string} complete HTML document
 */
function buildNoticesHtml({ notices = '', sources = '' } = {}) {
  const noticesJson = JSON.stringify(escapeHtml(notices));
  const sourcesJson = JSON.stringify(escapeHtml(sources));

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Third-Party Notices</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: ${FONT_STACK};
      font-size: 13px;
      line-height: 1.6;
      background: #f7f8fa;
      color: #1f2429;
      -webkit-font-smoothing: antialiased;
    }
    header {
      position: sticky;
      top: 0;
      z-index: 1;
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 12px 20px;
      background: #ffffff;
      border-bottom: 1px solid #e3e6ea;
    }
    header h1 {
      flex: 1;
      margin: 0;
      font-size: 15px;
      font-weight: 700;
      letter-spacing: -0.01em;
      color: #1f2429;
    }
    header button {
      min-height: 34px;
      padding: 6px 14px;
      cursor: pointer;
      border: 1px solid #e3e6ea;
      border-radius: 8px;
      background: #ffffff;
      color: #1f2429;
      font: 600 12.5px ${FONT_STACK};
      transition: background 140ms ease, border-color 140ms ease;
    }
    header button:hover {
      background: #f2f4f6;
    }
    header button.active {
      background: #e5461f;
      border-color: #e5461f;
      color: #ffffff;
    }
    main {
      padding: 16px 20px 20px;
    }
    pre {
      white-space: pre-wrap;
      word-break: break-word;
      margin: 0;
      padding: 18px 20px;
      background: #ffffff;
      border: 1px solid #e3e6ea;
      border-radius: 12px;
      color: #3b4147;
      font: 12px/1.65 ui-monospace, Menlo, Consolas, monospace;
    }
  </style>
</head>
<body>
  <header>
    <h1>ConcreteInfo PageWeaver — Third-Party Notices</h1>
    <button id="tab-notices" class="active" type="button">Notices</button>
    <button id="tab-sources" type="button">Source Offers</button>
  </header>
  <main>
    <pre id="content"></pre>
  </main>
  <script>
    const notices = ${noticesJson};
    const sources = ${sourcesJson};
    const content = document.getElementById("content");
    const tabs = document.querySelectorAll("header button");
    content.textContent = notices;
    function swap(active) {
      tabs.forEach((tab) => tab.classList.remove("active"));
      active.classList.add("active");
    }
    document.getElementById("tab-notices").addEventListener("click", (event) => {
      content.textContent = notices;
      swap(event.currentTarget);
    });
    document.getElementById("tab-sources").addEventListener("click", (event) => {
      content.textContent = sources;
      swap(event.currentTarget);
    });
  </script>
</body>
</html>`;
}

module.exports = { buildNoticesHtml };
