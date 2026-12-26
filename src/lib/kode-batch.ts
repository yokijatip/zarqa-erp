// ID batch yang terbaca: KODEBAJU-DDMMYY-WARNA-UKURAN, mis. GAIS-131226-HIT-SM.
// Disimpan di `batch_produksi.kode_batch`. Aturannya harus identik dengan
// `KodeBatch.kt` di repo Android.
import { canonicalUkuran, type BatchProduksi } from './types';

/** Inisial kata-kata awal + beberapa huruf kata terakhir: "Gamis Aisyah" -> "GAIS". */
export function singkat(teks: string, panjang: number): string {
  const kata = teks.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
  const akhir = kata.pop();
  if (!akhir) return '';
  const inisial = kata.map((k) => k[0]).join('').slice(0, panjang - 1);
  return inisial + akhir.slice(0, panjang - inisial.length);
}

type DataKode = Pick<BatchProduksi, 'nama_model' | 'nama_warna' | 'jenis_produk' | 'detail_ukuran'>;

export function kodeDasar(data: DataKode, tanggal: Date): string {
  const dua = (n: number) => String(n).padStart(2, '0');
  const tgl = dua(tanggal.getDate()) + dua(tanggal.getMonth() + 1) + dua(tanggal.getFullYear() % 100);
  const ukuran = data.jenis_produk === 'hijab'
    ? ''
    : (data.detail_ukuran ?? [])
        .filter((d) => d.jumlah_pcs > 0)
        .map((d) => canonicalUkuran(d.ukuran).replace('/', ''))
        .join('+');
  return [singkat(data.nama_model ?? '', 4) || 'BATCH', tgl, singkat(data.nama_warna ?? '', 3), ukuran]
    .filter(Boolean)
    .join('-');
}

/** Batch lama tanpa `kode_batch` memakai tanggal dibuat + 4 huruf id dokumen. */
export function kodeBatch(batch: BatchProduksi): string {
  if (batch.kode_batch) return batch.kode_batch;
  const tanggal = batch.createdAt?.toDate?.() ?? new Date();
  return `${kodeDasar(batch, tanggal)}-${batch.id.slice(0, 4).toUpperCase()}`;
}
