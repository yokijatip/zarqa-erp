// node --test src/lib/gaji-tercakup.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bagiPcs, bukanPekerjaan, tercakupPembayaran } from './gaji-tercakup.ts';

const t = (iso: string) => Date.parse(iso);
const minggu = {
  periode_start: '2026-12-13T00:00:00Z',
  periode_end: '2026-12-19T23:59:59Z',
  created_at: { toDate: () => new Date('2026-12-16T12:00:00Z') },
};

test('hanya pekerjaan dalam periode dan sebelum pembayaran', () => {
  assert.equal(tercakupPembayaran(t('2026-12-15T00:00:00Z'), minggu), true);
  assert.equal(tercakupPembayaran(t('2026-12-10T00:00:00Z'), minggu), false);
  assert.equal(tercakupPembayaran(t('2026-12-17T00:00:00Z'), minggu), false);
});

test('pekerjaan yang masuk setelah halaman gaji dibuka belum lunas', () => {
  const slip = { ...minggu, dihitung_sampai: '2026-12-16T09:00:00Z' };
  assert.equal(tercakupPembayaran(t('2026-12-16T09:00:00Z'), slip), true);
  assert.equal(tercakupPembayaran(t('2026-12-16T11:00:00Z'), slip), false);
  assert.equal(tercakupPembayaran(t('2026-12-16T11:00:00Z'), minggu), true);
});

test('koreksi jumlah, pembuatan order jahit, dan penutupan batch bukan pekerjaan', () => {
  assert.equal(bukanPekerjaan({ tipe: 'edit_kuantitas', status_dari: 'JAHIT_DONE', status_ke: 'JAHIT_DONE' }), true);
  assert.equal(bukanPekerjaan({ tipe: 'status_update', status_dari: 'CUTTING_DONE', status_ke: 'CUTTING_DONE' }), true);
  assert.equal(bukanPekerjaan({ tipe: 'status_update', status_dari: 'JAHIT_DONE', status_ke: 'COMPLETED' }), true);
  assert.equal(bukanPekerjaan({ tipe: 'status_update', status_dari: 'JAHIT_DONE', status_ke: 'STEAM_IN_PROGRESS' }), true);
  assert.equal(bukanPekerjaan({ tipe: 'status_update', status_dari: 'JAHIT_IN_PROGRESS', status_ke: 'COMPLETED' }), false);
  assert.equal(bukanPekerjaan({ tipe: 'status_update', status_dari: 'CUTTING_IN_PROGRESS', status_ke: 'CUTTING_DONE' }), false);
  assert.equal(bukanPekerjaan({ tipe: 'setor_proses', status_dari: 'STEAM_IN_PROGRESS', status_ke: 'STEAM_IN_PROGRESS' }), false);
});

test('data lama periode Semua mencakup semua pekerjaan sebelumnya', () => {
  const semua = { periode_start: '2026-12-16T12:00:00Z', periode_end: '2026-12-16T12:00:00Z' };
  assert.equal(tercakupPembayaran(t('2025-01-01T00:00:00Z'), semua), true);
  assert.equal(tercakupPembayaran(t('2026-12-17T00:00:00Z'), semua), false);
});

test('pembagian pcs per ukuran tidak menambah atau mengurangi total', () => {
  const detail = ['XS', 'S/M', 'L/XL'].map((ukuran) => ({ ukuran, jumlah_pcs: 1 }));
  for (const total of [0, 1, 2, 5]) {
    assert.equal(bagiPcs(detail, total).reduce((s, d) => s + d.jumlah_pcs, 0), total);
  }
});
