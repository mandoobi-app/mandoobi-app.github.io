'use strict';
const STATUSES = ['جديد', 'مهتم', 'هيرجع تاني', 'اعتراض', 'مش موجود', 'تمت الصفقة', 'مش مهتم'];
const DEFAULT_KINDS = ['سوبرماركت', 'مطعم', 'صيدلية', 'محل'];

/* ---------- storage (IndexedDB, saved on the phone) ---------- */
let db = null;
let memVisits = [];
let memMeta = {};
function openDb() {
  return new Promise(resolve => {
    if (!window.indexedDB) return resolve(null);
    const req = indexedDB.open('mandoobi', 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('visits')) d.createObjectStore('visits', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}
function tx(store, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    const r = fn(s);
    t.oncomplete = () => resolve(r && r.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}
const store = {
  async all() { return db ? (await tx('visits', 'readonly', s => s.getAll())) || [] : memVisits.slice(); },
  async put(v) { if (db) await tx('visits', 'readwrite', s => s.put(v)); else memVisits.push(v); },
  async del(id) { if (db) await tx('visits', 'readwrite', s => s.delete(id)); else memVisits = memVisits.filter(v => v.id !== id); },
  async getMeta(k) { if (!db) return memMeta[k]; const r = await tx('meta', 'readonly', s => s.get(k)); return r ? r.value : undefined; },
  async setMeta(k, value) { if (db) await tx('meta', 'readwrite', s => s.put({ key: k, value })); else memMeta[k] = value; },
};

/* ---------- helpers ---------- */
const $ = sel => document.querySelector(sel);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const p2 = n => String(n).padStart(2, '0');
function dayOf(d) { return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; }
function fmt(iso) {
  const d = new Date(iso);
  const h = d.getHours();
  const h12 = ((h + 11) % 12) + 1;
  return `${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()} ${p2(h12)}:${p2(d.getMinutes())} ${h < 12 ? 'ص' : 'م'}`;
}
function mapUrl(v) { return `https://www.google.com/maps?q=${v.lat},${v.lon}`; }
let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2800);
}

/* ---------- state ---------- */
const S = {
  tab: 'list', openId: null, visits: [], kinds: DEFAULT_KINDS.slice(),
  q: '', day: '', status: 'الكل',
  draft: null, addingKind: false,
  exScope: 'all', exDay: '', exShow: '', installEvt: null, delArm: null,
};

function newDraft() {
  return { at: new Date().toISOString(), place: '', kind: S.kinds[0], phone: '', status: 'جديد', notes: '', gps: null, gpsState: '' };
}

/* ---------- GPS ---------- */
function grabGps() {
  const d = S.draft;
  if (!d) return;
  if (!navigator.geolocation) { d.gpsState = 'err:الجهاز مش بيدعم الموقع'; paintGps(); return; }
  d.gpsState = 'busy'; paintGps();
  navigator.geolocation.getCurrentPosition(pos => {
    if (S.draft !== d) return;
    d.gps = { lat: pos.coords.latitude.toFixed(6), lon: pos.coords.longitude.toFixed(6), acc: Math.round(pos.coords.accuracy) };
    d.gpsState = 'ok'; paintGps();
  }, err => {
    if (S.draft !== d) return;
    const msg = err.code === 1 ? 'الموقع مقفول: فعّل إذن الموقع للتطبيق' : err.code === 3 ? 'الإشارة ضعيفة ومجتش في الوقت' : 'مقدرتش أجيب الموقع';
    d.gpsState = 'err:' + msg; paintGps();
  }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
}
function paintGps() {
  const box = $('#gpsbox'); const btn = $('#gpsbtn');
  if (!box || !S.draft) return;
  const d = S.draft;
  if (d.gpsState === 'busy') { box.className = 'gps'; box.textContent = 'بدور على إشارة الـGPS...'; btn.textContent = 'بدور...'; }
  else if (d.gpsState === 'ok') { box.className = 'gps'; box.innerHTML = `<span dir="ltr">${esc(d.gps.lat)}, ${esc(d.gps.lon)}</span> (دقة ±${d.gps.acc} متر)`; btn.textContent = 'حدّث الموقع'; }
  else if (d.gpsState.startsWith('err:')) { box.className = 'gps warn'; box.textContent = d.gpsState.slice(4) + '. تقدر تحفظ الزيارة من غير موقع.'; btn.textContent = 'جرب تاني'; }
  else { box.className = 'gps'; box.textContent = ''; btn.textContent = 'سجل موقعي (GPS)'; }
}

/* ---------- views ---------- */
function filtered() {
  const q = S.q.trim();
  return S.visits
    .filter(v => (S.status === 'الكل' || v.status === S.status) && (!S.day || v.day === S.day) && (!q || (v.place + ' ' + v.notes + ' ' + v.phone + ' ' + v.kind).includes(q)))
    .sort((a, b) => b.at.localeCompare(a.at));
}
function chips(list, current, attr) {
  return list.map(x => `<button type="button" class="chip${x === current ? ' on' : ''}" data-${attr}="${esc(x)}">${esc(x)}</button>`).join('');
}
function viewList() {
  const rows = filtered();
  let html = `<input id="q" type="search" placeholder="دور في زياراتك" value="${esc(S.q)}" autocomplete="off">
    <div class="dayrow"><label for="day">اليوم</label><input id="day" type="date" dir="ltr" value="${esc(S.day)}">${S.day ? '<button type="button" class="chip" data-clearday="1">كل الأيام</button>' : ''}</div>
    <div class="chips" style="margin-bottom:12px">${chips(['الكل'].concat(STATUSES), S.status, 'fstatus')}</div>`;
  if (S.installEvt) html += `<button type="button" class="btn ghost" data-install="1" style="margin:0 0 12px">ثبّت «مندوبي» على الشاشة الرئيسية</button>`;
  if (!S.visits.length) html += `<div class="empty">لسه مفيش زيارات.<br>دوس «+ زيارة» وسجل أول زيارة.</div>`;
  else if (!rows.length) html += `<div class="empty">مفيش زيارات في اليوم أو الفلتر ده</div>`;
  html += rows.map(v => `<button type="button" class="card" data-open="${v.id}"><div class="row"><b>${esc(v.place)}</b><span class="st${v.status === 'تمت الصفقة' ? ' deal' : ''}">${esc(v.status)}</span></div><div class="sub">${esc(v.kind)} · <span dir="ltr">${esc(fmt(v.at))}</span></div></button>`).join('');
  return html;
}
function viewDetail() {
  const v = S.visits.find(x => x.id === S.openId);
  if (!v) { S.openId = null; return viewList(); }
  return `<h2>${esc(v.place)}</h2>
    <div class="kv"><span>النوع</span><b>${esc(v.kind)}</b></div>
    <div class="kv"><span>الحالة</span><b>${esc(v.status)}</b></div>
    <div class="kv"><span>التاريخ والوقت</span><b dir="ltr">${esc(fmt(v.at))}</b></div>
    <div class="kv"><span>الموبايل</span><b dir="ltr">${esc(v.phone || 'مفيش')}</b></div>
    <div class="kv"><span>الموقع</span><b dir="ltr">${v.lat ? esc(v.lat + ', ' + v.lon) : 'مش متسجل'}</b></div>
    <div class="kv"><span>دقة GPS</span><b>${v.lat ? '±' + esc(v.acc) + ' متر' : '-'}</b></div>
    <div class="kv"><span>ملاحظات</span><b>${esc(v.notes || 'مفيش')}</b></div>
    ${v.phone ? `<a class="btn" href="tel:${esc(v.phone)}">اتصل</a>` : ''}
    ${v.lat ? `<a class="btn ghost" href="${esc(mapUrl(v))}" target="_blank" rel="noopener noreferrer">افتح على الخريطة</a>` : ''}
    <button type="button" class="btn ghost" data-back="1">رجوع</button>
    <button type="button" class="btn danger" data-del="${v.id}">${S.delArm === v.id ? 'متأكد؟ دوس تاني للمسح' : 'امسح الزيارة'}</button>`;
}
function viewNew() {
  const d = S.draft;
  return `<label for="place">اسم المكان</label>
    <input id="place" value="${esc(d.place)}" placeholder="مثلا: سوبر كارت" autocomplete="off">
    <label>النوع (انت اللي بتحدده)</label>
    <div class="chips">${chips(S.kinds, d.kind, 'kind')}${S.addingKind
      ? '<input id="newkind" placeholder="نوع جديد" style="width:130px;padding:8px"><button type="button" class="chip" data-addkind="1">إضافة</button>'
      : '<button type="button" class="chip" data-newkind="1">+ نوع جديد</button>'}</div>
    <label>الموقع</label>
    <button type="button" class="btn ghost" id="gpsbtn" data-gps="1" style="margin-top:0">سجل موقعي (GPS)</button>
    <div id="gpsbox" class="gps"></div>
    <label for="phone">رقم الموبايل (لو لقيته)</label>
    <input id="phone" type="tel" dir="ltr" inputmode="tel" value="${esc(d.phone)}" placeholder="01xxxxxxxxx" autocomplete="off">
    <label>حالة العميل</label>
    <div class="chips">${chips(STATUSES, d.status, 'status')}</div>
    <label for="notes">ملاحظات</label>
    <textarea id="notes" placeholder="اتكلمت مع مين؟ طلب إيه؟">${esc(d.notes)}</textarea>
    <label>تاريخ ووقت الزيارة</label>
    <div class="locked" aria-readonly="true"><span dir="ltr">${esc(fmt(d.at))}</span><small>مقفول</small></div>
    <div class="hint">بيتسجل أوتوماتيك بتاريخ ووقت لحظة فتح الزيارة ومش بيتعدل.</div>
    <button type="button" class="btn" data-save="1">حفظ الزيارة</button>`;
}
function exportRows() {
  const list = S.exScope === 'day' && S.exDay ? S.visits.filter(v => v.day === S.exDay) : S.visits.slice();
  return list.sort((a, b) => a.at.localeCompare(b.at));
}
function waText(rows) {
  const head = S.exScope === 'day' && S.exDay ? `سجل زياراتي (${S.exDay.split('-').reverse().join('/')})` : 'سجل زياراتي';
  return [head + ' - ' + rows.length + ' زيارة'].concat(rows.map(v =>
    `- ${v.place} (${v.kind}) | ${v.status} | ${fmt(v.at)}${v.phone ? ' | ' + v.phone : ''}${v.lat ? ' | ' + mapUrl(v) : ''}${v.notes ? ' | ' + v.notes : ''}`)).join('\n');
}
function csvCell(x) { const s = String(x == null ? '' : x); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
function csvText(rows) {
  const head = ['التاريخ والوقت', 'اسم المكان', 'النوع', 'الحالة', 'الموبايل', 'خط العرض', 'خط الطول', 'دقة GPS (متر)', 'ملاحظات', 'رابط الخريطة'];
  return [head].concat(rows.map(v => [fmt(v.at), v.place, v.kind, v.status, v.phone ? '\t' + v.phone : '', v.lat, v.lon, v.acc, v.notes, v.lat ? mapUrl(v) : '']))
    .map(r => r.map(csvCell).join(',')).join('\r\n');
}
function viewExport() {
  const rows = exportRows();
  const deal = rows.filter(v => v.status === 'تمت الصفقة').length;
  const fu = rows.filter(v => v.status === 'هيرجع تاني').length;
  let pv = '';
  if (S.exShow) pv = `<div class="preview"><div class="sub">${S.exShow === 'wa' ? 'ده نص الرسالة:' : 'ده محتوى ملف Excel (CSV):'}</div><pre>${esc(S.exShow === 'wa' ? waText(rows) : csvText(rows))}</pre><button type="button" class="chip" data-copy="1">انسخ</button></div>`;
  const canShareFile = !!(navigator.canShare && navigator.share && new File(['a'], 'a.csv', { type: 'text/csv' }) && navigator.canShare({ files: [new File(['a'], 'a.csv', { type: 'text/csv' })] }));
  return `<div class="stats"><div><b>${rows.length}</b><span>زيارة</span></div><div><b>${deal}</b><span>تمت الصفقة</span></div><div><b>${fu}</b><span>متابعة</span></div></div>
    <label>إيه اللي تبعته؟</label>
    <div class="chips"><button type="button" class="chip${S.exScope === 'all' ? ' on' : ''}" data-scope="all">كل السجل</button><button type="button" class="chip${S.exScope === 'day' ? ' on' : ''}" data-scope="day">يوم معين</button></div>
    ${S.exScope === 'day' ? `<div class="dayrow"><label for="exday">اليوم</label><input id="exday" type="date" dir="ltr" value="${esc(S.exDay)}"></div>` : ''}
    <button type="button" class="btn" data-wa="1" ${rows.length ? '' : 'disabled'}>ابعت سجلي على واتساب</button>
    <button type="button" class="btn ghost" data-csv="1" ${rows.length ? '' : 'disabled'}>حمّل ملف Excel (CSV)</button>
    ${canShareFile ? `<button type="button" class="btn ghost" data-sharecsv="1" ${rows.length ? '' : 'disabled'}>شارك ملف Excel</button>` : ''}
    ${pv}
    ${S.installEvt ? '<button type="button" class="btn ghost" data-install="1">ثبّت «مندوبي» على الشاشة الرئيسية</button>' : ''}
    <div class="hint">كل زياراتك محفوظة على تليفونك بس. لو التليفون ضاع أو اتمسحت بيانات المتصفح بتروح، فابعت نسخة لنفسك من وقت لتاني.<br>للتثبيت يدويا: من قائمة كروم (⋮) اختار «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».</div>`;
}
const TITLES = { list: 'زياراتي', new: 'زيارة جديدة', export: 'ابعت سجلي' };
function render() {
  const m = $('#main');
  let html;
  if (S.tab === 'list') html = S.openId ? viewDetail() : viewList();
  else if (S.tab === 'new') html = viewNew();
  else html = viewExport();
  const keepFocus = document.activeElement && document.activeElement.id;
  const caret = document.activeElement && document.activeElement.selectionStart;
  m.innerHTML = html;
  $('#title').textContent = S.tab === 'list' && S.openId ? 'تفاصيل الزيارة' : TITLES[S.tab];
  document.querySelectorAll('.nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === S.tab && !b.classList.contains('plus')));
  if (S.tab === 'new') paintGps();
  if (keepFocus && (keepFocus === 'q')) { const el = document.getElementById(keepFocus); if (el) { el.focus(); try { el.setSelectionRange(caret, caret); } catch (e) {} } }
}
function go(tab) {
  S.tab = tab; S.openId = null; S.delArm = null;
  if (tab === 'new') { S.draft = newDraft(); S.addingKind = false; render(); grabGps(); }
  else { S.draft = null; render(); }
  $('#main').scrollTop = 0;
}

/* ---------- actions ---------- */
async function saveVisit() {
  const d = S.draft;
  d.place = ($('#place').value || '').trim(); d.phone = ($('#phone').value || '').trim(); d.notes = ($('#notes').value || '').trim();
  if (!d.place) { toast('اكتب اسم المكان الأول'); $('#place').focus(); return; }
  const at = new Date(d.at);
  const v = { id: at.getTime() + '-' + Math.random().toString(36).slice(2, 7), at: d.at, day: dayOf(at), place: d.place, kind: d.kind, phone: d.phone, status: d.status, notes: d.notes,
    lat: d.gps ? d.gps.lat : '', lon: d.gps ? d.gps.lon : '', acc: d.gps ? d.gps.acc : '' };
  try { await store.put(v); } catch (e) { toast('مقدرتش أحفظ على التليفون. جرب تاني'); return; }
  S.visits.push(v);
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  S.draft = null; S.tab = 'list'; S.q = ''; S.status = 'الكل';
  render(); toast('اتحفظت على تليفونك');
}
function download(name, text, type) {
  const blob = new Blob(['\ufeff' + text], { type: type + ';charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); toast('اتنسخ'); }
  catch (e) { const ta = document.createElement('textarea'); ta.value = t; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); toast('اتنسخ'); } catch (x) { toast('مقدرتش أنسخ'); } ta.remove(); }
}
const csvName = () => 'mandoobi-' + dayOf(new Date()) + '.csv';

document.addEventListener('click', async e => {
  const t = e.target.closest('button, a');
  if (!t) return;
  const ds = t.dataset;
  if (ds.tab) return go(ds.tab);
  if (ds.open) { S.openId = ds.open; S.delArm = null; return render(), ($('#main').scrollTop = 0); }
  if (ds.back) { S.openId = null; S.delArm = null; return render(); }
  if (ds.fstatus) { S.status = ds.fstatus; return render(); }
  if (ds.clearday) { S.day = ''; return render(); }
  if (ds.kind) { S.draft.kind = ds.kind; syncDraft(); return render(); }
  if (ds.status) { S.draft.status = ds.status; syncDraft(); return render(); }
  if (ds.newkind) { syncDraft(); S.addingKind = true; render(); return $('#newkind').focus(); }
  if (ds.addkind) {
    const k = ($('#newkind').value || '').trim();
    syncDraft();
    if (k && !S.kinds.includes(k)) { S.kinds.push(k); await store.setMeta('kinds', S.kinds); }
    if (k) S.draft.kind = k;
    S.addingKind = false; return render();
  }
  if (ds.gps) return grabGps();
  if (ds.save) return saveVisit();
  if (ds.del) {
    if (S.delArm === ds.del) { await store.del(ds.del); S.visits = S.visits.filter(v => v.id !== ds.del); S.openId = null; S.delArm = null; render(); return toast('اتمسحت'); }
    S.delArm = ds.del; return render();
  }
  if (ds.scope) { S.exScope = ds.scope; S.exShow = ''; return render(); }
  if (ds.wa) {
    const text = waText(exportRows());
    S.exShow = 'wa';
    if (text.length <= 2500) { window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank', 'noopener'); }
    else if (navigator.share) { try { await navigator.share({ text }); } catch (x) {} }
    else { await copyText(text); toast('السجل طويل: اتنسخ، الصقه في واتساب'); }
    return render();
  }
  if (ds.csv) { S.exShow = 'csv'; download(csvName(), csvText(exportRows()), 'text/csv'); render(); return toast('اتحمل ملف Excel'); }
  if (ds.sharecsv) {
    const file = new File(['\ufeff' + csvText(exportRows())], csvName(), { type: 'text/csv' });
    try { await navigator.share({ files: [file], title: 'سجل زياراتي' }); } catch (x) {}
    return;
  }
  if (ds.copy) return copyText(S.exShow === 'wa' ? waText(exportRows()) : csvText(exportRows()));
  if (ds.install && S.installEvt) { S.installEvt.prompt(); try { await S.installEvt.userChoice; } catch (x) {} S.installEvt = null; return render(); }
});

function syncDraft() {
  const d = S.draft; if (!d) return;
  const p = $('#place'), ph = $('#phone'), n = $('#notes');
  if (p) d.place = p.value; if (ph) d.phone = ph.value; if (n) d.notes = n.value;
}
document.addEventListener('input', e => {
  const id = e.target.id;
  if (id === 'q') { S.q = e.target.value; render(); }
});
document.addEventListener('change', e => {
  const id = e.target.id;
  if (id === 'day') { S.day = e.target.value; render(); }
  if (id === 'exday') { S.exDay = e.target.value; S.exShow = ''; render(); }
});

/* ---------- install + offline ---------- */
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); S.installEvt = e; if (S.tab !== 'new') render(); });
window.addEventListener('appinstalled', () => { S.installEvt = null; if (S.tab !== 'new') render(); toast('اتثبّت على الشاشة الرئيسية'); });
if ('serviceWorker' in navigator) window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));

/* ---------- start ---------- */
(async function init() {
  db = await openDb();
  try { S.visits = await store.all(); const k = await store.getMeta('kinds'); if (Array.isArray(k) && k.length) S.kinds = k; } catch (e) { S.visits = []; }
  if (!db) toast('التخزين مش شغال في المتصفح ده: الزيارات مش هتتحفظ');
  window.__mandoobi = S;
  render();
})();
