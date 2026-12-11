# Rezekify UX Copy Guide

Panduan resmi penulisan teks antarmuka (UX copy), pesan error API, dan balasan Bot Telegram untuk Rezekify. Seluruh perubahan copy di Web UI maupun backend wajib mengikuti standar ini.

---

## 1. Voice & Tone

Rezekify menggunakan suara *calm utilitarian fintech* dalam Bahasa Indonesia baku yang tenang, objektif, dan suportif.

- **Tenang dan objektif:** Sampaikan kondisi keuangan secara faktual tanpa panik, hiperbola, atau nada menggurui.
- **Sapaan seragam `"Anda"`:** Seluruh teks Web UI menggunakan kata ganti formal **"Anda"** secara konsisten (dilarang mencampur dengan *"kamu"* atau *"-mu"*).
- **Zero shame / zero blame:** Jangan menyalahkan pengguna saat saldo menipis, terjadi kesalahan input, atau batas anggaran terlewati. Fokus pada solusi.
- **Zero jargon:** Hindari istilah akuntansi atau teknis internal yang tidak perlu (misalnya *ledger*, *vault*, *payload*, *token subject*, *enum*). Gunakan istilah domain yang sudah dikunci di bawah.
- **Zero emojis di Web UI (`frontend/src/`):** Seluruh kode sumber frontend wajib bebas dari karakter emoji (ditegakkan otomatis oleh `ZeroEmojiAudit.test.ts`; gunakan ikon `lucide-react`).
- **Bot Telegram (`rezekify/gateway/telegram_bot.py`):** Boleh mempertahankan emoji fungsional untuk keterbacaan pesan chat (misalnya penanda status, kartu transaksi, dan pengingat tagihan).

---

## 2. Standar Ejaan (KBBI)

Gunakan ejaan Bahasa Indonesia baku sesuai KBBI secara konsisten:

| Gunakan (Baku) | Hindari |
| :--- | :--- |
| `kedaluwarsa` | `kadaluwarsa`, `expired` |
| `kata sandi` | `password` |
| `masuk` | `login`, `Masuk (Login)` |
| `daftar` | `register`, `sign up` |
| `keluar` | `logout`, `sign out` |
| `unggah` | `upload` |
| `unduh` | `download` |
| `ubah` | `edit`, `update` |
| `hapus` | `delete` |
| `ke depan` | `kedepan` |
| `penuhi` | `penuhkan` |

---

## 3. Glosarium Domain Terkunci

Istilah berikut bersifat tetap dan tidak boleh dicampur-adukkan antar konsep:

| Konsep | Istilah Resmi | Konteks & Contoh Pemakaian |
| :--- | :--- | :--- |
| Profil / autentikasi pengguna | **Akun** | Login, pendaftaran, profil pengguna, dan tautan Telegram (`Masuk ke Akun`, `Daftar Akun`, `Akun belum terhubung`). |
| Dompet / sumber dana (kas, bank, e-wallet, liabilitas) | **Rekening** | Sumber atau tujuan dana transaksi (`Multi Rekening`, `Tambah Rekening`, `Ubah Rekening`, `Rekening: Bank BCA`, `Rekening tidak ditemukan.`). Jangan gunakan kata `Akun` untuk saldo/rekening keuangan. |
| Brankas tabungan & tagihan tetap (`vault`) | **Pos Dana** | Judul navigasi Sidebar & BottomDock mobile: **Rencana Dana**; subjudul halaman: *Sisihkan uang untuk tagihan rutin dan target tabungan.*; tipe pos: **Rencana Tagihan** / **Target Tabungan**. Di kartu/modal/aksi: **Pos Dana**, **Tambah Dana** (menggantikan `Nabung`). |
| Anggaran harian aman (`daily_safe_runway`) | **Batas Aman Harian** | Metrik utama harian: `Batas Aman Harian` (menggantikan `Jatah Belanja Hari Ini`, `Jatah Aman`, `Daily Safe Runway`). Ambang peringatan: **Batas Minimum Waspada**. |
| Saldo siap pakai (`safe_to_spend`) | **Saldo Bebas Pakai** | Saldo kas bersih setelah pos dana terkunci dan kewajiban siklus. |
| Daftar seluruh mutasi (`ledger`) | **Riwayat Transaksi** | Menggantikan `Buku Besar` di seluruh navigasi, tabel, filter, dan tautan pintas. |
| Pencatat & analis AI (`copilot`) | **Asisten AI** | Menggantikan `AI Copilot` / `Copilot`. Model bawaan: `Model Bawaan Platform (Gemini 2.5 Flash)`; kunci eksternal: `Kunci API Pribadi`. |
| Aksi autentikasi | **Masuk / Daftar / Keluar / Kata Sandi** | Label tombol, judul form, dan pesan validasi (`Masuk`, `Daftar`, `Keluar`, `Lupa Kata Sandi`, `Kata sandi baru`). Jangan campur seperti `Masuk (Login)` atau `Password`. |

---

## 4. Formula Pesan Error yang Dapat Ditindaklanjuti (3 Bagian)

Setiap pesan error yang ditampilkan ke pengguna harus mengikuti struktur 3 bagian berikut (ringkas, dalam 1–2 kalimat):

```text
[Apa yang terjadi] + [Alasan aman tanpa membocorkan internal] + [Langkah berikutnya]
```

**Contoh penerapan:**
- **Sesi berakhir:** `Sesi Anda telah berakhir. Silakan masuk kembali.`
- **Nominal tidak valid:** `Nominal transaksi harus lebih besar dari 0.`
- **Saldo rekening kurang:** `Saldo rekening tidak mencukupi untuk dialokasikan ke pos dana.`
- **Format perintah Telegram salah:** `Format perintah belum sesuai. Kirim: <code>/link KODE-PAIRING</code> (ambil kode di Pengaturan -> Telegram pada Dashboard Web).`

**Larangan keras:** Jangan pernah menampilkan stack trace, nama tabel/kolom DB, tipe exception, detail kunci rahasia, atau istilah internal seperti `JWT`, `UUID`, `FIXED_BILL`, `account_id`, atau `update payload` kepada pengguna.

---

## 5. Aturan Keamanan Autentikasi (Anti-Enumerasi)

Untuk mencegah kebocoran informasi apakah sebuah email terdaftar atau tidak:

- **Gagal masuk (`POST /api/v1/auth/login`):** Selalu gunakan pesan generik yang sama baik untuk email tidak ditemukan maupun kata sandi salah:
  `"Email atau kata sandi salah. Periksa kembali lalu coba masuk lagi."`
- **Permintaan reset kata sandi (`POST /api/v1/auth/forgot-password`):** Selalu kembalikan HTTP 200 dengan pesan netral yang tidak mengonfirmasi keberadaan email:
  `"Jika email terdaftar, kode verifikasi 6-digit telah dikirim ke kotak masuk Anda."`
- **Verifikasi OTP kedaluwarsa / tidak valid:** Gunakan pesan generik pada kondisi tidak cocok/tidak ada:
  `"Kode verifikasi tidak valid atau telah kedaluwarsa."`

---

## 6. Aturan Aksi Destruktif (Konfirmasi & Label Tombol)

Setiap dialog atau konfirmasi aksi destruktif wajib:

1. **Menyebutkan objek yang terdampak** secara eksplisit (misalnya transaksi, kategori, rekening, pos dana, atau koneksi Telegram).
2. **Menjelaskan konsekuensi konkret** (apakah saldo dikembalikan, referensi di transaksi dilepas, atau perlu penautan ulang).
3. **Memberi label tombol konfirmasi secara spesifik** sesuai aksi, bukan sekadar `Ya`, `OK`, atau `Hapus`:
   - `Hapus Transaksi`
   - `Hapus Kategori`
   - `Nonaktifkan Rekening`
   - `Hapus Pos Dana`
   - `Putuskan Telegram`

---

## 7. Standar Aksesibilitas & Interaksi Antarmuka

- **Kontrol semantik:** Seluruh elemen klik interaktif wajib menggunakan `<button type="button">` atau `<a href>` (dilarang memakai `<div onClick>`), termasuk kartu fitur/faq dan label grafik interaktif.
- **Target sentuh & kontras:** Tombol/ikon interaktif wajib minimal `38px` (`min-h-[38px]` / `min-w-[38px]`); teks sekunder di atas latar terang minimal menggunakan `text-slate-600` (`#475569`, rasio >= 4,5:1).
- **Preservasi draf & pengalihan fokus:** Input teks, gambar, maupun rekaman suara di `QuickCaptureBar` dan `ChatOmniInput` wajib tetap tersimpan jika pengiriman gagal agar pengguna dapat mengirim ulang tanpa mengulang input.
