# Protokol Uji Akurasi Ulang Rezekify

Tujuan: menggantikan angka akurasi CD-5 yang tidak punya bukti eksekusi dengan hasil uji yang bisa ditelusur dari data mentah sampai angka di artikel. Protokol ditulis sebelum pengujian, dataset dan kunci jawaban dikunci sebelum sistem dijalankan.

## Prinsip

- Dataset, kunci jawaban, dan kriteria lulus ditetapkan dan disimpan sebelum satu sampel pun dikirim ke sistem.
- Setiap sampel menghasilkan satu baris log mentah yang tidak diubah sesudahnya. Angka akurasi dihitung dari log itu oleh script, bukan diketik manual.
- Konfigurasi yang diuji dicatat persis: commit kode, URL instance, provider dan model AI, versi prompt bila terlihat, tanggal dan jam, serta akun uji yang dipakai.
- Kegagalan dihitung apa adanya, termasuk timeout, error HTTP, nominal salah, dan transaksi yang ter-commit dengan nilai keliru. Tidak ada sampel yang dibuang sesudah hasil terlihat.
- Akun uji khusus dipakai karena ekstraksi AI auto-commit. Akun produksi dan data keuangan asli tidak disentuh.

## Dataset

Ukuran minimum mengikuti rencana CD-2 supaya hasilnya sebanding dengan klaim lama, boleh diperbesar bila waktu dan kuota API cukup.

- Teks, 30 kalimat transaksi Bahasa Indonesia, mencakup nominal polos, singkatan informal seperti 45rb dan 2 jt, pemisah ribuan, nominal tanpa kata mata uang, dan kalimat dengan dua angka di mana hanya satu yang nominal transaksi.
- Struk, 30 foto struk, campuran cetak termal dan tangkapan layar pembayaran digital, kualitas baik dan kurang, termasuk struk dengan subtotal, pajak, diskon, dan kembalian supaya jelas angka mana yang harus diambil sebagai total.
- Suara, 20 rekaman, penutur dan kondisi rekaman dicatat, nominal diucapkan dalam variasi wajar, termasuk singkatan lisan.

Setiap sampel diberi ID, misalnya TXT-01, RCP-01, VOI-01, dan kunci jawaban berisi nominal total yang benar, serta field sekunder bila dinilai: jenis transaksi, kategori, merchant atau keterangan, dan tanggal.

Sumber sampel dicatat per ID. Struk asli dianonimkan dari nama, nomor telepon, dan nomor pembayaran sebelum dipakai. Struk sintetis diberi label sintetis dan tidak dicampur diam diam dengan struk asli.

## Eksekusi

- Jalankan lewat endpoint yang sama dengan pengguna: /ai-chat untuk teks, /ai-receipt untuk struk, /ai-voice untuk suara. Catat permukaan aksesnya, aplikasi web atau bot Telegram, dan jangan mencampur keduanya dalam satu angka.
- Beri jeda antar permintaan mengikuti batas laju sistem supaya hasil tidak bias penolakan HTTP 429, dan catat jeda yang dipakai.
- Satu sampel satu kali kirim. Pengulangan hanya bila kegagalan infrastruktur tercatat, dan kedua percobaan tetap masuk log.
- Script pengirim menyimpan untuk tiap sampel: ID, waktu kirim, status HTTP, durasi respons, respons mentah sistem, nominal hasil ekstraksi, ID transaksi yang ter-commit bila ada, dan penilaian otomatis terhadap kunci jawaban.

## Penilaian

- Metrik utama: ketepatan nominal, nominal hasil ekstraksi sama persis dengan kunci jawaban. Dilaporkan sebagai pecahan dan persen per modalitas, misalnya 27 dari 30.
- Metrik sekunder: ketepatan jenis transaksi, kategori, dan merchant, masing masing dengan penyebutnya sendiri.
- Latensi: median dan persentase selesai dalam 10 detik, dihitung dari log durasi.
- Taksonomi kegagalan: nominal salah baca, angka lain yang diambil sebagai total, singkatan salah tafsir, field hilang, timeout, error provider, dan transaksi ter-commit keliru. Setiap kegagalan diberi satu kategori dan contoh ID-nya disebut di artikel atau lampiran kerja.

## Variabel model

Model AI diperlakukan sebagai variabel eksperimen, bukan detail latar. Akurasi yang dilaporkan selalu melekat pada pasangan sistem dan model yang menjawab.

- Variabel bebas: provider dan model per modalitas, dicatat terpisah untuk teks, vision struk, dan transkripsi suara. Satu konfigurasi model adalah satu kondisi uji.
- Variabel terkendali: dataset dan kunci jawaban yang sama, prompt dan skema ekstraksi yang sama, commit kode yang sama, endpoint dan permukaan akses yang sama, serta jeda rate limit yang sama untuk semua kondisi.
- Parameter model yang terlihat dicatat apa adanya: nama model persis seperti yang dikembalikan provider, versi atau tanggal rilis model bila provider menyediakannya, temperature dan parameter sampling lain bila diatur sistem, batas token keluaran, serta jalur kuncinya, BYOK akun uji atau shared provider.
- Model yang benar benar menjawab dicatat per sampel dari respons atau log sistem, bukan diasumsikan dari konfigurasi. Bila rotasi atau fallback mengganti model di tengah pengujian, sampel itu ditandai model aktualnya dan tidak dicampur diam diam ke angka model utama.
- Bila lebih dari satu model dibandingkan, dataset yang sama dijalankan penuh untuk tiap model, urutan kondisi dicatat, dan hasil dilaporkan per model dengan penyebut yang sama. Perbandingan antar model hanya diklaim bila selisihnya cukup besar terhadap ukuran sampel, selisih satu atau dua sampel dari 30 tidak dinyatakan sebagai keunggulan.
- Biaya dan kuota per kondisi dicatat: jumlah permintaan, token masuk dan keluar bila provider melaporkannya, dan status kunci yang dipakai, supaya hasil bisa direproduksi dengan biaya yang diketahui.
- Latensi dilaporkan per model, karena model yang lebih akurat tetapi jauh lebih lambat adalah trade-off yang harus terlihat di artikel.

Kolom log tambahan per sampel: provider, model terkonfigurasi, model aktual yang menjawab, jalur kunci, token masuk, token keluar, dan penanda fallback bila terjadi.

## Artefak yang disimpan

- dataset/ berisi berkas sampel dan kunci jawaban dalam CSV.
- accuracy-log.csv atau .jsonl berisi log mentah per sampel.
- accuracy-summary.md berisi konfigurasi uji, hasil per modalitas, taksonomi kegagalan, dan perintah persis untuk menjalankan ulang.
- Script pengirim dan script penghitung disimpan bersama log, supaya angka di artikel bisa dihitung ulang dari log oleh siapa pun.

## Yang dibutuhkan sebelum mulai

- Instance yang akan diuji: URL staging yang hidup, atau menjalankan stack lokal dari commit yang dinamai.
- Akun uji khusus di instance itu.
- Kunci API provider yang ter-wire untuk teks, vision, dan suara, lewat BYOK akun uji atau shared provider yang memang aktif. Model yang menjawab harus bisa dicatat, karena akurasi adalah sifat pasangan sistem dan model, bukan sistem saja.
- Sampel struk dan rekaman suara, atau persetujuan membuat dataset sintetis berlabel.

## Kondisi uji pertama

Ditetapkan user 11 Desember 2026. Instance staging https://rezekify.vercel.app, health check terverifikasi hidup pada hari yang sama. Akun uji khusus sudah dibuat user. Pemilihan model di aplikasi belum tersedia, model yang terpasang adalah nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free, jadi kondisi uji pertama adalah satu model omni itu untuk modalitas yang didukungnya. Dataset struk memakai CORD v2, dataset struk Indonesia berlisensi CC BY 4.0 dengan ground truth total_price, diambil dari split test dengan aturan seleksi yang dicatat sebelum pengunduhan.

Perubahan kondisi uji 11 Desember 2026 malam: user membuat BYOK sendiri memakai Muse Ember 1.1 dan menginstruksikan pengujian dilanjutkan memakai konfigurasi itu, menggantikan nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free. Nama model persis dan providernya diverifikasi dari halaman pengaturan akun uji sebelum sampel pertama dikirim, dan model aktual per sampel tetap dicatat dari respons atau log.

Keputusan 11 Desember 2026 18:49 WIB: opsi pipeline lengkap disetujui user. Pilot dua kali membuktikan model tidak mengisi akun sumber sendiri walau hanya ada satu akun Tunai saldo Rp10.000.000, ekstraksi berhenti di klarifikasi dan tidak ter-commit. Dataset versi 2 dikunci sebelum eksekusi di dataset-v2/: teks ditambah ", pakai tunai", suara diregenerasi gTTS dengan akhiran "pakai tunai" tanpa field message teks, struk dikirim dengan message "pakai tunai". Kunci jawaban nominal tidak berubah. Riwayat chat dibersihkan sebelum tiap sampel. Temuan pilot dilaporkan sebagai keterbatasan: input tanpa akun sumber berhenti di klarifikasi 2 dari 2 percobaan.

Hasil eksekusi pertama 11 Desember 2026 19:12-19:35 WIB, log accuracy-log.jsonl 80 baris, dihitung analyze_accuracy.py dari respons mentah: struk 29/30 nominal benar dan ter-commit, RCP-27 gagal infrastruktur RemoteDisconnected tanpa respons; teks 29/30 nominal benar, 28/30 ter-commit, TXT-21 disalahartikan sebagai simulasi pembelian sehingga tidak dicatat, TXT-03 ekstraksi benar tetapi penyimpanan transaksi gagal di sistem; suara 0/20 semua gagal identik HTTP 402 dari endpoint AI kustom BYOK open router model meta/muse-ember-1.1:free dengan transkripsi kosong, yaitu kegagalan konfigurasi jalur transkripsi, bukan akurasi ekstraksi. Keputusan user 19:38 WIB: perbaiki jalur transkripsi lalu uji ulang 20 sampel suara sebagai kondisi tercatat, kegagalan 402 tetap dilaporkan. RCP-27 boleh diulang satu kali sebagai kegagalan infrastruktur tercatat.
