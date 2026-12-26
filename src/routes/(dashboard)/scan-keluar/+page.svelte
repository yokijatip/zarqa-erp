<script lang="ts">
  import { onMount } from "svelte";
  import ScanStation from "$lib/components/scan-station.svelte";
  import ChannelLogo from "$lib/components/channel-logo.svelte";
  import { Button } from "$lib/components/ui/button";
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

  // Salah pilih tujuan membuat harga dan laporan salah, jadi tiap kanal punya warna sendiri.
  function warnaKanal(nama: string): string {
    const n = nama.toLowerCase();
    if (n.includes("shopee")) return "#c93a1c";
    if (n.includes("tiktok")) return "#111827";
    if (n.includes("lazada")) return "#1464d2";
    if (n.includes("tokopedia")) return "#00753e";
    if (n.includes("web")) return "#6d28d9";
    return "#475569";
  }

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
      <div class="flex flex-wrap items-center gap-2 p-4" role="group" aria-label="Tujuan pengiriman">
        {#each kanal.filter((k) => k.aktif) as k (k.id)}
          <Button
            variant="outline"
            class="h-11 gap-2 px-4 text-base aria-pressed:text-white"
            style={tujuan === k.nama ? `background-color:${warnaKanal(k.nama)};border-color:${warnaKanal(k.nama)}` : ""}
            aria-pressed={tujuan === k.nama}
            onclick={() => pilih(k.nama)}
          >
            <ChannelLogo name={k.nama} size="md" />{k.nama}
          </Button>
        {/each}
      </div>
      <div class="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-white" style:background-color={tujuan ? warnaKanal(tujuan) : "var(--zq-soga)"}>
        <p class="text-xl font-bold" data-testid="tujuan-aktif">{tujuan ? `Tujuan: ${tujuan}` : "Pilih tujuan dulu"}</p>
        {#if tujuan}
          <Button
            variant="outline"
            class="text-[var(--zq-ink)]"
            aria-pressed={hijabSatuan}
            onclick={() => { hijabSatuan = !hijabSatuan; station?.fokus(); }}
          >
            Hijab satuan: {hijabSatuan ? "NYALA" : "mati"}
          </Button>
        {/if}
      </div>
    </section>
  {/snippet}
</ScanStation>
