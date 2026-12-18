// src/lib/firebase/stok-kain.ts
import {
  collection, doc, getDocs, getDoc,
  updateDoc, deleteDoc, serverTimestamp, runTransaction,
  query, orderBy, limit, onSnapshot, deleteField, Timestamp,
  type Unsubscribe,
} from 'firebase/firestore';
import { db } from './config';
import { liveDocs, segarkan } from './live';
import { pastikanPeriodeTerbuka } from './keuangan';
import { getCursorPage, type FirestoreCursor, type CursorPage } from './pagination';
import type { StokKain, StokKainInput, Warna, RiwayatStokKain } from '$lib/types';

const COL = 'stok_kain';
const COL_KEUANGAN = 'transaksi_keuangan';

type PembelianKainKeuangan = {
  tanggal: Date;
  nominal: number;
  deskripsi: string;
  referensi?: string;
  catatan?: string;
  dibuat_oleh_uid?: string;
  dibuat_oleh_nama?: string;
};

function transaksiBahanBakuPayload(data: PembelianKainKeuangan) {
  return {
    tipe: 'pengeluaran',
    kategori: 'bahan_baku',
    // Kain dicatat sebagai persediaan. Beban baru muncul melalui HPP saat barang terjual.
    dampak_laba_rugi: false,
    jenis_transaksi: 'pembelian_persediaan',
    tanggal: Timestamp.fromDate(data.tanggal),
    nominal: Math.max(0, Number(data.nominal) || 0),
    deskripsi: data.deskripsi.trim(),
    ...(data.referensi?.trim() ? { referensi: data.referensi.trim() } : {}),
    ...(data.catatan?.trim() ? { catatan: data.catatan.trim() } : {}),
    ...(data.dibuat_oleh_uid ? { dibuat_oleh_uid: data.dibuat_oleh_uid } : {}),
    ...(data.dibuat_oleh_nama ? { dibuat_oleh_nama: data.dibuat_oleh_nama } : {}),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

// Ambil semua stok kain (sekali fetch)
export async function getStokKainList(): Promise<StokKain[]> {
  const q = query(collection(db, COL), orderBy('nama_kain'));
  const snap = await liveDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }) as StokKain);
}

export async function getStokKainPage(
  cursor: FirestoreCursor,
  pageSize = 25,
): Promise<CursorPage<StokKain>> {
  return getCursorPage(
    query(collection(db, COL), orderBy('nama_kain')),
    cursor,
    (d) => ({ id: d.id, ...d.data() }) as StokKain,
    pageSize,
  );
}

function validasiJumlah(jumlah: number, label: string): void {
  if (!Number.isFinite(jumlah) || jumlah <= 0) {
    throw new Error(`${label} harus lebih dari 0.`);
  }
}

// Ambil satu stok kain by ID
export async function getStokKainById(id: string): Promise<StokKain | null> {
  const snap = await getDoc(doc(db, COL, id));
  if (!snap.exists()) return null;
  return { id: snap.id, ...snap.data() } as StokKain;
}

// Tambah jenis kain baru
async function pastikanKainUnik(nama: string, warnaId: string | undefined, kecualiId?: string): Promise<void> {
  const kunci = nama.trim().toLowerCase();
  segarkan(); // cek sebelum simpan harus data server terbaru
  const kembar = (await getStokKainList()).find(
    (k) => k.id !== kecualiId && k.nama_kain.trim().toLowerCase() === kunci && (k.warna_id ?? '') === (warnaId ?? ''),
  );
  if (kembar) {
    const label = [kembar.nama_kain, kembar.nama_warna].filter(Boolean).join(' - ');
    throw new Error(`Kain "${label}" sudah ada. Tambah stoknya lewat tombol Restock.`);
  }
}

export async function addStokKain(
  data: StokKainInput,
  options?: { pembelianKeuangan?: PembelianKainKeuangan },
): Promise<string> {
  if (!Number.isFinite(data.stok_tersedia) || data.stok_tersedia < 0) {
    throw new Error('Stok awal kain tidak valid.');
  }
  await pastikanKainUnik(data.nama_kain, data.warna_id);
  const ref = doc(collection(db, COL));
  const transaksiRef =
    options?.pembelianKeuangan && options.pembelianKeuangan.nominal > 0
      ? doc(collection(db, COL_KEUANGAN))
      : null;
  if (transaksiRef && options?.pembelianKeuangan) await pastikanPeriodeTerbuka(options.pembelianKeuangan.tanggal);

  await runTransaction(db, async (transaction) => {
    transaction.set(ref, {
      ...data,
      stok_terpakai: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    // Stok awal juga dicatat di riwayat supaya saldo kain bisa ditelusuri dari nol.
    if (data.stok_tersedia > 0) {
      transaction.set(doc(collection(db, COL, ref.id, 'riwayat')), {
        tipe: 'restock',
        jumlah: data.stok_tersedia,
        stok_sebelum: 0,
        stok_sesudah: data.stok_tersedia,
        catatan: 'Stok awal',
        ...(data.harga_per_unit != null && data.harga_per_unit > 0 ? { harga_per_unit: data.harga_per_unit } : {}),
        timestamp: serverTimestamp(),
      });
    }

    if (transaksiRef && options?.pembelianKeuangan) {
      transaction.set(transaksiRef, transaksiBahanBakuPayload({
        ...options.pembelianKeuangan,
        referensi: options.pembelianKeuangan.referensi ?? `stok_kain:${ref.id}`,
      }));
    }
  });
  return ref.id;
}

function buildWarnaFields(warna?: Pick<Warna, 'id' | 'nama_warna' | 'kode_hex'> | null) {
  if (!warna?.id) {
    return {
      warna_id: deleteField(),
      nama_warna: deleteField(),
      kode_hex_warna: deleteField(),
    };
  }

  return {
    warna_id: warna.id,
    nama_warna: warna.nama_warna,
    kode_hex_warna: warna.kode_hex,
  };
}

// Restock: tambah jumlah ke stok yang ada + catat riwayat
export async function restockKain(
  id: string,
  tambahJumlah: number,
  options?: {
    catatan?: string;
    tanggal_beli?: string;
    supplier?: string;
    harga_per_unit?: number;
    pembelianKeuangan?: PembelianKainKeuangan;
  },
): Promise<void> {
  validasiJumlah(tambahJumlah, 'Jumlah restock');
  const ref = doc(db, COL, id);
  const riwayatRef = doc(collection(db, COL, id, 'riwayat'));
  const transaksiRef =
    options?.pembelianKeuangan && options.pembelianKeuangan.nominal > 0
      ? doc(collection(db, COL_KEUANGAN))
      : null;
  if (transaksiRef && options?.pembelianKeuangan) await pastikanPeriodeTerbuka(options.pembelianKeuangan.tanggal);
  const catatan = options?.catatan;
  const tanggalBeli = options?.tanggal_beli;
  const supplier = options?.supplier;
  const hargaPerUnit = options?.harga_per_unit;
  await runTransaction(db, async (transaction) => {
    const snap = await transaction.get(ref);
    if (!snap.exists()) throw new Error('Kain tidak ditemukan');

    const kain = { id: snap.id, ...snap.data() } as StokKain;
    const finalCatatan = catatan ?? kain.catatan;
    const stokBaru = Math.round((kain.stok_tersedia + tambahJumlah) * 1000) / 1000;

    transaction.update(ref, {
      stok_tersedia: stokBaru,
      ...(hargaPerUnit != null && hargaPerUnit > 0 ? { harga_per_unit: hargaPerUnit } : {}),
      ...(finalCatatan !== undefined ? { catatan: finalCatatan } : {}),
      updatedAt: serverTimestamp(),
    });
    transaction.set(riwayatRef, {
      tipe: 'restock',
      jumlah: tambahJumlah,
      stok_sebelum: kain.stok_tersedia,
      stok_sesudah: stokBaru,
      ...(catatan?.trim() ? { catatan: catatan.trim() } : {}),
      ...(tanggalBeli ? { tanggal_beli: tanggalBeli } : {}),
      ...(supplier?.trim() ? { supplier: supplier.trim() } : {}),
      ...(hargaPerUnit != null && hargaPerUnit > 0 ? { harga_per_unit: hargaPerUnit } : {}),
      timestamp: serverTimestamp(),
    });

    if (transaksiRef && options?.pembelianKeuangan) {
      transaction.set(transaksiRef, transaksiBahanBakuPayload({
        ...options.pembelianKeuangan,
        referensi: options.pembelianKeuangan.referensi ?? `restock_kain:${id}:${riwayatRef.id}`,
      }));
    }
  });
}

// Edit informasi kain (nama dan catatan saja, stok dikelola via restock/order)
export async function updateStokKain(
  id: string,
  data: {
    nama_kain: string;
    catatan?: string;
    warna?: Pick<Warna, 'id' | 'nama_warna' | 'kode_hex'> | null;
  },
): Promise<void> {
  const lama = await getStokKainById(id);
  if (!lama) throw new Error('Kain tidak ditemukan.');
  // Data lama yang sudah dobel tetap boleh diedit catatannya.
  if (lama.nama_kain !== data.nama_kain || (lama.warna_id ?? '') !== (data.warna?.id ?? '')) {
    await pastikanKainUnik(data.nama_kain, data.warna?.id, id);
  }
  await updateDoc(doc(db, COL, id), {
    nama_kain: data.nama_kain,
    catatan: data.catatan?.trim() ? data.catatan.trim() : deleteField(),
    ...buildWarnaFields(data.warna),
    updatedAt: serverTimestamp(),
  });
}

// Kurangi stok (dipanggil saat order produksi dibuat)
export async function kurangiStokKain(id: string, jumlah: number): Promise<void> {
  validasiJumlah(jumlah, 'Jumlah kain');
  const ref = doc(db, COL, id);
  await runTransaction(db, async (transaction) => {
    const snap = await transaction.get(ref);
    if (!snap.exists()) throw new Error('Kain tidak ditemukan');

    const kain = { id: snap.id, ...snap.data() } as StokKain;
    if (kain.stok_tersedia < jumlah) {
      throw new Error(`Stok kain "${kain.nama_kain}" tidak mencukupi`);
    }

    transaction.update(ref, {
      stok_tersedia: Math.round((kain.stok_tersedia - jumlah) * 1000) / 1000,
      stok_terpakai: kain.stok_terpakai + jumlah,
      updatedAt: serverTimestamp(),
    });
  });
}

// Kembalikan stok kain (dipanggil saat order produksi dibatalkan/dihapus)
export async function kembalikanStokKain(id: string, jumlah: number): Promise<void> {
  const ref = doc(db, COL, id);
  await runTransaction(db, async (transaction) => {
    const snap = await transaction.get(ref);
    if (!snap.exists()) return; // kain mungkin sudah dihapus, abaikan

    const kain = { id: snap.id, ...snap.data() } as StokKain;
    transaction.update(ref, {
      stok_tersedia: Math.round((kain.stok_tersedia + jumlah) * 1000) / 1000,
      stok_terpakai: Math.max(0, kain.stok_terpakai - jumlah),
      updatedAt: serverTimestamp(),
    });
  });
}

// Kurangi stok secara manual (koreksi admin) + catat riwayat
export async function kurangiStokManual(id: string, jumlah: number, catatan?: string): Promise<void> {
  const ref = doc(db, COL, id);
  const riwayatRef = doc(collection(db, COL, id, 'riwayat'));
  await runTransaction(db, async (transaction) => {
    const snap = await transaction.get(ref);
    if (!snap.exists()) throw new Error('Kain tidak ditemukan');

    const kain = { id: snap.id, ...snap.data() } as StokKain;
    if (kain.stok_tersedia < jumlah) {
      throw new Error(`Stok kain "${kain.nama_kain}" tidak mencukupi (tersedia: ${kain.stok_tersedia})`);
    }

    const stokBaru = Math.round((kain.stok_tersedia - jumlah) * 1000) / 1000;
    transaction.update(ref, {
      stok_tersedia: stokBaru,
      updatedAt: serverTimestamp(),
    });
    transaction.set(riwayatRef, {
      tipe: 'kurangi_manual',
      jumlah,
      stok_sebelum: kain.stok_tersedia,
      stok_sesudah: stokBaru,
      ...(catatan?.trim() ? { catatan: catatan.trim() } : {}),
      timestamp: serverTimestamp(),
    });
  });
}

// Ambil riwayat stok kain (50 terakhir, terbaru di atas)
export async function getRiwayatStokKain(kainId: string): Promise<RiwayatStokKain[]> {
  const q = query(
    collection(db, COL, kainId, 'riwayat'),
    orderBy('timestamp', 'desc'),
    limit(50),
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }) as RiwayatStokKain);
}

export async function getRiwayatStokKainPage(
  kainId: string,
  cursor: FirestoreCursor,
  pageSize = 10,
): Promise<CursorPage<RiwayatStokKain>> {
  return getCursorPage(
    query(collection(db, COL, kainId, 'riwayat'), orderBy('timestamp', 'desc')),
    cursor,
    (d) => ({ id: d.id, ...d.data() }) as RiwayatStokKain,
    pageSize,
  );
}

// Hapus jenis kain dari inventaris
export async function deleteStokKain(id: string): Promise<void> {
  await deleteDoc(doc(db, COL, id));
}

// Real-time listener untuk dashboard
export function subscribeStokKain(callback: (data: StokKain[]) => void): Unsubscribe {
  const q = query(collection(db, COL), orderBy('nama_kain'));
  return onSnapshot(q, (snap) => {
    callback(snap.docs.map((d) => ({ id: d.id, ...d.data() }) as StokKain));
  });
}
