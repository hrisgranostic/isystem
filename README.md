# Monitoring Rekap MCU

Web app statis (tanpa server) untuk menarik rekap harian MCU dari file isystem di Google Sheets.
Cukup di-host di GitHub Pages.

## Banyak perusahaan

Tiap perusahaan punya link isystem sendiri. Klik **+ Perusahaan**, isi nama dan tempel link, lalu **Sync Sekarang**.
Daftar tersimpan di browser; lain kali tinggal pilih perusahaan dari dropdown. Pindah perusahaan = pindah link.

## Data tersimpan permanen

Setiap kali sync atau upload, data digabung dengan yang sudah tersimpan di browser (IndexedDB), per perusahaan.
Tanggal yang ada di sync terbaru menimpa data lama; tanggal lama yang sudah tidak ada di isystem tetap disimpan.
Saat aplikasi dibuka, data tersimpan langsung tampil, lalu sync memperbarui. Pakai **Hapus data tersimpan** di bagian bawah halaman untuk mengosongkan.
Data hanya ada di browser yang dipakai, jadi komputer atau browser lain mulai dari kosong sampai disync.

## Download Rekap

Satu file Excel: satu sheet per tanggal (NO, NAMA, NPK, NO URUT, BELUM PEMERIKSAAN, TGL LAHIR, DIVISI), `QC BELUM KEMBALI`, `HASIL ABNORMAL` (kalau ada di sumber), `CATATAN KHUSUS`, `RINGKASAN HARIAN`, `DATA PESERTA`.

## Cara pakai (untuk admin isystem)

1. Buka file isystem di Google Sheets.
2. Klik **Share** → ubah akses ke **"Siapa saja yang memiliki link" (Viewer)**.
3. Buka aplikasi ini, tempel link Google Sheets ke kolom atas, lalu klik **Sync Sekarang**.
4. Pilih **Auto-sync** kalau mau data ter-update otomatis (30 detik / 1 menit / 5 menit).

Link yang tersimpan hanya ada di browser masing-masing. Tidak ada data yang dikirim ke server kami.

## Struktur tab yang dibaca

| Tab | Isi |
|---|---|
| `ScanREG_` | Data registrasi & jam scan (wajib) |
| `QC_` | Status QC & catatan kekurangan spesimen |
| `QC_BELUM_KEMBALI` | Berkas belum masuk QC |
| `MasterPaket` | Matriks item per paket (opsional, kalau tidak ada dipakai default) |
| `HASIL_ABNORMAL` | Hasil abnormal (opsional, ditampilkan apa adanya) |
| `RekapHarian` | Rekap harian isystem (opsional, ditampilkan apa adanya dan ikut di download) |

Nama tab dicari tanpa peka huruf besar/kecil. Kolom yang dipakai: `TglMCU`, `NIK_`, `Nama_`, `Paket_`, `StatusMCU`, `KeteranganMCU`, `Timestamp`, `QCStatusMCU`, `NOTE_`.

## Upload manual

Kalau sync dari link gagal (misalnya karena jaringan atau pengaturan share), download file dari Google Sheets lalu pakai tombol **Upload .xlsx**.

## Deploy ke GitHub Pages

1. Buat repo baru di GitHub, misalnya `monitoring-mcu`.
2. Upload file `index.html`, `core.js`, `app.js`, dan `README.md` ke root repo.
3. Buka **Settings → Pages**, pilih branch `main` dan folder `/ (root)`, lalu Save.
4. Aplikasi jalan di `https://<username>.github.io/monitoring-mcu/`.

Bisa juga pakai parameter `?sheet=` untuk langsung mengisi link, contohnya
`https://<username>.github.io/monitoring-mcu/?sheet=<link-sheet>`.

## Catatan teknis

- `core.js` berisi logika baca dan hitung data (tanpa DOM), jadi bisa dites di Node.
- `app.js` berisi tampilan dan sinkronisasi.
- Library dimuat dari CDN: Tailwind, Chart.js, SheetJS (xlsx).
- Ambil data dari Google Sheets memakai endpoint export `format=xlsx`. Kalau browser memblokir (CORS), pakai upload manual.


## Login, Admin, dan Backend (history lintas PC)

Kalau `config.js` berisi `API_URL`, aplikasi meminta login **NIK + PIN**. Akun dibuat admin lewat tombol **Kelola User**.
Daftar perusahaan (beserta link isystem) dan history rekap disimpan di Google Sheet backend milik Granostic, jadi tetap ada walau pindah PC. Browser hanya menyimpan cache dan dibersihkan saat logout.
Kalau `API_URL` kosong, aplikasi jalan mode lokal seperti sebelumnya (tanpa login).

Cara pasang backend: lihat [backend/PANDUAN.md](backend/PANDUAN.md).
