<script lang="ts">
  import { kodeBatch } from '$lib/kode-batch';
  import { batchCache } from '$lib/stores/data-cache.svelte';
  import { getPerformaPerDivisi, type PerformaKaryawan, type DivisiKey } from '$lib/firebase/performa';
  import { STATUS_LABEL, type BatchProduksi, type StatusBatch } from '$lib/types';
  import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
  import PeriodSelector from '$lib/components/period-selector.svelte';
  import { Button } from '$lib/components/ui/button';
  import * as Table from '$lib/components/ui/table';
  import { getPeriodRange, type DateRange } from '$lib/period';

  /**
   * Tahap kerja yang dilihat pemilik, urut sesuai alur:
   * kain -> cutting -> (hasil masuk stok potongan) -> antre jahit -> jahit.
   * Order jahit dari potongan berstatus CUTTING_DONE sampai dimulai, jadi itu
   * antrean JAHIT, bukan pekerjaan cutting.
   */
  type TahapKey = 'kain' | 'cutting' | 'antre_jahit' | 'jahit';
  const TAHAP: { key: TahapKey; label: string; hint: string; badge: string }[] = [
    { key: 'kain', label: 'Menunggu kain', hint: 'Order cutting, kain belum lengkap', badge: 'bg-cyan-100 text-cyan-800' },
    { key: 'cutting', label: 'Sedang cutting', hint: 'Siap atau sedang dipotong', badge: 'bg-orange-100 text-orange-800' },
    { key: 'antre_jahit', label: 'Antre jahit', hint: 'Order jahit belum dimulai', badge: 'bg-yellow-100 text-yellow-800' },
    { key: 'jahit', label: 'Sedang jahit', hint: 'Dijahit atau menunggu setor', badge: 'bg-blue-100 text-blue-800' },
  ];
  const DIVISI: DivisiKey[] = ['Cutting', 'Jahit', 'Steam'];
  const PER_HALAMAN = 15;

  function tahapDari(batch: BatchProduksi): TahapKey | null {
    switch (batch.status) {
      case 'PENDING_KAIN': return 'kain';
      case 'PENDING_CUTTING':
      case 'CUTTING_IN_PROGRESS': return 'cutting';
      case 'CUTTING_DONE':
        // Hasil cutting asli sudah ada di stok potongan: bukan pekerjaan berjalan.
        return batch.dari_potongan || (batch.jenis_produk === 'hijab' && !batch.stok_potongan_synced)
          ? 'antre_jahit'
          : null;
      case 'JAHIT_IN_PROGRESS':
      case 'JAHIT_DONE': return 'jahit';
      default: return null;
    }
  }
  const tahapInfo = (key: TahapKey) => TAHAP.find((t) => t.key === key)!;

  let batches = $state<BatchProduksi[]>([]);
  let loading = $state(true);
  let loadingPerforma = $state(true);
  let activeDivisi = $state<DivisiKey>('Cutting');
  let performa = $state<Record<DivisiKey, PerformaKaryawan[]>>({ Cutting: [], Jahit: [], Steam: [], Keluar: [] });
  let filterTahap = $state<TahapKey | 'semua'>('semua');
  let halaman = $state(1);
  let dateRange = $state<DateRange>(getPeriodRange('bulan_ini'));
  let dari = $derived(dateRange ? toInputDate(dateRange.start) : '');
  let sampai = $derived(dateRange ? toInputDate(dateRange.end) : '');

  function toInputDate(date: Date): string {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }
  function toDate(value: any): Date | null {
    if (!value) return null;
    return value.toDate ? value.toDate() : new Date(value);
  }

  let filtered = $derived.by(() => batches.filter((batch) => {
    const date = toDate(batch.createdAt);
    if (!date) return true;
    const start = dari ? new Date(`${dari}T00:00:00`) : null;
    const end = sampai ? new Date(`${sampai}T23:59:59.999`) : null;
    return (!start || date >= start) && (!end || date <= end);
  }));

  const pcsBatch = (batch: BatchProduksi) => batch.pcs_saat_ini ?? batch.total_pcs;
  const fmt = (n: number) => n.toLocaleString('id-ID');

  let ringkas = $derived(TAHAP.map((t) => {
    const list = filtered.filter((b) => tahapDari(b) === t.key);
    return { ...t, batch: list.length, pcs: list.reduce((sum, b) => sum + pcsBatch(b), 0) };
  }));
  let totalBatch = $derived(filtered.length);

  let daftar = $derived.by(() => filtered
    .filter((b) => filterTahap === 'semua' || tahapDari(b) === filterTahap)
    .sort((a, b) => umur(b.createdAt) - umur(a.createdAt) || pcsBatch(b) - pcsBatch(a)));
  let jumlahHalaman = $derived(Math.max(1, Math.ceil(daftar.length / PER_HALAMAN)));
  let tampil = $derived(daftar.slice((halaman - 1) * PER_HALAMAN, halaman * PER_HALAMAN));

  function pilihTahap(key: TahapKey | 'semua') { filterTahap = key; halaman = 1; }

  function umur(value: any): number {
    const date = toDate(value);
    return date ? Math.max(0, Math.floor((Date.now() - date.getTime()) / 86400000)) : 0;
  }
  function formatDate(value: any): string {
    const date = toDate(value);
    return date ? date.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' }) : '-';
  }
  function petugas(batch: BatchProduksi): string {
    const key = tahapDari(batch) === 'kain' || tahapDari(batch) === 'cutting' ? 'cutting' : 'jahit';
    return batch.penugasan?.[key]?.nama ?? '';
  }
  function ukuranRingkas(batch: BatchProduksi): string {
    if (batch.jenis_produk === 'hijab') return 'Tanpa ukuran';
    return (batch.detail_ukuran ?? []).map((d) => `${d.ukuran}:${d.jumlah_pcs}`).join(', ');
  }

  function reloadPerforma() {
    loadingPerforma = true;
    getPerformaPerDivisi({ dari: dari || undefined, sampai: sampai || undefined })
      .then((data) => { performa = data; })
      .finally(() => { loadingPerforma = false; });
  }
  async function refresh() {
    loading = true;
    try {
      const all = await batchCache.get(true);
      batches = all.filter((batch) => tahapDari(batch) !== null);
    } finally {
      loading = false;
    }
    reloadPerforma();
  }

  $effect(() => {
    dari; sampai;
    refresh();
  });
</script>

<div class="mb-5 flex flex-wrap items-start justify-between gap-3">
  <div>
    <h1 class="text-xl font-semibold text-gray-900">Monitor Produksi</h1>
    <p class="mt-1 text-sm text-gray-500">Apa yang sedang berjalan, siapa yang mengerjakan, dan mana yang tertahan.</p>
  </div>
  <div class="flex flex-wrap items-center gap-2">
    <PeriodSelector bind:dateRange defaultPeriod="bulan_ini" />
    <Button variant="outline" onclick={refresh}><RefreshCwIcon class="h-4 w-4 {loading ? 'animate-spin' : ''}" /> Refresh</Button>
  </div>
</div>

<!-- Ringkasan per tahap, urut sesuai alur kerja -->
<div class="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
  {#each ringkas as t, i}
    <button
      type="button"
      onclick={() => pilihTahap(filterTahap === t.key ? 'semua' : t.key)}
      class="rounded-xl border bg-white p-4 text-left shadow-sm transition hover:border-gray-300 {filterTahap === t.key ? 'border-gray-900 ring-1 ring-gray-900' : 'border-gray-100'}"
    >
      <p class="text-xs font-medium text-gray-500">{i + 1}. {t.label}</p>
      <p class="mt-2 text-2xl font-bold text-gray-900">{fmt(t.batch)} <span class="text-sm font-medium text-gray-500">batch</span></p>
      <p class="mt-1 text-xs text-gray-500">{fmt(t.pcs)} pcs</p>
      <p class="mt-2 text-xs text-gray-400">{t.hint}</p>
    </button>
  {/each}
</div>

<!-- Daftar batch berjalan: satu tabel, berhalaman -->
<section class="mb-5 overflow-hidden rounded-xl border border-gray-100 bg-white shadow-sm">
  <div class="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 px-5 py-4">
    <div>
      <h2 class="text-sm font-semibold text-gray-900">Batch berjalan</h2>
      <p class="text-xs text-gray-500">
        {filterTahap === 'semua' ? `Semua tahap, ${fmt(totalBatch)} batch` : `${tahapInfo(filterTahap).label}, ${fmt(daftar.length)} batch`}.
        Yang paling lama menunggu ada di atas.
      </p>
    </div>
    <div class="flex flex-wrap gap-1.5">
      <Button size="sm" variant={filterTahap === 'semua' ? 'default' : 'outline'} onclick={() => pilihTahap('semua')}>Semua</Button>
      {#each TAHAP as t}
        <Button size="sm" variant={filterTahap === t.key ? 'default' : 'outline'} onclick={() => pilihTahap(t.key)}>{t.label}</Button>
      {/each}
    </div>
  </div>

  {#if loading}
    <p class="p-10 text-center text-sm text-gray-500">Memuat batch...</p>
  {:else if daftar.length === 0}
    <p class="p-10 text-center text-sm text-gray-500">Tidak ada batch pada tahap dan periode ini.</p>
  {:else}
    <Table.Root>
      <Table.Header>
        <Table.Row>
          <Table.Head>Model</Table.Head>
          <Table.Head>Tahap</Table.Head>
          <Table.Head>Petugas</Table.Head>
          <Table.Head class="text-right">Pcs</Table.Head>
          <Table.Head class="text-right">Dibuat</Table.Head>
          <Table.Head class="text-right">Umur</Table.Head>
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {#each tampil as batch (batch.id)}
          {@const t = tahapInfo(tahapDari(batch)!)}
          {@const hari = umur(batch.createdAt)}
          <Table.Row class="cursor-pointer" onclick={() => (location.href = `/monitor-produksi/${batch.id}`)}>
            <Table.Cell>
              <a href="/monitor-produksi/{batch.id}" class="block font-medium text-gray-900">{batch.nama_model}</a>
              <span class="block select-all font-mono text-xs text-gray-600">{kodeBatch(batch)}</span>
              <span class="mt-0.5 flex items-center gap-1.5 text-xs text-gray-500">
                {#if batch.kode_hex_warna}<span class="h-2.5 w-2.5 rounded-full ring-1 ring-black/10" style="background:{batch.kode_hex_warna}"></span>{/if}
                {batch.nama_warna || 'Tanpa warna'} · {ukuranRingkas(batch)}
              </span>
            </Table.Cell>
            <Table.Cell><span class="rounded-full px-2 py-0.5 text-xs font-semibold {t.badge}">{t.label}</span></Table.Cell>
            <Table.Cell class="text-gray-700">{petugas(batch) || 'Belum ditugaskan'}</Table.Cell>
            <Table.Cell class="text-right font-medium">{fmt(pcsBatch(batch))}</Table.Cell>
            <Table.Cell class="text-right text-gray-500">{formatDate(batch.createdAt)}</Table.Cell>
            <Table.Cell class="text-right"><span class="text-sm font-semibold {hari > 5 ? 'text-red-700' : 'text-gray-700'}">{hari} hari</span></Table.Cell>
          </Table.Row>
        {/each}
      </Table.Body>
    </Table.Root>
    {#if jumlahHalaman > 1}
      <div class="flex items-center justify-between border-t border-gray-100 px-5 py-3 text-sm text-gray-500">
        <span>Halaman {halaman} dari {jumlahHalaman}</span>
        <div class="flex gap-2">
          <Button size="sm" variant="outline" disabled={halaman <= 1} onclick={() => (halaman -= 1)}>Sebelumnya</Button>
          <Button size="sm" variant="outline" disabled={halaman >= jumlahHalaman} onclick={() => (halaman += 1)}>Berikutnya</Button>
        </div>
      </div>
    {/if}
  {/if}
</section>

<!-- Performa: siapa mengerjakan berapa pada periode terpilih -->
<section class="overflow-hidden rounded-xl border border-gray-100 bg-white shadow-sm">
  <div class="border-b border-gray-100 px-5 py-4">
    <h2 class="text-sm font-semibold text-gray-900">Hasil kerja per karyawan</h2>
    <p class="text-xs text-gray-500">Pcs bagus yang diselesaikan pada periode terpilih.</p>
  </div>
  <div class="flex gap-1.5 border-b border-gray-100 px-5 py-3">
    {#each DIVISI as tab}
      <Button size="sm" variant={activeDivisi === tab ? 'default' : 'outline'} onclick={() => (activeDivisi = tab)}>{tab} ({performa[tab].length})</Button>
    {/each}
  </div>
  {#if loadingPerforma}
    <p class="p-6 text-sm text-gray-500">Memuat hasil kerja...</p>
  {:else if performa[activeDivisi].length === 0}
    <p class="p-6 text-sm text-gray-500">Belum ada hasil selesai pada periode ini.</p>
  {:else}
    {@const maks = Math.max(...performa[activeDivisi].map((item) => item.total_pcs_berhasil), 1)}
    <ul class="space-y-3 p-5">
      {#each performa[activeDivisi] as item}
        <li>
          <div class="mb-1 flex items-center justify-between gap-3 text-sm">
            <span class="truncate font-medium text-gray-800">{item.nama}</span>
            <span class="shrink-0 text-gray-600">
              <strong class="text-gray-900">{fmt(item.total_pcs_berhasil)} pcs</strong>
              · {item.jumlah_batch} batch
              {#if item.total_pcs_reject > 0}· <span class="text-red-700">reject {fmt(item.total_pcs_reject)}</span>{/if}
            </span>
          </div>
          <div class="h-2 overflow-hidden rounded-full bg-gray-100">
            <div class="h-full rounded-full bg-gray-800" style="width:{Math.max(3, (item.total_pcs_berhasil / maks) * 100)}%"></div>
          </div>
        </li>
      {/each}
    </ul>
  {/if}
</section>
