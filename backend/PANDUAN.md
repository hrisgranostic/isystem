# Panduan Pasang Backend (sekali saja, ±10 menit)

Backend = Google Sheet milik Granostic + skrip Apps Script. Isinya akun user, daftar perusahaan, dan history rekap.

## 1. Buat Sheet backend
1. Login Google pakai akun **Granostic (IT)**.
2. Buat Google Sheet baru, beri nama `Backend Monitoring MCU`. **Jangan dibagikan ke siapa pun.**

## 2. Pasang skrip
1. Di sheet itu: **Extensions → Apps Script**.
2. Hapus isi `Code.gs`, lalu tempel seluruh isi file `backend/Code.gs` dari repo.
3. Di bagian atas kode, isi:
   - `ADMIN_NIK` = NIK admin pertama
   - `ADMIN_NAMA` = nama admin
   - `ADMIN_PIN` = PIN awal (minimal 6 karakter)
4. Klik **Save**.

## 3. Jalankan setup
1. Pilih fungsi **setup** di dropdown atas, klik **Run**.
2. Izinkan akses saat diminta (Advanced → Go to project → Allow).
3. Cek 4 tab baru: `USERS`, `PERUSAHAAN`, `HISTORY`, `LOG`.
4. **Hapus isi `ADMIN_PIN` (jadikan `''`) lalu Save.** PIN tidak boleh tertinggal di kode.

## 4. Deploy sebagai Web app
1. **Deploy → New deployment → Select type: Web app**.
2. *Execute as*: **Me**. *Who has access*: **Anyone**.
3. Klik **Deploy**, salin **Web app URL** (berakhiran `/exec`).

> "Anyone" aman karena semua aksi butuh login NIK + PIN. Data tidak bisa dibaca tanpa token.

## 5. Sambungkan ke aplikasi
1. Buka `config.js` di repo, isi:
   ```js
   window.MCU_CONFIG = { API_URL: 'URL-EXEC-TADI' };
   ```
2. Commit & push. Buka aplikasinya, login pakai NIK + PIN admin.
3. Klik **Kelola User** untuk membuat user lain.

## Kalau kode backend diubah
**Deploy → Manage deployments → ikon pensil → Version: New version → Deploy.** URL tetap sama.

## Aturan
- Admin: kelola user, hapus perusahaan. User biasa: tambah/ubah perusahaan & link isystem, tarik data, download rekap.
- Salah PIN 5 kali = akun dikunci 15 menit.
- Sesi login 7 hari. Logout menghapus cache data di browser itu.
- PIN disimpan sebagai hash (bukan teks asli). Lupa PIN → admin atur ulang di Kelola User (Ubah, isi PIN baru).
- Riwayat aksi ada di tab `LOG`.
