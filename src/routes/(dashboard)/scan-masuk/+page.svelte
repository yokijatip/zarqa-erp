<script lang="ts">
  import ScanStation from "$lib/components/scan-station.svelte";
  import { batalScanMasuk, scanMasuk } from "$lib/firebase/scan-barang";
  import type { HasilTambahStok } from "$lib/firebase/barang-jadi";
  import { cariBarang } from "$lib/scan/cari";
  import { namaBarang } from "$lib/scan/kode";
  import type { BarisScan } from "$lib/scan/keluar";
  import { barangJadiCache, stokHijabCache } from "$lib/stores/data-cache.svelte";
  import { currentUser } from "$lib/stores/auth.store";

  function petugas() {
    if (!$currentUser) throw new Error("Sesi login habis. Login ulang.");
    return { uid: $currentUser.uid, nama: $currentUser.name };
  }

  function segarkanStok() {
    barangJadiCache.invalidate();
    stokHijabCache.invalidate();
  }

  async function proses(kode: string) {
    const barang = await cariBarang(kode);
    const masuk = await scanMasuk(barang, petugas());
    segarkanStok();
    return {
      judul: namaBarang(barang),
      detail: `+1 pcs · stok ${masuk.stok_sebelum} → ${masuk.stok_sesudah}`,
      hex: barang.kode_hex_warna,
      jenis: barang.jenis,
      data: masuk,
    };
  }

  async function batalkan(row: BarisScan) {
    await batalScanMasuk(row.jenis!, row.data as HasilTambahStok, petugas());
    segarkanStok();
  }
</script>

<svelte:head><title>Scan Barang Masuk - Zarqa ERP</title></svelte:head>

<div class="mb-5">
  <h1>Scan Barang Masuk</h1>
  <p class="zq-soft mt-1 text-sm">Setiap label yang di-scan langsung menambah stok 1 pcs.</p>
</div>

<ScanStation nama="scan-masuk" {proses} {batalkan} jenisKode={async (kode) => (await cariBarang(kode)).jenis} />
