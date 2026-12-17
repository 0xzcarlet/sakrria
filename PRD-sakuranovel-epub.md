# PRD — sakuranovel-epub

> Perubahan requirement oleh pengguna pada sesi implementasi: hapus gerbang catatan izin `access-records` dari `plan`/`run` dan jadikan `rights.statement` importer opsional. Requirement izin administratif di dokumen asli di bawah sudah digantikan keputusan ini. Validasi URL, batas host, jeda, penolakan situs, verifikasi manual, audit order, cache dan validasi EPUB tetap berjalan.


**Versi:** 1.0 · **Tanggal riset:** 17 Desember 2026 · **Status:** Ready for implementation dengan preflight akses  
**Target:** CLI desktop lokal, macOS/Windows/Linux; EPUB untuk e-reader seperti Bigme B6.  
**Prioritas utama:** integritas urutan dan kelengkapan > kecepatan.

## 1. Ringkasan produk

Buat CLI yang menerima satu URL halaman seri novel. Untuk konten yang memang diizinkan untuk diunduh dan disimpan sebagai EPUB, CLI membaca daftar chapter, memverifikasi urutannya, mengumpulkan chapter yang lengkap, menyimpan checkpoint, lalu menghasilkan **satu file EPUB per judul seri** (termasuk prolog dan side story yang termasuk daftar seri). Bahasa dan isi mengikuti sumber; tidak ada translasi atau ringkasan AI.

Browser terlihat oleh pengguna. Jika muncul human verification, proses dijeda dan pengguna menyelesaikan verifikasi sendiri. Setelah halaman yang dimaksud dapat diakses secara sah, pekerjaan dilanjutkan otomatis. Jika akses otomatis atau penyalinan tidak diizinkan, hentikan pengambilan; tetap dukung pembuatan EPUB offline dari HTML/XHTML milik pengguna atau berlisensi. Akses publik tidak otomatis berarti izin menyalin.

### 1.1 Problem statement

- Web reader tidak nyaman untuk membaca ratusan chapter pada e-reader.
- Proses panjang bisa terputus oleh jaringan, challenge atau browser ditutup.
- Nomor chapter sumber bisa ganda, memiliki dua nomor, atau hilang.
- EPUB yang berhasil dibuka belum tentu lengkap atau benar urutannya.

### 1.2 Success metrics

| Metrik | Target MVP |
|---|---|
| Output | 1 seri = 1 EPUB; bukan 1 file/chapter |
| Integritas urutan | 100% sesuai manifest final yang tervalidasi |
| Kelengkapan | Jumlah chapter valid = jumlah chapter yang diwajibkan manifest; 0 chapter kosong/placeholder |
| Deduplikasi | Tidak ada penggandaan URL identik atau isi duplikat yang belum direview |
| Resume | Setelah interupsi, chapter valid yang sudah tersimpan tidak diproses ulang dalam snapshot yang sama |
| Standar | EPUB 3, EPUBCheck tanpa error; TOC dan spine urut |
| Beban situs | Satu navigasi aktif; jeda konservatif; hormati rate limit dan kebijakan akses |
| Operasi | Satu command untuk normal path, tanpa DB server, web UI, login otomatis atau layanan eksternal |

## 2. Riset dan referensi

### 2.1 Temuan langsung di SakuraNovel

URL contoh: [A Regressor’s Tale of Cultivation](https://sakuranovel.id/series/a-regressors-tale-of-cultivation/).

Inspeksi browser read-only tanggal 17 Desember 2026: halaman awal sempat menunjukkan pemeriksaan keamanan Cloudflare, kemudian halaman seri tampil normal. Berikut hasil observasi struktur; ini bukan jaminan bahwa markup akan tetap sama.

| Observasi | Implikasi |
|---|---|
| Heading “Chapter List” di dalam `.series-chapter`; list `ul.series-chapterlists` | Scope discovery hanya ke daftar resmi seri, bukan seluruh anchor halaman |
| 838 anchor dengan URL path unik dalam list; entri pertama berlabel 831 dan terakhir 0 | Daftar terlihat berorientasi terbaru → terlama; jangan hardcode 838 atau mengasumsikan 832 chapter |
| Metadata total chapter pada halaman ditampilkan sebagai “?” walaupun status seri Completed | Jumlah aktual berasal dari inventory, bukan metadata status |
| 49 label mengandung lebih dari satu token nomor “Chapter”; 6 kelompok nomor pertama muncul ganda | Regex pertama saja tidak cukup untuk menetapkan urutan |
| Audit nomor integer pertama menemukan indikasi gap 143, 340, 827; nomor ganda 142, 240, 804–807 | Gap dan duplicate label wajib diverifikasi sebagai data sumber, bukan dinormalisasi diam-diam |
| Halaman contoh chapter 0: `h2.title-chapter`, `#chapter-content` (146 paragraf langsung), tautan `rel="next"` berlabel “Selanjutnya” | Kandidat selector chapter; ambil kontainer isi utuh dan cek identitas halaman serta navigasi |
| Prolog bernomor 0; terdapat side story dan labeling yang tidak konsisten | Jangan regex hanya chapter positif; preserve label asli dan kelompok tambahan |

Angka audit didapat dari label daftar (nomor pertama sebagai heuristik), bukan konfirmasi bahwa chapter tertentu benar-benar hilang atau ganda secara isi. Tidak ada pengunduhan massal atau pencocokan teks 838 chapter dalam riset ini. Selector chapter baru divalidasi pada satu halaman awal; variasi lain, pagination alternatif, status lisensi terjemahan, izin otomasi, robots.txt dan ketentuan situs belum terverifikasi. Jangan menganggap status Completed sebagai bukti kelengkapan karya/terjemahan. Sebelum live run, verifikasi izin yang berlaku.

### 2.2 Referensi repo milik Zull

Repo dibaca melalui GitHub; tidak ada perubahan atau push.

| Repo / file | Temuan | Keputusan reuse |
|---|---|---|
| [watpaddpub](https://github.com/0xzcarlet/watpaddpub) — [README](https://github.com/0xzcarlet/watpaddpub/blob/main/README.md), [package.json](https://github.com/0xzcarlet/watpaddpub/blob/main/package.json) | CLI local TypeScript, Node 24+, Playwright, Commander, Cheerio, fflate, fast-xml-parser, Sharp | Referensi utama arsitektur dan style project |
| [browser.ts](https://github.com/0xzcarlet/watpaddpub/blob/main/src/browser.ts) | Browser terlihat, profil terisolasi, delay, interaksi user manual ketika verification | Reuse pola lifecycle/lock/manual handoff; jangan copy detektor/selector spesifik Wattpad |
| [download.ts](https://github.com/0xzcarlet/watpaddpub/blob/main/src/download.ts) | Adapter Source, fingerprint metadata, cache, verifikasi sebelum terbit | Reuse konsep interface dan checkpoint; tambah order audit & kebijakan freshness eksplisit |
| [epub.ts](https://github.com/0xzcarlet/watpaddpub/blob/main/src/epub.ts) | XHTML, ZIP, manifest, spine, nav, validasi XML, publikasi atomik | Reuse generator setelah generalisasi metadata dan tes EPUBCheck |
| [cli.ts](https://github.com/0xzcarlet/watpaddpub/blob/main/src/cli.ts) | Commander, data directory, process lock, signal handling | Reuse pola CLI dan cleanup |
| [novel-scraper](https://github.com/0xzcarlet/novel-scraper) — [README](https://github.com/0xzcarlet/novel-scraper/blob/main/README.md), [novel_scraper.py](https://github.com/0xzcarlet/novel-scraper/blob/main/novel_scraper.py) | Python scraper Mangafre; riwayat bug daftar terpotong, chapter tidak berurutan, isi hanya 1 paragraf. Source lama memiliki early exit berdasarkan jumlah entri baru dan exception | Reuse pelajaran pagination, dedup dan ekstraksi penuh; jangan copy strategi early exit yang dapat menghasilkan manifest parsial |
| [anime-scraper](https://github.com/0xzcarlet/anime-scraper) — README | Idempotency, rate limit, retry, pemisahan parser/fetcher | Reuse konsep, tetapi DB server tidak diperlukan |
| [epub-translator](https://github.com/0xzcarlet/epub-translator) dan [setup-ereader](https://github.com/0xzcarlet/setup-ereader) — README | Workflow EPUB dan distribusi file pada e-reader | EPUB lokal sebagai kontrak output; translasi/deploy bukan scope |

Referensi teknis: [Playwright BrowserType](https://playwright.dev/docs/api/class-browsertype#browser-type-launch-persistent-context), [W3C EPUB 3.3](https://www.w3.org/TR/epub-33/), [EPUBCheck](https://github.com/w3c/epubcheck).

## 3. Scope dan non-goals

**P0 (wajib):**
- CLI satu URL seri; adapter untuk sumber yang mengizinkan automasi dan export, juga importer lokal untuk HTML/XHTML yang sah.
- Preflight akses/izin, browser GUI, pause untuk manual verification, stop pada explicit denial.
- Discovery seluruh list, snapshot manifest, audit nomor, stable chapter identity dan validasi reading order.
- Pengumpulan sequential, retry terbatas, checkpoint per chapter, status/resume.
- Sanitasi HTML tanpa mengubah isi narasi; cover opsional, ilustrasi isi wajib disertakan jika tersedia dan diizinkan.
- Satu EPUB offline, metadata, clickable TOC, reading order, validasi ketat, atomic publish.
- Automated tests dengan fixture sintetis (tanpa menyalin isi novel ke repo).

**P1 (setelah MVP):** batch URL dari file, recheck terjadwal atas cache yang diizinkan, statistik ETA, opsi pemilihan rentang dengan output terlabel parsial, fitur refresh selektif dengan validator versi sumber, adapter situs lain.

**Out of scope:** SaaS, REST API, database server, mobile app, upload hasil ke setup-ereader/GitHub, AI translation, parallel scraping, CAPTCHA solver, CAPTCHA service, stealth/fingerprint spoofing, proxy rotation, manipulasi cookie/token, paywall bypass, akses melalui endpoint tersembunyi atau redistribusi konten tanpa izin.

## 4. Technical decision

**Stack:** Node.js 24+ / TypeScript (strict, ESM), Commander, Playwright (headed), Cheerio untuk parsing HTML lokal, fflate untuk ZIP, fast-xml-parser untuk validasi XML, Sharp bila perlu konversi gambar, node:test + tsx untuk testing. Pin versi aktual yang kompatibel di package-lock.json; jangan meng-copy angka versi dependency secara buta. Gunakan Chrome yang kompatibel pada macOS lama jika Chromium resmi yang dibundel tidak tersedia (bukan untuk menghindari challenge).

**Architecture:** modular monolith, satu process lock per data directory. Tidak perlu Redis/PostgreSQL/MySQL. JSON atomic files cukup untuk ratusan hingga 1.000+ entri. Gunakan filesystem privat dan streaming per chapter selama pengumpulan; jangan memuat semua DOM sekaligus.

```text
CLI
 ├─ Policy preflight / user permission
 ├─ Source adapter (browser or authorized local import)
 │   └─ Manual verification state
 ├─ Discovery → Inventory → Order audit → Approved manifest
 ├─ Sequential collector → Sanitizer → Validator → Atomic chapter cache
 └─ Offline EPUB builder → ZIP/XML / order validation → Atomic publish
```

### 4.1 Struktur repo yang disarankan

```text
sakuranovel-epub/
├── README.md
├── PRD.md
├── package.json / package-lock.json / tsconfig.json
├── .gitignore
├── src/
│   ├── cli.ts
│   ├── types.ts
│   ├── config.ts
│   ├── policy.ts
│   ├── browser.ts
│   ├── sources/
│   │   ├── source.ts
│   │   ├── sakuranovel.ts
│   │   └── local.ts
│   ├── discovery.ts
│   ├── order.ts
│   ├── content.ts
│   ├── assets.ts
│   ├── cache.ts
│   ├── lock.ts
│   ├── pipeline.ts
│   ├── epub.ts
│   ├── validate.ts
│   └── util.ts
└── test/
    ├── fixtures/        # HTML sintetis saja; tidak menyertakan konten novel asli
    ├── order.test.ts
    ├── source.test.ts
    ├── browser.test.ts
    ├── cache.test.ts
    ├── pipeline.test.ts
    └── epub.test.ts
```

### 4.2 CLI contract

Nama binary: `sakuranovel-epub`. Contoh URL di bawah hanya dipakai untuk live run jika preflight izin lolos. Selama pengembangan gunakan fixture dan importer lokal.

```bash
npm ci
npm run build
npm run browser:install
npm link
sakuranovel-epub plan "<series-url>"           # daftar + audit metadata saja
sakuranovel-epub run "<series-url>"            # workflow lengkap; resume default
sakuranovel-epub run "<series-url>" --review ./order-review.json
sakuranovel-epub status "<series-url>"         # lokal, tidak menghubungi sumber
sakuranovel-epub build "<series-url>" -o ./output/book.epub  # offline dari cache valid
sakuranovel-epub import ./manifest-local.json -o ./output/book.epub
```

| Opsi | Default / kontrak |
|---|---|
| `-o, --output <path>` | `./output/<safe-series-title>.epub`; sanitasi nama/path, ekstensi epub wajib |
| `--data-dir <dir>` | `~/.sakuranovel-epub`; tidak di dalam Git |
| `--review <file>` | File review order valid untuk fingerprint inventory tertentu |
| `--refresh` | Run baru dengan snapshot baru; validasi ulang data sesuai izin dan metadata; cache tanpa validator freshness tidak diklaim mutakhir |
| `--overwrite` | False; file lama tidak pernah dihapus sebelum hasil baru valid |
| `--delay-ms <n>` | Minimal konservatif 3000 ms, naik jika situs mensyaratkan dan pada rate limit; satu request/navigasi aktif untuk dokumen |
| `--verbose` | False; log detail tanpa cookies, HTML buku, token, judul yang mengandung spoiler atau signed URL |

Exit code: 0 sukses; 1 internal/error jaringan akhir; 2 input/config tidak valid; 3 review order dibutuhkan; 4 akses/izin ditolak atau belum terkonfirmasi; 5 validasi EPUB gagal; 130 interupsi. Status tidak boleh menyebut “complete” selama manifest/review/cache belum valid.

## 5. Functional requirements

### FR-01 — Input dan akses (P0)

- Validasi HTTPS, hostname dan pola halaman seri. Reject kredensial dalam URL, redirect off-domain yang tidak diizinkan, file/data URL, localhost dan path berbahaya.
- Sebelum automatisasi jaringan dan export, catat hasil pemeriksaan aturan akses dan otorisasi penggunaan konten (sumber, tanggal, cakupan, alasan). Jika tidak dapat memastikan izin atau terdapat larangan, fail closed; tawarkan importer konten lokal yang berhak digunakan. Tidak ada flag untuk mengabaikan larangan.
- Jangan crawl seluruh domain, halaman lain, akun pribadi, atau tautan iklan. Batasi aset pada host yang diizinkan.
- Data sesi dan hasil EPUB bersifat lokal/privat; jangan upload ke server atau repository.

### FR-02 — Human-in-the-loop (P0)

- Bukalah browser yang terlihat dengan profil khusus project, bukan profil utama pengguna. Human verification terjadi melalui mekanisme asli situs.
- Ketika halaman sedang melakukan pemeriksaan atau meminta tindakan manusia, checkpoint pekerjaan dan transisikan state ke `WAITING_VERIFICATION`. Beri pesan terminal yang jelas dan hentikan antrean navigasi.
- Pengguna melakukan verifikasi secara manual. Tool **tidak** mengotomatisasi challenge, mengubah fingerprint, mengekspor cookie, memutar IP, atau memuat ulang berulang.
- Resume hanya jika halaman target yang terotorisasi tampil normal dan identitas/struktur halaman lulus pemeriksaan. Jika situs menyatakan automasi ditolak atau verifikasi gagal, hentikan dan simpan progres; jangan mencoba jalur alternatif.
- Selama menunggu, observasi state halaman yang sedang terbuka tanpa request ulang; Ctrl+C atau browser ditutup → stop aman. Timeout opsional tidak menghapus cache.
- Challenge bisa muncul pada tahap discovery ataupun chapter collection. Uji keduanya di fixture.

### FR-03 — Discovery (P0)

- Ambil metadata seri: judul, penulis (jika tidak diketahui, jangan mengarang), bahasa, URL sumber, status, cover jika sah disertakan.
- Adapter mengisolasi selector yang telah diobservasi; jangan mengandalkan selector generic seperti seluruh `body`. Validasi bahwa list relevan dengan seri.
- Ambil seluruh inventory yang tersedia secara sah. Jika situs menyajikan halaman tambahan/pagination normal yang mengizinkan penggunaan tersebut, ikuti hanya navigasi yang benar-benar ditemukan; stop pada akhir yang terkonfirmasi. Limit keselamatan harus menghasilkan error/incomplete, bukan success.
- Simpan label asli, URL kanonik, posisi DOM, semua kandidat nomor dan klasifikasi prolog/main/extra/side story/unknown. URL kanonik harus didasarkan pada link asli; jangan menebak URL untuk chapter yang tidak terdaftar.
- Deduplikasi berdasarkan URL kanonik saja pada discovery. Hapus fragment dan tracking parameter yang terbukti tidak mengubah identitas; query bermakna jangan dibuang.
- Jumlah yang dilaporkan situs bukan satu-satunya sumber. List kosong/berubah/tidak dikenali → gagal secara eksplisit.

### FR-04 — Order audit: prioritas paling tinggi (P0)

**Jangan sorting judul sebagai string; jangan menjadikan nomor chapter sebagai primary key.**

1. Beri ID stabil berdasarkan hash URL kanonik. Untuk input lokal, gunakan ID unik dari manifest pengguna.
2. Deteksi orientasi daftar dari label numerik yang tidak ambigu; pertahankan raw source order dan metadata. Pada daftar descending yang konsisten, reverse sebagai kandidat urutan. Jangan menganggap angka pertama selalu benar.
3. Untuk label reguler yang konsisten, urutkan numerik secara natural dengan integer + subpart disimpan terpisah (mis. 10, 10.1, 10.2, 11; bukan float yang menyamakan 10.10 dengan 10.1). Prolog sebelum chapter 1. Side story tetap pada posisi yang ditetapkan sumber; side story bernomor terpisah tidak digabung hanya karena nomor sama.
4. Audit konflik: missing integer, duplicate label berbeda URL, banyak nomor dalam satu judul, entri unknown, data identik di URL berbeda, urutan link next/prev yang bertentangan, atau pagination belum selesai. Cross-check navigasi chapter yang sah ketika tersedia; ketiadaan next/prev bukan bukti otomatis bahwa urutan salah atau benar.
5. Jika semua konsisten, tetapkan `sequenceIndex` zero-based yang kontinu dan freeze manifest. Jika masih bisa diverifikasi dengan bukti metadata/navigasi, resolve otomatis dan simpan alasan. Jika ambigu, hasilkan `order-review.json` dengan kandidat, konflik dan fingerprint inventory; stop sebelum menyatakan ordering final. Jangan menebak, silently skip, merge atau mengganti nomor.
6. User boleh mengoreksi mapping urutan dengan review file: exact ordered IDs, alasan setiap konflik, dan penanda gap sumber yang memang tidak tersedia. Buang entri hanya setelah terkonfirmasi duplicate/irrelevant dan ditulis alasannya; entri yang berbeda tetap disertakan. Gap asli yang tidak pernah tersedia harus ditandai di report serta output; **tidak boleh mengklaim seri lengkap**.
7. Verifikasi order lagi setelah pengumpulan. Jika menemukan ketidaksesuaian baru, kembali ke review. EPUB hanya diterbitkan ketika urutan diketahui, semua chapter wajib valid dan tidak ada conflict unresolved. Urutan TOC, spine, cache selection dan file XHTML berasal dari manifest yang sama.

Contoh fixture sintetis:
- DOM descending `[10, 9, …, 2, 1, 0]` → reading order `[0, 1, 2, …, 9, 10]`.
- `[1, 2, 2, 4]` dengan URL berbeda → butuh review nomor 2 ganda dan gap 3; tidak memilih salah satu otomatis.
- `Chapter 7 Chapter 3` → preserve semua kandidat; butuh evidence untuk memutuskan numbering.
- `1, 2, 2.1, 2.10, 3, Extra 1` → urut natural sesuai grup dan urutan sumber.
- `Chapter 20 (3)` → angka 3 bisa bagian judul/arc, bukan chapter; jangan parsing sebagai nomor terpisah.

### FR-05 — Pengumpulan chapter & normalisasi (P0)

- Jika izin sumber telah dikonfirmasi, proses manifest secara sequential. Validasi URL/identitas halaman target, judul, adanya konten yang lengkap dan tidak ada status challenge/lock/error/preview.
- Gunakan kontainer artikel yang telah diverifikasi, bukan one-paragraph regex atau mengambil seluruh halaman. Pertahankan paragraf dan pemisah adegan, line break, blockquote, emphasis, heading, list serta Unicode. Jangan meringkas, menerjemahkan atau memperbaiki kalimat novel.
- Buang navigasi, iklan, komentar, widget, script/form, iframe, event handlers dan style berbahaya; lakukan sanitizer atas allowlist tag/attribute. Escape XML dengan benar.
- Bila konten dipaginasi, semua bagian yang sah harus lengkap dan terbukti milik chapter yang sama. Jika deteksi pagination tidak pasti, hentikan (jangan menyimpan potongan).
- Ilustrasi isi yang berhak disalin disimpan offline dan divalidasi MIME/ukuran, dedup hash, path lokal. Cover opsional; bila tidak berizin atau gagal, omit cover dan beri warning, tidak memakai cover alternatif tanpa izin. Ilustrasi isi yang hilang harus error atau manual review, tidak dilenyapkan diam-diam.
- Gunakan health checks gabungan (non-empty, jumlah paragraf/karakter, struktur, identity, tanda truncation, checksum). Ukuran teks saja bukan proof kelengkapan: chapter pendek asli valid jika evidence cukup.
- Simpan chapter hanya setelah validasi selesai.

### FR-06 — Retry dan resume (P0)

- Error sementara jaringan/timeout/5xx: maksimum 3 retry setelah awal, exponential backoff 5s/15s/45s. 429: gunakan `Retry-After` dan hentikan jika batas atau larangan berlanjut. Akses ditolak/locked/verification gagal/struktur asing: tidak blind retry.
- Jika gagal, catat chapter ID dan error code; default berhenti di item tersebut. Setelah rerun, lanjut dari chapter valid pertama yang belum tersimpan. Tidak menyisipkan halaman “Failed to download” ke EPUB.
- Checkpoint atomik per chapter dan manifest. Untuk resume snapshot yang sama, reuse file lengkap dengan digest dan schema valid; data rusak/mismatch → proses ulang hanya item terkait jika izin masih berlaku.
- Cache freshness: jika sebuah sumber memberi revision/updatedAt yang andal, simpan dan validasi. Jika tidak, reuse hanya untuk melanjutkan snapshot lama yang jelas bertanggal; `--refresh` mengambil snapshot sesuai izin. Jangan menyamakan cache valid dengan versi terbaru situs.
- Recheck inventory sebelum finalisasi online. Jika fingerprint inventory berubah, stop dan minta run baru, bukan mencampur versi. Offline build hanya menyatakan konsisten dengan snapshot cache, bukan versi website saat ini.

### FR-07 — EPUB generation (P0)

- EPUB 3 reflowable, satu file untuk seluruh seri yang terotorisasi. Bahasa `id` untuk sumber Indonesia (atau sesuai sumber); identifier stabil, title, author jika diketahui, source URL, tanggal modifikasi.
- Satu XHTML/chapter (`chapter-000001.xhtml`, dst. berdasarkan sequenceIndex + 1); label heading asli, bukan renumber cerita. TOC clickable dengan daftar chapter sesuai manifest; prolog, main, extra dipertahankan.
- Struktur paket: mimetype pertama dan tanpa kompresi, META-INF/container.xml, OPF metadata+manifest+spine, nav.xhtml, CSS sederhana, aset lokal. Tambahkan NCX jika diperlukan kompatibilitas reader dan valid.
- Font size dan pagination mengikuti e-reader. Tidak ada JS, tracking, eksternal stylesheet, iframe atau gambar remote.
- Sebelum publish: reopen ZIP, parse XML, cek referensi file, identifier unik, urutan spine/nav identik, semua chapter valid dan lengkap sesuai manifest, dan tidak ada aset hilang. Gunakan EPUBCheck pada pengujian/release (tolak error; audit warning).
- Tulis file sementara pada folder output yang sama, validate lalu atomic publish. Jika file sudah ada tanpa overwrite, error. Dengan overwrite, file sebelumnya tetap aman sampai hasil baru valid.
- Output gap yang sudah dikonfirmasi berasal dari sumber (bukan kegagalan collection) harus bernama `<title>-source-incomplete.epub` dan mengandung catatan sumber pada halaman awal dan report; jangan terbitkan EPUB normal yang memberi kesan lengkap. Output dari unresolved gap, conflict atau download failure tidak boleh dibuat.

## 6. Data contract & storage

```ts
type ChapterKind = 'prologue' | 'main' | 'extra' | 'side_story' | 'unknown';
type ChapterStatus = 'pending' | 'complete' | 'failed';
interface ChapterRef {
  id: string;
  url: string;
  rawLabel: string;
  rawIndex: number;
  numberCandidates: string[];
  kind: ChapterKind;
  sequenceIndex: number | null;
}
interface Manifest {
  schemaVersion: 1;
  seriesId: string;
  sourceUrl: string;
  title: string;
  author: string | null;
  language: string;
  discoveredAt: string;
  inventoryFingerprint: string; // ordered raw IDs + labels + available metadata
  orderFingerprint: string | null; // final ordered IDs + review decisions
  orderStatus: 'needs_review' | 'verified';
  sourceCompleteness: 'verified_available_inventory' | 'confirmed_gaps';
  chapters: ChapterRef[]; // includes raw inventory; exclusions recorded separately
  excluded: { id: string; reason: string }[];
}
interface ChapterCache {
  schemaVersion: 1;
  chapterId: string;
  sourceUrl: string;
  inventoryFingerprint: string;
  contentHash: string; // sha256 canonical HTML + referenced asset digests
  fetchedAt: string;
  sourceRevision?: string;
  content: string; // sanitized XHTML fragment
  assets: { path: string; mime: string; digest: string }[];
  status: 'complete';
}
interface OrderReview {
  version: 1;
  inventoryFingerprint: string;
  orderedIds: string[];
  exclusions: { id: string; reason: string }[];
  acceptedSourceGaps: { label: string; evidence: string }[];
  conflictResolutions: { issueId: string; evidence: string }[];
}
```

```text
~/.sakuranovel-epub/
  browser/                       # private browser profile; never share
  process.lock
  access-records/<source>.json
  series/<seriesId>/
    manifest.json
    order-review.json            # only when unresolved
    order-audit.json
    checkpoint.json              # state + count + failed IDs
    chapters/<chapterId>.json
    assets/<sha256>.<ext>
    report.json
./output/<title>.epub
```

Atomic JSON temp+rename; lock PID+ownership, stale lock recovery only when process is proven dead; cleanup on SIGINT/SIGTERM. Private directories/files where OS supports, no passwords/tokens or story content in logs. .gitignore: browser, cache, assets, output, reports containing source data, .env, .tmp.

**Invariant:** cache identity tidak tergantung urutan; `sequenceIndex` tidak pernah menjadi primary key. Validasi review mencakup setiap ID dari inventory tepat sekali pada orderedIds atau exclusions, dan fingerprint wajib match. Order fingerprint dihitung dari final sequence dan decisions; perubahan review menginvalidasi build, bukan otomatis membuang cache konten yang masih cocok.

## 7. State & UX

```text
IDLE → PREFLIGHT → DISCOVERING → AUDITING → COLLECTING
                                                ↓
                                           VALIDATING → BUILDING → COMPLETE
DISCOVERING/COLLECTING → WAITING_VERIFICATION → previous state (normal access)
AUDITING/VALIDATING → NEEDS_REVIEW → rerun with validated review
Any active state → PAUSED/FAILED → rerun (valid checkpoint)
Any state with access denied → BLOCKED (stop)
```

Contoh output terminal (data sintetis, tanpa spoiler):
```text
[PLAN] 1,000 entries | 0-999 | 0 unresolved conflicts
[PROGRESS] 245/1000 verified | cached: 245 | current: sequence 246
[PAUSED] Human verification. Selesaikan di browser yang terlihat.
[RESUME] Halaman yang diminta sudah valid. Melanjutkan pekerjaan.
[CHECK] 1000 valid / 1000 required; nav and spine match.
[DONE] ./output/Example Novel.epub
```

Jika perlu review: tampilkan jumlah jenis konflik, lokasi report, ID dan langkah perbaikan. Jangan print judul chapter masa depan secara default; review file lokal menampung detail yang dibutuhkan.

## 8. Acceptance criteria & test matrix

Seluruh automated tests memakai data asli buatan sendiri atau fixture yang berizin; mock source. Tidak ada CI yang otomatis mendatangi SakuraNovel.

| ID | Skenario | Expected |
|---|---|---|
| AC01 | URL salah, off-domain, izin belum terbukti | Error aman, tidak melakukan collection |
| AC02 | 1.000 chapter descending, prolog 0 | Manifest sequence 0–999; 1 EPUB; 1.000 chapter XHTML |
| AC03 | Duplicated URL di list | URL sama dihitung sekali; audit tercatat |
| AC04 | Nomor ganda berbeda URL, gap dan dua nomor judul | Konflik tidak hilang; review diperlukan bila belum dapat diverifikasi |
| AC05 | Extra/side story, decimal/split, judul unicode | Sequence sesuai manifest dan label asli |
| AC06 | Pagination berulang atau berhenti abnormal | Discovery gagal/incomplete, tidak diterbitkan |
| AC07 | Challenge sebelum discovery dan di tengah pekerjaan | User manual; tidak ada navigasi baru selama pause; resume pada item sama jika akses sah |
| AC08 | Situs explicit menolak automation atau challenge gagal | Stop dan progres aman, tanpa bypass |
| AC09 | Timeout, 429, 5xx lalu pulih | Retry sesuai budget dan Retry-After; tidak menggandakan item |
| AC10 | Ctrl+C atau browser ditutup di tengah chapter | Cache terakhir valid tetap ada; rerun melanjutkan snapshot |
| AC11 | Checkpoint corrupt / inventory berubah / review basi | Revalidasi atau stop; tidak menghasilkan versi campuran |
| AC12 | HTML panjang multi-paragraf, emphasis, Unicode | Tidak terpotong, paragraf & struktur bertahan |
| AC13 | Wrong chapter, error page 200, empty/preview, truncation | Tidak disimpan sebagai complete; tidak memfinalisasi EPUB |
| AC14 | Isi duplikat beda URL | Tandai untuk review; tidak auto-delete teks |
| AC15 | Asset hilang atau link referensi rusak | Fail untuk ilustrasi isi; cover opsional dapat omit dengan warning |
| AC16 | ZIP dan XML invalid; TOC/spine tidak sesuai | Gagal validasi, output lama tidak berubah |
| AC17 | Output sudah ada | Tanpa overwrite gagal; overwrite valid atomic |
| AC18 | Gap sumber terkonfirmasi | Report jelas dan output SOURCE-INCOMPLETE; tidak mengklaim lengkap |
| AC19 | 1.200 chapter sintetis pada e-reader | EPUBCheck 0 error; offline reader bisa membuka awal/tengah/akhir serta TOC |
| AC20 | Import lokal tanpa akses internet | EPUB valid dan dapat dibaca offline |

## 9. Implementation roadmap (untuk coding agent)

Urutan pengerjaan wajib; jangan langsung menulis scraper end-to-end sebelum order dan EPUB generator diuji.

1. **Scaffold + reuse audit** — baca repo watpaddpub, khususnya package.json, types/util/lock, browser, download, epub dan test. Generalisasi bagian reusable sesuai izin; jangan modifikasi repo referensi. Inisialisasi project baru, tsconfig strict, package-lock, README, test script. Document kebijakan sumber.
2. **Offline core** — implement types, normalized chapter IDs, order parser, manifest fingerprint, review schema, fixtures dengan anomali nyata dalam bentuk sintetis. Selesaikan AC02–05.
3. **EPUB builder** — adaptasi konsep generator watpaddpub menjadi source-agnostic. Implement importer lokal, validator ZIP/XML, atomic publish, tes EPUBCheck pada buku sintetis. Selesaikan AC12–20 yang relevan.
4. **Checkpoint pipeline** — cache per item, progress, lock, timeout/retry, invalidation, mock source. Selesaikan AC09–11. Uji kill/restart tanpa network.
5. **Browser adapter dan verification workflow** — implement preflight, discovery/content source adapter, manual state machine. Selector hasil riset adalah kandidat, bukan konstanta dijamin. Uji dengan local fake website yang menampilkan challenge-like interstitial; jangan mengotomatisasi CAPTCHA produksi. Selesaikan AC01, AC06–08 dan AC13.
6. **Live acceptance (gated)** — reviewer memverifikasi izin sumber terlebih dahulu. Jika tidak dapat, catat BLOCKED dan cukup sertifikasi jalur fixture/local. Jika diizinkan, lakukan smoke test minimal, cek selector dan order report, verifikasi awal/tengah/akhir secara manual. Jangan mulai job seluruh seri sebelum smoke test dan izin lulus.
7. **Release** — dokumentasi instalasi macOS/Windows/Linux, contoh command, resume & manual review, cara transfer EPUB lokal ke Bigme B6. Jalankan `npm run check`, `npm test`, `npm run build`, dan EPUBCheck terhadap fixture. Report mana yang diuji nyata dan mana yang belum.

### Definition of done

- [ ] Project baru berisi CLI yang dapat di-install dan dijalankan sesuai command contract.
- [ ] Semua AC P0 lulus pada fixtures; chapter tidak terpotong atau lompat karena bug.
- [ ] Manual verification pause/resume teruji tanpa bypass.
- [ ] Manifest order review mengatasi duplicate/missing/multi-number dengan audit yang bisa diperiksa.
- [ ] EPUB sintetis >1.000 chapter lulus EPUBCheck dan dibuka di reader offline.
- [ ] Readme berisi run, resume, troubleshooting dan batasan sumber.
- [ ] Tidak ada file novel, browser profile, credentials, atau output pribadi di Git.
- [ ] Status adaptasi live situs disebut jujur: pass / blocked / not tested. Tidak ada laporan sukses yang palsu.

## 10. Prompt handoff siap pakai

> Implementasikan project ini berdasarkan PRD. Buat repo/proyek baru `sakuranovel-epub`, TypeScript strict + Node 24+, modular monolith. Gunakan `0xzcarlet/watpaddpub` sebagai referensi utama (browser lifecycle, CLI, cache, EPUB generator) dan `0xzcarlet/novel-scraper` sebagai referensi failure cases. Jangan edit repo lama. Kerjakan milestone sesuai urutan, utamakan fixture/local importer dan validation, jangan mulai pengambilan live jika izin belum dipastikan. Jangan menebak selector yang belum diuji, melewati challenge, atau membuat EPUB parsial karena chapter gagal. Pada ketidakpastian urutan, buat laporan dan review deterministik. Jalankan seluruh test, build, dan EPUBCheck; laporkan actual evidence serta batasan. Jangan menambahkan web UI, microservice, atau database server. Pastikan output satu EPUB reflowable per seri, clickable TOC, dan sequence valid. Jika ada keputusan material yang belum tercakup, jelaskan terlebih dahulu atau minta keputusan.

## 11. Keputusan/desain yang masih perlu dikonfirmasi

- **Dipilih oleh penyusun PRD:** nama project, TypeScript dibanding Python/Go, CLI lokal, Node 24+, JSON checkpoint, delay minimal 3 detik, output atomic, cover opsional, dan tidak ada publish otomatis.
- **Belum terverifikasi:** izin otomatisasi/penyalinan dari site/pemegang hak; robots/terms; lengkapnya upstream; makna pasti label ganda/gap; variasi markup selain sample; kompatibilitas nyata di Bigme B6.
- **Sebelum implementation live:** buktikan akses/izin dan audit order pada data yang sah; jika tidak memungkinkan, gunakan importer lokal dan fixture. PRD bukan implementasi, bukan bukti pengunduhan sukses.

