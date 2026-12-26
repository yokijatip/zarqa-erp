// src/lib/finance/ledger.ts
//
// Satu-satunya tempat aturan hitung keuangan. Dipakai oleh halaman Keuangan
// dan Dashboard supaya angka kas/laba selalu sama di mana pun ditampilkan.
//
// Aturan dasar:
// - Penjualan dicatat dari barang keluar (status "keluar"), nilai BERSIH setelah
//   biaya admin marketplace. Barang pending belum dihitung.
// - Kas masuk dianggap terjadi pada tanggal barang keluar.
// - Pembelian kain/bahan baku dan aset hanya mengurangi KAS. Biayanya masuk
//   laba rugi lewat HPP (bahan baku) dan penyusutan (aset).
// - Gaji produksi (Cutting/Jahit/Steam) sudah termasuk HPP; gaji reguler adalah
//   beban operasional.
// - Kas dihitung mulai dari saldo awal (cutover) atau saldo akhir tutup buku
//   terakhir sebelum periode.

import { hitungPenyusutanPeriode, kategoriLabel, transaksiBerdampakLabaRugi } from '$lib/firebase/keuangan';
import { hargaJualUntukUkuran, hargaProduksiUntukUkuran } from '$lib/sales/penjualan';
import type { PembayaranGajiRecord } from '$lib/firebase/penggajian';
import type {
  AsetPerusahaan,
  BarangKeluar,
  BarangKeluarItem,
  ModelBaju,
  SaldoAwalKeuangan,
  TipeTransaksiKeuangan,
  TransaksiKeuangan,
  TutupBukuTahunan,
  UserProfile,
} from '$lib/types';

export type DateRange = { start: Date; end: Date } | null;

export type FinanceLine = {
  source: 'penjualan' | 'manual' | 'gaji';
  id?: string;
  tanggal: Date | null;
  tipe: TipeTransaksiKeuangan;
  kategori: string;
  deskripsi: string;
  /** Penjualan: nilai bersih setelah biaya admin. Lainnya: nominal transaksi. */
  nominal: number;
  nilaiBruto?: number;
  biayaAdmin?: number;
  kanal?: string;
  jenisGaji?: 'produksi' | 'reguler';
  karyawanUid?: string;
  hpp?: number;
  labaKotor?: number;
  referensi?: string;
  isInventoryPurchase?: boolean;
  isAssetPurchase?: boolean;
  isNonProfitIncome?: boolean;
  isEquityDistribution?: boolean;
  isLocked?: boolean;
};

export type KonteksKas = {
  saldoAwal: SaldoAwalKeuangan | null;
  tutupBuku: TutupBukuTahunan[];
};

const HARI_MS = 86_400_000;

export function toDate(value: any): Date | null {
  if (!value) return null;
  const date = value.toDate ? value.toDate() : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function awalHari(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export function dalamRentang(value: Date | null, range: DateRange): boolean {
  if (!range) return true;
  if (!value) return false;
  return value >= range.start && value <= range.end;
}

export function normalizeBarangKeluarItems(keluar: BarangKeluar): BarangKeluarItem[] {
  if (keluar.items?.length) return keluar.items;
  return [
    {
      model_id: keluar.model_id,
      nama_model: keluar.nama_model,
      nama_warna: keluar.nama_warna,
      kode_hex_warna: keluar.kode_hex_warna,
      detail_keluar: keluar.detail_keluar,
      total_pcs: keluar.total_pcs,
      status: 'keluar',
      tujuan: keluar.tujuan,
      nama_reseller: keluar.nama_reseller,
      keterangan: keluar.keterangan,
    },
  ];
}

// ─── Baris transaksi ────────────────────────────────────────────

export function buildSalesLines(barangKeluar: BarangKeluar[], modelList: ModelBaju[]): FinanceLine[] {
  const modelMap = new Map(modelList.map((m) => [m.id, m]));
  const modelNameMap = new Map(modelList.map((m) => [m.nama_model.toLowerCase(), m]));
  const lines: FinanceLine[] = [];

  for (const keluar of barangKeluar) {
    const items = normalizeBarangKeluarItems(keluar).filter((item) => item.status !== 'pending');
    let pendapatan = 0;
    let nilaiBruto = 0;
    let biayaAdmin = 0;
    let hpp = 0;
    let totalPcs = 0;
    const modelNames = new Set<string>();

    for (const item of items) {
      const model = modelMap.get(item.model_id) ?? modelNameMap.get(item.nama_model.toLowerCase());

      if (item.jenis_produk === 'hijab') {
        const pcs = Math.max(0, item.total_pcs);
        const hargaJual = Math.max(0, item.harga_jual_per_pcs ?? 0);
        const persen = Math.min(100, Math.max(0, item.biaya_admin_persen ?? 0));
        const hargaBersih = Math.max(0, item.harga_jual_bersih_per_pcs ?? hargaJual * (1 - persen / 100));
        nilaiBruto += pcs * hargaJual;
        pendapatan += pcs * hargaBersih;
        biayaAdmin += pcs * Math.max(0, hargaJual - hargaBersih);
        hpp += pcs * Math.max(0, item.harga_produksi_per_pcs ?? 0);
        totalPcs += pcs;
        modelNames.add(item.nama_model);
        continue;
      }

      for (const detail of item.detail_keluar) {
        const hargaJual = detail.harga_jual && detail.harga_jual > 0
          ? detail.harga_jual
          : hargaJualUntukUkuran(model, detail.ukuran);
        const persen = Math.min(100, Math.max(0, detail.biaya_admin_persen ?? item.biaya_admin_persen ?? 0));
        // 0 = harga belum diisi saat dicatat; ikut harga model seperti hargaJual di atas.
        const hargaBersih = detail.harga_jual_bersih && detail.harga_jual_bersih > 0
          ? detail.harga_jual_bersih
          : hargaJual * (1 - persen / 100);
        nilaiBruto += detail.jumlah_pcs * hargaJual;
        pendapatan += detail.jumlah_pcs * hargaBersih;
        biayaAdmin += detail.jumlah_pcs * Math.max(0, hargaJual - hargaBersih);
        hpp += detail.jumlah_pcs * (detail.harga_produksi && detail.harga_produksi > 0
          ? detail.harga_produksi
          : hargaProduksiUntukUkuran(model, detail.ukuran));
      }
      totalPcs += item.total_pcs;
      modelNames.add(item.nama_model);
    }
    if (totalPcs <= 0) continue;

    const tujuan = keluar.tujuan || items[0]?.tujuan || '-';
    const modelText = modelNames.size <= 1 ? [...modelNames][0] ?? keluar.nama_model : `${modelNames.size} model`;
    lines.push({
      source: 'penjualan',
      tanggal: toDate(keluar.tanggal_keluar),
      tipe: 'pemasukan',
      kategori: 'Penjualan',
      deskripsi: `Barang keluar ke ${tujuan}: ${modelText} (${totalPcs} pcs)`,
      nominal: pendapatan,
      nilaiBruto,
      biayaAdmin,
      kanal: tujuan,
      hpp,
      labaKotor: pendapatan - hpp,
      referensi: keluar.id,
    });
  }
  return lines;
}

export function buildManualLines(transaksi: TransaksiKeuangan[]): FinanceLine[] {
  return transaksi.map((trx) => ({
    source: 'manual' as const,
    id: trx.id,
    tanggal: toDate(trx.tanggal),
    tipe: trx.tipe,
    kategori: kategoriLabel(trx.tipe, trx.kategori),
    deskripsi: trx.deskripsi,
    nominal: trx.nominal,
    referensi: trx.referensi,
    isInventoryPurchase:
      trx.tipe === 'pengeluaran' &&
      trx.kategori !== 'aset' &&
      (trx.kategori === 'bahan_baku' || trx.jenis_transaksi === 'pembelian_persediaan'),
    isAssetPurchase:
      trx.tipe === 'pengeluaran' && (trx.kategori === 'aset' || trx.jenis_transaksi === 'pembelian_aset'),
    isNonProfitIncome:
      trx.tipe === 'pemasukan' &&
      (trx.dampak_laba_rugi === false || !transaksiBerdampakLabaRugi(trx.tipe, trx.kategori)),
    isEquityDistribution: trx.tipe === 'pengeluaran' && trx.kategori === 'pembagian_laba',
    isLocked:
      trx.tipe === 'pengeluaran' &&
      trx.kategori === 'pembagian_laba' &&
      (trx.referensi ?? '').startsWith('tutup_buku:'),
  }));
}

export function buildPayrollLines(pembayaranGaji: PembayaranGajiRecord[]): FinanceLine[] {
  return pembayaranGaji.map((gaji) => ({
    source: 'gaji' as const,
    id: gaji.id,
    tanggal: gaji.created_at ? toDate(gaji.created_at) : toDate(gaji.periode_end),
    tipe: 'pengeluaran' as const,
    kategori: 'Gaji',
    deskripsi: `Gaji ${gaji.karyawan_nama} (${gaji.divisi})`,
    nominal: gaji.total_gaji,
    jenisGaji: (['Cutting', 'Jahit', 'Steam'].includes(String(gaji.divisi)) ? 'produksi' : 'reguler') as
      | 'produksi'
      | 'reguler',
    karyawanUid: gaji.karyawan_uid,
    referensi: gaji.id,
  }));
}

export function gabungkanBaris(...groups: FinanceLine[][]): FinanceLine[] {
  return groups
    .flat()
    .sort((a, b) => (b.tanggal?.getTime() ?? 0) - (a.tanggal?.getTime() ?? 0));
}

// ─── Kas ────────────────────────────────────────────────────────

/** Selisih kas satu baris: positif = masuk, negatif = keluar. */
export function arusKasBaris(line: FinanceLine): number {
  if (line.source === 'penjualan') return line.nominal;
  if (line.source === 'gaji') return -line.nominal;
  return line.tipe === 'pemasukan' ? line.nominal : -line.nominal;
}

function tentukanDasarKas(range: DateRange, ctx: KonteksKas): { nilai: number; mulaiHari: number | null } {
  if (range) {
    const startDay = awalHari(range.start);
    const sebelumnya = ctx.tutupBuku
      .map((book) => ({ book, tanggal: toDate(book.tanggal_tutup) }))
      .filter(({ tanggal }) => tanggal && awalHari(tanggal) < startDay)
      .sort((a, b) => (b.tanggal?.getTime() ?? 0) - (a.tanggal?.getTime() ?? 0))[0];
    if (sebelumnya?.tanggal) {
      return {
        nilai: sebelumnya.book.saldo_awal_tahun_berikutnya?.saldo_kas ?? sebelumnya.book.saldo_kas_akhir ?? 0,
        mulaiHari: awalHari(sebelumnya.tanggal) + HARI_MS,
      };
    }
  }
  const cutover = ctx.saldoAwal?.tanggal ? toDate(ctx.saldoAwal.tanggal) : null;
  if (ctx.saldoAwal && cutover) {
    const cutoverHari = awalHari(cutover);
    if (!range || cutoverHari <= awalHari(range.end)) {
      return { nilai: ctx.saldoAwal.saldo_kas, mulaiHari: cutoverHari };
    }
  }
  return { nilai: 0, mulaiHari: null };
}

/** Baris yang benar-benar menggerakkan kas pada periode (setelah titik awal kas). */
export function barisKasPeriode(lines: FinanceLine[], range: DateRange, ctx: KonteksKas): FinanceLine[] {
  const dasar = tentukanDasarKas(range, ctx);
  return lines.filter((line) => {
    if (!dalamRentang(line.tanggal, range)) return false;
    if (dasar.mulaiHari === null) return true;
    return Boolean(line.tanggal) && awalHari(line.tanggal as Date) >= dasar.mulaiHari;
  });
}

export type RingkasanKas = {
  saldoAwal: number;
  masuk: number;
  keluar: number;
  saldoAkhir: number;
  masukPenjualan: number;
  masukLain: number;
  keluarOperasional: number;
  keluarBahanBaku: number;
  keluarAset: number;
  keluarGaji: number;
  keluarPembagianLaba: number;
  /** Ada saldo awal / tutup buku sebagai titik awal kas? */
  punyaSaldoPembuka: boolean;
};

/**
 * Kas pada satu periode. Saldo awal periode = titik awal (saldo awal migrasi
 * atau saldo tutup buku) + semua pergerakan kas sejak titik itu sampai
 * sebelum periode dimulai.
 */
export function hitungKas(lines: FinanceLine[], range: DateRange, ctx: KonteksKas): RingkasanKas {
  const dasar = tentukanDasarKas(range, ctx);
  const sesudahDasar = (line: FinanceLine) => {
    if (dasar.mulaiHari === null) return true;
    if (!line.tanggal) return false;
    return awalHari(line.tanggal) >= dasar.mulaiHari;
  };

  let saldoAwal = dasar.nilai;
  if (range) {
    const startDay = awalHari(range.start);
    for (const line of lines) {
      if (!line.tanggal || !sesudahDasar(line)) continue;
      if (awalHari(line.tanggal) < startDay) saldoAwal += arusKasBaris(line);
    }
  }

  const ringkas: RingkasanKas = {
    saldoAwal,
    masuk: 0,
    keluar: 0,
    saldoAkhir: 0,
    masukPenjualan: 0,
    masukLain: 0,
    keluarOperasional: 0,
    keluarBahanBaku: 0,
    keluarAset: 0,
    keluarGaji: 0,
    keluarPembagianLaba: 0,
    punyaSaldoPembuka: dasar.mulaiHari !== null,
  };

  for (const line of lines) {
    if (!dalamRentang(line.tanggal, range) || !sesudahDasar(line)) continue;
    if (line.source === 'penjualan') {
      ringkas.masukPenjualan += line.nominal;
    } else if (line.source === 'gaji') {
      ringkas.keluarGaji += line.nominal;
    } else if (line.tipe === 'pemasukan') {
      ringkas.masukLain += line.nominal;
    } else if (line.isEquityDistribution) {
      ringkas.keluarPembagianLaba += line.nominal;
    } else if (line.isAssetPurchase) {
      ringkas.keluarAset += line.nominal;
    } else if (line.isInventoryPurchase) {
      ringkas.keluarBahanBaku += line.nominal;
    } else {
      ringkas.keluarOperasional += line.nominal;
    }
  }
  ringkas.masuk = ringkas.masukPenjualan + ringkas.masukLain;
  ringkas.keluar =
    ringkas.keluarOperasional +
    ringkas.keluarBahanBaku +
    ringkas.keluarAset +
    ringkas.keluarGaji +
    ringkas.keluarPembagianLaba;
  ringkas.saldoAkhir = ringkas.saldoAwal + ringkas.masuk - ringkas.keluar;
  return ringkas;
}

// ─── Laba rugi ──────────────────────────────────────────────────

/**
 * Estimasi gaji karyawan reguler untuk satu periode. Periode dipotong sampai
 * hari ini (bulan yang belum terjadi tidak dihitung). Tanpa periode ("Semua")
 * tidak ada estimasi — hanya gaji yang benar-benar sudah dibayar.
 */
export function estimasiGajiPeriode(
  nominal: number,
  tipe: string,
  range: DateRange,
  sekarang: Date = new Date(),
): number {
  if (!range) return 0;
  const akhir = range.end > sekarang ? sekarang : range.end;
  if (akhir < range.start) return 0;
  // Jumlah hari kalender, termasuk hari pertama dan terakhir.
  const hari = Math.round((awalHari(akhir) - awalHari(range.start)) / HARI_MS) + 1;
  if (tipe === 'harian') return nominal * hari;
  if (tipe === 'mingguan') return nominal * Math.ceil(hari / 7);
  if (tipe === 'tahunan') return Math.round((nominal / 365) * hari);
  // Bulanan dibagi panjang bulannya, supaya satu bulan penuh pas satu kali gaji.
  let total = 0;
  const d = new Date(range.start);
  for (let i = 0; i < hari; i++, d.setDate(d.getDate() + 1)) {
    total += nominal / new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  }
  return Math.round(total);
}

export type BarisGajiReguler = { uid: string; nama: string; role: string; tipe: string; nominal: number };

export function hitungGajiRegulerEstimasi(karyawan: UserProfile[], range: DateRange): BarisGajiReguler[] {
  return karyawan
    .filter((k) => {
      const produksi = ['kepala_cutting', 'kepala_jahit', 'kepala_steam'].includes(k.role);
      return !produksi && k.role !== 'owner' && (k.status_kerja ?? 'aktif') === 'aktif' && (k.gaji_pokok ?? 0) > 0;
    })
    .map((k) => ({
      uid: k.uid,
      nama: k.name,
      role: k.role,
      tipe: k.tipe_penggajian ?? 'bulanan',
      nominal: estimasiGajiPeriode(k.gaji_pokok ?? 0, k.tipe_penggajian ?? 'bulanan', range),
    }))
    .filter((row) => row.nominal > 0);
}

export type RingkasanLabaRugi = {
  penjualanKotor: number;
  biayaAdmin: number;
  penjualan: number;
  hpp: number;
  labaKotor: number;
  marginKotor: number;
  pemasukanLain: number;
  bebanOperasional: number;
  gajiRegulerTerbayar: number;
  gajiRegulerEstimasi: number;
  gajiProduksiTerbayar: number;
  totalBebanGaji: number;
  penyusutan: number;
  labaBersih: number;
  jumlahTransaksiPenjualan: number;
};

/**
 * Laba rugi satu periode. `lines` sudah harus difilter ke periode yang sama
 * dengan `range` (lihat `filterBaris`).
 */
export function hitungLabaRugi(
  lines: FinanceLine[],
  range: DateRange,
  aset: AsetPerusahaan[],
  gajiRegulerRows: BarisGajiReguler[],
): RingkasanLabaRugi {
  const sales = lines.filter((l) => l.source === 'penjualan');
  const manual = lines.filter((l) => l.source === 'manual');
  const payroll = lines.filter((l) => l.source === 'gaji');

  const penjualan = sales.reduce((s, l) => s + l.nominal, 0);
  const biayaAdmin = sales.reduce((s, l) => s + (l.biayaAdmin ?? 0), 0);
  const hpp = sales.reduce((s, l) => s + (l.hpp ?? 0), 0);
  const pemasukanLain = manual
    .filter((l) => l.tipe === 'pemasukan' && !l.isNonProfitIncome)
    .reduce((s, l) => s + l.nominal, 0);
  const bebanOperasional = manual
    .filter((l) => l.tipe === 'pengeluaran' && !l.isInventoryPurchase && !l.isAssetPurchase && !l.isEquityDistribution)
    .reduce((s, l) => s + l.nominal, 0);
  const gajiRegulerTerbayar = payroll
    .filter((l) => l.jenisGaji === 'reguler')
    .reduce((s, l) => s + l.nominal, 0);
  const gajiProduksiTerbayar = payroll
    .filter((l) => l.jenisGaji === 'produksi')
    .reduce((s, l) => s + l.nominal, 0);
  const sudahDibayar = new Set(payroll.filter((l) => l.jenisGaji === 'reguler').map((l) => l.karyawanUid));
  const gajiRegulerEstimasi = gajiRegulerRows
    .filter((row) => !sudahDibayar.has(row.uid))
    .reduce((s, row) => s + row.nominal, 0);
  const totalBebanGaji = gajiRegulerTerbayar + gajiRegulerEstimasi;
  const penyusutan = aset.reduce((s, a) => s + hitungPenyusutanPeriode(a, range), 0);
  const labaKotor = penjualan - hpp;
  const labaBersih = labaKotor + pemasukanLain - bebanOperasional - totalBebanGaji - penyusutan;

  return {
    penjualanKotor: penjualan + biayaAdmin,
    biayaAdmin,
    penjualan,
    hpp,
    labaKotor,
    marginKotor: penjualan > 0 ? Math.round((labaKotor / penjualan) * 100) : 0,
    pemasukanLain,
    bebanOperasional,
    gajiRegulerTerbayar,
    gajiRegulerEstimasi,
    gajiProduksiTerbayar,
    totalBebanGaji,
    penyusutan,
    labaBersih,
    jumlahTransaksiPenjualan: sales.length,
  };
}

export function filterBaris(lines: FinanceLine[], range: DateRange): FinanceLine[] {
  return lines.filter((line) => dalamRentang(line.tanggal, range));
}

/** Label periode untuk ditampilkan di kartu, mis. "1 Des 2026 - 31 Des 2026" atau "Semua waktu". */
export function labelPeriode(range: DateRange): string {
  if (!range) return 'Semua waktu';
  const fmt = (d: Date) => d.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
  return `${fmt(range.start)} - ${fmt(range.end)}`;
}

/** Akhir hari dari tanggal tutup buku terbaru; data sampai titik ini terkunci. */
export function batasTutupBuku(tanggalTutup: (Date | null | undefined)[]): Date | null {
  const terakhir = Math.max(0, ...tanggalTutup.map((t) => t?.getTime() ?? 0));
  if (!terakhir) return null;
  const batas = new Date(terakhir);
  batas.setHours(23, 59, 59, 999);
  return batas;
}
