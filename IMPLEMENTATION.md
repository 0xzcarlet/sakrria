# Rencana implementasi

Urutan mengikuti bagian 9 PRD. Status dan bukti akhir dicatat di VALIDATION.md.

1. Scaffold dan audit reuse: TypeScript strict/ESM, Node 24, dependency lock. Baca referensi lokal watpaddpub tanpa mengubahnya. Adaptasi konsep, bukan selector Wattpad.
2. Offline core: identitas URL stabil, inventory fingerprint, orientasi/natural subpart, audit gap/duplicate/multi-number, review yang mencakup inventory tepat sekali.
3. EPUB: importer lokal, sanitizer allowlist, gambar offline dengan hash, EPUB 3 dengan satu sumber urutan, reopen ZIP/XML/references, atomic publish. Uji 1.200 chapter sintetis dan EPUBCheck.
4. Pipeline: JSON atomik privat, process lock, snapshot/resume, checksum dan cache aset, checkpoint state, retry terbatas, audit ulang navigasi/duplikat isi, inventory recheck.
5. Browser: preflight fail closed memakai catatan bukti izin lokal, headed isolated profile, polling DOM saat challenge tanpa navigasi ulang, adapter selector terbatas dan deteksi pagination tidak lengkap.
6. Live acceptance: BLOCKED sampai izin otomasi/export/aset, terms dan robots diverifikasi. Tidak melakukan download seri dalam implementasi.
7. Release: check, test, build, CLI smoke, EPUBCheck, petunjuk instalasi/manual review/resume/Bigme serta batasan yang jujur.

Tidak ada web UI, database, translasi, bypass, atau publikasi eksternal.

## Hasil

Milestone 1–5 dan implementasi release selesai. `npm ci`, check, 30 tes, build, format check, browser fixture headed (termasuk close), dan EPUBCheck buku sintetis 1.200 chapter lulus. Detail di [VALIDATION.md](VALIDATION.md). Milestone 6 live acceptance tetap BLOCKED sampai bukti izin tersedia. Reader fisik/desktop dan pengujian aktual Windows/Linux belum disertifikasi.

Adapter tambahan yang diminta pengguna: `ekstensi/` + Native Messaging + `--browser extension` sudah diimplementasikan. Check/build/format dan 36 tes lulus; pemasangan oleh pengguna dan acceptance live tetap belum dilakukan. Lihat ekstensi/README.md.
