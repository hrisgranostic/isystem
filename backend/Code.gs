/**
 * Backend Monitoring Rekap MCU — Google Apps Script
 *
 * Dipasang di Google Sheet milik Granostic (akun IT), bukan di sheet isystem klien.
 * Fungsi: login NIK + PIN, kelola user (admin), daftar perusahaan bersama,
 * dan penyimpanan history rekap per perusahaan.
 *
 * Cara pasang: lihat backend/PANDUAN.md
 */

// ===== ISI BAGIAN INI SEKALI, LALU JALANKAN setup() =====
// Setelah setup berhasil, KOSONGKAN ADMIN_PIN lagi dan simpan.
var ADMIN_NIK = '';
var ADMIN_NAMA = '';
var ADMIN_PIN = '';
// ========================================================

var SESSION_HOURS = 168;   // sesi login 7 hari
var MAX_FAIL = 5;          // salah PIN berapa kali sebelum dikunci
var LOCK_MINUTES = 15;     // lama dikunci
var MIN_PIN = 6;           // panjang PIN minimal
var CHUNK_SIZE = 40000;    // batas aman per sel Google Sheets (maks 50.000)
var MAX_DATA_CHARS = 6000000;

var TABS = {
  USERS: ['NIK', 'NAMA', 'ROLE', 'AKTIF', 'SALT', 'HASH', 'DIBUAT', 'DIUBAH'],
  PERUSAHAAN: ['ID', 'NAMA', 'LINK', 'DITAMBAH_OLEH', 'DIUBAH'],
  HISTORY: ['PERUSAHAAN_ID', 'VERSI', 'CHUNK', 'DATA', 'DIUBAH_OLEH'],
  LOG: ['WAKTU', 'NIK', 'AKSI', 'KETERANGAN']
};

// ---------- Setup (jalankan manual sekali) ----------
function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(TABS).forEach(function (name) {
    var sh = ss.getSheetByName(name) || ss.insertSheet(name);
    if (sh.getLastRow() === 0) sh.appendRow(TABS[name]);
  });
  // kolom NIK / ID sebagai teks supaya angka depan nol tidak hilang
  try {
    ss.getSheetByName('USERS').getRange('A:A').setNumberFormat('@');
    ss.getSheetByName('PERUSAHAAN').getRange('A:A').setNumberFormat('@');
    ss.getSheetByName('HISTORY').getRange('A:A').setNumberFormat('@');
  } catch (e) { /* abaikan */ }

  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('SECRET')) props.setProperty('SECRET', Utilities.getUuid() + Utilities.getUuid());

  if (!ADMIN_NIK || !ADMIN_PIN) {
    throw new Error('Isi ADMIN_NIK, ADMIN_NAMA, dan ADMIN_PIN di bagian atas kode dulu, lalu jalankan setup lagi.');
  }
  if (!findUser_(ADMIN_NIK)) {
    saveUserRow_({ nik: ADMIN_NIK, nama: ADMIN_NAMA || 'Admin', role: 'admin', aktif: true, pin: ADMIN_PIN }, true);
    log_(ADMIN_NIK, 'SETUP', 'Admin pertama dibuat');
  }
  return 'Setup selesai. KOSONGKAN ADMIN_PIN di kode, simpan, lalu Deploy sebagai Web app.';
}

// ---------- Pintu masuk Web app ----------
function doGet() {
  return json_({ ok: true, pesan: 'Backend Monitoring Rekap MCU aktif.' });
}

function doPost(e) {
  var out;
  try {
    var req = JSON.parse(e.postData.contents);
    out = route_(req);
  } catch (err) {
    if (!err.code) { try { console.error(err && err.stack ? err.stack : err); } catch (x) { /* abaikan */ } }
    out = { ok: false, error: err.code ? err.message : 'Terjadi kesalahan di server.', code: err.code || 'error' };
  }
  return json_(out);
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function fail_(msg, code) {
  var e = new Error(msg);
  e.code = code || 'error';
  throw e;
}

function route_(req) {
  var a = String(req.action || '');
  if (a === 'login') return login_(req);
  var user = auth_(req);
  switch (a) {
    case 'me': return { ok: true, user: pub_(user) };
    case 'changePin': return changePin_(req, user);
    case 'listCompanies': return { ok: true, companies: listCompanies_() };
    case 'saveCompany': return saveCompany_(req, user);
    case 'deleteCompany': requireAdmin_(user); return deleteCompany_(req, user);
    case 'historyGet': return historyGet_(req);
    case 'historySave': return historySave_(req, user);
    case 'historyDelete': requireAdmin_(user); return historyDelete_(req, user);
    case 'listUsers': requireAdmin_(user); return { ok: true, users: listUsers_() };
    case 'saveUser': requireAdmin_(user); return saveUser_(req, user);
    case 'deleteUser': requireAdmin_(user); return deleteUser_(req, user);
    default: fail_('Aksi tidak dikenal.', 'bad');
  }
}

// ---------- Helper sheet ----------
function sheet_(name) {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sh) fail_('Tab ' + name + ' belum ada. Jalankan setup() dulu.', 'setup');
  return sh;
}
function rows_(name) {
  var sh = sheet_(name);
  var n = sh.getLastRow();
  if (n < 2) return [];
  return sh.getRange(2, 1, n - 1, TABS[name].length).getValues();
}
function writeRows_(name, rows) {
  var sh = sheet_(name);
  var n = sh.getLastRow();
  if (n > 1) sh.getRange(2, 1, n - 1, TABS[name].length).clearContent();
  if (rows.length) sh.getRange(2, 1, rows.length, TABS[name].length).setValues(rows);
}
function withLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}
function nowIso_() { return new Date().toISOString(); }
function log_(nik, aksi, ket) {
  try {
    var sh = sheet_('LOG');
    sh.appendRow([nowIso_(), String(nik || ''), aksi, String(ket || '').slice(0, 300)]);
    if (sh.getLastRow() > 3000) sh.deleteRows(2, 1000);
  } catch (e) { /* log tidak boleh menggagalkan aksi */ }
}

// ---------- User & login ----------
function toHex_(bytes) {
  return bytes.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}
function hashPin_(nik, salt, pin) {
  var raw = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + ':' + String(nik) + ':' + String(pin), Utilities.Charset.UTF_8);
  return toHex_(raw);
}
function isTrue_(v) { return v === true || String(v).toUpperCase() === 'TRUE'; }

function userFromRow_(r) {
  return { nik: String(r[0]), nama: String(r[1]), role: String(r[2]), aktif: isTrue_(r[3]), salt: String(r[4]), hash: String(r[5]) };
}
function findUser_(nik) {
  var rows = rows_('USERS');
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i][0]) === String(nik)) return userFromRow_(rows[i]);
  }
  return null;
}
function pub_(u) { return { nik: u.nik, nama: u.nama, role: u.role, aktif: u.aktif }; }
function listUsers_() { return rows_('USERS').map(function (r) { return pub_(userFromRow_(r)); }); }

function saveUserRow_(u, isNew) {
  return withLock_(function () {
    var rows = rows_('USERS');
    var idx = -1;
    for (var i = 0; i < rows.length; i++) { if (String(rows[i][0]) === String(u.nik)) { idx = i; break; } }
    var salt, hash, created;
    if (idx >= 0) { salt = String(rows[idx][4]); hash = String(rows[idx][5]); created = rows[idx][6]; }
    else { salt = ''; hash = ''; created = nowIso_(); }
    if (u.pin) {
      if (String(u.pin).length < MIN_PIN) fail_('PIN minimal ' + MIN_PIN + ' karakter.', 'bad');
      salt = Utilities.getUuid();
      hash = hashPin_(u.nik, salt, u.pin);
    }
    if (!hash) fail_('PIN wajib diisi untuk user baru.', 'bad');
    var row = [String(u.nik), u.nama, u.role, u.aktif ? true : false, salt, hash, created, nowIso_()];
    if (idx >= 0) rows[idx] = row; else rows.push(row);
    writeRows_('USERS', rows);
    return idx < 0;
  });
}

function countActiveAdmins_(exceptNik, willBeActiveAdmin) {
  var n = 0;
  rows_('USERS').forEach(function (r) {
    var u = userFromRow_(r);
    if (u.nik === String(exceptNik)) return;
    if (u.aktif && u.role === 'admin') n++;
  });
  return n + (willBeActiveAdmin ? 1 : 0);
}

function saveUser_(req, me) {
  var nik = String(req.nik || '').trim();
  var nama = String(req.nama || '').trim();
  var role = String(req.role || 'user');
  var aktif = req.aktif !== false;
  if (!/^[A-Za-z0-9._-]{3,20}$/.test(nik)) fail_('NIK harus 3-20 karakter (huruf, angka, titik, minus, garis bawah).', 'bad');
  if (!nama || nama.length > 60) fail_('Nama wajib diisi (maksimal 60 karakter).', 'bad');
  if (role !== 'admin' && role !== 'user') fail_('Role harus admin atau user.', 'bad');
  var existing = findUser_(nik);
  if (!existing && !req.pin) fail_('PIN wajib diisi untuk user baru.', 'bad');
  if (countActiveAdmins_(nik, aktif && role === 'admin') < 1) fail_('Harus ada minimal satu admin aktif.', 'bad');
  var isNew = saveUserRow_({ nik: nik, nama: nama, role: role, aktif: aktif, pin: req.pin ? String(req.pin) : '' });
  log_(me.nik, isNew ? 'USER_BARU' : 'USER_UBAH', nik + ' (' + role + (aktif ? '' : ', nonaktif') + (req.pin ? ', PIN diatur' : '') + ')');
  return { ok: true, users: listUsers_() };
}

function deleteUser_(req, me) {
  var nik = String(req.nik || '').trim();
  if (nik === me.nik) fail_('Tidak bisa menghapus akun sendiri.', 'bad');
  var u = findUser_(nik);
  if (!u) fail_('User tidak ditemukan.', 'bad');
  if (u.role === 'admin' && countActiveAdmins_(nik, false) < 1) fail_('Harus ada minimal satu admin aktif.', 'bad');
  withLock_(function () {
    writeRows_('USERS', rows_('USERS').filter(function (r) { return String(r[0]) !== nik; }));
  });
  log_(me.nik, 'USER_HAPUS', nik);
  return { ok: true, users: listUsers_() };
}

function login_(req) {
  var nik = String(req.nik || '').trim().slice(0, 40);
  var pin = String(req.pin || '');
  if (!nik || !pin) fail_('NIK dan PIN wajib diisi.', 'bad');
  var cache = CacheService.getScriptCache();
  var key = 'fail_' + nik;
  var fails = Number(cache.get(key) || 0);
  if (fails >= MAX_FAIL) fail_('Terlalu banyak percobaan salah. Coba lagi ' + LOCK_MINUTES + ' menit lagi.', 'locked');
  var u = findUser_(nik);
  if (!u || !u.aktif || hashPin_(nik, u.salt, pin) !== u.hash) {
    cache.put(key, String(fails + 1), LOCK_MINUTES * 60);
    log_(nik, 'LOGIN_GAGAL', '');
    fail_('NIK atau PIN salah.', 'login');
  }
  cache.remove(key);
  log_(nik, 'LOGIN', '');
  return { ok: true, token: makeToken_(u), user: pub_(u) };
}

function changePin_(req, me) {
  var u = findUser_(me.nik);
  if (hashPin_(u.nik, u.salt, String(req.oldPin || '')) !== u.hash) fail_('PIN lama salah.', 'bad');
  var np = String(req.newPin || '');
  if (np.length < MIN_PIN) fail_('PIN baru minimal ' + MIN_PIN + ' karakter.', 'bad');
  if (np === String(req.oldPin)) fail_('PIN baru harus berbeda dari PIN lama.', 'bad');
  saveUserRow_({ nik: u.nik, nama: u.nama, role: u.role, aktif: u.aktif, pin: np });
  log_(u.nik, 'PIN_GANTI', '');
  return { ok: true };
}

// ---------- Token sesi (tanpa simpan sesi di server) ----------
function secret_() {
  var s = PropertiesService.getScriptProperties().getProperty('SECRET');
  if (!s) fail_('Backend belum di-setup.', 'setup');
  return s;
}
function sign_(payload) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(payload, secret_()));
}
function makeToken_(u) {
  var payload = u.nik + '|' + (Date.now() + SESSION_HOURS * 3600 * 1000);
  return Utilities.base64EncodeWebSafe(payload) + '.' + sign_(payload);
}
function auth_(req) {
  var u = null;
  try {
    var parts = String(req.token || '').split('.');
    if (parts.length === 2) {
      var payload = Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString();
      if (sign_(payload) === parts[1]) {
        var p = payload.split('|');
        if (Number(p[1]) >= Date.now()) u = findUser_(p[0]);
      }
    }
  } catch (e) { u = null; }
  if (!u || !u.aktif) fail_('Silakan login lagi.', 'auth');
  return u;
}
function requireAdmin_(u) { if (u.role !== 'admin') fail_('Hanya admin yang boleh melakukan ini.', 'forbidden'); }

// ---------- Perusahaan (dipakai bersama semua user) ----------
function listCompanies_() {
  return rows_('PERUSAHAAN').map(function (r) { return { id: String(r[0]), nama: String(r[1]), link: String(r[2]) }; });
}

function saveCompany_(req, me) {
  var nama = String(req.nama || '').trim();
  var link = String(req.link || '').trim();
  if (!nama || nama.length > 80) fail_('Nama perusahaan wajib diisi (maksimal 80 karakter).', 'bad');
  if (link && link.indexOf('/spreadsheets/d/') < 0) fail_('Link harus link Google Sheets (mengandung /spreadsheets/d/...).', 'bad');
  if (link.length > 500) fail_('Link terlalu panjang.', 'bad');
  var saved;
  withLock_(function () {
    var rows = rows_('PERUSAHAAN');
    var id = String(req.id || '');
    var idx = -1;
    for (var i = 0; i < rows.length; i++) { if (id && String(rows[i][0]) === id) { idx = i; break; } }
    if (idx >= 0) { rows[idx][1] = nama; rows[idx][2] = link; rows[idx][4] = nowIso_(); saved = rows[idx]; }
    else {
      saved = ['c' + Utilities.getUuid().replace(/-/g, '').slice(0, 10), nama, link, me.nik, nowIso_()];
      rows.push(saved);
    }
    writeRows_('PERUSAHAAN', rows);
  });
  log_(me.nik, 'PERUSAHAAN_SIMPAN', nama);
  return { ok: true, company: { id: String(saved[0]), nama: String(saved[1]), link: String(saved[2]) } };
}

function companyExists_(id) {
  return rows_('PERUSAHAAN').some(function (r) { return String(r[0]) === String(id); });
}

function deleteCompany_(req, me) {
  var id = String(req.id || '');
  withLock_(function () {
    writeRows_('PERUSAHAAN', rows_('PERUSAHAAN').filter(function (r) { return String(r[0]) !== id; }));
    writeRows_('HISTORY', rows_('HISTORY').filter(function (r) { return String(r[0]) !== id; }));
  });
  log_(me.nik, 'PERUSAHAAN_HAPUS', id);
  return { ok: true, companies: listCompanies_() };
}

// ---------- History per perusahaan ----------
function historyRows_(companyId) {
  return rows_('HISTORY').filter(function (r) { return String(r[0]) === String(companyId); });
}

function historyGet_(req) {
  var id = String(req.companyId || '');
  if (!companyExists_(id)) fail_('Perusahaan tidak ditemukan.', 'bad');
  var rows = historyRows_(id);
  if (!rows.length) return { ok: true, version: '', data: null };
  var version = String(rows[0][1]);
  if (req.knownVersion && String(req.knownVersion) === version) return { ok: true, unchanged: true, version: version };
  rows.sort(function (a, b) { return Number(a[2]) - Number(b[2]); });
  var b64 = rows.map(function (r) { return String(r[3]).slice(1); }).join('');
  var blob = Utilities.newBlob(Utilities.base64Decode(b64), 'application/x-gzip', 'data.gz');
  var text = Utilities.ungzip(blob).getDataAsString();
  return { ok: true, version: version, data: JSON.parse(text) };
}

function historySave_(req, me) {
  var id = String(req.companyId || '');
  if (!companyExists_(id)) fail_('Perusahaan tidak ditemukan. Simpan perusahaannya dulu.', 'bad');
  var data = req.data;
  if (!data || typeof data !== 'object' || !Array.isArray(data.dates)) fail_('Data rekap tidak valid.', 'bad');
  var text = JSON.stringify(data);
  if (text.length > MAX_DATA_CHARS) fail_('Data terlalu besar untuk disimpan.', 'bad');
  var gz = Utilities.gzip(Utilities.newBlob(text, 'application/octet-stream', 'data.json'));
  var b64 = Utilities.base64Encode(gz.getBytes());

  return withLock_(function () {
    var current = historyRows_(id);
    var currentVersion = current.length ? String(current[0][1]) : '';
    if (String(req.baseVersion || '') !== currentVersion) fail_('Data sudah diubah pengguna lain. Memuat ulang...', 'conflict');
    var version = String(Date.now());
    var newRows = [];
    for (var i = 0, c = 0; i < b64.length; i += CHUNK_SIZE, c++) {
      // awalan "z" mencegah Sheets mengubah isi sel menjadi angka
      newRows.push([id, version, c, 'z' + b64.slice(i, i + CHUNK_SIZE), me.nik]);
    }
    var others = rows_('HISTORY').filter(function (r) { return String(r[0]) !== id; });
    writeRows_('HISTORY', others.concat(newRows));
    log_(me.nik, 'HISTORY_SIMPAN', id + ' • ' + (data.dates ? data.dates.length : 0) + ' tanggal');
    return { ok: true, version: version };
  });
}

function historyDelete_(req, me) {
  var id = String(req.companyId || '');
  withLock_(function () {
    writeRows_('HISTORY', rows_('HISTORY').filter(function (r) { return String(r[0]) !== id; }));
  });
  log_(me.nik, 'HISTORY_HAPUS', id);
  return { ok: true };
}
