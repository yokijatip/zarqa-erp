// src/lib/firebase/batch-produksi.ts
import {
  collection, doc, getDocs, getDoc,
  updateDoc, deleteDoc, serverTimestamp,
  runTransaction, writeBatch, Timestamp,
  query, orderBy, where, onSnapshot,
  type DocumentData,
  type DocumentSnapshot,
  type Transaction,
  type QueryConstraint,
  type Unsubscribe,
} from 'firebase/firestore';
import { db } from './config';
import { liveDocs } from './live';
import { getCursorPage, type FirestoreCursor, type CursorPage } from './pagination';
import { createRejectItemsInTransaction } from './reject-items';
import { appendSumberProduksiLot } from './barang-jadi';
import { canonicalUkuran, ukuranAliases, type BatchProduksi, type BatchProduksiInput, type StatusBatch, type RiwayatProses, type PenugasanWorker, type DetailUkuran, type KainDigunakan, type ModelBaju, type SumberCutting, type RejectAttribusi, type SumberProduksi } from '$lib/types';
import { pilihDokumenStok } from './stok-util';
import { kodeBatch, kodeDasar } from '$lib/kode-batch';
import { lotProduksi, potongLot } from '$lib/sumber-lot';

const COL = 'batch_produksi';

/**
 * ID batch bernomor urut. Nomor terakhir disimpan di `kode_batch/{kunci}` dan
 * diambil di dalam transaksi pembuatan batch, supaya order yang dibuat bersamaan
 * tidak mendapat ID sama. `ambil` harus dipanggil sebelum write pertama.
 */
async function siapkanKode(dasar: string, hanyaJahit = false) {
  // Batch lama belum tercatat di counter, jadi ID yang sudah ada tetap dicek.
  const snap = await getDocs(
    query(collection(db, COL), where('kode_batch', '>=', dasar), where('kode_batch', '<=', `${dasar}\uf8ff`)),
  );
  const terpakai = new Set(
    snap.docs
      .filter((item) => !hanyaJahit || item.data().dari_potongan === true)
      .map((item) => item.data().kode_batch as string),
  );
  const ref = doc(db, 'kode_batch', hanyaJahit ? `jahit_${dasar}` : dasar);
  return async (transaction: Transaction) => {
    let nomor = ((await transaction.get(ref)).data()?.nomor ?? 0) + 1;
    const susun = () => (nomor === 1 ? dasar : `${dasar}-${nomor}`);
    while (terpakai.has(susun())) nomor++;
    return { kode_batch: susun(), simpan: () => transaction.set(ref, { nomor }) };
  };
}

/**
 * Order jahit memakai ID batch cutting asalnya supaya satu barang bisa diikuti
 * dengan satu ID. Nomor urut hanya muncul kalau potongan yang sama dijahit
 * dalam beberapa order.
 */
async function siapkanKodeJahit(sumberBatchId: string | undefined, dasarCadangan: string) {
  const sumber = sumberBatchId ? await getBatchById(sumberBatchId) : null;
  return sumber ? siapkanKode(kodeBatch(sumber), true) : siapkanKode(dasarCadangan);
}

const bulatStok = (n: number) => Math.round(n * 1000) / 1000;

// Reject yang ditemukan saat Steam sebenarnya cacat hasil Jahit — tukang steam
// cuma menyetrika, tidak menjahit. Jadi kalau reject dicatat selagi batch masih
// di tahap steam (baik in-progress, sudah steam-done, maupun saat langsung
// diselesaikan dari steam), tanggung jawabnya dikembalikan ke penjahit batch
// tsb (dari `batch.penugasan.jahit`), bukan ke siapa pun yang sedang mencatat.
// Kalau batch tidak punya data penjahit (data lama/belum diisi), fallback ke
// perilaku lama: reject tetap tercatat di tahap saat itu.
function resolveRejectAttribusi(
  batch: BatchProduksi,
  asalProses: StatusBatch,
): RejectAttribusi | undefined {
  const asalDariSteam = asalProses === 'STEAM_IN_PROGRESS' || asalProses === 'STEAM_DONE';
  if (asalDariSteam && batch.penugasan?.jahit) {
    return {
      divisi: 'Jahit',
      uid: batch.penugasan.jahit.uid,
      nama: batch.penugasan.jahit.nama,
    };
  }
  return undefined;
}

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

function buildStokPotonganHijabDocId(modelId: string, warnaId?: string, namaWarna?: string): string {
  const warna = warnaId || (namaWarna ? warnaDocKey(namaWarna) : 'tanpa_warna');
  return `${modelId}__tanpa_ukuran__${warna}`;
}

function buildStokBarangJadiDocId(modelId: string, ukuran: string, namaWarna?: string): string {
  const ukuranKey = ukuranDocKey(ukuran);
  if (!namaWarna) return `${modelId}__${ukuranKey}`;
  return `${modelId}__${ukuranKey}__${warnaDocKey(namaWarna)}`;
}

function buildSumberCutting(batch: BatchProduksi, ukuran: string | undefined, jumlahPcs: number): SumberCutting {
  return {
    batch_id: batch.id,
    nama_model: batch.nama_model,
    ...(batch.nama_warna ? { nama_warna: batch.nama_warna } : {}),
    ...(ukuran ? { ukuran: canonicalUkuran(ukuran) } : {}),
    jumlah_pcs: jumlahPcs,
    ...(batch.penugasan?.cutting ? { penugasan: { cutting: batch.penugasan.cutting } } : {}),
  };
}

// Tambahkan satu lot baru ke akhir antrian sumber_cutting sebuah pool stok_potongan.
// Kalau lot paling belakang berasal dari batch_id yang sama (misalnya cutting yang
// disetor bertahap), jumlah pcs-nya digabung supaya antrian tidak pecah jadi banyak
// entri kecil untuk satu batch cutting yang sama.
function appendSumberCuttingLot(existing: SumberCutting[] | undefined, lot: SumberCutting): SumberCutting[] {
  const list = existing ? [...existing] : [];
  const last = list[list.length - 1];
  if (last && last.batch_id === lot.batch_id) {
    list[list.length - 1] = { ...last, jumlah_pcs: (last.jumlah_pcs ?? 0) + (lot.jumlah_pcs ?? 0) };
    return list;
  }
  list.push(lot);
  return list;
}

// Ambil `qty` pcs dari antrian sumber_cutting sebuah pool secara FIFO (lot paling lama
// diambil duluan). Mengembalikan lot-lot yang benar-benar terpakai (untuk diwariskan ke
// batch baru sebagai sumber_cutting-nya) beserta sisa antrian setelah pengambilan.
// Ini yang memastikan batch baru hanya "mewarisi" sumber cutting sebanyak yang memang
// diambil dari pool — bukan seluruh histori kontributor pool tersebut.
export function consumeSumberCuttingLots(
  queue: SumberCutting[] | undefined,
  qty: number,
): { consumed: SumberCutting[]; remaining: SumberCutting[] } {
  const consumed: SumberCutting[] = [];
  const remaining: SumberCutting[] = [];
  let sisa = qty;
  for (const lot of queue ?? []) {
    const tersedia = lot.jumlah_pcs ?? 0;
    if (sisa <= 0 || tersedia <= 0) {
      remaining.push(lot);
      continue;
    }
    const diambil = Math.min(sisa, tersedia);
    consumed.push({ ...lot, jumlah_pcs: diambil });
    sisa -= diambil;
    if (tersedia > diambil) {
      remaining.push({ ...lot, jumlah_pcs: tersedia - diambil });
    }
  }
  return { consumed, remaining };
}

// Status yang menandakan kain sudah dipotong (stok kain sudah berkurang)
const STATUSES_KAIN_SUDAH_DIPOTONG = new Set<StatusBatch>([
  'CUTTING_IN_PROGRESS', 'CUTTING_DONE', 'JAHIT_IN_PROGRESS', 'JAHIT_DONE',
  'STEAM_IN_PROGRESS', 'STEAM_DONE',
  // COMPLETED tidak ada di sini karena batch COMPLETED tidak bisa dihapus
]);

function totalDetailUkuran(detail: DetailUkuran[]): number {
  return detail.reduce((sum, u) => sum + (u.jumlah_pcs ?? 0), 0);
}

function normalizeDetailUkuran(value: unknown): DetailUkuran[] {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => {
    const item = (entry ?? {}) as Record<string, unknown>;
    return {
      ...item,
      ukuran: canonicalUkuran(String(item.ukuran ?? '')),
    } as DetailUkuran;
  });
}

function normalizeBatchSnapshot(id: string, value: DocumentData): BatchProduksi {
  const data = { ...value, detail_ukuran: normalizeDetailUkuran(value.detail_ukuran) } as Record<string, unknown>;
  if (Array.isArray(value.sumber_cutting)) {
    data.sumber_cutting = value.sumber_cutting.map((entry: unknown) => {
      const lot = (entry ?? {}) as Record<string, unknown>;
      return {
        ...lot,
        ...(lot.ukuran ? { ukuran: canonicalUkuran(String(lot.ukuran)) } : {}),
      } as SumberCutting;
    });
  }
  return { id, ...data } as BatchProduksi;
}

function normalizeRiwayatSnapshot(id: string, value: DocumentData): RiwayatProses {
  return {
    id,
    ...value,
    ...(Array.isArray(value.detail_ukuran) ? { detail_ukuran: normalizeDetailUkuran(value.detail_ukuran) } : {}),
    ...(Array.isArray(value.detail_reject) ? { detail_reject: normalizeDetailUkuran(value.detail_reject) } : {}),
  } as RiwayatProses;
}

function inferRejectDetail(
  batch: BatchProduksi,
  jumlahReject: number,
  detailBerhasil?: DetailUkuran[],
): DetailUkuran[] {
  let sisa = Math.max(0, Math.floor(Number(jumlahReject) || 0));
  if (sisa <= 0 || batch.jenis_produk === 'hijab') return [];

  const berhasilBySize = new Map(
    (detailBerhasil ?? []).map((item) => [canonicalUkuran(item.ukuran), Math.max(0, Number(item.jumlah_pcs) || 0)]),
  );
  const inferred: DetailUkuran[] = [];
  for (const item of batch.detail_ukuran) {
    if (sisa <= 0) break;
    const ukuran = canonicalUkuran(item.ukuran);
    const kapasitas = Math.max(0, item.jumlah_pcs - (berhasilBySize.get(ukuran) ?? 0));
    const jumlah = Math.min(sisa, kapasitas);
    if (jumlah > 0) {
      inferred.push({ ukuran, jumlah_pcs: jumlah });
      sisa -= jumlah;
    }
  }
  return inferred;
}

function totalBatchPcs(batch: Pick<BatchProduksi, 'jenis_produk' | 'jumlah_target' | 'total_pcs' | 'detail_ukuran'>): number {
  if (batch.jenis_produk === 'hijab') {
    return Math.max(0, Math.floor(batch.jumlah_target ?? batch.total_pcs ?? 0));
  }
  return totalDetailUkuran(batch.detail_ukuran ?? []);
}

function stokKainRiwayatPayload(
  batchId: string,
  data: Pick<BatchProduksiInput, 'model_id' | 'nama_model' | 'nama_warna' | 'detail_ukuran'>,
  kain: KainDigunakan,
  stokSebelum: number,
) {
  return {
    tipe: 'pemakaian_produksi',
    jumlah: kain.jumlah_dipakai,
    stok_sebelum: stokSebelum,
    stok_sesudah: stokSebelum - kain.jumlah_dipakai,
    batch_id: batchId,
    model_id: data.model_id,
    nama_model: data.nama_model,
    ...(data.nama_warna ? { nama_warna: data.nama_warna } : {}),
    detail_ukuran: data.detail_ukuran.map((du) => ({
      ukuran: du.ukuran,
      pcs: du.jumlah_pcs,
    })),
    catatan: `Order cutting: ${data.nama_model}`,
    timestamp: serverTimestamp(),
  };
}

// Buat order produksi baru. Jika kain/detail pcs belum lengkap, batch masuk
// PENDING_KAIN dulu dan stok kain belum dipotong.
// Kain yang sama bisa terpilih dua kali di form. Gabungkan per kain_id supaya
// stok hanya dikurangi sekali dengan total yang benar (bukan dua pembacaan
// stok yang sama dalam satu transaksi).
function gabungkanKainDigunakan(list: KainDigunakan[]): KainDigunakan[] {
  const map = new Map<string, KainDigunakan>();
  for (const kain of list) {
    const ada = map.get(kain.kain_id);
    if (ada) ada.jumlah_dipakai = (ada.jumlah_dipakai ?? 0) + (kain.jumlah_dipakai ?? 0);
    else map.set(kain.kain_id, { ...kain });
  }
  return [...map.values()];
}

export async function createBatchProduksi(
  data: BatchProduksiInput,
  dibuatOlehUid: string
): Promise<string> {
  const isHijab = data.jenis_produk === 'hijab';
  const detailUkuran = normalizeDetailUkuran(data.detail_ukuran);
  const normalizedData = { ...data, detail_ukuran: detailUkuran };
  const totalPcs = isHijab
    ? Math.max(0, Math.floor(Number(data.jumlah_target) || 0))
    : totalDetailUkuran(detailUkuran);
  if (isHijab && !data.model_hijab_id) {
    throw new Error('Model hijab belum dipilih');
  }
  // Baju boleh 0 pcs: kain belum dibagikan, batch menunggu di PENDING_KAIN (sama dengan Android).
  if (isHijab && totalPcs <= 0) throw new Error('Jumlah pcs harus lebih dari 0');
  if (!isHijab && detailUkuran.length === 0) throw new Error('Ukuran wajib dipilih');
  const ref = doc(collection(db, COL));
  const kainList = gabungkanKainDigunakan((data.kain_digunakan ?? []).filter((kain) => (kain.jumlah_dipakai ?? 0) > 0));
  const siapCutting = totalPcs > 0 && kainList.length > 0;
  const ambilKode = await siapkanKode(kodeDasar(normalizedData, new Date()));

  await runTransaction(db, async (transaction) => {
    const kainEntries: Array<{
      kain: KainDigunakan;
      kainRef: ReturnType<typeof doc>;
      kainSnap: DocumentSnapshot<DocumentData>;
      riwayatRef: ReturnType<typeof doc>;
    }> = [];
    for (const kain of siapCutting ? kainList : []) {
      const kainRef = doc(db, 'stok_kain', kain.kain_id);
      const kainSnap = await transaction.get(kainRef);
      if (!kainSnap.exists()) throw new Error(`Kain "${kain.nama_kain}" tidak ditemukan (id: ${kain.kain_id})`);

      const stok = kainSnap.data() as { nama_kain: string; stok_tersedia: number; stok_terpakai?: number };
      if ((stok.stok_tersedia ?? 0) < kain.jumlah_dipakai) {
        throw new Error(`Stok kain "${stok.nama_kain}" tidak mencukupi (tersedia: ${stok.stok_tersedia}, dibutuhkan: ${kain.jumlah_dipakai})`);
      }

      kainEntries.push({
        kain,
        kainRef,
        kainSnap,
        riwayatRef: doc(collection(db, 'stok_kain', kain.kain_id, 'riwayat')),
      });
    }

    const { kode_batch, simpan } = await ambilKode(transaction);
    simpan();
    transaction.set(ref, {
      ...normalizedData,
      kode_batch,
      kain_digunakan: siapCutting ? kainList : [],
      total_pcs: totalPcs,
      pcs_saat_ini: totalPcs,
      status: (siapCutting ? 'PENDING_CUTTING' : 'PENDING_KAIN') as StatusBatch,
      stok_kain_dipotong: kainEntries.length > 0,
      dibuat_oleh: dibuatOlehUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    for (const { kain, kainRef, kainSnap, riwayatRef } of kainEntries) {
      const stok = kainSnap.data() as { stok_tersedia: number; stok_terpakai?: number };
      const stokBaru = bulatStok(stok.stok_tersedia - kain.jumlah_dipakai);
      transaction.update(kainRef, {
        stok_tersedia: stokBaru,
        stok_terpakai: (stok.stok_terpakai ?? 0) + kain.jumlah_dipakai,
        updatedAt: serverTimestamp(),
      });
      transaction.set(riwayatRef, {
        ...stokKainRiwayatPayload(ref.id, normalizedData, kain, stok.stok_tersedia),
      });
    }
  });
  return ref.id;
}

export async function lengkapiKainBatchCutting(
  batchId: string,
  detailUkuran: DetailUkuran[],
  kainDigunakan: KainDigunakan[],
  updatedByUid: string,
  updatedByNama: string,
  catatan?: string,
): Promise<void> {
  const batchRef = doc(db, COL, batchId);
  const riwayatRef = doc(collection(db, COL, batchId, 'riwayat_proses'));
  const normalizedDetailUkuran = normalizeDetailUkuran(detailUkuran);
  const totalPcs = totalDetailUkuran(normalizedDetailUkuran);
  const kainList = gabungkanKainDigunakan(kainDigunakan.filter((kain) => kain.kain_id && (kain.jumlah_dipakai ?? 0) > 0));

  if (totalPcs <= 0) throw new Error('Estimasi pcs harus lebih dari 0');
  if (kainList.length === 0) throw new Error('Isi minimal satu kain yang dipakai');

  await runTransaction(db, async (transaction) => {
    const batchSnap = await transaction.get(batchRef);
    if (!batchSnap.exists()) throw new Error('Batch tidak ditemukan');

    const batch = normalizeBatchSnapshot(batchSnap.id, batchSnap.data());
    if (batch.status !== 'PENDING_KAIN') {
      throw new Error('Pembagian kain hanya bisa diisi untuk batch yang masih menunggu kain');
    }
    if (batch.dari_potongan) throw new Error('Batch dari stok potongan tidak memakai pembagian kain');

    const kainEntries: Array<{
      kain: KainDigunakan;
      kainRef: ReturnType<typeof doc>;
      kainSnap: DocumentSnapshot<DocumentData>;
      riwayatRef: ReturnType<typeof doc>;
    }> = [];

    for (const kain of kainList) {
      const kainRef = doc(db, 'stok_kain', kain.kain_id);
      const kainSnap = await transaction.get(kainRef);
      if (!kainSnap.exists()) throw new Error(`Kain "${kain.nama_kain}" tidak ditemukan`);

      const stok = kainSnap.data() as { nama_kain: string; stok_tersedia: number; stok_terpakai?: number };
      if ((stok.stok_tersedia ?? 0) < kain.jumlah_dipakai) {
        throw new Error(`Stok kain "${stok.nama_kain}" tidak mencukupi (tersedia: ${stok.stok_tersedia}, dibutuhkan: ${kain.jumlah_dipakai})`);
      }

      kainEntries.push({
        kain,
        kainRef,
        kainSnap,
        riwayatRef: doc(collection(db, 'stok_kain', kain.kain_id, 'riwayat')),
      });
    }

    const dataForRiwayat = {
      model_id: batch.model_id,
      nama_model: batch.nama_model,
      ...(batch.nama_warna ? { nama_warna: batch.nama_warna } : {}),
      detail_ukuran: normalizedDetailUkuran,
    };

    transaction.update(batchRef, {
      detail_ukuran: normalizedDetailUkuran,
      kain_digunakan: kainList,
      total_pcs: totalPcs,
      pcs_saat_ini: totalPcs,
      status: 'PENDING_CUTTING' as StatusBatch,
      stok_kain_dipotong: true,
      updatedAt: serverTimestamp(),
    });

    transaction.set(riwayatRef, {
      tipe: 'status_update',
      status_dari: batch.status,
      status_ke: 'PENDING_CUTTING' as StatusBatch,
      updated_by_uid: updatedByUid,
      updated_by_nama: updatedByNama,
      pcs_berhasil: totalPcs,
      pcs_reject: 0,
      detail_ukuran: normalizedDetailUkuran,
      catatan: catatan?.trim() || 'Pembagian kain produksi dilengkapi',
      timestamp: serverTimestamp(),
    });

    for (const { kain, kainRef, kainSnap, riwayatRef } of kainEntries) {
      const stok = kainSnap.data() as { stok_tersedia: number; stok_terpakai?: number };
      const stokBaru = bulatStok(stok.stok_tersedia - kain.jumlah_dipakai);
      transaction.update(kainRef, {
        stok_tersedia: stokBaru,
        stok_terpakai: (stok.stok_terpakai ?? 0) + kain.jumlah_dipakai,
        updatedAt: serverTimestamp(),
      });
      transaction.set(riwayatRef, {
        ...stokKainRiwayatPayload(batch.id, dataForRiwayat, kain, stok.stok_tersedia),
      });
    }
  });
}

// Buat order produksi dari stok potongan kain (kain sudah dipotong sebelumnya)
// Tidak memotong stok kain mentah — langsung masuk CUTTING_DONE
async function createBatchHijabDariPotongan(
  data: BatchProduksiInput,
  dibuatOlehUid: string,
): Promise<string> {
  const modelHijabId = data.model_hijab_id || data.model_id;
  const totalPcs = Math.max(0, Math.floor(Number(data.jumlah_target) || 0));
  if (!modelHijabId) throw new Error('Model hijab belum dipilih');
  if (totalPcs <= 0) throw new Error('Jumlah pcs harus lebih dari 0');

  // Stok potongan hijab hanya dibedakan berdasarkan model dan warna. Query satu
  // field dulu agar tidak menambah composite index khusus untuk stok hijab.
  const stokSnap = await getDocs(
    query(collection(db, 'stok_potongan'), where('model_hijab_id', '==', modelHijabId)),
  );
  const existing = stokSnap.docs.find((item) => {
    const stok = item.data() as { nama_warna?: string };
    return (stok.nama_warna ?? '') === (data.nama_warna ?? '');
  });
  const stokRef = existing
    ? existing.ref
    : doc(db, 'stok_potongan', buildStokPotonganHijabDocId(modelHijabId, data.warna_id, data.nama_warna));

  const ref = doc(collection(db, COL));
  const potongan = (await getDoc(stokRef)).data() as { sumber_cutting?: SumberCutting[] } | undefined;
  const ambilKode = await siapkanKodeJahit(
    consumeSumberCuttingLots(potongan?.sumber_cutting, totalPcs).consumed[0]?.batch_id,
    kodeDasar({ ...data, jenis_produk: 'hijab' }, new Date()),
  );
  await runTransaction(db, async (transaction) => {
    const stokSnapshot = await transaction.get(stokRef);
    if (!stokSnapshot.exists()) {
      throw new Error(`Stok potongan hijab ${data.nama_model}${data.nama_warna ? ` (${data.nama_warna})` : ''} tidak ditemukan`);
    }

    const stok = stokSnapshot.data() as {
      stok_tersedia: number;
      total_terpakai?: number;
      sumber_cutting?: SumberCutting[];
    };
    if ((stok.stok_tersedia ?? 0) < totalPcs) {
      throw new Error(`Stok potongan hijab tidak mencukupi (tersedia: ${stok.stok_tersedia ?? 0} pcs)`);
    }

    const { consumed, remaining } = consumeSumberCuttingLots(stok.sumber_cutting, totalPcs);
    // Sumber cutting HANYA dari lot yang benar-benar dikonsumsi FIFO di sini.
    // sumber_cutting kiriman client diabaikan (berisi seluruh kontributor pool
    // dengan jumlah penuh, sehingga dulu terduplikasi & membengkak).
    const sumberCutting = [
      ...consumed.map((lot) => {
        const { ukuran: _ukuran, ...lotTanpaUkuran } = lot;
        return lotTanpaUkuran;
      }),
    ];

    const { kode_batch, simpan } = await ambilKode(transaction);
    simpan();
    transaction.update(stokRef, {
      stok_tersedia: (stok.stok_tersedia ?? 0) - totalPcs,
      total_terpakai: (stok.total_terpakai ?? 0) + totalPcs,
      sumber_cutting: remaining,
      updatedAt: serverTimestamp(),
    });

    transaction.set(ref, {
      ...data,
      kode_batch,
      jenis_produk: 'hijab' as const,
      model_id: data.model_id || modelHijabId,
      model_hijab_id: modelHijabId,
      detail_ukuran: [],
      jumlah_target: totalPcs,
      kain_digunakan: [],
      total_pcs: totalPcs,
      pcs_saat_ini: totalPcs,
      status: 'CUTTING_DONE' as StatusBatch,
      dari_potongan: true,
      sumber_cutting: sumberCutting,
      dibuat_oleh: dibuatOlehUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  });

  return ref.id;
}

export async function createBatchDariPotongan(
  data: BatchProduksiInput,
  dibuatOlehUid: string
): Promise<string> {
  if (data.jenis_produk === 'hijab') {
    return createBatchHijabDariPotongan(data, dibuatOlehUid);
  }
  const detailUkuran = normalizeDetailUkuran(data.detail_ukuran);
  const normalizedData = { ...data, detail_ukuran: detailUkuran };
  const totalPcs = detailUkuran.reduce((sum, u) => sum + u.jumlah_pcs, 0);
  const stokPotonganRefs = new Map<string, ReturnType<typeof doc>>();

  for (const du of detailUkuran) {
    const q = data.nama_warna
      ? query(collection(db, 'stok_potongan'), where('model_id', '==', data.model_id), where('ukuran', 'in', ukuranAliases(du.ukuran)), where('nama_warna', '==', data.nama_warna))
      : query(collection(db, 'stok_potongan'), where('model_id', '==', data.model_id), where('ukuran', 'in', ukuranAliases(du.ukuran)));
    const snap = await getDocs(q);
    if (snap.empty) throw new Error(`Stok potongan ukuran ${du.ukuran} tidak ditemukan`);
    stokPotonganRefs.set(du.ukuran, pilihDokumenStok(snap.docs).ref);
  }

  const ref = doc(collection(db, COL));
  const pertama = detailUkuran[0];
  const potongan = pertama
    ? ((await getDoc(stokPotonganRefs.get(pertama.ukuran)!)).data() as { sumber_cutting?: SumberCutting[] } | undefined)
    : undefined;
  const ambilKode = await siapkanKodeJahit(
    consumeSumberCuttingLots(potongan?.sumber_cutting, pertama?.jumlah_pcs ?? 0).consumed[0]?.batch_id,
    kodeDasar(normalizedData, new Date()),
  );
  await runTransaction(db, async (transaction) => {
    const stokSnapshots = await Promise.all(
      detailUkuran.map(async (du) => {
        const stokRef = stokPotonganRefs.get(du.ukuran);
        if (!stokRef) throw new Error(`Stok potongan ukuran ${du.ukuran} tidak ditemukan`);

        const stokSnap = await transaction.get(stokRef);
        return { du, stokRef, stokSnap };
      })
    );

    for (const { du, stokSnap } of stokSnapshots) {
      if (!stokSnap.exists()) throw new Error(`Stok potongan ukuran ${du.ukuran} tidak ditemukan`);

      const stok = stokSnap.data() as { stok_tersedia: number; total_terpakai: number };
      if (stok.stok_tersedia < du.jumlah_pcs) {
        throw new Error(`Stok potongan ${du.ukuran} tidak mencukupi (tersedia: ${stok.stok_tersedia} pcs)`);
      }
    }

    // Tarik lot cutting secara FIFO per ukuran, sebanyak pcs yang benar-benar diambil.
    // Sisa antrian (yang tidak terpakai) dikembalikan ke pool agar tetap bisa dilacak
    // untuk penarikan berikutnya.
    const { kode_batch, simpan } = await ambilKode(transaction);
    simpan();
    const sumberCuttingBaru: SumberCutting[] = [];
    for (const { du, stokRef, stokSnap } of stokSnapshots) {
      const stok = stokSnap.data() as { stok_tersedia: number; total_terpakai: number; sumber_cutting?: SumberCutting[] };
      const { consumed, remaining } = consumeSumberCuttingLots(stok.sumber_cutting, du.jumlah_pcs);
      sumberCuttingBaru.push(...consumed.map((lot) => ({ ...lot, ukuran: du.ukuran })));

      transaction.update(stokRef, {
        stok_tersedia: stok.stok_tersedia - du.jumlah_pcs,
        total_terpakai: stok.total_terpakai + du.jumlah_pcs,
        sumber_cutting: remaining,
        updatedAt: serverTimestamp(),
      });
    }

    // Hanya lot hasil konsumsi FIFO; sumber_cutting kiriman client diabaikan.
    const sumberCutting = [...sumberCuttingBaru];
    const firstCuttingWorker = sumberCutting.find((source) => source.penugasan?.cutting)?.penugasan?.cutting;

    transaction.set(ref, {
      ...normalizedData,
      kode_batch,
      kain_digunakan: [],
      total_pcs: totalPcs,
      pcs_saat_ini: totalPcs,
      status: 'CUTTING_DONE' as StatusBatch,
      dari_potongan: true,
      sumber_cutting: sumberCutting,
      ...(firstCuttingWorker
        ? { penugasan: { ...data.penugasan, cutting: data.penugasan?.cutting ?? firstCuttingWorker } }
        : {}),
      dibuat_oleh: dibuatOlehUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  });

  return ref.id;
}

// Ambil semua batch (bisa filter by status)
export async function getBatchList(status?: StatusBatch): Promise<BatchProduksi[]> {
  const q = status
    ? query(collection(db, COL), where('status', '==', status), orderBy('createdAt', 'desc'))
    : query(collection(db, COL), orderBy('createdAt', 'desc'));
  const snap = await liveDocs(q);
  return snap.docs.map((d) => normalizeBatchSnapshot(d.id, d.data()));
}

export async function getBatchPage(
  status: StatusBatch | StatusBatch[] | undefined,
  cursor: FirestoreCursor,
  pageSize = 25,
  range?: { start: Date; end: Date } | null,
): Promise<CursorPage<BatchProduksi>> {
  const constraints: QueryConstraint[] = [];
  if (status) {
    constraints.push(
      Array.isArray(status)
        ? where('status', 'in', status)
        : where('status', '==', status),
    );
  }
  if (range) {
    constraints.push(
      where('createdAt', '>=', Timestamp.fromDate(range.start)),
      where('createdAt', '<=', Timestamp.fromDate(range.end)),
    );
  }
  constraints.push(orderBy('createdAt', 'desc'));
  const baseQuery = query(collection(db, COL), ...constraints);

  return getCursorPage(
    baseQuery,
    cursor,
    (d) => normalizeBatchSnapshot(d.id, d.data()),
    pageSize,
  );
}

// Ambil satu batch by ID
export async function getBatchById(id: string): Promise<BatchProduksi | null> {
  const snap = await getDoc(doc(db, COL, id));
  if (!snap.exists()) return null;
  return normalizeBatchSnapshot(snap.id, snap.data());
}

// Field penugasan yang diupdate berdasarkan status tujuan
const PENUGASAN_KEY: Partial<Record<StatusBatch, 'cutting' | 'jahit' | 'steam'>> = {
  CUTTING_IN_PROGRESS: 'cutting',
  JAHIT_IN_PROGRESS:   'jahit',
  STEAM_IN_PROGRESS:   'steam',
};

// Update status batch + catat riwayat
// penugasan: worker yang ditugaskan (hanya untuk transisi ke *_IN_PROGRESS)
// newDetailUkuran: jika diisi, detail_ukuran batch diperbarui dengan hasil aktual per ukuran
export async function updateStatusBatch(
  batchId: string,
  statusBaru: StatusBatch,
  updatedByUid: string,
  updatedByNama: string,
  riwayat: Omit<RiwayatProses, 'status_ke' | 'updated_by_uid' | 'updated_by_nama' | 'timestamp'>,
  penugasan?: PenugasanWorker,
  newDetailUkuran?: DetailUkuran[]
): Promise<void> {
  riwayat = {
    ...riwayat,
    ...(riwayat.detail_ukuran ? { detail_ukuran: normalizeDetailUkuran(riwayat.detail_ukuran) } : {}),
    ...(riwayat.detail_reject ? { detail_reject: normalizeDetailUkuran(riwayat.detail_reject) } : {}),
  };
  newDetailUkuran = newDetailUkuran ? normalizeDetailUkuran(newDetailUkuran) : newDetailUkuran;
  const batchRef = doc(db, COL, batchId);
  const riwayatRef = doc(collection(db, COL, batchId, 'riwayat_proses'));

  await runTransaction(db, async (transaction) => {
    const batchSnap = await transaction.get(batchRef);
    if (!batchSnap.exists()) throw new Error('Batch tidak ditemukan');

    const batch = normalizeBatchSnapshot(batchSnap.id, batchSnap.data());
    if (batch.status === statusBaru) {
      throw new Error('Status batch sudah diperbarui oleh pengguna lain');
    }
    if (batch.status === 'PENDING_KAIN' && statusBaru === 'CUTTING_IN_PROGRESS') {
      throw new Error('Lengkapi pembagian kain sebelum mulai cutting.');
    }

    // Batch baru sudah memotong kain saat order dibuat. Ini fallback untuk data lama.
    type KainEntry = {
      kain: KainDigunakan;
      kRef: ReturnType<typeof doc>;
      riwayatRef: ReturnType<typeof doc>;
      stok_tersedia: number;
      stok_terpakai: number;
    };
    const kainEntries: KainEntry[] = [];

    if (statusBaru === 'CUTTING_IN_PROGRESS' && !batch.dari_potongan && !batch.stok_kain_dipotong) {
      let kainList: KainDigunakan[] = (batch.kain_digunakan ?? []).filter(k => (k.jumlah_dipakai ?? 0) > 0);

      // Total pcs batch — kalau > 0 tapi tidak ada kain, berarti user belum input kain
      const totalPcs = totalBatchPcs(batch);
      if (totalPcs > 0 && kainList.length === 0) {
        throw new Error('Kain belum diinput. Buka detail batch dan tambahkan kain sebelum mulai cutting.');
      }

      for (const kain of kainList) {
        const kRef = doc(db, 'stok_kain', kain.kain_id);
        const kSnap = await transaction.get(kRef);
        if (!kSnap.exists()) throw new Error(`Kain "${kain.nama_kain}" tidak ditemukan (id: ${kain.kain_id})`);
        const d = kSnap.data() as { nama_kain: string; stok_tersedia: number; stok_terpakai: number };
        if (d.stok_tersedia < kain.jumlah_dipakai) {
          throw new Error(`Stok kain "${d.nama_kain}" tidak mencukupi (tersedia: ${d.stok_tersedia}, dibutuhkan: ${kain.jumlah_dipakai})`);
        }
        kainEntries.push({
          kain,
          kRef,
          riwayatRef: doc(collection(db, 'stok_kain', kain.kain_id, 'riwayat')),
          stok_tersedia: d.stok_tersedia,
          stok_terpakai: d.stok_terpakai ?? 0,
        });
      }
    }

    const updatePayload: Record<string, unknown> = {
      status: statusBaru,
      updatedAt: serverTimestamp(),
    };

    const penugasanKey = PENUGASAN_KEY[statusBaru];
    if (penugasan && penugasanKey) {
      updatePayload[`penugasan.${penugasanKey}`] = penugasan;
    }

    if (riwayat.pcs_berhasil != null) {
      updatePayload['pcs_saat_ini'] = riwayat.pcs_berhasil;
    }

    if (newDetailUkuran && newDetailUkuran.length > 0) {
      updatePayload['detail_ukuran'] = newDetailUkuran;
    }

    if (kainEntries.length > 0) {
      updatePayload['stok_kain_dipotong'] = true;
    }

    const rejectAttribusi = riwayat.detail_reject && riwayat.detail_reject.length > 0
      ? resolveRejectAttribusi(batch, batch.status)
      : undefined;

    transaction.update(batchRef, updatePayload);
    transaction.set(riwayatRef, {
      ...riwayat,
      tipe: 'status_update',
      status_dari: batch.status,
      status_ke: statusBaru,
      updated_by_uid: updatedByUid,
      updated_by_nama: updatedByNama,
      ...(rejectAttribusi ? { reject_attribusi: rejectAttribusi } : {}),
      timestamp: serverTimestamp(),
    });

    if (batch.jenis_produk !== 'hijab' && riwayat.detail_reject && riwayat.detail_reject.length > 0) {
      createRejectItemsInTransaction(transaction, {
        batchId,
        modelId: batch.model_id,
        namaModel: batch.nama_model,
        namaWarna: batch.nama_warna,
        kodeHexWarna: batch.kode_hex_warna,
        asalProses: batch.status,
        detailReject: riwayat.detail_reject,
        uid: updatedByUid,
        nama: updatedByNama,
        attribusi: rejectAttribusi,
      });
    }

    // Kurangi stok kain untuk batch lama yang belum dipotong saat order dibuat.
    for (const { kain, kRef, riwayatRef, stok_tersedia, stok_terpakai } of kainEntries) {
      const stokBaru = bulatStok(stok_tersedia - kain.jumlah_dipakai);
      transaction.update(kRef, {
        stok_tersedia: stokBaru,
        stok_terpakai: stok_terpakai + kain.jumlah_dipakai,
        updatedAt: serverTimestamp(),
      });
      transaction.set(riwayatRef, {
        tipe: 'pemakaian_produksi',
        jumlah: kain.jumlah_dipakai,
        stok_sebelum: stok_tersedia,
        stok_sesudah: stokBaru,
        batch_id: batch.id,
        model_id: batch.model_id,
        nama_model: batch.nama_model,
        ...(batch.nama_warna ? { nama_warna: batch.nama_warna } : {}),
        detail_ukuran: batch.detail_ukuran.map(du => ({
          ukuran: du.ukuran,
          pcs: du.jumlah_pcs,
        })),
        catatan: `Batch produksi: ${batch.nama_model}`,
        timestamp: serverTimestamp(),
      });
    }
  });
}

export async function recordBatchProgress(
  batchId: string,
  updatedByUid: string,
  updatedByNama: string,
  riwayat: Pick<RiwayatProses, 'status_dari' | 'pcs_berhasil' | 'pcs_reject' | 'detail_ukuran' | 'detail_reject' | 'catatan'>
): Promise<void> {
  riwayat = {
    ...riwayat,
    ...(riwayat.detail_ukuran ? { detail_ukuran: normalizeDetailUkuran(riwayat.detail_ukuran) } : {}),
    ...(riwayat.detail_reject ? { detail_reject: normalizeDetailUkuran(riwayat.detail_reject) } : {}),
  };
  const batchRef = doc(db, COL, batchId);
  const riwayatRef = doc(collection(db, COL, batchId, 'riwayat_proses'));

  await runTransaction(db, async (transaction) => {
    const batchSnap = await transaction.get(batchRef);
    if (!batchSnap.exists()) throw new Error('Batch tidak ditemukan');

    const batch = normalizeBatchSnapshot(batchSnap.id, batchSnap.data());
    if (batch.status !== riwayat.status_dari) {
      throw new Error('Status batch sudah berubah, muat ulang halaman lalu coba lagi');
    }
    if (riwayat.pcs_berhasil <= 0 && riwayat.pcs_reject <= 0) {
      throw new Error('Isi minimal 1 pcs berhasil atau reject');
    }

    transaction.update(batchRef, {
      updatedAt: serverTimestamp(),
    });

    const rejectAttribusi = riwayat.detail_reject && riwayat.detail_reject.length > 0
      ? resolveRejectAttribusi(batch, batch.status)
      : undefined;

    transaction.set(riwayatRef, {
      ...riwayat,
      tipe: 'setor_proses',
      status_ke: batch.status,
      updated_by_uid: updatedByUid,
      updated_by_nama: updatedByNama,
      ...(rejectAttribusi ? { reject_attribusi: rejectAttribusi } : {}),
      timestamp: serverTimestamp(),
    });

    if (batch.jenis_produk !== 'hijab' && riwayat.detail_reject && riwayat.detail_reject.length > 0) {
      createRejectItemsInTransaction(transaction, {
        batchId,
        modelId: batch.model_id,
        namaModel: batch.nama_model,
        namaWarna: batch.nama_warna,
        kodeHexWarna: batch.kode_hex_warna,
        asalProses: batch.status,
        detailReject: riwayat.detail_reject,
        uid: updatedByUid,
        nama: updatedByNama,
        attribusi: rejectAttribusi,
      });
    }
  });
}

export async function splitJahitPartialToSteam(
  batchId: string,
  updatedByUid: string,
  updatedByNama: string,
  detailBerhasil: DetailUkuran[],
  detailReject: DetailUkuran[] = []
): Promise<string | null> {
  const normalizedDetailBerhasil = normalizeDetailUkuran(detailBerhasil);
  const normalizedDetailReject = normalizeDetailUkuran(detailReject);
  const batchRef = doc(db, COL, batchId);
  const childRef = doc(collection(db, COL));
  const sourceRiwayatRef = doc(collection(db, COL, batchId, 'riwayat_proses'));
  const childRiwayatRef = doc(collection(db, COL, childRef.id, 'riwayat_proses'));

  let createdChildId: string | null = null;
  const induk = await getBatchById(batchId);
  if (!induk) throw new Error('Batch tidak ditemukan');
  // Pecahan setoran masih barang yang sama, jadi ID-nya sama dengan induk.
  const kodeAnak = kodeBatch(induk);

  await runTransaction(db, async (transaction) => {
    const batchSnap = await transaction.get(batchRef);
    if (!batchSnap.exists()) throw new Error('Batch tidak ditemukan');

    const batch = normalizeBatchSnapshot(batchSnap.id, batchSnap.data());
    if (batch.jenis_produk === 'hijab') {
      throw new Error('Batch hijab tidak menggunakan setor parsial per ukuran');
    }
    if (batch.status !== 'JAHIT_IN_PROGRESS') {
      throw new Error('Setor parsial hanya bisa dilakukan dari status Sedang Jahit');
    }

    const berhasilBySize = new Map(normalizedDetailBerhasil.map((du) => [du.ukuran, du.jumlah_pcs]));
    const rejectBySize = new Map(normalizedDetailReject.map((du) => [du.ukuran, du.jumlah_pcs]));
    const remainingDetail = batch.detail_ukuran
      .map((du) => ({
        ukuran: du.ukuran,
        jumlah_pcs: du.jumlah_pcs - (berhasilBySize.get(du.ukuran) ?? 0) - (rejectBySize.get(du.ukuran) ?? 0),
      }))
      .filter((du) => du.jumlah_pcs > 0);
    const childDetail = batch.detail_ukuran
      .map((du) => ({
        ukuran: du.ukuran,
        jumlah_pcs: berhasilBySize.get(du.ukuran) ?? 0,
      }))
      .filter((du) => du.jumlah_pcs > 0);

    const totalBerhasil = childDetail.reduce((sum, du) => sum + du.jumlah_pcs, 0);
    const totalReject = normalizedDetailReject.reduce((sum, du) => sum + du.jumlah_pcs, 0);
    const totalRemaining = remainingDetail.reduce((sum, du) => sum + du.jumlah_pcs, 0);
    const totalInput = totalBerhasil + totalReject;

    if (totalInput <= 0) throw new Error('Isi minimal 1 pcs berhasil atau reject');
    if (totalRemaining <= 0) throw new Error('Gunakan Selesaikan Jahit untuk setoran terakhir');
    for (const du of batch.detail_ukuran) {
      const used = (berhasilBySize.get(du.ukuran) ?? 0) + (rejectBySize.get(du.ukuran) ?? 0);
      if (used < 0 || used > du.jumlah_pcs) {
        throw new Error(`Jumlah ukuran ${du.ukuran} melebihi sisa pekerjaan`);
      }
    }

    transaction.update(batchRef, {
      kode_batch: kodeBatch(batch),
      detail_ukuran: remainingDetail,
      pcs_saat_ini: totalRemaining,
      updatedAt: serverTimestamp(),
    });

    transaction.set(sourceRiwayatRef, {
      tipe: 'setor_proses',
      status_dari: batch.status,
      status_ke: batch.status,
      updated_by_uid: updatedByUid,
      updated_by_nama: updatedByNama,
      pcs_berhasil: totalBerhasil,
      pcs_reject: totalReject,
      detail_reject: normalizedDetailReject,
      catatan: `Setor parsial ${totalBerhasil} pcs${totalReject > 0 ? `, ${totalReject} reject` : ''}`,
      timestamp: serverTimestamp(),
    });

    if (totalReject > 0) {
      createRejectItemsInTransaction(transaction, {
        batchId: batch.id,
        modelId: batch.model_id,
        namaModel: batch.nama_model,
        namaWarna: batch.nama_warna,
        kodeHexWarna: batch.kode_hex_warna,
        asalProses: batch.status,
        detailReject: normalizedDetailReject,
        uid: updatedByUid,
        nama: updatedByNama,
      });
    }

    if (totalBerhasil > 0) {
      const { id: _id, ...batchData } = batch as BatchProduksi;
      transaction.set(childRef, {
        ...batchData,
        kode_batch: kodeAnak,
        detail_ukuran: childDetail,
        ...(batch.sumber_cutting
          ? {
              sumber_cutting: childDetail.flatMap((du) =>
                potongLot(batch.sumber_cutting, du.ukuran, du.jumlah_pcs, batch.detail_ukuran.find((x) => x.ukuran === du.ukuran)?.jumlah_pcs ?? 0),
              ),
            }
          : {}),
        total_pcs: totalBerhasil,
        pcs_saat_ini: totalBerhasil,
        status: 'JAHIT_DONE' as StatusBatch,
        sumber_batch_id: batch.id,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      transaction.set(childRiwayatRef, {
        tipe: 'status_update',
        status_dari: 'JAHIT_IN_PROGRESS' as StatusBatch,
        status_ke: 'JAHIT_DONE' as StatusBatch,
        updated_by_uid: updatedByUid,
        updated_by_nama: updatedByNama,
        pcs_berhasil: totalBerhasil,
        pcs_reject: 0,
        detail_ukuran: childDetail,
        catatan: `Hasil setor parsial dari batch ${batch.nama_model}`,
        timestamp: serverTimestamp(),
      });
      createdChildId = childRef.id;
    }
  });

  return createdChildId;
}

async function sinkronStokPotonganHijabBatch(batch: BatchProduksi): Promise<void> {
  const modelHijabId = batch.model_hijab_id || batch.model_id;
  const candidates = await getDocs(
    query(collection(db, 'stok_potongan'), where('model_hijab_id', '==', modelHijabId)),
  );
  const existing = candidates.docs.find((item) => {
    const stok = item.data() as { nama_warna?: string };
    return (stok.nama_warna ?? '') === (batch.nama_warna ?? '');
  });
  const stokRef = existing
    ? existing.ref
    : doc(db, 'stok_potongan', buildStokPotonganHijabDocId(modelHijabId, batch.warna_id, batch.nama_warna));
  const batchRef = doc(db, COL, batch.id);

  await runTransaction(db, async (transaction) => {
    const [batchSnap, stokSnap] = await Promise.all([
      transaction.get(batchRef),
      transaction.get(stokRef),
    ]);
    if (!batchSnap.exists()) throw new Error('Batch tidak ditemukan');

    const currentBatch = normalizeBatchSnapshot(batchSnap.id, batchSnap.data());
    if (currentBatch.status !== 'CUTTING_DONE') {
      throw new Error('Hanya batch Cutting Selesai yang bisa disinkronkan');
    }
    if (currentBatch.jenis_produk !== 'hijab') {
      throw new Error('Batch ini bukan batch hijab');
    }
    if (currentBatch.dari_potongan) {
      throw new Error('Batch ini bukan batch cutting original');
    }
    if (currentBatch.stok_potongan_synced) return;

    const jumlahMasuk = Math.max(0, Math.floor(currentBatch.pcs_saat_ini ?? currentBatch.total_pcs));
    if (jumlahMasuk <= 0) throw new Error('PCS batch tidak valid');
    const stok = stokSnap.exists()
      ? stokSnap.data() as { stok_tersedia?: number; total_masuk?: number; total_terpakai?: number; sumber_cutting?: SumberCutting[] }
      : null;
    const lot = buildSumberCutting(currentBatch, undefined, jumlahMasuk);

    if (!stok) {
      transaction.set(stokRef, {
        jenis_produk: 'hijab',
        model_id: currentBatch.model_id,
        model_hijab_id: modelHijabId,
        nama_model: currentBatch.nama_model,
        ...(currentBatch.warna_id ? { warna_id: currentBatch.warna_id } : {}),
        ...(currentBatch.nama_warna ? { nama_warna: currentBatch.nama_warna } : {}),
        ...(currentBatch.kode_hex_warna ? { kode_hex_warna: currentBatch.kode_hex_warna } : {}),
        stok_tersedia: jumlahMasuk,
        total_masuk: jumlahMasuk,
        total_terpakai: 0,
        sumber_cutting: [lot],
        updatedAt: serverTimestamp(),
      });
    } else {
      transaction.update(stokRef, {
        jenis_produk: 'hijab',
        model_id: currentBatch.model_id,
        model_hijab_id: modelHijabId,
        ...(currentBatch.warna_id ? { warna_id: currentBatch.warna_id } : {}),
        ...(currentBatch.nama_warna ? { nama_warna: currentBatch.nama_warna } : {}),
        ...(currentBatch.kode_hex_warna ? { kode_hex_warna: currentBatch.kode_hex_warna } : {}),
        stok_tersedia: (stok.stok_tersedia ?? 0) + jumlahMasuk,
        total_masuk: (stok.total_masuk ?? 0) + jumlahMasuk,
        total_terpakai: stok.total_terpakai ?? 0,
        sumber_cutting: appendSumberCuttingLot(stok.sumber_cutting, lot),
        updatedAt: serverTimestamp(),
      });
    }

    transaction.update(batchRef, {
      stok_potongan_synced: true,
      updatedAt: serverTimestamp(),
    });
  });
}

// Sinkronkan hasil cutting batch ke stok_potongan.
// Baju disimpan per ukuran, sedangkan Hijab disimpan per model + warna tanpa ukuran.
export async function sinkronStokPotonganBatch(batchId: string): Promise<void> {
  const batch = await getBatchById(batchId);
  if (!batch) throw new Error('Batch tidak ditemukan');
  if (batch.status !== 'CUTTING_DONE') throw new Error('Hanya batch Cutting Selesai yang bisa disinkronkan');
  if (batch.dari_potongan) throw new Error('Batch ini bukan batch cutting original');
  if (batch.stok_potongan_synced) return; // sudah pernah disinkronkan, skip
  if (batch.jenis_produk === 'hijab') {
    await sinkronStokPotonganHijabBatch(batch);
    return;
  }

  function hitungDetailBerhasil(source: BatchProduksi): DetailUkuran[] {
    const pcsBerhasil = source.pcs_saat_ini ?? source.total_pcs;
    if (pcsBerhasil <= 0 || source.total_pcs <= 0) throw new Error('PCS batch tidak valid');

    const totalDetail = source.detail_ukuran.reduce((sum, du) => sum + du.jumlah_pcs, 0);
    if (totalDetail === pcsBerhasil) {
      return source.detail_ukuran.filter((du) => du.jumlah_pcs > 0);
    }

    const ratio = pcsBerhasil / source.total_pcs;
    let sisa = pcsBerhasil;
    return source.detail_ukuran
      .map((du, idx) => {
        const isLast = idx === source.detail_ukuran.length - 1;
        const jumlah = isLast ? sisa : Math.floor(du.jumlah_pcs * ratio);
        sisa -= jumlah;
        return { ukuran: du.ukuran, jumlah_pcs: Math.max(0, jumlah) };
      })
      .filter((du) => du.jumlah_pcs > 0);
  }

  const detailBerhasil = hitungDetailBerhasil(batch);
  const stokRefs = new Map<string, ReturnType<typeof doc>>();
  for (const item of detailBerhasil) {
    const q = batch.nama_warna
      ? query(collection(db, 'stok_potongan'), where('model_id', '==', batch.model_id), where('ukuran', 'in', ukuranAliases(item.ukuran)), where('nama_warna', '==', batch.nama_warna))
      : query(collection(db, 'stok_potongan'), where('model_id', '==', batch.model_id), where('ukuran', 'in', ukuranAliases(item.ukuran)));
    const snap = await getDocs(q);
    const ref = snap.empty
      ? doc(db, 'stok_potongan', buildStokPotonganDocId(batch.model_id, item.ukuran, batch.nama_warna))
      : pilihDokumenStok(snap.docs).ref;
    stokRefs.set(item.ukuran, ref);
  }

  const batchRef = doc(db, COL, batchId);
  await runTransaction(db, async (transaction) => {
    const batchSnap = await transaction.get(batchRef);
    if (!batchSnap.exists()) throw new Error('Batch tidak ditemukan');

    const currentBatch = normalizeBatchSnapshot(batchSnap.id, batchSnap.data());
    if (currentBatch.status !== 'CUTTING_DONE') throw new Error('Hanya batch Cutting Selesai yang bisa disinkronkan');
    if (currentBatch.dari_potongan) throw new Error('Batch ini bukan batch cutting original');
    if (currentBatch.stok_potongan_synced) return;

    const currentDetailBerhasil = hitungDetailBerhasil(currentBatch);
    const stokSnapshots = await Promise.all(
      currentDetailBerhasil.map(async (item) => {
        const stokRef = stokRefs.get(item.ukuran);
        if (!stokRef) throw new Error('Data batch berubah, muat ulang lalu coba lagi');
        const stokSnap = await transaction.get(stokRef);
        return { item, stokRef, stokSnap };
      })
    );

    for (const { item, stokRef, stokSnap } of stokSnapshots) {
      const lot = buildSumberCutting(currentBatch, item.ukuran, item.jumlah_pcs);

      if (!stokSnap.exists()) {
        transaction.set(stokRef, {
          model_id: currentBatch.model_id,
          nama_model: currentBatch.nama_model,
          ...(currentBatch.nama_warna ? { nama_warna: currentBatch.nama_warna } : {}),
          ...(currentBatch.kode_hex_warna ? { kode_hex_warna: currentBatch.kode_hex_warna } : {}),
          ukuran: item.ukuran,
          stok_tersedia: item.jumlah_pcs,
          total_masuk: item.jumlah_pcs,
          total_terpakai: 0,
          sumber_cutting: [lot],
          updatedAt: serverTimestamp(),
        });
        continue;
      }

      const stok = stokSnap.data() as { stok_tersedia: number; total_masuk: number; sumber_cutting?: SumberCutting[] };
      transaction.update(stokRef, {
        stok_tersedia: stok.stok_tersedia + item.jumlah_pcs,
        total_masuk: stok.total_masuk + item.jumlah_pcs,
        ...(currentBatch.nama_warna ? { nama_warna: currentBatch.nama_warna } : {}),
        ...(currentBatch.kode_hex_warna ? { kode_hex_warna: currentBatch.kode_hex_warna } : {}),
        sumber_cutting: appendSumberCuttingLot(stok.sumber_cutting, lot),
        updatedAt: serverTimestamp(),
      });
    }

    transaction.update(batchRef, {
      stok_potongan_synced: true,
      updatedAt: serverTimestamp(),
    });
  });
}

function buildStokHijabDocId(modelId: string, warnaId?: string, namaWarna?: string): string {
  const warna = warnaId || (namaWarna ? warnaDocKey(namaWarna) : 'tanpa_warna');
  return `${modelId}__${warna}`;
}

async function completeBatchHijabProduksi(
  batchId: string,
  updatedByUid: string,
  updatedByNama: string,
  riwayat: Omit<RiwayatProses, 'status_ke' | 'updated_by_uid' | 'updated_by_nama' | 'timestamp'>,
  steamWorker?: PenugasanWorker,
): Promise<void> {
  const batch = await getBatchById(batchId);
  if (!batch?.model_hijab_id) throw new Error('Batch hijab tidak memiliki model hijab');

  const batchRef = doc(db, COL, batchId);
  const modelRef = doc(db, 'model_hijab', batch.model_hijab_id);
  const stokRef = doc(
    db,
    'stok_hijab',
    batch.stok_hijab_id || buildStokHijabDocId(batch.model_hijab_id, batch.warna_id, batch.nama_warna),
  );
  const riwayatBatchRef = doc(collection(db, COL, batchId, 'riwayat_proses'));
  const riwayatStokRef = doc(collection(db, 'stok_hijab', stokRef.id, 'riwayat'));

  await runTransaction(db, async (transaction) => {
    const [batchSnap, stokSnap, modelSnap] = await Promise.all([
      transaction.get(batchRef),
      transaction.get(stokRef),
      transaction.get(modelRef),
    ]);
    if (!batchSnap.exists()) throw new Error('Batch tidak ditemukan');

    const currentBatch = normalizeBatchSnapshot(batchSnap.id, batchSnap.data());
    if (currentBatch.jenis_produk !== 'hijab') {
      throw new Error('Batch ini bukan batch hijab');
    }
    if (currentBatch.status === 'COMPLETED') {
      throw new Error('Batch sudah diselesaikan oleh pengguna lain');
    }
    if (
      currentBatch.status !== 'JAHIT_DONE' &&
      currentBatch.status !== 'JAHIT_IN_PROGRESS' &&
      currentBatch.status !== 'STEAM_DONE' &&
      currentBatch.status !== 'STEAM_IN_PROGRESS'
    ) {
      throw new Error('Status batch sudah berubah, muat ulang halaman lalu coba lagi');
    }

    const stokSebelum = stokSnap.exists()
      ? Number((stokSnap.data() as { stok_tersedia?: number }).stok_tersedia) || 0
      : 0;
    const hargaProduksi = Math.max(
      0,
      Number(
        currentBatch.harga_produksi_per_pcs ??
          (modelSnap.data() as { harga_produksi?: number } | undefined)?.harga_produksi,
      ) || 0,
    );
    const jumlahMasuk = Math.max(0, Math.floor(Number(riwayat.pcs_berhasil) || 0));
    const stokSesudah = stokSebelum + jumlahMasuk;

    transaction.update(batchRef, {
      status: 'COMPLETED' as StatusBatch,
      pcs_saat_ini: jumlahMasuk,
      ...(steamWorker ? { 'penugasan.steam': steamWorker } : {}),
      updatedAt: serverTimestamp(),
    });
    transaction.set(riwayatBatchRef, {
      ...riwayat,
      tipe: 'status_update',
      status_dari: currentBatch.status,
      status_ke: 'COMPLETED' as StatusBatch,
      updated_by_uid: updatedByUid,
      updated_by_nama: updatedByNama,
      timestamp: serverTimestamp(),
    });

    const stockPayload = {
      model_hijab_id: currentBatch.model_hijab_id,
      nama_hijab: currentBatch.nama_model,
      ...(currentBatch.warna_id ? { warna_id: currentBatch.warna_id } : {}),
      ...(currentBatch.nama_warna ? { nama_warna: currentBatch.nama_warna } : {}),
      ...(currentBatch.kode_hex_warna ? { kode_hex_warna: currentBatch.kode_hex_warna } : {}),
      satuan: 'pcs' as const,
      stok_tersedia: stokSesudah,
      total_masuk: (Number(stokSnap.data()?.total_masuk) || 0) + jumlahMasuk,
      total_keluar: Number(stokSnap.data()?.total_keluar) || 0,
      ...(hargaProduksi > 0 ? { harga_per_unit: hargaProduksi } : {}),
      updatedAt: serverTimestamp(),
    };
    if (!stokSnap.exists()) transaction.set(stokRef, stockPayload);
    else transaction.update(stokRef, stockPayload);

    const pcsReject = Math.max(0, Math.floor(Number(riwayat.pcs_reject) || 0));
    if (pcsReject > 0) {
      createRejectItemsInTransaction(transaction, {
        batchId,
        modelId: currentBatch.model_id,
        namaModel: currentBatch.nama_model,
        namaWarna: currentBatch.nama_warna,
        kodeHexWarna: currentBatch.kode_hex_warna,
        asalProses: currentBatch.status,
        detailReject: [{ ukuran: '' as DetailUkuran['ukuran'], jumlah_pcs: pcsReject }],
        hijab: {
          model_hijab_id: currentBatch.model_hijab_id!,
          stok_hijab_id: stokRef.id,
          ...(currentBatch.warna_id ? { warna_id: currentBatch.warna_id } : {}),
        },
        uid: updatedByUid,
        nama: updatedByNama,
        attribusi: resolveRejectAttribusi(currentBatch, currentBatch.status),
      });
    }

    transaction.set(riwayatStokRef, {
      tipe: 'hasil_produksi',
      jumlah: jumlahMasuk,
      stok_sebelum: stokSebelum,
      stok_sesudah: stokSesudah,
      batch_id: batchId,
      catatan: `Hasil produksi batch hijab ${currentBatch.nama_model}`,
      timestamp: serverTimestamp(),
    });
  });
}

// Catat sebagian hasil Steam pada batch yang sama. Hasil langsung masuk stok,
// sedangkan sisa pcs tetap berada di STEAM_IN_PROGRESS untuk petugas berikutnya.
export async function recordSteamPartialProgress(
  batchId: string,
  updatedByUid: string,
  updatedByNama: string,
  riwayat: Omit<RiwayatProses, 'status_ke' | 'updated_by_uid' | 'updated_by_nama' | 'timestamp'>,
  detailBerhasil?: DetailUkuran[],
  steamWorker?: PenugasanWorker,
): Promise<void> {
  riwayat = {
    ...riwayat,
    ...(detailBerhasil ? { detail_ukuran: normalizeDetailUkuran(detailBerhasil) } : {}),
    ...(riwayat.detail_reject ? { detail_reject: normalizeDetailUkuran(riwayat.detail_reject) } : {}),
  };

  const batch = await getBatchById(batchId);
  if (!batch) throw new Error('Batch tidak ditemukan');
  if (batch.status !== 'STEAM_IN_PROGRESS') {
    throw new Error('Setor parsial Steam hanya bisa dilakukan saat batch sedang Steam');
  }
  if (batch.jenis_produk === 'hijab' && !batch.model_hijab_id) {
    throw new Error('Batch hijab tidak memiliki model hijab');
  }

  const pcsBerhasil = Math.max(0, Math.floor(Number(riwayat.pcs_berhasil) || 0));
  const pcsReject = Math.max(0, Math.floor(Number(riwayat.pcs_reject) || 0));
  const totalSetor = pcsBerhasil + pcsReject;
  const sisaSebelum = batch.jenis_produk === 'hijab'
    ? Math.max(0, Math.floor(batch.pcs_saat_ini ?? batch.total_pcs))
    : totalDetailUkuran(batch.detail_ukuran);

  if (pcsBerhasil <= 0) throw new Error('PCS berhasil harus lebih dari 0');
  if (totalSetor <= 0 || totalSetor >= sisaSebelum) {
    throw new Error('Untuk setoran terakhir, gunakan tombol Selesaikan Steam');
  }

  const successDetail = batch.jenis_produk === 'hijab'
    ? []
    : normalizeDetailUkuran(detailBerhasil ?? []);
  const rejectDetail = batch.jenis_produk === 'hijab'
    ? []
    : normalizeDetailUkuran(riwayat.detail_reject ?? inferRejectDetail(batch, pcsReject, successDetail));

  if (batch.jenis_produk !== 'hijab') {
    if (totalDetailUkuran(successDetail) !== pcsBerhasil) {
      throw new Error('Rincian ukuran hasil Steam tidak sesuai dengan total pcs berhasil');
    }
    if (totalDetailUkuran(rejectDetail) !== pcsReject) {
      throw new Error('Rincian ukuran reject tidak sesuai dengan total pcs reject');
    }
  }

  const stokBarangJadiRefs = new Map<string, ReturnType<typeof doc>>();
  for (const item of successDetail) {
    const q = batch.nama_warna
      ? query(
          collection(db, 'stok_barang_jadi'),
          where('model_id', '==', batch.model_id),
          where('ukuran', 'in', ukuranAliases(item.ukuran)),
          where('nama_warna', '==', batch.nama_warna),
        )
      : query(
          collection(db, 'stok_barang_jadi'),
          where('model_id', '==', batch.model_id),
          where('ukuran', 'in', ukuranAliases(item.ukuran)),
        );
    const snap = await getDocs(q);
    const ref = snap.empty
      ? doc(db, 'stok_barang_jadi', buildStokBarangJadiDocId(batch.model_id, item.ukuran, batch.nama_warna))
      : pilihDokumenStok(snap.docs).ref;
    stokBarangJadiRefs.set(item.ukuran, ref);
  }

  const stokHijabRef = batch.jenis_produk === 'hijab'
    ? doc(
        db,
        'stok_hijab',
        batch.stok_hijab_id || buildStokHijabDocId(batch.model_hijab_id || batch.model_id, batch.warna_id, batch.nama_warna),
      )
    : null;
  const modelHijabRef = batch.jenis_produk === 'hijab' && batch.model_hijab_id
    ? doc(db, 'model_hijab', batch.model_hijab_id)
    : null;
  const batchRef = doc(db, COL, batchId);
  const riwayatRef = doc(collection(db, COL, batchId, 'riwayat_proses'));

  await runTransaction(db, async (transaction) => {
    const batchSnap = await transaction.get(batchRef);
    if (!batchSnap.exists()) throw new Error('Batch tidak ditemukan');
    const currentBatch = normalizeBatchSnapshot(batchSnap.id, batchSnap.data());
    if (currentBatch.status !== 'STEAM_IN_PROGRESS') {
      throw new Error('Status batch sudah berubah, muat ulang halaman lalu coba lagi');
    }

    const liveSisa = currentBatch.jenis_produk === 'hijab'
      ? Math.max(0, Math.floor(currentBatch.pcs_saat_ini ?? currentBatch.total_pcs))
      : totalDetailUkuran(currentBatch.detail_ukuran);
    if (totalSetor >= liveSisa) {
      throw new Error('Sisa batch berubah. Gunakan Selesaikan Steam untuk setoran terakhir');
    }

    const currentSuccessBySize = new Map(successDetail.map((item) => [canonicalUkuran(item.ukuran), item.jumlah_pcs]));
    const currentRejectBySize = new Map(rejectDetail.map((item) => [canonicalUkuran(item.ukuran), item.jumlah_pcs]));
    const remainingDetail = currentBatch.detail_ukuran
      .map((item) => ({
        ukuran: canonicalUkuran(item.ukuran),
        jumlah_pcs: item.jumlah_pcs - (currentSuccessBySize.get(canonicalUkuran(item.ukuran)) ?? 0) - (currentRejectBySize.get(canonicalUkuran(item.ukuran)) ?? 0),
      }))
      .filter((item) => item.jumlah_pcs > 0);

    if (currentBatch.jenis_produk !== 'hijab') {
      for (const item of currentBatch.detail_ukuran) {
        const ukuran = canonicalUkuran(item.ukuran);
        const used = (currentSuccessBySize.get(ukuran) ?? 0) + (currentRejectBySize.get(ukuran) ?? 0);
        if (used < 0 || used > item.jumlah_pcs) {
          throw new Error(`Jumlah ukuran ${ukuran} melebihi sisa pekerjaan`);
        }
      }
    }

    // Semua dokumen yang dibaca transaksi harus diambil sebelum ada write.
    const hijabStockReads = currentBatch.jenis_produk === 'hijab' && stokHijabRef && modelHijabRef
      ? await Promise.all([
          transaction.get(stokHijabRef),
          transaction.get(modelHijabRef),
        ])
      : null;
    const bajuStockReads = currentBatch.jenis_produk !== 'hijab'
      ? await Promise.all(
          successDetail.map(async (item) => {
            const stokRef = stokBarangJadiRefs.get(canonicalUkuran(item.ukuran));
            if (!stokRef) return null;
            return { item, stokRef, stokSnap: await transaction.get(stokRef) };
          }),
        )
      : [];

    const history = {
      ...riwayat,
      ...(currentBatch.jenis_produk === 'hijab' ? {} : { detail_ukuran: successDetail, detail_reject: rejectDetail }),
      tipe: 'setor_proses' as const,
      status_dari: currentBatch.status,
      status_ke: currentBatch.status,
      updated_by_uid: updatedByUid,
      updated_by_nama: updatedByNama,
      ...(pcsReject > 0 && currentBatch.jenis_produk !== 'hijab'
        ? { reject_attribusi: resolveRejectAttribusi(currentBatch, currentBatch.status) }
        : {}),
      timestamp: serverTimestamp(),
    };

    transaction.update(batchRef, {
      ...(currentBatch.jenis_produk === 'hijab'
        ? { pcs_saat_ini: liveSisa - totalSetor }
        : { detail_ukuran: remainingDetail, pcs_saat_ini: liveSisa - totalSetor }),
      ...(steamWorker ? { 'penugasan.steam': steamWorker } : {}),
      updatedAt: serverTimestamp(),
    });
    transaction.set(riwayatRef, history);

    if (currentBatch.jenis_produk === 'hijab' && stokHijabRef && modelHijabRef) {
      const [stokSnap, modelSnap] = hijabStockReads ?? [];
      if (!stokSnap || !modelSnap) {
        throw new Error('Referensi stok hijab tidak ditemukan');
      }
      const stokSebelum = stokSnap.exists()
        ? Number((stokSnap.data() as { stok_tersedia?: number }).stok_tersedia) || 0
        : 0;
      const hargaProduksi = Math.max(
        0,
        Number(
          currentBatch.harga_produksi_per_pcs ??
            (modelSnap.data() as { harga_produksi?: number } | undefined)?.harga_produksi,
        ) || 0,
      );
      const stokSesudah = stokSebelum + pcsBerhasil;
      const stokPayload = {
        model_hijab_id: currentBatch.model_hijab_id,
        nama_hijab: currentBatch.nama_model,
        ...(currentBatch.warna_id ? { warna_id: currentBatch.warna_id } : {}),
        ...(currentBatch.nama_warna ? { nama_warna: currentBatch.nama_warna } : {}),
        ...(currentBatch.kode_hex_warna ? { kode_hex_warna: currentBatch.kode_hex_warna } : {}),
        satuan: 'pcs' as const,
        stok_tersedia: stokSesudah,
        total_masuk: (Number(stokSnap.data()?.total_masuk) || 0) + pcsBerhasil,
        total_keluar: Number(stokSnap.data()?.total_keluar) || 0,
        ...(hargaProduksi > 0 ? { harga_per_unit: hargaProduksi } : {}),
        updatedAt: serverTimestamp(),
      };
      if (!stokSnap.exists()) transaction.set(stokHijabRef, stokPayload);
      else transaction.update(stokHijabRef, stokPayload);

      transaction.set(doc(collection(db, 'stok_hijab', stokHijabRef.id, 'riwayat')), {
        tipe: 'hasil_produksi',
        jumlah: pcsBerhasil,
        stok_sebelum: stokSebelum,
        stok_sesudah: stokSesudah,
        batch_id: batchId,
        catatan: `Hasil Steam parsial batch hijab ${currentBatch.nama_model}`,
        timestamp: serverTimestamp(),
      });
    }

    if (currentBatch.jenis_produk !== 'hijab') {
      const penugasan = {
        ...(currentBatch.penugasan ?? {}),
        ...(steamWorker ? { steam: steamWorker } : {}),
      };

      for (const entry of bajuStockReads) {
        if (!entry) continue;
        const { item, stokRef, stokSnap } = entry;
        const stokSebelum = stokSnap.exists()
          ? Number((stokSnap.data() as { stok_tersedia?: number }).stok_tersedia) || 0
          : 0;
        const stokSesudah = stokSebelum + item.jumlah_pcs;
        const lots = lotProduksi(
          currentBatch,
          item.ukuran,
          item.jumlah_pcs,
          currentBatch.detail_ukuran.find((du) => du.ukuran === item.ukuran)?.jumlah_pcs ?? 0,
          penugasan,
        );
        if (!stokSnap.exists()) {
          transaction.set(stokRef, {
            model_id: currentBatch.model_id,
            nama_model: currentBatch.nama_model,
            ...(currentBatch.nama_warna ? { nama_warna: currentBatch.nama_warna } : {}),
            ...(currentBatch.kode_hex_warna ? { kode_hex_warna: currentBatch.kode_hex_warna } : {}),
            ukuran: item.ukuran,
            stok_tersedia: stokSesudah,
            total_masuk: item.jumlah_pcs,
            total_keluar: 0,
            sumber_produksi: lots,
            updatedAt: serverTimestamp(),
          });
        } else {
          const stok = stokSnap.data() as { stok_tersedia?: number; total_masuk?: number; sumber_produksi?: SumberProduksi[] };
          transaction.update(stokRef, {
            stok_tersedia: stokSesudah,
            total_masuk: (Number(stok.total_masuk) || 0) + item.jumlah_pcs,
            sumber_produksi: lots.reduce(appendSumberProduksiLot, stok.sumber_produksi ?? []),
            ...(currentBatch.nama_warna ? { nama_warna: currentBatch.nama_warna } : {}),
            ...(currentBatch.kode_hex_warna ? { kode_hex_warna: currentBatch.kode_hex_warna } : {}),
            updatedAt: serverTimestamp(),
          });
        }
        transaction.set(doc(collection(db, 'riwayat_barang_jadi')), {
          model_id: currentBatch.model_id,
          nama_model: currentBatch.nama_model,
          ...(currentBatch.nama_warna ? { nama_warna: currentBatch.nama_warna } : {}),
          ...(currentBatch.kode_hex_warna ? { kode_hex_warna: currentBatch.kode_hex_warna } : {}),
          ukuran: item.ukuran,
          tipe: 'masuk_produksi',
          jumlah: item.jumlah_pcs,
          stok_sebelum: stokSebelum,
          stok_sesudah: stokSesudah,
          catatan: 'Hasil Steam parsial',
          batch_id: batchId,
          dicatat_oleh_uid: updatedByUid,
          dicatat_oleh_nama: updatedByNama,
          timestamp: serverTimestamp(),
        });
      }

      if (rejectDetail.length > 0) {
        createRejectItemsInTransaction(transaction, {
          batchId,
          modelId: currentBatch.model_id,
          namaModel: currentBatch.nama_model,
          namaWarna: currentBatch.nama_warna,
          kodeHexWarna: currentBatch.kode_hex_warna,
          asalProses: currentBatch.status,
          detailReject: rejectDetail,
          uid: updatedByUid,
          nama: updatedByNama,
          attribusi: resolveRejectAttribusi(currentBatch, currentBatch.status),
        });
      }
    }
  });
}

// Selesaikan batch + tambah stok barang jadi dalam satu transaction.
// Batch baru selesai langsung dari Jahit; status Steam lama tetap diterima
// agar riwayat batch sebelum perubahan ini tetap bisa dipulihkan.
export async function completeBatchProduksi(
  batchId: string,
  updatedByUid: string,
  updatedByNama: string,
  riwayat: Omit<RiwayatProses, 'status_ke' | 'updated_by_uid' | 'updated_by_nama' | 'timestamp'>,
  newDetailUkuran?: DetailUkuran[],
  steamWorker?: PenugasanWorker,
): Promise<void> {
  riwayat = {
    ...riwayat,
    ...(riwayat.detail_ukuran ? { detail_ukuran: normalizeDetailUkuran(riwayat.detail_ukuran) } : {}),
    ...(riwayat.detail_reject ? { detail_reject: normalizeDetailUkuran(riwayat.detail_reject) } : {}),
  };
  newDetailUkuran = newDetailUkuran ? normalizeDetailUkuran(newDetailUkuran) : newDetailUkuran;
  const batch = await getBatchById(batchId);
  if (!batch) throw new Error('Batch tidak ditemukan');
  if (
    batch.status !== 'JAHIT_DONE' &&
    batch.status !== 'JAHIT_IN_PROGRESS' &&
    batch.status !== 'STEAM_DONE' &&
    batch.status !== 'STEAM_IN_PROGRESS'
  ) {
    throw new Error('Batch hanya bisa diselesaikan dari status Jahit atau Steam lama');
  }
  if (riwayat.pcs_berhasil <= 0) {
    throw new Error('PCS berhasil harus lebih dari 0 untuk menyelesaikan batch');
  }
  if ((riwayat.pcs_reject ?? 0) > 0 && (!riwayat.detail_reject || riwayat.detail_reject.length === 0)) {
    const inferredReject = inferRejectDetail(batch, riwayat.pcs_reject, newDetailUkuran);
    if (inferredReject.length > 0) {
      riwayat = { ...riwayat, detail_reject: inferredReject };
    }
  }
  if (batch.jenis_produk === 'hijab') {
    await completeBatchHijabProduksi(batchId, updatedByUid, updatedByNama, riwayat, steamWorker);
    return;
  }

  // Gunakan newDetailUkuran jika disertakan (hasil aktual per ukuran dari form),
  // jika tidak, gunakan detail_ukuran yang tersimpan di batch.
  // Jika sum == pcs_berhasil → gunakan langsung; jika tidak → hitung proporsional.
  const sourceDetail = (newDetailUkuran && newDetailUkuran.length > 0) ? newDetailUkuran : batch.detail_ukuran;
  const sumDetail = sourceDetail.reduce((s, du) => s + du.jumlah_pcs, 0);
  let detailBerhasil: DetailUkuran[];
  if (sumDetail === riwayat.pcs_berhasil) {
    detailBerhasil = sourceDetail.filter((du) => du.jumlah_pcs > 0);
  } else {
    const ratio = riwayat.pcs_berhasil / batch.total_pcs;
    let sisa = riwayat.pcs_berhasil;
    detailBerhasil = sourceDetail
      .map((du, idx) => {
        const isLast = idx === sourceDetail.length - 1;
        const jumlah = isLast ? sisa : Math.floor(du.jumlah_pcs * ratio);
        sisa -= jumlah;
        return { ukuran: du.ukuran, jumlah_pcs: Math.max(0, jumlah) };
      })
      .filter((du) => du.jumlah_pcs > 0);
  }

  const stokBarangJadiRefs = new Map<string, ReturnType<typeof doc>>();
  for (const item of detailBerhasil) {
    const q = batch.nama_warna
      ? query(collection(db, 'stok_barang_jadi'), where('model_id', '==', batch.model_id), where('ukuran', 'in', ukuranAliases(item.ukuran)), where('nama_warna', '==', batch.nama_warna))
      : query(collection(db, 'stok_barang_jadi'), where('model_id', '==', batch.model_id), where('ukuran', 'in', ukuranAliases(item.ukuran)));
    const snap = await getDocs(q);
    const ref = snap.empty
      ? doc(db, 'stok_barang_jadi', buildStokBarangJadiDocId(batch.model_id, item.ukuran, batch.nama_warna))
      : pilihDokumenStok(snap.docs).ref;
    stokBarangJadiRefs.set(item.ukuran, ref);
  }

  const batchRef = doc(db, COL, batchId);
  const riwayatRef = doc(collection(db, COL, batchId, 'riwayat_proses'));

  await runTransaction(db, async (transaction) => {
    const batchSnap = await transaction.get(batchRef);
    if (!batchSnap.exists()) throw new Error('Batch tidak ditemukan');

    const currentBatch = normalizeBatchSnapshot(batchSnap.id, batchSnap.data());
    if (currentBatch.status === 'COMPLETED') {
      throw new Error('Batch sudah diselesaikan oleh pengguna lain');
    }
    if (
      currentBatch.status !== 'JAHIT_DONE' &&
      currentBatch.status !== 'JAHIT_IN_PROGRESS' &&
      currentBatch.status !== 'STEAM_DONE' &&
      currentBatch.status !== 'STEAM_IN_PROGRESS'
    ) {
      throw new Error('Status batch sudah berubah, muat ulang halaman lalu coba lagi');
    }

    const stokSnapshots = await Promise.all(
      detailBerhasil.map(async (item) => {
        const stokRef = stokBarangJadiRefs.get(item.ukuran);
        if (!stokRef) return null;

        const stokSnap = await transaction.get(stokRef);
        return { item, stokRef, stokSnap };
      })
    );

    transaction.update(batchRef, {
      status: 'COMPLETED' as StatusBatch,
      pcs_saat_ini: riwayat.pcs_berhasil,
      kode_batch: kodeBatch(currentBatch),
      detail_ukuran: detailBerhasil,
      ...(steamWorker ? { 'penugasan.steam': steamWorker } : {}),
      updatedAt: serverTimestamp(),
    });

    const rejectAttribusi = riwayat.detail_reject && riwayat.detail_reject.length > 0
      ? resolveRejectAttribusi(currentBatch, currentBatch.status)
      : undefined;

    transaction.set(riwayatRef, {
      ...riwayat,
      tipe: 'status_update',
      status_dari: currentBatch.status,
      status_ke: 'COMPLETED' as StatusBatch,
      updated_by_uid: updatedByUid,
      updated_by_nama: updatedByNama,
      ...(rejectAttribusi ? { reject_attribusi: rejectAttribusi } : {}),
      timestamp: serverTimestamp(),
    });

    for (const entry of stokSnapshots) {
      if (!entry) continue;
      const { item, stokRef, stokSnap } = entry;

      const stokSebelum = stokSnap.exists()
        ? (stokSnap.data() as { stok_tersedia: number }).stok_tersedia
        : 0;
      const stokSesudah = stokSebelum + item.jumlah_pcs;

      // Lot produksi untuk ukuran ini — dipakai FIFO nanti saat barang keluar
      // supaya laporan bisa menampilkan siapa cutting/jahit/steam-nya.
      const lots = lotProduksi(
        currentBatch,
        item.ukuran,
        item.jumlah_pcs,
        currentBatch.detail_ukuran.find((du) => du.ukuran === item.ukuran)?.jumlah_pcs ?? item.jumlah_pcs,
        { ...(currentBatch.penugasan ?? {}), ...(steamWorker ? { steam: steamWorker } : {}) },
      );

      if (!stokSnap.exists()) {
        transaction.set(stokRef, {
          model_id: currentBatch.model_id,
          nama_model: currentBatch.nama_model,
          ...(currentBatch.nama_warna ? { nama_warna: currentBatch.nama_warna } : {}),
          ...(currentBatch.kode_hex_warna ? { kode_hex_warna: currentBatch.kode_hex_warna } : {}),
          ukuran: item.ukuran,
          stok_tersedia: stokSesudah,
          total_masuk: item.jumlah_pcs,
          total_keluar: 0,
          sumber_produksi: lots,
          updatedAt: serverTimestamp(),
        });
      } else {
        const stok = stokSnap.data() as { stok_tersedia: number; total_masuk: number; sumber_produksi?: SumberProduksi[] };
        transaction.update(stokRef, {
          stok_tersedia: stokSesudah,
          total_masuk: stok.total_masuk + item.jumlah_pcs,
          sumber_produksi: lots.reduce(appendSumberProduksiLot, stok.sumber_produksi ?? []),
          ...(currentBatch.nama_warna ? { nama_warna: currentBatch.nama_warna } : {}),
          ...(currentBatch.kode_hex_warna ? { kode_hex_warna: currentBatch.kode_hex_warna } : {}),
          updatedAt: serverTimestamp(),
        });
      }

      // Tulis riwayat masuk dari produksi
      const riwayatBarangJadiRef = doc(collection(db, 'riwayat_barang_jadi'));
      transaction.set(riwayatBarangJadiRef, {
        model_id: currentBatch.model_id,
        nama_model: currentBatch.nama_model,
        ...(currentBatch.nama_warna ? { nama_warna: currentBatch.nama_warna } : {}),
        ...(currentBatch.kode_hex_warna ? { kode_hex_warna: currentBatch.kode_hex_warna } : {}),
        ukuran: item.ukuran,
        tipe: 'masuk_produksi',
        jumlah: item.jumlah_pcs,
        stok_sebelum: stokSebelum,
        stok_sesudah: stokSesudah,
        catatan: `Batch produksi selesai`,
        batch_id: batchId,
        dicatat_oleh_uid: updatedByUid,
        dicatat_oleh_nama: updatedByNama,
        timestamp: serverTimestamp(),
      });
    }

    if (riwayat.detail_reject && riwayat.detail_reject.length > 0) {
      createRejectItemsInTransaction(transaction, {
        batchId,
        modelId: currentBatch.model_id,
        namaModel: currentBatch.nama_model,
        namaWarna: currentBatch.nama_warna,
        kodeHexWarna: currentBatch.kode_hex_warna,
        asalProses: currentBatch.status,
        detailReject: riwayat.detail_reject,
        uid: updatedByUid,
        nama: updatedByNama,
        attribusi: rejectAttribusi,
      });
    }
  });
}

// Ambil riwayat proses sebuah batch
export async function getRiwayatBatch(batchId: string): Promise<RiwayatProses[]> {
  // Riwayat satu batch biasanya kecil. Ambil subcollection langsung lalu urutkan
  // di client supaya halaman detail tidak bergantung pada index Firestore global.
  const snap = await getDocs(collection(db, COL, batchId, 'riwayat_proses'));
  return snap.docs
    .map((d) => normalizeRiwayatSnapshot(d.id, d.data()))
    .sort((a, b) => (a.timestamp?.toMillis?.() ?? 0) - (b.timestamp?.toMillis?.() ?? 0));
}

export async function getRiwayatBatchPage(
  batchId: string,
  cursor: FirestoreCursor,
  pageSize = 25,
): Promise<CursorPage<RiwayatProses>> {
  return getCursorPage(
    query(
      collection(db, COL, batchId, 'riwayat_proses'),
      orderBy('timestamp', 'asc'),
    ),
    cursor,
    (d) => normalizeRiwayatSnapshot(d.id, d.data()),
    pageSize,
  );
}

// Hapus batch produksi + kembalikan stok kain
// Hanya boleh untuk batch yang belum COMPLETED
export async function deleteBatchProduksi(batchId: string): Promise<void> {
  const batchRef = doc(db, COL, batchId);

  // Batch dari stok potongan yang belum selesai dijahit: sisa potongannya
  // dikembalikan ke stok. Dokumen stok dicari dulu (query tidak bisa di dalam transaksi).
  const batchAwal = await getBatchById(batchId);
  const potonganRefs = new Map<string, ReturnType<typeof doc>>();
  const belumDijahit = (status?: StatusBatch) => status === 'CUTTING_DONE' || status === 'JAHIT_IN_PROGRESS';
  const kembalikanPotongan = Boolean(batchAwal?.dari_potongan) && belumDijahit(batchAwal?.status);
  // Hijab tidak punya ukuran: satu dokumen stok per model+warna, dikunci dengan ''.
  const hijabId = batchAwal?.jenis_produk === 'hijab' ? batchAwal.model_hijab_id || batchAwal.model_id : null;
  if (batchAwal && kembalikanPotongan && hijabId) {
    const snap = await getDocs(query(collection(db, 'stok_potongan'), where('model_hijab_id', '==', hijabId)));
    const ada = snap.docs.find((item) => (item.data().nama_warna ?? '') === (batchAwal.nama_warna ?? ''));
    potonganRefs.set('', ada ? ada.ref : doc(db, 'stok_potongan', buildStokPotonganHijabDocId(hijabId, batchAwal.warna_id, batchAwal.nama_warna)));
  } else if (batchAwal && kembalikanPotongan) {
    for (const du of normalizeDetailUkuran(batchAwal.detail_ukuran)) {
      const q = batchAwal.nama_warna
        ? query(collection(db, 'stok_potongan'), where('model_id', '==', batchAwal.model_id), where('ukuran', 'in', ukuranAliases(du.ukuran)), where('nama_warna', '==', batchAwal.nama_warna))
        : query(collection(db, 'stok_potongan'), where('model_id', '==', batchAwal.model_id), where('ukuran', 'in', ukuranAliases(du.ukuran)));
      const snap = await getDocs(q);
      potonganRefs.set(
        du.ukuran,
        snap.empty
          ? doc(db, 'stok_potongan', buildStokPotonganDocId(batchAwal.model_id, du.ukuran, batchAwal.nama_warna))
          : pilihDokumenStok(snap.docs).ref,
      );
    }
  }

  await runTransaction(db, async (transaction) => {
    const batchSnap = await transaction.get(batchRef);
    if (!batchSnap.exists()) throw new Error('Batch tidak ditemukan');

    const batch = normalizeBatchSnapshot(batchSnap.id, batchSnap.data());
    if (batch.status === 'COMPLETED') {
      throw new Error('Batch yang sudah selesai tidak dapat dihapus');
    }
    // Kain tidak boleh kembali sementara hasil potongannya tetap ada di stok.
    if (batch.stok_potongan_synced) {
      throw new Error('Hasil cutting batch ini sudah masuk stok potongan, batch tidak dapat dihapus. Koreksi lewat menu Stok Potongan.');
    }

    // Kembalikan stok kain untuk batch yang sudah memakai kain, termasuk menunggu cutting.
    const shouldReturnKain = !batch.dari_potongan
      && (batch.stok_kain_dipotong || STATUSES_KAIN_SUDAH_DIPOTONG.has(batch.status));
    if (shouldReturnKain) {
      // Gabungkan per kain_id: kain ganda tidak boleh membaca stok yang sama dua kali.
      const kainSnapshots = await Promise.all(
        gabungkanKainDigunakan(batch.kain_digunakan).map(async (kain) => {
          const kainRef = doc(db, 'stok_kain', kain.kain_id);
          const kainSnap = await transaction.get(kainRef);
          return { kain, kainRef, kainSnap };
        })
      );

      for (const { kain, kainRef, kainSnap } of kainSnapshots) {
        if (!kainSnap.exists()) continue;

        const stok = kainSnap.data() as { stok_tersedia: number; stok_terpakai: number };
        transaction.update(kainRef, {
          stok_tersedia: bulatStok(stok.stok_tersedia + kain.jumlah_dipakai),
          stok_terpakai: Math.max(0, stok.stok_terpakai - kain.jumlah_dipakai),
          updatedAt: serverTimestamp(),
        });
        // Pengembalian kain harus tercatat di riwayat supaya saldo kain tetap bisa ditelusuri.
        transaction.set(doc(collection(db, 'stok_kain', kain.kain_id, 'riwayat')), {
          tipe: 'restock',
          jumlah: kain.jumlah_dipakai,
          stok_sebelum: stok.stok_tersedia,
          stok_sesudah: bulatStok(stok.stok_tersedia + kain.jumlah_dipakai),
          catatan: `Dikembalikan: batch ${batch.nama_model}${batch.nama_warna ? ` (${batch.nama_warna})` : ''} dibatalkan`,
          batch_id: batchId,
          model_id: batch.model_id,
          nama_model: batch.nama_model,
          ...(batch.nama_warna ? { nama_warna: batch.nama_warna } : {}),
          timestamp: serverTimestamp(),
        });
      }
    }

    if (batch.dari_potongan && belumDijahit(batch.status)) {
      const detail = hijabId
        ? [{ ukuran: '' as DetailUkuran['ukuran'], jumlah_pcs: totalBatchPcs(batch) }]
        : normalizeDetailUkuran(batch.detail_ukuran);
      const potonganSnaps = await Promise.all(
        detail.map(async (du) => {
          const stokRef = potonganRefs.get(du.ukuran);
          const stokSnap = stokRef ? await transaction.get(stokRef) : null;
          return { du, stokRef, stokSnap };
        }),
      );
      for (const { du, stokRef, stokSnap } of potonganSnaps) {
        if (!stokRef) continue;
        const lots = hijabId
          ? batch.sumber_cutting ?? []
          // Setelah setor parsial hanya lot bagian belakang yang masih di batch ini.
          : potongLot(batch.sumber_cutting, du.ukuran, du.jumlah_pcs, du.jumlah_pcs);
        if (stokSnap?.exists()) {
          const stok = stokSnap.data() as { stok_tersedia: number; total_terpakai?: number; sumber_cutting?: SumberCutting[] };
          transaction.update(stokRef, {
            stok_tersedia: stok.stok_tersedia + du.jumlah_pcs,
            total_terpakai: Math.max(0, (stok.total_terpakai ?? 0) - du.jumlah_pcs),
            sumber_cutting: [...(stok.sumber_cutting ?? []), ...lots],
            updatedAt: serverTimestamp(),
          });
        } else {
          transaction.set(stokRef, {
            model_id: batch.model_id,
            nama_model: batch.nama_model,
            ...(batch.nama_warna ? { nama_warna: batch.nama_warna } : {}),
            ...(batch.kode_hex_warna ? { kode_hex_warna: batch.kode_hex_warna } : {}),
            ...(hijabId
              ? { jenis_produk: 'hijab', model_hijab_id: hijabId, ...(batch.warna_id ? { warna_id: batch.warna_id } : {}) }
              : { ukuran: canonicalUkuran(du.ukuran) }),
            stok_tersedia: du.jumlah_pcs,
            total_masuk: du.jumlah_pcs,
            total_terpakai: 0,
            sumber_cutting: lots,
            updatedAt: serverTimestamp(),
          });
        }
      }
    }

    transaction.delete(batchRef);
  });

  // Hapus semua riwayat_proses di sub-koleksi (per 400 dokumen agar muat satu batch tulis)
  const riwayatSnap = await getDocs(collection(db, COL, batchId, 'riwayat_proses'));
  for (let i = 0; i < riwayatSnap.docs.length; i += 400) {
    const tulis = writeBatch(db);
    for (const d of riwayatSnap.docs.slice(i, i + 400)) tulis.delete(d.ref);
    await tulis.commit();
  }
}

// Edit kuantitas batch (naik/turun) + sesuaikan stok kain otomatis
export async function editKuantitasBatch(
  batchId: string,
  newDetailUkuran: DetailUkuran[],
  updatedByUid: string,
  updatedByNama: string,
  alasan?: string,
  newJumlahTarget?: number,
): Promise<void> {
  newDetailUkuran = normalizeDetailUkuran(newDetailUkuran);
  const batch = await getBatchById(batchId);
  if (!batch) throw new Error('Batch tidak ditemukan');
  if (batch.status === 'COMPLETED') throw new Error('Batch selesai tidak dapat diedit');
  // Mengubah angka di sini tidak menggeser stok potongan.
  if (batch.dari_potongan || batch.stok_potongan_synced) {
    throw new Error('Kuantitas batch ini sudah terikat stok potongan dan tidak dapat diedit');
  }

  const isHijab = batch.jenis_produk === 'hijab';
  const oldTotal = totalBatchPcs(batch);
  const newTotal = isHijab
    ? Math.max(0, Math.floor(Number(newJumlahTarget) || 0))
    : newDetailUkuran.reduce((s, du) => s + du.jumlah_pcs, 0);
  if (newTotal <= 0) throw new Error('Total pcs harus lebih dari 0');

  const newKainDigunakan = batch.kain_digunakan.map(kd => {
    // Proporsionalkan jumlah kain berdasarkan perubahan jumlah pcs
    const jumlahBaru = parseFloat((kd.jumlah_dipakai * (newTotal / oldTotal)).toFixed(2));
    return { ...kd, jumlah_dipakai: jumlahBaru };
  });

  const batchRef = doc(db, COL, batchId);
  const riwayatRef = doc(collection(db, COL, batchId, 'riwayat_proses'));

  await runTransaction(db, async (transaction) => {
    const batchSnap = await transaction.get(batchRef);
    if (!batchSnap.exists()) throw new Error('Batch tidak ditemukan');

    const currentBatch = normalizeBatchSnapshot(batchSnap.id, batchSnap.data());
    if (currentBatch.status === 'COMPLETED') throw new Error('Batch selesai tidak dapat diedit');

    // Sesuaikan stok kain jika kain sudah dipakai oleh batch ini.
    if (!currentBatch.dari_potongan && (currentBatch.stok_kain_dipotong || STATUSES_KAIN_SUDAH_DIPOTONG.has(currentBatch.status))) {
      const kainSnapshots = await Promise.all(
        currentBatch.kain_digunakan.map(async (kainDigunakan, i) => {
          const oldJumlah = parseFloat(kainDigunakan.jumlah_dipakai.toFixed(2));
          const selisih = parseFloat((oldJumlah - newKainDigunakan[i].jumlah_dipakai).toFixed(2));
          if (selisih === 0) return null;

          const kainRef = doc(db, 'stok_kain', kainDigunakan.kain_id);
          const kainSnap = await transaction.get(kainRef);
          return { i, selisih, kainRef, kainSnap };
        })
      );

      for (const entry of kainSnapshots) {
        if (!entry) continue;
        const { i, selisih, kainSnap } = entry;
        if (!kainSnap.exists()) throw new Error('Kain tidak ditemukan');

        const kain = kainSnap.data() as { nama_kain: string; stok_tersedia: number; stok_terpakai: number };
        if (selisih < 0 && kain.stok_tersedia < Math.abs(selisih)) {
          throw new Error(`Stok kain "${kain.nama_kain}" tidak mencukupi`);
        }
      }

      for (const entry of kainSnapshots) {
        if (!entry) continue;
        const { selisih, kainRef, kainSnap } = entry;
        const kain = kainSnap.data() as { stok_tersedia: number; stok_terpakai: number };
        transaction.update(kainRef, {
          stok_tersedia: selisih > 0
            ? kain.stok_tersedia + selisih
            : kain.stok_tersedia - Math.abs(selisih),
          stok_terpakai: selisih > 0
            ? Math.max(0, kain.stok_terpakai - selisih)
            : kain.stok_terpakai + Math.abs(selisih),
          updatedAt: serverTimestamp(),
        });
        if (selisih !== 0) {
          const stokBaru = selisih > 0 ? kain.stok_tersedia + selisih : kain.stok_tersedia - Math.abs(selisih);
          transaction.set(doc(collection(db, 'stok_kain', entry.kainRef.id, 'riwayat')), {
            tipe: selisih > 0 ? 'restock' : 'pemakaian_produksi',
            jumlah: Math.abs(selisih),
            stok_sebelum: kain.stok_tersedia,
            stok_sesudah: stokBaru,
            catatan: selisih > 0
              ? `Dikembalikan: jumlah batch ${currentBatch.nama_model} dikurangi`
              : `Tambahan kain: jumlah batch ${currentBatch.nama_model} dinaikkan`,
            batch_id: batchId,
            model_id: currentBatch.model_id,
            nama_model: currentBatch.nama_model,
            ...(currentBatch.nama_warna ? { nama_warna: currentBatch.nama_warna } : {}),
            timestamp: serverTimestamp(),
          });
        }
      }
    }

    transaction.update(batchRef, {
      detail_ukuran: isHijab ? [] : newDetailUkuran,
      ...(isHijab ? { jumlah_target: newTotal } : {}),
      total_pcs: newTotal,
      pcs_saat_ini: newTotal,
      kain_digunakan: newKainDigunakan,
      updatedAt: serverTimestamp(),
    });

    transaction.set(riwayatRef, {
      tipe: 'edit_kuantitas',
      status_dari: currentBatch.status,
      status_ke: currentBatch.status,
      updated_by_uid: updatedByUid,
      updated_by_nama: updatedByNama,
      pcs_berhasil: newTotal,
      pcs_reject: 0,
      catatan: alasan?.trim() || `Jumlah diubah dari ${oldTotal} menjadi ${newTotal} pcs`,
      timestamp: serverTimestamp(),
    });
  });
}

// Update penugasan worker tanpa mengubah status batch
export async function updatePenugasanBatch(
  batchId: string,
  penugasan: { cutting?: PenugasanWorker; jahit?: PenugasanWorker; steam?: PenugasanWorker }
): Promise<void> {
  await updateDoc(doc(db, COL, batchId), {
    penugasan,
    updatedAt: serverTimestamp(),
  });
}

// Ambil batch dalam rentang tanggal (berdasarkan createdAt)
export async function getBatchListByDateRange(from: Date, to: Date): Promise<BatchProduksi[]> {
  const q = query(
    collection(db, COL),
    where('createdAt', '>=', Timestamp.fromDate(from)),
    where('createdAt', '<=', Timestamp.fromDate(to)),
    orderBy('createdAt', 'desc')
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => normalizeBatchSnapshot(d.id, d.data()));
}

// Real-time listener semua batch aktif (untuk monitor produksi)
export function subscribeBatchAktif(callback: (data: BatchProduksi[]) => void): Unsubscribe {
  const statusAktif: StatusBatch[] = [
    'PENDING_KAIN', 'PENDING_CUTTING', 'CUTTING_IN_PROGRESS', 'CUTTING_DONE',
    'JAHIT_IN_PROGRESS', 'JAHIT_DONE',
    'STEAM_IN_PROGRESS', 'STEAM_DONE',
  ];
  const q = query(
    collection(db, COL),
    where('status', 'in', statusAktif),
    orderBy('createdAt', 'desc')
  );
  return onSnapshot(q, (snap) => {
    callback(snap.docs.map((d) => normalizeBatchSnapshot(d.id, d.data())));
  });
}
