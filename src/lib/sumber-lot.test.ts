// node --test src/lib/sumber-lot.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { potongLot } from './sumber-lot.ts';
import type { SumberCutting } from './types';

const andi = { uid: 'a', nama: 'Andi' };
const budi = { uid: 'b', nama: 'Budi' };
const batch = {
	id: 'x',
	sumber_cutting: [
		{ batch_id: 'c1', nama_model: 'm', ukuran: 'XS', jumlah_pcs: 1, penugasan: { cutting: budi } },
		{ batch_id: 'c2', nama_model: 'm', ukuran: 'XS', jumlah_pcs: 2, penugasan: { cutting: andi } },
	],
};
const ringkas = (jumlah: number, sisa: number) =>
	potongLot(batch.sumber_cutting as SumberCutting[], 'XS', jumlah, sisa).map((l) => `${l.penugasan?.cutting?.nama}:${l.jumlah_pcs}`);

test('pcs dibagi ke tukang cutting asalnya', () => assert.deepEqual(ringkas(3, 3), ['Budi:1', 'Andi:2']));
test('setoran parsial melanjutkan antrean', () => {
	assert.deepEqual(ringkas(1, 3), ['Budi:1']);
	assert.deepEqual(ringkas(2, 2), ['Andi:2']);
});
test('pcs tanpa lot tidak diberi asal', () => assert.deepEqual(ringkas(4, 4), ['Budi:1', 'Andi:2']));
