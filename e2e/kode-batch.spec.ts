// Alur produksi + ID batch. HANYA untuk project development: request ke project
// production diblokir dan membuat test gagal.
import { test, expect, type Locator, type Page } from '@playwright/test';
import { loginAs } from './helpers/auth';

const suffix = Date.now();
const modelName = `Uji ID ${suffix}`;
const kainName = `Uji Kain ${suffix}`;

const dialog = (page: Page) => page.getByRole('dialog').last();

async function choose(page: Page, trigger: Locator, label: string | RegExp) {
  await trigger.click();
  const option = page.getByText(label, { exact: typeof label === 'string' }).last();
  await expect(option).toBeVisible({ timeout: 15_000 });
  await option.click();
}

async function chooseFirst(page: Page, trigger: Locator) {
  await trigger.click();
  const options = page.locator('[data-slot="select-item"], [role="option"]');
  await expect(options.first()).toBeVisible({ timeout: 15_000 });
  await options.first().click();
}

const idBatch = async (page: Page) =>
  (await page.getByText('ID batch').locator('span').innerText()).trim();

async function buatOrderJahit(page: Page, pcs: string) {
  await page.goto('/produksi/jahit');
  await page.getByRole('button', { name: 'Buat Order Jahit', exact: true }).click();
  const d = dialog(page);
  await choose(page, d.locator('label[for="model-select-stage"]').locator('..').locator('button').first(), new RegExp(modelName));
  await d.locator('#ukuran-jahit-XS').fill(pcs);
  await chooseFirst(page, d.getByRole('button', { name: /Pilih petugas/i }).last());
  await d.getByRole('button', { name: 'Buat Order Jahit', exact: true }).click();
  await expect(d).not.toBeVisible({ timeout: 20_000 });
}

test('cutting selesai, order jahit, dan setor parsial punya ID batch', async ({ page }) => {
  test.setTimeout(240_000);
  let kenaProduction = 0;
  await page.route(/zarqa-erp-firebase/, (route) => { kenaProduction++; return route.abort(); });
  await loginAs(page);

  await page.goto('/model-baju');
  await page.getByRole('button', { name: 'Tambah Model', exact: true }).first().click();
  const m = dialog(page);
  await m.getByLabel('Nama Model').fill(modelName);
  await m.getByRole('button', { name: 'XS', exact: true }).click();
  await m.getByText(/Pilih warna/).click();
  await page.getByRole('button', { name: /Pilih semua/i }).click();
  if (await page.locator('#harga-jual-XS').isVisible().catch(() => false)) {
    await page.locator('#harga-jual-XS').fill('100000');
    await page.locator('#harga-produksi-XS').fill('70000');
  }
  await page.locator('#kebutuhan-yard-XS').fill('2.4');
  await m.getByRole('button', { name: 'Tambah Model', exact: true }).click();
  await expect(m).not.toBeVisible({ timeout: 20_000 });

  await page.goto('/stok-kain');
  await page.getByRole('button', { name: 'Tambah Kain', exact: true }).first().click();
  const k = dialog(page);
  await page.getByRole('button', { name: 'Tambah jenis', exact: true }).click();
  await page.locator('#master-nama-kain').fill(kainName);
  await page.getByRole('button', { name: 'Simpan Jenis', exact: true }).click();
  await choose(page, page.locator('#jenis-kain'), kainName);
  await page.locator('#stok-awal').fill('20');
  await page.locator('#harga-awal').fill('5000');
  const beli = page.getByLabel(/Catat sebagai pembelian baru/i);
  if (await beli.isChecked()) await beli.uncheck();
  await page.getByRole('button', { name: 'Simpan Kain', exact: true }).click();
  await expect(k).not.toBeVisible({ timeout: 20_000 });

  // Cutting
  await page.goto('/produksi/cutting');
  await page.getByRole('button', { name: 'Buat Order Cutting', exact: true }).click();
  const c = dialog(page);
  await choose(page, c.locator('label[for="model-select-stage"]').locator('..').locator('button').first(), modelName);
  await chooseFirst(page, c.locator('p').filter({ hasText: 'Warna Produksi' }).locator('..').locator('button').first());
  await choose(page, c.locator('label').filter({ hasText: /^Ukuran/ }).locator('..').locator('button').first(), 'XS');
  await c.getByRole('button', { name: /Tambah Kain/ }).click();
  await choose(page, c.getByRole('button', { name: 'Pilih jenis', exact: true }).last(), new RegExp(kainName));
  await chooseFirst(page, c.getByRole('button', { name: 'Pilih warna', exact: true }).last());
  await c.locator('input[type="number"]').nth(0).fill('9.6');
  await c.locator('input[type="number"]').nth(1).fill('2.4');
  await chooseFirst(page, c.getByRole('button', { name: /Pilih petugas/i }).last());
  await c.getByRole('button', { name: 'Buat Order Cutting', exact: true }).click();
  await expect(c).not.toBeVisible({ timeout: 20_000 });

  const row = page.getByRole('row').filter({ hasText: modelName }).last();
  await expect(row).toContainText(/-\d{6}-[A-Z0-9]+-XS/, { timeout: 20_000 });
  await row.locator('td').first().click();
  await expect(page).toHaveURL(/\/monitor-produksi\/[^/]+$/, { timeout: 15_000 });
  const idCutting = await idBatch(page);
  await page.getByRole('button', { name: 'Mulai Cutting', exact: true }).first().click();
  await dialog(page).getByRole('button', { name: 'Mulai Cutting', exact: true }).click();
  await page.getByRole('button', { name: 'Selesaikan Cutting', exact: true }).first().click({ timeout: 20_000 });
  await dialog(page).getByRole('button', { name: 'Selesaikan Cutting', exact: true }).click();
  await expect(page.getByText(/Cutting Selesai/i).first()).toBeVisible({ timeout: 20_000 });

  // Dua order jahit dengan model, tanggal, warna, ukuran yang sama
  await buatOrderJahit(page, '3');
  await buatOrderJahit(page, '1');
  const jahit = page.getByRole('row').filter({ hasText: modelName });
  await expect(jahit).toHaveCount(2, { timeout: 20_000 });
  const semua = () =>
    page.evaluate(async (nama) => {
      const path = '/src/lib/firebase/batch-produksi.ts';
      const { getBatchList } = await import(/* @vite-ignore */ path);
      const list = await getBatchList();
      return list
        .filter((b: any) => b.nama_model === nama)
        .map((b: any) => `${b.kode_batch} ${b.status} ${b.total_pcs}pcs sisa ${b.pcs_saat_ini}`)
        .sort();
    }, modelName);
  const sebelum = await semua();
  console.log('sebelum setor:', sebelum.join(' ; '));
  // Order jahit pertama memakai ID cutting, order kedua diberi -2.
  expect(sebelum.map((d) => d.split(' ')[0]).sort()).toEqual([idCutting, idCutting, `${idCutting}-2`].sort());
  const idJahit = sebelum.find((d) => d.includes(' 3pcs '))!.split(' ')[0];
  expect(idJahit).toBe(idCutting);
  await page.screenshot({ path: 'test-results/kode-batch-daftar.png', fullPage: true });

  // Setor parsial: pecahannya mendapat ID induk + nomor urut.
  // Pecahan langsung COMPLETED, jadi diperiksa lewat data Firestore.
  await jahit.filter({ has: page.getByText(idJahit, { exact: true }) }).locator('td').first().click();
  await expect(page).toHaveURL(/\/monitor-produksi\/[^/]+$/, { timeout: 15_000 });
  expect(await idBatch(page)).toBe(idJahit);
  await expect(page.getByText('Asal potongan')).toBeVisible({ timeout: 20_000 });
  await page.screenshot({ path: 'test-results/kode-batch-detail.png', fullPage: true });
  await page.getByRole('button', { name: 'Mulai Jahit', exact: true }).first().click();
  await dialog(page).getByRole('button', { name: 'Mulai Jahit', exact: true }).click();
  await page.getByRole('button', { name: 'Selesaikan Jahit', exact: true }).first().click({ timeout: 20_000 });
  const setor = dialog(page);
  await setor.locator('input[type="number"]').first().fill('1');
  await setor.getByRole('button', { name: /Setor|Selesaikan|Simpan/i }).last().click();
  await expect(setor).not.toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => (await semua()).length, { timeout: 30_000 }).toBe(4);
  await expect.poll(async () => (await semua()).join(), { timeout: 30_000 }).toContain(`${idJahit} COMPLETED 1pcs`);
  const data = await semua();
  console.log(data.join('\n'));
  expect(new Set(data.map((d) => d.split(' ')[0])).size).toBe(2);
  expect(kenaProduction).toBe(0);
});
