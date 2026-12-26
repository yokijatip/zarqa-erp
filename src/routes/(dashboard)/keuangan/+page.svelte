<script lang="ts">
  import { tanggalLokal } from "$lib/utils";
  import { kopDokumen, judulBagian, temaTabel, footerHalaman, rupiahPdf, PDF_WARNA, MARGIN_X } from "$lib/pdf/pdf-style";
  import { page } from "$app/stores";
  import { currentUser, userRole } from "$lib/stores/auth.store";
          import {
    stokKainCache, barangJadiCache, modelBajuCache, stokHijabCache, karyawanCache,
    kasKeluarCache, kasTransaksiCache, kasGajiCache, asetCache, saldoAwalCache, tutupBukuCache,
    invalidateKeuanganCaches,
  } from "$lib/stores/data-cache.svelte";
  import {
    addAsetPerusahaan,
    addTransaksiKeuangan,
    catatTutupBukuTahunan,
    deleteAsetPerusahaan,
    deleteTransaksiKeuangan,
    getAsetPerusahaan,
    getTransaksiKeuangan,
    KATEGORI_ASET,
    kategoriLabel,
    KATEGORI_PEMASUKAN,
    KATEGORI_PENGELUARAN,
    KONDISI_ASET,
    METODE_PEMBAYARAN,
    DEFAULT_MASA_MANFAAT_BULAN,
    deleteSaldoAwalKeuangan,
    getSaldoAwalKeuangan,
    getTutupBukuTahunanList,
    hitungNilaiBukuAset,
    hitungPenyusutanPeriode,
    saveSaldoAwalKeuangan,
    transaksiBerdampakLabaRugi,
    updateAsetPerusahaan,
    updateTransaksiKeuangan,
  } from "$lib/firebase/keuangan";
  import type { PembayaranGajiRecord } from "$lib/firebase/penggajian";
  import { type DateRange, getPeriodRange } from "$lib/period";
  import {
    barisKasPeriode,
    buildManualLines,
    buildPayrollLines,
    buildSalesLines,
    filterBaris,
    gabungkanBaris,
    hitungGajiRegulerEstimasi,
    hitungKas,
    hitungLabaRugi,
    labelPeriode,
    toDate,
    type FinanceLine,
  } from "$lib/finance/ledger";
  import type {
    AsetPerusahaan,
    BarangKeluar,
    BarangKeluarItem,
    KategoriAset,
    KategoriTransaksiKeuangan,
    KondisiAset,
    ModelBaju,
    StokBarangJadi,
    StokKain,
    SaldoAwalKeuangan,
    SnapshotPersediaanKeuangan,
    StokHijab,
    TransaksiKeuangan,
    TipeTransaksiKeuangan,
    TutupBukuTahunan,
    PembagianLabaKaryawan,
    UserProfile,
  } from "$lib/types";
  import PeriodSelector from "$lib/components/period-selector.svelte";
  import StatCard from "$lib/components/StatCard.svelte";
  import * as Dialog from "$lib/components/ui/dialog";
  import * as Select from "$lib/components/ui/select/index.js";
  import * as Table from "$lib/components/ui/table";
  import { Button } from "$lib/components/ui/button";
  import { hargaJualUntukUkuran, hargaProduksiUntukUkuran } from "$lib/sales/penjualan";
  import { Input } from "$lib/components/ui/input";
  import WalletIcon from "@lucide/svelte/icons/wallet";
  import TrendingUpIcon from "@lucide/svelte/icons/trending-up";
  import TrendingDownIcon from "@lucide/svelte/icons/trending-down";
  import ReceiptIcon from "@lucide/svelte/icons/receipt";
  import BanknoteIcon from "@lucide/svelte/icons/banknote";
  import BoxesIcon from "@lucide/svelte/icons/boxes";
  import LandmarkIcon from "@lucide/svelte/icons/landmark";
  import DownloadIcon from "@lucide/svelte/icons/download";
  import RefreshCwIcon from "@lucide/svelte/icons/refresh-cw";
  import PlusIcon from "@lucide/svelte/icons/plus";
  import PencilIcon from "@lucide/svelte/icons/pencil";
  import Trash2Icon from "@lucide/svelte/icons/trash-2";
  import ChevronDownIcon from "@lucide/svelte/icons/chevron-down";
  import ChevronLeftIcon from "@lucide/svelte/icons/chevron-left";
  import ChevronRightIcon from "@lucide/svelte/icons/chevron-right";
  import { Chart, registerables } from "chart.js";
  Chart.register(...registerables);
  // Operate: tanpa animasi grafik, angka langsung terbaca dan hasil capture stabil.
  Chart.defaults.animation = false;

  type InventoryDetail = {
    ukuran: string;
    stok: number;
    warna: string;
    kodeHex?: string;
    nilaiProduksi: number;
    nilaiJual: number;
    hargaProduksi: number;
    hargaJual: number;
  };

  type InventoryRow = {
    key: string;
    model: string;
    pcs: number;
    nilaiProduksi: number;
    nilaiJual: number;
    incompletePrice: boolean;
    isShared: boolean;
    stockOwnerId?: string;
    stockOwnerName?: string;
    linkedModels: Array<{ id: string; name: string }>;
    details: InventoryDetail[];
  };

  type InventoryColorGroup = {
    key: string;
    warna: string;
    kodeHex?: string;
    pcs: number;
    details: InventoryDetail[];
  };

  type HijabInventoryRow = {
    key: string;
    model: string;
    warna: string;
    kodeHex?: string;
    pcs: number;
    harga: number;
    nilai: number;
    minimum: number;
  };

  const ukuranOrder = new Map([
    ["XS", 0],
    ["S/M", 1],
    ["L/XL", 2],
    ["XXL", 3],
  ]);

  function groupInventoryDetails(details: InventoryDetail[]): InventoryColorGroup[] {
    const groups = new Map<string, InventoryColorGroup>();
    for (const detail of details) {
      const warna = detail.warna || "Warna belum diisi";
      const key = warna.toLowerCase();
      const group = groups.get(key) ?? {
        key,
        warna,
        kodeHex: detail.kodeHex,
        pcs: 0,
        details: [],
      };
      group.pcs += detail.stok;
      const existing = group.details.find((item) => item.ukuran === detail.ukuran);
      if (existing) {
        existing.stok += detail.stok;
        existing.nilaiProduksi += detail.nilaiProduksi;
        existing.nilaiJual += detail.nilaiJual;
      } else {
        group.details.push({ ...detail });
      }
      groups.set(key, group);
    }
    return [...groups.values()]
      .map((group) => ({
        ...group,
        details: [...group.details].sort(
          (a, b) => (ukuranOrder.get(a.ukuran) ?? 99) - (ukuranOrder.get(b.ukuran) ?? 99),
        ),
      }))
      .sort((a, b) => a.warna.localeCompare(b.warna));
  }

  let reportDateRange = $state<DateRange>(getPeriodRange("semua"));
  let transactionDateRange = $state<DateRange>(getPeriodRange("semua"));
  let overviewDateRange = $state<DateRange>(getPeriodRange("semua"));
  let barangKeluar = $state<BarangKeluar[]>([]);
  let modelList = $state<ModelBaju[]>([]);
  let transaksiManual = $state<TransaksiKeuangan[]>([]);
  let pembayaranGaji = $state<PembayaranGajiRecord[]>([]);
  let asetList = $state<AsetPerusahaan[]>([]);
  let saldoAwal = $state<SaldoAwalKeuangan | null>(null);
  let stokBarangJadi = $state<StokBarangJadi[]>([]);
  let stokKainList = $state<StokKain[]>([]);
  let stokHijabList = $state<StokHijab[]>([]);
  let karyawanList = $state<UserProfile[]>([]);
  let tutupBukuList = $state<TutupBukuTahunan[]>([]);
  let loading = $state(true);
  let saving = $state(false);
  let exporting = $state(false);
  let errorMsg = $state<string | null>(null);
  let successMsg = $state<string | null>(null);
  let openForm = $state(false);
  let openAsetForm = $state(false);
  let editing = $state<TransaksiKeuangan | null>(null);
  let editingAset = $state<AsetPerusahaan | null>(null);
  let activeTab = $state<"semua" | TipeTransaksiKeuangan>("semua");
  let activePanel = $state<"transaksi" | "saldo_awal" | "aset" | "gudang" | "tutup_buku">("transaksi");
  let searchQuery = $state("");
  let expandedGudangModels = $state<Set<string>>(new Set());
  const transactionPageSize = 50;
  let transactionPage = $state(1);
  let cashflowCanvas = $state<HTMLCanvasElement | null>(null);
  let profitLossCanvas = $state<HTMLCanvasElement | null>(null);
  let cashflowChart: Chart | null = null;
  let profitLossChart: Chart | null = null;

  function inDateRange(value: Date | null, range: DateRange): boolean {
    if (!range || !value) return !range;
    return value >= range.start && value <= range.end;
  }

  let fTipe = $state<TipeTransaksiKeuangan>("pengeluaran");
  let fKategori = $state<KategoriTransaksiKeuangan>("operasional");
  let fTanggal = $state(tanggalLokal());
  let fNominal = $state("");
  let fDeskripsi = $state("");
  let fMetode = $state<(typeof METODE_PEMBAYARAN)[number]>("transfer");
  let fReferensi = $state("");
  let fCatatan = $state("");

  let aNama = $state("");
  let aKategori = $state<KategoriAset>("komputer");
  let aTanggal = $state(tanggalLokal());
  let aJumlah = $state("1");
  let aHargaSatuan = $state("");
  let aMasaManfaat = $state(String(DEFAULT_MASA_MANFAAT_BULAN.komputer));
  let aNilaiResidu = $state("0");
  let aTanggalMulaiPenyusutan = $state(tanggalLokal());
  let aLokasi = $state("");
  let aSupplier = $state("");
  let aMetode = $state<(typeof METODE_PEMBAYARAN)[number]>("transfer");
  let aInvoice = $state("");
  let aKondisi = $state<KondisiAset>("baik");
  let aCatatan = $state("");
  let aCatatPengeluaran = $state(true);

  let sTanggal = $state(tanggalLokal());
  let sSaldoKas = $state("");
  let sModalAwal = $state("0");
  let sCatatan = $state("");

  let cTanggalTutup = $state(tanggalLokal());
  let cPembagianLaba = $state("0");
  let cCatatan = $state("");
  let closeError = $state<string | null>(null);

  const canAccess = $derived(
    ["admin_keuangan", "owner", "developer"].includes($userRole ?? ""),
  );
  const canCloseBooks = $derived(["owner", "developer"].includes($userRole ?? ""));
  const modelMap = $derived(new Map(modelList.map((m) => [m.id, m])));
  const modelNameMap = $derived(
    new Map(modelList.map((m) => [m.nama_model.toLowerCase(), m])),
  );
  const kategoriOptions = $derived.by<Record<string, string>>(() => {
    const options = fTipe === "pemasukan" ? KATEGORI_PEMASUKAN : KATEGORI_PENGELUARAN;
    const kategoriKhusus = fTipe === "pemasukan"
      ? ["penjualan_manual"]
      : ["aset", "bahan_baku", "gaji", "pembagian_laba"];
    return Object.fromEntries(
      Object.entries(options).filter(([value]) => !kategoriKhusus.includes(value) || (editing && value === fKategori)),
    );
  });
  const canSubmit = $derived(
    fDeskripsi.trim() !== "" && Number(fNominal) > 0 && fTanggal !== "",
  );
  const canSubmitAset = $derived(
    aNama.trim() !== "" && Number(aJumlah) > 0 && Number(aHargaSatuan) >= 0 && Number(aMasaManfaat) > 0 && Number(aNilaiResidu) >= 0 && Number(aNilaiResidu) <= Number(aJumlah) * Number(aHargaSatuan) && aTanggal !== "" && aTanggalMulaiPenyusutan !== "",
  );
  const aTotalHarga = $derived(Math.max(0, Number(aJumlah) || 0) * Math.max(0, Number(aHargaSatuan) || 0));
  const aPenyusutanBulanan = $derived(aMasaManfaat && Number(aMasaManfaat) > 0 ? Math.max(0, (aTotalHarga - Math.min(aTotalHarga, Math.max(0, Number(aNilaiResidu) || 0))) / Number(aMasaManfaat)) : 0);
  const canSubmitSaldoAwal = $derived(
    sTanggal !== "" && String(sSaldoKas).trim() !== "" && String(sModalAwal).trim() !== "" && Number(sSaldoKas) >= 0 && Number(sModalAwal) >= 0,
  );
  const pageMode = $derived.by<"ringkasan" | "pemasukan" | "pengeluaran">(() => {
    const tipe = $page.url.searchParams.get("tipe");
    if (tipe === "pemasukan" || tipe === "pengeluaran") return tipe;
    return "ringkasan";
  });

  // Semua angka kas/laba dihitung di $lib/finance/ledger.ts supaya sama dengan Dashboard.
  const konteksKas = $derived({ saldoAwal, tutupBuku: tutupBukuList });
  let salesLines = $derived(buildSalesLines(barangKeluar, modelList));
  let manualLines = $derived(buildManualLines(transaksiManual));
  let payrollLines = $derived(buildPayrollLines(pembayaranGaji));
  let allLines = $derived(gabungkanBaris(salesLines, manualLines, payrollLines));

  let reportLines = $derived(filterBaris(allLines, reportDateRange));
  let overviewLines = $derived(filterBaris(allLines, overviewDateRange));

  let overviewKas = $derived(hitungKas(allLines, overviewDateRange, konteksKas));
  let overviewGajiRows = $derived(hitungGajiRegulerEstimasi(karyawanList, overviewDateRange));
  let overviewLaba = $derived(hitungLabaRugi(overviewLines, overviewDateRange, asetList, overviewGajiRows));

  let filteredLines = $derived.by(() => {
    let list = allLines.filter((line) => inDateRange(line.tanggal, transactionDateRange));
    if (activeTab !== "semua") list = list.filter((line) => line.tipe === activeTab);
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (line) =>
          line.deskripsi.toLowerCase().includes(q) ||
          line.kategori.toLowerCase().includes(q) ||
          (line.referensi ?? "").toLowerCase().includes(q),
      );
    }
    return list;
  });

  const transactionTotalPages = $derived(Math.max(1, Math.ceil(filteredLines.length / transactionPageSize)));
  const paginatedLines = $derived(
    filteredLines.slice((transactionPage - 1) * transactionPageSize, transactionPage * transactionPageSize),
  );

  $effect(() => {
    searchQuery;
    activeTab;
    transactionDateRange;
    transactionPage = Math.min(transactionPage, transactionTotalPages);
  });

  let incomeLines = $derived(
    reportLines.filter((line) => line.tipe === "pemasukan" && !line.isNonProfitIncome),
  );

  let expenseLines = $derived(
    reportLines.filter((line) => line.tipe === "pengeluaran"),
  );

  let reportKas = $derived(hitungKas(allLines, reportDateRange, konteksKas));
  let regularSalaryRows = $derived(hitungGajiRegulerEstimasi(karyawanList, reportDateRange));
  let reportLaba = $derived(hitungLabaRugi(reportLines, reportDateRange, asetList, regularSalaryRows));

  let summary = $derived.by(() => {
    const laba = reportLaba;
    const kas = reportKas;
    const pemasukanKasNonPendapatan = reportLines
      .filter((line) => line.source === "manual" && line.tipe === "pemasukan" && line.isNonProfitIncome)
      .reduce((sum, line) => sum + line.nominal, 0);
    const totalAset = asetList.reduce((sum, aset) => sum + hitungNilaiBukuAset(aset), 0);
    const gudangProduksi = stokBarangJadi.reduce((sum, stok) => {
      const model = modelMap.get(stok.model_id) ?? modelNameMap.get(stok.nama_model.toLowerCase());
      return sum + stok.stok_tersedia * hargaProduksiUntukUkuran(model, stok.ukuran);
    }, 0);
    const gudangJual = stokBarangJadi.reduce((sum, stok) => {
      const model = modelMap.get(stok.model_id) ?? modelNameMap.get(stok.nama_model.toLowerCase());
      return sum + stok.stok_tersedia * hargaJualUntukUkuran(model, stok.ukuran);
    }, 0);
    const gudangKain = stokKainList.reduce((sum, kain) => sum + kain.stok_tersedia * (kain.harga_per_unit ?? 0), 0);
    const gudangHijab = stokHijabList.reduce((sum, hijab) => sum + hijab.stok_tersedia * (hijab.harga_per_unit ?? 0), 0);
    return {
      penjualan: laba.penjualan,
      biayaAdmin: laba.biayaAdmin,
      hpp: laba.hpp,
      pemasukanManual: laba.pemasukanLain,
      pemasukanKasNonPendapatan,
      pengeluaranOperasional: laba.bebanOperasional,
      pembelianAset: kas.keluarAset,
      pembelianAsetKas: kas.keluarAset,
      pembelianPersediaan: kas.keluarBahanBaku,
      gajiTerbayar: laba.gajiRegulerTerbayar + laba.gajiProduksiTerbayar,
      gajiProduksiTerbayar: laba.gajiProduksiTerbayar,
      gajiRegulerTerbayar: laba.gajiRegulerTerbayar,
      gajiRegulerEstimasi: laba.gajiRegulerEstimasi,
      totalBebanGaji: laba.totalBebanGaji,
      totalPengeluaranKas: kas.keluar,
      pembagianLabaKas: kas.keluarPembagianLaba,
      kasMasuk: kas.masuk,
      saldoAwalKas: kas.saldoAwal,
      labaKotor: laba.labaKotor,
      labaBersih: laba.labaBersih,
      kasTercatat: kas.saldoAkhir,
      penyusutanAset: laba.penyusutan,
      totalAset,
      gudangProduksi,
      gudangJual,
      gudangKain,
      gudangHijab,
      marginKotor: laba.marginKotor,
      transaksi: allLines.length,
    };
  });

  let inventoryRows = $derived.by(() => {
    const map = new Map<string, InventoryRow>();

    for (const model of modelList) {
      map.set(model.id, {
        key: model.id,
        model: model.nama_model,
        pcs: 0,
        nilaiProduksi: 0,
        nilaiJual: 0,
        incompletePrice: false,
        isShared: Boolean(model.stok_model_id && model.stok_model_id !== model.id),
        ...(model.stok_model_id && model.stok_model_id !== model.id
          ? {
              stockOwnerId: model.stok_model_id,
              stockOwnerName: modelMap.get(model.stok_model_id)?.nama_model ?? "Model sumber tidak ditemukan",
            }
          : {}),
        linkedModels: [],
        details: [],
      });
    }

    for (const stok of stokBarangJadi) {
      const model = modelMap.get(stok.model_id) ?? modelNameMap.get(stok.nama_model.toLowerCase());
      const sourceId = model?.stok_model_id && model.stok_model_id !== model.id ? model.stok_model_id : model?.id;
      const sourceModel = (sourceId ? modelMap.get(sourceId) : undefined) ?? model;
      const key = sourceModel?.id ?? stok.model_id ?? stok.nama_model;
      const row =
        map.get(key) ??
        {
          key,
          model: sourceModel?.nama_model ?? stok.nama_model,
          pcs: 0,
          nilaiProduksi: 0,
          nilaiJual: 0,
          incompletePrice: false,
          isShared: false,
          linkedModels: [],
          details: [],
        };
      const hargaProduksi = hargaProduksiUntukUkuran(sourceModel, stok.ukuran);
      const hargaJual = hargaJualUntukUkuran(sourceModel, stok.ukuran);
      row.pcs += stok.stok_tersedia;
      row.nilaiProduksi += stok.stok_tersedia * hargaProduksi;
      row.nilaiJual += stok.stok_tersedia * hargaJual;
      row.details.push({
        ukuran: stok.ukuran,
        stok: stok.stok_tersedia,
        warna: stok.nama_warna ?? "Warna belum diisi",
        ...(stok.kode_hex_warna ? { kodeHex: stok.kode_hex_warna } : {}),
        nilaiProduksi: stok.stok_tersedia * hargaProduksi,
        nilaiJual: stok.stok_tersedia * hargaJual,
        hargaProduksi,
        hargaJual,
      });
      if (!hargaProduksi || !hargaJual) row.incompletePrice = true;
      map.set(key, row);
    }

    for (const model of modelList) {
      const sourceId = model.stok_model_id;
      if (!sourceId || sourceId === model.id || model.aktif === false) continue;
      const sourceRow = map.get(sourceId);
      if (sourceRow && !sourceRow.linkedModels.some((linked) => linked.id === model.id)) {
        sourceRow.linkedModels.push({ id: model.id, name: model.nama_model });
      }
      const linkedRow = map.get(model.id);
      if (linkedRow && sourceRow) {
        // Shared models are visible for completeness, but their physical stock
        // is copied from the owner and excluded from inventory snapshots below.
        linkedRow.pcs = sourceRow.pcs;
        linkedRow.nilaiProduksi = sourceRow.nilaiProduksi;
        linkedRow.nilaiJual = sourceRow.nilaiJual;
        linkedRow.incompletePrice = sourceRow.incompletePrice;
        linkedRow.details = sourceRow.details.map((detail) => ({ ...detail }));
      }
    }

    return [...map.values()].sort((a, b) => b.nilaiProduksi - a.nilaiProduksi);
  });

  let hijabInventoryRows = $derived.by<HijabInventoryRow[]>(() =>
    stokHijabList
      .filter((hijab) => hijab.stok_tersedia > 0)
      .map((hijab) => {
        const harga = Math.max(0, hijab.harga_per_unit ?? 0);
        return {
          key: hijab.id,
          model: hijab.nama_hijab,
          warna: hijab.nama_warna ?? "Warna belum diisi",
          ...(hijab.kode_hex_warna ? { kodeHex: hijab.kode_hex_warna } : {}),
          pcs: hijab.stok_tersedia,
          harga,
          nilai: hijab.stok_tersedia * harga,
          minimum: hijab.stok_minimum ?? 0,
        };
      })
      .sort((a, b) => a.model.localeCompare(b.model) || a.warna.localeCompare(b.warna)),
  );

  function toggleGudangModel(key: string) {
    const next = new Set(expandedGudangModels);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    expandedGudangModels = next;
  }

  let snapshotPersediaan = $derived.by<SnapshotPersediaanKeuangan[]>(() => {
    const rows: SnapshotPersediaanKeuangan[] = [];
    for (const row of inventoryRows) {
      if (row.isShared) continue;
      for (const detail of row.details) {
        if (detail.stok <= 0) continue;
        rows.push({
          id: `${row.key}:${detail.ukuran}`,
          tipe: "barang_jadi",
          nama: row.model,
          ukuran: detail.ukuran,
          satuan: "pcs",
          jumlah: detail.stok,
          harga_satuan: detail.hargaProduksi,
          nilai: detail.nilaiProduksi,
        });
      }
    }
    for (const kain of stokKainList) {
      if (kain.stok_tersedia <= 0) continue;
      const harga = kain.harga_per_unit ?? 0;
      rows.push({
        id: kain.id,
        tipe: "stok_kain",
        nama: kain.nama_kain,
        ...(kain.nama_warna ? { warna: kain.nama_warna } : {}),
        satuan: kain.satuan,
        jumlah: kain.stok_tersedia,
        harga_satuan: harga,
        nilai: kain.stok_tersedia * harga,
      });
    }
    for (const hijab of stokHijabList) {
      if (hijab.stok_tersedia <= 0) continue;
      const harga = hijab.harga_per_unit ?? 0;
      rows.push({
        id: hijab.id,
        tipe: "stok_hijab",
        nama: hijab.nama_hijab,
        ...(hijab.nama_warna ? { warna: hijab.nama_warna } : {}),
        satuan: "pcs",
        jumlah: hijab.stok_tersedia,
        harga_satuan: harga,
        nilai: hijab.stok_tersedia * harga,
      });
    }
    return rows;
  });

  const snapshotNilaiPersediaan = $derived.by(() => ({
    barangJadi: snapshotPersediaan.filter((item) => item.tipe === "barang_jadi").reduce((sum, item) => sum + item.nilai, 0),
    kain: snapshotPersediaan.filter((item) => item.tipe === "stok_kain").reduce((sum, item) => sum + item.nilai, 0),
    hijab: snapshotPersediaan.filter((item) => item.tipe === "stok_hijab").reduce((sum, item) => sum + item.nilai, 0),
  }));

  const closingDate = $derived(cTanggalTutup ? new Date(`${cTanggalTutup}T23:59:59`) : null);
  const closingYear = $derived(closingDate?.getFullYear() ?? 0);
  const closingRange = $derived.by<DateRange>(() => {
    if (!closingDate || !closingYear) return null;
    // Sisa hari setelah tutup buku sebelumnya (tutup di tengah tahun) ikut dihitung.
    const sebelumnya = tutupBukuList
      .filter((book) => book.tahun < closingYear)
      .sort((a, b) => b.tahun - a.tahun)[0];
    const tutupLalu = sebelumnya ? toDate(sebelumnya.tanggal_tutup) : null;
    return {
      start: tutupLalu
        ? new Date(tutupLalu.getFullYear(), tutupLalu.getMonth(), tutupLalu.getDate() + 1)
        : new Date(closingYear, 0, 1, 0, 0, 0, 0),
      end: closingDate,
    };
  });
  const closingAlreadySaved = $derived(tutupBukuList.some((book) => book.tahun === closingYear));
  const eligibleDistributionEmployees = $derived(
    karyawanList.filter((karyawan) => karyawan.role !== "owner" && (karyawan.status_kerja ?? "aktif") === "aktif"),
  );

  // Kas tutup buku memakai rumus yang sama dengan ringkasan, supaya pergerakan
  // antara saldo awal dan awal periode tutup buku tidak hilang.
  const kasTutup = $derived(hitungKas(allLines, closingRange, konteksKas));

  const closingOpening = $derived.by(() => {
    const previous = tutupBukuList
      .filter((book) => book.tahun < closingYear)
      .sort((a, b) => b.tahun - a.tahun)[0];
    const cutover = saldoAwal?.tanggal ? toDate(saldoAwal.tanggal) : null;
    const pakaiSaldoAwal = Boolean(cutover && closingDate && cutover <= closingDate);
    return {
      saldoKas: kasTutup.saldoAwal,
      modalAwal: previous
        ? previous.saldo_awal_tahun_berikutnya?.modal_awal ?? 0
        : pakaiSaldoAwal
          ? saldoAwal!.modal_awal
          : 0,
      sumber: previous
        ? `Tutup buku ${previous.tahun}`
        : pakaiSaldoAwal
          ? "Saldo awal migrasi"
          : kasTutup.saldoAwal
            ? "Transaksi sebelum periode"
            : "Belum ada saldo pembuka",
    };
  });

  const closingLines = $derived.by(() => {
    if (!closingRange) return [] as FinanceLine[];
    const cutover = saldoAwal?.tanggal ? toDate(saldoAwal.tanggal) : null;
    const cutoverDay = cutover
      ? new Date(cutover.getFullYear(), cutover.getMonth(), cutover.getDate()).getTime()
      : null;
    return allLines.filter((line) => {
      if (!inDateRange(line.tanggal, closingRange)) return false;
      if (cutoverDay === null || !line.tanggal || closingYear > cutover!.getFullYear()) return true;
      return new Date(line.tanggal.getFullYear(), line.tanggal.getMonth(), line.tanggal.getDate()).getTime() >= cutoverDay;
    });
  });

  const closingSummary = $derived.by(() => {
    const sales = closingLines.filter((line) => line.source === "penjualan");
    const manualIncome = closingLines.filter((line) => line.source === "manual" && line.tipe === "pemasukan");
    const manualExpense = closingLines.filter((line) => line.source === "manual" && line.tipe === "pengeluaran");
    const regularPayroll = closingLines
      .filter((line) => line.source === "gaji" && line.jenisGaji === "reguler")
      .reduce((sum, line) => sum + line.nominal, 0);
    const penjualan = sales.reduce((sum, line) => sum + line.nominal, 0);
    const biayaAdmin = sales.reduce((sum, line) => sum + (line.biayaAdmin ?? 0), 0);
    const hpp = sales.reduce((sum, line) => sum + (line.hpp ?? 0), 0);
    const pemasukanManual = manualIncome
      .filter((line) => !line.isNonProfitIncome)
      .reduce((sum, line) => sum + line.nominal, 0);
    const bebanOperasional = manualExpense
      .filter((line) => !line.isInventoryPurchase && !line.isAssetPurchase && !line.isEquityDistribution)
      .reduce((sum, line) => sum + line.nominal, 0);
    const penyusutan = closingRange
      ? asetList.reduce((sum, aset) => sum + hitungPenyusutanPeriode(aset, closingRange), 0)
      : 0;
    const labaBersih = penjualan + pemasukanManual - hpp - bebanOperasional - regularPayroll - penyusutan;
    const kasMasuk = kasTutup.masuk;
    const kasKeluar = kasTutup.keluar;
    const saldoKasSebelumPembagian = kasTutup.saldoAkhir;
    const pembagianLaba = Math.max(0, Number(cPembagianLaba) || 0);
    return {
      penjualan,
      biayaAdmin,
      hpp,
      bebanOperasional: bebanOperasional + regularPayroll + penyusutan,
      labaBersih,
      kasMasuk,
      kasKeluar,
      saldoKasSebelumPembagian,
      pembagianLaba,
      saldoKasAkhir: saldoKasSebelumPembagian - pembagianLaba,
      modalAkhir: closingOpening.modalAwal + labaBersih - pembagianLaba,
    };
  });

  const pembagianKaryawan = $derived.by<PembagianLabaKaryawan[]>(() => {
    const total = closingSummary.pembagianLaba;
    const count = eligibleDistributionEmployees.length;
    if (total <= 0 || count <= 0) return [];
    const dasar = Math.floor(total / count);
    const sisa = total - dasar * count;
    return eligibleDistributionEmployees.map((karyawan, index) => ({
      uid: karyawan.uid,
      nama: karyawan.name,
      nominal: dasar + (index < sisa ? 1 : 0),
    }));
  });

  // Tanggal tutup dibaca 23:59:59, jadi hari ini harus tetap boleh dipilih.
  function akhirHariIni(): Date {
    const d = new Date();
    d.setHours(23, 59, 59, 999);
    return d;
  }
  const canSubmitTutupBuku = $derived(
    canCloseBooks &&
      Boolean(closingDate && closingDate <= akhirHariIni()) &&
      !closingAlreadySaved &&
      closingYear >= 2000 &&
      closingSummary.saldoKasSebelumPembagian >= 0 &&
      closingSummary.pembagianLaba <= closingSummary.saldoKasSebelumPembagian &&
      (closingSummary.pembagianLaba === 0 || eligibleDistributionEmployees.length > 0),
  );

  // Arus kas per hari (periode pendek) atau per bulan (periode panjang / "Semua").
  let cashflowChartRows = $derived.by(() => {
    const barisKas = barisKasPeriode(allLines, overviewDateRange, konteksKas);
    const spanHari = overviewDateRange
      ? (overviewDateRange.end.getTime() - overviewDateRange.start.getTime()) / 86_400_000
      : Infinity;
    const perBulan = spanHari > 45;
    const map = new Map<string, { label: string; pemasukan: number; pengeluaran: number }>();
    for (const line of barisKas) {
      const date = line.tanggal;
      if (!date) continue;
      const pad = (n: number) => String(n).padStart(2, "0");
      const key = perBulan
        ? `${date.getFullYear()}-${pad(date.getMonth() + 1)}`
        : `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
      const label = perBulan
        ? date.toLocaleDateString("id-ID", { month: "short", year: "2-digit" })
        : date.toLocaleDateString("id-ID", { day: "2-digit", month: "short" });
      const row = map.get(key) ?? { label, pemasukan: 0, pengeluaran: 0 };
      const arus = line.source === "penjualan" ? line.nominal : line.tipe === "pemasukan" ? line.nominal : 0;
      if (arus > 0) row.pemasukan += arus;
      else row.pengeluaran += line.nominal;
      map.set(key, row);
    }
    return [...map.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(perBulan ? -12 : -14)
      .map(([, value]) => value);
  });

  let maxChartValue = $derived(
    Math.max(1, ...cashflowChartRows.map((row) => Math.max(row.pemasukan, row.pengeluaran))),
  );

  let incomeBreakdown = $derived.by(() => {
    const map = new Map<string, number>();
    for (const line of incomeLines) {
      map.set(line.kategori, (map.get(line.kategori) ?? 0) + line.nominal);
    }
    return [...map.entries()].sort((a, b) => b[1] - a[1]);
  });

  // Uang keluar per kategori (basis kas) pada periode laporan.
  let expenseBreakdown = $derived.by(() => {
    const map = new Map<string, number>();
    const tambah = (label: string, nominal: number) => map.set(label, (map.get(label) ?? 0) + nominal);
    for (const line of barisKasPeriode(allLines, reportDateRange, konteksKas)) {
      if (line.source === "penjualan") continue;
      if (line.source === "gaji") {
        tambah(line.jenisGaji === "produksi" ? "Gaji Produksi (Cutting/Jahit/Steam)" : "Gaji Karyawan Reguler", line.nominal);
      } else if (line.tipe === "pengeluaran") {
        tambah(line.kategori, line.nominal);
      }
    }
    return [...map.entries()].filter(([, total]) => total > 0).sort((a, b) => b[1] - a[1]);
  });

  type PeringatanKeuangan = { level: "error" | "warn"; judul: string; teks: string };
  const peringatanData = $derived.by<PeringatanKeuangan[]>(() => {
    if (loading) return [];
    const list: PeringatanKeuangan[] = [];
    if (!overviewKas.punyaSaldoPembuka) {
      list.push({
        level: "warn",
        judul: "Saldo awal belum diisi.",
        teks: "Kas dihitung dari nol sehingga bisa tampil negatif. Isi saldo kas saat mulai memakai sistem di panel \"Saldo Awal\".",
      });
    } else if (overviewKas.saldoAkhir < 0) {
      list.push({
        level: "error",
        judul: "Saldo kas negatif.",
        teks: "Uang keluar yang tercatat lebih besar dari saldo awal + uang masuk. Periksa saldo awal dan transaksi yang belum tercatat.",
      });
    }
    const penjualanPeriode = overviewLines.filter((line) => line.source === "penjualan");
    const tanpaHarga = penjualanPeriode.filter((line) => line.nominal <= 0).length;
    if (tanpaHarga > 0) {
      list.push({
        level: "warn",
        judul: `${tanpaHarga} penjualan belum punya harga jual.`,
        teks: "Isi harga jual di Model Baju supaya penjualan dan laba terhitung.",
      });
    }
    const tanpaHpp = penjualanPeriode.filter((line) => line.nominal > 0 && (line.hpp ?? 0) <= 0).length;
    if (tanpaHpp > 0) {
      list.push({
        level: "warn",
        judul: `${tanpaHpp} penjualan belum punya HPP (harga produksi).`,
        teks: "Laba kotor jadi terlalu besar. Isi harga produksi di Model Baju.",
      });
    }
    if (overviewLaba.penjualanKotor > 0 && overviewLaba.biayaAdmin / overviewLaba.penjualanKotor > 0.3) {
      list.push({
        level: "warn",
        judul: `Biaya admin marketplace ${Math.round((overviewLaba.biayaAdmin / overviewLaba.penjualanKotor) * 100)}% dari penjualan kotor.`,
        teks: "Angka ini tinggi. Cek persen biaya admin tiap kanal di Penjualan > Pengaturan.",
      });
    }
    return list;
  });

  $effect(() => {
    cashflowChartRows;
    cashflowCanvas;
    if (!cashflowCanvas) return;
    cashflowChart?.destroy();
    cashflowChart = new Chart(cashflowCanvas, {
      type: "bar",
      data: {
        labels: cashflowChartRows.map((row) => row.label),
        datasets: [
          { label: "Masuk", data: cashflowChartRows.map((row) => row.pemasukan), backgroundColor: "#2f7d4f", borderRadius: 4 },
          { label: "Keluar", data: cashflowChartRows.map((row) => row.pengeluaran), backgroundColor: "#b3382c", borderRadius: 4 },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: { position: "bottom" },
          tooltip: { callbacks: { label: (context) => `${context.dataset.label}: ${rupiah(Number(context.raw))}` } },
        },
        scales: { y: { beginAtZero: true, ticks: { callback: (value) => rupiah(Number(value)) } } },
      },
    });
  });

  $effect(() => {
    summary;
    profitLossCanvas;
    if (!profitLossCanvas) return;
    profitLossChart?.destroy();
    profitLossChart = new Chart(profitLossCanvas, {
      type: "bar",
      data: {
        labels: ["Pendapatan", "HPP", "Operasional", "Gaji Reguler", "Penyusutan", "Laba Bersih"],
        datasets: [{
          label: "Nilai",
          data: [summary.penjualan, summary.hpp, summary.pengeluaranOperasional, summary.totalBebanGaji, summary.penyusutanAset, summary.labaBersih],
          backgroundColor: ["#2f7d4f", "#8a4b2a", "#b3382c", "#2d4a9a", "#c79a62", summary.labaBersih >= 0 ? "#1d2b53" : "#b3382c"],
          borderRadius: 4,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: { callbacks: { label: (context) => rupiah(Number(context.raw)) } },
        },
        scales: { y: { ticks: { callback: (value) => rupiah(Number(value)) } } },
      },
    });
  });

  function formatDate(value: Date | null): string {
    if (!value) return "-";
    return value.toLocaleDateString("id-ID", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    });
  }

  function rupiah(value: number): string {
    const bulat = Math.round(value);
    return `${bulat < 0 ? "-" : ""}Rp ${Math.abs(bulat).toLocaleString("id-ID")}`;
  }

  function showSuccess(message: string) {
    successMsg = message;
    setTimeout(() => (successMsg = null), 3000);
  }

  function resetForm(tipe: TipeTransaksiKeuangan = "pengeluaran") {
    editing = null;
    fTipe = tipe;
    fKategori = tipe === "pemasukan" ? "lainnya" : "operasional";
    fTanggal = tanggalLokal();
    fNominal = "";
    fDeskripsi = "";
    fMetode = "transfer";
    fReferensi = "";
    fCatatan = "";
  }

  function openTambah(tipe: TipeTransaksiKeuangan) {
    resetForm(tipe);
    errorMsg = null;
    openForm = true;
  }

  function openEdit(trx: TransaksiKeuangan) {
    editing = trx;
    fTipe = trx.tipe;
    fKategori = trx.kategori;
    fTanggal = (toDate(trx.tanggal) ? tanggalLokal(toDate(trx.tanggal)!) : null) ?? tanggalLokal();
    fNominal = String(trx.nominal);
    fDeskripsi = trx.deskripsi;
    fMetode = trx.metode ?? "transfer";
    fReferensi = trx.referensi ?? "";
    fCatatan = trx.catatan ?? "";
    errorMsg = null;
    openForm = true;
  }

  function resetAsetForm() {
    editingAset = null;
    aNama = "";
    aKategori = "komputer";
    aTanggal = tanggalLokal();
    aJumlah = "1";
    aHargaSatuan = "";
    aMasaManfaat = String(DEFAULT_MASA_MANFAAT_BULAN.komputer);
    aNilaiResidu = "0";
    aTanggalMulaiPenyusutan = tanggalLokal();
    aLokasi = "";
    aSupplier = "";
    aMetode = "transfer";
    aInvoice = "";
    aKondisi = "baik";
    aCatatan = "";
    aCatatPengeluaran = true;
  }

  function openTambahAset() {
    resetAsetForm();
    errorMsg = null;
    openAsetForm = true;
  }

  function openEditAset(aset: AsetPerusahaan) {
    editingAset = aset;
    aNama = aset.nama_aset;
    aKategori = aset.kategori;
    aTanggal = (toDate(aset.tanggal_beli) ? tanggalLokal(toDate(aset.tanggal_beli)!) : null) ?? tanggalLokal();
    aJumlah = String(aset.jumlah ?? 1);
    aHargaSatuan = String(aset.harga_satuan ?? 0);
    aMasaManfaat = String(aset.masa_manfaat_bulan ?? DEFAULT_MASA_MANFAAT_BULAN[aset.kategori] ?? DEFAULT_MASA_MANFAAT_BULAN.lainnya);
    aNilaiResidu = String(aset.nilai_residu ?? 0);
    aTanggalMulaiPenyusutan = (toDate(aset.tanggal_mulai_penyusutan) ? tanggalLokal(toDate(aset.tanggal_mulai_penyusutan)!) : null) ?? aTanggal;
    aLokasi = aset.lokasi ?? "";
    aSupplier = aset.supplier ?? "";
    aMetode = aset.metode_pembayaran ?? "transfer";
    aInvoice = aset.nomor_invoice ?? "";
    aKondisi = aset.kondisi;
    aCatatan = aset.catatan ?? "";
    aCatatPengeluaran = false;
    errorMsg = null;
    openAsetForm = true;
  }

  function resetSaldoAwalForm() {
    sTanggal = saldoAwal?.tanggal
      ? (toDate(saldoAwal.tanggal) ? tanggalLokal(toDate(saldoAwal.tanggal)!) : null) ?? tanggalLokal()
      : tanggalLokal();
    sSaldoKas = saldoAwal ? String(saldoAwal.saldo_kas) : "";
    sModalAwal = saldoAwal ? String(saldoAwal.modal_awal) : "0";
    sCatatan = saldoAwal?.catatan ?? "";
  }

  function rangeKey(range: DateRange): string {
    if (!range) return "semua";
    return `${range.start.toISOString()}_${range.end.toISOString()}`;
  }

  let lastLoadKey = $state("");

  async function load(force = false) {
    loading = true;
    errorMsg = null;
    try {
      // Semua data lewat cache bersama (Dashboard & Keuangan): pindah halaman
      // dan ganti periode tidak membaca Firestore lagi selama data masih segar.
      const [keluar, models, transaksi, gaji, aset, stokJadi, stokKain, stokHijab, karyawan, saldo, tutupBuku] = await Promise.all([
        kasKeluarCache.get(force),
        modelBajuCache.get(force),
        kasTransaksiCache.get(force),
        kasGajiCache.get(force),
        asetCache.get(force),
        barangJadiCache.get(force),
        stokKainCache.get(force),
        stokHijabCache.get(force),
        karyawanCache.get(force),
        saldoAwalCache.get(force),
        tutupBukuCache.get(force),
      ]);
      barangKeluar = keluar;
      modelList = models;
      transaksiManual = transaksi;
      pembayaranGaji = gaji;
      asetList = aset;
      stokBarangJadi = stokJadi;
      stokKainList = stokKain;
      stokHijabList = stokHijab;
      karyawanList = karyawan;
      saldoAwal = saldo;
      tutupBukuList = tutupBuku;
      if (saldo && sSaldoKas === "") resetSaldoAwalForm();
    } catch (error) {
      errorMsg = error instanceof Error ? error.message : "Gagal memuat data keuangan.";
    } finally {
      loading = false;
    }
  }

  async function submitTransaksi() {
    if (!canSubmit || !$currentUser) return;
    saving = true;
    errorMsg = null;
    try {
      const payload = {
        tipe: fTipe,
        kategori: fKategori,
        tanggal: new Date(`${fTanggal}T00:00:00`),
        nominal: Number(fNominal),
        deskripsi: fDeskripsi,
        metode: fMetode,
        referensi: fReferensi,
        catatan: fCatatan,
        dibuat_oleh_uid: $currentUser.uid,
        dibuat_oleh_nama: $currentUser.name || $currentUser.email,
      };
      if (editing) {
        await updateTransaksiKeuangan(editing.id, payload);
        showSuccess("Transaksi keuangan diperbarui.");
      } else {
        await addTransaksiKeuangan(payload);
        showSuccess("Transaksi keuangan dicatat.");
      }
      openForm = false;
      invalidateKeuanganCaches();
      await load();
    } catch (error) {
      errorMsg = error instanceof Error ? error.message : "Gagal menyimpan transaksi.";
    } finally {
      saving = false;
    }
  }

  async function hapusTransaksi(trx: TransaksiKeuangan) {
    if (!confirm(`Hapus transaksi "${trx.deskripsi}"?`)) return;
    saving = true;
    try {
      await deleteTransaksiKeuangan(trx.id);
      showSuccess("Transaksi dihapus.");
      invalidateKeuanganCaches();
      await load();
    } catch (error) {
      errorMsg = error instanceof Error ? error.message : "Gagal menghapus transaksi.";
    } finally {
      saving = false;
    }
  }

  async function submitAset() {
    if (!canSubmitAset || !$currentUser) return;
    saving = true;
    errorMsg = null;
    try {
      const payload = {
        nama_aset: aNama,
        kategori: aKategori,
        tanggal_beli: new Date(`${aTanggal}T00:00:00`),
        jumlah: Number(aJumlah),
        harga_satuan: Number(aHargaSatuan),
        metode_penyusutan: "garis_lurus" as const,
        masa_manfaat_bulan: Number(aMasaManfaat),
        nilai_residu: Number(aNilaiResidu),
        tanggal_mulai_penyusutan: new Date(`${aTanggalMulaiPenyusutan}T00:00:00`),
        lokasi: aLokasi,
        supplier: aSupplier,
        metode_pembayaran: aMetode,
        nomor_invoice: aInvoice,
        kondisi: aKondisi,
        catatan: aCatatan,
        dibuat_oleh_uid: $currentUser.uid,
        dibuat_oleh_nama: $currentUser.name || $currentUser.email,
      };
      if (editingAset) {
        await updateAsetPerusahaan(editingAset.id, payload);
        showSuccess("Aset perusahaan diperbarui.");
      } else {
        await addAsetPerusahaan(payload, { catatPengeluaran: aCatatPengeluaran });
        showSuccess(aCatatPengeluaran ? "Aset dan pengeluaran pembelian dicatat." : "Aset perusahaan dicatat.");
      }
      openAsetForm = false;
      invalidateKeuanganCaches();
      await load();
    } catch (error) {
      errorMsg = error instanceof Error ? error.message : "Gagal menyimpan aset.";
    } finally {
      saving = false;
    }
  }

  async function hapusAset(aset: AsetPerusahaan) {
    if (!confirm(`Hapus aset "${aset.nama_aset}"? Bila aset ini dibuat bersama pengeluaran pembeliannya, pengeluaran itu ikut dihapus dan kas kembali seperti semula. Untuk aset yang dijual atau rusak, ubah kondisinya saja.`)) return;
    saving = true;
    try {
      await deleteAsetPerusahaan(aset.id);
      showSuccess("Aset dihapus.");
      invalidateKeuanganCaches();
      await load();
    } catch (error) {
      errorMsg = error instanceof Error ? error.message : "Gagal menghapus aset.";
    } finally {
      saving = false;
    }
  }

  async function submitSaldoAwal() {
    if (!canSubmitSaldoAwal || !$currentUser) return;
    saving = true;
    errorMsg = null;
    try {
      await saveSaldoAwalKeuangan(
        {
          tanggal: new Date(`${sTanggal}T00:00:00`),
          saldo_kas: Number(sSaldoKas),
          modal_awal: Number(sModalAwal),
          catatan: sCatatan,
          dibuat_oleh_uid: $currentUser.uid,
          dibuat_oleh_nama: $currentUser.name || $currentUser.email,
        },
        saldoAwal?.id,
      );
      showSuccess("Saldo awal migrasi disimpan.");
      invalidateKeuanganCaches();
      await load();
    } catch (error) {
      errorMsg = error instanceof Error ? error.message : "Gagal menyimpan saldo awal.";
    } finally {
      saving = false;
    }
  }

  let openKonfirmasiTutup = $state(false);

  async function submitTutupBuku() {
    if (!canSubmitTutupBuku || !$currentUser || !closingDate || !closingRange) return;
    openKonfirmasiTutup = false;
    saving = true;
    closeError = null;
    errorMsg = null;
    try {
      await catatTutupBukuTahunan({
        tahun: closingYear,
        tanggal_tutup: closingDate,
        saldo_kas_sebelum_pembagian: closingSummary.saldoKasSebelumPembagian,
        pembagian_laba: closingSummary.pembagianLaba,
        saldo_kas_akhir: closingSummary.saldoKasAkhir,
        penjualan: closingSummary.penjualan,
        hpp: closingSummary.hpp,
        beban_operasional: closingSummary.bebanOperasional,
        laba_bersih: closingSummary.labaBersih,
        nilai_persediaan_barang_jadi: snapshotNilaiPersediaan.barangJadi,
        nilai_persediaan_kain: snapshotNilaiPersediaan.kain,
        nilai_persediaan_hijab: snapshotNilaiPersediaan.hijab,
        nilai_persediaan_total: snapshotNilaiPersediaan.barangJadi + snapshotNilaiPersediaan.kain + snapshotNilaiPersediaan.hijab,
        snapshot_persediaan: snapshotPersediaan,
        pembagian_karyawan: pembagianKaryawan,
        saldo_awal_tahun_berikutnya: {
          tahun: closingYear + 1,
          saldo_kas: closingSummary.saldoKasAkhir,
          nilai_persediaan: snapshotNilaiPersediaan.barangJadi + snapshotNilaiPersediaan.kain + snapshotNilaiPersediaan.hijab,
          modal_awal: closingSummary.modalAkhir,
        },
        catatan: cCatatan,
        dibuat_oleh_uid: $currentUser.uid,
        dibuat_oleh_nama: $currentUser.name || $currentUser.email,
      });
      showSuccess(`Tutup buku tahun ${closingYear} berhasil disimpan.`);
      cPembagianLaba = "0";
      cCatatan = "";
      invalidateKeuanganCaches();
      await load();
    } catch (error) {
      closeError = error instanceof Error ? error.message : "Gagal menyimpan tutup buku.";
    } finally {
      saving = false;
    }
  }

  async function hapusSaldoAwal() {
    if (!saldoAwal || !confirm("Hapus saldo awal migrasi? Ringkasan kas akan kembali menghitung dari transaksi yang tercatat.")) return;
    saving = true;
    errorMsg = null;
    try {
      await deleteSaldoAwalKeuangan(saldoAwal.id);
      saldoAwal = null;
      invalidateKeuanganCaches();
      resetSaldoAwalForm();
      showSuccess("Saldo awal dihapus.");
    } catch (error) {
      errorMsg = error instanceof Error ? error.message : "Gagal menghapus saldo awal.";
    } finally {
      saving = false;
    }
  }

  async function exportPdf() {
    exporting = true;
    try {
      const { jsPDF } = await import("jspdf");
      const autoTable = (await import("jspdf-autotable")).default;
      const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
      const kopY = kopDokumen(doc, {
        judul: "Laporan Keuangan",
        keterangan: [`Periode ${labelPeriode(reportDateRange)}`],
      });
      const yRingkas = judulBagian(doc, "Ringkasan laba rugi dan kas", kopY);
      autoTable(doc, {
        ...temaTabel(),
        startY: yRingkas + 1,
        columnStyles: { 1: { halign: "right" } },
        didParseCell: (d: any) => {
          if (d.section === "head" && d.column.index === 1) d.cell.styles.halign = "right";
        },
        head: [["Komponen", "Nominal"]],
        body: [
          ["Penjualan", rupiah(summary.penjualan)],
          ["Biaya admin marketplace (sudah dipotong)", rupiah(summary.biayaAdmin)],
          ["HPP / biaya produksi barang", rupiah(summary.hpp)],
          ["Laba kotor", rupiah(summary.labaKotor)],
          ["Pemasukan lain", rupiah(summary.pemasukanManual)],
          ["Pemasukan kas non-pendapatan", rupiah(summary.pemasukanKasNonPendapatan)],
          ["Pengeluaran operasional", rupiah(summary.pengeluaranOperasional)],
          ["Pembelian bahan baku (persediaan)", rupiah(summary.pembelianPersediaan)],
          ["Gaji produksi (sudah termasuk HPP)", rupiah(summary.gajiProduksiTerbayar)],
          ["Gaji karyawan reguler", rupiah(summary.totalBebanGaji)],
          ["Penyusutan aset (non-kas)", rupiah(summary.penyusutanAset)],
          ["Pembelian aset (arus kas, bukan beban laba rugi)", rupiah(summary.pembelianAsetKas)],
          ["Saldo awal kas (migrasi, bukan pendapatan)", rupiah(summary.saldoAwalKas)],
          ["Kas tercatat", rupiah(summary.kasTercatat)],
          ["Laba bersih", rupiah(summary.labaBersih)],
          ["Total aset perusahaan", rupiah(summary.totalAset)],
          ["Nilai stok gudang (harga produksi)", rupiah(summary.gudangProduksi)],
        ],
      });
      const yRinci = judulBagian(doc, "Rincian transaksi", (doc as any).lastAutoTable.finalY + 10);
      autoTable(doc, {
        ...temaTabel(),
        startY: yRinci + 1,
        head: [["Tanggal", "Tipe", "Kategori", "Deskripsi", "Bruto", "Admin", "Kas masuk bersih", "HPP", "Laba Kotor"]],
        body: filteredLines.map((line) => [
          formatDate(line.tanggal),
          line.tipe === "pemasukan" ? "Pemasukan" : "Pengeluaran",
          line.kategori,
          line.deskripsi,
          line.nilaiBruto != null ? rupiah(line.nilaiBruto) : "-",
          line.biayaAdmin != null ? rupiah(line.biayaAdmin) : "-",
          rupiah(line.nominal),
          line.hpp ? rupiah(line.hpp) : "-",
          line.labaKotor !== undefined ? rupiah(line.labaKotor) : "-",
        ]),
        styles: { ...temaTabel().styles, fontSize: 8, cellPadding: 2 },
      });
      footerHalaman(doc);
      doc.save(`laporan-keuangan-${tanggalLokal()}.pdf`);
    } finally {
      exporting = false;
    }
  }

  $effect(() => {
    const tipe = $page.url.searchParams.get("tipe");
    if (tipe === "pemasukan" || tipe === "pengeluaran") {
      activeTab = tipe;
      activePanel = "transaksi";
    }
  });

  $effect(() => {
    const key = rangeKey(reportDateRange);
    if (!canAccess || lastLoadKey === key) return;
    lastLoadKey = key;
    void load();
  });
</script>

{#if successMsg}
  <div class="fixed right-5 top-5 z-9999 rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800 shadow-lg">
    {successMsg}
  </div>
{/if}

{#if errorMsg}
  <div class="fixed right-5 top-5 z-9999 max-w-sm rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 shadow-lg">
    {errorMsg}
  </div>
{/if}

{#if !canAccess}
  <div class="flex flex-col items-center justify-center gap-3 py-24 text-center">
    <div class="flex h-14 w-14 items-center justify-center rounded-full bg-red-100">
      <WalletIcon class="h-7 w-7 text-red-500" />
    </div>
    <p class="font-semibold text-gray-700">Akses Ditolak</p>
    <p class="text-sm text-gray-400">Halaman keuangan hanya untuk Owner, Developer, atau Admin Keuangan.</p>
  </div>
{:else}
<div class="zq">
  <div class="mb-5 flex flex-wrap items-start justify-between gap-4">
    <div>
      <h1 class="text-2xl font-bold tracking-tight">
        {#if pageMode === "pemasukan"}
          Pemasukan
        {:else if pageMode === "pengeluaran"}
          Pengeluaran
        {:else}
          Keuangan
        {/if}
      </h1>
      <p class="mt-0.5 text-sm text-gray-500">
        {#if pageMode === "pemasukan"}
          Pantau penjualan otomatis dari barang keluar dan pemasukan manual perusahaan.
        {:else if pageMode === "pengeluaran"}
          Catat beban operasional, pembelian aset, dan pembayaran yang keluar dari kas.
        {:else}
          Laba rugi, arus kas, aset, dan nilai gudang dari data operasional.
        {/if}
      </p>
    </div>
    <div class="flex flex-wrap items-center gap-2">
      {#if pageMode === "ringkasan"}
        <PeriodSelector bind:dateRange={overviewDateRange} defaultPeriod="semua" />
      {/if}
      <Button variant="outline" onclick={() => load(true)} disabled={loading}>
        <RefreshCwIcon class="h-4 w-4 {loading ? 'animate-spin' : ''}" />
        Refresh
      </Button>
      <Button variant="outline" onclick={exportPdf} disabled={exporting}>
        <DownloadIcon class="h-4 w-4" />
        {exporting ? "Mencetak..." : "Export PDF"}
      </Button>
      <Button onclick={() => openTambah(pageMode === "pemasukan" ? "pemasukan" : "pengeluaran")}>
        <PlusIcon class="h-4 w-4" />
        {pageMode === "pemasukan" ? "Pemasukan" : "Transaksi"}
      </Button>
    </div>
  </div>

  {#if pageMode === "ringkasan"}
    {#if peringatanData.length > 0}
      <div class="mb-4 space-y-2">
        {#each peringatanData.filter((item) => item.level === "error") as peringatan}
          <div class="zq-notice-bad px-4 py-3 text-sm">
            <span class="font-semibold">{peringatan.judul}</span>
            {peringatan.teks}
          </div>
        {/each}
        {#if peringatanData.some((item) => item.level === "warn")}
          <details class="zq-notice-warn px-4 py-3 text-sm">
            <summary class="cursor-pointer font-semibold">{peringatanData.filter((item) => item.level === "warn").length} data perlu dicek</summary>
            <ul class="mt-2 list-disc space-y-1 pl-5">
              {#each peringatanData.filter((item) => item.level === "warn") as peringatan}
                <li><span class="font-semibold">{peringatan.judul}</span> {peringatan.teks}</li>
              {/each}
            </ul>
          </details>
        {/if}
      </div>
    {/if}

    <div class="mb-4 grid grid-cols-1 gap-4 xl:grid-cols-3">
      <section class="zq-card-indigo @container p-5" aria-label="Uang kas">
        <div class="flex items-start justify-between gap-3">
          <div>
            <p class="text-sm font-medium text-white/80">Uang Kas</p>
            <p class="text-xs text-white/70">Saldo uang perusahaan di akhir periode, {labelPeriode(overviewDateRange)}</p>
          </div>
        </div>
        <p class="mt-3 text-[clamp(1rem,9.5cqi,1.875rem)] font-bold whitespace-nowrap {overviewKas.saldoAkhir < 0 ? 'text-red-300' : 'text-white'}">
          {loading ? "..." : rupiah(overviewKas.saldoAkhir)}
        </p>
        <dl class="mt-4 space-y-1.5 text-sm">
          <div class="flex justify-between gap-3"><dt class="text-white/70">Saldo awal periode</dt><dd class="whitespace-nowrap font-medium text-white">{rupiah(overviewKas.saldoAwal)}</dd></div>
          <div class="flex justify-between gap-3"><dt class="text-emerald-300">+ Uang masuk</dt><dd class="whitespace-nowrap font-medium text-emerald-300">{rupiah(overviewKas.masuk)}</dd></div>
          <div class="flex justify-between gap-3"><dt class="text-red-300">− Uang keluar</dt><dd class="whitespace-nowrap font-medium text-red-300">{rupiah(overviewKas.keluar)}</dd></div>
        </dl>
      </section>

      <section class="zq-card @container p-5" aria-label="Laba bersih">
        <div class="flex items-start justify-between gap-3">
          <div>
            <p class="text-sm font-medium text-gray-700">Laba Bersih</p>
            <p class="text-xs text-gray-500">Untung / rugi usaha (estimasi), {labelPeriode(overviewDateRange)}</p>
          </div>
        </div>
        <p class="mt-3"><span class="zq-est text-[clamp(1rem,9.5cqi,1.875rem)] font-bold whitespace-nowrap {overviewLaba.labaBersih < 0 ? 'zq-bad' : 'zq-good'}">{loading ? "..." : rupiah(overviewLaba.labaBersih)}</span></p>
        <dl class="mt-4 space-y-1.5 text-sm">
          <div class="flex justify-between gap-3"><dt class="text-gray-600">Penjualan bersih</dt><dd class="whitespace-nowrap font-medium text-gray-900">{rupiah(overviewLaba.penjualan)}</dd></div>
          <div class="flex justify-between gap-3"><dt class="text-gray-600">− Biaya produksi (HPP)</dt><dd class="whitespace-nowrap font-medium text-[var(--zq-soga)]">{rupiah(overviewLaba.hpp)}</dd></div>
          <div class="flex justify-between gap-3"><dt class="text-gray-600">− Beban lain</dt><dd class="whitespace-nowrap font-medium text-[var(--zq-bad)]">{rupiah(overviewLaba.bebanOperasional + overviewLaba.totalBebanGaji + overviewLaba.penyusutan - overviewLaba.pemasukanLain)}</dd></div>
        </dl>
      </section>

      <section class="zq-card @container p-5">
        <div class="flex items-start justify-between gap-3">
          <div>
            <p class="text-sm font-medium text-gray-700">Penjualan</p>
            <p class="text-xs text-gray-500">Dari barang keluar yang sudah dikirim, {labelPeriode(overviewDateRange)}</p>
          </div>
        </div>
        <p class="mt-3 text-[clamp(1rem,9.5cqi,1.875rem)] font-bold whitespace-nowrap text-gray-900">{loading ? "..." : rupiah(overviewLaba.penjualan)}</p>
        <dl class="mt-4 space-y-1.5 text-sm">
          <div class="flex justify-between gap-3"><dt class="text-gray-600">Jumlah transaksi</dt><dd class="whitespace-nowrap font-medium text-gray-900">{overviewLaba.jumlahTransaksiPenjualan}</dd></div>
          <div class="flex justify-between gap-3"><dt class="text-gray-600">Sebelum potongan admin</dt><dd class="whitespace-nowrap font-medium text-gray-900">{rupiah(overviewLaba.penjualanKotor)}</dd></div>
          <div class="flex justify-between gap-3"><dt class="text-gray-600">Laba kotor (margin {overviewLaba.marginKotor}%)</dt><dd class="whitespace-nowrap font-medium {overviewLaba.labaKotor < 0 ? 'text-red-600' : 'text-gray-900'}">{rupiah(overviewLaba.labaKotor)}</dd></div>
        </dl>
      </section>
    </div>

    <p class="zq-soft mb-3 text-sm">Uang kas dan laba memang bisa berbeda: bahan baku dan aset dibayar lebih dulu (mengurangi kas), baru menjadi biaya saat barang terjual (laba).</p>

    <details class="zq-card mb-5 px-5 py-3 text-sm zq-soft">
      <summary class="cursor-pointer font-medium text-gray-800">Cara membaca angka ini</summary>
      <ul class="mt-3 list-disc space-y-1.5 pl-5 leading-relaxed">
        <li><strong>Uang Kas</strong> = saldo awal + uang masuk − uang keluar. Penjualan dianggap sudah diterima pada tanggal barang keluar.</li>
        <li><strong>Laba Bersih</strong> = penjualan bersih − HPP − beban operasional − gaji reguler − penyusutan aset. Ini angka untung/rugi usaha, bukan saldo uang.</li>
        <li><strong>Mengapa kas dan laba bisa berbeda?</strong> Membeli kain atau aset mengurangi kas, tetapi baru menjadi biaya saat barang terjual (HPP) atau lewat penyusutan.</li>
        <li><strong>Penjualan bersih</strong> sudah dipotong biaya admin marketplace. Barang berstatus pending belum dihitung.</li>
        <li><strong>Gaji produksi</strong> (Cutting, Jahit, Steam) sudah termasuk dalam HPP, jadi tidak dikurangkan lagi sebagai beban.</li>
      </ul>
    </details>
  {:else if pageMode === "pengeluaran"}
    <div class="mb-5 grid grid-cols-1 gap-4 md:grid-cols-3">
      <StatCard
        title="Operasional"
        value={rupiah(summary.pengeluaranOperasional)}
        icon={TrendingDownIcon}
        {loading}
        footerSubtext="beban perusahaan"
        class="border-red-100 bg-red-50"
        valueClass="text-red-700"
      />
      <StatCard
        title="Gaji Dibayar"
        value={rupiah(summary.gajiTerbayar)}
        icon={ReceiptIcon}
        {loading}
        footerSubtext="produksi & reguler (sudah dibayar)"
        class="border-orange-100 bg-orange-50"
        valueClass="text-orange-700"
      />
      <StatCard
        title="Pembelian Aset"
        value={rupiah(summary.pembelianAsetKas)}
        icon={LandmarkIcon}
        {loading}
        footerSubtext={`${asetList.length} aset tercatat`}
        class="border-amber-100 bg-amber-50"
        valueClass="text-[var(--zq-soga)]"
      />
    </div>
  {/if}

  {#if pageMode === "ringkasan"}
    <div class="mb-5 grid grid-cols-1 items-start gap-4 xl:grid-cols-3">
      <section class="zq-card p-5 xl:col-span-2">
        <div class="flex items-start justify-between gap-3">
          <div>
            <h2 class="text-base font-semibold">Arus Kas</h2>
            <p class="mt-0.5 text-xs text-gray-400">Uang masuk dan keluar {overviewDateRange && (overviewDateRange.end.getTime() - overviewDateRange.start.getTime()) / 86400000 <= 45 ? "per hari" : "per bulan"} pada periode ini.</p>
          </div>
          <div class="flex items-center gap-3 text-xs">
            <span class="inline-flex items-center gap-1 text-green-700"><span class="h-2 w-2 rounded-full bg-[var(--zq-good)]"></span>Uang masuk</span>
            <span class="inline-flex items-center gap-1 text-[var(--zq-bad)]"><span class="h-2 w-2 rounded-full bg-[var(--zq-bad)]"></span>Uang keluar</span>
          </div>
        </div>
        {#if cashflowChartRows.length === 0}
          <div class="py-16 text-center text-sm text-gray-400">Belum ada arus kas pada periode ini.</div>
        {:else}
          <div class="mt-5 h-72 rounded-lg border border-gray-100 bg-gray-50 p-4">
            <canvas bind:this={cashflowCanvas} aria-label="Chart arus kas"></canvas>
          </div>
        {/if}
      </section>

      <section class="h-fit zq-card p-5">
        <h2 class="text-base font-semibold">Kekayaan Perusahaan</h2>
        <p class="mt-0.5 text-xs text-gray-400">Uang kas, aset, dan nilai stok saat ini (harga produksi).</p>
        <div class="mt-5 space-y-4">
          {#each [["Uang kas", overviewKas.saldoAkhir, overviewKas.saldoAkhir < 0 ? "bg-[var(--zq-bad)]" : "bg-[#2d4a9a]"], ["Aset", summary.totalAset, "bg-[#8a4b2a]"], ["Barang jadi", summary.gudangProduksi, "bg-[#2f7d4f]"], ["Kain", summary.gudangKain, "bg-[#9a6a0c]"]] as item}
            {@const totalKomposisi = Math.max(1, Math.abs(overviewKas.saldoAkhir) + summary.totalAset + summary.gudangProduksi + summary.gudangKain)}
            <div>
              <div class="flex items-center justify-between gap-3 text-sm">
                <span class="font-medium text-gray-700">{item[0]}</span>
                <span class="whitespace-nowrap text-gray-500">{rupiah(Number(item[1]))}</span>
              </div>
              <div class="mt-1.5 h-2 overflow-hidden rounded-full bg-gray-100">
                <div class="h-2 rounded-full {item[2]}" style={`width: ${Math.round((Math.abs(Number(item[1])) / totalKomposisi) * 100)}%`}></div>
              </div>
            </div>
          {/each}
        </div>
      </section>
    </div>
  {/if}

  {#if pageMode === "ringkasan"}
  <div class="mb-5 grid grid-cols-1 items-start gap-4 lg:grid-cols-3">
    <section class="zq-card p-5 lg:col-span-2">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 class="text-base font-semibold">Laporan Laba Rugi</h2>
          <p class="mt-0.5 text-xs text-gray-400">Format ringkas sesuai praktik dasar perusahaan.</p>
        </div>
        <PeriodSelector bind:dateRange={reportDateRange} defaultPeriod="semua" />
      </div>
      <div class="mt-4 divide-y divide-gray-100 rounded-lg border border-gray-100">
        <div class="flex items-center justify-between gap-3 px-4 py-3 ">
          <span class="text-sm text-gray-600">Penjualan kotor<span class="block text-xs text-gray-400">harga jual × jumlah pcs</span></span>
          <span class="shrink-0 whitespace-nowrap font-semibold text-gray-900">{rupiah(reportLaba.penjualanKotor)}</span>
        </div>
        <div class="flex items-center justify-between gap-3 px-4 py-3 bg-orange-50/50">
          <span class="text-sm text-gray-600">Biaya admin marketplace<span class="block text-xs text-gray-400">potongan kanal penjualan</span></span>
          <span class="shrink-0 whitespace-nowrap font-semibold text-orange-700">({rupiah(reportLaba.biayaAdmin)})</span>
        </div>
        <div class="flex items-center justify-between gap-3 px-4 py-3 bg-gray-50">
          <span class="text-base font-semibold">Penjualan bersih<span class="block text-xs text-gray-400">yang benar-benar diterima</span></span>
          <span class="shrink-0 whitespace-nowrap font-bold text-gray-900">{rupiah(reportLaba.penjualan)}</span>
        </div>
        <div class="flex items-center justify-between gap-3 px-4 py-3 ">
          <span class="text-sm text-gray-600">HPP (biaya produksi barang terjual)<span class="block text-xs text-gray-400">kain + upah produksi</span></span>
          <span class="shrink-0 whitespace-nowrap font-semibold text-orange-700">({rupiah(reportLaba.hpp)})</span>
        </div>
        <div class="flex items-center justify-between gap-3 px-4 py-3 bg-gray-50">
          <span class="text-base font-semibold">Laba kotor<span class="block text-xs text-gray-400">penjualan bersih − HPP</span></span>
          <span class="shrink-0 whitespace-nowrap font-bold text-gray-900">{rupiah(reportLaba.labaKotor)}</span>
        </div>
        <div class="flex items-center justify-between gap-3 px-4 py-3 ">
          <span class="text-sm text-gray-600">Pemasukan lain<span class="block text-xs text-gray-400">di luar penjualan, tidak termasuk modal/refund</span></span>
          <span class="shrink-0 whitespace-nowrap font-semibold text-green-700">{rupiah(reportLaba.pemasukanLain)}</span>
        </div>
        <div class="flex items-center justify-between gap-3 px-4 py-3 ">
          <span class="text-sm text-gray-600">Pengeluaran operasional<span class="block text-xs text-gray-400">listrik, sewa, transport, dll.</span></span>
          <span class="shrink-0 whitespace-nowrap font-semibold text-red-700">({rupiah(reportLaba.bebanOperasional)})</span>
        </div>
        <div class="flex items-center justify-between gap-3 px-4 py-3 ">
          <span class="text-sm text-gray-600">Gaji reguler sudah dibayar<span class="block text-xs text-gray-400">karyawan non-produksi</span></span>
          <span class="shrink-0 whitespace-nowrap font-semibold text-red-700">({rupiah(reportLaba.gajiRegulerTerbayar)})</span>
        </div>
        <div class="flex items-center justify-between gap-3 px-4 py-3 text-[var(--zq-soga)] ">
          <span class="text-sm text-gray-600"><span class="zq-hatch mr-2 inline-block h-2.5 w-6 rounded-sm align-middle text-[var(--zq-soga)]" aria-hidden="true"></span>Gaji reguler estimasi<span class="block text-xs text-gray-400">belum dibayar pada periode ini</span></span>
          <span class="shrink-0 whitespace-nowrap font-semibold text-red-700">({rupiah(reportLaba.gajiRegulerEstimasi)})</span>
        </div>
        <div class="flex items-center justify-between gap-3 px-4 py-3 ">
          <span class="text-sm text-gray-600"><span class="zq-hatch mr-2 inline-block h-2.5 w-6 rounded-sm align-middle text-[var(--zq-soga)]" aria-hidden="true"></span>Penyusutan aset<span class="block text-xs text-gray-400">biaya aset dibagi masa manfaat</span></span>
          <span class="shrink-0 whitespace-nowrap font-semibold text-[var(--zq-soga)]">({rupiah(reportLaba.penyusutan)})</span>
        </div>
        <div class="flex items-center justify-between gap-3 bg-[var(--zq-indigo)] px-4 py-3 text-white">
          <span class="text-sm font-semibold">Laba bersih (estimasi)</span>
          <span class="zq-est shrink-0 whitespace-nowrap font-bold" style="--zq-hatch-color:#fff">{rupiah(reportLaba.labaBersih)}</span>
        </div>
      </div>
      <p class="zq-soft mt-2 text-xs"><span class="zq-hatch mr-2 inline-block h-2.5 w-6 rounded-sm align-middle text-[var(--zq-soga)]" aria-hidden="true"></span>Garis arsir = perkiraan, belum benar-benar dibayar atau dikeluarkan.</p>
      <div class="mt-5 border-t border-gray-100 pt-4">
        <h3 class="text-base font-semibold">Grafik Laba Rugi</h3>
        <p class="mt-0.5 text-xs text-gray-400">Perbandingan pendapatan, HPP, beban, dan laba bersih pada periode terpilih.</p>
        <div class="mt-3 h-72 rounded-lg bg-gray-50 p-3">
          <canvas bind:this={profitLossCanvas} aria-label="Chart laporan laba rugi"></canvas>
        </div>
      </div>
      <p class="mt-3 text-xs text-gray-500">Pembelian bahan baku, pembayaran gaji produksi, dan pembelian aset hanya memengaruhi kas. Bahan baku serta gaji produksi masuk HPP saat produk terjual; aset masuk beban melalui penyusutan.</p>
    </section>

    <section class="h-fit zq-card p-5">
      <h2 class="text-base font-semibold">Uang Keluar Terbesar</h2>
      <p class="mt-0.5 text-xs text-gray-400">Termasuk bahan baku, gaji, dan aset.</p>
      {#if expenseBreakdown.length === 0}
        <div class="py-10 text-center text-sm text-gray-400">Belum ada uang keluar pada periode ini.</div>
      {:else}
        <div class="mt-4 space-y-3">
          {#each expenseBreakdown.slice(0, 6) as [label, total]}
            {@const pct = summary.totalPengeluaranKas > 0 ? Math.round((total / summary.totalPengeluaranKas) * 100) : 0}
            <div>
              <div class="flex items-center justify-between gap-3 text-sm">
                <span class="min-w-0 break-words font-medium text-gray-700">{label}</span>
                <span class="whitespace-nowrap text-gray-500">{rupiah(total)}</span>
              </div>
              <div class="mt-1.5 h-2 overflow-hidden rounded-full bg-gray-100">
                <div class="h-2 rounded-full bg-[var(--zq-bad)]" style={`width: ${pct}%`}></div>
              </div>
            </div>
          {/each}
        </div>
      {/if}
      <div class="mt-5 border-t border-gray-100 pt-4">
        <div class="flex items-center justify-between gap-3">
          <div>
            <p class="text-base font-semibold">Estimasi gaji reguler belum dibayar</p>
            <p class="text-xs text-gray-400">{reportDateRange ? `${regularSalaryRows.length} karyawan aktif` : "Pilih periode untuk melihat estimasi"}</p>
          </div>
          <p class="whitespace-nowrap font-bold text-[var(--zq-soga)]">{rupiah(summary.gajiRegulerEstimasi)}</p>
        </div>
        {#if regularSalaryRows.length > 0}
          <div class="mt-3 space-y-2">
            {#each regularSalaryRows.slice(0, 4) as row}
              <div class="flex items-center justify-between gap-3 rounded-lg bg-gray-50 px-3 py-2 text-sm">
                <span class="min-w-0 truncate text-gray-700">{row.nama}</span>
                <span class="shrink-0 whitespace-nowrap font-semibold text-gray-900">{rupiah(row.nominal)}</span>
              </div>
            {/each}
          </div>
        {/if}
      </div>
    </section>
  </div>
  {:else if pageMode === "pemasukan"}
    <div class="mb-5 grid grid-cols-1 gap-4 lg:grid-cols-3">
      <section class="zq-card p-5 lg:col-span-2">
        <div class="flex items-center justify-between gap-3">
          <div>
            <h2 class="text-base font-semibold">Sumber Pemasukan</h2>
            <p class="mt-0.5 text-xs text-gray-400">Penjualan otomatis dan pemasukan manual pada periode ini.</p>
          </div>
          <PeriodSelector bind:dateRange={reportDateRange} defaultPeriod="semua" />
        </div>
        <div class="mt-5 grid gap-3 sm:grid-cols-3">
          <div class="rounded-xl bg-green-50 p-4">
            <p class="text-xs text-green-700">Penjualan Barang</p>
            <p class="mt-2 text-xl font-bold text-green-800">{rupiah(summary.penjualan)}</p>
          </div>
          <div class="rounded-xl bg-blue-50 p-4">
            <p class="text-xs text-blue-700">Pemasukan Manual</p>
            <p class="mt-2 text-xl font-bold text-blue-800">{rupiah(summary.pemasukanManual)}</p>
          </div>
          <div class="rounded-xl bg-gray-50 p-4">
            <p class="text-xs text-gray-500">Total Kas Masuk</p>
            <p class="mt-2 text-xl font-bold text-gray-900">{rupiah(summary.kasMasuk)}</p>
            <p class="mt-1 text-[11px] text-gray-400">termasuk modal, piutang, dan refund</p>
          </div>
        </div>
        <div class="mt-5 space-y-3">
          {#each incomeBreakdown.slice(0, 6) as [label, total]}
            {@const pct = (summary.penjualan + summary.pemasukanManual) > 0 ? Math.round((total / (summary.penjualan + summary.pemasukanManual)) * 100) : 0}
            <div>
              <div class="flex items-center justify-between gap-3 text-sm">
                <span class="font-medium text-gray-700">{label}</span>
                <span class="whitespace-nowrap text-gray-500">{rupiah(total)}</span>
              </div>
              <div class="mt-1.5 h-2 overflow-hidden rounded-full bg-gray-100">
                <div class="h-2 rounded-full bg-green-500" style={`width: ${pct}%`}></div>
              </div>
            </div>
          {/each}
        </div>
      </section>
      <section class="zq-card p-5">
        <h2 class="text-base font-semibold">Aksi Pemasukan</h2>
        <div class="mt-4 space-y-3">
          <Button class="w-full justify-start" onclick={() => openTambah("pemasukan")}>
            <PlusIcon class="h-4 w-4" />
            Catat Pemasukan Manual
          </Button>
          <Button variant="outline" class="w-full justify-start" onclick={exportPdf} disabled={exporting}>
            <DownloadIcon class="h-4 w-4" />
            Export Laporan Pemasukan
          </Button>
        </div>
        <p class="mt-4 text-xs leading-relaxed text-gray-400">
          Penjualan dari barang keluar muncul otomatis. Gunakan pemasukan manual untuk modal, refund, atau piutang tertagih.
        </p>
      </section>
    </div>
  {:else}
    <div class="mb-5 grid grid-cols-1 gap-4 lg:grid-cols-3">
      <section class="zq-card p-5 lg:col-span-2">
        <div class="flex items-center justify-between gap-3">
          <div>
            <h2 class="text-base font-semibold">Kontrol Pengeluaran</h2>
            <p class="mt-0.5 text-xs text-gray-400">Beban operasional, gaji reguler, dan pembelian aset perusahaan.</p>
          </div>
          <PeriodSelector bind:dateRange={reportDateRange} defaultPeriod="semua" />
        </div>
        <div class="mt-5 grid gap-3 sm:grid-cols-4">
          <div class="rounded-xl bg-red-50 p-4">
            <p class="text-xs text-red-700">Operasional</p>
            <p class="mt-2 text-lg font-bold text-red-800">{rupiah(summary.pengeluaranOperasional)}</p>
          </div>
          <div class="rounded-xl bg-orange-50 p-4">
            <p class="text-xs text-orange-700">Gaji dibayar</p>
            <p class="mt-2 text-lg font-bold text-orange-800">{rupiah(summary.gajiTerbayar)}</p>
          </div>
          <div class="rounded-xl bg-amber-50 p-4">
            <p class="text-xs text-[var(--zq-soga)]">Pembelian aset</p>
            <p class="mt-2 text-lg font-bold text-[var(--zq-soga)]">{rupiah(summary.pembelianAsetKas)}</p>
          </div>
          <div class="rounded-xl bg-gray-50 p-4">
            <p class="text-xs text-gray-500">Total uang keluar</p>
            <p class="mt-2 text-lg font-bold text-gray-900">{rupiah(summary.totalPengeluaranKas)}</p>
            <p class="mt-1 text-[11px] text-gray-400">termasuk bahan baku {rupiah(summary.pembelianPersediaan)}</p>
          </div>
        </div>
        <div class="mt-5 space-y-3">
          {#each expenseBreakdown.slice(0, 8) as [label, total]}
            {@const pct = summary.totalPengeluaranKas > 0 ? Math.round((total / summary.totalPengeluaranKas) * 100) : 0}
            <div>
              <div class="flex items-center justify-between gap-3 text-sm">
                <span class="font-medium text-gray-700">{label}</span>
                <span class="whitespace-nowrap text-gray-500">{rupiah(total)}</span>
              </div>
              <div class="mt-1.5 h-2 overflow-hidden rounded-full bg-gray-100">
                <div class="h-2 rounded-full bg-[var(--zq-bad)]" style={`width: ${pct}%`}></div>
              </div>
            </div>
          {/each}
        </div>
      </section>
      <section class="zq-card p-5">
        <h2 class="text-base font-semibold">Aksi Pengeluaran</h2>
        <div class="mt-4 space-y-3">
          <Button class="w-full justify-start" onclick={() => openTambah("pengeluaran")}>
            <PlusIcon class="h-4 w-4" />
            Catat Pengeluaran
          </Button>
          <Button variant="outline" class="w-full justify-start" onclick={openTambahAset}>
            <LandmarkIcon class="h-4 w-4" />
            Beli / Tambah Aset
          </Button>
          <Button variant="outline" class="w-full justify-start" onclick={exportPdf} disabled={exporting}>
            <DownloadIcon class="h-4 w-4" />
            Export Laporan Pengeluaran
          </Button>
        </div>
        <div class="mt-5 rounded-lg bg-gray-50 p-3">
          <p class="text-xs text-gray-400">Estimasi gaji reguler</p>
          <p class="mt-1 font-bold text-gray-900">{rupiah(summary.gajiRegulerEstimasi)}</p>
        </div>
      </section>
    </div>
  {/if}

  {#if pageMode === "ringkasan"}
    <section class="mb-4 zq-card p-3">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex flex-wrap items-center gap-2">
          {#each [["transaksi", "Transaksi"], ["saldo_awal", "Saldo Awal"], ["aset", "Aset"], ["gudang", "Tabungan Gudang"], ["tutup_buku", "Tutup Buku"]] as panel}
            <Button
              size="sm"
              variant={activePanel === panel[0] ? "default" : "outline"}
              onclick={() => (activePanel = panel[0] as typeof activePanel)}
              class="gap-2"
            >
              {#if panel[0] === "transaksi"}
                <ReceiptIcon class="h-4 w-4" />
              {:else if panel[0] === "saldo_awal"}
                <BanknoteIcon class="h-4 w-4" />
              {:else if panel[0] === "aset"}
                <LandmarkIcon class="h-4 w-4" />
              {:else}
                <BoxesIcon class="h-4 w-4" />
              {/if}
              {panel[1]}
            </Button>
          {/each}
        </div>
        {#if activePanel === "aset"}
          <Button onclick={openTambahAset}>
            <PlusIcon class="h-4 w-4" />
            Tambah Aset
          </Button>
        {/if}
      </div>
    </section>
  {/if}

  {#if pageMode !== "ringkasan" || activePanel === "transaksi"}
  <section class="zq-card overflow-hidden">
    {#if pageMode === "ringkasan"}
      <div class="border-b border-gray-100 px-4 pt-4">
        <h2 class="text-base font-semibold">Transaksi Terbaru</h2>
        <p class="mt-0.5 text-xs text-gray-400">Pendapatan dan pengeluaran terbaru dengan pagination.</p>
      </div>
    {/if}
    <div class="flex flex-wrap items-center gap-3 border-b border-gray-100 p-4">
      <div class="min-w-[220px] flex-1">
        <Input placeholder="Cari transaksi, kategori, referensi..." bind:value={searchQuery} />
      </div>
      <PeriodSelector bind:dateRange={transactionDateRange} defaultPeriod="semua" />
      {#if pageMode === "ringkasan"}
        <div class="flex items-center gap-2">
          {#each [["semua", "Semua"], ["pemasukan", "Pemasukan"], ["pengeluaran", "Pengeluaran"]] as tab}
            <Button
              size="sm"
              variant={activeTab === tab[0] ? "default" : "outline"}
              onclick={() => (activeTab = tab[0] as typeof activeTab)}
            >
              {tab[1]}
            </Button>
          {/each}
        </div>
      {:else}
        <span class="rounded-full bg-gray-100 px-3 py-1 text-sm font-semibold text-gray-700">
          {filteredLines.length} transaksi
        </span>
      {/if}
      <Button variant="outline" onclick={() => openTambah("pemasukan")}>
        <TrendingUpIcon class="h-4 w-4" />
        Pemasukan
      </Button>
      <Button variant="outline" onclick={() => openTambah("pengeluaran")}>
        <TrendingDownIcon class="h-4 w-4" />
        Pengeluaran
      </Button>
    </div>

    {#if loading}
      <div class="space-y-3 p-5">
        {#each Array(5) as _}
          <div class="h-12 animate-pulse rounded-lg bg-gray-100"></div>
        {/each}
      </div>
    {:else if filteredLines.length === 0}
      <div class="py-16 text-center text-sm text-gray-400">Belum ada transaksi pada filter ini.</div>
    {:else}
      <Table.Root>
        <Table.Header>
          <Table.Row class="bg-gray-50 hover:bg-gray-50">
            <Table.Head class="w-[120px]">Tanggal</Table.Head>
            <Table.Head>Transaksi</Table.Head>
            <Table.Head class="w-[150px] text-right">Masuk</Table.Head>
            <Table.Head class="w-[150px] text-right">Keluar</Table.Head>
            <Table.Head class="w-[130px] text-right">Laba Kotor</Table.Head>
            <Table.Head class="w-[90px] text-right">Aksi</Table.Head>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {#each paginatedLines as line}
            <Table.Row>
              <Table.Cell class="align-top text-sm text-gray-500">{formatDate(line.tanggal)}</Table.Cell>
              <Table.Cell>
                <div class="min-w-0">
                  <div class="flex flex-wrap items-center gap-2">
                    <span
                      class="rounded-full px-2.5 py-0.5 text-xs font-semibold {line.tipe === 'pemasukan'
                        ? 'bg-green-100 text-green-700'
                        : 'bg-red-100 text-red-700'}"
                    >
                      {line.tipe === "pemasukan" ? "Pemasukan" : "Pengeluaran"}
                    </span>
                    <span class="text-xs font-medium text-gray-500">{line.kategori}</span>
                  </div>
                  <p class="mt-1 text-sm font-medium text-gray-800">{line.deskripsi}</p>
                  {#if line.source === "penjualan"}
                    <p class="text-xs text-gray-400">
                      Otomatis barang keluar · HPP {rupiah(line.hpp ?? 0)} · laba kotor {rupiah(line.labaKotor ?? 0)}
                    </p>
                    <p class="text-xs text-gray-400">Kanal {line.kanal ?? line.deskripsi} · bruto {rupiah(line.nilaiBruto ?? line.nominal)} · admin {rupiah(line.biayaAdmin ?? 0)} · kas masuk bersih {rupiah(line.nominal)}</p>
                  {:else if line.referensi && !/^(stok_kain|stok_hijab|tutup_buku):|^[A-Za-z0-9]{20}$/.test(line.referensi)}
                    <p class="text-xs text-gray-400">Ref: {line.referensi}</p>
                  {/if}
                </div>
              </Table.Cell>
              <Table.Cell class="text-right align-top font-semibold text-green-700">
                {line.tipe === "pemasukan" ? rupiah(line.nominal) : "-"}
              </Table.Cell>
              <Table.Cell class="text-right align-top font-semibold text-red-700">
                {line.tipe === "pengeluaran" ? rupiah(line.nominal) : "-"}
              </Table.Cell>
              <Table.Cell class="text-right align-top font-semibold {line.labaKotor !== undefined && line.labaKotor < 0 ? 'text-red-700' : 'text-gray-700'}">
                {line.labaKotor !== undefined ? rupiah(line.labaKotor) : "-"}
              </Table.Cell>
              <Table.Cell class="text-right align-top">
                {#if line.source === "manual"}
                  {@const trx = transaksiManual.find((item) => item.id === line.id)}
                  {#if trx}
                    {#if line.isLocked}
                      <span class="text-xs text-gray-400">Terkunci oleh tutup buku</span>
                    {:else}
                      <div class="flex justify-end gap-1">
                        <Button variant="ghost" size="icon-sm" aria-label="Edit transaksi" onclick={() => openEdit(trx)}>
                          <PencilIcon class="h-4 w-4" />
                        </Button>
                        <Button variant="ghost" size="icon-sm" aria-label="Hapus transaksi" class="text-red-600 hover:text-red-700" onclick={() => hapusTransaksi(trx)}>
                          <Trash2Icon class="h-4 w-4" />
                        </Button>
                      </div>
                    {/if}
                  {/if}
                {:else}
                  <span class="text-xs text-gray-300">Auto</span>
                {/if}
              </Table.Cell>
            </Table.Row>
          {/each}
        </Table.Body>
      </Table.Root>
      <div class="flex flex-wrap items-center justify-between gap-3 border-t border-gray-100 px-4 py-3 text-sm text-gray-500">
        <span>Menampilkan {Math.min((transactionPage - 1) * transactionPageSize + 1, filteredLines.length)}-{Math.min(transactionPage * transactionPageSize, filteredLines.length)} dari {filteredLines.length} transaksi</span>
        <div class="flex items-center gap-2">
          <button class="inline-flex h-8 items-center gap-1 rounded-md border border-gray-200 px-2.5 text-xs font-medium hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-40" aria-label="Halaman sebelumnya" onclick={() => (transactionPage -= 1)} disabled={transactionPage <= 1}><ChevronLeftIcon class="h-4 w-4" /> Sebelumnya</button>
          <span class="min-w-20 text-center text-xs font-medium text-gray-700">Halaman {transactionPage} / {transactionTotalPages}</span>
          <button class="inline-flex h-8 items-center gap-1 rounded-md border border-gray-200 px-2.5 text-xs font-medium hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-40" aria-label="Halaman berikutnya" onclick={() => (transactionPage += 1)} disabled={transactionPage >= transactionTotalPages}>Berikutnya <ChevronRightIcon class="h-4 w-4" /></button>
        </div>
      </div>
    {/if}
  </section>
  {:else if activePanel === "saldo_awal"}
    <section class="zq-card">
      <div class="border-b border-gray-100 p-4">
        <h2 class="text-base font-semibold">Saldo Awal Migrasi</h2>
        <p class="mt-0.5 text-xs text-gray-400">Masukkan posisi kas pada tanggal mulai memakai sistem. Simpan sekali untuk cut-over pertama.</p>
      </div>
      <div class="p-5">
        <div class="grid gap-4 md:grid-cols-3">
          <div>
            <label for="saldo-awal-tanggal" class="mb-1.5 block text-xs font-medium text-gray-600">Tanggal cut-over</label>
            <Input id="saldo-awal-tanggal" type="date" bind:value={sTanggal} />
          </div>
          <div>
            <label for="saldo-awal-kas" class="mb-1.5 block text-xs font-medium text-gray-600">Saldo kas dan bank</label>
            <Input id="saldo-awal-kas" type="number" min="0" bind:value={sSaldoKas} placeholder="0" />
          </div>
          <div>
            <label for="saldo-awal-modal" class="mb-1.5 block text-xs font-medium text-gray-600">Modal awal / penyeimbang</label>
            <Input id="saldo-awal-modal" type="number" min="0" bind:value={sModalAwal} placeholder="0" />
            <p class="mt-1 text-[11px] text-gray-400">Referensi ekuitas. Isi 0 bila belum dihitung.</p>
          </div>
        </div>
        <div class="mt-4 rounded-lg border border-blue-100 bg-blue-50 px-4 py-3 text-xs leading-relaxed text-blue-800">
          Isi hanya kas dan bank yang benar-benar tersisa. Stok awal dicatat dari menu stok dan tetap menjadi persediaan, bukan kas. Saldo awal bukan pendapatan, beban, transaksi baru, atau bagian chart arus kas. Setelah tahun pertama selesai, gunakan panel Tutup Buku dan jangan mengganti saldo migrasi.
        </div>
        <div class="mt-4">
          <label for="saldo-awal-catatan" class="mb-1.5 block text-xs font-medium text-gray-600">Catatan migrasi</label>
          <textarea id="saldo-awal-catatan" bind:value={sCatatan} rows="3" class="w-full rounded-md border border-gray-200 bg-white px-3 py-2 text-sm text-gray-800 outline-none transition focus:border-gray-400" placeholder="Contoh: saldo kas hasil opname per 31 Desember 2025"></textarea>
        </div>
        <div class="mt-5 flex flex-wrap justify-end gap-2">
          {#if saldoAwal}
            <Button variant="outline" onclick={hapusSaldoAwal} disabled={saving}>
              <Trash2Icon class="h-4 w-4" />
              Hapus saldo awal
            </Button>
          {/if}
          <Button onclick={submitSaldoAwal} disabled={saving || !canSubmitSaldoAwal}>
            <BanknoteIcon class="h-4 w-4" />
            {saving ? "Menyimpan..." : saldoAwal ? "Perbarui Saldo Awal" : "Simpan Saldo Awal"}
          </Button>
        </div>
      </div>
    </section>
  {:else if activePanel === "aset"}
    <section class="zq-card">
      <div class="flex items-center justify-between border-b border-gray-100 p-4">
        <div>
          <h2 class="text-base font-semibold">Aset Perusahaan</h2>
          <p class="mt-0.5 text-xs text-gray-400">Pembelian aset tercatat sebagai pengeluaran kas dan daftar aset.</p>
        </div>
        <div class="text-right">
          <p class="text-xs text-gray-400">Total aset</p>
          <p class="font-bold text-[var(--zq-soga)]">{rupiah(summary.totalAset)}</p>
        </div>
      </div>
      {#if asetList.length === 0}
        <div class="py-16 text-center text-sm text-gray-400">Belum ada aset perusahaan.</div>
      {:else}
        <Table.Root class="table-fixed">
          <Table.Header>
            <Table.Row class="bg-gray-50 hover:bg-gray-50">
              <Table.Head>Aset</Table.Head>
              <Table.Head class="w-[14%]">Kategori</Table.Head>
              <Table.Head class="w-[12%]">Kondisi</Table.Head>
              <Table.Head class="w-[12%]">Tanggal</Table.Head>
              <Table.Head class="w-[14%] text-right">Nilai Buku Saat Ini</Table.Head>
              <Table.Head class="w-[12%] text-right">Aksi</Table.Head>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {#each asetList as aset}
              <Table.Row>
                <Table.Cell>
                  <p class="font-medium text-gray-900">{aset.nama_aset}</p>
                  <p class="text-xs text-gray-400">
                    {aset.jumlah} unit / beli {rupiah(aset.total_harga)}
                    {#if aset.lokasi} / {aset.lokasi}{/if}
                  </p>
                </Table.Cell>
                <Table.Cell class="text-sm text-gray-600">{KATEGORI_ASET[aset.kategori]}</Table.Cell>
                <Table.Cell>
                  <span class="rounded-full bg-gray-100 px-2.5 py-0.5 text-xs font-semibold text-gray-700">
                    {KONDISI_ASET[aset.kondisi]}
                  </span>
                </Table.Cell>
                <Table.Cell class="text-sm text-gray-500">{formatDate(toDate(aset.tanggal_beli))}</Table.Cell>
                <Table.Cell class="text-right font-semibold text-gray-900">
                  {rupiah(hitungNilaiBukuAset(aset))}
                </Table.Cell>
                <Table.Cell class="text-right">
                  <div class="flex justify-end gap-1">
                    <Button variant="ghost" size="icon-sm" aria-label="Edit aset" onclick={() => openEditAset(aset)}>
                      <PencilIcon class="h-4 w-4" />
                    </Button>
                    <Button variant="ghost" size="icon-sm" aria-label="Hapus aset" class="text-red-600 hover:text-red-700" onclick={() => hapusAset(aset)}>
                      <Trash2Icon class="h-4 w-4" />
                    </Button>
                  </div>
                </Table.Cell>
              </Table.Row>
            {/each}
          </Table.Body>
        </Table.Root>
      {/if}
    </section>
  {:else if activePanel === "tutup_buku"}
    <section class="zq-card">
      <div class="border-b border-gray-100 p-4">
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 class="text-base font-semibold">Tutup Buku Tahunan</h2>
            <p class="mt-0.5 text-xs text-gray-400">Kunci hasil satu tahun dan siapkan saldo pembuka tahun berikutnya.</p>
          </div>
          <span class="rounded-full bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-700">Owner / Developer</span>
        </div>
      </div>

      <div class="space-y-5 p-5">
        {#if !canCloseBooks}
          <div class="rounded-lg border border-yellow-100 bg-yellow-50 px-4 py-3 text-xs leading-relaxed text-yellow-800">
            Anda dapat melihat riwayat tutup buku, tetapi hanya Owner atau Developer yang dapat menyimpan penutupan periode.
          </div>
        {/if}

        <div class="grid gap-4 md:grid-cols-3">
          <div>
            <label for="tutup-buku-tanggal" class="mb-1.5 block text-xs font-medium text-gray-600">Tanggal tutup</label>
            <Input id="tutup-buku-tanggal" type="date" bind:value={cTanggalTutup} max={tanggalLokal()} disabled={!canCloseBooks} />
            <p class="mt-1 text-[11px] text-gray-400">Periode dihitung sejak 1 Januari atau tutup buku sebelumnya. Gaji dan barang keluar sampai tanggal ini akan terkunci.</p>
          </div>
          <div>
            <label for="tutup-buku-pembagian" class="mb-1.5 block text-xs font-medium text-gray-600">Total pembagian laba</label>
            <Input id="tutup-buku-pembagian" type="number" min="0" bind:value={cPembagianLaba} placeholder="0" disabled={!canCloseBooks || closingAlreadySaved} />
            <p class="mt-1 text-[11px] text-gray-400">Dibagi rata kepada karyawan aktif non-owner.</p>
          </div>
          <div class="rounded-lg border border-blue-100 bg-blue-50 px-3 py-2.5">
            <p class="text-[11px] text-blue-700">Saldo pembuka</p>
            <p class="mt-1 text-sm font-semibold text-blue-900">{rupiah(closingOpening.saldoKas)}</p>
            <p class="mt-0.5 text-[11px] text-blue-700">{closingOpening.sumber}</p>
          </div>
        </div>

        <div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <div class="rounded-lg border border-gray-100 bg-gray-50 p-3">
            <p class="text-[11px] text-gray-400">Laba bersih</p>
            <p class="mt-1 font-semibold {closingSummary.labaBersih < 0 ? 'text-red-700' : 'text-gray-900'}">{rupiah(closingSummary.labaBersih)}</p>
          </div>
          <div class="rounded-lg border border-gray-100 bg-gray-50 p-3">
            <p class="text-[11px] text-gray-400">Kas sebelum pembagian</p>
            <p class="mt-1 font-semibold {closingSummary.saldoKasSebelumPembagian < 0 ? 'text-red-700' : 'text-gray-900'}">{rupiah(closingSummary.saldoKasSebelumPembagian)}</p>
          </div>
          <div class="rounded-lg border border-gray-100 bg-gray-50 p-3">
            <p class="text-[11px] text-gray-400">Persediaan akhir</p>
            <p class="mt-1 font-semibold text-teal-700">{rupiah(snapshotNilaiPersediaan.barangJadi + snapshotNilaiPersediaan.kain + snapshotNilaiPersediaan.hijab)}</p>
            <p class="mt-0.5 text-[11px] text-gray-400">Baju, kain, dan hijab</p>
          </div>
          <div class="rounded-lg border border-gray-100 bg-gray-50 p-3">
            <p class="text-[11px] text-gray-400">Kas tahun berikutnya</p>
            <p class="mt-1 font-semibold {closingSummary.saldoKasAkhir < 0 ? 'text-red-700' : 'text-blue-700'}">{rupiah(closingSummary.saldoKasAkhir)}</p>
          </div>
        </div>

        <div class="rounded-lg border border-gray-100 px-4 py-3 text-xs leading-relaxed text-gray-500">
          Stok tidak dikurangi atau dipindahkan saat tutup buku. Sistem hanya menyimpan snapshot nilai persediaan dan membawa kas, persediaan, serta estimasi ekuitas ke tahun berikutnya.
        </div>

        {#if closingSummary.pembagianLaba > 0}
          <div class="rounded-lg border border-gray-100">
            <div class="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 px-4 py-3">
              <div>
                <p class="text-xs font-semibold text-gray-800">Rincian pembagian</p>
                <p class="mt-0.5 text-[11px] text-gray-400">{eligibleDistributionEmployees.length} karyawan aktif · dibulatkan dengan sisa ke urutan pertama</p>
              </div>
              <span class="text-sm font-semibold text-red-700">{rupiah(closingSummary.pembagianLaba)}</span>
            </div>
            {#if pembagianKaryawan.length > 0}
              <div class="grid gap-x-5 gap-y-2 p-4 sm:grid-cols-2 lg:grid-cols-3">
                {#each pembagianKaryawan as bagian}
                  <div class="flex items-center justify-between gap-3 text-xs">
                    <span class="truncate text-gray-600">{bagian.nama}</span>
                    <span class="shrink-0 whitespace-nowrap font-semibold text-gray-900">{rupiah(bagian.nominal)}</span>
                  </div>
                {/each}
              </div>
            {:else}
              <p class="p-4 text-xs text-red-700">Belum ada karyawan aktif non-owner untuk menerima pembagian.</p>
            {/if}
          </div>
        {/if}

        {#if closingAlreadySaved}
          <div class="rounded-lg border border-green-100 bg-green-50 px-4 py-3 text-xs leading-relaxed text-green-800">
            Tahun {closingYear} sudah ditutup. Pilih tanggal pada tahun lain untuk membuat tutup buku baru.
          </div>
        {:else if closingDate && closingDate > akhirHariIni()}
          <div class="rounded-lg border border-yellow-100 bg-yellow-50 px-4 py-3 text-xs leading-relaxed text-yellow-800">
            Tanggal tutup tidak boleh melewati hari ini.
          </div>
        {:else if closingSummary.saldoKasSebelumPembagian < 0}
          <div class="rounded-lg border border-red-100 bg-red-50 px-4 py-3 text-xs leading-relaxed text-red-800">
            Kas hasil perhitungan periode ini negatif. Rekonsiliasi saldo awal dan transaksi sebelum menutup buku.
          </div>
        {:else if closingSummary.pembagianLaba > closingSummary.saldoKasSebelumPembagian}
          <div class="rounded-lg border border-red-100 bg-red-50 px-4 py-3 text-xs leading-relaxed text-red-800">
            Pembagian laba tidak boleh lebih besar dari kas yang tersedia.
          </div>
        {/if}

        {#if closeError}
          <div class="rounded-lg border border-red-100 bg-red-50 px-4 py-3 text-xs text-red-800">{closeError}</div>
        {/if}

        <div>
          <label for="tutup-buku-catatan" class="mb-1.5 block text-xs font-medium text-gray-600">Catatan tutup buku</label>
          <textarea id="tutup-buku-catatan" rows="3" bind:value={cCatatan} disabled={!canCloseBooks || closingAlreadySaved} placeholder="Contoh: Opname 31 Desember dan pembagian laba tahun berjalan..." class="w-full rounded-md border border-gray-200 bg-white px-3 py-2 text-sm text-gray-800 outline-none transition focus:border-gray-400 disabled:cursor-not-allowed disabled:bg-gray-50"></textarea>
        </div>

        <div class="flex justify-end">
          <Button onclick={() => (openKonfirmasiTutup = true)} disabled={saving || !canSubmitTutupBuku}>
            <BanknoteIcon class="h-4 w-4" />
            {saving ? "Menyimpan..." : `Tutup Buku ${closingYear}`}
          </Button>
        </div>

        <div class="border-t border-gray-100 pt-5">
          <div class="mb-3 flex items-center justify-between gap-3">
            <div>
              <h3 class="text-base font-semibold">Riwayat tutup buku</h3>
              <p class="mt-0.5 text-xs text-gray-400">Setiap tahun disimpan sebagai snapshot terpisah.</p>
            </div>
            <span class="text-xs text-gray-400">{tutupBukuList.length} tahun</span>
          </div>
          {#if tutupBukuList.length === 0}
            <div class="rounded-lg border border-dashed border-gray-200 py-10 text-center text-xs text-gray-400">Belum ada tahun yang ditutup.</div>
          {:else}
            <div class="overflow-x-auto rounded-lg border border-gray-100">
              <Table.Root class="min-w-[760px]">
                <Table.Header>
                  <Table.Row class="bg-gray-50 hover:bg-gray-50">
                    <Table.Head>Tahun</Table.Head>
                    <Table.Head class="text-right">Laba bersih</Table.Head>
                    <Table.Head class="text-right">Pembagian</Table.Head>
                    <Table.Head class="text-right">Persediaan</Table.Head>
                    <Table.Head class="text-right">Kas tahun berikutnya</Table.Head>
                    <Table.Head>Karyawan</Table.Head>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {#each tutupBukuList as book}
                    <Table.Row>
                      <Table.Cell>
                        <p class="font-medium text-gray-900">{book.tahun}</p>
                        <p class="text-[11px] text-gray-400">{formatDate(toDate(book.tanggal_tutup))}</p>
                      </Table.Cell>
                      <Table.Cell class="text-right font-semibold {book.laba_bersih < 0 ? 'text-red-700' : 'text-gray-900'}">{rupiah(book.laba_bersih)}</Table.Cell>
                      <Table.Cell class="text-right text-red-700">{rupiah(book.pembagian_laba)}</Table.Cell>
                      <Table.Cell class="text-right text-teal-700">{rupiah(book.nilai_persediaan_total)}</Table.Cell>
                      <Table.Cell class="text-right text-blue-700">{rupiah(book.saldo_awal_tahun_berikutnya?.saldo_kas ?? book.saldo_kas_akhir)}</Table.Cell>
                      <Table.Cell class="text-sm text-gray-600">{book.pembagian_karyawan?.length ?? 0} orang</Table.Cell>
                    </Table.Row>
                  {/each}
                </Table.Body>
              </Table.Root>
            </div>
          {/if}
        </div>
      </div>
    </section>
  {:else}
    <section class="zq-card">
      <div class="flex items-center justify-between border-b border-gray-100 p-4">
        <div>
          <h2 class="text-base font-semibold">Tabungan Gudang</h2>
          <p class="mt-0.5 text-xs text-gray-400">Nilai utama memakai harga produksi. Nilai jual hanya estimasi potensi omzet.</p>
        </div>
        <div class="flex flex-wrap justify-end gap-5 text-right">
          <div>
            <p class="text-xs text-gray-400">Estimasi nilai produksi</p>
            <p class="font-bold text-teal-700">{rupiah(summary.gudangProduksi)}</p>
          </div>
          <div>
            <p class="text-xs text-gray-400">Estimasi nilai jual</p>
            <p class="font-bold text-gray-900">{rupiah(summary.gudangJual)}</p>
          </div>
          <div>
            <p class="text-xs text-gray-400">Nilai stok kain</p>
            <p class="font-bold text-cyan-700">{rupiah(summary.gudangKain)}</p>
          </div>
          <div>
            <p class="text-xs text-gray-400">Nilai stok hijab</p>
            <p class="font-bold text-[var(--zq-soga)]">{rupiah(summary.gudangHijab)}</p>
          </div>
        </div>
      </div>
      {#if inventoryRows.length === 0 && hijabInventoryRows.length === 0}
        <div class="py-16 text-center text-sm text-gray-400">Belum ada persediaan gudang.</div>
      {:else}
        {#if inventoryRows.length > 0}
          <Table.Root class="table-fixed">
          <Table.Header>
            <Table.Row class="bg-gray-50 hover:bg-gray-50">
              <Table.Head>Model</Table.Head>
              <Table.Head class="w-[12%] text-right">Stok</Table.Head>
              <Table.Head class="w-[18%] text-right">Nilai Produksi</Table.Head>
              <Table.Head class="w-[18%] text-right">Estimasi Jual</Table.Head>
              <Table.Head class="w-[16%] text-center">Kelengkapan Harga</Table.Head>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {#each inventoryRows as row}
              {@const isExpanded = expandedGudangModels.has(row.key)}
              <Table.Row
                class="cursor-pointer transition-colors hover:bg-gray-50"
                role="button"
                tabindex={0}
                onclick={() => toggleGudangModel(row.key)}
                onkeydown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    toggleGudangModel(row.key);
                  }
                }}
              >
                <Table.Cell class="font-medium text-gray-900">
                  <span class="inline-flex items-center gap-2 hover:text-teal-700">
                    <ChevronDownIcon class="h-4 w-4 transition-transform {isExpanded ? 'rotate-180' : ''}" />
                    {row.model}
                  </span>
                  {#if row.isShared}
                    <div class="ml-6 mt-1 text-[11px] font-normal text-gray-400">
                      Stok bersama:
                      {#if row.stockOwnerId}
                        <a
                          href={`/barang-jadi/${row.stockOwnerId}`}
                          class="text-teal-700 hover:underline"
                          onclick={(event) => event.stopPropagation()}
                        >{row.stockOwnerName}</a>
                      {:else}
                        {row.stockOwnerName}
                      {/if}
                    </div>
                  {/if}
                  {#if row.linkedModels.length > 0}
                    <div class="ml-6 mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-normal text-gray-400">
                      <span>Model penjualan terkait:</span>
                      {#each row.linkedModels as linked}
                        <a
                          href={`/barang-jadi/${linked.id}`}
                          class="text-teal-700 hover:underline"
                          onclick={(event) => event.stopPropagation()}
                        >{linked.name}</a>
                      {/each}
                    </div>
                  {/if}
                </Table.Cell>
                <Table.Cell class="text-right">{row.pcs.toLocaleString("id-ID")} pcs</Table.Cell>
                <Table.Cell class="text-right font-semibold text-teal-700">{rupiah(row.nilaiProduksi)}</Table.Cell>
                <Table.Cell class="text-right text-gray-700">{rupiah(row.nilaiJual)}</Table.Cell>
                <Table.Cell class="text-center">
                  <span class="rounded-full px-2.5 py-0.5 text-xs font-semibold {row.incompletePrice ? 'bg-yellow-100 text-yellow-700' : 'bg-green-100 text-green-700'}">
                    {row.incompletePrice ? "Belum lengkap" : "Lengkap"}
                  </span>
                </Table.Cell>
              </Table.Row>
              {#if isExpanded}
                <Table.Row class="bg-gray-50/70">
                  <Table.Cell colspan={5} class="p-0">
                    {@const colorGroups = groupInventoryDetails(row.details)}
                    <div class="space-y-3 px-5 py-3">
                      {#if colorGroups.length === 0}
                        <p class="text-sm text-gray-400">Belum ada stok fisik untuk model ini.</p>
                      {:else}
                        {#each colorGroups as colorGroup}
                          <div class="rounded-lg border border-gray-100 bg-white p-3">
                            <div class="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-2">
                              <div class="flex items-center gap-2 font-semibold text-gray-800">
                                {#if colorGroup.kodeHex}
                                  <span class="h-3 w-3 rounded-full border border-gray-300" style={`background-color: ${colorGroup.kodeHex}`}></span>
                                {/if}
                                <span>{colorGroup.warna}</span>
                              </div>
                              <span class="text-xs font-semibold text-gray-500">{colorGroup.pcs.toLocaleString("id-ID")} pcs</span>
                            </div>
                            <div class="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                              {#each colorGroup.details as detail}
                                <a
                                  href={`/barang-jadi/${row.stockOwnerId ?? row.key}`}
                                  class="block rounded-md border border-gray-100 px-3 py-2 text-xs transition hover:border-teal-200 hover:bg-teal-50/30"
                                  onclick={(event) => event.stopPropagation()}
                                >
                                  <div class="flex items-center justify-between font-semibold text-gray-800">
                                    <span>{detail.ukuran}</span>
                                    <span>{detail.stok.toLocaleString("id-ID")} pcs</span>
                                  </div>
                                  <p class="mt-1 text-teal-700">Produksi: {rupiah(detail.nilaiProduksi)}</p>
                                  <p class="text-gray-600">Jual: {rupiah(detail.nilaiJual)}</p>
                                  <p class="mt-1 text-[11px] text-gray-400">{rupiah(detail.hargaProduksi)} produksi/pcs / {rupiah(detail.hargaJual)} jual/pcs</p>
                                </a>
                              {/each}
                            </div>
                          </div>
                        {/each}
                      {/if}
                    </div>
                  </Table.Cell>
                </Table.Row>
              {/if}
            {/each}
          </Table.Body>
          </Table.Root>
        {/if}

        {#if hijabInventoryRows.length > 0}
          <div class="border-t border-gray-100">
            <div class="flex items-center justify-between px-4 py-4">
              <div>
                <h3 class="text-base font-semibold">Stok Hijab</h3>
                <p class="mt-0.5 text-xs text-gray-400">Persediaan hijab yang tersedia, terpisah dari stok barang jadi baju.</p>
              </div>
              <div class="text-right">
                <p class="text-xs text-gray-400">Total stok hijab</p>
                <p class="font-semibold text-[var(--zq-soga)]">{hijabInventoryRows.reduce((sum, row) => sum + row.pcs, 0).toLocaleString("id-ID")} pcs</p>
              </div>
            </div>
            <Table.Root class="table-fixed">
              <Table.Header>
                <Table.Row class="bg-gray-50 hover:bg-gray-50">
                  <Table.Head>Model Hijab</Table.Head>
                  <Table.Head>Warna</Table.Head>
                  <Table.Head class="w-[14%] text-right">Stok</Table.Head>
                  <Table.Head class="w-[18%] text-right">Nilai Persediaan</Table.Head>
                  <Table.Head class="w-[16%] text-center">Harga</Table.Head>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {#each hijabInventoryRows as row}
                  <Table.Row>
                    <Table.Cell class="font-medium text-gray-900">{row.model}</Table.Cell>
                    <Table.Cell>
                      <span class="inline-flex items-center gap-2">
                        {#if row.kodeHex}<span class="h-3 w-3 rounded-full border border-gray-300" style={`background-color: ${row.kodeHex}`}></span>{/if}
                        {row.warna}
                      </span>
                    </Table.Cell>
                    <Table.Cell class="text-right">{row.pcs.toLocaleString("id-ID")} pcs</Table.Cell>
                    <Table.Cell class="text-right font-semibold text-[var(--zq-soga)]">{rupiah(row.nilai)}</Table.Cell>
                    <Table.Cell class="text-center">
                      <span class="rounded-full px-2.5 py-0.5 text-xs font-semibold {row.harga > 0 ? 'bg-green-100 text-green-700' : 'bg-yellow-100 text-yellow-700'}">
                        {row.harga > 0 ? rupiah(row.harga) : "Belum diisi"}
                      </span>
                    </Table.Cell>
                  </Table.Row>
                {/each}
              </Table.Body>
            </Table.Root>
          </div>
        {/if}
      {/if}
    </section>
  {/if}
</div>
{/if}

<Dialog.Root bind:open={openKonfirmasiTutup}>
  <Dialog.Content class="max-w-md">
    <Dialog.Header>
      <Dialog.Title>Tutup buku {closingYear}?</Dialog.Title>
      <Dialog.Description>
        Transaksi, gaji, dan barang keluar sampai {closingDate?.toLocaleDateString("id-ID", { day: "numeric", month: "long", year: "numeric" })} akan terkunci. Tindakan ini tidak dapat dibatalkan.
      </Dialog.Description>
    </Dialog.Header>
    <Dialog.Footer>
      <Button variant="outline" onclick={() => (openKonfirmasiTutup = false)}>Batal</Button>
      <Button onclick={submitTutupBuku}>Ya, tutup buku</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<Dialog.Root bind:open={openForm}>
  <Dialog.Content class="max-w-lg">
    <Dialog.Header>
      <Dialog.Title>{editing ? "Edit Transaksi" : "Catat Transaksi"}</Dialog.Title>
      <Dialog.Description>
        Catat pemasukan non-penjualan atau pengeluaran operasional perusahaan.
      </Dialog.Description>
    </Dialog.Header>

    <div class="space-y-4">
      <div class="grid gap-3 sm:grid-cols-2">
        <div class="space-y-1.5">
          <label class="block text-sm font-medium text-gray-700">Tipe <span class="text-red-500">*</span></label>
          <Select.Root
            type="single"
            value={fTipe}
            onValueChange={(value) => {
              if (!value) return;
              fTipe = value as TipeTransaksiKeuangan;
              fKategori = fTipe === "pemasukan" ? "lainnya" : "operasional";
            }}
          >
            <Select.Trigger class="w-full">
              <span>{fTipe === "pemasukan" ? "Pemasukan" : "Pengeluaran"}</span>
            </Select.Trigger>
            <Select.Content preventScroll={false}>
              <Select.Item value="pemasukan">Pemasukan</Select.Item>
              <Select.Item value="pengeluaran">Pengeluaran</Select.Item>
            </Select.Content>
          </Select.Root>
        </div>

        <div class="space-y-1.5">
          <label class="block text-sm font-medium text-gray-700">Kategori <span class="text-red-500">*</span></label>
          <Select.Root
            type="single"
            value={fKategori}
            onValueChange={(value) => value && (fKategori = value as KategoriTransaksiKeuangan)}
          >
            <Select.Trigger class="w-full">
              <span>{kategoriOptions[fKategori as keyof typeof kategoriOptions]}</span>
            </Select.Trigger>
            <Select.Content preventScroll={false}>
              {#each Object.entries(kategoriOptions) as [value, label]}
                <Select.Item value={value}>{label}</Select.Item>
              {/each}
            </Select.Content>
          </Select.Root>
        </div>
      </div>

      <div class="grid gap-3 sm:grid-cols-2">
        <div class="space-y-1.5">
          <label for="tanggal-transaksi" class="block text-sm font-medium text-gray-700">Tanggal <span class="text-red-500">*</span></label>
          <input
            id="tanggal-transaksi"
            type="date"
            bind:value={fTanggal}
            class="h-9 w-full rounded-lg border border-gray-200 bg-white px-3 text-sm text-gray-700 focus:border-blue-400 focus:outline-none focus:ring-2 focus:ring-blue-100"
          />
        </div>
        <div class="space-y-1.5">
          <label for="nominal-transaksi" class="block text-sm font-medium text-gray-700">Nominal <span class="text-red-500">*</span></label>
          <Input id="nominal-transaksi" type="number" min="0" bind:value={fNominal} placeholder="0" />
        </div>
      </div>

      <div class="space-y-1.5">
        <label for="deskripsi-transaksi" class="block text-sm font-medium text-gray-700">Deskripsi <span class="text-red-500">*</span></label>
        <Input id="deskripsi-transaksi" bind:value={fDeskripsi} placeholder="cth: Bayar listrik workshop" />
      </div>

      <div class="grid gap-3 sm:grid-cols-2">
        <div class="space-y-1.5">
          <label class="block text-sm font-medium text-gray-700">Metode</label>
          <Select.Root type="single" value={fMetode} onValueChange={(value) => value && (fMetode = value as typeof fMetode)}>
            <Select.Trigger class="w-full">
              <span class="capitalize">{fMetode}</span>
            </Select.Trigger>
            <Select.Content preventScroll={false}>
              {#each METODE_PEMBAYARAN as metode}
                <Select.Item value={metode}>
                  <span class="capitalize">{metode}</span>
                </Select.Item>
              {/each}
            </Select.Content>
          </Select.Root>
        </div>
        <div class="space-y-1.5">
          <label for="referensi-transaksi" class="block text-sm font-medium text-gray-700">Referensi</label>
          <Input id="referensi-transaksi" bind:value={fReferensi} placeholder="No invoice / nota" />
        </div>
      </div>

      <div class="space-y-1.5">
        <label for="catatan-transaksi" class="block text-sm font-medium text-gray-700">Catatan</label>
        <textarea
          id="catatan-transaksi"
          rows="3"
          bind:value={fCatatan}
          placeholder="Catatan tambahan..."
          class="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-700 placeholder:text-gray-400 focus:border-blue-400 focus:outline-none focus:ring-2 focus:ring-blue-100"
        ></textarea>
      </div>
    </div>

    {#if errorMsg}
      <p class="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{errorMsg}</p>
    {/if}
    <Dialog.Footer class="gap-2">
      <Button variant="outline" onclick={() => (openForm = false)}>Batal</Button>
      <Button onclick={submitTransaksi} disabled={saving || !canSubmit}>
        {saving ? "Menyimpan..." : "Simpan Transaksi"}
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<Dialog.Root bind:open={openAsetForm}>
  <Dialog.Content class="max-w-2xl">
    <Dialog.Header>
      <Dialog.Title>{editingAset ? "Edit Aset" : "Tambah Aset Perusahaan"}</Dialog.Title>
      <Dialog.Description>
        Catat aset seperti komputer, mesin, peralatan, kendaraan, atau inventaris kantor.
      </Dialog.Description>
    </Dialog.Header>

    <div class="space-y-4">
      <div class="grid gap-3 sm:grid-cols-2">
        <div class="space-y-1.5">
          <label for="nama-aset" class="block text-sm font-medium text-gray-700">Nama aset <span class="text-red-500">*</span></label>
          <Input id="nama-aset" bind:value={aNama} placeholder="cth: Laptop admin gudang" />
        </div>
        <div class="space-y-1.5">
          <label class="block text-sm font-medium text-gray-700">Kategori <span class="text-red-500">*</span></label>
          <Select.Root type="single" value={aKategori} onValueChange={(value) => { if (!value) return; aKategori = value as KategoriAset; if (!editingAset) aMasaManfaat = String(DEFAULT_MASA_MANFAAT_BULAN[aKategori] ?? DEFAULT_MASA_MANFAAT_BULAN.lainnya); }}>
            <Select.Trigger class="w-full">
              <span>{KATEGORI_ASET[aKategori]}</span>
            </Select.Trigger>
            <Select.Content preventScroll={false}>
              {#each Object.entries(KATEGORI_ASET) as [value, label]}
                <Select.Item value={value}>{label}</Select.Item>
              {/each}
            </Select.Content>
          </Select.Root>
        </div>
      </div>

      <div class="grid gap-3 sm:grid-cols-3">
        <div class="space-y-1.5">
          <label for="tanggal-aset" class="block text-sm font-medium text-gray-700">Tanggal beli <span class="text-red-500">*</span></label>
          <input
            id="tanggal-aset"
            type="date"
            bind:value={aTanggal}
            class="h-9 w-full rounded-lg border border-gray-200 bg-white px-3 text-sm text-gray-700 focus:border-blue-400 focus:outline-none focus:ring-2 focus:ring-blue-100"
          />
        </div>
        <div class="space-y-1.5">
          <label for="jumlah-aset" class="block text-sm font-medium text-gray-700">Jumlah <span class="text-red-500">*</span></label>
          <Input id="jumlah-aset" type="number" min="1" bind:value={aJumlah} placeholder="1" />
        </div>
        <div class="space-y-1.5">
          <label for="harga-aset" class="block text-sm font-medium text-gray-700">Harga satuan <span class="text-red-500">*</span></label>
          <Input id="harga-aset" type="number" min="0" bind:value={aHargaSatuan} placeholder="0" />
        </div>
      </div>

      <div class="grid gap-3 sm:grid-cols-3">
        <div class="space-y-1.5">
          <label for="nilai-aset" class="block text-sm font-medium text-gray-700">Nilai buku bulan pertama</label>
          <div id="nilai-aset" class="flex h-9 items-center rounded-lg border border-gray-100 bg-gray-50 px-3 text-sm font-semibold text-gray-700">{rupiah(Math.max(0, aTotalHarga - aPenyusutanBulanan))}</div>
          <p class="mt-1 text-[11px] text-gray-400">Estimasi setelah 1 bulan.</p>
        </div>
        <div class="space-y-1.5">
          <label for="masa-manfaat-aset" class="block text-sm font-medium text-gray-700">Masa manfaat (bulan) <span class="text-red-500">*</span></label>
          <Input id="masa-manfaat-aset" type="number" min="1" bind:value={aMasaManfaat} placeholder="48" />
        </div>
        <div class="space-y-1.5">
          <label for="residu-aset" class="block text-sm font-medium text-gray-700">Nilai residu</label>
          <Input id="residu-aset" type="number" min="0" bind:value={aNilaiResidu} placeholder="0" />
        </div>
      </div>

      <div class="grid gap-3 sm:grid-cols-3">
        <div class="space-y-1.5">
          <label for="mulai-penyusutan-aset" class="block text-sm font-medium text-gray-700">Mulai penyusutan <span class="text-red-500">*</span></label>
          <input id="mulai-penyusutan-aset" type="date" bind:value={aTanggalMulaiPenyusutan} class="h-9 w-full rounded-lg border border-gray-200 bg-white px-3 text-sm text-gray-700 focus:border-blue-400 focus:outline-none focus:ring-2 focus:ring-blue-100" />
          <p class="mt-1 text-[11px] text-gray-400">Biasanya saat aset siap dipakai.</p>
        </div>
        <div class="space-y-1.5">
          <label class="block text-sm font-medium text-gray-700">Kondisi</label>
          <Select.Root type="single" value={aKondisi} onValueChange={(value) => value && (aKondisi = value as KondisiAset)}>
            <Select.Trigger class="w-full">
              <span>{KONDISI_ASET[aKondisi]}</span>
            </Select.Trigger>
            <Select.Content preventScroll={false}>
              {#each Object.entries(KONDISI_ASET) as [value, label]}
                <Select.Item value={value}>{label}</Select.Item>
              {/each}
            </Select.Content>
          </Select.Root>
        </div>
        <div class="space-y-1.5">
          <label class="block text-sm font-medium text-gray-700">Metode bayar</label>
          <Select.Root type="single" value={aMetode} onValueChange={(value) => value && (aMetode = value as typeof aMetode)}>
            <Select.Trigger class="w-full">
              <span class="capitalize">{aMetode}</span>
            </Select.Trigger>
            <Select.Content preventScroll={false}>
              {#each METODE_PEMBAYARAN as metode}
                <Select.Item value={metode}><span class="capitalize">{metode}</span></Select.Item>
              {/each}
            </Select.Content>
          </Select.Root>
        </div>
      </div>

      <div class="rounded-lg border border-blue-100 bg-blue-50 px-3 py-2 text-xs text-blue-900">
        Penyusutan garis lurus: {rupiah(aPenyusutanBulanan)} per bulan. Tidak mengurangi kas lagi; hanya dicatat sebagai beban sesuai masa manfaat aset.
      </div>

      <div class="grid gap-3 sm:grid-cols-3">
        <div class="space-y-1.5">
          <label for="lokasi-aset" class="block text-sm font-medium text-gray-700">Lokasi</label>
          <Input id="lokasi-aset" bind:value={aLokasi} placeholder="Workshop / gudang" />
        </div>
        <div class="space-y-1.5">
          <label for="supplier-aset" class="block text-sm font-medium text-gray-700">Supplier</label>
          <Input id="supplier-aset" bind:value={aSupplier} placeholder="Nama toko/vendor" />
        </div>
        <div class="space-y-1.5">
          <label for="invoice-aset" class="block text-sm font-medium text-gray-700">No invoice</label>
          <Input id="invoice-aset" bind:value={aInvoice} placeholder="Opsional" />
        </div>
      </div>

      <div class="space-y-1.5">
        <label for="catatan-aset" class="block text-sm font-medium text-gray-700">Catatan</label>
        <textarea
          id="catatan-aset"
          rows="3"
          bind:value={aCatatan}
          placeholder="Garansi, spesifikasi, atau catatan aset..."
          class="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-700 placeholder:text-gray-400 focus:border-blue-400 focus:outline-none focus:ring-2 focus:ring-blue-100"
        ></textarea>
      </div>

      {#if !editingAset}
        <label class="flex items-start gap-3 rounded-lg border border-blue-100 bg-blue-50 p-3 text-sm text-blue-900">
          <input type="checkbox" bind:checked={aCatatPengeluaran} class="mt-0.5 h-4 w-4 rounded border-blue-300" />
          <span>
            Catat pembelian ini juga sebagai pengeluaran kas kategori aset.
            <span class="block text-xs text-blue-700">Matikan jika aset lama hanya sedang dimigrasikan ke sistem.</span>
          </span>
        </label>
      {/if}
    </div>

    {#if errorMsg}
      <p class="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{errorMsg}</p>
    {/if}
    <Dialog.Footer class="gap-2">
      <Button variant="outline" onclick={() => (openAsetForm = false)}>Batal</Button>
      <Button onclick={submitAset} disabled={saving || !canSubmitAset}>
        {saving ? "Menyimpan..." : "Simpan Aset"}
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
