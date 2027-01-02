import { auth } from './config';

/** Pelaku perubahan stok, untuk halaman Aktivitas. Namanya dicari dari uid saat ditampilkan. */
export const pelaku = () => (auth.currentUser ? { dicatat_oleh_uid: auth.currentUser.uid } : {});

// Helper kecil untuk dokumen stok yang punya alias ukuran lama (S, M, L, XL, M/S).
// Bila lebih dari satu dokumen cocok, pakai yang stoknya paling banyak supaya
// pengurangan stok tidak mengenai dokumen sisa yang kosong.
export function pilihDokumenStok<T extends { data(): unknown }>(docs: T[]): T {
  return docs.reduce((terbaik, kandidat) => {
    const stok = (d: T) => Number((d.data() as { stok_tersedia?: number }).stok_tersedia) || 0;
    return stok(kandidat) > stok(terbaik) ? kandidat : terbaik;
  }, docs[0]);
}
