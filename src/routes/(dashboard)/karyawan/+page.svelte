<script lang="ts">
  import { onMount } from "svelte";
  import { karyawanCache } from "$lib/stores/data-cache.svelte";
  import { isKaryawanManager } from "$lib/stores/auth.store";
  import { ROLE_LABEL } from "$lib/firebase/karyawan";
  import { getPenggajianPeriode, getPembayaranGajiPeriode, type PembayaranGajiRecord } from "$lib/firebase/penggajian";
  import { sisaBelumDibayar } from "$lib/gaji-tercakup";
  import { getPeriodRange, type DateRange } from "$lib/period";
  import PeriodSelector from "$lib/components/period-selector.svelte";
  import type { UserProfile } from "$lib/types";
  import StatCard from "$lib/components/StatCard.svelte";
  import { Button } from "$lib/components/ui/button";
  import PackageIcon from "@lucide/svelte/icons/package";
  import * as Select from "$lib/components/ui/select/index.js";
  import UsersIcon from "@lucide/svelte/icons/users";
  import ClockIcon from "@lucide/svelte/icons/clock";
  import ShieldCheckIcon from "@lucide/svelte/icons/shield-check";
  import AlertTriangleIcon from "@lucide/svelte/icons/triangle-alert";
  import BanknoteIcon from "@lucide/svelte/icons/banknote";
  import PieChartIcon from "@lucide/svelte/icons/pie-chart";
  import TrophyIcon from "@lucide/svelte/icons/trophy";
  import UsersRoundIcon from "@lucide/svelte/icons/users-round";

  // ── State ──────────────────────────────────────────────────────────
  let karyawanList = $state<UserProfile[]>([]);
  let loading = $state(true);
  let penggajianMingguIni = $state<Awaited<ReturnType<typeof getPenggajianPeriode>>>([]);
  let pembayaranMingguIni = $state<PembayaranGajiRecord[]>([]);
  let loadingGaji = $state(true);
  let dateRange = $state<DateRange>(getPeriodRange("minggu_ini"));

  const bulanIni = new Date().toLocaleDateString("id-ID", {
    month: "long",
    year: "numeric",
  });

  // ── Derived ────────────────────────────────────────────────────────
  let totalPermanent = $derived(
    karyawanList.filter((k) => k.tipe_akun === "permanent").length,
  );
  let totalTemporary = $derived(
    karyawanList.filter((k) => k.tipe_akun === "temporary").length,
  );
  let totalExpired = $derived(
    karyawanList.filter(
      (k) => k.tipe_akun === "temporary" && isExpired(k.tanggal_expired),
    ).length,
  );
  let totalExpiringSoon = $derived(
    karyawanList.filter(
      (k) =>
        k.tipe_akun === "temporary" &&
        !isExpired(k.tanggal_expired) &&
        daysUntil(k.tanggal_expired) <= 14,
    ).length,
  );
  let tipePenggajianCount = $derived.by(() => {
    const map = { harian: 0, mingguan: 0, bulanan: 0, tahunan: 0 };
    for (const k of karyawanList) {
      map[k.tipe_penggajian ?? "bulanan"] += 1;
    }
    return map;
  });

  let totalPcsMingguIni = $derived(
    penggajianMingguIni.reduce((s, d) => s + d.total_pcs, 0),
  );
  let karyawanAktifMingguIni = $derived(
    new Set(penggajianMingguIni.map((d) => d.uid)).size,
  );

  let totalNominalDibayar = $derived(
    pembayaranMingguIni.reduce((sum, payment) => sum + (payment.total_gaji || 0), 0),
  );
  // Karyawan yang sudah dibayar tetap muncul bila ada pcs baru setelah pembayaran.
  let karyawanProduksiBelumDibayar = $derived(
    penggajianMingguIni
      .map((row) => sisaBelumDibayar(row, pembayaranMingguIni))
      .filter((row) => row.total_pcs > 0),
  );
  let produktivitasPerDivisi = $derived.by(() => {
    const map = new Map<string, { divisi: string; pcs: number; karyawan: number }>();
    for (const row of penggajianMingguIni) {
      const current = map.get(row.divisi) ?? { divisi: row.divisi, pcs: 0, karyawan: 0 };
      current.pcs += row.total_pcs;
      current.karyawan += 1;
      map.set(row.divisi, current);
    }
    return [...map.values()].sort((a, b) => b.pcs - a.pcs);
  });
  let kontrakAkanBerakhir = $derived(
    karyawanList.filter((k) =>
      k.tipe_akun === "temporary" &&
      !isExpired(k.tanggal_expired) &&
      daysUntil(k.tanggal_expired) <= 30,
    ).sort((a, b) => daysUntil(a.tanggal_expired) - daysUntil(b.tanggal_expired)),
  );

  let filterDivisi = $state("all");
  let tampilSemuaPeringkat = $state(false);
  let peringkat = $derived(
    [...penggajianMingguIni]
      .filter((d) => filterDivisi === "all" || d.divisi === filterDivisi)
      .sort((a, b) => b.total_pcs - a.total_pcs),
  );
  let topKaryawanTerproduktif = $derived(tampilSemuaPeringkat ? peringkat : peringkat.slice(0, 5));
  let perluTindakan = $derived(karyawanProduksiBelumDibayar.length + kontrakAkanBerakhir.length + totalExpired);

  let maxPcsMingguIni = $derived(
    topKaryawanTerproduktif.length > 0 ? topKaryawanTerproduktif[0].total_pcs : 1
  );

  // ── Helpers ────────────────────────────────────────────────────────
  function isExpired(ts: any): boolean {
    if (!ts) return false;
    const d = ts.toDate ? ts.toDate() : new Date(ts);
    return d < new Date();
  }

  function daysUntil(ts: any): number {
    if (!ts) return Number.POSITIVE_INFINITY;
    const d = ts.toDate ? ts.toDate() : new Date(ts);
    const diff = d.getTime() - Date.now();
    return Math.ceil(diff / (1000 * 60 * 60 * 24));
  }

  function rupiah(n: number): string {
    return `Rp${Math.round(n).toLocaleString("id-ID")}`;
  }

  async function load(force = false) {
    loading = true;
    try {
      karyawanList = await karyawanCache.get(force);
    } finally {
      loading = false;
    }
  }

  async function loadGaji() {
    loadingGaji = true;
    try {
      const [payroll, payments] = await Promise.all([
        getPenggajianPeriode(dateRange),
        getPembayaranGajiPeriode(dateRange),
      ]);
      penggajianMingguIni = payroll;
      pembayaranMingguIni = payments;
    } catch {
      penggajianMingguIni = [];
    } finally {
      loadingGaji = false;
    }
  }

  onMount(() => {
    load();
  });

  $effect(() => {
    dateRange;
    loadGaji();
  });
</script>

{#if !$isKaryawanManager}
  <div
    class="flex flex-col items-center justify-center gap-3 py-24 text-center"
  >
    <div
      class="flex h-14 w-14 items-center justify-center rounded-full bg-red-100"
    >
      <svg
        class="h-7 w-7 text-red-400"
        xmlns="http://www.w3.org/2000/svg"
        fill="none"
        viewBox="0 0 24 24"
        stroke-width="1.5"
        stroke="currentColor"
      >
        <path
          stroke-linecap="round"
          stroke-linejoin="round"
          d="M16.5 10.5V6.75a4.5 4.5 0 1 0-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 0 0 2.25-2.25v-6.75a2.25 2.25 0 0 0-2.25-2.25H6.75a2.25 2.25 0 0 0-2.25 2.25v6.75a2.25 2.25 0 0 0 2.25 2.25Z"
        />
      </svg>
    </div>
    <p class="font-semibold text-gray-700">Akses Ditolak</p>
    <p class="text-sm text-gray-400">
      Halaman ini hanya dapat diakses oleh Owner, HR, atau Developer.
    </p>
  </div>
{:else}
  <!-- ── Header ─────────────────────────────────────────────────────── -->
  <div class="mb-5 flex flex-wrap items-start justify-between gap-4">
    <div>
      <h1 class="text-xl font-semibold text-gray-900">Performa Karyawan</h1>
      <p class="mt-0.5 text-sm text-gray-500">Siapa yang paling banyak menyelesaikan pcs, dan apa yang perlu ditindaklanjuti.</p>
    </div>
    <div class="flex flex-wrap items-center gap-2">
      <PeriodSelector bind:dateRange defaultPeriod="minggu_ini" />
      <Button variant="outline" onclick={() => { load(true); loadGaji(); }} disabled={loading}>Refresh</Button>
      <Button variant="outline" href="/karyawan/data">Kelola Data Karyawan</Button>
    </div>
  </div>

  <!-- ── Angka utama (4 saja) ───────────────────────────────────────── -->
  <div class="mb-5 grid grid-cols-2 gap-4 lg:grid-cols-4">
    <StatCard title="Pcs dikerjakan" value={totalPcsMingguIni} {loading} footerSubtext="jumlah semua divisi (1 pcs dihitung per divisi)" icon={PackageIcon} />
    <StatCard title="Karyawan produksi aktif" value={karyawanAktifMingguIni} {loading} footerSubtext={`dari ${karyawanList.length} akun`} icon={UsersIcon} />
    <StatCard
      title="Gaji dibayar"
      value={rupiah(totalNominalDibayar)}
      {loading}
      footerSubtext={`${pembayaranMingguIni.length} sudah · ${karyawanProduksiBelumDibayar.length} belum dibayar`}
      icon={BanknoteIcon}
    />
    <StatCard
      title="Perlu ditindaklanjuti"
      value={perluTindakan}
      {loading}
      footerSubtext={perluTindakan > 0 ? "lihat daftar di bawah" : "semua beres"}
      icon={AlertTriangleIcon}
      valueClass={perluTindakan > 0 ? "text-amber-700" : ""}
    />
  </div>

  <!-- ── Per divisi: tiga angka, tanpa grafik ───────────────────────── -->
  {#if produktivitasPerDivisi.length > 0}
    <div class="mb-5 grid grid-cols-3 gap-4">
      {#each ["Cutting", "Jahit", "Steam"] as nama}
        {@const d = produktivitasPerDivisi.find((x) => x.divisi === nama)}
        <div class="rounded-xl border border-gray-100 bg-white p-4 shadow-sm">
          <p class="text-xs font-medium text-gray-500">{nama}</p>
          <p class="mt-1 text-lg font-semibold tabular-nums text-gray-900 sm:text-2xl">{(d?.pcs ?? 0).toLocaleString("id-ID")} <span class="text-sm font-normal text-gray-500">pcs</span></p>
          <p class="text-xs text-gray-500">{d?.karyawan ?? 0} orang</p>
        </div>
      {/each}
    </div>
  {/if}

  <div class="mb-5 grid grid-cols-1 gap-4 lg:grid-cols-5">
    <!-- Peringkat -->
    <section class="overflow-hidden rounded-xl border border-gray-100 bg-white shadow-sm lg:col-span-3">
      <div class="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 px-5 py-4">
        <div>
          <h2 class="text-sm font-semibold text-gray-800">Peringkat produksi</h2>
          <p class="mt-0.5 text-xs text-gray-500">Urut dari pcs terbanyak.</p>
        </div>
        <Select.Root type="single" value={filterDivisi} onValueChange={(v) => { filterDivisi = v ?? "all"; tampilSemuaPeringkat = false; }}>
          <Select.Trigger class="w-40">{filterDivisi === "all" ? "Semua divisi" : filterDivisi}</Select.Trigger>
          <Select.Content>
            <Select.Item value="all">Semua divisi</Select.Item>
            <Select.Item value="Cutting">Cutting</Select.Item>
            <Select.Item value="Jahit">Jahit</Select.Item>
            <Select.Item value="Steam">Steam</Select.Item>
          </Select.Content>
        </Select.Root>
      </div>
      {#if loadingGaji}
        <div class="space-y-3 p-5">{#each Array(4) as _}<div class="h-5 w-full animate-pulse rounded bg-gray-100"></div>{/each}</div>
      {:else if peringkat.length === 0}
        <p class="px-5 py-10 text-center text-sm text-gray-500">Belum ada pcs selesai pada periode ini.</p>
      {:else}
        <ol class="divide-y divide-gray-100">
          {#each topKaryawanTerproduktif as k, index}
            {@const pct = Math.round((k.total_pcs / (peringkat[0]?.total_pcs || 1)) * 100)}
            <li class="flex items-center gap-3 px-5 py-3">
              <span class="w-5 shrink-0 text-center text-sm font-semibold tabular-nums text-gray-500">{index + 1}</span>
              <div class="min-w-0 flex-1">
                <div class="flex items-baseline gap-2">
                  <span class="truncate text-sm font-medium text-gray-900">{k.nama}</span>
                  <span class="shrink-0 text-xs text-gray-500">{k.divisi}</span>
                </div>
                <div class="mt-1.5 h-1.5 overflow-hidden rounded-full bg-gray-100"><div class="h-1.5 rounded-full bg-[var(--primary)]" style="width: {pct}%"></div></div>
              </div>
              <span class="shrink-0 text-sm font-semibold tabular-nums text-gray-900">{k.total_pcs.toLocaleString("id-ID")} <span class="font-normal text-gray-500">pcs</span></span>
            </li>
          {/each}
        </ol>
        {#if peringkat.length > 5}
          <div class="border-t border-gray-100 px-5 py-3">
            <Button variant="ghost" size="sm" onclick={() => (tampilSemuaPeringkat = !tampilSemuaPeringkat)}>
              {tampilSemuaPeringkat ? "Tampilkan 5 teratas saja" : `Tampilkan semua (${peringkat.length})`}
            </Button>
          </div>
        {/if}
      {/if}
    </section>

    <!-- Perlu tindakan -->
    <section class="space-y-4 lg:col-span-2">
      <div class="rounded-xl border border-gray-100 bg-white p-5 shadow-sm">
        <div class="mb-3 flex items-center justify-between">
          <h2 class="text-sm font-semibold text-gray-800">Belum dibayar ({karyawanProduksiBelumDibayar.length})</h2>
          <a href="/karyawan/penggajian" class="text-xs font-medium text-[var(--primary)] hover:underline">Buka penggajian</a>
        </div>
        {#if karyawanProduksiBelumDibayar.length === 0}
          <p class="text-sm text-gray-500">Semua sudah dibayar.</p>
        {:else}
          <ul class="divide-y divide-gray-100">
            {#each karyawanProduksiBelumDibayar.slice(0, 4) as row}
              <li class="flex items-center justify-between gap-3 py-2 text-sm"><span class="truncate text-gray-800">{row.nama}</span><span class="shrink-0 text-xs text-gray-500">{row.divisi} · {row.total_pcs.toLocaleString("id-ID")} pcs</span></li>
            {/each}
          </ul>
          {#if karyawanProduksiBelumDibayar.length > 4}<p class="mt-2 text-xs text-gray-500">+{karyawanProduksiBelumDibayar.length - 4} lainnya</p>{/if}
        {/if}
      </div>

      <div class="rounded-xl border border-gray-100 bg-white p-5 shadow-sm">
        <div class="mb-3 flex items-center justify-between">
          <h2 class="text-sm font-semibold text-gray-800">Kontrak</h2>
          <a href="/karyawan/data?filter=temporary" class="text-xs font-medium text-[var(--primary)] hover:underline">Kelola</a>
        </div>
        {#if totalExpired === 0 && kontrakAkanBerakhir.length === 0}
          <p class="text-sm text-gray-500">Tidak ada kontrak yang perlu diperhatikan.</p>
        {:else}
          {#if totalExpired > 0}
            <p class="mb-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{totalExpired} kontrak sudah berakhir. Akun itu tidak bisa login sampai diperbarui.</p>
          {/if}
          <ul class="divide-y divide-gray-100">
            {#each kontrakAkanBerakhir.slice(0, 4) as employee}
              <li class="flex items-center justify-between gap-3 py-2 text-sm"><span class="truncate text-gray-800">{employee.name}</span><span class="shrink-0 text-xs font-medium text-amber-700">{daysUntil(employee.tanggal_expired)} hari lagi</span></li>
            {/each}
          </ul>
        {/if}
      </div>
    </section>
  </div>
{/if}
