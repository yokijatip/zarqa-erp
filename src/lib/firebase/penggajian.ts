// src/lib/firebase/penggajian.ts
//
// Sistem penggajian baru:
// - Karyawan punya tipe penggajian: harian, mingguan, bulanan, atau tahunan
// - Penggajian mingguan dihitung per pcs dari riwayat_proses
// - Tarif per pcs diinput saat akan cetak laporan
//
// Breakdown model per karyawan dikelompokkan per model dengan detail warna, ukuran, dan tanggal

import { collectionGroup, getDocs, getDoc, doc, collection, runTransaction, serverTimestamp, query, where, orderBy, Timestamp } from 'firebase/firestore';
import { tanggalLokal } from '$lib/utils';
import { bagiPcs, bukanPekerjaan, sisaBelumDibayar, tercakupPembayaran } from '$lib/gaji-tercakup';
import { pastikanPeriodeTerbuka } from './keuangan';
import { db } from './config';
import { liveDocs } from './live';
import { consumeSumberCuttingLots } from './batch-produksi';
import { getKaryawanList } from './karyawan';
import { getPekerjaanSteamPeriode } from './pekerjaan-steam';
import { getCursorPage, type FirestoreCursor, type CursorPage } from './pagination';
import { canonicalUkuran } from '$lib/types';
import type {
  RiwayatProses,
  StatusBatch,
  BatchProduksi,
  DivisiProduksi,
  PenggajianSumberLot,
  UserProfile,
  UserRole,
} from '$lib/types';

// Status yang menandai pcs "diterima/selesai" pada masing-masing divisi.
const STATUS_DIVISI: Partial<Record<StatusBatch, DivisiProduksi>> = {
  CUTTING_DONE: 'Cutting',
  JAHIT_DONE: 'Jahit',
  // Setoran parsial Steam tetap merupakan pekerjaan berbayar walau batch
  // belum berstatus COMPLETED.
  STEAM_IN_PROGRESS: 'Steam',
  STEAM_DONE: 'Steam',
};

const DIVISI_ROLE: Record<DivisiProduksi, UserRole> = {
  Cutting: 'kepala_cutting',
  Jahit: 'kepala_jahit',
  Steam: 'kepala_steam',
};

interface RiwayatEvent {
  batchId: string;
  divisi: DivisiProduksi;
  statusKe: StatusBatch;
  statusDari?: StatusBatch;
  uid: string;
  nama: string;
  pcsBerhasil: number;
  detailUkuran: Array<{ ukuran: string; jumlah_pcs: number }>;
  timestamp: Date | null;
  sumber?: 'proses' | 'reject_diperbaiki';
}

function tsToDate(ts: any): Date | null {
  if (!ts) return null;
  return ts.toDate ? ts.toDate() : new Date(ts);
}

function steamPayrollKey(event: RiwayatEvent): string {
  return `${event.batchId}::${event.uid}`;
}

function dedupeSteamFinalizationEvents(events: RiwayatEvent[]): RiwayatEvent[] {
  const steamDoneKeys = new Set(
    events
      .filter((event) => event.statusKe === 'STEAM_DONE' && event.divisi === 'Steam' && event.pcsBerhasil > 0)
      .map(steamPayrollKey)
  );

  return events.filter((event) => {
    // Resolusi reject adalah tambahan pcs yang memang harus dibayar,
    // bukan duplikasi dari event penyelesaian Steam.
    if (event.sumber === 'reject_diperbaiki') return true;
    if (event.statusKe !== 'COMPLETED' || event.divisi !== 'Steam') return true;
    return !steamDoneKeys.has(steamPayrollKey(event));
  });
}

// Reject yang selesai diperbaiki juga menjadi pekerjaan Steam berbayar. Ambil langsung dari log resolusi supaya
// data reject lama tetap ikut terhitung meskipun dibuat sebelum fitur ini ada.
async function getRejectRepairEvents(
  range: { start: Date; end: Date } | null,
): Promise<RiwayatEvent[]> {
  // Dua query utuh lewat listener: tidak ada lagi satu query per reject.
  const [rejectSnap, resolusiSemua] = await Promise.all([
    liveDocs(collection(db, 'reject_items')),
    liveDocs(collectionGroup(db, 'riwayat_resolusi')),
  ]);
  const events: RiwayatEvent[] = [];

  rejectSnap.docs.forEach((rejectDoc) => {
      const reject = rejectDoc.data() as {
        batch_id?: string;
        asal_proses?: StatusBatch;
        ukuran?: string;
        dicatat_oleh_uid?: string;
        dicatat_oleh_nama?: string;
      };

      if (!reject.batch_id || !reject.dicatat_oleh_uid) return;
      const asal = String(reject.asal_proses ?? '');
      const divisi: DivisiProduksi | null = asal.startsWith('STEAM') ? 'Steam' : asal.startsWith('JAHIT') ? 'Jahit' : null;
      if (!divisi) return;

      const resolusiDocs = resolusiSemua.docs.filter((d) => d.ref.parent.parent?.id === rejectDoc.id);
      for (const resolusiDoc of resolusiDocs) {
        const resolusi = resolusiDoc.data() as {
          aksi?: string;
          jumlah?: number;
          timestamp?: unknown;
        };
        if (resolusi.aksi !== 'diperbaiki') continue;

        const timestamp = tsToDate(resolusi.timestamp);
        if (range && (!timestamp || timestamp < range.start || timestamp > range.end)) continue;

        const jumlah = Math.max(0, Math.floor(Number(resolusi.jumlah) || 0));
        if (jumlah <= 0) continue;

        events.push({
          batchId: reject.batch_id,
          divisi,
          statusKe: 'COMPLETED',
          uid: reject.dicatat_oleh_uid,
          nama: reject.dicatat_oleh_nama ?? reject.dicatat_oleh_uid,
          pcsBerhasil: jumlah,
          detailUkuran: [{
            ukuran: canonicalUkuran(String(reject.ukuran ?? 'All Size')),
            jumlah_pcs: jumlah,
          }],
          timestamp,
          sumber: 'reject_diperbaiki',
        });
      }
  });

  return events;
}

// Ambil semua event riwayat_proses yang relevan untuk penggajian
async function getRiwayatEvents(range: { start: Date; end: Date } | null): Promise<RiwayatEvent[]> {
  const base = collectionGroup(db, 'riwayat_proses');
  const snap = await getDocs(
    range
      ? query(
          base,
          where('timestamp', '>=', Timestamp.fromDate(range.start)),
          where('timestamp', '<=', Timestamp.fromDate(range.end)),
          orderBy('timestamp', 'desc'),
        )
      : base,
  );
  const events: RiwayatEvent[] = [];

  snap.docs.forEach((d) => {
    const data = d.data() as RiwayatProses;
    if (bukanPekerjaan(data)) return;
    const statusKe = data.status_ke as StatusBatch;
    const divisi = statusKe === 'COMPLETED'
      ? data.status_dari === 'JAHIT_IN_PROGRESS'
        ? 'Jahit'
        : data.status_dari === 'STEAM_DONE' || data.status_dari === 'STEAM_IN_PROGRESS'
          ? 'Steam'
          : undefined
      : STATUS_DIVISI[statusKe];
    if (!divisi) return;

    const uid = data.updated_by_uid || data.updated_by_nama;
    if (!uid) return;

    const timestamp = tsToDate(data.timestamp);

    const batchId = d.ref.parent.parent?.id;
    if (!batchId) return;

    const rawDetailUkuran =
      data.detail_ukuran ||
      (data as any).ke_jahit_per_ukuran ||
      (data as any).ke_steam_per_ukuran ||
      (data as any).detail_berhasil ||
      [];

    events.push({
      batchId,
      divisi,
      statusKe,
      statusDari: data.status_dari as StatusBatch | undefined,
      uid,
      nama: data.updated_by_nama,
      pcsBerhasil: data.pcs_berhasil ?? 0,
      detailUkuran: Array.isArray(rawDetailUkuran)
        ? rawDetailUkuran.map((item) => ({
            ...item,
            ukuran: canonicalUkuran(String(item.ukuran ?? '')),
          }))
        : [],
      timestamp,
      sumber: 'proses',
    });
  });

  events.push(...await getRejectRepairEvents(range));
  const payrollEvents = dedupeSteamFinalizationEvents(events);
  if (!range) return payrollEvents;
  return payrollEvents.filter((event) => {
    if (!event.timestamp) return false;
    return event.timestamp >= range.start && event.timestamp <= range.end;
  });
}

async function getBatchMap(batchIds: string[]): Promise<Map<string, BatchProduksi>> {
  const uniqueIds = [...new Set(batchIds)];
  const map = new Map<string, BatchProduksi>();
  await Promise.all(
    uniqueIds.map(async (id) => {
      const snap = await getDoc(doc(db, 'batch_produksi', id));
      if (snap.exists()) {
        const data = snap.data() as BatchProduksi;
        map.set(id, {
          ...data,
          id: snap.id,
          detail_ukuran: (data.detail_ukuran ?? []).map((item) => ({
            ...item,
            ukuran: canonicalUkuran(String(item.ukuran ?? '')),
          })),
          sumber_cutting: (data.sumber_cutting ?? []).map((lot) => ({
            ...lot,
            ...(lot.ukuran ? { ukuran: canonicalUkuran(lot.ukuran) } : {}),
          })),
        });
      }
    })
  );
  return map;
}

// Cari lot-lot sumber cutting
function cariSumberCutting(batch: BatchProduksi, ukuran: string, qty: number): PenggajianSumberLot[] {
  const lotUkuran = (batch.sumber_cutting ?? []).filter((l) => canonicalUkuran(l.ukuran ?? '') === canonicalUkuran(ukuran));
  if (lotUkuran.length > 0) {
    const { consumed } = consumeSumberCuttingLots(lotUkuran, qty);
    return consumed.map((l) => ({
      batch_id: l.batch_id,
      nama_model: l.nama_model,
      nama_warna: l.nama_warna,
      ukuran,
      jumlah_pcs: l.jumlah_pcs ?? 0,
      nama_pekerja: l.penugasan?.cutting?.nama,
    }));
  }
  if (batch.penugasan?.cutting) {
    return [
      {
        batch_id: batch.id,
        nama_model: batch.nama_model,
        nama_warna: batch.nama_warna,
        ukuran,
        jumlah_pcs: qty,
        nama_pekerja: batch.penugasan.cutting.nama,
      },
    ];
  }
  return [];
}

function sumberJahitDariBatch(batch: BatchProduksi, ukuran: string, qty: number): PenggajianSumberLot[] {
  if (!batch.penugasan?.jahit) return [];
  return [
    {
      batch_id: batch.id,
      nama_model: batch.nama_model,
      nama_warna: batch.nama_warna,
      ukuran,
      jumlah_pcs: qty,
      nama_pekerja: batch.penugasan.jahit.nama,
    },
  ];
}

/**
 * Detail per (model + warna + ukuran) dengan tanggal
 */
export interface PenggajianBreakdownDetail {
  nama_model: string;
  nama_warna?: string;
  ukuran: string;
  pcs: number;
  tanggal: string; // format: dd MMM yyyy HH:mm
  waktu: number | null;
  batch_id: string;
  sumber_cutting?: PenggajianSumberLot[];
  sumber_jahit?: PenggajianSumberLot[];
}

/**
 * Data penggajian per karyawan dengan breakdown detail
 */
export interface PenggajianData {
  uid: string;
  nama: string;
  divisi: DivisiProduksi;
  total_pcs: number;
  jumlah_batch: number;
  breakdown: PenggajianBreakdownDetail[];
}

/**
 * Hitung penggajian untuk periode tertentu, dengan breakdown lengkap (model, warna, ukuran, tanggal)
 */
export async function getPenggajianPeriode(
  range: { start: Date; end: Date } | null
): Promise<PenggajianData[]> {
  const [events, pekerjaanSteam] = await Promise.all([
    getRiwayatEvents(range),
    getPekerjaanSteamPeriode(range),
  ]);
  if (events.length === 0 && pekerjaanSteam.length === 0) return [];

  const [batchMap, karyawanList] = await Promise.all([
    getBatchMap(events.map((e) => e.batchId)),
    getKaryawanList(),
  ]);
  const karyawanMap = new Map(karyawanList.map((k) => [k.uid, k]));

  const map = new Map<string, PenggajianData>();

  function getOrCreate(uid: string, nama: string, divisi: DivisiProduksi): PenggajianData {
    let entry = map.get(uid);
    if (!entry) {
      entry = {
        uid,
        nama,
        divisi,
        total_pcs: 0,
        jumlah_batch: 0,
        breakdown: [],
      };
      map.set(uid, entry);
    }
    return entry;
  }

  function workerForPayroll(
    ev: RiwayatEvent,
    batch: BatchProduksi
  ): { uid: string; nama: string } | null {
    // Setoran parsial Steam dan hasil perbaikan reject sudah menyimpan
    // karyawan yang benar pada event-nya. Jangan menggantinya dengan petugas
    // terakhir di batch karena satu batch boleh dikerjakan beberapa orang.
    // Reject jahit bisa dicatat admin, jadi upahnya ke penjahit batch.
    if (ev.sumber === 'reject_diperbaiki' && ev.divisi === 'Jahit') {
      return batch.penugasan?.jahit ?? { uid: ev.uid, nama: ev.nama };
    }
    if (ev.sumber === 'reject_diperbaiki' || ev.statusKe === 'STEAM_IN_PROGRESS') {
      return { uid: ev.uid, nama: ev.nama };
    }
    if (ev.statusKe === 'CUTTING_DONE') return batch.penugasan?.cutting ?? { uid: ev.uid, nama: ev.nama };
    if (ev.statusKe === 'JAHIT_DONE') return batch.penugasan?.jahit ?? { uid: ev.uid, nama: ev.nama };
    if (ev.statusKe === 'STEAM_DONE' || (ev.statusKe === 'COMPLETED' && ev.divisi === 'Steam')) {
      return batch.penugasan?.steam ?? { uid: ev.uid, nama: ev.nama };
    }
    if (ev.statusKe === 'COMPLETED' && ev.divisi === 'Jahit') {
      return batch.penugasan?.jahit ?? { uid: ev.uid, nama: ev.nama };
    }
    return { uid: ev.uid, nama: ev.nama };
  }

  function isValidProductionWorker(worker: { uid: string; nama: string }, divisi: DivisiProduksi): UserProfile | null {
    const profile = karyawanMap.get(worker.uid);
    if (!profile) return null;
    return profile.role === DIVISI_ROLE[divisi] ? profile : null;
  }

  function formatTanggal(date: Date | null): string {
    if (!date) return "—";
    return date.toLocaleDateString("id-ID", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  for (const ev of events) {
    if (ev.pcsBerhasil <= 0) continue;
    const batch = batchMap.get(ev.batchId);
    if (!batch) continue;

    const payrollWorker = workerForPayroll(ev, batch);
    if (!payrollWorker?.uid) continue;
    const payrollProfile = isValidProductionWorker(payrollWorker, ev.divisi);
    if (!payrollProfile) continue;

    const entry = getOrCreate(payrollProfile.uid, payrollProfile.name, ev.divisi);
    entry.total_pcs += ev.pcsBerhasil;
    entry.jumlah_batch += 1;

    let rincianUkuran: { ukuran: string; jumlah_pcs: number }[] =
      ev.detailUkuran.length > 0 ? ev.detailUkuran.filter((u) => (u.jumlah_pcs ?? 0) > 0) : [];

    // Jika riwayat_proses tidak punya rincian ukuran, ambil dari batch.detail_ukuran
    if (rincianUkuran.length === 0 && batch.detail_ukuran && batch.detail_ukuran.length > 0) {
      const batchTotal = batch.detail_ukuran.reduce((s, du) => s + (du.jumlah_pcs ?? 0), 0);
      if (batchTotal > 0 && ev.pcsBerhasil === batchTotal) {
        rincianUkuran = batch.detail_ukuran.map((du) => ({
          ukuran: du.ukuran,
          jumlah_pcs: du.jumlah_pcs,
        }));
      } else if (batchTotal > 0) {
        // Upah dihitung dari rincian, jadi jumlahnya harus persis pcsBerhasil.
        rincianUkuran = bagiPcs(batch.detail_ukuran, ev.pcsBerhasil);
      }
    }

    if (rincianUkuran.length === 0) {
      rincianUkuran = [{ ukuran: 'All Size', jumlah_pcs: ev.pcsBerhasil }];
    }

    for (const du of rincianUkuran) {
      if (du.jumlah_pcs <= 0) continue;

      const detail: PenggajianBreakdownDetail = {
        nama_model: batch.nama_model,
        nama_warna: batch.nama_warna,
        ukuran: du.ukuran,
        pcs: du.jumlah_pcs,
        tanggal: formatTanggal(ev.timestamp),
        waktu: ev.timestamp?.getTime() ?? null,
        batch_id: ev.batchId,
      };

      if (ev.divisi === 'Jahit') {
        detail.sumber_cutting = cariSumberCutting(batch, du.ukuran, du.jumlah_pcs);
      } else if (ev.divisi === 'Steam') {
        detail.sumber_jahit = sumberJahitDariBatch(batch, du.ukuran, du.jumlah_pcs);
        detail.sumber_cutting = cariSumberCutting(batch, du.ukuran, du.jumlah_pcs);
      }

      entry.breakdown.push(detail);
    }
  }

  // Steam mandiri dicatat oleh pengguna Steam tanpa mengubah status batch,
  // stok barang jadi, atau HPP. Log ini tetap masuk slip payroll Steam.
  for (const pekerjaan of pekerjaanSteam) {
    if (pekerjaan.pcs <= 0) continue;
    const profile = karyawanMap.get(pekerjaan.uid);
    if (!profile || profile.role !== DIVISI_ROLE.Steam) continue;

    const entry = getOrCreate(profile.uid, profile.name || pekerjaan.nama, 'Steam');
    entry.total_pcs += pekerjaan.pcs;
    entry.jumlah_batch += 1;
    entry.breakdown.push({
      nama_model: pekerjaan.nama_model,
      nama_warna: pekerjaan.nama_warna,
      ukuran: pekerjaan.ukuran || 'All Size',
      pcs: pekerjaan.pcs,
      tanggal: formatTanggal(pekerjaan.timestamp ? tsToDate(pekerjaan.timestamp) : null),
      waktu: tsToDate(pekerjaan.timestamp)?.getTime() ?? null,
      batch_id: `steam_${pekerjaan.id ?? 'manual'}`,
    });
  }

  const result = [...map.values()];
  // Sort breakdown by date descending (newest first)
  for (const r of result) {
    r.breakdown.sort((a, b) => (b.waktu ?? 0) - (a.waktu ?? 0));
  }
  result.sort((a, b) => b.total_pcs - a.total_pcs);

  return result;
}

/**
 * Input tarif saat cetak per model
 */
export interface TarifCetakInput {
  nama_model: string;
  tarif_per_pcs: number;
}

/**
 * Hitung gaji karyawan dengan tarif yang diinput
 */
export function hitungGajiKaryawan(
  data: PenggajianData,
  tarifList: TarifCetakInput[]
): {
  total_gaji: number;
  detail_per_model: Array<{
    nama_model: string;
    total_pcs: number;
    tarif: number;
    subtotal: number;
    detail_warna_ukuran: Array<{
      nama_warna?: string;
      ukuran: string;
      pcs: number;
    }>;
  }>;
} {
  const tarifMap = new Map(tarifList.map(t => [t.nama_model, t.tarif_per_pcs]));

  let totalGaji = 0;

  // Group by model
  const byModel = new Map<string, {
    nama_model: string;
    total_pcs: number;
    tarif: number;
    detail_warna_ukuran: Array<{ nama_warna?: string; ukuran: string; pcs: number }>;
  }>();

  for (const b of data.breakdown) {
    let modelEntry = byModel.get(b.nama_model);
    if (!modelEntry) {
      const tarif = tarifMap.get(b.nama_model) ?? 0;
      modelEntry = {
        nama_model: b.nama_model,
        total_pcs: 0,
        tarif,
        detail_warna_ukuran: [],
      };
      byModel.set(b.nama_model, modelEntry);
    }
    modelEntry.total_pcs += b.pcs;

    // Add warna+ukuran detail
    const existingWarnaUkuran = modelEntry.detail_warna_ukuran.find(
      w => (w.nama_warna ?? '') === (b.nama_warna ?? '') && canonicalUkuran(w.ukuran) === canonicalUkuran(b.ukuran)
    );
    if (existingWarnaUkuran) {
      existingWarnaUkuran.pcs += b.pcs;
    } else {
      modelEntry.detail_warna_ukuran.push({
        nama_warna: b.nama_warna,
        ukuran: canonicalUkuran(b.ukuran),
        pcs: b.pcs,
      });
    }
  }

  const detailPerModel: Array<{
    nama_model: string;
    total_pcs: number;
    tarif: number;
    subtotal: number;
    detail_warna_ukuran: Array<{ nama_warna?: string; ukuran: string; pcs: number }>;
  }> = [];

  for (const [_, modelEntry] of byModel) {
    const subtotal = modelEntry.total_pcs * modelEntry.tarif;
    totalGaji += subtotal;
    detailPerModel.push({
      ...modelEntry,
      subtotal,
    });
  }

  return { total_gaji: totalGaji, detail_per_model: detailPerModel };
}

/**
 * Record pembayaran gaji yang disimpan di Firestore
 */
export interface PembayaranGajiRecord {
  id?: string;
  karyawan_uid: string;
  karyawan_nama: string;
  divisi: DivisiProduksi | string;
  periode_start: string;
  periode_end: string;
  total_pcs: number;
  total_gaji: number;
  detail_per_model: Array<{
    nama_model: string;
    total_pcs: number;
    tarif: number;
    subtotal: number;
  }>;
  created_at?: any;
  /** Waktu pekerjaan terakhir di slip; lihat `tercakupPembayaran`. */
  dihitung_sampai?: string;
  created_by_uid?: string;
  created_by_nama?: string;
}

/**
 * Simpan bukti pembayaran gaji ke Firestore
 */
export async function simpanPembayaranGaji(
  data: Omit<PembayaranGajiRecord, 'id' | 'created_at'>,
  options?: { satuPerBulan?: boolean; waktuKerja?: number[] }
): Promise<string> {
  const colRef = collection(db, 'pembayaran_gaji');
  if (!data.karyawan_uid || !data.periode_start || !data.periode_end) {
    throw new Error('Data pembayaran gaji tidak lengkap.');
  }
  if (!Number.isFinite(data.total_gaji) || data.total_gaji < 0) {
    throw new Error('Total gaji tidak valid.');
  }
  // Satu karyawan hanya boleh dibayar satu kali untuk periode yang sama,
  // supaya gaji tidak terhitung ganda di kas dan laporan.
  // Pembayaran dicatat hari ini, jadi hari ini tidak boleh sudah tutup buku.
  await pastikanPeriodeTerbuka(new Date());
  // Gaji bulanan: satu kali per bulan kalender, apa pun rentang periode yang dipilih.
  const sudahAda = await getDocs(query(colRef, where('karyawan_uid', '==', data.karyawan_uid)));
  const bulan = (iso: string) => tanggalLokal(new Date(iso)).slice(0, 7);
  const duplikat = sudahAda.docs.some((item) => {
    const lama = item.data() as PembayaranGajiRecord;
    // Upah per pcs: yang dilarang adalah membayar pekerjaan yang sama dua kali.
    if (options?.waktuKerja) {
      return lama.divisi === data.divisi && options.waktuKerja.some((w) => tercakupPembayaran(w, lama));
    }
    // Divisi karyawan reguler adalah teks bebas, jadi pembandingnya slip tanpa rincian model.
    if (lama.detail_per_model?.length) return false;
    if (options?.satuPerBulan && bulan(lama.periode_start) === bulan(data.periode_start)) return true;
    return lama.periode_start <= data.periode_end && data.periode_start <= lama.periode_end;
  });
  if (duplikat) {
    if (options?.waktuKerja) throw new Error(`Sebagian pekerjaan ${data.karyawan_nama} sudah dibayar. Muat ulang halaman lalu coba lagi.`);
    const tgl = (iso: string) => new Date(iso).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
    throw new Error(
      options?.satuPerBulan
        ? `Gaji bulanan ${data.karyawan_nama} untuk ${new Date(data.periode_start).toLocaleDateString('id-ID', { month: 'long', year: 'numeric' })} sudah pernah dicatat.`
        : `Gaji ${data.karyawan_nama} untuk periode ${tgl(data.periode_start)} s/d ${tgl(data.periode_end)} sudah pernah dicatat.`,
    );
  }
  const akhirKerja = options?.waktuKerja?.length
    ? new Date(options.waktuKerja.reduce((a, b) => Math.max(a, b))).toISOString()
    : undefined;
  // ID tetap per orang dan pekerjaan: klik dua kali atau dua admin bersamaan tidak membuat dua slip.
  const kunci = akhirKerja
    ? `${data.divisi}__${akhirKerja}`
    : `reguler__${options?.satuPerBulan ? bulan(data.periode_start) : `${data.periode_start}__${data.periode_end}`}`;
  const docRef = doc(colRef, `${data.karyawan_uid}__${kunci}`.replaceAll('/', '-'));
  await runTransaction(db, async (transaction) => {
    if ((await transaction.get(docRef)).exists()) {
      throw new Error(`Gaji ${data.karyawan_nama} ini baru saja dicatat. Muat ulang halaman untuk melihat slipnya.`);
    }
    transaction.set(docRef, {
      ...data,
      ...(akhirKerja ? { dihitung_sampai: akhirKerja } : {}),
      created_at: serverTimestamp(),
    });
  });
  return docRef.id;
}

/** Pekerjaan sebelum `sebelum` yang belum masuk slip mana pun, supaya tidak ada upah yang terlewat. */
export async function getUpahTertinggal(sebelum: Date, hari = 30): Promise<PenggajianData[]> {
  const awal = new Date(sebelum);
  awal.setDate(awal.getDate() - hari);
  const [rows, pembayaran] = await Promise.all([
    getPenggajianPeriode({ start: awal, end: new Date(sebelum.getTime() - 1) }),
    getPembayaranGajiPeriode(null),
  ]);
  return rows.map((row) => sisaBelumDibayar(row, pembayaran)).filter((row) => row.total_pcs > 0);
}

/**
 * Ambil daftar pembayaran gaji yang sudah diproses pada periode tertentu
 */
export async function getPembayaranGajiPeriode(
  range: { start: Date; end: Date } | null
): Promise<PembayaranGajiRecord[]> {
  const colRef = collection(db, 'pembayaran_gaji');
  const snap = await liveDocs(colRef);
  const result: PembayaranGajiRecord[] = [];

  snap.docs.forEach((docSnap) => {
    const d = docSnap.data() as PembayaranGajiRecord;
    if (range) {
      const pStart = d.periode_start ? new Date(d.periode_start) : null;
      const pEnd = d.periode_end ? new Date(d.periode_end) : null;
      if (pStart && pEnd) {
        if (pEnd < range.start || pStart > range.end) {
          return;
        }
      }
    }
    result.push({ id: docSnap.id, ...d });
  });

  return result;
}

/** Ambil riwayat pembayaran satu karyawan per halaman. */
export async function getPembayaranGajiKaryawanPage(
  uid: string,
  range: { start: Date; end: Date } | null,
  cursor: FirestoreCursor,
  pageSize = 10,
): Promise<CursorPage<PembayaranGajiRecord>> {
  const page = await getCursorPage(
    query(collection(db, 'pembayaran_gaji'), where('karyawan_uid', '==', uid)),
    cursor,
    (docSnap) => ({ id: docSnap.id, ...docSnap.data() }) as PembayaranGajiRecord,
    pageSize,
  );
  const items = range
    ? page.items.filter((item) => {
        const start = item.periode_start ? new Date(item.periode_start) : null;
        const end = item.periode_end ? new Date(item.periode_end) : null;
        return !start || !end || !(end < range.start || start > range.end);
      })
    : page.items;
  return { ...page, items };
}