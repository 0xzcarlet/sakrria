# Rencana eksekusi — satu seri SakuraNovel menjadi satu EPUB

Status: rencana, belum menjalankan collection full. Target: https://sakuranovel.id/series/a-regressors-tale-of-cultivation/.

## Dasar aktual

- Chrome harian + Native Messaging sudah tersambung dan dikonfirmasi pengguna.
- Parser judul disesuaikan dengan DOM live `.series-title h2`; tanggal daftar dipisahkan dari label.
- Snapshot daftar: 17 Desember 2026, 19:21:19 WIB, 838 entri, 0 URL duplikat, 1 halaman inventory yang teramati.
- Inventory fingerprint: `ae0f671c0c8aa742bf4442bff5f4ef2e04c063e4156ffa26cc736d5ea7fa295b`.
- Klasifikasi sekarang: 825 main, 12 side story, 1 prolog. Ini hasil parser, perlu diperiksa bila bukti halaman bertentangan.
- Audit sekarang: 49 multi-number, 5 kelompok duplicate-number, 4 gap. Belum ada order final dan belum ada bukti collection seluruh isi.
- Suite terakhir: 41 tes lulus. Ini memvalidasi implementasi/fixture; bukan sertifikasi isi seri live.
- Sesuai instruksi terbaru pengguna, tidak ada lagi gerbang file izin atau `access-records`. Pemeriksaan URL, domain, challenge manual, urutan, cache dan EPUB tetap berjalan.

### Temuan yang mengubah urutan pekerjaan

`src/order.ts` hanya memasukkan label main/prolog bernomor tunggal ke perhitungan duplicate/gap. Akibatnya:

| Heuristik diagnostik | Indikasi nomor tidak muncul | Kelompok nomor ganda |
| --- | --- | --- |
| Audit saat ini | 143, 340, 755–802, 818–819 | 5 kelompok |
| Nomor pertama seluruh label, termasuk side story dan multi-number | 143, 340, 827 | 142, 240, 804, 805, 806, 807 |

Kedua baris belum membuktikan chapter hilang. Nomor pertama hanya dipakai untuk diagnosis pembanding, tidak dipilih menjadi urutan final. Banyak label mempunyai dua jalur nomor (contoh sintetis bentuknya `Chapter 802 Chapter 798`); memilih token pertama/terakhir otomatis akan mengubah dugaan gap dan duplikat.

Validator review sekarang juga mewajibkan setiap issue `gap` masuk `acceptedSourceGaps`. Ini perlu diperbaiki agar gap semu akibat audit tidak dipaksa menjadi klaim sumber tidak lengkap.

## 1. Koreksi audit dan kontrak bukti — prioritas pertama

Pekerjaan:

- Pisahkan **kandidat nomor**, **jalur penomoran**, **urutan sumber**, dan **kelengkapan inventory**. Pertahankan ID URL, label mentah, posisi DOM dan semua kandidat; jangan menomori ulang cerita.
- Hitung indikasi konflik tanpa menganggap entri multi-number atau side story tidak ada. Rentang yang belum bisa dihitung karena nomor ambigu diberi status ambigu, bukan langsung missing chapter.
- Gunakan urutan DOM yang dibalik hanya sebagai kandidat, didukung orientasi dan bukti navigasi; jangan langsung men-sort seluruh karya berdasarkan satu token nomor.
- Sediakan keputusan per issue: `numbering_only`, `verified_order`, `confirmed_source_gap`, atau `unresolved`, dengan referensi bukti. Nama field final ditetapkan saat implementasi schema.
- `acceptedSourceGaps` hanya memuat gap sumber yang benar-benar terbukti. Gap semu dapat diselesaikan dengan alasan penomoran tanpa mengubah output menjadi source-incomplete.
- Ikat keputusan ke inventory fingerprint **dan versi/fingerprint audit**. Review lama yang tidak sesuai algoritme baru harus ditinjau ulang; jangan diterima diam-diam.
- Perubahan review tidak mengganti ID chapter atau membuang cache konten valid. Jangan mengubah inventory mentah untuk membuat audit terlihat bersih.

File utama: `src/order.ts`, `src/types.ts`, validasi manifest/review, test order dan pipeline.

Hasil: audit v2 yang menjelaskan konflik aktual, tanpa false gap dari mengabaikan 49 entri.

Kriteria lulus: fixture dual-number, nomor ganda, side story, gap semu dan gap nyata menghasilkan status yang berbeda; review palsu/basi atau tanpa bukti tetap ditolak.

## 2. Tambahkan pemeriksaan order sebelum collection full

Belum tersedia sebagai command; implementasikan command pemeriksaan khusus (nama kerja: `inspect-order`). Jangan mengiklankannya sebagai command yang sudah dapat dijalankan.

Pekerjaan:

- Susun antrean URL dari ID konflik dan tetangga langsungnya pada kandidat urutan. Deduplikasi URL agar entri sama tidak dibuka berulang dalam satu sesi pemeriksaan.
- Sertakan batas prolog/main/side story serta setiap batas perpindahan jalur nomor.
- Buka URL yang benar-benar tercantum pada inventory, sequential di tab Chrome terhubung. Jangan menebak URL untuk nomor yang tidak muncul.
- Ambil bukti metadata: canonical URL, heading chapter, kandidat nomor dari heading, tautan next/prev dan relasi balik jika tersedia. Jangan menyimpan teks cerita ke report inspeksi.
- Simpan setiap hasil atomik dengan fingerprint snapshot, timestamp dan ID sumber; rerun dapat melanjutkan inspeksi yang sudah tervalidasi.
- Ketiadaan next/prev tetap berarti bukti navigasi tidak tersedia, bukan pembenaran urutan otomatis. Periksa hanya URL terdaftar yang relevan.
- Jika ada next/prev ke URL chapter baru yang belum masuk inventory, tandai inventory perlu diperiksa ulang. Jangan diam-diam menambahkannya ke snapshot final.
- Konflik yang memiliki bukti konsisten boleh diselesaikan otomatis disertai alasan yang dapat ditinjau. Konflik yang belum terbukti tetap unresolved.

Artefak lokal yang direncanakan:

- `order-evidence.json`: bukti per ID/URL dan hubungan antarentri.
- `order-audit.json`: audit baru dan daftar unresolved.
- `order-review.json`: ordered IDs beserta keputusan berbukti, bukan placeholder yang diisi “accepted” secara massal.

Kriteria lulus: jumlah unresolved 0 untuk membekukan order. Semua ID inventory wajib tercakup tepat sekali dalam urutan atau exclusion yang terbukti duplicate/irrelevant. Entri berbeda tidak dibuang karena nomor sama.

## 3. Smoke test konten dan perkuat adapter ekstensi

Lakukan pemeriksaan terbatas sebelum mengambil ratusan chapter. Ini pekerjaan pengujian; belum merupakan EPUB parsial yang diterbitkan.

Sampel minimum: prolog, main awal, main tengah, entri dual-number, dua URL bernomor ganda, transisi main/side story dan entri terakhir. Tambahkan sampel bila markup berbeda.

Pekerjaan:

- Pastikan kontainer isi lengkap; paragraf, pemisah adegan, Unicode, emphasis dan ilustrasi bertahan. Pagination atau preview yang tidak jelas harus berhenti.
- Bandingkan judul daftar dengan heading halaman. Normalisasi whitespace/Unicode dan metadata tanggal yang sudah terbukti; perbedaan substantif perlu bukti alias per ID, bukan fuzzy matching yang dapat menerima chapter salah.
- Jika header/footer mempunyai beberapa link navigasi ke URL yang identik, deduplikasi URL sebelum menilai konflik. Link berbeda tetap konflik.
- Kumpulkan hostname ilustrasi dari sampel; gunakan `--asset-host` dan permission host ekstensi yang diperlukan. Hindari baru menemukan CDN belum didukung setelah ratusan chapter.
- Implementasikan observasi HTTP dokumen/asset pada tab terhubung untuk 429, 5xx, timeout dan `Retry-After`; metadata harus cocok dengan URL navigasi terkait. Saat ini adapter ekstensi belum membawa klasifikasi HTTP setara Playwright.
- Batasi retry jaringan. Tidak ada reload berulang ketika challenge; polling DOM dan tindakan manusia tetap dipakai.
- Tambahkan pengujian pemutusan native host, tab ditutup, Ctrl+C dan resume pada transport ekstensi, termasuk request yang sedang berjalan.

Kriteria lulus: setiap sampel mempunyai identitas dan isi valid; gambar wajib tersimpan; penolakan/error tidak dianggap chapter; retry terukur dan pause/resume tidak menggandakan cache.

## 4. Bekukan manifest dan lakukan collection full

Prasyarat: tahap 1–3 lulus, review cocok snapshot, unresolved 0. Tidak harus 838 entri jika inspeksi menemukan perubahan inventory atau exclusion yang benar-benar terbukti; perubahan itu wajib dicatat dan diaudit ulang.

Alur:

1. Cocokkan ulang inventory dengan snapshot dan bukti inspeksi sebelum mulai. Jika berubah, hentikan finalisasi snapshot lama dan rencanakan snapshot baru; jangan mencampur versi.
2. Freeze urutan kontinu dan fingerprint keputusan.
3. Jalankan `run --browser extension --review <review-valid>`.
4. Pengguna hanya menghubungkan tab saat diminta dan menyelesaikan challenge bila muncul. Navigasi tiap chapter dikerjakan CLI secara sequential.
5. Untuk tiap ID: periksa cache, ambil bila belum valid, validasi identitas/konten/aset, simpan atomik, perbarui checkpoint.
6. Periksa navigasi terhadap manifest secara bertahap agar konflik baru ditemukan lebih awal. Hentikan pada konflik yang memengaruhi order; jangan menunggu seluruh download selesai untuk melaporkannya.
7. Pada error akhir, hentikan di item tersebut. Jangan skip atau membuat halaman placeholder. Rerun memakai snapshot dan review yang sama akan memakai cache valid.
8. Simpan report duplikasi isi dan evidence bila dua URL berbeda mempunyai teks identik. Jangan menghapus salah satunya otomatis.

Dengan 838 entri dan jeda minimum 3 detik antar navigasi, jeda dokumen saja sekitar **42 menit**, belum termasuk pemuatan halaman, ilustrasi, inspeksi, retry atau tindakan manual. Ini batas hitungan, bukan janji ETA.

## 5. Validasi akhir dan terbitkan satu EPUB

- Recheck inventory setelah collection; cocokkan fingerprint.
- Chapter valid = seluruh chapter wajib manifest final; tidak ada failed, pending, placeholder, aset hilang atau konflik unresolved.
- Periksa kembali duplikasi isi, relasi navigasi, urutan cache selection, TOC dan spine.
- Bangun EPUB sementara, reopen ZIP, validasi XML dan seluruh referensi aset.
- Jalankan EPUBCheck terhadap **EPUB live hasil ini**, bukan hanya buku fixture. Tolak error; periksa setiap warning.
- Publish atomik. File lama tetap aman sampai output baru valid.
- Jika gap sumber benar-benar terbukti, keluarkan `*-source-incomplete.epub` dengan catatan dan report. Lengkap terhadap inventory yang tersedia tidak sama dengan menjamin karya/upstream lengkap.
- Buka hasil pada reader offline dan periksa prolog, tengah, transisi side story, akhir serta TOC. Bigme fisik perlu diuji pengguna pada perangkatnya.

Kriteria selesai: satu EPUB sesuai manifest final, report jumlah valid/required dan keputusan gap, EPUBCheck tanpa error, dan pemeriksaan reader dicatat apa adanya.

## Urutan implementasi dan pembuktian

| Tahap | Pembuktian sebelum lanjut |
| --- | --- |
| Audit v2 | Fixture dual-number/side story/gap semu dan nyata, schema review/versioning |
| Inspeksi order | Mock source, evidence checkpoint, stale inventory, relasi navigasi bertentangan |
| Adapter/smoke | Fixture konten dan HTTP 429/5xx; kemudian sampel live terbatas |
| Collection | Resume, tab close/SIGINT, duplikasi isi dan incremental order check |
| Publikasi | ZIP/XML/aset/nav-spine, EPUBCheck live, reader awal/tengah/akhir |

Jalankan check, test dan build setelah perubahan terkait. Tidak perlu mengulang tes yang sudah lulus tanpa perubahan atau masalah baru yang relevan. Simpan bukti aktual pada VALIDATION.md; jangan mengganti status dengan “berhasil” sebelum tahapnya benar-benar diuji.

## Peran pengguna saat eksekusi nanti

- Chrome tetap terbuka dengan ekstensi yang sudah dipasang.
- Hubungkan tab SakuraNovel saat `[CONNECT]` muncul; reload ekstensi sekali jika implementasi tahap berikutnya mengubah service worker/permission.
- Tangani verifikasi manual jika ada. Tidak perlu membuka semua chapter satu per satu atau mengedit 838 ID secara manual.
- Setelah EPUB valid, pindahkan ke Bigme dan lakukan pemeriksaan perangkat bila diperlukan.

Tidak ada perubahan kode scraping, navigasi produksi tambahan atau collection full yang dijalankan sebagai bagian dari penyusunan rencana ini.
