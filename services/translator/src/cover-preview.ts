/**
 * Cover preview debug tool.
 *
 * Upload an EPUB → the page shows the RAW extracted cover next to TWO spines
 * generated for it, side by side: 方案1 — nearest existing cloth template by
 * the cover's dominant colour; 方案2 — the gray seed template's cloth tinted
 * to the dominant colour itself (clamped to the muted library-cloth band).
 * No cover composition happens here — the pairing under evaluation is "the
 * book's own cover as-is + a matched spine". The dominant/tint swatches and
 * the per-template distance ranking are shown so the matching can be tuned.
 *
 * The HTML below is served by index.ts (`GET /preview`); the matching API is
 * `POST /preview` (multipart, field `file`). Note: the preview skips the LLM
 * title sanitizer (it needs an OpenAI round-trip), so a book whose title gets
 * sanitized at upload time may typeset slightly differently in production.
 */

export const LOGIN_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Ovid — Cover Preview</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    background: #1a1a2e; color: #e0e0e0;
    min-height: 100vh; display: flex; align-items: center; justify-content: center;
  }
  .login {
    background: #16213e; padding: 2rem; border-radius: 12px;
    display: flex; flex-direction: column; gap: 1rem; width: 320px;
  }
  h1 { font-size: 1.2rem; color: #fff; text-align: center; }
  input {
    padding: 0.6rem 1rem; border-radius: 8px; border: 1px solid #333;
    background: #0f3460; color: #fff; font-size: 1rem;
  }
  button {
    padding: 0.6rem; border-radius: 8px; border: none;
    background: #e94560; color: #fff; font-size: 1rem; cursor: pointer; font-weight: 600;
  }
  .err { color: #e94560; font-size: 0.85rem; text-align: center; display: none; }
</style>
</head>
<body>
<div class="login">
  <h1>Cover Preview</h1>
  <input id="pw" type="password" placeholder="Password" autofocus
    onkeydown="if(event.key==='Enter')login()">
  <button onclick="login()">Enter</button>
  <div id="err" class="err">Wrong password</div>
</div>
<script>
async function login() {
  const pw = document.getElementById('pw').value;
  const resp = await fetch('/preview/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: pw }),
  });
  if (resp.ok) {
    window.location.reload();
  } else {
    document.getElementById('err').style.display = 'block';
  }
}
</script>
</body>
</html>`;

export const PREVIEW_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Ovid — Cover Preview</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    background: #1a1a2e; color: #e0e0e0;
    max-width: 1120px; margin: auto; padding: clamp(1rem, 3vw, 2rem);
  }
  h1 { font-size: 1.5rem; margin-bottom: 0.5rem; color: #fff; }
  .sub { font-size: 0.9rem; line-height: 1.5; color: #bcbdd0; margin-bottom: 1.5rem; }
  .form { display: flex; gap: 0.75rem; margin-bottom: 1rem; flex-wrap: wrap; align-items: center; }
  input[type=file] {
    padding: 0.5rem; border-radius: 8px; border: 1px dashed #445;
    background: #16213e; color: #ccc; font-size: 0.9rem; flex: 1; min-width: 0;
  }
  button {
    padding: 0.6rem 1.5rem; border-radius: 8px; border: none;
    background: #e94560; color: #fff; font-size: 1rem; cursor: pointer;
    font-weight: 600; transition: opacity 0.2s;
  }
  button:hover { opacity: 0.85; }
  button:disabled { opacity: 0.5; cursor: not-allowed; }
  .status { padding: 0.75rem 1rem; border-radius: 8px; margin-bottom: 1rem; font-size: 0.9rem; }
  .status.loading { background: #1a3a5c; color: #7ec8e3; }
  .status.error { background: #3c1418; color: #e94560; }
  .status.success { background: #1a3c2a; color: #4ecca3; }
  .meta {
    background: #0f3460; padding: 0.75rem 1rem; border-radius: 8px;
    font-size: 0.85rem; margin-bottom: 1rem; line-height: 1.6; overflow-wrap: anywhere;
  }
  .meta span { color: #7ec8e3; }
  .swatch {
    display: inline-block; width: 14px; height: 14px; border-radius: 3px;
    vertical-align: -2px; margin-right: 4px; border: 1px solid rgba(255,255,255,0.25);
  }
  .comparison { display: flex; flex-wrap: wrap; gap: 1.5rem; }
  #candidates { flex: 1 1 320px; min-width: 0; }
  table { width: 100%; border-collapse: collapse; font-size: 0.85rem; }
  th, td { padding: 0.65rem 0.3rem; text-align: left; border-bottom: 1px solid #373746; }
  th { color: #bcbdd0; font-weight: 600; text-transform: uppercase; font-size: 0.72rem; letter-spacing: 0.05em; }
  th:last-child, td:last-child { text-align: right; font-variant-numeric: tabular-nums; }
  tr.chosen td { color: #4ecca3; font-weight: 600; }
  .results {
    flex: 2 1 530px; display: grid; gap: 0.75rem; min-width: 0;
    grid-template-columns: 2fr 1fr 1fr;
  }
  .card {
    background: #16213e; border-radius: 12px; padding: 1rem 0.5rem; min-width: 0;
    display: flex; flex-direction: column; align-items: center; gap: 0.75rem;
  }
  .card h3 { font-size: 0.8rem; color: #bcbdd0; text-transform: uppercase; letter-spacing: 0.05em; text-align: center; }
  .card img { border-radius: 4px; max-width: 100%; height: 320px; object-fit: contain; }
  .card .none { color: #bcbdd0; font-size: 0.85rem; padding: 2rem 1rem; }
  @media (max-width: 600px) {
    .results { grid-template-columns: 1.8fr 1fr 1fr; gap: 0.35rem; }
    .card { padding: 0.6rem 0.25rem; gap: 0.35rem; }
    .card h3 { font-size: 0.65rem; line-height: 1.35; min-height: 2.7em; }
    .card img { height: min(50vw, 265px); }
    th, td { padding-inline: 0.1rem; font-size: 0.74rem; }
    .card .none { padding: 0.5rem; text-align: center; }
  }
</style>
</head>
<body>
<h1>Cover Preview</h1>
<div class="sub">Upload an EPUB to compare the nearest cloth template with a tinted spine. The preview uses the title from the EPUB.</div>

<div class="form">
  <input id="file" type="file" accept=".epub,application/epub+zip">
  <button id="btn" onclick="generate()">Compose</button>
</div>

<div id="status"></div>
<div id="meta"></div>
<div class="comparison">
  <div id="results" class="results"></div>
  <div id="candidates"></div>
</div>

<script>
// append() treats strings from the EPUB and template manifest as text.
function element(tag, ...children) {
  const el = document.createElement(tag);
  el.append(...children);
  return el;
}

function rgbCss(c) { return 'rgb(' + c.r + ',' + c.g + ',' + c.b + ')'; }
function swatch(c) {
  const dot = element('span');
  dot.className = 'swatch';
  dot.style.backgroundColor = rgbCss(c);
  return dot;
}

function imageCard(label, uri) {
  const card = element('div', element('h3', label));
  card.className = 'card';
  if (uri) {
    const img = element('img');
    img.src = uri;
    img.alt = label;
    card.append(img);
  } else {
    const placeholder = element('div', 'No embedded cover in this EPUB');
    placeholder.className = 'none';
    card.append(placeholder);
  }
  return card;
}

async function generate() {
  const fileInput = document.getElementById('file');
  const file = fileInput.files && fileInput.files[0];
  if (!file) return;

  const btn = document.getElementById('btn');
  const status = document.getElementById('status');
  const meta = document.getElementById('meta');
  const candidates = document.getElementById('candidates');
  const results = document.getElementById('results');

  btn.disabled = true;
  btn.textContent = 'Composing...';
  status.className = 'status loading';
  status.textContent = 'Parsing EPUB and composing images...';
  meta.replaceChildren();
  candidates.replaceChildren();
  results.replaceChildren();

  const start = Date.now();

  try {
    const fd = new FormData();
    fd.append('file', file);
    const resp = await fetch('/preview', { method: 'POST', body: fd });
    const data = await resp.json();
    const elapsed = ((Date.now() - start) / 1000).toFixed(1);

    if (data.error) {
      status.className = 'status error';
      status.textContent = data.error;
      return;
    }

    status.className = 'status success';
    status.textContent = 'Composed in ' + elapsed + 's';

    meta.className = 'meta';
    meta.append(
      element('b', data.title), ' — ', data.author || 'unknown author',
      ' · spine title: ', element('span', data.spineTitle),
      ' · thickness: ', element('span', data.spineThickness.toFixed(2) + '×'),
      element('br')
    );
    if (data.dominant) {
      meta.append('Cover colour ', swatch(data.dominant), element('span', rgbCss(data.dominant)),
        ' → template ', element('span', data.chosenColor));
      if (data.tint && data.spineTinted) {
        meta.append(' · cloth tint ', swatch(data.tint), element('span', rgbCss(data.tint)));
      }
    } else {
      meta.append('No embedded cover. Random template ', element('span', data.chosenColor));
    }

    if (data.candidates && data.candidates.length) {
      const table = element('table', element('tr',
        element('th', 'Template'), element('th', 'Cloth colour'), element('th', 'Distance')));
      for (const c of data.candidates) {
        const row = element('tr',
          element('td', swatch(c.rgb), c.key),
          element('td', rgbCss(c.rgb)),
          element('td', c.distance.toFixed(1)));
        if (c.key === data.chosenColor) row.className = 'chosen';
        table.append(row);
      }
      candidates.append(table);
    }

    results.append(
      imageCard('Extracted cover', data.originalCover),
      imageCard(data.candidates?.length ? 'Nearest cloth' : 'Random cloth', data.spine)
    );
    if (data.spineTinted) {
      results.append(imageCard('Tinted cloth', data.spineTinted));
    }
  } catch (err) {
    status.className = 'status error';
    status.textContent = err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Compose';
  }
}
</script>
</body>
</html>`;
