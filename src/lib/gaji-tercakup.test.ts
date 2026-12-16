// node --test src/lib/gaji-tercakup.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tercakupPembayaran } from './gaji-tercakup.ts';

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

test('data lama periode Semua mencakup semua pekerjaan sebelumnya', () => {
  const semua = { periode_start: '2026-12-16T12:00:00Z', periode_end: '2026-12-16T12:00:00Z' };
  assert.equal(tercakupPembayaran(t('2025-01-01T00:00:00Z'), semua), true);
  assert.equal(tercakupPembayaran(t('2026-12-17T00:00:00Z'), semua), false);
});
