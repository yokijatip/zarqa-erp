# Laporan Uji Proses Bisnis — Zarqa ERP Web

Tanggal uji: 12 Desember 2026
Lingkungan: DEV (`zarqa-erp-development`). Production tidak disentuh oleh pengujian.
Cara uji: data DEV dikosongkan (flush), lalu semua alur dijalankan lewat tampilan web seperti bisnis yang sedang berjalan.

## Ringkasan

Semua alur utama yang diuji menghasilkan angka yang sama dengan hitungan manual: stok kain, produksi, stok barang jadi, penjualan, gaji, kas, dan laba. Ditemukan 3 bug kecil pada tampilan/query, semuanya sudah diperbaiki dan di-deploy ke production.

## Data uji

- Kain: Sabrina Hitam. Beli 200 yard @ Rp12.000, restok 100 yard @ Rp13.000.
- Model: Gamis Zahra (XS, S/M, L/XL), warna Hitam.
- Harga jual dasar: XS 200.000, S/M 220.000, L/XL 240.000.
- Harga jual Shopee: XS 210.000, S/M 230.000, L/XL 250.000.
- Harga produksi: XS 100.000, S/M 110.000, L/XL 120.000.
- Tarif per pcs: cutting 1.000, jahit 5.000, steam 500.
- Biaya admin kanal: Shopee 8%, TikTok 6%, Lazada 7%, Tokopedia 5%.
- Karyawan: kepala cutting, kepala jahit, kepala steam (borongan), admin gudang Rp2.500.000/bulan, admin HR Rp3.000.000/bulan.

## Hasil per proses

| Proses | Yang dilakukan | Hasil | Status |
|---|---|---|---|
| Stok kain | Tambah 200 yard, restok 100 yard | Stok 300 yard, harga terakhir 13.000, riwayat stok awal + restok tercatat. Pembelian Rp2.400.000 dan Rp1.300.000 masuk keuangan sebagai pembelian persediaan (bukan beban laba rugi) | Benar |
| Order cutting | 3 order (S/M 110 yd, XS 100 yd, L/XL 75 yd) | Kain terpotong 285 yard, sisa 15 yard. Perkiraan pcs: 50 / 50 / 30 | Benar |
| Cutting selesai | S/M selesai 48 dari 50, XS 50, L/XL 30 | Stok potongan 48 / 50 / 30 | Benar |
| Order jahit dari potongan | 2 order (58 pcs dan 70 pcs) | Stok potongan terpakai habis (FIFO). Asal potongan tiap batch tercatat tanpa duplikat | Benar |
| Jahit setor parsial | Batch 58 pcs: setor 30 pcs lebih dulu, 1 reject, sisa 27 pcs diselesaikan | Barang jadi bertambah sesuai pcs bagus | Benar |
| Jahit selesai | Batch 70 pcs: 67 bagus, 3 reject | Barang jadi bertambah 67 | Benar |
| Reject | 4 pcs masuk antrean. 2 diperbaiki, 1 dibuang, 1 belum ditindak | Stok bertambah hanya untuk yang diperbaiki. Yang dibuang tidak masuk stok | Benar |
| Steam mandiri | Catat 12 pcs | Stok barang jadi tidak berubah (sesuai aturan) | Benar |
| Barang keluar Shopee | 18 pcs (XS 10, S/M 5, L/XL 3) | Memakai harga Shopee, biaya admin 8% tercatat. Stok berkurang: XS 50 ke 40, S/M 47 ke 42, L/XL 29 ke 26 | Benar |
| Penggajian produksi | Cutting 128 pcs, Jahit 124 pcs | Cutting Rp128.000, Jahit Rp620.000. Pcs reject tidak dibayar | Benar |
| Penggajian reguler | Admin gudang dan admin HR | Rp2.500.000 dan Rp3.000.000 tercatat dan terbayar | Benar |
| Keuangan | Saldo awal Rp10.000.000, biaya listrik Rp500.000 | Lihat perhitungan di bawah | Benar |
| Dashboard | Periode Desember 2026 | Kas, laba, stok barang jadi sama dengan halaman Keuangan | Benar |

## Perhitungan keuangan (dicek manual)

Penjualan barang keluar Shopee:
- Penjualan kotor: 10 x 210.000 + 5 x 230.000 + 3 x 250.000 = Rp4.000.000
- Biaya admin 8%: Rp320.000
- Penjualan bersih: Rp3.680.000
- HPP (harga produksi): 10 x 100.000 + 5 x 110.000 + 3 x 120.000 = Rp1.910.000
- Laba kotor: Rp1.770.000 (margin 48%)

Uang kas:
- Saldo awal: Rp10.000.000
- Uang masuk (penjualan bersih): Rp3.680.000
- Uang keluar: bahan baku Rp3.700.000 + listrik Rp500.000 + gaji cutting Rp128.000 + gaji jahit Rp620.000 + gaji reguler Rp5.500.000 = Rp10.448.000
- Kas akhir: 10.000.000 + 3.680.000 - 10.448.000 = **Rp3.232.000** (sama dengan layar)

Laba bersih:
- Laba kotor Rp1.770.000 - listrik Rp500.000 - gaji reguler Rp5.500.000 = **-Rp4.230.000** (sama dengan layar)
- Rugi karena data uji hanya berisi satu penjualan kecil, sedangkan gaji reguler satu bulan penuh sudah dibayar. Ini wajar, bukan kesalahan hitung.

Aturan yang terbukti berlaku:
- Pembelian kain hanya mengurangi kas. Biayanya masuk laba rugi lewat HPP saat barang terjual.
- Gaji produksi sudah termasuk HPP, jadi tidak dihitung dua kali sebagai beban.
- Penjualan dihitung bersih setelah biaya admin marketplace.

## Bug yang ditemukan dan sudah diperbaiki (sudah di production)

1. Perkiraan pcs cutting salah karena pembulatan angka desimal (110 yard / 2,2 tampil 49 pcs, seharusnya 50). Diperbaiki di dialog order cutting dan halaman pembagian kain.
2. Daftar reject pending gagal dimuat karena butuh index Firestore. Query diubah, urutan dilakukan di aplikasi.
3. Riwayat Proses menampilkan "58 pcs berhasil" saat jahit baru dimulai. Sekarang tertulis "Mulai dikerjakan, target 58 pcs".

Perbaikan sebelumnya pada sesi yang sama (juga sudah di production): riwayat stok kain saat batch dihapus atau jumlah diubah, stok awal kain punya riwayat, dashboard tidak lagi menghitung cutting selesai sebagai antrean jahit, asal potongan tidak lagi dobel, developer bisa melihat dan mengubah harga/tarif.

## Belum diuji pada putaran ini

- Barang keluar: pending, batal, retur, dan Import List lewat tampilan (alur ini lolos uji tingkat fungsi pada putaran sebelumnya).
- Aset perusahaan dan penyusutan, budget, tutup buku, export PDF lewat tampilan.
- Halaman Laporan dan Laporan Aktivitas.
- Penggajian steam (belum ada karyawan steam yang mengerjakan pekerjaan pada data uji).

## Catatan perhatian

- Estimasi gaji reguler bernilai Rp0 saat periode "Semua waktu". Estimasi hanya muncul bila periode dipilih. Ini disengaja.
- Catatan pekerjaan steam mandiri tercatat atas nama akun yang login (admin), bukan karyawan steam. Bila gaji steam harus ke karyawan steam, pencatatan harus dilakukan dari akun/aplikasi karyawan steam.
- Data barang keluar menyimpan dua versi harga: tingkat atas memakai harga dasar, sedangkan rincian per barang memakai harga kanal. Laporan keuangan memakai harga kanal sehingga angkanya benar, tetapi tampilan lain yang membaca harga tingkat atas bisa menampilkan harga dasar.
- Production masih punya 2.048 batch lama dengan asal potongan (`sumber_cutting`) terduplikasi. Batch baru sudah benar. Perbaikan data lama belum dilakukan dan memerlukan persetujuan Anda.
