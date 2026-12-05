/* Blackboard Question Editor: user interface. No framework, no build step. */
(function () {
  'use strict';
  /* Keys that confirm or edit an IME composition (Japanese, Chinese, Korean …) are left to the IME. keyCode 229 covers Safari. */
  const composing = (e) => e.isComposing || e.keyCode === 229;
  const BQ = globalThis.BQ;
  const STORE_KEY = 'bbqe:project:v1';
  const UI_KEY = 'bbqe:ui:v1';
  const XLSX_URL = (document.querySelector('meta[name="bbqe-xlsx"]') || {}).content || 'vendor/xlsx.full.min.js';

  /* ---------- tiny DOM helpers ---------- */
  const $ = (sel, root) => (root || document).querySelector(sel);
  function h(tag, attrs) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const k in attrs) {
        const v = attrs[k];
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k === 'html') el.innerHTML = v;
        else if (k === 'value') el.value = v;
        else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
        else if (v === true) el.setAttribute(k, '');
        else el.setAttribute(k, v);
      }
    }
    for (let i = 2; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  }
  function append(el, kid) {
    if (kid == null || kid === false) return;
    if (Array.isArray(kid)) { kid.forEach(k => append(el, k)); return; }
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  const ICON = {
    up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
    down: '<path d="M12 5v14M6 13l6 6 6-6"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
    trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/>',
    chevron: '<path d="M6 9l6 6 6-6"/>',
    chevronR: '<path d="M9 6l6 6-6 6"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    plus: '<path d="M12 5v14M5 12h14"/>'
  };
  const svg = (name) => '<svg viewBox="0 0 24 24" aria-hidden="true">' + ICON[name] + '</svg>';
  function iconBtn(icon, label, onclick, cls) {
    return h('button', { type: 'button', class: 'icon-btn' + (cls ? ' ' + cls : ''), title: label, 'aria-label': label, html: svg(icon), onclick });
  }
  function debounce(fn, ms) {
    let t;
    return function () { clearTimeout(t); const a = arguments; t = setTimeout(() => fn.apply(null, a), ms); };
  }
  /* Screen-reader announcements all go through one polite live region (#sr-status in index.html).
     Messages that arrive close together are read as one; the same text twice is still read twice. */
  let srTimer = null, srQueue = [];
  function announce(msg) {
    if (!msg) return;
    if (!srQueue.includes(msg)) srQueue.push(msg);
    clearTimeout(srTimer);
    srTimer = setTimeout(() => {
      // While a modal dialog is open the rest of the page is inert and silent, so speak from inside the dialog.
      const el = document.querySelector('#modal-root > dialog[open] [data-role="sr"]') || document.getElementById('sr-status');
      if (!el) return;
      const text = srQueue.join(' ');
      srQueue = [];
      el.textContent = '';
      setTimeout(() => { el.textContent = text; }, 60);
    }, 250);
  }
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } }
  };

  /* ---------- state ---------- */
  const DEFAULT_SETTINGS = { format: 'html', math: 'unicode', fileName: '', feedback: true };
  const feedbackOn = () => project.settings.feedback !== false;
  let project = null;
  let view = 'form';
  let textStale = true;   // text mode needs regenerating from the model
  let formStale = false;  // form needs re-rendering from the model
  let lastParse = null;   // last text-mode parse (for line numbers)
  const collapsed = new Set();
  let showPreviews = true;
  let activeField = null;

  function makeProject(title, questions, settings, images) {
    return { title: title || '', questions: questions || [], settings: Object.assign({}, DEFAULT_SETTINGS, settings || {}), images: cleanImages(images) };
  }

  /* ---------- pictures ----------
   * Stored in the project as { "chart.png": { type: "image/png", data: "<base64>" } } and
   * referenced from any field as <img src="chart.png" alt="…">.
   */
  const IMG_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg' };
  const MAX_SIDE = 1600;
  function cleanImages(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object') return out;
    for (const k in raw) {
      const v = raw[k];
      if (BQ.rt.isLocalImage(k) && v && IMG_TYPES[v.type] && typeof v.data === 'string' && /^[A-Za-z0-9+/=]+$/.test(v.data)) out[k] = { type: v.type, data: v.data };
    }
    return out;
  }
  const imageUrls = new Map(); // name → { data, url } blob URLs for previews
  function imageUrl(name) {
    const img = project.images[name];
    if (!img) return null;
    const hit = imageUrls.get(name);
    if (hit && hit.data === img.data) return hit.url;
    if (hit) URL.revokeObjectURL(hit.url);
    const bin = atob(img.data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([bytes], { type: img.type }));
    imageUrls.set(name, { data: img.data, url });
    return url;
  }
  /** Pictures that no question uses any more. */
  function pruneImages(p) {
    const used = new Set();
    p.questions.forEach(q => BQ.imagesInQuestion(q).forEach(n => used.add(n)));
    for (const k in p.images) if (!used.has(k)) delete p.images[k];
  }
  function uniqueImageName(file, data) {
    const ext = IMG_TYPES[file.type] || 'png';
    let base = String(file.name || '').replace(/\.[^.]*$/, '').normalize('NFKD').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
    if (!base || /^image$/i.test(base)) base = 'picture';
    for (let n = 1; ; n++) {
      const name = (n === 1 && base !== 'picture' ? base : base + '-' + n) + '.' + ext;
      const cur = project.images[name];
      if (!cur || cur.data === data) return name;
    }
  }
  const readAsDataUrl = (blob) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
  /** Shrink big photos and screenshots so projects stay small enough to autosave. */
  async function shrinkIfLarge(file) {
    if (file.type === 'image/svg+xml' || file.type === 'image/gif') return file;
    let bmp;
    try { bmp = await createImageBitmap(file); } catch (e) { return file; }
    const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
    if (scale === 1 && file.size < 700 * 1024) return file;
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale);
    c.height = Math.round(bmp.height * scale);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const type = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
    let out = await new Promise(r => c.toBlob(r, type, 0.85));
    if (out && type === 'image/png' && out.size > 700 * 1024) out = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.85));
    if (!out || (scale === 1 && out.size >= file.size)) return file;
    return new File([out], file.name.replace(/\.[^.]*$/, '') + (out.type === 'image/jpeg' ? '.jpg' : '.png'), { type: out.type });
  }
  /** Add a picture file to the project and type its tag into a field. */
  /** Store a picture file in the project. Returns { name, width } or null. */
  async function storePicture(file) {
    if (!IMG_TYPES[file.type]) { toast('Use a PNG, JPEG, GIF, WebP or SVG picture.'); return null; }
    try {
      const f = await shrinkIfLarge(file);
      const data = String(await readAsDataUrl(f)).replace(/^data:[^,]*,/, '');
      if (data.length > 2.8e6) { toast('That picture is over 2 MB. Make it smaller and try again.'); return null; }
      const name = uniqueImageName(f, data);
      project.images[name] = { type: f.type, data };
      let width = null;
      try { const bmp = await createImageBitmap(f); width = bmp.width; } catch (e) { /* SVG or unreadable size */ }
      return { name, width };
    } catch (e) {
      toast('Could not read that picture.');
      return null;
    }
  }
  /** Add a picture file to the project and put it into a field. */
  async function insertPicture(field, file) {
    if (!field) return;
    if (field.isRichField) field.saveSelection();
    const pic = await storePicture(file);
    if (!pic) return;
    if (field.isRichField) {
      // start no wider than the question area; the settings panel can change it
      const cap = field.multiline ? 480 : 160;
      field.insertPicture(pic.name, { width: pic.width && pic.width > cap ? cap : null });
      return;
    }
    try {
      const name = pic.name;
      const tag = '<img src="' + name + '" alt="describe the picture">';
      const at = tag.indexOf('describe');
      const multi = field.tagName === 'TEXTAREA';
      const before = multi && field.selectionStart > 0 && field.value[field.selectionStart - 1] !== '\n' ? '\n' : '';
      insertText(field, before + tag, before.length + at, before.length + at + 'describe the picture'.length);
      toast('Picture added. Type a short description for students who use screen readers.');
    } catch (e) {
      toast('Could not read that picture.');
    }
  }
  let pictureCallback = null;
  function pickPicture(fn) {
    pictureCallback = fn;
    $('#picture-input').click();
  }
  const pictureTarget = (el) => {
    if (!el || !el.closest) return null;
    if (el.id === 'plain') return el;
    return el.closest('.rf');
  };
  /** A visual field (js/richfield.js) wired to this project's pictures. */
  function field(o) {
    return BQ.richField(Object.assign({
      imageUrl,
      pickPicture: (cb) => pickPicture(async (file) => { const pic = await storePicture(file); cb(pic && pic.name); }),
      onPastePicture: (f, file) => insertPicture(f, file)
    }, o));
  }
  const imageFiles = (dt) => Array.from((dt && dt.files) || []).filter(f => /^image\//.test(f.type));

  const OLD_SAMPLE_TITLES = ['Example: Week 3 quiz on cell biology'];
  const isOldSample = (p) => OLD_SAMPLE_TITLES.includes(p.title) || /Professor Roy|coffee (machine|roaster)/.test(JSON.stringify(p.questions));
  function sampleProject() {
    const text = [
      '1. Which enterprise system integrates finance, HR, procurement and manufacturing data in one shared database?',
      'a. Customer relationship management (CRM)', '*b. Enterprise resource planning (ERP)', 'c. Supply chain management (SCM)', 'd. Transaction processing system (TPS)',
      'Correct feedback: Right. ERP systems share one database across the whole firm.', 'Incorrect feedback: Look for the system that spans finance, HR, procurement **and** manufacturing.', '',
      '2. Select **all** of the five components of an information system.',
      '*a. Hardware', '*b. Software', '*c. Data', '*d. Procedures', '*e. People', 'f. The department tea kettle _(Professor Liu may disagree)_', '',
      '3. In a relational database, the same foreign key value can appear in many rows of the referencing table.', 'Answer: True',
      'Incorrect feedback: Many orders can point to the same customer, so the foreign key repeats.', '',
      '4. Clicking “Add question” 200 times in a web form is an efficient business process.', 'Answer: False', '',
      '5. A local tea shop wants to start selling loose-leaf tea online. Recommend whether it should build a custom ordering system or subscribe to a SaaS e-commerce platform. Use _total cost of ownership_ and strategic fit in your answer.',
      'Sample: Recommends SaaS for a small firm: low upfront cost, vendor handles security and updates, faster launch. Notes when custom would win: unique processes that create competitive advantage.', '',
      '6. Match each phase of the systems development life cycle (SDLC) to its main activity.',
      'a. Planning = Define the scope and check feasibility', 'b. Analysis = Gather requirements and model business processes', 'c. Design = Specify the database, interface and architecture', 'd. Implementation = Build, test and go live', 'e. Maintenance = Fix and improve the system after launch', '',
      '7. Organizing tables to reduce redundancy and avoid update anomalies is called ____.',
      'Answer: normalization; normalisation; data normalization', '',
      '8. In SQL, the [w] clause filters rows before grouping, and the [h] clause filters groups after `GROUP BY`.',
      'w: WHERE; where', 'h: HAVING; having', '',
      '9. A CRM upgrade costs 80,000 dollars and adds 100,000 dollars in profit. Using $\\text{ROI} = \\frac{\\text{gain} - \\text{cost}}{\\text{cost}} \\times 100$, what is the ROI in percent?',
      'Answer: 25', 'Tolerance: 0.5'
    ].join('\n');
    return makeProject('Example: Intro to MIS, Week 5 quiz', BQ.plain.parse(text).questions);
  }

  function loadInitial() {
    const raw = store.get(STORE_KEY);
    if (raw) {
      try {
        const p = JSON.parse(raw);
        if (p && Array.isArray(p.questions) && !isOldSample(p)) {
          const pr = makeProject(p.title, p.questions.map(BQ.normalizeQuestion), p.settings, p.images);
          pruneImages(pr);
          return pr;
        }
      } catch (e) { /* fall through */ }
    }
    return sampleProject();
  }

  /* ---------- change tracking & autosave ---------- */
  let lastSaveOk = null;
  const autosave = debounce(() => {
    const ok = store.set(STORE_KEY, JSON.stringify(project));
    const el = $('#save-status');
    if (ok !== lastSaveOk) { if (!ok) announce('Not saved in this browser. Use Save project to keep your work.'); else if (lastSaveOk === false) announce('Saving in this browser again.'); }
    lastSaveOk = ok;
    if (ok) {
      const t = new Date();
      el.textContent = 'Saved in this browser ' + t.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      el.title = 'Your work is kept in this browser. Use Save project to keep a copy you can move or share.';
    } else {
      el.textContent = 'Not saved. Use Save project.';
      el.title = 'This browser is blocking storage, so your work is not kept automatically.';
    }
  }, 600);
  const refreshPanel = debounce(updatePanel, 120);

  function changed(source) {
    if (source !== 'text') textStale = true;
    autosave();
    refreshPanel();
  }

  /* ---------- rich-text toolbar & shortcuts ---------- */
  function wrapSelection(el, before, after, placeholder) {
    if (!el) return;
    after = after == null ? before : after;
    if (el.isRichField) { el.wrapSelection(before, after, placeholder); return; }
    const s = el.selectionStart, e = el.selectionEnd, v = el.value;
    const sel = v.slice(s, e) || placeholder || '';
    el.value = v.slice(0, s) + before + sel + after + v.slice(e);
    el.focus();
    el.setSelectionRange(s + before.length, s + before.length + sel.length);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
  function insertText(el, text, selectFrom, selectTo) {
    if (el.isRichField) { el.insertText(text, selectFrom, selectTo); return; }
    const s = el.selectionStart, e = el.selectionEnd, v = el.value;
    el.value = v.slice(0, s) + text + v.slice(e);
    el.focus();
    el.setSelectionRange(s + (selectFrom == null ? text.length : selectFrom), s + (selectTo == null ? text.length : selectTo));
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
  const FORMATS = {
    bold: ['**', '**', 'bold text'],
    italic: ['_', '_', 'italic text'],
    sup: ['^', '^', '2'],
    sub: ['~', '~', '2'],
    code: ['`', '`', 'code'],
    math: ['$', '$', 'x^2']
  };
  function toolbar(card, q, mainField) {
    const target = () => (activeField && card.contains(activeField) ? activeField : mainField);
    const b = (label, title, fn, cls, fmtKind) => h('button', {
      type: 'button', title, 'aria-label': title, class: cls || null,
      'data-fmt': fmtKind || null, 'aria-pressed': fmtKind && fmtKind !== 'math' ? 'false' : null,
      onmousedown: (e) => e.preventDefault(),
      onclick: fn, html: label
    });
    const fmt = (k) => () => {
      const t = target();
      if (t && t.isRichField) { t.format(k); syncFormatButtons(); return; }
      const f = FORMATS[k];
      wrapSelection(t, f[0], f[1], f[2]);
    };
    const kids = [
      b('<b>B</b>', 'Bold (Ctrl+B)', fmt('bold'), null, 'bold'),
      b('<i>I</i>', 'Italic (Ctrl+I)', fmt('italic'), null, 'italic'),
      b('x<sup>2</sup>', 'Superscript x2', fmt('sup'), null, 'sup'),  // the name includes the visible "x2" (WCAG 2.5.3)
      b('x<sub>2</sub>', 'Subscript x2', fmt('sub'), null, 'sub'),
      h('span', { class: 'sep' }),
      b('<span style="font-family:var(--font-mono)">{ }</span>', 'Code (Ctrl+`)', fmt('code'), null, 'code'),
      b('∑ math', 'Math (LaTeX, Ctrl+M)', fmt('math'), null, 'math'),
      h('span', { class: 'sep' }),
      b('▦ table', 'Insert a table', () => {
        const t = target();
        const el = t.multiline ? t : mainField;
        el.saveSelection();
        tableDialog(el);
      }),
      b('▣ picture', 'Insert a picture (question bank only). You can also paste or drop one into any field.', () => {
        const el = target();
        if (el.saveSelection) el.saveSelection();
        pickPicture((file) => insertPicture(el, file));
      })
    ];
    if (q.type === 'FIB_PLUS') {
      kids.push(b('+ blank', 'Insert a blank, like [blank1]', () => {
        const names = BQ.blanksInText(q.text);
        let n = names.length + 1;
        while (names.includes('blank' + n)) n++;
        const name = 'blank' + n;
        insertText(mainField, '[' + name + ']', 1, 1 + name.length);
      }, 'tb-right'));
    } else if (q.type === 'FIB') {
      kids.push(b('+ ____', 'Insert a blank line to show where the answer goes', () => insertText(mainField, '____'), 'tb-right'));
    }
    return h('div', { class: 'rt-toolbar', role: 'toolbar', 'aria-label': 'Formatting' }, kids);
  }
  document.addEventListener('focusin', (e) => {
    const f = e.target.closest && e.target.closest('.rt');
    if (f) activeField = f;
  });
  /* Light up B, I, x² … while the caret is in text formatted that way. */
  function syncFormatButtons() {
    const a = document.activeElement;
    const f = a && a.closest && a.closest('.rf');
    const st = f && f.formatState ? f.formatState() : null;
    document.querySelectorAll('.rt-toolbar [data-fmt][aria-pressed]').forEach(btn => {
      const card = btn.closest('.qcard');
      const on = !!(st && card && card.contains(f) && st[btn.dataset.fmt]);
      if (btn.getAttribute('aria-pressed') !== String(on)) btn.setAttribute('aria-pressed', String(on));
    });
  }
  document.addEventListener('selectionchange', debounce(syncFormatButtons, 30));
  document.addEventListener('focusout', () => setTimeout(syncFormatButtons, 0));

  /* Insert-table dialog: pick a size on the grid or type it. */
  function tableDialog(fieldEl) {
    const MAXR = 8, MAXC = 10;
    let rows = 3, cols = 3;
    const rIn = h('input', { type: 'number', class: 'inp', min: '1', max: '30', value: String(rows), 'aria-label': 'Rows' });
    const cIn = h('input', { type: 'number', class: 'inp', min: '1', max: '12', value: String(cols), 'aria-label': 'Columns' });
    const head = h('input', { type: 'checkbox', checked: true });
    const alignSel = h('select', { 'aria-label': 'Table alignment' },
      h('option', { value: 'left', text: 'Left' }), h('option', { value: 'center', text: 'Center' }), h('option', { value: 'right', text: 'Right' }));
    // Mouse shortcut only: keyboard and screen-reader users set the size with the Rows and Columns boxes.
    const grid = h('div', { class: 'tpick', 'aria-hidden': 'true' });
    const label = h('p', { class: 'fineprint' });
    const paint = () => {
      grid.querySelectorAll('button').forEach(b => b.classList.toggle('on', +b.dataset.r < rows && +b.dataset.c < cols));
      label.textContent = rows + (rows === 1 ? ' row' : ' rows') + ' × ' + cols + (cols === 1 ? ' column' : ' columns') + (head.checked ? ', first row as headings' : '');
    };
    const insert = () => {
      closeModal();
      fieldEl.insertTable(Math.max(1, Math.min(30, rows)), Math.max(1, Math.min(12, cols)), head.checked, alignSel.value);
    };
    for (let r = 0; r < MAXR; r++) for (let c = 0; c < MAXC; c++) {
      grid.append(h('button', {
        type: 'button', tabindex: '-1', 'data-r': String(r), 'data-c': String(c),
        onmouseenter: () => { rows = r + 1; cols = c + 1; rIn.value = rows; cIn.value = cols; paint(); },
        onclick: () => { rows = r + 1; cols = c + 1; insert(); }
      }));
    }
    rIn.addEventListener('input', () => { rows = Math.max(1, Math.min(30, +rIn.value || 1)); paint(); });
    cIn.addEventListener('input', () => { cols = Math.max(1, Math.min(12, +cIn.value || 1)); paint(); });
    head.addEventListener('change', paint);
    openModal({
      title: 'Insert a table',
      body: [
        h('p', null, 'Type the number of rows and columns, or point at the grid and click. You can add and remove rows and columns later, and type straight into the cells.'),
        grid, label,
        h('div', { class: 'tpick-row' },
          h('label', null, 'Rows', rIn), h('label', null, 'Columns', cIn),
          h('label', null, head, 'First row is headings'),
          h('label', null, 'Align', alignSel))
      ],
      actions: [{ label: 'Cancel', onclick: closeModal }, { label: 'Insert table', primary: true, onclick: insert }]
    });
    paint();
    rIn.focus();
    rIn.select();
  }
  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.shiftKey && (e.key === 's' || e.key === 'S')) { e.preventDefault(); saveProject(); return; }
    const t = e.target.closest && e.target.closest('.rt');
    if (!t) return;
    if (mod && !e.shiftKey && !e.altKey) {
      const k = e.key.toLowerCase();
      const map = { b: 'bold', i: 'italic', m: 'math' };
      // visual fields handle their own shortcuts (js/richfield.js)
      if (map[k]) { if (t.isRichField) return; e.preventDefault(); const f = FORMATS[map[k]]; wrapSelection(t, f[0], f[1], f[2]); return; }
      if (e.key === 'Enter') {
        const card = t.closest('.qcard');
        if (card) { e.preventDefault(); const q = findQ(card.dataset.id); addQuestion(q ? q.type : 'MC', indexOf(card.dataset.id) + 1); }
      }
    }
  });

  function autoGrow(ta) {
    ta.style.height = 'auto';
    ta.style.height = Math.max(ta.scrollHeight, 40) + 'px';
  }

  /* ---------- question cards ---------- */
  const findQ = (id) => project.questions.find(q => q.id === id);
  const indexOf = (id) => project.questions.findIndex(q => q.id === id);

  function renderList() {
    const list = $('#qlist');
    list.replaceChildren();
    if (!project.questions.length) {
      list.append(h('div', { class: 'empty' },
        h('strong', null, 'No questions yet'),
        'Add one with the buttons below, or switch to Text and paste a quiz you already wrote.'));
    }
    project.questions.forEach((q, i) => list.append(buildCard(q, i)));
    formStale = false;
  }

  function rerenderCard(q, focusSel) {
    const old = document.getElementById('card-' + q.id);
    if (!old) return renderList();
    const card = buildCard(q, indexOf(q.id));
    old.replaceWith(card);
    if (focusSel) { const f = card.querySelector(focusSel); if (f) f.focus(); }
  }

  function buildCard(q, i) {
    const isCollapsed = collapsed.has(q.id);
    const card = h('article', { class: 'qcard' + (isCollapsed ? ' collapsed' : ''), id: 'card-' + q.id, 'data-id': q.id, 'aria-labelledby': 'card-h-' + q.id });

    const handle = h('span', { class: 'drag', title: 'Drag to reorder', draggable: 'true', 'aria-hidden': 'true', text: '⋮⋮' });
    handle.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/x-bbqe-id', q.id);
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setDragImage(card, 20, 20); } catch (err) { /* ignore */ }
      card.classList.add('dragging');
    });
    handle.addEventListener('dragend', () => card.classList.remove('dragging'));
    card.addEventListener('dragover', (e) => {
      if (!e.dataTransfer.types.includes('text/x-bbqe-id')) return;
      e.preventDefault();
      card.classList.add('drag-over');
    });
    card.addEventListener('dragleave', () => card.classList.remove('drag-over'));
    card.addEventListener('drop', (e) => {
      card.classList.remove('drag-over');
      const id = e.dataTransfer.getData('text/x-bbqe-id');
      if (!id || id === q.id) return;
      e.preventDefault();
      const from = indexOf(id);
      const [moved] = project.questions.splice(from, 1);
      project.questions.splice(indexOf(q.id), 0, moved);
      renderList();
      changed();
    });

    const typeSel = h('select', { class: 'qtype', 'aria-label': 'Question type', onchange: (e) => {
      BQ.changeType(q, e.target.value);
      rerenderCard(q, '.qtype');
      changed();
    } }, BQ.TYPES.map(t => h('option', { value: t.code, selected: t.code === q.type }, t.label)));

    const head = h('header', { class: 'qhead' },
      h('h3', { class: 'sr-only', id: 'card-h-' + q.id, text: 'Question ' + (i + 1) + ', ' + BQ.TYPE_LABEL[q.type] }),
      handle,
      h('span', { class: 'qnum', text: String(i + 1) }),
      typeSel,
      h('span', { class: 'qstatus', 'data-role': 'status' }),
      h('span', { class: 'qsummary', 'data-role': 'summary', text: BQ.rt.summary(q.text) }),
      h('div', { class: 'qtools' },
        iconBtn('up', 'Move up', () => move(q, -1), 'mv'),
        iconBtn('down', 'Move down', () => move(q, 1), 'mv'),
        iconBtn('copy', 'Duplicate', () => duplicate(q)),
        iconBtn('trash', 'Delete', () => removeQ(q), 'del'),
        (() => {
          const t = iconBtn(isCollapsed ? 'chevronR' : 'chevron', isCollapsed ? 'Expand' : 'Collapse', () => toggleCollapse(q));
          t.setAttribute('aria-expanded', String(!isCollapsed));
          t.setAttribute('aria-controls', 'qbody-' + q.id);
          return t;
        })()
      ));
    card.append(head);

    const body = h('div', { class: 'qbody', id: 'qbody-' + q.id });
    card.append(body);
    if (!isCollapsed) {
      const ta = field({
        multiline: true, className: 'qtext', label: 'Question text', placeholder: placeholderFor(q.type), value: q.text,
        onInput: (v) => {
          q.text = v;
          if (q.type === 'FIB_PLUS') { BQ.syncBlanks(q); refreshBlanks(card, q); }
          touch(card, q);
        }
      });
      body.append(h('div', null,
        h('div', { class: 'field-label' }, h('span', null, 'Question'), h('span', { class: 'hint', text: hintFor(q.type) })),
        h('div', { class: 'rt-box' }, toolbar(card, q, ta), ta)));
      body.append(typeEditor(card, q));
      if (feedbackOn() && BQ.takesFeedback(q)) body.append(feedbackEditor(card, q));
      body.append(h('ul', { class: 'qissues', 'data-role': 'issues' }));
      body.append(h('div', { class: 'qpreview', 'data-role': 'preview', hidden: !showPreviews }));
    }
    updateCardMeta(card, q);
    return card;
  }

  function placeholderFor(type) {
    return {
      MC: 'Which of the following…', MA: 'Select all that apply…', TF: 'A statement that is true or false',
      ESS: 'Ask an open question…', MAT: 'Match each item to…', FIB: 'SQL stands for Structured ____ Language.',
      FIB_PLUS: 'A [pk] identifies each row, and a [fk] links tables.', NUM: 'Calculate…'
    }[type];
  }
  function hintFor(type) {
    return {
      MC: 'Select a letter to mark the correct answer', MA: 'Select every correct letter',
      FIB_PLUS: 'Write blanks as [name]', NUM: 'Students type a number', MAT: 'Blackboard shuffles the matches'
    }[type] || '';
  }

  function touch(card, q) {
    updateCardMeta(card, q);
    changed();
  }

  const vctx = () => ({ images: project.images });
  function updateCardMeta(card, q) {
    const v = BQ.validate(q, vctx());
    const st = card.querySelector('[data-role="status"]');
    if (v.errors.length) { st.className = 'qstatus err'; st.textContent = v.errors.length === 1 ? '1 to fix' : v.errors.length + ' to fix'; }
    else if (v.warnings.length) { st.className = 'qstatus warn'; st.textContent = 'Check'; }
    else { st.className = 'qstatus ok'; st.textContent = 'Ready'; }
    // Say so when an edit changes a question's status (not when cards are first drawn).
    const state = st.textContent;
    if (card.dataset.state && card.dataset.state !== state && card.isConnected) {
      announce('Question ' + (indexOf(q.id) + 1) + ': ' + (v.errors.length ? state + '. ' + v.errors[0] : v.warnings.length ? 'check. ' + v.warnings[0] : 'ready.'));
    }
    card.dataset.state = state;
    card.classList.toggle('has-error', v.errors.length > 0);
    const sum = card.querySelector('[data-role="summary"]');
    if (sum) sum.textContent = BQ.rt.summary(q.text) || '(no question text yet)';
    const list = card.querySelector('[data-role="issues"]');
    if (list) {
      list.replaceChildren(
        ...v.errors.map(m => h('li', { class: 'err', text: m })),
        ...v.warnings.map(m => h('li', { class: 'warn', text: m })));
    }
    const pv = card.querySelector('[data-role="preview"]');
    if (pv && showPreviews) pv.innerHTML = previewHtml(q);
  }

  /* ----- per-type editors ----- */
  function typeEditor(card, q) {
    switch (q.type) {
      case 'MC': case 'MA': return choicesEditor(card, q);
      case 'TF': return tfEditor(card, q);
      case 'ESS': return essayEditor(card, q);
      case 'MAT': return matchingEditor(card, q);
      case 'FIB': return fibEditor(card, q);
      case 'FIB_PLUS': return h('div', { 'data-role': 'blanks' }, blanksEditor(card, q));
      case 'NUM': return numEditor(card, q);
    }
    return h('div');
  }

  function section(label, hint, kids) {
    return h('div', null, h('div', { class: 'field-label' }, h('span', null, label), hint ? h('span', { class: 'hint', text: hint }) : null), kids);
  }

  /* "Add" slot: the last row of a .rows list. Invisible stand-ins for the leading bubble
     and the trailing remove button keep it lined up with the inputs in every skin. */
  function addSlot(label, onclick, lead) {
    return h('div', { class: 'row add-slot' },
      lead ? h('span', { class: 'bubble slot-spacer', 'aria-hidden': 'true' }) : null,
      h('button', { type: 'button', class: 'add-row', onclick },
        h('span', { class: 'add-plus', html: svg('plus') }), h('span', { text: label })),
      h('span', { class: 'icon-btn row-x slot-spacer', 'aria-hidden': 'true' }));
  }

  function choicesEditor(card, q) {
    const rows = h('div', { class: 'rows' });
    const redraw = (focusIndex) => {
      rows.replaceChildren(...q.options.map((o, idx) => choiceRow(card, q, o, idx, redraw)), add);
      if (focusIndex != null) { const inp = rows.querySelectorAll('.rf')[focusIndex]; if (inp) inp.focusEnd(); }
    };
    const add = addSlot('Add choice', () => {
      q.options.push({ text: '', correct: false });
      redraw(q.options.length - 1);
      touch(card, q);
    }, true);
    redraw();
    return section(q.type === 'MC' ? 'Answer choices' : 'Answer choices (one or more correct)', 'Enter adds the next choice', rows);
  }
  function choiceRow(card, q, o, idx, redraw) {
    const bubble = h('button', {
      type: 'button', class: 'bubble' + (q.type === 'MA' ? ' square' : ''), 'aria-pressed': String(!!o.correct),
      'aria-label': 'Mark choice ' + BQ.letter(idx) + ' as correct', title: o.correct ? 'Correct answer' : 'Mark as correct', text: BQ.letter(idx),
      onclick: () => {
        if (q.type === 'MC') q.options.forEach((x, k) => { x.correct = k === idx ? !x.correct : false; });
        else o.correct = !o.correct;
        card.querySelectorAll('.bubble').forEach((b, k) => {
          b.setAttribute('aria-pressed', String(!!q.options[k].correct));
          b.title = q.options[k].correct ? 'Correct answer' : 'Mark as correct';
        });
        touch(card, q);
      }
    });
    const inp = field({
      className: 'inp', value: o.text, label: 'Choice ' + BQ.letter(idx), placeholder: 'Choice ' + BQ.letter(idx),
      onInput: (v) => { o.text = v; touch(card, q); },
      onKeyDown: (e) => {
        if (e.key === 'Enter' && !(e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          q.options.splice(idx + 1, 0, { text: '', correct: false });
          redraw(idx + 1);
          touch(card, q);
        } else if (e.key === 'Backspace' && !o.text && q.options.length > 2) {
          e.preventDefault();
          q.options.splice(idx, 1);
          redraw(Math.max(0, idx - 1));
          touch(card, q);
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          const all = card.querySelectorAll('.rows .rf');
          const t = all[idx + (e.key === 'ArrowDown' ? 1 : -1)];
          if (t) { e.preventDefault(); t.focusEnd(); }
        }
      }
    });
    const del = iconBtn('x', 'Remove choice ' + BQ.letter(idx), () => {
      q.options.splice(idx, 1);
      redraw();
      touch(card, q);
    }, 'row-x');
    return h('div', { class: 'row' }, bubble, inp, del);
  }

  function tfEditor(card, q) {
    const mk = (val, label) => h('button', {
      type: 'button', 'aria-pressed': String(q.tf === val), text: label,
      onclick: (e) => {
        q.tf = val;
        e.target.parentNode.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b === e.target)));
        touch(card, q);
      }
    });
    return section('Correct answer', null, h('div', { class: 'tf', role: 'group', 'aria-label': 'Correct answer' }, mk(true, 'True'), mk(false, 'False')));
  }

  function essayEditor(card, q) {
    const ta = field({
      multiline: true, className: 'sample', value: q.sample, label: 'Sample answer', placeholder: 'Optional. An example answer for graders.',
      onInput: (v) => { q.sample = v; touch(card, q); }
    });
    return section('Sample answer', 'Optional', h('div', { class: 'rt-box' }, ta));
  }

  function matchingEditor(card, q) {
    const rows = h('div', { class: 'rows' });
    const redraw = (focus) => {
      rows.replaceChildren(...q.pairs.map((p, idx) => {
        const mk = (side, ph) => field({
          className: 'inp', value: p[side], placeholder: ph + ' ' + (idx + 1), label: ph + ' ' + (idx + 1),
          onInput: (v) => { p[side] = v; touch(card, q); },
          onKeyDown: (e) => {
            if (e.key === 'Enter' && !(e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              if (side === 'left') { rows.querySelectorAll('.rf')[idx * 2 + 1].focusEnd(); return; }
              q.pairs.splice(idx + 1, 0, { left: '', right: '' });
              redraw((idx + 1) * 2);
              touch(card, q);
            }
          }
        });
        return h('div', { class: 'row pair' }, mk('left', 'Prompt'), h('span', { class: 'pair-sep', text: '→' }), mk('right', 'Match'),
          iconBtn('x', 'Remove pair ' + (idx + 1), () => { q.pairs.splice(idx, 1); redraw(); touch(card, q); }, 'row-x'));
      }), add);
      if (focus != null) { const i = rows.querySelectorAll('.rf')[focus]; if (i) i.focusEnd(); }
    };
    const add = addSlot('Add pair', () => {
      q.pairs.push({ left: '', right: '' });
      redraw((q.pairs.length - 1) * 2);
      touch(card, q);
    });
    redraw();
    return section('Pairs', 'Each match must be different', rows);
  }

  function listEditor(card, q, arr, label, placeholder) {
    const rows = h('div', { class: 'rows' });
    const redraw = (focus) => {
      rows.replaceChildren(...arr.map((a, idx) => h('div', { class: 'row' },
        h('input', {
          type: 'text', class: 'inp', value: a, placeholder, 'aria-label': label + ' ' + (idx + 1),
          oninput: (e) => { arr[idx] = e.target.value; touch(card, q); },
          onkeydown: (e) => {
            if (composing(e)) return;
            if (e.key === 'Enter' && !(e.ctrlKey || e.metaKey)) { e.preventDefault(); arr.splice(idx + 1, 0, ''); redraw(idx + 1); touch(card, q); }
            else if (e.key === 'Backspace' && !arr[idx] && arr.length > 1) { e.preventDefault(); arr.splice(idx, 1); redraw(Math.max(0, idx - 1)); touch(card, q); }
          }
        }),
        iconBtn('x', 'Remove ' + label.toLowerCase(), () => { arr.splice(idx, 1); if (!arr.length) arr.push(''); redraw(); touch(card, q); }, 'row-x'))), add);
      if (focus != null) { const i = rows.querySelectorAll('input')[focus]; if (i) i.focus(); }
    };
    const add = addSlot('Add another', () => { arr.push(''); redraw(arr.length - 1); touch(card, q); });
    redraw();
    return rows;
  }

  function fibEditor(card, q) {
    if (!q.answers.length) q.answers.push('');
    return section('Accepted answers', 'Any one of these is marked correct', listEditor(card, q, q.answers, 'Accepted answer', 'e.g. photosynthesis'));
  }

  function blanksEditor(card, q) {
    BQ.syncBlanks(q);
    if (!q.blanks.length) {
      return section('Blanks', null, h('p', { class: 'note', html: 'Write each blank into the question as <code>[name]</code>, for example <code>In SQL, [w] filters rows and [h] filters groups.</code> or use <b>+ blank</b>. A row for its answers appears here.' }));
    }
    return section('Accepted answers per blank', 'Separate alternatives with ;', h('div', { class: 'rows' }, q.blanks.map(b => h('div', { class: 'blank-row' },
      h('span', { class: 'blank-name', text: '[' + b.name + ']' }),
      h('input', {
        type: 'text', class: 'inp', value: b.answers.join('; '), placeholder: 'answer; another accepted spelling', 'aria-label': 'Answers for blank ' + b.name,
        oninput: (e) => { b.answers = BQ.plain.splitList(e.target.value); touch(card, q); }
      })))));
  }
  function refreshBlanks(card, q) {
    const holder = card.querySelector('[data-role="blanks"]');
    if (!holder) return;
    const names = q.blanks.map(b => b.name).join('|');
    if (holder.dataset.names === names) return;
    const focused = document.activeElement;
    const keep = focused && holder.contains(focused) ? focused.getAttribute('aria-label') : null;
    holder.replaceChildren(blanksEditor(card, q));
    holder.dataset.names = names;
    if (keep) { const el = holder.querySelector('[aria-label="' + keep + '"]'); if (el) el.focus(); }
  }

  function numEditor(card, q) {
    const hint = h('span', { class: 'hint' });
    const upd = () => {
      const a = parseFloat(q.num.answer), t = parseFloat(q.num.tolerance);
      if (!BQ.isNumber(q.num.answer)) hint.textContent = '';
      else if (BQ.isNumber(q.num.tolerance) && t > 0) {
        const dec = Math.max(decimals(q.num.answer), decimals(q.num.tolerance));
        hint.textContent = 'Accepts any answer from ' + (a - t).toFixed(dec) + ' to ' + (a + t).toFixed(dec) + '.';
      } else hint.textContent = 'Accepts exactly ' + q.num.answer.trim() + '.';
    };
    const mk = (key, label, ph) => h('label', { class: 'num-field' },
      h('span', { class: 'field-label', text: label }),
      h('input', { type: 'text', inputmode: 'decimal', class: 'inp', value: q.num[key], placeholder: ph, oninput: (e) => { q.num[key] = e.target.value; upd(); touch(card, q); } }));
    upd();
    return h('div', { class: 'num-grid' }, mk('answer', 'Correct answer', 'e.g. 3.14'), mk('tolerance', 'Tolerance ±', 'optional, e.g. 0.01'), hint);
  }
  const decimals = (s) => { const m = /\.(\d+)/.exec(String(s)); return m ? Math.min(m[1].length, 10) : 0; };

  function feedbackEditor(card, q) {
    const mk = (key, label, ph) => {
      const ta = field({
        multiline: true, className: 'fb', value: q.feedback[key], label, placeholder: ph,
        onInput: (v) => { q.feedback[key] = v; touch(card, q); }
      });
      return h('div', { class: 'fb-field' }, h('span', { class: 'fb-label', text: label }), h('div', { class: 'rt-box' }, ta));
    };
    const has = BQ.hasFeedback(q);
    const d = h('details', { class: 'fb-box', open: has || null },
      h('summary', null, 'Feedback for students', h('span', { class: 'hint', text: ' Shown after they answer. Question bank (.zip) only.' })),
      mk('correct', 'If correct', 'Optional. For example: Right, because…'),
      mk('incorrect', 'If wrong', 'Optional. For example: Review section 3.2 on…'));
    return d;
  }

  /* ----- student-view preview ----- */
  // The highlight that marks correct answers is visual only; screen readers hear this instead.
  const SR_CORRECT = '<span class="sr-only"> (correct answer)</span>';
  function previewHtml(q) {
    const T = (s) => BQ.rt.toHtml(s || '', { math: 'preview', image: imageUrl });
    const esc = BQ.rt.escapeHtml;
    let text = T(q.text) || '<span class="pv-empty">Question text</span>';
    if (q.type === 'FIB_PLUS') text = text.replace(/\[([A-Za-z][A-Za-z0-9_-]{0,39})\]/g, '<span class="pv-blank">$1</span>');
    let body = '';
    const empty = '<span class="pv-empty">empty</span>';
    switch (q.type) {
      case 'MC':
      case 'MA':
        body = '<ol class="pv-opts">' + q.options.map((o, i) =>
          '<li class="' + (o.correct ? 'is-correct' : '') + '"><span class="pv-mark' + (q.type === 'MA' ? ' sq' : '') + '">' + BQ.letter(i) + '</span><span>' + (T(o.text) || empty) + (o.correct ? SR_CORRECT : '') + '</span></li>').join('') + '</ol>';
        break;
      case 'TF':
        body = '<ol class="pv-opts">' + [true, false].map(v => '<li class="' + (q.tf === v ? 'is-correct' : '') + '"><span class="pv-mark">' + (v ? 'T' : 'F') + '</span><span>' + (v ? 'True' : 'False') + (q.tf === v ? SR_CORRECT : '') + '</span></li>').join('') + '</ol>';
        break;
      case 'ESS':
        body = '<div class="pv-box" style="width:100%;height:48px"></div>' + (q.sample.trim() ? '<p class="pv-key">Sample answer: ' + T(q.sample) + '</p>' : '');
        break;
      case 'MAT':
        body = '<table class="pv-mat"><tbody>' + q.pairs.map(p => '<tr><td>' + (T(p.left) || empty) + '</td><td class="arrow">→</td><td class="pv-key">' + (T(p.right) || empty) + '</td></tr>').join('') + '</tbody></table>';
        break;
      case 'FIB': {
        const a = q.answers.map(s => s.trim()).filter(Boolean);
        body = '<span class="pv-box"></span> <span class="pv-key">' + (a.length ? 'Accepts: ' + a.map(esc).join(', ') : '') + '</span>';
        break;
      }
      case 'FIB_PLUS':
        body = '<div class="pv-key">' + q.blanks.map(b => '[' + esc(b.name) + '] ' + (b.answers.length ? b.answers.map(esc).join(', ') : '–')).join(' · ') + '</div>';
        break;
      case 'NUM': {
        const t = String(q.num.tolerance).trim();
        body = '<span class="pv-box" style="width:110px"></span> <span class="pv-key">' + (q.num.answer.trim() ? 'Answer: ' + esc(q.num.answer.trim()) + (t && parseFloat(t) > 0 ? ' ± ' + esc(t) : '') : '') + '</span>';
        break;
      }
    }
    let fb = '';
    if (feedbackOn() && BQ.hasFeedback(q)) {
      const row = (cls, label, v) => (BQ.rt.toPlain(v).trim() ? '<div class="pv-fb ' + cls + '"><span class="pv-fb-label">' + label + '</span> ' + T(v) + '</div>' : '');
      fb = row('ok', 'If correct:', q.feedback.correct) + row('no', 'If wrong:', q.feedback.incorrect);
    }
    return '<div class="pv-label">Student view · correct answers highlighted</div><div class="pv-q">' + text + '</div>' + body + fb;
  }

  /* ----- list operations ----- */
  function addQuestion(type, at) {
    const q = BQ.newQuestion(type);
    if (at == null || at > project.questions.length) at = project.questions.length;
    project.questions.splice(at, 0, q);
    if (view !== 'form') setView('form');
    renderList();
    changed();
    const card = document.getElementById('card-' + q.id);
    if (card) {
      card.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      const ta = card.querySelector('.qtext');
      if (ta) ta.focus({ preventScroll: true });
    }
  }
  function move(q, dir) {
    const i = indexOf(q.id), j = i + dir;
    if (j < 0 || j >= project.questions.length) return;
    project.questions.splice(i, 1);
    project.questions.splice(j, 0, q);
    renderList();
    changed();
    const btn = document.querySelector('#card-' + q.id + ' .icon-btn[aria-label="' + (dir < 0 ? 'Move up' : 'Move down') + '"]');
    if (btn) btn.focus();
  }
  /** Put keyboard focus on one of a card's header buttons after the list is redrawn. */
  function focusCardTool(id, label) {
    const b = document.querySelector('#card-' + id + ' .qtools .icon-btn[aria-label="' + label + '"]');
    if (b) { b.focus({ preventScroll: true }); return true; }
    return false;
  }
  function duplicate(q) {
    const c = BQ.cloneQuestion(q);
    const at = indexOf(q.id) + 1;
    project.questions.splice(at, 0, c);
    renderList();
    changed();
    flash(c.id);
    focusCardTool(c.id, 'Duplicate');
    toast('Question ' + (at + 1) + ' is a copy of question ' + at + '.');
  }
  function removeQ(q) {
    const i = indexOf(q.id);
    project.questions.splice(i, 1);
    renderList();
    changed();
    // Focus stays in the same spot: the Delete button of the question that moved up, or of the new last one.
    const next = project.questions[i] || project.questions[i - 1];
    if (!next || !focusCardTool(next.id, 'Delete')) { const add = $('#addbar button'); if (add) add.focus(); }
    toast('Question ' + (i + 1) + ' deleted.', 'Undo', () => {
      project.questions.splice(Math.min(i, project.questions.length), 0, q);
      renderList();
      changed();
      flash(q.id);
      focusCardTool(q.id, 'Delete');
      toast('Question ' + (i + 1) + ' restored.');
    });
  }
  function toggleCollapse(q) {
    if (collapsed.has(q.id)) collapsed.delete(q.id); else collapsed.add(q.id);
    rerenderCard(q, '.qtools .icon-btn:last-child');
  }
  function flash(id) {
    const card = document.getElementById('card-' + id);
    if (!card) return;
    card.scrollIntoView({ block: 'center' });
    card.classList.remove('flash');
    void card.offsetWidth;
    card.classList.add('flash');
  }

  /* ---------- text mode ---------- */
  function setView(v) {
    view = v;
    $('#tab-form').setAttribute('aria-selected', String(v === 'form'));
    $('#tab-text').setAttribute('aria-selected', String(v === 'text'));
    // Only the selected tab is in the Tab order; arrow keys, Home and End move between tabs.
    $('#tab-form').tabIndex = v === 'form' ? 0 : -1;
    $('#tab-text').tabIndex = v === 'text' ? 0 : -1;
    $('#form-view').hidden = v !== 'form';
    $('#text-view').hidden = v !== 'text';
    $('#btn-collapse').hidden = v !== 'form';
    $('#opt-previews').parentNode.hidden = v !== 'form';
    if (v === 'text') {
      const ta = $('#plain');
      if (textStale) {
        ta.value = BQ.plain.serialize(project.questions, { feedback: feedbackOn() });
        textStale = false;
        lastParse = BQ.plain.parse(ta.value);
      }
      renderDiag();
    } else if (formStale) {
      renderList();
    }
    try { store.set(UI_KEY, JSON.stringify({ view: v, showPreviews })); } catch (e) { /* ignore */ }
  }

  const onTextInput = debounce(() => {
    const ta = $('#plain');
    const res = BQ.plain.parse(ta.value);
    if (res.convertedFromBb) {
      ta.value = BQ.plain.serialize(res.questions, { feedback: feedbackOn() });
      lastParse = BQ.plain.parse(ta.value);
      toast('Converted Blackboard rows into text format.');
    } else lastParse = res;
    if (!feedbackOn()) {
      // Feedback is hidden in Text mode while switched off; keep what each question already had.
      lastParse.questions.forEach((q, i) => {
        const old = project.questions[i];
        if (old && old.feedback && !q.feedback.correct && !q.feedback.incorrect) q.feedback = { correct: old.feedback.correct, incorrect: old.feedback.incorrect };
      });
    }
    project.questions = lastParse.questions;
    formStale = true;
    changed('text');
    renderDiag();
  }, 300);

  let lastDiagSummary = null;
  const announceDiag = debounce((msg) => announce(msg), 1500);  // after typing pauses
  function renderDiag() {
    const box = $('#text-diag');
    if (!lastParse) { box.replaceChildren(); return; }
    const items = [];
    lastParse.issues.forEach(is => items.push({ line: is.line, level: is.level === 'error' ? 'err' : is.level === 'info' ? 'info' : 'warn', text: is.message }));
    lastParse.questions.forEach((q, i) => {
      const v = BQ.validate(q, vctx());
      v.errors.forEach(m => items.push({ line: lastParse.lines[i], level: 'err', text: 'Q' + (i + 1) + ' (' + BQ.TYPE_LABEL[q.type] + '): ' + m }));
    });
    items.sort((a, b) => a.line - b.line);
    const errs = items.filter(it => it.level === 'err').length;
    const summary = errs ? errs + (errs === 1 ? ' problem' : ' problems') + ' to fix in the text.' : lastParse.questions.length ? 'No problems found in the text.' : '';
    if (view === 'text' && summary !== lastDiagSummary && lastDiagSummary !== null) announceDiag(summary);
    lastDiagSummary = summary;
    if (!items.length) {
      const n = lastParse.questions.length;
      box.replaceChildren(h('p', { class: 'ok-line', text: n ? n + (n === 1 ? ' question' : ' questions') + ' read, no problems found.' : 'Start typing, or paste a quiz.' }));
      return;
    }
    box.replaceChildren(h('ul', null, items.slice(0, 60).map(it => h('li', { class: it.level },
      h('button', { type: 'button', onclick: () => jumpToLine(it.line) }, h('span', { class: 'ln', text: 'Line ' + it.line }), it.text)))));
  }

  function jumpToLine(line) {
    const ta = $('#plain');
    const lines = ta.value.split('\n');
    let start = 0;
    for (let i = 0; i < line - 1 && i < lines.length; i++) start += lines[i].length + 1;
    const end = start + (lines[line - 1] || '').length;
    ta.focus();
    ta.setSelectionRange(start, end);
    const lh = parseFloat(getComputedStyle(ta).lineHeight) || 22;
    ta.scrollTop = Math.max(0, (line - 4) * lh);
    ta.scrollIntoView({ block: 'nearest' });
  }

  /* ---------- check & export panel ---------- */
  function updatePanel() {
    const qs = project.questions;
    const vals = qs.map(q => BQ.validate(q, vctx()));
    const bad = vals.filter(v => v.errors.length).length;
    const ready = qs.length - bad;
    const line = $('#sum-line');
    line.replaceChildren(h('span', { class: 'big', text: String(qs.length) }), qs.length === 1 ? 'question' : 'questions',
      qs.length ? ' · ' + (bad ? ready + ' ready, ' + bad + ' to fix' : 'all ready') : '');
    const counts = {};
    qs.forEach(q => { counts[q.type] = (counts[q.type] || 0) + 1; });
    $('#sum-types').replaceChildren(...BQ.TYPES.filter(t => counts[t.code]).map(t => h('span', { class: 'chip', title: t.label },
      h('span', { 'aria-hidden': 'true', text: t.code + ' ' + counts[t.code] }),
      h('span', { class: 'sr-only', text: t.label + ': ' + counts[t.code] + ',' }))));

    const list = $('#issue-list');
    const items = [];
    vals.forEach((v, i) => {
      v.errors.forEach(m => items.push(h('li', { class: 'err' }, h('button', { type: 'button', onclick: () => goTo(i) }, h('span', { class: 'qref', text: 'Q' + (i + 1) + ' ' }), m))));
      v.warnings.forEach(m => items.push(h('li', { class: 'warn' }, h('button', { type: 'button', onclick: () => goTo(i) }, h('span', { class: 'qref', text: 'Q' + (i + 1) + ' ' }), m))));
    });
    if (qs.length > BQ.bb.MAX_PER_FILE) {
      items.unshift(h('li', { class: 'warn' }, h('button', { type: 'button' }, 'More than ' + BQ.bb.MAX_PER_FILE + ' questions: the download is split into several files, because Blackboard recommends at most ' + BQ.bb.MAX_PER_FILE + ' per upload.')));
    }
    const extra = (q) => (feedbackOn() && BQ.hasFeedback(q)) || BQ.imagesInQuestion(q).length;
    const extras = qs.filter(extra).length;
    if (extras) {
      items.push(h('li', { class: 'info' }, h('button', { type: 'button', onclick: () => goTo(qs.findIndex(extra)) },
        (extras === 1 ? '1 question has' : extras + ' questions have') + ' feedback or pictures. They are included in the question bank (.zip); the .txt upload leaves them out (a picture becomes its description).')));
    }
    if (items.length) list.replaceChildren(...items);
    else list.replaceChildren(qs.length ? h('li', null, h('p', { class: 'all-good', text: 'No problems found.' })) : '');

    const ex = BQ.bb.exportTxt(qs, project.settings);
    const dl = $('#btn-download');
    dl.textContent = ex.parts.length > 1 ? 'Download ' + ex.parts.length + ' .txt files' : 'Download .txt' + (ex.included ? ' (' + ex.included + ')' : '');
    dl.disabled = !ex.included;
    $('#btn-copy').disabled = !ex.included;
    const pool = $('#btn-pool');
    pool.textContent = 'Download question bank (.zip)' + (ex.included ? ' (' + ex.included + ')' : '');
    pool.disabled = !ex.included;
    if ($('#raw-details').open) renderRaw(ex);
    const fn = $('#file-name');
    if (document.activeElement !== fn) fn.value = fileBase();
  }
  function renderRaw(ex) {
    const pre = $('#raw-out');
    pre.replaceChildren();
    ex = ex || BQ.bb.exportTxt(project.questions, project.settings);
    if (!ex.text) { pre.textContent = '(empty)'; return; }
    ex.rows.forEach(r => {
      r.split('\t').forEach((cell, k) => {
        if (k) pre.append(h('span', { class: 'tab', text: '→\t' }));
        pre.append(cell);
      });
      pre.append('\n');
    });
  }
  function goTo(i) {
    if (view === 'text' && lastParse) { jumpToLine(lastParse.lines[i] || 1); return; }
    const q = project.questions[i];
    if (!q) return;
    if (collapsed.has(q.id)) { collapsed.delete(q.id); rerenderCard(q); }
    flash(q.id);
    const card = document.getElementById('card-' + q.id);
    const ta = card && card.querySelector('.qtext');
    if (ta) ta.focus({ preventScroll: true });
  }

  function slug(s) {
    return String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(0, 60);
  }
  function fileBase() {
    return project.settings.fileName || slug(project.title) || 'blackboard-questions';
  }

  function download(name, text, mime) {
    const blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function doDownload(includeInvalid) {
    const ex = BQ.bb.exportTxt(project.questions, project.settings, { includeInvalid });
    if (ex.skipped.length && !includeInvalid) {
      openModal({
        title: ex.skipped.length === 1 ? '1 question needs fixing' : ex.skipped.length + ' questions need fixing',
        icon: 'warn',
        body: [
          h('p', null, 'Blackboard rejects questions with these problems, so they will be left out of the file. The other ' + ex.included + ' will be included.'),
          h('ul', null, ex.skipped.slice(0, 12).map(s => h('li', null, 'Q' + (s.index + 1) + ': ' + s.errors[0])))
        ],
        actions: [
          { label: 'Fix them first', onclick: () => { closeModal(); goTo(ex.skipped[0].index); } },
          { label: 'Download ' + ex.included, primary: true, disabled: !ex.included, onclick: () => { closeModal(); saveTxt(ex); } }
        ]
      });
      return;
    }
    saveTxt(ex);
  }
  function saveTxt(ex) {
    const base = fileBase();
    if (ex.parts.length <= 1) {
      download(base + '.txt', ex.text);
      toast('Downloaded ' + base + '.txt with ' + ex.included + (ex.included === 1 ? ' question.' : ' questions.'));
    } else {
      ex.parts.forEach((p, i) => setTimeout(() => download(base + '-part' + (i + 1) + '.txt', p), i * 400));
      toast('Downloaded ' + ex.parts.length + ' files. Upload them one at a time.');
    }
  }

  function doDownloadPool(includeInvalid) {
    const ex = BQ.pool.exportPool(project.questions, project.settings, { includeInvalid, title: project.title || fileBase(), images: project.images });
    if (ex.skipped.length && !includeInvalid) {
      openModal({
        title: ex.skipped.length === 1 ? '1 question needs fixing' : ex.skipped.length + ' questions need fixing',
        icon: 'warn',
        body: [
          h('p', null, 'Blackboard can’t import questions with these problems, so they will be left out of the bank. The other ' + ex.included + ' will be included.'),
          h('ul', null, ex.skipped.slice(0, 12).map(s => h('li', null, 'Q' + (s.index + 1) + ': ' + s.errors[0])))
        ],
        actions: [
          { label: 'Fix them first', onclick: () => { closeModal(); goTo(ex.skipped[0].index); } },
          { label: 'Download ' + ex.included, primary: true, disabled: !ex.included, onclick: () => { closeModal(); savePool(ex); } }
        ]
      });
      return;
    }
    savePool(ex);
  }
  function savePool(ex) {
    const name = fileBase() + '.zip';
    download(name, ex.bytes, 'application/zip');
    const extra = [];
    if (ex.pictures.length) extra.push(ex.pictures.length + (ex.pictures.length === 1 ? ' picture' : ' pictures'));
    if (ex.feedback) extra.push('feedback on ' + ex.feedback + (ex.feedback === 1 ? ' question' : ' questions'));
    toast('Downloaded ' + name + ' with ' + ex.included + (ex.included === 1 ? ' question' : ' questions') + (extra.length ? ' (' + extra.join(', ') + ')' : '') + '. Import it in Question banks without unzipping.');
  }

  async function copyTxt() {
    const ex = BQ.bb.exportTxt(project.questions, project.settings);
    try {
      await navigator.clipboard.writeText(ex.text);
      toast('Copied ' + ex.included + (ex.included === 1 ? ' question.' : ' questions.') + ' Paste into a text editor and save as .txt.');
    } catch (e) {
      const d = $('#raw-details');
      d.open = true;
      renderRaw(ex);
      const pre = $('#raw-out');
      const r = document.createRange();
      r.selectNodeContents(pre);
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
      pre.focus();
      toast('Press Ctrl+C (or ⌘C) to copy the selected text.');
    }
  }

  function testFile() {
    const qs = BQ.plain.parse([
      '1. Formatting test: **bold**, _italic_, x^2^, H~2~O, and a line break.',
      'This is the second line.',
      'A bulleted list:', '- first point', '  - a nested point', '- second point',
      '*a. **Bold choice** (correct)', 'b. Plain choice', '',
      '2. Math test: $\\frac{a}{b} + \\sqrt{x^2+1} \\le \\pi r^2$',
      '*a. $\\alpha \\cdot \\beta$ (correct)', 'b. alpha times beta', '',
      '3. Special characters: café, naïve, 5 < 7, R&D, “curly quotes”, 30 °C.',
      'Answer: True'
    ].join('\n')).questions;
    const ex = BQ.bb.exportTxt(qs, project.settings);
    download('formatting-test.txt', ex.text);
    openModal({
      title: 'Try the test file once',
      icon: 'info',
      body: [
        h('p', null, 'Upload formatting-test.txt into a practice test in Blackboard Ultra and look at the three questions.'),
        h('ul', null,
          h('li', null, 'If you see tags such as <strong> or <br>, switch Formatting to Plain text.'),
          h('li', null, 'If question 1’s bulleted list shows as plain lines, Blackboard dropped the list. Its text is still there.'),
          h('li', null, 'If the equations look wrong, switch Math to Unicode text.'),
          h('li', null, 'If accented letters look garbled, tell your Blackboard support team the file is UTF-8.')),
        h('p', { class: 'fineprint' }, 'If nothing downloaded, this page is running inside a preview that blocks downloads. Open the hosted version instead.')
      ],
      actions: [{ label: 'Done', primary: true, onclick: closeModal }]
    });
  }

  /* ---------- project files & import ---------- */
  function saveProject() {
    pruneImages(project);
    const data = { app: 'blackboard-question-editor', version: 1, savedAt: new Date().toISOString(), project };
    const name = fileBase() + '.bbq.json';
    download(name, JSON.stringify(data, null, 2), 'application/json');
    toast('Saved ' + name + '. Open it later with Open project.');
  }

  function loadProject(p) {
    project = makeProject(p.title, (p.questions || []).map(BQ.normalizeQuestion), p.settings, p.images);
    collapsed.clear();
    applyProjectToUi();
    changed();
  }

  function applyProjectToUi() {
    $('#set-title').value = project.title;
    $('#fmt-' + (project.settings.format === 'plain' ? 'plain' : 'html')).checked = true;
    $('#math-' + (['unicode', 'mathml', 'latex'].includes(project.settings.math) ? project.settings.math : 'unicode')).checked = true;
    $('#opt-feedback').checked = feedbackOn();
    $('#file-name').value = fileBase();
    textStale = true;
    if (view === 'text') setView('text'); else renderList();
    updatePanel();
  }

  function readFileText(file) {
    return file.arrayBuffer().then(buf => {
      let text = new TextDecoder('utf-8').decode(buf);
      if (text.includes('\uFFFD')) {
        try { text = new TextDecoder('windows-1252').decode(buf); } catch (e) { /* keep utf-8 */ }
      }
      return text;
    });
  }

  let xlsxPromise = null;
  function loadXlsx() {
    if (globalThis.XLSX) return Promise.resolve(globalThis.XLSX);
    if (!xlsxPromise) {
      xlsxPromise = new Promise((resolve, reject) => {
        const s = h('script', { src: XLSX_URL });
        s.onload = () => (globalThis.XLSX ? resolve(globalThis.XLSX) : reject(new Error('Spreadsheet reader failed to load.')));
        s.onerror = () => { xlsxPromise = null; reject(new Error('Could not load the spreadsheet reader. Save the sheet as CSV and open that instead.')); };
        document.head.append(s);
      });
    }
    return xlsxPromise;
  }

  /** Parse text that may be Blackboard rows, CSV, or a plain-text quiz. */
  function parseAny(text, filename) {
    if (/\.(csv|tsv)$/i.test(filename || '') || BQ.bb.looksLikeBb(text)) {
      return Object.assign({ kind: 'Blackboard rows' }, BQ.bb.parse(text, { filename }));
    }
    const p = BQ.plain.parse(text);
    if (p.questions.length) return Object.assign({ kind: 'text quiz' }, p);
    const b = BQ.bb.parse(text, { filename });
    return Object.assign({ kind: 'Blackboard rows' }, b);
  }

  async function openFile(file) {
    try {
      if (/\.json$/i.test(file.name)) {
        const data = JSON.parse(await readFileText(file));
        const p = data && (data.project || data);
        if (!p || !Array.isArray(p.questions)) throw new Error('This file is not a saved project. To add questions from it, use Import questions.');
        const apply = () => { loadProject(p); toast('Opened ' + file.name + '.'); };
        if (project.questions.length) {
          openModal({
            title: 'Open ' + file.name + '?',
            icon: 'warn',
            body: [h('p', null, 'This replaces the ' + project.questions.length + ' questions you are editing now. Save a project file first if you want to keep them.')],
            actions: [{ label: 'Cancel', onclick: closeModal }, { label: 'Open', primary: true, onclick: () => { closeModal(); apply(); } }]
          });
        } else apply();
        return;
      }
      let res;
      if (/\.zip$/i.test(file.name)) {
        res = await BQ.poolRead.read(await file.arrayBuffer());
      } else if (/\.xlsx?$/i.test(file.name)) {
        const X = await loadXlsx();
        const wb = X.read(await file.arrayBuffer(), { type: 'array' });
        const ws = wb.Sheets[wb.SheetNames[0]];
        const rows = X.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '' }).map((cells, i) => ({ line: i + 1, cells: cells.map(String) }));
        res = Object.assign({ kind: 'spreadsheet rows' }, BQ.bb.parseRows(rows));
      } else {
        res = parseAny(await readFileText(file), file.name);
      }
      showImportResult(res, file.name);
    } catch (err) {
      openModal({ title: 'Couldn’t open ' + file.name, icon: 'err', body: [h('p', null, err.message || String(err))], actions: [{ label: 'OK', primary: true, onclick: closeModal }] });
    }
  }

  function importSummary(res, name) {
    const n = res.questions.length;
    const problems = res.issues.filter(i => i.level !== 'info');
    const invalid = res.questions.filter(q => BQ.validate(q).errors.length).length;
    const pics = res.images ? Object.keys(res.images).length : 0;
    const where = (i) => (i.question ? 'Question ' + i.question + ': ' : i.line ? 'Line ' + i.line + ': ' : '');
    return h('div', { class: 'result' },
      h('p', null, n ? 'Found ' + n + (n === 1 ? ' question' : ' questions') + ' in ' + name + ' (read as ' + res.kind + (res.title ? ' “' + res.title + '”' : '') + ').' : 'No questions found in ' + name + '.'),
      n && pics ? h('p', null, pics === 1 ? '1 picture comes with them.' : pics + ' pictures come with them.') : null,
      invalid ? h('p', null, invalid + ' of them need fixing after import; they are flagged in the editor.') : null,
      res.issues.length ? h('ul', null, res.issues.slice(0, 10).map(i => h('li', null, where(i) + i.message)), res.issues.length > 10 ? h('li', null, '…and ' + (res.issues.length - 10) + ' more') : null) : null,
      problems.length && !n ? h('p', null, 'Check that each row starts with a type code such as MC, or that each question starts with a number like “1.”') : null);
  }

  /* No questions found is an error; problems worth a look are a warning; a clean import needs no sign. */
  function importIcon(res) {
    if (!res.questions.length) return 'err';
    return res.issues.some(i => i.level !== 'info') || res.questions.some(q => BQ.validate(q).errors.length) ? 'warn' : null;
  }

  function importActions(res) {
    const n = res.questions.length;
    return [
      { label: 'Cancel', onclick: closeModal },
      { label: 'Replace all', disabled: !n, onclick: () => {
        closeModal();
        addImportedPictures(res);
        project.questions = res.questions;
        if (res.title) { project.title = res.title; $('#set-title').value = res.title; }
        pruneImages(project);
        collapsed.clear();
        afterImport(n, 'Replaced with');
      } },
      { label: 'Add to end', primary: true, disabled: !n, onclick: () => { closeModal(); addImportedPictures(res); project.questions = project.questions.concat(res.questions); afterImport(n, 'Added'); } }
    ];
  }
  /** Put pictures that came with imported questions into the project, renaming any that clash. */
  function addImportedPictures(res) {
    const imgs = cleanImages(res.images);
    const rename = new Map();
    for (const name in imgs) {
      let target = name;
      const dot = name.lastIndexOf('.');
      for (let k = 2; project.images[target] && project.images[target].data !== imgs[name].data; k++) {
        target = name.slice(0, dot) + '-' + k + name.slice(dot);
      }
      project.images[target] = imgs[name];
      if (target !== name) rename.set(name, target);
    }
    if (!rename.size) return;
    const fix = (s) => String(s || '').replace(/(<img\b[^>]*\bsrc=")([^"]+)(")/gi, (m, a, src, b) => a + (rename.get(src) || src) + b);
    res.questions.forEach(q => {
      q.text = fix(q.text);
      q.options.forEach(o => { o.text = fix(o.text); });
      q.pairs.forEach(p => { p.left = fix(p.left); p.right = fix(p.right); });
      q.sample = fix(q.sample);
      q.feedback.correct = fix(q.feedback.correct);
      q.feedback.incorrect = fix(q.feedback.incorrect);
    });
  }
  function afterImport(n, verb) {
    textStale = true;
    if (view === 'text') setView('text'); else renderList();
    changed();
    toast(verb + ' ' + n + (n === 1 ? ' question.' : ' questions.'));
  }

  function showImportResult(res, name) {
    openModal({ title: 'Import questions', icon: importIcon(res), body: [importSummary(res, name)], actions: importActions(res) });
  }

  function pasteRowsModal() {
    const ta = h('textarea', { 'aria-label': 'Rows to import', placeholder: 'MC\tWhich system records daily transactions?\tDSS\tincorrect\tTPS\tcorrect…', spellcheck: 'false' });
    const out = h('div');
    const actionsHolder = h('div', { class: 'modal-actions' });
    let res = { questions: [], issues: [], kind: '' };
    const update = () => {
      res = ta.value.trim() ? parseAny(ta.value, '') : { questions: [], issues: [], kind: '' };
      out.replaceChildren(ta.value.trim() ? importSummary(res, 'the pasted text') : h('p', { class: 'fineprint', text: 'Waiting for rows…' }));
      actionsHolder.replaceChildren(...buildActions(importActions(res)));
    };
    ta.addEventListener('input', debounce(update, 200));
    openModal({
      title: 'Paste questions',
      wide: true,
      body: [
        h('p', null, 'Select the rows in your spreadsheet, copy, and paste them here. Use one row per question in the Blackboard layout: type code in the first column, question in the second, then answers. A plain-text quiz works here too.'),
        h('p', null, h('button', { type: 'button', class: 'linkish', onclick: () => { download('blackboard-questions-template.csv', BQ.bb.csvTemplate(), 'text/csv;charset=utf-8'); toast('Template downloaded. Open it in Excel or Google Sheets.'); } }, 'Download a spreadsheet template (.csv) with one example of each type')),
        ta, out
      ],
      customActions: actionsHolder
    });
    update();
    ta.focus();
  }

  /* ---------- modal & toast ---------- */
  /* Dialogs are native <dialog> elements opened with showModal(). The browser makes the page behind inert,
     keeps Tab inside, closes on Esc (and the Android back gesture), and returns focus to the control that
     opened it, so none of that is written by hand here. closedby="any" adds closing by clicking outside;
     Safari lacks it, so openModal adds the same behaviour by script there. */
  const HAS_CLOSEDBY = typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype;
  const openDialog = () => $('#modal-root > dialog[open]');
  function buildActions(actions) {
    return actions.map(a => h('button', { type: 'button', class: 'btn' + (a.primary ? ' primary' : '') + (a.danger ? ' danger' : ''), disabled: !!a.disabled, onclick: a.onclick, text: a.label }));
  }
  function openModal(o) {
    closeModal();
    const titleId = 'm-' + Math.random().toString(36).slice(2);
    const modal = h('dialog', { class: 'modal' + (o.wide ? ' wide' : ''), closedby: 'any', 'aria-labelledby': titleId },
      h('h1', { class: 'modal-title', id: titleId, text: o.title }),
      o.icon ? h('div', { class: 'modal-msg' }, h('span', { class: 'sico ' + o.icon, 'aria-hidden': 'true' }), h('div', { class: 'modal-msg-body' }, o.body)) : o.body,
      o.customActions || h('div', { class: 'modal-actions' }, buildActions(o.actions || [])),
      // The page behind a modal dialog is inert, so #sr-status can't speak while it is open; announce() uses this one instead.
      h('div', { class: 'sr-only', role: 'status', 'aria-live': 'polite', 'data-role': 'sr' }));
    if (!HAS_CLOSEDBY) {
      // Press and release must both land outside the box, so a text selection dragged onto the backdrop doesn't close it.
      const outside = (e) => { const r = modal.getBoundingClientRect(); return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom; };
      let downOutside = false;
      modal.addEventListener('pointerdown', (e) => { downOutside = outside(e); });
      modal.addEventListener('pointerup', (e) => { if (downOutside && outside(e)) modal.close(); });
    }
    // However it closes (a button, Esc, the back gesture or a click outside), take it out of the page.
    modal.addEventListener('close', () => { modal.remove(); flushToasts(); });
    // Start in the first field; otherwise on the main button, or on the safe choice when one button is destructive.
    const f = modal.querySelector('textarea, input') ||
      (modal.querySelector('.modal-actions .btn.danger') ? modal.querySelector('.modal-actions .btn:not(.danger)') : null) ||
      modal.querySelector('.btn.primary, .btn');
    if (f) f.setAttribute('autofocus', '');
    $('#modal-root').append(modal);
    modal.showModal();
  }
  function closeModal() {
    const d = openDialog();
    if (d) d.close();
  }
  /* A toast with an action (Undo) has no time limit: it stays until it is used, dismissed, or replaced by the
     next one, and Ctrl+Z (⌘Z) runs it from anywhere outside a text field, so keyboard users never race a timer. */
  const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  let pendingUndo = null;
  // A toast raised while a dialog is open would sit behind it, unseen and unread, so it waits until the dialog closes.
  let heldToasts = [];
  function flushToasts() { const held = heldToasts; heldToasts = []; held.forEach(args => toast(...args)); }
  function toast(msg, actionLabel, action) {
    if (openDialog()) { heldToasts.push([msg, actionLabel, action]); return; }
    const root = $('#toast-root');
    const t = h('div', { class: 'toast' }, h('span', { text: msg }));
    announce(actionLabel ? msg + ' ' + actionLabel + ' with ' + (IS_MAC ? 'Command Z' : 'Control Z') + '.' : msg);
    let returnTo = null;
    t.addEventListener('focusin', (e) => { if (!t.contains(e.relatedTarget)) returnTo = e.relatedTarget; });
    const dismiss = () => {
      // If focus is on this toast's buttons, move it on (to the next toast, or back where it came from) so it isn't lost.
      const hadFocus = t.contains(document.activeElement);
      const next = hadFocus && Array.from(root.children).find(o => o !== t && o.querySelector('button'));
      t.remove();
      if (pendingUndo && pendingUndo.toast === t) pendingUndo = null;
      if (hadFocus) {
        if (next) next.querySelector('button').focus();
        else if (returnTo && returnTo.isConnected) returnTo.focus();
        else $('#main').focus();
      }
    };
    if (actionLabel) {
      if (pendingUndo) pendingUndo.toast.remove();
      const run = () => { dismiss(); action(); };
      pendingUndo = { toast: t, run };
      t.append(
        h('button', { type: 'button', text: actionLabel, onclick: run }),
        h('span', { class: 'toast-key', text: IS_MAC ? '⌘Z' : 'Ctrl+Z' }),
        h('button', { type: 'button', class: 'toast-x', 'aria-label': 'Dismiss', title: 'Dismiss', html: svg('x'), onclick: dismiss }));
    }
    root.append(t);
    while (root.children.length > 3) { const old = root.firstChild; if (pendingUndo && pendingUndo.toast === old) pendingUndo = null; old.remove(); }
    if (!actionLabel) setTimeout(dismiss, 4500);
  }
  const isTextEntry = (el) => !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
  document.addEventListener('keydown', (e) => {
    if (!pendingUndo || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'z') return;
    if (isTextEntry(e.target) || openDialog()) return; // text fields keep their own undo
    e.preventDefault();
    pendingUndo.run();
  });

  function helpModal() {
    const row = (code, label, ex) => h('tr', null, h('td', null, h('code', { text: code })), h('td', { text: label }), h('td', null, h('code', { text: ex })));
    openModal({
      title: 'How this works',
      wide: true,
      body: [
        h('p', null, 'Write questions here, then download a .txt file and use ', h('b', null, 'Upload questions from file'), ' inside a Blackboard Ultra test. The file follows Blackboard’s tab-delimited format, so it also works in the Original course view.'),
        h('h2', null, 'Two ways to write'),
        h('ul', null,
          h('li', null, h('b', null, 'Form'), ': one card per question. Select a letter bubble to mark the correct answer. Press Enter in a choice to add the next one, and Ctrl+Enter (⌘+Enter) to start a new question of the same type.'),
          h('li', null, h('b', null, 'Text'), ': type or paste a whole quiz, for example from Word. The cheat sheet under the editor shows every type. Both views edit the same questions.')),
        h('h2', null, 'Formatting'),
        h('p', null, 'In Form mode the fields show formatting the way students will see it. Select some text and use the toolbar or a shortcut. To edit a formula, click it, or put the cursor right beside it and press Ctrl+M (⌘M). In Text mode, type the markers instead.'),
        h('div', { class: 'tbl-wrap' }, h('table', { class: 'help-table' }, h('tbody', null,
          h('tr', null, h('th', null, 'Form mode'), h('th', null, 'Text mode: type this'), h('th', null, 'To get')),
          h('tr', null, h('td', null, 'B or Ctrl+B'), h('td', null, h('code', { text: '**bold**  __bold__' })), h('td', null, h('b', null, 'bold'))),
          h('tr', null, h('td', null, 'I or Ctrl+I'), h('td', null, h('code', { text: '_italic_  *italic*' })), h('td', null, h('i', null, 'italic'))),
          h('tr', null, h('td', null, '(paste it in)'), h('td', null, h('code', { text: '~~struck~~' })), h('td', null, h('s', null, 'struck'))),
          h('tr', null, h('td', null, '(paste it in)'), h('td', null, h('code', { text: '- item   (indent 2 spaces to nest)' })), h('td', null, '• item')),
          h('tr', null, h('td', null, 'x² / x₂'), h('td', null, h('code', { text: 'x^2^  H~2~O' })), h('td', null, 'superscript, subscript')),
          h('tr', null, h('td', null, '∑ math or Ctrl+M'), h('td', null, h('code', { text: '$\\frac{1}{2}$  $$E=mc^2$$' })), h('td', null, 'math in LaTeX')),
          h('tr', null, h('td', null, '(just type it)'), h('td', null, h('code', { text: '\\*  \\_  \\$  \\-' })), h('td', null, 'a literal *, _, $ or -'))))),
        h('h2', null, 'Question types Blackboard Ultra can upload'),
        h('div', { class: 'tbl-wrap' }, h('table', { class: 'help-table' }, h('tbody', null,
          h('tr', null, h('th', null, 'Code'), h('th', null, 'Type'), h('th', null, 'Text-mode tag')),
          row('MC', 'Multiple choice', '[MC]'), row('MA', 'Multiple answer', '[MA]'), row('TF', 'True / False', '[TF]'),
          row('ESS', 'Essay', '[ESS] or Type: E'), row('MAT', 'Matching', '[MAT] or Type: MT'), row('FIB', 'Fill in the blank', '[FIB] or Type: F'),
          row('FIB_PLUS', 'Fill in multiple blanks', '[FMB]'), row('NUM', 'Numeric', '[NUM]')))),
        h('h2', null, 'Good to know'),
        h('ul', null,
          h('li', null, 'Blackboard skips any question with an error and uploads the rest. This editor flags those problems before you download.'),
          h('li', null, 'Feedback and pictures go into the question bank (.zip) only, because the .txt upload format has no place for them. Points can’t be set in either file; the bank gives each question 1 point.'),
          h('li', null, 'Pictures: use ▣ picture, or paste or drop an image into any field. Click a picture to change its description, size or alignment.'),
          h('li', null, 'Tables: use ▦ table and pick a size, then type into the cells. Tab moves to the next cell; the table’s own buttons add or remove rows and columns and align the table left, center or right. The Text buttons align the text in the current column. In Text mode a table is written as rows like | a | b |. A line like |---|:---:|---:| under the first row makes it headings and aligns each column’s text (:---: center, ---: right); put it above the first row for alignment without headings. An optional {table align=center} line above the table centers the whole table.'),
          h('li', null, 'Don’t want feedback? Untick Feedback above the questions. The feedback fields disappear and the question bank leaves feedback out; anything already written is kept for when you switch it back on.'),
          h('li', null, 'Blackboard recommends at most 250 questions per file; larger sets download as several files.'),
          h('li', null, 'Open project opens a project you saved earlier. Import questions reads question banks (.zip) exported from Blackboard or made by this editor, Blackboard .txt files (to edit an old upload), CSV or Excel sheets in the same layout, and plain-text quizzes. You can also drop any of these files onto the page.'),
          h('li', null, 'Deleted a question by mistake? Choose Undo in the message at the bottom, or press Ctrl+Z (⌘Z) while you are not typing in a field.'),
          h('li', null, 'Your work is saved in this browser automatically. Use Save project to keep a copy, move to another computer, or share with a colleague.')),
        h('p', { class: 'fineprint' }, 'Independent open-source tool. Not affiliated with or endorsed by Anthology Inc. or Blackboard.')
      ],
      actions: [{ label: 'Close', primary: true, onclick: closeModal }]
    });
  }

  /* ---------- credits ---------- */
  function creditsModal() {
    const item = (name, url, what) => h('li', null,
      h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', text: name }),
      h('span', { class: 'what', text: what }));
    const group = (title, items) => [h('h2', { text: title }), h('ul', { class: 'credits-list' }, items)];
    openModal({
      title: 'Credits',
      wide: true,
      body: [
        h('p', null, 'This editor stands on the shoulders of documentation writers, earlier tool builders and open-source projects. Thank you.'),
        group('File format and Blackboard behaviour', [
          item('Anthology: Upload or Import Questions (Ultra)', 'https://help.anthology.com/blackboard/instructor/en/assessments/questions/reuse-questions/upload-or-import-questions.html',
            'The tab-delimited format for all 8 question types, the 250-question guidance, and the note that uploaded questions start at 0 points.'),
          item('Anthology: QTI Packages and Question Banks', 'https://help.anthology.com/blackboard/instructor/en/assessments/questions/reuse-questions/qti-packages.html',
            'Which formats Ultra question banks can import, used to decide on the .txt export.'),
          item('Anthology: Question Banks (Ultra)', 'https://help.anthology.com/blackboard/instructor/en/assessments/questions/reuse-questions/question-banks.html',
            'That Import from file accepts question pools exported from Original Course View, and which question types survive the import. This set the format of the question bank (.zip) export.'),
          item('Teesside University, UConn and University of Texas Permian Basin guides', 'https://eatsupport.tees.ac.uk/staff/knowledgebase/bbu-tests-upload-questions-from-a-file/',
            'Step-by-step instructor guides for uploading question files to Ultra and building them in Excel.')
        ]),
        group('Question bank (.zip) format', [
          item('Moodle: Blackboard import test fixtures', 'https://github.com/moodle/moodle/tree/main/public/question/format/blackboard_six/tests/fixtures',
            'Real Blackboard pool exports that Moodle’s importer is tested against. The question layouts in res00001.dat follow them. GPL v3; no code copied.'),
          item('senkyoshi by Atomic Jolt', 'https://github.com/atomicjolt/senkyoshi',
            'A Blackboard-to-Canvas converter. Its qti_pool.xml test fixture was a second real pool export to check the item layouts against. AGPL v3; no code copied.'),
          item('R/exams: exams2blackboard', 'http://www.r-exams.org/tutorials/exams2blackboard/',
            'An open-source writer of Blackboard pool packages. A reference for the manifest, the .bb-package-info line and per-type item details. GPL; no code copied.'),
          item('Oklahoma Christian University Blackboard Test Generator', 'https://ed.oc.edu/blackboardquizgenerator/',
            'Showed that a pool .zip made outside Blackboard imports cleanly, which is why the editor writes a pool package rather than QTI 2.1.')
        ]),
        group('Earlier tools that inspired the design', [
          item('Oklahoma Christian University Blackboard Test Generator', 'https://support.oc.edu/hc/en-us/articles/360027700892-Tests-Quizzes-Blackboard-Test-Quiz-Question-Generator-OC',
            'The “paste a quiz from Word” idea and the numbered, asterisk-marked text format. Its source code originated at Algonquin College. Text mode reads its “Type:” lines.'),
          item('NWTC Blackboard Test Question Generator', 'https://www.stockton.edu/ctld/documents/blackboard-test-question-generator.pdf',
            'Using # lines as comments.'),
          item('Newcastle University Blackboard Quiz Maker', 'https://teaching.ncl.ac.uk/bms/bb/help.html',
            'The “quiz markdown” approach of writing whole quizzes in a text editor.')
        ]),
        group('Open-source software and fonts', [
          item('KaTeX', 'https://katex.org/', 'Renders LaTeX math in previews and MathML exports. MIT licence.'),
          item('SheetJS Community Edition', 'https://sheetjs.com/', 'Reads Excel files on import. Apache 2.0 licence.'),
          item('Noto Emoji', 'https://fonts.google.com/noto/specimen/Noto+Emoji', 'The keyboard emoji from the monochrome set, used as the logo and browser icon. SIL Open Font License, by Google.'),
          item('IBM Plex', 'https://github.com/IBM/plex', 'Fallback typeface, served from this site only when a device has none of the usual system fonts. SIL Open Font License.'),
          item('Fontsource', 'https://fontsource.org/', 'Packaging of the IBM Plex font files.')
        ]),
        group('Styles', [
          item('System.css by sakofchit', 'https://github.com/sakofchit/system.css', 'Inspired the System (classic Mac) style.'),
          item('98.css by Jordan Scales', 'https://github.com/jdan/98.css', 'Inspired the Windows 98 style.'),
          item('XP.css by botoxparty', 'https://github.com/botoxparty/XP.css', 'Inspired the Windows XP style.'),
          item('7.css by khang-nd', 'https://github.com/khang-nd/7.css', 'Inspired the Windows 7 style.'),
          item('Pico CSS', 'https://picocss.com/', 'Inspired the Pico style.'),
          item('MVP.css by Andy Brewer', 'https://andybrewer.github.io/mvp/', 'Inspired the MVP style.'),
          item('new.css', 'https://newcss.net/', 'Inspired the new.css style, set in the Inter typeface (SIL Open Font License), served from this site.'),
          item('Sakura by oxalorg', 'https://github.com/oxalorg/sakura', 'Inspired the Sakura style.')
        ]),
        h('p', { class: 'fineprint' }, 'Each style is re-created in this page’s own CSS rather than loading those frameworks, so the editor keeps working the same way in every look. The error, warning, information and ready signs are drawn for this editor, one set per style; no system icons are copied. All of them are MIT-licensed projects.'),
        group('Built with', [
          item('Claude by Anthropic', 'https://www.anthropic.com/claude', 'AI assistant that researched existing tools and wrote the first version of this code with the project owner.'),
          item('GitHub Pages', 'https://pages.github.com/', 'Free static hosting.')
        ]),
        h('p', { class: 'fineprint' }, 'Blackboard is a trademark of Anthology Inc. This is an independent project and is not affiliated with or endorsed by Anthology.')
      ],
      actions: [{ label: 'Close', primary: true, onclick: closeModal }]
    });
  }

  /* ---------- hover hints ---------- */
  function initTips() {
    const tip = h('div', { class: 'tip', role: 'tooltip', id: 'tip', hidden: true });
    document.body.append(tip);
    let cur = null, timer = null;
    const show = (el) => {
      if (el.disabled) { const box = el.closest('[data-tip]:not([disabled]):not(button)'); if (!box) return; el = box; }
      if (!el.dataset.tip) return;
      cur = el;
      tip.textContent = el.dataset.tip;
      tip.hidden = false;
      const r = el.getBoundingClientRect(), t = tip.getBoundingClientRect();
      const left = Math.min(Math.max(8, r.left + r.width / 2 - t.width / 2), innerWidth - t.width - 8);
      let top = r.bottom + 8;
      if (top + t.height > innerHeight - 8) top = r.top - t.height - 8;
      tip.style.left = left + 'px';
      tip.style.top = top + 'px';
    };
    const hide = () => { clearTimeout(timer); cur = null; tip.hidden = true; };
    // The hint stays while the pointer moves from the control onto the hint itself (WCAG 1.4.13).
    const hideSoon = () => { clearTimeout(timer); timer = setTimeout(hide, 300); };
    tip.addEventListener('mouseenter', () => clearTimeout(timer));
    tip.addEventListener('mouseleave', hideSoon);
    document.querySelectorAll('[data-tip]').forEach(el => {
      // A hint on a label belongs to the control inside it, which is what screen readers announce.
      const target = el.tagName === 'LABEL' ? (el.querySelector('input, select, textarea') || el) : el;
      if (el.dataset.tip) target.setAttribute('aria-description', el.dataset.tip);
      el.addEventListener('mouseenter', () => { clearTimeout(timer); timer = setTimeout(() => show(el), cur ? 0 : 350); });
      el.addEventListener('mouseleave', hideSoon);
      el.addEventListener('focus', () => { if (el.matches(':focus-visible')) show(el); });
      el.addEventListener('blur', hide);
      el.addEventListener('click', hide);
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && cur) hide(); });
    addEventListener('scroll', hide, { passive: true });
  }

  /* ---------- appearance (Day / Night / Auto) ---------- */
  const THEME_KEY = 'bbqe:theme';
  const SKIN_KEY = 'bbqe:skin';
  const SKINS = ['studio', 'system', 'win98', 'xp', 'win7', 'pico', 'mvp', 'new', 'sakura'];
  const LIGHT_ONLY = new Set(['system', 'win98', 'xp', 'win7']);
  let themeChoice = 'auto';
  let skin = 'studio';
  function setTheme(choice, save) {
    if (choice !== 'light' && choice !== 'dark') choice = 'auto';
    themeChoice = choice;
    const lightOnly = LIGHT_ONLY.has(skin);
    const effective = lightOnly ? 'light' : choice;
    if (effective === 'auto') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', effective);
    document.querySelectorAll('[data-theme-choice]').forEach(b => {
      b.setAttribute('aria-pressed', String(!lightOnly && b.dataset.themeChoice === choice));
      b.disabled = lightOnly;
    });
    const sw = $('.theme-switch');
    if (sw) {
      sw.dataset.tip = lightOnly ? 'This style has a light look only. Day and Night work with Studio and the clean styles.' : '';
      if (sw.dataset.tip) sw.setAttribute('aria-description', sw.dataset.tip); else sw.removeAttribute('aria-description');
    }
    if (save) store.set(THEME_KEY, choice);
  }
  function setSkin(name, save) {
    skin = SKINS.includes(name) ? name : 'studio';
    document.documentElement.setAttribute('data-skin', skin);
    const sel = $('#skin');
    if (sel) sel.value = skin;
    setTheme(themeChoice, false);
    if (save) store.set(SKIN_KEY, skin);
  }

  /* ---------- sticky top bar ----------
     The bar stays on screen only while it is short. When it wraps onto several lines (narrow windows,
     200-400% zoom) and would take more than 22% of the window, it scrolls away with the page instead.
     --topbar-h tells css/app.css how much room to leave above focused fields and the side panel. */
  function watchTopbar() {
    const bar = $('.topbar');
    if (!bar) return;
    const root = document.documentElement;
    const update = () => {
      root.classList.remove('topbar-static');
      const sticky = getComputedStyle(bar).position === 'sticky';
      const tall = bar.offsetHeight > innerHeight * 0.22;
      root.classList.toggle('topbar-static', sticky && tall);
      root.style.setProperty('--topbar-h', (sticky && !tall ? bar.offsetHeight : 0) + 'px');
    };
    if (globalThis.ResizeObserver) new ResizeObserver(update).observe(bar);
    addEventListener('resize', update);
    update();
  }

  /* ---------- wire up ---------- */
  function init() {
    project = loadInitial();
    try {
      const ui = JSON.parse(store.get(UI_KEY) || '{}');
      if (typeof ui.showPreviews === 'boolean') showPreviews = ui.showPreviews;
      if (ui.view === 'text') view = 'text';
    } catch (e) { /* ignore */ }
    $('#opt-previews').checked = showPreviews;

    const addbar = $('#addbar');
    BQ.TYPES.forEach(t => addbar.append(h('button', { type: 'button', class: 'btn small', text: t.label, onclick: () => addQuestion(t.code) })));

    $('#set-title').addEventListener('input', (e) => { project.title = e.target.value; changed('title'); });
    $('#tab-form').addEventListener('click', () => setView('form'));
    $('#tab-text').addEventListener('click', () => setView('text'));
    const tabKeys = (e) => {
      // two tabs: either arrow moves to the other one (wrapping), Home to the first, End to the last
      const next = { ArrowRight: view === 'form' ? 'text' : 'form', ArrowLeft: view === 'form' ? 'text' : 'form', Home: 'form', End: 'text' }[e.key];
      if (!next) return;
      e.preventDefault();
      setView(next);
      $('#tab-' + next).focus();
    };
    $('#tab-form').addEventListener('keydown', tabKeys);
    $('#tab-text').addEventListener('keydown', tabKeys);
    $('#plain').addEventListener('input', onTextInput);
    $('#opt-feedback').addEventListener('change', (e) => {
      project.settings.feedback = e.target.checked;
      textStale = true;
      if (view === 'text') { formStale = true; setView('text'); } else renderList();
      changed('settings');
      const n = project.questions.filter(q => BQ.hasFeedback(q)).length;
      toast(e.target.checked
        ? 'Feedback is on' + (n ? ' (' + n + (n === 1 ? ' question has it).' : ' questions have it).') : '.')
        : 'Feedback is off: hidden here and left out of the question bank.' + (n ? ' What you wrote is kept.' : ''));
    });
    $('#opt-previews').addEventListener('change', (e) => {
      showPreviews = e.target.checked;
      document.querySelectorAll('[data-role="preview"]').forEach(pv => {
        pv.hidden = !showPreviews;
        if (showPreviews) { const q = findQ(pv.closest('.qcard').dataset.id); if (q) pv.innerHTML = previewHtml(q); }
      });
      store.set(UI_KEY, JSON.stringify({ view, showPreviews }));
    });
    $('#btn-collapse').addEventListener('click', () => {
      const all = project.questions.every(q => collapsed.has(q.id));
      if (all) collapsed.clear(); else project.questions.forEach(q => collapsed.add(q.id));
      $('#btn-collapse').textContent = all ? 'Collapse all' : 'Expand all';
      renderList();
    });

    $('#btn-new').addEventListener('click', () => {
      openModal({
        title: 'Start a new project?',
        icon: 'warn',
        body: [h('p', null, 'This clears the ' + project.questions.length + ' questions you are editing. Save a project file first if you want to keep them.')],
        actions: [
          { label: 'Cancel', onclick: closeModal },
          { label: 'Save project first', onclick: () => { saveProject(); } },
          { label: 'Start new', primary: true, onclick: () => { closeModal(); loadProject(makeProject('', [BQ.newQuestion('MC')], project.settings)); $('#set-title').focus(); } }
        ]
      });
    });
    const pickFile = (accept) => { const fi = $('#file-input'); fi.accept = accept; fi.click(); };
    $('#btn-open').addEventListener('click', () => pickFile('.json'));
    $('#btn-import').addEventListener('click', () => pickFile('.zip,.txt,.tsv,.csv,.xlsx,.xls'));
    initTips();
    $('#file-input').addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (f) openFile(f);
    });
    $('#btn-paste').addEventListener('click', pasteRowsModal);
    $('#btn-save').addEventListener('click', saveProject);
    $('#btn-help').addEventListener('click', helpModal);
    $('#btn-credits').addEventListener('click', creditsModal);
    document.querySelectorAll('[data-theme-choice]').forEach(b => b.addEventListener('click', () => setTheme(b.dataset.themeChoice, true)));
    themeChoice = store.get(THEME_KEY) || 'auto';
    setSkin(store.get(SKIN_KEY) || 'studio', false);
    $('#skin').addEventListener('change', (e) => {
      setSkin(e.target.value, true);
      const label = e.target.options[e.target.selectedIndex].text;
      toast('Style: ' + label + (LIGHT_ONLY.has(skin) ? '. This one has a light look only.' : '.'));
    });


    document.querySelectorAll('input[name="fmt"]').forEach(r => r.addEventListener('change', (e) => { project.settings.format = e.target.value; changed('settings'); }));
    document.querySelectorAll('input[name="math"]').forEach(r => r.addEventListener('change', (e) => {
      project.settings.math = e.target.value;
      if (e.target.value === 'mathml' && project.settings.format === 'plain') {
        project.settings.format = 'html';
        $('#fmt-html').checked = true;
        toast('MathML needs HTML formatting, so Formatting was switched to HTML.');
      }
      if (e.target.value === 'mathml' && !globalThis.katex) toast('The math renderer did not load, so math will be exported as Unicode text.');
      changed('settings');
    }));
    $('#file-name').addEventListener('input', (e) => {
      project.settings.fileName = slugKeep(e.target.value);
      changed('settings');
    });
    $('#btn-download').addEventListener('click', () => doDownload(false));
    $('#btn-copy').addEventListener('click', copyTxt);
    $('#btn-pool').addEventListener('click', () => doDownloadPool(false));
    $('#btn-testfile').addEventListener('click', testFile);
    $('#raw-details').addEventListener('toggle', (e) => { if (e.target.open) renderRaw(); });

    $('#picture-input').addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      const fn = pictureCallback;
      pictureCallback = null;
      if (f && fn) fn(f);
    });
    // paste a screenshot or copied picture into a field
    document.addEventListener('paste', (e) => {
      if (e.defaultPrevented) return;
      const field = pictureTarget(e.target);
      const files = field ? imageFiles(e.clipboardData) : [];
      if (!files.length) return;
      e.preventDefault();
      insertPicture(field, files[0]);
    });

    // drop a picture onto a field to insert it; drop any other file anywhere to open it
    document.addEventListener('dragover', (e) => { if (e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')) e.preventDefault(); });
    document.addEventListener('drop', (e) => {
      if (!e.dataTransfer || !e.dataTransfer.files.length) return;
      e.preventDefault();
      const pics = imageFiles(e.dataTransfer);
      if (pics.length) {
        const field = pictureTarget(e.target);
        if (field) {
          field.focus();
          if (field.caretFromPoint) field.caretFromPoint(e.clientX, e.clientY);
          insertPicture(field, pics[0]);
        }
        else toast('Drop the picture onto a question, choice or feedback field.');
        return;
      }
      openFile(e.dataTransfer.files[0]);
    });

    applyProjectToUi();
    setView(view);
    watchTopbar();
    autosave();
  }
  const slugKeep = (s) => String(s || '').replace(/\.txt$/i, '').replace(/[\\/:*?"<>|]+/g, '-').trim();

  // Show the editor once it is drawn (css/app.css hides it while the page has the bqe-loading class).
  const start = () => { try { init(); } finally { document.documentElement.classList.remove('bqe-loading'); } };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
