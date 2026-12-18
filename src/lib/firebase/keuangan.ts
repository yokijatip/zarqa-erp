import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  orderBy,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { batasTutupBuku } from '$lib/finance/ledger';
import { db } from './config';
import { liveDocs, segarkan } from './live';
import { getCursorPage, type FirestoreCursor, type CursorPage } from './pagination';
import type {
  AsetPerusahaan,
  AsetPerusahaanInput,
  KategoriPengeluaran,
  KategoriPemasukan,
  TransaksiKeuangan,
  TransaksiKeuanganInput,
  TipeTransaksiKeuangan,
  BudgetBulanan,
  BudgetBulananInput,
  SaldoAwalKeuangan,
  SaldoAwalKeuanganInput,
  TutupBukuTahunan,
  TutupBukuTahunanInput,
} from '$lib/types';

const COL = 'transaksi_keuangan';
const COL_ASET = 'aset_perusahaan';
const COL_BUDGET = 'budget_bulanan';
const COL_SALDO_AWAL = 'saldo_awal_keuangan';
const COL_TUTUP_BUKU = 'tutup_buku_keuangan';

export const KATEGORI_PEMASUKAN: Record<KategoriPemasukan, string> = {
  penjualan_manual: 'Penjualan Manual',
  modal: 'Modal',
  piutang_tertagih: 'Piutang Tertagih',
  refund: 'Refund',
  lainnya: 'Lainnya',
};

export const KATEGORI_PENGELUARAN: Record<KategoriPengeluaran, string> = {
  aset: 'Pembelian Aset',
  bahan_baku: 'Bahan Baku',
  gaji: 'Gaji',
  pembagian_laba: 'Pembagian Laba Karyawan',
  operasional: 'Operasional',
  transport: 'Transport',
  sewa: 'Sewa',
  utilitas: 'Utilitas',
  marketing: 'Marketing',
  maintenance: 'Maintenance',
  lainnya: 'Lainnya',
};

export const METODE_PEMBAYARAN = ['cash', 'transfer', 'e-wallet', 'lainnya'] as const;

export const KATEGORI_ASET = {
  peralatan: 'Peralatan',
  komputer: 'Komputer',
  mesin: 'Mesin',
  kendaraan: 'Kendaraan',
  furnitur: 'Furnitur',
  inventaris: 'Inventaris',
  lainnya: 'Lainnya',
} as const;

export const KONDISI_ASET = {
  baik: 'Baik',
  perlu_perbaikan: 'Perlu Perbaikan',
  rusak: 'Rusak',
  dijual: 'Dijual',
  hilang: 'Hilang',
} as const;

export const DEFAULT_MASA_MANFAAT_BULAN: Record<string, number> = {
  peralatan: 36,
  komputer: 48,
  mesin: 60,
  kendaraan: 60,
  furnitur: 48,
  inventaris: 36,
  lainnya: 36,
};

const KATEGORI_PEMASUKAN_NON_PENDAPATAN = new Set(['modal', 'piutang_tertagih', 'refund']);

export function transaksiBerdampakLabaRugi(tipe: TipeTransaksiKeuangan, kategori: string): boolean {
  if (tipe === 'pengeluaran') return !['aset', 'bahan_baku', 'pembagian_laba'].includes(kategori);
  return !KATEGORI_PEMASUKAN_NON_PENDAPATAN.has(kategori);
}

function jenisTransaksi(tipe: TipeTransaksiKeuangan, kategori: string): TransaksiKeuangan['jenis_transaksi'] {
  if (kategori === 'bahan_baku') return 'pembelian_persediaan';
  if (kategori === 'aset') return 'pembelian_aset';
  if (!transaksiBerdampakLabaRugi(tipe, kategori)) return 'non_pendapatan';
  return 'operasional';
}

function asDate(value: Date | Timestamp | undefined): Date | null {
  if (!value) return null;
  return value instanceof Timestamp ? value.toDate() : value;
}

function monthIndex(value: Date): number {
  return value.getFullYear() * 12 + value.getMonth();
}

export function hitungPenyusutanBulananAset(aset: AsetPerusahaan): number {
  const masaManfaat = Math.max(0, Number(aset.masa_manfaat_bulan) || 0);
  if (aset.metode_penyusutan !== 'garis_lurus' || masaManfaat <= 0) return 0;
  const totalHarga = Math.max(0, Number(aset.total_harga) || 0);
  const nilaiResidu = Math.min(totalHarga, Math.max(0, Number(aset.nilai_residu) || 0));
  return Math.max(0, (totalHarga - nilaiResidu) / masaManfaat);
}

/**
 * Penyusutan aset pada satu periode (garis lurus, per bulan kalender).
 * - range null = seluruh waktu: dihitung dari bulan mulai sampai hari ini.
 * - Bulan yang belum terjadi tidak dihitung (periode yang berakhir di masa
 *   depan, mis. "Tahun ini", dipotong sampai hari ini).
 */
export function hitungPenyusutanPeriode(
  aset: AsetPerusahaan,
  range: { start: Date; end: Date } | null,
  sekarang: Date = new Date(),
): number {
  const mulai = asDate(aset.tanggal_mulai_penyusutan) ?? asDate(aset.tanggal_beli);
  if (!mulai) return 0;
  const masaManfaat = Math.max(0, Number(aset.masa_manfaat_bulan) || 0);
  const penyusutanBulanan = hitungPenyusutanBulananAset(aset);
  const efektif = range ?? { start: mulai, end: sekarang };
  const akhir = efektif.end > sekarang ? sekarang : efektif.end;
  if (masaManfaat <= 0 || penyusutanBulanan <= 0 || akhir < mulai) return 0;
  const bulanPertama = Math.max(monthIndex(mulai), monthIndex(efektif.start));
  const bulanTerakhir = Math.min(monthIndex(akhir), monthIndex(mulai) + masaManfaat - 1);
  const jumlahBulan = Math.max(0, bulanTerakhir - bulanPertama + 1);
  return jumlahBulan * penyusutanBulanan;
}

export function hitungNilaiBukuAset(aset: AsetPerusahaan, asOf = new Date()): number {
  const mulai = asDate(aset.tanggal_mulai_penyusutan) ?? asDate(aset.tanggal_beli);
  const masaManfaat = Math.max(0, Number(aset.masa_manfaat_bulan) || 0);
  const penyusutanBulanan = hitungPenyusutanBulananAset(aset);
  if (!mulai || masaManfaat <= 0 || penyusutanBulanan <= 0) {
    return Math.max(0, Number(aset.nilai_saat_ini ?? aset.total_harga) || 0);
  }
  const nilaiResidu = Math.min(aset.total_harga, Math.max(0, Number(aset.nilai_residu) || 0));
  const jumlahBulan = Math.max(0, Math.min(masaManfaat, monthIndex(asOf) - monthIndex(mulai) + 1));
  return Math.max(nilaiResidu, aset.total_harga - jumlahBulan * penyusutanBulanan);
}

function toTimestamp(value: Date | Timestamp): Timestamp {
  return value instanceof Timestamp ? value : Timestamp.fromDate(value);
}

function cleanText(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

const SEMUA_KATEGORI: Record<TipeTransaksiKeuangan, string[]> = {
  pemasukan: Object.keys(KATEGORI_PEMASUKAN),
  pengeluaran: Object.keys(KATEGORI_PENGELUARAN),
};

/** Data bertanggal sampai tanggal tutup buku tidak boleh ditambah atau diubah lagi. */
export async function pastikanPeriodeTerbuka(tanggal: Date | Timestamp | undefined | null): Promise<void> {
  const date = asDate(tanggal ?? undefined);
  if (!date) return;
  const snap = await getDocs(
    query(collection(db, COL_TUTUP_BUKU), where('tahun', '>=', date.getFullYear())),
  );
  const batas = batasTutupBuku(snap.docs.map((item) => asDate(item.data().tanggal_tutup)));
  if (batas && date <= batas) {
    const label = batas.toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' });
    throw new Error(
      `Pembukuan sampai ${label} sudah ditutup. Data bertanggal itu atau sebelumnya tidak dapat ditambah, diubah, atau dihapus.`,
    );
  }
}

function validasiTransaksi(input: {
  tipe: TipeTransaksiKeuangan;
  kategori: string;
  tanggal: Date | Timestamp;
  nominal: number;
  deskripsi: string;
}): void {
  const tanggal = asDate(input.tanggal);
  if (!tanggal || Number.isNaN(tanggal.getTime())) throw new Error('Tanggal transaksi tidak valid.');
  const nominal = Number(input.nominal);
  if (!Number.isFinite(nominal) || nominal <= 0) throw new Error('Nominal harus lebih dari 0.');
  if (!input.deskripsi?.trim()) throw new Error('Deskripsi wajib diisi.');
  if (!SEMUA_KATEGORI[input.tipe]?.includes(input.kategori)) {
    throw new Error('Kategori tidak sesuai dengan tipe transaksi.');
  }
}

function isTutupBukuTransaction(data: Partial<TransaksiKeuangan> | undefined): boolean {
  return data?.tipe === 'pengeluaran' && data.kategori === 'pembagian_laba' && data.referensi?.startsWith('tutup_buku:') === true;
}

export function kategoriLabel(tipe: TipeTransaksiKeuangan, kategori: string): string {
  if (tipe === 'pemasukan') {
    return KATEGORI_PEMASUKAN[kategori as KategoriPemasukan] ?? kategori;
  }
  return KATEGORI_PENGELUARAN[kategori as KategoriPengeluaran] ?? kategori;
}

export async function addTransaksiKeuangan(data: TransaksiKeuanganInput): Promise<string> {
  validasiTransaksi(data);
  await pastikanPeriodeTerbuka(data.tanggal);
  const dampakLabaRugi = transaksiBerdampakLabaRugi(data.tipe, data.kategori);
  const ref = await addDoc(collection(db, COL), {
    tipe: data.tipe,
    kategori: data.kategori,
    tanggal: toTimestamp(data.tanggal),
    nominal: Math.max(0, Number(data.nominal) || 0),
    deskripsi: data.deskripsi.trim(),
    dampak_laba_rugi: dampakLabaRugi,
    jenis_transaksi: jenisTransaksi(data.tipe, data.kategori),
    ...(data.metode ? { metode: data.metode } : {}),
    ...(cleanText(data.referensi) ? { referensi: cleanText(data.referensi) } : {}),
    ...(cleanText(data.catatan) ? { catatan: cleanText(data.catatan) } : {}),
    ...(data.dibuat_oleh_uid ? { dibuat_oleh_uid: data.dibuat_oleh_uid } : {}),
    ...(data.dibuat_oleh_nama ? { dibuat_oleh_nama: data.dibuat_oleh_nama } : {}),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  return ref.id;
}

export async function updateTransaksiKeuangan(
  id: string,
  data: Partial<TransaksiKeuanganInput>,
): Promise<void> {
  const existingSnap = await getDoc(doc(db, COL, id));
  const existing = existingSnap.data() as TransaksiKeuangan | undefined;
  if (!existing) throw new Error('Transaksi tidak ditemukan.');
  if (isTutupBukuTransaction(existing)) throw new Error('Transaksi pembagian laba dari tutup buku tidak dapat diedit.');

  const tipeAkhir = data.tipe ?? existing.tipe;
  const kategoriAkhir = data.kategori ?? existing.kategori;
  validasiTransaksi({
    tipe: tipeAkhir,
    kategori: kategoriAkhir,
    tanggal: data.tanggal ?? existing.tanggal,
    nominal: data.nominal ?? existing.nominal,
    deskripsi: data.deskripsi ?? existing.deskripsi,
  });
  await pastikanPeriodeTerbuka(existing.tanggal);
  if (data.tanggal !== undefined) await pastikanPeriodeTerbuka(data.tanggal);

  const payload: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };
  if (data.tipe !== undefined) payload.tipe = data.tipe;
  if (data.kategori !== undefined) payload.kategori = data.kategori;
  if (data.tanggal !== undefined) payload.tanggal = toTimestamp(data.tanggal);
  if (data.nominal !== undefined) payload.nominal = Math.max(0, Number(data.nominal) || 0);
  if (data.deskripsi !== undefined) payload.deskripsi = data.deskripsi.trim();
  if (data.metode !== undefined) payload.metode = data.metode;
  if (data.referensi !== undefined) payload.referensi = cleanText(data.referensi) ?? '';
  if (data.catatan !== undefined) payload.catatan = cleanText(data.catatan) ?? '';
  if (data.tipe !== undefined || data.kategori !== undefined) {
    const tipe = data.tipe ?? existing?.tipe;
    const kategori = data.kategori ?? existing?.kategori;
    if (tipe && kategori) {
      payload.dampak_laba_rugi = transaksiBerdampakLabaRugi(tipe, kategori);
      payload.jenis_transaksi = jenisTransaksi(tipe, kategori);
    }
  }
  await updateDoc(doc(db, COL, id), payload);
}

export async function deleteTransaksiKeuangan(id: string): Promise<void> {
  const existingSnap = await getDoc(doc(db, COL, id));
  const existing = existingSnap.data() as TransaksiKeuangan | undefined;
  if (!existing) return;
  if (isTutupBukuTransaction(existing)) throw new Error('Transaksi pembagian laba dari tutup buku tidak dapat dihapus.');
  await pastikanPeriodeTerbuka(existing.tanggal);
  await deleteDoc(doc(db, COL, id));
}

export async function getTransaksiKeuangan(
  range: { start: Date; end: Date } | null,
): Promise<TransaksiKeuangan[]> {
  const q = range
    ? query(
        collection(db, COL),
        where('tanggal', '>=', Timestamp.fromDate(range.start)),
        where('tanggal', '<=', Timestamp.fromDate(range.end)),
        orderBy('tanggal', 'desc'),
      )
    : query(collection(db, COL), orderBy('tanggal', 'desc'));

  const snap = await (range ? getDocs(q) : liveDocs(q));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }) as TransaksiKeuangan);
}

export async function getTransaksiKeuanganPage(
  range: { start: Date; end: Date } | null,
  cursor: FirestoreCursor,
  pageSize = 25,
): Promise<CursorPage<TransaksiKeuangan>> {
  const baseQuery = range
    ? query(
        collection(db, COL),
        where('tanggal', '>=', Timestamp.fromDate(range.start)),
        where('tanggal', '<=', Timestamp.fromDate(range.end)),
        orderBy('tanggal', 'desc'),
      )
    : query(collection(db, COL), orderBy('tanggal', 'desc'));

  return getCursorPage(
    baseQuery,
    cursor,
    (d) => ({ id: d.id, ...d.data() }) as TransaksiKeuangan,
    pageSize,
  );
}

export async function getSaldoAwalKeuangan(): Promise<SaldoAwalKeuangan | null> {
  const snap = await liveDocs(query(collection(db, COL_SALDO_AWAL), orderBy('tanggal', 'desc'), limit(1)));
  if (snap.empty) return null;
  const item = snap.docs[0];
  return { id: item.id, ...item.data() } as SaldoAwalKeuangan;
}

async function pastikanBelumAdaTutupBuku(): Promise<void> {
  const snap = await getDocs(query(collection(db, COL_TUTUP_BUKU), limit(1)));
  if (!snap.empty) {
    throw new Error('Saldo awal tidak dapat diubah atau dihapus setelah ada tutup buku tahunan.');
  }
}

export async function saveSaldoAwalKeuangan(data: SaldoAwalKeuanganInput, id?: string): Promise<string> {
  await pastikanBelumAdaTutupBuku();
  const tanggalSaldo = asDate(data.tanggal);
  if (!tanggalSaldo || Number.isNaN(tanggalSaldo.getTime())) throw new Error('Tanggal saldo awal tidak valid.');
  const payload = {
    tanggal: toTimestamp(data.tanggal),
    saldo_kas: Math.max(0, Number(data.saldo_kas) || 0),
    modal_awal: Math.max(0, Number(data.modal_awal) || 0),
    ...(cleanText(data.catatan) ? { catatan: cleanText(data.catatan) } : {}),
    ...(data.dibuat_oleh_uid ? { dibuat_oleh_uid: data.dibuat_oleh_uid } : {}),
    ...(data.dibuat_oleh_nama ? { dibuat_oleh_nama: data.dibuat_oleh_nama } : {}),
    updatedAt: serverTimestamp(),
  };
  if (id) {
    await updateDoc(doc(db, COL_SALDO_AWAL, id), payload);
    return id;
  }
  segarkan(); // cek sebelum simpan harus data server terbaru
  const existing = await getSaldoAwalKeuangan();
  if (existing) {
    await updateDoc(doc(db, COL_SALDO_AWAL, existing.id), payload);
    return existing.id;
  }
  const ref = await addDoc(collection(db, COL_SALDO_AWAL), { ...payload, createdAt: serverTimestamp() });
  return ref.id;
}

export async function deleteSaldoAwalKeuangan(id: string): Promise<void> {
  await pastikanBelumAdaTutupBuku();
  await deleteDoc(doc(db, COL_SALDO_AWAL, id));
}

export async function getTutupBukuTahunanList(): Promise<TutupBukuTahunan[]> {
  const snap = await liveDocs(query(collection(db, COL_TUTUP_BUKU), orderBy('tahun', 'desc')));
  return snap.docs.map((item) => ({ id: item.id, ...item.data() }) as TutupBukuTahunan);
}

/**
 * Menyimpan snapshot tutup buku dan transaksi pembagian laba dalam satu
 * transaksi Firestore supaya tidak ada tutup buku tanpa pengurangan kas.
 */
export async function catatTutupBukuTahunan(data: TutupBukuTahunanInput): Promise<string> {
  const tahun = Math.floor(Number(data.tahun) || 0);
  if (tahun < 2000 || tahun > 2200) throw new Error('Tahun tutup buku tidak valid.');
  const pembagianLaba = Math.max(0, Number(data.pembagian_laba) || 0);
  const closeRef = doc(db, COL_TUTUP_BUKU, String(tahun));
  const transaksiRef = pembagianLaba > 0 ? doc(collection(db, COL)) : null;

  await runTransaction(db, async (transaction) => {
    const existing = await transaction.get(closeRef);
    if (existing.exists()) throw new Error(`Tutup buku tahun ${tahun} sudah tersimpan.`);

    if (transaksiRef) {
      transaction.set(transaksiRef, {
        tipe: 'pengeluaran',
        kategori: 'pembagian_laba',
        tanggal: toTimestamp(data.tanggal_tutup),
        nominal: pembagianLaba,
        deskripsi: `Pembagian laba tahun ${tahun} untuk ${data.pembagian_karyawan.length} karyawan`,
        dampak_laba_rugi: false,
        jenis_transaksi: 'non_pendapatan',
        metode: 'transfer',
        referensi: `tutup_buku:${tahun}`,
        ...(cleanText(data.catatan) ? { catatan: cleanText(data.catatan) } : {}),
        ...(data.dibuat_oleh_uid ? { dibuat_oleh_uid: data.dibuat_oleh_uid } : {}),
        ...(data.dibuat_oleh_nama ? { dibuat_oleh_nama: data.dibuat_oleh_nama } : {}),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    transaction.set(closeRef, {
      tahun,
      tanggal_tutup: toTimestamp(data.tanggal_tutup),
      saldo_kas_sebelum_pembagian: Math.max(0, Number(data.saldo_kas_sebelum_pembagian) || 0),
      pembagian_laba: pembagianLaba,
      saldo_kas_akhir: Math.max(0, Number(data.saldo_kas_akhir) || 0),
      penjualan: Math.max(0, Number(data.penjualan) || 0),
      hpp: Math.max(0, Number(data.hpp) || 0),
      beban_operasional: Math.max(0, Number(data.beban_operasional) || 0),
      laba_bersih: Number(data.laba_bersih) || 0,
      nilai_persediaan_barang_jadi: Math.max(0, Number(data.nilai_persediaan_barang_jadi) || 0),
      nilai_persediaan_kain: Math.max(0, Number(data.nilai_persediaan_kain) || 0),
      nilai_persediaan_hijab: Math.max(0, Number(data.nilai_persediaan_hijab) || 0),
      nilai_persediaan_total: Math.max(0, Number(data.nilai_persediaan_total) || 0),
      snapshot_persediaan: data.snapshot_persediaan,
      pembagian_karyawan: data.pembagian_karyawan,
      saldo_awal_tahun_berikutnya: data.saldo_awal_tahun_berikutnya,
      ...(cleanText(data.catatan) ? { catatan: cleanText(data.catatan) } : {}),
      ...(data.dibuat_oleh_uid ? { dibuat_oleh_uid: data.dibuat_oleh_uid } : {}),
      ...(data.dibuat_oleh_nama ? { dibuat_oleh_nama: data.dibuat_oleh_nama } : {}),
      createdAt: serverTimestamp(),
    });
  });

  return closeRef.id;
}

export async function getBudgetBulanan(bulan?: string): Promise<BudgetBulanan[]> {
  const base = collection(db, COL_BUDGET);
  const q = bulan
    ? query(base, where('bulan', '==', bulan))
    : query(base, orderBy('bulan', 'desc'));
  const snap = await getDocs(q);
  return snap.docs
    .map((item) => ({ id: item.id, ...item.data() }) as BudgetBulanan)
    .sort((a, b) => a.kategori.localeCompare(b.kategori));
}

export async function addBudgetBulanan(data: BudgetBulananInput): Promise<string> {
  const existing = await getDocs(query(
    collection(db, COL_BUDGET),
    where('bulan', '==', data.bulan),
    where('kategori', '==', data.kategori),
    limit(1),
  ));
  if (!existing.empty) throw new Error('Budget untuk kategori dan bulan tersebut sudah ada.');
  const ref = await addDoc(collection(db, COL_BUDGET), {
    bulan: data.bulan,
    kategori: data.kategori,
    nominal: Math.max(0, Number(data.nominal) || 0),
    ...(cleanText(data.catatan) ? { catatan: cleanText(data.catatan) } : {}),
    ...(data.dibuat_oleh_uid ? { dibuat_oleh_uid: data.dibuat_oleh_uid } : {}),
    ...(data.dibuat_oleh_nama ? { dibuat_oleh_nama: data.dibuat_oleh_nama } : {}),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  return ref.id;
}

export async function updateBudgetBulanan(id: string, data: Partial<BudgetBulananInput>): Promise<void> {
  const payload: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (data.bulan !== undefined) payload.bulan = data.bulan;
  if (data.kategori !== undefined) payload.kategori = data.kategori;
  if (data.nominal !== undefined) payload.nominal = Math.max(0, Number(data.nominal) || 0);
  if (data.catatan !== undefined) payload.catatan = cleanText(data.catatan) ?? '';
  await updateDoc(doc(db, COL_BUDGET, id), payload);
}

export async function deleteBudgetBulanan(id: string): Promise<void> {
  await deleteDoc(doc(db, COL_BUDGET, id));
}

function validasiAset(input: { nama_aset?: string; tanggal_beli?: Date | Timestamp; jumlah: number; harga_satuan: number }): void {
  if (!input.nama_aset?.trim()) throw new Error('Nama aset wajib diisi.');
  const tanggal = asDate(input.tanggal_beli);
  if (!tanggal || Number.isNaN(tanggal.getTime())) throw new Error('Tanggal beli tidak valid.');
  if (!Number.isFinite(input.jumlah) || input.jumlah < 1) throw new Error('Jumlah aset minimal 1.');
  if (!Number.isFinite(input.harga_satuan) || input.harga_satuan < 0) throw new Error('Harga satuan tidak valid.');
}

/**
 * Mencatat aset. Bila catatPengeluaran aktif, pembelian aset tercatat sebagai
 * pengeluaran kas dalam satu transaksi Firestore yang sama dengan aset itu
 * (tidak ada pengeluaran tanpa aset, atau sebaliknya).
 */
export async function addAsetPerusahaan(
  data: AsetPerusahaanInput,
  options: { catatPengeluaran?: boolean } = {},
): Promise<string> {
  const jumlah = Math.max(1, Number(data.jumlah) || 1);
  const hargaSatuan = Math.max(0, Number(data.harga_satuan) || 0);
  validasiAset({ nama_aset: data.nama_aset, tanggal_beli: data.tanggal_beli, jumlah, harga_satuan: hargaSatuan });
  const totalHarga = jumlah * hargaSatuan;
  const catatKas = options.catatPengeluaran !== false && totalHarga > 0;
  if (catatKas) await pastikanPeriodeTerbuka(data.tanggal_beli);

  const asetRef = doc(collection(db, COL_ASET));
  const transaksiRef = catatKas ? doc(collection(db, COL)) : null;

  await runTransaction(db, async (transaction) => {
    if (transaksiRef) {
      transaction.set(transaksiRef, {
        tipe: 'pengeluaran',
        kategori: 'aset',
        tanggal: toTimestamp(data.tanggal_beli),
        nominal: totalHarga,
        deskripsi: `Pembelian aset: ${data.nama_aset.trim()}`,
        dampak_laba_rugi: false,
        jenis_transaksi: 'pembelian_aset',
        ...(data.metode_pembayaran ? { metode: data.metode_pembayaran } : {}),
        ...(cleanText(data.nomor_invoice) ? { referensi: cleanText(data.nomor_invoice) } : {}),
        ...(cleanText(data.catatan) ? { catatan: cleanText(data.catatan) } : {}),
        ...(data.dibuat_oleh_uid ? { dibuat_oleh_uid: data.dibuat_oleh_uid } : {}),
        ...(data.dibuat_oleh_nama ? { dibuat_oleh_nama: data.dibuat_oleh_nama } : {}),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    transaction.set(asetRef, {
      nama_aset: data.nama_aset.trim(),
      kategori: data.kategori,
      tanggal_beli: toTimestamp(data.tanggal_beli),
      jumlah,
      harga_satuan: hargaSatuan,
      total_harga: totalHarga,
      ...(data.nilai_saat_ini !== undefined ? { nilai_saat_ini: Math.max(0, Number(data.nilai_saat_ini) || 0) } : {}),
      ...(data.metode_penyusutan ? { metode_penyusutan: data.metode_penyusutan } : {}),
      ...(data.masa_manfaat_bulan !== undefined ? { masa_manfaat_bulan: Math.max(0, Number(data.masa_manfaat_bulan) || 0) } : {}),
      ...(data.nilai_residu !== undefined ? { nilai_residu: Math.max(0, Number(data.nilai_residu) || 0) } : {}),
      ...(data.tanggal_mulai_penyusutan ? { tanggal_mulai_penyusutan: toTimestamp(data.tanggal_mulai_penyusutan) } : {}),
      ...(cleanText(data.lokasi) ? { lokasi: cleanText(data.lokasi) } : {}),
      ...(cleanText(data.supplier) ? { supplier: cleanText(data.supplier) } : {}),
      ...(data.metode_pembayaran ? { metode_pembayaran: data.metode_pembayaran } : {}),
      ...(cleanText(data.nomor_invoice) ? { nomor_invoice: cleanText(data.nomor_invoice) } : {}),
      kondisi: data.kondisi,
      ...(cleanText(data.catatan) ? { catatan: cleanText(data.catatan) } : {}),
      ...(transaksiRef ? { transaksi_id: transaksiRef.id } : {}),
      ...(data.dibuat_oleh_uid ? { dibuat_oleh_uid: data.dibuat_oleh_uid } : {}),
      ...(data.dibuat_oleh_nama ? { dibuat_oleh_nama: data.dibuat_oleh_nama } : {}),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  });
  return asetRef.id;
}

/**
 * Mengubah aset. Bila aset punya transaksi pembelian (transaksi_id), nominal,
 * tanggal, dan keterangan transaksi itu ikut disesuaikan agar kas tetap sama
 * dengan nilai aset.
 */
export async function updateAsetPerusahaan(
  id: string,
  data: Partial<AsetPerusahaanInput>,
): Promise<void> {
  const asetRef = doc(db, COL_ASET, id);
  const existingSnap = await getDoc(asetRef);
  if (!existingSnap.exists()) throw new Error('Aset tidak ditemukan.');
  const existing = { id: existingSnap.id, ...existingSnap.data() } as AsetPerusahaan;

  const jumlah = Math.max(1, Number(data.jumlah ?? existing.jumlah ?? 1) || 1);
  const hargaSatuan = Math.max(0, Number(data.harga_satuan ?? existing.harga_satuan ?? 0) || 0);
  const namaAset = (data.nama_aset ?? existing.nama_aset ?? '').trim();
  const tanggalBeli = data.tanggal_beli ?? existing.tanggal_beli;
  validasiAset({ nama_aset: namaAset, tanggal_beli: tanggalBeli, jumlah, harga_satuan: hargaSatuan });
  const totalHarga = jumlah * hargaSatuan;

  const transaksiTerkait = existing.transaksi_id;
  const kasBerubah =
    Boolean(transaksiTerkait) &&
    (totalHarga !== existing.total_harga ||
      (data.tanggal_beli !== undefined && asDate(data.tanggal_beli)?.getTime() !== asDate(existing.tanggal_beli)?.getTime()) ||
      namaAset !== existing.nama_aset);
  if (kasBerubah) {
    await pastikanPeriodeTerbuka(existing.tanggal_beli);
    await pastikanPeriodeTerbuka(tanggalBeli);
  }

  const payload: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (data.nama_aset !== undefined) payload.nama_aset = namaAset;
  if (data.kategori !== undefined) payload.kategori = data.kategori;
  if (data.tanggal_beli !== undefined) payload.tanggal_beli = toTimestamp(data.tanggal_beli);
  if (data.jumlah !== undefined) payload.jumlah = jumlah;
  if (data.harga_satuan !== undefined) payload.harga_satuan = hargaSatuan;
  if (data.nilai_saat_ini !== undefined) payload.nilai_saat_ini = Math.max(0, Number(data.nilai_saat_ini) || 0);
  if (data.metode_penyusutan !== undefined) payload.metode_penyusutan = data.metode_penyusutan;
  if (data.masa_manfaat_bulan !== undefined) payload.masa_manfaat_bulan = Math.max(0, Number(data.masa_manfaat_bulan) || 0);
  if (data.nilai_residu !== undefined) payload.nilai_residu = Math.max(0, Number(data.nilai_residu) || 0);
  if (data.tanggal_mulai_penyusutan !== undefined) payload.tanggal_mulai_penyusutan = toTimestamp(data.tanggal_mulai_penyusutan);
  if (data.lokasi !== undefined) payload.lokasi = cleanText(data.lokasi) ?? '';
  if (data.supplier !== undefined) payload.supplier = cleanText(data.supplier) ?? '';
  if (data.metode_pembayaran !== undefined) payload.metode_pembayaran = data.metode_pembayaran;
  if (data.nomor_invoice !== undefined) payload.nomor_invoice = cleanText(data.nomor_invoice) ?? '';
  if (data.kondisi !== undefined) payload.kondisi = data.kondisi;
  if (data.catatan !== undefined) payload.catatan = cleanText(data.catatan) ?? '';
  payload.total_harga = totalHarga;

  await runTransaction(db, async (transaction) => {
    // Firestore mewajibkan semua baca sebelum tulis di dalam transaksi.
    const transaksiSnap = transaksiTerkait && kasBerubah
      ? await transaction.get(doc(db, COL, transaksiTerkait))
      : null;
    transaction.update(asetRef, payload);
    if (transaksiSnap?.exists()) {
      transaction.update(transaksiSnap.ref, {
        nominal: totalHarga,
        tanggal: toTimestamp(tanggalBeli),
        deskripsi: `Pembelian aset: ${namaAset}`,
        updatedAt: serverTimestamp(),
      });
    }
  });
}

/**
 * Menghapus aset beserta transaksi pembelian yang dibuat bersamanya, sehingga
 * kas kembali seperti sebelum aset dicatat. Aset yang dijual atau rusak
 * sebaiknya diubah kondisinya, bukan dihapus.
 */
export async function deleteAsetPerusahaan(id: string): Promise<void> {
  const asetRef = doc(db, COL_ASET, id);
  const snap = await getDoc(asetRef);
  if (!snap.exists()) return;
  const aset = { id: snap.id, ...snap.data() } as AsetPerusahaan;
  if (aset.transaksi_id) await pastikanPeriodeTerbuka(aset.tanggal_beli);
  await runTransaction(db, async (transaction) => {
    if (aset.transaksi_id) transaction.delete(doc(db, COL, aset.transaksi_id));
    transaction.delete(asetRef);
  });
}

export async function getAsetPerusahaan(): Promise<AsetPerusahaan[]> {
  const snap = await liveDocs(query(collection(db, COL_ASET), orderBy('tanggal_beli', 'desc')));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }) as AsetPerusahaan);
}

export async function getAsetPerusahaanPage(
  cursor: FirestoreCursor,
  pageSize = 25,
): Promise<CursorPage<AsetPerusahaan>> {
  return getCursorPage(
    query(collection(db, COL_ASET), orderBy('tanggal_beli', 'desc')),
    cursor,
    (d) => ({ id: d.id, ...d.data() }) as AsetPerusahaan,
    pageSize,
  );
}
