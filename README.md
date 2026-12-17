# sakuranovel-epub

CLI lokal Node.js 24+ / TypeScript untuk membuat **satu EPUB 3 per seri** dengan TOC, urutan yang diaudit, gambar offline, dan resume snapshot. Tidak menerjemahkan atau meringkas teks. Pengembangan dan tes menggunakan konten sintetis; adaptasi live SakuraNovel **belum disertifikasi** pada pengambilan seluruh seri.

Rencana: [IMPLEMENTATION.md](IMPLEMENTATION.md). Persyaratan: [PRD-sakuranovel-epub.md](PRD-sakuranovel-epub.md). Bukti pengujian dan batasan: [VALIDATION.md](VALIDATION.md).

## Instalasi

macOS, Windows, Linux: pasang Node.js 24+, lalu dari folder proyek:

```sh
npm ci
npm run check
npm test
npm run build
npm run browser:install
npm link
sakuranovel-epub --help
```

Untuk offline import, browser tidak diperlukan. `npm link` opsional: gunakan `node dist/cli.js` sebagai pengganti binary. Linux memerlukan dependency OS Playwright; lihat dokumentasi instalasi Playwright. Pada macOS yang tidak mendukung Chromium bawaan, CLI mencoba Google Chrome yang kompatibel jika executable Chromium belum terpasang. Tutup proses lain yang menggunakan profil CLI.

## Coba tanpa jaringan

```sh
node dist/cli.js import examples/manifest-local.json --data-dir ./.sakuranovel-epub -o ./output/contoh.epub
```

Buka `output/contoh.epub` di reader EPUB. Contoh ini sepenuhnya buatan sendiri. Jalankan kembali command yang sama untuk resume; gunakan `--overwrite` jika output sudah ada. `--refresh` membuat snapshot baru dan mengambil ulang seluruh chapter.

Format manifest lokal:

```json
{
  "version": 1,
  "id": "buku-saya",
  "title": "Buku Saya",
  "author": "Penulis",
  "language": "id",
  "rights": { "statement": "Saya pemegang hak konten dan ilustrasi ini." },
  "cover": "cover.png",
  "chapters": [
    { "id": "prolog", "label": "Chapter 0", "file": "prolog.html", "selector": "#chapter-content" },
    { "id": "bab1", "label": "Chapter 1", "file": "bab1.xhtml" }
  ]
}
```

`author`, `cover`, dan `rights.statement` opsional. File dan symlink harus tetap berada dalam direktori manifest. Default selector `#chapter-content`; tentukan selector kontainer isi yang unik jika berbeda. Importer menerima HTML/XHTML dan mempertahankan paragraf, emphasis, list, Unicode, pemisah adegan, dan line break. Gabungkan seluruh bagian chapter sebelum import; indikasi pagination/preview/truncation ditolak. Gambar relatif disimpan offline, diperiksa, dikonversi PNG, dan dideduplikasi berdasarkan hash. Gambar remote tidak diambil oleh importer lokal. Ilustrasi isi yang gagal menghentikan proses; cover gagal hanya menghasilkan warning.

## Penggunaan online

```sh
sakuranovel-epub plan "https://sakuranovel.id/series/<slug>/"
sakuranovel-epub run "https://sakuranovel.id/series/<slug>/"
sakuranovel-epub run "https://sakuranovel.id/series/<slug>/" --review ./order-review.json
sakuranovel-epub status "https://sakuranovel.id/series/<slug>/"
sakuranovel-epub build "https://sakuranovel.id/series/<slug>/" -o ./output/book.epub
```

`plan` mengumpulkan metadata dan inventory saja; dapat memakai snapshot lokal yang sudah ada. `run` melanjutkan snapshot tersimpan. `build` dan `status` tidak menghubungi situs. Build menerima `--review` untuk keputusan order baru dan memeriksa kembali cache; perubahan urutan tidak menghapus cache chapter dengan identitas yang cocok.

`plan` dan `run` langsung memulai browser atau menunggu ekstensi. Tidak diperlukan file `access-records`, catatan persetujuan, atau flag konfirmasi tambahan. URL/domain, delay minimum, audit order, validasi cache dan kelengkapan EPUB tetap diperiksa.

Host ilustrasi default `sakuranovel.id`. Tambahkan CDN tertentu dengan `--asset-host cdn.example.com` (dapat diulang). Untuk adapter ekstensi, izin host Chrome yang sesuai diberikan melalui popup. Redirect off-domain dan aset invalid tetap ditolak.

## Order review

ID chapter merupakan hash URL kanonik, bukan nomor atau sequence. Tracking yang dikenal dan fragment dihapus; query bermakna dipertahankan. Duplicate URL dihitung sekali dan dicatat di audit. Label asli, semua kandidat nomor chapter, dan indeks DOM disimpan. Orientasi descending yang konsisten dibalik; subpart dibandingkan sebagai integer terpisah (`2.2` sebelum `2.10`). Extra dan side story mengikuti posisi sumber/kandidat, tanpa dicampur ke nomor main. Urutan numerik bercampur tidak ditebak.

Jika ada gap, nomor/label ganda, multi-number, label unknown, isi duplikat, atau navigasi bertentangan, CLI keluar 3 dan menulis `order-audit.json` serta template `order-review.json` di direktori seri. Tidak ada EPUB sampai review valid.

1. Susun `orderedIds` persis sesuai urutan baca. Setiap ID inventory harus muncul tepat sekali pada `orderedIds` atau `exclusions`.
2. Isi alasan setiap exclusion; hanya keluarkan duplikat/entri irrelevant yang sudah dikonfirmasi.
3. Isi `conflictResolutions` dengan `issueId` audit dan `evidence` pemeriksaan untuk **setiap** konflik.
4. Untuk gap sumber asli, tambahkan `acceptedSourceGaps`: `label` harus persis `detail` issue gap dan `evidence` harus terisi. Tidak boleh memakai ini untuk menutupi download gagal.
5. Jalankan ulang `run`/`import`/`build` dengan `--review <file>`. Fingerprint basi ditolak.

Gap sumber yang dikonfirmasi menghasilkan nama `*-source-incomplete.epub`, catatan di halaman awal, dan report. Tidak mengklaim karya lengkap. Konflik baru setelah collection menghasilkan review baru; keputusan lama perlu ditinjau kembali.

## Resume, cache, dan pemulihan

Default data: `~/.sakuranovel-epub`, dapat diubah dengan `--data-dir`. Satu process lock per direktori; hanya lock dengan PID yang terbukti mati dipulihkan. Profil browser terpisah dari profil utama. File dibuat privat (0700/0600 jika OS mendukung). Jangan taruh data privat dalam repository atau folder sinkronisasi publik.

Manifest, cache chapter, checkpoint, audit/review, aset, dan report disimpan atomik. Chapter valid direuse hanya dalam snapshot yang sama, sesudah pemeriksaan schema, checksum, XHTML, dan digest seluruh aset. Cache rusak diambil ulang per item pada run/import; offline build menolak cache rusak. File sumber lokal juga memiliki revision digest. `--refresh` selalu membuat snapshot terpisah; tidak mengklaim cache valid sama dengan versi situs terkini. Inventory diperiksa ulang sebelum finalisasi collection.

Ctrl+C atau browser ditutup menyimpan progres valid terakhir. Saat `WAITING_VERIFICATION`, selesaikan verifikasi sendiri pada browser terlihat; CLI hanya mengamati DOM tanpa reload atau navigasi baru. Browser harus kembali ke target yang sama dan struktur yang valid. Penolakan/verifikasi gagal menghentikan job. Navigasi dilakukan satu per satu, jeda minimum 3 detik atau lebih sesuai kebijakan. Error sementara dicoba maksimal 3 retry setelah awal dengan backoff 5/15/45 detik; HTTP 429 menghormati `Retry-After`. Struktur asing/locked/denial tidak di-retry membabi buta.

Output sudah ada: gunakan nama lain atau `--overwrite`. EPUB lama tetap aman sampai file sementara baru selesai divalidasi. Output harus berekstensi `.epub`. Jangan menghapus process lock yang pemiliknya belum terbukti mati. Jika manifest rusak, gunakan `--refresh`; cache snapshot lama tidak dianggap mutakhir.

Exit codes: 0 sukses; 1 internal/jaringan akhir; 2 input/config; 3 review diperlukan; 4 akses/izin; 5 validasi EPUB/cache; 130 interupsi. Log default tidak menampilkan teks atau judul chapter masa depan. `--verbose` disediakan, tetapi tidak membuka log sensitif tambahan.

## Validasi pengembangan

```sh
npm run check
npm test
npm run build
npm run test:browser
```

`test:browser` memerlukan Google Chrome dan desktop; memakai profil sementara dan halaman challenge sintetis yang seluruh request-nya diintersep lokal. Klik tombol simulasi hanya di fixture, bukan challenge produksi. Tidak ada tes/CI yang otomatis mengakses SakuraNovel.

Unduh [EPUBCheck resmi](https://github.com/w3c/epubcheck/releases) dan Java 11+, lalu:

```sh
EPUBCHECK_JAR=/path/epubcheck.jar npm run test:epubcheck
```

PowerShell: `$env:EPUBCHECK_JAR='C:\path\epubcheck.jar'; npm run test:epubcheck`. Skrip menghasilkan buku sintetis 1.200 chapter, cover dan ilustrasi, menjalankan checker dengan `--failonwarnings`, lalu membersihkan file sementara. Runtime build memakai validator ZIP/XML/referensi/order internal; EPUBCheck adalah pemeriksaan pengujian/release terpisah.

Untuk Bigme B6, pindahkan `.epub` yang valid melalui USB/file transfer lokal, buka pada reader perangkat, lalu periksa TOC dan chapter awal/tengah/akhir. Kompatibilitas fisik Bigme dan reader EPUB desktop belum diuji di lingkungan pengembangan ini.

## Referensi dan keputusan reuse

`watpaddpub` dibaca dari checkout lokal milik pengguna (`../watpaddpub`): package.json, types/util/lock, browser, download, epub, dan test. Diadaptasi konsep lock berownership, cache, browser headed, validasi EPUB, dan publikasi atomik. Selector, login, API dan asumsi Wattpad tidak dipakai. Tidak ada file konten/profil referensi disalin dan repo referensi tidak diubah.

[`novel-scraper`](https://github.com/0xzcarlet/novel-scraper/blob/main/novel_scraper.py) dibaca sebagai audit failure cases: break pada sedikit chapter baru, safety limit, dan exception dapat memberi inventory parsial. Implementasi ini memperlakukan pagination berulang/abnormal sebagai kegagalan.

Format mengacu pada [W3C EPUB](https://www.w3.org/TR/epub-33/) dan lifecycle browser pada [Playwright](https://playwright.dev/docs/api/class-browsertype#browser-type-launch-persistent-context). Dependency dikunci di package-lock.json; override css-what 8.1.0 memperbaiki advisory parser selector transitif dan diverifikasi dengan test suite.

## Buka Chrome harian secara manual

```sh
npm run browser:manual -- "https://sakuranovel.id/series/a-regressors-tale-of-cultivation/"
```

Pada macOS command ini membuka Google Chrome biasa; Windows/Linux memakai browser default OS. Tidak menggunakan Playwright, remote debugging, perubahan fingerprint, ekspor cookies, atau penyalinan profil. Pengguna mengoperasikan browser sendiri. Command ini tidak menghubungkan sesi tersebut ke CLI dan tidak memulai pengunduhan chapter. Keberhasilan melewati challenge tidak dijamin.

## Scraper melalui ekstensi Chrome harian

Adapter tambahan tersedia melalui `--browser extension`. Folder instalasi dan petunjuk lengkap: [ekstensi/README.md](ekstensi/README.md).

```sh
npm run extension:setup
# Load unpacked folder ekstensi pada chrome://extensions
node dist/cli.js extension-check
# Saat CLI menunggu, klik Hubungkan tab ini pada popup ekstensi.
```

Native host dan installer tersedia untuk macOS/Linux. Pengguna sudah mengonfirmasi `extension-check` berhasil; collection live masih perlu diuji.

## Diagnostik parser halaman

Jika selector gagal, CLI sekarang menampilkan alasan parser yang spesifik dan menyimpan laporan otomatis di `DATA_DIR/series/<seriesId>/diagnostics/series-<hash>.json` atau `chapter-<hash>.json`. Laporan memuat jumlah kecocokan selector, heading metadata, contoh link daftar tanpa query, dan struktur tag/class/id. Teks narasi chapter, isi script/form dan cookies tidak disimpan dalam diagnostik. Tidak perlu menyalin seluruh view source.

Sebelum gagal, browser menunggu render DOM sampai 15 detik dengan membaca tab yang sama; tidak ada reload/navigasi tambahan. Challenge tetap menunggu tindakan manual. Sesudah discovery dan order valid, `run --browser extension` menavigasi semua chapter wajib satu per satu, menyimpan checkpoint tiap item, dan menghasilkan satu EPUB. `plan` hanya mengaudit daftar, tidak mengambil semua chapter.

## Eksekusi berurutan sampai EPUB

```sh
node dist/cli.js finish "https://sakuranovel.id/series/<slug>/" --browser extension --epubcheck /path/epubcheck.jar
```

`finish` melanjutkan snapshot tersimpan, memeriksa seluruh chapter dalam urutan baca bila order belum verified, menyimpan evidence dan konten valid dalam satu kunjungan, lalu membuat review v2 hanya ketika canonical dan next/prev membuktikan urutan kandidat. Tahap build memakai cache tersebut tanpa membuka chapter ulang. Semua URL berbeda tetap dipertahankan. Konflik yang buktinya tidak cukup menghentikan workflow; tidak ada auto-accept tanpa bukti.

Untuk inspeksi metadata saja: `inspect-order <url> --browser extension`. Review v2 diikat ke fingerprint inventory dan audit; review v1 perlu diperiksa ulang. Gap label yang terbukti terhubung oleh navigasi dapat diselesaikan sebagai `numbering_only`; gap sumber terkonfirmasi tetap ditandai source-incomplete.

Ekstensi versi 0.2.0 menambahkan observasi HTTP dokumen pada tab terhubung (`webRequest`) dan membawa `Retry-After`; tidak mengubah header/fingerprint/cookies. Reload ekstensi sekali setelah update. Retry terbatas berlaku untuk HTTP 429/5xx; challenge tetap menunggu tindakan manual, tanpa reload otomatis. RPC/protokol/struktur asing berhenti. `--epubcheck <jar>` memvalidasi EPUB sementara dengan checker eksternal sebelum file final dipublikasikan; report disimpan pada data seri.


### Scan berurutan

`finish` sekarang memindai seluruh inventory dalam urutan baca: prolog/awal sampai akhir, tanpa mendahulukan sampel tengah/akhir. Pada seri contoh, prolog bernomor 0 disertakan sebelum chapter 1. Log `[SCAN] n/total` menunjukkan posisi inventory, bukan penggantian nomor cerita. Nomor ganda tetap dipertahankan sesuai sumber.

Evidence dan konten tervalidasi disimpan sekaligus pada kunjungan yang sama. Saat resume, cache konten valid dilewati; evidence yang file terpisahnya hilang dapat dipulihkan dari cache tanpa navigasi ulang. Sesudah scan, validasi/build memakai cache; pemeriksaan inventory akhir boleh kembali ke halaman seri. Proses yang sudah berjalan sebelum update perlu Ctrl+C dan command yang sama dijalankan ulang tanpa `--refresh`.
