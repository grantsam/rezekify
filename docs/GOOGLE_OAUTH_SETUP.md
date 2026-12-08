# Panduan Pengaturan Google OAuth 2.0 (Rezekify)

Panduan ini menjelaskan langkah demi langkah untuk mengaktifkan fitur **Lanjutkan dengan Google**
pada lingkungan pengembangan lokal maupun produksi (Vercel + EC2 1-pintu).

---

## 1. Buat Kredensial di Google Cloud Console

1. Buka [Google Cloud Console](https://console.cloud.google.com/), lalu buat project baru atau pilih
   project yang sudah ada.
2. Masuk ke **APIs & Services -> OAuth consent screen**:
   - Pilih **User Type: External**, lalu klik **Create**.
   - Isi **App name**: `Rezekify`.
   - Isi **User support email** dan **Developer contact information** dengan alamat email aktif Anda.
   - Pada bagian **Scopes**, klik **Add or Remove Scopes** dan tambahkan:
     - `openid`
     - `.../auth/userinfo.email` (`email`)
     - `.../auth/userinfo.profile` (`profile`)
   - Simpan perubahan. Jika status aplikasi masih *Testing*, tambahkan email uji Anda pada daftar **Test users**
     hingga aplikasi dipublikasikan (*Publish App*).
3. Masuk ke **APIs & Services -> Credentials -> Create Credentials -> OAuth client ID**:
   - Pilih **Application type**: **Web application**.
   - Isi **Name** (misalnya `Rezekify Web`).
4. Pada **Authorized JavaScript origins**, tambahkan:
   - `http://localhost:3000`
   - `https://rezekify.vercel.app`
5. Pada **Authorized redirect URIs**, tambahkan:
   - `http://localhost:8000/api/v1/auth/google/callback` (pengembangan lokal)
   - `https://rezekify.vercel.app/api/v1/auth/google/callback` (produksi lewat proxy 1-pintu Vercel)
6. Klik **Create**, lalu salin **Client ID** dan **Client Secret**.

> **Catatan Keamanan:** Jangan pernah menyimpan **Client Secret** di kode sumber, frontend (`VITE_*`),
> atau file yang dilacak Git.

---

## 2. Mengaktifkan di Lingkungan Lokal

Tambahkan atau perbarui variabel berikut pada file `.env` di root repositori (lihat [`.env.example`](../.env.example)):

```env
FRONTEND_URL=http://localhost:3000
GOOGLE_CLIENT_ID=<client-id-anda.apps.googleusercontent.com>
GOOGLE_CLIENT_SECRET=<client-secret-anda>
GOOGLE_REDIRECT_URI=http://localhost:8000/api/v1/auth/google/callback
```

Setelah `.env` diperbarui, jalankan ulang backend agar konfigurasi baru terbaca.
Untuk Docker lokal (`docker-compose.yml`), variabel yang sama diteruskan otomatis ke container `backend`.

---

## 3. Mengaktifkan di Produksi (Vercel + AWS EC2)

Produksi menggunakan arsitektur 1-pintu: browser berkomunikasi ke `https://rezekify.vercel.app/api/*`,
lalu proxy Vercel meneruskannya ke backend EC2.

1. Buka repositori GitHub Anda: **Settings -> Secrets and variables -> Actions -> Repository secrets**.
2. Tambahkan **Repository secrets** berikut:
   - `GOOGLE_CLIENT_ID`: Client ID dari Google Cloud Console.
   - `GOOGLE_CLIENT_SECRET`: Client Secret dari Google Cloud Console.
   - *(Opsional)* `GOOGLE_REDIRECT_URI`: **tidak perlu diisi** selama `FRONTEND_ORIGIN` sudah disetel
     ke `https://rezekify.vercel.app`. Backend otomatis membentuk redirect URI menjadi
     `${FRONTEND_URL}/api/v1/auth/google/callback` dari `FRONTEND_ORIGIN`.
3. Buka tab **Actions** di GitHub, pilih workflow **`CD Deploy Backend (EC2)`**, lalu klik
   **Run workflow** (`workflow_dispatch`) pada branch `main` agar `.env` di EC2 diperbarui dan
   container backend dimulai ulang.

---

## 4. Checklist Verifikasi Cepat

- [ ] Akses `GET https://rezekify.vercel.app/api/v1/auth/providers` dan pastikan responsnya:
  ```json
  {"google_enabled":true}
  ```
- [ ] Buka `https://rezekify.vercel.app/login` (atau `http://localhost:3000/login` untuk lokal) dan
  pastikan tombol **"Lanjutkan dengan Google"** muncul serta dapat menyelesaikan alur masuk hingga
  halaman `/dashboard`.
- [ ] **Akun sudah terdaftar dengan email dan kata sandi:** Jika alamat email akun Google sama dengan
  akun Rezekify yang sudah ada dan status email dari Google terverifikasi (`email_verified=true`),
  sistem akan menautkan akun Google tersebut secara otomatis saat pertama kali masuk dengan Google.
- [ ] **Menambahkan kata sandi pada akun Google-only:** Pengguna yang mendaftar langsung melalui Google
  belum memiliki kata sandi lokal. Jika sewaktu-waktu ingin masuk memakai email dan kata sandi,
  pengguna dapat membuat kata sandi baru kapan saja melalui tautan **Lupa kata sandi?** di halaman
  `/login`.
