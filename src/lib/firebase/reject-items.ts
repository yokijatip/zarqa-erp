// src/lib/firebase/reject-items.ts
import {
  collection, doc, getDocs, getDoc,
  serverTimestamp, runTransaction,
  query, where, orderBy,
  type Transaction,
} from 'firebase/firestore';
import { db } from './config';
import type {
  RejectItem, RiwayatResolusiReject, AksiResolusiReject,
  BatchProduksi, DetailUkuran, StatusBatch, RejectAttribusi,
} from '$lib/types';
import { canonicalUkuran } from '$lib/types';

const COL_REJECT = 'reject_items';

function normalizeRejectItem(id: string, value: Record<string, unknown>): RejectItem {
  return {
    ...value,
    id,
    ukuran: canonicalUkuran(String(value.ukuran ?? '')),
  } as RejectItem;
}

function sortRejectItems(items: RejectItem[]): RejectItem[] {
  return items.sort((a, b) => a.ukuran.localeCompare(b.ukuran));
}

function timestampToMillis(value: unknown): number | null {
  if (!value) return null;
  if (typeof value === 'object' && 'toMillis' in value && typeof value.toMillis === 'function') {
    return value.toMillis();
  }
  return null;
}

function sameOptionalText(a?: string, b?: string): boolean {
  return (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();
}

// ─── BUAT REJECT ITEM (dipanggil dari dalam transaksi batch-produksi.ts) ──
//
// Dipanggil setiap kali sebuah event setoran (recordBatchProgress,
// splitJahitPartialToSteam, updateStatusBatch, completeBatchProduksi)
// membawa detail_reject > 0. Satu dokumen reject_items dibuat per ukuran,
// supaya bisa diresolusi terpisah nanti.
export function createRejectItemsInTransaction(
  transaction: Transaction,
  params: {
    batchId: string;
    modelId: string;
    namaModel: string;
    namaWarna?: string;
    kodeHexWarna?: string;
    asalProses: StatusBatch;
    detailReject: DetailUkuran[];
    uid: string;
    nama: string;
    catatan?: string;
    attribusi?: RejectAttribusi;
    hijab?: { model_hijab_id: string; stok_hijab_id: string; warna_id?: string };
  },
): void {
  const { hijab, batchId, modelId, namaModel, namaWarna, kodeHexWarna, asalProses, detailReject, uid, nama, catatan, attribusi } = params;

  for (const item of detailReject) {
    if (item.jumlah_pcs <= 0) continue;
    const ref = doc(collection(db, COL_REJECT));
    transaction.set(ref, {
      batch_id: batchId,
      model_id: modelId,
      nama_model: namaModel,
      ...(namaWarna ? { nama_warna: namaWarna } : {}),
      ...(kodeHexWarna ? { kode_hex_warna: kodeHexWarna } : {}),
      ukuran: canonicalUkuran(item.ukuran),
      ...(hijab ? { jenis_produk: 'hijab', ...hijab } : {}),
      jumlah: item.jumlah_pcs,
      jumlah_diperbaiki: 0,
      jumlah_gagal: 0,
      status: 'pending',
      asal_proses: asalProses,
      ...(attribusi ? { attribusi_penyebab: attribusi } : {}),
      dicatat_oleh_uid: uid,
      dicatat_oleh_nama: nama,
      ...(catatan ? { catatan } : {}),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }
}

// ─── BACA REJECT ITEMS ────────────────────────────────────────────

export async function getRejectItemsByBatch(batchId: string): Promise<RejectItem[]> {
  const q = query(collection(db, COL_REJECT), where('batch_id', '==', batchId));
  const snap = await getDocs(q);
  const results = snap.docs.map((d) => normalizeRejectItem(d.id, d.data()));
  if (results.length > 0) return sortRejectItems(results);

  // Kompatibilitas untuk reject yang sempat dibuat mobile tanpa document id batch.
  // Android versi baru sudah menulis batch_id yang benar; blok ini hanya menyelamatkan data lama.
  const batchSnap = await getDoc(doc(db, 'batch_produksi', batchId));
  if (!batchSnap.exists()) return [];

  const batch = { id: batchSnap.id, ...batchSnap.data() } as BatchProduksi;
  const brokenQ = query(collection(db, COL_REJECT), where('batch_id', '==', ''));
  const brokenSnap = await getDocs(brokenQ);
  const batchCreatedAt = timestampToMillis(batch.createdAt);
  const batchUpdatedAt = timestampToMillis(batch.updatedAt);
  const windowStart = batchCreatedAt ? batchCreatedAt - 6 * 60 * 60 * 1000 : null;
  const windowEnd = batchUpdatedAt ? batchUpdatedAt + 6 * 60 * 60 * 1000 : null;

  const fallback = brokenSnap.docs
    .map((d) => normalizeRejectItem(d.id, d.data()))
    .filter((item) => {
      if (item.status !== 'pending') return false;
      if (item.model_id !== batch.model_id) return false;
      if (!sameOptionalText(item.nama_warna, batch.nama_warna)) return false;

      const itemTime = timestampToMillis(item.createdAt) ?? timestampToMillis(item.updatedAt);
      if (!itemTime) return true;
      if (windowStart && itemTime < windowStart) return false;
      if (windowEnd && itemTime > windowEnd) return false;
      return true;
    });

  return sortRejectItems(fallback);
}

// Semua reject yang masih pending, lintas batch — untuk halaman rekap/monitor kalau dibutuhkan nanti
export async function getRejectItemsPending(): Promise<RejectItem[]> {
  // Tanpa orderBy supaya tidak butuh composite index (status + createdAt); urut di client.
  const q = query(collection(db, COL_REJECT), where('status', '==', 'pending'));
  const snap = await getDocs(q);
  return snap.docs
    .map((d) => normalizeRejectItem(d.id, d.data()))
    .sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));
}

export async function getRiwayatResolusiReject(rejectItemId: string): Promise<RiwayatResolusiReject[]> {
  const q = query(collection(db, COL_REJECT, rejectItemId, 'riwayat_resolusi'), orderBy('timestamp', 'desc'));
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }) as RiwayatResolusiReject);
}

// ─── RESOLUSI REJECT ITEM ─────────────────────────────────────────
//
// aksi = 'diperbaiki'          → jumlah pcs itu dihitung selesai. Stok bertambah saat labelnya
//                                 di-scan masuk, bukan di sini.
// aksi = 'tidak_bisa_diperbaiki' → jumlah pcs itu ditandai gagal/dibuang, TIDAK masuk stok.
//                                   Tetap dicatat di riwayat_resolusi untuk jejak audit.
//
// Riwayat lama (riwayat_proses) TIDAK PERNAH diedit —
// resolusi selalu menulis entri baru, konsisten dengan pola log-immutable di project ini.
export async function resolveRejectItem(
  rejectItemId: string,
  aksi: AksiResolusiReject,
  jumlah: number,
  meta: { uid: string; nama: string; batchId?: string; catatan?: string },
): Promise<void> {
  if (jumlah <= 0) throw new Error('Jumlah harus lebih dari 0');

  const rejectRef = doc(db, COL_REJECT, rejectItemId);
  const resolusiRef = doc(collection(db, COL_REJECT, rejectItemId, 'riwayat_resolusi'));

  await runTransaction(db, async (transaction) => {
    const rejectSnap = await transaction.get(rejectRef);
    if (!rejectSnap.exists()) throw new Error('Reject item tidak ditemukan');
    const reject = normalizeRejectItem(rejectSnap.id, rejectSnap.data());
    const sisa = reject.jumlah - reject.jumlah_diperbaiki - reject.jumlah_gagal;
    if (jumlah > sisa) {
      throw new Error(`Sisa reject yang belum diselesaikan hanya ${sisa} pcs`);
    }

    const jumlahDiperbaikiBaru = reject.jumlah_diperbaiki + (aksi === 'diperbaiki' ? jumlah : 0);
    const jumlahGagalBaru = reject.jumlah_gagal + (aksi === 'tidak_bisa_diperbaiki' ? jumlah : 0);
    const sisaBaru = reject.jumlah - jumlahDiperbaikiBaru - jumlahGagalBaru;

    const rejectUpdate: Record<string, unknown> = {
      jumlah_diperbaiki: jumlahDiperbaikiBaru,
      jumlah_gagal: jumlahGagalBaru,
      status: sisaBaru <= 0 ? 'selesai' : 'pending',
      updatedAt: serverTimestamp(),
    };
    if (!reject.batch_id && meta.batchId) {
      rejectUpdate.batch_id = meta.batchId;
    }

    transaction.update(rejectRef, rejectUpdate);

    transaction.set(resolusiRef, {
      aksi,
      jumlah,
      ...(meta.catatan ? { catatan: meta.catatan } : {}),
      dicatat_oleh_uid: meta.uid,
      dicatat_oleh_nama: meta.nama,
      timestamp: serverTimestamp(),
    });
  });
}
