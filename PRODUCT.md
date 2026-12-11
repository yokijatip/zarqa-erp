# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Owner, developer, dan admin (gudang, keuangan, HR) pada produsen busana Muslim Zarqa. Mereka membuka web dari laptop di kantor dan dari HP. Owner memantau kas, laba, produksi, dan stok. Admin keuangan mencatat transaksi, aset, gaji, dan tutup buku. Banyak pengguna bukan akuntan: istilah harus dalam bahasa sehari-hari. Karyawan lapangan (kepala cutting/jahit/steam, staff) memakai aplikasi Android terpisah, bukan web ini.

## Product Purpose

Sistem manajemen produksi dan keuangan: stok kain, cutting, stok potongan, jahit, steam, barang jadi, barang keluar/penjualan multi-kanal, reject, penggajian, dan keuangan. Berhasil bila pengguna bisa menjawab "berapa uang kita, untung atau rugi, produksi sampai mana, apa yang hampir habis" tanpa membaca tabel panjang.

## Positioning

Satu sistem yang menyambungkan data produksi (kain, upah, HPP) langsung ke angka kas dan laba, dengan aplikasi Android karyawan yang menulis ke Firestore yang sama.

## Operating Context

SPA SvelteKit + Firebase (Firestore + Auth), data realtime dari aplikasi Android. Bahasa antarmuka Indonesia. Data produksi nyata bernilai miliaran rupiah, jadi angka harus tepat dan mudah diperiksa. Dashboard dan Keuangan memakai aturan hitung bersama di `src/lib/finance/ledger.ts`; tampilan tidak boleh mengubah logika itu.

## Capabilities and Constraints

- Komponen interaktif wajib dari `src/lib/components/ui/` (shadcn-svelte / bits-ui); jangan buat button/select/toggle HTML baru.
- Tailwind v4 (style di `src/routes/layout.css`), ikon dari `@lucide/svelte`, chart dengan chart.js.
- Aksi destruktif memakai dialog konfirmasi dan guard role. Form punya loading, disabled, validasi, dan pesan error.
- Istilah domain: kas, laba kotor, laba bersih, HPP, penjualan bersih, biaya admin marketplace, saldo awal, tutup buku, aset, penyusutan.
- Hak akses: Keuangan hanya owner, developer, admin_keuangan; tutup buku dan budget hanya owner/developer.

## Evidence on Hand

Data produksi nyata ada di Firebase production (hanya dibaca saat uji). Tidak ada aset brand (logo/foto) di repo yang boleh dianggap final.

## Product Principles

- Jawab pertanyaan pemilik dulu: uang kita berapa, untung atau rugi, ada masalah apa.
- Satu angka satu arti: kas dan laba dijelaskan terpisah, dengan bahasa awam.
- Peringatan data (saldo awal kosong, HPP kosong, biaya admin janggal) harus terlihat dan bisa ditindaklanjuti.
- Nyaman di laptop dan HP; tabel besar tetap terbaca.

## Accessibility & Inclusion

Teks Indonesia, kontras cukup untuk dibaca di bawah cahaya kantor dan layar HP, target sentuh memadai, tidak mengandalkan warna saja untuk membedakan untung dan rugi.
