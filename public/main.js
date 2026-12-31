(function () {
  'use strict';

  var STORE_KEY = 'novaxai.chats.v2';
  var THEME_KEY = 'novaxai.theme';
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
    closeDrawer: document.getElementById('closeDrawer')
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
      return { role: m.role, content: m.content };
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
    var parts = text.split(/```/);
    var out = '';
    for (var i = 0; i < parts.length; i++) {
      if (i % 2 === 1) {
        var code = parts[i].replace(/^[a-zA-Z0-9+#._-]*\n/, '');
        out += '<pre><code>' + esc(code.replace(/\n$/, '')) + '</code></pre>';
      } else {
        out += renderText(parts[i]);
      }
    }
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
      var node = makeMessage(m.role, m.content);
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
    if (!text) return;
    var chat = activeChat();
    if (!chat) { newChat(); chat = activeChat(); }

    el.input.value = '';
    autoGrow();

    chat.messages.push({ role: 'user', content: text });
    if (!chat.title) chat.title = titleFrom(text);
    chat.at = Date.now();
    save();

    showEmpty(false);
    stick = true;
    makeMessage('user', text);
    scrollDown(true);

    var holder = makeMessage('assistant', '');
    holder.bubble.innerHTML = '<span class="typing"><i></i><i></i><i></i></span>';
    scrollDown(true);

    var answer = '';
    var started = false;
    setBusy(true);
    controller = new AbortController();

    var payload = chat.messages.slice(-MAX_SEND).map(function (m) {
      return { role: m.role, content: m.content };
    });

    fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: payload }),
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
  refreshQuota();
})();
