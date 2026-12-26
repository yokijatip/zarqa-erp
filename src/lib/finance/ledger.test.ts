import { describe, expect, it } from 'vitest';
import type { BarangKeluar, ModelBaju } from '$lib/types';
import { batasTutupBuku, buildSalesLines, estimasiGajiPeriode } from './ledger';

const rentang = (y: number, m: number, dari: number, sampai: number) => ({
  start: new Date(y, m, dari),
  end: new Date(y, m, sampai, 23, 59, 59, 999),
});
const sekarang = new Date(2027, 0, 1);

describe('estimasiGajiPeriode', () => {
  it('satu bulan penuh sama dengan satu kali gaji bulanan', () => {
    expect(estimasiGajiPeriode(3_000_000, 'bulanan', rentang(2026, 10, 1, 30), sekarang)).toBe(3_000_000);
    expect(estimasiGajiPeriode(3_100_000, 'bulanan', rentang(2026, 11, 1, 31), sekarang)).toBe(3_100_000);
  });

  it('menghitung hari kalender, bukan kelebihan satu hari', () => {
    expect(estimasiGajiPeriode(100_000, 'harian', rentang(2026, 11, 13, 13), sekarang)).toBe(100_000);
    expect(estimasiGajiPeriode(700_000, 'mingguan', rentang(2026, 10, 1, 7), sekarang)).toBe(700_000);
  });

  it('periode berjalan dipotong sampai hari ini', () => {
    expect(estimasiGajiPeriode(3_100_000, 'bulanan', rentang(2026, 11, 1, 31), new Date(2026, 11, 13, 2))).toBe(1_300_000);
  });
});

describe('buildSalesLines', () => {
  it('harga tersimpan 0 memakai harga model dikurangi biaya admin, bukan Rp0', () => {
    const model = { id: 'm1', nama_model: 'Lylia', harga_jual: 100_000 } as ModelBaju;
    const jual = (harga_jual: number, harga_jual_bersih: number) =>
      buildSalesLines(
        [{
          id: 'k1', model_id: 'm1', nama_model: 'Lylia', tujuan: 'Shopee', total_pcs: 2,
          detail_keluar: [{ ukuran: 'S/M', jumlah_pcs: 2, harga_jual, harga_jual_bersih, biaya_admin_persen: 25 }],
        } as unknown as BarangKeluar],
        [model],
      )[0];
    expect(jual(0, 0)).toMatchObject({ nominal: 150_000, biayaAdmin: 50_000 });
    expect(jual(120_000, 90_000)).toMatchObject({ nominal: 180_000, biayaAdmin: 60_000 });
  });
});

describe('batasTutupBuku', () => {
  it('mengunci sampai akhir hari tutup terbaru', () => {
    const batas = batasTutupBuku([new Date(2025, 11, 31), new Date(2026, 5, 30, 9), null]);
    expect(batas).toEqual(new Date(2026, 5, 30, 23, 59, 59, 999));
    expect(batasTutupBuku([])).toBeNull();
  });
});
