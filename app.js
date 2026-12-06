'use strict';
/* اسم حالة «تم الصفقة» لسه جاي من صاحب البرنامج — بيتغير من السطر ده وبس */
const DEAL_STATUS = 'عميل فعلي';
const USER_NAME = 'سامح';   /* الاسم اللي بيظهر في الترحيب */
/* الخمسة اللي هو حددهم بترتيبهم، وبعد «مهتم» بتيجي حالة الصفقة */
const STATUSES = ['مهتم', DEAL_STATUS, 'غير مهتم', 'معترض', 'يحتاج متابعة', 'غير موجود'];
const FOLLOW_UP = ['يحتاج متابعة'];
/* أسباب الاعتراض — القايمة كلها هنا، تتغير من مكان واحد */
const OBJECTIONS = ['سعر', 'بيشتري من منافس', 'صعوبة الوصول', 'الجودة'];
/* الحالات القديمة بتتحول لأقرب حالة، ومفيش زيارة بتضيع */
const STATUS_MAP = {
  'جديد': 'مهتم', 'مهتم': 'مهتم', 'تمت الصفقة': DEAL_STATUS,
  'مش مهتم': 'غير مهتم', 'غير مهتم': 'غير مهتم',
  'اعتراض': 'معترض', 'معترض': 'معترض',
  'هيرجع تاني': 'يحتاج متابعة', 'تحت المتابعة': 'يحتاج متابعة', 'يحتاج متابعة': 'يحتاج متابعة',
  'مش موجود': 'غير موجود', 'غير موجود': 'غير موجود',
};
const DEFAULT_KINDS = ['سوبرماركت', 'مطعم', 'صيدلية', 'محل'];

/* ---------- التفعيل (كود موقّع بمفتاح خاص معانا) ---------- */
const GATE_ON = false;   /* شاشة التفعيل متقفلة لحد ما يتوافق عليها */
const ACTIVATION_PUBKEY = { kty: 'EC', crv: 'P-256', x: 'l4L_rVqN2YAR7UIOmUvnIUbE2JoQ7bxxqEViGbBnQHs', y: '7kBkvXPJjIts4ILri829yOhFfcGCHFo1ki1yWY7PD74' };
const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
function b32decode(str) {
  const clean = String(str || '').toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1').replace(/U/g, 'V').replace(/^MND1?/, '');
  const out = []; let bits = 0, value = 0;
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx < 0) return null;
    value = (value << 5) | idx; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Uint8Array.from(out);
}
function b32encode(bytes) {
  let bits = 0, value = 0, out = '';
  for (const b of bytes) { value = (value << 8) | b; bits += 8; while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function groupCode(str) { return (str.match(/.{1,5}/g) || []).join('-'); }
async function shaBytes(str, n) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return new Uint8Array(buf).slice(0, n);
}
async function deviceId() {
  let id = await store.getMeta('deviceId');
  if (!id) { id = b32encode(crypto.getRandomValues(new Uint8Array(6))); await store.setMeta('deviceId', id); }
  return id;
}
async function verifyCode(raw) {
  const bytes = b32decode(raw);
  if (!bytes || bytes.length < 78) return { ok: false, why: 'الكود ناقص أو فيه حرف غلط.' };
  const payload = bytes.slice(0, 14), sig = bytes.slice(14, 78);
  let key;
  try { key = await crypto.subtle.importKey('jwk', ACTIVATION_PUBKEY, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']); }
  catch (e) { return { ok: false, why: 'المتصفح مش بيدعم التحقق من الكود.' }; }
  const good = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, sig, payload);
  if (!good) return { ok: false, why: 'الكود مش صحيح. اتأكد إنك نسخته كامل.' };
  if (payload[0] !== 1) return { ok: false, why: 'الكود من نسخة قديمة، اطلب كود جديد.' };
  const exp = (payload[12] << 8) | payload[13];
  if (exp) { const today = Math.floor(Date.now() / 86400000); if (today > exp) return { ok: false, why: 'الكود ده انتهت صلاحيته.' }; }
  const dev = await deviceId();
  if (payload[5] & 1) {
    const mine = await shaBytes(dev, 6);
    for (let i = 0; i < 6; i++) if (mine[i] !== payload[6 + i]) return { ok: false, why: 'الكود ده متسجل لجهاز تاني.' };
  }
  return { ok: true, exp: exp || 0 };
}
async function loadLicense() {
  const lic = await store.getMeta('license');
  if (!lic || !lic.code) return null;
  const v = await verifyCode(lic.code);
  return v.ok ? lic : null;
}

/* ---------- storage (IndexedDB, saved on the phone) ---------- */
let db = null;
let memVisits = [], memPlaces = [], memMeta = {}, memMedia = {};
function openDb() {
  return new Promise(resolve => {
    if (!window.indexedDB) return resolve(null);
    const req = indexedDB.open('mandoobi', 3);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('visits')) d.createObjectStore('visits', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'key' });
      if (!d.objectStoreNames.contains('media')) d.createObjectStore('media', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('places')) d.createObjectStore('places', { keyPath: 'id' });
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
  async put(v, opts) {
    /* قاعدة الداتا: عميل واحد = زيارة واحدة في اليوم */
    if (!(opts && opts.allowDup) && v && v.placeId) {
      const list = db ? ((await tx('visits', 'readonly', s => s.getAll())) || []) : memVisits;
      const dup = list.find(x => x.id !== v.id && x.placeId === v.placeId && x.day === v.day);
      if (dup) { const e = new Error('DUP_VISIT_DAY'); e.code = 'DUP_VISIT_DAY'; e.dupId = dup.id; throw e; }
    }
    if (db) await tx('visits', 'readwrite', s => s.put(v)); else memVisits.push(v);
  },
  async del(id) { if (db) await tx('visits', 'readwrite', s => s.delete(id)); else memVisits = memVisits.filter(v => v.id !== id); },
  async places() { return db ? (await tx('places', 'readonly', s => s.getAll())) || [] : memPlaces.slice(); },
  async putPlace(p) { if (db) await tx('places', 'readwrite', s => s.put(p)); else { memPlaces = memPlaces.filter(x => x.id !== p.id); memPlaces.push(p); } },
  async delPlace(id) { if (db) await tx('places', 'readwrite', s => s.delete(id)); else memPlaces = memPlaces.filter(x => x.id !== id); },
  async getMeta(k) { if (!db) return memMeta[k]; const r = await tx('meta', 'readonly', s => s.get(k)); return r ? r.value : undefined; },
  async setMeta(k, value) { if (db) await tx('meta', 'readwrite', s => s.put({ key: k, value })); else memMeta[k] = value; },
  async putMedia(rec) { if (db) await tx('media', 'readwrite', s => s.put(rec)); else memMedia[rec.id] = rec; },
  async getMedia(id) { if (!db) return memMedia[id]; return tx('media', 'readonly', s => s.get(id)); },
  async delMedia(id) { if (db) await tx('media', 'readwrite', s => s.delete(id)); else delete memMedia[id]; },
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
/* ميعاد الزيارة الجاية: يوم بصيغة YYYY-MM-DD (اختياري) */
function fmtDay(ds) {
  if (!ds) return '';
  const d = new Date(ds + 'T12:00:00');
  if (isNaN(d)) return ds;
  const wd = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'][d.getDay()];
  return `${wd} ${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()}`;
}
function nextAtOf(p) {
  if (!p) return '';
  const l = visitsOf(p.id)[0];
  return (l && l.nextAt) || p.nextAt || '';
}
/* ---------- أصوات الحالات ---------- */
const SND_MAP = {
  'مهتم': 'st-interested.wav',
  'عميل فعلي': 'st-deal.wav',
  'يحتاج متابعة': 'st-followup.wav',
  'غير متهم': 'st-notinterested.wav',
  'معترض': 'st-objection.wav',
  'غير موجود': 'st-absent.wav'
};
function sndOn() { try { return localStorage.getItem('mandoobi_sound') !== 'off'; } catch (e) { return true; } }
function setSnd(on) { try { localStorage.setItem('mandoobi_sound', on ? 'on' : 'off'); } catch (e) {} }
let sndCur = null;
function playStatus(status) {
  if (!sndOn()) return;
  const f = SND_MAP[status];
  if (!f) return;
  try {
    if (sndCur) { try { sndCur.pause(); sndCur.currentTime = 0; } catch (e) {} }
    const a = new Audio(f);
    a.preload = 'auto';
    a.volume = 0.85;
    sndCur = a;
    const pr = a.play();
    if (pr && pr.catch) pr.catch(() => {});
  } catch (e) {}
}
function mapUrl(v) { return `https://www.google.com/maps?q=${v.lat},${v.lon}`; }
/* رقم واتساب: بيحوّل الرقم المحلي المصري (01...) للصيغة الدولية (20...) */
function waNumber(p) {
  let d = String(p == null ? '' : p).replace(/\D/g, '');
  if (!d) return '';
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('0')) d = '20' + d.slice(1);
  return d.length >= 8 ? d : '';
}
function stClass(s) {
  return ({ 'مهتم': 's-yes', [DEAL_STATUS]: 's-deal', 'غير مهتم': 's-no', 'معترض': 's-obj', 'يحتاج متابعة': 's-fu', 'غير موجود': 's-miss' })[s] || 's-miss';
}
/* نسبة التحويل — التعريف هنا وبس، عدّله من المكان ده لو حبيت:
   اللي بقوا عملاء فعليين ÷ اللي اتزاروا في نفس اليوم × 100 */
const CONVERSION_STATUS = DEAL_STATUS;
function conversionOf(list) {
  const total = list.length;
  const won = list.filter(v => v.status === CONVERSION_STATUS).length;
  return { total, won, pct: total ? Math.round((won / total) * 100) : null };
}
function pctText(c) { return c.pct == null ? '—' : c.pct + '%'; }
const placeKey = s => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();
/* تطبيع عربي: الهمزات والتاء المربوطة والياء والتشكيل و«ال» التعريف */
function normAr(s) {
  return String(s == null ? '' : s)
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي').replace(/ئ/g, 'ي').replace(/ؤ/g, 'و')
    .replace(/ة/g, 'ه')
    .replace(/[^\u0621-\u064A0-9a-zA-Z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim().toLowerCase();
}
function tokensAr(s) {
  return normAr(s).split(' ').filter(Boolean).map(t => {
    let x = t;
    if (x.length > 3 && x.startsWith('و')) x = x.slice(1);
    if (x.length > 3 && x.startsWith('ال')) x = x.slice(2);
    return x;
  }).filter(Boolean);
}
/* كل كلمة في البحث لازم تطلع في الكلام، بأي ترتيب */
function nameMatches(text, q) {
  const qt = tokensAr(q);
  if (!qt.length) return true;
  const tt = tokensAr(text);
  return qt.every(t => tt.some(x => x.startsWith(t) || (t.startsWith(x) && x.length >= 3)));
}
function lev(a, b) {
  a = String(a); b = String(b);
  const m = a.length, n = b.length;
  if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}
/* الرقم كمفتاح: 01xxxxxxxxx أو +20 1xxxxxxxxx أو 1xxxxxxxxx كلهم واحد */
function phoneKey(p) {
  let d = String(p == null ? '' : p).replace(/\D/g, '');
  if (!d) return '';
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('20') && d.length >= 12) d = '0' + d.slice(2);
  else if (d.length === 10 && d.startsWith('1')) d = '0' + d;
  return d.length >= 8 ? d : '';
}
function distanceM(lat1, lon1, lat2, lon2) {
  const R = 6371000, toR = Math.PI / 180;
  const dLat = (Number(lat2) - Number(lat1)) * toR, dLon = (Number(lon2) - Number(lon1)) * toR;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(Number(lat1) * toR) * Math.cos(Number(lat2) * toR) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}
/* أماكن قريبة من اسم جديد: نفس الكلمات أو فرق حروف بسيط */
function similarPlaces(name, excludeId) {
  const na = normAr(name);
  const qt = new Set(tokensAr(name));
  if (!na) return [];
  return S.places.filter(p => p.id !== excludeId).map(p => {
    const pt = new Set(tokensAr(p.name));
    let inter = 0; qt.forEach(t => { if (pt.has(t)) inter++; });
    const union = new Set([...qt, ...pt]).size || 1;
    return { p, last: visitsOf(p.id)[0], n: visitsOf(p.id).length, jac: inter / union, dist: lev(na, normAr(p.name)) };
  }).filter(x => x.dist <= 2 || x.jac >= 0.34)
    .sort((a, b) => a.dist - b.dist || b.jac - a.jac)
    .slice(0, 4);
}
const newId = pre => pre + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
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
  tab: 'home', openPlaceId: null, openVisitId: null,
  visits: [], places: [], kinds: DEFAULT_KINDS.slice(),
  q: '', day: '', status: 'الكل', fGov: '', fMarkaz: '', area: '',
  draft: null, addingKind: false,
  exScope: 'all', exDay: '', exShow: '', installEvt: null, delArm: null,
};
const mediaUrls = {};   /* mediaId -> objectURL */
let rec = null;         /* voice recorder in progress */

function newDraft() {
  return { at: new Date().toISOString(), place: '', kind: S.kinds[0], phone: '', status: 'مهتم', notes: '', gps: null, gpsState: '', gov: '', markaz: '', area: '', areaState: '', objection: '', nextAt: '', media: [], placeId: null, locTouched: {} };
}

/* ---------- places ---------- */
function placeById(id) { return S.places.find(p => p.id === id); }
function visitsOf(placeId) { return S.visits.filter(v => v.placeId === placeId).sort((a, b) => b.at.localeCompare(a.at)); }
/* موقع العميل: آخر زيارة فيها موقع، وإلا اللي متخزن على العميل نفسه */
function locOf(p) {
  const v = visitsOf(p.id).find(x => x.gov || x.area);
  return { gov: (v && v.gov) || p.gov || '', area: (v && v.area) || p.area || '' };
}
function inScope(v) {
  return (S.status === 'الكل' || v.status === S.status) && (!S.day || v.day === S.day);
}
function matchesQuery(v, q) {
  const digits = q.replace(/\D/g, '');
  return nameMatches(v.notes, q) || (digits.length >= 2 && phoneKey(v.phone).includes(phoneKey(q)));
}
function matches(v) { return inScope(v) && (!S.q.trim() || matchesQuery(v, S.q.trim())); }
async function ensurePlace(name, kind, phone, atIso) {
  const key = placeKey(name);
  let p = S.places.find(x => placeKey(x.name) === key);
  if (!p) {
    p = { id: newId('p'), name: String(name).trim(), kind: kind || '', phone: phone || '', createdAt: atIso };
    await store.putPlace(p);
    S.places.push(p);
  } else if (!p.phone && phone) {
    p.phone = phone;
    await store.putPlace(p);
  }
  return p;
}
/* تحويل الحالات القديمة للخمسة الجديدة */
async function migrateStatuses() {
  let changed = false;
  for (const v of S.visits) {
    const mapped = STATUS_MAP[v.status];
    if (mapped && mapped !== v.status) { v.status = mapped; await store.put(v); changed = true; }
  }
  return changed;
}
/* الزيارات القديمة اللي اتسجلت قبل ملفات الأماكن: بتتجمع في ملفات من غير ما تضيع ولا تتكرر */
async function migratePlaces() {
  const loose = S.visits.filter(v => !v.placeId).sort((a, b) => a.at.localeCompare(b.at));
  if (!loose.length) return false;
  const byName = {}, byPhone = {};
  for (const p of S.places) {
    byName[placeKey(p.name)] = p;
    const pk = phoneKey(p.phone); if (pk) byPhone[pk] = p;
  }
  for (const v of loose) {
    const pk = phoneKey(v.phone);
    let p = (pk && byPhone[pk]) || byName[placeKey(v.place) || 'مكان'];
    if (!p) {
      p = { id: newId('p'), name: String(v.place || 'مكان').trim(), kind: v.kind || '', phone: v.phone || '', createdAt: v.at };
      await store.putPlace(p);
      S.places.push(p);
      byName[placeKey(p.name)] = p;
      const k2 = phoneKey(p.phone); if (k2) byPhone[k2] = p;
    } else if (!p.phone && v.phone) {
      p.phone = v.phone;
      await store.putPlace(p);
      const k2 = phoneKey(p.phone); if (k2) byPhone[k2] = p;
    }
    v.placeId = p.id;
    await store.put(v);
  }
  return true;
}

/* ---------- اقتراح الأماكن المحفوظة وانت بتكتب ---------- */
function suggestPlaces(qstr) {
  const q = placeKey(qstr);
  const digits = String(qstr == null ? '' : qstr).replace(/\D/g, '');
  if (!q) return [];
  return S.places.map(p => ({ p, last: visitsOf(p.id)[0], n: visitsOf(p.id).length, name: placeKey(p.name) }))
    .filter(x => nameMatches(x.p.name, qstr) || (digits.length >= 2 && phoneKey(x.p.phone).includes(phoneKey(qstr))))
    .sort((a, b) => String((b.last && b.last.at) || '').localeCompare(String((a.last && a.last.at) || '')))
    .slice(0, 5);
}
function suggestHtml() {
  const d = S.draft; if (!d) return '';
  const q = (d.place || '').trim();
  if (!q) return '';
  const hits = suggestPlaces(q);
  if (!hits.length) return `<div class="sug-none">عميل جديد — هيتسجل باسم «${esc(q)}»</div>`;
  return hits.map(({ p, last, n }) => `<button type="button" class="sug" data-pickplace="${p.id}">
      <span class="sug-main"><b>${esc(p.name)}</b><span class="sug-meta">${esc(p.kind || 'بدون نوع')} · ${n} ${n === 1 ? 'زيارة' : 'زيارات'}${last ? ' · آخر زيارة ' + esc(fmt(last.at)) : ''}</span></span>
      <span class="sug-add">ضيف عليه</span>
    </button>`).join('');
}
function paintSuggest() {
  const box = $('#sugg'); if (!box) return;
  box.innerHTML = suggestHtml();
}

/* ---------- ألواح (sheets) ---------- */
function closeSheet() { const s = $('#sheet'); if (s) s.remove(); document.body.classList.remove('sheetopen'); }
function sheet(html) {
  closeSheet();
  const d = document.createElement('div');
  d.id = 'sheet';
  d.className = 'sheet';
  d.innerHTML = `<div class="sheet-inner"><div class="grab" aria-hidden="true"></div>${html}</div>`;
  document.body.appendChild(d);
  document.body.classList.add('sheetopen');
  d.addEventListener('click', e => { if (e.target === d) closeSheet(); });
}
function similarSheet(name, list) {
  sheet(`<div class="sheet-h">فيه عميل قريب من الاسم ده</div>
    <div class="sheet-sub">انت كتبت «${esc(name)}». تضيف الزيارة لعميل موجود ولا تسجل عميل جديد؟</div>
    ${list.map(({ p, last, n }) => `<button type="button" class="sug" data-samesave="${p.id}">
      <span class="sug-main"><b>${esc(p.name)}</b><span class="sug-meta">${n} ${n === 1 ? 'زيارة' : 'زيارات'}${last ? ' · آخر زيارة ' + esc(fmt(last.at)) : ''}</span></span>
      <span class="sug-add">نفس العميل</span></button>`).join('')}
    <button type="button" class="btn ghost" data-newsave="1" style="margin-top:8px">لأ، ده عميل جديد</button>
    <button type="button" class="btn ghost" data-sheetclose="1" style="margin-top:8px">رجوع للزيارة</button>`);
}
function mergeItems(fromId) {
  return S.places.filter(p => p.id !== fromId).map(p => ({ p, last: visitsOf(p.id)[0], n: visitsOf(p.id).length }))
    .sort((a, b) => String((b.last && b.last.at) || '').localeCompare(String((a.last && a.last.at) || '')));
}
function mergeListHtml(items, q) {
  const hit = items.filter(x => nameMatches(x.p.name, q || ''));
  if (!hit.length) return '<div class="sug-none">مفيش عميل بالاسم ده</div>';
  return hit.map(({ p, last, n }) => `<button type="button" class="sug" data-mergepick="${p.id}">
      <span class="sug-main"><b>${esc(p.name)}</b><span class="sug-meta">${n} ${n === 1 ? 'زيارة' : 'زيارات'}${last ? ' · آخر زيارة ' + esc(fmt(last.at)) : ''}</span></span>
      <span class="sug-add">اختار</span></button>`).join('');
}
function mergePickSheet(fromId) {
  const from = placeById(fromId);
  if (!from) return;
  S.mergeFrom = fromId;
  S.mergeItems = mergeItems(fromId);
  sheet(`<div class="sheet-h">دمج «${esc(from.name)}» مع عميل تاني</div>
    <div class="sheet-sub">كل زيارات «${esc(from.name)}» هتتنقل للعميل اللي تختاره، ومش هتضيع ولا تتكرر.</div>
    <div class="search" style="margin:12px 0"><input id="mergeq" type="search" placeholder="دور على العميل" autocomplete="off" aria-label="دور على العميل"></div>
    <div id="mergelist">${mergeListHtml(S.mergeItems, '')}</div>
    <button type="button" class="btn ghost" data-sheetclose="1" style="margin-top:8px">إلغاء</button>`);
}
function mergeConfirmSheet(toId) {
  const from = placeById(S.mergeFrom), to = placeById(toId);
  if (!from || !to) return;
  const n = S.visits.filter(v => v.placeId === from.id).length;
  sheet(`<div class="sheet-h">تأكيد الدمج</div>
    <div class="sheet-sub">${n} ${n === 1 ? 'زيارة' : 'زيارات'} هتتنقل من «${esc(from.name)}» لـ «${esc(to.name)}»، وسجل «${esc(from.name)}» هيتشال.</div>
    <button type="button" class="btn" data-mergego="${from.id}|${to.id}" style="margin-top:14px">أيوة، ادمج</button>
    <button type="button" class="btn ghost" data-sheetclose="1" style="margin-top:8px">إلغاء</button>`);
}
async function mergePlaces(fromId, toId) {
  const from = placeById(fromId), to = placeById(toId);
  if (!from || !to) return;
  const vs = S.visits.filter(v => v.placeId === fromId);
  try {
    for (const v of vs) { v.placeId = toId; v.place = to.name; await store.put(v, { allowDup: true }); }
    if (!to.phone && from.phone) { to.phone = from.phone; await store.putPlace(to); }
    if (!to.kind && from.kind) { to.kind = from.kind; await store.putPlace(to); }
    await store.delPlace(fromId);
  } catch (e) { toast('مقدرتش أدمج، جرب تاني'); return; }
  S.places = S.places.filter(p => p.id !== fromId);
  S.openPlaceId = toId; S.openVisitId = null;
  render();
  toast(`اتدمجوا: ${vs.length} ${vs.length === 1 ? 'زيارة' : 'زيارات'} اتنقلت لـ ${to.name}`);
}

/* ---------- GPS ---------- */
function grabGps() {
  const d = S.draft;
  if (!d) return;
  if (!navigator.geolocation) { d.gpsState = 'err:الجهاز مش بيدعم الموقع'; paintGps(); return; }
  d.gpsState = 'busy'; paintGps();
  navigator.geolocation.getCurrentPosition(pos => {
    if (S.draft !== d) return;
    const prev = d.gps;
    d.gps = { lat: pos.coords.latitude.toFixed(6), lon: pos.coords.longitude.toFixed(6), acc: Math.round(pos.coords.accuracy) };
    if (!prev || distanceM(prev.lat, prev.lon, d.gps.lat, d.gps.lon) > 60) d.locTouched = {};
    d.gpsState = 'ok'; paintGps();
    lookupArea(d);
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
  if (d.gpsState === 'busy') { box.className = 'gps'; box.innerHTML = '<span class="recdot"></span> بدور على إشارة الـGPS...'; btn.className = 'gpsbtn busy'; btn.textContent = 'بدور...'; }
  else if (d.gpsState === 'ok') {
    const acc = `دقة ±${d.gps.acc} متر`;
    const bits = [d.gov, d.area].filter(Boolean);
    let tail = '';
    if (!bits.length && d.areaState === 'busy') tail = ' · بحدد المكان...';
    else if (!bits.length && d.areaState === 'err') tail = ' · مفيش نت لتحديد المكان، اكتبه بنفسك';
    box.className = 'gps';
    box.innerHTML = bits.length ? `<b>${esc(bits.join(' · '))}</b> · ${acc}` : `${acc}${tail}`;
    btn.className = 'gpsbtn'; btn.textContent = 'حدّث الموقع';
    [['#govin2', d.gov], ['#areain2', d.area]].forEach(([sel, val]) => {
      const el = $(sel); if (el && document.activeElement !== el) el.value = val || '';
    });
  }
  else if (d.gpsState.startsWith('err:')) { box.className = 'gps warn'; box.textContent = d.gpsState.slice(4) + '. تقدر تحفظ الزيارة من غير موقع.'; btn.className = 'gpsbtn'; btn.textContent = 'جرب تاني'; }
  else { box.className = 'gps'; box.textContent = ''; btn.className = 'gpsbtn'; btn.textContent = 'سجل موقعي (GPS)'; }
}

/* ---------- المحافظة / المنطقة (reverse geocode) ---------- */
const AREA_CACHE_KEY = 'mandoobi.loc.v1';
const AREA_TTL = 1000 * 60 * 60 * 24 * 120;   /* 120 يوم */
const PREFIXES = [/^محافظة\s+/, /^مركز\s+/, /^قسم\s+/, /^حي\s+/, /^مدينة\s+/, /^Governorate of\s+/i, /^Markaz\s+/i];
function cleanName(x) {
  let t = String(x == null ? '' : x).trim();
  for (const r of PREFIXES) t = t.replace(r, '');
  return t.replace(/\s+/g, ' ').trim();
}
function locFromAddress(ad) {
  const g = (ad && (ad.state || ad.province || ad.region)) || '';
  const a = (ad && (ad.suburb || ad.neighbourhood || ad.quarter || ad.town || ad.village || ad.hamlet || ad.city)) || '';
  return { gov: cleanName(g), area: cleanName(a) };
}
function locCache() { try { return JSON.parse(localStorage.getItem(AREA_CACHE_KEY) || '{}'); } catch (e) { return {}; } }
function locCacheSet(k, v) { try { const c = locCache(); c[k] = { v, t: Date.now() }; localStorage.setItem(AREA_CACHE_KEY, JSON.stringify(c)); } catch (e) {} }
function locKeyOf(lat, lon) { return Number(lat).toFixed(3) + ',' + Number(lon).toFixed(3); }
function fillLoc(d, loc) {
  if (!d || !loc) return;
  const t = d.locTouched || {};
  for (const k of ['gov', 'area']) {
    if (t[k]) continue;              /* اللي كتبه بإيده بيفضل زي ما هو */
    d[k] = loc[k] || '';             /* والقيمة القديمة بتتمسح لو مفيش اسم جديد */
  }
}
async function lookupArea(d) {
  if (!d || !d.gps) return;
  const key = locKeyOf(d.gps.lat, d.gps.lon);
  const hit = locCache()[key];
  if (hit && hit.v && (Date.now() - hit.t) < AREA_TTL) {
    fillLoc(d, hit.v); d.areaState = 'ok'; paintGps(); return;
  }
  d.areaState = 'busy'; paintGps();
  try {
    const url = 'https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=16&addressdetails=1'
      + '&accept-language=ar&lat=' + encodeURIComponent(d.gps.lat) + '&lon=' + encodeURIComponent(d.gps.lon);
    const res = await fetch(url, { headers: { Accept: 'application/json' }, referrerPolicy: 'strict-origin-when-cross-origin' });
    if (!res.ok) throw new Error('http ' + res.status);
    const js = await res.json();
    const loc = locFromAddress(js && js.address);
    if (!loc.gov && !loc.area) throw new Error('empty');
    locCacheSet(key, loc);
    fillLoc(d, loc);
    d.areaState = 'ok';
  } catch (e) { d.areaState = 'err'; }
  paintGps();
}
async function saveLocFromSheet(id) {
  const v = S.visits.find(x => x.id === id);
  if (!v) { closeSheet(); return; }
  const g = $('#govin'), a = $('#areain');
  v.gov = g ? g.value.trim() : (v.gov || '');
  v.area = a ? a.value.trim() : (v.area || '');
  try { await store.put(v); } catch (e) { toast('مقدرتش أحفظ، جرب تاني'); return; }
  const p = placeById(v.placeId);
  if (p) { p.gov = v.gov || p.gov || ''; p.area = v.area || p.area || ''; try { await store.putPlace(p); } catch (e) {} }
  closeSheet(); render(); toast('اتحفظ الموقع');
}
function locSheet(id) {
  const v = S.visits.find(x => x.id === id);
  if (!v) return;
  sheet(`<div class="sheet-h">موقع الزيارة</div>
    <div class="sheet-sub">الأسماء دي بتتحدد أوتوماتيك من الـGPS. عدّلها لو المكان اتحدد غلط.</div>
    <label for="govin">المحافظة</label>
    <input id="govin" type="text" value="${esc(v.gov || '')}" placeholder="مثلا: القاهرة" autocomplete="off">
    <label for="areain">المنطقة</label>
    <input id="areain" type="text" value="${esc(v.area || '')}" placeholder="مثلا: زهراء المعادي" autocomplete="off">
    <button type="button" class="btn" data-locsave="${v.id}" style="margin-top:12px">حفظ</button>
    <button type="button" class="btn ghost" data-sheetclose="1" style="margin-top:8px">إلغاء</button>`);
  const el = $('#govin'); if (el) el.focus();
}

/* ---------- media ---------- */
function addDraftMedia(blob, kind, dur) {
  const d = S.draft; if (!d) return;
  d.media = d.media || [];
  if (d.media.length >= 8) { toast('الحد الأقصى 8 صور أو تسجيلات للزيارة'); return; }
  const id = newId('m');
  const url = URL.createObjectURL(blob);
  mediaUrls[id] = url;
  d.media.push({ id, kind, type: blob.type, size: blob.size, dur: dur || 0, blob, url });
  render();
}
function dropDraftMedia(id) {
  const d = S.draft; if (!d) return;
  const m = (d.media || []).find(x => x.id === id);
  if (m && m.url) URL.revokeObjectURL(m.url);
  delete mediaUrls[id];
  d.media = (d.media || []).filter(x => x.id !== id);
  render();
}
async function shrinkImage(file) {
  try {
    const bmp = await createImageBitmap(file);
    const max = 1400;
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    c.getContext('2d').drawImage(bmp, 0, 0, w, h);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.78));
    if (blob) return blob;
  } catch (e) { /* بعض الصور مش بتتقري هنا: بنحفظها زي ما هي */ }
  return file;
}
async function startRec() {
  if (!navigator.mediaDevices || !window.MediaRecorder) { toast('التسجيل مش مدعوم في المتصفح ده'); return; }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const chunks = [];
    const mr = new MediaRecorder(stream);
    mr.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
    mr.onstop = () => {
      stream.getTracks().forEach(t => t.stop());
      const type = mr.mimeType || 'audio/webm';
      const dur = Math.max(1, Math.round((Date.now() - (rec ? rec.startedAt : Date.now())) / 1000));
      clearInterval(rec && rec.timer);
      rec = null;
      const blob = new Blob(chunks, { type });
      if (blob.size) addDraftMedia(blob, 'audio', dur); else render();
    };
    rec = { mr, chunks, startedAt: Date.now(), timer: setInterval(() => { const el = $('#rectime'); if (el) el.textContent = Math.floor((Date.now() - rec.startedAt) / 1000) + ' ث'; }, 500) };
    mr.start();
    render();
  } catch (e) {
    toast('مقدرتش أفتح الميكروفون: اتأكد من إذن التسجيل');
  }
}
function stopRec() { if (rec && rec.mr && rec.mr.state !== 'inactive') rec.mr.stop(); }

function mediaTiles(list, editable) {
  if (!list || !list.length) return '';
  return `<div class="media">` + list.map(m => {
    const url = m.url || mediaUrls[m.id] || '';
    const x = editable ? `<button type="button" class="x" data-rmmedia="${esc(m.id)}" aria-label="امسح المرفق">×</button>` : '';
    if (m.kind === 'photo') {
      return url
        ? `<div class="thumb"><img src="${url}" alt="صورة الزيارة" data-zoom="${url}">${x}</div>`
        : `<div class="thumb"></div>`;
    }
    return `<div class="audioclip"><span aria-hidden="true">🎙</span>${url ? `<audio controls preload="metadata" src="${url}"></audio>` : '<small>بيتحمل…</small>'}<small>${m.dur ? esc(m.dur) + ' ث' : 'تسجيل'}</small>${editable ? `<button type="button" class="rm" data-rmmedia="${esc(m.id)}" aria-label="امسح التسجيل">×</button>` : ''}</div>`;
  }).join('') + `</div>`;
}
async function ensureMedia(v) {
  if (!v || !v.media || !v.media.length) return false;
  let loaded = false;
  for (const m of v.media) {
    if (mediaUrls[m.id]) continue;
    try {
      const r = await store.getMedia(m.id);
      if (r && r.blob) { mediaUrls[m.id] = URL.createObjectURL(r.blob); loaded = true; }
    } catch (e) { /* مش موجود */ }
  }
  return loaded;
}

/* ---------- views ---------- */
function chips(list, current, attr) {
  return list.map(x => `<button type="button" class="chip${x === current ? ' on' : ''}" data-${attr}="${esc(x)}">${esc(x)}</button>`).join('');
}
function objectionStats() {
  const withObj = S.visits.filter(v => v.objection);
  const byReason = {};
  withObj.forEach(v => { byReason[v.objection] = (byReason[v.objection] || 0) + 1; });
  const top = Object.entries(byReason).sort((a, b) => b[1] - a[1]).slice(0, 3);
  const byArea = {};
  withObj.forEach(v => { const a = v.area || 'بدون منطقة'; byArea[a] = byArea[a] || {}; byArea[a][v.objection] = (byArea[a][v.objection] || 0) + 1; });
  const perArea = Object.entries(byArea).map(([a, m]) => { const best = Object.entries(m).sort((x, y) => y[1] - x[1])[0]; return { area: a, reason: best[0], n: best[1] }; })
    .sort((x, y) => y.n - x.n).slice(0, 3);
  return { total: withObj.length, top, perArea };
}
function viewHome() {
  const today = dayOf(new Date());
  const yd = new Date(); yd.setDate(yd.getDate() - 1); const yKey = dayOf(yd);
  const scope = S.homeDay === 'all' ? null : S.homeDay === 'yesterday' ? yKey : today;
  const dayVisits = scope ? S.visits.filter(v => v.day === scope) : S.visits;
  const cnt = st => dayVisits.filter(v => v.status === st).length;
  const conv = conversionOf(dayVisits);
  const prev = conversionOf(S.visits.filter(v => v.day === yKey));
  const delta = (prev.total && conv.total) ? conv.pct - prev.pct : null;

  const latestOf = p => visitsOf(p.id)[0] || null;
  const needsCall = S.places.filter(p => { const l = latestOf(p); return l && p.phone && (l.status === 'مهتم' || l.status === 'يحتاج متابعة'); });
  const revisit = S.places.filter(p => { const l = latestOf(p); return l && l.status === 'يحتاج متابعة'; });
  const incomplete = S.visits.filter(v => !v.gov && !v.area).sort((a, b) => b.at.localeCompare(a.at));
  const dueNext = S.places.filter(p => { const n = nextAtOf(p); return n && n <= today; })
    .sort((a, b) => nextAtOf(a).localeCompare(nextAtOf(b)));
  const tasks = [];
  if (dueNext.length) tasks.push({ k: 'next', n: dueNext.length, t: 'عميل له ميعاد زيارة', id: dueNext[0].id });
  if (needsCall.length) tasks.push({ k: 'call', n: needsCall.length, t: 'عميل محتاج اتصال', id: needsCall[0].id });
  if (incomplete.length) tasks.push({ k: 'incomplete', n: incomplete.length, t: 'زيارة لم تكتمل بياناتها', id: incomplete[0].id });
  if (revisit.length) tasks.push({ k: 'revisit', n: revisit.length, t: 'عميل مطلوب إعادة زيارته', id: revisit[0].id });
  const taskCount = needsCall.length + incomplete.length + revisit.length + dueNext.length;

  const recent = S.visits.slice().sort((a, b) => b.at.localeCompare(a.at)).slice(0, 5);
  const ring = (() => {
    const pct = conv.pct == null ? 0 : conv.pct;
    const r = 26, c = 2 * Math.PI * r, on = c * pct / 100;
    return `<svg viewBox="0 0 64 64" width="64" height="64" class="ring" aria-hidden="true">
      <circle cx="32" cy="32" r="${r}" fill="none" stroke="#dceee9" stroke-width="7"/>
      <circle cx="32" cy="32" r="${r}" fill="none" stroke="#0f766a" stroke-width="7" stroke-linecap="round" stroke-dasharray="${on.toFixed(1)} ${(c - on).toFixed(1)}" transform="rotate(-90 32 32)"/>
      <text x="32" y="37" text-anchor="middle" font-size="15" font-weight="700" fill="#0b5c53">${conv.total ? pct + '%' : '—'}</text>
    </svg>`;
  })();

  const icoCall = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6.5 3.5h3l1.5 4-2 1.5a11 11 0 0 0 5 5l1.5-2 4 1.5v3a2 2 0 0 1-2.2 2A16.5 16.5 0 0 1 4.5 5.7 2 2 0 0 1 6.5 3.5Z"/></svg>';
  const icoInc = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 8.5v4M12 16h.01"/><path d="M12 3.5 21 20H3z"/></svg>';
  const icoCal = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5.5" width="17" height="14" rx="2.4"/><path d="M8 3.5v4M16 3.5v4M3.5 10.5h17"/></svg>';
  const icoRe = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 1 1-2.4-5.7"/><path d="M20 4v4h-4"/></svg>';

  let html = `<div class="hhero">
    <div class="hhero-top">
      <button type="button" class="hbell" data-gotasks="1" aria-label="المهام">
        <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 15v-4a6 6 0 1 0-12 0v4l-1.5 2.5h15L18 15Z"/><path d="M10 19.5a2 2 0 0 0 4 0"/></svg>
        ${taskCount ? `<i>${taskCount}</i>` : ''}
      </button>
      <div class="hgreet"><b>مرحبا ${esc(USER_NAME)}</b><span>مندوب المبيعات</span></div>
      <div class="havatar">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="9" r="3.6"/><path d="M4.8 20a7.2 7.2 0 0 1 14.4 0"/></svg>
        <i></i>
      </div>
    </div>
  </div>

  <div class="hcard">
    <div class="hcard-h">
      <span class="htitle">أداء اليوم</span>
      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="#0f766a" stroke-width="2.4" stroke-linecap="round"><path d="M5 19V11M12 19V5M19 19v-5"/></svg>
    </div>
    <label class="hday" for="hday">
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M8 3.5v3M16 3.5v3M3.5 10h17"/></svg>
      <select id="hday">
        <option value="today"${S.homeDay === 'today' ? ' selected' : ''}>اليوم</option>
        <option value="yesterday"${S.homeDay === 'yesterday' ? ' selected' : ''}>أمس</option>
        <option value="all"${S.homeDay === 'all' ? ' selected' : ''}>كل الأيام</option>
      </select>
    </label>
    <div class="hkpis">
      <button type="button" class="hkpi" data-hkpi="معترض">
        <span class="hk-ico i-obj"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"><path d="M12 7v6"/><path d="M12 17h.01"/></svg></span>
        <b class="num">${cnt('معترض')}</b><span class="hk-l">عملاء معترضين</span>
      </button>
      <button type="button" class="hkpi" data-hkpi="يحتاج متابعة">
        <span class="hk-ico i-fu"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.2"/><path d="M12 7.6V12l3 1.8"/></svg></span>
        <b class="num">${cnt('يحتاج متابعة')}</b><span class="hk-l">عملاء يحتاجون متابعة</span>
      </button>
      <button type="button" class="hkpi" data-hkpi="${esc(DEAL_STATUS)}">
        <span class="hk-ico i-deal"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="9" r="3.1"/><path d="M3.6 19a5.4 5.4 0 0 1 10.8 0"/><circle cx="17.2" cy="10.4" r="2.3"/><path d="M14.6 18.6a4 4 0 0 1 6.6-3"/></svg></span>
        <b class="num">${cnt(DEAL_STATUS)}</b><span class="hk-l">عملاء فعليين</span>
      </button>
      <button type="button" class="hkpi" data-goday="1">
        <span class="hk-ico i-vis"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3.5v4M18 3.5v4"/><path d="M9.5 12.5l2 2 3.5-3.5"/><rect x="3.5" y="6" width="17" height="14" rx="2.4"/></svg></span>
        <b class="num">${dayVisits.length}</b><span class="hk-l">زيارات اليوم</span>
      </button>
    </div>
    <div class="hconv">
      ${ring}
      <div class="hconv-t"><b>نسبة التحويل</b><span>من الزيارات إلى عملاء فعليين</span></div>
      <div class="hconv-d">
        ${delta == null
          ? '<span class="hd-flat">مفيش بيانات أمس</span>'
          : `<span class="hd ${delta >= 0 ? 'up' : 'down'}" dir="ltr"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="${delta >= 0 ? 'M5 15l7-7 7 7' : 'M5 9l7 7 7-7'}"/></svg>${delta >= 0 ? '+' : ''}${delta}%</span><span class="hd-l">مقارنة بالأمس</span>`}
      </div>
    </div>
  </div>

  <div class="htasks">
    <div class="htasks-h">
      <span>المهام المطلوبة اليوم</span>
      <button type="button" class="htasks-n" data-gotasks="1">${taskCount} ${taskCount === 1 ? 'مهمة' : 'مهام'} ›</button>
    </div>
    <div class="htasks-row">
      ${tasks.length ? tasks.slice(0, 3).map(t => `<button type="button" class="htask t-${t.k}" data-task="${t.k}">
          <span class="ht-ico">${t.k === 'next' ? icoCal : t.k === 'call' ? icoCall : t.k === 'incomplete' ? icoInc : icoRe}</span>
          <b>${esc(t.t)}</b>
          <span class="ht-n num">${t.n}</span>
        </button>`).join('') : '<div class="hempty">مفيش مهام معلقة النهاردة</div>'}
    </div>
  </div>

  <div class="hrecent">
    <div class="hcard-h">
      <span class="htitle">آخر الزيارات</span>
      <button type="button" class="hlink" data-goplaces="1">عرض الكل ›</button>
    </div>
    ${recent.length ? `<div class="hvlist">${recent.map(v => {
      const p = placeById(v.placeId);
      const loc = p ? locOf(p) : { area: v.area };
      const wa = waNumber(v.phone || (p && p.phone));
      return `<div class="hvrow">
        <span class="hv-bar ${stClass(v.status)}"></span>
        <button type="button" class="hv-main" data-openplace="${v.placeId}">
          <b>${esc(p ? p.name : v.place)}</b>
          <span class="hv-meta">
            <span class="st ${stClass(v.status)}">${esc(v.status)}</span>
            
            <i class="num">${esc(fmt(v.at))}</i>
          </span>
        </button>
        ${wa ? `<a class="hv-call" href="tel:${esc(wa)}" aria-label="اتصل">${icoCall}</a>` : ''}
        <button type="button" class="hv-go" data-openplace="${v.placeId}" aria-label="تفاصيل"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M14 6l-6 6 6 6"/></svg></button>
      </div>`;
    }).join('')}</div>`
    : '<div class="empty"><b>لسه مفيش زيارات</b>دوس «+ زيارة جديدة» تحت وسجل أول زيارة.</div>'}
  </div>

  ${(() => { const o = objectionStats(); return o.total ? `<div class="hcard objstat">
      <div class="objstat-h">أسباب الاعتراض <span>(${o.total})</span></div>
      <div class="objstat-list">${o.top.map(([r, n]) => `<span class="objpill">${esc(r)} <b>${n}</b></span>`).join('')}</div>
      ${o.perArea.length ? `<div class="objstat-area">${o.perArea.map(x => `<div><span>${esc(x.area)}</span><b>${esc(x.reason)} · ${x.n}</b></div>`).join('')}</div>` : ''}
    </div>` : ''; })()}`;
  return html;
}

function viewList() {
  const q = S.q.trim();
  const digits = q.replace(/\D/g, '');
  const rows = S.places.map(p => {
    const all = visitsOf(p.id);
    const hit = all.filter(inScope);
    return { p, all, hit, last: hit[0] };
  }).filter(x => {
    if (!x.hit.length) return false;
    const L = locOf(x.p);
    if (S.fGov && L.gov !== S.fGov) return false;
    if (S.area && L.area !== S.area) return false;
    if (!q) return true;
    return nameMatches(x.p.name + ' ' + (x.p.kind || ''), q) ||
      (digits.length >= 2 && phoneKey(x.p.phone).includes(phoneKey(q))) ||
      x.hit.some(v => matchesQuery(v, q));
  }).sort((a, b) => b.last.at.localeCompare(a.last.at));

  let html = `<div class="search">
    <svg class="i-search" viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/></svg>
    <input id="q" type="search" placeholder="دور بالاسم أو رقم الموبايل" value="${esc(S.q)}" autocomplete="off" aria-label="دور في العملاء بالاسم أو رقم الموبايل">
  </div>
  <div class="filters">
    <div class="daypick">
      <svg class="i-cal" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M8 3.5v3M16 3.5v3M3.5 10h17"/></svg>
      <label for="day">اليوم</label>
      <input id="day" type="date" dir="ltr" class="${S.day ? '' : 'isempty'}" value="${esc(S.day)}">
      ${S.day ? '' : '<span class="dayhint">اختار يوم</span>'}
    </div>
    ${S.day ? '<button type="button" class="chip clear" data-clearday="1">كل الأيام</button>' : ''}
  </div>
  <div class="chips" aria-label="فلترة بحالة العميل">${chips(['الكل'].concat(STATUSES), S.status, 'fstatus')}</div>
  ${(() => {
    const uniq = arr => [...new Set(arr.filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ar'));
    const locs = S.places.map(p => locOf(p));
    const govs = uniq(locs.map(x => x.gov));
    const areas = uniq(locs.filter(x => !S.fGov || x.gov === S.fGov).map(x => x.area));
    let out = '';
    if (govs.length > 1) out += `<div class="chips" aria-label="فلترة بالمحافظة">${chips(['كل المحافظات'].concat(govs), S.fGov || 'كل المحافظات', 'fgov')}</div>`;
    if (S.fGov && areas.length > 1) out += `<div class="chips" aria-label="فلترة بالمنطقة">${chips(['كل المناطق'].concat(areas), S.area || 'كل المناطق', 'farea')}</div>`;
    return out;
  })()}`;
  if (S.installEvt) html += `<button type="button" class="btn ghost" data-install="1" style="margin:0 0 12px">ثبّت «مندوبي» على الشاشة الرئيسية</button>`;
  if (!S.visits.length) {
    html += `<div class="empty"><svg viewBox="0 0 48 48" width="54" height="54" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 8h18l8 8v24H12z"/><path d="M30 8v8h8"/><path d="M18 24h14M18 31h9"/></svg><b>لسه مفيش زيارات</b>دوس «+ زيارة جديدة» وسجل أول زيارة.</div>`;
  } else if (!rows.length) {
    html += `<div class="empty"><b>مفيش زيارات في الفلتر ده</b>غيّر اليوم أو الحالة وشوف تاني.</div>`;
  } else {
    const visitCount = rows.reduce((n, x) => n + x.hit.length, 0);
    html += `<div class="list-head"><span>${rows.length} ${rows.length === 1 ? 'عميل' : rows.length <= 10 ? 'عملاء' : 'عميل'} · ${visitCount} زيارة</span><span>${S.day ? esc(S.day.split('-').reverse().join('/')) : 'كل الأيام'}</span></div>`;
    html += rows.map(({ p, all, hit, last }) => `<button type="button" class="card" data-openplace="${p.id}">
        <div class="card-top"><b class="place">${esc(p.name)}</b><span class="st ${stClass(last.status)}">${esc(last.status)}</span></div>
        <div class="meta"><span>${esc(p.kind || 'بدون نوع')}</span><i class="dot"></i><span>${all.length} ${all.length === 1 ? 'زيارة' : 'زيارات'}</span>${p.phone ? '<i class="dot"></i><span class="num">' + esc(p.phone) + '</span>' : ''}</div>
        <div class="last"><svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1"/><path d="M3.5 4.5V9H8"/></svg>آخر زيارة: <b>${esc(fmt(last.at))}</b></div>
      </button>`).join('');
  }
  return html;
}
function tasksSheet() {
  const today = dayOf(new Date());
  const latestOf = p => visitsOf(p.id)[0] || null;
  const needsCall = S.places.filter(p => { const l = latestOf(p); return l && p.phone && (l.status === 'مهتم' || l.status === 'يحتاج متابعة'); });
  const incomplete = S.visits.filter(v => !v.gov && !v.area);
  const revisit = S.places.filter(p => { const l = latestOf(p); return l && l.status === 'يحتاج متابعة'; });
  const dueNext = S.places.filter(p => { const n = nextAtOf(p); return n && n <= today; }).sort((a, b) => nextAtOf(a).localeCompare(nextAtOf(b)));
  const row = (k, t, n, sub) => `<button type="button" class="sug" data-gotask="${k}">
      <span class="sug-main"><b>${esc(t)}</b><span class="sug-meta">${esc(sub)}</span></span>
      <span class="sug-add num">${n}</span></button>`;
  const body = [
    dueNext.length ? row('next', 'عميل له ميعاد زيارة', dueNext.length, dueNext.slice(0, 3).map(p => p.name + ' · ' + fmtDay(nextAtOf(p))).join(' · ')) : '',
    needsCall.length ? row('call', 'عميل محتاج اتصال', needsCall.length, needsCall.slice(0, 3).map(p => p.name).join(' · ')) : '',
    revisit.length ? row('revisit', 'عميل مطلوب إعادة زيارته', revisit.length, revisit.slice(0, 3).map(p => p.name).join(' · ')) : '',
    incomplete.length ? row('incomplete', 'زيارة لم تكتمل بياناتها', incomplete.length, 'الموقع مش متسجل') : ''
  ].filter(Boolean).join('');
  sheet(`<div class="sheet-h">المهام المطلوبة اليوم</div>
    <div class="sheet-sub">كل اللي محتاج منك شغل، مضغوط في مكان واحد</div>
    ${body || '<div class="hempty">مفيش مهام معلقة النهاردة</div>'}
    <button type="button" class="btn ghost" data-sheetclose="1" style="margin-top:8px">رجوع</button>`);
}

function viewPlace() {
  const p = placeById(S.openPlaceId);
  if (!p) { S.openPlaceId = null; return viewList(); }
  const all = visitsOf(p.id);
  const last = all[0];
  const first = all[all.length - 1];
  const wa = waNumber(p.phone);
  const gpsVisit = all.find(v => v.lat);
  return `<div class="hero">
      <div class="eyebrow">ملف العميل</div>
      <h2>${esc(p.name)}</h2>
      ${last ? `<span class="st ${stClass(last.status)}">${esc(last.status)}</span>` : ''}
      <div class="counts"><span><b>${all.length}</b> زيارة</span>${last ? `<span>آخر زيارة <b>${esc(fmt(last.at))}</b></span>` : ''}</div>
    </div>
    <div class="group">
      <div class="kv"><span>النوع</span><b>${esc(p.kind || 'بدون نوع')}</b></div>
      <div class="kv"><span>الموبايل</span><b class="num">${esc(p.phone || 'مفيش')}</b></div>
      ${(() => { const ob = all.find(x => x.objection); return ob ? `<div class="kv"><span>آخر اعتراض</span><b>${esc(ob.objection)}</b></div>` : ''; })()}
      ${(() => { const n = nextAtOf(p); if (!n) return ''; const late = n < dayOf(new Date());
        return `<div class="kv"><span>ميعاد الزيارة الجاية</span><b class="num${late ? ' late' : ''}">${esc(fmtDay(n))}${late ? ' · فات' : ''}</b></div>`; })()}
      ${first && first !== last ? `<div class="kv"><span>أول زيارة</span><b class="num">${esc(fmt(first.at))}</b></div>` : ''}
      ${(() => {
        const l = last ? locOf(p) : {};
        const row = (label, val) => `<div class="kv"><span>${label}</span><b>${val ? esc(val) : 'مش متسجل'}</b></div>`;
        return row('المحافظة', l.gov) + row('المنطقة', l.area)
          + (last ? `<div class="kv kv-edit"><span>تعديل الموقع</span><button type="button" class="linkbtn" data-locedit="${last.id}">${(l.gov || l.area) ? 'عدّل' : 'اكتبه'}</button></div>` : '');
      })()}
    </div>
    <button type="button" class="btn" data-newhere="${p.id}">
      <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
      زيارة جديدة للعميل ده
    </button>
    ${p.phone ? `<div class="btnrow">
      <a class="btn tele" href="tel:${esc(p.phone)}"><svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 3.5h3l1.5 4-2 1.5a11 11 0 0 0 5 5l1.5-2 4 1.5v3a2 2 0 0 1-2.2 2A16.5 16.5 0 0 1 4.5 5.7 2 2 0 0 1 6.5 3.5Z"/></svg>اتصل</a>
      ${wa ? `<a class="btn ghost" href="https://wa.me/${esc(wa)}" target="_blank" rel="noopener noreferrer"><svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true"><path fill="#1f9d55" d="M12.04 2a9.9 9.9 0 0 0-8.4 15.1L2 22l5-1.6A9.9 9.9 0 1 0 12.04 2Zm0 18a8.1 8.1 0 0 1-4.2-1.2l-.3-.2-3 .9.9-2.9-.2-.3A8.1 8.1 0 1 1 12.04 20Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8s-.4-.1-.6.1-.7.8-.8 1-.3.2-.5.1a6.6 6.6 0 0 1-3.3-2.9c-.2-.4.2-.4.7-1.3.1-.1 0-.3 0-.4s-.6-1.4-.8-1.9-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.8 11.9 11.9 0 0 0 4.6 4c.6.3 1.1.4 1.5.5a3.5 3.5 0 0 0 1.6-.1 2.6 2.6 0 0 0 1.6-1.1 2 2 0 0 0 .1-1.1c-.1-.1-.2-.2-.5-.3Z"/></svg>واتساب</a>` : ''}
    </div>` : ''}
    ${gpsVisit ? `<a class="btn ghost" href="${esc(mapUrl(gpsVisit))}" target="_blank" rel="noopener noreferrer"><svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s7-6.1 7-11a7 7 0 1 0-14 0c0 4.9 7 11 7 11Z"/><circle cx="12" cy="10" r="2.6"/></svg>افتح على الخريطة</a>` : ''}
    <button type="button" class="btn ghost" data-mergeopen="${p.id}">دمج العميل ده مع عميل تاني</button>
    <div class="sec">الزيارات (${all.length})</div>
    <div class="vlist">${all.map(v => `<button type="button" class="vrow" data-openvisit="${v.id}">
        <div class="vrow-top"><b>${esc(fmt(v.at))}</b><span class="st ${stClass(v.status)}">${esc(v.status)}</span></div>
        ${v.notes ? `<div class="vrow-note">${esc(v.notes)}</div>` : ''}
        <div class="vrow-meta">${v.area ? `<span>${esc(v.area)}</span>` : ''}${v.media && v.media.length ? `<span>· ${v.media.length} مرفق</span>` : ''}</div>
      </button>`).join('')}</div>
    <button type="button" class="btn ghost" data-back="1">رجوع للعملاء</button>`;
}
function editVisitSheet() {
  const ev = S.ev;
  if (!ev) return;
  const v = S.visits.find(x => x.id === ev.id);
  if (!v) return;
  const showObj = ev.status === 'معترض';
  sheet(`<div class="sheet-h">تعديل حالة الزيارة</div>
    <div class="sheet-sub">ده بيغيّر حالة الزيارة نفسها بس. مفيش زيارة جديدة بتتسجل، والتاريخ والوقت والموقع زي ما هما.</div>
    <div class="evwhen"><b class="num">${esc(fmt(v.at))}</b><span>${esc(v.place)}</span></div>
    <label>الحالة</label>
    <div class="chips">${STATUSES.map(x => `<button type="button" class="chip${x === ev.status ? ' on' : ''}" data-evstatus="${esc(x)}">${esc(x)}</button>`).join('')}</div>
    ${showObj ? `<div class="objbox">
      <label>سبب الاعتراض</label>
      <div class="chips">${OBJECTIONS.map(x => `<button type="button" class="chip${x === ev.objection ? ' on' : ''}" data-evobj="${esc(x)}">${esc(x)}</button>`).join('')}</div>
      <input id="evobjother" type="text" value="${esc(OBJECTIONS.includes(ev.objection) ? '' : (ev.objection || ''))}" placeholder="أو اكتب السبب بكلامك" autocomplete="off" aria-label="سبب الاعتراض بكلامك">
    </div>` : ''}
    <label for="evnote">ملاحظة الزيارة</label>
    <textarea id="evnote" placeholder="اتكلمت مع مين؟ طلب إيه؟">${esc(ev.note != null ? ev.note : (v.notes || ''))}</textarea>
    <button type="button" class="btn" data-evsave="1">حفظ التعديل</button>
    <button type="button" class="btn ghost" data-sheetclose="1">إلغاء</button>`);
}
async function saveVisitEdit() {
  const ev = S.ev;
  if (!ev) return;
  const v = S.visits.find(x => x.id === ev.id);
  if (!v) return;
  const nt = document.querySelector('#evnote');
  const before = v.status;
  v.status = ev.status;
  v.objection = ev.status === 'معترض' ? (ev.objection || '').trim() : '';
  if (nt) v.notes = nt.value.trim();
  try { await store.put(v); } catch (e) { toast('مقدرتش أحفظ التعديل. جرب تاني'); return; }
  closeSheet();
  S.ev = null;
  render();
  toast('اتحدثت حالة الزيارة');
  if (before !== v.status) playStatus(v.status);
}
function viewVisit() {
  const v = S.visits.find(x => x.id === S.openVisitId);
  if (!v) { S.openVisitId = null; return S.openPlaceId ? viewPlace() : viewList(); }
  const p = placeById(v.placeId);
  const wa = waNumber(v.phone);
  return `<div class="hero">
      <div class="eyebrow">زيارة · ${esc(p ? p.name : v.place)}</div>
      <h2>${esc(fmt(v.at))}</h2>
      <span class="st ${stClass(v.status)}">${esc(v.status)}</span>
    </div>
    <button type="button" class="btn ghost" data-evopen="${v.id}" style="margin:0 0 10px">
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4l10-10-4-4L4 16z"/><path d="M14.5 5.5 18 9"/></svg>
      عدّل الحالة من غير زيارة جديدة
    </button>
    <div class="group">
      <div class="kv"><span>العميل</span><b>${esc(v.place)}</b></div>
      <div class="kv"><span>النوع</span><b>${esc(v.kind)}</b></div>
      <div class="kv"><span>الموبايل</span><b class="num">${esc(v.phone || 'مفيش')}</b></div>
      <div class="kv"><span>المحافظة</span><b>${v.gov ? esc(v.gov) : 'مش متسجل'}</b></div>
      <div class="kv"><span>المنطقة</span><b>${v.area ? esc(v.area) : 'مش متسجل'}</b><button type="button" class="linkbtn" data-locedit="${v.id}">${(v.gov || v.area) ? 'عدّل' : 'اكتبها'}</button></div>
      <div class="kv"><span>دقة GPS</span><b>${v.lat ? '±' + esc(v.acc) + ' متر' : '-'}</b></div>
      ${v.objection ? `<div class="kv"><span>سبب الاعتراض</span><b>${esc(v.objection)}</b></div>` : ''}
      <div class="kv"><span>ملاحظات</span><b>${esc(v.notes || 'مفيش')}</b></div>
    </div>
    ${mediaTiles(v.media, false)}
    ${v.phone ? `<div class="btnrow">
      <a class="btn tele" href="tel:${esc(v.phone)}"><svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 3.5h3l1.5 4-2 1.5a11 11 0 0 0 5 5l1.5-2 4 1.5v3a2 2 0 0 1-2.2 2A16.5 16.5 0 0 1 4.5 5.7 2 2 0 0 1 6.5 3.5Z"/></svg>اتصل</a>
      ${wa ? `<a class="btn ghost" href="https://wa.me/${esc(wa)}" target="_blank" rel="noopener noreferrer"><svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true"><path fill="#1f9d55" d="M12.04 2a9.9 9.9 0 0 0-8.4 15.1L2 22l5-1.6A9.9 9.9 0 1 0 12.04 2Zm0 18a8.1 8.1 0 0 1-4.2-1.2l-.3-.2-3 .9.9-2.9-.2-.3A8.1 8.1 0 1 1 12.04 20Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8s-.4-.1-.6.1-.7.8-.8 1-.3.2-.5.1a6.6 6.6 0 0 1-3.3-2.9c-.2-.4.2-.4.7-1.3.1-.1 0-.3 0-.4s-.6-1.4-.8-1.9-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.8 11.9 11.9 0 0 0 4.6 4c.6.3 1.1.4 1.5.5a3.5 3.5 0 0 0 1.6-.1 2.6 2.6 0 0 0 1.6-1.1 2 2 0 0 0 .1-1.1c-.1-.1-.2-.2-.5-.3Z"/></svg>واتساب</a>` : ''}
    </div>` : ''}
    ${v.lat ? `<a class="btn ghost" href="${esc(mapUrl(v))}" target="_blank" rel="noopener noreferrer"><svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s7-6.1 7-11a7 7 0 1 0-14 0c0 4.9 7 11 7 11Z"/><circle cx="12" cy="10" r="2.6"/></svg>افتح على الخريطة</a>` : ''}
    <button type="button" class="btn ghost" data-backplace="1">رجوع لزيارات العميل</button>
    <button type="button" class="btn danger" data-del="${v.id}">${S.delArm === v.id ? 'متأكد؟ دوس تاني للمسح' : 'امسح الزيارة'}</button>`;
}
function viewNew() {
  const d = S.draft;
  const recOn = !!rec;
  const p = d.placeId ? placeById(d.placeId) : null;
  const pOk = p && placeKey(p.name) === placeKey(d.place) ? p : null;
  return `${pOk ? `<div class="ctxnote"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6.5h16v12H4z"/><path d="M4 6.5 12 13l8-6.5"/></svg><span>بتضيف زيارة لعميل محفوظ: <b>${esc(pOk.name)}</b> · ${visitsOf(pOk.id).length} زيارة قبل كده</span></div>` : ''}
    <div class="sec">العميل</div>
    <input id="place" type="text" value="${esc(d.place)}" placeholder="مثلا: سوبر كارت" autocomplete="off" aria-label="اسم العميل">
    <div id="sugg" class="sugg"></div>
    <label>النوع (انت اللي بتحدده)</label>
    <div class="chips">${chips(S.kinds, d.kind, 'kind')}${S.addingKind
      ? '<input id="newkind" placeholder="نوع جديد" style="width:140px;height:44px;padding:0 12px"><button type="button" class="chip" data-addkind="1">إضافة</button>'
      : '<button type="button" class="chip" data-newkind="1">+ نوع جديد</button>'}</div>

    <div class="sec">الموقع</div>
    <button type="button" class="gpsbtn" id="gpsbtn" data-gps="1">سجل موقعي (GPS)</button>
    <div id="gpsbox" class="gps"></div>
    <div class="locgrid">
      <div><label for="govin2">المحافظة</label><input id="govin2" type="text" value="${esc(d.gov || '')}" placeholder="القاهرة" autocomplete="off" aria-label="المحافظة"></div>
      <div><label for="areain2">المنطقة</label><input id="areain2" type="text" value="${esc(d.area || '')}" placeholder="زهراء المعادي" autocomplete="off" aria-label="المنطقة"></div>
    </div>
    <div class="hint">الأسماء دي بتتحدد أوتوماتيك من الـGPS. عدّلها لو المكان اتجاب غلط.</div>

    <div class="sec">التواصل والحالة</div>
    <label for="phone">رقم الموبايل (لو لقيته)</label>
    <input id="phone" type="tel" dir="ltr" inputmode="tel" value="${esc(d.phone)}" placeholder="01xxxxxxxxx" autocomplete="off">
    <div class="labrow"><label>حالة العميل</label>
      <button type="button" class="sndbtn${sndOn() ? '' : ' off'}" data-sndtoggle="1" aria-pressed="${sndOn() ? 'true' : 'false'}" title="${sndOn() ? 'الصوت شغال' : 'الصوت مقفول'}">
        ${sndOn()
          ? '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6.5 9H3.5v6h3L11 19z"/><path d="M15 9.2a4 4 0 0 1 0 5.6"/><path d="M17.8 6.6a7.6 7.6 0 0 1 0 10.8"/></svg>'
          : '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6.5 9H3.5v6h3L11 19z"/><path d="m16 9.5 4.5 5M20.5 9.5l-4.5 5"/></svg>'}
        <span>${sndOn() ? 'الصوت شغال' : 'الصوت مقفول'}</span>
      </button>
    </div>
    <div class="chips">${chips(STATUSES, d.status, 'status')}</div>
    <label for="nextat">ميعاد الزيارة الجاية (اختياري)</label>
    <input id="nextat" type="date" dir="ltr" value="${esc(d.nextAt || '')}">
    <div class="hint">لو العميل قال زوروني يوم معين، سجله هنا. هيظهر في «المهام المطلوبة اليوم» من يوم الميعاد، ولو الميعاد فات يفضل ظاهر لحد ما تزوره.</div>
    ${d.status === 'معترض' ? `<div class="objbox">
      <label>سبب الاعتراض</label>
      <div class="chips">${chips(OBJECTIONS, d.objection, 'obj')}</div>
      <input id="objother" type="text" value="${esc(OBJECTIONS.includes(d.objection) ? '' : (d.objection || ''))}" placeholder="أو اكتب السبب بكلامك" autocomplete="off" aria-label="سبب الاعتراض بكلامك">
    </div>` : ''}

    <div class="sec">ملاحظات ومرفقات</div>
    <label for="notes">ملاحظات</label>
    <textarea id="notes" placeholder="اتكلمت مع مين؟ طلب إيه؟">${esc(d.notes)}</textarea>
    <div class="mediabtns" style="margin-top:12px">
      <button type="button" data-photo="1">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8.5h3l1.4-2h7.2L17 8.5h3v11H4z"/><circle cx="12" cy="14" r="3.2"/></svg>
        <span>صورة</span>
      </button>
      ${recOn
        ? `<button type="button" class="rec" data-stoprec="1"><span class="recdot"></span><span>إيقاف · <span id="rectime">0 ث</span></span></button>`
        : `<button type="button" data-rec="1"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3"/></svg><span>تسجيل صوتي</span></button>`}
    </div>
    <input id="photoinput" type="file" accept="image/*" hidden>
    ${mediaTiles(d.media, true)}

    <div class="sec">وقت الزيارة</div>
    <div class="locked" aria-readonly="true"><b>${esc(fmt(d.at))}</b><span class="lock-tag"><svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/></svg>مقفول</span></div>
    <div class="hint">بيتسجل أوتوماتيك بتاريخ ووقت لحظة فتح الزيارة ومش بيتعدل.</div>

    `;
}
function exportRows() {
  const list = S.exScope === 'day' && S.exDay ? S.visits.filter(v => v.day === S.exDay) : S.visits.slice();
  return list.sort((a, b) => a.at.localeCompare(b.at));
}
function waText(rows) {
  const head = S.exScope === 'day' && S.exDay ? `سجل زياراتي (${S.exDay.split('-').reverse().join('/')})` : 'سجل زياراتي';
  return [head + ' - ' + rows.length + ' زيارة'].concat(rows.map(v =>
    `- ${v.place} (${v.kind}) | ${v.status} | ${fmt(v.at)}${v.phone ? ' | ' + v.phone : ''}${v.area ? ' | ' + v.area : ''}${v.lat ? ' | ' + mapUrl(v) : ''}${v.notes ? ' | ' + v.notes : ''}`)).join('\n');
}
function csvCell(x) { const s = String(x == null ? '' : x); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
function csvText(rows) {
  const head = ['التاريخ والوقت', 'اسم العميل', 'النوع', 'الحالة', 'الموبايل', 'المحافظة', 'المنطقة', 'خط العرض', 'خط الطول', 'دقة GPS (متر)', 'ملاحظات', 'رابط الخريطة'];
  return [head].concat(rows.map(v => [fmt(v.at), v.place, v.kind, v.status, v.phone ? '\t' + v.phone : '', v.gov || '', v.area || '', v.lat, v.lon, v.acc, v.notes, v.lat ? mapUrl(v) : '']))
    .map(r => r.map(csvCell).join(',')).join('\r\n');
}
function viewVisits() {
  const all = S.visits.slice().sort((a, b) => b.at.localeCompare(a.at));
  const rows = all.filter(v => (!S.vDay || v.day === S.vDay) && (S.status === 'الكل' || v.status === S.status));
  const byDay = {};
  rows.forEach(v => { byDay[v.day] = (byDay[v.day] || 0) + 1; });
  return `<div class="filters">
    <div class="daypick">
      <svg class="i-cal" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M8 3.5v3M16 3.5v3M3.5 10h17"/></svg>
      <label for="vday">اليوم</label>
      <input id="vday" type="date" dir="ltr" class="${S.vDay ? '' : 'isempty'}" value="${esc(S.vDay)}">
      ${S.vDay ? '<button type="button" class="chip clear" data-clearvday="1">كل الأيام</button>' : ''}
    </div>
  </div>
  <div class="chips" aria-label="فلترة بالحالة">${chips(['الكل'].concat(STATUSES), S.status, 'fstatus')}</div>
  <div class="list-head"><span>${rows.length} ${rows.length === 1 ? 'زيارة' : 'زيارات'}</span><span>${S.vDay ? esc(S.vDay.split('-').reverse().join('/')) : 'كل الأيام'}</span></div>
  ${rows.length ? `<div class="hvlist">${rows.map(v => {
    const p = placeById(v.placeId);
    const loc = p ? locOf(p) : { area: v.area };
    return `<div class="hvrow">
      <span class="hv-bar ${stClass(v.status)}"></span>
      <button type="button" class="hv-main" data-openvisit="${v.id}">
        <b>${esc(p ? p.name : v.place)}</b>
        <span class="hv-meta"><span class="st ${stClass(v.status)}">${esc(v.status)}</span><i class="num">${esc(fmt(v.at))}</i></span>
      </button>
      <button type="button" class="hv-go" data-openvisit="${v.id}" aria-label="تفاصيل"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M14 6l-6 6 6 6"/></svg></button>
    </div>`;
  }).join('')}</div>` : '<div class="empty"><b>مفيش زيارات في الفلتر ده</b>غيّر اليوم أو الحالة وشوف تاني.</div>'}`;
}
function viewExport() {
  const rows = exportRows();
  const deal = rows.filter(v => v.status === DEAL_STATUS).length;
  const interested = rows.filter(v => v.status === 'مهتم').length;
  const fu = rows.filter(v => FOLLOW_UP.includes(v.status)).length;
  let pv = '';
  if (S.exShow) pv = `<div class="preview"><div class="sub" style="font-size:12.5px;color:var(--ink-2)">${S.exShow === 'wa' ? 'ده نص الرسالة:' : 'ده محتوى ملف Excel (CSV):'}</div><pre>${esc(S.exShow === 'wa' ? waText(rows) : csvText(rows))}</pre><button type="button" class="chip" data-copy="1">انسخ</button></div>`;
  const canShareFile = !!(navigator.canShare && navigator.share && new File(['a'], 'a.csv', { type: 'text/csv' }) && navigator.canShare({ files: [new File(['a'], 'a.csv', { type: 'text/csv' })] }));
  return `<div class="sec">ملخص السجل</div>
    <div class="stats"><div><b>${rows.length}</b><span>زيارة</span></div>${S.exScope === 'day' && S.exDay ? `<div><b>${deal}</b><span>عميل فعلي</span></div>` : `<div><b>${interested}</b><span>مهتم</span></div>`}<div><b>${fu}</b><span>متابعة</span></div>${S.exScope === 'day' && S.exDay ? `<div><b>${pctText(conversionOf(rows))}</b><span>تحويل</span></div>` : ''}</div>
    ${S.exScope === 'day' && S.exDay ? `<div class="hint">نسبة التحويل = العملاء الفعليين ÷ الزيارات في اليوم المختار.${rows.length ? '' : ' اليوم ده مفيهوش زيارات.'}</div>` : ''}
    <label>إيه اللي تبعته؟</label>
    <div class="chips"><button type="button" class="chip${S.exScope === 'all' ? ' on' : ''}" data-scope="all">كل السجل</button><button type="button" class="chip${S.exScope === 'day' ? ' on' : ''}" data-scope="day">يوم معين</button></div>
    ${S.exScope === 'day' ? `<div class="daypick" style="margin-top:10px"><label for="exday">اليوم</label><input id="exday" type="date" dir="ltr" value="${esc(S.exDay)}"></div>` : ''}
    <button type="button" class="btn" data-wa="1" ${rows.length ? '' : 'disabled'}>ابعت سجلي على واتساب</button>
    <button type="button" class="btn ghost" data-csv="1" ${rows.length ? '' : 'disabled'}>حمّل ملف Excel (CSV)</button>
    ${canShareFile ? `<button type="button" class="btn ghost" data-sharecsv="1" ${rows.length ? '' : 'disabled'}>شارك ملف Excel</button>` : ''}
    ${pv}
    ${S.installEvt ? '<button type="button" class="btn ghost" data-install="1">ثبّت «مندوبي» على الشاشة الرئيسية</button>' : ''}
    <div class="hint">كل زياراتك محفوظة على تليفونك بس. لو التليفون ضاع أو اتمسحت بيانات المتصفح بتروح، فابعت نسخة لنفسك من وقت لتاني.<br>الصور والتسجيلات الصوتية بتتحفظ على تليفونك ومعاها الزيارة، ومش بتنزل في ملف الـExcel ولا في رسالة واتساب.<br>للتثبيت يدويا: من قائمة كروم (⋮) اختار «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».</div>`;
}
function render() {
  const m = $('#main');
  let html, title;
  if (S.tab === 'home') { html = viewHome(); title = 'الرئيسية'; }
  else if (S.tab === 'list') {
    if (S.openVisitId) { html = viewVisit(); title = 'تفاصيل الزيارة'; }
    else if (S.openPlaceId) { html = viewPlace(); title = 'ملف العميل'; }
    else { html = viewList(); title = 'العملاء'; }
  } else if (S.tab === 'new') { html = viewNew(); title = 'زيارة جديدة'; }
  else if (S.tab === 'visits') {
    if (S.openVisitId) { html = viewVisit(); title = 'تفاصيل الزيارة'; }
    else if (S.openPlaceId) { html = viewPlace(); title = 'ملف العميل'; }
    else { html = viewVisits(); title = 'الزيارات'; }
  }
  else { html = viewExport(); title = 'التقارير'; }
  const keepFocus = document.activeElement && document.activeElement.id;
  const caret = document.activeElement && document.activeElement.selectionStart;
  m.innerHTML = html;
  $('#title').textContent = title;
  const appEl = document.getElementById('app');
  if (appEl) appEl.classList.toggle('nohdr', S.tab === 'home');
  /* الزر العائم يختفي في الفورم وملف العميل وتفاصيل الزيارة: عندهم أزرارهم الأساسية */
  const detail = (S.tab === 'list' || S.tab === 'visits') && (S.openPlaceId || S.openVisitId);
  document.body.classList.toggle('nofab', S.tab === 'new' || !!detail);
  const bar = $('#actionbar');
  if (bar) {
    if (S.tab === 'new') { bar.innerHTML = '<button type="button" class="btn" data-save="1">حفظ الزيارة</button>'; bar.hidden = false; }
    else { bar.innerHTML = ''; bar.hidden = true; }
  }
  document.querySelectorAll('.dock button').forEach(b => b.classList.toggle('on', b.dataset.tab === S.tab && !b.classList.contains('fab')));
  if (S.tab === 'new') { paintGps(); paintSuggest(); }
  if (keepFocus && (keepFocus === 'q' || keepFocus === 'place' || keepFocus === 'phone' || keepFocus === 'notes' || keepFocus === 'newkind' || keepFocus === 'govin2' || keepFocus === 'areain2' || keepFocus === 'objother')) {
    const el = document.getElementById(keepFocus);
    if (el) { el.focus(); try { el.setSelectionRange(caret, caret); } catch (e) {} }
  }
}
function clearDraftMedia() {
  if (!S.draft || !S.draft.media) return;
  S.draft.media.forEach(m => { if (m.url) URL.revokeObjectURL(m.url); delete mediaUrls[m.id]; });
}
function startVisit(place) {
  if (S.tab === 'new') clearDraftMedia();
  if (rec) stopRec();
  S.draft = newDraft();
  if (place) { S.draft.placeId = place.id; S.draft.place = place.name; S.draft.kind = place.kind || S.kinds[0]; S.draft.phone = place.phone || ''; }
  S.tab = 'new'; S.openPlaceId = null; S.openVisitId = null; S.delArm = null;
  render();
  $('#main').scrollTop = 0;
  grabGps();
}
function go(tab) {
  if (S.tab === 'new') clearDraftMedia();
  if (rec) stopRec();
  S.tab = tab; S.openPlaceId = null; S.openVisitId = null; S.delArm = null;
  if (tab === 'new') { S.draft = newDraft(); S.addingKind = false; render(); grabGps(); }
  else { S.draft = null; render(); }
  $('#main').scrollTop = 0;
}

/* ---------- actions ---------- */
async function saveVisit(usePlaceId, forceNew) {
  const d = S.draft;
  if (!d) return;
  const placeEl = $('#place');
  if (placeEl) d.place = (placeEl.value || '').trim();
  const phEl = $('#phone'); if (phEl) d.phone = (phEl.value || '').trim();
  const ntEl = $('#notes'); if (ntEl) d.notes = (ntEl.value || '').trim();
  if (!d.place) { toast('اكتب اسم العميل الأول'); if (placeEl) placeEl.focus(); return; }

  let known = usePlaceId || d.placeId || null;
  /* الرقم أقوى مفتاح: نفس الموبايل = نفس المكان، مهما كان الاسم */
  if (!known) {
    const pk = phoneKey(d.phone);
    if (pk) { const byPhone = S.places.find(p => phoneKey(p.phone) === pk); if (byPhone) known = byPhone.id; }
  }
  if (!known && !forceNew) {
    const near = similarPlaces(d.place, null);
    if (near.length) {
      /* من غير رقم: الاسم + نفس الموقع (أقل من 150 متر) = نفس المكان */
      if (d.gps) {
        const sameSpot = near.find(x => visitsOf(x.p.id).some(v => v.lat && distanceM(d.gps.lat, d.gps.lon, v.lat, v.lon) <= 150));
        if (sameSpot) known = sameSpot.p.id;
      }
      if (!known) { similarSheet(d.place, near); return; }
    }
  }

  const at = new Date(d.at);
  let p;
  try {
    p = known ? placeById(known) : null;
    if (!p) p = await ensurePlace(d.place, d.kind, d.phone, d.at);
    else if (!p.phone && d.phone) { p.phone = d.phone; await store.putPlace(p); }
    const v = { id: at.getTime() + '-' + Math.random().toString(36).slice(2, 7), at: d.at, day: dayOf(at), place: p.name, placeId: p.id, kind: d.kind, phone: d.phone, status: d.status, notes: d.notes,
      lat: d.gps ? d.gps.lat : '', lon: d.gps ? d.gps.lon : '', acc: d.gps ? d.gps.acc : '',
      gov: (d.gov || '').trim(), markaz: '', area: (d.area || '').trim(),
      objection: d.status === 'معترض' ? (d.objection || '').trim() : '',
      nextAt: (d.nextAt || '').trim() };
    for (const m of (d.media || [])) { await store.putMedia({ id: m.id, blob: m.blob, type: m.type }); }
    v.media = (d.media || []).map(m => ({ id: m.id, kind: m.kind, type: m.type, size: m.size, dur: m.dur }));
    await store.put(v);
    p.gov = v.gov || p.gov || ''; p.area = v.area || p.area || ''; p.nextAt = v.nextAt || '';
    await store.putPlace(p);
    S.visits.push(v);
  } catch (e) {
    if (e && e.code === 'DUP_VISIT_DAY') {
      const dup = S.visits.find(x => x.id === e.dupId);
      toast('العميل عنده زيارة النهاردة بالفعل — تتعدل بدل ما تتضاف');
      if (dup) {
        S.draft = null;
        S.ev = { id: dup.id, status: d.status || dup.status, objection: d.objection || '', note: d.notes || '' };
        S.tab = 'list'; S.openPlaceId = dup.placeId; S.openVisitId = dup.id;
        render();
        editVisitSheet();
      }
      return;
    }
    toast('مقدرتش أحفظ على التليفون. جرب تاني'); return;
  }
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  const added = !!known;
  S.draft = null; S.tab = 'list'; S.q = ''; S.status = 'الكل'; S.fGov = ''; S.fMarkaz = ''; S.area = '';
  S.openPlaceId = added ? p.id : null; S.openVisitId = null;
  render();
  toast(added ? 'اتضافت زيارة على ' + p.name : 'اتحفظت على تليفونك');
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

function openLightbox(url) {
  let lb = $('#lb');
  if (!lb) {
    lb = document.createElement('div');
    lb.id = 'lb';
    lb.innerHTML = '<button type="button" aria-label="اقفل">×</button><img alt="">';
    document.body.appendChild(lb);
    lb.addEventListener('click', () => lb.classList.remove('show'));
  }
  lb.querySelector('img').src = url;
  lb.classList.add('show');
}

document.addEventListener('click', async e => {
  const zoom = e.target.closest('[data-zoom]');
  if (zoom) { openLightbox(zoom.dataset.zoom); return; }
  const t = e.target.closest('button, a');
  if (!t) return;
  const ds = t.dataset;
  if (ds.activate) { return activate(); }
  if (ds.copydev) { const d = await deviceId(); return copyText(groupCode(d)); }
  if (ds.pastecode) { try { const t = await navigator.clipboard.readText(); const el = $('#actcode'); if (el && t) el.value = t.trim(); } catch (e) { toast('الصق يدوي'); } return; }
  if (ds.sheetclose) { closeSheet(); return; }
  if (ds.samesave) { closeSheet(); return saveVisit(ds.samesave); }
  if (ds.newsave) { closeSheet(); return saveVisit(null, true); }
  if (ds.mergeopen) { return mergePickSheet(ds.mergeopen); }
  if (ds.mergepick) { return mergeConfirmSheet(ds.mergepick); }
  if (ds.mergego) { const parts = ds.mergego.split('|'); closeSheet(); return mergePlaces(parts[0], parts[1]); }
  if (ds.goday) { const t = dayOf(new Date()); S.day = t; S.status = 'الكل'; S.tab = 'list'; S.openPlaceId = null; S.openVisitId = null; render(); $('#main').scrollTop = 0; return; }
  if (ds.gofollow) { S.status = 'يحتاج متابعة'; S.day = ''; S.tab = 'list'; S.openPlaceId = null; S.openVisitId = null; render(); $('#main').scrollTop = 0; return; }
  if (ds.goplaces) { S.tab = 'list'; S.openPlaceId = null; S.openVisitId = null; S.day = ''; S.status = 'الكل'; render(); $('#main').scrollTop = 0; return; }
  if (ds.clearvday) { S.vDay = ''; return render(); }
  if (ds.hkpi) { S.status = ds.hkpi; S.day = ''; S.tab = 'list'; S.openPlaceId = null; S.openVisitId = null; render(); $('#main').scrollTop = 0; return; }
  if (ds.gotasks) { tasksSheet(); return; }
  if (ds.evopen) {
    const v = S.visits.find(x => x.id === ds.evopen);
    if (!v) return;
    S.ev = { id: v.id, status: v.status, objection: v.objection || '' };
    return editVisitSheet();
  }
  if (ds.evstatus && S.ev) { S.ev.status = ds.evstatus; if (ds.evstatus !== 'معترض') S.ev.objection = ''; return editVisitSheet(); }
  if (ds.evobj && S.ev) { S.ev.objection = ds.evobj; return editVisitSheet(); }
  if (ds.evsave) return saveVisitEdit();
  if (ds.gotask) { closeSheet(); ds.task = ds.gotask; }
  if (ds.task) {
    const latestOf = p => visitsOf(p.id)[0] || null;
    if (ds.task === 'next') {
      const td = dayOf(new Date());
      const p = S.places.filter(x => { const n = nextAtOf(x); return n && n <= td; }).sort((a, b) => nextAtOf(a).localeCompare(nextAtOf(b)))[0];
      if (p) { S.openPlaceId = p.id; S.openVisitId = null; S.tab = 'list'; render(); $('#main').scrollTop = 0; return; }
    }
    if (ds.task === 'call') {
      const p = S.places.find(x => { const l = latestOf(x); return l && x.phone && (l.status === 'مهتم' || l.status === 'يحتاج متابعة'); });
      if (p) { S.openPlaceId = p.id; S.openVisitId = null; S.tab = 'list'; render(); $('#main').scrollTop = 0; return; }
    }
    if (ds.task === 'incomplete') {
      const v = S.visits.filter(x => !x.gov && !x.area).sort((a, b) => b.at.localeCompare(a.at))[0];
      if (v) { S.openPlaceId = v.placeId; S.openVisitId = v.id; S.tab = 'list'; render(); $('#main').scrollTop = 0; return; }
    }
    if (ds.task === 'revisit') {
      const p = S.places.find(x => { const l = latestOf(x); return l && l.status === 'يحتاج متابعة'; });
      if (p) { S.openPlaceId = p.id; S.openVisitId = null; S.tab = 'list'; render(); $('#main').scrollTop = 0; return; }
    }
    return;
  }
  if (ds.tab) return go(ds.tab);
  if (ds.openplace) { S.openPlaceId = ds.openplace; S.openVisitId = null; S.delArm = null; render(); $('#main').scrollTop = 0; return; }
  if (ds.openvisit) { S.openVisitId = ds.openvisit; S.delArm = null; render(); $('#main').scrollTop = 0; const v = S.visits.find(x => x.id === ds.openvisit); if (v) { const ok = await ensureMedia(v); if (ok && S.openVisitId === ds.openvisit) render(); } return; }
  if (ds.back) { S.openPlaceId = null; S.openVisitId = null; S.delArm = null; return render(); }
  if (ds.backplace) { S.openVisitId = null; S.delArm = null; return render(); }
  if (ds.newhere) { const p = placeById(ds.newhere); return startVisit(p); }
  if (ds.pickplace) {
    const p = placeById(ds.pickplace); const d = S.draft;
    if (!p || !d) return;
    d.placeId = p.id; d.place = p.name; d.kind = p.kind || d.kind;
    if (!d.phone && p.phone) d.phone = p.phone;
    render();
    const el = $('#place'); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
    return;
  }
  if (ds.fstatus) { S.status = ds.fstatus; return render(); }
  if (ds.fgov) { S.fGov = ds.fgov === 'كل المحافظات' ? '' : ds.fgov; S.fMarkaz = ''; S.area = ''; return render(); }
  if (ds.farea) { S.area = ds.farea === 'كل المناطق' ? '' : ds.farea; return render(); }
  if (ds.locedit) { return locSheet(ds.locedit); }
  if (ds.locsave) { return saveLocFromSheet(ds.locsave); }
  if (ds.clearday) { S.day = ''; return render(); }
  if (ds.kind) { S.draft.kind = ds.kind; syncDraft(); return render(); }
  if (ds.status) { S.draft.status = ds.status; syncDraft(); if (ds.status !== 'معترض') S.draft.objection = ''; playStatus(ds.status); return render(); }
  if (ds.obj) { S.draft.objection = ds.obj; syncDraft(); return render(); }
  if (ds.sndtoggle) {
    const now = !sndOn(); setSnd(now);
    render();
    toast(now ? 'الصوت شغال' : 'الصوت اتقفل');
    if (now) playStatus(S.draft ? S.draft.status : '');
    return;
  }
  if (ds.newkind) { syncDraft(); S.addingKind = true; render(); return $('#newkind').focus(); }
  if (ds.addkind) {
    const k = ($('#newkind').value || '').trim();
    syncDraft();
    if (k && !S.kinds.includes(k)) { S.kinds.push(k); await store.setMeta('kinds', S.kinds); }
    if (k) S.draft.kind = k;
    S.addingKind = false; return render();
  }
  if (ds.gps) return grabGps();
  if (ds.photo) { const inp = $('#photoinput'); if (inp) inp.click(); return; }
  if (ds.rec) return startRec();
  if (ds.stoprec) return stopRec();
  if (ds.rmmedia) return dropDraftMedia(ds.rmmedia);
  if (ds.save) return saveVisit();
  if (ds.del) {
    if (S.delArm === ds.del) {
      const v = S.visits.find(x => x.id === ds.del);
      const placeId = v && v.placeId;
      if (v && v.media) { for (const m of v.media) { try { await store.delMedia(m.id); } catch (x) {} delete mediaUrls[m.id]; } }
      await store.del(ds.del);
      S.visits = S.visits.filter(v2 => v2.id !== ds.del);
      S.delArm = null; S.openVisitId = null;
      if (placeId && !S.visits.some(v2 => v2.placeId === placeId)) {
        try { await store.delPlace(placeId); } catch (x) {}
        S.places = S.places.filter(p => p.id !== placeId);
        S.openPlaceId = null;
        render(); return toast('اتمسحت، والعميل مبقى ليه زيارات فاتشال كمان');
      }
      render(); return toast('اتمسحت');
    }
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
  const p = $('#place'), ph = $('#phone'), n = $('#notes'), nx = $('#nextat');
  if (p) d.place = p.value; if (ph) d.phone = ph.value; if (n) d.notes = n.value; if (nx) d.nextAt = nx.value;
}
document.addEventListener('input', e => {
  const id = e.target.id;
  if (id === 'q') { S.q = e.target.value; render(); }
  if (id === 'vday') { S.vDay = e.target.value; render(); }
  if (id === 'mergeq') {
    const box = $('#mergelist');
    if (box) box.innerHTML = mergeListHtml(S.mergeItems || [], e.target.value);
    return;
  }
  if (S.draft && id === 'objother') { S.draft.objection = e.target.value; return; }
  if (S.ev && id === 'evobjother') { S.ev.objection = e.target.value; return; }
  if (S.draft && (id === 'govin2' || id === 'areain2')) {
    const k = id === 'govin2' ? 'gov' : 'area';
    S.draft[k] = e.target.value;
    S.draft.locTouched = S.draft.locTouched || {}; S.draft.locTouched[k] = true;
    return;
  }
  if (id === 'place' && S.draft) {
    S.draft.place = e.target.value;
    if (S.draft.placeId) { const p = placeById(S.draft.placeId); if (!p || placeKey(p.name) !== placeKey(S.draft.place)) S.draft.placeId = null; }
    paintSuggest();
  }
});
document.addEventListener('change', async e => {
  if (e.target.id === 'hday') { S.homeDay = e.target.value; return render(); }
  const id = e.target.id;
  if (id === 'day') { S.day = e.target.value; render(); }
  if (id === 'nextat' && S.draft) { S.draft.nextAt = e.target.value; return; }
  if (id === 'exday') { S.exDay = e.target.value; S.exShow = ''; render(); }
  if (id === 'photoinput') {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!f) return;
    toast('بجهز الصورة...');
    const blob = await shrinkImage(f);
    addDraftMedia(blob, 'photo', 0);
  }
});
document.addEventListener('keydown', e => { if (e.key === 'Escape') { const lb = $('#lb'); if (lb) lb.classList.remove('show'); } });

/* ---------- install + offline ---------- */
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); S.installEvt = e; if (S.tab !== 'new') render(); });
window.addEventListener('appinstalled', () => { S.installEvt = null; if (S.tab !== 'new') render(); toast('اتثبّت على الشاشة الرئيسية'); });

/* ---------- start ---------- */
/* ---------- شاشة التفعيل ---------- */
async function showGate(msg) {
  const app = $('#app'); if (app) app.style.display = 'none';
  let g = $('#gate');
  if (!g) { g = document.createElement('div'); g.id = 'gate'; document.body.appendChild(g); }
  const dev = db ? await deviceId() : '------';
  g.innerHTML = `<div class="gate-card">
    <img src="icon-192.png" alt="" width="56" height="56" class="gate-logo">
    <h1>مندوبي</h1>
    <p class="gate-sub">اكتب كود التفعيل اللي وصلك، مرة واحدة بس على الجهاز ده.</p>
    <div class="gate-dev"><span>كود الجهاز</span><b dir="ltr">${groupCode(dev)}</b></div>
    <button type="button" class="btn ghost" data-copydev="1">انسخ كود الجهاز</button>
    <label for="actcode">كود التفعيل</label>
    <textarea id="actcode" rows="3" placeholder="الصق الكود هنا" spellcheck="false" autocapitalize="characters" dir="ltr"></textarea>
    <button type="button" class="btn ghost" data-pastecode="1">الصق من الحافظة</button>
    <button type="button" class="btn" data-activate="1">فعّل التطبيق</button>
    <div id="acterr" class="gate-err">${msg ? esc(msg) : ''}</div>
    <p class="gate-foot">محتاج كود؟ كلّم إدارة التطبيق على واتساب.</p>
    <a class="foot-help gate-wa" href="https://wa.me/201028939610" target="_blank" rel="noopener noreferrer" dir="rtl">
      <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 13v-1a8 8 0 0 1 16 0v1"/><rect x="2.5" y="13" width="4" height="6" rx="1.6"/><rect x="17.5" y="13" width="4" height="6" rx="1.6"/><path d="M19.5 19v.6a2.4 2.4 0 0 1-2.4 2.4H13"/></svg>
      <span>تواصل مع إدارة التطبيق</span>
    </a>
  </div>`;
  g.hidden = false;
}
async function activate() {
  const el = $('#actcode'), err = $('#acterr');
  const code = el ? el.value : '';
  if (!code.trim()) { if (err) err.textContent = 'الصق الكود الأول.'; return; }
  const v = await verifyCode(code);
  if (!v.ok) { if (err) err.textContent = v.why; return; }
  await store.setMeta('license', { code: code.toUpperCase().replace(/[^0-9A-Z]/g, ''), activatedAt: new Date().toISOString(), device: await deviceId() });
  const g = $('#gate'); if (g) g.remove();
  const app = $('#app'); if (app) app.style.display = '';
  await bootApp();
}

(async function init() {
  db = await openDb();
  const lic = db ? await loadLicense() : null;
  if (GATE_ON && !lic) { await showGate(); return; }
  await bootApp();
})();
async function bootApp() {
  try {
    S.visits = await store.all();
    S.places = await store.places();
    const k = await store.getMeta('kinds');
    if (Array.isArray(k) && k.length) S.kinds = k;
    await migrateStatuses();
    await migratePlaces();
  } catch (e) { S.visits = S.visits || []; S.places = S.places || []; }
  if (!db) toast('التخزين مش شغال في المتصفح ده: الزيارات مش هتتحفظ');
  window.__mandoobi = S;
  render();
}
