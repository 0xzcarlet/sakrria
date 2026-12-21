# sakuranovel-epub

CLI lokal untuk mengumpulkan seri SakuraNovel menjadi **satu EPUB 3**, dengan audit urutan, ilustrasi offline, checkpoint dan resume. Modul katalog juga menyimpan metadata dan isi chapter ke PostgreSQL dengan cover novel WebP. Teks mengikuti sumber; tidak ada translasi atau ringkasan.

Panduan ekstensi: [ekstensi/README.md](ekstensi/README.md). Spesifikasi: [PRD-sakuranovel-epub.md](PRD-sakuranovel-epub.md).

## Instalasi

Gunakan Node.js 24+. Untuk Chrome harian melalui ekstensi, native host mendukung macOS/Linux.

```sh
npm ci
npm run build
npm run extension:setup
```

Buka `chrome://extensions`, aktifkan **Developer mode**, klik **Load unpacked**, lalu pilih folder `ekstensi` dari proyek ini. Lihat [panduan ekstensi](ekstensi/README.md) untuk pengaturan direktori data dan troubleshooting.

Installer native host cukup dijalankan saat pemasangan awal atau setelah lokasi proyek/Node berubah. Untuk penggunaan sehari-hari, langsung jalankan command di bawah.

## Mulai scan sampai EPUB

Dari direktori root proyek:

```sh
node dist/cli.js finish \
  "https://sakuranovel.id/series/a-regressors-tale-of-cultivation/" \
  --browser extension \
  -o ./output/a-regressors-tale-of-cultivation.epub
```

Saat terminal menampilkan `[CONNECT]`, buka tab seri di Chrome, klik ikon **Sakura EPUB**, lalu **Hubungkan tab ini**. CLI mengoperasikan tab itu; gunakan tab lain untuk aktivitas lain.

`finish` menjalankan alur berikut:

1. Membaca inventory seri atau melanjutkan snapshot yang tersimpan.
2. Jika order belum verified, memindai seluruh kandidat urutan baca dari prolog/awal sampai akhir, tanpa mendahulukan sampel tengah/akhir.
3. Memvalidasi metadata dan konten, lalu menyimpan evidence serta cache dalam kunjungan yang sama.
4. Memverifikasi konflik menggunakan canonical URL dan navigasi next/prev. Bukti yang tidak cukup menghentikan proses untuk review.
5. Memeriksa seluruh cache, duplikasi isi, aset, urutan dan inventory akhir, kemudian membuat satu EPUB.

Pada seri dengan prolog 0, prolog tetap disertakan sebelum chapter 1. Log `[SCAN] n/total` menunjukkan posisi inventory, bukan penggantian nomor chapter. Label asli, nomor ganda dan side story tetap dipertahankan. Sesudah scan, build memakai cache; browser dapat kembali ke halaman seri untuk pemeriksaan inventory akhir.

Tidak diperlukan file izin atau `access-records`. Challenge tetap diselesaikan manual pada Chrome; CLI menunggu tanpa reload/navigasi baru. Tidak ada solver, perubahan fingerprint atau ekspor cookies.

## Berhenti, lanjutkan dan update

- **Berhenti:** tekan Ctrl+C. Cache valid terakhir tetap tersimpan.
- **Lanjutkan:** jalankan command yang sama dan hubungkan tab kembali. Cache valid dilewati; sisa chapter diproses dalam urutan baca.
- **Output sudah ada:** pilih nama lain atau tambahkan `--overwrite`. File lama diganti hanya setelah kandidat baru valid.
- **Snapshot baru:** gunakan `--refresh` hanya jika sengaja ingin mengambil ulang. Jangan memakainya untuk resume biasa.
- **Update kode CLI:** hentikan job, jalankan `npm run build`, kemudian mulai ulang command yang sama. Proses yang sudah berjalan tetap memakai kode lama.
- **Update ekstensi:** reload di `chrome://extensions` jika file ekstensi berubah, lalu hubungkan tab lagi. Perubahan CLI saja tidak memerlukan reload ekstensi.

## Command

| Command               | Fungsi                                                                                           |
| --------------------- | ------------------------------------------------------------------------------------------------ |
| `finish <url>`        | Scan berurutan, verifikasi order, kumpulkan dan buat EPUB                                        |
| `plan <url>`          | Discovery dan audit daftar; tidak mengumpulkan isi chapter                                       |
| `inspect-order <url>` | Inspeksi metadata seluruh daftar dalam urutan kandidat; simpan evidence dan review bila terbukti |
| `run <url>`           | Kumpulkan/build dari order yang sudah valid; gunakan `--review` jika diperlukan                  |
| `status <url>`        | Periksa snapshot dan cache lokal tanpa jaringan                                                  |
| `build <url>`         | Bangun ulang EPUB offline dari cache valid                                                       |
| `import <manifest>`   | Bangun EPUB dari HTML/XHTML lokal                                                                |
| `extension-check`     | Uji koneksi Native Messaging tanpa membaca konten                                                |

Gunakan `node dist/cli.js <command> --help` untuk opsi. `npm link` opsional jika ingin memakai binary `sakuranovel-epub` langsung.

| Opsi                      | Keterangan                                                               |
| ------------------------- | ------------------------------------------------------------------------ |
| `--browser extension`     | Chrome harian melalui ekstensi; default CLI adalah `playwright`          |
| `--data-dir <dir>`        | Default `~/.sakuranovel-epub`; harus sama dengan konfigurasi native host |
| `-o, --output <path>`     | File `.epub`; default `./output/<judul>.epub`                            |
| `--review <file>`         | Keputusan order untuk fingerprint inventory dan audit yang cocok         |
| `--delay-ms <n>`          | Jeda minimum 3000 ms antar navigasi/permintaan terkontrol                |
| `--asset-host <hostname>` | Host CDN ilustrasi tambahan; dapat diulang                               |
| `--epubcheck <jar>`       | Jalankan EPUBCheck sebelum publish; juga membaca `EPUBCHECK_JAR`         |
| `--refresh`               | Snapshot baru, ambil ulang chapter                                       |
| `--overwrite`             | Ganti output lama secara atomik setelah validasi                         |

Untuk adapter Playwright, jalankan `npm run browser:install` terlebih dahulu. Adapter ini membuka browser terlihat dengan profil terpisah. `npm run browser:manual` hanya membuka browser biasa; tidak menghubungkannya ke scraper.

## Ilustrasi dan EPUBCheck

Aset dari semua host HTTPS publik diizinkan otomatis; tidak perlu konfigurasi CDN per hostname. Gambar isi wajib tersedia dan valid; kegagalan menghentikan job. Cover opsional dan dapat dihilangkan dengan warning. Tidak ada gambar remote dalam EPUB.

Jika Java 11+ dan [EPUBCheck resmi](https://github.com/w3c/epubcheck/releases) sudah tersedia, tambahkan:

```sh
--epubcheck /path/epubcheck.jar
```

Ganti path dengan lokasi jar yang sebenarnya. Validator internal selalu memeriksa ZIP, XML, aset, referensi dan urutan TOC/spine. Dengan opsi tersebut, checker eksternal juga dijalankan sebelum publish menggunakan `--failonwarnings`. Laporan disimpan di direktori data seri.

## Order review dan kelengkapan

Nomor chapter bukan primary key. ID berasal dari URL kanonik; label mentah dan semua kandidat nomor dipertahankan. Query bermakna tidak dibuang, sedangkan fragment dan tracking yang dikenal dinormalisasi.

Review v2 diikat ke fingerprint inventory dan audit. Semua ID harus tercakup tepat sekali pada `orderedIds` atau `exclusions`, dan setiap konflik membutuhkan evidence. Exclusion hanya untuk duplikat/entri irrelevant yang sudah terkonfirmasi. Review lama atau tidak cocok ditolak.

`finish` dapat membuat review ketika canonical dan next/prev membuktikan urutan kandidat. Jika buktinya tidak cukup, periksa `order-audit.json`, `order-evidence.json`, dan `order-review.json` di direktori seri. Gunakan review yang sudah diperbaiki melalui `--review <file>`.

Diskontinuitas label dapat diselesaikan sebagai `numbering_only` bila buktinya mendukung. Gap sumber yang benar-benar dikonfirmasi dicatat di `acceptedSourceGaps` dan menghasilkan `*-source-incomplete.epub` dengan catatan pada halaman awal. Download gagal atau konflik unresolved tidak menghasilkan EPUB. Kelengkapan terhadap inventory tersedia tidak menjamin upstream/karya asli lengkap.

## Data dan troubleshooting

Data privat disimpan di `~/.sakuranovel-epub`:

```text
native-host/                 # launcher Native Messaging
extension-token              # token koneksi lokal
series/<seriesId>/
  manifest.json
  checkpoint.json
  inspection/                # evidence per chapter
  chapters/                  # konten valid per ID
  assets/
  order-audit.json
  order-evidence.json
  order-review.json
  diagnostics/
  report.json
  epubcheck-report.json      # jika EPUBCheck dijalankan
```

Hanya satu job boleh memakai data directory yang sama. Lock dengan PID yang terbukti mati dapat dipulihkan otomatis. Jangan menghapus lock aktif atau membagikan token, cache dan profil browser. File dibuat privat jika OS mendukung.

| Gejala                               | Tindakan                                                                 |
| ------------------------------------ | ------------------------------------------------------------------------ |
| Menunggu `[CONNECT]`                 | Buka popup ekstensi pada tab SakuraNovel dan hubungkan                   |
| Native host terputus/tidak ditemukan | Ikuti troubleshooting di panduan ekstensi                                |
| Parser gagal                         | Baca alasan dan file JSON di `diagnostics/` yang ditampilkan terminal    |
| Review diperlukan / exit 3           | Periksa evidence dan review; jangan menghapus konflik agar proses lanjut |
| Host ilustrasi ditolak               | Reload extension terbaru dan aktifkan akses situs HTTPS di Chrome                        |
| Tab ditutup / koneksi putus          | Mulai ulang command yang sama dan hubungkan lagi                         |
| Inventory berubah                    | Tinjau perubahan sebelum membuat snapshot baru; versi tidak dicampur     |
| EPUBCheck gagal                      | Periksa `epubcheck-report.json`; output lama tetap aman                  |

Diagnostik parser berisi hitungan selector, heading metadata, contoh link tanpa query dan struktur DOM. Narasi chapter, isi script/form dan cookies tidak disimpan di laporan tersebut. Browser menunggu render DOM normal hingga 15 detik sebelum melaporkan kegagalan; challenge menunggu tindakan manual.

Exit code: `0` sukses, `1` error internal/jaringan akhir, `2` input/config, `3` perlu review, `4` akses/domain ditolak, `5` validasi EPUB/cache gagal, `130` interupsi.

## Penggunaan offline

```sh
node dist/cli.js import examples/manifest-local.json \
  --data-dir ./.sakuranovel-epub -o ./output/contoh.epub
```

Contoh manifest:

```json
{
  "version": 1,
  "id": "buku-saya",
  "title": "Buku Saya",
  "author": "Penulis",
  "language": "id",
  "chapters": [
    { "id": "prolog", "label": "Chapter 0", "file": "prolog.html" },
    { "id": "bab1", "label": "Chapter 1", "file": "bab1.xhtml", "selector": "article" }
  ]
}
```

`author`, `cover`, dan metadata `rights` opsional. Default selector isi `#chapter-content`; selector harus menunjuk satu kontainer utuh. File, gambar dan symlink harus berada dalam direktori manifest. Importer tidak mengakses jaringan. Gabungkan bagian chapter yang dipaginasi sebelum import.

## Katalog PostgreSQL: mulai langsung

Konfigurasi tersedia di [.env.example](.env.example); simpan sebagai `.env` pada direktori proyek jika belum ada. CLI membaca `.env` otomatis, sedangkan environment yang sudah diekspor memiliki prioritas. Desain tabel dan tipe data ada di [docs/database-design.md](docs/database-design.md).

Untuk database lokal, nyalakan Docker Desktop/OrbStack lalu:

```sh
docker compose up -d postgres
npm run build
npm run db:check
npm run db:migrate
```

Compose menyediakan PostgreSQL 18 pada `127.0.0.1:5432`, database/user `sakuranovel`, password pengembangan `sakuranovel_dev`, dan volume persisten. `.env.example` sudah cocok dengan konfigurasi ini. Jika port tersebut dipakai PostgreSQL lain, sesuaikan port Compose dan DATABASE_URL. Schema hanya dipasang melalui `db:migrate`, bukan otomatis ketika scraping. Jangan mengubah file migrasi yang sudah terpasang; tambahkan migrasi berikutnya.

| Konfigurasi           | Fungsi                                                                                           |
| --------------------- | ------------------------------------------------------------------------------------------------ |
| `DATABASE_URL`        | Koneksi `postgresql://user:password@host:port/database`; percent-encode karakter khusus password |
| `DATABASE_SSL`        | `disable` untuk lokal; `verify-full` untuk server TLS dengan verifikasi sertifikat               |
| `DATABASE_SSL_CA`     | Path CA tambahan jika diperlukan server TLS                                                      |
| `PGPOOL_MAX`          | Integer positif, default 4; untuk paralel minimal jumlah worker + 2                                                                      |
| `CATALOG_MAX_WORKERS` | Batas `--workers`, integer positif; default 1 bila env belum diisi |
| `CATALOG_MAX_CONCURRENT_REQUESTS` | Batas request aktif bersamaan; default mengikuti jumlah `--workers` |
| `CATALOG_STORAGE_DIR` | Root file WebP; default `./.sakuranovel-epub/catalog`, dapat diubah lewat `--storage-dir`        |

Jika memakai PostgreSQL yang sudah tersedia, cukup isi DATABASE_URL dengan database yang telah dibuat. Jangan gabungkan parameter SSL pada URL dengan DATABASE_SSL; konfigurasi memakai satu sumber pengaturan TLS. File `.env` diabaikan Git. Untuk mencadangkan katalog, simpan database **dan** direktori WebP.

### Satu database untuk beberapa situs novel

Katalog memakai satu database dengan tabel `sources`. Setiap novel, genre dan tag memiliki `source_id`; chapter mengikuti sumber dari novel induknya. Unique slug novel dan primary key taxonomy berlaku **per situs**, sehingga dua situs boleh mempunyai slug/judul/genre yang sama tanpa menimpa data masing-masing. Foreign key gabungan mencegah genre/tag suatu situs dipasangkan ke novel situs lain. Novel yang sama di dua situs tetap dua listing; belum ada penggabungan karya lintas situs.

Migrasi `002_sources.sql` menambahkan sumber SakuraNovel dan mengisi source_id pada data lama, tanpa mengganti ID, menghapus isi atau mengunduh ulang chapter. Untuk proyek yang sudah dipakai, jalankan `npm run build` lalu `npm run db:migrate` sebelum scraping berikutnya. Migrasi 001 tetap utuh. Nama database boleh tetap `sakuranovel`; nama tersebut tidak membatasi situs yang dapat ditampung. `.env` dan database pengguna tidak diganti otomatis.

Untuk menambahkan situs berikutnya, implementasikan adapter `CatalogSource` yang menghasilkan snapshot dengan `source: { id, name, base_url }`, metadata, inventory dan isi chapter. Service sinkronisasi, repository PostgreSQL dan WebP tetap dipakai bersama. URL novel/chapter/taxonomy harus berasal dari origin sumbernya; CDN gambar dapat berbeda sesuai policy adapter. Pemilihan adapter/browser untuk situs baru perlu ditambahkan secara eksplisit; command/browser yang tersedia sekarang masih khusus SakuraNovel.

### Coba tanpa mengakses situs

Kedua HTML yang disediakan dapat langsung diimpor:

```sh
npm run catalog:import -- "examples/page title novel.html" "examples/page detail novel.html"
```

Hasil fixture: **1 novel, 46 metadata chapter, 5 genre, 17 tag, cover WebP, dan isi chapter 43**. Sebanyak 45 chapter lainnya tetap pending karena HTML-nya belum disertakan. Import ulang tidak menggandakan data; chapter complete dilewati. Script HTML simpanan tidak dieksekusi dan importer tidak mengakses jaringan. Cover lokal harus tetap berada dalam direktori HTML; gambar di dalam chapter diabaikan tanpa diunduh atau dibaca dari file.

### Scraping satu seri lewat Chrome yang sudah terpasang

```sh
npm run catalog:sync -- "https://sakuranovel.id/series/a-regressors-tale-of-cultivation/" --browser extension
```

Saat `[CONNECT]`, buka popup Sakura EPUB di Chrome lalu **Hubungkan tab ini**, sama seperti alur EPUB. Instalasi ekstensi/native host yang sudah ada dipakai ulang. Challenge diselesaikan manual pada tab yang sama. Tidak ada file izin tambahan.

Discovery menyimpan metadata novel, genre/tag dan seluruh inventory terlebih dahulu, kemudian mengambil isi dalam urutan kandidat baca sumber. ID berasal dari URL canonical, sehingga perbedaan nama novel pada judul chapter tidak memindahkan kepemilikan seri. Bila urutan belum terbukti, `order_status=needs_review` dan `sequence_index=NULL`; konten boleh dikoleksi, tetapi database tidak mengklaim urutan verified. Hanya cover dari halaman judul novel yang diunduh sebagai WebP. Gambar/picture di dalam chapter dibuang sebelum pemrosesan URL, tanpa mengambil data dari CDN gambar tersebut.

Setelah memperbarui aplikasi, jalankan `npm run build` dan `npm run db:migrate` untuk memasang status chapter gagal permanen.

Untuk mengisi semua chapter kosong yang URL-nya sudah tersimpan di database:

```sh
npm run build
npm run catalog:sync-empty
```

Command ini membaca chapter pending/konten kosong langsung dari PostgreSQL dan membuka URL chapter melalui extension, tanpa discovery seri atau mengambil ulang metadata/cover. Default 3 worker menjalankan hingga 3 request bersamaan, satu novel per worker; chapter dalam satu novel dibaca berurutan. Untuk `catalog:sync-empty`, default jeda adalah 0 ms: setelah chapter tersimpan dan progres dicatat, worker langsung melanjutkan request berikutnya. `--delay-ms` hanya dipakai jika ingin menambah jeda; backoff/retry error dan cooldown HTTP tetap berlaku. Pastikan extension terbaru terhubung, `CATALOG_MAX_WORKERS>=3`, `PGPOOL_MAX>=5`, dan `CATALOG_MAX_CONCURRENT_REQUESTS>=3` (atau biarkan tidak diisi agar mengikuti workers). Batas konfigurasi tetap dihormati.

Log menampilkan judul novel, chapter/URL yang sedang disync, jumlah berhasil, sisa per judul, dan total chapter kosong. Log `[REQUEST START]` menunjukkan worker yang benar-benar mengirim request dan jumlah request aktif, misalnya `aktif 3/3`; `[REQUEST END]` menunjukkan durasinya. Setiap worker memiliki antrean kontrol tab sendiri, sehingga release/reset satu worker tidak menahan assignment worker lain. Judul terminal interaktif ikut menampilkan novel aktif dan total sisa. Progres juga tersedia lewat `catalog:status`. Ctrl+C menyimpan chapter yang sudah berhasil; jalankan command yang sama untuk resume. Run berikutnya hanya memilih konten yang masih kosong. Jika ada run lain belum selesai dengan opsi berbeda, selesaikan/resume run itu atau gunakan `--new-run` untuk mengganti antreannya. Chapter yang terverifikasi kosong, hanya gambar, atau tidak menghasilkan teks ditandai `content_status=failed` dengan alasan kegagalan dan log `[FAILED DONE]`. Chapter tersebut dihitung selesai, worker langsung lanjut ke chapter berikutnya, dan tidak diambil ulang oleh `catalog:sync-empty`, scraping katalog (`catalog:sync`/`catalog:crawl`), resume, maupun `--refresh`. Kegagalan parser chapter (termasuk identitas judul berbeda, kontainer tidak dikenal, atau halaman terpotong/preview/locked) juga ditandai `failed` permanen dengan alasan asli/diagnostik dan worker melanjutkan chapter berikutnya. Error koneksi, pembatasan HTTP, tab tertutup, interupsi, dan database tetap memakai penanganan error biasa. Gunakan `--limit-chapters 2` untuk membatasi pengambilan per novel, atau `--workers 1` untuk satu worker.

Jika muncul error opsi berbeda dari run belum selesai, bersihkan sesi antreannya:

```sh
npm run catalog:clean-session
npm run catalog:sync-empty
```

`catalog:clean-session` membatalkan sesi SakuraNovel yang paused atau lease-nya sudah kedaluwarsa beserta job yang belum selesai. Data novel, chapter, cover, dan riwayat run tetap tersimpan. Command aman diulang ketika tidak ada sesi. Jika coordinator masih aktif, hentikan prosesnya dengan Ctrl+C dahulu; setelah crash, tunggu lease kedaluwarsa (maksimal 120 detik).

Untuk percobaan singkat, tambahkan `--limit-chapters 2`. Untuk metadata saja, gunakan `--metadata-only`; cover tetap diunduh. Ctrl+C menyisakan chapter complete. Jalankan command yang sama untuk resume; tambahkan `--refresh` untuk sengaja mengambil ulang konten. Metadata diperbarui setiap discovery, dan konten terbaru menggantikan versi lama hanya setelah validasi berhasil. Resume tidak memeriksa atau mengunduh ulang ilustrasi chapter lama. Pada catalog:sync, kegagalan menghentikan job dengan exit nonzero; konten lama tidak dihapus. Penanganan batch catalog:crawl dijelaskan di bawah.

### Jelajahi banyak novel

```sh
npm run catalog:crawl -- --browser extension --limit-novels 2 --limit-chapters 2
```

Setelah uji kecil, hilangkan kedua limit untuk memproses seluruh daftar yang terdeteksi. Default halaman awal adalah `https://sakuranovel.id/daftar-novel/`, sesuai link Novel di HTML contoh. Crawler mengikuti link seri dan pagination yang terlihat. Default satu worker; setiap worker memegang satu novel dan membaca chapter berurutan. Struktur asing, pagination ambigu/loop, atau load-more yang belum didukung menghentikan discovery. Setelah discovery selesai, URL unik disimpan di PostgreSQL sebelum worker mulai. Run terputus melanjutkan antrean tersimpan tanpa mengulang discovery yang sudah selesai.

**Daftar terverifikasi dari HTML pengguna:** `examples/daftar sakura novel .html` memuat 360 URL seri unik pada snapshot ini. Navigasi A–Z hanya anchor dalam satu halaman; tidak ada pagination/load-more pada file tersebut. Parser hanya membaca `.novellist-blc ul > li > a.series`, mempertahankan urutan daftar, mengabaikan link menu/related di luar blok, dan menghapus duplikat berdasarkan URL canonical. Judul sama dengan URL berbeda tetap menjadi seri terpisah. Angka 360 bukan konstanta program. Tes memakai HTML daftar aktual, tetapi eksekusi crawling live seluruh seri belum dibuktikan.

Kebijakan cover-only berlaku pada pengambilan baru dan `--refresh`. Chapter complete lama tetap dilewati saat resume; bila ingin menghapus tag gambar lama dari isinya, ambil ulang dengan `--refresh`. Referensi ilustrasi chapter dihapus saat isi baru tersimpan, sedangkan file gambar lama tidak dihapus otomatis.

### Sinkronisasi incremental dan laporan crawl

Setiap judul tetap membuka daftar chapter terbaru, lalu membandingkan URL/ID, label, tanggal daftar dan status konten dengan database. Jumlah sama saja belum cukup untuk menyatakan sama: URL bisa diganti atau ada chapter pending. Nomor/judul bukan primary key.

- Inventory identik dan seluruh chapter complete menghasilkan `[SKIP SERIES]`; tidak ada halaman chapter dibuka. Metadata novel tetap diperbarui, cover lama dipakai ulang jika URL sama dan hash file masih valid.
- Chapter baru, pending/gagal, atau label/tanggal yang berubah masuk daftar kerja; chapter lain dilewati. Count sama tetapi URL diganti tetap terdeteksi sebagai added/removed. Inventory menyusut tidak menghapus konten lama; membership terkini dilihat dari last_seen_at terhadap metadata_scraped_at.
- Jika metadata berubah, marker pengambilan ulang disimpan sebelum membaca isi. Interupsi di tengah proses tidak membuat konten lama dianggap sudah diperbarui. Marker dibersihkan setelah isi baru berhasil disimpan.
- Log `[DIFF]` menampilkan jumlah source/stored/added/changed/removed/pending; `[SAVED]` menunjukkan progres hanya untuk chapter yang perlu diambil. `--refresh` tetap memaksa pengambilan ulang isi.
- Perubahan narasi yang tidak mengubah URL, label atau tanggal daftar tidak bisa dideteksi dari inventory saja; gunakan `--refresh` untuk memeriksa ulang kasus tersebut.

`CatalogWorkerPool` membagi novel lewat klaim PostgreSQL atomik (`FOR UPDATE SKIP LOCKED`). Satu novel hanya memiliki satu pemilik aktif. Judul unchanged/complete langsung diikuti judul berikutnya. Kegagalan parser/metadata dicatat dan worker mengambil judul selanjutnya; exit 1 bila ada judul gagal. Chapter yang sudah tersimpan tetap aman.

### Menjalankan beberapa worker Chrome

Isi `.env` sesuai kapasitas mesin/database, misalnya:

```dotenv
CATALOG_MAX_WORKERS=8
CATALOG_MAX_CONCURRENT_REQUESTS=8
PGPOOL_MAX=10
```

Untuk **5 worker**, cukup **satu command**, satu proses CLI, dan satu Chrome dengan lima tab:

```sh
npm run build
npm run db:migrate
npm run catalog:crawl -- --browser extension --workers 5
```

Reload ekstensi **0.3.0** di `chrome://extensions` terlebih dahulu. Saat `[CONNECT]`, hubungkan satu tab SakuraNovel lewat popup. Tab tersebut menjadi worker pertama; tab lain dibuat otomatis di background sebagai `about:blank` dan masing-masing bisa langsung memulai navigasi pertamanya bersamaan. Tidak perlu membuka lima terminal atau lima instance Chrome. Default `--workers 1`; nilai di atas `CATALOG_MAX_WORKERS` ditolak. Tanpa env tersebut, batasnya 1. Tidak ada batas tetap lima pada CLI, bridge, atau ekstensi. Playwright tetap satu worker.

Pilot kecil:

```sh
npm run catalog:crawl -- --workers 2 --limit-novels 4 --limit-chapters 2
npm run catalog:status
# Status run tertentu, tanpa koneksi Chrome:
npm run catalog:status -- --run <run-id>
```

**Request antar worker berjalan bersamaan.** Dengan `--workers 5`, default-nya lima request dapat aktif sekaligus. `catalog:crawl` memakai default jeda **10 ms per worker**, sedangkan `catalog:sync-empty` memakai 0 ms; `--delay-ms` dapat memperlambatnya. Satu worker tidak menunggu jeda worker lain. `CATALOG_MAX_CONCURRENT_REQUESTS` membatasi jumlah request aktif (default mengikuti `--workers`, maksimum efektif jumlah worker); misalnya nilai 2 dengan 5 worker membatasi request aktif menjadi dua. Slot dilepas setelah respons selesai/error, bukan ketika request baru dikirim. Chapter dalam satu novel tetap berurutan. Potensi kenaikan throughput bergantung pada waktu respons halaman dan pekerjaan database. Jika satu tab menampilkan challenge, seluruh request baru menunggu; snapshot DOM dan heartbeat tetap berjalan. Popup menampilkan status worker dan tombol menuju tab untuk verifikasi manual. Retry HTTP sementara memakai cooldown bersama; penolakan eksplisit, retry HTTP habis, database/bridge putus menghentikan dan mem-pause run.

Heartbeat setiap 10 detik memperpanjang lease 120 detik. Setiap penulisan inventory, konten, error dan progres memeriksa coordinator/job/version dalam transaksi yang sama, sehingga respons worker lama tidak dapat menimpa data. Request bersifat at-least-once; penyimpanan idempotent. Tab worker yang ditutup diganti otomatis; maksimum tiga percobaan dengan jeda 30/120 detik. Kesalahan parser deterministik langsung gagal untuk novel itu dan lanjut novel berikutnya.

Ctrl+C mem-pause run dan melepas lease sebelum menunggu penutupan browser selesai, tanpa menambah hitungan kegagalan. Signal berulang selama cleanup tetap ditangani; tunggu proses kembali ke prompt setelah log `[STOP]`. Hanya tab buatan pool yang ditutup. Tab pertama milik pengguna tetap terbuka. Ekstensi mencatat ID tab buatan pool di `chrome.storage.session` untuk pembersihan setelah koneksi terputus. Hanya satu coordinator aktif per sumber; process lock juga mencegah CLI lain memakai bridge yang sama.

Jalankan **command yang sama** untuk resume. Jumlah worker boleh diganti, tetapi scope pekerjaan (`--refresh`, limit, metadata-only, lokasi penyimpanan) harus sama. Untuk mengganti scope run yang belum selesai, gunakan `--new-run`; command ini hanya berlaku setelah coordinator lama berhenti/lease kedaluwarsa. Run lama dibatalkan dan konten complete tetap dipakai. Setelah run terminal selesai, command berikutnya membuka run baru dan mengecek inventory terbaru.

PostgreSQL (`crawl_runs`, `crawl_jobs`, migrasi `003_crawl_queue.sql`) menjadi sumber status utama. Laporan serial terbaru ada di `<CATALOG_STORAGE_DIR>/crawl-report.json`, dan riwayat tiap run di `crawl-reports/<run-id>.json`. Progres diperbarui setiap chapter/judul. Kegagalan parser menyimpan diagnostik per run/job/lease di `diagnostics/`. Run dengan batas novel atau chapter yang belum selesai ditandai `partial`; daftar job dan options memperlihatkan cakupannya. Pengujian membuktikan lima request bridge sintetis dikirim sebelum satu pun respons selesai, lima novel/sepuluh chapter tersimpan di PostgreSQL terisolasi, lalu enam worker melewati konten complete; seluruh katalog live belum dibuktikan.

File cover katalog tersimpan pada `<CATALOG_STORAGE_DIR>/assets/<sha256>.webp` dengan konversi lossless, orientasi normal, tanpa resize. Database menyimpan path relatif, dimensi dan hash. Pipeline EPUB tetap memakai PNG/cache lokal semula; command katalog tidak membuat EPUB dan tidak mengubah cache EPUB yang ada.

## Cover di Cloudflare R2 dan akses backend

Default penyimpanan tetap `local`. Untuk upload cover otomatis, isi `.env` berikut (contoh lengkap ada di `.env.example`):

```dotenv
CATALOG_ASSET_STORAGE=r2
R2_ACCOUNT_ID=your_32_character_cloudflare_account_id
R2_ACCESS_KEY_ID=your_r2_access_key_id
R2_SECRET_ACCESS_KEY=your_r2_secret_access_key
R2_BUCKET=novel-covers
R2_KEY_PREFIX=covers
R2_PUBLIC_BASE_URL=https://images.your-domain.com
```

Buat bucket dan token R2 dengan izin **Object Read & Write** yang dibatasi ke bucket tersebut. Account ID, Access Key ID dan Secret Access Key adalah kredensial S3 R2; bukan Global API Key Cloudflare. Upload memakai SDK S3 resmi dengan endpoint account R2 dan region `auto`, mengikuti [contoh Cloudflare](https://developers.cloudflare.com/r2/examples/aws/aws-sdk-js-v3/). Kredensial hanya berada pada env scraper, tidak ditulis ke database, log, URL publik atau respons backend.

Hubungkan custom domain publik ke bucket dan tunggu status Active, lalu pakai domain itu pada `R2_PUBLIC_BASE_URL`. Endpoint `https://<account>.r2.cloudflarestorage.com` adalah endpoint API privat dan ditolak sebagai URL publik. Domain `https://pub-....r2.dev` dapat dipakai untuk pengujian; Cloudflare menyarankan custom domain untuk production. Membuat token/upload tidak otomatis menjadikan bucket publik. Lihat [konfigurasi public bucket](https://developers.cloudflare.com/r2/buckets/public-buckets/).

Pasang schema baru:

```sh
npm run build
npm run db:migrate
```

Scraping tetap memakai command yang sama. Dalam mode R2, cover dikonversi WebP melalui pipeline lama, disimpan lokal, lalu diunggah sebagai `covers/<sha256>.webp` (prefix dapat diubah). Hanya cover halaman judul yang dipublikasikan, termasuk pada `--metadata-only`; gambar chapter tetap diabaikan. `catalog:import` juga akan mengunggah cover jika mode R2 dipilih; gunakan `CATALOG_ASSET_STORAGE=local` agar import sepenuhnya offline.

Setiap object memakai `Content-Type: image/webp`, `Cache-Control: public, max-age=31536000, immutable` dan metadata hash. Nama berdasarkan hash membuat cover baru memiliki URL baru tanpa menimpa gambar lama. HEAD mengecek metadata/hash dan ukuran sebelum upload; objek yang cocok dilewati. Request upload untuk hash yang sama dibagikan antar worker dalam satu run. SDK memiliki retry terbatas dan timeout; kegagalan R2 menghentikan/pause run sehingga referensi cover valid sebelumnya tidak dihapus. File lokal dipertahankan sebagai cadangan. Retry setelah object berhasil diunggah tetapi transaksi database belum selesai cukup mendaftarkan object yang sudah ada.

### Upload cover yang sudah ada tanpa scraping ulang

Setelah mengisi env R2 dan migrasi, jalankan:

```sh
npm run catalog:upload-covers -- --limit 2
# Semua cover unik yang sedang dipakai novel:
npm run catalog:upload-covers
```

Command ini tidak membuka Chrome, membaca halaman situs atau mengunduh chapter. Ia membaca file di `CATALOG_STORAGE_DIR`, memverifikasi/mengunggahnya ke R2, lalu menyimpan referensi publik. `--storage-dir` dapat menunjuk root file lama. Cover yang sudah ada di R2 bisa didaftarkan walaupun file lokalnya tidak tersedia. File yang hilang/rusak dan belum ada di R2 dilaporkan `[MISSING]`, dilanjutkan ke file berikutnya, dan menghasilkan exit 1. Jalankan ulang untuk resume; objek yang telah cocok tidak diunggah ulang. Hentikan CLI lain yang memakai data directory yang sama sebelum backfill.

### Kontrak database untuk backend Go/API

Migrasi `004_asset_publications.sql` menambahkan tabel `asset_publications`: `asset_id`, `provider`, `bucket`, `object_key`, `public_url`, `uploaded_at`. `assets.storage_key` tetap path file lokal. Satu asset memiliki satu tujuan publik aktif; mengganti bucket/prefix/domain lalu menjalankan backfill memperbarui referensi tersebut setelah tujuan baru diverifikasi. Objek di tujuan lama tidak dihapus otomatis.

Backend dapat membaca view berikut dengan koneksi PostgreSQL yang sudah digunakan:

```sql
SELECT novel_id, asset_id, cover_url, mime_type, byte_size, width, height
FROM catalog_novel_covers
WHERE novel_id = $1;
```

Contoh field pada respons API backend:

```json
{
  "id": "<novel-id>",
  "cover_url": "https://images.your-domain.com/covers/<sha256>.webp"
}
```

`cover_url` bernilai NULL untuk cover yang belum dipublikasikan atau novel tanpa cover. Backend dapat mengembalikan placeholder pada kasus tersebut. URL publik tidak memakai signed URL yang akan kedaluwarsa; browser/frontend dapat menampilkannya langsung. Backend hanya perlu akses SELECT ke view, tidak memerlukan Access Key/Secret R2 untuk menyajikan URL publik. `bucket` dan `object_key` juga tersedia di view bila backend perlu mengelola object lewat API di masa depan.

Pengujian memakai client R2 sintetis dan PostgreSQL terisolasi: validasi config, header SDK, satu upload untuk lima worker, reuse cover tanpa source fetch, backfill idempotent, query view untuk backend dan fencing lease. Koneksi ke bucket R2 live memerlukan konfigurasi akun pengguna dan belum diuji.

## Struktur kode dan penambahan modul

Aplikasi memakai satu proses dengan modul terpisah. CLI menangani argumen, signal dan process lock; workflow aplikasi mengoordinasikan service. Service menerima interface melalui dependency injection, sehingga pengumpulan data dapat dipakai tanpa mengekspor EPUB.

```text
src/
  cli.ts                       # entrypoint tetap: dist/cli.js
  native-host.ts               # entrypoint tetap untuk registrasi Chrome
  interfaces/cli/              # command, opsi dan lifecycle terminal
  app/                         # workflow, konfigurasi dan composition root
  modules/
    novel/                     # model, identitas, audit, order dan evidence
    sources/                   # Source/InspectionSource; parser SakuraNovel dan import lokal
    browser/                   # BrowserSession; Playwright dan ekstensi/native messaging
    content/                   # sanitizer dan penyimpanan ilustrasi
    scraping/                  # ManifestService, InspectionService, CollectionService
    storage/                   # JobRepository, validasi cache, adapter filesystem dan lock
    jobs/                      # checkpoint dan pemeriksaan status
    epub/                      # ExportService, builder, validator dan adapter output
    catalog/                   # model/port, sync, WebP, PostgreSQL dan migrasi
  shared/                      # error, hash, URL, XML, logging dan utilitas IO
```

Aturan dependensi:

- `novel` berisi aturan domain dan hanya bergantung pada domain/shared.
- Service bisnis memakai port `Source`, `JobRepository`, `ContentAssetsFactory`, `JobCheckpoint` dan `BookOutput`. File JSON, browser dan publikasi file berada di adapter.
- `app/composition.ts` memasang dependency. Gunakan `createJobServices(dependencies)` untuk adapter lain, atau `createFileServices(root)` untuk penyimpanan lokal saat ini.
- `NovelWorkflow` menyatukan command aplikasi. `app/workflows.ts` menyediakan convenience API berbasis direktori untuk script lokal.
- Modul tidak mengimpor `app` atau `interfaces`. Tes arsitektur memeriksa batas tersebut, akses IO service dan circular imports.

Contoh penggunaan service secara terpisah:

```ts
const services = createJobServices({ repository, assets, output });
const manifest = await services.manifests.prepare(source, {}, services.checkpoint);
await services.collection.collect(source, manifest, services.checkpoint, log, {});
// Ekspor dipanggil hanya jika diperlukan oleh workflow pemakai.
await services.exporter.build(manifest, services.checkpoint, log, { output: 'buku.epub' });
```

Import factory dari `src/app/composition.ts` saat mengembangkan modul. `source` mengikuti kontrak di `modules/sources/ports.ts`. `repository`, `assets` dan `output` mengikuti port di modul masing-masing. Adapter repository harus mengembalikan `null` untuk cache chapter hilang/rusak/berbeda snapshot; pemeriksaan identitas dan konten tersedia melalui `validateChapterRecord`, sedangkan adapter juga harus memvalidasi byte aset.

`npm run build` membersihkan hasil kompilasi `dist` sebelum membangun ulang agar file modul lama tidak tertinggal. Nama command, jalur native host, format JSON cache dan ID tetap kompatibel; cache pengguna tidak dimigrasikan atau dibersihkan oleh build.

### Pemakaian service katalog

`CatalogCrawlService` mengatur transisi judul, penanganan kegagalan dan laporan; `CatalogSyncService` menerima port repository, source dan asset store, sehingga dapat diuji tanpa browser atau PostgreSQL. Adapter PostgreSQL memakai satu pool dan query berparameter; transaksi memakai satu client untuk inventory/relasi dan penyimpanan chapter/aset. `SakuraCatalogSource` memakai discovery, audit, parser chapter dan pembacaan halaman/diagnostik yang sama dengan EPUB. Sanitizer yang sama mendukung WebP secara eksplisit untuk katalog; mode default PNG tetap berlaku bagi EPUB. Pengambilan chapter katalog menyaring semua img/picture sebelum sanitizer dan menyimpan images kosong.

Dasar pemisahan service dan adapter mengikuti [Ports and Adapters](https://alistair.cockburn.us/hexagonal-architecture). Adapter database mengikuti dokumentasi node-postgres tentang [struktur modul](https://node-postgres.com/guides/project-structure), [query berparameter](https://node-postgres.com/features/queries), dan [transaksi satu client](https://node-postgres.com/features/transactions).

## Pengembangan dan bukti pengujian

```sh
npm run check
npm test
npm run build
npm run format:check
npm run test:browser
npm run test:postgres
EPUBCHECK_JAR=/path/epubcheck.jar npm run test:epubcheck
```

`test:postgres` memerlukan binari initdb/pg_ctl di PATH; script membuat PostgreSQL sementara, menguji schema terisolasi, lalu menghentikan instance. Alternatif: set TEST_DATABASE_URL ke server tes; suite membuat dan membersihkan schema sendiri. Tes DB dilewati oleh npm test biasa dan dijalankan terpisah melalui test:postgres.

`test:browser` memerlukan Google Chrome dan desktop; request fixture diintersep lokal. `test:epubcheck` membutuhkan Java dan jar resmi. Automated tests memakai fixture sintetis dan HTML lokal pengguna, tanpa akses otomatis ke SakuraNovel.

Bukti terakhir yang sudah dijalankan pada macOS, Node 24:

- Regresi penuh terakhir sebelum perubahan incremental: **61 tes lulus** melalui npm test. Verifikasi incremental terbaru: **17 tes terarah dan 2 tes PostgreSQL lulus**; check/build/format lulus. Tes PostgreSQL dijalankan terpisah melalui test:postgres.
- Tes scan berurutan, satu kunjungan per chapter, cache/resume dan pemulihan evidence lulus.
- Batas modul/circular imports serta collection, resume dan ekspor melalui repository memory diuji; collection dapat berjalan tanpa publikasi EPUB.
- Native Messaging nyata dengan peer sintetis, HTTP/Retry-After, binding tab, challenge manual sintetis dan SIGINT diuji.
- Katalog: parsing HTML seri/chapter serta daftar aktual 360 seri, impor CLI, resume, rollback, batas varchar/tanggal, reorder, cover WebP/dedup dan pengabaian ilustrasi chapter diuji pada PostgreSQL lokal 14. Migrasi memakai SQL yang kompatibel PostgreSQL 14+; Compose menargetkan 18. Alur CLI → ekstensi sintetis → PostgreSQL juga diuji tanpa situs live.
- EPUB sintetis 1.200 chapter dengan cover/ilustrasi lolos EPUBCheck 5.4.0 tanpa error/warning.
- Uji katalog live pada database novelem: Osananajimi ga hoshī… selesai 43/43 chapter, 3 genre, 10 tag, dan cover WebP. Seluruh hash/teks/urutan/tanggal chapter serta file cover diverifikasi; gambar chapter tidak disimpan. Laporan lokal: output/catalog-verification-osananajimi-ga-hoshi.json.
- Native Messaging dan discovery live 838 entri pada satu snapshot sudah berhasil. Jumlah tersebut bukan konstanta program atau bukti seluruh isi sudah valid.

EPUB full seri live belum dinyatakan selesai dan lolos checker. Reader desktop/Bigme fisik serta eksekusi aktual Windows/Linux belum disertifikasi di lingkungan ini. Native host Windows belum didukung. Untuk Bigme, pindahkan EPUB valid melalui USB lalu periksa TOC dan chapter awal/tengah/akhir.

Untuk melanjutkan sesi crawl sebelumnya tanpa discovery ulang yang sudah selesai:

```sh
npm run catalog:crawl -- --resume --workers 3
# atau untuk sesi chapter kosong:
npm run catalog:sync-empty -- --resume --workers 3
```

`--resume` memakai ID run, URL awal, limit dan opsi scraping sesi sebelumnya. Job selesai dilewati; job terputus, partial dan gagal diantrekan ulang. Chapter complete tetap dilewati kecuali sesi aslinya memakai refresh. Delay dan jumlah worker mengikuti command saat ini. Sesi yang dibersihkan/cancelled tidak bisa di-resume. Tanpa flag, command yang sama otomatis melanjutkan run belum selesai jika opsi cocok.

Aset gambar dari semua host HTTPS publik kini diizinkan otomatis tanpa `--asset-host` atau pemberian izin per hostname. Setelah update ke extension 0.3.2, reload extension di `chrome://extensions` dan izinkan akses situs HTTPS bila Chrome meminta. Navigasi novel tetap memakai SakuraNovel.
