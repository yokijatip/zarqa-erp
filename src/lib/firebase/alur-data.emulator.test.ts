// Alur penuh terhadap emulator Firestore dengan security rules asli. Jalankan:
// npx firebase emulators:exec --only firestore --project demo-zarqa "npx vitest run src/lib/firebase/alur-data.emulator.test.ts"
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { collection, doc, getDoc, getDocs, serverTimestamp, setDoc, Timestamp, updateDoc } from 'firebase/firestore';

const HOST = process.env.FIRESTORE_EMULATOR_HOST;
const PROJECT = 'demo-zarqa';

vi.mock('$env/static/public', () => ({ PUBLIC_FIREBASE_API_KEY: 'uji' }));
vi.mock('./config', async () => {
  const { initializeApp } = await import('firebase/app');
  const { connectFirestoreEmulator, getFirestore } = await import('firebase/firestore');
  const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080').split(':');
  const db = getFirestore(initializeApp({ projectId: 'demo-zarqa', apiKey: 'uji' }));
  connectFirestoreEmulator(db, host, Number(port), { mockUserToken: { sub: 'bos' } });
  return { db, auth: { currentUser: { uid: 'bos' }, onAuthStateChanged: () => () => {} } };
});

const { db } = await import('./config');
const kain = await import('./stok-kain');
const batch = await import('./batch-produksi');
const jadi = await import('./barang-jadi');
const scan = await import('./scan-barang');
const hijab = await import('./stok-hijab');
const gaji = await import('./penggajian');
const keu = await import('./keuangan');
const modelBaju = await import('./model-baju');
const modelHijab = await import('./model-hijab');
const reject = await import('./reject-items');
const steam = await import('./pekerjaan-steam');
const { segarkan } = await import('./live');
const notif = await import('./notifikasi');
const ledger = await import('$lib/finance/ledger');
const { itemBaju, itemHijab } = await import('$lib/scan/keluar');

type Data = Record<string, any>;
const semua = async (path: string): Promise<Data[]> =>
  (await getDocs(collection(db, path))).docs.map((d) => ({ id: d.id, ...d.data() }));
const ambil = async (path: string): Promise<Data> => (await getDoc(doc(db, path))).data() as Data;
const jumlah = (list: Data[], f: (d: Data) => number) => Math.round(list.reduce((s, d) => s + f(d), 0) * 1000) / 1000;
const bos = { uid: 'bos', nama: 'Bos' };
const JAHIT = { uid: 'jahit', nama: 'Jahit' };
const CUTTING = { uid: 'cutting', nama: 'Cutting' };
const warna = { warna_id: 'w1', nama_warna: 'HITAM', kode_hex_warna: '#000000' };
const beli = (nominal: number) => ({ tanggal: new Date(), nominal, deskripsi: 'Beli kain' });

/** Hubungan antar angka yang harus selalu benar, apa pun yang baru saja dilakukan. */
async function cekSemuaAngka(): Promise<void> {
  const trx = await semua('transaksi_keuangan');
  for (const k of await semua('stok_kain')) {
    const riwayat = await semua(`stok_kain/${k.id}/riwayat`);
    expect(k.stok_tersedia, `stok ${k.nama_kain}`).toBeGreaterThanOrEqual(0);
    for (const r of riwayat) if (r.timestamp) expect(r.dicatat_oleh_uid ?? 'kosong', `pelaku ${r.catatan}`).toBe('bos');
    expect(jumlah(riwayat, (r) => r.stok_sesudah - r.stok_sebelum), `riwayat ${k.nama_kain}`).toBe(k.stok_tersedia);
    for (const t of trx.filter((t) => t.referensi?.startsWith(`restock_kain:${k.id}:`))) {
      const r = riwayat.find((r) => t.referensi.endsWith(r.id))!;
      expect(t.nominal, 'kas = jumlah x harga').toBe((r.jumlah_dikoreksi ?? r.jumlah) * r.harga_per_unit);
    }
  }
  for (const s of await semua('stok_potongan')) {
    expect(s.stok_tersedia, `potongan ${s.nama_model}`).toBe(s.total_masuk - s.total_terpakai);
    expect(jumlah(s.sumber_cutting ?? [], (l) => l.jumlah_pcs), 'lot potongan').toBe(s.stok_tersedia);
  }
  const keluar = (await semua('barang_keluar')).flatMap((k) => {
    const aktif = k.items.filter((i: Data) => i.status !== 'pending');
    expect(k.total_pcs, 'total pcs pengiriman').toBe(jumlah(aktif, (i) => i.total_pcs));
    expect(k.total_pending_pcs, 'total pending').toBe(jumlah(k.items, (i) => i.total_pcs) - k.total_pcs);
    return aktif;
  });
  for (const s of await semua('stok_barang_jadi')) {
    expect(s.stok_tersedia, `barang jadi ${s.nama_model}`).toBeGreaterThanOrEqual(0);
    expect(s.stok_tersedia).toBe(s.total_masuk - s.total_keluar);
    const terkirim = jumlah(
      keluar.filter((i) => (i.stok_model_id ?? i.model_id) === s.model_id && i.nama_warna === s.nama_warna)
        .flatMap((i) => i.detail_keluar).filter((d: Data) => d.ukuran === s.ukuran),
      (d) => d.jumlah_pcs,
    );
    expect(s.total_keluar, 'terkirim = keluar dari stok').toBe(terkirim);
  }
  const hijabPerModel = new Set<string>();
  for (const s of await semua('stok_hijab')) {
    expect(s.stok_tersedia).toBe(s.total_masuk - s.total_keluar);
    const riwayat = await semua(`stok_hijab/${s.id}/riwayat`);
    expect(jumlah(riwayat, (r) => r.stok_sesudah - r.stok_sebelum), `riwayat hijab ${s.nama_hijab}`).toBe(s.stok_tersedia);
    const kunci = `${s.model_hijab_id}|${s.nama_warna}`;
    expect(hijabPerModel.has(kunci), 'kartu hijab dobel').toBe(false);
    hijabPerModel.add(kunci);
  }
}

describe.skipIf(!HOST)('alur data', () => {
  let kainId = '';
  let modelId = '';
  let hijabModelId = '';
  let hijabStokId = '';

  beforeAll(async () => {
    await fetch(`http://${HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
    const users = { bos: 'owner', cutting: 'kepala_cutting', jahit: 'kepala_jahit', steam: 'kepala_steam', satpam: 'staff' };
    for (const [uid, role] of Object.entries(users)) {
      const res = await fetch(`http://${HOST}/v1/projects/${PROJECT}/databases/(default)/documents/users/${uid}`, {
        method: 'PATCH',
        headers: { authorization: 'Bearer owner' },
        body: JSON.stringify({ fields: { role: { stringValue: role }, name: { stringValue: uid }, uid: { stringValue: uid } } }),
      });
      expect(res.status).toBe(200);
    }
    modelId = await modelBaju.addModelBaju({
      nama_model: 'MARINA ABAYA', ukuran_tersedia: ['S/M', 'L/XL'],
      harga_jual_per_ukuran: { 'S/M': 200_000, 'L/XL': 210_000 }, harga_produksi_per_ukuran: { 'S/M': 90_000, 'L/XL': 95_000 },
    } as any);
    hijabModelId = await modelHijab.addModelHijab({ nama_hijab: 'PASHMINA', harga_jual: 50_000, harga_produksi: 20_000 } as any);
  });

  it('nama model tidak bisa dobel', async () => {
    await expect(modelBaju.addModelBaju({ nama_model: ' marina abaya ', ukuran_tersedia: [] } as any)).rejects.toThrow('sudah ada');
    await expect(modelHijab.addModelHijab({ nama_hijab: 'Pashmina' } as any)).rejects.toThrow('sudah ada');
    await modelBaju.updateModelBaju(modelId, { nama_model: 'MARINA ABAYA', deskripsi: 'tetap boleh diedit' });
    const lain = await modelBaju.addModelBaju({ nama_model: 'LUNA', ukuran_tersedia: ['S/M'] } as any);
    await expect(modelBaju.updateModelBaju(lain, { nama_model: 'Marina Abaya' })).rejects.toThrow('sudah ada');
  });

  it('restock kain: stok, kas, dan koreksi selalu sama', async () => {
    const input = { nama_kain: 'SABRINA', ...warna, satuan: 'yard' as const, harga_per_unit: 18_750, stok_tersedia: 100 };
    kainId = await kain.addStokKain(input, { pembelianKeuangan: beli(1_875_000) });
    await expect(kain.addStokKain(input)).rejects.toThrow('sudah ada');
    await kain.restockKain(kainId, 345, { harga_per_unit: 187_500, pembelianKeuangan: beli(345 * 187_500) });
    await cekSemuaAngka();

    let riwayat = await kain.getRiwayatStokKain(kainId);
    const salah = riwayat.find((r) => r.jumlah === 345)!;
    expect(kain.periksaRestock(345, 18_750, 18_750, riwayat)).toHaveLength(1);
    await kain.koreksiRestock(kainId, salah, { jumlah: 345, harga_per_unit: 18_750 });
    expect((await ambil(`stok_kain/${kainId}`)).harga_per_unit).toBe(18_750);
    await cekSemuaAngka();

    // Catatan persis "Stok awal" pada restock biasa tidak boleh menyentuh kas stok awal.
    await kain.restockKain(kainId, 10, { catatan: 'Stok awal', harga_per_unit: 18_750, pembelianKeuangan: beli(187_500) });
    riwayat = await kain.getRiwayatStokKain(kainId);
    await kain.koreksiRestock(kainId, riwayat.find((r) => r.jumlah === 10)!, { jumlah: 0, harga_per_unit: 18_750 });
    const trx = await semua('transaksi_keuangan');
    expect(trx.map((t) => t.nominal).sort()).toEqual([1_875_000, 6_468_750]);
    await cekSemuaAngka();

    await expect(kain.kurangiStokManual(kainId, -5)).rejects.toThrow();
    await expect(kain.kurangiStokManual(kainId, 9999)).rejects.toThrow('tidak mencukupi');
    await expect(kain.deleteStokKain(kainId)).rejects.toThrow('Stok masih 445 yard');
    await cekSemuaAngka();
  });

  it('stok awal dari Android bisa dikoreksi berikut kasnya', async () => {
    await setDoc(doc(db, 'stok_kain/android'), { nama_kain: 'CRINCLE', satuan: 'yard', stok_tersedia: 9568, stok_terpakai: 0, harga_per_unit: 12_500 });
    await setDoc(doc(db, 'stok_kain/android/riwayat/r1'), { tipe: 'stok_awal', jumlah: 9568, stok_sebelum: 0, stok_sesudah: 9568, catatan: 'dari toko', harga_per_unit: 12_500, dicatat_oleh_uid: 'bos', timestamp: Timestamp.now() });
    await setDoc(doc(db, 'transaksi_keuangan/android'), { tipe: 'pengeluaran', kategori: 'bahan_baku', nominal: 119_600_000, referensi: 'stok_kain:android', tanggal: Timestamp.now() });
    await kain.koreksiRestock('android', (await kain.getRiwayatStokKain('android'))[0], { jumlah: 956.8, harga_per_unit: 12_500 });
    expect((await ambil('stok_kain/android')).stok_tersedia).toBe(956.8);
    expect((await ambil('transaksi_keuangan/android')).nominal).toBe(11_960_000);
    await cekSemuaAngka();
  });

  it('cutting: kain keluar sekali, edit dan hapus mengembalikan kain', async () => {
    const order = (pcs: number, yard: number) => ({
      model_id: modelId, nama_model: 'MARINA ABAYA', ...warna,
      detail_ukuran: [{ ukuran: 'S/M' as const, jumlah_pcs: pcs }, { ukuran: 'L/XL' as const, jumlah_pcs: pcs }],
      kain_digunakan: [{ kain_id: kainId, nama_kain: 'SABRINA', satuan: 'yard' as const, jumlah_dipakai: yard }],
      penugasan: { cutting: CUTTING },
    });
    const salah = await batch.createBatchProduksi(order(10, 50), 'bos');
    expect((await ambil(`stok_kain/${kainId}`)).stok_tersedia).toBe(395);
    await batch.editKuantitasBatch(salah, [{ ukuran: 'S/M', jumlah_pcs: 7 }], 'bos', 'Bos');
    await batch.editKuantitasBatch(salah, [{ ukuran: 'S/M', jumlah_pcs: 9 }], 'bos', 'Bos');
    await cekSemuaAngka();
    await batch.deleteBatchProduksi(salah);
    await expect(batch.deleteBatchProduksi(salah)).rejects.toThrow();
    expect((await ambil(`stok_kain/${kainId}`)).stok_tersedia).toBe(445);
    await expect(batch.createBatchProduksi(order(10, 9999), 'bos')).rejects.toThrow('tidak mencukupi');
    await cekSemuaAngka();

    const id = await batch.createBatchProduksi(order(20, 80), 'bos');
    await batch.updateStatusBatch(id, 'CUTTING_IN_PROGRESS', 'cutting', 'Cutting', { status_dari: 'PENDING_CUTTING', pcs_berhasil: 40, pcs_reject: 0 }, CUTTING);
    await expect(
      batch.updateStatusBatch(id, 'CUTTING_DONE', 'cutting', 'Cutting', { status_dari: 'PENDING_CUTTING', pcs_berhasil: 40, pcs_reject: 0 }),
    ).rejects.toThrow('sudah berubah');
    await expect(
      batch.updateStatusBatch(id, 'CUTTING_DONE', 'cutting', 'Cutting', { status_dari: 'CUTTING_IN_PROGRESS', pcs_berhasil: 400, pcs_reject: 0 }),
    ).rejects.toThrow('melebihi sisa');
    await batch.updateStatusBatch(id, 'CUTTING_DONE', 'cutting', 'Cutting', { status_dari: 'CUTTING_IN_PROGRESS', pcs_berhasil: 40, pcs_reject: 0 });
    await Promise.all([batch.sinkronStokPotonganBatch(id), batch.sinkronStokPotonganBatch(id)]);
    expect(jumlah(await semua('stok_potongan'), (s) => s.stok_tersedia)).toBe(40);
    await expect(batch.deleteBatchProduksi(id)).rejects.toThrow('sudah masuk stok potongan');
    await cekSemuaAngka();
  });

  it('jahit: setor parsial, halaman basi, dan selesai ganda tidak melebihkan pcs', async () => {
    const order = { model_id: modelId, nama_model: 'MARINA ABAYA', ...warna, detail_ukuran: [{ ukuran: 'S/M' as const, jumlah_pcs: 15 }], kain_digunakan: [], penugasan: { jahit: JAHIT } };
    const batal = await batch.createBatchDariPotongan(order, 'bos');
    await batch.deleteBatchProduksi(batal);
    await cekSemuaAngka();

    const id = await batch.createBatchDariPotongan(order, 'bos');
    await expect(batch.createBatchDariPotongan(order, 'bos')).rejects.toThrow('tidak mencukupi');
    await cekSemuaAngka();
    await batch.updateStatusBatch(id, 'JAHIT_IN_PROGRESS', 'jahit', 'Jahit', { status_dari: 'CUTTING_DONE', pcs_berhasil: 15, pcs_reject: 0 }, JAHIT);
    const anak = (await batch.splitJahitPartialToSteam(id, 'jahit', 'Jahit', [{ ukuran: 'S/M', jumlah_pcs: 5 }], [{ ukuran: 'S/M', jumlah_pcs: 1 }]))!;
    const selesai = (pcs: number, dari: any) => ({ status_dari: dari, pcs_berhasil: pcs, pcs_reject: 0 });
    await batch.completeBatchProduksi(anak, 'jahit', 'Jahit', selesai(5, 'JAHIT_DONE'));
    // Halaman yang dibuka sebelum setor parsial masih menampilkan 15 pcs.
    await expect(batch.completeBatchProduksi(id, 'jahit', 'Jahit', selesai(15, 'JAHIT_IN_PROGRESS'), [{ ukuran: 'S/M', jumlah_pcs: 15 }])).rejects.toThrow('melebihi sisa');
    const hasil = await Promise.allSettled([1, 2].map(() => batch.completeBatchProduksi(id, 'jahit', 'Jahit', selesai(9, 'JAHIT_IN_PROGRESS'))));
    expect(hasil.filter((h) => h.status === 'fulfilled')).toHaveLength(1);

    const [r] = await semua('reject_items');
    await reject.resolveRejectItem(r.id, 'diperbaiki', 1, bos);
    await expect(reject.resolveRejectItem(r.id, 'diperbaiki', 1, bos)).rejects.toThrow('Sisa reject');
    await cekSemuaAngka();
  });

  it('gaji: pcs dibayar sama dengan pcs dikerjakan dan tidak bisa dobel', async () => {
    await steam.catatPekerjaanSteam({ model_id: modelId, nama_model: 'MARINA ABAYA', ukuran: 'S/M', pcs: 12 }, 'steam', 'Steam');
    const data = await gaji.getPenggajianPeriode(null);
    const pcs = Object.fromEntries(data.map((d) => [d.uid, d.total_pcs]));
    // Jahit 5 + 9 + 1 perbaikan reject.
    expect(pcs).toEqual({ cutting: 40, jahit: 15, steam: 12 });
    for (const d of data) expect(jumlah(d.breakdown, (b) => b.pcs), d.uid).toBe(d.total_pcs);

    const baris = data.find((d) => d.uid === 'jahit')!;
    const hitung = gaji.hitungGajiKaryawan(baris, [{ nama_model: 'MARINA ABAYA', tarif_per_pcs: 10_000 }]);
    expect(hitung.total_gaji).toBe(150_000);
    const kini = Date.now();
    const slip = {
      karyawan_uid: 'jahit', karyawan_nama: 'Jahit', divisi: 'Jahit',
      periode_start: new Date(kini - 864e5).toISOString(), periode_end: new Date(kini + 864e5).toISOString(),
      total_pcs: 15, total_gaji: hitung.total_gaji, detail_per_model: hitung.detail_per_model,
    };
    const waktuKerja = baris.breakdown.flatMap((b) => b.waktu ?? []);
    await new Promise((r) => setTimeout(r, 20));
    // Pekerjaan baru masuk saat halaman gaji masih terbuka: tidak ada di slip, jadi belum lunas.
    await setDoc(doc(db, 'batch_produksi/susulan'), { nama_model: 'MARINA ABAYA', ...warna, detail_ukuran: [], total_pcs: 7, status: 'COMPLETED', penugasan: { jahit: JAHIT }, createdAt: Timestamp.now(), updatedAt: Timestamp.now() });
    const catat = (id: string, dari: string, ke: string, tipe = 'status_update') => setDoc(doc(db, `batch_produksi/susulan/riwayat_proses/${id}`), {
      tipe, status_dari: dari, status_ke: ke, pcs_berhasil: 7, pcs_reject: 0, updated_by_uid: 'jahit', updated_by_nama: 'Jahit', timestamp: serverTimestamp(),
    });
    await catat('kerja', 'JAHIT_IN_PROGRESS', 'JAHIT_DONE');
    await catat('tutup', 'JAHIT_DONE', 'COMPLETED');
    await catat('koreksi', 'JAHIT_DONE', 'JAHIT_DONE', 'edit_kuantitas');
    const klikGanda = await Promise.allSettled([1, 2].map(() => gaji.simpanPembayaranGaji(slip, { waktuKerja })));
    expect(klikGanda.filter((h) => h.status === 'fulfilled')).toHaveLength(1);
    segarkan();
    const besok = new Date(Date.now() + 864e5);
    expect((await gaji.getUpahTertinggal(besok)).find((r) => r.uid === 'jahit')?.total_pcs).toBe(7);
    await expect(gaji.simpanPembayaranGaji({ ...slip, periode_start: new Date(kini - 5 * 864e5).toISOString() }, { waktuKerja })).rejects.toThrow('sudah dibayar');

    await gaji.simpanPembayaranGaji({ ...slip, karyawan_uid: 'steam', karyawan_nama: 'Steam', divisi: 'Steam', total_gaji: 24_000 }, { waktuKerja: [] });
    await expect(steam.hapusPekerjaanSteam((await semua('pekerjaan_steam'))[0].id)).rejects.toThrow('sudah masuk pembayaran');
  });

  it('gaji reguler: ganti tulisan divisi atau geser periode tetap ditolak', async () => {
    const slip = (divisi: string, dari: string, sampai: string) => ({
      karyawan_uid: 'satpam', karyawan_nama: 'Satpam', divisi, periode_start: `${dari}T00:00:00.000Z`, periode_end: `${sampai}T16:00:00.000Z`,
      total_pcs: 0, total_gaji: 1_000_000, detail_per_model: [],
    });
    await gaji.simpanPembayaranGaji(slip('petugas gudang', '2026-12-07', '2026-12-13'));
    await expect(gaji.simpanPembayaranGaji(slip('Petugas Gudang', '2026-12-07', '2026-12-13'))).rejects.toThrow('sudah pernah');
    await expect(gaji.simpanPembayaranGaji(slip('karyawan', '2026-12-10', '2026-12-16'))).rejects.toThrow('sudah pernah');
    await expect(gaji.simpanPembayaranGaji(slip('karyawan', '2026-12-20', '2026-12-26'), { satuPerBulan: true })).rejects.toThrow('Gaji bulanan');
    await gaji.simpanPembayaranGaji(slip('karyawan', '2026-12-14', '2026-12-20'));
  });

  it('hijab: satu kartu per model dan warna, tidak bisa dihapus selagi ada stok', async () => {
    hijabStokId = await hijab.addStokHijab({ model_hijab_id: hijabModelId, nama_hijab: 'PASHMINA', ...warna, stok_tersedia: 10 } as any);
    await expect(hijab.addStokHijab({ model_hijab_id: hijabModelId, nama_hijab: 'PASHMINA', ...warna, stok_tersedia: 1 } as any)).rejects.toThrow('sudah ada');
    await expect(hijab.deleteStokHijab(hijabStokId)).rejects.toThrow('Stok masih 10');

    // Batch hijab tanpa stok_hijab_id harus memakai kartu yang sudah ada.
    await setDoc(doc(db, 'batch_produksi/hj'), {
      jenis_produk: 'hijab', model_id: hijabModelId, model_hijab_id: hijabModelId, nama_model: 'PASHMINA', ...warna, detail_ukuran: [], kain_digunakan: [],
      jumlah_target: 20, total_pcs: 20, pcs_saat_ini: 20, status: 'STEAM_IN_PROGRESS', dibuat_oleh: 'bos', createdAt: Timestamp.now(),
    });
    const setor = (pcs: number) => ({ status_dari: 'STEAM_IN_PROGRESS' as const, pcs_berhasil: pcs, pcs_reject: 0 });
    await batch.recordSteamPartialProgress('hj', 'steam', 'Steam', setor(8));
    await expect(batch.completeBatchProduksi('hj', 'steam', 'Steam', setor(20))).rejects.toThrow('melebihi sisa');
    await batch.completeBatchProduksi('hj', 'steam', 'Steam', setor(12));
    await cekSemuaAngka();
  });

  it('scan masuk dan keluar: batal ganda hanya dihitung sekali', async () => {
    const kode = { id: 'K1', jenis: 'baju' as const, model_id: modelId, nama_model: 'MARINA ABAYA', ...warna, ukuran: 'S/M' as const, kode_model: 'MA', kode_warna: 'HT' };
    const masuk: Awaited<ReturnType<typeof scan.scanMasuk>>[] = [];
    for (let i = 0; i < 6; i++) masuk.push(await scan.scanMasuk(kode, bos));
    const batal = await Promise.allSettled([1, 2].map(() => scan.batalScanMasuk('baju', masuk[5], bos)));
    expect(batal.filter((h) => h.status === 'fulfilled')).toHaveLength(1);
    await cekSemuaAngka();

    const models = await modelBaju.getModelBajuList();
    const tujuan = 'Shopee';
    const doc_id = scan.idCatatanKeluar(tujuan);
    const item = itemBaju(kode, models);
    await scan.ubahScanKeluar({ doc_id, tujuan, baju: kode, tambah: item, petugas: bos });
    // Halaman membatalkan dengan item yang dikembalikan (sudah berisi harga), bukan item mentah.
    const { item: tersimpan } = await scan.ubahScanKeluar({ doc_id, tujuan, baju: kode, tambah: item, petugas: bos });
    const kodeHijab = { ...kode, id: 'H1', jenis: 'hijab' as const, model_id: hijabModelId, nama_model: 'PASHMINA', ukuran: undefined, stok_hijab_id: hijabStokId };
    await scan.ubahScanKeluar({ doc_id, tujuan, tambah: itemHijab(kodeHijab, await modelHijab.getModelHijabList()), petugas: bos });
    await cekSemuaAngka();
    await scan.ubahScanKeluar({ doc_id, tujuan, baju: kode, hapus: tersimpan, petugas: bos });
    await cekSemuaAngka();

    const hasil = await Promise.allSettled([1, 2].map(() => jadi.batalBarangKeluar(doc_id, bos)));
    expect(hasil.filter((h) => h.status === 'fulfilled')).toHaveLength(1);
    const [stok] = await semua('stok_barang_jadi');
    expect(stok.stok_tersedia).toBe(5);
    await cekSemuaAngka();
  });

  it('barang keluar: pending, retur, dan batal memakai item yang dilihat pengguna', async () => {
    const item = (ukuran: string, pcs: number, status: string) => ({
      model_id: modelId, nama_model: 'MARINA ABAYA', ...warna, detail_keluar: [{ ukuran, jumlah_pcs: pcs }], total_pcs: pcs, status,
    });
    await jadi.tambahStokBarangJadi(modelId, 'MARINA ABAYA', [{ ukuran: 'L/XL', jumlah_pcs: 4 }], warna, { ...bos, tipe: 'masuk_restock' });
    const input = (items: Data[]) => ({ model_id: modelId, nama_model: 'MARINA ABAYA', detail_keluar: [], items, total_pcs: 0, tujuan: 'Shopee' }) as any;
    await expect(jadi.catatBarangKeluar(input([item('S/M', 99, 'keluar')]), 'bos')).rejects.toThrow('tidak mencukupi');
    const id = await jadi.catatBarangKeluar(input([item('S/M', 3, 'keluar'), item('L/XL', 4, 'keluar'), item('S/M', 5, 'pending')]), 'bos');
    await cekSemuaAngka();

    const lihat = async () => ((await ambil(`barang_keluar/${id}`)).items ?? []) as any[];
    const awal = await lihat();
    await jadi.batalItemBarangKeluar(id, 0, bos, awal[0]);
    // Layar orang kedua masih lama: nomor 0 sekarang barang lain.
    await expect(jadi.batalItemBarangKeluar(id, 0, bos, awal[0])).rejects.toThrow('sudah diubah orang lain');
    await expect(jadi.returBarangKeluarItem(id, 0, [{ ukuran: 'S/M', jumlah_pcs: 1 }], bos, awal[0])).rejects.toThrow('sudah diubah orang lain');
    await cekSemuaAngka();

    await jadi.returBarangKeluarItem(id, 0, [{ ukuran: 'L/XL', jumlah_pcs: 1 }], bos, (await lihat())[0]);
    await expect(jadi.returBarangKeluarItem(id, 0, [{ ukuran: 'L/XL', jumlah_pcs: 9 }], bos)).rejects.toThrow('melebihi');
    await cekSemuaAngka();
    const proses = await Promise.allSettled([1, 2].map(async () => jadi.prosesPendingBarangKeluar(id, 1, bos, awal[2])));
    expect(proses.filter((h) => h.status === 'fulfilled')).toHaveLength(1);
    await cekSemuaAngka();
  });

  it('kas di halaman Keuangan sama dengan hitungan manual', async () => {
    await keu.saveSaldoAwalKeuangan({ tanggal: new Date(Date.now() - 30 * 864e5), saldo_kas: 50_000_000, modal_awal: 50_000_000 } as any);
    const aset = await keu.addAsetPerusahaan({ nama_aset: 'Mesin', kategori: 'mesin', tanggal_beli: new Date(), jumlah: 2, harga_satuan: 1_000_000, kondisi: 'baik' } as any);
    await keu.updateAsetPerusahaan(aset, { harga_satuan: 1_500_000 });
    const sementara = await keu.addAsetPerusahaan({ nama_aset: 'Meja', kategori: 'furnitur', tanggal_beli: new Date(), jumlah: 1, harga_satuan: 700_000, kondisi: 'baik' } as any);
    await keu.deleteAsetPerusahaan(sementara);
    await expect(keu.addTransaksiKeuangan({ tipe: 'pengeluaran', kategori: 'sewa', tanggal: new Date(), nominal: -5, deskripsi: 'x' } as any)).rejects.toThrow('Nominal');
    await keu.addTransaksiKeuangan({ tipe: 'pengeluaran', kategori: 'sewa', tanggal: new Date(), nominal: 400_000, deskripsi: 'Sewa' } as any);

    segarkan();
    const keluar = await jadi.getRiwayatBarangKeluar();
    const baris = ledger.gabungkanBaris(
      ledger.buildSalesLines(keluar, await modelBaju.getModelBajuList(false)),
      ledger.buildManualLines(await keu.getTransaksiKeuangan(null)),
      ledger.buildPayrollLines(await gaji.getPembayaranGajiPeriode(null)),
    );
    const kas = ledger.hitungKas(baris, null, { saldoAwal: await keu.getSaldoAwalKeuangan(), tutupBuku: [] });
    const bersih = jumlah(keluar.flatMap((k) => k.items!).filter((i) => i.status !== 'pending').flatMap((i) => i.detail_keluar), (d) => d.jumlah_pcs * d.harga_jual_bersih);
    expect(bersih).toBeGreaterThan(0);
    expect(kas.keluarBahanBaku).toBe(1_875_000 + 6_468_750 + 11_960_000);
    expect(kas.keluarAset).toBe(3_000_000);
    expect(kas.keluarGaji).toBe(150_000 + 24_000 + 2_000_000);
    expect(kas.masukPenjualan).toBe(bersih);
    expect(kas.saldoAkhir).toBe(50_000_000 + bersih - kas.keluarBahanBaku - 3_000_000 - 400_000 - kas.keluarGaji);
  });

  it('setelah tutup buku, data lama terkunci dan harga kain tidak berubah diam-diam', async () => {
    const riwayat = (await kain.getRiwayatStokKain(kainId)).find((r) => r.jumlah === 345)!;
    const [keluar] = await semua('barang_keluar');
    const sebelum = await ambil(`stok_kain/${kainId}`);
    const akhirTahun = new Date();
    await keu.catatTutupBukuTahunan({ tahun: akhirTahun.getFullYear(), tanggal_tutup: akhirTahun, saldo_kas_akhir: 1, pembagian_karyawan: [], snapshot_persediaan: {}, saldo_awal_tahun_berikutnya: {} } as any);
    await expect(keu.catatTutupBukuTahunan({ tahun: akhirTahun.getFullYear(), tanggal_tutup: akhirTahun, pembagian_karyawan: [], snapshot_persediaan: {}, saldo_awal_tahun_berikutnya: {} } as any)).rejects.toThrow('sudah tersimpan');
    await expect(kain.koreksiRestock(kainId, riwayat, { jumlah: 1, harga_per_unit: 1 })).rejects.toThrow('sudah ditutup');
    await expect(jadi.batalBarangKeluar(keluar.id, bos)).rejects.toThrow('sudah ditutup');
    await expect(kain.restockKain(kainId, 1, { pembelianKeuangan: beli(1) })).rejects.toThrow('sudah ditutup');
    expect(await ambil(`stok_kain/${kainId}`)).toEqual(sebelum);
    await cekSemuaAngka();
  });

  it('notifikasi web: satu kali untuk tiap kejadian, tidak mengulang yang lama', async () => {
    const batchBaru = { nama_model: 'MARINA ABAYA', ...warna, detail_ukuran: [], total_pcs: 7, createdAt: serverTimestamp(), updatedAt: serverTimestamp() };
    await setDoc(doc(db, 'stok_kain/notif'), { nama_kain: 'NOTIF', nama_warna: 'HITAM', satuan: 'yard', stok_tersedia: 150, stok_terpakai: 0, updatedAt: serverTimestamp() });
    const terima: string[] = [];
    const berhenti = notif.pantauNotifikasi(
      ['batch_selesai', 'batch_pending', 'barang_keluar', 'stok_menipis'],
      new Date(),
      (p, langsung) => terima.push(`${p.jenis} ${langsung} ${p.isi}`),
    );
    await new Promise((selesai) => setTimeout(selesai, 1000));
    expect(terima).toEqual([]);

    await setDoc(doc(db, 'batch_produksi/notif'), { ...batchBaru, kode_batch: 'N1', status: 'PENDING_CUTTING' });
    await updateDoc(doc(db, 'batch_produksi/notif'), { status: 'COMPLETED', updatedAt: serverTimestamp() });
    await kain.kurangiStokManual('notif', 60);
    await kain.kurangiStokManual('notif', 10);
    await setDoc(doc(db, 'barang_keluar/notif'), { tujuan: 'Shopee', items: [], total_pcs: 4, total_pending_pcs: 0, tanggal_keluar: serverTimestamp() });
    await new Promise((selesai) => setTimeout(selesai, 1000));
    berhenti();
    expect([...new Set(terima)].sort()).toEqual([
      'barang_keluar true 4 pcs',
      'batch_pending true MARINA ABAYA · HITAM · 7 pcs · N1',
      'batch_selesai true MARINA ABAYA · HITAM · 7 pcs · N1',
      'stok_menipis true NOTIF HITAM: sisa 90 yard',
    ]);
    expect((await notif.ringkasanHarian()).isi).toMatch(/batch dikerjakan, \d+ catatan steam, \d+ barang keluar/);
  });
});
