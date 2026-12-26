<script lang="ts">
  import { onMount } from "svelte";
  import { goto } from "$app/navigation";
  import { getRiwayatBarangKeluarByPeriod } from "$lib/firebase/barang-jadi";
  import { modelBajuCache } from "$lib/stores/data-cache.svelte";
  import { getPeriodRange, type DateRange } from "$lib/period";
  import PeriodSelector from "$lib/components/period-selector.svelte";
  import { Button } from "$lib/components/ui/button";
  import {
    formatDate,
    productSalesRows,
    rupiah,
    salesItemRows,
    salesListRows,
    tsMillis,
    type SalesItemRow,
    type SalesListRow,
  } from "$lib/sales/penjualan";

  let loading = $state(true);
  let errorMsg = $state<string | null>(null);
  let dateRange = $state<DateRange>(getPeriodRange("hari_ini"));
  let allRows = $state<SalesListRow[]>([]);
  let allItems = $state<SalesItemRow[]>([]);
  let semuaProduk = $state(false);

  const fmt = (n: number) => n.toLocaleString("id-ID");

  function inRange(timestamp: any, range: DateRange): boolean {
    if (!range) return true;
    const ms = tsMillis(timestamp);
    return ms >= range.start.getTime() && ms <= range.end.getTime();
  }

  let rows = $derived(allRows.filter((row) => inRange(row.tanggal, dateRange)));
  let itemRows = $derived(allItems.filter((item) => inRange(item.tanggal, dateRange)));

  let totalBruto = $derived(rows.reduce((sum, row) => sum + row.nilaiJual, 0));
  let totalBiayaAdmin = $derived(rows.reduce((sum, row) => sum + row.biayaAdmin, 0));
  let totalPenjualan = $derived(rows.reduce((sum, row) => sum + row.nilaiBersih, 0));
  let totalPcs = $derived(rows.reduce((sum, row) => sum + row.pcsKeluar, 0));
  let totalPending = $derived(rows.reduce((sum, row) => sum + row.pcsPending, 0));

  // Per kanal/tujuan: nilai bersih terbesar di atas, lengkap dengan porsinya.
  let kanalRows = $derived.by(() => {
    const map = new Map<string, { tujuan: string; total: number; pcs: number; order: number }>();
    for (const row of rows) {
      const item = map.get(row.tujuan) ?? { tujuan: row.tujuan, total: 0, pcs: 0, order: 0 };
      item.total += row.nilaiBersih;
      item.pcs += row.pcsKeluar;
      item.order += 1;
      map.set(row.tujuan, item);
    }
    return [...map.values()].sort((a, b) => b.total - a.total);
  });
  let totalKanal = $derived(kanalRows.reduce((sum, item) => sum + item.total, 0));

  // Produk terlaris: pcs terbanyak dulu.
  let produkRows = $derived.by(() => {
    const map = new Map<string, { model_id: string; nama_model: string; pcs: number; nilaiBersih: number; orderCount: number }>();
    for (const item of productSalesRows(itemRows)) {
      const cur = map.get(item.model_id) ?? { model_id: item.model_id, nama_model: item.nama_model, pcs: 0, nilaiBersih: 0, orderCount: 0 };
      cur.pcs += item.pcs;
      cur.nilaiBersih += item.nilaiBersih;
      cur.orderCount += item.orderCount;
      map.set(item.model_id, cur);
    }
    return [...map.values()].sort((a, b) => b.pcs - a.pcs || b.nilaiBersih - a.nilaiBersih);
  });
  let produkTampil = $derived(semuaProduk ? produkRows : produkRows.slice(0, 8));
  let maxProduk = $derived(Math.max(1, ...produkRows.map((item) => item.pcs)));

  async function load() {
    loading = true;
    errorMsg = null;
    try {
      const [keluar, models] = await Promise.all([getRiwayatBarangKeluarByPeriod(null), modelBajuCache.get()]);
      allRows = salesListRows(keluar, models);
      allItems = salesItemRows(keluar, models);
    } catch (e: any) {
      errorMsg = e?.message ?? "Gagal memuat penjualan.";
    } finally {
      loading = false;
    }
  }

  onMount(load);
</script>

<svelte:head><title>Penjualan - Zarqa ERP</title></svelte:head>

<div class="space-y-5">
  <div class="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
    <div>
      <h1 class="text-2xl font-semibold text-gray-900">Penjualan</h1>
      <p class="text-sm text-gray-500">Berapa yang terjual, lewat kanal apa, dan model apa yang paling laku.</p>
    </div>
    <div class="flex flex-wrap gap-2">
      <PeriodSelector bind:dateRange defaultPeriod="hari_ini" />
      <Button variant="outline" onclick={load}>Refresh</Button>
      <Button onclick={() => goto("/barang-keluar/catat")}>+ Order</Button>
    </div>
  </div>

  {#if errorMsg}
    <div class="rounded-lg border border-red-100 bg-red-50 px-4 py-3 text-sm text-red-700">{errorMsg}</div>
  {/if}

  <!-- Angka utama -->
  <div class="grid grid-cols-2 gap-3 xl:grid-cols-4">
    <div class="@container col-span-2 rounded-xl border border-gray-100 bg-white p-4 shadow-sm sm:col-span-1">
      <p class="text-xs font-medium text-gray-500">Penjualan bersih</p>
      <p class="mt-2 text-[clamp(0.875rem,9.5cqi,1.5rem)] font-bold tabular-nums text-gray-900">{loading ? "..." : rupiah(totalPenjualan)}</p>
      <p class="mt-1 text-xs text-gray-500">uang yang diterima setelah biaya admin</p>
    </div>
    <div class="@container col-span-2 rounded-xl border border-gray-100 bg-white p-4 shadow-sm sm:col-span-1">
      <p class="text-xs font-medium text-gray-500">Biaya admin marketplace</p>
      <p class="mt-2 text-[clamp(0.875rem,9.5cqi,1.5rem)] font-bold tabular-nums text-gray-900">{loading ? "..." : rupiah(totalBiayaAdmin)}</p>
      <p class="mt-1 text-xs text-gray-500">dari penjualan kotor {rupiah(totalBruto)}</p>
    </div>
    <div class="rounded-xl border border-gray-100 bg-white p-4 shadow-sm">
      <p class="text-xs font-medium text-gray-500">Order terkirim</p>
      <p class="mt-2 text-lg font-bold tabular-nums text-gray-900 sm:text-2xl">{loading ? "..." : fmt(rows.length)}</p>
      <p class="mt-1 text-xs text-gray-500">{fmt(totalPcs)} pcs keluar</p>
    </div>
    <div class="rounded-xl border p-4 shadow-sm {totalPending > 0 ? 'border-amber-200 bg-amber-50' : 'border-gray-100 bg-white'}">
      <p class="text-xs font-medium {totalPending > 0 ? 'text-amber-800' : 'text-gray-500'}">Pending</p>
      <p class="mt-2 text-lg font-bold tabular-nums sm:text-2xl {totalPending > 0 ? 'text-amber-900' : 'text-gray-900'}">{loading ? "..." : `${fmt(totalPending)} pcs`}</p>
      <p class="mt-1 text-xs {totalPending > 0 ? 'text-amber-800' : 'text-gray-500'}">{totalPending > 0 ? "menunggu stok tersedia" : "tidak ada yang tertunda"}</p>
    </div>
  </div>

  <div class="grid grid-cols-1 gap-5 lg:grid-cols-2">
    <!-- Kanal -->
    <section class="rounded-xl border border-gray-100 bg-white p-5 shadow-sm">
      <div class="mb-4 flex items-start justify-between gap-3">
        <div>
          <h2 class="text-sm font-semibold text-gray-900">Penjualan per kanal</h2>
          <p class="text-xs text-gray-500">Nilai bersih dan porsinya dari total.</p>
        </div>
        <Button size="sm" variant="outline" onclick={() => goto("/penjualan/order")}>Lihat order</Button>
      </div>
      {#if kanalRows.length === 0}
        <p class="py-10 text-center text-sm text-gray-500">Belum ada penjualan pada periode ini.</p>
      {:else}
        <ul class="space-y-4">
          {#each kanalRows.slice(0, 8) as item}
            {@const pct = totalKanal > 0 ? Math.round((item.total / totalKanal) * 100) : 0}
            <li>
              <div class="mb-1 flex items-baseline justify-between gap-3 text-sm">
                <span class="truncate font-medium text-gray-800">{item.tujuan}</span>
                <span class="shrink-0 font-semibold tabular-nums text-gray-900">{rupiah(item.total)}</span>
              </div>
              <div class="h-2 overflow-hidden rounded-full bg-gray-100">
                <div class="h-full rounded-full bg-gray-800" style="width:{Math.max(3, pct)}%"></div>
              </div>
              <p class="mt-1 text-xs text-gray-500">{pct}% · {fmt(item.pcs)} pcs · {item.order} order</p>
            </li>
          {/each}
        </ul>
      {/if}
    </section>

    <!-- Produk -->
    <section class="rounded-xl border border-gray-100 bg-white p-5 shadow-sm">
      <div class="mb-4">
        <h2 class="text-sm font-semibold text-gray-900">Model paling laku</h2>
        <p class="text-xs text-gray-500">Diurutkan dari pcs terbanyak. Klik untuk melihat stok model.</p>
      </div>
      {#if produkRows.length === 0}
        <p class="py-10 text-center text-sm text-gray-500">Belum ada produk keluar pada periode ini.</p>
      {:else}
        <ul class="space-y-3">
          {#each produkTampil as item, i}
            <li>
              <a href={`/barang-jadi/${item.model_id}`} class="block rounded-lg px-2 py-1.5 transition hover:bg-gray-50">
                <div class="mb-1 flex items-baseline justify-between gap-3 text-sm">
                  <span class="min-w-0 truncate font-medium text-gray-800"><span class="mr-2 text-xs text-gray-400">{i + 1}</span>{item.nama_model}</span>
                  <span class="shrink-0 tabular-nums text-gray-600"><strong class="text-gray-900">{fmt(item.pcs)} pcs</strong> · {rupiah(item.nilaiBersih)}</span>
                </div>
                <div class="h-1.5 overflow-hidden rounded-full bg-gray-100">
                  <div class="h-full rounded-full bg-gray-800" style="width:{Math.max(3, (item.pcs / maxProduk) * 100)}%"></div>
                </div>
              </a>
            </li>
          {/each}
        </ul>
        {#if produkRows.length > 8}
          <div class="mt-3">
            <Button size="sm" variant="ghost" onclick={() => (semuaProduk = !semuaProduk)}>
              {semuaProduk ? "Tampilkan 8 teratas" : `Lihat semua (${produkRows.length} model)`}
            </Button>
          </div>
        {/if}
      {/if}
    </section>
  </div>

  <!-- Order terbaru -->
  <section class="rounded-xl border border-gray-100 bg-white p-5 shadow-sm">
    <div class="mb-3 flex items-center justify-between">
      <div>
        <h2 class="text-sm font-semibold text-gray-900">Order terbaru</h2>
        <p class="text-xs text-gray-500">Enam barang keluar terakhir pada periode ini.</p>
      </div>
      <Button size="sm" variant="outline" onclick={() => goto("/penjualan/order")}>Semua order</Button>
    </div>
    {#if rows.length === 0}
      <p class="py-8 text-center text-sm text-gray-500">Belum ada order.</p>
    {:else}
      <ul class="divide-y divide-gray-100">
        {#each rows.slice(0, 6) as row}
          <li>
            <button class="flex w-full items-center justify-between gap-3 py-2.5 text-left hover:bg-gray-50" onclick={() => goto(`/penjualan/order?open=${row.id}`)}>
              <span class="min-w-0">
                <span class="block truncate text-sm font-medium text-gray-900">{row.label}</span>
                <span class="block text-xs text-gray-500">{row.tujuan} · {fmt(row.pcsKeluar)} pcs · {formatDate(row.tanggal)}</span>
              </span>
              <span class="shrink-0 text-sm font-semibold tabular-nums text-gray-900">{rupiah(row.nilaiBersih)}</span>
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </section>
</div>
