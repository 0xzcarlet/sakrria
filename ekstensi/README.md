# Sakura EPUB — Local Bridge

Ekstensi menghubungkan tab SakuraNovel di Chrome harian ke CLI lokal melalui Native Messaging. Alur scan, resume, order dan EPUB dijelaskan di [README utama](../README.md).

## Instalasi awal

Dari root proyek, setelah Node.js 24+ dan dependency terpasang:

```sh
npm run extension:setup
```

Lalu di Chrome harian:

1. Buka `chrome://extensions` dan aktifkan **Developer mode**.
2. Klik **Load unpacked / Muat yang belum dipaketkan**.
3. Pilih folder `ekstensi` proyek ini dan pin **Sakura EPUB — Local Bridge**.

Installer tersedia untuk macOS/Linux dengan Google Chrome. Native host Windows dan lokasi registrasi Chromium/Chrome for Testing belum didukung. Public key pada `manifest.json` menjaga ID ekstensi tetap sama; jangan mengubahnya.

## Hubungkan ke CLI

Untuk uji koneksi:

```sh
node dist/cli.js extension-check
```

Untuk scan sampai EPUB:

```sh
node dist/cli.js finish \
  "https://sakuranovel.id/series/a-regressors-tale-of-cultivation/" \
  --browser extension \
  -o ./output/a-regressors-tale-of-cultivation.epub
```

Setelah `[CONNECT]`, buka tab SakuraNovel yang akan dipakai, klik ikon ekstensi, lalu **Hubungkan tab ini**. Pemeriksaan koneksi selesai dan memutuskan koneksi setelah `[OK]`; hubungkan lagi untuk job berikutnya.

`finish` memindai dari prolog/awal sampai akhir. Metadata dan konten valid disimpan pada kunjungan yang sama; cache valid dilewati saat resume. Tab yang dipilih akan berganti URL selama job. Untuk alur EPUB, tab lain tidak dioperasikan. Untuk `catalog:crawl --workers N`, pool membuat tab tambahan sendiri; lihat bagian worker di bawah. Ctrl+C, **Putuskan**, atau menutup tab menghentikan job dan menyisakan cache valid; Chrome harian tidak ditutup oleh CLI.

Jika challenge muncul, selesaikan sendiri pada tab terhubung. Ekstensi tidak menyelesaikan challenge otomatis dan tidak menjamin Cloudflare menerima sesi ini.

## Direktori data dan update

Default data directory adalah `~/.sakuranovel-epub`. Untuk lokasi lain:

```sh
npm run extension:setup -- /path/data-privat
node dist/cli.js extension-check --data-dir /path/data-privat
```

Gunakan `--data-dir` yang sama pada job berikutnya. Satu konfigurasi native host aktif per pengguna; setup dengan lokasi baru mengganti konfigurasi tersebut. Hentikan job sebelum setup ulang. Jalankan setup lagi jika lokasi proyek atau executable Node berubah.

Setelah perubahan file ekstensi, klik **Reload** di `chrome://extensions` dan hubungkan tab kembali. Untuk perubahan CLI saja, cukup hentikan job, build dan mulai ulang; tidak perlu memasang ulang ekstensi.

## Permission dan ilustrasi

Permission tetap: Native Messaging, scripting, activeTab, observasi webRequest dan storage (ID tab pool pada storage.session). Host awal hanya `https://sakuranovel.id/*`. Tidak ada permission cookies atau debugger, penyalinan profil atau perubahan fingerprint.

Versi 0.2.0 mengamati status HTTP dan `Retry-After` dokumen pada tab terhubung. Header lain tidak diteruskan ke CLI. Reload untuk retry hanya diminta CLI pada HTTP sementara sesuai budget; challenge menunggu tindakan manual tanpa reload otomatis.

Aset dari semua host HTTPS publik diizinkan otomatis tanpa konfigurasi per hostname. Aset dari origin tab SakuraNovel diambil melalui isolated content script dengan credentials same-origin, sehingga sesi browser dipakai secara normal tanpa membaca atau mengekspor cookies. CDN lintas origin tetap memakai credentials omit. Semua aset memakai tanpa redirect, batas ukuran dan pemeriksaan MIME. Versi 0.3.2 memerlukan reload ekstensi setelah update. Antrean assign/release/cancel/reset sekarang terpisah per worker, sehingga tab lambat tidak menahan kontrol worker lain.

## Worker katalog

`catalog:crawl --workers N` memakai satu koneksi Native Messaging dan N tab; jumlah maksimal berasal dari `CATALOG_MAX_WORKERS` di CLI, bukan konstanta ekstensi. Hubungkan satu tab, sisanya dibuat background otomatis. Setiap tab punya antrean, informasi HTTP dan lease job sendiri. Request tiap tab dapat berjalan bersamaan; CLI memakai jeda per worker dan `CATALOG_MAX_CONCURRENT_REQUESTS` untuk batas request aktif. Pesan/hasil menyertakan worker, job dan versi lease sehingga respons tidak tertukar. Capability `worker-pool-v1` diperlukan untuk paralel; ekstensi lama masih dapat memakai satu worker.

Popup menampilkan status worker dan tombol membuka tab challenge. CLI menghentikan request baru seluruh pool saat verifikasi; pengguna menyelesaikannya manual. Menutup tab worker memicu penggantian terbatas; memutus Native Messaging mem-pause run. Tab buatan pool ditutup saat selesai/disconnect; tab awal pengguna tetap terbuka. ID tab buatan pool disimpan di storage.session untuk pembersihan saat menghubungkan ulang setelah service worker restart.

Konfigurasi, migrasi, resume, status dan contoh satu command untuk lima worker ada di [README utama](../README.md#menjalankan-beberapa-worker-chrome).

## Troubleshooting

| Masalah                           | Tindakan                                                                       |
| --------------------------------- | ------------------------------------------------------------------------------ |
| Native host tidak ditemukan       | Jalankan `npm run extension:setup` dari root proyek, reload ekstensi           |
| Native host terputus              | Pastikan CLI sedang menunggu `[CONNECT]`, lalu hubungkan lagi                  |
| ID mismatch                       | Load folder dengan public key asli; setup ulang host                           |
| Tab ditolak                       | Pilih tab HTTPS `sakuranovel.id`, bukan halaman settings/domain lain           |
| File izin diminta                 | Build dan mulai ulang CLI terbaru; versi sekarang tidak memakai access-records |
| Masih challenge                   | Periksa halaman dan selesaikan manual; hentikan bila situs menolak             |
| Host ilustrasi ditolak            | Reload extension terbaru dan aktifkan akses situs HTTPS di Chrome                 |
| Proses terlihat memakai alur lama | Ctrl+C, `npm run build`, jalankan ulang command yang sama tanpa `--refresh`    |

Lokasi manifest native host:

- macOS: `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/id.sakuranovel.epub.json`
- Linux: `~/.config/google-chrome/NativeMessagingHosts/id.sakuranovel.epub.json`

Untuk uninstall, hapus ekstensi dari Chrome serta manifest host di atas. Folder `native-host` dan file `extension-token` dalam data directory dapat dihapus setelah tidak dipakai. Jangan membagikan token, profil atau cache pribadi.

Aset gambar dari semua host HTTPS publik kini diizinkan otomatis tanpa `--asset-host` atau pemberian izin per hostname. Setelah update ke extension 0.3.2, reload extension di `chrome://extensions` dan izinkan akses situs HTTPS bila Chrome meminta. Navigasi novel tetap memakai SakuraNovel.
