/* ============================================================
 * واجهة تشوين مواد البناء — التطبيق كامل في ملف واحد
 * ============================================================ */

var S = { token: '', user: null, perms: [], d: {}, screen: 'home', params: {}, loaded: false };
var Sale = { lines: [], transportMode: 'بدون نقل', charge: '', cost: '', carrier: '', vehicle: '' };
var Purchase = { lines: [], transportCost: '', transportBearer: 'التشوين' };
var Busy = false;

/* ---------- أدوات ---------- */
function esc(v) {
  return String(v === undefined || v === null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function num(v) { var n = Number(String(v === undefined || v === null ? '' : v).replace(/,/g, '')); return isFinite(n) ? n : 0; }
function fmt(n) {
  var v = Math.round((num(n) + Number.EPSILON) * 100) / 100;
  return v.toLocaleString('en-US', { maximumFractionDigits: 2 });
}
function q4(n) { return Math.round((num(n) + Number.EPSILON) * 10000) / 10000; }
function cur() { return (S.d.settings && S.d.settings['العملة']) || 'ج.م'; }
function money(n) { return fmt(n) + ' ' + cur(); }

function toast(msg, isErr) {
  var t = document.getElementById('toast');
  t.textContent = msg;
  t.className = 'toast show' + (isErr ? ' error' : '');
  clearTimeout(t._tm);
  t._tm = setTimeout(function () { t.className = 'toast'; }, isErr ? 4200 : 2400);
}

function openModal(html) {
  document.getElementById('modal').innerHTML = html;
  document.getElementById('modal').className = 'modal show';
  document.getElementById('overlay').className = 'overlay show';
}
function closeModal() {
  document.getElementById('modal').className = 'modal';
  document.getElementById('overlay').className = 'overlay';
}

/* ---------- الاتصال بالخادم ---------- */
/* عنوان الواجهة البرمجية: يُضبط في config.js على GitHub Pages، ويبقى فارغًا داخل Apps Script */
var API_URL = String(window.DEPOT_API_URL || '').trim();

function handleResponse(res, resolve, reject) {
  if (!res || typeof res.ok === 'undefined') return reject(new Error('رد غير متوقع من الخادم'));
  if (!res.ok) {
    if (res.code === 'AUTH' || res.code === 'LOCKED') {
      S.token = '';
      try { localStorage.removeItem('depot_token'); } catch (e) {}
      S.screen = 'login';
      render();
    }
    return reject(new Error(res.error || 'خطأ غير معروف'));
  }
  resolve(res.data);
}

/* بديل يعمل من أي موقع بدون CORS: نداء JSONP */
function jsonpCall(body, resolve, reject) {
  var cb = 'depotCb' + Date.now() + Math.floor(Math.random() * 100000);
  var script = document.createElement('script');
  var done = false;
  var timer = setTimeout(function () { finish(new Error('انتهت مهلة الاتصال')); }, 60000);
  function finish(err, data) {
    if (done) return;
    done = true;
    clearTimeout(timer);
    try { delete window[cb]; } catch (e) { window[cb] = undefined; }
    if (script.parentNode) script.parentNode.removeChild(script);
    if (err) reject(err); else resolve(data);
  }
  window[cb] = function (res) {
    if (!res || typeof res.ok === 'undefined') return finish(new Error('رد غير متوقع من الخادم'));
    if (!res.ok) {
      if (res.code === 'AUTH' || res.code === 'LOCKED') {
        S.token = '';
        try { localStorage.removeItem('depot_token'); } catch (e) {}
        S.screen = 'login';
        render();
      }
      return finish(new Error(res.error || 'خطأ غير معروف'));
    }
    finish(null, res.data);
  };
  script.onerror = function () { finish(new Error('تعذر الاتصال بالخادم')); };
  var qs = '?callback=' + encodeURIComponent(cb);
  for (var k in body) {
    if (body[k] === undefined || body[k] === null) continue;
    var v = (typeof body[k] === 'object') ? JSON.stringify(body[k]) : body[k];
    qs += '&' + encodeURIComponent(k) + '=' + encodeURIComponent(v);
  }
  script.src = API_URL + qs;
  document.body.appendChild(script);
}

function callRaw(action, payload) {
  return new Promise(function (resolve, reject) {
    var body = { token: S.token };
    if (payload) for (var k in payload) body[k] = payload[k];
    if (!API_URL) {
      google.script.run
        .withSuccessHandler(function (res) { handleResponse(res, resolve, reject); })
        .withFailureHandler(function (err) { reject(new Error(err && err.message ? err.message : 'تعذر الاتصال')); })
        .api(action, body);
      return;
    }
    body.action = action;
    fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body), redirect: 'follow' })
      .then(function (r) { return r.text(); })
      .then(function (t) {
        var res = null;
        try { res = JSON.parse(t); } catch (e) { res = null; }
        if (!res) return jsonpCall(body, resolve, reject);
        handleResponse(res, resolve, reject);
      })
      .catch(function () { jsonpCall(body, resolve, reject); });
  });
}

/* ---------- كاش محلي: الشاشة تفتح فورًا من آخر نسخة محفوظة ---------- */
var CACHE_NS = 'depot_c_';
var STALE_MS = 5 * 60 * 1000;
var S_LAST = 0;        /* وقت آخر بيانات جاية من السيرفر */
var S_PENDING = false; /* في تحديث جديد لسه ما اتعرضش */

/* أوامر قراءة بس — أي أمر تاني بيعتبر كتابة ويلغي الكاش */
var READ_ACTIONS = {
  'bootstrap': 1, 'sales.list': 1, 'sales.print': 1, 'sales.scheduled': 1, 'stock.moves': 1, 'cash.statement': 1,
  'users.list': 1, 'purchases.list': 1, 'customers.openInvoices': 1, 'items.usage': 1,
  'suppliers.usage': 1, 'customers.statement': 1, 'suppliers.statement': 1,
  'reports.pl': 1, 'reports.byItem': 1, 'reports.byInvoice': 1, 'reports.balances': 1,
  'reports.timeline': 1, 'reports.transport': 1, 'reports.expenses': 1, 'reports.audit': 1
};

function cKey(action, payload) {
  var parts = [];
  var o = payload || {};
  Object.keys(o).sort().forEach(function (k) { parts.push(k + '=' + String(o[k])); });
  return CACHE_NS + action + '|' + parts.join('&');
}
function cGet(key) {
  try {
    var raw = localStorage.getItem(key);
    if (!raw) return null;
    var o = JSON.parse(raw);
    if (!o || typeof o.t !== 'number') return null;
    return o;
  } catch (e) { return null; }
}
function cSet(key, data) {
  try {
    var raw = JSON.stringify({ t: Date.now(), d: data });
    if (raw.length > 3500000) return;
    localStorage.setItem(key, raw);
  } catch (e) { /* الكاش ممتلئ — بنكمل عادي */ }
}
function cClear() {
  try {
    var ks = [];
    for (var i = 0; i < localStorage.length; i++) {
      var k = localStorage.key(i);
      if (k && k.indexOf(CACHE_NS) === 0) ks.push(k);
    }
    for (var j = 0; j < ks.length; j++) localStorage.removeItem(ks[j]);
  } catch (e) {}
  S_PENDING = false;
}
function cAge() { return S_LAST ? (Date.now() - S_LAST) : -1; }

function call(action, payload) {
  return callRaw(action, payload).then(function (d) {
    /* أي كتابة تلغي الكاش فورًا: أول قراءة بعدها تروح للسيرفر */
    if (!READ_ACTIONS[action]) cClear();
    return d;
  });
}

/* قراءة: بتعرض المحفوظ فورًا، وبتجيب الجديد في الخلفية وتعرضه لو اتغيّر */
function cachedCall(action, payload, apply, onErr) {
  var key = cKey(action, payload);
  var c = cGet(key);
  var shown = false;
  if (c) {
    shown = true;
    try { apply(c.d); } catch (e) {}
  }
  call(action, payload).then(function (d) {
    cSet(key, d);
    S_LAST = Date.now();
    var changed = !shown || JSON.stringify(d) !== JSON.stringify(c.d);
    if (changed) {
      try { apply(d); } catch (e) {}
      S_PENDING = false;
    }
    stampRender();
  }).catch(function (e) {
    if (shown && S.token) toast('مفيش نت — بتعرض آخر نسخة محفوظة', true);
    else if (onErr) onErr(e);
    else toast(e.message, true);
  });
}

/* ---------- شريط آخر تحديث ---------- */
function clockTime(ts) {
  var d = new Date(ts), h = d.getHours(), m = d.getMinutes();
  var ap = h < 12 ? 'ص' : 'م', hh = h % 12;
  if (!hh) hh = 12;
  return hh + ':' + (m < 10 ? '0' + m : m) + ' ' + ap;
}
function stampBar() {
  var age = cAge(), cls = 'stamp', txt;
  if (age < 0) {
    txt = 'لسه بيجيب البيانات من السيرفر…';
  } else if (S_PENDING) {
    txt = 'في تحديث جديد — اضغط ↻ لعرضه';
    cls += ' pend';
  } else if (age > STALE_MS) {
    txt = 'البيانات ممكن تكون قديمة — آخر تحديث ' + clockTime(S_LAST) + ' (بحدّث…)';
    cls += ' stale';
  } else {
    txt = 'آخر تحديث ' + clockTime(S_LAST);
  }
  return '<div class="' + cls + '" id="stamp-bar"><span>' + esc(txt) + '</span>' +
    '<button type="button" onclick="refreshNow()">تحديث</button></div>';
}
function stampRender() {
  var el = document.getElementById('stamp-bar');
  if (!el || !el.parentNode) return;
  var t = document.createElement('div');
  t.innerHTML = stampBar();
  el.parentNode.replaceChild(t.firstChild, el);
}
var FORM_SCREENS = { sale: 1, purchase: 1, receipt: 1, payment: 1, expense: 1, invoiceEdit: 1, retail: 1 };
function safeToRerender() {
  if (FORM_SCREENS[S.screen]) return false;
  if (document.querySelector('#modal.show')) return false;
  var a = document.activeElement;
  if (a && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)) return false;
  if ((Sale.lines && Sale.lines.length) || (Purchase.lines && Purchase.lines.length)) return false;
  return true;
}
function refreshNow() {
  var el = document.getElementById('stamp-bar');
  if (el) { el.className = 'stamp busy'; el.innerHTML = '<span>بحدّث…</span>'; }
  loadAll().catch(function (e) { toast(e.message, true); stampRender(); });
}
function autoRefresh() {
  if (!S.token || !S.loaded) return;
  if (cAge() > STALE_MS) loadAll().catch(function () {});
  else stampRender();
}

/* ---------- أيقونات SVG ---------- */
var ICONS = {
  home: '<path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  sale: '<path d="M6 2h12v20l-3-2-3 2-3-2-3 2z"/><path d="M9 7h6M9 11h6M9 15h3"/>',
  calc: '<rect x="5" y="2.5" width="14" height="19" rx="2"/><path d="M8 6.5h8"/><path d="M8.5 11h.01M12 11h.01M15.5 11h.01M8.5 14.5h.01M12 14.5h.01M15.5 14.5h.01M8.5 18h.01M12 18h.01M15.5 18h.01"/>',
  purchase: '<path d="M3 7l9-4 9 4v10l-9 4-9-4z"/><path d="M12 3v8M8.5 8L12 11.5 15.5 8"/>',
  receipt: '<path d="M2 7h13v10H2z"/><path d="M15 10h4l3 3v4h-7z"/><circle cx="6" cy="19" r="1.6"/><circle cx="17.5" cy="19" r="1.6"/>',
  payment: '<path d="M3 10l9-6 9 6"/><path d="M5 10v8M9.5 10v8M14.5 10v8M19 10v8"/><path d="M3 21h18"/>',
  expense: '<rect x="4" y="2" width="16" height="20" rx="2"/><path d="M8 7h8M8 12h2M12 12h2M16 12h0M8 16h2M12 16h2M16 16h0"/>',
  stock: '<path d="M3 7l9-4 9 4v10l-9 4-9-4z"/><path d="M3 7l9 4 9-4M12 11v10"/>',
  customers: '<circle cx="9" cy="8" r="3.2"/><path d="M2.5 20c0-3.3 2.9-5.5 6.5-5.5s6.5 2.2 6.5 5.5"/><path d="M16 5.5a3 3 0 0 1 0 5.6M17.5 20c0-2.2-.8-3.9-2-5"/>',
  suppliers: '<path d="M1.5 6.5h12v9h-12z"/><path d="M13.5 10h3.5l3 3v2.5h-6.5z"/><circle cx="5" cy="18" r="1.7"/><circle cx="17" cy="18" r="1.7"/>',
  cash: '<path d="M3 6h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M19 10h3v6h-3"/><circle cx="11" cy="12.5" r="2.2"/>',
  reports: '<path d="M4 20V11M10 20V4M16 20v-6"/><path d="M2 20h20"/>',
  items: '<path d="M3 12l9-9h7v7l-9 9z"/><circle cx="16" cy="8" r="1.4"/>',
  settings: '<circle cx="12" cy="12" r="3.2"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9L17 7M7 17l-2.1 2.1"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>'
};
function ico(name, size) {
  var p = ICONS[name] || '';
  return '<svg viewBox="0 0 24 24" width="' + (size || 22) + '" height="' + (size || 22) +
    '" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">' + p + '</svg>';
}

/* ---------- التوجيه ---------- */
function go(screen, params) {
  S.screen = screen;
  S.params = params || {};
  window.scrollTo(0, 0);
  render();
}

var TITLES = {
  home: 'الرئيسية', sale: 'بيع جديد', purchase: 'شراء جديد', receipt: 'تحصيل من عميل',
  payment: 'سداد لمورد', expense: 'مصروف جديد', stock: 'المخزون', items: 'الأصناف',
  customers: 'العملاء', customer: 'كشف حساب عميل', suppliers: 'الموردون',
  supplier: 'كشف حساب مورد', cash: 'الخزينة والبنوك', reports: 'التقارير',
  settings: 'الإعدادات', invoice: 'فاتورة', stockmove: 'حركة مخزنية', calc: 'الحاسبة',
  cashier: 'الكاشير', retail: 'بيع قطاعي بالكيلو', invoices: 'الفواتير', scheduled: 'أوردرات مجدولة'
};

function tabbar() {
  var items = [
    { k: 'home', i: 'home', t: 'الرئيسية' },
    { k: 'sale', i: 'sale', t: 'بيع' },
    { k: 'purchase', i: 'purchase', t: 'شراء' },
    { k: 'stock', i: 'stock', t: 'المخزون' },
    { k: 'calc', i: 'calc', t: 'حاسبة' },
    { k: 'reports', i: 'reports', t: 'التقارير' }
  ];
  var h = '<div class="tabbar">';
  for (var i = 0; i < items.length; i++) {
    var a = items[i];
    h += '<button class="' + (S.screen === a.k ? 'active' : '') + '" onclick="go(\'' + a.k + '\')">' +
      '<span class="ico">' + ico(a.i, 20) + '</span><span>' + a.t + '</span></button>';
  }
  return h + '</div>';
}

function userLabel() {
  var u = S.user || {};
  var nm = String(u.name || u.code || '').trim();
  var rl = String(u.role || '').trim();
  if (!nm) return rl;
  if (!rl || rl === nm) return nm;
  return nm + ' — ' + rl;
}

var AVATAR_SRC = 'avatar.jpg';

function avatarImg(cls, alt) {
  return '<img class="' + cls + '" src="' + AVATAR_SRC + '" alt="' + esc(alt || 'صورة التشوين') + '" loading="lazy" ' +
    'onerror="this.style.display=\'none\'">';
}

function topbar(title) {
  var name = (S.d.settings && S.d.settings['اسم التشوين']) || 'تشوين مواد البناء';
  return '<div class="topbar">' + avatarImg('top-avatar', name) + '<div class="grow"><h1>' + esc(title || TITLES[S.screen] || name) +
    '</h1><div class="sub">' + esc(userLabel() || name) + '</div></div>' +
    '<button onclick="logout()">خروج</button></div>';
}

function render() {
  var app = document.getElementById('app');
  if (!S.token) { app.innerHTML = screenLogin(); return; }
  if (!S.loaded) { app.innerHTML = '<div class="loading">جارٍ تحميل البيانات…</div>'; return; }
  var body = '';
  try {
    body = SCREENS[S.screen] ? SCREENS[S.screen]() : '<div class="card">شاشة غير معروفة</div>';
  } catch (e) {
    body = '<div class="card">خطأ في العرض: ' + esc(e.message) + '</div>';
  }
  app.innerHTML = topbar() + stampBar() + body + tabbar();
}

function logout() {
  call('logout', {}).catch(function () {});
  S.token = ''; S.user = null; S.loaded = false; S_LAST = 0; S_PENDING = false;
  localStorage.removeItem('depot_token');
  try { cClear(); } catch (e) {}
  render();
}

/* ---------- الدخول ---------- */
function screenLogin() {
  return '<div class="login-brand">' + avatarImg('brand-avatar', 'صورة التشوين') + '</div>' +
    '<div class="topbar"><div class="grow"><h1>إدارة التشوين</h1>' +
    '<div class="sub">تسجيل الدخول</div></div></div>' +
    '<div class="card"><label>كود المستخدم</label>' +
    '<input id="lg-code" value="U-0001" autocomplete="username">' +
    '<label>رمز الدخول</label><input id="lg-pin" type="password" inputmode="numeric" autocomplete="current-password">' +
    '<button class="btn" onclick="doLogin()">دخول</button>' +
    '<div class="hint">الحساب الافتراضي U-0001 — غيّر رمز الدخول من الإعدادات بعد أول دخول.</div></div>';
}

function doLogin() {
  var code = document.getElementById('lg-code').value.trim();
  var pin = document.getElementById('lg-pin').value.trim();
  if (!code || !pin) return toast('أدخل الكود ورمز الدخول', true);
  call('login', { code: code, pin: pin }).then(function (res) {
    S.token = res.token;
    S.user = res.user;
    localStorage.setItem('depot_token', res.token);
    try { cClear(); } catch (e) {}
    return loadAll();
  }).catch(function (e) { toast(e.message, true); });
}

function loadAll() {
  var key = cKey('bootstrap', {});
  var c = cGet(key);
  if (c && !S.loaded && c.d) {
    /* فتح فوري من آخر نسخة محفوظة، وبعدها تحديث في الخلفية */
    S.d = c.d;
    S.perms = c.d.perms || [];
    S.user = c.d.user;
    S.loaded = true;
    S_LAST = c.t;
    render();
    try { window.__depotDataAt = Math.round(performance.now()); } catch (e) {}
  }
  var was = S.loaded ? JSON.stringify(S.d) : '';
  return call('bootstrap', {}).then(function (d) {
    var changed = !was || JSON.stringify(d) !== was;
    S.d = d;
    S.perms = d.perms || [];
    S.user = d.user;
    S.loaded = true;
    S_LAST = Date.now();
    cSet(key, d);
    if (!changed) { S_PENDING = false; stampRender(); return d; }
    if (was && !safeToRerender()) { S_PENDING = true; stampRender(); return d; }
    S_PENDING = false;
    render();
    try { window.__depotDataAt = Math.round(performance.now()); } catch (e) {}
    return d;
  });
}

function can(p) {
  if (!S.perms) return false;
  if (S.perms.indexOf('*') >= 0) return true;
  if (S.perms.indexOf(p) >= 0) return true;
  var head = p.split('.')[0];
  return S.perms.indexOf(head + '.all') >= 0;
}

/* ---------- الرئيسية ---------- */
function screenHome() {
  var d = S.d.dashboard || {};
  var sch = S.d.scheduled || {};
  var h = '';
  if (sch.late || sch.today || sch.tomorrow) {
    h += '<div class="card" style="background:#fff4e5;border:1px solid #f0c36d"><h2>تسليمات مستحقة</h2>' +
      '<div class="kpis">' +
      (sch.late ? kpi('متأخرة', String(sch.late), 'bad') : '') +
      kpi('النهاردة', String(sch.today || 0), 'warn') + kpi('بكرة', String(sch.tomorrow || 0)) + '</div>' +
      '<button class="btn secondary" onclick="go(\'scheduled\')">افتح الأوردرات المجدولة</button></div>';
  }
  h += '<div class="grid">';
  h += tile('cashier', 'sale', 'الكاشير', true);
  h += tile('retail', 'items', 'بيع قطاعي (كيلو)');
  h += tile('sale', 'sale', 'بيع جديد');
  h += tile('invoices', 'receipt', 'الفواتير');
  h += tile('scheduled', 'receipt', 'أوردرات مجدولة');
  h += tile('purchase', 'purchase', 'شراء جديد');
  h += tile('receipt', 'receipt', 'تحصيل من عميل');
  h += tile('payment', 'payment', 'سداد لمورد');
  h += tile('expense', 'expense', 'مصروف جديد');
  h += tile('stock', 'stock', 'المخزون');
  h += tile('customers', 'customers', 'العملاء');
  h += tile('suppliers', 'suppliers', 'الموردون');
  h += tile('cash', 'cash', 'الخزينة');
  h += tile('reports', 'reports', 'التقارير');
  h += tile('items', 'items', 'الأصناف');
  h += tile('settings', 'settings', 'الإعدادات');
  h += '</div>';

  h += '<div class="card"><h2>مؤشرات اليوم (' + esc(d.period ? d.period.from : '') + ')</h2><div class="kpis">' +
    kpi('مبيعات اليوم', money(d.salesToday)) +
    kpi('مشتريات اليوم', money(d.purchasesToday)) +
    kpi('ربح اليوم التقديري', money(d.profitToday), d.profitToday >= 0 ? 'good' : 'bad') +
    kpi('المصروفات', money(d.expensesToday), 'warn') +
    kpi('المقبوضات', money(d.receiptsToday), 'good') +
    kpi('المدفوعات', money(d.paymentsToday), 'bad') +
    kpi('قيمة المخزون', money(d.stockValue)) +
    kpi('رصيد الخزينة', money(d.cashBalance), 'good') +
    kpi('ديون العملاء', money(d.customerDebt), 'warn') +
    kpi('مستحقات الموردين', money(d.supplierDue), 'bad') +
    '</div></div>';

  h += '<div class="card"><h2>آخر الفواتير</h2>' + (d.recentInvoices && d.recentInvoices.length ?
    '<div class="scroll-x"><table><tr><th>الفاتورة</th><th>التاريخ</th><th>العميل</th><th>الإجمالي</th></tr>' +
    d.recentInvoices.map(function (s) {
      return '<tr onclick="openInvoice(\'' + esc(s['رقم الفاتورة']) + '\')"><td>' + esc(s['رقم الفاتورة']) +
        '</td><td>' + esc(s['التاريخ']) + '</td><td>' + esc(s['العميل']) + '</td><td class="num">' +
        fmt(s['إجمالي الفاتورة']) + '</td></tr>';
    }).join('') + '</table></div>' : '<div class="empty">لا فواتير بعد</div>') + '</div>';

  if (d.lowStock && d.lowStock.length) {
    h += '<div class="card"><h2>أصناف منخفضة</h2><table><tr><th>الصنف</th><th>الرصيد</th><th>حد التنبيه</th></tr>' +
      d.lowStock.map(function (i) {
        return '<tr><td>' + esc(i.name) + '</td><td class="num">' + esc(i.display || (fmt(i.balance) + ' ' + i.unit)) +
          '</td><td class="num">' + fmt(i.minQty) + '</td></tr>';
      }).join('') + '</table></div>';
  }
  return h;
}

function tile(screen, iconName, label, primary) {
  return '<div class="tile' + (primary ? ' primary' : '') + '" onclick="go(\'' + screen + '\')">' +
    '<span class="ico">' + ico(iconName, 26) + '</span><span>' + label + '</span></div>';
}
function kpi(k, v, cls) {
  return '<div class="kpi ' + (cls || '') + '"><div class="k">' + esc(k) + '</div><div class="v">' + esc(v) + '</div></div>';
}

/* ---------- طباعة فاتورة ---------- */
function openInvoice(no) {
  cachedCall('sales.print', { invoice: no }, function (data) {
    go('invoice', { data: data });
  }, function (e) { toast(e.message, true); });
}

function fmtDue(v) {
  var s = String(v || '');
  if (!s) return '';
  var d = s.slice(0, 10), t = s.length > 10 ? s.slice(11, 16) : '';
  return d + (t ? ' الساعة ' + t : '');
}

function openNotDelivered(no) {
  openModal('<h2 style="color:#8a5a00">لم يتم التسليم — ' + esc(no) + '</h2>' +
    '<div class="hint">هيتم: رجوع كل كميات الفاتورة للمخزون، ورد الفلوس اللي اتحصلت فعلًا للعميل من الخزينة، ويرجع رصيد العميل زي ما كان. ' +
    'الفاتورة هتفضل في السجل بحالة «لم يتم التسليم» — مش هتتمسح.</div>' +
    '<button class="btn" style="background:#8a5a00" onclick="doNotDelivered(\'' + esc(no) + '\')">أيوه، لم يتم التسليم</button>' +
    '<button class="btn ghost" onclick="closeModal()">رجوع</button>');
}

function doNotDelivered(no) {
  call('sales.notDelivered', { invoice: no }).then(function (r) {
    closeModal();
    toast('الفاتورة ' + no + ': رجع المخزون ورد مبلغ ' + fmt(r.refunded));
    return loadAll();
  }).then(function () { go('invoices'); }).catch(function (e) { toast(e.message, true); });
}

function markDelivered(no) {
  openModal('<h2>تأكيد التسليم</h2>' +
    '<div class="hint">الفاتورة ' + esc(no) + ' هتتحول لأوردر متسلم النهاردة وتخرج من قائمة الأوردرات المجدولة.</div>' +
    '<button class="btn" onclick="doMarkDelivered(\'' + esc(no) + '\')">أيوه، اتسلم</button>' +
    '<button class="btn ghost" onclick="closeModal()">رجوع</button>');
}

function doMarkDelivered(no) {
  call('sales.deliver', { invoice: no }).then(function () {
    closeModal();
    toast('الأوردر ' + no + ' اتسلم');
    return loadAll();
  }).then(function () { go('scheduled'); }).catch(function (e) { toast(e.message, true); });
}

function screenScheduled() {
  var h = '<div class="card"><h2>أوردرات مجدولة</h2>' +
    '<div class="hint">كل الأوردرات اللي لسه ما اتسلمتش، مرتبة بميعاد التسليم. المتأخر بالأحمر.</div>' +
    '<div id="sd-box" class="empty">جارٍ التحميل…</div></div>';
  setTimeout(loadScheduled, 0);
  return h;
}

function loadScheduled() {
  cachedCall('sales.scheduled', {}, function (rows) {
    var box = document.getElementById('sd-box');
    if (!box) return;
    rows = rows || [];
    var late = rows.filter(function (r) { return r.overdue; }).length;
    var val = rows.reduce(function (a, r) { return a + num(r.total); }, 0);
    var h = '<div class="kpis">' + kpi('أوردرات مفتوحة', String(rows.length)) +
      (late ? kpi('متأخرة', String(late), 'bad') : '') + kpi('قيمة الأوردرات', money(val)) + '</div>';
    if (!rows.length) { box.className = ''; box.innerHTML = h + '<div class="empty">مفيش أوردرات مجدولة</div>'; return; }
    h += '<div class="scroll-x"><table><tr><th>الفاتورة</th><th>ميعاد التسليم</th><th>العميل</th>' +
      '<th>الإجمالي</th><th>المتبقي</th><th></th></tr>' +
      rows.map(function (r) {
        var when = esc(r.due) + (r.dueTime ? ' ' + esc(r.dueTime) : '');
        var lbl = r.overdue ? '<div class="small" style="color:#b00020">متأخر ' + Math.abs(r.daysLeft) + ' يوم</div>'
          : (r.daysLeft === 0 ? '<div class="small" style="color:#8a5a00">النهاردة</div>'
          : (r.daysLeft === 1 ? '<div class="small">بكرة</div>' : '<div class="small">بعد ' + r.daysLeft + ' يوم</div>'));
        return '<tr' + (r.overdue ? ' style="background:#fde8e8"' : '') + '>' +
          '<td onclick="openInvoice(\'' + esc(r.invoice) + '\')">' + esc(r.invoice) + '</td>' +
          '<td>' + when + lbl + '</td>' +
          '<td>' + esc(r.customerName) + (r.phone ? '<div class="small" dir="ltr">' + esc(r.phone) + '</div>' : '') + '</td>' +
          '<td class="num">' + fmt(r.total) + '</td><td class="num">' + fmt(r.remaining) + '</td>' +
          '<td><button class="btn secondary" style="font-size:11px;padding:4px 8px" onclick="markDelivered(\'' + esc(r.invoice) + '\')">تم التسليم</button>' +
          '<button class="btn ghost" style="font-size:11px;padding:4px 8px;margin-top:4px" onclick="openNotDelivered(\'' + esc(r.invoice) + '\')">لم يتم</button></td></tr>';
      }).join('') + '</table></div>';
    box.className = '';
    box.innerHTML = h;
  }, function (e) {
    var b = document.getElementById('sd-box');
    if (b) { b.className = ''; b.innerHTML = '<div class="hint">' + esc(e.message) + '</div>'; }
  });
}

function openInvoiceCancel(no) {
  openModal('<h2>إلغاء الفاتورة ' + esc(no) + '</h2>' +
    '<div class="hint">الفاتورة هتفضل في السجل بحالة «ملغاة»، والمخزون والخزينة ورصيد العميل هيرجعوا زي ما كانوا قبلها. ده الخيار الآمن لو عايز تحتفظ بالأثر.</div>' +
    '<button class="btn" onclick="doInvoiceCancel(\'' + esc(no) + '\')">تأكيد الإلغاء</button>' +
    '<button class="btn ghost" onclick="closeModal()">رجوع</button>');
}

function doInvoiceCancel(no) {
  call('sales.cancel', { invoice: no }).then(function () {
    closeModal();
    toast('الفاتورة ' + no + ' اتلغت');
    return loadAll();
  }).then(function () { openInvoice(no); }).catch(function (e) { toast(e.message, true); });
}

function openInvoiceDelete(no) {
  openModal('<h2 style="color:#b00020">حذف الفاتورة ' + esc(no) + ' نهائيًا</h2>' +
    '<div class="hint">هيتم مسح الفاتورة وبنودها، والكميات ترجع للمخزون، وتتشال قيود الخزينة والمصروفات المرتبطة بيها، ويرجع رصيد العميل زي ما كان قبلها. الحذف مايترجعش.</div>' +
    '<div class="hint">لو فيه تحصيل مسجل على الفاتورة، لازم تحذفه الأول من كشف حساب العميل — أو تستخدم «إلغاء» بدل الحذف.</div>' +
    '<button class="btn" style="background:#b00020" onclick="doInvoiceDelete(\'' + esc(no) + '\')">أيوه، احذف نهائي</button>' +
    '<button class="btn ghost" onclick="closeModal()">رجوع</button>');
}

function doInvoiceDelete(no) {
  call('sales.delete', { invoice: no }).then(function () {
    closeModal();
    toast('الفاتورة ' + no + ' اتحذفت');
    return loadAll();
  }).then(function () { go('invoices'); }).catch(function (e) { toast(e.message, true); });
}

function deleteReceipt(id, code) {
  openModal('<h2>حذف التحصيل</h2>' +
    '<div class="hint">هيتشال التحصيل وقيد الخزينة المرتبط بيه، ويرجع رصيد العميل زي ما كان قبله.</div>' +
    '<button class="btn" style="background:#b00020" onclick="doDeleteReceipt(\'' + esc(id) + '\',\'' + esc(code) + '\')">أيوه، احذفه</button>' +
    '<button class="btn ghost" onclick="closeModal()">رجوع</button>');
}

function doDeleteReceipt(id, code) {
  call('receipts.delete', { id: id }).then(function () {
    closeModal();
    toast('التحصيل اتحذف');
    return loadAll();
  }).then(function () { go('customer', { code: code }); }).catch(function (e) { toast(e.message, true); });
}

function screenInvoice() {
  var data = S.params.data;
  if (!data) return '<div class="card">لا توجد فاتورة</div>';
  var inv = data.invoice, lines = data.lines, st = data.settings || {};
  var h = '<div class="card"><h2>' + esc(st['اسم التشوين'] || 'تشوين مواد البناء') + '</h2>' +
    (st['رقم تليفون المحل'] ? '<div class="small" dir="ltr">' + esc(st['رقم تليفون المحل']) + '</div>' : '') +
    '<div class="small">فاتورة بيع رقم ' + esc(inv['رقم الفاتورة']) + ' — ' + esc(String(inv['التاريخ']).slice(0, 10)) +
      (inv['الحالة'] === 'لم يتم التسليم' ? ' — <b style="color:#8a5a00">لم يتم التسليم (البضاعة رجعت والفلوس ردّت)</b>' : '') +
      (inv['الحالة'] === 'ملغاة' ? ' — <b style="color:#b00020">ملغاة</b>' : '') + '</div>' +
    '<div class="small">العميل: ' + (data.customer ? esc(data.customer['الاسم']) : 'نقدي') +
      (data.customer && data.customer['الهاتف'] ? ' — تليفون: <span dir="ltr">' + esc(data.customer['الهاتف']) + '</span>' : '') +
      (data.customer ? ' <span style="opacity:.55">(' + esc(inv['العميل']) + ')</span>' : '') + '</div>' +
    (inv['ميعاد التسليم'] ? '<div class="small">التسليم: ' + esc(String(inv['ميعاد التسليم']).slice(0, 10)) +
      (inv['وقت التسليم'] ? ' الساعة ' + esc(inv['وقت التسليم']) : '') + ' — ' +
      (inv['حالة التسليم'] === 'تم التسليم' ? 'تم التسليم ' + esc(String(inv['تاريخ التسليم الفعلي'] || '').slice(0, 10)) : '<b style="color:#8a5a00">لسه ما اتسلمش</b>') + '</div>' : '') +
    '<div class="scroll-x" style="margin-top:10px"><table><tr><th>الصنف</th><th>الكمية</th><th>الوحدة</th>' +
    '<th>السعر</th><th>الإجمالي</th></tr>' +
    lines.map(function (l) {
      return '<tr><td>' + esc(itemNameOf(l['كود الصنف'])) + '</td><td class="num">' + fmt(l['الكمية']) + '</td><td>' +
        esc(l['وحدة البيع']) + '</td><td class="num">' + fmt(l['سعر الوحدة']) + '</td><td class="num">' +
        fmt(l['إجمالي المواد']) + '</td></tr>';
    }).join('') + '</table></div>' +
    '<div class="total-box">' +
    trow('إجمالي المواد', money(inv['إجمالي المواد'])) +
    (num(inv['الخصم']) ? trow('الخصم', '- ' + money(inv['الخصم'])) : '') +
    (num(inv['أجرة النقل']) ? trow('أجرة النقل (' + inv['جهة تحمل النقل'] + ')', money(inv['أجرة النقل'])) : '') +
    trow('إجمالي الفاتورة', money(inv['إجمالي الفاتورة']), true) +
    trow('المدفوع', money(inv['المدفوع'])) +
    trow('المتبقي', money(inv['المتبقي'])) +
    '</div>' +
    '<div class="total-box">' +
    trow('إجمالي التكلفة', money(inv['إجمالي التكلفة'])) +
    (num(inv['الربح']) < 0
      ? '<div class="r big"><span>خسارة ⚠</span><span class="num" style="color:#b00020">' + money(Math.abs(num(inv['الربح']))) + '</span></div>'
      : '<div class="r big"><span>الربح</span><span class="num" style="color:#0f5132">' + money(inv['الربح']) + '</span></div>') +
    '</div>' +
    '<div class="btn-row" style="margin-top:12px">' +
    '<button class="btn" onclick="window.print()">طباعة / PDF</button>' +
    (data.customer && data.customer['الهاتف'] ? '<button class="btn secondary" onclick="waCustomer(\'' + esc(inv['العميل']) + '\')">واتساب العميل</button>' : '') +
    (can('sales.create') ? '<button class="btn secondary" onclick="openInvoiceEdit(\'' + esc(inv['رقم الفاتورة']) + '\')">تعديل الفاتورة</button>' : '') +
    (inv['ميعاد التسليم'] && inv['حالة التسليم'] !== 'تم التسليم' && can('sales.create') ? '<button class="btn" style="background:#0f5132;color:#fff" onclick="markDelivered(\'' + esc(inv['رقم الفاتورة']) + '\')">تم التسليم</button>' : '') +
    (inv['الحالة'] !== 'لم يتم التسليم' && inv['الحالة'] !== 'ملغاة' && can('sales.cancel') ? '<button class="btn secondary" style="background:#8a5a00;color:#fff" onclick="openNotDelivered(\'' + esc(inv['رقم الفاتورة']) + '\')">لم يتم التسليم</button>' : '') +
    (can('sales.cancel') ? '<button class="btn secondary" onclick="openInvoiceCancel(\'' + esc(inv['رقم الفاتورة']) + '\')">إلغاء الفاتورة</button>' : '') +
    (can('sales.cancel') ? '<button class="btn secondary" style="background:#b00020;color:#fff" onclick="openInvoiceDelete(\'' + esc(inv['رقم الفاتورة']) + '\')">حذف الفاتورة</button>' : '') +
    '<button class="btn secondary" onclick="go(\'invoices\')">كل الفواتير</button>' +
    '<button class="btn secondary" onclick="go(\'home\')">رجوع</button></div>' +
    '<div class="hint">لحفظ PDF من الهاتف: اضغط طباعة ثم اختر «حفظ كـ PDF».</div>' +
    '<div class="hint">«إلغاء» بيسيب الفاتورة في السجل بحالة «ملغاة» وبيرجّع المخزون والفلوس ورصيد العميل زي ما كانوا — من غير ما تتمسح. «حذف» بيمسح الفاتورة نهائيًا ويرجّع نفس الحاجات، ومش بيرجع بعد كده.</div></div>';
  return h;
}
function trow(k, v, big) {
  return '<div class="r' + (big ? ' big' : '') + '"><span>' + esc(k) + '</span><span class="num">' + esc(v) + '</span></div>';
}

/* ---------- تعديل فاتورة بيع ---------- */
var InvEdit = null;

function itemNameOf(code) {
  var it = findItem(code);
  return it ? it['الاسم'] : code;
}

function openInvoiceEdit(no) {
  call('sales.print', { invoice: no }).then(function (data) {
    var inv = data.invoice;
    InvEdit = {
      inv: no,
      date: String(inv['التاريخ'] || '').slice(0, 10),
      customer: inv['العميل'] === 'نقدي' ? '' : inv['العميل'],
      customerName: data.customer ? data.customer['الاسم'] : (inv['العميل'] === 'نقدي' ? 'نقدي' : inv['العميل']),
      mode: inv['جهة تحمل النقل'] || 'بدون نقل',
      charge: num(inv['أجرة النقل']),
      cost: num(inv['تكلفة النقل الفعلية']),
      discount: num(inv['الخصم']),
      paid: num(inv['المدفوع']),
      notes: inv['ملاحظات'] || '',
      payMethod: inv['طريقة الدفع'] || 'نقدي',
      lines: (data.lines || []).map(function (l) {
        return { itemCode: l['كود الصنف'], name: itemNameOf(l['كود الصنف']), unit: l['وحدة البيع'],
          qty: num(l['الكمية']), price: num(l['سعر الوحدة']), loc: l['الموقع'] };
      })
    };
    go('invoiceEdit');
  }).catch(function (e) { toast(e.message, true); });
}

function invoiceEditCapture() {
  if (!InvEdit) return;
  for (var i = 0; i < InvEdit.lines.length; i++) {
    var q = document.getElementById('ie-qty-' + i), pr = document.getElementById('ie-price-' + i);
    if (q) InvEdit.lines[i].qty = num(q.value);
    if (pr) InvEdit.lines[i].price = num(pr.value);
  }
  var d = document.getElementById('ie-discount'), pa = document.getElementById('ie-paid'), n = document.getElementById('ie-notes');
  if (d) InvEdit.discount = num(d.value);
  if (pa) InvEdit.paid = num(pa.value);
  if (n) InvEdit.notes = n.value;
  var dt = document.getElementById('ie-date'), cu = document.getElementById('ie-customer');
  if (dt && dt.value) InvEdit.date = dt.value;
  if (cu) InvEdit.customer = cu.value;
}

function invoiceEditAddItem() {
  var it = findItem(document.getElementById('ie-add-item').value);
  var sel = document.getElementById('ie-add-unit');
  if (!it || !sel) return;
  var units = it['الوحدات'] || [];
  sel.innerHTML = units.map(function (u) {
    return '<option value="' + esc(u['الوحدة']) + '">' + esc(u['الوحدة']) + '</option>';
  }).join('');
  sel.value = defaultUnit(it, 'sale');
  var pr = document.getElementById('ie-add-price');
  if (pr && !pr.value) pr.value = num(it['سعر البيع الافتراضي']) || '';
}

function invoiceEditAdd() {
  invoiceEditCapture();
  var it = findItem(document.getElementById('ie-add-item').value);
  if (!it) return;
  var qty = num(document.getElementById('ie-add-qty').value);
  var price = num(document.getElementById('ie-add-price').value);
  if (!(qty > 0)) return toast('أدخل كمية صحيحة', true);
  InvEdit.lines.push({ itemCode: it['كود الصنف'], name: it['الاسم'],
    unit: document.getElementById('ie-add-unit').value, qty: qty, price: price,
    loc: it['الموقع الافتراضي'] || '' });
  render();
}

function invoiceEditRemove(i) {
  invoiceEditCapture();
  InvEdit.lines.splice(i, 1);
  render();
}

function screenInvoiceEdit() {
  if (!can('sales.create')) return '<div class="card">ليس لديك صلاحية تعديل الفواتير</div>';
  if (!InvEdit) return '<div class="card">لا توجد فاتورة للتعديل</div>';
  var items = S.d.items || [];
  var h = '<div class="card"><h2>تعديل الفاتورة ' + esc(InvEdit.inv) + '</h2>' +
    '<div class="row2" style="margin-top:8px"><div><label>التاريخ</label><input id="ie-date" type="date" value="' +
      esc(InvEdit.date || '') + '"></div>' +
    '<div><label>العميل</label><select id="ie-customer"><option value="">نقدي</option>' +
      (S.d.customers || []).map(function (c) {
        return '<option value="' + esc(c['كود العميل']) + '"' +
          (InvEdit.customer === c['كود العميل'] ? ' selected' : '') + '>' + esc(c['الاسم']) + '</option>';
      }).join('') + '</select></div></div>' +
    '<div class="hint">عدّل البنود والكميات والأسعار والخصم والتاريخ والعميل. المخزون والربح ورصيد العميل بيتظبطوا تلقائيًا، وتكلفة البند القديم بتفضل زي ما اتسجلت وقت البيع. تغيير العميل مرفوض لو الفاتورة فيها تحصيل مسجل.</div>';
  h += '<div class="scroll-x" style="margin-top:10px"><table><tr><th>الصنف</th><th>الكمية</th><th>الوحدة</th><th>السعر</th><th></th></tr>' +
    (InvEdit.lines.length ? InvEdit.lines.map(function (l, i) {
      return '<tr><td>' + esc(l.name) + '</td>' +
        '<td><input id="ie-qty-' + i + '" type="number" inputmode="decimal" step="any" value="' + l.qty + '" style="width:80px"></td>' +
        '<td>' + esc(l.unit) + '</td>' +
        '<td><input id="ie-price-' + i + '" type="number" inputmode="decimal" step="any" value="' + l.price + '" style="width:90px"></td>' +
        '<td><button class="mini red" onclick="invoiceEditRemove(' + i + ')">حذف</button></td></tr>';
    }).join('') : '<tr><td colspan="5" class="small">مفيش بنود — أضف صنف</td></tr>') +
    '</table></div>';
  h += '<h3>إضافة صنف</h3>' +
    '<div class="row3"><div><label>الصنف</label><select id="ie-add-item" onchange="invoiceEditAddItem()">' +
    items.map(function (i) { return '<option value="' + esc(i['كود الصنف']) + '">' + esc(i['الاسم']) + '</option>'; }).join('') +
    '</select></div><div><label>الوحدة</label><select id="ie-add-unit"></select></div>' +
    '<div><label>الكمية</label><input id="ie-add-qty" type="number" inputmode="decimal" step="any"></div></div>' +
    '<div class="row2"><div><label>السعر</label><input id="ie-add-price" type="number" inputmode="decimal" step="any"></div>' +
    '<div><label>&nbsp;</label><button class="btn secondary" onclick="invoiceEditAdd()">إضافة للفاتورة</button></div></div>';
  h += '<div class="row2"><div><label>الخصم</label><input id="ie-discount" type="number" inputmode="decimal" step="any" value="' + (InvEdit.discount || '') + '"></div>' +
    '<div><label>المدفوع</label><input id="ie-paid" type="number" inputmode="decimal" step="any" value="' + (InvEdit.paid || '') + '"></div></div>';
  h += '<div class="row2"><div><label>أجرة النقل المحصلة</label><input id="ie-charge" type="number" inputmode="decimal" step="any" value="' + (InvEdit.charge || '') + '"></div>' +
    '<div><label>تكلفة النقل الفعلية</label><input id="ie-cost" type="number" inputmode="decimal" step="any" value="' + (InvEdit.cost || '') + '"></div></div>' +
    '<div class="hint">نمط النقل: ' + esc(InvEdit.mode) + '</div>';
  h += '<label>ملاحظات</label><input id="ie-notes" value="' + esc(InvEdit.notes) + '">' +
    '<div class="btn-row" style="margin-top:12px">' +
    '<button class="btn" onclick="invoiceEditSave()">حفظ التعديل</button>' +
    '<button class="btn ghost" onclick="openInvoice(\'' + esc(InvEdit.inv) + '\')">رجوع</button></div></div>';
  setTimeout(function () { invoiceEditAddItem(); }, 0);
  return h;
}

function invoiceEditSave() {
  invoiceEditCapture();
  var lines = InvEdit.lines.map(function (l) {
    return { itemCode: l.itemCode, qty: num(l.qty), unit: l.unit, unitPrice: num(l.price), location: l.loc };
  });
  if (!lines.length) return toast('الفاتورة لازم يكون فيها صنف واحد على الأقل', true);
  var ch = document.getElementById('ie-charge'), co = document.getElementById('ie-cost');
  var no = InvEdit.inv;
  call('sales.update', {
    invoice: no, lines: lines, discount: num(InvEdit.discount), paid: num(InvEdit.paid),
    date: InvEdit.date, customer: InvEdit.customer,
    transport: { mode: InvEdit.mode, charge: ch ? num(ch.value) : InvEdit.charge,
      cost: co ? num(co.value) : InvEdit.cost, carrier: InvEdit.carrier || '' },
    payMethod: InvEdit.payMethod, notes: InvEdit.notes
  }).then(function () {
    toast('تم تعديل الفاتورة ' + no);
    InvEdit = null;
    return loadAll().then(function () { openInvoice(no); });
  }).catch(function (e) { toast(e.message, true); });
}

function shopHeader() {
  var st = S.d.settings || {};
  var name = st['اسم التشوين'] || 'تشوين مواد البناء';
  var phone = st['رقم تليفون المحل'] || '';
  return '<div class="small"><b>' + esc(name) + '</b>' + (phone ? ' — <span dir="ltr">' + esc(phone) + '</span>' : '') + '</div>';
}

/* ---------- شاشة البيع ---------- */
function findItem(code) {
  var items = S.d.items || [];
  for (var i = 0; i < items.length; i++) if (items[i]['كود الصنف'] === code) return items[i];
  return null;
}
function defaultUnit(item, usage) {
  var us = item['الوحدات'] || [];
  var col = usage === 'purchase' ? 'افتراضية للشراء' : 'افتراضية للبيع';
  for (var i = 0; i < us.length; i++) if (us[i][col] === 'نعم') return us[i]['الوحدة'];
  return item['وحدة المخزون'];
}
var LOAD_UNITS = ['كريتة', 'عزاقة', 'جرار كبير'];
function loadUnitKey(name) {
  var u = String(name || '');
  if (u === 'عزاقة' || u === 'عزاقه') return 'مقاس العزاقة (م³)';
  if (u === 'كريتة' || u === 'كريته' || u === 'كاريتة' || u === 'كاريتا' || u === 'كارتة') return 'مقاس الكريتة (م³)';
  if (u === 'جرار كبير' || u === 'الجرار الكبير') return 'مقاس الجرار الكبير (م³)';
  return '';
}
function loadUnitSize(name) {
  var k = loadUnitKey(name);
  if (!k) return 0;
  return num((S.d.settings || {})[k]);
}
function isLoadItem(item) { return !!item && String(item['وحدة المخزون']) === 'م³'; }
function unitFactor(item, unit) {
  var us = item['الوحدات'] || [];
  for (var i = 0; i < us.length; i++) if (us[i]['الوحدة'] === unit) return num(us[i]['المعامل']) || 1;
  if (loadUnitKey(unit)) return loadUnitSize(unit);
  return 1;
}
function sackUnit(item) {
  var us = item['الوحدات'] || [];
  for (var i = 0; i < us.length; i++) if (String(us[i]['الوحدة']).indexOf('شيكارة') >= 0) return us[i];
  return null;
}
function unitNamed(item, name) {
  var us = item['الوحدات'] || [];
  for (var i = 0; i < us.length; i++) if (String(us[i]['الوحدة']) === name) return us[i];
  return null;
}
/* أجرة اللودر حسب الوحدة (من الإعدادات) */
function loaderFee(unitName) {
  var st = S.d.settings || {};
  var key = (unitName === 'كاريتة' || unitName === 'كاريتا') ? 'أجرة اللودر - كاريتة'
    : (unitName === 'عزاقة' || unitName === 'جرار صغير') ? 'أجرة اللودر - جرار صغير'
    : unitName === 'جرار' ? 'أجرة اللودر - جرار كبير' : '';
  return key ? num(st[key]) : 0;
}
/* سعر مقترح = أمتار الوحدة × تكلفة المتر + أجرة اللودر */
function suggestPrice(item, unit) {
  var cost = num(item['متوسط التكلفة']);
  if (!(cost > 0)) return null;
  var f = unitFactor(item, unit) || 1;
  var fee = loadUnitKey(unit) ? 0 : loaderFee(unit);
  return { value: Math.round((f * cost + fee) * 100) / 100, meters: q4(f), cost: cost, fee: fee };
}
/* سعر الكيلو من سعر الشيكارة، وأي وحدة = سعر الكيلو × معاملها */
function kgPrice(item) {
  var sack = sackUnit(item), bp = num(item['سعر البيع الافتراضي']);
  return (sack && bp > 0) ? bp / (num(sack['المعامل']) || 1) : 0;
}
function unitPriceSuggestion(item, unit) {
  var kg = kgPrice(item);
  if (kg > 0) return Math.round(kg * (unitFactor(item, unit) || 1) * 100) / 100;
  var s = suggestPrice(item, unit);
  return s ? s.value : 0;
}
/* عرض الرصيد: أسمنت «طن وشيكارة وكجم» — رمل «نقلة ومتر» — غير ذلك بالوحدة الأساسية */
function stockText(item, qty) {
  var base = item['وحدة المخزون'];
  var v = num(qty), a = Math.abs(v), sign = v < 0 ? '-' : '';
  var parts = [];
  var ton = unitNamed(item, 'طن'), sack = sackUnit(item);
  if (ton && sack) {
    var tf = num(ton['المعامل']) || 1, sf = num(sack['المعامل']) || 1;
    var t = Math.floor(a / tf + 1e-9), rest = q4(a - t * tf);
    var b = Math.floor(rest / sf + 1e-9); rest = q4(rest - b * sf);
    if (t > 0) parts.push(fmt(t) + ' طن');
    if (b > 0) parts.push(fmt(b) + ' ' + sack['الوحدة']);
    if (rest > 0.0001 || !parts.length) parts.push(fmt(rest) + ' ' + base);
    return sign + parts.join(' و ') + ' = ' + fmt(a) + ' ' + base;
  }
  var load = unitNamed(item, 'نقلة');
  if (load && (num(load['المعامل']) || 1) > 1) {
    var lf = num(load['المعامل']) || 1;
    var n = Math.floor(a / lf + 1e-9), r = q4(a - n * lf);
    if (n > 0) parts.push(fmt(n) + ' نقلة');
    if (r > 0.0001 || !n) parts.push(fmt(r) + ' ' + base);
    return sign + parts.join(' و ') + ' = ' + fmt(a) + ' ' + base;
  }
  if (!sack) return fmt(v) + ' ' + base;
  var f = num(sack['المعامل']) || 1;
  var whole = Math.floor(a / f + 1e-9), rem = q4(a - whole * f);
  if (whole > 0) parts.push(fmt(whole) + ' ' + sack['الوحدة']);
  if (rem > 0.0001) parts.push(fmt(rem) + ' ' + base);
  if (!parts.length) parts.push('0 ' + sack['الوحدة']);
  return sign + parts.join(' و ') + ' = ' + fmt(a) + ' ' + base;
}
/* طرق النقل في البيع (تسجيل فقط — الحساب بالمتر) */
var VEHICLES = ['عزاقة', 'كاريتة', 'جرار كبير', 'العميل ينقل بنفسه'];
function uuid() { return 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

function screenSale() {
  if (!can('sales.create')) return '<div class="card">ليس لديك صلاحية البيع</div>';
  if (!Sale.clientKey) Sale.clientKey = uuid();
  var items = S.d.items || [];
  var custs = S.d.customers || [];
  var locs = S.d.locations || [];

  var h = '<div class="card"><h2>١. الصنف</h2>' +
    '<label>الصنف</label><select id="sl-item" onchange="saleItemChange()">' +
    items.filter(function (i) { return i['الحالة'] !== 'موقوف'; }).map(function (i) {
      return '<option value="' + esc(i['كود الصنف']) + '">' + esc(i['الاسم']) + '</option>';
    }).join('') + '</select>' +
    '<div class="row3"><div><label>الوحدة</label><select id="sl-unit" onchange="saleQtyChange()"></select></div>' +
    '<div><label>الكمية</label><input id="sl-qty" type="number" inputmode="decimal" step="any" oninput="saleQtyChange()"></div>' +
    '<div><label>السعر</label><input id="sl-price" type="number" inputmode="decimal" step="any"></div></div>' +
    '<div class="row2"><div><label>الموقع</label><select id="sl-loc">' +
    locs.map(function (l) { return '<option value="' + esc(l['كود الموقع']) + '">' + esc(l['الاسم']) + '</option>'; }).join('') +
    '</select></div><div><label>المتاح</label><input id="sl-avail" readonly></div></div>' +
    '<div class="hint" id="sl-loadhint"></div>' +
    '<div class="hint" id="sl-conv"></div>' +
    '<button class="btn secondary" onclick="saleAddLine()">إضافة للفاتورة</button></div>';

  h += '<div class="card"><h2>٢. البنود (سعر البيع والتكلفة والربح)</h2>' + (Sale.lines.length ? Sale.lines.map(function (l, idx) {
    var lc = num(l.cost), lp = q4(num(l.total) - lc), loss = lp < -0.005;
    return '<div class="line-item"><div><b>' + esc(l.name) + '</b><div class="small">' + fmt(l.qty) + ' ' +
      esc(l.unit) + ' × ' + fmt(l.price) + ' = ' + fmt(l.total) + ' ' + esc(cur()) +
      (l.qtyBase !== l.qty ? ' — تعادل ' + fmt(l.qtyBase) + ' ' + esc(l.baseUnit) : '') + '</div>' +
      '<div class="small">التكلفة: ' + fmt(lc) + ' ' + esc(cur()) + ' — ' +
      (loss ? '<b style="color:#b00020">خسارة ' + fmt(Math.abs(lp)) + ' ' + esc(cur()) + ' ⚠</b>'
            : 'الربح: <b style="color:#0f5132">' + fmt(lp) + ' ' + esc(cur()) + '</b>') +
      '</div></div>' +
      '<div class="x" onclick="saleRemoveLine(' + idx + ')">✕</div></div>';
  }).join('') : '<div class="empty">لم تُضف أصنافًا بعد</div>') + '</div>';

  var materials = saleMaterials();
  var discount = num(document.getElementById('sl-discount') ? document.getElementById('sl-discount').value : Sale.discount);
  var charge = num(Sale.charge);
  var total = q4(materials - discount + charge);

  h += '<div class="card"><h2>٣. العميل والدفع</h2>' +
    '<label>العميل</label><select id="sl-cust" onchange="saleCustomerChange()"><option value="">نقدي</option>' +
    custs.map(function (c) {
      return '<option value="' + esc(c['كود العميل']) + '">' + esc(c['الاسم']) +
        (num(c['الرصيد المستحق']) > 0 ? ' — مستحق ' + fmt(c['الرصيد المستحق']) : '') + '</option>';
    }).join('') + '</select>' +
    '<div class="btn-row" style="margin:8px 0">' +
    '<button class="btn secondary" onclick="openCustomerForm(true)">➕ عميل جديد</button>' +
    '<button class="btn secondary" onclick="saleCustomerWa()">واتساب العميل</button></div>' +
    '<div class="hint" id="sl-custinfo"></div>' +
    '<div class="row2"><div><label>الخصم</label><input id="sl-discount" type="number" inputmode="decimal" step="any" value="' +
    (Sale.discount || '') + '" oninput="saleRecalc()"></div>' +
    '<div><label>المدفوع</label><input id="sl-paid" type="number" inputmode="decimal" step="any" oninput="saleRecalc()"></div></div>' +
    '<div class="row2"><div><label>طريقة الدفع</label><select id="sl-method"><option>نقدي</option><option>محفظة</option>' +
    '<option>تحويل بنكي</option><option>آجل</option></select></div>' +
    '<div><label>الحساب</label><select id="sl-account">' + (S.d.accounts || []).map(function (a) {
      return '<option>' + esc(a) + '</option>';
    }).join('') + '</select></div></div>' +
    '<label>ملاحظات</label><input id="sl-notes">' +
    '</div>';

  h += '<div class="card"><h2>٤. التسليم</h2>' +
    '<label>هيتسلم إمتى؟</label>' +
    '<select id="sl-dmode" onchange="saleDeliveryChange()">' +
    '<option value="">تسليم النهارده</option>' +
    '<option value="later"' + (Sale.delivery === 'later' ? ' selected' : '') + '>مجدول في ميعاد</option></select>' +
    '<div id="sl-dbox">' + deliveryBox() + '</div></div>';

  h += '<div class="card"><h2>٥. النقل (منفصل عن سعر المواد)</h2>' +
    '<div class="hint">النقل على الزبون، وبيتحسب بند لوحده في الفاتورة غير تمن المواد.</div>' +
    '<label>طريقة النقل</label><select id="sl-vehicle" onchange="saleVehicleChange()">' +
    VEHICLES.map(function (v) {
      return '<option value="' + esc(v) + '"' + (Sale.vehicle === v ? ' selected' : '') + '>' + esc(v) + '</option>';
    }).join('') + '</select>' +
    '<div class="hint" id="sl-vhint"></div>' +
    '<label>جهة تحمل النقل</label><select id="sl-tmode" onchange="saleTransportChange()">' +
    Object.keys(S.d.transportModes || {}).map(function (k) {
      var v = S.d.transportModes[k];
      return '<option value="' + esc(v) + '"' + (Sale.transportMode === v ? ' selected' : '') + '>' + esc(v) + '</option>';
    }).join('') + '</select>' +
    '<div id="sl-tbox"></div></div>';

  var costTotal = saleCostTotal();
  var profitTotal = q4(materials - discount - costTotal);
  var lossTotal = profitTotal < -0.005;
  h += '<div class="total-box">' +
    '<div class="r"><span>إجمالي المواد</span><span class="num">' + fmt(materials) + '</span></div>' +
    '<div class="r"><span>تكلفة البنود</span><span class="num">' + fmt(costTotal) + '</span></div>' +
    '<div class="r"><span>الربح / الخسارة (بعد الخصم)</span><span class="num" style="color:' +
      (lossTotal ? '#b00020' : '#0f5132') + ';font-weight:700">' +
      (lossTotal ? '- ' : '') + fmt(Math.abs(profitTotal)) + '</span></div>' +
    '<div class="r"><span>أجرة النقل المحصلة</span><span class="num">' + fmt(charge) + '</span></div>' +
    '<div class="r big"><span>إجمالي الفاتورة</span><span class="num" id="sl-total">' + fmt(total) + '</span></div>' +
    '<div class="r"><span>المتبقي</span><span class="num" id="sl-remain">' + fmt(total - num(Sale.paid)) + '</span></div>' +
    '</div>' +
    '<button class="btn" id="sl-save" onclick="saleSave()">حفظ الفاتورة</button>' +
    '<button class="btn ghost" onclick="saleReset()">فاتورة جديدة</button>';

  setTimeout(function () {
    if (Sale.pickCustomer) {
      var sel = document.getElementById('sl-cust');
      if (sel) sel.value = Sale.pickCustomer;
      Sale.pickCustomer = '';
    }
    saleItemChange(); saleTransportChange(); saleVehicleChange(); saleCustomerChange();
  }, 0);
  return h;
}

function saleCostTotal() {
  var t = 0;
  for (var i = 0; i < Sale.lines.length; i++) t += num(Sale.lines[i].cost);
  return q4(t);
}

function findCustomer(code) {
  var list = S.d.customers || [];
  for (var i = 0; i < list.length; i++) if (list[i]['كود العميل'] === code) return list[i];
  return null;
}

function saleCustomerChange() {
  var el = document.getElementById('sl-cust');
  var box = document.getElementById('sl-custinfo');
  if (!el || !box) return;
  var c = el.value ? findCustomer(el.value) : null;
  if (!c) { box.textContent = 'بيع نقدي — مش هيتسجل على حساب حد.'; return; }
  var due = num(c['الرصيد المستحق']);
  box.textContent = 'المستحق على ' + c['الاسم'] + ': ' + fmt(due) + ' ' + cur() +
    (c['الهاتف'] ? ' — تليفون ' + c['الهاتف'] : ' — مفيش تليفون مسجل');
}

function saleCustomerWa() {
  var el = document.getElementById('sl-cust');
  if (!el || !el.value) return toast('اختار عميل الأول', true);
  waCustomer(el.value);
}

function saleMaterials() {
  var t = 0;
  for (var i = 0; i < Sale.lines.length; i++) t += num(Sale.lines[i].total);
  return q4(t);
}

function saleItemChange() {
  var item = findItem(document.getElementById('sl-item').value);
  if (!item) return;
  var units = item['الوحدات'] || [];
  var sel = document.getElementById('sl-unit');
  var du;
  if (isLoadItem(item)) {
    var opts = LOAD_UNITS.map(function (n) {
      var sz = loadUnitSize(n);
      return '<option value="' + esc(n) + '">' + esc(n) + (sz > 0 ? ' — ' + fmt(sz) + ' م³' : ' — المقاس مش محدد') + '</option>';
    });
    opts.push('<option value="' + esc(item['وحدة المخزون']) + '">بالمتر (' + esc(item['وحدة المخزون']) + ')</option>');
    sel.innerHTML = opts.join('');
    du = LOAD_UNITS[0];
  } else {
    sel.innerHTML = units.map(function (u) {
      return '<option value="' + esc(u['الوحدة']) + '">' + esc(u['الوحدة']) + '</option>';
    }).join('');
    du = defaultUnit(item, 'sale');
  }
  sel.value = du;
  var lh = document.getElementById('sl-loadhint');
  if (lh) {
    lh.textContent = isLoadItem(item)
      ? 'الوحدات: ' + LOAD_UNITS.map(function (n) { var sz = loadUnitSize(n); return n + ' = ' + (sz > 0 ? fmt(sz) + ' م³' : 'مش محدد'); }).join(' / ') + ' / بالمتر'
      : '';
  }
  var sug = suggestPrice(item, du);
  document.getElementById('sl-price').value = sug ? sug.value : (num(item['سعر البيع الافتراضي']) || '');
  if (item['الموقع الافتراضي']) document.getElementById('sl-loc').value = item['الموقع الافتراضي'];
  saleQtyChange();
}

function saleQtyChange() {
  var item = findItem(document.getElementById('sl-item').value);
  if (!item) return;
  var unit = document.getElementById('sl-unit').value;
  var qty = num(document.getElementById('sl-qty').value);
  var f = unitFactor(item, unit);
  var base = q4(qty * f);
  var sug = suggestPrice(item, unit);
  var priceEl = document.getElementById('sl-price');
  if (sug && priceEl) priceEl.value = sug.value;
  var msg = qty && f !== 1 ? 'الكمية تعادل ' + stockText(item, base) : '';
  if (isLoadItem(item) && loadUnitKey(unit)) {
    var sz = loadUnitSize(unit);
    msg = sz > 0
      ? unit + ' = ' + fmt(sz) + ' م³ — تكلفة الوحدة = ' + fmt(sz) + ' × ' + fmt(num(item['متوسط التكلفة'])) +
        ' = ' + fmt(q4(sz * num(item['متوسط التكلفة']))) + ' ' + cur()
      : 'مقاس «' + unit + '» مش محدد — حدده من الإعدادات الأول';
  }
  if (sug) {
    msg += (msg ? ' — ' : '') + 'السعر: ' + fmt(sug.meters) + ' م × ' + fmt(sug.cost) +
      (sug.fee ? ' + لودر ' + fmt(sug.fee) : '') + ' = ' + fmt(sug.value);
  }
  document.getElementById('sl-conv').textContent = msg;
  var loc = document.getElementById('sl-loc').value;
  var bal = 0;
  var arr = item['الأرصدة'] || [];
  for (var i = 0; i < arr.length; i++) if (arr[i].loc === loc) bal = arr[i].qty;
  document.getElementById('sl-avail').value = stockText(item, bal);
}

function saleAddLine() {
  var item = findItem(document.getElementById('sl-item').value);
  if (!item) return;
  var unit = document.getElementById('sl-unit').value;
  var qty = num(document.getElementById('sl-qty').value);
  var price = num(document.getElementById('sl-price').value);
  if (!(qty > 0)) return toast('أدخل كمية صحيحة', true);
  if (loadUnitKey(unit) && !(loadUnitSize(unit) > 0)) {
    return toast('مقاس «' + unit + '» مش محدد — حدده من الإعدادات الأول', true);
  }
  var f = unitFactor(item, unit);
  Sale.lines.push({ itemCode: item['كود الصنف'], name: item['الاسم'], unit: unit, qty: qty,
    price: price, total: q4(qty * price), qtyBase: q4(qty * f), baseUnit: item['وحدة المخزون'],
    cost: q4(qty * f * num(item['متوسط التكلفة'])),
    loc: document.getElementById('sl-loc').value });
  document.getElementById('sl-qty').value = '';
  render();
}

function saleRemoveLine(i) {
  Sale.lines.splice(i, 1);
  render();
}

function saleTransportChange() {
  var mode = document.getElementById('sl-tmode').value;
  Sale.transportMode = mode;
  var box = document.getElementById('sl-tbox');
  var M = S.d.transportModes || {};
  var needCharge = (mode === M.CUSTOMER_TO_DEPOT || mode === M.CUSTOMER_TO_CARRIER);
  var needCost = (mode === M.CUSTOMER_TO_DEPOT || mode === M.DEPOT_BEARS || mode === M.FREE);
  var h = '';
  if (needCharge) {
    h += '<label>أجرة النقل المحصلة من العميل</label><input id="sl-charge" type="number" inputmode="decimal" step="any" value="' +
      (Sale.charge || '') + '" oninput="saleRecalc()">';
  }
  if (mode === M.CUSTOMER_TO_CARRIER) {
    h += '<label>اسم الناقل الخارجي</label><input id="sl-carrier" value="' + esc(Sale.carrier || (S.d.settings || {})['اسم الناقل الخارجي'] || '') + '">';
  }
  if (needCost) {
    h += '<label>تكلفة النقل الفعلية على التشوين</label><input id="sl-cost" type="number" inputmode="decimal" step="any" value="' +
      (Sale.cost || '') + '">';
  }
  if (!needCharge && !needCost && mode !== M.CUSTOMER_TO_CARRIER) {
    h = '<div class="hint">لا توجد أجرة نقل في هذه الفاتورة.</div>';
  }
  box.innerHTML = h;
}

/* «طريقة النقل»: تسجيل فقط — الحساب على المتر، ويوضح كم وحدة نقل تعادلها الكمية */
var VEHICLE_UNIT = { 'جرار كبير': 'جرار', 'عزاقة': 'عزاقة', 'كاريتة': 'كاريتة' };
function saleVehicleChange() {
  var el = document.getElementById('sl-vehicle');
  if (!el) return;
  Sale.vehicle = el.value;
  var box = document.getElementById('sl-vhint');
  if (!box) return;
  var u = VEHICLE_UNIT[Sale.vehicle];
  if (!u) { box.textContent = 'العميل ينقل بنفسه — الحساب بالمتر.'; return; }
  var out = [];
  for (var i = 0; i < Sale.lines.length; i++) {
    var l = Sale.lines[i], item = findItem(l.itemCode);
    if (!item) continue;
    var f = unitFactor(item, u);
    if (!(f > 1)) continue;
    out.push(fmt(l.qtyBase) + ' ' + item['وحدة المخزون'] + ' = ' + fmt(q4(l.qtyBase / f)) + ' ' + Sale.vehicle);
  }
  box.textContent = out.length ? out.join(' — ') : 'الحساب بالمتر، والتحويل يظهر بعد إضافة بند.';
}

function saleRecalc() {
  var discEl = document.getElementById('sl-discount');
  var paidEl = document.getElementById('sl-paid');
  var chEl = document.getElementById('sl-charge');
  Sale.discount = discEl ? num(discEl.value) : 0;
  Sale.paid = paidEl ? num(paidEl.value) : 0;
  if (chEl) Sale.charge = num(chEl.value);
  var total = q4(saleMaterials() - Sale.discount + num(Sale.charge));
  var t = document.getElementById('sl-total');
  var r = document.getElementById('sl-remain');
  if (t) t.textContent = fmt(total);
  if (r) r.textContent = fmt(total - Sale.paid);
}

function saleReset() {
  Sale = { lines: [], transportMode: 'بدون نقل', charge: '', cost: '', carrier: '', vehicle: '', clientKey: uuid() };
  render();
}

function deliveryBox() {
  if (Sale.delivery !== 'later') return '<div class="hint">الفاتورة بتتحسب كمستلمة فورًا. لو الأوردر مجدول اختار «مجدول في ميعاد».</div>';
  return '<label>تاريخ ووقت التسليم</label>' +
    '<input id="sl-due" type="datetime-local" value="' + esc(Sale.due || '') + '" onchange="Sale.due=this.value">' +
    '<div class="hint">الكميات بتتحجز من المخزون من دلوقتي، والأوردر بيظهر في «أوردرات مجدولة» لحد ما تضغط «تم التسليم».</div>';
}

function saleDeliveryChange() {
  var el = document.getElementById('sl-dmode');
  Sale.delivery = el && el.value === 'later' ? 'later' : '';
  var box = document.getElementById('sl-dbox');
  if (box) box.innerHTML = deliveryBox();
}

function saleSave() {
  if (Busy) return;
  if (!Sale.lines.length) return toast('أضف صنفًا واحدًا على الأقل', true);
  var btn = document.getElementById('sl-save');
  Busy = true;
  if (btn) { btn.disabled = true; btn.textContent = 'جارٍ الحفظ…'; }
  var payload = {
    date: localDate(),
    customer: document.getElementById('sl-cust').value,
    lines: Sale.lines.map(function (l) {
      return { itemCode: l.itemCode, qty: l.qty, unit: l.unit, unitPrice: l.price, location: l.loc };
    }),
    discount: num(document.getElementById('sl-discount').value),
    transport: {
      mode: document.getElementById('sl-tmode').value,
      charge: num(document.getElementById('sl-charge') ? document.getElementById('sl-charge').value : 0),
      cost: num(document.getElementById('sl-cost') ? document.getElementById('sl-cost').value : 0),
      carrier: document.getElementById('sl-carrier') ? document.getElementById('sl-carrier').value : '',
      vehicle: Sale.vehicle || ''
    },
    paid: num(document.getElementById('sl-paid').value),
    payMethod: document.getElementById('sl-method').value,
    account: document.getElementById('sl-account').value,
    notes: document.getElementById('sl-notes').value,
    deliveryDate: Sale.delivery === 'later' && document.getElementById('sl-due') ? document.getElementById('sl-due').value : '',
    clientKey: Sale.clientKey
  };
  call('sales.create', payload).then(function (res) {
    Busy = false;
    toast('تم حفظ الفاتورة ' + res.invoice['رقم الفاتورة']);
    Sale = { lines: [], transportMode: 'بدون نقل', charge: '', cost: '', carrier: '', delivery: '', due: '', clientKey: uuid() };
    return loadAll().then(function () { openInvoice(res.invoice['رقم الفاتورة']); });
  }).catch(function (e) {
    Busy = false;
    if (btn) { btn.disabled = false; btn.textContent = 'حفظ الفاتورة'; }
    toast(e.message, true);
  });
}

/* ---------- شاشة الشراء ---------- */
function screenPurchase() {
  if (!can('purchases.create')) return '<div class="card">ليس لديك صلاحية تسجيل المشتريات</div>';
  if (!Purchase.clientKey) Purchase.clientKey = uuid();
  var items = S.d.items || [];
  var sups = (S.d.suppliers || []).filter(function (s) { return s['النوع'] !== 'ناقل'; });
  var locs = S.d.locations || [];
  var h = '<div class="card"><h2>١. الصنف المستلم</h2>' +
    '<label>الصنف</label><select id="pu-item" onchange="purchaseItemChange()">' +
    items.map(function (i) { return '<option value="' + esc(i['كود الصنف']) + '">' + esc(i['الاسم']) + '</option>'; }).join('') +
    '</select>' +
    '<div class="row3"><div><label>وحدة الشراء</label><select id="pu-unit" onchange="purchaseLoadCalc()"></select></div>' +
    '<div><label>الكمية</label><input id="pu-qty" type="number" inputmode="decimal" step="any" oninput="purchaseLoadCalc()"></div>' +
    '<div><label>سعر الوحدة</label><input id="pu-price" type="number" inputmode="decimal" step="any"></div></div>' +
    '<div id="pu-loadbox" style="display:none">' +
    '<div class="row2"><div><label>سعر النقلة (إجمالي)</label><input id="pu-loadprice" type="number" inputmode="decimal" step="any" oninput="purchaseLoadCalc()"></div>' +
    '<div><label>تكلفة المتر</label><input id="pu-metercost" readonly></div></div>' +
    '<div class="hint" id="pu-load-hint"></div></div>' +
    '<div class="row2"><div><label>الموقع</label><select id="pu-loc">' +
    locs.map(function (l) { return '<option value="' + esc(l['كود الموقع']) + '">' + esc(l['الاسم']) + '</option>'; }).join('') +
    '</select></div><div><label>الرصيد الحالي</label><input id="pu-avail" readonly></div></div>' +
    '<button class="btn secondary" onclick="purchaseAddLine()">إضافة للفاتورة</button></div>';

  h += '<div class="card"><h2>٢. البنود</h2>' + (Purchase.lines.length ? Purchase.lines.map(function (l, i) {
    return '<div class="line-item"><div><b>' + esc(l.name) + '</b><div class="small">' + fmt(l.qty) + ' ' +
      esc(l.unit) + ' × ' + fmt(l.price) + ' = ' + fmt(l.total) + '</div></div>' +
      '<div class="x" onclick="purchaseRemoveLine(' + i + ')">✕</div></div>';
  }).join('') : '<div class="empty">لم تُضف أصنافًا بعد</div>') + '</div>';

  h += '<div class="card"><h2>٣. المورد والدفع</h2>' +
    '<label>المورد</label><select id="pu-supplier">' + sups.map(function (s) {
      return '<option value="' + esc(s['كود المورد']) + '">' + esc(s['الاسم']) + '</option>';
    }).join('') + '</select>' +
    '<div class="row2"><div><label>الخصم</label><input id="pu-discount" type="number" inputmode="decimal" step="any"></div>' +
    '<div><label>المدفوع</label><input id="pu-paid" type="number" inputmode="decimal" step="any"></div></div>' +
    '<div class="row2"><div><label>طريقة الدفع</label><select id="pu-method"><option>نقدي</option><option>تحويل بنكي</option>' +
    '<option>آجل</option></select></div><div><label>الحساب</label><select id="pu-account">' +
    (S.d.accounts || []).map(function (a) { return '<option>' + esc(a) + '</option>'; }).join('') +
    '</select></div></div>' +
    '<label>ملاحظات</label><input id="pu-notes"></div>';

  h += '<div class="card"><h2>٤. نقل المشتريات</h2>' +
    '<div class="row2"><div><label>تكلفة النقل والتفريغ</label><input id="pu-tcost" type="number" inputmode="decimal" step="any" value="' +
    (Purchase.transportCost || '') + '"></div>' +
    '<div><label>من يتحملها</label><select id="pu-tbearer"><option>التشوين</option><option>المورد</option></select></div></div>' +
    '<div class="hint">إذا تحملها التشوين تُضاف إلى تكلفة المخزون ولا تُسجل مصروفًا تشغيليًا مرة أخرى.</div></div>';

  h += '<div class="total-box"><div class="r"><span>إجمالي المواد</span><span class="num">' +
    fmt(purchaseMaterials()) + '</span></div></div>' +
    '<button class="btn" id="pu-save" onclick="purchaseSave()">حفظ فاتورة الشراء</button>' +
    '<button class="btn ghost" onclick="purchaseReset()">فاتورة جديدة</button>';

  setTimeout(function () { purchaseItemChange(); }, 0);
  return h;
}

function purchaseMaterials() {
  var t = 0;
  for (var i = 0; i < Purchase.lines.length; i++) t += num(Purchase.lines[i].total);
  return q4(t);
}

function purchaseUnits(item) {
  var units = item['الوحدات'] || [];
  var cat = String(item['التصنيف'] || '') + ' ' + String(item['الاسم'] || '');
  var has = function (n) {
    for (var i = 0; i < units.length; i++) if (units[i]['الوحدة'] === n) return true;
    return false;
  };
  var pick = function (names) { return names.filter(has); };
  var out = [];
  if (/أسمنت|جبس/.test(cat)) out = pick(['طن', 'شيكارة']);
  else if (/رمل|زلط/.test(cat)) out = pick([item['وحدة المخزون']]);
  else if (/بلوك|طوب/.test(cat)) out = pick(['ألف']);
  if (!out.length) out = units.map(function (u) { return u['الوحدة']; });
  return out;
}

function purchaseUnitLabel(item, unit) {
  var cat = String(item['التصنيف'] || '') + ' ' + String(item['الاسم'] || '');
  if (unit === 'ألف' && /بلوك/.test(cat)) return 'ألف بلوكة';
  if (unit === 'ألف' && /طوب/.test(cat)) return 'ألف طوبة';
  return unit;
}

function purchaseIsSandGravel(item) {
  var cat = String(item['التصنيف'] || '') + ' ' + String(item['الاسم'] || '');
  return /رمل|زلط/.test(cat);
}

function purchaseItemChange() {
  var item = findItem(document.getElementById('pu-item').value);
  if (!item) return;
  var sel = document.getElementById('pu-unit');
  var allowed = purchaseUnits(item);
  sel.innerHTML = allowed.map(function (u) {
    return '<option value="' + esc(u) + '">' + esc(purchaseUnitLabel(item, u)) + '</option>';
  }).join('');
  var def = defaultUnit(item, 'purchase');
  sel.value = allowed.indexOf(def) >= 0 ? def : allowed[0];
  document.getElementById('pu-price').value = num(item['آخر سعر شراء']) || '';
  if (item['الموقع الافتراضي']) document.getElementById('pu-loc').value = item['الموقع الافتراضي'];
  var loc = document.getElementById('pu-loc').value;
  var bal = 0, arr = item['الأرصدة'] || [];
  for (var i = 0; i < arr.length; i++) if (arr[i].loc === loc) bal = arr[i].qty;
  document.getElementById('pu-avail').value = stockText(item, bal);
  var box = document.getElementById('pu-loadbox');
  if (box) box.style.display = purchaseIsSandGravel(item) ? '' : 'none';
  var lp = document.getElementById('pu-loadprice'), mc = document.getElementById('pu-metercost'), hint = document.getElementById('pu-load-hint');
  if (!purchaseIsSandGravel(item)) {
    if (lp) lp.value = '';
    if (mc) mc.value = '';
    if (hint) hint.textContent = '';
  } else {
    purchaseLoadCalc();
  }
}

/* تكلفة النقلة: سعر النقلة ÷ عدد الأمتار = تكلفة المتر (وتُقترح كسعر للوحدة) */
function purchaseLoadCalc() {
  var item = findItem(document.getElementById('pu-item').value);
  if (!item) return;
  var q = document.getElementById('pu-qty'), u = document.getElementById('pu-unit');
  var qty = q ? num(q.value) : 0;
  var unit = u && u.value ? u.value : item['وحدة المخزون'];
  var meters = q4(qty * unitFactor(item, unit));
  var lp = document.getElementById('pu-loadprice');
  var loadPrice = lp ? num(lp.value) : 0;
  var perMeter = (loadPrice > 0 && meters > 0) ? q4(loadPrice / meters) : 0;
  var mc = document.getElementById('pu-metercost');
  if (mc) mc.value = perMeter ? fmt(perMeter) : '';
  var box = document.getElementById('pu-load-hint');
  if (box) {
    box.textContent = meters > 0
      ? ('الكمية = ' + fmt(meters) + ' ' + item['وحدة المخزون'] + (perMeter ? ' — تكلفة المتر ' + fmt(perMeter) : ''))
      : '';
  }
  if (loadPrice > 0 && qty > 0) {
    var pr = document.getElementById('pu-price');
    if (pr) pr.value = q4(loadPrice / qty);
  }
}

function purchaseAddLine() {
  var item = findItem(document.getElementById('pu-item').value);
  if (!item) return;
  var unit = document.getElementById('pu-unit').value;
  var qty = num(document.getElementById('pu-qty').value);
  var price = num(document.getElementById('pu-price').value);
  if (!(qty > 0)) return toast('أدخل كمية صحيحة', true);
  Purchase.lines.push({ itemCode: item['كود الصنف'], name: item['الاسم'], unit: unit, qty: qty,
    price: price, total: q4(qty * price), loc: document.getElementById('pu-loc').value });
  document.getElementById('pu-qty').value = '';
  render();
}
function purchaseRemoveLine(i) { Purchase.lines.splice(i, 1); render(); }
function purchaseReset() {
  Purchase = { lines: [], transportCost: '', transportBearer: 'التشوين', clientKey: uuid() };
  render();
}

function purchaseSave() {
  if (Busy) return;
  if (!Purchase.lines.length) return toast('أضف صنفًا واحدًا على الأقل', true);
  var btn = document.getElementById('pu-save');
  Busy = true;
  if (btn) { btn.disabled = true; btn.textContent = 'جارٍ الحفظ…'; }
  var payload = {
    date: localDate(),
    supplier: document.getElementById('pu-supplier').value,
    lines: Purchase.lines.map(function (l) {
      return { itemCode: l.itemCode, qty: l.qty, unit: l.unit, unitPrice: l.price, location: l.loc };
    }),
    discount: num(document.getElementById('pu-discount').value),
    transport: { cost: num(document.getElementById('pu-tcost').value),
      bearer: document.getElementById('pu-tbearer').value },
    paid: num(document.getElementById('pu-paid').value),
    payMethod: document.getElementById('pu-method').value,
    account: document.getElementById('pu-account').value,
    notes: document.getElementById('pu-notes').value,
    clientKey: Purchase.clientKey
  };
  call('purchases.create', payload).then(function (res) {
    Busy = false;
    toast('تم حفظ فاتورة الشراء ' + res.invoice['رقم الفاتورة']);
    Purchase = { lines: [], transportCost: '', transportBearer: 'التشوين', clientKey: uuid() };
    return loadAll().then(function () { go('home'); });
  }).catch(function (e) {
    Busy = false;
    if (btn) { btn.disabled = false; btn.textContent = 'حفظ فاتورة الشراء'; }
    toast(e.message, true);
  });
}

/* ---------- التحصيل من عميل ---------- */
function screenReceipt() {
  if (!can('receipts.create')) return '<div class="card">ليس لديك صلاحية التحصيل</div>';
  var custs = S.d.customers || [];
  var h = '<div class="card"><h2>تحصيل من عميل</h2>' +
    '<label>العميل</label><select id="rc-cust" onchange="loadCustomerInvoices()">' +
    custs.map(function (c) {
      return '<option value="' + esc(c['كود العميل']) + '">' + esc(c['الاسم']) +
        (num(c['الرصيد المستحق']) > 0 ? ' — مستحق ' + fmt(c['الرصيد المستحق']) : '') + '</option>';
    }).join('') + '</select>' +
    '<label>الفاتورة (اختياري)</label><select id="rc-invoice"><option value="">على الحساب</option></select>' +
    '<label>المبلغ</label><input id="rc-amount" type="number" inputmode="decimal" step="any">' +
    '<div class="row2"><div><label>طريقة الدفع</label><select id="rc-method"><option>نقدي</option><option>محفظة</option>' +
    '<option>تحويل بنكي</option></select></div><div><label>الحساب</label><select id="rc-account">' +
    (S.d.accounts || []).map(function (a) { return '<option>' + esc(a) + '</option>'; }).join('') +
    '</select></div></div>' +
    '<label>ملاحظات</label><input id="rc-notes">' +
    '<button class="btn" id="rc-save" onclick="receiptSave()">تسجيل التحصيل</button></div>';
  setTimeout(loadCustomerInvoices, 0);
  return h;
}

function loadCustomerInvoices() {
  var el = document.getElementById('rc-cust');
  if (!el) return;
  var code = el.value;
  cachedCall('customers.openInvoices', { customer: code }, function (list) {
    var sel = document.getElementById('rc-invoice');
    sel.innerHTML = '<option value="">على الحساب</option>' + list.map(function (o) {
      return '<option value="' + esc(o.invoice) + '">' + esc(o.invoice) + ' — متبقي ' + fmt(o.remaining) + '</option>';
    }).join('');
  }, function () {});
}

function receiptSave() {
  var btn = document.getElementById('rc-save');
  btn.disabled = true;
  call('receipts.create', {
    customer: document.getElementById('rc-cust').value,
    invoice: document.getElementById('rc-invoice').value,
    amount: num(document.getElementById('rc-amount').value),
    method: document.getElementById('rc-method').value,
    account: document.getElementById('rc-account').value,
    notes: document.getElementById('rc-notes').value
  }).then(function () {
    toast('تم تسجيل التحصيل');
    return loadAll().then(function () { go('home'); });
  }).catch(function (e) { btn.disabled = false; toast(e.message, true); });
}

/* ---------- السداد لمورد ---------- */
function screenPayment() {
  if (!can('payments.create')) return '<div class="card">ليس لديك صلاحية السداد</div>';
  var sups = S.d.suppliers || [];
  var h = '<div class="card"><h2>سداد لمورد</h2>' +
    '<label>المورد</label><select id="pm-sup" onchange="loadSupplierInvoices()">' +
    sups.map(function (s) {
      return '<option value="' + esc(s['كود المورد']) + '">' + esc(s['الاسم']) +
        (num(s['المستحق']) > 0 ? ' — مستحق ' + fmt(s['المستحق']) : '') + '</option>';
    }).join('') + '</select>' +
    '<label>فاتورة الشراء (اختياري)</label><select id="pm-invoice"><option value="">على الحساب</option></select>' +
    '<label>المبلغ</label><input id="pm-amount" type="number" inputmode="decimal" step="any">' +
    '<div class="row2"><div><label>طريقة الدفع</label><select id="pm-method"><option>نقدي</option>' +
    '<option>تحويل بنكي</option></select></div><div><label>الحساب</label><select id="pm-account">' +
    (S.d.accounts || []).map(function (a) { return '<option>' + esc(a) + '</option>'; }).join('') +
    '</select></div></div>' +
    '<label>ملاحظات</label><input id="pm-notes">' +
    '<button class="btn" id="pm-save" onclick="paymentSave()">تسجيل السداد</button></div>';
  setTimeout(loadSupplierInvoices, 0);
  return h;
}

function loadSupplierInvoices() {
  var el = document.getElementById('pm-sup');
  if (!el) return;
  cachedCall('purchases.list', { supplier: el.value }, function (list) {
    var sel = document.getElementById('pm-invoice');
    sel.innerHTML = '<option value="">على الحساب</option>' + list.map(function (p) {
      return '<option value="' + esc(p['رقم الفاتورة']) + '">' + esc(p['رقم الفاتورة']) + ' — متبقي ' +
        fmt(p['المتبقي']) + '</option>';
    }).join('');
  }, function () {});
}

function paymentSave() {
  var btn = document.getElementById('pm-save');
  btn.disabled = true;
  call('payments.create', {
    supplier: document.getElementById('pm-sup').value,
    invoice: document.getElementById('pm-invoice').value,
    amount: num(document.getElementById('pm-amount').value),
    method: document.getElementById('pm-method').value,
    account: document.getElementById('pm-account').value,
    notes: document.getElementById('pm-notes').value
  }).then(function () {
    toast('تم تسجيل السداد');
    return loadAll().then(function () { go('home'); });
  }).catch(function (e) { btn.disabled = false; toast(e.message, true); });
}

/* ---------- مصروف / إيراد آخر ---------- */
function screenExpense() {
  if (!can('expenses.create')) return '<div class="card">ليس لديك صلاحية تسجيل المصروفات</div>';
  var cats = S.d.expenseCategories || [];
  return '<div class="card"><h2>مصروف أو إيراد آخر</h2>' +
    '<div class="row2"><div><label>النوع</label><select id="ex-kind"><option>مصروف</option><option>إيراد</option></select></div>' +
    '<div><label>التصنيف</label><select id="ex-cat">' + cats.map(function (c) {
      return '<option>' + esc(c) + '</option>';
    }).join('') + '</select></div></div>' +
    '<label>المبلغ</label><input id="ex-amount" type="number" inputmode="decimal" step="any">' +
    '<div class="row2"><div><label>طريقة الدفع</label><select id="ex-method"><option>نقدي</option>' +
    '<option>تحويل بنكي</option><option>آجل</option></select></div><div><label>الحساب</label><select id="ex-account">' +
    (S.d.accounts || []).map(function (a) { return '<option>' + esc(a) + '</option>'; }).join('') +
    '</select></div></div>' +
    '<label>الجهة</label><input id="ex-party">' +
    '<label>ملاحظات</label><input id="ex-notes">' +
    '<button class="btn" id="ex-save" onclick="expenseSave()">تسجيل</button></div>';
}

function expenseSave() {
  var btn = document.getElementById('ex-save');
  btn.disabled = true;
  call('expenses.create', {
    kind: document.getElementById('ex-kind').value,
    category: document.getElementById('ex-cat').value,
    amount: num(document.getElementById('ex-amount').value),
    method: document.getElementById('ex-method').value,
    account: document.getElementById('ex-account').value,
    party: document.getElementById('ex-party').value,
    notes: document.getElementById('ex-notes').value
  }).then(function () {
    toast('تم التسجيل');
    return loadAll().then(function () { go('home'); });
  }).catch(function (e) { btn.disabled = false; toast(e.message, true); });
}

/* ---------- المخزون ---------- */
function screenStock() {
  var items = S.d.items || [];
  var locs = S.d.locations || [];
  var total = 0;
  for (var i = 0; i < items.length; i++) total += num(items[i]['قيمة المخزون']);
  var h = '<div class="card"><h2>قيمة المخزون</h2>' +
    '<div class="kpis">' + kpi('إجمالي القيمة', money(total)) +
    kpi('عدد الأصناف', String(items.length)) + '</div>' +
    '<div class="btn-row" style="margin-top:10px">' +
    '<button class="btn secondary" onclick="openTransfer()">تحويل بين المواقع</button>' +
    '<button class="btn secondary" onclick="openCount()">جرد وتسوية</button></div></div>';

  h += '<div class="card"><h2>أرصدة الأصناف</h2><div class="scroll-x"><table>' +
    '<tr><th>الصنف</th><th>الرصيد</th><th>متوسط التكلفة</th><th>القيمة</th><th></th></tr>' +
    items.map(function (it) {
      var locs2 = (it['الأرصدة'] || []).filter(function (l) { return Math.abs(num(l.qty)) > 0.0001; })
        .map(function (l) { return esc(l.name) + ': ' + esc(l.display || fmt(l.qty)); }).join(' | ');
      return '<tr><td>' + esc(it['الاسم']) + (it['منخفض'] ? ' <span class="badge bad">منخفض</span>' : '') +
        '<div class="small">' + (locs2 || '—') + '</div></td>' +
        '<td class="num">' + esc(it['عرض الرصيد'] || (fmt(it['الرصيد']) + ' ' + it['وحدة المخزون'])) + '</td>' +
        '<td class="num">' + fmt(it['متوسط التكلفة']) + '</td>' +
        '<td class="num">' + fmt(it['قيمة المخزون']) + '</td>' +
        '<td><span class="link" onclick="openQtyEdit(\'' + esc(it['كود الصنف']) + '\')">تعديل الكمية</span></td></tr>';
    }).join('') + '</table></div></div>';

  h += '<div class="card"><h2>آخر الحركات</h2><button class="btn secondary" onclick="loadMoves()">عرض الحركات</button>' +
    '<div id="moves-box"></div></div>';
  return h;
}

function loadMoves() {
  cachedCall('stock.moves', { limit: 40 }, function (rows) {
    var h = rows.length ? '<div class="scroll-x"><table><tr><th>التاريخ</th><th>الصنف</th><th>النوع</th>' +
      '<th>الكمية</th><th>المستند</th></tr>' + rows.map(function (m) {
        return '<tr><td>' + esc(m['التاريخ']) + '</td><td>' + esc(m['كود الصنف']) + '</td><td>' +
          esc(m['نوع الحركة']) + '</td><td class="num">' + fmt(m['الكمية']) + '</td><td>' + esc(m['المستند']) + '</td></tr>';
      }).join('') + '</table></div>' : '<div class="empty">لا حركات</div>';
    document.getElementById('moves-box').innerHTML = h;
  }, function (e) { toast(e.message, true); });
}

function openTransfer() {
  var items = S.d.items || [], locs = S.d.locations || [];
  openModal('<h2>تحويل بين المواقع</h2>' +
    '<label>الصنف</label><select id="tr-item" onchange="transferItemChange()">' + items.map(function (i) {
      return '<option value="' + esc(i['كود الصنف']) + '">' + esc(i['الاسم']) + '</option>';
    }).join('') + '</select>' +
    '<div class="row2"><div><label>من</label><select id="tr-from">' + locs.map(function (l) {
      return '<option value="' + esc(l['كود الموقع']) + '">' + esc(l['الاسم']) + '</option>';
    }).join('') + '</select></div><div><label>إلى</label><select id="tr-to">' + locs.map(function (l) {
      return '<option value="' + esc(l['كود الموقع']) + '">' + esc(l['الاسم']) + '</option>';
    }).join('') + '</select></div></div>' +
    '<div class="row2"><div><label>الكمية</label><input id="tr-qty" type="number" inputmode="decimal" step="any"></div>' +
    '<div><label>الوحدة</label><select id="tr-unit"><option>وحدة المخزون</option></select></div></div>' +
    '<label>ملاحظات</label><input id="tr-notes">' +
    '<button class="btn" onclick="saveTransfer()">تنفيذ التحويل</button>' +
    '<button class="btn ghost" onclick="closeModal()">إلغاء</button>');
  setTimeout(transferItemChange, 0);
}

function transferItemChange() {
  var item = findItem(document.getElementById('tr-item').value);
  var sel = document.getElementById('tr-unit');
  if (!item || !sel) return;
  sel.innerHTML = (item['الوحدات'] || []).map(function (u) {
    return '<option value="' + esc(u['الوحدة']) + '">' + esc(u['الوحدة']) + '</option>';
  }).join('');
}

function saveTransfer() {
  var item = findItem(document.getElementById('tr-item').value);
  var tu = document.getElementById('tr-unit');
  var tf = item && tu ? unitFactor(item, tu.value) : 1;
  call('stock.transfer', {
    itemCode: document.getElementById('tr-item').value,
    from: document.getElementById('tr-from').value,
    to: document.getElementById('tr-to').value,
    qty: q4(num(document.getElementById('tr-qty').value) * tf),
    notes: document.getElementById('tr-notes').value
  }).then(function (res) {
    closeModal();
    toast('تم التحويل: ' + fmt(res.qtyBase));
    return loadAll().then(function () { go('stock'); });
  }).catch(function (e) { toast(e.message, true); });
}

function openCount() {
  var items = S.d.items || [], locs = S.d.locations || [];
  openModal('<h2>جرد وتسوية</h2>' +
    '<label>الموقع</label><select id="cn-loc">' + locs.map(function (l) {
      return '<option value="' + esc(l['كود الموقع']) + '">' + esc(l['الاسم']) + '</option>';
    }).join('') + '</select>' +
    '<label>الصنف</label><select id="cn-item" onchange="countItemChange()">' + items.map(function (i) {
      return '<option value="' + esc(i['كود الصنف']) + '">' + esc(i['الاسم']) + '</option>';
    }).join('') + '</select>' +
    '<div class="row2"><div><label>الرصيد الفعلي بعد العد</label><input id="cn-actual" type="number" inputmode="decimal" step="any" oninput="countItemChange()"></div>' +
    '<div><label>الوحدة</label><select id="cn-unit" onchange="countItemChange()"></select></div></div>' +
    '<div class="hint" id="cn-conv"></div>' +
    '<label>السبب</label><input id="cn-reason" value="جرد دوري">' +
    '<div class="hint">يُسجل الفرق كحركة موثقة في سجل الجرد، ولا يمكن تعديل الرصيد مباشرة.</div>' +
    '<button class="btn" onclick="saveCount()">تسجيل الجرد</button>' +
    '<button class="btn ghost" onclick="closeModal()">إلغاء</button>');
  setTimeout(countItemChange, 0);
}

function countItemChange() {
  var item = findItem(document.getElementById('cn-item').value);
  var sel = document.getElementById('cn-unit');
  if (!item || !sel) return;
  var us = item['الوحدات'] || [];
  var keep = sel.value;
  sel.innerHTML = us.map(function (u) {
    return '<option value="' + esc(u['الوحدة']) + '">' + esc(u['الوحدة']) + '</option>';
  }).join('');
  var du = defaultUnit(item, 'purchase');
  sel.value = (keep && unitFactor(item, keep) !== 1) || !du ? (keep || item['وحدة المخزون']) : du;
  var qty = num(document.getElementById('cn-actual').value);
  var f = unitFactor(item, sel.value);
  document.getElementById('cn-conv').textContent = qty && f !== 1 ?
    'يعادل ' + stockText(item, q4(qty * f)) : '';
}

function saveCount() {
  var item = findItem(document.getElementById('cn-item').value);
  var cu = document.getElementById('cn-unit');
  var cf = item && cu ? unitFactor(item, cu.value) : 1;
  call('stock.count', {
    location: document.getElementById('cn-loc').value,
    lines: [{ itemCode: document.getElementById('cn-item').value,
      actualQty: q4(num(document.getElementById('cn-actual').value) * cf) }],
    reason: document.getElementById('cn-reason').value
  }).then(function (res) {
    closeModal();
    var r = res.results[0];
    toast('الجرد: دفتري ' + fmt(r.book) + ' — فعلي ' + fmt(r.actual) + ' — فرق ' + fmt(r.diff));
    return loadAll().then(function () { go('stock'); });
  }).catch(function (e) { toast(e.message, true); });
}

/* ---------- تعديل كمية المخزون يدويًا ---------- */
var QE = null;

function openQtyEdit(code) {
  var it = findItem(code);
  if (!it) return toast('الصنف غير موجود', true);
  var allLocs = S.d.locations || [];
  var balances = it['الأرصدة'] || [];
  var firstWithStock = null;
  for (var i = 0; i < balances.length; i++) {
    if (Math.abs(num(balances[i].qty)) > 0.0001) { firstWithStock = balances[i].loc; break; }
  }
  var defLoc = firstWithStock || it['الموقع الافتراضي'] || (allLocs[0] ? allLocs[0]['كود الموقع'] : '');
  var base = it['وحدة المخزون'];
  var units = [];
  var us = it['الوحدات'] || [];
  for (var u = 0; u < us.length; u++) {
    if (us[u]['الوحدة'] && units.indexOf(us[u]['الوحدة']) < 0) units.push(us[u]['الوحدة']);
  }
  if (units.indexOf(base) < 0) units.unshift(base);
  QE = { item: it };
  var locOpts = allLocs.map(function (l) {
    var b = 0;
    for (var k = 0; k < balances.length; k++) if (balances[k].loc === l['كود الموقع']) b = num(balances[k].qty);
    return '<option value="' + esc(l['كود الموقع']) + '"' + (l['كود الموقع'] === defLoc ? ' selected' : '') + '>' +
      esc(l['الاسم']) + ' — ' + fmt(b) + ' ' + esc(base) + '</option>';
  }).join('');
  openModal('<h2>تعديل الكمية — ' + esc(it['الاسم']) + '</h2>' +
    '<div class="small">' + esc(it['كود الصنف']) + ' — وحدة المخزون: ' + esc(base) + '</div>' +
    '<label>الموقع</label><select id="qe-loc" onchange="qeRefresh()">' + locOpts + '</select>' +
    '<div class="total-box"><div class="r"><span>الكمية الحالية</span><span class="num" id="qe-cur">—</span></div>' +
    '<div class="r"><span>الكمية الجديدة</span><span class="num" id="qe-new">—</span></div>' +
    '<div class="r big"><span>الفرق</span><span class="num" id="qe-diff">—</span></div></div>' +
    '<div class="row2"><div><label>الكمية الجديدة</label>' +
    '<input id="qe-qty" type="number" inputmode="decimal" step="any" oninput="qeRefresh()"></div>' +
    '<div><label>الوحدة</label><select id="qe-unit" onchange="qeRefresh()">' + units.map(function (x) {
      return '<option' + (x === base ? ' selected' : '') + '>' + esc(x) + '</option>';
    }).join('') + '</select></div></div>' +
    '<label>السبب</label><select id="qe-reason">' +
    '<option>رصيد افتتاحي</option><option>جرد</option><option>تالف</option>' +
    '<option>خطأ إدخال</option><option>غير ذلك</option></select>' +
    '<label>ملاحظات (اختياري)</label><input id="qe-notes">' +
    '<div class="hint">يتسجل في سجل العمليات: مين عدّل، وامتى، والكمية قبل وبعد، والسبب.</div>' +
    '<button class="btn" onclick="saveQtyEdit()">حفظ التعديل</button>' +
    '<button class="btn ghost" onclick="closeModal()">إلغاء</button>');
  qeRefresh();
}

function qeBook(loc) {
  var balances = QE.item['الأرصدة'] || [];
  for (var i = 0; i < balances.length; i++) if (balances[i].loc === loc) return num(balances[i].qty);
  return 0;
}

function qeRefresh() {
  if (!QE) return;
  var elLoc = document.getElementById('qe-loc');
  var elUnit = document.getElementById('qe-unit');
  var elQty = document.getElementById('qe-qty');
  if (!elLoc || !elUnit || !elQty) return;
  var base = QE.item['وحدة المخزون'];
  var book = qeBook(elLoc.value);
  var raw = elQty.value;
  var has = String(raw).trim() !== '';
  var newBase = q4(num(raw) * unitFactor(QE.item, elUnit.value));
  var diff = q4(newBase - book);
  document.getElementById('qe-cur').textContent = fmt(book) + ' ' + base;
  document.getElementById('qe-new').textContent = has ? (fmt(newBase) + ' ' + base) : '—';
  var d = document.getElementById('qe-diff');
  d.textContent = has ? ((diff > 0 ? '+' : '') + fmt(diff) + ' ' + base) : '—';
  d.style.color = !has ? '' : (diff > 0 ? '#157347' : (diff < 0 ? '#b02a37' : ''));
}

function saveQtyEdit() {
  if (!QE) return;
  var loc = document.getElementById('qe-loc').value;
  var unit = document.getElementById('qe-unit').value;
  var raw = document.getElementById('qe-qty').value;
  if (String(raw).trim() === '') return toast('اكتب الكمية الجديدة', true);
  var reason = document.getElementById('qe-reason').value;
  var notes = document.getElementById('qe-notes').value;
  call('stock.setQty', { itemCode: QE.item['كود الصنف'], location: loc, unit: unit,
    qty: num(raw), reason: reason, notes: notes }).then(function (res) {
    closeModal();
    toast('تم التعديل: ' + fmt(res.before) + ' ← ' + fmt(res.after) + ' ' + (res.unit || ''));
    return loadAll().then(function () { go('stock'); });
  }).catch(function (e) { toast(e.message, true); });
}

/* ---------- الأصناف ---------- */
function screenItems() {
  var items = S.d.items || [];
  var h = '<div class="card"><h2>الأصناف — التكلفة وسعر البيع</h2>' +
    '<div class="hint">التكلفة = متوسط تكلفة الشراء المحسوب من فواتير الشراء. سعر البيع بتحدده أنت.</div>' +
    '<button class="btn secondary" onclick="openItemForm()">إضافة صنف جديد</button>' +
    '<div class="scroll-x" style="margin-top:10px"><table><tr><th>الصنف</th><th>الوحدة</th>' +
    '<th>التكلفة</th><th>سعر البيع</th><th>ربح الوحدة</th><th>الكاشير</th><th></th></tr>' +
    items.map(function (i) {
      var code = i['كود الصنف'];
      var hid = isHidden(code);
      var cost = num(i['متوسط التكلفة']), price = num(i['سعر البيع الافتراضي']);
      var unitProfit = q4(price - cost);
      return '<tr><td>' + esc(i['الاسم']) + '<div class="small">' + esc(code) + ' — ' +
        esc(i['التصنيف']) + '</div></td><td>' + esc(i['وحدة المخزون']) + '</td>' +
        '<td class="num">' + fmt(cost) + '</td>' +
        '<td class="num">' + (price > 0 ? fmt(price) : '<span class="small">غير محدد</span>') + '</td>' +
        '<td class="num" style="color:' + (price > 0 && unitProfit < 0 ? '#b00020' : '#0f5132') + '">' +
        (price > 0 ? fmt(unitProfit) : '—') + '</td>' +
        '<td>' + (hid ? '<span class="small">مخفي</span>' : '<span class="small">ظاهر</span>') + '</td>' +
        '<td><button class="mini" onclick="quickPrice(\'' + esc(code) + '\')">سعر البيع</button>' +
        '<button class="mini" onclick="openItemForm(\'' + esc(code) + '\')">تعديل</button>' +
        '<button class="mini" onclick="toggleHidden(\'' + esc(code) + '\')">' + (hid ? 'إظهار' : 'إخفاء') + '</button>' +
        '<button class="mini red" onclick="deleteItemUI(\'' + esc(code) + '\',\'' + esc(i['الاسم']) + '\')">حذف</button></td></tr>';
    }).join('') + '</table></div></div>';
  return h;
}

function quickPrice(code) {
  var item = findItem(code);
  if (!item) return;
  var v = prompt('سعر البيع الجديد للوحدة (' + (item['وحدة المخزون'] || '') + '):',
    num(item['سعر البيع الافتراضي']) || '');
  if (v === null) return;
  var units = (item['الوحدات'] || []).map(function (u) {
    return { unit: u['الوحدة'], factor: num(u['المعامل']), usage: u['نوع الاستخدام'],
      defaultPurchase: u['افتراضية للشراء'], defaultSale: u['افتراضية للبيع'], notes: u['ملاحظات'] };
  });
  call('items.save', {
    code: code, name: item['الاسم'], category: item['التصنيف'], baseUnit: item['وحدة المخزون'],
    defaultLocation: item['الموقع الافتراضي'], minQty: num(item['حد التنبيه']),
    defaultSalePrice: num(v), units: units
  }).then(function () {
    toast('تم تعديل سعر البيع');
    return loadAll().then(function () { go('items'); });
  }).catch(function (e) { toast(e.message, true); });
}

function hiddenList() {
  var raw = (S.d.settings && S.d.settings['إخفاء من الكاشير']) || '';
  return raw.split(',').map(function (x) { return x.trim(); }).filter(function (x) { return x; });
}

function isHidden(code) { return hiddenList().indexOf(code) >= 0; }

function toggleHidden(code) {
  var l = hiddenList();
  var i = l.indexOf(code);
  if (i >= 0) l.splice(i, 1); else l.push(code);
  var val = l.join(',');
  call('settings.save', { settings: { 'إخفاء من الكاشير': val } }).then(function () {
    if (!S.d.settings) S.d.settings = {};
    S.d.settings['إخفاء من الكاشير'] = val;
    toast(i >= 0 ? 'ظهر تاني في الكاشير' : 'اتخفى من الكاشير');
    go('items');
  }).catch(function (e) { toast(e.message, true); });
}

function deleteItemUI(code, name) {
  call('items.usage', { code: code }).then(function (u) {
    var sales = u.sales || 0, pur = u.purchases || 0, mv = u.moves || 0;
    var msg = 'تحذير: ' + name + ' مستخدم في ' + (sales + pur + mv) + ' حركة' +
      ' (فواتير بيع ' + sales + '، مشتريات ' + pur + '، حركات مخزون ' + mv + ').' +
      '\nلو حذفته هيفضل اسمه في الفواتير القديمة. تحذفه؟';
    if (!confirm(msg)) return;
    call('items.delete', { code: code }).then(function (r) {
      toast('تم حذف ' + (r && r.name ? r.name : name));
      return loadAll().then(function () { go('items'); });
    }).catch(function (e) { toast(e.message, true); });
  }).catch(function (e) { toast(e.message, true); });
}

function openItemForm(code) {
  var item = code ? findItem(code) : null;
  var locs = S.d.locations || [];
  var unitsText = item ? (item['الوحدات'] || []).map(function (u) {
    return u['الوحدة'] + ':' + u['المعامل'];
  }).join('\n') : '';
  openModal('<h2>' + (item ? 'تعديل صنف' : 'صنف جديد') + '</h2>' +
    '<label>الاسم</label><input id="it-name" value="' + esc(item ? item['الاسم'] : '') + '">' +
    '<div class="row2"><div><label>التصنيف</label><input id="it-cat" value="' + esc(item ? item['التصنيف'] : '') + '"></div>' +
    '<div><label>وحدة المخزون</label><input id="it-base" value="' + esc(item ? item['وحدة المخزون'] : '') + '"></div></div>' +
    '<div class="row2"><div><label>الموقع الافتراضي</label><select id="it-loc">' + locs.map(function (l) {
      return '<option value="' + esc(l['كود الموقع']) + '"' + (item && item['الموقع الافتراضي'] === l['كود الموقع'] ? ' selected' : '') +
        '>' + esc(l['الاسم']) + '</option>';
    }).join('') + '</select></div>' +
    '<div><label>حد التنبيه</label><input id="it-min" type="number" inputmode="decimal" step="any" value="' +
    (item ? num(item['حد التنبيه']) : 0) + '"></div></div>' +
    '<div class="row2"><div><label>سعر الشراء (التكلفة)</label><input id="it-cost" type="number" inputmode="decimal" step="any" ' +
      (item ? 'readonly ' : '') + 'value="' + (item ? num(item['متوسط التكلفة']) : '') + '" oninput="itemMargin()"></div>' +
    '<div><label>سعر البيع</label><input id="it-price" type="number" inputmode="decimal" step="any" value="' +
      (item ? num(item['سعر البيع الافتراضي']) : '') + '" oninput="itemMargin()"></div></div>' +
    '<div class="hint" id="it-margin"></div>' +
    '<label>الوحدات والتحويلات (كل سطر: الوحدة:المعامل)</label>' +
    '<textarea id="it-units" rows="5">' + esc(unitsText) + '</textarea>' +
    '<div class="hint">مثال رمل: متر:1 ثم نقلة:48 ثم جرار:4 ثم عزاقة:2 ثم كاريتة:1 — مثال أسمنت: كجم:1 ثم شيكارة:50 ثم طن:1000</div>' +
    '<button class="btn" onclick="saveItem(\'' + esc(code || '') + '\')">حفظ</button>' +
    '<button class="btn ghost" onclick="closeModal()">إلغاء</button>');
  setTimeout(itemMargin, 0);
}

function itemMargin() {
  var box = document.getElementById('it-margin');
  if (!box) return;
  var c = num((document.getElementById('it-cost') || {}).value);
  var p = num((document.getElementById('it-price') || {}).value);
  if (!(p > 0)) { box.textContent = 'اكتب سعر البيع — هو اللي هيظهر في شاشة البيع.'; return; }
  var d = q4(p - c);
  box.innerHTML = 'الربح للوحدة: <b style="color:' + (d < 0 ? '#b00020' : '#0f5132') + '">' +
    (d < 0 ? 'خسارة ' : '') + fmt(Math.abs(d)) + ' ' + esc(cur()) + '</b>' +
    (c > 0 ? ' — نسبة الربح ' + fmt(q4(d / p * 100)) + '%' : '');
}

function saveItem(code) {
  var lines = (document.getElementById('it-units').value || '').split('\n');
  var units = [];
  for (var i = 0; i < lines.length; i++) {
    var p = lines[i].split(':');
    if (p.length >= 2 && p[0].trim()) {
      units.push({ unit: p[0].trim(), factor: num(p[1]), usage: 'شراء وبيع',
        defaultPurchase: i === 0 ? 'نعم' : 'لا', defaultSale: i === 0 ? 'نعم' : 'لا' });
    }
  }
  call('items.save', {
    code: code, name: document.getElementById('it-name').value,
    category: document.getElementById('it-cat').value,
    baseUnit: document.getElementById('it-base').value,
    defaultLocation: document.getElementById('it-loc').value,
    minQty: num(document.getElementById('it-min').value),
    avgCost: num((document.getElementById('it-cost') || {}).value),
    defaultSalePrice: num(document.getElementById('it-price').value),
    units: units
  }).then(function () {
    closeModal(); toast('تم الحفظ');
    return loadAll().then(function () { go('items'); });
  }).catch(function (e) { toast(e.message, true); });
}

/* ---------- العملاء ---------- */
function screenCustomers() {
  var list = S.d.customers || [];
  var totalDue = 0;
  for (var i = 0; i < list.length; i++) if (num(list[i]['الرصيد المستحق']) > 0) totalDue += num(list[i]['الرصيد المستحق']);
  var h = '<div class="card"><h2>العملاء</h2>' +
    '<div class="kpis">' + kpi('عدد العملاء', String(list.length)) +
    kpi('إجمالي المستحق ليّا', money(totalDue), totalDue > 0 ? 'warn' : 'good') + '</div>' +
    '<div class="btn-row" style="margin:10px 0">' +
    '<button class="btn secondary" onclick="openCustomerForm()">عميل جديد</button>' +
    '<button class="btn secondary" onclick="go(\'reports\')">تقرير فلوس ليّا وفلوس عليّا</button></div>' +
    (list.length ? '<div class="scroll-x"><table><tr><th>العميل</th><th>الهاتف</th>' +
    '<th>المستحق</th><th>آخر عملية</th><th>آخر دفعة</th><th></th></tr>' + list.map(function (c) {
      var due = num(c['الرصيد المستحق']);
      return '<tr><td>' + esc(c['الاسم']) + '<div class="small">' + esc(c['كود العميل']) + '</div></td>' +
        '<td dir="ltr">' + esc(c['الهاتف']) + '</td>' +
        '<td class="num" style="color:' + (due > 0 ? '#b00020' : '#0f5132') + '">' + fmt(due) + '</td>' +
        '<td>' + esc(c['آخر عملية'] || '—') + (c['آخر فاتورة'] ? '<div class="small">' + esc(c['آخر فاتورة']) + '</div>' : '') + '</td>' +
        '<td>' + esc(c['آخر دفعة'] || '—') + '</td>' +
        '<td><span class="link" onclick="go(\'customer\',{code:\'' + esc(c['كود العميل']) + '\'})">كشف</span>' +
        (c['الهاتف'] ? ' <span class="link" onclick="waCustomer(\'' + esc(c['كود العميل']) + '\')">واتساب</span>' : '') +
        '</td></tr>';
    }).join('') + '</table></div>' : '<div class="empty">مفيش عملاء لسه — أضف عميل أو سجّل بيع باسمه.</div>') +
    '</div>';
  return h;
}

function openCustomerForm(pick) {
  window._custPick = !!pick;
  openModal('<h2>عميل جديد</h2>' +
    '<label>الاسم</label><input id="cu-name">' +
    '<label>الهاتف</label><input id="cu-phone" inputmode="tel" dir="ltr" placeholder="01xxxxxxxxx">' +
    '<label>العنوان</label><input id="cu-address">' +
    '<div class="row2"><div><label>رصيد افتتاحي</label><input id="cu-open" type="number" step="any"></div>' +
    '<div><label>حد ائتماني</label><input id="cu-limit" type="number" step="any"></div></div>' +
    '<button class="btn" onclick="saveCustomer()">حفظ</button>' +
    '<button class="btn ghost" onclick="closeModal()">إلغاء</button>');
}

function saveCustomer() {
  call('customers.save', {
    name: document.getElementById('cu-name').value,
    phone: document.getElementById('cu-phone').value,
    address: document.getElementById('cu-address').value,
    openingBalance: num(document.getElementById('cu-open').value),
    creditLimit: num(document.getElementById('cu-limit').value)
  }).then(function (rec) {
    closeModal(); toast('تم إضافة العميل');
    var pick = !!window._custPick;
    window._custPick = false;
    return loadAll().then(function () {
      if (pick) { Sale.pickCustomer = rec['كود العميل']; go('sale'); }
      else go('customers');
    });
  }).catch(function (e) { toast(e.message, true); });
}

function screenCustomer() {
  var code = S.params.code;
  var h = '<div class="card"><h2>كشف حساب</h2><div id="st-box" class="empty">جارٍ التحميل…</div></div>';
  setTimeout(function () {
    cachedCall('customers.statement', { code: code }, function (res) {
      var rows = res.rows || [];
      var sm = res.summary || {};
      var html = shopHeader() + '<div class="kpis">' + kpi('العميل', res.customer['الاسم']) +
        (res.customer['الهاتف'] ? kpi('التليفون', res.customer['الهاتف']) : '') +
        kpi('عدد الفواتير', String(num(sm.invoices))) +
        kpi('إجمالي الفواتير', money(num(sm.sales))) +
        kpi('إجمالي المدفوع', money(num(sm.paid)), 'good') +
        (num(sm.returns) ? kpi('المرتجعات', money(num(sm.returns)), 'warn') : '') +
        kpi('المستحق', money(res.balance), res.balance > 0 ? 'warn' : 'good') + '</div>' +
        '<div class="scroll-x" style="margin-top:10px"><table><tr><th>التاريخ</th><th>البيان والأصناف</th>' +
        '<th>مدين</th><th>دائن</th><th>الرصيد</th><th></th></tr>' +
        rows.map(function (r) {
          var extra = r.details ? '<div class="small" style="color:#0f5132">' + esc(r.details) + '</div>' : '';
          var del = (r.type === 'تحصيل' && r.refId && can('receipts.create'))
            ? '<button class="btn ghost" style="font-size:11px;padding:2px 8px" onclick="deleteReceipt(\'' + esc(r.refId) + '\',\'' + esc(code) + '\')">حذف</button>' : '';
          return '<tr><td>' + esc(r.date) + '</td><td>' + esc(r.type) + '<div class="small">' + esc(r.ref) +
            '</div>' + extra + '</td><td class="num">' + (num(r.debit) ? fmt(r.debit) : '') + '</td>' +
            '<td class="num">' + (num(r.credit) ? fmt(r.credit) : '') + '</td>' +
            '<td class="num">' + fmt(r.balance) + '</td><td>' + del + '</td></tr>';
        }).join('') + '</table></div>';
      var box = document.getElementById('st-box');
      if (box) { box.className = ''; box.innerHTML = html; }
    }, function (e) { toast(e.message, true); });
  }, 0);
  return h;
}

/* ---------- الموردون ---------- */
function screenSuppliers() {
  var list = S.d.suppliers || [];
  var h = '<div class="card"><h2>الموردون</h2>' +
    '<button class="btn secondary" onclick="openSupplierForm()">مورد جديد</button>' +
    '<div class="scroll-x" style="margin-top:10px"><table><tr><th>المورد</th><th>التليفون</th>' +
    '<th>المستحق</th><th></th></tr>' + list.map(function (s) {
      var code = s['كود المورد'];
      return '<tr><td>' + esc(s['الاسم']) + '<div class="small">' + esc(code) + ' — ' + esc(s['النوع']) + '</div></td>' +
        '<td dir="ltr">' + esc(s['الهاتف'] || '—') + '</td><td class="num">' + fmt(s['المستحق']) + '</td>' +
        '<td><button class="mini" onclick="go(\'supplier\',{code:\'' + esc(code) + '\'})">كشف</button>' +
        '<button class="mini" onclick="openSupplierForm(\'' + esc(code) + '\')">تعديل</button>' +
        '<button class="mini wa" onclick="waSupplier(\'' + esc(code) + '\')">واتساب</button>' +
        '<button class="mini red" onclick="deleteSupplierUI(\'' + esc(code) + '\',\'' + esc(s['الاسم']) + '\')">حذف</button></td></tr>';
    }).join('') + '</table></div></div>' +
    '<div class="card"><h2>موردون مكررون</h2><div id="dup-box" class="empty">جارٍ التحميل…</div></div>';
  setTimeout(loadDupSuppliers, 0);
  return h;
}

function loadDupSuppliers() {
  var box = document.getElementById('dup-box');
  if (!box) return;
  var groups = {};
  (S.d.suppliers || []).forEach(function (s) {
    var k = (s['الاسم'] || '').trim();
    if (!k) return;
    (groups[k] = groups[k] || []).push(s);
  });
  var dups = Object.keys(groups).filter(function (k) { return groups[k].length > 1; });
  if (!dups.length) { box.className = ''; box.innerHTML = '<div class="hint">مفيش موردين مكررين</div>'; return; }
  Promise.all(dups.map(function (k) {
    return Promise.all(groups[k].map(function (s) {
      return call('suppliers.usage', { code: s['كود المورد'] }).then(function (u) {
        return { s: s, u: u };
      }).catch(function () { return { s: s, u: { purchases: 0 } }; });
    })).then(function (rows) { return { name: k, rows: rows }; });
  })).then(function (all) {
    box.className = '';
    box.innerHTML = '<div class="scroll-x"><table><tr><th>الاسم</th><th>الموردون (كود — تليفون — عدد الفواتير)</th><th></th></tr>' +
      all.map(function (g) {
        return '<tr><td>' + esc(g.name) + '</td><td>' + g.rows.map(function (r) {
          return esc(r.s['كود المورد']) + ' — ' + esc(r.s['الهاتف'] || 'بدون تليفون') + ' — ' + (r.u.purchases || 0) + ' فاتورة';
        }).join('<br>') + '</td><td>' + g.rows.map(function (r) {
          return '<span class="link" style="color:#b02a37" onclick="deleteSupplierUI(\'' + esc(r.s['كود المورد']) + '\',\'' + esc(r.s['الاسم']) + '\')">حذف ' + esc(r.s['كود المورد']) + '</span>';
        }).join('<br>') + '</td></tr>';
      }).join('') + '</table></div>';
  }).catch(function (e) { box.className = ''; box.innerHTML = '<div class="hint">' + esc(e.message) + '</div>'; });
}

function deleteSupplierUI(code, name) {
  call('suppliers.usage', { code: code }).then(function (u) {
    var pur = u.purchases || 0, pay = u.payments || 0;
    var msg = 'تحذير: ' + name + ' مستخدم في ' + pur + ' فاتورة شراء و' + pay + ' دفعة.' +
      '\nلو حذفته هيفضل اسمه في الفواتير القديمة. تحذفه؟';
    if (!confirm(msg)) return;
    call('suppliers.delete', { code: code }).then(function (r) {
      toast('تم حذف ' + (r && r.name ? r.name : name));
      return loadAll().then(function () { go('suppliers'); });
    }).catch(function (e) { toast(e.message, true); });
  }).catch(function (e) { toast(e.message, true); });
}

function findSupplier(code) {
  var list = S.d.suppliers || [];
  for (var i = 0; i < list.length; i++) if (list[i]['كود المورد'] === code) return list[i];
  return null;
}

function openSupplierForm(code) {
  var sup = code ? findSupplier(code) : null;
  var types = ['مورد مواد', 'ناقل', 'خدمات'];
  var cur = sup ? (sup['النوع'] || 'مورد مواد') : 'مورد مواد';
  if (types.indexOf(cur) < 0) types.push(cur);
  openModal('<h2>' + (sup ? 'تعديل مورد' : 'مورد جديد') + '</h2>' +
    '<label>الاسم</label><input id="su-name" value="' + esc(sup ? sup['الاسم'] : '') + '">' +
    '<label>رقم التليفون</label><input id="su-phone" inputmode="tel" dir="ltr" placeholder="01xxxxxxxxx" value="' + esc(sup ? sup['الهاتف'] : '') + '">' +
    '<label>النوع</label><select id="su-type">' + types.map(function (t) {
      return '<option' + (t === cur ? ' selected' : '') + '>' + esc(t) + '</option>';
    }).join('') + '</select>' +
    '<div class="row2"><div><label>رصيد افتتاحي</label><input id="su-open" type="number" step="any" value="' +
    esc(sup ? num(sup['الرصيد الافتتاحي']) : '') + '"></div>' +
    '<div><label>العنوان</label><input id="su-address" value="' + esc(sup ? sup['العنوان'] : '') + '"></div></div>' +
    '<button class="btn" onclick="saveSupplier(\'' + esc(code || '') + '\')">حفظ</button>' +
    '<button class="btn ghost" onclick="closeModal()">إلغاء</button>');
}

function saveSupplier(code) {
  call('suppliers.save', {
    code: code || '',
    name: document.getElementById('su-name').value,
    phone: document.getElementById('su-phone').value,
    type: document.getElementById('su-type').value,
    openingBalance: num(document.getElementById('su-open').value),
    address: document.getElementById('su-address').value
  }).then(function () {
    closeModal(); toast(code ? 'تم تعديل المورد' : 'تم إضافة المورد');
    return loadAll().then(function () { go('suppliers'); });
  }).catch(function (e) { toast(e.message, true); });
}

/* ---------- واتساب: كشف حساب جاهز ---------- */
function waPhone(raw) {
  var d = String(raw || '').replace(/[٠-٩]/g, function (x) { return String('٠١٢٣٤٥٦٧٨٩'.indexOf(x)); })
    .replace(/[^0-9]/g, '');
  if (!d) return '';
  if (d.indexOf('00') === 0) d = d.slice(2);
  /* رقم دولي أصلاً: 201022325149 */
  if (d.indexOf('20') === 0 && d.length >= 11) return d;
  /* رقم مصري بالصفر: 01022325149 ← 201022325149 */
  if (d.charAt(0) === '0') return '20' + d.slice(1);
  /* رقم مصري اتشال منه الصفر: 1022325149 ← 201022325149 */
  if (d.length === 10 && d.charAt(0) === '1') return '20' + d;
  return d;
}

function waParty(phone, text) {
  waOpen(phone, text);
}

function waOpen(phone, text) {
  var p = waPhone(phone);
  if (!p) return toast('مفيش رقم تليفون مسجل', true);
  window.open('https://wa.me/' + p + '?text=' + encodeURIComponent(text), '_blank');
}

function waStatementText(sup, res) {
  var shop = (S.d.settings && S.d.settings['اسم التشوين']) || 'تشوين مواد البناء';
  var rows = (res && res.rows) || [];
  var credit = 0, debit = 0;
  for (var i = 0; i < rows.length; i++) {
    credit += num(rows[i].credit);
    debit += num(rows[i].debit);
  }
  var bal = num(res ? res.balance : 0);
  var lines = [];
  var shopPhone = (S.d.settings && S.d.settings['رقم تليفون المحل']) || '';
  lines.push('كشف حساب — ' + shop + (shopPhone ? ' (' + shopPhone + ')' : ''));
  lines.push('المورد: ' + (sup['الاسم'] || ''));
  lines.push('تاريخ الكشف: ' + localDate());
  lines.push('');
  lines.push('إجمالي المشتريات: ' + fmt(credit) + ' ' + cur());
  lines.push('إجمالي المسدد: ' + fmt(debit) + ' ' + cur());
  if (bal > 0) lines.push('المتبقي ليك علينا: ' + fmt(bal) + ' ' + cur());
  else if (bal < 0) lines.push('المتبقي لينا عليك: ' + fmt(Math.abs(bal)) + ' ' + cur());
  else lines.push('الحساب مسدد بالكامل ✔');
  return lines.join('\n');
}

function waSupplier(code) {
  var sup = findSupplier(code);
  if (!sup) return toast('المورد غير موجود', true);
  if (!sup['الهاتف']) return toast('ضيف رقم تليفون للمورد الأول', true);
  call('suppliers.statement', { code: code }).then(function (res) {
    waOpen(sup['الهاتف'], waStatementText(sup, res));
  }).catch(function (e) { toast(e.message, true); });
}

function waCustomerText(cust, res) {
  var shop = (S.d.settings && S.d.settings['اسم التشوين']) || 'تشوين مواد البناء';
  var shopPhone = (S.d.settings && S.d.settings['رقم تليفون المحل']) || '';
  var rows = (res && res.rows) || [];
  var bal = num(res ? res.balance : 0);
  var lines = [];
  lines.push('كشف حساب — ' + shop + (shopPhone ? ' (' + shopPhone + ')' : ''));
  lines.push('الأستاذ/ ' + (cust['الاسم'] || ''));
  lines.push('تاريخ الكشف: ' + localDate());
  lines.push('');
  var total = 0, paid = 0;
  for (var i = 0; i < rows.length; i++) {
    total += num(rows[i].debit);
    paid += num(rows[i].credit);
  }
  lines.push('إجمالي الفواتير: ' + fmt(total) + ' ' + cur());
  lines.push('إجمالي المدفوع: ' + fmt(paid) + ' ' + cur());
  if (bal > 0) lines.push('المتبقي عليك: ' + fmt(bal) + ' ' + cur());
  else if (bal < 0) lines.push('لك عندنا: ' + fmt(Math.abs(bal)) + ' ' + cur());
  else lines.push('الحساب مسدد بالكامل ✔');
  return lines.join('\n');
}

function waCustomer(code) {
  var c = findCustomer(code);
  if (!c) return toast('العميل غير موجود', true);
  if (!c['الهاتف']) return toast('ضيف رقم تليفون للعميل الأول', true);
  call('customers.statement', { code: code }).then(function (res) {
    waOpen(c['الهاتف'], waCustomerText(c, res));
  }).catch(function (e) { toast(e.message, true); });
}

function screenSupplier() {
  var code = S.params.code;
  setTimeout(function () {
    call('suppliers.statement', { code: code }).then(function (res) {
      var rows = res.rows || [];
      var html = shopHeader() + '<div class="kpis">' + kpi('المورد', res.supplier['الاسم']) +
        kpi('المستحق', money(res.balance), res.balance > 0 ? 'bad' : 'good') + '</div>' +
        '<div class="scroll-x" style="margin-top:10px"><table><tr><th>التاريخ</th><th>البيان</th>' +
        '<th>مدين</th><th>دائن</th><th>الرصيد</th></tr>' +
        rows.map(function (r) {
          return '<tr><td>' + esc(r.date) + '</td><td>' + esc(r.type) + '<div class="small">' + esc(r.ref) +
            '</div></td><td class="num">' + (num(r.debit) ? fmt(r.debit) : '') + '</td>' +
            '<td class="num">' + (num(r.credit) ? fmt(r.credit) : '') + '</td>' +
            '<td class="num">' + fmt(r.balance) + '</td></tr>';
        }).join('') + '</table></div>';
      var box = document.getElementById('st-box');
      if (box) { box.className = ''; box.innerHTML = html; }
    }, function (e) { toast(e.message, true); });
  }, 0);
  var sup = findSupplier(code);
  return '<div class="card"><h2>كشف حساب مورد</h2>' +
    '<div class="btn-row" style="margin-bottom:10px">' +
    '<button class="btn secondary" onclick="openSupplierForm(\'' + esc(code) + '\')">تعديل المورد</button>' +
    '<button class="btn secondary" onclick="waSupplier(\'' + esc(code) + '\')">إرسال كشف الحساب واتساب</button></div>' +
    (sup && sup['الهاتف'] ? '<div class="hint" dir="ltr">' + esc(sup['الهاتف']) + '</div>' : '<div class="hint">مفيش رقم تليفون مسجل</div>') +
    '<div id="st-box" class="empty">جارٍ التحميل…</div></div>';
}

/* ---------- الخزينة ---------- */
function screenCash() {
  var accounts = S.d.accounts || [];
  var d = S.d.dashboard || {};
  var h = '<div class="card"><h2>أرصدة الحسابات</h2><table>' +
    ((d.cashByAccount || []).map(function (a) {
      return '<tr><td>' + esc(a.account) + '</td><td class="num">' + fmt(a.balance) + ' ' + esc(cur()) + '</td></tr>';
    }).join('')) + '<tr><td><b>الإجمالي</b></td><td class="num"><b>' + fmt(d.cashBalance) + '</b></td></tr>' +
    '</table><div class="btn-row" style="margin-top:10px">' +
    '<button class="btn secondary" onclick="openCashMove(\'transfer\')">تحويل بين الحسابات</button>' +
    '<button class="btn secondary" onclick="openCashMove(\'capital\')">رأس مال / مسحوبات</button></div></div>';

  h += '<div class="card"><h2>كشف الحركة</h2>' +
    '<div class="row2"><div><label>من</label><input id="cs-from" type="date"></div>' +
    '<div><label>إلى</label><input id="cs-to" type="date"></div></div>' +
    '<label>الحساب</label><select id="cs-acc"><option value="">كل الحسابات</option>' +
    accounts.map(function (a) { return '<option>' + esc(a) + '</option>'; }).join('') + '</select>' +
    '<button class="btn secondary" onclick="loadCashStatement()">عرض</button><div id="cs-box"></div></div>';
  return h;
}

function loadCashStatement() {
  cachedCall('cash.statement', {
    from: document.getElementById('cs-from').value,
    to: document.getElementById('cs-to').value,
    account: document.getElementById('cs-acc').value
  }, function (res) {
    var rows = res.rows || [];
    var h = '<div class="scroll-x" style="margin-top:10px"><table><tr><th>التاريخ</th><th>البيان</th>' +
      '<th>وارد</th><th>صادر</th><th>الرصيد</th></tr>' + rows.map(function (r) {
        var m = r.move;
        var inAmt = m['النوع'] === 'مقبوض' ? num(m['المبلغ']) : 0;
        var outAmt = m['النوع'] === 'مدفوع' ? num(m['المبلغ']) : 0;
        return '<tr><td>' + esc(m['التاريخ']) + '</td><td>' + esc(m['التصنيف']) +
          '<div class="small">' + esc(m['الحساب']) + '</div></td><td class="num">' +
          (inAmt ? fmt(inAmt) : '') + '</td><td class="num">' + (outAmt ? fmt(outAmt) : '') +
          '</td><td class="num">' + fmt(r.balance) + '</td></tr>';
      }).join('') + '</table></div>' +
      '<div class="total-box"><div class="r big"><span>الرصيد الختامي</span><span class="num">' +
      fmt(res.closing) + '</span></div></div>';
    document.getElementById('cs-box').innerHTML = rows.length ? h : '<div class="empty">لا حركة في الفترة</div>';
  }, function (e) { toast(e.message, true); });
}

function openCashMove(kind) {
  var accounts = S.d.accounts || [];
  if (kind === 'transfer') {
    openModal('<h2>تحويل بين الحسابات</h2>' +
      '<div class="row2"><div><label>من</label><select id="cf-from">' + accounts.map(function (a) {
        return '<option>' + esc(a) + '</option>';
      }).join('') + '</select></div><div><label>إلى</label><select id="cf-to">' + accounts.map(function (a) {
        return '<option>' + esc(a) + '</option>';
      }).join('') + '</select></div></div>' +
      '<label>المبلغ</label><input id="cf-amount" type="number" step="any">' +
      '<button class="btn" onclick="saveCashTransfer()">تنفيذ</button>' +
      '<button class="btn ghost" onclick="closeModal()">إلغاء</button>');
  } else {
    openModal('<h2>رأس مال / مسحوبات</h2>' +
      '<label>النوع</label><select id="cc-kind"><option>رأس مال</option><option>مسحوبات</option></select>' +
      '<label>الحساب</label><select id="cc-account">' + accounts.map(function (a) {
        return '<option>' + esc(a) + '</option>';
      }).join('') + '</select>' +
      '<label>المبلغ</label><input id="cc-amount" type="number" step="any">' +
      '<label>ملاحظات</label><input id="cc-notes">' +
      '<button class="btn" onclick="saveCashCapital()">تسجيل</button>' +
      '<button class="btn ghost" onclick="closeModal()">إلغاء</button>');
  }
}

function saveCashTransfer() {
  call('cash.transfer', {
    from: document.getElementById('cf-from').value,
    to: document.getElementById('cf-to').value,
    amount: num(document.getElementById('cf-amount').value)
  }).then(function () {
    closeModal(); toast('تم التحويل');
    return loadAll().then(function () { go('cash'); });
  }).catch(function (e) { toast(e.message, true); });
}

function saveCashCapital() {
  call('cash.capital', {
    kind: document.getElementById('cc-kind').value,
    account: document.getElementById('cc-account').value,
    amount: num(document.getElementById('cc-amount').value),
    notes: document.getElementById('cc-notes').value
  }).then(function () {
    closeModal(); toast('تم التسجيل');
    return loadAll().then(function () { go('cash'); });
  }).catch(function (e) { toast(e.message, true); });
}

/* ---------- التقارير ---------- */
/* تاريخ اليوم بتوقيت الجهاز (مش UTC) — عشان الفاتورة بعد نص الليل تاخد تاريخ اليوم الصح */
function localDate() {
  var d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
function todayStr() { return localDate(); }
function monthStart() { return todayStr().slice(0, 8) + '01'; }

function screenReports() {
  return '<div class="card"><h2>الفترة</h2>' +
    '<div class="row2"><div><label>من</label><input id="rp-from" type="date" value="' + monthStart() + '"></div>' +
    '<div><label>إلى</label><input id="rp-to" type="date" value="' + todayStr() + '"></div></div>' +
    '<div class="grid" style="margin-top:10px">' +
    '<div class="tile" onclick="runReport(\'pl\')"><span class="ico">' + ico('reports', 24) + '</span><span>أرباح وخسائر</span></div>' +
    '<div class="tile" onclick="runReport(\'item\')"><span class="ico">' + ico('items', 24) + '</span><span>ربح الأصناف</span></div>' +
    '<div class="tile" onclick="runReport(\'byInvoice\')"><span class="ico">' + ico('reports', 24) + '</span><span>ربح كل فاتورة</span></div>' +
    '<div class="tile" onclick="runReport(\'balances\')"><span class="ico">' + ico('customers', 24) + '</span><span>فلوس ليّا وفلوس عليّا</span></div>' +
    '<div class="tile" onclick="runReport(\'timeline\')"><span class="ico">' + ico('home', 24) + '</span><span>يومي / شهري</span></div>' +
    '<div class="tile" onclick="runReport(\'transport\')"><span class="ico">' + ico('suppliers', 24) + '</span><span>تقرير النقل</span></div>' +
    '<div class="tile" onclick="runReport(\'expenses\')"><span class="ico">' + ico('expense', 24) + '</span><span>المصروفات</span></div>' +
    '<div class="tile" onclick="runReport(\'audit\')"><span class="ico">' + ico('search', 24) + '</span><span>سجل المراجعة</span></div>' +
    '</div></div><div id="rp-box"></div>';
}

function runReport(kind) {
  var from = document.getElementById('rp-from').value;
  var to = document.getElementById('rp-to').value;
  var box = document.getElementById('rp-box');
  box.innerHTML = '<div class="card empty">جارٍ الحساب…</div>';
  var p;
  if (kind === 'pl') p = call('reports.pl', { from: from, to: to }).then(function (r) {
    return '<div class="card"><h2>أرباح وخسائر</h2><table>' +
      row2('إجمالي المبيعات', money(r.grossSales)) +
      row2('الخصومات', money(r.salesDiscount)) +
      row2('مرتجعات البيع', money(r.salesReturns)) +
      row2('صافي المبيعات', money(r.netSales), true) +
      row2('تكلفة البضاعة المباعة', money(r.cogs)) +
      row2('مجمل الربح', money(r.grossProfit), true) +
      row2('إيراد النقل', money(r.transportRevenue)) +
      row2('إيرادات أخرى', money(r.otherIncome)) +
      row2('مصروفات التشغيل', money(r.operatingExpenses)) +
      row2('منها نقل', money(r.transportCost)) +
      row2('صافي الربح / الخسارة', money(r.netProfit), true) +
      '</table><h3>السيولة والمستحقات (منفصلة عن الربح)</h3><table>' +
      row2('نقدية داخلة', money(r.cashFlow['in'])) +
      row2('نقدية خارجة', money(r.cashFlow.out)) +
      row2('صافي التدفق', money(r.cashFlow.net), true) +
      row2('مستحق من العملاء', money(r.receivables)) +
      row2('مستحق للموردين', money(r.payables)) +
      '</table></div>';
  });
  else if (kind === 'item') p = call('reports.byItem', { from: from, to: to }).then(function (rows) {
    return '<div class="card"><h2>ربح الأصناف</h2><div class="scroll-x"><table><tr><th>الصنف</th>' +
      '<th>الكمية</th><th>المبيعات</th><th>التكلفة</th><th>الربح</th><th>%</th></tr>' +
      rows.map(function (r) {
        return '<tr><td>' + esc(r.name) + '</td><td class="num">' + esc(r.display || fmt(r.qtyBase)) + '</td>' +
          '<td class="num">' + fmt(r.sales) + '</td><td class="num">' + fmt(r.cost) + '</td>' +
          '<td class="num">' + fmt(r.profit) + '</td><td class="num">' + fmt(r.margin) + '</td></tr>';
      }).join('') + '</table></div></div>';
  });
  else if (kind === 'byInvoice') p = call('reports.byInvoice', { from: from, to: to }).then(function (rows) {
    var tS = 0, tC = 0, tP = 0;
    for (var i = 0; i < rows.length; i++) { tS += num(rows[i].netMaterials); tC += num(rows[i].cost); tP += num(rows[i].profit); }
    return '<div class="card"><h2>ربح كل فاتورة</h2><div class="scroll-x"><table><tr><th>الفاتورة</th>' +
      '<th>التاريخ</th><th>العميل</th><th>صافي المواد</th><th>التكلفة</th><th>الربح</th></tr>' +
      rows.map(function (r) {
        var loss = num(r.profit) < -0.005;
        return '<tr onclick="openInvoice(\'' + esc(r.invoice) + '\')"><td>' + esc(r.invoice) + '</td>' +
          '<td>' + esc(String(r.date).slice(0, 10)) + '</td><td>' + esc(r.customer) + '</td>' +
          '<td class="num">' + fmt(r.netMaterials) + '</td><td class="num">' + fmt(r.cost) + '</td>' +
          '<td class="num" style="color:' + (loss ? '#b00020' : '#0f5132') + ';font-weight:700">' +
          (loss ? '- ' + fmt(Math.abs(r.profit)) + ' ⚠' : fmt(r.profit)) + '</td></tr>';
      }).join('') +
      '<tr><td colspan="3"><b>الإجمالي</b></td><td class="num"><b>' + fmt(tS) + '</b></td>' +
      '<td class="num"><b>' + fmt(tC) + '</b></td><td class="num" style="color:' + (tP < 0 ? '#b00020' : '#0f5132') +
      '"><b>' + (tP < 0 ? '- ' + fmt(Math.abs(tP)) : fmt(tP)) + '</b></td></tr>' +
      '</table></div>' + (rows.length ? '' : '<div class="empty">مفيش فواتير في الفترة دي</div>') + '</div>';
  });
  else if (kind === 'balances') p = call('reports.balances', {}).then(function (r) {
    var mine = r.receivables || { total: 0, rows: [] };
    var onMe = r.payables || { total: 0, rows: [] };
    function rowsHtml(rows, kind) {
      if (!rows.length) return '<div class="empty">لا يوجد</div>';
      return '<div class="scroll-x"><table><tr><th>الاسم</th><th>التليفون</th><th>المبلغ</th><th></th></tr>' +
        rows.map(function (x) {
          var b = num(x.balance);
          return '<tr><td>' + esc(x.name) + '</td><td dir="ltr">' + esc(x.phone || '') + '</td>' +
            '<td class="num" style="color:' + (b > 0 ? (kind === 'mine' ? '#0f5132' : '#b00020') : '#666') + '">' +
            fmt(b) + '</td><td>' +
            (x.phone ? '<span class="link" onclick="waParty(\'' + esc(x.phone) + '\',\'' +
              (kind === 'mine' ? 'تذكير بمبلغ ' + fmt(b) + ' ' + cur() + ' المستحق على حضرتك. — ' : 'مبلغ ' + fmt(b) + ' ' + cur() + ' المستحق ليكم. — ') +
              esc((S.d.settings || {})['اسم التشوين'] || 'تشوين مواد البناء') + '\')">واتساب</span>' : '') +
            '</td></tr>';
        }).join('') + '</table></div>';
    }
    return '<div class="card"><h2>فلوس ليّا وفلوس عليّا</h2>' +
      '<div class="kpis">' + kpi('فلوس ليّا (عند العملاء)', money(mine.total), 'good') +
      kpi('فلوس عليّا (للموردين)', money(onMe.total), 'bad') +
      kpi('الصافي', money(r.net), num(r.net) >= 0 ? 'good' : 'bad') +
      kpi('رصيد الخزينة', money(r.cash)) + '</div>' +
      '<h3>فلوس ليّا — تفصيل بالاسم</h3>' + rowsHtml(mine.rows, 'mine') +
      '<h3>فلوس عليّا — تفصيل بالاسم</h3>' + rowsHtml(onMe.rows, 'onMe') +
      '<div class="hint">الأرقام دي أرصدة حسابات (اللي لسه ما اتحصّلش واللي لسه ما اتدفعش)، مش ربح.</div></div>';
  });
  else if (kind === 'timeline') p = call('reports.timeline', { from: from, to: to, granularity: 'day' }).then(function (rows) {
    return '<div class="card"><h2>الربح اليومي</h2><div class="scroll-x"><table><tr><th>اليوم</th>' +
      '<th>فواتير</th><th>مبيعات</th><th>ربح</th></tr>' +
      rows.map(function (r) {
        return '<tr><td>' + esc(r.key) + '</td><td class="num">' + r.count + '</td>' +
          '<td class="num">' + fmt(r.sales) + '</td><td class="num">' + fmt(r.profit) + '</td></tr>';
      }).join('') + '</table></div></div>';
  });
  else if (kind === 'transport') p = call('reports.transport', { from: from, to: to }).then(function (r) {
    return '<div class="card"><h2>تقرير النقل</h2><table>' +
      row2('محصل من العملاء (إيراد)', money(r.chargedToCustomer)) +
      row2('تكلفة نقل على التشوين', money(r.depotTransportCost)) +
      row2('صافي نتيجة النقل', money(r.netTransportResult), true) +
      row2('محصل لحساب ناقل خارجي (أمانة)', money(r.chargedForExternalCarrier)) +
      row2('نقل مشتريات في تكلفة المخزون', money(r.purchaseTransportInCost)) +
      row2('مستحق ناقلين غير مسدد', money(r.unpaidTransportExpenses)) +
      '</table><h3>أرصدة الناقلين</h3><table><tr><th>الناقل</th><th>محصل</th><th>مسدد</th><th>المتبقي</th></tr>' +
      (r.carriers || []).map(function (c) {
        return '<tr><td>' + esc(c.carrier) + '</td><td class="num">' + fmt(c.collected) + '</td>' +
          '<td class="num">' + fmt(c.paid) + '</td><td class="num">' + fmt(c.due) + '</td></tr>';
      }).join('') + '</table></div>';
  });
  else if (kind === 'expenses') p = call('reports.expenses', { from: from, to: to }).then(function (r) {
    return '<div class="card"><h2>المصروفات والإيرادات</h2><table><tr><th>التصنيف</th><th>مصروف</th><th>إيراد</th></tr>' +
      (r.byCategory || []).map(function (c) {
        return '<tr><td>' + esc(c.category) + '</td><td class="num">' + fmt(c.expense) + '</td>' +
          '<td class="num">' + fmt(c.income) + '</td></tr>';
      }).join('') + '</table></div>';
  });
  else p = call('reports.audit', { from: from, to: to, limit: 100 }).then(function (rows) {
    return '<div class="card"><h2>سجل المراجعة</h2><div class="scroll-x"><table><tr><th>التاريخ</th>' +
      '<th>المستخدم</th><th>العملية</th><th>التفاصيل</th></tr>' +
      rows.map(function (r) {
        return '<tr><td>' + esc(r['التاريخ']) + '</td><td>' + esc(r['المستخدم']) + '</td><td>' +
          esc(r['العملية']) + '</td><td class="small">' + esc(r['التفاصيل']) + '</td></tr>';
      }).join('') + '</table></div></div>';
  });
  var rk = cKey('report:' + kind, { from: from, to: to });
  var rc = cGet(rk);
  if (rc) box.innerHTML = rc.d;
  p.then(function (html) {
    cSet(rk, html);
    S_LAST = Date.now();
    if (!rc || rc.d !== html) box.innerHTML = html;
    stampRender();
  }).catch(function (e) {
    if (!rc) box.innerHTML = '<div class="card">' + esc(e.message) + '</div>';
  });
}

function row2(k, v, big) {
  return '<tr><td' + (big ? ' style="font-weight:700"' : '') + '>' + esc(k) + '</td>' +
    '<td class="num"' + (big ? ' style="font-weight:700"' : '') + '>' + esc(v) + '</td></tr>';
}

/* ---------- الإعدادات ---------- */
function screenSettings() {
  var st = S.d.settings || {};
  var keys = Object.keys(st);
  var h = '<div class="card"><h2>الإعدادات</h2>' + avatarImg('set-avatar', 'صورة التشوين') +
    '<div class="hint" style="text-align:center;margin-bottom:10px">صورة التشوين — تظهر هنا وفي شاشة الدخول والهيدر</div>';
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    if (k === 'اسم التشوين' || k === 'العملة' || k.indexOf('تليفون') >= 0 || k.indexOf('نقل') >= 0 || k.indexOf('معامل') >= 0 || k.indexOf('مقاس') >= 0 || k.indexOf('لودر') >= 0 ||
        k.indexOf('المخزون') >= 0 || k.indexOf('الناقل') >= 0 || k.indexOf('التكلفة') >= 0) {
      h += '<label>' + esc(k) + '</label><input id="set-' + i + '" data-key="' + esc(k) + '" value="' + esc(st[k]) + '">';
    }
  }
  h += '<button class="btn" onclick="saveSettings()">حفظ الإعدادات</button></div>';

  if (can('users.write')) {
    h += '<div class="card"><h2>المستخدمون</h2><div id="users-box" class="empty">جارٍ التحميل…</div>' +
      '<button class="btn secondary" onclick="openUserForm()">مستخدم جديد</button></div>';
    setTimeout(loadUsers, 0);
  }

  h += '<div class="card"><h2>النسخ الاحتياطي</h2>' +
    '<button class="btn secondary" onclick="runBackup()">نسخة احتياطية الآن</button>' +
    '<button class="btn secondary" onclick="installBackup()">إعداد نسخة يومية</button>' +
    '<div id="bk-box"></div></div>';

  h += '<div class="card"><h2>الخروج</h2><button class="btn danger" onclick="logout()">تسجيل الخروج</button></div>';
  return h;
}

function saveSettings() {
  var inputs = document.querySelectorAll('#app input[data-key]');
  var obj = {};
  for (var i = 0; i < inputs.length; i++) obj[inputs[i].getAttribute('data-key')] = inputs[i].value;
  call('settings.save', { settings: obj }).then(function () {
    toast('تم حفظ الإعدادات');
    return loadAll().then(function () { go('settings'); });
  }).catch(function (e) { toast(e.message, true); });
}

function loadUsers() {
  call('users.list', {}).then(function (rows) {
    var box = document.getElementById('users-box');
    if (!box) return;
    box.className = '';
    box.innerHTML = '<table><tr><th>المستخدم</th><th>الدور</th><th>الحالة</th></tr>' +
      rows.map(function (u) {
        return '<tr><td>' + esc(u.name) + '<div class="small">' + esc(u.code) + '</div></td><td>' +
          esc(u.role) + '</td><td>' + esc(u.status) + '</td></tr>';
      }).join('') + '</table>';
  }).catch(function (e) { toast(e.message, true); });
}

function openUserForm() {
  var roles = S.d.roles || [];
  openModal('<h2>مستخدم جديد</h2>' +
    '<label>الاسم</label><input id="us-name">' +
    '<label>الدور</label><select id="us-role">' + roles.map(function (r) {
      return '<option>' + esc(r) + '</option>';
    }).join('') + '</select>' +
    '<label>رمز الدخول</label><input id="us-pin" inputmode="numeric">' +
    '<label>الهاتف</label><input id="us-phone" inputmode="tel" dir="ltr" placeholder="01xxxxxxxxx">' +
    '<button class="btn" onclick="saveUser()">حفظ</button>' +
    '<button class="btn ghost" onclick="closeModal()">إلغاء</button>');
}

function saveUser() {
  call('users.save', {
    name: document.getElementById('us-name').value,
    role: document.getElementById('us-role').value,
    pin: document.getElementById('us-pin').value,
    phone: document.getElementById('us-phone').value
  }).then(function (res) {
    closeModal();
    toast('تم إضافة ' + res.name + ' — الكود ' + res.code);
    loadUsers();
  }).catch(function (e) { toast(e.message, true); });
}

function runBackup() {
  toast('جارٍ إنشاء النسخة…');
  call('backup.run', {}).then(function (r) {
    document.getElementById('bk-box').innerHTML = r.ok ?
      '<div class="hint">تم إنشاء النسخة: ' + esc(r.name) + '</div>' :
      '<div class="hint" style="color:#b02a37">فشل: ' + esc(r.error) + '</div>';
  }).catch(function (e) { toast(e.message, true); });
}

function installBackup() {
  call('backup.installTrigger', {}).then(function (r) {
    toast(r.already ? 'النسخة اليومية مُعدّة بالفعل' : 'تم إعداد نسخة يومية ١١ مساءً');
  }).catch(function (e) { toast(e.message, true); });
}

/* ---------- الكاشير والبيع القطاعي ---------- */
var Quick = { code: '', mode: '', unit: '', qty: 0, price: 0 };

function bigTile(code, label, sub, mode) {
  return '<div class="tile" style="padding:22px 10px;min-height:104px;font-size:19px" ' +
    'onclick="openQuick(\'' + esc(code) + '\',\'' + mode + '\')">' +
    '<span class="ico">' + ico('stock', 30) + '</span><span>' + esc(label) + '</span>' +
    '<span class="small">' + esc(sub || '') + '</span></div>';
}

function screenCashier() {
  var tiles = [
    { code: 'SAND', title: 'رملة', sub: 'متر / جرار / عزاقة / كاريتة' },
    { code: 'ZALAT', title: 'زلط', sub: 'متر / جرار / عزاقة / كاريتة' },
    { code: 'CEM', title: 'أسمنت', sub: 'شيكارة / طن' }
  ].filter(function (t) { return !isHidden(t.code); });
  return '<div class="card"><h2>الكاشير — بيع سريع</h2>' +
    (tiles.length ? '<div class="grid">' + tiles.map(function (t) {
      return bigTile(t.code, t.title, t.sub, 'cash');
    }).join('') + '</div>' : '<div class="hint">كل الأصناف مخفية من الكاشير — ظهّرها من شاشة الأصناف.</div>') +
    '<div class="hint">دوس على الصنف، حدد الكمية، وخلّص البيع في خطوتين. البيع نقدي على طول.</div></div>';
}

function screenRetail() {
  var tiles = [
    { code: 'CEM', title: 'أسمنت' },
    { code: 'WCEM', title: 'أسمنت أبيض' },
    { code: 'GYPS', title: 'جبس' }
  ].filter(function (t) { return !isHidden(t.code); });
  return '<div class="card"><h2>بيع قطاعي بالكيلو</h2>' +
    (tiles.length ? '<div class="grid">' + tiles.map(function (t) {
      return bigTile(t.code, t.title, 'بالكيلو', 'retail');
    }).join('') + '</div>' : '<div class="hint">كل الأصناف مخفية من الكاشير — ظهّرها من شاشة الأصناف.</div>') +
    '<div class="hint">الكمية بالكيلو والسعر للكيلو — تعدّله قبل الحفظ.</div></div>';
}

function openQuick(code, mode) {
  var item = findItem(code);
  if (!item) return toast('الصنف غير موجود في المخزون', true);
  Quick = { code: code, mode: mode, qty: 0, price: 0,
    unit: mode === 'retail' ? 'كجم' : defaultUnit(item, 'sale') };
  Quick.price = unitPriceSuggestion(item, Quick.unit);
  var h = '<h2>' + esc(item['الاسم']) + (mode === 'retail' ? ' — بالكيلو' : '') + '</h2>';
  if (mode !== 'retail') {
    h += '<label>الوحدة</label><div class="row3" id="qk-units">' + (item['الوحدات'] || []).map(function (u) {
      return '<button class="btn secondary" id="qk-u-' + esc(u['الوحدة']) + '" onclick="quickUnit(\'' + esc(u['الوحدة']) + '\')">' + esc(u['الوحدة']) + '</button>';
    }).join('') + '</div>';
  }
  h += '<label>الكمية</label><input id="qk-qty" type="number" inputmode="decimal" step="any" value="" oninput="quickCalc()">' +
    '<div class="row3">' + [1, 5, 10, 25].map(function (n) {
      return '<button class="btn ghost" onclick="quickAdd(' + n + ')">+' + n + '</button>';
    }).join('') + '</div>' +
    '<label>' + (mode === 'retail' ? 'سعر الكيلو' : 'السعر للوحدة') + '</label><input id="qk-price" type="number" inputmode="decimal" step="any" value="' +
    (Quick.price || '') + '" oninput="quickCalc()">' +
    '<div class="hint" id="qk-hint"></div>' +
    '<div class="total-box"><div class="r big"><span>الإجمالي</span><span class="num" id="qk-total">0</span></div></div>' +
    '<button class="btn" id="qk-save" onclick="quickSave()">تم البيع</button>' +
    '<button class="btn ghost" onclick="closeModal()">إلغاء</button>';
  openModal(h);
  if (mode !== 'retail') quickUnit(Quick.unit); else quickCalc();
}

function quickUnit(u) {
  var item = findItem(Quick.code);
  if (!item) return;
  Quick.unit = u;
  var el = document.getElementById('qk-price');
  var pr = unitPriceSuggestion(item, u);
  if (el) el.value = pr || '';
  var us = item['الوحدات'] || [];
  for (var i = 0; i < us.length; i++) {
    var b = document.getElementById('qk-u-' + us[i]['الوحدة']);
    if (b) b.className = us[i]['الوحدة'] === u ? 'btn' : 'btn secondary';
  }
  quickCalc();
}
function quickAdd(n) {
  var el = document.getElementById('qk-qty');
  if (!el) return;
  el.value = String(q4(num(el.value) + n));
  quickCalc();
}
function quickCalc() {
  var item = findItem(Quick.code);
  if (!item) return;
  var q = document.getElementById('qk-qty'), p = document.getElementById('qk-price');
  Quick.qty = q ? num(q.value) : 0;
  Quick.price = p ? num(p.value) : 0;
  var f = unitFactor(item, Quick.unit) || 1;
  var base = q4(Quick.qty * f);
  var sug = unitPriceSuggestion(item, Quick.unit);
  var hint = Quick.qty > 0 ? 'تعادل ' + stockText(item, base) : '';
  if (sug) hint += (hint ? ' — ' : '') + 'السعر المقترح ' + fmt(sug) + ' / ' + Quick.unit;
  var hb = document.getElementById('qk-hint');
  if (hb) hb.textContent = hint;
  var t = document.getElementById('qk-total');
  if (t) t.textContent = money(q4(Quick.qty * Quick.price));
}

function quickSave() {
  var item = findItem(Quick.code);
  if (!item) return;
  if (!(Quick.qty > 0)) return toast('أدخل الكمية', true);
  if (!(Quick.price > 0)) return toast('أدخل السعر', true);
  var btn = document.getElementById('qk-save');
  if (btn) { btn.disabled = true; btn.textContent = 'جارٍ الحفظ…'; }
  var total = q4(Quick.qty * Quick.price);
  var st = S.d.settings || {};
  var M = S.d.transportModes || {};
  var payload = {
    date: localDate(),
    customer: '',
    lines: [{ itemCode: Quick.code, qty: Quick.qty, unit: Quick.unit, unitPrice: Quick.price,
      location: item['الموقع الافتراضي'] || (S.d.locations && S.d.locations[0] ? S.d.locations[0]['كود الموقع'] : '') }],
    discount: 0,
    transport: { mode: M.FREE || 'بدون نقل', charge: 0, cost: 0, carrier: '', vehicle: '' },
    paid: total, payMethod: 'نقدي',
    account: st['حساب الخزينة الافتراضي'] || 'الخزينة',
    notes: Quick.mode === 'retail' ? 'بيع قطاعي بالكيلو' : 'كاشير',
    clientKey: uuid()
  };
  call('sales.create', payload).then(function (res) {
    closeModal();
    toast('تم البيع ' + fmt(total) + ' — ' + res.invoice['رقم الفاتورة']);
    return loadAll();
  }).catch(function (e) {
    if (btn) { btn.disabled = false; btn.textContent = 'تم البيع'; }
    toast(e.message, true);
  });
}

/* ---------- الحاسبة ---------- */
var CALC_TABS = [
  { k: 'concrete', t: 'خرسانة' }, { k: 'wall', t: 'مباني' }, { k: 'plaster', t: 'محارة' }
];
var Calc = { tab: 'concrete', result: null, inputs: {} };

var CALC_MIX = {
  '1:2:4': { label: '١ : ٢ : ٤ — عادي', cement: 300, sand: 0.45, gravel: 0.9 },
  '1:1.5:3': { label: '١ : ١٫٥ : ٣ — مسلح', cement: 350, sand: 0.40, gravel: 0.80 },
  '1:3:6': { label: '١ : ٣ : ٦ — خفيف', cement: 250, sand: 0.50, gravel: 1.00 }
};
/* مقاسات الطوب والبلوك بالسنتيمتر: L الطول × W العرض (سُمك الحيطة) × H الارتفاع */
var CALC_BRICK = {
  brick: { label: 'طوب أحمر ٢٥×١٢×٦', L: 25, W: 12, H: 6, code: 'BRICK', words: ['طوب'] },
  blk20: { label: 'بلوك ٢٠ (٤٠×٢٠×٢٠)', L: 40, W: 20, H: 20, code: 'BLK-S', words: ['بلوك'] },
  blk25: { label: 'بلوك ٢٥ (٤٠×٢٠×٢٥)', L: 40, W: 20, H: 25, code: 'BLK-L', words: ['بلوك'] },
  blk20d: { label: 'بلوك ٢٠ دوبل (٤٠×٢٠×٤٠)', L: 40, W: 20, H: 40, code: 'BLK-D', words: ['بلوك'],
    note: 'مقاس بلوك ٢٠ دوبل (٤٠×٢٠×٤٠) محتاج تأكيد من المخزون قبل الاعتماد عليه — المقاسات التانية متأكدة.' },
  custom: { label: 'مقاس مخصص (أدخله بالسنتيمتر)', L: 0, W: 0, H: 0, code: '', words: ['طوب', 'بلوك'] }
};
/* نوع الحيطة: نص طوبة = الطوبة نايمة على وشها (سُمك ١٢ سم للطوب الأحمر) — طوبة كاملة = الطوبة بالطول (سُمك ٢٥ سم) */
var CALC_WTYPE = {
  face: { label: 'على الوش (حيطة نص طوبة)' },
  full: { label: 'بالطول (حيطة طوبة كاملة)' }
};
var CALC_JOINT_DEF = 1; /* العرموس الافتراضي (سم) — بيُدخل في عدد الطوب وفي المونة. صفر = بدون عرموس */
var CALC_TILE = {
  '0.09': { label: '٣٠×٣٠', a: 0.09 }, '0.16': { label: '٤٠×٤٠', a: 0.16 },
  '0.25': { label: '٥٠×٥٠', a: 0.25 }, '0.36': { label: '٦٠×٦٠', a: 0.36 },
  '0.72': { label: '٦٠×١٢٠', a: 0.72 }
};

function calcItem(code, words) {
  var it = findItem(code);
  if (it) return it;
  var items = S.d.items || [];
  for (var i = 0; i < items.length; i++) {
    var nm = String(items[i]['الاسم'] || '') + ' ' + String(items[i]['التصنيف'] || '');
    for (var w = 0; w < (words || []).length; w++) if (nm.indexOf(words[w]) >= 0) return items[i];
  }
  return null;
}

function calcUnit(item, prefer) {
  if (!item) return prefer || '';
  var units = item['الوحدات'] || [];
  for (var i = 0; i < units.length; i++) if (String(units[i]['الوحدة']) === String(prefer)) return prefer;
  return defaultUnit(item, 'sale');
}

function calcPrice(item, unit) {
  if (!item) return 0;
  var sug = suggestPrice(item, unit);
  return sug ? num(sug.value) : num(item['سعر البيع الافتراضي']);
}

function calcLine(label, qty, unit, item) {
  var u = item ? calcUnit(item, unit) : unit;
  var price = item ? calcPrice(item, u) : 0;
  return { label: label, qty: q4(qty), unit: u, itemCode: item ? item['كود الصنف'] : '',
    itemName: item ? item['الاسم'] : '', price: price, total: q4(qty * price) };
}

function calcCapture() {
  var els = document.querySelectorAll('[id^="c-"]');
  for (var i = 0; i < els.length; i++) Calc.inputs[els[i].id] = els[i].value;
}

function cv(id, dflt) {
  var v = Calc.inputs[id];
  if (v === undefined || v === '') v = (dflt === undefined ? '' : dflt);
  return esc(v);
}

function csel(id, val, dflt) {
  var cur = (Calc.inputs[id] === undefined || Calc.inputs[id] === '') ? dflt : Calc.inputs[id];
  return String(cur) === String(val) ? ' selected' : '';
}

function calcVal(id, dflt) {
  var el = document.getElementById(id);
  var v = el ? el.value : '';
  return v === '' ? num(dflt) : num(v);
}

function calcRaw(id, dflt) {
  var el = document.getElementById(id);
  var v = el ? el.value : '';
  return v === '' ? (dflt || '') : v;
}

/* --- مقاسات الطوبة ونوع الحيطة --- */
function calcBrickDims() {
  var key = calcRaw('c-brick', 'brick');
  var bt = CALC_BRICK[key] || CALC_BRICK.brick;
  var d = { key: key, bt: bt, L: num(bt.L), W: num(bt.W), H: num(bt.H) };
  if (key === 'custom') {
    d.L = calcVal('c-bl'); d.W = calcVal('c-bw'); d.H = calcVal('c-bh');
  }
  return d;
}

function calcWallFace(d) {
  var full = calcRaw('c-wtype', 'face') === 'full';
  return { full: full, usedL: full ? d.W : d.L, usedH: d.H, thick: full ? d.L : d.W };
}

/* عدد القطع في المتر المربع = 1 ÷ ((الطول + العرموس) × (الارتفاع + العرموس)) — العرموس بالسنتيمتر */
function calcPerM2(usedL, usedH, joint) {
  var j = num(joint);
  return (usedL > 0 && usedH > 0) ? 1 / (((usedL + j) / 100) * ((usedH + j) / 100)) : 0;
}

function calcJoint() {
  var v = calcRaw('c-joint', String(CALC_JOINT_DEF));
  var j = num(v);
  return (isFinite(j) && j > 0) ? j : 0;
}

function calcBrickLabel(d) {
  return d.key === 'custom'
    ? 'مقاس مخصص ' + fmt(d.L) + '×' + fmt(d.W) + '×' + fmt(d.H)
    : d.bt.label;
}

function calcBrickInfo() {
  var box = document.getElementById('c-brickinfo');
  var note = document.getElementById('c-bricknote');
  var d = calcBrickDims();
  if (note) {
    note.innerHTML = d.bt.note ? '⚠ ' + esc(d.bt.note) : '';
    note.style.display = d.bt.note ? '' : 'none';
  }
  if (!box) return;
  var f = calcWallFace(d), j = calcJoint();
  var pmJ = calcPerM2(f.usedL, f.usedH, j), pm0 = calcPerM2(f.usedL, f.usedH, 0);
  if (!(pm0 > 0)) { box.innerHTML = 'أدخل مقاس الطوبة: الطول × العرض (السُمك) × الارتفاع بالسنتيمتر.'; return; }
  box.innerHTML = 'الوش الظاهر ' + fmt(f.usedL) + '×' + fmt(f.usedH) + ' سم — سُمك الحيطة ' + fmt(f.thick) + ' سم.<br>' +
    (j > 0
      ? 'في المتر المربع: <b>' + fmt(q4(pmJ)) + '</b> بالعرموس ' + fmt(j) + ' سم — وبدون عرموس <b>' + fmt(q4(pm0)) + '</b>.'
      : 'في المتر المربع: <b>' + fmt(q4(pm0)) + '</b> — بدون عرموس (العرموس صفر).');
}

function calcBrickChange() {
  var sel = document.getElementById('c-brick');
  var box = document.getElementById('c-custombox');
  if (box) box.style.display = (sel && sel.value === 'custom') ? '' : 'none';
  calcBrickInfo();
}

function calcSetTab(k) {
  Calc.tab = k;
  if (!CALC_TABS.filter(function (x) { return x.k === Calc.tab; }).length) Calc.tab = 'concrete';
  Calc.result = null;
  render();
}

function calcRun() {
  calcCapture();
  var r = { title: '', vol: 0, lines: [], notes: [], warn: '' };
  var cementItem = calcItem('CEM', ['أسمنت', 'اسمنت']);
  var sandItem = calcItem('SAND', ['رمل']);

  if (Calc.tab === 'concrete') {
    var l = calcVal('c-l'), w = calcVal('c-w'), t = calcVal('c-t') / 100;
    var vol = q4(l * w * t);
    var mix = CALC_MIX[calcRaw('c-mix', '1:2:4')] || CALC_MIX['1:2:4'];
    if (!(vol > 0)) return toast('أدخل الأبعاد', true);
    var kg = q4(vol * mix.cement);
    var bags = q4(kg / 50);
    r.title = 'صبة خرسانة ' + fmt(vol) + ' م³ — خلطة ' + mix.label;
    r.vol = vol;
    r.lines.push(calcLine('أسمنت', bags, 'شيكارة', cementItem));
    r.lines.push(calcLine('رملة', q4(vol * mix.sand), 'م³', sandItem));
    r.lines.push(calcLine('زلط', q4(vol * mix.gravel), 'م³', calcItem('ZALAT', ['زلط'])));
    r.notes.push('مياه حوالي ' + fmt(q4(kg * 0.5)) + ' لتر (نصف وزن الأسمنت).');
  }

  if (Calc.tab === 'wall') {
    var lw = calcVal('c-l'), wh = calcVal('c-h'), open = calcVal('c-open');
    var area = q4(Math.max(0, lw * wh - open));
    var bd = calcBrickDims(), bf = calcWallFace(bd);
    if (!(area > 0)) return toast('أدخل أبعاد الحيطة', true);
    var joint = calcJoint();
    var perM2 = calcPerM2(bf.usedL, bf.usedH, joint);
    var perM2No = calcPerM2(bf.usedL, bf.usedH, 0);
    if (!(perM2No > 0)) return toast('أدخل مقاس الطوبة بالسنتيمتر', true);
    var waste = calcVal('c-bwaste', 5);
    var count = Math.ceil(area * perM2 * (1 + waste / 100));
    var countNo = Math.ceil(area * perM2No * (1 + waste / 100));
    /* مونة تقديرية: حجم الحيطة ناقص حجم الطوب حسب العرموس المدخل */
    var perM2Joint = calcPerM2(bf.usedL, bf.usedH, joint);
    var brickVol = (bd.L / 100) * (bd.W / 100) * (bd.H / 100);
    var mortar = q4(area * Math.max(0, bf.thick / 100 - perM2Joint * brickVol));
    var bLabel = calcBrickLabel(bd);
    var bItem = calcItem(bd.bt.code, bd.bt.words);
    r.title = 'حيطة ' + fmt(area) + ' م² — ' + (bf.full ? 'طوبة كاملة بالطول' : 'نص طوبة على الوش') + ' — ' + bLabel +
      ' — ' + (joint > 0 ? 'عرموس ' + fmt(joint) + ' سم' : 'بدون عرموس');
    r.lines.push(calcLine(bLabel, count, 'قطعة', bItem));
    r.lines.push(calcLine('أسمنت المونة', q4(mortar * 5), 'شيكارة', cementItem));
    r.lines.push(calcLine('رملة المونة', mortar, 'م³', sandItem));
    if (joint > 0) {
      var diff = q4((perM2No - perM2) / perM2No * 100);
      r.notes.push('في المتر المربع: ' + fmt(q4(perM2)) + ' بالعرموس ' + fmt(joint) + ' سم — وبدون عرموس ' + fmt(q4(perM2No)) +
        ' (أقل بـ ' + fmt(diff) + '٪).');
    } else {
      r.notes.push('في المتر المربع: ' + fmt(q4(perM2No)) + ' — العرموس صفر، يعني العدد بدون مونة خالص.');
    }
    r.notes.push('العدد تقديري: شامل هالك ' + fmt(waste) + '٪' +
      (waste < 10 ? ' — لو الشغل فيه تقطيع كتير زوّد الهالك لـ ١٠٪.' : '.') +
      (joint > 0 ? ' والعدد بدون العرموس كان ' + fmt(countNo) + ' قطعة.' : ''));
    r.notes.push('سُمك الحيطة ' + fmt(bf.thick) + ' سم. المونة تقديرية ' + fmt(mortar) +
      ' م³ على أساس عرموس ' + fmt(joint) + ' سم' + (joint > 0 ? '.' : ' (مش محسوبة لأن العرموس صفر).'));
  }

  if (Calc.tab === 'plaster') {
    var pa = calcVal('c-area'), pt = calcVal('c-thick', 2) / 100;
    var ratio = calcRaw('c-ratio', '1:4');
    var kgm = ratio === '1:3' ? 400 : (ratio === '1:5' ? 300 : 350);
    if (!(pa > 0)) return toast('أدخل مساحة المحارة', true);
    var mvol = q4(pa * pt);
    r.title = 'محارة ' + fmt(pa) + ' م² — سمك ' + fmt(pt * 100) + ' سم — خلطة ' + ratio;
    r.lines.push(calcLine('أسمنت', q4(mvol * kgm / 50), 'شيكارة', cementItem));
    r.lines.push(calcLine('رملة', q4(mvol * 0.9), 'م³', sandItem));
    r.notes.push('حجم المونة ' + fmt(mvol) + ' م³ (قبل الهالك — زوّد ١٠٪ لو السطح غير مستوي).');
  }

  if (Calc.tab === 'steel') {
    var dia = calcVal('c-dia', 12), len = calcVal('c-len'), cnt = calcVal('c-count');
    if (!(len > 0 && cnt > 0)) return toast('أدخل الطول والعدد', true);
    var wpm = q4(dia * dia / 162);
    var tw = q4(wpm * len * cnt);
    r.title = 'حديد ' + fmt(dia) + ' مم — ' + fmt(cnt) + ' سيخ × ' + fmt(len) + ' م';
    r.lines.push({ label: 'وزن الحديد', qty: tw, unit: 'كجم', itemCode: '', itemName: '', price: 0, total: 0 });
    r.notes.push('الوزن = ' + fmt(wpm) + ' كجم/م × الطول × العدد — يعني ' + fmt(q4(tw / 1000)) + ' طن.');
    r.notes.push('مفيش صنف حديد مسجّل في البرنامج، فمش هيتحوّل لفاتورة غير لما تضيفه من الأصناف.');
  }

  if (Calc.tab === 'tiles') {
    var tl = calcVal('c-tl'), tw2 = calcVal('c-tw');
    var tarea = q4(tl * tw2);
    var tile = CALC_TILE[calcRaw('c-tile', '0.36')] || CALC_TILE['0.36'];
    var twaste = calcVal('c-twaste', 10), box = calcVal('c-box', 1.44);
    if (!(tarea > 0)) return toast('أدخل أبعاد المكان', true);
    var need = q4(tarea * (1 + twaste / 100));
    r.title = 'سيراميك ' + fmt(tarea) + ' م² — بلاطة ' + tile.label;
    r.lines.push({ label: 'عدد البلاطات', qty: Math.ceil(need / tile.a), unit: 'بلاطة', itemCode: '', itemName: '', price: 0, total: 0 });
    if (box > 0) r.lines.push({ label: 'عدد الكراتين', qty: Math.ceil(need / box), unit: 'كرتونة', itemCode: '', itemName: '', price: 0, total: 0 });
    r.lines.push(calcLine('أسمنت/لاصق', q4(tarea * 0.2), 'شيكارة', cementItem));
    r.lines.push(calcLine('رملة', q4(tarea * 0.02), 'م³', sandItem));
    r.notes.push('الكمية شاملة هالك ' + fmt(twaste) + '٪ — الكرتونة بتغطي ' + fmt(box) + ' م².');
  }

  r.total = 0;
  for (var i = 0; i < r.lines.length; i++) r.total += num(r.lines[i].total);
  Calc.result = r;
  render();
}

function calcToInvoice() {
  var r = Calc.result;
  if (!r) return;
  var lines = [];
  for (var i = 0; i < r.lines.length; i++) {
    var ln = r.lines[i];
    if (!ln.itemCode) continue;
    var item = findItem(ln.itemCode);
    if (!item) continue;
    var unit = ln.unit || defaultUnit(item, 'sale');
    var f = unitFactor(item, unit);
    lines.push({ itemCode: item['كود الصنف'], name: item['الاسم'], unit: unit, qty: q4(ln.qty),
      price: num(ln.price), total: q4(ln.qty * num(ln.price)), qtyBase: q4(ln.qty * f),
      baseUnit: item['وحدة المخزون'], loc: item['الموقع الافتراضي'] || '' });
  }
  if (!lines.length) return toast('مفيش أصناف في الحاسبة تتحوّل لفاتورة', true);
  Sale.lines = lines;
  Sale.clientKey = uuid();
  go('sale');
  toast('الكميات اتحوّلت لفاتورة — راجعها واحفظ');
}

function calcResultCard() {
  var r = Calc.result;
  if (!r) return '';
  var h = '<div class="card calc-res"><h2>النتيجة</h2><div class="small">' + esc(r.title) + '</div>';
  for (var i = 0; i < r.lines.length; i++) {
    var l = r.lines[i];
    h += '<div class="line-item"><div><b>' + esc(l.label) + '</b><div class="small">' + fmt(l.qty) + ' ' + esc(l.unit) +
      (l.itemCode ? ' × ' + fmt(l.price) + ' = ' + fmt(l.total) + ' ' + esc(cur()) : '') + '</div></div></div>';
  }
  if (r.total > 0) {
    h += '<div class="total-box"><div class="r big"><span>الإجمالي بأسعار التشوين</span><span class="num">' +
      fmt(r.total) + ' ' + esc(cur()) + '</span></div></div>';
  }
  for (var n = 0; n < r.notes.length; n++) h += '<div class="hint">• ' + esc(r.notes[n]) + '</div>';
  var canInv = false;
  for (var c = 0; c < r.lines.length; c++) if (r.lines[c].itemCode) canInv = true;
  if (canInv) h += '<button class="btn" onclick="calcToInvoice()">حوّلها لفاتورة بيع</button>';
  h += '<button class="btn ghost" onclick="Calc.result=null;render()">مسح النتيجة</button></div>';
  return h;
}

function calcBody() {
  var h = '';
  if (Calc.tab === 'concrete') {
    h += '<div class="row3"><div><label>الطول (م)</label><input id="c-l" type="number" inputmode="decimal" step="any" value="' + cv('c-l') + '"></div>' +
      '<div><label>العرض (م)</label><input id="c-w" type="number" inputmode="decimal" step="any" value="' + cv('c-w') + '"></div>' +
      '<div><label>السمك (سم)</label><input id="c-t" type="number" inputmode="decimal" step="any" value="' + cv('c-t', '15') + '"></div></div>' +
      '<label>الخلطة</label><select id="c-mix">' + Object.keys(CALC_MIX).map(function (k) {
        return '<option value="' + k + '"' + csel('c-mix', k, '1:2:4') + '>' + esc(CALC_MIX[k].label) + '</option>';
      }).join('') + '</select>' +
      '<div class="hint">الحساب تقديري: أسمنت + رملة + زلط + مياه لكل متر مكعب.</div>';
  }
  if (Calc.tab === 'wall') {
    h += '<div class="row3"><div><label>الطول (م)</label><input id="c-l" type="number" inputmode="decimal" step="any" value="' + cv('c-l') + '"></div>' +
      '<div><label>الارتفاع (م)</label><input id="c-h" type="number" inputmode="decimal" step="any" value="' + cv('c-h') + '"></div>' +
      '<div><label>فتحات (م²)</label><input id="c-open" type="number" inputmode="decimal" step="any" value="' + cv('c-open', '0') + '"></div></div>' +
      '<label>نوع الحيطة</label><select id="c-wtype" onchange="calcBrickInfo()">' + Object.keys(CALC_WTYPE).map(function (k) {
        return '<option value="' + k + '"' + csel('c-wtype', k, 'face') + '>' + esc(CALC_WTYPE[k].label) + '</option>';
      }).join('') + '</select>' +
      '<label>مقاس الطوبة / البلوكة</label><select id="c-brick" onchange="calcBrickChange()">' + Object.keys(CALC_BRICK).map(function (k) {
        return '<option value="' + k + '"' + csel('c-brick', k, 'brick') + '>' + esc(CALC_BRICK[k].label) + '</option>';
      }).join('') + '</select>' +
      '<div id="c-bricknote" class="hint" style="color:#b45309"></div>' +
      '<div id="c-custombox" style="display:' + ((Calc.inputs['c-brick'] || 'brick') === 'custom' ? '' : 'none') + '">' +
        '<div class="row3"><div><label>الطول (سم)</label><input id="c-bl" type="number" inputmode="decimal" step="any" value="' + cv('c-bl', '25') + '" oninput="calcBrickInfo()"></div>' +
        '<div><label>العرض/السُمك (سم)</label><input id="c-bw" type="number" inputmode="decimal" step="any" value="' + cv('c-bw', '12') + '" oninput="calcBrickInfo()"></div>' +
        '<div><label>الارتفاع (سم)</label><input id="c-bh" type="number" inputmode="decimal" step="any" value="' + cv('c-bh', '6') + '" oninput="calcBrickInfo()"></div></div>' +
      '</div>' +
      '<div class="row2"><div><label>العرموس (سم)</label><input id="c-joint" type="number" inputmode="decimal" step="any" value="' + cv('c-joint', String(CALC_JOINT_DEF)) + '" oninput="calcBrickInfo()"></div>' +
      '<div><label>هالك ٪</label><input id="c-bwaste" type="number" inputmode="decimal" step="any" value="' + cv('c-bwaste', '5') + '" oninput="calcBrickInfo()"></div></div>' +
      '<div id="c-brickinfo" class="hint"></div>' +
      '<div class="hint">خصم الشبابيك والأبواب بالمساحة (م²). عدد الطوب = 1 ÷ ((طول الطوبة + العرموس) × (ارتفاعها + العرموس)) + الهالك. خلي العرموس صفر لو عايز العدد بدون مونة.</div>';
  }
  if (Calc.tab === 'plaster') {
    h += '<div class="row2"><div><label>المساحة (م²)</label><input id="c-area" type="number" inputmode="decimal" step="any" value="' + cv('c-area') + '"></div>' +
      '<div><label>السمك (سم)</label><input id="c-thick" type="number" inputmode="decimal" step="any" value="' + cv('c-thick', '2') + '"></div></div>' +
      '<label>الخلطة</label><select id="c-ratio">' +
      ['1:3', '1:4', '1:5'].map(function (k) {
        return '<option value="' + k + '"' + csel('c-ratio', k, '1:4') + '>' + k + '</option>';
      }).join('') + '</select>' +
      '<div class="hint">أسمنت + رملة للمحارة بسماكة محسوبة.</div>';
  }
  if (Calc.tab === 'steel') {
    h += '<div class="row3"><div><label>القطر (مم)</label><select id="c-dia">' +
      [8, 10, 12, 14, 16, 18, 20, 25].map(function (d) {
        return '<option value="' + d + '"' + csel('c-dia', d, '12') + '>' + d + '</option>';
      }).join('') +
      '</select></div><div><label>الطول (م)</label><input id="c-len" type="number" inputmode="decimal" step="any" value="' + cv('c-len', '12') + '"></div>' +
      '<div><label>العدد</label><input id="c-count" type="number" inputmode="decimal" step="any" value="' + cv('c-count') + '"></div></div>' +
      '<div class="hint">الوزن = القطر² ÷ ١٦٢ × الطول × العدد.</div>';
  }
  if (Calc.tab === 'tiles') {
    h += '<div class="row2"><div><label>الطول (م)</label><input id="c-tl" type="number" inputmode="decimal" step="any" value="' + cv('c-tl') + '"></div>' +
      '<div><label>العرض (م)</label><input id="c-tw" type="number" inputmode="decimal" step="any" value="' + cv('c-tw') + '"></div></div>' +
      '<div class="row3"><div><label>مقاس البلاطة</label><select id="c-tile">' + Object.keys(CALC_TILE).map(function (k) {
        return '<option value="' + k + '"' + csel('c-tile', k, '0.36') + '>' + esc(CALC_TILE[k].label) + '</option>';
      }).join('') + '</select></div>' +
      '<div><label>م² في الكرتونة</label><input id="c-box" type="number" inputmode="decimal" step="any" value="' + cv('c-box', '1.44') + '"></div>' +
      '<div><label>هالك ٪</label><input id="c-twaste" type="number" inputmode="decimal" step="any" value="' + cv('c-twaste', '10') + '"></div></div>' +
      '<div class="hint">عدد البلاطات والكراتين + أسمنت/لاصق ورملة.</div>';
  }
  h += '<button class="btn" onclick="calcRun()">احسب</button>';
  return h;
}

function screenCalc() {
  var h = '<div class="card"><h2>حاسبة الخامات</h2>' +
    '<div class="calc-tabs">' + CALC_TABS.map(function (t) {
      return '<button class="' + (Calc.tab === t.k ? 'active' : '') + '" onclick="calcSetTab(\'' + t.k + '\')">' + esc(t.t) + '</button>';
    }).join('') + '</div>' + calcBody() + '</div>';
  h += calcResultCard();
  setTimeout(calcBrickInfo, 0);
  return h;
}

/* ---------- خريطة الشاشات والبدء ---------- */
/* ---------- قائمة الفواتير ---------- */
var InvList = { from: '', to: '', status: '' };

function screenInvoices() {
  if (!InvList.from) { InvList.from = monthStart(); InvList.to = todayStr(); }
  var h = '<div class="card"><h2>الفواتير</h2>' +
    '<div class="hint">كل فواتير البيع — اضغط على الفاتورة تفتحها، ومنها «تعديل الفاتورة».</div>' +
    '<div class="row2"><div><label>من</label><input id="il-from" type="date" value="' + esc(InvList.from) + '"></div>' +
    '<div><label>إلى</label><input id="il-to" type="date" value="' + esc(InvList.to) + '"></div></div>' +
    '<div class="row2"><div><label>الحالة</label><select id="il-status">' +
    ['', 'معتمدة', 'ملغاة'].map(function (v) {
      return '<option value="' + v + '"' + (InvList.status === v ? ' selected' : '') + '>' + (v || 'الكل') + '</option>';
    }).join('') + '</select></div>' +
    '<div><label>&nbsp;</label><button class="btn secondary" onclick="loadInvoices()">عرض</button></div></div>' +
    '<div class="btn-row">' +
    '<button class="btn secondary" onclick="invQuick(0)">اليوم</button>' +
    '<button class="btn secondary" onclick="invQuick(1)">آخر ٧ أيام</button>' +
    '<button class="btn secondary" onclick="invQuick(2)">الشهر كله</button></div>' +
    '<div id="il-box" class="empty">جارٍ التحميل…</div></div>';
  setTimeout(loadInvoices, 0);
  return h;
}

function invQuick(k) {
  var d = new Date();
  function back(n) { var x = new Date(d.getTime() - n * 86400000); return new Date(x.getTime() - x.getTimezoneOffset() * 60000).toISOString().slice(0, 10); }
  InvList.to = localDate();
  InvList.from = k === 0 ? localDate() : (k === 1 ? back(6) : monthStart());
  var f = document.getElementById('il-from'), t = document.getElementById('il-to');
  if (f) f.value = InvList.from;
  if (t) t.value = InvList.to;
  loadInvoices();
}

function loadInvoices() {
  var box = document.getElementById('il-box');
  if (!box) return;
  InvList.from = (document.getElementById('il-from') || {}).value || InvList.from;
  InvList.to = (document.getElementById('il-to') || {}).value || InvList.to;
  InvList.status = (document.getElementById('il-status') || {}).value || '';
  box.className = 'empty';
  box.innerHTML = 'جارٍ التحميل…';
  cachedCall('sales.list', { from: InvList.from, to: InvList.to }, function (rows) {
    rows = rows || [];
    if (InvList.status) rows = rows.filter(function (r) { return r['الحالة'] === InvList.status; });
    var tTotal = 0, tPaid = 0, tRemain = 0, tProfit = 0, cancelled = 0;
    for (var i = 0; i < rows.length; i++) {
      if (rows[i]['الحالة'] === 'ملغاة') { cancelled++; continue; }
      tTotal += num(rows[i]['إجمالي الفاتورة']);
      tPaid += num(rows[i]['المدفوع']);
      tRemain += num(rows[i]['المتبقي']);
      tProfit += num(rows[i]['الربح']);
    }
    var h = '<div class="kpis">' + kpi('عدد الفواتير', String(rows.length - cancelled)) +
      (cancelled ? kpi('ملغاة', String(cancelled), 'warn') : '') +
      kpi('إجمالي المبيعات', money(tTotal)) + kpi('المتبقي على العملاء', money(tRemain), tRemain > 0 ? 'warn' : 'good') +
      kpi('إجمالي الربح', money(tProfit), tProfit < 0 ? 'bad' : 'good') + '</div>';
    if (!rows.length) {
      box.className = '';
      box.innerHTML = h + '<div class="empty">مفيش فواتير في الفترة دي</div>';
      return;
    }
    h += '<div class="scroll-x"><table><tr><th>الفاتورة</th><th>التاريخ</th><th>العميل</th>' +
      '<th>الإجمالي</th><th>المدفوع</th><th>المتبقي</th><th>الربح</th><th>التسليم</th><th>الحالة</th></tr>' +
      rows.map(function (r) {
        var cancelled = r['الحالة'] === 'ملغاة';
        var p = num(r['الربح']);
        return '<tr onclick="openInvoice(\'' + esc(r['رقم الفاتورة']) + '\')"' + (cancelled ? ' style="opacity:.55"' : '') + '>' +
          '<td>' + esc(r['رقم الفاتورة']) + '</td>' +
          '<td>' + esc(String(r['التاريخ']).slice(0, 10)) + '</td>' +
          '<td>' + esc(r['العميل']) + '</td>' +
          '<td class="num">' + fmt(r['إجمالي الفاتورة']) + '</td>' +
          '<td class="num">' + fmt(r['المدفوع']) + '</td>' +
          '<td class="num" style="color:' + (num(r['المتبقي']) > 0 ? '#b00020' : '#0f5132') + '">' + fmt(r['المتبقي']) + '</td>' +
          '<td class="num" style="color:' + (p < 0 ? '#b00020' : '#0f5132') + '">' + (p < 0 ? '- ' + fmt(Math.abs(p)) : fmt(p)) + '</td>' +
          '<td class="small">' + (r['ميعاد التسليم'] ? (r['حالة التسليم'] === 'تم التسليم' ? 'اتسلم' : esc(String(r['ميعاد التسليم']).slice(0, 10))) : '') + '</td>' +
          '<td class="small">' + esc(r['الحالة']) + '</td></tr>';
      }).join('') + '</table></div>' +
      '<div class="hint">اضغط على أي فاتورة تفتحها. عايز تعدّلها؟ من داخل الفاتورة اضغط «تعديل الفاتورة».</div>';
    box.className = '';
    box.innerHTML = h;
  }, function (e) {
    box.className = '';
    box.innerHTML = '<div class="hint">' + esc(e.message) + '</div>';
  });
}

var SCREENS = {
  home: screenHome, sale: screenSale, purchase: screenPurchase, receipt: screenReceipt,
  payment: screenPayment, expense: screenExpense, stock: screenStock, items: screenItems,
  customers: screenCustomers, customer: screenCustomer, suppliers: screenSuppliers,
  supplier: screenSupplier, cash: screenCash, reports: screenReports, settings: screenSettings,
  invoice: screenInvoice, invoiceEdit: screenInvoiceEdit, cashier: screenCashier, retail: screenRetail,
  invoices: screenInvoices, scheduled: screenScheduled, calc: screenCalc
};

(function init() {
  var saved = localStorage.getItem('depot_token');
  if (saved) {
    S.token = saved;
    render();
    loadAll().catch(function () {
      if (S.loaded && S.token) { toast('مفيش نت — بتعرض آخر نسخة محفوظة', true); stampRender(); return; }
      S.token = ''; localStorage.removeItem('depot_token'); render();
    });
  } else {
    render();
  }
  setInterval(function () { if (S.token && S.loaded) stampRender(); }, 30000);
  setInterval(autoRefresh, 60000);
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) return;
    if (S.token && S.loaded && cAge() > 60000) loadAll().catch(function () {});
    else stampRender();
  });
})();
