import { describe, expect, it } from 'vitest';
import { kodeBatch, kodeDasar } from './kode-batch';
import type { BatchProduksi } from './types';

type Data = Parameters<typeof kodeDasar>[0];
const tanggal = new Date(2026, 11, 13);
const baju = {
  nama_model: 'Gamis Aisyah',
  nama_warna: 'Hitam',
  detail_ukuran: [{ ukuran: 'S/M', jumlah_pcs: 5 }],
};

describe('kode batch', () => {
  it('kode baju, tanggal, warna, ukuran', () => {
    expect(kodeDasar(baju as Data, tanggal)).toBe('GAIS-131226-HIT-SM');
  });

  it('beberapa ukuran digabung, ukuran kosong dilewati, warna dua kata', () => {
    const data = {
      nama_model: 'Amira',
      nama_warna: 'Biru Dongker',
      detail_ukuran: [
        { ukuran: 'XS', jumlah_pcs: 0 },
        { ukuran: 'M', jumlah_pcs: 2 },
        { ukuran: 'L/XL', jumlah_pcs: 3 },
      ],
    };
    expect(kodeDasar(data as Data, tanggal)).toBe('AMIR-131226-BDO-SM+LXL');
  });

  it('hijab tanpa ukuran', () => {
    expect(kodeDasar({ ...baju, jenis_produk: 'hijab', detail_ukuran: [] } as Data, tanggal)).toBe('GAIS-131226-HIT');
  });

  it('batch lama tetap punya id yang berbeda', () => {
    const lama = { ...baju, id: 'ab12xyz', createdAt: { toDate: () => tanggal } } as unknown as BatchProduksi;
    expect(kodeBatch(lama)).toBe('GAIS-131226-HIT-SM-AB12');
    expect(kodeBatch({ ...lama, kode_batch: 'X-1' })).toBe('X-1');
  });
});
