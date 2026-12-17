# Ekstensi Sakura EPUB — Chrome harian

Ekstensi Manifest V3 ini menghubungkan **satu tab SakuraNovel yang Anda pilih** pada Chrome harian ke CLI lokal melalui Native Messaging. Tidak memerlukan remote debugging, Playwright, akses akun Google, izin cookies, atau penyalinan profil. Tidak mengubah fingerprint dan tidak menyelesaikan challenge otomatis. Cloudflare tetap bisa menolak akses.

## 1. Siapkan native host

Dari direktori root proyek (Node.js 24+, dependency sudah terpasang):

```sh
npm run extension:setup
```

Installer membangun CLI dan mendaftarkan native host untuk pengguna saat ini. Pada macOS, manifest ditulis ke:

```text
~/Library/Application Support/Google/Chrome/NativeMessagingHosts/id.sakuranovel.epub.json
```

Pada Linux: `~/.config/google-chrome/NativeMessagingHosts/id.sakuranovel.epub.json`. Default data tetap `~/.sakuranovel-epub`.

Untuk direktori data lain:

```sh
npm run extension:setup -- /path/data-privat
```

Gunakan `--data-dir /path/data-privat` yang sama pada setiap command CLI. Hanya satu konfigurasi native host aktif per pengguna; menjalankan installer dengan direktori lain mengganti konfigurasinya. Tutup job CLI sebelum mengubah konfigurasi. Setelah memindahkan proyek atau mengganti lokasi Node, jalankan installer lagi.

**Versi bridge ini mendukung macOS/Linux.** Windows membutuhkan packaging executable native host dan belum didukung installer ini. Instalasi di mesin pengguna tidak dijalankan otomatis oleh coding agent.

## 2. Pasang ekstensi

1. Buka `chrome://extensions` pada profil Chrome harian yang bisa membuka situs.
2. Aktifkan **Developer mode**.
3. Klik **Load unpacked / Muat yang belum dipaketkan**.
4. Pilih folder `ekstensi` di proyek ini.
5. Pin **Sakura EPUB — Local Bridge** agar tombolnya mudah dibuka.

`manifest.json` menyertakan public key untuk menjaga ID ekstensi tetap sama; jangan menghapus/mengubah key. Installer menghitung ID dari key ini dan membatasi native host hanya untuk ID tersebut. Tidak ada private key dalam proyek.

## 3. Uji koneksi tanpa scraping

Jalankan dari terminal:

```sh
node dist/cli.js extension-check
```

Kemudian:

1. Buka tab SakuraNovel di Chrome harian.
2. Klik ikon ekstensi, lalu **Hubungkan tab ini**.
3. Terminal seharusnya menampilkan `[OK] Native Messaging terhubung`.

Pemeriksaan hanya menguji komunikasi dan domain tab, tanpa membaca HTML atau mengakses jaringan. Setelah tes selesai, CLI memutuskan koneksi; buka kembali popup untuk status terbaru. Hubungkan lagi saat menjalankan job berikutnya.

## 4. Gunakan dengan scraper

Langsung jalankan:

```sh
node dist/cli.js plan "https://sakuranovel.id/series/a-regressors-tale-of-cultivation/" --browser extension
node dist/cli.js run "https://sakuranovel.id/series/a-regressors-tale-of-cultivation/" --browser extension
```

Setiap job: tunggu pesan `[CONNECT]`, pilih tab SakuraNovel, lalu klik **Hubungkan tab ini**. Jika diperlukan, selesaikan order review seperti adapter sebelumnya. Koneksi ini memakai pipeline audit, cache, snapshot, validasi dan EPUB yang sama. Tidak diperlukan file izin atau konfirmasi CLI tambahan.

CLI mengoperasikan tab yang dipilih dan mengganti URL-nya secara sequential. Jangan memakai tab itu untuk aktivitas lain selama job. Tab lain tidak dipilih atau dioperasikan. Snapshot hanya dibaca dari domain SakuraNovel; redirect ke domain lain menghentikan job. Saat challenge muncul, CLI mengamati DOM tab yang sama tanpa reload atau navigasi baru. Anda menyelesaikan verifikasi sendiri. Closed tab, disconnect, atau Ctrl+C menghentikan pekerjaan; cache valid sebelumnya tetap ada. Menutup CLI tidak menutup Chrome harian Anda.

Untuk ilustrasi pada CDN lain, tambahkan `--asset-host nama-cdn.example` pada command CLI. Popup menyediakan **Izin ilustrasi tambahan** untuk memberikan izin browser kepada hostname yang sama. Aset diambil tanpa cookies, redirect ditolak, MIME/ukuran diperiksa, dan konten divalidasi lagi di CLI. Gambar yang membutuhkan login/cookies atau host yang belum diberikan izin akan gagal secara eksplisit.

## Troubleshooting

- **Native host terputus:** pastikan CLI sedang menunggu koneksi; jalankan `extension:setup`, lalu reload ekstensi dan coba hubungkan lagi.
- **Specified native messaging host not found:** periksa installer dijalankan pada OS/user dan Google Chrome yang sama. Chromium/Chrome for Testing memakai lokasi host berbeda dan belum ditangani installer ini.
- **ID mismatch:** reload folder asli dengan key yang sama; jalankan installer lagi.
- **Tab ditolak:** pilih tab HTTPS `sakuranovel.id`, bukan Chrome settings atau domain lain.
- **Masih challenge:** tidak ada jaminan transport ekstensi menyelesaikan challenge. Stop bila akses ditolak; jangan reload berulang.
- **Run keluar 4:** periksa domain, redirect, penolakan situs atau host ilustrasi. Tidak ada lagi pemeriksaan file izin.

Untuk melepas native host, hapus manifest `id.sakuranovel.epub.json` dari lokasi di atas dan hapus ekstensi melalui Chrome. Hapus folder `native-host` dan file `extension-token` di data directory jika tidak dipakai lagi. Jangan membagikan token, profil, chapter cache, atau hasil EPUB privat.

## Batas pengujian

Protocol framing, autentikasi socket lokal, proses native host nyata dengan peer sintetis, disconnect/cancellation, binding tab, domain guard, dan pause/resume adapter diuji otomatis. Pengguna sudah memasang ekstensi dan mengonfirmasi `extension-check` berhasil. Pengambilan seri live belum diverifikasi.

## Update versi 0.2.0

Reload ekstensi di `chrome://extensions` setelah update, lalu hubungkan tab kembali. Versi ini memakai permission `webRequest` hanya untuk mengamati status HTTP dan `Retry-After` pada dokumen tab SakuraNovel yang terhubung. Hanya status dan Retry-After diteruskan; cookie/header lain tidak diekspor. Workflow `finish` di CLI dapat menjalankan inspeksi, smoke dan collection berurutan dalam satu koneksi. Jika diminta retry HTTP sementara, reload dibatasi budget CLI; challenge tidak di-reload otomatis.
