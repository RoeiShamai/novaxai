(function () {
  'use strict';

  var messagesEl = document.getElementById('messages');
  var welcomeEl = document.getElementById('welcome');
  var formEl = document.getElementById('composer');
  var inputEl = document.getElementById('input');
  var sendBtn = document.getElementById('sendBtn');
  var stopBtn = document.getElementById('stopBtn');
  var clearBtn = document.getElementById('clearBtn');
  var statusEl = document.getElementById('chatStatus');
  var quotaEl = document.getElementById('quotaPill');
  var noteEl = document.getElementById('composerNote');
  var themeToggle = document.getElementById('themeToggle');

  var STORE_KEY = 'novaxai.history.v1';
  var THEME_KEY = 'novaxai.theme';
  var history = [];
  var busy = false;
  var controller = null;

  /* ---------- theme ---------- */
  var savedTheme = null;
  try { savedTheme = localStorage.getItem(THEME_KEY); } catch (e) {}
  if (savedTheme === 'light' || savedTheme === 'dark') {
    document.documentElement.setAttribute('data-theme', savedTheme);
  }
  themeToggle.addEventListener('click', function () {
    var next = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem(THEME_KEY, next); } catch (e) {}
  });

  /* ---------- history persistence ---------- */
  function loadHistory() {
    try {
      var raw = localStorage.getItem(STORE_KEY);
      if (!raw) return [];
      var parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter(function (m) {
        return m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string';
      }).slice(-20) : [];
    } catch (e) { return []; }
  }
  function saveHistory() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(history.slice(-20))); } catch (e) {}
  }

  /* ---------- tiny markdown renderer ---------- */
  function escapeHtml(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  function inline(s) {
    var out = escapeHtml(s);
    out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
    out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    out = out.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, '$1<em>$2</em>');
    out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    return out;
  }
  function renderMarkdown(text) {
    var blocks = text.split(/```/);
    var html = '';
    for (var i = 0; i < blocks.length; i++) {
      var chunk = blocks[i];
      if (i % 2 === 1) {
        var code = chunk.replace(/^[a-zA-Z0-9+#-]*\n/, '');
        html += '<pre><code>' + escapeHtml(code.replace(/\n$/, '')) + '</code></pre>';
        continue;
      }
      var lines = chunk.split('\n');
      var buf = [];
      var listType = null;
      function flushList() {
        if (listType) { html += '</' + listType + '>'; listType = null; }
      }
      function flushPara() {
        if (buf.length) { html += '<p>' + inline(buf.join(' ')) + '</p>'; buf = []; }
      }
      for (var j = 0; j < lines.length; j++) {
        var line = lines[j];
        var trimmed = line.trim();
        if (!trimmed) { flushPara(); flushList(); continue; }
        var ol = trimmed.match(/^(\d+)[.)]\s+(.*)$/);
        var ul = trimmed.match(/^[-*•]\s+(.*)$/);
        var hd = trimmed.match(/^(#{1,3})\s+(.*)$/);
        if (hd) { flushPara(); flushList(); html += '<h3>' + inline(hd[2]) + '</h3>'; continue; }
        if (ol) { flushPara(); if (listType !== 'ol') { flushList(); html += '<ol>'; listType = 'ol'; } html += '<li>' + inline(ol[2]) + '</li>'; continue; }
        if (ul) { flushPara(); if (listType !== 'ul') { flushList(); html += '<ul>'; listType = 'ul'; } html += '<li>' + inline(ul[1]) + '</li>'; continue; }
        flushList();
        buf.push(trimmed);
      }
      flushPara(); flushList();
    }
    return html || '<p></p>';
  }

  /* ---------- rendering ---------- */
  function scrollDown() {
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }
  function hideWelcome() {
    if (welcomeEl && welcomeEl.parentNode) welcomeEl.parentNode.removeChild(welcomeEl);
    welcomeEl = null;
  }
  function addMessage(role, text) {
    hideWelcome();
    var wrap = document.createElement('div');
    wrap.className = 'msg ' + role;
    var bubble = document.createElement('div');
    bubble.className = 'bubble';
    if (role === 'assistant') {
      bubble.innerHTML = renderMarkdown(text || '');
    } else {
      bubble.textContent = text;
    }
    wrap.appendChild(bubble);
    messagesEl.appendChild(wrap);
    scrollDown();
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
      var t = getText();
      if (navigator.clipboard) {
        navigator.clipboard.writeText(t).then(function () {
          btn.textContent = 'הועתק';
          setTimeout(function () { btn.textContent = 'העתקה'; }, 1600);
        });
      }
    });
    tools.appendChild(btn);
    wrap.appendChild(tools);
  }

  function setStatus(state, label) {
    statusEl.className = 'chat-status' + (state ? ' ' + state : '');
    statusEl.innerHTML = '<span class="live"></span> ' + label;
  }

  /* ---------- quota ---------- */
  function refreshQuota() {
    fetch('/api/status', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (typeof d.remaining === 'number') {
          quotaEl.textContent = d.remaining + ' הודעות היום';
        }
      })
      .catch(function () {});
  }

  /* ---------- sending ---------- */
  function setBusy(on) {
    busy = on;
    sendBtn.disabled = on;
    inputEl.disabled = false;
    stopBtn.hidden = !on;
    setStatus(on ? 'busy' : '', on ? 'המודל כותב…' : 'מחובר למודל');
  }

  function autoGrow() {
    inputEl.style.height = 'auto';
    inputEl.style.height = Math.min(inputEl.scrollHeight, 160) + 'px';
  }
  inputEl.addEventListener('input', autoGrow);

  function send(text) {
    if (busy) return;
    text = (text || '').trim();
    if (!text) return;

    inputEl.value = '';
    autoGrow();
    addMessage('user', text);
    history.push({ role: 'user', content: text });
    saveHistory();

    var holder = addMessage('assistant', '');
    holder.bubble.innerHTML = '<span class="typing"><i></i><i></i><i></i></span>';
    var answer = '';
    var reasoning = '';
    var started = false;

    setBusy(true);
    controller = new AbortController();

    fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: history }),
      signal: controller.signal
    }).then(function (res) {
      if (!res.ok) {
        return res.json().catch(function () { return {}; }).then(function (err) {
          throw new Error(err.message || 'הבקשה נכשלה.');
        });
      }
      var reader = res.body.getReader();
      var decoder = new TextDecoder();
      var buffer = '';

      function pump() {
        return reader.read().then(function (r) {
          if (r.done) return;
          buffer += decoder.decode(r.value, { stream: true });
          var parts = buffer.split('\n\n');
          buffer = parts.pop() || '';
          for (var i = 0; i < parts.length; i++) {
            var line = parts[i].trim();
            if (!line.indexOf('data:')) {
              var data = line.slice(5).trim();
              if (!data || data === '[DONE]') continue;
              try {
                var obj = JSON.parse(data);
                if (obj.t) {
                  if (!started) { started = true; holder.bubble.innerHTML = ''; }
                  answer += obj.t;
                  holder.bubble.innerHTML = renderMarkdown(answer);
                  scrollDown();
                }
              } catch (e) {}
            }
          }
          return pump();
        });
      }
      return pump();
    }).then(function () {
      setBusy(false);
      controller = null;
      if (answer) {
        history.push({ role: 'assistant', content: answer });
        saveHistory();
        addCopyButton(holder.wrap, function () { return answer; });
      } else {
        holder.bubble.innerHTML = '<p>לא חזרה תשובה. נסו שוב.</p>';
      }
      refreshQuota();
    }).catch(function (err) {
      setBusy(false);
      controller = null;
      if (err && err.name === 'AbortError') {
        if (answer) {
          history.push({ role: 'assistant', content: answer });
          saveHistory();
          holder.bubble.innerHTML = renderMarkdown(answer) + '<p style="opacity:.6">(נעצר)</p>';
        } else {
          holder.wrap.remove();
        }
        return;
      }
      setStatus('error', 'שגיאה');
      holder.bubble.innerHTML = '<p>' + escapeHtml(err && err.message ? err.message : 'משהו השתבש.') + '</p>';
      setTimeout(function () { setStatus('', 'מחובר למודל'); }, 4000);
    });
  }

  formEl.addEventListener('submit', function (e) {
    e.preventDefault();
    send(inputEl.value);
  });
  inputEl.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send(inputEl.value);
    }
  });
  stopBtn.addEventListener('click', function () {
    if (controller) controller.abort();
  });
  clearBtn.addEventListener('click', function () {
    history = [];
    saveHistory();
    messagesEl.innerHTML = '';
    var w = document.createElement('div');
    w.className = 'welcome';
    w.id = 'welcome';
    w.innerHTML = '<h2>מה בא לך לשאול?</h2><p>כתוב הודעה למטה, או בחר התחלה:</p>';
    messagesEl.appendChild(w);
    welcomeEl = w;
    bindSuggestions();
  });

  function bindSuggestions() {
    var btns = messagesEl.querySelectorAll('.suggestions button');
    for (var i = 0; i < btns.length; i++) {
      btns[i].addEventListener('click', function () { send(this.getAttribute('data-prompt')); });
    }
  }
  bindSuggestions();

  /* ---------- restore ---------- */
  history = loadHistory();
  if (history.length) {
    hideWelcome();
    history.forEach(function (m) { addMessage(m.role, m.content); });
  }
  refreshQuota();
})();
