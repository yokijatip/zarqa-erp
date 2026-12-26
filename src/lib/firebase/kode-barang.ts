import { collection, doc, runTransaction, serverTimestamp } from 'firebase/firestore';
import { db } from './config';
import { liveDocs } from './live';
import type { KodeBarang } from '$lib/types';

const COL = 'kode_barang';

export async function getKodeBarangList(): Promise<KodeBarang[]> {
  const snap = await liveDocs(collection(db, COL));
  return snap.docs.map((d) => ({ ...d.data(), id: d.id }) as KodeBarang);
}

/** Simpan kode baru. Kode yang sudah ada tidak pernah ditimpa: labelnya mungkin sudah menempel. */
export async function simpanKodeBarang(kode: KodeBarang[]): Promise<void> {
  for (let i = 0; i < kode.length; i += 100) {
    const bagian = kode.slice(i, i + 100);
    await runTransaction(db, async (transaction) => {
      const ada = await Promise.all(bagian.map((k) => transaction.get(doc(db, COL, k.id))));
      if (ada.some((d) => d.exists())) {
        throw new Error('Kode baru saja dibuat di komputer lain. Tekan Perbarui lalu cetak lagi.');
      }
      for (const { id, ...data } of bagian) {
        transaction.set(doc(db, COL, id), { ...data, createdAt: serverTimestamp() });
      }
    });
  }
}
