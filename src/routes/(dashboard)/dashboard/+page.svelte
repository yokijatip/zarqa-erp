<script lang="ts">
  import { kodeBatch } from '$lib/kode-batch';
  import { onMount, onDestroy, tick } from "svelte";
  import { Chart, registerables } from "chart.js";
  import type {
    BatchProduksi,
    StokKain,
    StokBarangJadi,
    BarangKeluar,
    BarangKeluarItem,
    ModelBaju,
    StatusBatch,
    TransaksiKeuangan,
    SaldoAwalKeuangan,
    TutupBukuTahunan,
    AsetPerusahaan,
    UserProfile,
  } from "$lib/types";
  import { STATUS_LABEL } from "$lib/types";
  import {
    batchCache,
    stokKainCache,
    barangJadiCache,
    modelBajuCache,
    kasKeluarCache,
    kasTransaksiCache,
    kasGajiCache,
    saldoAwalCache,
    tutupBukuCache,
    asetCache,
    karyawanCache,
  } from "$lib/stores/data-cache.svelte";
  import { type DateRange, filterByRange, getPeriodRange } from "$lib/period";
  import PeriodSelector from "$lib/components/period-selector.svelte";
  import {
    buildManualLines,
    buildPayrollLines,
    buildSalesLines,
    filterBaris,
    gabungkanBaris,
    hitungGajiRegulerEstimasi,
    hitungKas,
    hitungLabaRugi,
    labelPeriode,
  } from "$lib/finance/ledger";
  import { Button } from "$lib/components/ui/button";
  import RefreshCwIcon from "@lucide/svelte/icons/refresh-cw";
  import TriangleAlertIcon from "@lucide/svelte/icons/triangle-alert";
  import ArrowRightIcon from "@lucide/svelte/icons/arrow-right";
  import type { PembayaranGajiRecord } from "$lib/firebase/penggajian";
  import { hargaJualUntukUkuran, hargaProduksiUntukUkuran } from "$lib/sales/penjualan";

  Chart.register(...registerables);
  // Operate: tanpa animasi grafik, angka langsung terbaca dan hasil capture stabil.
  Chart.defaults.animation = false;

  // Helpers
  function formatRupiah(val: number): string {
    return new Intl.NumberFormat("id-ID", {
      style: "currency",
      currency: "IDR",
      maximumFractionDigits: 0,
    }).format(val);
  }

  // Real Data State
  let batches = $state<BatchProduksi[]>([]);
  let stokKain = $state<StokKain[]>([]);
  let barangJadi = $state<StokBarangJadi[]>([]);
  let modelBaju = $state<ModelBaju[]>([]);
  // Seluruh riwayat keuangan: saldo kas butuh data dari awal, bukan hanya periode terpilih.
  let kasBarangKeluar = $state<BarangKeluar[]>([]);
  let kasTransaksi = $state<TransaksiKeuangan[]>([]);
  let kasGaji = $state<PembayaranGajiRecord[]>([]);
  let saldoAwal = $state<SaldoAwalKeuangan | null>(null);
  let tutupBuku = $state<TutupBukuTahunan[]>([]);
  let asetList = $state<AsetPerusahaan[]>([]);
  let karyawanList = $state<UserProfile[]>([]);
  let loading = $state(false);
  let lastLoaded = $state<Date | null>(null);
  let errorMsg = $state<string | null>(null);

  // Date Range State
  let dateRange = $state<DateRange>(getPeriodRange('bulan_ini'));

  // Data periode diambil dari data semua-waktu di cache (tanpa baca Firestore lagi).
  let barangKeluar = $derived(
    filterByRange(kasBarangKeluar, dateRange, (k) => k.tanggal_keluar)
  );
  let transaksiKeuangan = $derived(
    filterByRange(kasTransaksi, dateRange, (t) => t.tanggal)
  );
  let pembayaranGaji = $derived(
    dateRange
      ? kasGaji.filter((g) => {
          const mulai = g.periode_start ? new Date(g.periode_start) : null;
          const akhir = g.periode_end ? new Date(g.periode_end) : null;
          if (!mulai || !akhir) return true;
          return !(akhir < dateRange!.start || mulai > dateRange!.end);
        })
      : kasGaji
  );

  // Derived: filtered by date range
  let keluarFiltered = $derived(
    filterByRange(barangKeluar, dateRange, (k) => k.tanggal_keluar)
  );

  let transaksiFiltered = $derived(
    filterByRange(transaksiKeuangan, dateRange, (t) => t.tanggal)
  );

  // Derived KPIs
  // Cutting baju yang sudah selesai (CUTTING_DONE, bukan batch jahit dari potongan)
  // hasilnya sudah masuk stok potongan, jadi bukan antrean jahit dan sudah tuntas.
  const cuttingTuntas = (b: BatchProduksi) =>
    b.status === "CUTTING_DONE" && !b.dari_potongan && (b.jenis_produk !== "hijab" || !!b.stok_potongan_synced);
  let batchAktif = $derived(
    batches.filter((b) => b.status !== "COMPLETED" && !cuttingTuntas(b)),
  );
  let batchSelesai = $derived(
    batches.filter((b) => b.status === "COMPLETED" || cuttingTuntas(b)).length,
  );
  let totalStokPcs = $derived(
    barangJadi.reduce((s, b) => s + b.stok_tersedia, 0),
  );
  let totalKainYard = $derived(
    stokKain.reduce((s, k) => s + k.stok_tersedia, 0),
  );
  let modelMap = $derived(new Map(modelBaju.map((m) => [m.id, m])));
  let modelNameMap = $derived(new Map(modelBaju.map((m) => [m.nama_model, m])));

  const KRITIS_BARANG_JADI = 5; // sama dengan halaman Barang Jadi
  const KRITIS_KAIN = 100;

  function fulfilledKeluarItems(k: BarangKeluar): BarangKeluarItem[] {
    return k.items && k.items.length > 0
      ? k.items.filter((item) => item.status !== "pending")
      : [
          {
            model_id: k.model_id,
            nama_model: k.nama_model,
            ...(k.nama_warna ? { nama_warna: k.nama_warna } : {}),
            ...(k.kode_hex_warna ? { kode_hex_warna: k.kode_hex_warna } : {}),
            detail_keluar: k.detail_keluar,
            total_pcs: k.total_pcs,
            status: "keluar",
          },
        ];
  }

  let keluarItemsFiltered = $derived.by(() =>
    keluarFiltered.flatMap((k) => fulfilledKeluarItems(k)),
  );
  let totalKeluarPcs = $derived(
    keluarItemsFiltered.reduce((s, item) => s + item.total_pcs, 0),
  );
  let totalListKeluar = $derived(keluarFiltered.length);
  let pendingKeluarPcs = $derived(
    keluarFiltered.reduce((s, item) => s + (item.total_pending_pcs ?? 0), 0),
  );
  let pendingKeluarList = $derived(
    keluarFiltered.filter((item) => (item.total_pending_pcs ?? 0) > 0 || item.status === "pending").length,
  );
  let stokKainKritis = $derived(
    stokKain.filter((k) => k.stok_tersedia < KRITIS_KAIN),
  );
  let stokBarangJadiKritis = $derived(
    barangJadi.filter((item) => item.stok_tersedia > 0 && item.stok_tersedia <= KRITIS_BARANG_JADI),
  );
  let stokKainRingkas = $derived.by(() =>
    [...stokKain]
      .sort((a, b) => {
        const statusA = a.stok_tersedia < 100 ? 0 : a.stok_tersedia < 250 ? 1 : 2;
        const statusB = b.stok_tersedia < 100 ? 0 : b.stok_tersedia < 250 ? 1 : 2;
        if (statusA !== statusB) return statusA - statusB;
        return a.stok_tersedia - b.stok_tersedia;
      })
      .slice(0, 5),
  );

  // Angka kas memakai aturan yang sama dengan halaman Keuangan ($lib/finance/ledger).
  let kasLines = $derived(
    gabungkanBaris(
      buildSalesLines(kasBarangKeluar, modelBaju),
      buildManualLines(kasTransaksi),
      buildPayrollLines(kasGaji),
    ),
  );
  let kas = $derived(hitungKas(kasLines, dateRange, { saldoAwal, tutupBuku }));
  // Laba memakai aturan yang sama dengan halaman Keuangan.
  let laba = $derived(
    hitungLabaRugi(
      filterBaris(kasLines, dateRange),
      dateRange,
      asetList,
      hitungGajiRegulerEstimasi(karyawanList, dateRange),
    ),
  );
  let peringatanData = $derived.by(() => {
    const list: Array<{ level: "bad" | "warn"; judul: string; teks: string; href?: string }> = [];
    if (!lastLoaded) return list;
    if (!kas.punyaSaldoPembuka) {
      list.push({
        level: "warn",
        judul: "Saldo awal belum diisi.",
        teks: "Uang kas dihitung dari nol, jadi bisa tampak negatif.",
        href: "/keuangan",
      });
    } else if (kas.saldoAkhir < 0) {
      list.push({
        level: "bad",
        judul: "Saldo kas negatif.",
        teks: "Uang keluar yang tercatat lebih besar dari saldo awal ditambah uang masuk.",
        href: "/keuangan",
      });
    }
    return list;
  });
  let totalPemasukan = $derived(kas.masuk);
  let totalPengeluaran = $derived(kas.keluar);
  let kasBersih = $derived(kas.saldoAkhir);
  let totalGajiTerbayar = $derived(
    pembayaranGaji.reduce((s, item) => s + (item.total_gaji ?? 0), 0),
  );
  let nilaiGudangProduksi = $derived.by(() =>
    barangJadi.reduce((sum, item) => {
      const model = modelMap.get(item.model_id) ?? modelNameMap.get(item.nama_model);
      return sum + item.stok_tersedia * hargaProduksiUntukUkuran(model, item.ukuran);
    }, 0),
  );

  const PIPELINE_GROUPS: Array<{ label: string; statuses: StatusBatch[]; href: string }> = [
    { label: "Butuh Kain", statuses: ["PENDING_KAIN"], href: "/produksi/cutting" },
    { label: "Siap Cutting", statuses: ["PENDING_CUTTING"], href: "/produksi/cutting" },
    { label: "Proses Cutting", statuses: ["CUTTING_IN_PROGRESS"], href: "/produksi/cutting" },
    { label: "Siap Jahit", statuses: ["CUTTING_DONE"], href: "/produksi/jahit" },
    { label: "Proses Jahit", statuses: ["JAHIT_IN_PROGRESS"], href: "/produksi/jahit" },
    { label: "Siap Steam", statuses: ["JAHIT_DONE"], href: "/produksi/steam" },
    { label: "Proses Steam", statuses: ["STEAM_IN_PROGRESS", "STEAM_DONE"], href: "/produksi/steam" },
  ];

  let pipelineSummary = $derived.by(() =>
    PIPELINE_GROUPS.map((group) => {
      const items = batchAktif.filter((batch) => group.statuses.includes(batch.status));
      return {
        ...group,
        count: items.length,
        pcs: items.reduce((sum, item) => sum + item.total_pcs, 0),
      };
    }),
  );

  let butuhTindakan = $derived.by(() => {
    const items: Array<{ label: string; value: string; href: string; tone: string }> = [];
    if (pendingKeluarPcs > 0) {
      items.push({
        label: "Pending barang keluar",
        value: `${pendingKeluarPcs.toLocaleString("id-ID")} pcs`,
        href: "/barang-keluar",
        tone: "text-red-700 bg-red-50 border-red-100",
      });
    }
    if (stokKainKritis.length > 0) {
      items.push({
        label: "Kain perlu restock",
        value: `${stokKainKritis.length} item`,
        href: "/stok-kain",
        tone: "text-amber-700 bg-amber-50 border-amber-100",
      });
    }
    if (stokBarangJadiKritis.length > 0) {
      items.push({
        label: "Barang jadi kritis",
        value: `${stokBarangJadiKritis.length} ukuran`,
        href: "/barang-jadi",
        tone: "text-rose-700 bg-rose-50 border-rose-100",
      });
    }
    const siapJahit = pipelineSummary.find((item) => item.label === "Siap Jahit")?.count ?? 0;
    const siapSteam = pipelineSummary.find((item) => item.label === "Siap Steam")?.count ?? 0;
    if (siapJahit + siapSteam > 0) {
      items.push({
        label: "Siap jahit/steam, belum dikerjakan",
        value: `${siapJahit + siapSteam} batch`,
        href: "/monitor-produksi",
        tone: "text-blue-700 bg-blue-50 border-blue-100",
      });
    }
    return items.slice(0, 4);
  });

  function stokKainLabel(kain: StokKain): string {
    return kain.nama_warna
      ? `${kain.nama_kain} - ${kain.nama_warna}`
      : kain.nama_kain;
  }

  function formatQty(value: number): string {
    const rounded = Math.round((Number(value) || 0) * 10) / 10;
    return rounded.toLocaleString("id-ID", { maximumFractionDigits: 1 });
  }

  // Derived: Estimasi Keuangan (Demo)
  let estimasiKeuangan = $derived.by(() => {
    let pendapatan = 0;
    let biayaProduksi = 0;
    let pcsTanpaHargaJual = 0;
    let pcsTanpaHargaProduksi = 0;

    for (const item of keluarItemsFiltered) {
      const model = modelMap.get(item.model_id) ?? modelNameMap.get(item.nama_model);
      const nilaiJualItem = item.detail_keluar.reduce(
        (sum, detail) => sum + detail.jumlah_pcs * (detail.harga_jual && detail.harga_jual > 0 ? detail.harga_jual : hargaJualUntukUkuran(model, detail.ukuran)),
        0,
      );
      if (nilaiJualItem > 0) pendapatan += nilaiJualItem;
      else pcsTanpaHargaJual += item.total_pcs;

      const biayaItem = item.detail_keluar.reduce(
        (sum, detail) => sum + detail.jumlah_pcs * hargaProduksiUntukUkuran(model, detail.ukuran),
        0,
      );
      if (biayaItem > 0) biayaProduksi += biayaItem;
      else pcsTanpaHargaProduksi += item.total_pcs;
    }

    const labaKotor = pendapatan - biayaProduksi;
    return {
      pendapatan,
      biayaProduksi,
      labaKotor,
      labaBersih: labaKotor,
      pcsTanpaHargaJual,
      pcsTanpaHargaProduksi,
    };
  });

  let estPendapatan = $derived(estimasiKeuangan.pendapatan);
  let estBiaya = $derived(estimasiKeuangan.biayaProduksi);
  let estLabaKotor = $derived(estimasiKeuangan.labaKotor);
  let estLabaBersih = $derived(estimasiKeuangan.labaBersih);
  let marginPersen = $derived(
    estPendapatan > 0 ? Math.round((estLabaKotor / estPendapatan) * 100) : 0,
  );

  // Compare to previous same-length period
  let prevKeluarPcs = $derived.by(() => {
    if (!dateRange) return 0;
    const diffMs = dateRange.end.getTime() - dateRange.start.getTime();
    const prevFrom = new Date(dateRange.start.getTime() - diffMs);
    const prevTo = new Date(dateRange.start.getTime() - 1);
    return barangKeluar.filter((k) => {
      const d = k.tanggal_keluar?.toDate?.();
      return d && d >= prevFrom && d <= prevTo;
    }).reduce(
      (s, k) =>
        s +
        fulfilledKeluarItems(k).reduce(
          (sum, item) => sum + item.total_pcs,
          0,
        ),
      0,
    );
  });

  let growthPersen = $derived.by(() => {
    if (prevKeluarPcs === 0) return null;
    return Math.round(((totalKeluarPcs - prevKeluarPcs) / prevKeluarPcs) * 100);
  });

  // Chart Canvas Refs
  let canvasStatus = $state<HTMLCanvasElement | undefined>(undefined);
  let canvasModel = $state<HTMLCanvasElement | undefined>(undefined);
  let canvasTrend = $state<HTMLCanvasElement | undefined>(undefined);
  let chartStatus: Chart | null = null;
  let chartModel: Chart | null = null;
  let chartTrend: Chart | null = null;

  // Chart Config
  // Satu keluarga warna: indigo untuk tahap awal, soga untuk menunggu, hijau untuk selesai.
  const STATUS_CHART_COLORS: Record<StatusBatch, string> = {
    PENDING_KAIN: "#b3382c",
    PENDING_CUTTING: "#cdbd9f",
    CUTTING_IN_PROGRESS: "#8a4b2a",
    CUTTING_DONE: "#c79a62",
    JAHIT_IN_PROGRESS: "#2d4a9a",
    JAHIT_DONE: "#7f93c9",
    STEAM_IN_PROGRESS: "#1d2b53",
    STEAM_DONE: "#6aa583",
    COMPLETED: "#2f7d4f",
  };

  // Satu istilah per tahap, sama di kartu alur, grafik, dan daftar batch.
  const STATUS_PLAIN: Record<StatusBatch, string> = {
    PENDING_KAIN: "Butuh kain",
    PENDING_CUTTING: "Siap cutting",
    CUTTING_IN_PROGRESS: "Proses cutting",
    CUTTING_DONE: "Siap jahit",
    JAHIT_IN_PROGRESS: "Proses jahit",
    JAHIT_DONE: "Siap steam",
    STEAM_IN_PROGRESS: "Proses steam",
    STEAM_DONE: "Proses steam",
    COMPLETED: "Selesai",
  };

  const BADGE_COLOR: Record<StatusBatch, string> = {
    PENDING_KAIN: "bg-red-100 text-red-800",
    PENDING_CUTTING: "bg-stone-200 text-stone-700",
    CUTTING_IN_PROGRESS: "bg-amber-100 text-amber-900",
    CUTTING_DONE: "bg-amber-50 text-amber-800",
    JAHIT_IN_PROGRESS: "bg-indigo-100 text-indigo-900",
    JAHIT_DONE: "bg-indigo-50 text-indigo-800",
    STEAM_IN_PROGRESS: "bg-slate-200 text-slate-900",
    STEAM_DONE: "bg-emerald-50 text-emerald-800",
    COMPLETED: "bg-emerald-100 text-emerald-900",
  };

  const MONTHS_ID = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "Mei",
    "Jun",
    "Jul",
    "Agu",
    "Sep",
    "Okt",
    "Nov",
    "Des",
  ];

  function buildStatusDist() {
    const map: Partial<Record<StatusBatch, number>> = {};
    for (const b of batches) {
      const status: StatusBatch = cuttingTuntas(b) ? "COMPLETED" : b.status;
      map[status] = (map[status] ?? 0) + 1;
    }
    const entries = Object.entries(map) as [StatusBatch, number][];
    return {
      labels: entries.map(([k]) => STATUS_PLAIN[k]),
      data: entries.map(([, v]) => v),
      colors: entries.map(([k]) => STATUS_CHART_COLORS[k]),
    };
  }

  function buildTopModels(source: BarangKeluar[], limit = 6) {
    const map: Record<string, number> = {};
    for (const k of source) {
      for (const item of fulfilledKeluarItems(k)) {
        map[item.nama_model] = (map[item.nama_model] ?? 0) + item.total_pcs;
      }
    }
    return Object.entries(map)
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit);
  }

  function buildTrend() {
    const now = new Date();
    const labels: string[] = [];
    const data: number[] = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      labels.push(
        `${MONTHS_ID[d.getMonth()]} '${String(d.getFullYear()).slice(2)}`,
      );
      data.push(
        barangKeluar.filter((k) => {
          const kd = k.tanggal_keluar?.toDate?.();
          return (
            kd &&
            kd.getMonth() === d.getMonth() &&
            kd.getFullYear() === d.getFullYear()
          );
        }).reduce(
          (s, k) =>
            s +
            fulfilledKeluarItems(k).reduce(
              (sum, item) => sum + item.total_pcs,
              0,
            ),
          0,
        ),
      );
    }
    return { labels, data };
  }

  // Chart Builders
  function buildStatusChart() {
    chartStatus?.destroy();
    chartStatus = null;
    if (!canvasStatus) return;
    const sd = buildStatusDist();
    chartStatus = new Chart(canvasStatus, {
      type: "doughnut",
      data: {
        labels: sd.labels,
        datasets: [
          {
            data: sd.data,
            backgroundColor: sd.colors,
            borderWidth: 3,
            borderColor: "#fffdf8",
            hoverOffset: 5,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: "70%",
        plugins: {
          legend: {
            position: "bottom",
            labels: {
              padding: 12,
              usePointStyle: true,
              boxWidth: 9,
              font: { size: 11 },
            },
          },
        },
      },
    });
  }

  function buildModelChart(source: BarangKeluar[]) {
    chartModel?.destroy();
    chartModel = null;
    if (!canvasModel) return;
    const tops = buildTopModels(source);
    const hasData = tops.length > 0;
    chartModel = new Chart(canvasModel, {
      type: "bar",
      data: {
        labels: hasData ? tops.map(([n]) => n) : ["Tidak ada data"],
        datasets: [
          {
            label: "Total Keluar (pcs)",
            data: hasData ? tops.map(([, v]) => v) : [0],
            backgroundColor: "#2d4a9a",
            hoverBackgroundColor: "#1d2b53",
            borderRadius: 7,
            borderSkipped: false,
          },
        ],
      },
      options: {
        indexAxis: "y",
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (ctx) => `${(ctx.parsed.x ?? 0).toLocaleString("id-ID")} pcs keluar`,
            },
          },
        },
        scales: {
          x: {
            grid: { color: "#f1f5f9" },
            border: { display: false },
            ticks: { precision: 0, font: { size: 11 }, callback: (v) => Number(v).toLocaleString("id-ID") },
            beginAtZero: true,
          },
          y: {
            grid: { display: false },
            border: { display: false },
            ticks: { font: { size: 11 } },
          },
        },
      },
    });
  }

  function buildTrendChart() {
    chartTrend?.destroy();
    chartTrend = null;
    if (!canvasTrend) return;
    const trend = buildTrend();
    chartTrend = new Chart(canvasTrend, {
      type: "line",
      data: {
        labels: trend.labels,
        datasets: [
          {
            label: "Pcs Keluar",
            data: trend.data,
            borderColor: "#2d4a9a",
            backgroundColor: "rgba(45,74,154,0.10)",
            borderWidth: 3,
            fill: true,
            tension: 0.35,
            pointBackgroundColor: "#fff",
            pointBorderColor: "#2d4a9a",
            pointBorderWidth: 2,
            pointRadius: 4,
            pointHoverRadius: 7,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { intersect: false, mode: "index" },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (ctx) => `${(ctx.parsed.y ?? 0).toLocaleString("id-ID")} pcs keluar`,
            },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            border: { display: false },
            ticks: { font: { size: 11 } },
          },
          y: {
            grid: { color: "#eef2f7" },
            border: { display: false },
            ticks: { precision: 0, font: { size: 11 }, callback: (v) => Number(v).toLocaleString("id-ID") },
            beginAtZero: true,
          },
        },
      },
    });
  }

  async function loadKasData(force = false) {
    const [keluar, transaksi, gaji, saldo, tutup, aset, karyawan] = await Promise.all([
      kasKeluarCache.get(force),
      kasTransaksiCache.get(force),
      kasGajiCache.get(force),
      saldoAwalCache.get(force),
      tutupBukuCache.get(force),
      asetCache.get(force),
      karyawanCache.get(force),
    ]);
    asetList = aset;
    karyawanList = karyawan;
    kasBarangKeluar = keluar;
    kasTransaksi = transaksi;
    kasGaji = gaji;
    saldoAwal = saldo;
    tutupBuku = tutup;
  }

  // Rebuild only the date-filtered chart when range changes
  $effect(() => {
    const filtered = keluarFiltered; // track dependency
    if (canvasModel && !loading) buildModelChart(filtered);
  });

  // Data Loading
  async function load(force = false) {
    // Kalau semua cache masih fresh dan bukan force refresh, pakai data cache
    const allFresh =
      batchCache.isFresh() &&
      stokKainCache.isFresh() &&
      barangJadiCache.isFresh() &&
      modelBajuCache.isFresh();

    if (!force && allFresh) {
      // Ambil dari cache tanpa loading state - instan
      batches = batchCache.data ?? [];
      stokKain = stokKainCache.data ?? [];
      barangJadi = barangJadiCache.data ?? [];
      modelBaju = modelBajuCache.data ?? [];
      await loadKasData();
      lastLoaded = batchCache.fetchedAt ? new Date(batchCache.fetchedAt) : lastLoaded;
      await tick();
      buildStatusChart();
      buildModelChart(keluarFiltered);
      buildTrendChart();
      return;
    }

    loading = true;
    errorMsg = null;
    try {
      [batches, stokKain, barangJadi, modelBaju] = await Promise.all([
        batchCache.get(force),
        stokKainCache.get(force),
        barangJadiCache.get(force),
        modelBajuCache.get(force),
      ]);
      await loadKasData(force);
      lastLoaded = new Date();
      await tick();
      buildStatusChart();
      buildModelChart(keluarFiltered);
      buildTrendChart();
    } catch {
      errorMsg = "Gagal memuat data. Periksa koneksi internet.";
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    load();
  });

  onDestroy(() => {
    chartStatus?.destroy();
    chartModel?.destroy();
    chartTrend?.destroy();
  });
</script>

<div class="zq">
<!-- Header -->
<div class="mb-5 flex flex-wrap items-end justify-between gap-4">
  <div>
    <h1 class="text-2xl font-bold tracking-tight">Dashboard</h1>
    <p class="zq-soft mt-1 text-sm">Uang, laba, produksi, dan stok perusahaan dalam satu layar.</p>
  </div>
  <div class="flex flex-wrap items-center gap-2">
    {#if lastLoaded && !loading}
      <span class="zq-soft text-xs">Diperbarui {lastLoaded.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" })}</span>
    {/if}
    <PeriodSelector bind:dateRange defaultPeriod="bulan_ini" />
    <Button variant="outline" onclick={() => load(true)} disabled={loading}>
      <RefreshCwIcon class="h-4 w-4 {loading ? 'animate-spin' : ''}" />
      {loading ? "Memuat..." : "Perbarui"}
    </Button>
  </div>
</div>

{#if errorMsg}
  <div class="zq-notice-bad mb-4 flex items-center gap-2 px-4 py-3 text-sm" role="alert">
    <TriangleAlertIcon class="h-4 w-4 shrink-0" />
    {errorMsg}
  </div>
{/if}

{#each peringatanData as peringatan}
  <div class="mb-3 flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm {peringatan.level === 'bad' ? 'zq-notice-bad' : 'zq-notice-warn'}" role="status">
    <span class="flex items-center gap-2">
      <TriangleAlertIcon class="h-4 w-4 shrink-0" />
      <span><strong>{peringatan.judul}</strong> {peringatan.teks}</span>
    </span>
    {#if peringatan.href}
      <a href={peringatan.href} class="zq-focus inline-flex items-center gap-1 font-semibold underline underline-offset-2">Buka Keuangan <ArrowRightIcon class="h-3.5 w-3.5" /></a>
    {/if}
  </div>
{/each}

<!-- Tiga angka utama -->
{#if loading && batches.length === 0}
  <div class="mb-5 grid grid-cols-1 gap-4 xl:grid-cols-3">
    {#each Array(3) as _}
      <div class="zq-card h-44 animate-pulse p-5"></div>
    {/each}
  </div>
{:else}
  <div class="mb-5 grid grid-cols-1 gap-4 xl:grid-cols-3">
    <section class="zq-card-indigo @container p-5" aria-label="Uang kas">
      <p class="text-sm font-medium text-white/75">Uang kas di akhir periode</p>
      <p class="text-xs text-white/60">{labelPeriode(dateRange)}</p>
      <p class="zq-figure mt-2 text-[clamp(1rem,9.5cqi,1.875rem)] {kasBersih < 0 ? 'text-red-300' : ''}">{formatRupiah(kasBersih)}</p>
      <dl class="mt-4 space-y-1.5 text-sm">
        <div class="flex justify-between gap-3"><dt class="text-white/70">Masuk</dt><dd class="font-semibold">{formatRupiah(totalPemasukan)}</dd></div>
        <div class="flex justify-between gap-3"><dt class="text-white/70">Keluar (termasuk gaji dan bahan baku)</dt><dd class="font-semibold">{formatRupiah(totalPengeluaran)}</dd></div>
      </dl>
      <a href="/keuangan" class="zq-focus mt-4 inline-flex items-center gap-1 text-sm font-semibold text-white underline underline-offset-4">Lihat rincian <ArrowRightIcon class="h-3.5 w-3.5" /></a>
    </section>

    <section class="zq-card @container p-5" aria-label="Laba bersih">
      <p class="zq-label">Laba bersih (estimasi)</p>
      <p class="zq-soft text-xs">{labelPeriode(dateRange)}</p>
      <p class="mt-2"><span class="zq-est zq-figure text-[clamp(1rem,9.5cqi,1.875rem)] {laba.labaBersih < 0 ? 'zq-bad' : 'zq-good'}">{formatRupiah(laba.labaBersih)}</span></p>
      <p class="zq-soft mt-0.5 text-xs"><span class="zq-hatch mr-2 inline-block h-3 w-8 rounded-sm align-middle text-[var(--zq-soga)]" aria-hidden="true"></span>{laba.labaBersih < 0 ? "Rugi" : "Untung"} perkiraan: sudah termasuk estimasi gaji dan penyusutan.</p>
      <dl class="mt-4 space-y-1.5 text-sm">
        <div class="flex justify-between gap-3"><dt class="zq-soft">Penjualan bersih</dt><dd class="font-semibold">{formatRupiah(laba.penjualan)}</dd></div>
        <div class="flex justify-between gap-3"><dt class="zq-soft">Biaya produksi (HPP)</dt><dd class="font-semibold">{formatRupiah(laba.hpp)}</dd></div>
        <div class="flex justify-between gap-3"><dt class="zq-soft">Laba kotor ({laba.marginKotor}%)</dt><dd class="font-semibold">{formatRupiah(laba.labaKotor)}</dd></div>
      </dl>
    </section>

    <section class="zq-card p-5" aria-label="Barang keluar">
      <p class="zq-label">Barang keluar</p>
      <p class="zq-soft text-xs">{labelPeriode(dateRange)}</p>
      <p class="zq-figure mt-2 text-3xl">{totalKeluarPcs.toLocaleString("id-ID")} <span class="text-lg font-semibold">pcs</span></p>
      <p class="zq-soft mt-0.5 text-xs">
        {#if growthPersen !== null}
          {growthPersen >= 0 ? "Naik" : "Turun"} {Math.abs(growthPersen)}% dibanding periode sebelumnya.
        {:else}
          {totalListKeluar} daftar barang keluar.
        {/if}
      </p>
      <dl class="mt-4 space-y-1.5 text-sm">
        <div class="flex justify-between gap-3"><dt class="zq-soft">Daftar barang keluar</dt><dd class="font-semibold">{totalListKeluar}</dd></div>
        <div class="flex justify-between gap-3"><dt class="zq-soft">Masih pending</dt><dd class="font-semibold {pendingKeluarPcs > 0 ? 'zq-bad' : ''}">{pendingKeluarPcs.toLocaleString("id-ID")} pcs</dd></div>
        <div class="flex justify-between gap-3"><dt class="zq-soft">Stok barang jadi</dt><dd class="font-semibold">{totalStokPcs.toLocaleString("id-ID")} pcs</dd></div>
      </dl>
    </section>
  </div>
{/if}

<!-- Perlu perhatian -->
{#if butuhTindakan.length > 0}
  <section class="zq-card mb-5 p-5" aria-label="Perlu perhatian">
    <h2 class="text-base font-semibold">Perlu perhatian hari ini</h2>
    <ul class="mt-3 grid gap-2 md:grid-cols-2 xl:grid-cols-4">
      {#each butuhTindakan as item}
        <li>
          <a href={item.href} class="zq-focus flex items-center justify-between gap-3 rounded-lg border border-[var(--zq-line)] bg-[var(--zq-ground)] px-3 py-3 text-sm transition-colors hover:border-[var(--zq-indigo-mid)]">
            <span class="font-medium">{item.label}</span>
            <span class="zq-bad shrink-0 font-bold">{item.value}</span>
          </a>
        </li>
      {/each}
    </ul>
  </section>
{/if}

<!-- Produksi dan stok -->
<div class="mb-5 grid grid-cols-1 gap-4 xl:grid-cols-[1.3fr_1fr]">
  <section class="zq-card p-5" aria-label="Alur produksi">
    <div class="flex items-start justify-between gap-3">
      <div>
        <h2 class="text-base font-semibold">Alur produksi</h2>
        <p class="zq-soft text-sm">{batchAktif.length.toLocaleString("id-ID")} batch aktif dari {batches.length.toLocaleString("id-ID")} batch. {batchSelesai.toLocaleString("id-ID")} selesai.</p>
      </div>
      <a href="/monitor-produksi" class="zq-focus inline-flex shrink-0 items-center gap-1 text-sm font-semibold underline underline-offset-4">Monitor <ArrowRightIcon class="h-3.5 w-3.5" /></a>
    </div>
    <ol class="mt-4 grid grid-cols-2 gap-2 lg:grid-cols-4">
      {#each pipelineSummary as step}
        <li>
          <a href={step.href} class="zq-focus block rounded-lg border border-[var(--zq-line)] bg-[var(--zq-ground)] px-3 py-3 transition-colors hover:border-[var(--zq-indigo-mid)]">
            <span class="zq-label block">{step.label}</span>
            <span class="zq-figure mt-1 block text-2xl">{step.count.toLocaleString("id-ID")}</span>
            <span class="zq-soft text-xs">{step.pcs.toLocaleString("id-ID")} pcs</span>
          </a>
        </li>
      {/each}
    </ol>
  </section>

  <section class="zq-card p-5" aria-label="Stok kain">
    <div class="flex items-start justify-between gap-3">
      <div>
        <h2 class="text-base font-semibold">Stok kain</h2>
        <p class="zq-soft text-sm">{stokKainKritis.length > 0 ? `${stokKainKritis.length} jenis kain hampir habis` : `${stokKain.length} jenis kain, semua aman`}</p>
      </div>
      <a href="/stok-kain" class="zq-focus inline-flex shrink-0 items-center gap-1 text-sm font-semibold underline underline-offset-4">Semua <ArrowRightIcon class="h-3.5 w-3.5" /></a>
    </div>
    <ul class="mt-4 space-y-3">
      {#each stokKainRingkas as kain}
        {@const total = kain.stok_tersedia + kain.stok_terpakai}
        {@const persen = total > 0 ? (kain.stok_tersedia / total) * 100 : 0}
        {@const kritis = kain.stok_tersedia < KRITIS_KAIN}
        {@const menipis = kain.stok_tersedia >= KRITIS_KAIN && kain.stok_tersedia < 250}
        <li>
          <div class="mb-1 flex items-center justify-between gap-3 text-sm">
            <span class="min-w-0 truncate">{stokKainLabel(kain)}</span>
            <span class="shrink-0 font-semibold {kritis ? 'zq-bad' : menipis ? 'text-[var(--zq-warn)]' : ''}">
              {formatQty(kain.stok_tersedia)} {kain.satuan}{kritis ? " (hampir habis)" : menipis ? " (menipis)" : ""}
            </span>
          </div>
          <div class="h-2 w-full rounded-full bg-[var(--zq-ground)]" role="img" aria-label="Sisa stok {Math.round(persen)} persen">
            <div class="h-2 rounded-full {kritis ? 'bg-[var(--zq-bad)]' : menipis ? 'bg-[var(--zq-warn)]' : 'bg-[var(--zq-indigo-mid)]'}" style="width: {Math.min(persen, 100).toFixed(1)}%"></div>
          </div>
        </li>
      {/each}
    </ul>
  </section>
</div>

<!-- Grafik -->
<div class="mb-5 grid grid-cols-1 gap-4 lg:grid-cols-2">
  <section class="zq-card hidden p-5 sm:block">
    <h2 class="text-base font-semibold">Status semua batch</h2>
    <p class="zq-soft mb-3 text-sm">{batches.length.toLocaleString("id-ID")} batch, kondisi saat ini.</p>
    <div class="relative h-64"><canvas bind:this={canvasStatus} aria-label="Grafik status batch"></canvas></div>
  </section>

  <section class="zq-card p-5">
    <h2 class="text-base font-semibold">Model paling laku</h2>
    <p class="zq-soft mb-3 text-sm">Berdasarkan pcs keluar pada periode terpilih.</p>
    <div class="relative h-64">
      {#if keluarFiltered.length === 0}
        <div class="zq-soft flex h-full items-center justify-center text-sm">Belum ada barang keluar pada periode ini.</div>
      {:else}
        <canvas bind:this={canvasModel} aria-label="Grafik model terlaris"></canvas>
      {/if}
    </div>
  </section>
</div>

<section class="zq-card mb-5 p-5">
  <h2 class="text-base font-semibold">Barang keluar 6 bulan terakhir</h2>
  <p class="zq-soft mb-3 text-sm">Jumlah pcs yang dikirim tiap bulan.</p>
  <div class="relative h-52"><canvas bind:this={canvasTrend} aria-label="Grafik tren barang keluar"></canvas></div>
</section>

<!-- Produksi berjalan -->
<section class="zq-card p-5" aria-label="Produksi berjalan">
  <div class="flex items-start justify-between gap-3">
    <div>
      <h2 class="text-base font-semibold">Produksi berjalan</h2>
      <p class="zq-soft text-sm">5 batch aktif terbaru dari {batchAktif.length.toLocaleString("id-ID")}.</p>
    </div>
    <a href="/monitor-produksi" class="zq-focus inline-flex shrink-0 items-center gap-1 text-sm font-semibold underline underline-offset-4">Lihat semua <ArrowRightIcon class="h-3.5 w-3.5" /></a>
  </div>
  {#if batchAktif.length === 0}
    <p class="zq-soft py-8 text-center text-sm">Semua batch sudah selesai.</p>
  {:else}
    <ul class="mt-4 divide-y divide-[var(--zq-line)]">
      {#each batchAktif.slice(0, 5) as batch}
        <li class="flex items-center justify-between gap-3 py-2.5">
          <div class="min-w-0">
            <p class="truncate text-sm font-medium">{batch.nama_model}</p>
            <p class="zq-soft text-xs"><span class="select-all font-mono">{kodeBatch(batch)}</span> · {batch.total_pcs} pcs</p>
          </div>
          <span class="shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium {BADGE_COLOR[batch.status]}">{STATUS_PLAIN[batch.status]}</span>
        </li>
      {/each}
    </ul>
  {/if}
</section>
</div>
