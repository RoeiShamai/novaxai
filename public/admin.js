/* NovaxAI — admin control center. Talks only to /api/admin/* which is
   authorised server-side; this page is not protected by being hidden. */
(function () {
  'use strict';

  function api(path, options) {
    return fetch(path, Object.assign({ cache: 'no-store', headers: { 'Content-Type': 'application/json' } }, options || {}))
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, status: r.status, data: d }; }); });
  }

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function toast(text) {
    if (window.NovaxPage && window.NovaxPage.toast) return window.NovaxPage.toast(text);
  }

  var state = null;

  function paintStats(data) {
    var users = data.users || [];
    var todayMessages = users.reduce(function (n, u) { return n + Number(u.today || 0); }, 0);
    var activeEngines = (data.engines || []).filter(function (e) { return e.configured && e.on && e.remaining > 0; }).length;
    var stats = [
      { label: 'משתמשים', value: users.length },
      { label: 'הודעות היום', value: todayMessages },
      { label: 'מנועים פעילים', value: activeEngines + ' / ' + (data.engines || []).length },
      { label: 'קודי קופון', value: (data.promos || []).length }
    ];
    document.getElementById('stats').innerHTML = stats.map(function (s) {
      return '<div class="stat"><b>' + esc(s.value) + '</b><span>' + esc(s.label) + '</span></div>';
    }).join('');
  }

  function switchRow(key, label, on, note) {
    return '' +
      '<div class="row-item">' +
        '<div class="grow"><b>' + esc(label) + '</b>' + (note ? '<small>' + esc(note) + '</small>' : '') + '</div>' +
        '<span class="sw"><span>' + (on ? 'פעיל' : 'כבוי') + '</span>' +
        '<button type="button" class="' + (on ? 'on' : '') + '" data-switch="' + esc(key) + '" data-on="' + (on ? '1' : '0') + '"><i></i></button></span>' +
      '</div>';
  }

  function paintSwitches(data) {
    var html = '';
    html += switchRow('chat', 'הצ׳אט באתר', data.switches.chat, 'כיבוי עוצר תשובות לכל המשתמשים עד להפעלה מחדש');
    html += switchRow('signups', 'הרשמה', data.switches.signups, 'כיבוי חוסם פתיחת חשבונות חדשים');
    document.getElementById('switches').innerHTML = html;
  }

  function paintEngines(data) {
    document.getElementById('engines').innerHTML = (data.engines || []).map(function (e) {
      var note = e.configured
        ? 'נשארו היום ' + e.remaining + ' מתוך ' + e.limit + (e.cooling ? ' · בקירור' : '')
        : 'לא מוגדר בסביבה';
      return switchRow('engine_' + e.id, e.name, e.on, e.desc + ' · ' + note);
    }).join('');
  }

  function paintPromos(data) {
    var promos = data.promos || [];
    if (!promos.length) {
      document.getElementById('promos').innerHTML = '<p class="muted small">אין קודים עדיין.</p>';
      return;
    }
    document.getElementById('promos').innerHTML = promos.map(function (p) {
      return '' +
        '<div class="row-item">' +
          '<div class="grow"><b dir="ltr">' + esc(p.code) + '</b>' +
            '<small>' + Number(p.percent_off) + '% הנחה' +
            (p.plan ? ' · ' + esc(p.plan) : ' · כל החבילות') +
            ' · ' + Number(p.uses) + ' שימושים' + (Number(p.max_uses) ? ' מתוך ' + Number(p.max_uses) : '') + '</small></div>' +
          '<span class="pill ' + (p.active ? '' : 'off') + '">' + (p.active ? 'פעיל' : 'כבוי') + '</span>' +
          '<button class="btn btn-ghost mini" type="button" data-promo="' + esc(p.id) + '" data-active="' + (p.active ? '0' : '1') + '">' +
            (p.active ? 'כיבוי' : 'הפעלה') + '</button>' +
        '</div>';
    }).join('');
  }

  function paintUsers(data) {
    var users = data.users || [];
    var body = document.getElementById('users');
    if (!users.length) {
      body.innerHTML = '<tr><td colspan="7" class="muted">אין משתמשים עדיין.</td></tr>';
      return;
    }
    body.innerHTML = users.map(function (u) {
      var when = u.created_at ? new Date(u.created_at).toLocaleDateString('he-IL') : '';
      return '<tr>' +
        '<td>' + esc(u.id) + '</td>' +
        '<td>' + esc(u.name) + '</td>' +
        '<td dir="ltr">' + esc(u.email) + '</td>' +
        '<td>' + esc(u.plan) + '</td>' +
        '<td>' + Number(u.today || 0) + '</td>' +
        '<td>' + esc(when) + '</td>' +
        '<td style="white-space:nowrap">' +
          '<button class="btn btn-ghost mini" type="button" data-user="' + esc(u.id) + '" data-action="plan" data-plan="free">חינם</button> ' +
          '<button class="btn btn-ghost mini" type="button" data-user="' + esc(u.id) + '" data-action="plan" data-plan="plus">Plus</button> ' +
          '<button class="btn btn-ghost mini" type="button" data-user="' + esc(u.id) + '" data-action="plan" data-plan="pro">Pro</button> ' +
          '<button class="btn btn-ghost mini" type="button" data-user="' + esc(u.id) + '" data-action="reset">איפוס</button> ' +
          '<button class="btn btn-ghost mini" type="button" data-user="' + esc(u.id) + '" data-action="delete">מחיקה</button>' +
        '</td>' +
      '</tr>';
    }).join('');
  }

  function paint(data) {
    state = data;
    document.getElementById('whoami').textContent = data.admin;
    document.getElementById('storageNote').textContent = 'אחסון: ' + (data.storage === 'postgres' ? 'Postgres' : 'זיכרון');
    paintStats(data);
    paintSwitches(data);
    paintEngines(data);
    paintPromos(data);
    paintUsers(data);
  }

  function load() {
    api('/api/admin/overview').then(function (res) {
      if (!res.ok) {
        document.getElementById('stats').innerHTML = '<div class="stat"><b>403</b><span>אין הרשאה</span></div>';
        return;
      }
      paint(res.data);
    });
  }

  document.addEventListener('click', function (ev) {
    var sw = ev.target.closest ? ev.target.closest('[data-switch]') : null;
    if (sw) {
      var key = sw.getAttribute('data-switch');
      var next = sw.getAttribute('data-on') !== '1';
      sw.disabled = true;
      api('/api/admin/switch', { method: 'POST', body: JSON.stringify({ key: key, on: next }) })
        .then(function (res) {
          if (!res.ok) toast((res.data && res.data.message) || 'לא הצלחנו לשנות');
          load();
        });
      return;
    }

    var promo = ev.target.closest ? ev.target.closest('[data-promo]') : null;
    if (promo) {
      api('/api/admin/promos/toggle', {
        method: 'POST',
        body: JSON.stringify({ id: Number(promo.getAttribute('data-promo')), active: promo.getAttribute('data-active') === '1' })
      }).then(load);
      return;
    }

    var user = ev.target.closest ? ev.target.closest('[data-user]') : null;
    if (user) {
      var action = user.getAttribute('data-action');
      if (action === 'delete' && !window.confirm('למחוק את המשתמש? הפעולה לא ניתנת לביטול.')) return;
      api('/api/admin/user', {
        method: 'POST',
        body: JSON.stringify({
          id: Number(user.getAttribute('data-user')),
          action: action,
          plan: user.getAttribute('data-plan')
        })
      }).then(function (res) {
        if (!res.ok) toast((res.data && res.data.message) || 'הפעולה נכשלה');
        load();
      });
    }
  });

  var create = document.getElementById('promoCreate');
  if (create) {
    create.addEventListener('click', function () {
      var code = document.getElementById('promoCode').value.trim();
      var percent = Number(document.getElementById('promoPercent').value);
      var plan = document.getElementById('promoPlan').value;
      var max = Number(document.getElementById('promoMax').value) || 0;
      create.disabled = true;
      api('/api/admin/promos', { method: 'POST', body: JSON.stringify({ code: code, percentOff: percent, plan: plan, maxUses: max }) })
        .then(function (res) {
          create.disabled = false;
          if (!res.ok) { toast((res.data && res.data.message) || 'לא נוצר'); return; }
          document.getElementById('promoCode').value = '';
          document.getElementById('promoPercent').value = '';
          document.getElementById('promoMax').value = '';
          toast('הקוד נוצר');
          load();
        });
    });
  }

  load();
})();
