// src/lib/firebase/stok-potongan.ts
import { consumeSumberCuttingLots } from './batch-produksi';
import {
  collection, doc, getDocs,
  serverTimestamp, runTransaction,
  query, orderBy, where,
} from 'firebase/firestore';
import { db } from './config';
import { liveDocs } from './live';
import { getCursorPage, type FirestoreCursor, type CursorPage } from './pagination';
import { canonicalUkuran, ukuranAliases, type StokPotongan, type UkuranBaju } from '$lib/types';
import { pilihDokumenStok } from './stok-util';

const COL = 'stok_potongan';

function warnaDocKey(namaWarna: string): string {
  return namaWarna.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
}

function ukuranDocKey(ukuran: string): string {
  // Firestore document IDs cannot contain '/'; this covers S/M and L/XL.
  return ukuran.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
}

function buildStokPotonganDocId(modelId: string, ukuran: string, namaWarna?: string): string {
  const ukuranKey = ukuranDocKey(ukuran);
  if (!namaWarna) return `${modelId}__${ukuranKey}`;
  return `${modelId}__${ukuranKey}__${warnaDocKey(namaWarna)}`;
}

function normalizeStokPotonganRow(row: StokPotongan): StokPotongan {
  const isHijab = row.jenis_produk === 'hijab' || !!row.model_hijab_id || !row.ukuran;
  return {
    ...row,
    ...(isHijab ? { jenis_produk: 'hijab' as const, ukuran: undefined } : { ukuran: canonicalUkuran(String(row.ukuran)) }),
    ...(row.sumber_cutting
      ? {
          sumber_cutting: row.sumber_cutting.map((lot) => ({
            ...lot,
            ...(lot.ukuran ? { ukuran: canonicalUkuran(lot.ukuran) } : {}),
          })),
        }
      : {}),
  };
}

// Ambil semua stok potongan
export async function getStokPotonganList(): Promise<StokPotongan[]> {
  const q = query(collection(db, COL), orderBy('nama_model'));
  const snap = await liveDocs(q);
  return mergeLegacySizes(snap.docs.map((d) => ({ id: d.id, ...d.data() }) as StokPotongan));
}

export async function getStokPotonganPage(
  cursor: FirestoreCursor,
  pageSize = 25,
): Promise<CursorPage<StokPotongan>> {
  return getCursorPage(
    query(collection(db, COL), orderBy('nama_model')),
    cursor,
    (d) => normalizeStokPotonganRow({ id: d.id, ...d.data() } as StokPotongan),
    pageSize,
  );
}

function mergeLegacySizes(rows: StokPotongan[]): StokPotongan[] {
  const merged = new Map<string, StokPotongan>();
  for (const row of rows) {
    const normalizedRow = normalizeStokPotonganRow(row);
    const isHijab = normalizedRow.jenis_produk === 'hijab' || !!normalizedRow.model_hijab_id || !normalizedRow.ukuran;
    const ukuran = normalizedRow.ukuran;
    const key = `${isHijab ? 'hijab' : 'baju'}|${row.model_hijab_id ?? row.model_id}|${row.nama_warna ?? ''}|${ukuran ?? ''}`;
    const current = merged.get(key);
    if (!current) {
      merged.set(key, normalizedRow);
      continue;
    }
    current.stok_tersedia += normalizedRow.stok_tersedia;
    current.total_masuk += normalizedRow.total_masuk;
    current.total_terpakai += normalizedRow.total_terpakai;
    current.sumber_cutting = [...(current.sumber_cutting ?? []), ...(normalizedRow.sumber_cutting ?? [])];
  }
  return [...merged.values()];
}

// Ambil stok potongan untuk satu model (untuk dialog "dari potongan")
export async function getStokPotonganByModel(modelId: string): Promise<StokPotongan[]> {
  const q = query(collection(db, COL), where('model_id', '==', modelId));
  const snap = await getDocs(q);
  return mergeLegacySizes(snap.docs.map((d) => ({ id: d.id, ...d.data() }) as StokPotongan));
}

// Tambah stok potongan — dipanggil saat cutting selesai dengan sisa yang disimpan
export async function tambahStokPotongan(
  modelId: string,
  namaModel: string,
  detailDisimpan: { ukuran: string; jumlah_pcs: number }[],
  warna?: { nama_warna?: string; kode_hex_warna?: string }
): Promise<void> {
  for (const item of detailDisimpan) {
    const ukuran = canonicalUkuran(item.ukuran);
    const q = warna?.nama_warna
      ? query(collection(db, COL), where('model_id', '==', modelId), where('ukuran', 'in', ukuranAliases(ukuran)), where('nama_warna', '==', warna.nama_warna))
      : query(collection(db, COL), where('model_id', '==', modelId), where('ukuran', 'in', ukuranAliases(ukuran)));
    const snap = await getDocs(q);
    const ref = snap.empty
      ? doc(db, COL, buildStokPotonganDocId(modelId, ukuran, warna?.nama_warna))
      : pilihDokumenStok(snap.docs).ref;

    await runTransaction(db, async (transaction) => {
      const existingSnap = await transaction.get(ref);
      if (!existingSnap.exists()) {
        transaction.set(ref, {
          model_id: modelId,
          nama_model: namaModel,
          ...(warna?.nama_warna ? { nama_warna: warna.nama_warna } : {}),
          ...(warna?.kode_hex_warna ? { kode_hex_warna: warna.kode_hex_warna } : {}),
          ukuran,
          stok_tersedia: item.jumlah_pcs,
          total_masuk: item.jumlah_pcs,
          total_terpakai: 0,
          updatedAt: serverTimestamp(),
        });
        return;
      }

      const data = existingSnap.data() as StokPotongan;
      transaction.update(ref, {
        stok_tersedia: data.stok_tersedia + item.jumlah_pcs,
        total_masuk: data.total_masuk + item.jumlah_pcs,
        ...(warna?.nama_warna ? { nama_warna: warna.nama_warna } : {}),
        ...(warna?.kode_hex_warna ? { kode_hex_warna: warna.kode_hex_warna } : {}),
        updatedAt: serverTimestamp(),
      });
    });
  }
}

// Kurangi stok potongan — dipanggil saat batch "dari potongan" dibuat
export async function kurangiStokPotongan(
  modelId: string,
  ukuran: UkuranBaju,
  jumlah: number
): Promise<void> {
  const q = query(
    collection(db, COL),
    where('model_id', '==', modelId),
    where('ukuran', 'in', ukuranAliases(ukuran))
  );
  const snap = await getDocs(q);
  if (snap.empty) throw new Error(`Stok potongan ukuran ${ukuran} tidak ditemukan`);

  const ref = pilihDokumenStok(snap.docs).ref;
  await runTransaction(db, async (transaction) => {
    const existingSnap = await transaction.get(ref);
    if (!existingSnap.exists()) {
      throw new Error(`Stok potongan ukuran ${ukuran} tidak ditemukan`);
    }

    const data = existingSnap.data() as StokPotongan;
    if (data.stok_tersedia < jumlah) {
      throw new Error(`Stok potongan ${ukuran} tidak mencukupi (tersedia: ${data.stok_tersedia} pcs)`);
    }

    transaction.update(ref, {
      stok_tersedia: data.stok_tersedia - jumlah,
      total_terpakai: data.total_terpakai + jumlah,
      updatedAt: serverTimestamp(),
    });
  });
}

// Koreksi manual stok potongan — hapus karena rusak/terbuang
export async function koreksiStokPotongan(
  stokId: string,
  jumlahBaru: number,
): Promise<void> {
  if (jumlahBaru < 0) throw new Error('Jumlah tidak boleh negatif');
  const ref = doc(db, COL, stokId);
  await runTransaction(db, async (transaction) => {
    const snap = await transaction.get(ref);
    if (!snap.exists()) throw new Error('Stok potongan tidak ditemukan');
    const data = snap.data() as StokPotongan;
    const selisih = jumlahBaru - data.stok_tersedia;
    transaction.update(ref, {
      stok_tersedia: jumlahBaru,
      ...(selisih > 0 ? { total_masuk: data.total_masuk + selisih } : {}),
      ...(selisih < 0 ? { total_terpakai: data.total_terpakai + Math.abs(selisih) } : {}),
      // Potongan yang dikoreksi turun juga keluar dari antrean asal cutting.
      ...(selisih < 0 ? { sumber_cutting: consumeSumberCuttingLots(data.sumber_cutting, -selisih).remaining } : {}),
      updatedAt: serverTimestamp(),
    });
  });
}

// Hapus stok potongan per ukuran
export async function hapusStokPotongan(stokId: string): Promise<void> {
  const ref = doc(db, COL, stokId);
  await runTransaction(db, async (transaction) => {
    const snap = await transaction.get(ref);
    if (!snap.exists()) throw new Error('Stok potongan tidak ditemukan');
    transaction.delete(ref);
  });
}
