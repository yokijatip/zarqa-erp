// node --test src/lib/ganti-warna.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gantiWarna, idStokBaru } from './ganti-warna.ts';

const g = { id: 'w1', namaLama: 'Smoke', nama: 'Abu Asap', hex: '#111111' };

test('mengganti salinan bertingkat lewat id maupun nama', () => {
  const data = {
    warna_tersedia: [{ warna_id: 'w1', nama_warna: 'Smoke', kode_hex: '#aaa' }, { warna_id: 'w2', nama_warna: 'Merah' }],
    items: [{ nama_warna: 'smoke', kode_hex_warna: '#aaa' }],
    stok_hijab_per_warna: { smoke: 's1' },
  };
  const hasil = gantiWarna(data, g);
  assert.deepEqual(hasil.warna_tersedia[0], { warna_id: 'w1', nama_warna: 'Abu Asap', kode_hex: '#111111' });
  assert.equal(hasil.warna_tersedia[1], data.warna_tersedia[1]);
  assert.deepEqual(hasil.items[0], { nama_warna: 'Abu Asap', kode_hex_warna: '#111111' });
  assert.deepEqual(hasil.stok_hijab_per_warna, { abu_asap: 's1' });
});

test('objek tanpa warna itu dan objek non-polos tidak disentuh', () => {
  const tanggal = new Date();
  const data = { warna_id: 'w2', nama_warna: 'Smoke', tanggal };
  assert.equal(gantiWarna(data, g), data);
});

test('id stok ikut nama warna', () => {
  assert.equal(idStokBaru('m1__s_m__smoke', g), 'm1__s_m__abu_asap');
  assert.equal(idStokBaru('m1__s_m__w1', g), 'm1__s_m__w1');
});

test('mengganti warna di akhiran nama kain', () => {
  const data = { kain_digunakan: [{ nama_kain: 'Toyobo (Smoke)' }, { nama_kain: 'Toyobo (Merah)' }] };
  assert.deepEqual(gantiWarna(data, g).kain_digunakan, [{ nama_kain: 'Toyobo (Abu Asap)' }, { nama_kain: 'Toyobo (Merah)' }]);
});
