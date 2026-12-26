// npx vitest run src/lib/scan
import { describe, expect, test } from 'vitest';
import type { KodeBarang, ModelBaju, ModelHijab, StokHijab, SumberProduksi } from '../types';
import { code128 } from './code128';
import { buatKode, daftarVarian, kunciVarian } from './kode';
import { bajuUntukHijab, itemBaju, itemHijab, itemSet, kurangiPcs, selisihStok, tambahPcs, type BarisScan } from './keluar';

const warna = (id: string, nama: string) => ({ warna_id: id, nama_warna: nama, kode_hex: '#000' });
const luna = {
  id: 'luna', nama_model: 'Luna', aktif: true, ukuran_tersedia: ['S/M', 'L/XL'],
  warna_tersedia: [warna('w1', 'Hitam'), warna('w2', 'Navy')], harga_produksi: 50,
  varian_penjualan: [{
    id: 'set', nama_varian: 'Luna Set', aktif: true,
    komponen: [
      { tipe: 'model_baju', ref_id: 'luna', nama: 'Luna', jumlah: 1, kelola_stok: true },
      { tipe: 'aksesori', nama: 'Pashmina', model_hijab_id: 'pas', jumlah: 1, kelola_stok: true, stok_hijab_per_warna: { w1: 'pas-hitam' } },
    ],
  }],
} as unknown as ModelBaju;
const lunar = { ...luna, id: 'lunar', nama_model: 'Lunar', varian_penjualan: [] } as ModelBaju;
const menumpang = { ...luna, id: 'x', nama_model: 'Luna Paket', stok_model_id: 'luna' } as ModelBaju;
const hijabs = [{ id: 'pas', nama_hijab: 'Pashmina', harga_jual: 30, harga_produksi: 20, aktif: true }] as ModelHijab[];
const stokHijab = [
  { id: 'pas-hitam', model_hijab_id: 'pas', nama_hijab: 'Pashmina', nama_warna: 'Hitam' },
  { id: 'pas-merah', model_hijab_id: 'pas', nama_hijab: 'Pashmina', nama_warna: 'Merah' },
] as StokHijab[];

const kode = buatKode(daftarVarian([luna, lunar, menumpang], [], stokHijab), []);
const cari = (id: string) => kode.find((k) => k.id === id) as KodeBarang;
const gabung = (lama: SumberProduksi[] | undefined, lot: SumberProduksi) => [...(lama ?? []), lot];

describe('kode barang', () => {
  test('terbaca, unik, dan tidak dibuat untuk model yang menumpang stok', () => {
    expect(cari('LUNA-HIT-SM')).toMatchObject({ model_id: 'luna', nama_warna: 'Hitam', ukuran: 'S/M' });
    expect(cari('LUN2-NAV-LXL').model_id).toBe('lunar');
    expect(cari('HJB-PASH-MER').stok_hijab_id).toBe('pas-merah');
    expect(new Set(kode.map((k) => k.id)).size).toBe(kode.length);
    expect(kode.some((k) => k.model_id === 'x')).toBe(false);
  });
  test('kode lama tetap walau model berganti nama', () => {
    const ganti = daftarVarian([{ ...luna, nama_model: 'Aurora', ukuran_tersedia: ['S/M', 'L/XL', 'XXL'] }], [], []);
    const baru = buatKode(ganti, kode);
    expect(baru.map((k) => k.id)).toEqual(['LUNA-HIT-XXL', 'LUNA-NAV-XXL']);
    expect(baru.some((k) => kode.some((l) => kunciVarian(l) === kunciVarian(k)))).toBe(false);
  });
  test('banyak model berawalan sama tetap unik', () => {
    const banyak = Array.from({ length: 120 }, (_, i) => ({ ...luna, id: `m${i}`, nama_model: 'Luna' }) as ModelBaju);
    const hasil = buatKode(daftarVarian(banyak, [], []), []);
    expect(new Set(hasil.map((k) => k.id)).size).toBe(120 * 4);
    expect(Math.max(...hasil.map((k) => k.id.length))).toBeLessThanOrEqual(12);
  });
});

test('code 128: lebar benar dan karakter di luar ASCII ditolak', () => {
  const lebar = code128('LUNA-HIT-SM').reduce((a, b) => a + b, 0);
  expect(lebar).toBe(11 * (11 + 2) + 13);
  expect(() => code128('é')).toThrow();
});

describe('pasangan hijab', () => {
  const baris = (b: Partial<BarisScan>): BarisScan => ({ id: '1', waktu: 0, kode: '', judul: '', status: 'ok', jenis: 'baju', tujuan: 'Shopee', data: {}, ...b });
  test('hanya baju tepat sebelumnya, tujuan sama, belum punya hijab', () => {
    expect(bajuUntukHijab([baris({ id: 'a' })], 'Shopee')?.id).toBe('a');
    expect(bajuUntukHijab([baris({})], 'TikTok')).toBeNull();
    expect(bajuUntukHijab([baris({ data: { hijab: {} } })], 'Shopee')).toBeNull();
    expect(bajuUntukHijab([baris({ jenis: 'hijab' }), baris({})], 'Shopee')).toBeNull();
    expect(bajuUntukHijab([], 'Shopee')).toBeNull();
  });
  test('scan gagal: hijab boleh diulang, baju/kode asing memutus pasangan', () => {
    expect(bajuUntukHijab([baris({ status: 'gagal', jenis: 'hijab' }), baris({ id: 'a' })], 'Shopee')?.id).toBe('a');
    expect(bajuUntukHijab([baris({ status: 'gagal' }), baris({})], 'Shopee')).toBeNull();
    expect(bajuUntukHijab([baris({ status: 'gagal', jenis: undefined }), baris({})], 'Shopee')).toBeNull();
    expect(bajuUntukHijab([baris({ status: 'batal' }), baris({ id: 'a' })], 'Shopee')?.id).toBe('a');
  });
});

describe('catatan harian', () => {
  const baju = itemBaju(cari('LUNA-HIT-SM'), [luna]);
  const set = itemSet(cari('LUNA-HIT-SM'), cari('HJB-PASH-MER'), [luna], hijabs);

  test('set memakai hijab yang di-scan, bukan pemetaan warna', () => {
    const aksesori = set.komponen_varian!.find((k) => k.tipe === 'aksesori')!;
    expect(aksesori.stok_hijab_id).toBe('pas-merah');
    expect(aksesori.stok_hijab_per_warna).toBeUndefined();
    expect(set.detail_keluar[0].harga_produksi).toBe(70);
    expect(() => itemSet(cari('LUN2-HIT-SM'), cari('HJB-PASH-MER'), [lunar], hijabs)).toThrow(/tidak punya varian set/);
  });
  test('selisih stok', () => {
    expect(selisihStok(undefined, baju).baju).toBe(-1);
    const jadiSet = selisihStok(baju, set);
    expect(jadiSet.baju).toBe(0);
    expect(jadiSet.hijab.get('pas-merah')).toBe(-1);
    expect(selisihStok(set).baju).toBe(1);
    const satuan = selisihStok(undefined, itemHijab(cari('HJB-PASH-HIT'), hijabs));
    expect([satuan.baju, satuan.hijab.get('pas-hitam')]).toEqual([0, -1]);
  });
  test('barang sama digabung, harga beda dipisah', () => {
    const lain = itemBaju(cari('LUNA-HIT-LXL'), [luna]);
    let items = [baju, baju, lain, set].reduce((acc, i) => tambahPcs(acc, i, gabung), [] as (typeof baju)[]);
    expect(items.map((i) => i.total_pcs)).toEqual([3, 1]);
    const mahal = { ...baju, detail_keluar: [{ ...baju.detail_keluar[0], harga_jual: 999 }] };
    items = tambahPcs(items, mahal, gabung);
    expect(items).toHaveLength(3);
    items = kurangiPcs(items, mahal).items;
    items = kurangiPcs(items, baju).items;
    expect(items.map((i) => i.total_pcs)).toEqual([2, 1]);
  });
  test('membatalkan semua mengosongkan catatan, dan tidak bisa dua kali', () => {
    const { items } = kurangiPcs([baju], baju);
    expect(items).toEqual([]);
    expect(() => kurangiPcs(items, baju)).toThrow(/sudah dibatalkan/);
  });
  test('lot produksi kembali hanya kalau pcs itu memang berlot', () => {
    const lot = { batch_id: 'b1', jumlah_pcs: 1 };
    const berlot = { ...baju, detail_keluar: [{ ...baju.detail_keluar[0], sumber: [lot] }] };
    const items = tambahPcs([berlot], baju, gabung); // 2 pcs, 1 berlot
    const pertama = kurangiPcs(items, baju);
    expect(pertama.lot).toBeUndefined();
    expect(kurangiPcs(pertama.items, baju).lot).toEqual(lot);
  });
});
