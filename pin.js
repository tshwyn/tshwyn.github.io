/* كارت «تغيير رمز الدخول» — يضيفه لشاشة الإعدادات من غير ما يلمس app.js */
(function () {
  function cardHtml() {
    return '<div class="card" id="pin-card">' +
      '<h2>تغيير رمز الدخول</h2>' +
      '<label>الرمز الحالي</label>' +
      '<input id="pin-old" type="password" inputmode="numeric" autocomplete="current-password">' +
      '<label>الرمز الجديد</label>' +
      '<input id="pin-new" type="password" inputmode="numeric" autocomplete="new-password">' +
      '<button class="btn" onclick="changePin()">تغيير الرمز</button>' +
      '<div class="hint">الرمز من ٤ إلى ١٢ رقم. بعد التغيير استخدم الرمز الجديد في الدخول.</div>' +
      '</div>';
  }

  window.changePin = function () {
    var o = document.getElementById('pin-old');
    var n = document.getElementById('pin-new');
    var oldPin = ((o && o.value) || '').trim();
    var newPin = ((n && n.value) || '').trim();
    if (!oldPin || !newPin) { toast('أدخل الرمز الحالي والرمز الجديد', true); return; }
    if (!/^[0-9]{4,12}$/.test(newPin)) { toast('الرمز الجديد لازم من ٤ إلى ١٢ رقم', true); return; }
    call('users.setpin', { oldPin: oldPin, newPin: newPin }).then(function () {
      if (o) o.value = '';
      if (n) n.value = '';
      toast('تم تغيير رمز الدخول');
    }).catch(function (e) { toast(e.message, true); });
  };

  function inject() {
    if (typeof S === 'undefined' || !S || S.screen !== 'settings') return;
    if (document.getElementById('pin-card')) return;
    var heads = [].slice.call(document.querySelectorAll('#app h2'));
    var usersHead = null;
    for (var i = 0; i < heads.length; i++) {
      if ((heads[i].textContent || '').indexOf('المستخدمون') >= 0) { usersHead = heads[i]; break; }
    }
    if (usersHead && usersHead.closest) {
      var card = usersHead.closest('.card');
      if (card && card.parentNode) { card.insertAdjacentHTML('beforebegin', cardHtml()); return; }
    }
    var host = document.querySelector('#app .app') || document.getElementById('app');
    if (host) host.insertAdjacentHTML('beforeend', cardHtml());
  }

  function start() {
    var app = document.getElementById('app');
    if (!app) return;
    new MutationObserver(inject).observe(app, { childList: true, subtree: true });
    inject();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
