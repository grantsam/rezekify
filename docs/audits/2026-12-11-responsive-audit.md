# Audit Responsif Modal & Halaman — 2026-12-11

Konteks: bilah tab modal "Pengaturan Akun & Sistem" terpotong vertikal di viewport
pendek / saat keyboard virtual terbuka. Audit ini memeriksa apakah pola akar yang
sama (anak flex-column dengan `overflow-hidden` sehingga `min-height` efektif 0 dan
ikut menyusut) muncul di modal dan halaman lain.

## Metode

- Komponen asli di-render lewat harness Vite sementara (di luar `src/`, tidak
  ter-commit) dengan API di-mock di level network (Playwright route interception).
- Matriks modal Pengaturan (sebelum/sesudah fix): 390x844, 375x667, 844x390
  (landscape), 360x640, 768x1024, 1440x900, 390x500; masing-masing normal dan
  "keyboard" (tinggi viewport dikurangi 300px). Tinggi container tab diukur dengan
  `getBoundingClientRect()` dan screenshot diperiksa visual.
- Matriks audit (128 kombinasi): 12 modal + Landing, Auth, Dashboard, Admin pada
  390x844, 390x544 (keyboard), 844x390, 360x640, 768x1024, 1440x900 (dark) serta
  390x844 dan 1440x900 (light). Pemeriksaan: horizontal overflow, dialog keluar
  viewport, container `overflow-hidden` yang runtuh, touch target < 38px, error JS,
  plus inspeksi visual contact sheet dan screenshot terpilih. Tab Kunci AI dan
  Siklus pada modal Pengaturan juga dibuka pada 390x544 dan 844x390.
- Audit pola kode: pencarian `overflow-hidden` di `frontend/src/components/**` dan
  `frontend/src/pages/**`.

## Akar masalah terbukti (modal Pengaturan)

`ModalBody` HeroUI adalah flex column dengan scroll internal. Container tab adalah
anak langsungnya dengan `overflow-hidden` dan `flex-shrink: 1` (default), sehingga
saat tinggi menyempit container ikut menyusut dan memotong tombol 38px di dalamnya.
Konten tab tidak runtuh karena `overflow` terlihat membuat `min-height` otomatis
sebesar konten.

Pengukuran tinggi container tab sebelum -> sesudah fix (`shrink-0`):

| Viewport | Sebelum | Sesudah |
| --- | ---: | ---: |
| 390x844 | 52px | 52px |
| 390x544 (keyboard) | 14px | 52px |
| 375x667 | 52px | 52px |
| 375x367 (keyboard) | 14px | 52px |
| 844x390 (landscape) | 14px | 62px |
| 360x640 | 52px | 52px |
| 360x340 (keyboard) | 14px | 52px |
| 768x1024 / 768x724 | 62px | 62px |
| 1440x900 | 62px | 62px |
| 1440x600 (keyboard) | 47px | 62px |
| 390x500 | 14px | 52px |

Fix: `shrink-0` pada container tab dan banner feedback di `SettingsModal.tsx`
(2 kelas). Setelah fix hanya area konten yang scroll; header, tombol silang, dan
footer tetap terlihat pada seluruh matriks. Pada tinggi ekstrem hasil pengurangan
keyboard 300px dari landscape (844x90) dan 390x200, area scroll modal memang sangat
sempit (clientHeight body 32px) sehingga tab berada di area scroll, tetapi tidak
lagi runtuh/terpotong permanen; skenario itu tidak realistis untuk keyboard fisik.

## Hasil audit per modal/halaman

Severity: P0 = fungsi utama tidak terpakai, P1 = konten terpotong/runtuh,
P2 = penyimpangan kecil dari konstitusi proyek, OK = tidak ditemukan gejala.

| Modal/Halaman | Viewport diperiksa | Gejala | Akar | Severity |
| --- | --- | --- | --- | --- |
| SettingsModal (3 tab) | matriks penuh + keyboard | Tab bar runtuh 52/62px -> 14px sebelum fix; utuh sesudah fix di semua tab | Anak flex `overflow-hidden` tanpa `shrink-0` | P1, **diperbaiki** |
| ProfileModal | 8 kombinasi audit | Tidak ada; konten scroll, footer terlihat | - | OK |
| AccountModal | 8 kombinasi audit | Tidak ada; grid tipe rekening utuh | - | OK |
| VaultModal | 8 kombinasi audit | Tidak ada | - | OK |
| DepositVaultModal | 8 kombinasi audit | Tidak ada; kartu proyeksi utuh | - | OK |
| PayBillModal | 8 kombinasi audit | Tidak ada | - | OK |
| ManualTransactionModal | 8 kombinasi audit | Radiogroup tipe transaksi utuh di viewport pendek | Radiogroup `overflow-hidden` berada di dalam wrapper block `space-y-4`, bukan anak langsung flex column, sehingga tidak menyusut | OK |
| CategoryManagerModal | 8 kombinasi audit | Toggle Pengeluaran/Pemasukan utuh | Sama seperti di atas (bukan anak langsung flex column yang menyempit) | OK |
| LumpSumAllocationModal | 8 kombinasi audit | Tidak ada | - | OK |
| SimulatePurchaseModal | 8 kombinasi audit | Tidak ada | - | OK |
| ProviderModal (admin) | 8 kombinasi audit | Tidak ada; toggle protokol utuh | - | OK |
| DiscoverModelsModal (admin) | 8 kombinasi audit | Layout utuh; banner error tampil karena bentuk mock endpoint discover tidak lengkap di harness, bukan bug UI | Keterbatasan harness | OK (terbatas) |
| Landing | 8 kombinasi audit | Tidak ada horizontal overflow; hero utuh. Link nav desktop tinggi 20px | Touch target nav desktop di bawah 38px (konteks mouse) | P2 backlog |
| Auth | 8 kombinasi audit | Tab Masuk/Daftar utuh di viewport pendek | Tab `overflow-hidden` berada di dalam wrapper block, halaman scroll normal | OK |
| Dashboard (Ringkasan) | 8 kombinasi audit | Shell, sidebar/bottom dock utuh, tanpa horizontal overflow; konten tampil sebagai state error karena bentuk mock ringkasan tidak lengkap | Keterbatasan harness (tanpa backend/auth asli) | OK (terbatas) |
| Admin (tab Provider) | 8 kombinasi audit | Tab admin menumpuk vertikal di mobile dan utuh; tanpa horizontal overflow | - | OK |
| Semua modal | >= 768px | Tombol silang 36px (slot `closeButton` `sm:min-h-[36px]`) | Di bawah ambang touch target 38px pada breakpoint desktop | P2 backlog |

Catatan pengukuran: heuristik DOM menandai elemen 1px di semua modal; itu elemen
tersembunyi aksesibilitas (sr-only/dismiss) dari HeroUI, bukan container runtuh.
Tidak ditemukan horizontal overflow, dialog keluar viewport, atau error JS pada
128 kombinasi audit.

## Diperbaiki vs backlog

- Diperbaiki (akar sama, P1): container tab + banner feedback `SettingsModal`
  diberi `shrink-0`, disertai test regresi `SettingsModalTabs.test.tsx`.
- Backlog (tidak diubah dalam tugas ini):
  1. Tombol silang modal 36px pada breakpoint `sm` ke atas; naikkan ke >= 38px
     bila konstitusi touch target diberlakukan juga untuk desktop.
  2. Link navigasi Landing desktop tinggi 20px; perbesar area klik bila dianggap
     perlu untuk perangkat sentuh lebar (tablet landscape memakai nav desktop).
  3. Verifikasi Dashboard dengan data asli (ringkasan, Chat AI) dan
     DiscoverModelsModal dengan respons discover asli; harness mock belum
     membuktikan kedua state terisi data.
  4. Tab Kuota dan Monitor pada Admin belum dibuka satu per satu; yang terverifikasi
     visual adalah tab Provider dan shell halamannya.

## Keterbatasan

- Keyboard virtual diemulasi dengan mengurangi tinggi viewport 300px, bukan
  keyboard iOS/Android asli; `visualViewport` asli dan safe-area perangkat fisik
  belum terverifikasi.
- Dashboard dan DiscoverModelsModal di-render dengan mock network yang bentuknya
  belum lengkap sehingga state terisi data belum terbukti; temuan layout shell-nya
  tetap valid, isi datanya tidak diklaim.
- Kontras warna tidak diukur dengan alat; hanya inspeksi visual dark/light.
- Backend tidak disentuh dalam tugas ini.
