import { test, expect } from '@playwright/test';
import { loginAs } from './helpers/auth';

/**
 * Dashboard E2E Tests
 */

test.describe('Dashboard', () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page);
    // Jam "Diperbarui" baru muncul setelah semua data selesai dimuat.
    await page.getByText(/^Diperbarui \d/).waitFor({ timeout: 20_000 });
  });

  test('halaman dashboard berhasil dimuat', async ({ page }) => {
    await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
    expect(page.url()).toContain('/dashboard');
  });

  test('tombol Perbarui memuat ulang data', async ({ page }) => {
    const perbarui = page.getByRole('button', { name: 'Perbarui', exact: true });
    await perbarui.click();
    await expect(perbarui).toBeEnabled({ timeout: 15_000 });
    await expect(page.getByText(/^Diperbarui \d/)).toBeVisible();
  });

  test('ringkasan utama tampil', async ({ page }) => {
    for (const nama of ['Uang kas', 'Laba bersih', 'Barang keluar', 'Alur produksi', 'Stok kain', 'Produksi berjalan']) {
      await expect(page.getByRole('region', { name: nama, exact: true })).toBeVisible();
    }
  });

  test('periode bisa diganti', async ({ page }) => {
    await page.getByRole('button', { name: 'Bulan Ini' }).click();
    await page.getByRole('button', { name: 'Semua Data', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Semua Data' })).toBeVisible();
    await expect(page.getByText(/^Diperbarui \d/)).toBeVisible({ timeout: 20_000 });
  });

  test('tautan ke Monitor Produksi dari produksi berjalan', async ({ page }) => {
    const produksi = page.getByRole('region', { name: 'Produksi berjalan', exact: true });
    await expect(produksi.locator('a[href="/monitor-produksi"]')).toBeVisible();
  });
});
