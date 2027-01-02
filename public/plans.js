/* NovaxAI — shared page script: theme, nav, plans, auth forms, account blocks. */
(function () {
  'use strict';

  var THEME_KEY = 'novax.theme';
  var THEME_KEY_OLD = 'novaxai.theme';

  /* ---------- theme ---------- */
  function applyTheme() {
    var saved = null;
    try { saved = localStorage.getItem(THEME_KEY) || localStorage.getItem(THEME_KEY_OLD); } catch (e) {}
    if (saved === 'light' || saved === 'dark') {
      document.documentElement.setAttribute('data-theme', saved);
    }
  }
  function syncThemeMeta() {
    var light = document.documentElement.getAttribute('data-theme') === 'light';
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', light ? '#F7F7F4' : '#08080A');
  }
  function toggleTheme() {
    var next = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem(THEME_KEY, next); localStorage.setItem(THEME_KEY_OLD, next); } catch (e) {}
    syncThemeMeta();
  }
  applyTheme();
  syncThemeMeta();

  var isAppPage = document.body.getAttribute('data-app') === '1';
  if (!isAppPage) {
    var themeBtns = document.querySelectorAll('.js-theme');
    for (var i = 0; i < themeBtns.length; i++) themeBtns[i].addEventListener('click', toggleTheme);
  }

  /* ---------- nav ---------- */
  var nav = document.getElementById('nav');
  if (nav) {
    var onScroll = function () {
      if (window.scrollY > 8) nav.classList.add('scrolled');
      else nav.classList.remove('scrolled');
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
  }
  var navToggle = document.getElementById('navToggle');
  var navLinks = document.getElementById('navLinks');
  if (navToggle && navLinks) {
    navToggle.addEventListener('click', function () {
      var open = navLinks.classList.toggle('open');
      navToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    navLinks.addEventListener('click', function (ev) {
      if (ev.target && ev.target.tagName === 'A') {
        navLinks.classList.remove('open');
        navToggle.setAttribute('aria-expanded', 'false');
      }
    });
  }

  /* ---------- api ---------- */
  function api(path, options) {
    return fetch(path, Object.assign({ cache: 'no-store', headers: { 'Content-Type': 'application/json' } }, options || {}))
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, status: r.status, data: d }; }); });
  }

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function money(n) {
    return '₪' + Number(n).toLocaleString('he-IL');
  }

  /* ---------- plans ---------- */
  // What a visitor may do with a plan depends on the plan they already hold:
  // their own plan is theirs, a smaller one is not available, a bigger one is
  // an upgrade. Without a session every plan is simply offered.
  var userPlan = null;
  var ORDER = { free: 0, plus: 1, pro: 2 };
  function rank(id) { return ORDER[id] == null ? 0 : ORDER[id]; }

  function planCard(plan, cycle, opts) {
    var monthly = cycle !== 'year';
    var price = monthly ? plan.priceMonth : plan.priceYear;
    var per = monthly ? 'לחודש' : 'לשנה';
    var yearNote = plan.priceMonth === 0
      ? 'בלי הגבלת זמן, בלי כרטיס אשראי'
      : (monthly ? 'אפשר לעבור לשנתי ולחסוך ' + money(plan.priceMonth * 12 - plan.priceYear) : 'שני חודשים מתנה לעומת חודשי');
    var features = (plan.features || []).map(function (f) { return '<li>' + esc(f) + '</li>'; }).join('');
    var mine = rank(plan.id);
    var ctaClass = plan.badge ? 'btn-solid' : 'btn-ghost';
    var ctaLabel = plan.cta;
    var ctaDisabled = '';
    if (userPlan) {
      var current = rank(userPlan);
      if (mine === current) { ctaLabel = 'כבר שלך'; ctaClass = 'btn-ghost'; ctaDisabled = ' disabled'; }
      else if (mine < current) { ctaLabel = 'לא זמין'; ctaClass = 'btn-ghost'; ctaDisabled = ' disabled'; }
      else { ctaLabel = 'שדרג ל-' + plan.name; ctaClass = 'btn-solid'; }
    }
    var html = '' +
      '<div class="plan' + (plan.badge ? ' pop' : '') + '">' +
        (plan.badge ? '<span class="badge">' + esc(plan.badge) + '</span>' : '') +
        '<h3>' + esc(plan.name) + '</h3>' +
        '<div class="tagline">' + esc(plan.tagline) + '</div>' +
        '<div class="price">' +
          (price === 0
            ? '<span class="cur">₪</span><span class="num">0</span><span class="per">לתמיד</span>'
            : '<span class="cur">₪</span><span class="num">' + Number(price).toLocaleString('he-IL') + '</span><span class="per">' + per + '</span>') +
        '</div>' +
        '<div class="year-note">' + esc(yearNote) + '</div>' +
        '<ul class="feat">' + features + '</ul>' +
        '<div class="plan-cta"><button class="btn ' + ctaClass + ' btn-block" type="button" data-plan="' + esc(plan.id) + '"' + ctaDisabled + '>' + esc(ctaLabel) + '</button></div>' +
      '</div>';
    return html;
  }

  function paintPlans(target, plans, cycle) {
    if (!target) return;
    target.innerHTML = plans.map(function (p) { return planCard(p, cycle, {}); }).join('');
  }

  var teaser = document.getElementById('plansTeaser');
  var full = document.getElementById('plansFull');
  var plansData = null;

  function loadPlans() {
    return api('/api/plans').then(function (res) {
      if (!res.ok || !res.data || !res.data.plans) return null;
      plansData = res.data.plans;
      return plansData;
    }).catch(function () { return null; });
  }

  if (teaser || full) {
    var whoPromise = api('/api/me').then(function (r) {
      var u = r && r.data && r.data.user;
      userPlan = u ? u.plan : null;
    }).catch(function () { userPlan = null; });
    Promise.all([loadPlans(), whoPromise]).then(function (out) {
      var plans = out[0];
      if (!plans) return;
      paintPlans(teaser, plans, 'month');
      paintPlans(full, plans, currentCycle);
      bindPlanButtons();
    });
  }

  var currentCycle = 'month';
  var toggle = document.getElementById('cycleToggle');
  if (toggle) {
    toggle.addEventListener('click', function (ev) {
      var btn = ev.target.closest('button[data-cycle]');
      if (!btn) return;
      currentCycle = btn.getAttribute('data-cycle');
      var all = toggle.querySelectorAll('button[data-cycle]');
      for (var i = 0; i < all.length; i++) {
        all[i].classList.toggle('on', all[i] === btn);
      }
      if (plansData) {
        paintPlans(full, plansData, currentCycle);
        bindPlanButtons();
      }
    });
  }

  function bindPlanButtons() {
    var buttons = document.querySelectorAll('[data-plan]');
    for (var i = 0; i < buttons.length; i++) {
      if (buttons[i].dataset.bound === '1') continue;
      buttons[i].dataset.bound = '1';
      buttons[i].addEventListener('click', function (ev) {
        var planId = ev.currentTarget.getAttribute('data-plan');
        choosePlan(planId);
      });
    }
  }

  /* ---------- checkout (stubbed until a processor is connected) ---------- */
  function modal(title, text, actionLabel) {
    var scrim = document.getElementById('modalScrim');
    if (!scrim) {
      scrim = document.createElement('div');
      scrim.className = 'modal-scrim';
      scrim.id = 'modalScrim';
      scrim.innerHTML = '<div class="modal"><h3 id="modalTitle"></h3><p id="modalText"></p>' +
        '<div style="display:flex;gap:10px;justify-content:flex-end"><button class="btn btn-solid btn-sm" type="button" id="modalClose"></button></div></div>';
      document.body.appendChild(scrim);
      scrim.addEventListener('click', function (ev) {
        if (ev.target === scrim || ev.target.id === 'modalClose') scrim.classList.remove('open');
      });
    }
    document.getElementById('modalTitle').textContent = title;
    document.getElementById('modalText').textContent = text;
    document.getElementById('modalClose').textContent = actionLabel || 'סגירה';
    scrim.classList.add('open');
  }

  function toast(text) {
    var host = document.querySelector('.toast');
    if (!host) {
      host = document.createElement('div');
      host.className = 'toast';
      host.innerHTML = '<div></div>';
      document.body.appendChild(host);
    }
    host.firstChild.textContent = text;
    host.classList.add('show');
    setTimeout(function () { host.classList.remove('show'); }, 3600);
  }

  function choosePlan(planId) {
    if (userPlan) {
      var mine = rank(planId), current = rank(userPlan);
      if (mine <= current) return;
    }
    if (!planId || planId === 'free') {
      window.location.href = '/signup';
      return;
    }
    api('/api/me').then(function (res) {
      var user = res.data && res.data.user;
      if (!user) {
        window.location.href = '/signup?plan=' + encodeURIComponent(planId);
        return;
      }
      return api('/api/checkout', { method: 'POST', body: JSON.stringify({ plan: planId, cycle: currentCycle, promo: '' }) })
        .then(function (out) {
          if (out.ok) {
            modal('הבקשה נרשמה', 'חיבור התשלום עוד לא פעיל, אז לא חויבת בכלום. ברגע שהתשלום ייפתח נחזור אליך לאימייל של החשבון.', 'הבנתי');
          } else {
            modal('לא הצלחנו לרשום', (out.data && out.data.message) || 'נסו שוב בעוד רגע.', 'סגירה');
          }
        });
    }).catch(function () {
      modal('משהו נשבר', 'לא הצלחנו לדבר עם השרת. נסו לרענן את הדף.', 'סגירה');
    });
  }

  /* ---------- auth forms ---------- */
  var authForm = document.getElementById('authForm');
  if (authForm) {
    var mode = (window.location.pathname.indexOf('signup') !== -1 || authForm.getAttribute('data-mode') === 'signup') ? 'signup' : 'login';
    var errorBox = document.getElementById('formError');
    var submitBtn = document.getElementById('authSubmit');
    var params = new URLSearchParams(window.location.search);
    var next = params.get('next');
    var wantedPlan = params.get('plan');

    if (wantedPlan) {
      var note = document.getElementById('planNote');
      if (note) {
        note.textContent = 'בחרת את החבילה ' + wantedPlan + '. אחרי פתיחת החשבון תוכל להמשיך משם.';
        note.classList.remove('hidden');
      }
    }

    authForm.addEventListener('submit', function (ev) {
      ev.preventDefault();
      errorBox.classList.remove('show');
      var payload = {
        email: (document.getElementById('email') || {}).value || '',
        password: (document.getElementById('password') || {}).value || ''
      };
      if (mode === 'signup') payload.name = (document.getElementById('name') || {}).value || '';
      if (!payload.email || !payload.password) {
        errorBox.textContent = 'צריך למלא אימייל וסיסמה.';
        errorBox.classList.add('show');
        return;
      }
      submitBtn.disabled = true;
      var original = submitBtn.textContent;
      submitBtn.textContent = 'רק רגע...';
      api('/api/auth/' + mode, { method: 'POST', body: JSON.stringify(payload) })
        .then(function (res) {
          if (res.ok) {
            window.location.href = next || '/app';
            return;
          }
          errorBox.textContent = (res.data && res.data.message) || 'לא הצלחנו להשלים את הפעולה.';
          errorBox.classList.add('show');
          submitBtn.disabled = false;
          submitBtn.textContent = original;
        })
        .catch(function () {
          errorBox.textContent = 'אין חיבור לשרת. נסו שוב.';
          errorBox.classList.add('show');
          submitBtn.disabled = false;
          submitBtn.textContent = original;
        });
    });
  }

  /* ---------- nav account state ---------- */
  function paintNav(user) {
    var login = document.getElementById('navLogin');
    var primary = document.getElementById('navPrimary');
    if (!login || !primary) return;
    if (user) {
      login.textContent = 'הדף האישי';
      login.setAttribute('href', '/account');
      primary.textContent = 'לשיחה';
      primary.setAttribute('href', '/app');
    }
  }

  /* ---------- app page account blocks ---------- */
  function paintAppAccount(user, usage) {
    var slot = document.getElementById('acctSlot');
    if (slot) {
      if (user) {
        slot.innerHTML = '<a class="acct-chip" href="/account" title="הדף האישי">' +
          '<span class="acct-avatar">' + esc((user.name || '?').trim().charAt(0)) + '</span>' +
          '<span class="acct-name">' + esc(user.name) + '</span>' +
          '</a>';
      } else {
        slot.innerHTML = '<a class="acct-chip ghost" href="/login">התחברות</a>';
      }
    }
    var block = document.getElementById('drawerAccount');
    if (block) {
      if (user) {
        block.innerHTML = '' +
          '<div class="drawer-user">' +
            '<div class="drawer-avatar">' + esc((user.name || '?').trim().charAt(0)) + '</div>' +
            '<div class="drawer-meta">' +
              '<b>' + esc(user.name) + '</b>' +
              '<span>' + esc(user.email) + '</span>' +
            '</div>' +
            '<span class="tag-plan">' + esc(user.planName || 'חינם') + '</span>' +
          '</div>' +
          '<div class="drawer-usage">' +
            '<span>הודעות היום</span><span>' + Number(usage.used || 0) + ' מתוך ' + Number(usage.limit || 30) + '</span>' +
          '</div>' +
          '<div class="drawer-links">' +
            '<a href="/account">הדף האישי</a>' +
            '<a href="/plans">חבילות</a>' +
            '<button type="button" id="logoutBtn">התנתקות</button>' +
          '</div>';
      } else {
        block.innerHTML = '' +
          '<div class="drawer-guest">' +
            '<b>אורח</b>' +
            '<span>אפשר לפתוח חשבון חינם ולשמור את השיחות שלך.</span>' +
            '<div class="drawer-links">' +
              '<a href="/signup">פתיחת חשבון</a>' +
              '<a href="/login">התחברות</a>' +
              '<a href="/plans">חבילות</a>' +
            '</div>' +
          '</div>';
      }
      var out = document.getElementById('logoutBtn');
      if (out) {
        out.addEventListener('click', function () {
          api('/api/auth/logout', { method: 'POST' }).then(function () {
            window.location.href = '/';
          });
        });
      }
    }
  }

  /* ---------- account page ---------- */
  function paintAccountPage(user, usage, plan) {
    var root = document.getElementById('accountRoot');
    if (!root) return;
    if (!user) {
      root.innerHTML = '<div class="panel center" style="padding:44px 22px">' +
        '<h3 style="color:var(--fg);font-size:19px;margin-bottom:8px">אין חשבון מחובר</h3>' +
        '<p class="muted" style="margin-bottom:20px">פותחים חשבון חינם כדי לשמור שיחות, לעקוב אחרי המכסה ולשדרג.</p>' +
        '<div class="actions-row" style="justify-content:center"><a class="btn btn-solid" href="/signup">פתיחת חשבון</a>' +
        '<a class="btn btn-ghost" href="/login">התחברות</a></div></div>';
      return;
    }
    var pct = usage.limit ? Math.min(100, Math.round((usage.used / usage.limit) * 100)) : 0;
    var joined = user.created_at ? new Date(user.created_at).toLocaleDateString('he-IL') : '';
    root.innerHTML = '' +
      '<div class="acct-grid">' +
        '<div class="panel">' +
          '<h3>השימוש היום</h3>' +
          '<div class="big">' + Number(usage.used) + ' <span style="font-size:16px;color:var(--muted);font-weight:400">מתוך ' + Number(usage.limit) + ' הודעות</span></div>' +
          '<div class="meter"><i style="width:' + pct + '%"></i></div>' +
          '<div class="muted small">' + (usage.mode === 'credits' ? 'נשארו ' + Number(usage.percent) + '% מהיתרה היומית. המכסה מתאפסת ב23:59.' : 'נשארו ' + Number(usage.remaining) + ' הודעות היום. המכסה מתאפסת ב23:59.') + '</div>' +
          '<div class="actions-row">' +
            '<a class="btn btn-solid btn-sm" href="/app">לשיחה</a>' +
            '<a class="btn btn-ghost btn-sm" href="/plans">שדרוג החבילה</a>' +
          '</div>' +
        '</div>' +
        '<div class="panel">' +
          '<h3>פרטי החשבון</h3>' +
          '<div class="kv"><span>שם</span><span>' + esc(user.name) + '</span></div>' +
          '<div class="kv"><span>אימייל</span><span>' + esc(user.email) + '</span></div>' +
          '<div class="kv"><span>חבילה</span><span><span class="tag-plan">' + esc(plan.name) + '</span></span></div>' +
          '<div class="kv"><span>נפתח</span><span>' + esc(joined) + '</span></div>' +
          '<div class="actions-row"><button class="btn btn-ghost btn-sm" type="button" id="logoutBtn2">התנתקות</button></div>' +
        '</div>' +
      '</div>';
    var out = document.getElementById('logoutBtn2');
    if (out) {
      out.addEventListener('click', function () {
        api('/api/auth/logout', { method: 'POST' }).then(function () { window.location.href = '/'; });
      });
    }
  }

  /* ---------- boot ---------- */
  if (document.getElementById('acctSlot') || document.getElementById('drawerAccount') ||
      document.getElementById('accountRoot') || document.getElementById('navPrimary')) {
    api('/api/me').then(function (res) {
      var data = (res && res.data) || {};
      var user = data.user || null;
      var usage = data.usage || { used: 0, limit: 30, remaining: 30 };
      paintNav(user);
      paintAppAccount(user, usage);
      paintAccountPage(user, usage, data.plan || { name: 'חינם' });
    }).catch(function () {});
  }

  window.NovaxPage = { toast: toast, modal: modal, api: api };
})();
