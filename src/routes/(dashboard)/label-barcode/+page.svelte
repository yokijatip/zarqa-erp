<script lang="ts">
  import { onMount } from "svelte";
  import { Button } from "$lib/components/ui/button";
  import { Input } from "$lib/components/ui/input";
  import * as Select from "$lib/components/ui/select/index.js";
  import * as Table from "$lib/components/ui/table/index.js";
  import PrinterIcon from "@lucide/svelte/icons/printer";
  import RefreshCwIcon from "@lucide/svelte/icons/refresh-cw";
  import { simpanKodeBarang } from "$lib/firebase/kode-barang";
  import { kodeBatch } from "$lib/kode-batch";
  import { buatKode, daftarVarian, kunciVarian, namaBarang, type VarianFisik } from "$lib/scan/kode";
  import { buatPdfLabel } from "$lib/scan/label-pdf";
  import { barangJadiCache, batchCache, kodeBarangCache, modelBajuCache, stokHijabCache } from "$lib/stores/data-cache.svelte";
  import type { BatchProduksi, KodeBarang } from "$lib/types";

  const KUNCI_UKURAN = "zarqa-ukuran-label";
  const TAMPIL = 100;
  const MAKS_LABEL = 2000;

  let varian = $state.raw<VarianFisik[]>([]);
  let kodeList = $state.raw<KodeBarang[]>([]);
  let batches = $state.raw<BatchProduksi[]>([]);
  let jumlah = $state<Record<string, number>>({});
  let cari = $state("");
  let batchId = $state("");
  // Input dalam cm; PDF dan simpanan browser tetap dalam mm.
  let lebar = $state(5);
  let tinggi = $state(3);
  let loading = $state(true);
  let mencetak = $state(false);
  let galat = $state("");
  let info = $state("");

  const kodeMap = $derived(new Map(kodeList.map((k) => [kunciVarian(k), k.id])));
  const tersaring = $derived.by(() => {
    const kata = cari.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return varian.filter((v) => {
      const teks = `${namaBarang(v)} ${kodeMap.get(kunciVarian(v)) ?? ""}`.toLowerCase();
      return kata.every((k) => teks.includes(k));
    });
  });
  const dipilih = $derived(varian.filter((v) => (jumlah[kunciVarian(v)] ?? 0) > 0));
  const totalLabel = $derived(dipilih.reduce((sum, v) => sum + jumlah[kunciVarian(v)], 0));
  const batchTerpilih = $derived(batches.find((b) => b.id === batchId));

  async function load(force = false) {
    loading = true;
    galat = "";
    try {
      const [models, stok, hijab, kode, semuaBatch] = await Promise.all([
        modelBajuCache.get(force), barangJadiCache.get(force), stokHijabCache.get(force), kodeBarangCache.get(force), batchCache.get(force),
      ]);
      varian = daftarVarian(models, stok, hijab).sort((a, b) => namaBarang(a).localeCompare(namaBarang(b)));
      kodeList = kode;
      batches = semuaBatch
        .filter((b) => b.status === "COMPLETED" || b.status.startsWith("STEAM") || b.status === "JAHIT_DONE")
        .sort((a, b) => (b.updatedAt?.toMillis() ?? 0) - (a.updatedAt?.toMillis() ?? 0))
        .slice(0, 50);
    } catch (error) {
      galat = `Data belum dapat dimuat. ${error instanceof Error ? error.message : ""}`;
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    try {
      const simpanan = JSON.parse(localStorage.getItem(KUNCI_UKURAN) ?? "null");
      if (simpanan) [lebar, tinggi] = [simpanan.lebar / 10, simpanan.tinggi / 10];
    } catch {
      // Pakai ukuran bawaan.
    }
    load();
  });

  function isiDariBatch(id: string) {
    batchId = id;
    const batch = batches.find((b) => b.id === id);
    if (!batch) return;
    const samaWarna = (v: VarianFisik) => (v.nama_warna ?? "").toLowerCase() === (batch.nama_warna ?? "").toLowerCase();
    const isi: Record<string, number> = {};
    for (const v of varian) {
      if (batch.jenis_produk === "hijab") {
        if (v.jenis === "hijab" && (batch.stok_hijab_id ? v.stok_hijab_id === batch.stok_hijab_id : v.model_id === batch.model_hijab_id && samaWarna(v))) {
          isi[kunciVarian(v)] = batch.pcs_saat_ini ?? batch.total_pcs;
        }
      } else if (v.jenis === "baju" && v.model_id === batch.model_id && samaWarna(v)) {
        const pcs = batch.detail_ukuran.filter((d) => d.ukuran === v.ukuran).reduce((sum, d) => sum + d.jumlah_pcs, 0);
        if (pcs > 0) isi[kunciVarian(v)] = pcs;
      }
    }
    jumlah = isi;
    cari = "";
    info = Object.keys(isi).length > 0 ? "" : "Barang dari batch ini tidak ada di daftar. Pastikan modelnya masih aktif.";
  }

  function ubahJumlah(v: VarianFisik, nilai: string) {
    jumlah[kunciVarian(v)] = Math.max(0, Math.floor(Number(nilai) || 0));
  }

  async function cetak() {
    galat = "";
    info = "";
    const ukuran = { lebar: Math.round(lebar * 100) / 10, tinggi: Math.round(tinggi * 100) / 10 };
    if (!(lebar >= 2 && lebar <= 21 && tinggi >= 1.5 && tinggi <= 29.7)) {
      galat = "Ukuran label tidak wajar. Lebar 2-21 cm, tinggi 1,5-29,7 cm.";
      return;
    }
    if (totalLabel > MAKS_LABEL) {
      galat = `Maksimal ${MAKS_LABEL.toLocaleString("id-ID")} label sekali cetak.`;
      return;
    }
    mencetak = true;
    try {
      // Dasar kode baru harus data server terbaru, supaya tidak bentrok dengan komputer lain.
      const ada = await kodeBarangCache.get(true);
      const baru = buatKode(dipilih, ada);
      const peta = new Map([...ada, ...baru].map((k) => [kunciVarian(k), k]));
      const daftar = dipilih.map((v) => ({
        // Nama di label mengikuti master terbaru; kodenya tetap.
        kode: { ...peta.get(kunciVarian(v))!, ...v },
        jumlah: jumlah[kunciVarian(v)],
      }));
      const pdf = buatPdfLabel(daftar, ukuran);
      if (baru.length > 0) await simpanKodeBarang(baru);
      kodeList = [...ada, ...baru];
      kodeBarangCache.invalidate();
      localStorage.setItem(KUNCI_UKURAN, JSON.stringify(ukuran));
      pdf.save(`label-barcode-${new Date().toLocaleDateString("en-CA")}.pdf`);
      info = `${totalLabel.toLocaleString("id-ID")} label siap. Buka PDF-nya, lalu cetak dengan skala 100% (ukuran sebenarnya).`;
    } catch (error) {
      galat = error instanceof Error ? error.message : String(error);
    } finally {
      mencetak = false;
    }
  }
</script>

<svelte:head><title>Label Barcode - Zarqa ERP</title></svelte:head>

<div class="mb-5 flex flex-wrap items-start justify-between gap-3">
  <div>
    <h1>Label Barcode</h1>
    <p class="zq-soft mt-1 text-sm">Isi jumlah label per barang, lalu cetak. Barang yang sama selalu memakai kode yang sama.</p>
  </div>
  <Button variant="outline" onclick={() => load(true)} disabled={loading}><RefreshCwIcon class="h-4 w-4 {loading ? 'animate-spin' : ''}" /> Perbarui</Button>
</div>

{#if galat}<div class="zq-notice-bad mb-4 px-4 py-3 text-sm" role="alert">{galat}</div>{/if}
{#if info}<div class="zq-notice-warn mb-4 px-4 py-3 text-sm" role="status">{info}</div>{/if}

<section class="zq-card mb-4 flex flex-wrap items-end gap-4 p-5">
  <div class="min-w-64 flex-1">
    <p class="zq-label mb-1.5" id="label-batch">Isi jumlah dari batch produksi (opsional)</p>
    <Select.Root type="single" value={batchId} onValueChange={isiDariBatch}>
      <Select.Trigger class="w-full" aria-labelledby="label-batch">
        {batchTerpilih ? `${kodeBatch(batchTerpilih)} · ${batchTerpilih.nama_model}` : "Pilih batch"}
      </Select.Trigger>
      <Select.Content preventScroll={false}>
        {#each batches as b (b.id)}
          <Select.Item value={b.id}>{kodeBatch(b)} · {b.nama_model} {b.nama_warna ?? ""} · {b.pcs_saat_ini ?? b.total_pcs} pcs</Select.Item>
        {/each}
      </Select.Content>
    </Select.Root>
  </div>
  <div class="w-28"><label class="zq-label mb-1.5 block" for="lebar-label">Lebar (cm)</label><Input id="lebar-label" type="number" min="2" max="21" step="0.1" bind:value={lebar} /></div>
  <div class="w-28"><label class="zq-label mb-1.5 block" for="tinggi-label">Tinggi (cm)</label><Input id="tinggi-label" type="number" min="1.5" max="29.7" step="0.1" bind:value={tinggi} /></div>
  <Button size="lg" onclick={cetak} disabled={mencetak || loading || totalLabel === 0}>
    <PrinterIcon class="h-4 w-4" />{mencetak ? "Menyiapkan..." : `Buat PDF ${totalLabel.toLocaleString("id-ID")} label`}
  </Button>
</section>

<section class="zq-card overflow-hidden">
  <div class="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--zq-line)] px-5 py-3">
    <Input class="max-w-sm" placeholder="Cari model, warna, ukuran, atau kode" aria-label="Cari barang" bind:value={cari} />
    {#if totalLabel > 0}<Button variant="ghost" size="sm" onclick={() => { jumlah = {}; batchId = ""; }}>Kosongkan jumlah</Button>{/if}
  </div>
  {#if loading}
    <p class="zq-soft p-8 text-center text-sm">Memuat barang...</p>
  {:else if tersaring.length === 0}
    <p class="zq-soft p-8 text-center text-sm">{varian.length === 0 ? "Belum ada model baju aktif atau stok hijab." : "Tidak ada barang yang cocok."}</p>
  {:else}
    <Table.Root>
      <Table.Header>
        <Table.Row><Table.Head class="pl-5">Barang</Table.Head><Table.Head>Kode</Table.Head><Table.Head class="pr-5">Jumlah</Table.Head></Table.Row>
      </Table.Header>
      <Table.Body>
        {#each tersaring.slice(0, TAMPIL) as v (kunciVarian(v))}
          <Table.Row>
            <Table.Cell class="pl-5 font-medium">
              <span class="mr-2 inline-block h-3 w-3 rounded-full border border-[var(--zq-line)] align-middle" style:background-color={v.kode_hex_warna}></span>{namaBarang(v)}{v.jenis === "hijab" ? " (hijab)" : ""}
            </Table.Cell>
            <Table.Cell class="font-mono text-sm">{kodeMap.get(kunciVarian(v)) ?? "Dibuat saat cetak"}</Table.Cell>
            <Table.Cell class="pr-5">
              <Input type="number" min="0" name="jumlah-label" class="w-16 sm:w-24" aria-label={`Jumlah label ${namaBarang(v)}`} value={jumlah[kunciVarian(v)] || ""} oninput={(e) => ubahJumlah(v, e.currentTarget.value)} />
            </Table.Cell>
          </Table.Row>
        {/each}
      </Table.Body>
    </Table.Root>
    {#if tersaring.length > TAMPIL}<p class="zq-soft border-t border-[var(--zq-line)] px-5 py-3 text-xs">Menampilkan {TAMPIL} dari {tersaring.length} barang. Pakai pencarian untuk mempersempit.</p>{/if}
  {/if}
</section>
