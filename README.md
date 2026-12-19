# sakuranovel-epub

CLI lokal untuk mengumpulkan seri SakuraNovel menjadi **satu EPUB 3**, dengan audit urutan, ilustrasi offline, checkpoint dan resume. Teks mengikuti sumber; tidak ada translasi atau ringkasan.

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

Host aset default adalah `sakuranovel.id`. Untuk CDN tambahan, gunakan `--asset-host cdn.example.com` dan berikan izin hostname yang sama melalui popup ekstensi. Gambar isi wajib tersedia dan valid; kegagalan menghentikan job. Cover opsional dan dapat dihilangkan dengan warning. Tidak ada gambar remote dalam EPUB.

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
| Host ilustrasi ditolak               | Tambahkan `--asset-host` dan izin host pada popup                        |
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

### Tahap berikutnya: katalog PostgreSQL

Refactor ini belum menambahkan database atau crawler seluruh situs. Parser saat ini masih mengekstrak metadata untuk kebutuhan EPUB; genre, deskripsi lengkap dan tanggal publikasi belum menjadi kontrak katalog.

Urutan implementasi modul berikutnya:

1. Tetapkan model katalog novel/chapter/genre serta provenance URL sumber. Bedakan tanggal terbit dari waktu pengambilan (`scrapedAt`); nilai yang tidak tersedia tetap `null`.
2. Perluas parser dengan fixture halaman aktual untuk judul, judul alternatif, deskripsi, genre, author, status, cover, tanggal terbit/update dan metadata lain yang memang ditampilkan.
3. Tambahkan repository katalog dan adapter PostgreSQL dengan migrasi, unique key sumber, upsert idempoten dan transaksi. Konfigurasi/pool/query database ditempatkan di satu adapter; query memakai parameter.
4. Tambahkan service sinkronisasi yang memakai ulang browser/source, mengatur pagination katalog, checkpoint, retry dan resume banyak seri. Simpan metadata/konten melalui repository katalog tanpa mewajibkan EPUB.
5. Uji sinkronisasi berulang, perubahan metadata, tanggal hilang, transaksi gagal dan pemulihan job sebelum crawl penuh.

`JobRepository` saat ini menyimpan snapshot operasional EPUB. Katalog PostgreSQL memerlukan kontrak tersendiri untuk relasi novel/genre/chapter, pencarian dan pembaruan lintas snapshot.

Dasar pemisahan service dan adapter mengikuti [Ports and Adapters oleh Alistair Cockburn](https://alistair.cockburn.us/hexagonal-architecture). Rencana adapter database mengikuti dokumentasi resmi node-postgres tentang [struktur modul database](https://node-postgres.com/guides/project-structure) dan [parameterized queries](https://node-postgres.com/features/queries).

## Pengembangan dan bukti pengujian

```sh
npm run check
npm test
npm run build
npm run format:check
npm run test:browser
EPUBCHECK_JAR=/path/epubcheck.jar npm run test:epubcheck
```

`test:browser` memerlukan Google Chrome dan desktop; request fixture diintersep lokal. `test:epubcheck` membutuhkan Java dan jar resmi. Semua automated tests menggunakan konten sintetis, tanpa akses otomatis ke SakuraNovel.

Bukti terakhir yang sudah dijalankan pada macOS, Node 24:

- **51/51 tes lulus**, check/build/format lulus.
- Tes scan berurutan, satu kunjungan per chapter, cache/resume dan pemulihan evidence lulus.
- Batas modul/circular imports serta collection, resume dan ekspor melalui repository memory diuji; collection dapat berjalan tanpa publikasi EPUB.
- Native Messaging nyata dengan peer sintetis, HTTP/Retry-After, binding tab, challenge manual sintetis dan SIGINT diuji.
- EPUB sintetis 1.200 chapter dengan cover/ilustrasi lolos EPUBCheck 5.4.0 tanpa error/warning.
- Native Messaging dan discovery live 838 entri pada satu snapshot sudah berhasil. Jumlah tersebut bukan konstanta program atau bukti seluruh isi sudah valid.

EPUB full seri live belum dinyatakan selesai dan lolos checker. Reader desktop/Bigme fisik serta eksekusi aktual Windows/Linux belum disertifikasi di lingkungan ini. Native host Windows belum didukung. Untuk Bigme, pindahkan EPUB valid melalui USB lalu periksa TOC dan chapter awal/tengah/akhir.
