<script lang="ts">
  import { onMount } from "svelte";
  import ScanStation from "$lib/components/scan-station.svelte";
  import ChannelLogo from "$lib/components/channel-logo.svelte";
  import { Button } from "$lib/components/ui/button";
  import CheckIcon from "@lucide/svelte/icons/check";
  import { idCatatanKeluar, ubahScanKeluar } from "$lib/firebase/scan-barang";
  import { DEFAULT_KANAL_PENJUALAN, getKanalPenjualan } from "$lib/firebase/penjualan";
  import { cariBarang } from "$lib/scan/cari";
  import { bajuUntukHijab, itemBaju, itemHijab, itemSet, namaItem, type BarisScan, type DataKeluar } from "$lib/scan/keluar";
  import { invalidateStokKeluar, modelBajuCache, modelHijabCache, stokHijabCache } from "$lib/stores/data-cache.svelte";
  import { currentUser } from "$lib/stores/auth.store";

  let kanal = $state(DEFAULT_KANAL_PENJUALAN);
  let tujuan = $state("");
  let hijabSatuan = $state(false);
  let station = $state<ReturnType<typeof ScanStation>>();

  onMount(() => {
    getKanalPenjualan().then((list) => (kanal = list)).catch(() => {});
  });

  function pilih(nama: string) {
    tujuan = nama;
    hijabSatuan = false;
    station?.fokus();
  }

  function petugas() {
    if (!$currentUser) throw new Error("Sesi login habis. Login ulang.");
    return { uid: $currentUser.uid, nama: $currentUser.name };
  }

  async function proses(kode: string, rows: BarisScan[]) {
    // Disalin di awal: tujuan bisa diganti selagi scan ini masih disimpan.
    const ke = tujuan;
    if (!ke) throw new Error("Pilih tujuan dulu, lalu scan ulang.");
    const barang = await cariBarang(kode);
    const [models, hijabs] = await Promise.all([modelBajuCache.get(), modelHijabCache.get()]);

    if (barang.jenis === "baju") hijabSatuan = false;
    const satuan = barang.jenis === "hijab" && hijabSatuan;
    const pasangan = barang.jenis === "hijab" && !satuan ? bajuUntukHijab(rows, ke) : null;
    if (barang.jenis === "hijab" && !satuan && !pasangan) {
      throw new Error("Scan bajunya dulu, atau nyalakan Hijab satuan kalau dijual tanpa baju.");
    }

    const lama = pasangan?.data as DataKeluar | undefined;
    const doc_id = lama?.doc_id ?? idCatatanKeluar(ke);
    const hasil = await ubahScanKeluar({
      doc_id,
      tujuan: ke,
      baju: barang.jenis === "baju" ? barang : lama?.barang,
      hapus: lama?.item,
      tambah: lama ? itemSet(lama.barang, barang, models, hijabs) : satuan ? itemHijab(barang, hijabs) : itemBaju(barang, models),
      petugas: petugas(),
    });
    segarkanStok();

    const data: DataKeluar = lama
      ? { doc_id, barang: lama.barang, hijab: barang, item: hasil.item! }
      : { doc_id, barang, item: hasil.item! };
    const harga = hasil.item!.detail_keluar[0]?.harga_jual ?? hasil.item!.harga_jual_per_pcs ?? 0;
    return {
      judul: namaItem(data),
      detail: [
        ke,
        lama ? "SET" : satuan ? "Hijab satuan" : "Baju saja",
        hasil.stok && `stok ${lama ? "hijab " : ""}${hasil.stok.sebelum} → ${hasil.stok.sesudah}`,
        harga > 0 ? "" : "harga jual belum diisi",
      ].filter(Boolean).join(" · "),
      hex: barang.kode_hex_warna,
      jenis: lama ? ("baju" as const) : barang.jenis,
      tujuan: ke,
      data,
      ganti: pasangan?.id,
    };
  }

  async function batalkan(row: BarisScan) {
    const { doc_id, barang, item } = row.data as DataKeluar;
    await ubahScanKeluar({
      doc_id,
      tujuan: row.tujuan!,
      baju: barang.jenis === "baju" ? barang : undefined,
      hapus: item,
      petugas: petugas(),
    });
    segarkanStok();
  }

  function segarkanStok() {
    invalidateStokKeluar();
    stokHijabCache.invalidate();
  }
</script>

<svelte:head><title>Scan Barang Keluar - Zarqa ERP</title></svelte:head>

<div class="mb-5">
  <h1>Scan Barang Keluar</h1>
  <p class="zq-soft mt-1 text-sm">Pilih tujuan, lalu scan bajunya. Kalau ada hijabnya, scan hijab tepat setelah bajunya.</p>
</div>

<ScanStation
  bind:this={station}
  nama="scan-keluar"
  {proses}
  {batalkan}
  jenisKode={async (kode) => (await cariBarang(kode)).jenis}
  hitung={(row) => !tujuan || row.tujuan === tujuan}
  labelJumlah={tujuan ? `${tujuan}, hari ini di komputer ini` : "Hari ini di komputer ini"}
>
  {#snippet atas()}
    <section class="zq-card mb-4 overflow-hidden">
      <div class="p-5">
        <h2 class="text-base font-semibold" id="judul-tujuan">Tujuan pengiriman</h2>
        <div class="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 2xl:grid-cols-6" role="group" aria-labelledby="judul-tujuan">
          {#each kanal.filter((k) => k.aktif) as k (k.id)}
            <Button
              variant="outline"
              class="h-auto min-h-14 min-w-0 justify-start gap-3 border-[var(--zq-line)] bg-[var(--zq-paper)] px-3 py-2 text-left text-sm font-semibold whitespace-normal hover:bg-[var(--zq-ground)] aria-pressed:border-[var(--zq-indigo)] aria-pressed:bg-[var(--zq-indigo)] aria-pressed:text-white"
              aria-pressed={tujuan === k.nama}
              onclick={() => pilih(k.nama)}
            >
              <ChannelLogo name={k.nama} size="lg" />
              <span class="min-w-0 flex-1 break-words">{k.nama}</span>
              {#if tujuan === k.nama}<CheckIcon class="size-5" />{/if}
            </Button>
          {/each}
        </div>
      </div>
      {#if tujuan}
        <div class="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-[var(--zq-line)] bg-[var(--zq-ground)] px-5 py-3">
          <p class="flex items-center gap-2.5 text-lg font-bold" data-testid="tujuan-aktif"><ChannelLogo name={tujuan} size="md" />Tujuan: {tujuan}</p>
          <label class="flex min-h-9 cursor-pointer items-center gap-2 text-sm font-medium">
            <input type="checkbox" class="h-4 w-4 accent-[var(--zq-indigo)]" bind:checked={hijabSatuan} onchange={() => station?.fokus()} />
            Hijab satuan <span class="zq-soft font-normal">(dijual tanpa baju)</span>
          </label>
        </div>
      {:else}
        <p class="border-t border-[#e0b75a] bg-[#fbeccb] px-5 py-3 text-sm font-semibold text-[#5f4206]" data-testid="tujuan-aktif">Pilih tujuan dulu sebelum mulai scan.</p>
      {/if}
    </section>
  {/snippet}
</ScanStation>
