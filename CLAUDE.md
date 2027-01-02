# CLAUDE.md

Panduan untuk Claude Code (claude.ai/code) saat bekerja di repo ini.

## Gambaran Proyek

Zarqa ERP Web — sistem manajemen produksi untuk produsen busana Muslim (Zarqa). Alur: stok kain → cutting → stok potongan → jahit → steam → barang jadi → barang keluar (penjualan/pengiriman), plus reject, keuangan, penggajian, dan penjualan multi-kanal.

Dibangun dengan SvelteKit + Firebase, di-deploy sebagai SPA statis ke Firebase Hosting.

### Sistem Pasangan: Aplikasi Android (karyawan)

Repo ini adalah **sisi admin/web**. Aplikasi karyawan ada di repo terpisah: **`C:\Dev\Android\zarqa-erp-app`** (Kotlin + Jetpack Compose, MVVM, package `com.yoki.zarqaproduction`).

- Kedua aplikasi memakai **satu Firebase project yang sama** (Auth + Firestore). Tidak ada backend/API sendiri. Android menulis langsung ke Firestore dari client.
- Perubahan dari Android harus langsung terbaca di web, dan sebaliknya. **Kontrak data (nama koleksi, nama field, bentuk dokumen) harus identik di dua repo.** Ubah field/koleksi di sini → cek juga model & repository Android (`app/src/main/java/com/yoki/zarqaproduction/data/{model,repository}`), dan sebaliknya.
- Logika bisnis yang kompleks (setor parsial jahit, sync stok potongan, FIFO sumber, barang keluar, reject) **diimplementasi dua kali**: `src/lib/firebase/*.ts` di web dan `BatchRepository.kt` / `BarangJadiRepository.kt` / `RejectRepository.kt` dkk di Android. Menyamakan keduanya adalah tanggung jawab developer.
- Dokumen di repo Android (`CLAUDE.md`, `app/ANDROID_PRD.md`, `app/ANDROID_README.md`) sebagian besar **usang** (masih menyebut ukuran S/M/L/XL/XXL, hanya 4 koleksi, tanpa hijab/reject/steam mandiri). Percayai kode, bukan dokumen itu.

Pembagian peran:

| Role | Web | Android |
|------|-----|---------|
| `owner`, `developer` | Semua modul (super user) | `AdminScreen` |
| `admin_gudang` | Gudang, produksi, karyawan, penjualan, laporan | `AdminScreen` (stok, barang keluar, pembagian kain cutting, reject) |
| `admin_hr`, `admin_keuangan` | Modul sesuai bidang | Tidak dipakai (`RoleHomeScreen`) |
| `kepala_cutting` / `kepala_jahit` / `kepala_steam` | **Tidak boleh login** | Screen per divisi + Hasil Kerja + notifikasi |
| `staff` | Tidak login web | `RoleHomeScreen` |

`login()` di `src/lib/firebase/auth.ts` menolak role di luar `WEB_ALLOWED_ROLES` (admin_gudang, admin_hr, admin_keuangan, owner, developer). Role `kepala_*` hanya memakai aplikasi Android, walaupun halaman `/produksi/*` di web masih mengenal role tersebut.

## Perintah

```bash
npm run dev            # dev server (juga: dev:open, dev:host)
npm run build          # build production (adapter-static → folder build/)
npm run preview        # preview hasil build
npm run check          # svelte-kit sync + svelte-check (type-check)
npm run ship           # check lalu build + firebase deploy --only hosting
npm run deploy:hosting # build + firebase deploy --only hosting
npm run deploy:storage # deploy storage.rules

npm run test:e2e       # semua test Playwright (e2e/)
npm run test:user      # auth, dashboard, stok-potongan, order-potongan
npm run test:visual    # visual regression  (test:visual:update untuk update snapshot)
npm run test:ui        # Playwright UI
```

- Playwright (project `chromium` + `mobile`/Pixel 7) memakai `baseURL` `http://localhost:5173`, jadi dev server harus jalan. Kredensial test dari `.env` / `.env.test` (lihat `.env.test.example`).
- Ada satu unit test: `src/lib/import/barang-keluar.test.ts` (tidak ada runner unit terkonfigurasi di `package.json`).
- Deploy hosting: lihat `FIREBASE_HOSTING.md` (branch `production`).

## Tech Stack

- **SvelteKit 2 + Svelte 5** (runes: `$state`, `$derived`, `$effect`), TypeScript strict
- **adapter-static** dengan `fallback: 'index.html'` → SPA murni, **tidak ada load/server code yang berjalan di server**. (`stok-kain/+page.server.ts` dan `pengaturan/+page.ts` ada, tapi semua data diambil client-side.)
- **Tailwind CSS v4** via `@tailwindcss/vite` (tanpa `tailwind.config.js`; style di `src/routes/layout.css`)
- **shadcn-svelte** + **bits-ui** di `src/lib/components/ui/`; ikon `@lucide/svelte`
- **Firebase 12**: Firestore + Auth. Foto profil/model diunggah ke **Cloudinary** (`src/lib/cloudinary.ts`, env `PUBLIC_CLOUDINARY_*`); `storage.rules` hanya untuk `profile_photos/`
- **Playwright** untuk e2e dan visual regression

## Arsitektur

### Routing (`src/routes/`)

- `(auth)/login`, `(auth)/register` — tanpa sidebar
- `(dashboard)/…` — sidebar + guard role di `(dashboard)/+layout.svelte` (`canAccess()` per path, `ROUTE_MAP` untuk breadcrumb)
- Root `+layout.svelte`: auth guard (belum login → `/login`; sudah login di `/login` → `/dashboard`)

Modul di `(dashboard)`:

| Grup | Route |
|------|-------|
| Dashboard | `/dashboard` |
| Gudang | `/gudang`, `/stok-kain`, `/model-hijab`, `/stok-hijab`, `/model-baju[/id[/edit]]`, `/stok-potongan`, `/barang-jadi[/model_id]`, `/barang-keluar[/catat]`, `/warna` |
| Produksi | `/monitor-produksi[/id]`, `/produksi/cutting[/id/kain, /rekap]`, `/produksi/jahit`, `/produksi/steam` |
| Karyawan | `/karyawan`, `/karyawan/data[/uid]`, `/karyawan/penggajian` |
| Penjualan | `/penjualan`, `/penjualan/order`, `/penjualan/pengaturan` (kanal & biaya admin) |
| Keuangan | `/keuangan`, `/keuangan/budget` (budget hanya owner/developer) |
| Laporan | `/laporan`, `/laporan/gaji`, `/laporan/aktivitas` |
| Pengaturan | `/pengaturan/{profil,tampilan,bahasa,notifikasi,integrasi,flushing}` — `flushing` hanya owner/developer; `integrasi` masih simulasi/dummy; notifikasi web hanya jalan selama aplikasi terbuka (`firebase/notifikasi.ts`, lonceng di header) |

Sidebar (`app-sidebar.svelte`) menyaring submenu Produksi per role.

### Firebase layer (`src/lib/firebase/`)

Satu modul per domain; semua akses Firestore terisolasi di sini. `config.ts` mengekspor `db` & `auth`.

| File | Domain |
|------|--------|
| `auth.ts` | login/logout, profil, ganti password, foto profil |
| `karyawan.ts` | CRUD user (Auth + `users`), `ROLE_LABEL`, tarif |
| `stok-kain.ts`, `master-kain.ts`, `warna.ts` | stok kain (+riwayat), master nama kain, master warna |
| `model-baju.ts`, `model-hijab.ts` | master produk, harga, varian penjualan |
| `batch-produksi.ts` (±1900 baris) | seluruh siklus batch: buat order cutting/jahit, update status, setor parsial jahit→steam, sync stok potongan, FIFO `sumber_cutting`, complete, edit kuantitas, hapus |
| `stok-potongan.ts` | stok hasil cutting per model/warna/ukuran |
| `barang-jadi.ts` (±1750 baris) | stok barang jadi **dan seluruh logika barang keluar** (`catatBarangKeluar`, batal, retur, pending, FIFO `sumber_produksi`). `barang-keluar.ts` **kosong** — jangan dipakai |
| `reject-items.ts` | antrean reject & resolusi (diperbaiki, atau tidak bisa diperbaiki; tidak mengubah stok) |
| `pekerjaan-steam.ts` | pekerjaan Steam mandiri (tidak terikat batch) |
| `penggajian.ts`, `performa.ts` | rekap gaji & performa dari `collectionGroup('riwayat_proses')`, `pembayaran_gaji` |
| `keuangan.ts` | transaksi, budget, saldo awal, aset, tutup buku tahunan |
| `stok-hijab.ts`, `penjualan.ts`, `pagination.ts` | stok hijab/aksesori, pengaturan kanal penjualan, helper pagination kursor |

Koleksi Firestore yang dipakai: `users`, `batch_produksi` (+ sub `riwayat_proses`), `stok_kain` (+ `riwayat`), `master_kain`, `warna`, `model_baju`, `model_hijab`, `stok_hijab`, `stok_potongan`, `stok_barang_jadi`, `riwayat_barang_jadi`, `barang_keluar`, `reject_items` (+ sub `riwayat_resolusi`), `pekerjaan_steam`, `pembayaran_gaji`, `pengaturan_penjualan`, `transaksi_keuangan`, `users/{uid}/notifikasi` (ditulis Android).

Repo ini **tidak punya** Cloud Functions, security rules Firestore, maupun kode pengirim FCM. Android yang menyimpan token & menerima push.

### State (`src/lib/stores/`)

- `auth.store.ts` — `currentUser`, `userRole`, dan derived akses: `isAdmin`, `isGudangAccess`, `isProduksiAccess`, `isKaryawanManager`, `isOwner` (harga/tarif produksi hanya terlihat owner)
- `data-cache.svelte.ts` — cache in-memory per koleksi (`createCache<T>(fetcher, staleSec)`, `.get(force?)`, `.invalidate()`, `.set()`). Instance baru → daftarkan di `invalidateAllCaches()`. Setelah mutasi, invalidate cache terkait.
- Hemat kuota baca: fungsi daftar (tanpa rentang tanggal) memakai `liveDocs()` (`firebase/live.ts`, listener + cache disk), bukan `getDocs`. Jangan dipakai di logika simpan; setelah mutasi panggil `invalidate()` cache (atau `segarkan()`).
- `batch.store.ts`, `stok-kain.store.ts`, `display.store.ts`, `locale.store.ts`, `notification.store.ts` (preferensi lokal via localStorage)

### Tipe (`src/lib/types/index.ts`)

Sumber kebenaran tipe & helper domain (file lain di `types/` hanya pelengkap). Penting:

- `UserRole`: `staff | admin_gudang | admin_hr | admin_keuangan | kepala_cutting | kepala_jahit | kepala_steam | developer | owner`
- `StatusBatch`: `PENDING_KAIN → PENDING_CUTTING → CUTTING_IN_PROGRESS → CUTTING_DONE → JAHIT_IN_PROGRESS → JAHIT_DONE → STEAM_IN_PROGRESS → STEAM_DONE → COMPLETED`
- **Ukuran**: `UkuranBaju = 'XS' | 'S/M' | 'L/XL' | 'XXL'`. Data lama memakai `S`, `M`, `L`, `XL`, `M/S`. **Selalu** pakai `canonicalUkuran()` saat membaca dan `ukuranAliases()` saat query dokumen lama. Android masih mengirim/membaca string ukuran bebas.
- `jenis_produk?: 'baju' | 'hijab'` — data lama tanpa field ini = baju. Hijab tidak punya ukuran (`jumlah_target`, `model_hijab_id`, `stok_hijab_id`).
- Harga: `harga_jual_per_ukuran`, `harga_jual_per_kanal` (kanal penjualan dinamis dari `pengaturan_penjualan`), `varian_penjualan` (reguler + add-on aksesori hijab), snapshot harga disimpan di `DetailKeluar` supaya histori tidak berubah.
- `RiwayatProses.tipe`: `status_update | edit_kuantitas | setor_proses`; reject punya `reject_attribusi` (reject ditemukan di Steam bisa dibebankan ke Jahit untuk performa & gaji).
- Barang jadi & stok potongan menyimpan lot FIFO (`sumber_produksi`, `sumber_cutting`) agar bisa menelusuri siapa cutting/jahit/steam suatu pcs.

### Alur produksi (ringkas)

1. Order cutting dibuat (admin web atau Android) → `PENDING_KAIN` (kain belum lengkap) / `PENDING_CUTTING`. Stok kain dipotong, riwayat dicatat.
2. Hasil cutting masuk `stok_potongan` (per model+warna+ukuran, dengan `sumber_cutting`).
3. Order jahit dibuat **dari stok potongan** (`dari_potongan: true`, konsumsi FIFO). Halaman cutting dan jahit memfilter `CUTTING_DONE` memakai flag ini (lihat `src/lib/production-stages.ts`).
4. Jahit boleh setor parsial → child batch untuk steam, batch induk tersisa (`splitJahitPartialToSteam`).
5. Steam: pekerjaan mandiri dicatat di `pekerjaan_steam` (tidak mengubah stok/HPP); batch tetap bisa diselesaikan menjadi `COMPLETED`, tetapi stok tidak berubah di sini. Stok barang jadi/hijab bertambah lewat scan barcode di `/scan-masuk` (`scan-barang.ts`, kode di koleksi `kode_barang`).
6. Barang keluar mengurangi barang jadi (FIFO), bisa `pending`, dibatalkan, atau diretur. Scan di `/scan-keluar` digabung ke satu dokumen `barang_keluar` per tujuan per hari. Android punya scan yang sama (tab Scan, `ScanRepository.kt`) dan menulis ke dokumen yang sama. Reject masuk `reject_items`; yang diperbaiki masuk stok lewat scan.
7. Gaji dihitung per pcs dari `riwayat_proses` (+ `pekerjaan_steam`), memakai `tarif_per_pcs` / tarif per model (`tarif_cutting/jahit/steam`).

Setiap perubahan stok harus punya riwayat (stok sebelum/sesudah). Operasi multi-dokumen memakai `runTransaction` / `writeBatch`.

## Konvensi

- Route, koleksi, dan istilah domain memakai **Bahasa Indonesia** (`stok-kain`, `barang-jadi`, `penugasan`, `riwayat_proses`); nama field Firestore **snake_case**; identifier TS lain English/campuran.
- File komponen: kebab-case `.svelte`; modul/store/type: kebab-case `.ts`; store rune: `*.svelte.ts`.
- Halaman memuat data dengan `afterNavigate(() => load())`, bukan `onMount`.
- Query + tulis Firestore hanya di `src/lib/firebase/`, bukan di komponen/halaman.
- Pola upsert stok: query `where model_id + ukuran (+ warna)`, `addDoc` bila kosong, `updateDoc` bila ada (lihat `barang-jadi.ts`, `stok-potongan.ts`).
- Daftar tujuan pengiriman baku: `TUJUAN_PENGIRIMAN_OPTIONS` di `types/index.ts`.
- Periode laporan memakai `src/lib/period.ts`.

### UI

- Komponen interaktif wajib dari `src/lib/components/ui/` (shadcn-svelte / bits-ui): `Button`, `select`, `dropdown-menu`, `dialog` (konfirmasi/form), `sheet` (panel samping), `popover`, `table`. Jangan membuat `<button>`/dropdown/select/toggle HTML custom baru.
- Tambah komponen: `npx shadcn-svelte@latest add <nama>`. `cn()` di `src/lib/utils.ts` (clsx + tailwind-merge).
- Aksi destruktif: dialog konfirmasi + guard role. Form: loading, disabled, validasi, pesan error.

## Environment

Salin `.env.example` ke `.env`. Semua var berprefiks `PUBLIC_` (terekspos ke browser):

```
PUBLIC_FIREBASE_API_KEY / AUTH_DOMAIN / PROJECT_ID / STORAGE_BUCKET / MESSAGING_SENDER_ID / APP_ID
PUBLIC_CLOUDINARY_CLOUD_NAME / PUBLIC_CLOUDINARY_UPLOAD_PRESET
```

## Catatan & Peringatan

- **Tanpa security rules Firestore di repo.** Karena Android menulis langsung dari client, rules di Firebase Console adalah satu-satunya penjaga akses. Guard role di web hanya UI.
- Halaman **Flushing Database** menghapus koleksi operasional dan memakai password hardcoded di client — jangan diperluas, batasi ke owner/developer.
- `type-check` punya error/warning lama yang bukan dari perubahan baru: `ui/table/table-caption.svelte` (kompatibilitas shadcn-svelte), warning rune di `nav-main.svelte` & `period-selector.svelte`, warning a11y label di `karyawan/data/+page.svelte`.
- `PRD.md` menjelaskan tujuan produk & gap (sudah diperbarui). `AGENTS.md` adalah salinan file ini untuk agent lain.
- `.firebase/` (cache hosting) sering muncul modified di git — abaikan.

# Aturan global

- Untuk setiap pekerjaan UI/frontend (halaman, komponen, styling), selalu gunakan skill impeccable.
- Hindari tampilan generik AI: gradien ungu, font Inter default, emoji sebagai ikon, layout hero + 3 kartu.
