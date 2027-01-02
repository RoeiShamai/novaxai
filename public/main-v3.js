(function () {
  'use strict';

  var STORE_KEY = 'novaxai.chats.v2';
  var THEME_KEY = 'novaxai.theme';
  var ENGINE_KEY = 'novaxai.engine';
  var MAX_CHATS = 30;
  var MAX_SEND = 20; // messages of history sent to the server

  var el = {
    thread: document.getElementById('thread'),
    messages: document.getElementById('messages'),
    empty: document.getElementById('empty'),
    form: document.getElementById('composer'),
    input: document.getElementById('input'),
    sendBtn: document.getElementById('sendBtn'),
    stopBtn: document.getElementById('stopBtn'),
    quota: document.getElementById('quotaPill'),
    topbar: document.getElementById('topbar'),
    drawer: document.getElementById('drawer'),
    scrim: document.getElementById('scrim'),
    chatList: document.getElementById('chatList'),
    menuBtn: document.getElementById('menuBtn'),
    newChatBtn: document.getElementById('newChatBtn'),
    closeDrawer: document.getElementById('closeDrawer'),
    enginePill: document.getElementById('enginePill'),
    enginePillName: document.getElementById('enginePillName'),
    engineMenu: document.getElementById('engineMenu'),
    attachBtn: document.getElementById('attachBtn'),
    attachRow: document.getElementById('attachRow'),
    fileInput: document.getElementById('fileInput'),
    composerNote: document.getElementById('composerNote'),
    micBtn: document.getElementById('micBtn')
  };

  var store = { chats: [], activeId: null };
  var busy = false;
  var controller = null;
  var stick = true;

  /* ---------- storage ---------- */
  function uid() {
    return 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }
  function cleanMessages(list) {
    if (!Array.isArray(list)) return [];
    return list.filter(function (m) {
      return m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string';
    }).map(function (m) {
      var out = { role: m.role, content: m.content };
      if (typeof m.display === 'string') out.display = m.display;
      return out;
    });
  }
  function loadStore() {
    var raw = null;
    try { raw = localStorage.getItem(STORE_KEY); } catch (e) {}
    if (raw) {
      try {
        var parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.chats)) {
          store.chats = parsed.chats.filter(function (c) {
            return c && typeof c.id === 'string';
          }).map(function (c) {
            return {
              id: c.id,
              title: typeof c.title === 'string' ? c.title : '',
              at: typeof c.at === 'number' ? c.at : Date.now(),
              messages: cleanMessages(c.messages)
            };
          });
          store.activeId = parsed.activeId || null;
        }
      } catch (e) {}
    }
    if (!store.chats.length) store.chats.push({ id: uid(), title: '', at: Date.now(), messages: [] });
    if (!activeChat()) store.activeId = store.chats[0].id;
    save();
  }
  function save() {
    try {
      store.chats = store.chats.slice(0, MAX_CHATS);
      localStorage.setItem(STORE_KEY, JSON.stringify(store));
    } catch (e) {}
  }
  function activeChat() {
    for (var i = 0; i < store.chats.length; i++) {
      if (store.chats[i].id === store.activeId) return store.chats[i];
    }
    return null;
  }

  /* ---------- theme ---------- */
  var savedTheme = null;
  try { savedTheme = localStorage.getItem(THEME_KEY); } catch (e) {}
  if (savedTheme === 'light' || savedTheme === 'dark') {
    document.documentElement.setAttribute('data-theme', savedTheme);
  }
  function syncThemeColor() {
    var light = document.documentElement.getAttribute('data-theme') === 'light';
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', light ? '#F7F7F4' : '#08080A');
  }
  syncThemeColor();
  function toggleTheme() {
    var next = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem(THEME_KEY, next); } catch (e) {}
    syncThemeColor();
  }
  var themeBtns = document.querySelectorAll('.js-theme');
  for (var ti = 0; ti < themeBtns.length; ti++) themeBtns[ti].addEventListener('click', toggleTheme);

  /* ---------- markdown ---------- */
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  function inlineMd(s) {
    var t = esc(s);
    t = t.replace(/`([^`]+)`/g, '<code>$1</code>');
    t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    t = t.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, '$1<em>$2</em>');
    t = t.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    return t;
  }
  function renderText(chunk) {
    var lines = chunk.split('\n');
    var html = '';
    var buf = [];
    var list = null;
    function flushPara() {
      if (buf.length) {
        html += '<p>' + inlineMd(buf.join('\n')).replace(/\n/g, '<br/>') + '</p>';
        buf = [];
      }
    }
    function flushList() {
      if (list) { html += '</' + list + '>'; list = null; }
    }
    for (var i = 0; i < lines.length; i++) {
      var t = lines[i].trim();
      if (!t) { flushPara(); flushList(); continue; }
      var h = t.match(/^(#{1,4})\s+(.*)$/);
      var ol = t.match(/^(\d+)[.)]\s+(.*)$/);
      var ul = t.match(/^[-*•]\s+(.*)$/);
      if (h) { flushPara(); flushList(); html += '<h3>' + inlineMd(h[2]) + '</h3>'; continue; }
      if (ol) {
        flushPara();
        if (list !== 'ol') { flushList(); html += '<ol>'; list = 'ol'; }
        html += '<li>' + inlineMd(ol[2]) + '</li>';
        continue;
      }
      if (ul) {
        flushPara();
        if (list !== 'ul') { flushList(); html += '<ul>'; list = 'ul'; }
        html += '<li>' + inlineMd(ul[1]) + '</li>';
        continue;
      }
      flushList();
      buf.push(t);
    }
    flushPara(); flushList();
    return html;
  }
  function renderMarkdown(src) {
    var text = String(src == null ? '' : src);
    var lines = text.split('\n');
    var out = '';
    var buf = [];
    var code = null;
    var blocks = [];

    function flushText() {
      if (buf.length) { out += renderText(buf.join('\n')); buf = []; }
    }
    function flushCode() {
      if (code) { blocks.push(code); code = null; }
    }
    function emitCode() {
      if (!blocks.length) return;
      var langs = [];
      var body = [];
      for (var b = 0; b < blocks.length; b++) {
        if (blocks[b].lang && langs.indexOf(blocks[b].lang) === -1) langs.push(blocks[b].lang);
        body.push(blocks[b].lines.join('\n').replace(/\s+$/, ''));
      }
      var label = langs.length === 1 ? langs[0] : (langs.length ? langs.join(' · ') : '');
      out += '<div class="code-block">' +
        '<div class="code-head"><span class="code-lang">' + esc(label || 'קוד') + '</span>' +
        '<button type="button" class="code-copy">העתקה</button></div>' +
        '<pre dir="ltr"><code dir="ltr">' + esc(body.join('\n\n')) + '</code></pre></div>';
      blocks = [];
    }

    for (var i = 0; i < lines.length; i++) {
      var ln = lines[i];
      var m = /^\s*```(.*)$/.exec(ln);
      if (m) {
        if (code) {
          flushCode();
        } else {
          flushText();
          var l = m[1].trim();
          code = { lang: /^[a-zA-Z0-9+#._-]{1,15}$/.test(l) ? l : '', lines: [] };
        }
        continue;
      }
      if (code) {
        code.lines.push(ln);
      } else {
        if (blocks.length) emitCode();
        buf.push(ln);
      }
    }
    if (code) flushCode();
    if (blocks.length) emitCode();
    flushText();
    return out || '<p></p>';
  }

  /* ---------- rendering ---------- */
  function nearBottom() {
    var t = el.thread;
    return t.scrollHeight - t.scrollTop - t.clientHeight < 90;
  }
  function scrollDown(force) {
    if (!force && !stick) return;
    el.thread.scrollTop = el.thread.scrollHeight;
  }
  function showEmpty(on) {
    if (el.empty) el.empty.style.display = on ? '' : 'none';
  }
  function makeMessage(role, text) {
    var wrap = document.createElement('div');
    wrap.className = 'msg ' + role;
    var bubble = document.createElement('div');
    bubble.className = 'bubble';
    if (role === 'assistant') bubble.innerHTML = renderMarkdown(text || '');
    else bubble.textContent = text || '';
    wrap.appendChild(bubble);
    el.messages.appendChild(wrap);
    return { wrap: wrap, bubble: bubble };
  }
  function addCopyButton(wrap, getText) {
    var tools = document.createElement('div');
    tools.className = 'msg-tools';
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'copy-btn';
    btn.textContent = 'העתקה';
    btn.addEventListener('click', function () {
      var text = getText();
      if (!navigator.clipboard) return;
      navigator.clipboard.writeText(text).then(function () {
        btn.textContent = 'הועתק';
        setTimeout(function () { btn.textContent = 'העתקה'; }, 1600);
      });
    });
    tools.appendChild(btn);
    wrap.appendChild(tools);
  }
  function copyText(text, btn) {
    function done() {
      if (!btn) return;
      var old = btn.textContent;
      btn.textContent = 'הועתק';
      setTimeout(function () { btn.textContent = old; }, 1500);
    }
    function fallback() {
      try {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.top = '-1000px';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        done();
      } catch (e) {}
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(fallback);
    } else {
      fallback();
    }
  }
  el.messages.addEventListener('click', function (ev) {
    var target = ev.target;
    var btn = target && target.closest ? target.closest('.code-copy') : null;
    if (!btn) return;
    var block = btn.closest('.code-block');
    var code = block ? block.querySelector('code') : null;
    if (!code) return;
    ev.preventDefault();
    copyText(code.textContent, btn);
  });

  function renderThread() {
    var chat = activeChat();
    el.messages.innerHTML = '';
    if (!chat || !chat.messages.length) {
      showEmpty(true);
      scrollDown(true);
      return;
    }
    showEmpty(false);
    chat.messages.forEach(function (m) {
      var node = makeMessage(m.role, m.role === 'user' ? (m.display || m.content) : m.content);
      if (m.role === 'assistant') {
        addCopyButton(node.wrap, function () { return m.content; });
      }
    });
    stick = true;
    scrollDown(true);
  }
  function renderList() {
    el.chatList.innerHTML = '';
    var chats = store.chats.slice().sort(function (a, b) { return (b.at || 0) - (a.at || 0); });
    var shown = 0;
    chats.forEach(function (c) {
      if (!c.messages.length) return;
      shown++;
      var row = document.createElement('div');
      row.className = 'chat-row' + (c.id === store.activeId ? ' active' : '');
      var open = document.createElement('button');
      open.type = 'button';
      open.className = 'chat-open';
      open.textContent = c.title || 'שיחה';
      open.addEventListener('click', function () { openChat(c.id); });
      var del = document.createElement('button');
      del.type = 'button';
      del.className = 'chat-del';
      del.setAttribute('aria-label', 'מחיקת שיחה');
      del.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" fill="none"/></svg>';
      del.addEventListener('click', function (ev) {
        ev.stopPropagation();
        deleteChat(c.id);
      });
      row.appendChild(open);
      row.appendChild(del);
      el.chatList.appendChild(row);
    });
    if (!shown) {
      var note = document.createElement('div');
      note.className = 'empty-note';
      note.textContent = 'אין עדיין שיחות שמורות.';
      el.chatList.appendChild(note);
    }
  }
  function titleFrom(text) {
    var t = String(text).replace(/\s+/g, ' ').trim();
    return t.length > 42 ? t.slice(0, 42) + '…' : t;
  }

  /* ---------- chats ---------- */
  function openChat(id) {
    if (busy) return;
    store.activeId = id;
    save();
    renderThread();
    renderList();
    closeDrawer();
  }
  function newChat() {
    if (busy) return;
    var chat = activeChat();
    if (chat && !chat.messages.length) {
      closeDrawer();
      el.input.focus();
      return;
    }
    var fresh = { id: uid(), title: '', at: Date.now(), messages: [] };
    store.chats.unshift(fresh);
    store.activeId = fresh.id;
    save();
    renderThread();
    renderList();
    closeDrawer();
    el.input.focus();
  }
  function deleteChat(id) {
    if (busy) return;
    store.chats = store.chats.filter(function (c) { return c.id !== id; });
    if (!store.chats.length) store.chats.push({ id: uid(), title: '', at: Date.now(), messages: [] });
    if (store.activeId === id) store.activeId = store.chats[0].id;
    save();
    renderThread();
    renderList();
  }

  /* ---------- drawer ---------- */
  function openDrawer() {
    renderList();
    el.scrim.hidden = false;
    requestAnimationFrame(function () {
      el.scrim.classList.add('open');
      el.drawer.classList.add('open');
    });
    el.drawer.setAttribute('aria-hidden', 'false');
    el.menuBtn.setAttribute('aria-expanded', 'true');
  }
  function closeDrawer() {
    el.drawer.classList.remove('open');
    el.scrim.classList.remove('open');
    el.drawer.setAttribute('aria-hidden', 'true');
    el.menuBtn.setAttribute('aria-expanded', 'false');
    setTimeout(function () {
      if (!el.drawer.classList.contains('open')) el.scrim.hidden = true;
    }, 260);
  }
  el.menuBtn.addEventListener('click', openDrawer);
  el.closeDrawer.addEventListener('click', closeDrawer);
  el.scrim.addEventListener('click', closeDrawer);
  el.newChatBtn.addEventListener('click', newChat);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && el.drawer.classList.contains('open')) closeDrawer();
  });

  /* ---------- quota ---------- */
  function refreshQuota() {
    fetch('/api/status', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (typeof d.remaining === 'number') {
          el.quota.textContent = d.remaining > 0
            ? 'נותרו ' + d.remaining + ' הודעות היום'
            : 'נגמרו ההודעות להיום';
        }
      })
      .catch(function () {});
  }

  /* ---------- engines ---------- */
  var ENGINES = [];
  var picked = null;
  try { picked = localStorage.getItem(ENGINE_KEY); } catch (e) {}

  function engineLabel(id) {
    if (!id) return 'אוטומטי';
    for (var i = 0; i < ENGINES.length; i++) if (ENGINES[i].id === id) return ENGINES[i].name;
    return 'אוטומטי';
  }
  function fmtReset(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    var hh = String(d.getHours()); if (hh.length < 2) hh = '0' + hh;
    var mm = String(d.getMinutes()); if (mm.length < 2) mm = '0' + mm;
    return 'חוזר ב־' + hh + ':' + mm;
  }
  function renderEngines() {
    el.engineMenu.innerHTML = '';
    var opts = [{ id: '', name: 'אוטומטי', desc: 'בחירה לפי סוג השאלה', available: true }].concat(ENGINES);
    opts.forEach(function (e) {
      var b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', 'option');
      b.className = 'engine-item' + ((picked || '') === (e.id || '') ? ' selected' : '');
      if (e.available === false) { b.disabled = true; b.setAttribute('aria-disabled', 'true'); }
      var n = document.createElement('span'); n.className = 'n';
      var nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = e.name; n.appendChild(nm);
      if (e.tag) { var tg = document.createElement('em'); tg.textContent = e.tag; n.appendChild(tg); }
      b.appendChild(n);
      if (e.desc) { var d = document.createElement('span'); d.className = 'd'; d.textContent = e.desc; b.appendChild(d); }
      if (e.available === false) {
        var r = document.createElement('span'); r.className = 'r';
        r.textContent = (fmtReset(e.resetAt) || 'לא זמין כרגע');
        b.appendChild(r);
      }
      b.addEventListener('click', function () { pickEngine(e.id || ''); });
      el.engineMenu.appendChild(b);
    });
    el.enginePillName.textContent = engineLabel(picked);
  }
  function pickEngine(id) {
    picked = id || null;
    try {
      if (picked) localStorage.setItem(ENGINE_KEY, picked);
      else localStorage.removeItem(ENGINE_KEY);
    } catch (e) {}
    closeEngineMenu();
    renderEngines();
    el.input.focus();
  }
  function openEngineMenu() {
    renderEngines();
    el.engineMenu.hidden = false;
    el.enginePill.classList.add('open');
    el.enginePill.setAttribute('aria-expanded', 'true');
  }
  function closeEngineMenu() {
    el.engineMenu.hidden = true;
    el.enginePill.classList.remove('open');
    el.enginePill.setAttribute('aria-expanded', 'false');
  }
  el.enginePill.addEventListener('click', function (ev) {
    ev.stopPropagation();
    if (el.engineMenu.hidden) openEngineMenu(); else closeEngineMenu();
  });
  document.addEventListener('click', function (ev) {
    if (el.engineMenu.hidden) return;
    if (el.engineMenu.contains(ev.target) || el.enginePill.contains(ev.target)) return;
    closeEngineMenu();
  });
  function loadEngines() {
    fetch('/api/engines', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        ENGINES = Array.isArray(d && d.engines) ? d.engines : [];
        if (picked) {
          var known = false;
          for (var k = 0; k < ENGINES.length; k++) if (ENGINES[k].id === picked) known = true;
          if (!known) {
            picked = null;
            try { localStorage.removeItem(ENGINE_KEY); } catch (e) {}
          }
        }
        renderEngines();
      })
      .catch(function () {});
  }

  /* ---------- attachments ---------- */
  var MAX_FILE_CHARS = 12000;
  var MAX_FILE_BYTES = 1024 * 1024;
  var MAX_FILES = 3;
  var attached = [];
  var noteTimer = null;

  function fileNote(msg) {
    el.composerNote.textContent = msg;
    el.composerNote.hidden = !msg;
    if (noteTimer) clearTimeout(noteTimer);
    if (msg) noteTimer = setTimeout(function () { el.composerNote.hidden = true; }, 8000);
  }
  function humanSize(n) {
    if (n < 1024) return n + ' B';
    if (n < 1048576) return Math.round(n / 1024) + ' KB';
    return (n / 1048576).toFixed(1) + ' MB';
  }
  function renderFiles() {
    el.attachRow.innerHTML = '';
    el.attachRow.hidden = attached.length === 0;
    attached.forEach(function (f, idx) {
      var chip = document.createElement('span');
      chip.className = 'attach-chip';
      var b = document.createElement('b'); b.textContent = f.name; chip.appendChild(b);
      var i = document.createElement('i'); i.textContent = humanSize(f.size); chip.appendChild(i);
      var x = document.createElement('button');
      x.type = 'button'; x.className = 'attach-x'; x.setAttribute('aria-label', 'הסרת קובץ');
      x.innerHTML = '<svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" fill="none"/></svg>';
      x.addEventListener('click', function () { attached.splice(idx, 1); renderFiles(); });
      chip.appendChild(x);
      el.attachRow.appendChild(chip);
    });
  }
  var TEXT_EXT = /^(txt|md|markdown|csv|tsv|json|js|mjs|ts|jsx|tsx|py|html|htm|css|scss|yml|yaml|xml|log|sql|java|c|h|cpp|cs|go|rs|rb|php|sh|env|ini|toml)$/;
  function addFiles(list) {
    var arr = Array.prototype.slice.call(list || []);
    var notes = [];
    arr.forEach(function (file) {
      var name = file.name || 'קובץ';
      var ext = (name.split('.').pop() || '').toLowerCase();
      var type = file.type || '';
      if (attached.length >= MAX_FILES) { notes.push('אפשר לצרף עד ' + MAX_FILES + ' קבצים להודעה.'); return; }
      if (type.indexOf('image/') === 0) { notes.push('תמונות עדיין לא נתמכות — המנועים קוראים טקסט בלבד.'); return; }
      if (ext === 'pdf') { notes.push('PDF עדיין לא נתמך. אפשר להעתיק את הטקסט ולהדביק אותו בצ׳אט.'); return; }
      if (!TEXT_EXT.test(ext) && type.indexOf('text/') !== 0) {
        notes.push('סוג הקובץ' + (ext ? ' .' + ext : '') + ' לא נתמך.');
        return;
      }
      if (file.size > MAX_FILE_BYTES) { notes.push(name + ' גדול מדי (מקסימום 1MB).'); return; }
      var reader = new FileReader();
      reader.onload = function () {
        var text = String(reader.result || '');
        var cut = false;
        if (text.length > MAX_FILE_CHARS) { text = text.slice(0, MAX_FILE_CHARS); cut = true; }
        attached.push({ name: name, size: file.size, text: text });
        renderFiles();
        if (cut) fileNote('נקראו ' + MAX_FILE_CHARS + ' התווים הראשונים של ' + name + '.');
      };
      reader.onerror = function () { fileNote('לא הצלחתי לקרוא את ' + name + '.'); };
      reader.readAsText(file);
    });
    if (notes.length) fileNote(notes[0]);
  }
  el.attachBtn.addEventListener('click', function () { el.fileInput.click(); });
  el.fileInput.addEventListener('change', function () {
    addFiles(el.fileInput.files);
    el.fileInput.value = '';
  });
  el.form.addEventListener('dragover', function (e) { e.preventDefault(); });
  el.form.addEventListener('drop', function (e) {
    e.preventDefault();
    if (e.dataTransfer && e.dataTransfer.files) addFiles(e.dataTransfer.files);
  });

  /* ---------- dictation ---------- */
  var recog = null;
  var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    el.micBtn.hidden = true;
  } else {
    el.micBtn.addEventListener('click', function () {
      if (recog) { try { recog.stop(); } catch (e) {} return; }
      var base = el.input.value;
      recog = new SR();
      recog.lang = 'he-IL';
      recog.interimResults = true;
      recog.continuous = false;
      el.micBtn.classList.add('on');
      recog.onresult = function (ev) {
        var t = '';
        for (var i = ev.resultIndex; i < ev.results.length; i++) t += ev.results[i][0].transcript;
        el.input.value = (base ? base + ' ' : '') + t;
        autoGrow();
      };
      recog.onerror = function () { fileNote('ההכתבה לא עבדה בדפדפן הזה. אפשר להקליד.'); };
      recog.onend = function () {
        recog = null;
        el.micBtn.classList.remove('on');
        el.input.focus();
      };
      try { recog.start(); } catch (e) { recog = null; el.micBtn.classList.remove('on'); }
    });
  }

  /* ---------- keyboard / visual viewport ---------- */
  function syncViewport() {
    var vv = window.visualViewport;
    if (!vv) return;
    var root = document.documentElement;
    root.style.setProperty('--vvh', Math.round(vv.height) + 'px');
    root.style.setProperty('--vvt', Math.round(vv.offsetTop) + 'px');
    if (stick) scrollDown(true);
  }
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncViewport);
    window.visualViewport.addEventListener('scroll', syncViewport);
    syncViewport();
  }

  /* ---------- composer ---------- */
  function autoGrow() {
    el.input.style.height = 'auto';
    el.input.style.height = Math.min(el.input.scrollHeight, 200) + 'px';
  }
  el.input.addEventListener('input', autoGrow);
  el.input.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send(el.input.value);
    }
  });
  el.form.addEventListener('submit', function (e) {
    e.preventDefault();
    send(el.input.value);
  });
  el.stopBtn.addEventListener('click', function () {
    if (controller) controller.abort();
  });
  el.thread.addEventListener('scroll', function () {
    stick = nearBottom();
    el.topbar.classList.toggle('scrolled', el.thread.scrollTop > 6);
  });

  function setBusy(on) {
    busy = on;
    el.sendBtn.disabled = on;
    el.stopBtn.hidden = !on;
  }

  function send(raw) {
    if (busy) return;
    var text = String(raw || '').trim();
    var filesNow = attached.slice();
    if (!text && !filesNow.length) return;
    if (!text) text = 'תסכם לי את הקובץ.';
    var chat = activeChat();
    if (!chat) { newChat(); chat = activeChat(); }

    el.input.value = '';
    autoGrow();

    var apiText = text;
    filesNow.forEach(function (f) {
      apiText += '\n\n--- קובץ: ' + f.name + ' ---\n' + f.text + '\n--- סוף הקובץ ---';
    });
    var display = text + (filesNow.length
      ? '\n📎 ' + filesNow.map(function (f) { return f.name; }).join(', ')
      : '');

    attached = [];
    renderFiles();
    fileNote('');

    chat.messages.push({ role: 'user', content: apiText, display: display });
    if (!chat.title) chat.title = titleFrom(text);
    chat.at = Date.now();
    save();

    showEmpty(false);
    stick = true;
    makeMessage('user', display);
    scrollDown(true);

    var holder = makeMessage('assistant', '');
    holder.bubble.innerHTML = '<span class="typing"><i></i><i></i><i></i></span>';
    scrollDown(true);

    var answer = '';
    var started = false;
    setBusy(true);
    controller = new AbortController();

    var payload = chat.messages.slice(-MAX_SEND).map(function (m) {
      var c = m.content;
      if (c.length > 24000) c = c.slice(0, 24000);
      return { role: m.role, content: c };
    });
    var total = 0;
    for (var pi = 0; pi < payload.length; pi++) total += payload[pi].content.length;
    while (total > 60000 && payload.length > 2) {
      total -= payload[0].content.length;
      payload.shift();
    }

    fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: payload, engine: picked || undefined }),
      signal: controller.signal
    }).then(function (res) {
      if (!res.ok) {
        return res.json().catch(function () { return {}; }).then(function (err) {
          throw new Error(err && err.message ? err.message : 'הבקשה נכשלה.');
        });
      }
      var reader = res.body.getReader();
      var decoder = new TextDecoder();
      var buffer = '';

      function pump() {
        return reader.read().then(function (r) {
          if (r.done) return;
          buffer += decoder.decode(r.value, { stream: true });
          var frames = buffer.split('\n\n');
          buffer = frames.pop() || '';
          frames.forEach(function (frame) {
            var line = frame.trim();
            if (line.indexOf('data:') !== 0) return;
            var data = line.slice(5).trim();
            if (!data || data === '[DONE]') return;
            try {
              var obj = JSON.parse(data);
              if (obj && typeof obj.t === 'string' && obj.t) {
                if (!started) { started = true; holder.bubble.innerHTML = ''; }
                answer += obj.t;
                holder.bubble.innerHTML = renderMarkdown(answer);
                scrollDown();
              }
            } catch (e) {}
          });
          return pump();
        });
      }
      return pump();
    }).then(function () {
      setBusy(false);
      controller = null;
      if (answer) {
        chat.messages.push({ role: 'assistant', content: answer });
        chat.at = Date.now();
        save();
        holder.bubble.innerHTML = renderMarkdown(answer);
        addCopyButton(holder.wrap, function () { return answer; });
      } else {
        holder.bubble.innerHTML = 'לא חזרה תשובה. נסו שוב.';
        holder.wrap.classList.add('error');
      }
      scrollDown();
      renderList();
      refreshQuota();
    }).catch(function (err) {
      setBusy(false);
      controller = null;
      if (err && err.name === 'AbortError') {
        if (answer) {
          chat.messages.push({ role: 'assistant', content: answer });
          chat.at = Date.now();
          save();
          holder.bubble.innerHTML = renderMarkdown(answer) + '<p><em>(נעצר)</em></p>';
          addCopyButton(holder.wrap, function () { return answer; });
          renderList();
        } else {
          holder.wrap.remove();
        }
        refreshQuota();
        return;
      }
      holder.wrap.classList.add('error');
      holder.bubble.innerHTML = esc(err && err.message ? err.message : 'משהו השתבש. נסו שוב.');
      scrollDown();
    });
  }

  /* ---------- suggestions ---------- */
  var chips = document.querySelectorAll('.chips button');
  for (var ci = 0; ci < chips.length; ci++) {
    chips[ci].addEventListener('click', function () {
      send(this.getAttribute('data-prompt'));
    });
  }

  /* ---------- boot ---------- */
  loadStore();
  renderThread();
  renderList();
  renderFiles();
  renderEngines();
  loadEngines();
  refreshQuota();
})();
