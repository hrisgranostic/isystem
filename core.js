/*
 * core.js — logika baca & hitung data rekap MCU (tanpa DOM).
 * Dipakai oleh app.js di browser, dan bisa dites di Node.
 */
const MCUCore = (() => {
  // Nama tab yang dicari di file isystem (Google Sheets / Excel)
  const SHEET_KEYS = {
    reg: ['ScanREG_', 'ScanREG'],
    qc: ['QC_'],
    belum: ['QC_BELUM_KEMBALI', 'BELUM_KEMBALI'],
    paket: ['MasterPaket'],
    abnormal: ['HASIL_ABNORMAL', 'HASIL ABNORMAL', 'ABNORMAL'],
    rekap: ['RekapHarian', 'Rekap Harian', 'Rekap']
  };

  // Item pemeriksaan + pola catatan yang menandakan item itu kurang
  const EXAM_ITEMS = [
    { code: 'EDTA', name: 'EDTA (Hematologi)', note: /edta|darah/i },
    { code: 'URINE', name: 'URINE Lengkap', note: /urine|mens/i },
    { code: 'THORAX', name: 'THORAX (Rontgen)', note: /thorax/i },
    { code: 'EKG', name: 'EKG (Jantung)', note: /ekg/i },
    { code: 'AUDIO', name: 'AUDIOMETRI', note: /audio/i },
    { code: 'RECTAL', name: 'RECTAL SWAB', note: /rectal/i },
    { code: 'FAECES', name: 'FAECES Rutin', note: /faeces/i },
    { code: 'SPIRO', name: 'SPIROMETRI', note: /spiro/i }
  ];

  // Default formulary paket (dipakai kalau tab MasterPaket tidak ada / paket tidak terdaftar)
  const DEFAULT_PAKET = {
    A: 'EDTA URINE THORAX', B: 'EDTA URINE RECTAL THORAX FAECES', C: 'EDTA URINE THORAX',
    D: 'EDTA URINE THORAX', E: 'EDTA URINE THORAX EKG', F: 'EDTA URINE THORAX SPIRO',
    G: 'EDTA URINE RECTAL THORAX FAECES', H: 'EDTA URINE THORAX AUDIO', I: 'EDTA URINE THORAX AUDIO',
    J: 'EDTA URINE THORAX EKG', K: 'EDTA URINE THORAX AUDIO', L: 'EDTA URINE RECTAL THORAX FAECES',
    M: 'EDTA URINE RECTAL THORAX FAECES', N: 'EDTA URINE THORAX AUDIO EKG',
    O: 'EDTA URINE RECTAL THORAX EKG FAECES', P: 'EDTA URINE THORAX SPIRO',
    Q: 'EDTA URINE RECTAL THORAX EKG FAECES', R: 'EDTA URINE THORAX SPIRO',
    S: 'EDTA URINE THORAX SPIRO EKG', T: 'EDTA URINE THORAX AUDIO EKG',
    U: 'EDTA URINE THORAX', V: 'EDTA URINE THORAX SPIRO EKG'
  };
  const FALLBACK_SET = ['EDTA', 'URINE', 'THORAX'];

  // ---------- Helper umum ----------
  const pad = n => String(n).padStart(2, '0');

  function extractSheetId(input) {
    if (!input) return null;
    const s = String(input).trim();
    const m = s.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
    if (m) return m[1];
    return /^[a-zA-Z0-9-_]{25,}$/.test(s) ? s : null;
  }

  function exportUrl(id) {
    return `https://docs.google.com/spreadsheets/d/${id}/export?format=xlsx`;
  }

  // Serial Excel / string / Date -> "YYYY-MM-DD" (null kalau tidak terbaca)
  function normalizeDateISO(val) {
    if (val === undefined || val === null || val === '') return null;
    if (typeof val === 'number') {
      const dt = new Date(Math.floor(val - 25569) * 86400000);
      return isNaN(dt) ? null : dt.toISOString().slice(0, 10);
    }
    if (val instanceof Date) return isNaN(val) ? null : val.toISOString().slice(0, 10);
    const s = String(val).trim();
    let m = s.match(/^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})/);
    if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
    m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    if (m) {
      const a = +m[1], b = +m[2];
      // a > 12 berarti format dd/mm/yyyy; selain itu dianggap m/d/yyyy (format export Google)
      const month = a > 12 ? b : a;
      const day = a > 12 ? a : b;
      return `${m[3]}-${pad(month)}-${pad(day)}`;
    }
    return null;
  }

  const BLN = { jan:1, feb:2, mar:3, apr:4, mei:5, may:5, jun:6, jul:7, agu:8, aug:8, ags:8, sep:9, okt:10, oct:10, nov:11, des:12, dec:12 };
  // Tgl lahir: "19-Apr-1984", serial Excel, atau format tanggal biasa
  function parseDOB(val) {
    if (val === undefined || val === null || String(val).trim() === '') return '';
    if (typeof val === 'number' || val instanceof Date) return normalizeDateISO(val) || '';
    const s = String(val).trim();
    const m = s.match(/^(\d{1,2})[-\/ ]([A-Za-z]{3,})[-\/ ](\d{4})$/);
    if (m && BLN[m[2].slice(0, 3).toLowerCase()]) return `${m[3]}-${pad(BLN[m[2].slice(0, 3).toLowerCase()])}-${pad(m[1])}`;
    return normalizeDateISO(s) || s;
  }

  // Ambil jam HH:MM:SS dari serial/string/Date
  function extractTime(val) {
    if (val === undefined || val === null || val === '') return null;
    if (typeof val === 'number') {
      const frac = val % 1;
      if (frac === 0) return null;
      const secs = Math.round(frac * 86400);
      return `${pad(Math.floor(secs / 3600))}:${pad(Math.floor((secs % 3600) / 60))}:${pad(secs % 60)}`;
    }
    if (val instanceof Date) return `${pad(val.getHours())}:${pad(val.getMinutes())}:${pad(val.getSeconds())}`;
    const m = String(val).match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    return m ? `${pad(m[1])}:${m[2]}:${m[3] || '00'}` : null;
  }

  // Cari kolom dengan beberapa kemungkinan nama header (tidak peka huruf besar/kecil)
  function getCol(row, candidates) {
    for (const c of candidates) {
      if (row[c] !== undefined && String(row[c]).trim() !== '') return row[c];
    }
    const keys = Object.keys(row);
    for (const c of candidates) {
      const k = keys.find(x => x.trim().toLowerCase() === c.toLowerCase());
      if (k && String(row[k]).trim() !== '') return row[k];
    }
    return undefined;
  }

  // Cari tab: nama persis dulu, lalu nama yang mengandung kata kunci
  function findSheet(wb, keys, exclude = []) {
    const names = wb.SheetNames;
    const bad = n => /backup/i.test(n) || exclude.some(x => n.toUpperCase().includes(x));
    for (const k of keys) {
      const n = names.find(x => x.toLowerCase() === k.toLowerCase());
      if (n) return wb.Sheets[n];
    }
    for (const k of keys) {
      const n = names.find(x => !bad(x) && x.toLowerCase().includes(k.toLowerCase()));
      if (n) return wb.Sheets[n];
    }
    return null;
  }

  const kategoriOf = note => {
    if (/faeces/i.test(note) && /edta|urine/i.test(note)) return 'Multi Sampel';
    if (/faeces/i.test(note)) return 'Sampel Faeces';
    if (/edta|darah/i.test(note)) return 'Sampel Darah / EDTA';
    if (/mens/i.test(note)) return 'Menstruasi (Urine/Susulan)';
    return 'Kelengkapan Berkas/Lab';
  };

  // Susun formulary: default dulu, lalu ditimpa tab MasterPaket kalau ada
  function buildMaster(rows) {
    const map = {};
    Object.entries(DEFAULT_PAKET).forEach(([k, v]) => { map[k] = new Set(v.split(' ')); });
    rows.forEach(r => {
      const k = String(r.Paket ?? Object.values(r)[0] ?? '').trim().toUpperCase();
      if (!k || k === 'PAKET' || k.length > 4) return;
      const set = new Set();
      EXAM_ITEMS.forEach(it => { if (Number(getCol(r, [it.code])) === 1) set.add(it.code); });
      map[k] = set;
    });
    return map;
  }

  // ---------- Inti: workbook -> dataset ----------
  function buildDataset(wb, XLSX, sourceLabel = 'Sumber') {
    const rowsOf = ws => (ws ? XLSX.utils.sheet_to_json(ws, { defval: '' }) : []);
    const regRows = rowsOf(findSheet(wb, SHEET_KEYS.reg));
    const qcRows = rowsOf(findSheet(wb, SHEET_KEYS.qc, ['BELUM', 'ABNORMAL']));
    const belumRows = rowsOf(findSheet(wb, SHEET_KEYS.belum));
    const paketRows = rowsOf(findSheet(wb, SHEET_KEYS.paket));
    const abnRows = rowsOf(findSheet(wb, SHEET_KEYS.abnormal));
    const rekapRows = rowsOf(findSheet(wb, SHEET_KEYS.rekap));

    if (!regRows.length && !qcRows.length && !belumRows.length) {
      throw new Error('Tab ScanREG_, QC_, atau QC_BELUM_KEMBALI tidak ditemukan / kosong. Cek lagi nama tab di file.');
    }

    const stats = { lewatTanpaTanggal: 0 };
    const dayOf = r => {
      const d = normalizeDateISO(getCol(r, ['TglMCU', 'TanggalMCU', 'Tanggal']));
      if (!d) stats.lewatTanpaTanggal++;
      return d;
    };
    const nikOf = r => String(getCol(r, ['NIK_', 'NIK']) || '-').trim();
    const namaOf = r => String(getCol(r, ['Nama_', 'Nama']) || '-').trim();
    const noOf = r => getCol(r, ['Nomor_', 'Nomor Urut', 'No']) || '-';
    const paketOf = r => String(getCol(r, ['Paket_', 'Paket MCU', 'Paket']) || '-').trim().replace(/^paket\s*/i, '').toUpperCase();
    const jkOf = r => (/^p|wanita/i.test(String(getCol(r, ['JK_', 'Jenis Kelamin']) || '')) ? 'P' : 'L');

    const dobOf = r => parseDOB(getCol(r, ['Tgl_Lahir_', 'Tgl Lahir', 'TglLahir', 'Tanggal Lahir']));
    const deptOf = r => String(getCol(r, ['Departement_', 'Departemen', 'Divisi']) || '').trim();
    const people = {};      // nik -> data peserta terbaru
    const identSeen = {};   // nik -> riwayat identitas (untuk deteksi revisi)
    const noteIdentity = (r, d, no, sumber) => {
      const nik = nikOf(r);
      if (nik === '-') return;
      const nama = namaOf(r), dob = dobOf(r);
      const p = people[nik] || (people[nik] = { nik, no, nama, tglLahir: dob, jk: jkOf(r), paket: `Paket ${paketOf(r)}`, dept: deptOf(r), tglMcu: [] });
      if (!p.tglMcu.includes(d)) p.tglMcu.push(d);
      if (!p.tglLahir && dob) p.tglLahir = dob;
      if (!p.dept) p.dept = deptOf(r);
      const prev = identSeen[nik];
      if (!prev) { identSeen[nik] = { nama, dob, d }; return; }
      const diffs = [];
      if (dob && prev.dob && dob !== prev.dob) diffs.push(`Tgl Lahir: ${prev.dob} → ${dob}`);
      if (nama.toUpperCase() !== prev.nama.toUpperCase()) diffs.push(`Nama: ${prev.nama} → ${nama}`);
      if (diffs.length) {
        catatan.push({ no, nik, nama, jk: jkOf(r), paket: `Paket ${paketOf(r)}`, tglMcu: d, jenis: 'Revisi Identitas', ket: `${diffs.join('; ')} (${sumber})` });
        p.nama = nama; if (dob) p.tglLahir = dob;
        identSeen[nik] = { nama, dob: dob || prev.dob, d };
      }
    };

    // 1. Registrasi (ScanREG_)
    const regByDate = {};
    const regDup = {};
    const catatan = [];
    let lokasi = '';
    const bucketReg = d => {
      if (!regByDate[d]) regByDate[d] = { total: 0, baru: 0, susulan: 0, laki: 0, perempuan: 0, hourly: {}, paket: {} };
      return regByDate[d];
    };
    regRows.forEach(r => {
      const d = dayOf(r);
      if (!d) return;
      const b = bucketReg(d);
      noteIdentity(r, d, noOf(r), 'registrasi');
      const nik = nikOf(r), nama = namaOf(r), no = noOf(r), paket = paketOf(r), jk = jkOf(r);
      const status = String(getCol(r, ['StatusMCU', 'Status']) || 'Baru');
      const ket = String(getCol(r, ['KeteranganMCU', 'Keterangan']) || '').trim();
      const lok = getCol(r, ['Lokasi_', 'Lokasi']);
      if (!lokasi && lok && !String(lok).includes(',')) lokasi = String(lok).trim();

      const isSusulan = /melengkapi|susulan/i.test(status);
      b.total++;
      if (isSusulan) b.susulan++; else b.baru++;
      if (jk === 'P') b.perempuan++; else b.laki++;

      const t = extractTime(getCol(r, ['Timestamp', 'Waktu']) || getCol(r, ['TglMCU']));
      if (t) { const h = t.slice(0, 2) + ':00'; b.hourly[h] = (b.hourly[h] || 0) + 1; }
      b.paket[paket] = (b.paket[paket] || 0) + 1;

      const base = { no, nik, nama, jk, paket: `Paket ${paket}`, tglMcu: d };
      const key = `${nik}|${nama.toUpperCase()}|${d}`;
      if (!regDup[key]) regDup[key] = { n: 0, base };
      regDup[key].n++;

      if (ket && ket !== '-') {
        let jenis = 'Catatan Lapangan';
        if (/revisi|perubahan/i.test(ket)) jenis = isSusulan ? 'Revisi & Melengkapi' : 'Revisi Identitas';
        else if (isSusulan || /melengkapi/i.test(ket)) jenis = 'Melengkapi Pemeriksaan';
        else if (/mens/i.test(ket)) jenis = 'Kondisi Medis (Mens)';
        else if (/menyusul/i.test(ket)) jenis = 'Sampel Menyusul';
        catatan.push({ ...base, jenis, ket });
      } else if (isSusulan) {
        catatan.push({ ...base, jenis: 'Melengkapi Pemeriksaan', ket: 'Melengkapi Pemeriksaan (Susulan)' });
      }
    });
    Object.values(regDup).forEach(({ n, base }) => {
      if (n > 1) catatan.push({ ...base, jenis: 'Anomali Scan', ket: `Ter-scan ${n}x di registrasi` });
    });

    // 2. QC (QC_) + exam per hari
    const master = buildMaster(paketRows);
    const qcByDate = {};
    const paketQc = {};
    const paketQcByDate = {};
    const notCompleted = [];
    const qcKembali = [];
    const examByDate = {};
    const bucketQc = d => {
      if (!qcByDate[d]) qcByDate[d] = { masuk: 0, completed: 0, notCompleted: 0, belumKembali: 0 };
      return qcByDate[d];
    };
    const bucketExam = d => {
      if (!examByDate[d]) {
        examByDate[d] = {
          qcMasuk: 0,
          items: Object.fromEntries(EXAM_ITEMS.map(it => [it.code, { code: it.code, name: it.name, done: 0, target: 0, missing: [] }]))
        };
      }
      return examByDate[d];
    };

    const qcSorted = qcRows.map(r => ({ r, d: dayOf(r) })).filter(x => x.d).sort((a, b) => a.d.localeCompare(b.d));
    const history = {};
    qcSorted.forEach(({ r, d }) => {
      const nik = nikOf(r), nama = namaOf(r), no = noOf(r), paket = paketOf(r);
      const status = String(getCol(r, ['QCStatusMCU', 'QC Status', 'Status']) || 'Completed');
      const note = String(getCol(r, ['NOTE_', 'Note', 'Keterangan']) || '').trim();
      const pk = `${nik}|${nama.toUpperCase()}`;

      noteIdentity(r, d, no, 'QC');
      bucketQc(d).masuk++;
      paketQc[paket] = (paketQc[paket] || 0) + 1;
      (paketQcByDate[d] = paketQcByDate[d] || {})[paket] = (paketQcByDate[d][paket] || 0) + 1;

      const prev = (history[pk] || []).filter(h => h.d < d).pop();
      if (!history[pk]) history[pk] = [];
      history[pk].push({ d, status, note });

      const ex = bucketExam(d);
      ex.qcMasuk++;
      const isMelengkapi = /melengkapi/i.test(note);
      const req = master[paket] || new Set(FALLBACK_SET);
      EXAM_ITEMS.forEach(it => {
        if (!req.has(it.code)) return;
        const item = ex.items[it.code];
        item.target++;
        if (!isMelengkapi && it.note.test(note)) item.missing.push(`${namaOf(r)} (No. ${no})`);
        else item.done++;
      });

      if (/not/i.test(status)) {
        bucketQc(d).notCompleted++;
        notCompleted.push({ no, nik, nama, paket: `Paket ${paket}`, tglMcu: d, note: note || 'NOT Completed', kategori: kategoriOf(note) });
      } else {
        bucketQc(d).completed++;
        if (prev || isMelengkapi) {
          qcKembali.push({
            no, nik, nama, paket: `Paket ${paket}`,
            tglAsal: prev ? prev.d : d, tglMcu: d,
            kendalaAsal: prev ? `${prev.status}${prev.note ? ' (' + prev.note + ')' : ''}` : (note || 'Melengkapi Pemeriksaan'),
            statusBaru: 'Completed (Lengkap)'
          });
        }
      }
    });

    // 3. Belum kembali ke QC (QC_BELUM_KEMBALI)
    const belumKey = r => `${nikOf(r)}|${namaOf(r).toUpperCase()}|${dayOf(r)}`;
    const belumCount = {};
    belumRows.forEach(r => { const k = belumKey(r); belumCount[k] = (belumCount[k] || 0) + 1; });
    const belumKembali = [];
    belumRows.forEach(r => {
      const d = dayOf(r);
      if (!d) return;
      bucketQc(d).belumKembali++;
      noteIdentity(r, d, noOf(r), 'belum kembali');
      belumKembali.push({
        no: noOf(r), nik: nikOf(r), nama: namaOf(r), jk: jkOf(r),
        paket: `Paket ${paketOf(r)}`, tglMcu: d,
        jamScan: extractTime(getCol(r, ['Timestamp', 'Waktu']) || getCol(r, ['TglMCU'])) || '-',
        ket: String(getCol(r, ['KeteranganMCU', 'Keterangan']) || '').trim() || '-',
        isDuplicate: belumCount[belumKey(r)] > 1
      });
    });

    // 4. Hasil abnormal (generik: tampilkan kolom apa adanya)
    const abnormal = abnRows.length
      ? { headers: Object.keys(abnRows[0]), rows: abnRows }
      : null;

    const lookup = nik => people[nik] || {};
    const enrich = row => ({ ...row, tglLahir: lookup(row.nik).tglLahir || '', jk: row.jk || lookup(row.nik).jk || '', dept: lookup(row.nik).dept || '' });
    const pesertaList = Object.values(people).map(p => ({ ...p, tglMcu: p.tglMcu.sort().join(', ') }));
    const rekap = rekapRows.length ? { headers: Object.keys(rekapRows[0]), rows: rekapRows } : null;

    const dates = [...new Set([...Object.keys(regByDate), ...Object.keys(qcByDate)])].sort();

    return {
      sourceLabel,
      lokasi: lokasi || '-',
      latestDate: dates[dates.length - 1] || null,
      dates,
      regByDate, qcByDate, paketQc, paketQcByDate, examByDate,
      belumKembali: belumKembali.map(enrich), notCompleted: notCompleted.map(enrich), qcKembali: qcKembali.map(enrich), catatan: catatan.map(enrich),
      abnormal, rekap, peserta: pesertaList,
      hasMaster: paketRows.length > 0,
      stats
    };
  }

  // ---------- Agregasi untuk tampilan (filter: 'ALL' atau 'YYYY-MM-DD') ----------
  function summarize(ds, f) {
    const inF = d => f === 'ALL' || d === f;
    const s = { reg: 0, baru: 0, susulan: 0, laki: 0, perempuan: 0, masuk: 0, completed: 0, notCompleted: 0, belumKembali: 0, kembali: 0 };
    Object.keys(ds.regByDate).filter(inF).forEach(d => {
      const b = ds.regByDate[d];
      s.reg += b.total; s.baru += b.baru; s.susulan += b.susulan; s.laki += b.laki; s.perempuan += b.perempuan;
    });
    Object.keys(ds.qcByDate).filter(inF).forEach(d => {
      const q = ds.qcByDate[d];
      s.masuk += q.masuk; s.completed += q.completed; s.notCompleted += q.notCompleted; s.belumKembali += q.belumKembali;
    });
    s.kembali = ds.qcKembali.filter(x => inF(x.tglMcu)).length;
    return s;
  }

  function aggregateHourly(ds, f) {
    const agg = {};
    Object.keys(ds.regByDate).filter(d => f === 'ALL' || d === f).forEach(d => {
      Object.entries(ds.regByDate[d].hourly).forEach(([h, n]) => { agg[h] = (agg[h] || 0) + n; });
    });
    const keys = Object.keys(agg).sort();
    return { labels: keys, values: keys.map(k => agg[k]) };
  }

  function aggregatePaket(ds, f, mode) {
    const agg = {};
    if (mode === 'qc') {
      if (ds.paketQcByDate) {
        Object.keys(ds.paketQcByDate).filter(d => f === 'ALL' || d === f).forEach(d => {
          Object.entries(ds.paketQcByDate[d]).forEach(([k, n]) => { agg[k] = (agg[k] || 0) + n; });
        });
      } else {
        Object.assign(agg, ds.paketQc);
      }
    } else {
      Object.keys(ds.regByDate).filter(d => f === 'ALL' || d === f).forEach(d => {
        Object.entries(ds.regByDate[d].paket).forEach(([k, n]) => { agg[k] = (agg[k] || 0) + n; });
      });
    }
    return Object.entries(agg).sort((a, b) => b[1] - a[1]);
  }

  // Realisasi item per hari, atau gabungan semua hari (missing diberi tanda tanggal)
  function aggregateExam(ds, f) {
    if (f !== 'ALL') {
      const ex = ds.examByDate[f];
      if (!ex) return { qcMasuk: 0, items: [] };
      return { qcMasuk: ex.qcMasuk, items: Object.values(ex.items) };
    }
    let qcMasuk = 0;
    const items = {};
    Object.keys(ds.examByDate).sort().forEach(d => {
      const ex = ds.examByDate[d];
      qcMasuk += ex.qcMasuk;
      Object.values(ex.items).forEach(it => {
        if (!items[it.code]) items[it.code] = { code: it.code, name: it.name, done: 0, target: 0, missing: [] };
        items[it.code].done += it.done;
        items[it.code].target += it.target;
        it.missing.forEach(m => items[it.code].missing.push(`${m} [${d}]`));
      });
    });
    return { qcMasuk, items: Object.values(items) };
  }

  // ---------- Gabung data lama (tersimpan) dengan hasil sync terbaru ----------
  // Tanggal yang ada di sync terbaru menimpa data lama; tanggal lama yang tidak ada di sync tetap disimpan.
  function mergeDatasets(oldDs, newDs) {
    if (!oldDs) return newDs;
    const nd = new Set(newDs.dates);
    const byKey = (a, b) => { const o = {}; Object.keys(a || {}).forEach(k => { if (!(k in (b || {}))) o[k] = a[k]; }); return Object.assign(o, b || {}); };
    const byDate = (a, b) => [...(a || []).filter(r => !nd.has(r.tglMcu)), ...(b || [])];

    const people = {};
    (oldDs.peserta || []).forEach(p => { people[p.nik] = { ...p }; });
    (newDs.peserta || []).forEach(p => {
      const prev = people[p.nik];
      const dates = new Set([...(prev ? String(prev.tglMcu).split(', ') : []), ...String(p.tglMcu).split(', ')].filter(Boolean));
      people[p.nik] = { ...p, tglMcu: [...dates].sort().join(', ') };
    });

    const regByDate = byKey(oldDs.regByDate, newDs.regByDate);
    const qcByDate = byKey(oldDs.qcByDate, newDs.qcByDate);
    const paketQcByDate = byKey(oldDs.paketQcByDate, newDs.paketQcByDate);
    const paketQc = {};
    Object.values(paketQcByDate).forEach(o => Object.entries(o).forEach(([k, n]) => { paketQc[k] = (paketQc[k] || 0) + n; }));
    const dates = [...new Set([...Object.keys(regByDate), ...Object.keys(qcByDate)])].sort();

    return {
      ...newDs,
      dates, latestDate: dates[dates.length - 1] || null,
      regByDate, qcByDate, paketQcByDate, paketQc,
      examByDate: byKey(oldDs.examByDate, newDs.examByDate),
      belumKembali: byDate(oldDs.belumKembali, newDs.belumKembali),
      notCompleted: byDate(oldDs.notCompleted, newDs.notCompleted),
      qcKembali: byDate(oldDs.qcKembali, newDs.qcKembali),
      catatan: byDate(oldDs.catatan, newDs.catatan),
      abnormal: newDs.abnormal || oldDs.abnormal || null,
      rekap: newDs.rekap || oldDs.rekap || null,
      peserta: Object.values(people)
    };
  }

  return {
    mergeDatasets,
    SHEET_KEYS, EXAM_ITEMS,
    extractSheetId, exportUrl, normalizeDateISO, parseDOB, extractTime, getCol, findSheet,
    buildDataset, summarize, aggregateHourly, aggregatePaket, aggregateExam
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = MCUCore;
