// node --test src/lib/akses-akun.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alasanAksesDitolak } from './akses-akun.ts';

const kini = new Date(2026, 11, 17, 15, 0);
const sampai = (y: number, m: number, d: number) => ({ toDate: () => new Date(y, m, d, 7, 0) });

test('nonaktif dan expired ditolak, hari terakhir masih boleh', () => {
  assert.equal(alasanAksesDitolak({ role: 'staff', status_kerja: 'cuti' }, kini), null);
  assert.ok(alasanAksesDitolak({ role: 'owner', status_kerja: 'nonaktif' }, kini));
  assert.equal(alasanAksesDitolak({ role: 'developer', status_kerja: 'nonaktif' }, kini), null);
  assert.equal(alasanAksesDitolak({ role: 'staff', tipe_akun: 'temporary', tanggal_expired: sampai(2026, 11, 17) }, kini), null);
  assert.ok(alasanAksesDitolak({ role: 'staff', tipe_akun: 'temporary', tanggal_expired: sampai(2026, 11, 16) }, kini));
  assert.equal(alasanAksesDitolak({ role: 'staff', tipe_akun: 'permanent', tanggal_expired: sampai(2020, 0, 1) }, kini), null);
});
