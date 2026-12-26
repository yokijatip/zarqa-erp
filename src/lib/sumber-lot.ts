// Membagi hasil produksi ke tukang cutting asalnya. Aturannya harus identik
// dengan `potongLot` di `BatchRepository.kt` (repo Android).
import type { SumberCutting } from './types';

/**
 * Lot cutting untuk `jumlah` pcs satu ukuran yang baru keluar dari batch.
 * `sisa` = pcs ukuran itu yang masih ada di batch sebelum dikeluarkan, supaya
 * setoran parsial melanjutkan antrean, bukan mengulang dari lot pertama.
 * shortcut: reject dianggap memakai lot terdepan karena pemilik potongannya
 * tidak dicatat; butuh input per tukang cutting kalau harus akurat.
 */
export function potongLot(
	lots: SumberCutting[] | undefined,
	ukuran: string,
	jumlah: number,
	sisa: number,
): SumberCutting[] {
	const antrean = (lots ?? []).filter((lot) => lot.ukuran === ukuran);
	let lewati = Math.max(0, antrean.reduce((s, lot) => s + (lot.jumlah_pcs ?? 0), 0) - sisa);
	let butuh = jumlah;
	const hasil: SumberCutting[] = [];
	for (const lot of antrean) {
		const dilewati = Math.min(lewati, lot.jumlah_pcs ?? 0);
		lewati -= dilewati;
		const diambil = Math.min(butuh, (lot.jumlah_pcs ?? 0) - dilewati);
		if (diambil <= 0) continue;
		butuh -= diambil;
		hasil.push({ ...lot, jumlah_pcs: diambil });
	}
	return hasil;
}
