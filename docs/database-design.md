# Database katalog novel multisumber

Status: **diimplementasikan** setelah review tipe data, 19 Desember 2026. Sumber bukti adalah dua HTML pengguna di `examples`. Migrasi 001_catalog.sql tetap utuh; 002_sources.sql menambahkan sources dan isolasi per situs. Migrasi 003_crawl_queue.sql menambahkan crawl_runs dan crawl_jobs untuk antrean worker. Ada sembilan tabel domain, dua tabel operasional antrean serta catalog_migrations untuk pencatatan migrasi. Cara konfigurasi dan menjalankan ada di README.

Target: katalog beberapa situs novel dalam satu database, dengan adapter SakuraNovel sebagai implementasi pertama; metadata dan isi chapter lengkap di PostgreSQL, hanya cover halaman judul sebagai file WebP, isi chapter tanpa gambar, hanya versi konten terbaru. Database katalog terpisah dari cache JSON operasional EPUB.

## Bukti dari halaman aktual

| Data                 | Lokasi sumber                                                      | Hasil contoh / implikasi                                                                                                  |
| -------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| Identitas novel      | `page title novel.html`, canonical URL dan `.series-title h2`      | `Entomologist in Sichuan Tang Clan`; URL seri menjadi identitas, bukan judul                                              |
| Judul alternatif     | `.series-title > span`                                             | Dalam contoh sama dengan judul utama; deduplikasi, jangan mengarang alias dari URL chapter                                |
| Jenis dan status     | `.series-infoz .type`, `.series-infoz .status`                     | `Web Novel`, `Ongoing`                                                                                                    |
| Negara asal          | `.series-infolist li`, label `Country`                             | `Korea`; jangan otomatis diartikan sebagai bahasa isi                                                                     |
| Terbit karya         | `.series-infolist li`, label `Published`                           | `2023`: tahun, bukan tanggal 1 Januari atau waktu posting di SakuraNovel                                                  |
| Penulis karya        | `.series-infolist li`, label `Author`                              | `에르훗`; parser EPUB lama yang hanya membaca `itemprop=author` belum mengambil nilai ini                                 |
| Total chapter sumber | Label `Total Chapter`                                              | `? Chapter`: angka normalisasi `null`, teks asli tetap disimpan                                                           |
| Daftar chapter       | `.series-chapterlists a[href]`                                     | 46 tautan pada file contoh; jumlah inventory terverifikasi dihitung setelah canonicalisasi/deduplikasi                    |
| Genre                | `.series-genres a`                                                 | Action, Adventure, Romance, Slice of Life, Wuxia; 5 genre                                                                 |
| Tag                  | Baris `Tags`, tautan `/tag/`                                       | 17 tag termasuk Adapted to Manhwa, Insects, Transmigration; dipisahkan dari genre                                         |
| Sinopsis             | `.series-synops`                                                   | Dua paragraf; simpan teks dan HTML yang sudah dibersihkan                                                                 |
| Rating               | `itemprop=ratingValue`, `bestRating`, `worstRating`                | Nilai `4.1`, rentang sumber `1–10`; tidak diasumsikan skala 5. `ratingCount` kosong berarti `null`                        |
| Bookmark             | `[data-favorites-post-count-id]`                                   | `66`; ini statistik situs, bukan data akun pengguna                                                                       |
| Cover                | `.series-thumb img`, `og:image`                                    | URL asli `.../2024/11/tang.jpg`; hasil Save Page As mengganti `src` menjadi path file lokal                               |
| Identitas chapter    | `page detail novel.html`, canonical dan `h2.title-chapter`         | Chapter 43 berjudul `Fabre in Sichuan’s Tang Family ...`; nama novel pada judul/slug chapter bisa berbeda dari judul seri |
| Publikasi chapter    | `article:published_time`, JSON-LD halaman yang canonical-nya cocok | `2025-02-04T16:31:29+07:00`                                                                                               |
| Perubahan chapter    | `article:modified_time`, `og:updated_time`, JSON-LD                | `2025-02-04T17:28:18+07:00`                                                                                               |
| Tanggal daftar       | `.series-chapterlists .date`                                       | Format `DD/MM/YYYY`; simpan sebagai `date`, jangan menambahkan jam palsu                                                  |
| Isi dan navigasi     | `#chapter-content`, `a[rel=prev/next]`                             | Contoh 163 paragraf, 0 ilustrasi; link next/prev muncul dua kali dan perlu dideduplikasi                                  |
| Pengunggah           | JSON-LD BlogPosting `author`                                       | `Sakuranovel`; bukan penulis karya `에르훗`                                                                               |
| Bahasa               | `<html lang>`, SEO/JSON-LD dan label chapter                       | Metadata tema `en-US`, tetapi label menyebut `Bahasa Indonesia`; simpan klaim sumber dan bahasa isi secara terpisah       |

Contoh hanya mewakili satu seri dan satu chapter. Field yang belum ditemukan pada seri lain tetap opsional. Iklan, script, komentar pembaca, token, profil akun dan informasi pelacakan tidak termasuk metadata novel.

## Relasi yang diusulkan

Sembilan tabel: `sources`, `novels`, `chapters`, `genres`, `novel_genres`, `tags`, `novel_tags`, `assets`, `chapter_assets`.

```mermaid
erDiagram
    sources ||--o{ novels : sumber
    sources ||--o{ genres : sumber
    sources ||--o{ tags : sumber
    novels ||--o{ chapters : memiliki
    novels ||--o{ novel_genres : memiliki
    genres ||--o{ novel_genres : dipakai
    novels ||--o{ novel_tags : memiliki
    tags ||--o{ novel_tags : dipakai
    assets o|--o{ novels : cover
    chapters ||--o{ chapter_assets : memuat
    assets ||--o{ chapter_assets : dipakai
```

Konvensi: `PK` primary key, `FK` foreign key, `UQ` unique. Kolom wajib ditandai `Ya`; selain itu boleh `NULL`. Timestamp aplikasi memakai `timestamptz(3)`; timestamp terbit sumber bukan waktu scraping. ID novel/chapter adalah hash SHA-256 URL canonical, kompatibel dengan identitas proyek saat ini. Nilai hash dan seluruh FK yang merujuknya memakai `varchar(64)` dengan CHECK `^[0-9a-f]{64}$`. Tipe FK selalu sama persis dengan tipe PK tujuan.

### Kebijakan tipe data hasil review

- Metadata yang memiliki batas kontrak memakai `varchar(n)`: hash 64, slug/nama taxonomy 255, judul 512, label chapter 1024, URL canonical 2048 karakter. Batas ini adalah kebijakan aplikasi yang dipilih, bukan batas universal URL atau judul. Validasi dilakukan sebelum menulis; nilai terlalu panjang menghasilkan error field yang jelas dan tidak menimpa data valid sebelumnya. Dilarang memakai cast/slice yang memotong nilai diam-diam. Revisi batas lewat migrasi bila sampel baru membutuhkan kapasitas lebih besar.
- `text` dipakai hanya untuk sinopsis dan narasi/HTML yang panjangnya tidak dibatasi produk: description_text, description_html, content_text dan content_html. Query daftar hanya memilih kolom metadata; isi diambil saat detail chapter diperlukan. Tidak memakai SELECT * pada endpoint/script daftar dan tidak membuat B-tree index pada isi panjang.
- `varchar(n)` membatasi jumlah karakter, bukan mengalokasikan n byte pada setiap baris. Dokumentasi PostgreSQL menyatakan text dan varchar tidak memiliki perbedaan performa intrinsik; pemilihan varchar di sini untuk kontrak panjang data. Kecepatan query ditangani melalui index, filter, pagination dan proyeksi kolom yang sesuai. `char(64)` tidak dipilih karena blank-padding tidak memberi manfaat pada PostgreSQL.
- `date` untuk tanggal kalender tanpa jam; `timestamptz(3)` untuk tanggal + jam terbit/update/scraping. Precision 3 sesuai millisecond JavaScript Date. Koneksi database memakai TimeZone UTC; tampilan boleh Asia/Jakarta. Timestamptz mempertahankan instant, bukan nama zona atau offset asli. Tidak memakai `time` untuk tanggal publikasi karena tipe itu hanya menyimpan jam dalam sehari.
- `smallint` untuk tahun; `integer` untuk urutan/jumlah chapter/dimensi; `bigint` untuk ID eksternal dan counter besar; `numeric(6,3)` untuk rating desimal exact; `boolean` untuk flag. Bigint dipetakan ke string desimal atau bigint TypeScript, tidak dipaksa ke number yang dapat kehilangan presisi.
- State internal memakai `varchar(16)` + CHECK himpunan nilai yang disebut pada tabel; label status upstream memakai varchar(64) agar nilai baru tidak dipaksa ke enum yang salah. Semua integer/counter memiliki CHECK rentang yang relevan, rating finite dan >= 0; jika rentang rating ada maka min < max dan value harus berada dalam rentang tersebut.
- Array judul alternatif memakai `varchar(512)[]`, kandidat nomor `varchar(64)[]`; default array kosong, bukan string CSV. `extra_metadata` tetap jsonb object untuk metadata tambahan yang belum distandardkan. Genre/tag tetap relasional dengan FK.

### `sources`

| Field                      | Tipe             | Wajib | Arti / batasan                                                                        |
| -------------------------- | ---------------- | ----- | ------------------------------------------------------------------------------------- |
| `id`                       | `varchar(63)`    | Ya    | PK, kode stabil seperti sakuranovel; huruf kecil, digit, underscore/hyphen            |
| `name`                     | `varchar(100)`   | Ya    | Nama situs                                                                            |
| `base_url`                 | `varchar(2048)`  | Ya    | UQ, origin HTTPS canonical berakhiran /; tidak berganti untuk ID yang sudah terdaftar |
| `created_at`, `updated_at` | `timestamptz(3)` | Ya    | Waktu insert/perubahan                                                                |

Satu database dipilih karena domain dan service sama; tidak memerlukan database/schema terpisah per situs. Data karya antar situs belum digabung otomatis. Semua sumber memakai model katalog bersama, dengan parser/browser masing-masing.

### `novels`

| Field                           | Tipe             | Wajib | Arti / batasan                                                                                |
| ------------------------------- | ---------------- | ----- | --------------------------------------------------------------------------------------------- |
| `id`                            | `varchar(64)`    | Ya    | PK, hash URL canonical                                                                        |
| `source_id`                     | `varchar(63)`    | Ya    | FK sources; identitas sumber listing                                                          |
| `source_url`                    | `varchar(2048)`  | Ya    | UQ, URL canonical seri                                                                        |
| `slug`                          | `varchar(255)`   | Ya    | UQ bersama source_id, slug seri dari URL                                                      |
| `source_post_id`                | `bigint`         | Tidak | ID WordPress bila tersedia, contoh `343267`                                                   |
| `title`                         | `varchar(512)`   | Ya    | Judul utama, tidak kosong                                                                     |
| `alternative_titles`            | `varchar(512)[]` | Ya    | Default `{}`, unik dan tidak mengulang judul utama                                            |
| `description_text`              | `text`           | Tidak | Sinopsis teks                                                                                 |
| `description_html`              | `text`           | Tidak | Sinopsis HTML bersih                                                                          |
| `author_name`                   | `varchar(512)`   | Tidak | Penulis karya; v1 mempertahankan nilai sumber tanpa memecah nama secara spekulatif            |
| `country_name`                  | `varchar(100)`   | Tidak | Negara asal yang ditampilkan                                                                  |
| `novel_type`                    | `varchar(32)`    | Tidak | Nilai sumber, misalnya Web Novel / Light Novel                                                |
| `source_status`                 | `varchar(64)`    | Tidak | Label sumber, misalnya Ongoing / Completed                                                    |
| `content_language`              | `varchar(63)`    | Tidak | Bahasa isi bila ada bukti eksplisit; `id` dari label Bahasa Indonesia, bukan dari negara asal |
| `source_language`               | `varchar(63)`    | Tidak | Klaim bahasa dokumen/tema, contoh `en-US`                                                     |
| `publication_raw`               | `varchar(255)`   | Tidak | Teks Published asli, contoh `2023`                                                            |
| `publication_year`              | `smallint`       | Tidak | Tahun yang dapat diurai, CHECK BETWEEN 1 AND 9999; tidak mengarang tanggal lengkap            |
| `declared_chapter_count_raw`    | `varchar(100)`   | Tidak | Contoh `? Chapter`                                                                            |
| `declared_chapter_count`        | `integer`        | Tidak | Jumlah total yang diklaim bila jelas berupa angka; CHECK >= 0                                 |
| `rating_value`                  | `numeric(6,3)`   | Tidak | Nilai rating sumber, tidak dikonversi ke skala lain                                           |
| `rating_min`, `rating_max`      | `numeric(6,3)`   | Tidak | Rentang yang benar-benar diberikan sumber                                                     |
| `rating_count`                  | `bigint`         | Tidak | CHECK >= 0; kosong bukan nol                                                                  |
| `bookmark_count`                | `bigint`         | Tidak | CHECK >= 0                                                                                    |
| `cover_source_url`              | `varchar(2048)`  | Tidak | URL cover sebelum unduh; bukan og:image generik dari halaman chapter                          |
| `cover_asset_id`                | `varchar(64)`    | Tidak | FK assets; terisi setelah file WebP berhasil tersimpan                                        |
| `source_published_at`           | `timestamptz(3)` | Tidak | Waktu posting halaman seri jika ada; berbeda dari tahun terbit karya                          |
| `source_updated_at`             | `timestamptz(3)` | Tidak | Waktu perubahan halaman seri jika ada                                                         |
| `order_status`                  | `varchar(16)`    | Ya    | `needs_review` / `verified`, default needs_review                                             |
| `inventory_complete`            | `boolean`        | Ya    | Default false; true hanya setelah seluruh pagination inventory berhasil                       |
| `extra_metadata`                | `jsonb`          | Ya    | Default `{}`; label informasi novel tambahan yang belum punya kolom, bukan dump seluruh DOM   |
| `first_seen_at`, `last_seen_at` | `timestamptz(3)` | Ya    | Pertama/terakhir teramati dalam pengambilan valid                                             |
| `metadata_scraped_at`           | `timestamptz(3)` | Ya    | Terakhir metadata novel dibaca lengkap                                                        |
| `created_at`, `updated_at`      | `timestamptz(3)` | Ya    | Waktu insert dan perubahan data tersimpan                                                     |

Jumlah chapter inventory terkini dihitung dari relasi chapters dengan last_seen_at yang sama dengan metadata_scraped_at novel (keduanya ditulis dalam transaksi yang sama); tidak disamakan dengan total yang diklaim sumber. Field baru seperti illustrator/translator disimpan di `extra_metadata` hanya jika benar-benar ditemukan dan dapat dipromosikan ke kolom melalui migrasi berikutnya.

### `chapters`

| Field                                | Tipe             | Wajib | Arti / batasan                                                             |
| ------------------------------------ | ---------------- | ----- | -------------------------------------------------------------------------- |
| `id`                                 | `varchar(64)`    | Ya    | PK, hash URL canonical                                                     |
| `novel_id`                           | `varchar(64)`    | Ya    | FK novels                                                                  |
| `source_url`                         | `varchar(2048)`  | Ya    | UQ; identitas bukan nomor chapter                                          |
| `raw_label`                          | `varchar(1024)`  | Ya    | Label daftar asli tanpa span tanggal                                       |
| `title`                              | `varchar(512)`   | Tidak | Heading halaman chapter setelah dikunjungi                                 |
| `raw_index`                          | `integer`        | Ya    | Posisi DOM inventory, CHECK >= 0                                           |
| `number_candidates`                  | `varchar(64)[]`  | Ya    | Default `{}`; nomor seperti `2.10` tidak dipaksa menjadi decimal           |
| `kind`                               | `varchar(16)`    | Ya    | prologue / main / extra / side_story / unknown                             |
| `sequence_index`                     | `integer`        | Tidak | Urutan baca final, CHECK >= 0; NULL jika belum verified                    |
| `listed_published_date`              | `date`           | Tidak | Tanggal dari daftar, tanpa jam                                             |
| `listed_published_raw`               | `varchar(100)`   | Tidak | Label tanggal asli untuk pemeriksaan parsing                               |
| `source_published_at`                | `timestamptz(3)` | Tidak | Waktu posting halaman chapter bila tersedia                                |
| `source_updated_at`                  | `timestamptz(3)` | Tidak | Waktu edit dari sumber                                                     |
| `uploader_name`                      | `varchar(255)`   | Tidak | Akun pengunggah situs; bukan author novel                                  |
| `source_prev_url`, `source_next_url` | `varchar(2048)`  | Tidak | Navigasi sumber; URL dipertahankan meskipun chapter target belum tersimpan |
| `content_html`                       | `text`           | Tidak | Isi HTML bersih tanpa tag img/picture atau referensi ilustrasi             |
| `content_text`                       | `text`           | Tidak | Teks narasi dengan batas paragraf, tanpa menu/iklan/komentar               |
| `content_hash`                       | `varchar(64)`    | Tidak | SHA-256 HTML bersih dan daftar digest aset terurut                         |
| `content_status`                     | `varchar(16)`    | Ya    | pending / complete, default pending                                        |
| `content_scraped_at`                 | `timestamptz(3)` | Tidak | Waktu isi terakhir berhasil diambil                                        |
| `last_attempt_at`                    | `timestamptz(3)` | Tidak | Waktu percobaan pengambilan terakhir                                       |
| `last_error`                         | `varchar(1024)`  | Tidak | Pesan terkontrol tanpa token/isi narasi; NULL setelah berhasil             |
| `last_seen_at`                       | `timestamptz(3)` | Ya    | Terakhir tercakup inventory valid                                          |
| `created_at`, `updated_at`           | `timestamptz(3)` | Ya    | Waktu penyimpanan dan perubahan                                            |

CHECK: status complete memerlukan HTML/teks tidak kosong, hash valid dan content_scraped_at. Chapter pending belum memiliki isi. Jika refresh gagal, konten lama yang complete tetap tersimpan, sementara last_error mencatat kegagalan terbaru. Urutan baca tidak berasal dari sorting judul, URL atau tanggal. Nomor ganda dan side story tetap menjadi record terpisah.

### `genres`, `tags` dan tabel penghubung

`genres` dan `tags` masing-masing memiliki struktur berikut; keduanya tetap tabel terpisah karena sumber membedakan taksonominya.

| Field                      | Tipe             | Wajib | Arti / batasan                                 |
| -------------------------- | ---------------- | ----- | ---------------------------------------------- |
| `source_id`                | `varchar(63)`    | Ya    | FK sources; bagian PK bersama slug             |
| `slug`                     | `varchar(255)`   | Ya    | PK bersama source_id, dari URL taxonomy sumber |
| `name`                     | `varchar(255)`   | Ya    | Nama tampilan, tidak kosong                    |
| `source_url`               | `varchar(2048)`  | Ya    | UQ, URL taxonomy canonical                     |
| `created_at`, `updated_at` | `timestamptz(3)` | Ya    | Waktu penyimpanan/perubahan                    |

`novel_genres`: novel_id varchar(64), source_id varchar(63), genre_slug varchar(255); PK (novel_id, genre_slug). `novel_tags`: novel_id varchar(64), source_id varchar(63), tag_slug varchar(255); PK (novel_id, tag_slug). Semua wajib. FK (novel_id, source_id) mengarah ke novels(id, source_id) dengan ON DELETE CASCADE; FK (source_id, genre_slug/tag_slug) mengarah ke taxonomy sumber yang sama. Ini mencegah relasi silang situs. Penghapusan taxonomy yang masih dipakai ditolak.

### `assets` dan `chapter_assets`

| Field assets      | Tipe             | Wajib | Arti / batasan                                                     |
| ----------------- | ---------------- | ----- | ------------------------------------------------------------------ |
| `id`              | `varchar(64)`    | Ya    | PK, SHA-256 byte WebP hasil konversi; dedup file berdasarkan hasil |
| `storage_key`     | `varchar(255)`   | Ya    | UQ, path relatif `assets/<hash>.webp`, tanpa path absolut komputer |
| `mime_type`       | `varchar(32)`    | Ya    | CHECK = image/webp                                                 |
| `byte_size`       | `bigint`         | Ya    | CHECK > 0                                                          |
| `width`, `height` | `integer`        | Ya    | CHECK > 0                                                          |
| `created_at`      | `timestamptz(3)` | Ya    | Waktu file pertama tersimpan                                       |

URL asal cover berada di novels. Tabel chapter_assets dipertahankan untuk kompatibilitas data versi lama; scraper katalog saat ini tidak menambahkan ilustrasi chapter. Struktur legacy: `chapter_assets` menyimpan `chapter_id varchar(64) FK`, `position integer >= 0`, `asset_id varchar(64) FK`, `source_url varchar(2048) NOT NULL`, `alt_text varchar(1024) NULL`. PK `(chapter_id, position)`; gambar yang sama boleh dipakai beberapa kali, sehingga asset_id tidak unique pada relasi. Semua field kecuali alt_text wajib.

Konversi katalog memakai Sharp WebP lossless, orientasi dinormalisasi, tanpa resize; ini menjaga kualitas cover. Animasi dipertahankan jika ada dan berhasil divalidasi. Tulis file secara atomik sebelum commit referensi DB; kegagalan transaksi boleh menyisakan file tanpa referensi yang dapat dibersihkan kemudian, tetapi tidak boleh membuat record complete menunjuk file yang belum tersedia. Gambar isi chapter dibuang sebelum validasi URL/pengambilan sehingga kegagalan CDN ilustrasi tidak menghentikan chapter. Cover opsional boleh NULL.

Pipeline EPUB tetap memakai kontrak PNG saat ini. Penambahan WebP katalog tidak mengubah cache/validator EPUB lama. Pemakaian aset katalog untuk EPUB di masa depan perlu adapter konversi tersendiri.

## Constraint, index dan perilaku sinkronisasi

- URL novel wajib unique, slug unique per source_id; judul tidak unique. Novel tidak digabung berdasarkan kemiripan judul. Alias di judul chapter tidak membuat novel baru jika chapter ditemukan di daftar resmi seri.
- Unique `(novel_id, sequence_index)` dibuat DEFERRABLE INITIALLY DEFERRED agar reorder dalam satu transaksi aman. Nilai NULL boleh lebih dari satu. Penetapan verified dan sequence final disimpan atomik setelah audit; inventory berubah mengembalikan status needs_review dan mengosongkan sequence sebelum penerapan order baru.
- Semua FK diindeks: chapters(novel_id), novel_genres(source_id,genre_slug), novel_tags(source_id,tag_slug), chapter_assets(asset_id), novels(cover_asset_id). PK tabel penghubung sudah mencakup arah pencarian berdasarkan novel/chapter.
- Tambahkan index novels(source_status), chapters(novel_id, content_status) untuk filter status/resume, serta index title untuk lookup urut judul. Full-text search dan index JSONB menyusul bila kebutuhan query sudah jelas.
- FK chapters -> novels dan chapter_assets -> chapters memakai ON DELETE CASCADE untuk penghapusan manual eksplisit. Referensi asset memakai ON DELETE RESTRICT. Scraper sendiri tidak menghapus record hanya karena sementara tidak ditemukan atau suatu halaman gagal.
- Daftar genre/tag diganti atomik hanya setelah parsing metadata lengkap. Upsert chapter berdasarkan URL; perpindahan chapter ke novel berbeda dianggap konflik untuk diperiksa, bukan diam-diam dipindahkan.
- Isi terbaru menggantikan versi lama hanya setelah seluruh validasi berhasil. Hash sama tidak membuat revisi; content_scraped_at boleh diperbarui sebagai bukti pengambilan. updated_at hanya berubah jika payload bisnis berubah, bukan sekadar waktu pengamatan.
- Teks unknown seperti `? Chapter` tetap tersimpan di field raw, angka normalisasinya NULL. Nilai hilang tidak diisi nol/tanggal hari ini. Tanggal daftar diparse DD/MM/YYYY secara ketat; timestamp berzona memakai timestamptz dan ditampilkan sesuai zona pemakai.
- Metadata waktu chapter: utamakan article:published_time/modified_time; fallback ke JSON-LD WebPage/BlogPosting dengan URL canonical cocok. Pemilihan mengikuti prioritas tersebut dan tidak mengambil datePublished dari WebSite/Organization yang berbeda. Payload sumber terpilih/provenance parsing dapat ditaruh pada extra_metadata novel; diagnostik chapter tetap menggunakan fasilitas laporan job saat implementasi.
- Tidak mengasumsikan metadata bahasa tema benar. content_language hanya diisi dari label bahasa eksplisit atau metadata isi yang telah diverifikasi; jika tidak ada bukti, NULL.
- `publication_raw` tetap mempertahankan informasi Published yang lebih rinci pada seri lain; v1 hanya menormalisasi tahun yang jelas. Tanggal posting seri memiliki field tersendiri dan tidak diisi dari tahun karya.

## Implementasi dan verifikasi

- Migrasi 002 mem-backfill data SakuraNovel lama dan mengganti uniqueness menjadi per sumber tanpa menghapus isi; kedua jalur fresh install/upgrade data lama diuji. Migrasi bertransaksi dan checksum; adapter PostgreSQL memakai pool terpusat, query berparameter serta transaksi satu client. Konfigurasi DATABASE_URL/TLS/storage tersedia di .env.example.
- catalog:sync mengambil satu seri, catalog:import memakai HTML lokal, catalog:crawl mengikuti halaman /daftar-novel/ dan pagination yang ditemukan. Semua memakai source/browser/parser/audit/sanitizer yang dibagikan dengan workflow EPUB.
- Resume membandingkan URL/ID, label/tanggal daftar, status complete dan marker retry di last_error. Inventory identik dengan seluruh isi reusable dilewati; perbedaan count/URL dan chapter pending diproses selektif. Label/tanggal yang berubah menandai isi lama untuk diambil ulang secara durable. Tidak memeriksa ilustrasi chapter dan tidak menyimpan riwayat revisi. Discovery lengkap disimpan sebagai job unik di crawl_jobs sebelum worker mulai. Resume memakai antrean durable; discovery yang terputus sebelum selesai diulang.
- Tes offline memakai dua HTML aktual; tes PostgreSQL terisolasi membuktikan migrasi, impor berulang, rollback, batas varchar, tanggal, reorder, relasi taxonomy/cover serta pengabaian gambar chapter. Tes Native Messaging sintetis juga terhubung sampai PostgreSQL. Parser daftar-novel sudah diuji memakai HTML pengguna berisi 360 URL seri unik; satu judul live telah diverifikasi 43/43 chapter beserta metadata/genre/tag dan cover WebP; eksekusi seluruh katalog belum dibuktikan.

Kriteria penerimaan fixture: satu novel dengan author 에르훗, tahun 2023, total klaim NULL dan raw `? Chapter`, 5 genre, 17 tag, inventory dideduplikasi dari 46 tautan, serta chapter 43 dengan timestamp sumber yang akurat. HTML/teks chapter dipertahankan tanpa iklan/menu/script/komentar; bahasa tema en-US tidak otomatis menjadi bahasa narasi. Pengujian fixture tidak membuktikan seluruh situs sudah tercakup.

## Referensi

- Bukti utama: [halaman seri](../examples/page%20title%20novel.html) dan [halaman chapter](../examples/page%20detail%20novel.html) yang diberikan pengguna; tidak mengeksekusi script dari HTML tersebut.
- [PostgreSQL: character types](https://www.postgresql.org/docs/18/datatype-character.html): varchar membatasi karakter, text untuk isi panjang, tanpa klaim percepatan intrinsik dan tanpa blank-padding char.
- [PostgreSQL: numeric types](https://www.postgresql.org/docs/18/datatype-numeric.html): rentang integer/bigint dan numeric exact.
- [PostgreSQL: date/time](https://www.postgresql.org/docs/18/datatype-datetime.html): pemisahan date dan timestamp with time zone.
- [PostgreSQL: constraints](https://www.postgresql.org/docs/18/ddl-constraints.html): foreign key, unique, check dan deferred constraints.
- [Sharp: WebP output](https://sharp.pixelplumbing.com/api-output/#webp): konversi WebP dengan opsi lossless.


## Antrean worker (migrasi 003)

`crawl_runs` memakai UUID, source_id varchar(63), start_url varchar(2048), options jsonb dan state varchar(24). Timestamp memakai timestamptz(3); last_error varchar(1024). Partial unique index membatasi satu run discovering/running/paused per sumber. Coordinator UUID dan leased_until melindungi takeover; next_request_at menyimpan cooldown sumber (Retry-After/backoff) yang bertahan saat resume; jeda normal disimpan per worker dalam memori, sehingga request antar worker dapat berjalan bersamaan. Options mengikat scope resume, sedangkan jumlah worker boleh berubah.

`crawl_jobs` memakai UUID, run_id/source_id, novel_url varchar(2048), ordinal integer, state varchar(24), worker_id varchar(63), lease_version bigint, failure_count smallint, progress jsonb dan timestamp lease/heartbeat/retry. Unique (run_id,source_id,novel_url) menghapus duplikat; partial unique (source_id,novel_url) membatasi satu job running/waiting_verification. Claim memakai FOR UPDATE SKIP LOCKED. Tidak ada transaksi yang menunggu network/browser.

Inventory/content/error/progress/finish melakukan validasi coordinator dan job/version/lease dalam transaksi penulisan yang sama. Heartbeat 10 detik, lease 120 detik; pemilik yang sudah tidak berlaku ditolak. Pause menaikkan versi lease dan mengembalikan pekerjaan aktif ke antrean tanpa menghabiskan retry. Crash takeover memakai hitungan kegagalan terbatas. Koneksi sumber didaftarkan lewat lock pendek; transaksi antar novel tidak memegang lock sumber yang menserialkan seluruh scraping. Status dibaca dengan snapshot repeatable read; JSON laporan hanyalah salinan serial dari database.


## Publikasi cover R2 (migrasi 004)

`asset_publications` memisahkan file lokal immutable (`assets`) dari tujuan publik yang dapat dikonfigurasi. Primary key `asset_id varchar(64)` juga foreign key ke assets dengan ON DELETE CASCADE. Kolom lain: provider varchar(16), bucket varchar(63), object_key varchar(1024), public_url varchar(2048), uploaded_at timestamptz(3). V1 mendukung provider r2; satu asset mempunyai satu tujuan publik aktif. Referensi disimpan setelah upload/HEAD berhasil, bukan sebelumnya. Upsert tujuan yang sama tidak mengubah timestamp; perubahan lokasi/URL memperbarui timestamp pendaftarannya. Key dan URL tidak memuat kredensial.

View `catalog_novel_covers` melakukan LEFT JOIN novels → assets → asset_publications dan menyediakan novel_id, asset_id, storage_key, mime_type, byte_size, width, height, provider, bucket, object_key, cover_url, uploaded_at. Novel tanpa cover atau cover yang belum dipublikasikan menghasilkan cover_url NULL. Backend membaca view untuk menyajikan URL publik; kredensial upload tidak diperlukan untuk menampilkan gambar.

Publikasi selama scraping merupakan bagian transaksi saveInventory yang sudah memeriksa lease job; respons worker lama ditolak sebelum menulis asset/publication/novel. Command catalog:upload-covers hanya memperbarui publikasi cover yang sudah direferensikan novel, tanpa mengubah inventory, konten chapter atau antrean crawl. Command ini memakai process lock untuk mencegah CLI lain pada bridge/data directory yang sama. File lokal tetap dipertahankan; penghapusan object lama dan lifecycle bucket tidak dilakukan otomatis.
