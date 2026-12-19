# Spesifikasi produk — sakuranovel-epub

Diperbarui 19 Desember 2026. Dokumen ini merangkum kontrak produk saat ini setelah revisi implementasi. Cara menjalankan ada di [README.md](README.md); instalasi Chrome di [ekstensi/README.md](ekstensi/README.md).

## Tujuan dan scope

CLI desktop lokal menerima satu URL seri SakuraNovel atau manifest HTML/XHTML lokal, lalu menghasilkan satu EPUB 3 per seri. Urutan dan kelengkapan lebih diutamakan daripada kecepatan. Bahasa dan narasi mengikuti sumber; tidak ada translasi, ringkasan, upload ke layanan eksternal atau redistribusi otomatis. Katalog menyimpan metadata dan narasi ke PostgreSQL yang dikonfigurasi pengguna.

Stack: Node.js 24+, TypeScript strict/ESM, Commander, Cheerio, Playwright, fflate, fast-xml-parser, Sharp, node:test dan tsx. Workflow EPUB memakai JSON/file lokal. Modul katalog memakai PostgreSQL melalui node-postgres dan file gambar WebP, dengan konfigurasi DATABASE_URL di .env.

Target Chrome harian memakai ekstensi Manifest V3 + Native Messaging pada macOS/Linux. Playwright dengan browser terlihat dan importer offline tetap tersedia. Native host Windows belum didukung.

## Arsitektur dan perluasan

Implementasi memakai satu proses dengan modul `novel`, `sources`, `browser`, `content`, `scraping`, `storage`, `jobs`, `epub` dan `catalog`. `interfaces/cli` menangani interaksi terminal; `app` mengoordinasikan workflow dan memasang adapter. Aturan order/evidence terpisah dari parsing situs, browser dan penyimpanan.

Service menerima port penyimpanan, sumber, aset dan output melalui dependency injection. Collection terpisah dari ekspor; modul baru dapat mengumpulkan data tanpa membuat EPUB. Adapter filesystem tetap memakai format cache/identitas yang sama. Entrypoint `dist/cli.js` dan `dist/native-host.js` tetap tersedia. Tes arsitektur melarang dependensi modul menuju app/CLI, akses IO langsung pada service bisnis dan circular imports.

Modul katalog PostgreSQL menyimpan novel/chapter/genre/tag dan cover WebP melalui catalog:sync, catalog:import dan catalog:crawl. Metadata lengkap diparse dari HTML seri/chapter pengguna; daftar novel diparse dari fixture daftar A–Z aktual; tahun terbit karya, waktu posting/edit situs dan waktu scraping disimpan terpisah. Model katalog mendukung beberapa situs dalam satu database melalui sources/source_id; identitas slug dan taxonomy diisolasi per situs. Adapter/browser yang tersedia tetap SakuraNovel. Schema terinci di [desain database](docs/database-design.md). Katalog hanya menyimpan gambar cover dari halaman judul; gambar dalam chapter diabaikan tanpa diunduh. Konten hanya diganti setelah validasi; pengambilan ulang melanjutkan chapter complete dan tidak menghapus isi lama jika gagal. Daftar aktual memuat 360 URL seri unik pada satu snapshot; angka tersebut tidak di-hardcode. Queue halaman katalog persisten dan eksekusi live seluruh seri masih merupakan batasan.

## Sinkronisasi katalog incremental

Katalog membandingkan inventory per URL/ID dan status konten, bukan hanya count atau judul. Judul yang inventory-nya identik dan semua chapter complete dilewati tanpa membuka halaman chapter. Chapter baru/pending/gagal serta metadata chapter yang berubah diambil selektif; data yang hilang dari daftar tidak dihapus otomatis. Marker perubahan metadata bertahan saat interupsi sebelum pengambilan ulang isi. Edit narasi tanpa perubahan metadata inventory memerlukan --refresh.

Crawl melanjutkan judul berikutnya setelah unchanged/complete dan setelah kegagalan data/parser per judul. Gangguan global DB/browser, penolakan akses eksplisit dan interupsi menghentikan proses. Laporan atomik menyimpan progres tiap chapter/judul dan daftar kegagalan; run terbatas diberi status limited/partial. Penyimpanan inventory memakai bulk upsert dan lookup status satu kali per judul.

## Kontrak workflow

- `finish` melanjutkan snapshot. Jika order belum verified, scan seluruh kandidat urutan baca dari awal sampai akhir, simpan evidence dan konten tervalidasi pada kunjungan yang sama, lalu selesaikan order yang terbukti.
- Tidak ada sampling yang mendahulukan tengah/akhir pada jalur finish. Prolog 0 tetap sebelum chapter 1. Saat resume, cache valid boleh dilewati.
- `plan` hanya membaca inventory/audit. `inspect-order` membaca metadata seluruh kandidat berurutan. `run` memerlukan order valid. `build` dan `status` offline. `import` memakai file lokal.
- Pemeriksaan inventory akhir dapat kembali ke halaman seri. Build memakai cache, bukan membuka ulang seluruh chapter.
- Tidak ada syarat file `access-records` atau persetujuan administratif CLI. Metadata rights pada importer opsional.
- URL/domain, host aset, jeda, penolakan situs, verifikasi manual dan validasi hasil tetap diperiksa.

## Identitas dan discovery

- Input online harus HTTPS pada hostname dan pola seri yang didukung; credentials, port khusus, URL lokal/data/file dan path berbahaya ditolak.
- Inventory hanya berasal dari daftar resmi seri. Ikuti pagination yang benar-benar ditemukan; struktur asing, loop atau akhir yang tidak terkonfirmasi menghasilkan kegagalan, bukan daftar parsial yang diklaim lengkap.
- Simpan URL kanonik, ID stabil dari hash URL, label asli, posisi DOM, seluruh kandidat nomor dan jenis chapter. Nomor/sequence bukan primary key.
- Deduplikasi discovery hanya berdasarkan URL kanonik. Hapus fragment dan tracking yang dikenal, pertahankan query bermakna.
- Metadata judul, author bila diketahui, bahasa, status dan cover berasal dari sumber. Tidak mengarang metadata.

## Audit dan evidence

- Pertahankan urutan sumber dan semua kandidat nomor. Orientasi descending yang konsisten dapat dibalik sebagai kandidat; angka ambigu tidak dipilih sembarang.
- Subpart dibandingkan sebagai integer terpisah: `2.2` mendahului `2.10`. Prolog, main dan side story tetap tercakup.
- Audit v2 memperhitungkan coverage kandidat tanpa menghilangkan entri multi-number. Indikasi gap label tidak langsung berarti chapter hilang.
- Konflik mencakup multi-number, overlap/nomor ganda, label unknown, gap, navigasi bertentangan dan isi duplikat di URL berbeda.
- Evidence mengikat ID, inventory fingerprint, URL/canonical, heading, next/prev, timestamp dan digest. Inspeksi metadata tidak memasukkan narasi ke report evidence.
- Review v2 diikat ke fingerprint inventory dan audit. Setiap ID tepat sekali pada urutan atau exclusion dengan alasan; setiap konflik mempunyai keputusan dan evidence.
- Resolusi otomatis memerlukan bukti canonical dan hubungan next/prev yang cocok. Ketiadaan bukti tidak dianggap persetujuan.
- Diskontinuitas label dapat diputuskan `numbering_only`; gap sumber nyata masuk `acceptedSourceGaps`. Keputusan tidak boleh menyembunyikan download gagal.
- Konflik unresolved menahan publikasi. Perubahan review mengubah order fingerprint, tidak otomatis membuang cache konten yang identitasnya masih valid.

## Browser dan pengumpulan

- Ekstensi mengoperasikan satu tab SakuraNovel yang pengguna pilih. Tidak meminta akses cookies/debugger atau menyalin profil Google.
- Workflow EPUB memakai satu navigasi/permintaan terkontrol aktif. Katalog PostgreSQL mendukung pool tab per novel melalui `--workers`, dibatasi `CATALOG_MAX_WORKERS` (default 1); chapter dalam novel tetap berurutan. Request antar worker dapat aktif bersamaan, dibatasi `CATALOG_MAX_CONCURRENT_REQUESTS` (default mengikuti jumlah worker). Jeda minimum 3000 ms berlaku per worker dan challenge menghentikan request baru sampai verifikasi manual selesai. Antrean/lease PostgreSQL mencegah dua pemilik novel aktif dan menolak penulisan worker lama. Tidak memakai endpoint tersembunyi, solver, stealth atau proxy rotation.
- Ketika challenge muncul, checkpoint dan tunggu tindakan manusia sambil membaca DOM tab yang sama. Tidak ada reload/navigasi baru selama pause. Penolakan eksplisit atau verifikasi gagal menghentikan job.
- HTTP 429/5xx memakai retry terbatas awal+3 dengan backoff 5/15/45 detik dan menghormati Retry-After. Error struktur/protokol atau akses ditolak tidak di-retry membabi buta.
- Validate URL/canonical, heading, kontainer isi dan tanda error/preview/truncation. Heading alternatif hanya diterima melalui normalisasi yang terdefinisi atau evidence per ID.
- Ambil kontainer utuh; pertahankan paragraf, heading, emphasis, list, Unicode, pemisah adegan dan line break. Sanitizer membuang script, form, iframe, navigasi, iklan dan atribut berbahaya.
- Pagination chapter yang belum terbukti lengkap dihentikan. Importer dapat menerima chapter yang telah digabung secara lokal.
- Ilustrasi isi wajib diunduh, diperiksa MIME/ukuran, dikonversi dan disimpan offline dengan dedup hash. Cover opsional; aset isi gagal tidak dihilangkan diam-diam.
- Host CDN tambahan melalui `--asset-host`; pada ekstensi, permission host browser juga harus tersedia. Redirect aset ditolak.

## Cache, resume dan privasi

- Cache konten terikat ID, URL, inventory fingerprint dan snapshot; memiliki content/asset digest dan status complete hanya setelah validasi.
- Evidence dapat disertakan dalam cache untuk pemulihan setelah interupsi penulisan file metadata terpisah.
- JSON dan output ditulis atomik. Satu process lock per data directory; hanya pemilik yang terbukti mati boleh dipulihkan.
- Ctrl+C, tab ditutup atau koneksi putus menyisakan cache valid. Run berikutnya melanjutkan item yang belum valid.
- Cache valid bukan klaim versi situs terkini. `--refresh` membuat snapshot baru; inventory berubah tidak dicampur diam-diam.
- Data/profil/token/output tetap lokal dan privat. Log terminal tidak memuat narasi, cookies, token, signed URL atau judul chapter masa depan.
- Diagnostik menyimpan bentuk DOM dan metadata terpilih, tanpa narasi/script/form/cookies atau query URL.

## EPUB dan definition of done

- Satu EPUB 3 reflowable per seri, satu XHTML per chapter, label asli, metadata sumber dan clickable TOC.
- TOC, spine, cache selection dan nama file berasal dari manifest final yang sama. Semua aset lokal; tanpa JS, tracking atau remote stylesheet/gambar.
- Sebelum publish, validasi cache lengkap, XML, ZIP, referensi, aset dan urutan. Tidak ada chapter failed/pending/placeholder atau konflik unresolved.
- `--epubcheck <jar>` atau `EPUBCHECK_JAR` menjalankan checker eksternal sebelum publish dan menolak error/warning. Tanpa opsi itu, validator internal tetap berjalan.
- Publish atomik; output lama tidak diganti sampai kandidat valid. Tanpa overwrite, file existing ditolak.
- Gap sumber terkonfirmasi menghasilkan suffix source-incomplete, catatan halaman awal dan report. Lengkap terhadap inventory tersedia tidak menjamin karya/upstream lengkap.
- Sukses live harus dibuktikan oleh report seri aktual dan pemeriksaan reader; kelulusan fixture tidak cukup untuk mengklaim seluruh novel selesai.

## Verifikasi dan batasan

Automated tests memakai fixture sintetis dan HTML lokal pengguna. Cakupan mencakup order/dual-number/gap, evidence/review basi, discovery/pagination, sanitizer/aset, native host/socket, HTTP/retry, challenge, interupsi/resume, scan berurutan, duplikasi isi, ZIP/XML/nav-spine dan atomic publish. Ringkasan hasil aktual ada di README.

Di luar scope: SaaS, web UI, REST API publik, translasi AI, bypass challenge, publikasi eksternal dan deployment ke e-reader. Kompatibilitas perangkat Bigme serta kelengkapan upstream perlu pemeriksaan nyata tersendiri.


## Penyimpanan cover publik R2

Katalog mendukung CATALOG_ASSET_STORAGE=local (default) atau r2. Mode R2 memakai konversi WebP lama, menyimpan cadangan lokal dan memublikasikan hanya cover novel. Konfigurasi R2 melalui env; upload memakai SDK S3 standar. PostgreSQL menyimpan referensi publik di asset_publications dan menyediakannya lewat catalog_novel_covers untuk backend. Chapter tidak mengunduh gambar. Command catalog:upload-covers memublikasikan cover lama tanpa Chrome atau scraping ulang. Kegagalan upload tidak menghapus data tersimpan dan dapat dilanjutkan lewat command yang sama. Detail konfigurasi, migrasi dan kontrak backend ada di README.
