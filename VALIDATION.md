# Bukti implementasi dan validasi

Tanggal: 17 Desember 2026 (Asia/Jakarta). Lingkungan aktual: macOS, Node.js 24.15.0, npm 11.12.1, Java 21.0.1, Google Chrome. Fixture dan contoh ditulis sendiri; tidak ada konten novel asli, profil browser, atau kredensial dalam proyek.

## Status milestone

| Milestone | Hasil |
| --- | --- |
| Scaffold / reuse audit | Implemented; referensi watpaddpub lokal dan novel-scraper read-only |
| Offline order core | Implemented dan diuji |
| Importer / sanitizer / assets / EPUB | Implemented dan diuji |
| Checkpoint / resume / lock / retry | Implemented dan diuji, termasuk SIGINT proses nyata |
| Browser verification | Headed Chrome + challenge sintetis lulus; seluruh request fixture diintersep lokal |
| Adapter SakuraNovel | Implemented dan diuji dengan fixture; live BLOCKED oleh izin belum terverifikasi |
| Release documentation | README, contoh import, review/izin/resume/troubleshooting, instruksi Bigme |

## Perintah dan evidence

- `npm ci --cache /private/tmp/sakura-ci-npm-cache`: instalasi bersih dari lockfile, termasuk prepare/build.
- `npm run check`: source, test dan scripts lolos TypeScript strict.
- `npm test`: **30/30 lulus**, 0 gagal / 0 skip pada macOS ini.
- `npm run build`: CLI ESM dan declaration berhasil di `dist/`.
- `npm run format:check`: source/test/scripts konsisten.
- `npm run test:browser`: Chrome headed, profil sementara. Discovery dan collection masing-masing pause lalu resume setelah tombol fixture diselesaikan; tidak ada request tambahan selama menunggu. Browser ditutup menghasilkan stop aman. Tidak ada akses live.
- `EPUBCHECK_JAR=/private/tmp/sakura-epubcheck/epubcheck-5.4.0/epubcheck.jar npm run test:epubcheck`: EPUBCheck resmi 5.4.0, satu EPUB 1.200 chapter sintetis dengan cover dan ilustrasi; **0 fatal, 0 error, 0 warning** (`--failonwarnings`).
- CLI smoke: `node dist/cli.js import examples/manifest-local.json --data-dir /private/tmp/sakura-cli-demo -o /private/tmp/sakura-cli-demo/contoh.epub`: menghasilkan satu EPUB 2 chapter; validasi TOC/spine lulus.
- Audit dependency saat instalasi terakhir: **0 vulnerabilities**. css-what transitif dioverride ke 8.1.0 dan suite dijalankan menggunakan versi tersebut.

## Cakupan acceptance criteria

| AC | Bukti fixture / status |
| --- | --- |
| 01 | URL/domain/credentials/izin belum pasti/explicit denial ditolak sebelum collection; CLI exit 2/4 diuji |
| 02 | 1.000 descending termasuk 0 diaudit; satu EPUB 1.200 chapter diperiksa jumlah, TOC dan spine |
| 03 | Canonical URL dedup; duplicate count tersimpan di discovery/audit |
| 04–05 | Duplicate number/label, gap, multi-number, unknown, subpart 2.1/2.2/2.10, extra, Unicode; stale/incomplete review ditolak |
| 06 | Struktur list asing, load-more tidak terverifikasi, pagination berulang gagal; tidak terbit parsial |
| 07–08 | Unit state machine dan browser headed sintetis; pause tanpa navigasi/request tambahan, denial/failure berhenti |
| 09 | Retry awal+3, 5/15/45 detik, Retry-After, denial tanpa retry; unit memakai clock pengganti |
| 10 | SIGINT proses CLI sungguhan, checkpoint PAUSED, resume tanpa mengubah fetchedAt item valid; browser close diuji |
| 11 | Checkpoint rusak dapat dilanjutkan, cache rusak refetch item terkait, inventory berubah stop, review basi ditolak |
| 12–13 | 146 paragraf, Unicode/emphasis/scene break; empty/error/truncation/wrong identity/pagination/preview ditolak; chapter pendek sah diterima |
| 14 | Teks identik beda ID/URL membutuhkan review dan keputusan tertulis, tanpa penghapusan otomatis |
| 15 | Image MIME/decode/ukuran/hash, referensi offline, gambar hilang gagal; cover opsional |
| 16–17 | XML/ZIP/referensi/nav-spine rusak ditolak, output existing aman, invalid overwrite tidak merusak output lama |
| 18 | Gap dikonfirmasi -> suffix source-incomplete dan catatan halaman awal/report |
| 19 | 1.200 chapter + EPUBCheck lulus. Teks awal/tengah/akhir dan link TOC diperiksa secara programatik. Reader EPUB desktop/Bigme fisik **belum diuji** |
| 20 | Import lokal berhasil tanpa jaringan, file/symlink dibatasi direktori manifest, remote assets ditolak |

## Batas sertifikasi

**Live SakuraNovel: BLOCKED / NOT TESTED.** Tidak ada bukti izin otomasi/penyalinan/terjemahan/aset, terms/robots atau label ambigu pada karya nyata yang telah diverifikasi. Tidak ada pengunduhan chapter produksi dalam implementasi ini. Selector yang berasal dari PRD tetap kandidat dan sengaja fail closed ketika struktur/identitas berbeda.

Adapter mengikuti pagination daftar yang ditemukan dan terverifikasi; varian dynamic load-more dan chapter multipage yang belum dapat dibuktikan lengkap dihentikan. Importer dapat menerima chapter yang sudah digabung secara sah. Audit metadata tidak membuktikan upstream lengkap atau setiap paragraf situs tersedia; gap terkonfirmasi selalu dilabeli sumber tidak lengkap.

Keputusan review dan catatan otorisasi merupakan bukti yang disediakan/diperiksa manusia; CLI memvalidasi schema, scope, tanggal, fingerprint dan coverage, bukan keaslian legal dokumen atau kebenaran kesimpulan manusia. Tidak ada flag yang mengabaikan denial.

Build runtime memakai validator internal ZIP/XML/aset/referensi/manifest; EPUBCheck dipakai pada testing/release. Tidak ada janji checker eksternal dijalankan pada setiap build pengguna.

Windows/Linux: konfigurasi portable dan matriks CI disediakan; hasil aktual di kedua OS itu **belum dijalankan di lingkungan ini**. CI belum dipush/dijalankan di GitHub. Test POSIX SIGINT secara eksplisit skip di Windows karena perbedaan mekanisme terminasi proses.

Tidak ada klaim kompatibilitas perangkat fisik Bigme, hasil smoke produksi, atau seri nyata lengkap. Pengujian reader dan gated live acceptance tetap menjadi pekerjaan penerimaan manual setelah izin tersedia.

## Tambahan adapter ekstensi Chrome

Folder `ekstensi/` berisi Manifest V3, service worker, popup dan panduan. Native Messaging host, socket lokal privat berautentikasi, installer macOS/Linux, adapter `--browser extension`, dan command `extension-check` ditambahkan.

Verifikasi terbaru: `npm run check`, `npm run build`, `npm run format:check`, pemeriksaan sintaks JavaScript, dan **36/36 tes lulus** (0 gagal, 0 skip di macOS). Tes tambahan meliputi framing UTF-8 terfragmentasi, ukuran/JSON tidak valid, native host nyata sebagai subprocess dengan peer sintetis, token salah, disconnect, cleanup socket berownership, challenge polling tanpa navigasi ulang, URL guard, binding satu tab, dan penghentian perintah setelah disconnect. Tes service worker memakai API Chrome mock.

**Belum dilakukan:** pemasangan ekstensi/native host pada Chrome harian pengguna, UI smoke test extension dalam Chrome, dan collection situs live. Installer tidak dijalankan terhadap konfigurasi Chrome pengguna; pengguna akan memasangnya. Tidak ada catatan izin sumber dibuat otomatis. Izin/preflight tetap diperlukan sebelum plan/run. Transport ekstensi belum menyediakan klasifikasi status HTTP/Retry-After seperti adapter Playwright; error RPC/resource menghentikan proses secara konservatif. Windows native host belum didukung.


## Revisi sesuai permintaan pengguna: gerbang file izin dihapus

`plan` dan `run` tidak lagi membaca/memerlukan `access-records`; metadata legal/otorisasi tidak dibuat-buat sebagai pengganti. Konfigurasi browser sekarang hanya memuat batas runtime (delay dan host aset). `rights.statement` importer lokal opsional. Tambahan host ilustrasi memakai `--asset-host`, sedangkan permission ekstensi Chrome tetap dikelola browser. Pernyataan gate izin pada bagian historis laporan ini sudah digantikan revisi ini.

Pengguna telah mengonfirmasi dua kali bahwa Native Messaging ke Chrome harian berhasil. Suite terbaru **37/37 lulus**, check/build/format lulus. Regresi khusus menjalankan proses CLI `plan --browser extension` dengan peer sintetis tanpa access-records dan memastikan hanya ping + navigasi metadata dijalankan. Belum ada hasil collection seri live yang dinyatakan sukses.

## Diagnostik kegagalan parser live

Pengguna melaporkan `plan --browser extension` berhasil tersambung tetapi gagal pada readiness struktur. Alasan parser sebelumnya tertelan callback boolean. Kini alasan asli dipertahankan dan laporan selector/metadata otomatis disimpan per URL; tidak ada raw HTML narasi/script/form/cookies dalam laporan diagnostik. Polling DOM normal dibatasi 15 detik untuk memberi kesempatan render terlambat tanpa reload. **40/40 tes lulus**, termasuk error spesifik + laporan, redaksi query/narasi/script/form, dan polling DOM dengan clock sintetis. Selector live belum dinyatakan cocok sebelum laporan dari halaman pengguna dibaca.

## Perbaikan dari DOM live pengguna

Diagnostik live menunjukkan tidak ada h1, dua heading judul identik dengan struktur `.series-title h2`, dan 838 tautan daftar resmi. Parser sekarang memilih heading judul dalam `.series-title`, menerima salinan responsif identik dan menolak heading yang saling berbeda. Metadata tanggal `.date`/`time` di dalam anchor dikeluarkan dari label chapter. Fixture sintetis mereproduksi struktur yang diamati; check/build dan **41/41 tes lulus**. Audit live ulang dijalankan dan menunggu pengguna menghubungkan tab. Jumlah 838 adalah jumlah tautan yang teramati, belum klaim 838 chapter sudah dikumpulkan atau urutannya tervalidasi.

## Eksekusi rencana — audit v2 dan workflow finish

Audit candidate coverage tidak lagi menghilangkan label multi-number dari gap check. Pada snapshot live, gap kandidat menjadi 143, 340 dan 827; overlap kandidat menambah 55 kelompok duplicate-number yang perlu bukti, bukan penghapusan otomatis. Antrean inspeksi konflik/tetangga/batas mencakup 90 halaman.

Ditambahkan `inspect-order` dan `finish`, evidence atomik/resume, review v2 dengan fingerprint audit, resolusi gap label terpisah dari source gap, alias heading berbukti, smoke collection yang mengisi cache, pemeriksaan navigasi incremental dan EPUBCheck eksternal sebelum publish. Ekstensi 0.2.0 mengamati status HTTP/Retry-After dan mendukung retry terukur; tidak mengekspor cookies/header lain.

Check/build dan **47/47 tes lulus**. Bukti tambahan mencakup inspeksi-resume, penolakan evidence rusak/bertentangan, alur evidence→smoke→EPUB tanpa refetch cache, HTTP 429/Retry-After melalui native host, response observer terikat satu tab, dan penghentian dini pada navigasi tidak sesuai.

Workflow live `finish` sudah dijalankan dan menunggu `[CONNECT]` dari ekstensi pengguna yang di-reload. Belum ada klaim inspeksi live selesai, collection full, atau EPUB seri jadi pada tahap ini.

## Koreksi urutan navigasi sesuai preferensi pengguna

Inspeksi berbasis sampel/konflik membuat navigasi Chrome terlihat melompat. `finish` kini memakai seluruh kandidat urutan baca dari awal ke akhir; konten dan evidence divalidasi/disimpan pada kunjungan yang sama. Setelah order verified, collector/build menggunakan cache sehingga tidak perlu memuat ulang chapter. Resume mempertahankan cache valid; metadata terpisah yang hilang dapat dipulihkan dari evidence yang disertakan di cache konten. Smoke sampling yang melompat dilepas dari jalur finish. Pemeriksaan inventory akhir tetap mengunjungi halaman seri.

Check/build/format lulus; **49/49 tes lulus**. Tes baru menegaskan urutan kunjungan contiguous, satu navigasi per chapter, build tanpa refetch, serta resume pada sisa chapter tanpa menulis ulang konten valid. Tidak ada proses pengguna yang dihentikan otomatis; proses yang sudah berjalan perlu Ctrl+C lalu command yang sama dijalankan ulang agar memuat kode baru.
