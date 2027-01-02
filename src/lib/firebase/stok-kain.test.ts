import { describe, expect, it } from 'vitest';
import { bisaDikoreksi, hitungKoreksiRestock, periksaRestock } from './stok-kain';
import type { RiwayatStokKain } from '$lib/types';

describe('hitungKoreksiRestock', () => {
  it('membetulkan koma yang salah', () => {
    expect(hitungKoreksiRestock(9880.2, 9568, 956.8, 12500)).toEqual({ selisih: -8611.2, stokBaru: 1269, nominal: 11_960_000 });
  });
  it('jumlah 0 membatalkan restock dan kasnya', () => {
    expect(hitungKoreksiRestock(950, 327, 0, 18850)).toEqual({ selisih: -327, stokBaru: 623, nominal: 0 });
  });
  it('hanya harga yang berubah', () => {
    expect(hitungKoreksiRestock(510, 345, 345, 18750)).toEqual({ selisih: 0, stokBaru: 510, nominal: 6_468_750 });
  });
  it('menolak stok minus dan angka tidak valid', () => {
    expect(() => hitungKoreksiRestock(100, 327, 0, 1)).toThrow('Stok tidak cukup');
    expect(() => hitungKoreksiRestock(100, 1, -1, 1)).toThrow();
    expect(() => hitungKoreksiRestock(100, 1, NaN, 1)).toThrow();
  });
});

describe('periksaRestock', () => {
  const kini = Date.parse('2027-01-02T10:00:00Z');
  const r = (jumlah: number, jamLalu: number, lain: Partial<RiwayatStokKain> = {}) =>
    ({ tipe: 'restock', jumlah, stok_sebelum: 0, stok_sesudah: jumlah, timestamp: { toMillis: () => kini - jamLalu * 36e5 }, ...lain }) as RiwayatStokKain;

  it('menandai harga kelebihan atau kekurangan nol', () => {
    expect(periksaRestock(100, 187_500, 18_750, [], kini)).toHaveLength(1);
    expect(periksaRestock(100, 1_875, 18_750, [], kini)).toHaveLength(1);
  });
  it('menandai jumlah kehilangan koma dan restock kembar', () => {
    expect(periksaRestock(9568, 12_500, 12_500, [r(1100, 100)], kini)).toHaveLength(1);
    expect(periksaRestock(1257, 18_800, 18_800, [r(1257, 0.1)], kini)).toHaveLength(1);
  });
  it('diam untuk restock wajar', () => {
    expect(periksaRestock(500, 19_000, 18_750, [r(400, 48), r(500, 48)], kini)).toEqual([]);
    expect(periksaRestock(500, 0, undefined, [], kini)).toEqual([]);
    expect(periksaRestock(500, 18_750, 18_750, [r(500, 1, { jumlah_dikoreksi: 0 })], kini)).toEqual([]);
  });
  it('kain yang kembali dari batch bukan pembelian', () => {
    expect(bisaDikoreksi(r(10, 1, { batch_id: 'b' }))).toBe(false);
    expect(bisaDikoreksi(r(10, 1, { tipe: 'stok_awal' }))).toBe(true);
  });
});
