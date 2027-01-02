// Pemberitahuan web. Tidak ada server pengirim, jadi hanya bekerja selama aplikasi terbuka.
// Tiap listener dibatasi `sejak`, supaya yang dibaca hanya dokumen baru (hemat kuota).
import {
  collection,
  getCountFromServer,
  onSnapshot,
  query,
  Timestamp,
  where,
  type DocumentChange,
  type DocumentData,
  type Query,
} from 'firebase/firestore';
import { db } from './config';
import { kodeBatch } from '$lib/kode-batch';
import type { NotificationId } from '$lib/stores/notification.store';
import type { BatchProduksi } from '$lib/types';

export type Pemberitahuan = {
  id: string;
  jenis: NotificationId;
  judul: string;
  isi: string;
  href: string;
  waktu: Date;
};

/** Sama dengan batas "Kritis" di halaman Stok Kain. */
export const BATAS_KAIN_KRITIS = 100;

export const HREF_NOTIFIKASI: Record<NotificationId, string> = {
  batch_selesai: '/monitor-produksi',
  batch_pending: '/monitor-produksi',
  stok_menipis: '/stok-kain',
  barang_keluar: '/barang-keluar',
  laporan_harian: '/monitor-produksi',
};

const waktuDari = (nilai: unknown) => (nilai as Timestamp | undefined)?.toDate?.() ?? new Date();

/** Batch yang baru dibuat dan belum dikerjakan (order cutting, atau order jahit dari stok potongan). */
const menungguDikerjakan = (b: BatchProduksi) =>
  b.status === 'PENDING_KAIN' || b.status === 'PENDING_CUTTING' || (b.status === 'CUTTING_DONE' && !!b.dari_potongan);

export function notifBatch(b: BatchProduksi, aktif: NotificationId[], sejak: Date): Pemberitahuan | null {
  const isi = [b.nama_model, b.nama_warna, `${b.pcs_saat_ini ?? b.total_pcs ?? 0} pcs`, kodeBatch(b)].filter(Boolean).join(' · ');
  const buat = (jenis: NotificationId, judul: string, waktu: Date) => ({ id: `${jenis}:${b.id}`, jenis, judul, isi, href: HREF_NOTIFIKASI[jenis], waktu });
  if (b.status === 'COMPLETED') return aktif.includes('batch_selesai') ? buat('batch_selesai', 'Batch selesai', waktuDari(b.updatedAt)) : null;
  if (aktif.includes('batch_pending') && menungguDikerjakan(b) && waktuDari(b.createdAt) >= sejak) {
    return buat('batch_pending', 'Batch baru menunggu', waktuDari(b.createdAt));
  }
  return null;
}

/**
 * Panggil `terima(pemberitahuan, langsung)` untuk tiap kejadian. `langsung` = terjadi saat aplikasi
 * terbuka (bukan isi awal), jadi layak dimunculkan di luar halaman.
 */
export function pantauNotifikasi(
  aktif: NotificationId[],
  sejak: Date,
  terima: (p: Pemberitahuan, langsung: boolean) => void,
): () => void {
  const berhenti: Array<() => void> = [];
  const mulai = Timestamp.fromDate(sejak);
  // Gagal memantau tidak boleh mengganggu halaman yang sedang dipakai.
  const gagal = (e: Error) => console.warn('Notifikasi berhenti dipantau:', e.message);

  const dengarkan = (q: Query, saatUbah: (c: DocumentChange, langsung: boolean) => void) => {
    let awal = true;
    berhenti.push(onSnapshot(q, { includeMetadataChanges: true }, (snap) => {
      for (const c of snap.docChanges()) if (c.type !== 'removed') saatUbah(c, !awal);
      // Cache disk belum berisi kejadian selama aplikasi tertutup; tunggu jawaban server dulu.
      if (!snap.metadata.fromCache) awal = false;
    }, gagal));
  };
  const isiDok = (c: DocumentChange): DocumentData => c.doc.data({ serverTimestamps: 'estimate' });

  if (aktif.includes('batch_selesai') || aktif.includes('batch_pending')) {
    dengarkan(query(collection(db, 'batch_produksi'), where('updatedAt', '>', mulai)), (c, langsung) => {
      const p = notifBatch({ id: c.doc.id, ...isiDok(c) } as BatchProduksi, aktif, sejak);
      if (p) terima(p, langsung);
    });
  }

  if (aktif.includes('barang_keluar')) {
    dengarkan(query(collection(db, 'barang_keluar'), where('tanggal_keluar', '>', mulai)), (c, langsung) => {
      if (c.type !== 'added') return;
      const d = isiDok(c);
      terima({
        id: `barang_keluar:${c.doc.id}`,
        jenis: 'barang_keluar',
        judul: `Barang keluar ke ${d.tujuan ?? '-'}`,
        isi: `${d.total_pcs ?? 0} pcs${d.total_pending_pcs ? `, pending ${d.total_pending_pcs}` : ''}`,
        href: HREF_NOTIFIKASI.barang_keluar,
        waktu: waktuDari(d.tanggal_keluar),
      }, langsung);
    });
  }

  if (aktif.includes('stok_menipis')) {
    // Hanya saat stok TURUN melewati batas; kain yang memang sudah kritis tidak diulang-ulang.
    const sebelumnya = new Map<string, number>();
    dengarkan(collection(db, 'stok_kain'), (c, langsung) => {
      const d = isiDok(c);
      const stok = Number(d.stok_tersedia) || 0;
      const lama = sebelumnya.get(c.doc.id);
      sebelumnya.set(c.doc.id, stok);
      if (stok >= BATAS_KAIN_KRITIS) return;
      // Isi awal: dianggap baru kalau kainnya berubah sejak terakhir dilihat.
      if (lama === undefined ? waktuDari(d.updatedAt) < sejak : lama < BATAS_KAIN_KRITIS) return;
      terima({
        id: `stok_menipis:${c.doc.id}:${waktuDari(d.updatedAt).getTime()}`,
        jenis: 'stok_menipis',
        judul: 'Stok kain menipis',
        isi: `${[d.nama_kain, d.nama_warna].filter(Boolean).join(' ')}: sisa ${stok.toLocaleString('id-ID', { maximumFractionDigits: 2 })} ${d.satuan ?? 'yard'}`,
        href: HREF_NOTIFIKASI.stok_menipis,
        waktu: waktuDari(d.updatedAt),
      }, langsung);
    });
  }

  if (aktif.includes('laporan_harian')) {
    const jam18 = new Date();
    jam18.setHours(18, 0, 0, 0);
    if (Date.now() >= jam18.getTime()) jam18.setDate(jam18.getDate() + 1);
    const timer = setTimeout(async () => {
      try {
        terima(await ringkasanHarian(), true);
      } catch (e) {
        gagal(e as Error);
      }
    }, jam18.getTime() - Date.now());
    berhenti.push(() => clearTimeout(timer));
  }

  return () => berhenti.forEach((stop) => stop());
}

export async function ringkasanHarian(): Promise<Pemberitahuan> {
  const hari = new Date();
  hari.setHours(0, 0, 0, 0);
  const hitung = async (koleksi: string, field: string) =>
    (await getCountFromServer(query(collection(db, koleksi), where(field, '>=', Timestamp.fromDate(hari))))).data().count;
  const [batch, steam, keluar] = await Promise.all([
    hitung('batch_produksi', 'updatedAt'),
    hitung('pekerjaan_steam', 'timestamp'),
    hitung('barang_keluar', 'tanggal_keluar'),
  ]);
  return {
    id: `laporan_harian:${hari.getTime()}`,
    jenis: 'laporan_harian',
    judul: 'Ringkasan hari ini',
    isi: `${batch} batch dikerjakan, ${steam} catatan steam, ${keluar} barang keluar`,
    href: HREF_NOTIFIKASI.laporan_harian,
    waktu: new Date(),
  };
}
