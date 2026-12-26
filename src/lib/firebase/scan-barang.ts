// Scan barcode barang masuk dan keluar. Satu scan = satu transaksi = 1 pcs.
import { collection, doc, getDocs, query, runTransaction, serverTimestamp, where } from 'firebase/firestore';
import { db } from './config';
import {
  addHijabHistory, appendSumberProduksiLot, consumeSumberProduksiLots, snapshotSalesPricing, tambahStokBarangJadi,
  type HasilTambahStok,
} from './barang-jadi';
import { pastikanPeriodeTerbuka } from './keuangan';
import { normalizeChannelKey } from './penjualan';
import { restockHijab } from './stok-hijab';
import { pilihDokumenStok } from './stok-util';
import { kurangiPcs, selisihStok, tambahPcs } from '$lib/scan/keluar';
import { namaBarang } from '$lib/scan/kode';
import { ukuranAliases, type BarangKeluar, type BarangKeluarItem, type KodeBarang, type StokBarangJadi, type StokHijab, type SumberProduksi } from '$lib/types';

type Petugas = { uid: string; nama: string };

// ─── MASUK ───────────────────────────────────────────────────────

export async function scanMasuk(barang: KodeBarang, petugas: Petugas): Promise<HasilTambahStok> {
  if (barang.jenis === 'hijab') return restockHijab(barang.stok_hijab_id!, 1, { catatan: 'Scan barang masuk' });
  const [hasil] = await tambahStokBarangJadi(
    barang.model_id,
    barang.nama_model,
    [{ ukuran: barang.ukuran!, jumlah_pcs: 1 }],
    { nama_warna: barang.nama_warna, kode_hex_warna: barang.kode_hex_warna },
    { ...petugas, tipe: 'masuk_scan', catatan: `Scan ${barang.id}` },
  );
  return hasil;
}

export async function batalScanMasuk(
  jenis: KodeBarang['jenis'],
  masuk: Pick<HasilTambahStok, 'stok_id' | 'riwayat_id'>,
  petugas: Petugas,
): Promise<void> {
  const stokRef = doc(db, jenis === 'hijab' ? 'stok_hijab' : 'stok_barang_jadi', masuk.stok_id);
  const riwayat = jenis === 'hijab' ? collection(stokRef, 'riwayat') : collection(db, 'riwayat_barang_jadi');
  const asalRef = doc(riwayat, masuk.riwayat_id);
  // ID tetap: satu scan hanya bisa dibatalkan satu kali.
  const batalRef = doc(riwayat, `${masuk.riwayat_id}_batal`);

  await runTransaction(db, async (transaction) => {
    const [stokSnap, asalSnap, batalSnap] = await Promise.all([stokRef, asalRef, batalRef].map((ref) => transaction.get(ref)));
    if (batalSnap.exists()) throw new Error('Scan ini sudah dibatalkan');
    if (!stokSnap.exists() || !asalSnap.exists()) throw new Error('Data stok sudah berubah. Koreksi lewat menu stok.');
    const stok = stokSnap.data() as Pick<StokBarangJadi, 'stok_tersedia' | 'total_masuk'>;
    if (stok.stok_tersedia < 1) throw new Error('Barang ini sudah keluar, jadi scan masuknya tidak bisa dibatalkan');
    transaction.update(stokRef, {
      stok_tersedia: stok.stok_tersedia - 1,
      total_masuk: Math.max(0, stok.total_masuk - 1),
      updatedAt: serverTimestamp(),
    });
    transaction.set(batalRef, {
      ...asalSnap.data(),
      tipe: 'batal_scan_masuk',
      stok_sebelum: stok.stok_tersedia,
      stok_sesudah: stok.stok_tersedia - 1,
      catatan: 'Pembatalan scan masuk',
      ...(jenis === 'baju' ? { dicatat_oleh_uid: petugas.uid, dicatat_oleh_nama: petugas.nama } : {}),
      timestamp: serverTimestamp(),
    });
  });
}

// ─── KELUAR ──────────────────────────────────────────────────────

/** Semua scan ke satu tujuan pada hari yang sama digabung ke satu catatan barang keluar. */
export function idCatatanKeluar(tujuan: string, tanggal = new Date()): string {
  return `scan_${tanggal.toLocaleDateString('en-CA')}_${normalizeChannelKey(tujuan)}`;
}

export type UbahKeluar = {
  doc_id: string;
  tujuan: string;
  /** Baju 1 pcs yang di-scan; dipakai mencari dokumen stoknya. */
  baju?: KodeBarang;
  hapus?: BarangKeluarItem;
  tambah?: BarangKeluarItem;
  petugas: Petugas;
};

/**
 * Ganti `hapus` dengan `tambah` di catatan harian dan sesuaikan stok:
 * scan baru = tambah saja, batal = hapus saja, baju menjadi set = keduanya.
 */
export async function ubahScanKeluar({ doc_id, tujuan, baju, hapus, tambah, petugas }: UbahKeluar) {
  const selisih = selisihStok(hapus, tambah);
  const [stokSnap, [baru]] = await Promise.all([
    selisih.baju !== 0 && baju
      ? getDocs(query(
          collection(db, 'stok_barang_jadi'),
          where('model_id', '==', baju.model_id),
          where('ukuran', 'in', ukuranAliases(baju.ukuran!)),
          ...(baju.nama_warna ? [where('nama_warna', '==', baju.nama_warna)] : []),
        ))
      : null,
    tambah ? snapshotSalesPricing([tambah], tujuan) : Promise.resolve([undefined]),
    pastikanPeriodeTerbuka(new Date()),
  ]);
  const habis = (nama: string) => new Error(`Stok ${nama} habis. Scan di Barang Masuk dulu.`);
  if (stokSnap?.empty) throw habis(namaBarang(baju!));
  const stokRef = stokSnap ? pilihDokumenStok(stokSnap.docs).ref : null;
  const keluarRef = doc(db, 'barang_keluar', doc_id);
  const hijabRefs = [...selisih.hijab].filter(([, n]) => n !== 0).map(([id, n]) => ({ ref: doc(db, 'stok_hijab', id), n }));

  const stok = await runTransaction(db, async (transaction) => {
    const keluarSnap = await transaction.get(keluarRef);
    const bajuSnap = stokRef ? await transaction.get(stokRef) : null;
    const hijabSnaps = await Promise.all(hijabRefs.map(({ ref }) => transaction.get(ref)));

    const keluar = keluarSnap.exists() ? (keluarSnap.data() as BarangKeluar) : null;
    let items = keluar?.items ?? [];
    let lot: SumberProduksi | undefined;
    let ringkas: { sebelum: number; sesudah: number } | undefined;
    if (hapus) ({ items, lot } = kurangiPcs(items, hapus));

    if (stokRef && bajuSnap) {
      if (!bajuSnap.exists()) throw habis(namaBarang(baju!));
      const data = bajuSnap.data() as StokBarangJadi;
      const sesudah = data.stok_tersedia + selisih.baju;
      if (sesudah < 0) throw habis(namaBarang(baju!));
      let antrean = data.sumber_produksi ?? [];
      if (selisih.baju < 0) {
        const ambil = consumeSumberProduksiLots(antrean, 1);
        antrean = ambil.remaining;
        lot = ambil.consumed[0];
      } else if (lot) {
        antrean = appendSumberProduksiLot(antrean, lot);
      }
      transaction.update(stokRef, {
        stok_tersedia: sesudah,
        total_keluar: Math.max(0, data.total_keluar - selisih.baju),
        sumber_produksi: antrean,
        updatedAt: serverTimestamp(),
      });
      if (selisih.baju > 0) {
        transaction.set(doc(collection(db, 'riwayat_barang_jadi')), {
          model_id: data.model_id,
          nama_model: data.nama_model,
          ...(data.nama_warna ? { nama_warna: data.nama_warna } : {}),
          ...(data.kode_hex_warna ? { kode_hex_warna: data.kode_hex_warna } : {}),
          ukuran: baju!.ukuran,
          tipe: 'batal_keluar',
          jumlah: 1,
          stok_sebelum: data.stok_tersedia,
          stok_sesudah: sesudah,
          catatan: `Pembatalan scan keluar ke ${tujuan}`,
          dicatat_oleh_uid: petugas.uid,
          dicatat_oleh_nama: petugas.nama,
          timestamp: serverTimestamp(),
        });
      }
      ringkas = { sebelum: data.stok_tersedia, sesudah };
    }

    hijabRefs.forEach(({ ref, n }, i) => {
      const snap = hijabSnaps[i];
      if (!snap.exists()) throw new Error('Stok hijab tidak ditemukan');
      const data = snap.data() as StokHijab;
      const sesudah = data.stok_tersedia + n;
      if (sesudah < 0) throw habis(namaBarang({ nama_model: data.nama_hijab, nama_warna: data.nama_warna }));
      transaction.update(ref, {
        stok_tersedia: sesudah,
        total_keluar: Math.max(0, data.total_keluar - n),
        updatedAt: serverTimestamp(),
      });
      addHijabHistory(transaction, ref.id, {
        tipe: n < 0 ? 'barang_keluar' : 'batal_keluar',
        jumlah: Math.abs(n),
        stok_sebelum: data.stok_tersedia,
        stok_sesudah: sesudah,
        catatan: `${n < 0 ? 'Scan keluar' : 'Pembatalan scan keluar'} · ${tujuan}`,
      });
      ringkas ??= { sebelum: data.stok_tersedia, sesudah };
    });

    if (baru) {
      const berlot = lot && baru.detail_keluar.length
        ? { ...baru, detail_keluar: baru.detail_keluar.map((d) => ({ ...d, sumber: [lot!] })) }
        : baru;
      items = tambahPcs(items, berlot, appendSumberProduksiLot);
    }

    if (items.length === 0) {
      transaction.delete(keluarRef);
      return ringkas;
    }
    const keluarItems = items.filter((item) => item.status !== 'pending');
    const pending = items.filter((item) => item.status === 'pending').reduce((sum, item) => sum + item.total_pcs, 0);
    const satu = items.length === 1 ? items[0] : null;
    transaction.set(keluarRef, {
      ...(keluar ?? {
        tujuan,
        ...(baru?.kanal_penjualan_id ? { kanal_penjualan_id: baru.kanal_penjualan_id } : {}),
        keterangan: 'Scan barcode',
        dicatat_oleh: petugas.uid,
        tanggal_keluar: serverTimestamp(),
      }),
      model_id: items[0].model_id,
      model_ids: [...new Set(items.map((item) => item.model_id))],
      nama_model: satu ? satu.nama_model : `${items.length} barang`,
      nama_warna: satu?.nama_warna ?? null,
      kode_hex_warna: satu?.kode_hex_warna ?? null,
      detail_keluar: keluarItems.flatMap((item) => item.detail_keluar),
      items,
      status: pending > 0 ? 'pending' : 'selesai',
      total_pcs: keluarItems.reduce((sum, item) => sum + item.total_pcs, 0),
      total_pending_pcs: pending,
    });
    return ringkas;
  });

  return { item: baru, stok };
}
