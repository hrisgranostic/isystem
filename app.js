/* app.js — tampilan & sinkronisasi. Logika data ada di core.js (MCUCore). */
(() => {
  const CONFIG_KEY = 'monitoring_mcu_config_v1';
  const C = MCUCore;
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const TABS = [
    { id: 'belum', label: 'Belum Kembali ke QC', cols: ['No Urut', 'NIK', 'Nama Peserta', 'Tgl Lahir', 'JK', 'Paket', 'Tgl MCU', 'Jam Scan', 'Keterangan'] },
    { id: 'notcomp', label: 'Belum Lengkap (QC NOT Completed)', cols: ['No Urut', 'NIK', 'Nama Peserta', 'Tgl Lahir', 'JK', 'Paket', 'Tgl MCU', 'Kategori', 'Catatan'] },
    { id: 'kembali', label: 'QC Kembali (Melengkapi)', cols: ['No Urut', 'NIK', 'Nama Peserta', 'Tgl Lahir', 'Paket', 'Tgl Asal', 'Tgl Kembali', 'Kendala Sebelumnya', 'Status Terbaru'] },
    { id: 'catatan', label: 'Catatan Khusus & Revisi', cols: ['No Urut', 'NIK', 'Nama Peserta', 'Tgl Lahir', 'JK', 'Paket', 'Tgl MCU', 'Kategori', 'Detail'] },
    { id: 'peserta', label: 'Data Peserta', cols: ['No Urut', 'NIK', 'Nama Peserta', 'Tgl Lahir', 'JK', 'Paket', 'Departemen', 'Tgl MCU'] },
    { id: 'abnormal', label: 'Hasil Abnormal', cols: null },
    { id: 'rekap', label: 'Rekap Harian', cols: null }
  ];

  const state = { ds: null, date: 'ALL', tab: 'belum', search: '', pktMode: 'reg', examCode: null, timer: null };
  const charts = {};

  // ---------- Konfigurasi tersimpan ----------
  function loadConfig() {
    try { return JSON.parse(localStorage.getItem(CONFIG_KEY)) || {}; } catch (e) { return {}; }
  }
  function saveConfig(patch) {
    try { localStorage.setItem(CONFIG_KEY, JSON.stringify({ ...loadConfig(), ...patch })); } catch (e) { /* storage penuh/diblokir: lanjut saja */ }
  }

  // ---------- Pesan ----------
  function setStatus(text, tone = 'slate') {
    const el = $('status');
    el.textContent = text;
    el.className = `text-[11px] font-semibold text-${tone}-600`;
  }
  function showAlert(type, html) {
    const el = $('alert');
    el.className = type === 'ok'
      ? 'px-4 py-3 rounded-xl text-xs font-medium border bg-emerald-50 text-emerald-800 border-emerald-200'
      : 'px-4 py-3 rounded-xl text-xs font-medium border bg-rose-50 text-rose-800 border-rose-200';
    el.innerHTML = html;
    el.classList.remove('hidden-force');
  }
  function hideAlert() { $('alert').classList.add('hidden-force'); }


  // ---------- Penyimpanan permanen di browser (IndexedDB) ----------
  const Store = {
    open() {
      return new Promise((res, rej) => {
        if (!window.indexedDB) return rej(new Error('IndexedDB tidak tersedia'));
        const r = indexedDB.open('monitoring_mcu', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('ds');
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
    },
    async run(mode, fn) {
      const db = await this.open();
      return new Promise((res, rej) => {
        const tx = db.transaction('ds', mode);
        const req = fn(tx.objectStore('ds'));
        tx.oncomplete = () => res(req && req.result);
        tx.onerror = () => rej(tx.error);
      });
    },
    get(k) { return this.run('readonly', s => s.get(k)).catch(() => null); },
    set(k, v) { return this.run('readwrite', s => s.put(v, k)).catch(e => console.warn('Gagal simpan data:', e)); },
    del(k) { return this.run('readwrite', s => s.delete(k)).catch(() => null); },
    clear() { return this.run('readwrite', s => s.clear()).catch(() => null); }
  };

  // ---------- Backend (mode login) ----------
  const API = MCUApi;
  const remote = API.enabled();
  const isAdmin = () => !!(state.user && state.user.role === 'admin');
  async function rcall(action, payload) {
    try { return await API.call(action, payload); }
    catch (e) { if (e.code === 'auth') showLogin('Sesi habis, silakan login lagi.'); throw e; }
  }
  const verKey = id => 'ver:' + id;

  async function pullRemote(id, force) {
    const known = force ? '' : ((await Store.get(verKey(id))) || '');
    const local = await Store.get(id);
    const r = await rcall('historyGet', { companyId: id, knownVersion: local ? known : '' });
    if (r.unchanged) return null;
    if (!r.data) { await Store.set(verKey(id), r.version || ''); return null; }
    const merged = local ? C.mergeDatasets(r.data, local) : r.data;
    await Store.set(id, merged);
    await Store.set(verKey(id), r.version);
    return merged;
  }

  async function pushRemote(id, ds, retry = true) {
    const base = (await Store.get(verKey(id))) || '';
    try {
      const r = await rcall('historySave', { companyId: id, data: ds, baseVersion: base });
      await Store.set(verKey(id), r.version);
    } catch (e) {
      if (e.code === 'conflict' && retry) {
        const merged = await pullRemote(id, true);
        const cur = merged || (await Store.get(id)) || ds;
        const final = cur === ds ? ds : C.mergeDatasets(cur, ds);
        await Store.set(id, final);
        applyDataset(final); storedInfo(final);
        return pushRemote(id, final, false);
      }
      throw e;
    }
  }

  function storedInfo(ds) {
    const el = $('stored-info');
    if (!el) return;
    el.textContent = ds ? `Tersimpan di browser: ${ds.dates.length} tanggal MCU (${ds.dates[0]} s/d ${ds.dates[ds.dates.length - 1]})` : '';
  }

  // Gabung hasil sync/upload dengan data tersimpan, simpan, lalu tampilkan
  async function applyMerged(fresh) {
    const co = activeCompany();
    const old = co ? await Store.get(co.id) : null;
    const merged = C.mergeDatasets(old, fresh);
    if (co) await Store.set(co.id, merged);
    applyDataset(merged);
    storedInfo(merged);
    if (remote && co) {
      const noVer = !(await Store.get(verKey(co.id)));
      if (noVer || !old || JSON.stringify(old) !== JSON.stringify(merged)) {
        try { await pushRemote(co.id, merged); }
        catch (e) { showAlert('err', `Data tampil, tapi gagal disimpan ke backend: ${esc(e.message)}`); return false; }
      }
    }
    return true;
  }

  async function loadStored() {
    const co = activeCompany();
    let ds = co ? await Store.get(co.id) : null;
    if (ds) {
      applyDataset(ds);
      storedInfo(ds);
      setStatus('Menampilkan data tersimpan. Klik Sync Sekarang untuk memperbarui.', 'slate');
    }
    if (remote && co) {
      try {
        const merged = await pullRemote(co.id, false);
        if (merged) {
          ds = merged;
          applyDataset(merged);
          storedInfo(merged);
          setStatus('Riwayat dimuat dari backend.', 'slate');
        }
      } catch (e) { if (e.code !== 'auth') showAlert('err', `Gagal memuat riwayat dari backend: ${esc(e.message)}`); }
    }
    return !!ds;
  }

  async function clearStored() {
    const co = activeCompany();
    if (!co) return;
    const msg = remote
      ? `Hapus cache "${co.name}" dari browser ini? Riwayat di backend tetap aman dan akan dimuat ulang.`
      : `Hapus data tersimpan untuk "${co.name}" dari browser ini? Data di Google Sheets tidak terpengaruh. Setelah itu data akan ditarik ulang dari sheet.`;
    if (!window.confirm(msg)) return;
    await Store.del(co.id);
    await Store.del(verKey(co.id));
    resetView();
    storedInfo(null);
    if (remote) await loadStored();
    if (C.extractSheetId($('sheet-url').value)) syncFromSheet(false);
  }

  // ---------- Sync dari Google Sheets ----------
  async function syncFromSheet(silent = false) {
    const raw = $('sheet-url').value;
    const id = C.extractSheetId(raw);
    if (!id) {
      if (!silent) showAlert('err', 'Link Google Sheets tidak valid. Pastikan ada bagian <code>/spreadsheets/d/...</code>');
      return;
    }
    const btn = $('btn-sync');
    btn.disabled = true;
    setStatus('Menarik data dari Google Sheets...', 'teal');
    try {
      const res = await fetch(`${C.exportUrl(id)}&_t=${Date.now()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}. Cek akses sheet sudah "Siapa saja yang memiliki link (Viewer)".`);
      const type = res.headers.get('content-type') || '';
      if (type.includes('text/html')) throw new Error('Sheet masih privat. Ubah share ke "Siapa saja yang memiliki link (Viewer)".');
      const buf = await res.arrayBuffer();
      const wb = XLSX.read(new Uint8Array(buf), { type: 'array', cellDates: false });
      const saved = await applyMerged(C.buildDataset(wb, XLSX, 'Google Sheets'));
      updateActiveCompany({ url: raw.trim() });
      const now = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      setStatus(`Tersinkron pukul ${now}`, 'emerald');
      if (!silent && saved !== false) showAlert('ok', `Sinkron berhasil pukul <b>${now}</b>.`);
    } catch (err) {
      console.error('Sync error:', err);
      setStatus('Gagal sinkron', 'rose');
      const hint = ' Kalau errornya soal jaringan/CORS, download file dari Google Sheets lalu pakai tombol <b>Upload .xlsx</b>.';
      if (!silent) showAlert('err', `Gagal menarik data: ${esc(err.message)}.${hint}`);
    } finally {
      btn.disabled = false;
    }
  }

  function handleFile(file) {
    const reader = new FileReader();
    reader.onload = async e => {
      try {
        await ensureCompanyForSync();
        renderCompanies();
        const wb = XLSX.read(new Uint8Array(e.target.result), { type: 'array', cellDates: false });
        const saved = await applyMerged(C.buildDataset(wb, XLSX, file.name));
        setStatus(`Data dari file ${file.name}`, 'emerald');
        if (saved !== false) showAlert('ok', `Berhasil membaca <b>${esc(file.name)}</b>.`);
      } catch (err) {
        showAlert('err', `Gagal membaca file: ${esc(err.message)}`);
      }
    };
    reader.readAsArrayBuffer(file);
  }

  function applyDataset(ds) {
    state.ds = ds;
    if (!ds.dates.includes(state.date)) state.date = 'ALL';
    const co = activeCompany();
    $('source-label').textContent = `${co ? co.name + ' • ' : ''}Sumber: ${ds.sourceLabel} • Lokasi: ${ds.lokasi} • Data terbaru: ${ds.latestDate || '-'}`;
    $('empty-state').classList.add('hidden-force');
    $('dashboard').classList.remove('hidden-force');
    if (ds.stats.lewatTanpaTanggal > 0) {
      showAlert('err', `${ds.stats.lewatTanpaTanggal} baris dilewati karena tanggal MCU tidak terbaca.`);
    }
    render();
  }

  // ---------- Render ----------
  function render() {
    if (!state.ds) return;
    renderDatePills();
    renderKpi();
    renderCharts();
    renderExam();
    renderTabButtons();
    renderTable();
  }

  function renderDatePills() {
    const pill = (val, label) => `<button data-date="${esc(val)}" class="px-2.5 py-1 rounded-lg text-xs font-semibold border border-slate-200 ${state.date === val ? 'pill-on' : 'pill-off'}">${esc(label)}</button>`;
    $('date-pills').innerHTML = pill('ALL', 'Semua Tanggal') + state.ds.dates.map(d => pill(d, d)).join('');
  }

  function renderKpi() {
    const s = C.summarize(state.ds, state.date);
    const pct = s.masuk ? ((s.completed / s.masuk) * 100).toFixed(1) : '0.0';
    $('kpi-reg').textContent = s.reg;
    $('kpi-reg-detail').textContent = `${s.baru} baru • ${s.susulan} susulan • L ${s.laki} | P ${s.perempuan}`;
    $('kpi-masuk').textContent = s.masuk;
    $('kpi-completed').textContent = s.completed;
    $('kpi-completed-pct').textContent = `${pct}%`;
    $('kpi-notcomp').textContent = s.notCompleted;
    $('kpi-belum').textContent = s.belumKembali;
    $('kpi-kembali').textContent = s.kembali;
  }

  function chartOrCreate(key, canvasId, config) {
    if (charts[key]) { charts[key].destroy(); }
    charts[key] = new Chart($(canvasId), config);
  }

  function renderCharts() {
    const ds = state.ds;
    const h = C.aggregateHourly(ds, state.date);
    const peak = h.values.length ? h.labels[h.values.indexOf(Math.max(...h.values))] : '-';
    $('hourly-sub').textContent = `Jam scan per jam (${state.date === 'ALL' ? 'semua tanggal' : state.date}) • puncak sekitar ${peak}`;
    chartOrCreate('hourly', 'chart-hourly', {
      type: 'bar',
      data: { labels: h.labels, datasets: [{ label: 'Peserta scan', data: h.values, backgroundColor: '#14b8a6', borderRadius: 6 }] },
      options: { maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, ticks: { precision: 0 } } } }
    });

    const qcDates = ds.dates.filter(d => ds.qcByDate[d]);
    chartOrCreate('qc', 'chart-qc', {
      type: 'bar',
      data: {
        labels: qcDates,
        datasets: [
          { label: 'Completed', data: qcDates.map(d => ds.qcByDate[d].completed), backgroundColor: '#10b981' },
          { label: 'Belum Lengkap', data: qcDates.map(d => ds.qcByDate[d].notCompleted), backgroundColor: '#f43f5e' },
          { label: 'Belum Kembali', data: qcDates.map(d => ds.qcByDate[d].belumKembali), backgroundColor: '#fbbf24' }
        ]
      },
      options: { maintainAspectRatio: false, scales: { x: { stacked: true }, y: { stacked: true, beginAtZero: true } } }
    });

    const pk = C.aggregatePaket(ds, state.date, state.pktMode);
    $('paket-sub').textContent = state.pktMode === 'reg'
      ? `Berdasarkan registrasi • ${pk.length} varian paket`
      : `Berdasarkan QC masuk • ${pk.length} varian paket`;
    ['btn-pkt-reg', 'btn-pkt-qc'].forEach(id => {
      const on = (id === 'btn-pkt-reg') === (state.pktMode === 'reg');
      $(id).className = `px-2.5 py-1 rounded-lg text-xs font-semibold ${on ? 'bg-white text-teal-700 shadow-sm' : 'text-slate-600'}`;
    });
    chartOrCreate('paket', 'chart-paket', {
      type: 'bar',
      data: { labels: pk.map(x => `Paket ${x[0]}`), datasets: [{ label: 'Peserta', data: pk.map(x => x[1]), backgroundColor: '#0d9488', borderRadius: 6 }] },
      options: { indexAxis: 'y', maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { x: { beginAtZero: true, ticks: { precision: 0 } } } }
    });
  }

  function renderExam() {
    const ex = C.aggregateExam(state.ds, state.date);
    const incomplete = ex.items.filter(it => it.done < it.target);
    $('exam-sub').textContent = `Dari ${ex.qcMasuk} berkas QC masuk • ${incomplete.length} item kurang`;
    $('exam-items').innerHTML = ex.items.map(it => {
      const pct = it.target ? ((it.done / it.target) * 100).toFixed(1) : '100.0';
      const short = it.done < it.target;
      return `<div class="${short ? 'cursor-pointer' : ''}" data-exam="${esc(it.code)}">
        <div class="flex justify-between text-xs mb-1">
          <span class="font-medium">${esc(it.name)} ${short ? `<span class="ml-1 px-2 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-bold">Kurang ${it.target - it.done}</span>` : ''}</span>
          <span class="${short ? 'text-amber-700 font-bold' : 'text-slate-600 font-semibold'}">${it.done} / ${it.target} (${pct}%)</span>
        </div>
        <div class="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden"><div class="${short ? 'bg-amber-500' : 'bg-teal-600'} h-full" style="width:${pct}%"></div></div>
      </div>`;
    }).join('') || '<p class="text-xs text-slate-500">Belum ada data item pemeriksaan.</p>';

    const drawer = $('exam-drawer');
    const sel = ex.items.find(it => it.code === state.examCode && it.done < it.target);
    if (sel) {
      drawer.classList.remove('hidden-force');
      drawer.innerHTML = `<b>Kurang ${esc(sel.name)}:</b> ${sel.missing.map(esc).join(', ') || 'tercatat di rekap'}`;
    } else {
      drawer.classList.add('hidden-force');
    }
  }

  function renderTabButtons() {
    $('tab-buttons').innerHTML = TABS.map(t => (
      `<button data-tab="${t.id}" class="px-4 py-2 rounded-xl text-xs font-semibold ${t.id === state.tab ? 'tab-on' : 'tab-off'}">${esc(t.label)}</button>`
    )).join('');
  }

  // Ambil baris sesuai tab + filter tanggal + pencarian
  function tabRows(tab, rawOnly = false) {
    const ds = state.ds;
    const inDate = r => state.date === 'ALL' || r.tglMcu === state.date;
    const q = state.search.trim().toLowerCase();
    let rows;
    if (tab === 'belum') rows = ds.belumKembali;
    else if (tab === 'notcomp') rows = ds.notCompleted;
    else if (tab === 'kembali') rows = ds.qcKembali;
    else if (tab === 'catatan') rows = ds.catatan;
    else if (tab === 'peserta') rows = ds.peserta;
    else if (tab === 'rekap') rows = ds.rekap ? ds.rekap.rows : [];
    else rows = ds.abnormal ? ds.abnormal.rows : [];
    if (rawOnly) return rows.length;
    return rows.filter(r => {
      if (tab !== 'abnormal' && tab !== 'rekap' && tab !== 'peserta' && !inDate(r)) return false;
      if (!q) return true;
      return Object.values(r).join(' ').toLowerCase().includes(q);
    });
  }

  function renderTable() {
    const tab = TABS.find(t => t.id === state.tab);
    const head = $('table-head');
    const body = $('table-body');
    const rows = tabRows(state.tab);
    const total = tabRows(state.tab, true);

    if (tab.id === 'abnormal' || tab.id === 'rekap') {
      const src = state.ds[tab.id];
      if (!src) {
        head.innerHTML = '';
        body.innerHTML = `<tr><td class="p-6 text-center text-slate-400">File ini tidak punya tab ${tab.id === 'rekap' ? 'RekapHarian' : 'HASIL_ABNORMAL'}.</td></tr>`;
        $('table-footer').textContent = '';
        return;
      }
      head.innerHTML = `<tr>${src.headers.map(h => `<th class="px-4 py-3">${esc(h)}</th>`).join('')}</tr>`;
      body.innerHTML = rows.map(r => `<tr class="hover:bg-slate-50">${src.headers.map(h => `<td class="px-4 py-3">${esc(r[h])}</td>`).join('')}</tr>`).join('')
        || '<tr><td class="p-6 text-center text-slate-400">Tidak ada data.</td></tr>';
      $('table-footer').textContent = `Menampilkan ${rows.length} dari ${total} baris`;
      return;
    }

    head.innerHTML = `<tr><th class="px-4 py-3">No</th>${tab.cols.map(c => `<th class="px-4 py-3">${esc(c)}</th>`).join('')}</tr>`;
    const cells = r => {
      if (tab.id === 'belum') return [`#${r.no}`, r.nik, r.nama, r.tglLahir, r.jk, r.paket, r.tglMcu, r.jamScan, r.ket];
      if (tab.id === 'notcomp') return [`#${r.no}`, r.nik, r.nama, r.tglLahir, r.jk, r.paket, r.tglMcu, r.kategori, r.note];
      if (tab.id === 'kembali') return [`#${r.no}`, r.nik, r.nama, r.tglLahir, r.paket, r.tglAsal, r.tglMcu, r.kendalaAsal, r.statusBaru];
      if (tab.id === 'peserta') return [`#${r.no}`, r.nik, r.nama, r.tglLahir, r.jk, r.paket, r.dept, r.tglMcu];
      return [`#${r.no}`, r.nik, r.nama, r.tglLahir, r.jk, r.paket, r.tglMcu, r.jenis, r.ket];
    };
    body.innerHTML = rows.map((r, i) => {
      const badge = tab.id === 'belum' && r.isDuplicate
        ? ' <span class="px-1.5 py-0.5 rounded bg-amber-200 text-amber-900 text-[10px] font-bold">DUPLIKAT</span>' : '';
      const tds = cells(r).map((c, j) => `<td class="px-4 py-3 ${j === 1 ? 'font-mono' : ''}">${esc(c)}${j === 2 ? badge : ''}</td>`).join('');
      return `<tr class="hover:bg-slate-50"><td class="px-4 py-3 text-slate-400">${i + 1}</td>${tds}</tr>`;
    }).join('')
      || `<tr><td colspan="${tab.cols.length + 1}" class="p-6 text-center text-slate-400">Tidak ada data yang cocok.</td></tr>`;
    $('table-footer').textContent = `Menampilkan ${rows.length} dari ${total} data`;
  }

  // ---------- Export ----------
  const stamp = () => (state.date === 'ALL' ? 'Semua Tanggal' : state.date);
  function exportTab() {
    if (!state.ds) return;
    const tab = TABS.find(t => t.id === state.tab);
    const rows = tabRows(state.tab);
    const ws = XLSX.utils.json_to_sheet(rows.length ? rows : [{ Info: 'Tidak ada data' }]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, tab.label.slice(0, 30));
    XLSX.writeFile(wb, `Monitoring MCU ${tab.label} ${stamp()}.xlsx`);
  }

  function exportAll() {
    if (!state.ds) return;
    const ds = state.ds;
    const wb = XLSX.utils.book_new();
    const sheets = [
      ['Ringkasan Harian', ds.dates.map(d => {
        const r = ds.regByDate[d] || { total: 0, baru: 0, susulan: 0 };
        const q = ds.qcByDate[d] || { masuk: 0, completed: 0, notCompleted: 0, belumKembali: 0 };
        return { 'Tanggal MCU': d, 'Total Registrasi': r.total, 'Baru': r.baru, 'Susulan': r.susulan, 'QC Masuk': q.masuk, 'QC Completed': q.completed, 'Belum Lengkap': q.notCompleted, 'Belum Kembali': q.belumKembali, 'QC Kembali': ds.qcKembali.filter(x => x.tglMcu === d).length };
      })],
      ['Item Pemeriksaan', Object.entries(ds.examByDate).flatMap(([d, ex]) => Object.values(ex.items).map(it => ({ 'Tanggal MCU': d, 'Item': it.name, 'Realisasi': it.done, 'Target': it.target, 'Kurang': Math.max(0, it.target - it.done), 'Daftar Kurang': it.missing.join('; ') })))],
      ['Belum Kembali', ds.belumKembali.map(r => ({ 'No Urut': r.no, 'NIK': r.nik, 'Nama': r.nama, 'JK': r.jk, 'Paket': r.paket, 'Tgl MCU': r.tglMcu, 'Jam Scan': r.jamScan, 'Keterangan': r.ket }))],
      ['Belum Lengkap', ds.notCompleted.map(r => ({ 'No Urut': r.no, 'NIK': r.nik, 'Nama': r.nama, 'Paket': r.paket, 'Tgl MCU': r.tglMcu, 'Kategori': r.kategori, 'Catatan': r.note }))],
      ['QC Kembali', ds.qcKembali.map(r => ({ 'No Urut': r.no, 'NIK': r.nik, 'Nama': r.nama, 'Paket': r.paket, 'Tgl Asal': r.tglAsal, 'Tgl Kembali': r.tglMcu, 'Kendala Sebelumnya': r.kendalaAsal, 'Status': r.statusBaru }))],
      ['Catatan Khusus', ds.catatan.map(r => ({ 'No Urut': r.no, 'NIK': r.nik, 'Nama': r.nama, 'Paket': r.paket, 'Tgl MCU': r.tglMcu, 'Kategori': r.jenis, 'Detail': r.ket }))]
    ];
    sheets.forEach(([name, rows]) => XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows.length ? rows : [{ Info: 'Tidak ada data' }]), name));
    XLSX.writeFile(wb, `Laporan Monitoring MCU ${ds.latestDate || 'data'}.xlsx`);
  }

  // ---------- Perusahaan ----------
  function getCompanies() { return loadConfig().companies || []; }
  function activeCompany() {
    const cfg = loadConfig();
    return (cfg.companies || []).find(c => c.id === cfg.activeId) || null;
  }
  function updateActiveCompany(patch) {
    const cfg = loadConfig();
    const cur = (cfg.companies || []).find(c => c.id === cfg.activeId);
    if (!cur) return;
    const next = { ...cur, ...patch };
    saveConfig({ companies: (cfg.companies || []).map(c => (c.id === cur.id ? next : c)) });
    if (remote && (next.name !== cur.name || next.url !== cur.url)) {
      rcall('saveCompany', { id: next.id, nama: next.name, link: next.url })
        .catch(e => { if (e.code !== 'auth') showAlert('err', `Gagal menyimpan perusahaan ke backend: ${esc(e.message)}`); });
    }
  }
  async function refreshCompanies() {
    const r = await rcall('listCompanies');
    const list = r.companies.map(c => ({ id: c.id, name: c.nama, url: c.link }));
    const cfg = loadConfig();
    const keep = list.some(c => c.id === cfg.activeId) ? cfg.activeId : (list[0] ? list[0].id : null);
    saveConfig({ companies: list, activeId: keep });
  }
  function renderCompanies() {
    const cfg = loadConfig();
    const list = cfg.companies || [];
    $('company-select').innerHTML = list.length
      ? list.map(c => `<option value="${esc(c.id)}" ${c.id === cfg.activeId ? 'selected' : ''}>${esc(c.name)}</option>`).join('')
      : '<option value="">(belum ada perusahaan)</option>';
    const co = activeCompany();
    $('company-name').value = co ? co.name : '';
    $('sheet-url').value = co ? co.url : '';
    $('btn-company-del').classList.toggle('hidden-force', remote && !isAdmin());
  }
  async function addCompany() {
    let id = 'c' + Date.now();
    const name = `Perusahaan ${getCompanies().length + 1}`;
    if (remote) {
      try { id = (await rcall('saveCompany', { nama: name, link: '' })).company.id; }
      catch (e) { showAlert('err', `Gagal menambah perusahaan: ${esc(e.message)}`); return; }
    }
    saveConfig({ companies: [...getCompanies(), { id, name, url: '' }], activeId: id });
    resetView();
    renderCompanies();
    $('company-name').focus();
    $('company-name').select();
  }
  function selectCompany(id) {
    saveConfig({ activeId: id });
    resetView();
    renderCompanies();
    storedInfo(null);
    loadStored().then(() => { if (C.extractSheetId($('sheet-url').value)) syncFromSheet(false); });
  }
  async function deleteCompany() {
    const co = activeCompany();
    if (!co) return;
    const msg = remote
      ? `Hapus perusahaan "${co.name}" beserta SELURUH riwayatnya di backend? Ini tidak bisa dibatalkan.`
      : `Hapus perusahaan "${co.name}" dari daftar beserta data tersimpannya di browser ini? (Data di Google Sheets tidak terpengaruh)`;
    if (!window.confirm(msg)) return;
    if (remote) {
      try { await rcall('deleteCompany', { id: co.id }); }
      catch (e) { showAlert('err', `Gagal menghapus: ${esc(e.message)}`); return; }
    }
    Store.del(co.id); Store.del(verKey(co.id));
    const list = getCompanies().filter(c => c.id !== co.id);
    saveConfig({ companies: list, activeId: list[0] ? list[0].id : null });
    resetView();
    renderCompanies();
  }
  function resetView() {
    state.ds = null; state.date = 'ALL'; state.search = '';
    $('dashboard').classList.add('hidden-force');
    $('empty-state').classList.remove('hidden-force');
    $('source-label').textContent = 'Pilih perusahaan lalu klik Sync Sekarang.';
    setStatus('', 'slate');
    hideAlert();
  }
  async function ensureCompanyForSync() {
    // kalau user langsung tempel link tanpa membuat perusahaan, buatkan otomatis
    if (activeCompany()) return;
    const name = $('company-name').value.trim() || 'Perusahaan 1';
    let id = 'c' + Date.now();
    if (remote) id = (await rcall('saveCompany', { nama: name, link: '' })).company.id;
    saveConfig({ companies: [...getCompanies(), { id, name, url: '' }], activeId: id });
  }

  // ---------- Login & Admin ----------
  function showLogin(msg) {
    $('login-overlay').classList.remove('hidden-force');
    $('login-err').textContent = msg || '';
    $('login-pin').value = '';
    $('login-nik').focus();
  }
  function logout() {
    API.setToken('');
    Promise.all([Store.clear()]).finally(() => {
      try { localStorage.removeItem(CONFIG_KEY); } catch (e) { /* abaikan */ }
      location.reload();
    });
  }
  async function doLogin(ev) {
    ev.preventDefault();
    const btn = $('login-btn');
    btn.disabled = true; $('login-err').textContent = '';
    try {
      const r = await API.call('login', { nik: $('login-nik').value.trim(), pin: $('login-pin').value });
      API.setToken(r.token);
      state.user = r.user;
      $('login-overlay').classList.add('hidden-force');
      await startApp();
    } catch (e) { $('login-err').textContent = e.message; }
    finally { btn.disabled = false; }
  }
  function renderUserBar() {
    $('user-bar').classList.remove('hidden-force');
    $('user-name').textContent = state.user.nama;
    $('user-role').textContent = state.user.role === 'admin' ? 'Admin' : 'User';
    $('btn-admin').classList.toggle('hidden-force', !isAdmin());
  }
  async function submitPin(ev) {
    ev.preventDefault();
    $('pin-err').textContent = '';
    try {
      await rcall('changePin', { oldPin: $('pin-old').value, newPin: $('pin-new').value });
      $('pin-overlay').classList.add('hidden-force');
      showAlert('ok', 'PIN berhasil diganti.');
    } catch (e) { $('pin-err').textContent = e.message; }
  }
  let userList = [];
  function renderUsers() {
    $('user-table').innerHTML = userList.map(u => `<tr class="border-t border-slate-100">
      <td class="py-1.5 pr-3 font-mono">${esc(u.nik)}</td><td class="pr-3">${esc(u.nama)}</td>
      <td class="pr-3">${u.role === 'admin' ? 'Admin' : 'User'}</td>
      <td class="pr-3">${u.aktif ? 'Aktif' : '<span class="text-rose-600">Nonaktif</span>'}</td>
      <td class="text-right whitespace-nowrap"><button data-edit="${esc(u.nik)}" class="text-teal-700 font-semibold mr-2">Ubah</button><button data-del="${esc(u.nik)}" class="text-rose-600 font-semibold">Hapus</button></td></tr>`).join('');
  }
  function resetUserForm() {
    $('uf-nik').value = ''; $('uf-nik').disabled = false; $('uf-nama').value = ''; $('uf-pin').value = '';
    $('uf-role').value = 'user'; $('uf-aktif').checked = true; $('user-err').textContent = '';
    $('user-form-title').textContent = 'Tambah user baru';
  }
  async function openAdmin() {
    $('admin-overlay').classList.remove('hidden-force');
    resetUserForm();
    try { userList = (await rcall('listUsers')).users; renderUsers(); }
    catch (e) { $('user-err').textContent = e.message; }
  }
  async function submitUser(ev) {
    ev.preventDefault();
    $('user-err').textContent = '';
    try {
      const r = await rcall('saveUser', { nik: $('uf-nik').value.trim(), nama: $('uf-nama').value.trim(), role: $('uf-role').value, aktif: $('uf-aktif').checked, pin: $('uf-pin').value });
      userList = r.users; renderUsers(); resetUserForm();
    } catch (e) { $('user-err').textContent = e.message; }
  }
  async function userTableClick(e) {
    const ed = e.target.closest('[data-edit]'), del = e.target.closest('[data-del]');
    if (ed) {
      const u = userList.find(x => x.nik === ed.dataset.edit); if (!u) return;
      $('uf-nik').value = u.nik; $('uf-nik').disabled = true; $('uf-nama').value = u.nama; $('uf-pin').value = '';
      $('uf-role').value = u.role; $('uf-aktif').checked = u.aktif;
      $('user-form-title').textContent = `Ubah user ${u.nik} (PIN kosong = tidak diubah)`;
    } else if (del) {
      if (!window.confirm(`Hapus user ${del.dataset.del}?`)) return;
      try { userList = (await rcall('deleteUser', { nik: del.dataset.del })).users; renderUsers(); }
      catch (err) { $('user-err').textContent = err.message; }
    }
  }

  // ---------- Download Rekap (format mengikuti rekap harian yang biasa dikirim) ----------
  const BLN3 = ['JAN', 'FEB', 'MAR', 'APR', 'MEI', 'JUN', 'JUL', 'AGU', 'SEP', 'OKT', 'NOV', 'DES'];
  const sheetNameOf = iso => { const [y, m, d] = iso.split('-'); return `${d} ${BLN3[+m - 1]} ${y}`; };
  const dmy = iso => { const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/); return m ? `${m[3]}/${m[2]}/${m[1]}` : (iso || ''); };
  // "-EDTA -URINE -FAECES" -> "EDTA & URINE & FAECES"; "- Mens H-7" -> "MENS H-7"
  const cleanNote = n => String(n || '').split(/(?:^|\s)-\s*/).map(x => x.trim()).filter(Boolean).join(' & ').toUpperCase();

  function exportRekap() {
    if (!state.ds) return;
    const ds = state.ds;
    const co = activeCompany();
    const wb = XLSX.utils.book_new();
    const add = (name, rows, widths) => {
      const ws = XLSX.utils.json_to_sheet(rows.length ? rows : [{ Info: 'Tidak ada data' }]);
      if (widths) ws['!cols'] = widths.map(w => ({ wch: w }));
      XLSX.utils.book_append_sheet(wb, ws, name.slice(0, 31));
    };

    // Satu sheet per tanggal MCU: peserta yang belum lengkap (belum kembali ke QC + QC NOT Completed)
    ds.dates.forEach(d => {
      const sudahKembali = new Set(ds.qcKembali.filter(k => k.tglAsal === d).map(k => k.nik));
      const rows = [];
      ds.notCompleted.filter(r => r.tglMcu === d && !sudahKembali.has(r.nik)).forEach(r => rows.push({ r, item: cleanNote(r.note) }));
      ds.belumKembali.filter(r => r.tglMcu === d).forEach(r => rows.push({ r, item: r.ket && r.ket !== '-' ? cleanNote(r.ket) : 'BELUM KEMBALI QC' }));
      add(sheetNameOf(d), rows.map(({ r, item }, i) => ({
        'NO': i + 1, 'NAMA': r.nama, 'NPK': r.nik, 'NO URUT': r.no, 'BELUM PEMERIKSAAN': item, 'TGL LAHIR': dmy(r.tglLahir), 'DIVISI': ''
      })), [5, 34, 10, 9, 28, 12, 22]);
    });

    add('QC BELUM KEMBALI', ds.belumKembali.map(r => ({
      'Nomor_': r.no, 'NIK_': r.nik, 'Nama_': r.nama, 'JK_': r.jk === 'P' ? 'Perempuan' : 'Laki- Laki', 'Tgl_Lahir_': dmy(r.tglLahir),
      'Departement_': r.dept, 'Paket_': r.paket.replace(/^Paket\s*/i, ''), 'TglMCU': r.tglMcu, 'JamScan': r.jamScan, 'KeteranganMCU': r.ket === '-' ? '' : r.ket
    })), [8, 10, 34, 12, 12, 14, 8, 12, 10, 28]);

    if (ds.abnormal) add('HASIL ABNORMAL', ds.abnormal.rows);

    add('CATATAN KHUSUS', ds.catatan.map(r => ({ 'Tgl MCU': r.tglMcu, 'No Urut': r.no, 'NIK': r.nik, 'Nama': r.nama, 'Tgl Lahir': dmy(r.tglLahir), 'JK': r.jk, 'Paket': r.paket, 'Kategori': r.jenis, 'Detail': r.ket })), [12, 8, 10, 34, 12, 5, 10, 22, 50]);

    add('RINGKASAN HARIAN', ds.dates.map(d => {
      const r = ds.regByDate[d] || { total: 0, baru: 0, susulan: 0 };
      const q = ds.qcByDate[d] || { masuk: 0, completed: 0, notCompleted: 0, belumKembali: 0 };
      return { 'Tanggal MCU': d, 'Registrasi': r.total, 'Baru': r.baru, 'Susulan': r.susulan, 'QC Masuk': q.masuk, 'QC Completed': q.completed, 'Belum Lengkap': q.notCompleted, 'Belum Kembali': q.belumKembali, 'QC Kembali': ds.qcKembali.filter(x => x.tglMcu === d).length };
    }));

    add('DATA PESERTA', ds.peserta.map(p => ({ 'Nomor': p.no, 'NIK': p.nik, 'Nama': p.nama, 'JK': p.jk === 'P' ? 'Perempuan' : 'Laki- Laki', 'Tgl Lahir': dmy(p.tglLahir), 'Departement': p.dept, 'Paket': p.paket, 'Tgl MCU': p.tglMcu })), [8, 10, 34, 12, 12, 14, 10, 24]);

    const stamp = ds.latestDate ? ds.latestDate.replace(/-/g, ' ') : '';
    XLSX.writeFile(wb, `${stamp} Rekap MCU - ${co ? co.name : 'Perusahaan'}.xlsx`.replace(/[^\w .-]/g, ' ').replace(/\s+/g, ' ').trim());
  }

  // ---------- Event ----------
  function setAutoSync(ms) {
    if (state.timer) clearInterval(state.timer);
    state.timer = null;
    saveConfig({ autoSyncMs: ms });
    if (ms > 0) {
      state.timer = setInterval(() => syncFromSheet(true), ms);
      setStatus(`Auto-sync aktif tiap ${ms / 1000} detik`, 'indigo');
      syncFromSheet(true);
    }
  }

  function bind() {
    $('btn-sync').addEventListener('click', async () => { try { await ensureCompanyForSync(); } catch (e) { showAlert('err', esc(e.message)); return; } updateActiveCompany({ name: $('company-name').value.trim() || 'Perusahaan', url: $('sheet-url').value.trim() }); renderCompanies(); syncFromSheet(false); });
    $('btn-company-add').addEventListener('click', addCompany);
    $('btn-company-del').addEventListener('click', deleteCompany);
    $('company-select').addEventListener('change', e => { if (e.target.value) selectCompany(e.target.value); });
    $('company-name').addEventListener('change', () => { if (activeCompany()) { updateActiveCompany({ name: $('company-name').value.trim() || 'Perusahaan' }); renderCompanies(); } });
    $('login-form').addEventListener('submit', doLogin);
    $('btn-logout').addEventListener('click', logout);
    $('btn-pin').addEventListener('click', () => { $('pin-old').value = ''; $('pin-new').value = ''; $('pin-err').textContent = ''; $('pin-overlay').classList.remove('hidden-force'); });
    $('pin-cancel').addEventListener('click', () => $('pin-overlay').classList.add('hidden-force'));
    $('pin-form').addEventListener('submit', submitPin);
    $('btn-admin').addEventListener('click', openAdmin);
    $('admin-close').addEventListener('click', () => $('admin-overlay').classList.add('hidden-force'));
    $('user-form').addEventListener('submit', submitUser);
    $('uf-reset').addEventListener('click', resetUserForm);
    $('user-table').addEventListener('click', userTableClick);
    $('btn-export-rekap').addEventListener('click', exportRekap);
    $('btn-clear-stored').addEventListener('click', clearStored);
    $('auto-sync').addEventListener('change', e => setAutoSync(parseInt(e.target.value, 10) || 0));
    $('file-input').addEventListener('change', e => { if (e.target.files[0]) handleFile(e.target.files[0]); e.target.value = ''; });
    $('btn-export-all').addEventListener('click', exportAll);
    $('btn-export-tab').addEventListener('click', exportTab);
    $('btn-pkt-reg').addEventListener('click', () => { state.pktMode = 'reg'; render(); });
    $('btn-pkt-qc').addEventListener('click', () => { state.pktMode = 'qc'; render(); });
    $('table-search').addEventListener('input', e => { state.search = e.target.value; renderTable(); renderTabButtons(); });
    $('date-pills').addEventListener('click', e => {
      const b = e.target.closest('[data-date]'); if (!b) return;
      state.date = b.dataset.date; render();
    });
    $('tab-buttons').addEventListener('click', e => {
      const b = e.target.closest('[data-tab]'); if (!b) return;
      state.tab = b.dataset.tab; renderTabButtons(); renderTable();
    });
    $('exam-items').addEventListener('click', e => {
      const b = e.target.closest('[data-exam]'); if (!b) return;
      state.examCode = state.examCode === b.dataset.exam ? null : b.dataset.exam;
      renderExam();
    });
  }

  function startApp() {
    return (async () => {
      if (remote) {
        renderUserBar();
        try { await refreshCompanies(); }
        catch (e) { if (e.code !== 'auth') showAlert('err', `Gagal memuat daftar perusahaan: ${esc(e.message)}`); }
      }
      let cfg = loadConfig();
      const param = new URLSearchParams(location.search).get('sheet');
      // migrasi dari versi lama (satu link saja) — hanya mode lokal
      if (!remote && !cfg.companies && cfg.sheetUrl) saveConfig({ companies: [{ id: 'c0', name: 'Perusahaan 1', url: cfg.sheetUrl }], activeId: 'c0' });
      if (param) {
        let id = 'c' + Date.now();
        if (remote) { try { id = (await rcall('saveCompany', { nama: 'Dari link', link: param })).company.id; } catch (e) { showAlert('err', esc(e.message)); id = null; } }
        if (id) saveConfig({ companies: [...getCompanies(), { id, name: 'Dari link', url: param }], activeId: id });
      }
      cfg = loadConfig();
      renderCompanies();
      $('auto-sync').value = String(cfg.autoSyncMs || 0);
      await loadStored();
      if (C.extractSheetId($('sheet-url').value)) {
        if (cfg.autoSyncMs > 0) setAutoSync(cfg.autoSyncMs);
        else syncFromSheet(true);
      }
    })();
  }

  async function init() {
    bind();
    if (!remote) { await startApp(); return; }
    if (API.getToken()) {
      try { state.user = (await API.call('me')).user; await startApp(); return; }
      catch (e) { showLogin(e.code === 'auth' ? '' : e.message); return; }
    }
    showLogin();
  }

  init();
})();
