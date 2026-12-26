import { kodeBarangCache, modelBajuCache } from '$lib/stores/data-cache.svelte';
import type { KodeBarang } from '$lib/types';

/** Cari barang dari isi barcode. Kode yang baru dicetak di komputer lain dicari ulang ke server. */
export async function cariBarang(kode: string): Promise<KodeBarang> {
  const cocok = (k: KodeBarang) => k.id === kode;
  const barang = (await kodeBarangCache.get()).find(cocok) ?? (await kodeBarangCache.get(true)).find(cocok);
  if (!barang) throw new Error('Kode tidak dikenal. Pakai label dari menu Label Barcode.');
  // Tanpa cek ini, label model yang sudah dihapus akan membuat stok tanpa model.
  if (barang.jenis === 'baju' && !(await modelBajuCache.get()).some((m) => m.id === barang.model_id)) {
    throw new Error(`Model ${barang.nama_model} sudah dihapus`);
  }
  return barang;
}
