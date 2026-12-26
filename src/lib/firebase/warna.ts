// src/lib/firebase/warna.ts
import {
  collection, doc, getDocs, getDoc,
  addDoc, updateDoc, deleteDoc, serverTimestamp,
  query, orderBy, where, writeBatch,
} from 'firebase/firestore';
import { db } from './config';
import { liveDocs, segarkan } from './live';
import { gantiWarna, idStokBaru, type GantiWarna } from '$lib/ganti-warna';
import { getCursorPage, type FirestoreCursor, type CursorPage } from './pagination';
import type { Warna, WarnaInput } from '$lib/types';

const COL = 'warna';

export async function getWarnaList(): Promise<Warna[]> {
  const q = query(collection(db, COL), orderBy('nama_warna', 'asc'));
  const snap = await liveDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() } as Warna));
}

export async function getWarnaPage(
  cursor: FirestoreCursor,
  pageSize = 25,
): Promise<CursorPage<Warna>> {
  return getCursorPage(
    query(collection(db, COL), orderBy('nama_warna', 'asc')),
    cursor,
    (d) => ({ id: d.id, ...d.data() }) as Warna,
    pageSize,
  );
}

export async function getWarnaById(id: string): Promise<Warna | null> {
  const snap = await getDoc(doc(db, COL, id));
  if (!snap.exists()) return null;
  return { id: snap.id, ...snap.data() } as Warna;
}

async function pastikanNamaUnik(nama: string, kecualiId?: string): Promise<void> {
  const kunci = nama.trim().toLowerCase();
  segarkan(); // cek sebelum simpan harus data server terbaru
  const kembar = (await getWarnaList()).find((w) => w.id !== kecualiId && w.nama_warna.trim().toLowerCase() === kunci);
  if (kembar) throw new Error(`Warna "${kembar.nama_warna}" sudah ada.`);
}

export async function addWarna(data: WarnaInput): Promise<string> {
  await pastikanNamaUnik(data.nama_warna);
  const ref = await addDoc(collection(db, COL), {
    ...data,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  return ref.id;
}

export async function updateWarna(id: string, data: Partial<WarnaInput>): Promise<void> {
  if (data.nama_warna) await pastikanNamaUnik(data.nama_warna, id);
  const lama = (await getDoc(doc(db, COL, id))).data() as Warna | undefined;
  if (!lama) throw new Error('Warna tidak ditemukan.');
  const nama = data.nama_warna?.trim() || lama.nama_warna;
  const hex = data.kode_hex || lama.kode_hex;
  // Master ditulis paling akhir: kalau penyalinan gagal, simpan ulang meneruskan sisanya.
  if (nama !== lama.nama_warna || hex !== lama.kode_hex) {
    await salinWarna({ id, namaLama: lama.nama_warna, nama, hex });
  }
  await updateDoc(doc(db, COL, id), {
    ...data,
    updatedAt: serverTimestamp(),
  });
}

// Semua koleksi yang menyimpan salinan nama/kode warna.
const KOLEKSI_BERWARNA = [
  'model_baju', 'model_hijab', 'stok_kain', 'stok_potongan', 'stok_barang_jadi', 'stok_hijab',
  'batch_produksi', 'barang_keluar', 'riwayat_barang_jadi', 'reject_items', 'pekerjaan_steam',
  'pembayaran_gaji', 'kode_barang',
];

// shortcut: membaca seluruh koleksi dari client; pindahkan ke Cloud Function kalau data sudah puluhan ribu.
async function salinWarna(g: GantiWarna): Promise<void> {
  let batch = writeBatch(db);
  let isi = 0;
  for (const nama of KOLEKSI_BERWARNA) {
    const snap = await getDocs(collection(db, nama));
    const ids = new Set(snap.docs.map((d) => d.id));
    for (const d of snap.docs) {
      const data = d.data();
      const hasil = gantiWarna(data, g);
      if (hasil === data) continue;
      const idBaru = nama === 'stok_potongan' || nama === 'stok_barang_jadi' ? idStokBaru(d.id, g) : d.id;
      if (idBaru !== d.id && !ids.has(idBaru)) {
        batch.set(doc(db, nama, idBaru), hasil);
        batch.delete(d.ref);
        isi += 2;
      } else {
        batch.update(d.ref, Object.fromEntries(Object.entries(hasil).filter(([k, v]) => v !== data[k])));
        isi += 1;
      }
      if (isi >= 400) {
        await batch.commit();
        batch = writeBatch(db);
        isi = 0;
      }
    }
  }
  if (isi > 0) await batch.commit();
}

export async function deleteWarna(id: string): Promise<void> {
  // Model menyimpan warnanya di array `warna_tersedia`, jadi disaring di client.
  const [modelBaju, modelHijab, stokKainSnap] = await Promise.all([
    getDocs(collection(db, 'model_baju')),
    getDocs(collection(db, 'model_hijab')),
    getDocs(query(collection(db, 'stok_kain'), where('warna_id', '==', id))),
  ]);
  const jumlahModel = [...modelBaju.docs, ...modelHijab.docs].filter((d) =>
    (d.data().warna_tersedia ?? []).some((w: { warna_id?: string }) => w.warna_id === id),
  ).length;

  if (jumlahModel > 0) {
    throw new Error(
      `Warna sedang digunakan oleh ${jumlahModel} model. Ubah warna model tersebut terlebih dahulu.`
    );
  }

  if (!stokKainSnap.empty) {
    throw new Error(
      `Warna sedang digunakan oleh ${stokKainSnap.size} stok kain. Ubah warna kain tersebut terlebih dahulu.`
    );
  }

  await deleteDoc(doc(db, COL, id));
}
