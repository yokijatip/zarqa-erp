// Pengganti getDocs untuk daftar yang hanya DITAMPILKAN (padanan LiveCache.kt di Android).
// Satu listener per query; panggilan berikutnya dijawab dari memori.
// Jangan dipakai di logika simpan/transaksi, dan jangan untuk query yang berubah
// tiap panggilan (mis. rentang tanggal sampai "sekarang"): tiap variasi = listener baru.
import { onSnapshot, queryEqual, type Query, type QuerySnapshot } from 'firebase/firestore';
import { onAuthStateChanged } from 'firebase/auth';
import { auth } from './config';

const BATAS_TUNGGU_MS = 15_000;

type Entry = { query: Query; versi: number; hasil: Promise<QuerySnapshot>; stop: () => void };

let entries: Entry[] = [];
let versi = 0;

/** Setelah mutasi: pemanggilan berikutnya menunggu konfirmasi server lagi. */
export function segarkan(): void {
  versi++;
}

function buang(entry: Entry): void {
  entry.stop();
  entries = entries.filter((e) => e !== entry);
}

// Listener akun lama akan ditolak rules, jadi dibuang saat logout.
onAuthStateChanged(auth, (user) => {
  if (!user) [...entries].forEach(buang);
});

export function liveDocs(query: Query): Promise<QuerySnapshot> {
  const lama = entries.find((e) => queryEqual(e.query, query));
  if (lama?.versi === versi) return lama.hasil;
  if (lama) buang(lama);

  const entry = { query, versi } as Entry;
  entry.hasil = new Promise((resolve, reject) => {
    const gagal = (error: Error) => {
      clearTimeout(timer);
      buang(entry);
      reject(error);
    };
    const timer = setTimeout(() => gagal(new Error('Tidak ada koneksi ke server.')), BATAS_TUNGGU_MS);
    entry.stop = onSnapshot(
      query,
      { includeMetadataChanges: true },
      (snap) => {
        // Snapshot dari disk bisa basi; tunggu yang sudah cocok dengan server.
        if (snap.metadata.fromCache) return;
        clearTimeout(timer);
        entry.hasil = Promise.resolve(snap);
        resolve(snap);
      },
      gagal,
    );
  });
  entries.push(entry);
  return entry.hasil;
}
