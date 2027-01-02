<script lang="ts">
  import { tanggalLokal } from "$lib/utils";
  import { afterNavigate } from "$app/navigation";
  import { onMount } from "svelte";
  import { currentUser } from "$lib/stores/auth.store";
  import {
    addMasterKain,
  } from "$lib/firebase/master-kain";
  import {
    addStokKain,
    restockKain,
    updateStokKain,
    kurangiStokManual,
    koreksiRestock,
    bisaDikoreksi,
    periksaRestock,
    deleteStokKain,
    getRiwayatStokKainPage,
  } from "$lib/firebase/stok-kain";
  import type { FirestoreCursor } from "$lib/firebase/pagination";
  import { getBatchListByDateRange } from "$lib/firebase/batch-produksi";
  import { stokKainCache, warnaCache, masterKainCache, kasTransaksiCache } from "$lib/stores/data-cache.svelte";
  import type { StokKain, Warna, MasterKain, BatchProduksi, RiwayatStokKain } from "$lib/types";
  import * as Dialog from "$lib/components/ui/dialog";
  import { Button } from "$lib/components/ui/button";
  import { Input } from "$lib/components/ui/input";
  import * as Select from "$lib/components/ui/select/index.js";
  import StatCard from "$lib/components/StatCard.svelte";
  import LayersIcon from "@lucide/svelte/icons/layers";
  import BoxIcon from "@lucide/svelte/icons/box";
  import AlertTriangleIcon from "@lucide/svelte/icons/alert-triangle";

  // ── State ──────────────────────────────────────────────────────────
  let stokList = $state<StokKain[]>([]);
  let warnaList = $state<Warna[]>([]);
  let masterKainList = $state<MasterKain[]>([]);
  let loading = $state(true);
  let saving = $state(false);
  let errorMsg = $state<string | null>(null);
  let successMsg = $state<string | null>(null);
  let searchQuery = $state("");
  let sortBy = $state<"nama" | "tersedia_asc" | "tersedia_desc">(
    "tersedia_asc",
  );
  let refreshInProgress = false;

  // Dialog state
  let openTambah = $state(false);
  let openMasterKain = $state(false);
  let openRestock = $state(false);
  // Peringatan salah ketik. Terisi = tombol simpan berubah menjadi konfirmasi.
  let tPeringatan = $state<string[]>([]);
  let rPeringatan = $state<string[]>([]);
  let openKurangi = $state(false);
  let openEdit = $state(false);
  let selectedKain = $state<StokKain | null>(null);
  let kurangiKain = $state<StokKain | null>(null);
  let editingKain = $state<StokKain | null>(null);

  // Collapse state: set of expanded jenis kain names
  let expandedTypes = $state<Set<string>>(new Set());

  // History state
  let openRiwayat = $state(false);
  let riwayatKain = $state<StokKain | null>(null);
  let riwayatList = $state<RiwayatStokKain[]>([]);
  let riwayatLoading = $state(false);
  let riwayatPageLoading = $state(false);
  let riwayatPage = $state(1);
  let riwayatHasNext = $state(false);
  let riwayatCursor = $state<FirestoreCursor>(null);
  let riwayatPageCache = $state<RiwayatStokKain[][]>([]);
  let riwayatCursors = $state<FirestoreCursor[]>([null]);

  async function bukaRiwayat(kain: StokKain) {
    riwayatKain = kain;
    riwayatList = [];
    openRiwayat = true;
    riwayatLoading = true;
    try {
      const firstPage = await getRiwayatStokKainPage(kain.id, null, 10);
      riwayatList = firstPage.items;
      riwayatPage = 1;
      riwayatCursor = firstPage.cursor;
      riwayatHasNext = firstPage.hasNext;
      riwayatPageCache = [firstPage.items];
      riwayatCursors = [null, firstPage.cursor];
    } catch {
      riwayatList = [];
    } finally {
      riwayatLoading = false;
    }
  }

  function formatTanggal(ts: import("firebase/firestore").Timestamp | undefined): string {
    if (!ts) return "—";
    const d = ts.toDate();
    return d.toLocaleDateString("id-ID", {
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  function formatTanggalBeli(value?: string): string {
    if (!value) return "-";
    const d = new Date(`${value}T00:00:00`);
    if (Number.isNaN(d.getTime())) return value;
    return d.toLocaleDateString("id-ID", {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  }

  // Form: tambah kain
  let fMasterKainId = $state("");
  let fWarnaId = $state("");
  let fSatuan = $state<"yard" | "kg">("yard");
  let fStok = $state<number | "">("");
  let fHargaPerUnit = $state<number | "">("");
  let fCatatPembelian = $state(false);
  let fCatatan = $state("");
  let mNamaKain = $state("");

  // Form: restock
  let rJumlah = $state<number | "">("");
  let rCatatan = $state("");
  let rTanggalBeli = $state("");
  let rSupplier = $state("");
  let rHargaPerUnit = $state<number | "">("");
  let rCatatPembelian = $state(true);

  // Form: kurangi stok
  let kJumlah = $state<number | "">("");
  let kCatatan = $state("");

  // Form: koreksi restock
  let openKoreksi = $state(false);
  let koreksiItem = $state<RiwayatStokKain | null>(null);
  let koJumlah = $state<number | "">("");
  let koHarga = $state<number | "">("");

  // Form: edit kain
  let eNama = $state("");
  let eWarnaId = $state("");
  let eCatatan = $state("");
  let eKonfirmasiHapus = $state(false);
  let deleting = $state(false);

  // ── Analytics State ────────────────────────────────────────────────
  function toDateStr(d: Date): string {
    return tanggalLokal(d);
  }

  const _now = new Date();
  let analyticsFromStr = $state(
    toDateStr(new Date(_now.getFullYear(), _now.getMonth(), 1)),
  );
  let analyticsToStr = $state(
    toDateStr(new Date(_now.getFullYear(), _now.getMonth() + 1, 0)),
  );
  let analyticsLoading = $state(false);
  let analyticsBatches = $state<BatchProduksi[]>([]);
  let analyticsOpen = $state(false);
  let showAllUsage = $state(false);

  const CHART_COLORS = [
    "rgba(59,130,246,0.75)",
    "rgba(16,185,129,0.75)",
    "rgba(245,158,11,0.75)",
    "rgba(239,68,68,0.75)",
    "rgba(168,85,247,0.75)",
    "rgba(236,72,153,0.75)",
    "rgba(14,165,233,0.75)",
    "rgba(249,115,22,0.75)",
    "rgba(20,184,166,0.75)",
    "rgba(99,102,241,0.75)",
  ];

  type KainUsageEntry = {
    nama: string;
    satuan: string;
    total: number;
    models: Array<{ model_id: string; nama: string; total: number }>;
  };

  // Status yang menandakan kain sudah benar-benar dipotong
  const STATUSES_KAIN_DIPOTONG = new Set([
    "CUTTING_DONE", "JAHIT_IN_PROGRESS", "JAHIT_DONE",
    "STEAM_IN_PROGRESS", "STEAM_DONE", "COMPLETED",
  ]);

  let kainUsageData = $derived.by((): Array<[string, KainUsageEntry]> => {
    const map = new Map<string, KainUsageEntry>();
    const existingKainIds = new Set(stokList.map((kain) => kain.id));
    for (const batch of analyticsBatches) {
      if (batch.dari_potongan) continue;
      if (!STATUSES_KAIN_DIPOTONG.has(batch.status)) continue; // kain belum dipotong
      for (const k of batch.kain_digunakan) {
        if (!existingKainIds.has(k.kain_id)) continue;
        if (!map.has(k.kain_id)) {
          map.set(k.kain_id, {
            nama: k.nama_kain,
            satuan: k.satuan,
            total: 0,
            models: [],
          });
        }
        const entry = map.get(k.kain_id)!;
        entry.total = parseFloat((entry.total + k.jumlah_dipakai).toFixed(2));
        const m = entry.models.find((x) => x.model_id === batch.model_id);
        if (m) {
          m.total = parseFloat((m.total + k.jumlah_dipakai).toFixed(2));
        } else {
          entry.models.push({
            model_id: batch.model_id,
            nama: batch.nama_model,
            total: k.jumlah_dipakai,
          });
        }
      }
    }
    for (const [, entry] of map) {
      entry.models.sort((a, b) => b.total - a.total);
    }
    return [...map.entries()].sort((a, b) => b[1].total - a[1].total);
  });

  function kainColor(kainId: string, index: number): string {
    return stokList.find((kain) => kain.id === kainId)?.kode_hex_warna ?? CHART_COLORS[index % CHART_COLORS.length];
  }

  async function loadAnalytics() {
    if (!analyticsFromStr || !analyticsToStr) return;
    analyticsLoading = true;
    try {
      const from = new Date(analyticsFromStr + "T00:00:00");
      const to = new Date(analyticsToStr + "T23:59:59");
      analyticsBatches = await getBatchListByDateRange(from, to);
    } catch {
      analyticsBatches = [];
    } finally {
      analyticsLoading = false;
    }
  }

  // ── Group kain by jenis ────────────────────────────────────────────
  type GroupedKain = {
    nama_kain: string;
    items: StokKain[];
    totalTersedia: number;
    satuan: string;
    worstStatus: "Kritis" | "Perhatian" | "Aman";
  };

  let groupedList = $derived.by((): GroupedKain[] => {
    const map = new Map<string, GroupedKain>();
    for (const kain of filteredList) {
      const key = kain.nama_kain;
      if (!map.has(key)) {
        map.set(key, {
          nama_kain: key,
          items: [],
          totalTersedia: 0,
          satuan: kain.satuan,
          worstStatus: "Aman",
        });
      }
      const g = map.get(key)!;
      g.items.push(kain);
      g.totalTersedia += kain.stok_tersedia;
      if (kain.stok_tersedia < 100) {
        g.worstStatus = "Kritis";
      } else if (kain.stok_tersedia < 250 && g.worstStatus !== "Kritis") {
        g.worstStatus = "Perhatian";
      }
    }
    return [...map.values()];
  });

  // Stats per group (for display)
  function groupStatus(status: "Kritis" | "Perhatian" | "Aman") {
    if (status === "Kritis") return { label: "Kritis", cls: "bg-red-100 text-red-700", bar: "bg-red-400" };
    if (status === "Perhatian") return { label: "Perhatian", cls: "bg-amber-100 text-amber-700", bar: "bg-amber-400" };
    return { label: "Aman", cls: "bg-green-100 text-green-700", bar: "bg-blue-400" };
  }

  function toggleGroup(namaKain: string) {
    const next = new Set(expandedTypes);
    if (next.has(namaKain)) {
      next.delete(namaKain);
    } else {
      next.add(namaKain);
    }
    expandedTypes = next;
  }

  // ── Derived ────────────────────────────────────────────────────────
  let totalYard = $derived(
    stokList
      .filter((k) => k.satuan === "yard")
      .reduce((s, k) => s + k.stok_tersedia, 0),
  );
  let totalKg = $derived(
    stokList
      .filter((k) => k.satuan === "kg")
      .reduce((s, k) => s + k.stok_tersedia, 0),
  );
  let totalJenis = $derived(stokList.length);
  let kritisCount = $derived(
    stokList.filter((k) => k.stok_tersedia < 100).length,
  );

  let filteredList = $derived.by(() => {
    let list = stokList.filter(
      (k) =>
        !searchQuery ||
        k.nama_kain.toLowerCase().includes(searchQuery.toLowerCase()) ||
        (k.nama_warna ?? "").toLowerCase().includes(searchQuery.toLowerCase()),
    );
    if (sortBy === "nama")
      list = [...list].sort((a, b) => a.nama_kain.localeCompare(b.nama_kain));
    if (sortBy === "tersedia_asc")
      list = [...list].sort((a, b) => a.stok_tersedia - b.stok_tersedia);
    if (sortBy === "tersedia_desc")
      list = [...list].sort((a, b) => b.stok_tersedia - a.stok_tersedia);
    return list;
  });

  // ── Helpers ────────────────────────────────────────────────────────
  function statusKain(tersedia: number) {
    if (tersedia < 100)
      return {
        label: "Kritis",
        cls: "bg-red-100 text-red-700",
        bar: "bg-red-400",
      };
    if (tersedia < 250)
      return {
        label: "Perhatian",
        cls: "bg-amber-100 text-amber-700",
        bar: "bg-amber-400",
      };
    return {
      label: "Aman",
      cls: "bg-green-100 text-green-700",
      bar: "bg-blue-400",
    };
  }

  function formatRupiah(value?: number | null) {
    if (value == null || value <= 0) return "-";
    return new Intl.NumberFormat("id-ID", {
      style: "currency",
      currency: "IDR",
      maximumFractionDigits: 0,
    }).format(value);
  }

  function showSuccess(msg: string) {
    successMsg = msg;
    setTimeout(() => (successMsg = null), 3000);
  }

  function showError(msg: string) {
    errorMsg = msg;
    setTimeout(() => (errorMsg = null), 4000);
  }

  // ── Data ────────────────────────────────────────────────────────────
  async function load(force = false) {
    loading = true;
    errorMsg = null;
    try {
      const [stok, warna, masterKain] = await Promise.all([
        stokKainCache.get(force),
        warnaCache.get(force),
        masterKainCache.get(force),
      ]);
      stokList = stok;
      warnaList = warna;
      masterKainList = masterKain;
    } catch {
      showError("Gagal memuat data. Periksa koneksi Firebase.");
    } finally {
      loading = false;
    }
  }

  async function nextRiwayatPage() {
    if (!riwayatKain || riwayatPageLoading || !riwayatHasNext) return;
    riwayatPageLoading = true;
    try {
      const result = await getRiwayatStokKainPage(
        riwayatKain.id,
        riwayatCursors[riwayatPage] ?? riwayatCursor,
        10,
      );
      riwayatList = result.items;
      riwayatPageCache[riwayatPage] = result.items;
      riwayatPageCache = [...riwayatPageCache];
      riwayatCursors[riwayatPage + 1] = result.cursor;
      riwayatCursors = [...riwayatCursors];
      riwayatCursor = result.cursor;
      riwayatHasNext = result.hasNext;
      riwayatPage += 1;
    } finally {
      riwayatPageLoading = false;
    }
  }

  function previousRiwayatPage() {
    if (riwayatPage <= 1 || riwayatPageLoading) return;
    riwayatPage -= 1;
    riwayatList = riwayatPageCache[riwayatPage - 1] ?? riwayatList;
    riwayatHasNext = true;
  }

  function setSearch(value: string) {
    searchQuery = value;
  }

  function setSort(value: "nama" | "tersedia_asc" | "tersedia_desc") {
    sortBy = value;
  }

  function getSelectedWarna(warnaId: string) {
    return warnaList.find((w) => w.id === warnaId) ?? null;
  }

  function getSelectedMasterKain(masterKainId: string) {
    return masterKainList.find((k) => k.id === masterKainId) ?? null;
  }

  async function refreshFormMasters() {
    try {
      [warnaList, masterKainList] = await Promise.all([
        warnaCache.get(true),
        masterKainCache.get(true),
      ]);
    } catch {
      showError("Gagal memuat master kain atau warna.");
    }
  }

  // ── Actions ─────────────────────────────────────────────────────────
  // Kain sejenis biasanya seharga, jadi dipakai sebagai pembanding bila kartunya belum punya harga.
  function hargaSejenis(namaKain: string) {
    return stokList.find((k) => k.nama_kain === namaKain && (k.harga_per_unit ?? 0) > 0)?.harga_per_unit;
  }

  async function submitTambah() {
    const selectedMasterKain = getSelectedMasterKain(fMasterKainId);
    const stokAwal = Number(fStok);
    const hargaPerUnit = Number(fHargaPerUnit);
    if (
      !selectedMasterKain ||
      fStok === "" ||
      stokAwal <= 0 ||
      fHargaPerUnit === "" ||
      hargaPerUnit <= 0
    )
      return;
    if (tPeringatan.length === 0) {
      tPeringatan = periksaRestock(stokAwal, hargaPerUnit, hargaSejenis(selectedMasterKain.nama_kain), []);
      if (tPeringatan.length > 0) return;
    }
    saving = true;
    try {
      const selectedWarna = getSelectedWarna(fWarnaId);
      await addStokKain({
        master_kain_id: selectedMasterKain.id,
        nama_kain: selectedMasterKain.nama_kain,
        ...(selectedWarna
          ? {
              warna_id: selectedWarna.id,
              nama_warna: selectedWarna.nama_warna,
              kode_hex_warna: selectedWarna.kode_hex,
            }
          : {}),
        satuan: fSatuan,
        harga_per_unit: hargaPerUnit,
        stok_tersedia: stokAwal,
        ...(fCatatan.trim() ? { catatan: fCatatan.trim() } : {}),
      }, fCatatPembelian ? {
        pembelianKeuangan: {
          tanggal: new Date(),
          nominal: stokAwal * hargaPerUnit,
          deskripsi: `Pembelian bahan baku: ${selectedMasterKain.nama_kain}${selectedWarna ? ` - ${selectedWarna.nama_warna}` : ""}`,
          catatan: fCatatan.trim() || undefined,
          dibuat_oleh_uid: $currentUser?.uid,
          dibuat_oleh_nama: $currentUser?.name || $currentUser?.email,
        },
      } : undefined);
      stokKainCache.invalidate();
      kasTransaksiCache.invalidate();
      const namaKain = selectedMasterKain.nama_kain;
      await load(true);
      openTambah = false;
      fMasterKainId = "";
      fWarnaId = "";
      fSatuan = "yard";
      fStok = "";
      fHargaPerUnit = "";
      fCatatPembelian = false;
      fCatatan = "";
      showSuccess(`Kain "${namaKain}" berhasil ditambahkan.`);
    } catch (e: unknown) {
      showError(e instanceof Error ? e.message : "Gagal menyimpan data kain.");
    } finally {
      saving = false;
    }
  }

  async function submitRestock() {
    if (!selectedKain || rJumlah === "" || Number(rJumlah) <= 0) return;
    saving = true;
    try {
      const jumlah = Number(rJumlah);
      const hargaPerUnit = rHargaPerUnit !== "" ? Number(rHargaPerUnit) : (selectedKain.harga_per_unit ?? 0);
      const tanggalBeli = rTanggalBeli ? new Date(`${rTanggalBeli}T00:00:00`) : new Date();
      if (rPeringatan.length === 0) {
        const { items } = await getRiwayatStokKainPage(selectedKain.id, null, 20);
        rPeringatan = periksaRestock(
          jumlah,
          Number(rHargaPerUnit) || 0,
          selectedKain.harga_per_unit || hargaSejenis(selectedKain.nama_kain),
          items,
        );
        if (rPeringatan.length > 0) return;
      }
      await restockKain(selectedKain.id, Number(rJumlah), {
        catatan: rCatatan.trim() || undefined,
        tanggal_beli: rTanggalBeli || undefined,
        supplier: rSupplier.trim() || undefined,
        harga_per_unit: rHargaPerUnit !== "" ? Number(rHargaPerUnit) : undefined,
        ...(rCatatPembelian && hargaPerUnit > 0
          ? {
              pembelianKeuangan: {
                tanggal: tanggalBeli,
                nominal: jumlah * hargaPerUnit,
                deskripsi: `Restock bahan baku: ${selectedKain.nama_kain}${selectedKain.nama_warna ? ` - ${selectedKain.nama_warna}` : ""}`,
                catatan: [rSupplier.trim() ? `Supplier: ${rSupplier.trim()}` : "", rCatatan.trim()].filter(Boolean).join(" - ") || undefined,
                dibuat_oleh_uid: $currentUser?.uid,
                dibuat_oleh_nama: $currentUser?.name || $currentUser?.email,
              },
            }
          : {}),
      });
      stokKainCache.invalidate();
      kasTransaksiCache.invalidate();
      const nama = selectedKain.nama_kain;
      const satuan = selectedKain.satuan;
      await load(true);
      openRestock = false;
      selectedKain = null;
      rJumlah = "";
      rCatatan = "";
      rTanggalBeli = "";
      rSupplier = "";
      rHargaPerUnit = "";
      showSuccess(`Restock ${nama} sebesar ${jumlah} ${satuan} berhasil.`);
    } catch (e: unknown) {
      showError(e instanceof Error ? e.message : "Gagal melakukan restock.");
    } finally {
      saving = false;
    }
  }

  function bukaTambah() {
    fMasterKainId = "";
    fWarnaId = "";
    fSatuan = "yard";
    fStok = "";
    fHargaPerUnit = "";
    fCatatan = "";
    tPeringatan = [];
    openTambah = true;
    void refreshFormMasters();
  }

  function bukaMasterKain() {
    mNamaKain = "";
    openMasterKain = true;
    void refreshFormMasters();
  }

  async function submitMasterKain() {
    const namaKain = mNamaKain.trim();
    if (!namaKain) return;
    saving = true;
    try {
      const id = await addMasterKain({ nama_kain: namaKain });
      masterKainList = await masterKainCache.get(true);
      fMasterKainId = id;
      mNamaKain = "";
      openMasterKain = false;
      showSuccess(`Jenis kain "${namaKain}" berhasil ditambahkan.`);
    } catch (e: unknown) {
      showError(e instanceof Error ? e.message : "Gagal menambahkan master kain.");
    } finally {
      saving = false;
    }
  }

  function bukaRestock(kain: StokKain) {
    selectedKain = kain;
    rJumlah = "";
    rCatatan = "";
    rTanggalBeli = tanggalLokal();
    rSupplier = "";
    rHargaPerUnit = "";
    rCatatPembelian = true;
    rPeringatan = [];
    openRestock = true;
  }

  function bukaKurangi(kain: StokKain) {
    kurangiKain = kain;
    kJumlah = "";
    kCatatan = "";
    openKurangi = true;
  }

  async function submitKurangi() {
    if (!kurangiKain || kJumlah === "" || Number(kJumlah) <= 0) return;
    saving = true;
    try {
      await kurangiStokManual(kurangiKain.id, Number(kJumlah), kCatatan.trim() || undefined);
      stokKainCache.invalidate();
      const nama = kurangiKain.nama_kain;
      const satuan = kurangiKain.satuan;
      const jumlah = Number(kJumlah);
      await load(true);
      openKurangi = false;
      kurangiKain = null;
      kJumlah = "";
      kCatatan = "";
      showSuccess(`Stok ${nama} dikurangi ${jumlah} ${satuan}.`);
    } catch (e: unknown) {
      showError(e instanceof Error ? e.message : "Gagal mengurangi stok.");
    } finally {
      saving = false;
    }
  }

  function bukaKoreksi(item: RiwayatStokKain) {
    koreksiItem = item;
    koJumlah = item.jumlah_dikoreksi ?? item.jumlah;
    koHarga = item.harga_per_unit ?? "";
    openRiwayat = false;
    openKoreksi = true;
  }

  async function submitKoreksi() {
    if (!riwayatKain || !koreksiItem || koJumlah === "" || koJumlah == null) return;
    saving = true;
    try {
      await koreksiRestock(riwayatKain.id, koreksiItem, {
        jumlah: Number(koJumlah),
        harga_per_unit: Number(koHarga) || 0,
      });
      stokKainCache.invalidate();
      kasTransaksiCache.invalidate();
      await load(true);
      openKoreksi = false;
      koreksiItem = null;
      showSuccess(`Restock ${riwayatKain.nama_kain} berhasil dikoreksi.`);
    } catch (e: unknown) {
      showError(e instanceof Error ? e.message : "Gagal mengoreksi restock.");
    } finally {
      saving = false;
    }
  }

  function bukaEdit(kain: StokKain) {
    editingKain = kain;
    eNama = kain.nama_kain;
    eWarnaId = kain.warna_id ?? "";
    eCatatan = kain.catatan ?? "";
    eKonfirmasiHapus = false;
    openEdit = true;
  }

  async function submitHapusKain() {
    if (!editingKain) return;
    deleting = true;
    try {
      await deleteStokKain(editingKain.id);
      stokKainCache.invalidate();
      kasTransaksiCache.invalidate();
      await load(true);
      openEdit = false;
      editingKain = null;
      eKonfirmasiHapus = false;
      showSuccess(`Kain "${eNama}" berhasil dihapus.`);
      eNama = "";
      eWarnaId = "";
      eCatatan = "";
    } catch (e: any) {
      showError(e?.message ?? "Gagal menghapus kain.");
    } finally {
      deleting = false;
    }
  }

  async function submitEdit() {
    if (!editingKain || !eNama.trim()) return;
    saving = true;
    try {
      const selectedWarna = getSelectedWarna(eWarnaId);
      await updateStokKain(editingKain.id, {
        nama_kain: eNama.trim(),
        catatan: eCatatan.trim() || undefined,
        warna: selectedWarna,
      });
      stokKainCache.invalidate();
      kasTransaksiCache.invalidate();
      const nama = eNama.trim();
      await load(true);
      openEdit = false;
      editingKain = null;
      eNama = "";
      eWarnaId = "";
      eCatatan = "";
      showSuccess(`Kain "${nama}" berhasil diperbarui.`);
    } catch (e: unknown) {
      showError(e instanceof Error ? e.message : "Gagal menyimpan perubahan kain.");
    } finally {
      saving = false;
    }
  }

  async function toggleAnalytics() {
    analyticsOpen = !analyticsOpen;
    if (analyticsOpen && analyticsBatches.length === 0) await loadAnalytics();
  }

  async function refreshPage() {
    if (refreshInProgress) return;
    refreshInProgress = true;
    try {
      await load();
    } finally {
      refreshInProgress = false;
    }
  }

  // Auth guard can delay component mount until after the initial navigation.
  onMount(() => { void refreshPage(); });
  afterNavigate(() => { void refreshPage(); });
</script>

<!-- ── Toast Notification ──────────────────────────────────────── -->
{#if successMsg}
  <div
    class="fixed right-5 top-5 z-[9999] flex items-center gap-2 rounded-xl border border-green-200 bg-green-50 px-4 py-3 shadow-lg"
  >
    <svg
      class="h-4 w-4 shrink-0 text-green-600"
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      viewBox="0 0 24 24"
      stroke-width="2"
      stroke="currentColor"
    >
      <path
        stroke-linecap="round"
        stroke-linejoin="round"
        d="m4.5 12.75 6 6 9-13.5"
      />
    </svg>
    <p class="text-sm text-green-800">{successMsg}</p>
  </div>
{/if}
{#if errorMsg}
  <div
    class="fixed right-5 top-5 z-[9999] flex max-w-sm items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 shadow-lg"
  >
    <svg
      class="mt-0.5 h-4 w-4 shrink-0 text-red-500"
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      viewBox="0 0 24 24"
      stroke-width="2"
      stroke="currentColor"
    >
      <path
        stroke-linecap="round"
        stroke-linejoin="round"
        d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.007v.008H12v-.008Z"
      />
    </svg>
    <p class="text-sm text-red-800">{errorMsg}</p>
  </div>
{/if}

<!-- ── Header ──────────────────────────────────────────────────── -->
<div class="mb-5 flex flex-wrap items-start justify-between gap-4">
  <div>
    <h1 class="text-xl font-semibold text-gray-900">Stok Kain</h1>
    <p class="mt-0.5 text-sm text-gray-500">
      Kelola inventaris kain untuk produksi
    </p>
  </div>
  <div class="flex flex-wrap gap-2">
    <Button variant="outline" onclick={bukaMasterKain}>
      Master Kain
    </Button>
    <Button onclick={bukaTambah}>
      <svg
        xmlns="http://www.w3.org/2000/svg"
        fill="none"
        viewBox="0 0 24 24"
        stroke-width="2.5"
        stroke="currentColor"
      >
        <path
          stroke-linecap="round"
          stroke-linejoin="round"
          d="M12 4.5v15m7.5-7.5h-15"
        />
      </svg>
      Tambah Kain
    </Button>
  </div>
</div>

<!-- ── Stats Row ──────────────────────────────────────────────── -->
<div class="mb-5 grid grid-cols-2 gap-4 lg:grid-cols-4">
  <StatCard
    title="Total Jenis"
    value={groupedList.length}
    icon={LayersIcon}
    footerSubtext="jenis kain terdaftar"
  />
  <StatCard
    title="Total Yard"
    value={totalYard.toLocaleString("id-ID")}
    icon={BoxIcon}
    footerSubtext="yard tersedia"
  />
  <StatCard
    title="Total Kg"
    value={totalKg.toLocaleString("id-ID")}
    icon={BoxIcon}
    footerSubtext="kg tersedia"
  />
  <StatCard
    title="Kain Kritis"
    value={kritisCount}
    icon={AlertTriangleIcon}
    footerSubtext="di bawah ambang batas"
    class={kritisCount > 0 ? "border-red-200 bg-red-50" : ""}
    valueClass={kritisCount > 0 ? "text-red-700" : ""}
  />
</div>

<!-- ── Pemakaian Kain (ringkas, dibuka bila perlu) ───────────── -->
{#if stokList.length > 0}
<div class="mb-5 overflow-hidden rounded-xl border border-gray-100 bg-white shadow-sm">
  <div class="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
    <div>
      <h2 class="text-sm font-semibold text-gray-800">Pemakaian Kain</h2>
      <p class="text-xs text-gray-500">Kain apa yang paling banyak dipakai untuk order produksi.</p>
    </div>
    <Button size="sm" variant="outline" onclick={toggleAnalytics}>
      {analyticsOpen ? "Tutup" : "Lihat pemakaian"}
    </Button>
  </div>

  {#if analyticsOpen}
    <div class="border-t border-gray-100 px-5 py-4">
      <div class="mb-4 flex flex-wrap items-center gap-2">
        <input type="date" bind:value={analyticsFromStr} class="rounded-lg border border-gray-200 px-3 py-1.5 text-sm text-gray-700 focus:outline-none" />
        <span class="text-xs text-gray-500">s/d</span>
        <input type="date" bind:value={analyticsToStr} class="rounded-lg border border-gray-200 px-3 py-1.5 text-sm text-gray-700 focus:outline-none" />
        <Button size="sm" onclick={loadAnalytics} disabled={analyticsLoading}>
          {analyticsLoading ? "Memuat..." : "Tampilkan"}
        </Button>
      </div>

      {#if analyticsLoading}
        <p class="py-6 text-center text-sm text-gray-500">Memuat data pemakaian...</p>
      {:else if kainUsageData.length === 0}
        <p class="py-6 text-center text-sm text-gray-500">Tidak ada pemakaian kain pada periode ini.</p>
      {:else}
        {@const tampil = showAllUsage ? kainUsageData : kainUsageData.slice(0, 5)}
        {@const maks = kainUsageData[0][1].total || 1}
        <ul class="space-y-3">
          {#each tampil as [kainId, usage], i}
            <li>
              <details class="group">
                <summary class="cursor-pointer list-none">
                  <div class="mb-1 flex items-center justify-between gap-3 text-sm">
                    <span class="flex min-w-0 items-center gap-2">
                      <span class="inline-block h-3 w-3 shrink-0 rounded-full border border-gray-200" style="background-color: {kainColor(kainId, i)}"></span>
                      <span class="truncate font-medium text-gray-800">{usage.nama}</span>
                    </span>
                    <span class="shrink-0 font-semibold text-gray-800">
                      {usage.total.toLocaleString("id-ID")} <span class="font-normal text-gray-500">{usage.satuan}</span>
                    </span>
                  </div>
                  <div class="h-1.5 w-full overflow-hidden rounded-full bg-gray-100">
                    <div class="h-full rounded-full" style="width: {Math.max(2, Math.round((usage.total / maks) * 100))}%; background-color: {kainColor(kainId, i)}"></div>
                  </div>
                </summary>
                {#if usage.models.length > 0}
                  <ul class="mt-2 space-y-1 pl-5 text-xs text-gray-600">
                    {#each usage.models.slice(0, 5) as model}
                      <li class="flex justify-between gap-3">
                        <span class="truncate">{model.nama}</span>
                        <span>{model.total.toLocaleString("id-ID")} {usage.satuan}</span>
                      </li>
                    {/each}
                    {#if usage.models.length > 5}
                      <li class="text-gray-500">+{usage.models.length - 5} model lainnya</li>
                    {/if}
                  </ul>
                {/if}
              </details>
            </li>
          {/each}
        </ul>
        {#if kainUsageData.length > 5}
          <div class="mt-4">
            <Button size="sm" variant="ghost" onclick={() => (showAllUsage = !showAllUsage)}>
              {showAllUsage ? "Tampilkan 5 teratas" : `Lihat semua (${kainUsageData.length} jenis)`}
            </Button>
          </div>
        {/if}
      {/if}
    </div>
  {/if}
</div>
{/if}

<!-- ── Filter & Sort Bar ──────────────────────────────────────── -->
<div class="mb-4 flex flex-wrap items-center gap-3">
  <div class="relative min-w-48 flex-1">
    <svg
      class="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400"
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      viewBox="0 0 24 24"
      stroke-width="2"
      stroke="currentColor"
    >
      <path
        stroke-linecap="round"
        stroke-linejoin="round"
        d="m21 21-5.197-5.197m0 0A7.5 7.5 0 1 0 5.196 5.196a7.5 7.5 0 0 0 10.607 10.607Z"
      />
    </svg>
    <input
      type="text"
      placeholder="Cari nama kain..."
      value={searchQuery}
      oninput={(event) => setSearch((event.currentTarget as HTMLInputElement).value)}
      class="w-full rounded-lg border border-gray-200 bg-white py-2 pl-9 pr-4 text-sm text-gray-700 placeholder:text-gray-400 focus:outline-none"
    />
  </div>

  <div class="flex items-center gap-1.5">
    <span class="text-xs text-gray-500">Urutkan:</span>
    {#each [["tersedia_asc", "Kritis Dulu"], ["tersedia_desc", "Terbanyak"], ["nama", "A–Z"]] as const as [val, lbl]}
      <Button
        size="sm"
        variant={sortBy === val ? "default" : "outline"}
        onclick={() => setSort(val)}
      >
        {lbl}
      </Button>
    {/each}
  </div>

  <Button
    variant="outline"
    size="sm"
    onclick={() => load(true)}
    class="ml-auto"
  >
    <svg
      class="h-3.5 w-3.5 {loading ? 'animate-spin' : ''}"
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      viewBox="0 0 24 24"
      stroke-width="2"
      stroke="currentColor"
    >
      <path
        stroke-linecap="round"
        stroke-linejoin="round"
        d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M4.031 9.865a8.25 8.25 0 0 1 13.803-3.7l3.181 3.182m0-4.991v4.99"
      />
    </svg>
    Refresh
  </Button>
</div>

<!-- ── Kain List (Grouped by Jenis) ───────────────────────────── -->
<div
  class="overflow-hidden rounded-xl border border-gray-100 bg-white shadow-sm"
>
  {#if loading}
    <div class="space-y-0">
      {#each Array(5) as _}
        <div class="flex items-center gap-4 border-b border-gray-50 px-5 py-4">
          <div class="h-4 w-40 animate-pulse rounded bg-gray-100"></div>
          <div class="ml-auto h-4 w-20 animate-pulse rounded bg-gray-100"></div>
          <div class="h-4 w-20 animate-pulse rounded bg-gray-100"></div>
          <div class="h-6 w-16 animate-pulse rounded-full bg-gray-100"></div>
        </div>
      {/each}
    </div>
  {:else if filteredList.length === 0}
    <div class="flex flex-col items-center justify-center gap-3 py-16">
      <div
        class="flex h-14 w-14 items-center justify-center rounded-full bg-gray-100"
      >
        <svg
          class="h-7 w-7 text-gray-300"
          xmlns="http://www.w3.org/2000/svg"
          fill="none"
          viewBox="0 0 24 24"
          stroke-width="1.5"
          stroke="currentColor"
        >
          <path
            stroke-linecap="round"
            stroke-linejoin="round"
            d="M6.429 9.75 2.25 12l4.179 2.25m0-4.5 5.571 3 5.571-3m-11.142 0L2.25 7.5 12 2.25l9.75 5.25-4.179 2.25m0 0L21.75 12l-4.179 2.25m0 0 4.179 2.25L12 21.75 2.25 16.5l4.179-2.25m11.142 0-5.571 3-5.571-3"
          />
        </svg>
      </div>
      {#if searchQuery}
        <p class="text-sm font-medium text-gray-500">
          Kain "{searchQuery}" tidak ditemukan
        </p>
        <Button variant="link" size="sm" onclick={() => setSearch("")}>
          Hapus filter
        </Button>
      {:else}
        <p class="text-sm font-medium text-gray-500">
          Belum ada data stok kain
        </p>
        <p class="text-xs text-gray-400">
          Mulai dengan menambahkan jenis kain pertama
        </p>
        <Button onclick={bukaTambah} class="mt-1">+ Tambah Kain</Button>
      {/if}
    </div>
  {:else}
    <div class="divide-y divide-gray-50">
      {#each groupedList as group}
        {@const gs = groupStatus(group.worstStatus)}
        {@const isOpen = expandedTypes.has(group.nama_kain)}
        <div>
          <!-- Group Header (clickable to expand/collapse) -->
          <button
            type="button"
            onclick={() => toggleGroup(group.nama_kain)}
            class="flex w-full items-center gap-3 px-5 py-3.5 text-left transition-colors hover:bg-gray-50"
          >
            <!-- Expand/Collapse chevron -->
            <svg
              class="h-4 w-4 shrink-0 text-gray-400 transition-transform duration-200 {isOpen
                ? 'rotate-90'
                : ''}"
              xmlns="http://www.w3.org/2000/svg"
              fill="none"
              viewBox="0 0 24 24"
              stroke-width="2"
              stroke="currentColor"
            >
              <path
                stroke-linecap="round"
                stroke-linejoin="round"
                d="m8.25 4.5 7.5 7.5-7.5 7.5"
              />
            </svg>

            <!-- Nama kain -->
            <div class="min-w-0 flex-1">
              <p class="text-sm font-semibold text-gray-800">
                {group.nama_kain}
              </p>
              <p class="text-xs text-gray-400">
                {group.items.length} warna
              </p>
            </div>

            <!-- Progress bar -->
            <div class="hidden w-20 flex-col gap-1 sm:flex">
              <div class="h-1.5 w-full overflow-hidden rounded-full bg-gray-100">
                <div
                  class="h-full rounded-full {gs.bar}"
                  style="width: {Math.min(100, (group.totalTersedia / 500)) * 100}%"
                ></div>
              </div>
            </div>

            <!-- Total available -->
            <div class="text-right">
              <p
                class="text-sm font-bold tabular-nums text-gray-800 {group.worstStatus ===
                'Kritis'
                  ? 'text-red-600'
                  : ''}"
              >
                {group.totalTersedia.toLocaleString("id-ID")}
              </p>
              <p class="text-xs text-gray-400">{group.satuan}</p>
            </div>

            <!-- Status badge -->
            <span
              class="inline-block shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold {gs.cls}"
            >
              {gs.label}
            </span>
          </button>

          <!-- Expanded: individual kain rows -->
          {#if isOpen}
            <div class="border-t border-gray-100">
              {#each group.items as kain}
                {@const st = statusKain(kain.stok_tersedia)}
                <div
                  class="flex items-center gap-3 border-b border-gray-50 px-5 py-3 last:border-0 hover:bg-gray-50"
                >
                  <!-- Warna indicator + name -->
                  <div class="ml-6 flex min-w-0 flex-1 items-center gap-2">
                    {#if kain.nama_warna}
                      <span
                        class="inline-block h-2.5 w-2.5 shrink-0 rounded-full border border-gray-200"
                        style="background-color: {kain.kode_hex_warna ?? '#ccc'}"
                      ></span>
                      <span class="text-sm text-gray-700">{kain.nama_warna}</span>
                    {:else}
                      <span class="text-xs text-gray-400">Tanpa warna</span>
                    {/if}
                  </div>

                  <!-- Tersedia -->
                  <div class="w-20 text-right">
                    <p
                      class="text-sm font-semibold tabular-nums {kain.stok_tersedia <
                      100
                        ? 'text-red-600'
                        : 'text-gray-800'}"
                    >
                      {kain.stok_tersedia.toLocaleString("id-ID")}
                    </p>
                    <p class="text-xs text-gray-400">{kain.satuan}</p>
                  </div>

                  <!-- Status badge -->
                  <span
                    class="inline-block w-20 rounded-full px-2.5 py-1 text-center text-xs font-semibold {st.cls}"
                  >
                    {st.label}
                  </span>

                  <!-- Actions -->
                  <div class="flex gap-1.5">
                    <Button
                      variant="outline"
                      size="sm"
                      onclick={() => bukaEdit(kain)}
                      class="h-7 px-2 text-xs"
                    >
                      Edit
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onclick={() => bukaKurangi(kain)}
                      class="h-7 border-orange-200 px-2 text-xs text-orange-600 hover:bg-orange-50"
                    >
                      Kurangi
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onclick={() => bukaRestock(kain)}
                      class="h-7 px-2 text-xs"
                    >
                      Restock
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onclick={() => bukaRiwayat(kain)}
                      class="h-7 border-gray-200 px-2 text-xs text-gray-500 hover:text-gray-700"
                      title="Lihat riwayat"
                    >
                      Riwayat
                    </Button>
                  </div>
                </div>
              {/each}
            </div>
          {/if}
        </div>
      {/each}
    </div>

    <div
      class="flex items-center justify-between border-t border-gray-100 bg-gray-50 px-5 py-3"
    >
      <p class="text-xs text-gray-400">
        Menampilkan {groupedList.length} jenis kain
      </p>
      <div class="flex flex-wrap gap-3 text-xs text-gray-400">
        {#if totalYard > 0}
          <span
            >Yard: <span class="font-semibold text-gray-700"
              >{totalYard.toLocaleString("id-ID")}</span
            ></span
          >
        {/if}
        {#if totalKg > 0}
          <span
            >Kg: <span class="font-semibold text-gray-700"
              >{totalKg.toLocaleString("id-ID")}</span
            ></span
          >
        {/if}
      </div>
    </div>
  {/if}
</div>

<!-- ── Dialog: Tambah Kain ──────────────────────────────────────── -->
{#snippet peringatanInput(daftar: string[])}
  {#if daftar.length > 0}
    <div role="alert" class="shrink-0 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
      <p class="font-medium">Periksa lagi sebelum disimpan</p>
      {#each daftar as teks}
        <p class="mt-1 text-xs leading-relaxed">{teks}</p>
      {/each}
    </div>
  {/if}
{/snippet}

<Dialog.Root bind:open={openTambah}>
  <Dialog.Content class="flex max-h-[calc(100vh-2rem)] max-w-md flex-col overflow-hidden">
    <Dialog.Header class="shrink-0">
      <Dialog.Title>Tambah Kain Baru</Dialog.Title>
      <Dialog.Description>
        Daftarkan jenis kain baru ke inventaris gudang.
      </Dialog.Description>
    </Dialog.Header>

    <div class="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
      <div>
        <div class="mb-1.5 flex items-center justify-between gap-3">
          <label class="block text-sm font-medium text-gray-700" for="jenis-kain">
            Jenis Kain <span class="text-red-500">*</span>
          </label>
          <button
            type="button"
            class="text-xs font-medium text-blue-600 hover:underline"
            onclick={bukaMasterKain}
          >
            Tambah jenis
          </button>
        </div>
        <Select.Root
          type="single"
          value={fMasterKainId || undefined}
          onValueChange={(val) => {
            fMasterKainId = val ?? "";
            tPeringatan = [];
          }}
        >
          <Select.Trigger class="w-full" id="jenis-kain">
            {#if fMasterKainId && getSelectedMasterKain(fMasterKainId)}
              {getSelectedMasterKain(fMasterKainId)?.nama_kain}
            {:else}
              <span class="text-muted-foreground">-- Pilih jenis kain --</span>
            {/if}
          </Select.Trigger>
          <Select.Content preventScroll={false}>
            {#each masterKainList as kain}
              <Select.Item value={kain.id}>{kain.nama_kain}</Select.Item>
            {/each}
          </Select.Content>
        </Select.Root>
        {#if masterKainList.length === 0}
          <p class="mt-1 text-xs text-gray-400">
            Belum ada master kain. Tambahkan jenis kain dulu agar nama tidak dobel.
          </p>
        {/if}
      </div>

      <div>
        <label class="flex cursor-pointer items-start gap-3 rounded-lg border border-blue-100 bg-blue-50 px-3 py-3">
          <input type="checkbox" bind:checked={fCatatPembelian} class="mt-0.5 h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500" />
          <span>
            <span class="block text-sm font-medium text-blue-900">Catat sebagai pembelian baru</span>
            <span class="mt-0.5 block text-xs leading-relaxed text-blue-700">Aktifkan hanya jika stok ini benar-benar dibeli sekarang. Matikan untuk stok lama hasil migrasi agar kas tidak berkurang lagi.</span>
          </span>
        </label>
      </div>

      <div>
        <label
          class="mb-1.5 block text-sm font-medium text-gray-700"
          for="warna-kain"
        >
          Warna
          <span class="text-xs font-normal text-gray-400"
            >(opsional, ambil dari master warna)</span
          >
        </label>
        <Select.Root
          type="single"
          value={fWarnaId || undefined}
          onValueChange={(val) =>
            (fWarnaId = val === "__none__" ? "" : (val ?? ""))}
        >
          <Select.Trigger class="w-full" id="warna-kain">
            {#if fWarnaId && getSelectedWarna(fWarnaId)}
              {@const warna = getSelectedWarna(fWarnaId)!}
              <span class="flex items-center gap-2">
                <span
                  class="inline-block h-3.5 w-3.5 shrink-0 rounded-full border border-gray-200"
                  style="background-color: {warna.kode_hex}"
                ></span>
                {warna.nama_warna}
              </span>
            {:else}
              <span class="text-muted-foreground">-- Pilih warna --</span>
            {/if}
          </Select.Trigger>
          <Select.Content preventScroll={false}>
            <Select.Item value="__none__">-- Tanpa warna --</Select.Item>
            {#each warnaList as warna}
              <Select.Item value={warna.id}>
                <span class="flex items-center gap-2">
                  <span
                    class="inline-block h-3 w-3 shrink-0 rounded-full border border-gray-200"
                    style="background-color: {warna.kode_hex}"
                  ></span>
                  {warna.nama_warna}
                </span>
              </Select.Item>
            {/each}
          </Select.Content>
        </Select.Root>
        {#if warnaList.length === 0}
          <p class="mt-1 text-xs text-gray-400">
            Belum ada warna terdaftar. <a
              href="/warna"
              class="text-blue-500 hover:underline">Tambah warna -></a
            >
          </p>
        {/if}
      </div>

      <div>
        <p class="mb-1.5 text-sm font-medium text-gray-700">
          Satuan <span class="text-red-500">*</span>
        </p>
        <div class="flex gap-2">
          <Button
            type="button"
            size="sm"
            variant={fSatuan === "yard" ? "default" : "outline"}
            onclick={() => (fSatuan = "yard")}
            class="flex-1"
          >
            Yard
          </Button>
          <Button
            type="button"
            size="sm"
            variant={fSatuan === "kg" ? "default" : "outline"}
            onclick={() => (fSatuan = "kg")}
            class="flex-1"
          >
            Kilogram (kg)
          </Button>
        </div>
      </div>

      <div>
        <label
          class="mb-1.5 block text-sm font-medium text-gray-700"
          for="stok-awal"
        >
          Stok Awal ({fSatuan}) <span class="text-red-500">*</span>
        </label>
        <input
          id="stok-awal"
          type="number"
          min="1"
          placeholder="0"
          bind:value={fStok}
          oninput={() => (tPeringatan = [])}
          class="w-full rounded-lg border border-gray-200 px-3 py-2.5 text-sm text-gray-800 placeholder:text-gray-400 focus:outline-none"
        />
      </div>

      <div>
        <label
          class="mb-1.5 block text-sm font-medium text-gray-700"
          for="harga-awal"
        >
          Harga per {fSatuan} <span class="text-red-500">*</span>
        </label>
        <input
          id="harga-awal"
          type="number"
          min="1"
          placeholder="0"
          bind:value={fHargaPerUnit}
          oninput={() => (tPeringatan = [])}
          class="w-full rounded-lg border border-gray-200 px-3 py-2.5 text-sm text-gray-800 placeholder:text-gray-400 focus:outline-none"
        />
      </div>

      <div>
        <label
          class="mb-1.5 block text-sm font-medium text-gray-700"
          for="catatan-tambah"
        >
          Catatan
          <span class="text-xs font-normal text-gray-400">(opsional)</span>
        </label>
        <textarea
          id="catatan-tambah"
          rows="3"
          placeholder="Catatan tambahan tentang kain ini..."
          bind:value={fCatatan}
          class="w-full resize-none rounded-lg border border-gray-200 px-3 py-2.5 text-sm text-gray-800 placeholder:text-gray-400 focus:outline-none"
        ></textarea>
      </div>
    </div>

    {@render peringatanInput(tPeringatan)}
    <Dialog.Footer class="shrink-0 gap-2 border-t border-gray-100 pt-4">
      <Button variant="outline" onclick={() => (openTambah = false)}>
        Batal
      </Button>
      <Button
        onclick={submitTambah}
        disabled={saving ||
          !getSelectedMasterKain(fMasterKainId) ||
          fStok === "" ||
          Number(fStok) <= 0 ||
          fHargaPerUnit === "" ||
          Number(fHargaPerUnit) <= 0}
      >
        {#if saving}
          <svg
            class="animate-spin"
            xmlns="http://www.w3.org/2000/svg"
            fill="none"
            viewBox="0 0 24 24"
            stroke-width="2"
            stroke="currentColor"
          >
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M4.031 9.865a8.25 8.25 0 0 1 13.803-3.7l3.181 3.182m0-4.991v4.99"
            />
          </svg>
          Menyimpan...
        {:else}
          {tPeringatan.length > 0 ? "Ya, Angkanya Benar" : "Simpan Kain"}
        {/if}
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<!-- ── Dialog: Restock ───────────────────────────────────────────── -->
<!-- Dialog: Master Kain -->
<Dialog.Root bind:open={openMasterKain}>
  <Dialog.Content class="max-w-md">
    <Dialog.Header>
      <Dialog.Title>Master Kain</Dialog.Title>
      <Dialog.Description>
        Kelola nama jenis kain agar stok per warna tetap rapi.
      </Dialog.Description>
    </Dialog.Header>

    <div class="space-y-4">
      <div>
        <label
          class="mb-1.5 block text-sm font-medium text-gray-700"
          for="master-nama-kain"
        >
          Nama Jenis Kain <span class="text-red-500">*</span>
        </label>
        <input
          id="master-nama-kain"
          type="text"
          placeholder="Contoh: Sabrina, Wolfis, Katun Premium..."
          bind:value={mNamaKain}
          class="w-full rounded-lg border border-gray-200 px-3 py-2.5 text-sm text-gray-800 placeholder:text-gray-400 focus:outline-none"
        />
      </div>

      <div class="rounded-xl border border-gray-100 bg-gray-50 p-3">
        <div class="mb-2 flex items-center justify-between">
          <p class="text-xs font-semibold uppercase tracking-wide text-gray-500">
            Jenis Tersedia
          </p>
          <span class="text-xs text-gray-400">{masterKainList.length} jenis</span>
        </div>
        {#if masterKainList.length === 0}
          <p class="text-sm text-gray-400">Belum ada jenis kain.</p>
        {:else}
          <div class="max-h-44 space-y-1 overflow-y-auto pr-1">
            {#each masterKainList as kain}
              <button
                type="button"
                class="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-sm text-gray-700 hover:bg-white"
                onclick={() => {
                  fMasterKainId = kain.id;
                  openMasterKain = false;
                }}
              >
                <span>{kain.nama_kain}</span>
                {#if fMasterKainId === kain.id}
                  <span class="text-xs font-medium text-blue-600">Dipilih</span>
                {/if}
              </button>
            {/each}
          </div>
        {/if}
      </div>
    </div>

    <Dialog.Footer class="gap-2">
      <Button variant="outline" onclick={() => (openMasterKain = false)}>
        Tutup
      </Button>
      <Button onclick={submitMasterKain} disabled={saving || !mNamaKain.trim()}>
        {saving ? "Menyimpan..." : "Simpan Jenis"}
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<Dialog.Root bind:open={openRestock}>
  <Dialog.Content class="flex max-h-[calc(100dvh-2rem)] max-w-md flex-col overflow-hidden">
    <Dialog.Header class="shrink-0">
      <Dialog.Title>Restock Kain</Dialog.Title>
      <Dialog.Description>
        Tambah stok kain yang sudah terdaftar.
      </Dialog.Description>
    </Dialog.Header>

    <div class="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
      {#if selectedKain}
        <div class="rounded-xl border border-gray-100 bg-gray-50 p-4">
          <p class="text-xs font-medium uppercase tracking-wider text-gray-500">
            Kain yang di-restock
          </p>
          <p class="mt-1 text-base font-semibold text-gray-800">
            {selectedKain.nama_kain}
          </p>
          {#if selectedKain.nama_warna}
            <div
              class="mt-2 inline-flex items-center gap-2 rounded-full bg-white px-2.5 py-1 text-xs font-medium text-gray-700"
            >
              {#if selectedKain.kode_hex_warna}
                <span
                  class="inline-block h-2.5 w-2.5 shrink-0 rounded-full border border-gray-200"
                  style="background-color: {selectedKain.kode_hex_warna}"
                ></span>
              {/if}
              {selectedKain.nama_warna}
            </div>
          {/if}
          <div class="mt-3 grid grid-cols-2 gap-2 text-xs">
            <span
              class="rounded-lg bg-white px-3 py-2 text-gray-500"
              >Saat ini<br /><strong class="text-sm text-gray-800"
                >{selectedKain.stok_tersedia.toLocaleString("id-ID")}
                {selectedKain.satuan}</strong
              ></span
            >
            <span
              class="rounded-lg bg-white px-3 py-2 text-gray-500"
              >Harga terakhir<br /><strong class="text-sm text-gray-800"
                >{formatRupiah(selectedKain.harga_per_unit)}</strong
              ></span
            >
          </div>
          <span
            class="mt-2 inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold {statusKain(
              selectedKain.stok_tersedia,
            ).cls}"
          >
            {statusKain(selectedKain.stok_tersedia).label}
          </span>
        </div>
      {/if}

      <div>
        <label
          class="mb-1.5 block text-sm font-medium text-gray-700"
          for="restock-jumlah"
        >
          Tambah Stok ({selectedKain?.satuan ?? "unit"})
          <span class="text-red-500">*</span>
        </label>
        <input
          id="restock-jumlah"
          type="number"
          min="1"
          placeholder="0"
          bind:value={rJumlah}
          oninput={() => (rPeringatan = [])}
          class="w-full rounded-lg border border-gray-200 px-3 py-2.5 text-sm text-gray-800 placeholder:text-gray-400 focus:outline-none"
        />
        {#if selectedKain && rJumlah !== "" && Number(rJumlah) > 0}
          <p class="mt-1.5 text-xs text-green-600">
            Stok setelah restock: <strong
              >{(selectedKain.stok_tersedia + Number(rJumlah)).toLocaleString(
                "id-ID",
              )}
              {selectedKain.satuan}</strong
            >
          </p>
        {/if}
      </div>

      <div>
        <label
          class="mb-1.5 block text-sm font-medium text-gray-700"
          for="catatan-restock"
        >
          Catatan
          <span class="text-xs font-normal text-gray-400">(opsional)</span>
        </label>
        <textarea
          id="catatan-restock"
          rows="2"
          placeholder="Contoh: Pembelian dari supplier X..."
          bind:value={rCatatan}
          class="w-full resize-none rounded-lg border border-gray-200 px-3 py-2.5 text-sm text-gray-800 placeholder:text-gray-400 focus:outline-none"
        ></textarea>
      </div>

      <div>
        <label
          class="mb-1.5 block text-sm font-medium text-gray-700"
          for="restock-tanggal"
        >
          Tanggal Beli
        </label>
        <input
          id="restock-tanggal"
          type="date"
          bind:value={rTanggalBeli}
          class="w-full rounded-lg border border-gray-200 px-3 py-2.5 text-sm text-gray-800 focus:outline-none"
        />
      </div>

      <div>
        <label
          class="mb-1.5 block text-sm font-medium text-gray-700"
          for="restock-supplier"
        >
          Supplier
          <span class="text-xs font-normal text-gray-400">(opsional)</span>
        </label>
        <input
          id="restock-supplier"
          type="text"
          placeholder="Nama supplier / vendor"
          bind:value={rSupplier}
          class="w-full rounded-lg border border-gray-200 px-3 py-2.5 text-sm text-gray-800 placeholder:text-gray-400 focus:outline-none"
        />
      </div>

      <div>
        <label
          class="mb-1.5 block text-sm font-medium text-gray-700"
          for="restock-harga"
        >
          Harga beli per {selectedKain?.satuan ?? "unit"}
          <span class="text-xs font-normal text-gray-400">(opsional)</span>
        </label>
        <input
          id="restock-harga"
          type="number"
          min="0"
          placeholder="0"
          bind:value={rHargaPerUnit}
          oninput={() => (rPeringatan = [])}
          class="w-full rounded-lg border border-gray-200 px-3 py-2.5 text-sm text-gray-800 placeholder:text-gray-400 focus:outline-none"
        />
        <p class="mt-1 text-xs text-gray-400">
          Jika diisi, harga terakhir kain ini ikut diperbarui.
        </p>
      </div>

      <label class="flex cursor-pointer items-start gap-3 rounded-lg border border-blue-100 bg-blue-50 px-3 py-3">
        <input type="checkbox" bind:checked={rCatatPembelian} class="mt-0.5 h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500" />
        <span>
          <span class="block text-sm font-medium text-blue-900">Catat sebagai pembelian</span>
          <span class="mt-0.5 block text-xs leading-relaxed text-blue-700">
            {#if !rCatatPembelian}
              Hanya stok yang bertambah. Kas tidak berubah.
            {:else if Number(rJumlah) * Number(rHargaPerUnit || selectedKain?.harga_per_unit || 0) > 0}
              Kas berkurang Rp{(Number(rJumlah) * Number(rHargaPerUnit || selectedKain?.harga_per_unit || 0)).toLocaleString("id-ID")}{rHargaPerUnit === "" ? " (harga beli terakhir)" : ""}. Laba tidak terpotong dua kali.
            {:else}
              Isi jumlah dan harga untuk melihat kas yang berkurang.
            {/if}
          </span>
        </span>
      </label>
    </div>

    {@render peringatanInput(rPeringatan)}
    <Dialog.Footer class="shrink-0 gap-2">
      <Button variant="outline" onclick={() => (openRestock = false)}>
        Batal
      </Button>
      <Button
        onclick={submitRestock}
        disabled={saving || rJumlah === "" || Number(rJumlah) <= 0}
      >
        {saving ? "Menyimpan..." : rPeringatan.length > 0 ? "Ya, Angkanya Benar" : "Restock Sekarang"}
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<!-- ── Dialog: Kurangi Stok ─────────────────────────────────────── -->
<Dialog.Root bind:open={openKurangi}>
  <Dialog.Content class="max-w-md">
    <Dialog.Header>
      <Dialog.Title>Kurangi Stok</Dialog.Title>
      <Dialog.Description>
        Untuk kain rusak, hilang, atau selisih fisik. Kas tidak berubah. Kalau salah input restock, buka Riwayat lalu pilih Koreksi.
      </Dialog.Description>
    </Dialog.Header>

    <div class="space-y-4">
      {#if kurangiKain}
        <div class="rounded-xl border border-orange-100 bg-orange-50 p-4">
          <p
            class="text-xs font-medium uppercase tracking-wider text-orange-500"
          >
            Kain yang dikurangi
          </p>
          <p class="mt-1 text-base font-semibold text-gray-800">
            {kurangiKain.nama_kain}
          </p>
          {#if kurangiKain.nama_warna}
            <div
              class="mt-2 inline-flex items-center gap-2 rounded-full bg-white px-2.5 py-1 text-xs font-medium text-gray-700"
            >
              {#if kurangiKain.kode_hex_warna}
                <span
                  class="inline-block h-2.5 w-2.5 shrink-0 rounded-full border border-gray-200"
                  style="background-color: {kurangiKain.kode_hex_warna}"
                ></span>
              {/if}
              {kurangiKain.nama_warna}
            </div>
          {/if}
          <div class="mt-2 flex items-center gap-4 text-xs text-gray-500">
            <span>
              Stok saat ini:
              <strong class="text-gray-700">
                {kurangiKain.stok_tersedia.toLocaleString("id-ID")}
                {kurangiKain.satuan}
              </strong>
            </span>
          </div>
        </div>
      {/if}

      <div>
        <label
          class="mb-1.5 block text-sm font-medium text-gray-700"
          for="kurangi-jumlah"
        >
          Jumlah yang Dikurangi ({kurangiKain?.satuan ?? "unit"})
          <span class="text-red-500">*</span>
        </label>
        <input
          id="kurangi-jumlah"
          type="number"
          min="1"
          max={kurangiKain?.stok_tersedia ?? undefined}
          placeholder="0"
          bind:value={kJumlah}
          class="w-full rounded-lg border border-gray-200 px-3 py-2.5 text-sm text-gray-800 placeholder:text-gray-400 focus:outline-none"
        />
        {#if kurangiKain && kJumlah !== "" && Number(kJumlah) > 0}
          {#if Number(kJumlah) > kurangiKain.stok_tersedia}
            <p class="mt-1.5 text-xs text-red-500">
              Melebihi stok tersedia ({kurangiKain.stok_tersedia}
              {kurangiKain.satuan})
            </p>
          {:else}
            <p class="mt-1.5 text-xs text-orange-600">
              Stok setelah dikurangi:
              <strong>
                {(kurangiKain.stok_tersedia - Number(kJumlah)).toLocaleString(
                  "id-ID",
                )}
                {kurangiKain.satuan}
              </strong>
            </p>
          {/if}
        {/if}
      </div>

      <div>
        <label
          class="mb-1.5 block text-sm font-medium text-gray-700"
          for="catatan-kurangi"
        >
          Alasan / Catatan
          <span class="text-xs font-normal text-gray-400">(opsional)</span>
        </label>
        <textarea
          id="catatan-kurangi"
          rows="3"
          placeholder="Contoh: Kain rusak atau hilang..."
          bind:value={kCatatan}
          class="w-full resize-none rounded-lg border border-gray-200 px-3 py-2.5 text-sm text-gray-800 placeholder:text-gray-400 focus:outline-none"
        ></textarea>
      </div>
    </div>

    <Dialog.Footer class="gap-2">
      <Button variant="outline" onclick={() => (openKurangi = false)}>
        Batal
      </Button>
      <Button
        onclick={submitKurangi}
        disabled={saving ||
          kJumlah === "" ||
          Number(kJumlah) <= 0 ||
          (kurangiKain != null && Number(kJumlah) > kurangiKain.stok_tersedia)}
        class="bg-orange-500 hover:bg-orange-600"
      >
        {saving ? "Menyimpan..." : "Kurangi Stok"}
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<!-- ── Dialog: Koreksi Restock ──────────────────────────────────── -->
<Dialog.Root bind:open={openKoreksi}>
  <Dialog.Content class="max-w-md">
    <Dialog.Header>
      <Dialog.Title>Koreksi Restock</Dialog.Title>
      <Dialog.Description>
        {riwayatKain?.nama_kain}{riwayatKain?.nama_warna ? ` · ${riwayatKain.nama_warna}` : ""}. Stok dan transaksi kas restock ini ikut dibetulkan.
      </Dialog.Description>
    </Dialog.Header>
    <div class="space-y-4">
      <div>
        <label for="koreksi-jumlah" class="mb-1.5 block text-sm font-medium text-gray-700">Jumlah yang benar ({riwayatKain?.satuan})</label>
        <Input id="koreksi-jumlah" type="number" min="0" step="any" bind:value={koJumlah} />
        <p class="mt-1 text-xs text-gray-500">Isi 0 untuk membatalkan restock ini.</p>
      </div>
      <div>
        <label for="koreksi-harga" class="mb-1.5 block text-sm font-medium text-gray-700">Harga beli per {riwayatKain?.satuan}</label>
        <Input id="koreksi-harga" type="number" min="0" step="any" bind:value={koHarga} />
      </div>
      <p class="text-sm text-gray-700">
        Total pembelian: <span class="font-semibold">{formatRupiah(Number(koJumlah || 0) * Number(koHarga || 0))}</span>
      </p>
      {#if errorMsg}
        <p class="text-sm text-red-700" role="alert">{errorMsg}</p>
      {/if}
    </div>
    <Dialog.Footer class="gap-2">
      <Button variant="outline" onclick={() => (openKoreksi = false)}>Batal</Button>
      <Button
        variant={Number(koJumlah) === 0 ? "destructive" : "default"}
        onclick={submitKoreksi}
        disabled={saving || koJumlah === "" || koJumlah == null || Number(koJumlah) < 0}
      >
        {saving ? "Menyimpan..." : Number(koJumlah) === 0 ? "Batalkan Restock" : "Simpan Koreksi"}
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<!-- ── Dialog: Edit Kain ─────────────────────────────────────────── -->
<Dialog.Root bind:open={openEdit}>
  <Dialog.Content class="max-w-md">
    <Dialog.Header>
      <Dialog.Title>Edit Kain</Dialog.Title>
      <Dialog.Description>
        Ubah nama dan catatan kain. Jumlah stok hanya bisa diubah lewat Restock.
      </Dialog.Description>
    </Dialog.Header>

    <div class="space-y-4">
      {#if editingKain}
        <div class="rounded-xl border border-gray-100 bg-gray-50 p-4">
          <p class="text-xs font-medium uppercase tracking-wider text-gray-500">
            Stok saat ini
          </p>
          <div class="mt-2 flex items-center gap-4 text-xs text-gray-500">
            <span>
              Tersedia:
              <strong class="text-gray-700">
                {editingKain.stok_tersedia.toLocaleString("id-ID")}
                {editingKain.satuan}
              </strong>
            </span>
          </div>
          <p class="mt-1.5 text-[11px] text-gray-400">
            Satuan: <span class="font-semibold uppercase text-gray-600"
              >{editingKain.satuan}</span
            >
            · Tidak dapat diubah setelah dibuat
          </p>
          <span
            class="mt-2 inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold {statusKain(
              editingKain.stok_tersedia,
            ).cls}"
          >
            {statusKain(editingKain.stok_tersedia).label}
          </span>
        </div>
      {/if}

      <div>
        <label
          class="mb-1.5 block text-sm font-medium text-gray-700"
          for="edit-nama-kain"
        >
          Nama Kain <span class="text-red-500">*</span>
        </label>
        <input
          id="edit-nama-kain"
          type="text"
          bind:value={eNama}
          placeholder="Nama kain..."
          class="w-full rounded-lg border border-gray-200 px-3 py-2.5 text-sm text-gray-800 placeholder:text-gray-400 focus:outline-none"
        />
      </div>

      <div>
        <label
          class="mb-1.5 block text-sm font-medium text-gray-700"
          for="edit-warna-kain"
        >
          Warna
          <span class="text-xs font-normal text-gray-400">(opsional)</span>
        </label>
        <Select.Root
          type="single"
          value={eWarnaId || undefined}
          onValueChange={(val) =>
            (eWarnaId = val === "__none__" ? "" : (val ?? ""))}
        >
          <Select.Trigger class="w-full" id="edit-warna-kain">
            {#if eWarnaId && getSelectedWarna(eWarnaId)}
              {@const warna = getSelectedWarna(eWarnaId)!}
              <span class="flex items-center gap-2">
                <span
                  class="inline-block h-3.5 w-3.5 shrink-0 rounded-full border border-gray-200"
                  style="background-color: {warna.kode_hex}"
                ></span>
                {warna.nama_warna}
              </span>
            {:else}
              <span class="text-muted-foreground">-- Pilih warna --</span>
            {/if}
          </Select.Trigger>
          <Select.Content preventScroll={false}>
            <Select.Item value="__none__">-- Tanpa warna --</Select.Item>
            {#each warnaList as warna}
              <Select.Item value={warna.id}>
                <span class="flex items-center gap-2">
                  <span
                    class="inline-block h-3 w-3 shrink-0 rounded-full border border-gray-200"
                    style="background-color: {warna.kode_hex}"
                  ></span>
                  {warna.nama_warna}
                </span>
              </Select.Item>
            {/each}
          </Select.Content>
        </Select.Root>
      </div>

      <div>
        <label
          class="mb-1.5 block text-sm font-medium text-gray-700"
          for="edit-catatan"
        >
          Catatan
          <span class="text-xs font-normal text-gray-400">(opsional)</span>
        </label>
        <textarea
          id="edit-catatan"
          rows="3"
          bind:value={eCatatan}
          placeholder="Catatan tentang kain ini..."
          class="w-full resize-none rounded-lg border border-gray-200 px-3 py-2.5 text-sm text-gray-800 placeholder:text-gray-400 focus:outline-none"
        ></textarea>
      </div>
    </div>

    <Dialog.Footer class="gap-2">
      {#if eKonfirmasiHapus}
        <p class="mr-auto text-sm text-red-600">Yakin hapus kain ini?</p>
        <Button variant="outline" onclick={() => (eKonfirmasiHapus = false)} disabled={deleting}>
          Batal
        </Button>
        <Button variant="destructive" onclick={submitHapusKain} disabled={deleting}>
          {deleting ? "Menghapus..." : "Ya, Hapus"}
        </Button>
      {:else}
        <Button
          variant="outline"
          class="mr-auto border-red-200 text-red-600 hover:bg-red-50 hover:text-red-700"
          onclick={() => (eKonfirmasiHapus = true)}
          disabled={saving}
        >
          Hapus Kain
        </Button>
        <Button variant="outline" onclick={() => (openEdit = false)} disabled={saving}>
          Batal
        </Button>
        <Button onclick={submitEdit} disabled={saving || !eNama.trim()}>
          {saving ? "Menyimpan..." : "Simpan Perubahan"}
        </Button>
      {/if}
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<!-- ── Dialog: Riwayat Stok Kain ─────────────────────────────── -->
<Dialog.Root bind:open={openRiwayat}>
  <Dialog.Content class="max-w-lg">
    <Dialog.Header>
      <Dialog.Title>Riwayat Stok</Dialog.Title>
      {#if riwayatKain}
        <Dialog.Description>
          {riwayatKain.nama_kain}{riwayatKain.nama_warna
            ? ` · ${riwayatKain.nama_warna}`
            : ""} — halaman {riwayatPage}
        </Dialog.Description>
      {/if}
    </Dialog.Header>

    {#if riwayatLoading}
      <div class="flex items-center justify-center py-10">
        <svg
          class="h-5 w-5 animate-spin text-gray-300"
          xmlns="http://www.w3.org/2000/svg"
          fill="none"
          viewBox="0 0 24 24"
          stroke-width="2"
          stroke="currentColor"
        >
          <path
            stroke-linecap="round"
            stroke-linejoin="round"
            d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M4.031 9.865a8.25 8.25 0 0 1 13.803-3.7l3.181 3.182m0-4.991v4.99"
          />
        </svg>
      </div>
    {:else if riwayatList.length === 0}
      <div class="flex flex-col items-center justify-center gap-2 py-10">
        <svg
          class="h-10 w-10 text-gray-200"
          xmlns="http://www.w3.org/2000/svg"
          fill="none"
          viewBox="0 0 24 24"
          stroke-width="1.5"
          stroke="currentColor"
        >
          <path
            stroke-linecap="round"
            stroke-linejoin="round"
            d="M12 6v6h4.5m4.5 0a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z"
          />
        </svg>
        <p class="text-sm text-gray-400">Belum ada riwayat untuk kain ini</p>
      </div>
    {:else}
      <div class="max-h-[60vh] overflow-y-auto">
        <div class="space-y-2 py-1 pr-1">
          {#each riwayatList as item}
            {@const isRestock = item.tipe === "restock" || item.tipe === "stok_awal"}
            {@const isProduksi = item.tipe === "pemakaian_produksi"}
            <div
              class="flex items-start gap-3 rounded-xl border border-gray-100 p-3"
            >
              <!-- Icon -->
              <div
                class="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full {isRestock
                  ? 'bg-green-100'
                  : isProduksi
                    ? 'bg-blue-100'
                    : 'bg-orange-100'}"
              >
                {#if isRestock}
                  <svg
                    class="h-4 w-4 text-green-600"
                    xmlns="http://www.w3.org/2000/svg"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke-width="2.5"
                    stroke="currentColor"
                  >
                    <path
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      d="M12 4.5v15m7.5-7.5h-15"
                    />
                  </svg>
                {:else if isProduksi}
                  <svg
                    class="h-4 w-4 text-blue-600"
                    xmlns="http://www.w3.org/2000/svg"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke-width="2"
                    stroke="currentColor"
                  >
                    <path
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      d="M7.848 8.25l1.536.887M7.848 8.25a3 3 0 1 1-5.196-3 3 3 0 0 1 5.196 3Zm1.536.887a2.165 2.165 0 0 1 1.083 1.839c.005.351.054.695.14 1.024M9.384 9.137l2.077 1.199M7.848 15.75l1.536-.887m-1.536.887a3 3 0 1 1-5.196 3 3 3 0 0 1 5.196-3Zm1.536-.887a2.165 2.165 0 0 1 1.083-1.838c.5-.243.98-.54 1.433-.885M9.384 14.863l7.229-4.173M14.352 8.25l1.536.887M14.352 8.25a3 3 0 1 1 5.196-3 3 3 0 0 1-5.196 3Zm1.536.887a2.165 2.165 0 0 0-1.083 1.839c-.005.351-.054.695-.14 1.024m1.223-2.863 2.077 1.199m0 3.328-2.077 1.2m0 0-1.536.887M19.464 15.75l-1.536-.887m0 0a2.165 2.165 0 0 0-1.083-1.838 8.92 8.92 0 0 1-1.433-.885M16.615 14.863l-7.229-4.173"
                    />
                  </svg>
                {:else}
                  <svg
                    class="h-4 w-4 text-orange-600"
                    xmlns="http://www.w3.org/2000/svg"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke-width="2.5"
                    stroke="currentColor"
                  >
                    <path
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      d="M5 12h14"
                    />
                  </svg>
                {/if}
              </div>

              <!-- Content -->
              <div class="min-w-0 flex-1">
                <div class="flex items-center justify-between gap-2">
                  <span
                    class="text-xs font-semibold {isRestock
                      ? 'text-green-700'
                      : isProduksi
                        ? 'text-blue-700'
                        : 'text-orange-700'}"
                  >
                    {item.tipe === "stok_awal"
                      ? "Stok Awal"
                      : isRestock
                      ? "Restock"
                      : isProduksi
                        ? "Pemakaian Produksi"
                        : "Pengurangan Manual"}
                  </span>
                  <span
                    class="shrink-0 text-sm font-bold tabular-nums {isRestock
                      ? 'text-green-600'
                      : 'text-red-600'}"
                  >
                    {isRestock ? "+" : "−"}{item.jumlah.toLocaleString("id-ID")}
                    <span class="text-xs font-normal text-gray-400"
                      >{riwayatKain?.satuan}</span
                    >
                  </span>
                </div>

                {#if item.catatan}
                  <p class="mt-0.5 text-xs text-gray-600">{item.catatan}</p>
                {/if}

                {#if isRestock && (item.tanggal_beli || item.supplier || item.harga_per_unit)}
                  <div class="mt-2 grid gap-2 text-[11px] text-gray-500 sm:grid-cols-3">
                    {#if item.tanggal_beli}
                      <div class="rounded-lg bg-gray-50 px-2 py-1.5">
                        <p class="text-gray-400">Tanggal beli</p>
                        <p class="font-medium text-gray-700">
                          {formatTanggalBeli(item.tanggal_beli)}
                        </p>
                      </div>
                    {/if}
                    {#if item.supplier}
                      <div class="rounded-lg bg-gray-50 px-2 py-1.5">
                        <p class="text-gray-400">Supplier</p>
                        <p class="font-medium text-gray-700">{item.supplier}</p>
                      </div>
                    {/if}
                    {#if item.harga_per_unit}
                      <div class="rounded-lg bg-gray-50 px-2 py-1.5">
                        <p class="text-gray-400">Harga beli</p>
                        <p class="font-medium text-gray-700">
                          {formatRupiah(item.harga_per_unit)} / {riwayatKain?.satuan}
                        </p>
                      </div>
                    {/if}
                  </div>
                {/if}

                <div class="mt-1 flex items-center gap-2 text-[11px] text-gray-400">
                  <span
                    >{item.stok_sebelum.toLocaleString("id-ID")} →
                    <span
                      class="font-medium {item.stok_sesudah > item.stok_sebelum
                        ? 'text-green-600'
                        : 'text-red-500'}"
                      >{item.stok_sesudah.toLocaleString("id-ID")}</span
                    >
                    {riwayatKain?.satuan}</span
                  >
                  <span class="text-gray-300">·</span>
                  <span>{formatTanggal(item.timestamp)}</span>
                </div>
                {#if item.jumlah_dikoreksi != null && item.jumlah_dikoreksi !== item.jumlah}
                  <p class="mt-1 text-xs font-medium text-orange-700">
                    {item.jumlah_dikoreksi === 0
                      ? "Restock dibatalkan"
                      : `Dikoreksi menjadi ${item.jumlah_dikoreksi.toLocaleString("id-ID")} ${riwayatKain?.satuan}`}
                  </p>
                {/if}
                {#if bisaDikoreksi(item)}
                  <Button variant="outline" size="sm" class="mt-2 h-7 px-2 text-xs" onclick={() => bukaKoreksi(item)}>
                    Koreksi
                  </Button>
                {/if}
              </div>
            </div>
          {/each}
        </div>
      </div>
    {/if}

    {#if !riwayatLoading && riwayatList.length > 0 && (riwayatPage > 1 || riwayatHasNext)}
      <div class="mt-4 flex items-center justify-end gap-2 border-t border-gray-100 pt-3">
        <Button variant="outline" size="sm" disabled={riwayatPage === 1 || riwayatPageLoading} onclick={previousRiwayatPage}>Sebelumnya</Button>
        <span class="text-xs text-gray-500">Halaman {riwayatPage}</span>
        <Button variant="outline" size="sm" disabled={!riwayatHasNext || riwayatPageLoading} onclick={nextRiwayatPage}>{riwayatPageLoading ? "Memuat..." : "Berikutnya"}</Button>
      </div>
    {/if}

    <Dialog.Footer>
      <Button variant="outline" onclick={() => (openRiwayat = false)}>
        Tutup
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
