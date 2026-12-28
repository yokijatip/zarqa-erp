// Scan barang masuk/keluar. HANYA untuk project development: request ke project
// production diblokir dan membuat test gagal. Data disiapkan lewat modul dev server.
import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { loginAs } from './helpers/auth';

const nama = `Uji Scan ${Date.now()}`;
type Uji = { modelId: string; hijabStokId: string; hijabLainId: string };

const modul = (page: Page, isi: string, arg?: unknown) =>
  page.evaluate(([isi, arg]) => new Function('arg', `return (async () => { ${isi} })()`)(arg), [isi, arg] as const);

async function siapkan(page: Page): Promise<Uji> {
  return modul(page, `
    const baju = await import('/src/lib/firebase/model-baju.ts');
    const hijab = await import('/src/lib/firebase/model-hijab.ts');
    const stok = await import('/src/lib/firebase/stok-hijab.ts');
    const warna = [{ warna_id: 'uji-hitam', nama_warna: 'Hitam', kode_hex: '#111111' }];
    const buatHijab = async (n) => {
      const id = await hijab.addModelHijab({ nama_hijab: n, warna_tersedia: warna, harga_jual: 30000, harga_produksi: 10000 });
      const stokId = await stok.addStokHijab({ model_hijab_id: id, nama_hijab: n, warna_id: 'uji-hitam', nama_warna: 'Hitam', stok_tersedia: 0 });
      return { id, stokId };
    };
    const h = await buatHijab(arg + ' Hijab');
    const lain = await buatHijab(arg + ' Kerudung');
    const modelId = await baju.addModelBaju({
      nama_model: arg, ukuran_tersedia: ['S/M', 'L/XL'], warna_tersedia: warna, harga_jual: 100000, harga_produksi: 50000,
      varian_penjualan: [{ id: 'set-uji', nama_varian: arg + ' Set', aktif: true, harga_jual_mode: 'induk_plus_addon', harga_produksi_mode: 'induk_plus_addon',
        komponen: [
          { tipe: 'model_baju', nama: arg, jumlah: 1, kelola_stok: true },
          { tipe: 'aksesori', model_hijab_id: h.id, nama: arg + ' Hijab', jumlah: 1, kelola_stok: true },
        ] }],
    });
    return { modelId, hijabStokId: h.stokId, hijabLainId: lain.stokId };
  `, nama) as Promise<Uji>;
}

/** Stok dan catatan keluar langsung dari server, bukan dari tampilan. */
const keadaan = (page: Page, uji: Uji, catatan: string) =>
  modul(page, `
    const { segarkan } = await import('/src/lib/firebase/live.ts');
    const jadi = await import('/src/lib/firebase/barang-jadi.ts');
    const hijab = await import('/src/lib/firebase/stok-hijab.ts');
    segarkan();
    const [stok, stokHijab, keluar] = await Promise.all([jadi.getStokByModel(arg.modelId), hijab.getStokHijabList(), jadi.getRiwayatBarangKeluar()]);
    const items = (keluar.find((k) => k.id === arg.catatan)?.items ?? []).filter((i) => i.nama_model.startsWith(arg.nama));
    return {
      baju: stok.reduce((s, i) => s + i.stok_tersedia, 0),
      hijab: stokHijab.find((s) => s.id === arg.hijabStokId).stok_tersedia,
      items: items.map((i) => [i.nama_varian ?? 'hijab', i.total_pcs, i.detail_keluar[0]?.harga_jual ?? i.harga_jual_per_pcs]).sort(),
    };
  `, { ...uji, nama, catatan }) as Promise<{ baju: number; hijab: number; items: unknown[] }>;

test('cetak label, scan masuk, scan keluar, set, hijab satuan, dan batal', async ({ page, context }, info) => {
  test.setTimeout(170_000);
  let kenaProduction = 0;
  await page.route(/zarqa-erp-firebase/, (route) => { kenaProduction++; return route.abort(); });
  const galatHalaman: string[] = [];
  page.on('pageerror', (e) => galatHalaman.push(e.message));
  await loginAs(page);
  // Buka semua halaman dulu: dev server bisa memuat ulang saat pertama kali mengolah dependensi.
  for (const url of ['/scan-masuk', '/scan-keluar', '/label-barcode']) {
    await page.goto(url);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 30_000 });
  }
  await expect(page.getByText('Memuat barang...')).toBeHidden({ timeout: 30_000 });
  const uji = await siapkan(page);
  const catatan = await modul(page, `return (await import('/src/lib/firebase/scan-barang.ts')).idCatatanKeluar('Shopee')`) as string;

  // ── Label ──
  await page.goto('/label-barcode');
  await page.getByLabel('Cari barang').fill(nama);
  const isian = page.getByLabel(/^Jumlah label/);
  await expect(isian).toHaveCount(4, { timeout: 30_000 });
  for (let i = 0; i < 4; i++) await isian.nth(i).fill('2');
  const [unduhan] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Buat PDF 8 label' }).click()]);
  expect(readFileSync((await unduhan.path())!).subarray(0, 4).toString()).toBe('%PDF');
  await expect(page.getByRole('status')).toContainText('8 label siap');
  await page.screenshot({ path: info.outputPath('label.png') });
  const kode = await modul(page, `
    const { kodeBarangCache } = await import('/src/lib/stores/data-cache.svelte.ts');
    const list = (await kodeBarangCache.get(true));
    const cari = (f) => list.find(f).id;
    return {
      sm: cari((k) => k.model_id === arg.modelId && k.ukuran === 'S/M'),
      lxl: cari((k) => k.model_id === arg.modelId && k.ukuran === 'L/XL'),
      hijab: cari((k) => k.stok_hijab_id === arg.hijabStokId),
      lain: cari((k) => k.stok_hijab_id === arg.hijabLainId),
    };`, uji) as Record<'sm' | 'lxl' | 'hijab' | 'lain', string>;

  // Scanner = ketikan cepat + Enter, tanpa klik ke kolom input.
  const scan = async (isi: string) => { await page.keyboard.type(isi); await page.keyboard.press('Enter'); };
  const hasil = page.getByTestId('hasil-scan');
  const jumlah = page.getByTestId('jumlah-scan');

  // ── Masuk: 5 scan beruntun tanpa menunggu, tidak ada yang hilang ──
  await page.goto('/scan-masuk');
  await expect(page.getByLabel('Scan barcode')).toBeFocused();
  for (const k of [kode.sm, kode.sm, kode.sm.toLowerCase(), kode.lxl, kode.hijab]) await scan(k);
  const mulai = Date.now();
  await expect(jumlah).toHaveText('5', { timeout: 30_000 });
  console.log(`5 scan beruntun tersimpan dalam ${Date.now() - mulai} ms`);
  expect(await keadaan(page, uji, catatan)).toMatchObject({ baju: 4, hijab: 1 });

  await scan('8992745320142');
  await expect(hasil).toContainText('Kode tidak dikenal', { timeout: 15_000 });
  await expect(jumlah).toHaveText('5');

  // Batalkan satu; Enter dari scan berikutnya tidak boleh menekan tombol Batalkan lagi.
  await page.getByTestId('daftar-scan').getByRole('button', { name: 'Batalkan' }).nth(1).click();
  await expect(jumlah).toHaveText('4', { timeout: 15_000 });
  await scan(kode.lxl);
  await expect(jumlah).toHaveText('5', { timeout: 15_000 });
  expect(await keadaan(page, uji, catatan)).toMatchObject({ baju: 4, hijab: 1 });
  await page.screenshot({ path: info.outputPath('masuk.png') });
  await page.reload();
  await expect(jumlah).toHaveText('5', { timeout: 15_000 });

  // Batal banyak sekaligus: halaman tidak melompat ke atas, stok berkurang sejumlah yang dipilih.
  for (let i = 0; i < 3; i++) await scan(kode.sm);
  await expect(jumlah).toHaveText('8', { timeout: 15_000 });
  const daftar = page.getByTestId('daftar-scan');
  await page.setViewportSize({ width: page.viewportSize()!.width, height: 500 });
  await page.getByRole('checkbox', { name: /^Pilih semua/ }).check();
  await expect(page.getByRole('button', { name: 'Batalkan 8 scan' })).toBeVisible();
  await page.getByRole('checkbox', { name: /^Pilih semua/ }).uncheck();
  for (let i = 0; i < 3; i++) await daftar.getByRole('checkbox').nth(i).check();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const posisi = await page.evaluate(() => window.scrollY);
  expect(posisi).toBeGreaterThan(0);
  await page.screenshot({ path: info.outputPath('pilih.png') });
  await page.getByRole('button', { name: 'Batalkan 3 scan' }).click();
  await expect(jumlah).toHaveText('5', { timeout: 20_000 });
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(posisi - 120);
  expect(await keadaan(page, uji, catatan)).toMatchObject({ baju: 4, hijab: 1 });
  // Scan saat fokus ada di kotak centang tetap masuk ke kolom scan.
  await daftar.getByRole('checkbox').first().focus();
  await scan('8992745320142');
  await expect(hasil).toContainText('Kode tidak dikenal', { timeout: 15_000 });

  // Internet putus: ditolak seketika, tidak menggantung dan tidak tersimpan belakangan.
  await context.setOffline(true);
  await scan(kode.sm);
  await expect(hasil).toContainText('TIDAK tercatat', { timeout: 2_000 });
  await context.setOffline(false);
  // Server tidak menjawab padahal komputer merasa online: beri peringatan, lalu tetap tersimpan sekali.
  await page.route(/firestore\.googleapis\.com/, async (route) => { await new Promise((r) => setTimeout(r, 7_500)); await route.continue(); });
  await scan(kode.sm);
  await expect(hasil).toContainText('Koneksi lambat', { timeout: 8_000 });
  await page.unroute(/firestore\.googleapis\.com/, undefined);
  await expect(jumlah).toHaveText('6', { timeout: 40_000 });
  await page.getByTestId('daftar-scan').getByRole('button', { name: 'Batalkan' }).first().click();
  await expect(jumlah).toHaveText('5', { timeout: 15_000 });
  expect(await keadaan(page, uji, catatan)).toMatchObject({ baju: 4, hijab: 1 });

  // ── Keluar ──
  await page.goto('/scan-keluar');
  await expect(page.getByLabel('Scan barcode')).toBeFocused();
  await scan(kode.sm);
  await expect(hasil).toContainText('Pilih tujuan dulu', { timeout: 15_000 });
  expect(await keadaan(page, uji, catatan)).toMatchObject({ baju: 4, items: [] });

  await page.getByRole('button', { name: 'Shopee' }).click();
  await expect(page.getByTestId('tujuan-aktif')).toHaveText('Tujuan: Shopee');
  await scan(kode.hijab);
  await expect(hasil).toContainText('Scan bajunya dulu', { timeout: 15_000 });

  await scan(kode.sm);
  await expect(jumlah).toHaveText('1', { timeout: 15_000 });
  await scan(kode.lain);
  await expect(hasil).toContainText('tidak punya varian set', { timeout: 15_000 });
  await scan(kode.hijab);
  await expect(hasil).toContainText('SET', { timeout: 15_000 });
  await expect(jumlah).toHaveText('1');
  expect(await keadaan(page, uji, catatan)).toEqual({ baju: 3, hijab: 0, items: [[`${nama} Set`, 1, 130000]] });

  // S/M masuk 3: satu sudah jadi set, dua lagi habis, yang keempat ditolak.
  for (let i = 0; i < 3; i++) await scan(kode.sm);
  await expect(hasil).toContainText('habis', { timeout: 20_000 });
  await scan(kode.lxl);
  await expect(hasil).toContainText('L/XL', { timeout: 15_000 });
  await page.screenshot({ path: info.outputPath('keluar.png') });

  // Batalkan semua: stok kembali seperti sebelum keluar dan catatannya bersih.
  const tombol = page.getByTestId('daftar-scan').getByRole('button', { name: 'Batalkan' });
  for (let sisa = await tombol.count(); sisa > 0; sisa--) {
    await expect(tombol.first()).toBeEnabled({ timeout: 15_000 });
    await tombol.first().click();
    await expect(tombol).toHaveCount(sisa - 1, { timeout: 15_000 });
  }
  expect(await keadaan(page, uji, catatan)).toEqual({ baju: 4, hijab: 1, items: [] });

  // Hijab satuan mati sendiri begitu baju di-scan.
  await page.getByLabel(/Hijab satuan/).check();
  await scan(kode.hijab);
  await expect(hasil).toContainText('Hijab satuan', { timeout: 15_000 });
  expect((await keadaan(page, uji, catatan)).items).toEqual([['hijab', 1, 30000]]);
  await scan(kode.lxl);
  await expect(hasil).toContainText('Baju saja', { timeout: 15_000 });
  await expect(page.getByLabel(/Hijab satuan/)).not.toBeChecked();

  // Catatan gabungan tetap bisa dibatalkan lewat fungsi menu Barang Keluar yang lama.
  await modul(page, `
    const jadi = await import('/src/lib/firebase/barang-jadi.ts');
    const catatan = (await jadi.getRiwayatBarangKeluar()).find((k) => k.id === arg.catatan);
    for (let i = catatan.items.length - 1; i >= 0; i--) {
      if (catatan.items[i].nama_model.startsWith(arg.nama)) await jadi.batalItemBarangKeluar(arg.catatan, i, { uid: 'uji', nama: 'Uji' });
    }`, { catatan, nama });
  expect(await keadaan(page, uji, catatan)).toEqual({ baju: 4, hijab: 1, items: [] });

  // Data uji disembunyikan dari daftar.
  await modul(page, `
    await (await import('/src/lib/firebase/model-baju.ts')).nonaktifkanModel(arg.modelId);
    const hijab = await import('/src/lib/firebase/model-hijab.ts');
    for (const m of await hijab.getModelHijabList()) if (m.nama_hijab.startsWith(arg.nama)) await hijab.nonaktifkanModelHijab(m.id);`, { ...uji, nama });

  expect(galatHalaman).toEqual([]);
  expect(kenaProduction).toBe(0);
});

test('batch selesai dan reject diperbaiki tidak menambah stok, riwayat gaji tetap tercatat', async ({ page }) => {
  test.setTimeout(90_000);
  let kenaProduction = 0;
  await page.route(/zarqa-erp-firebase/, (route) => { kenaProduction++; return route.abort(); });
  await loginAs(page);
  const namaUji = nama.replace('Uji Scan', 'Uji Batch');

  const hasil = await modul(page, `
    const baju = await import('/src/lib/firebase/model-baju.ts');
    const hijab = await import('/src/lib/firebase/model-hijab.ts');
    const batch = await import('/src/lib/firebase/batch-produksi.ts');
    const reject = await import('/src/lib/firebase/reject-items.ts');
    const jadi = await import('/src/lib/firebase/barang-jadi.ts');
    const stokHijab = await import('/src/lib/firebase/stok-hijab.ts');
    const { segarkan } = await import('/src/lib/firebase/live.ts');
    const warna = [{ warna_id: 'uji-hitam', nama_warna: 'Hitam', kode_hex: '#111111' }];
    const oleh = ['uji', 'Uji'];
    const penjahit = { uid: 'uji-steam', nama: 'Uji Steam' };
    const modelId = await baju.addModelBaju({ nama_model: arg, ukuran_tersedia: ['S/M', 'L/XL'], warna_tersedia: warna, harga_jual: 100000, harga_produksi: 50000 });
    const hijabId = await hijab.addModelHijab({ nama_hijab: arg + ' Hijab', warna_tersedia: warna, harga_jual: 30000, harga_produksi: 10000 });
    const warnaBatch = { warna_id: 'uji-hitam', nama_warna: 'Hitam', kode_hex_warna: '#111111', kain_digunakan: [] };
    const mulaiSteam = async (data) => {
      const id = await batch.createBatchProduksi({ ...warnaBatch, ...data, penugasan: { jahit: { uid: 'uji-jahit', nama: 'Uji Jahit' } } }, 'uji');
      await batch.updateStatusBatch(id, 'STEAM_IN_PROGRESS', ...oleh, { status_dari: 'PENDING_KAIN' });
      return id;
    };
    const selesai = (id, berhasil, detail) => batch.completeBatchProduksi(id, ...oleh, { status_dari: 'STEAM_IN_PROGRESS', pcs_berhasil: berhasil }, detail, penjahit);

    // Baju: setor parsial dengan 1 reject, reject diperbaiki, lalu sisanya diselesaikan.
    const b = await mulaiSteam({ jenis_produk: 'baju', model_id: modelId, nama_model: arg, detail_ukuran: [{ ukuran: 'S/M', jumlah_pcs: 5 }, { ukuran: 'L/XL', jumlah_pcs: 5 }] });
    await batch.recordSteamPartialProgress(b, ...oleh,
      { status_dari: 'STEAM_IN_PROGRESS', pcs_berhasil: 3, pcs_reject: 1, detail_reject: [{ ukuran: 'S/M', jumlah_pcs: 1 }] },
      [{ ukuran: 'S/M', jumlah_pcs: 3 }], penjahit);
    const [item] = await reject.getRejectItemsByBatch(b);
    await reject.resolveRejectItem(item.id, 'diperbaiki', 1, { uid: 'uji', nama: 'Uji', batchId: b });
    await selesai(b, 6, [{ ukuran: 'S/M', jumlah_pcs: 1 }, { ukuran: 'L/XL', jumlah_pcs: 5 }]);

    // Hijab dengan warna yang belum punya dokumen stok: parsial, lalu selesai.
    const h = await mulaiSteam({ jenis_produk: 'hijab', model_id: hijabId, model_hijab_id: hijabId, nama_model: arg + ' Hijab', detail_ukuran: [], jumlah_target: 4 });
    await batch.recordSteamPartialProgress(h, ...oleh, { status_dari: 'STEAM_IN_PROGRESS', pcs_berhasil: 1 }, undefined, penjahit);
    await selesai(h, 3);

    segarkan();
    const ringkas = async (id) => ({
      status: (await batch.getBatchById(id)).status,
      riwayat: (await batch.getRiwayatBatch(id)).filter((r) => r.pcs_berhasil).map((r) => [r.tipe, r.pcs_berhasil]).sort(),
    });
    const [rejectSesudah] = await reject.getRejectItemsByBatch(b);
    return {
      baju: await ringkas(b), hijab: await ringkas(h),
      stokBaju: (await jadi.getStokByModel(modelId)).reduce((s, i) => s + i.stok_tersedia, 0),
      stokHijab: (await stokHijab.getStokHijabList()).filter((s) => s.model_hijab_id === hijabId).map((s) => s.stok_tersedia),
      reject: [rejectSesudah.status, rejectSesudah.jumlah_diperbaiki, (await reject.getRiwayatResolusiReject(item.id)).length],
    };`, namaUji);

  expect(hasil).toEqual({
    baju: { status: 'COMPLETED', riwayat: [['setor_proses', 3], ['status_update', 6]] },
    hijab: { status: 'COMPLETED', riwayat: [['setor_proses', 1], ['status_update', 3]] },
    stokBaju: 0,
    stokHijab: [0],
    reject: ['selesai', 1, 1],
  });

  // Baju 2 ukuran dan hijab warna baru harus bisa dicetak labelnya walau stoknya 0.
  await page.goto('/label-barcode');
  await page.getByLabel('Cari barang').fill(namaUji);
  await expect(page.getByLabel(/^Jumlah label/)).toHaveCount(3, { timeout: 30_000 });

  await modul(page, `
    for (const m of await (await import('/src/lib/firebase/model-baju.ts')).getModelBajuList()) if (m.nama_model === arg) await (await import('/src/lib/firebase/model-baju.ts')).nonaktifkanModel(m.id);
    const hijab = await import('/src/lib/firebase/model-hijab.ts');
    for (const m of await hijab.getModelHijabList()) if (m.nama_hijab.startsWith(arg)) await hijab.nonaktifkanModelHijab(m.id);`, namaUji);
  expect(kenaProduction).toBe(0);
});
