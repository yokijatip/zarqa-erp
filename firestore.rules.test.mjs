// Jalankan: firebase emulators:exec --only firestore --project demo-zarqa "node --test firestore.rules.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const PROJECT = 'demo-zarqa';
const HOST = `http://${process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080'}`;
const BASE = `${HOST}/v1/projects/${PROJECT}/databases/(default)/documents`;

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = (uid) =>
  uid === 'owner-bypass' ? 'owner' : `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ sub: uid, user_id: uid, iat: 0, exp: 4102444800, aud: PROJECT, iss: `https://securetoken.google.com/${PROJECT}`, firebase: {} })}.`;

const nilai = (v) =>
  v instanceof Date ? { timestampValue: v.toISOString() } : { stringValue: String(v) };
const fields = (data) => ({ fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, nilai(v)])) });

async function call(uid, method, path, data, mask) {
  const q = mask ? '?' + mask.map((m) => `updateMask.fieldPaths=${m}`).join('&') : '';
  const res = await fetch(`${BASE}${path}${q}`, {
    method,
    headers: uid ? { Authorization: `Bearer ${token(uid)}` } : {},
    body: data ? JSON.stringify(method === 'POST' ? data : fields(data)) : undefined,
  });
  return res.status;
}
const boleh = async (p) => assert.equal(await p, 200);
const ditolak = async (p) => assert.equal(await p, 403);

const get = (u, p) => call(u, 'GET', `/${p}`);
const set = (u, p, d) => call(u, 'PATCH', `/${p}`, d);
const ubah = (u, p, d) => call(u, 'PATCH', `/${p}`, d, Object.keys(d));
const hapus = (u, p) => call(u, 'DELETE', `/${p}`);
const grup = (u, id) => call(u, 'POST', ':runQuery', { structuredQuery: { from: [{ collectionId: id, allDescendants: true }] } });

test.before(async () => {
  const rules = readFileSync(new URL('./firestore.rules', import.meta.url), 'utf8');
  const res = await fetch(`${HOST}/emulator/v1/projects/${PROJECT}:securityRules`, {
    method: 'PUT',
    body: JSON.stringify({ rules: { files: [{ content: rules }] } }),
  });
  assert.equal(res.status, 200, await res.text());

  const users = {
    dev: { role: 'developer' },
    bos: { role: 'owner' },
    hr: { role: 'admin_hr' },
    jahit: { role: 'kepala_jahit' },
    keluar: { role: 'kepala_jahit', status_kerja: 'nonaktif' },
    habis: { role: 'staff', tipe_akun: 'temporary', tanggal_expired: new Date('2020-01-01') },
    magang: { role: 'staff', tipe_akun: 'temporary', tanggal_expired: new Date('2099-01-01') },
  };
  for (const [uid, data] of Object.entries(users)) await boleh(set('owner-bypass', `users/${uid}`, data));
  await boleh(set('owner-bypass', 'batch_produksi/b1/riwayat_proses/r1', { a: 1 }));
});

test('tanpa login atau tanpa profil ditolak', async () => {
  for (const uid of [null, 'orang_luar']) {
    await ditolak(get(uid, 'batch_produksi/b1'));
    await ditolak(set(uid, 'stok_kain/k1', { a: 1 }));
    await ditolak(get(uid, 'users'));
    await ditolak(grup(uid, 'riwayat_proses'));
  }
  await ditolak(set('orang_luar', 'users/orang_luar', { role: 'staff' }));
});

test('karyawan aktif boleh data operasional, termasuk collectionGroup', async () => {
  for (const uid of ['jahit', 'magang', 'dev']) {
    await boleh(set(uid, 'stok_kain/k1', { a: 1 }));
    await boleh(set(uid, 'batch_produksi/b1/riwayat_proses/r2', { a: 1 }));
    await boleh(get(uid, 'users'));
    await boleh(grup(uid, 'riwayat_proses'));
    await boleh(grup(uid, 'riwayat'));
    await boleh(grup(uid, 'riwayat_resolusi'));
  }
});

test('nonaktif dan expired hanya bisa membaca profil sendiri', async () => {
  for (const uid of ['keluar', 'habis']) {
    await boleh(get(uid, `users/${uid}`));
    await ditolak(get(uid, 'users/bos'));
    await ditolak(set(uid, 'stok_kain/k1', { a: 1 }));
    await ditolak(ubah(uid, `users/${uid}`, { name: 'x' }));
  }
});

test('profil sendiri: hanya nama, foto, token', async () => {
  await boleh(ubah('jahit', 'users/jahit', { name: 'x', photoURL: 'y', fcm_token: 'z' }));
  await ditolak(ubah('jahit', 'users/jahit', { role: 'owner' }));
  await ditolak(ubah('keluar', 'users/keluar', { status_kerja: 'aktif' }));
  await ditolak(ubah('hr', 'users/hr', { role: 'owner' }));
  await ditolak(ubah('jahit', 'users/bos', { name: 'x' }));
});

test('admin HR mengelola karyawan, bukan owner/developer', async () => {
  await boleh(set('hr', 'users/baru', { role: 'staff' }));
  await boleh(ubah('hr', 'users/jahit', { status_kerja: 'aktif' }));
  await boleh(hapus('hr', 'users/baru'));
  await ditolak(set('hr', 'users/baru2', { role: 'owner' }));
  await ditolak(ubah('hr', 'users/jahit', { role: 'developer' }));
  await ditolak(ubah('hr', 'users/bos', { status_kerja: 'nonaktif' }));
  await ditolak(hapus('hr', 'users/bos'));
  await ditolak(set('jahit', 'users/baru3', { role: 'staff' }));
  await boleh(set('bos', 'users/baru4', { role: 'owner' }));
});

test('notifikasi hanya milik sendiri', async () => {
  await boleh(set('jahit', 'users/jahit/notifikasi/n1', { a: 1 }));
  await ditolak(get('hr', 'users/jahit/notifikasi/n1'));
});
