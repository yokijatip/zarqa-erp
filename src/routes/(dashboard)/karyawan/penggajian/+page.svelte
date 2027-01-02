<script lang="ts">
  import ChevronDownIcon from "@lucide/svelte/icons/chevron-down";
  import { kasGajiCache } from "$lib/stores/data-cache.svelte";
  import { tanggalLokal } from "$lib/utils";
  import {
    getPenggajianPeriode,
    getUpahTertinggal,
    hitungGajiKaryawan,
    simpanPembayaranGaji,
    getPembayaranGajiPeriode,
    type TarifCetakInput
  } from "$lib/firebase/penggajian";
  import { getKaryawanList, ROLE_LABEL } from "$lib/firebase/karyawan";
  import { getModelBajuList } from "$lib/firebase/model-baju";
  import { getModelHijabList } from "$lib/firebase/model-hijab";
  import { isKaryawanManager, currentUser } from "$lib/stores/auth.store";
  import { type DateRange, getPeriodRange } from "$lib/period";
  import type { UserProfile, DivisiProduksi, TipePenggajian, ModelBaju, ModelHijab } from "$lib/types";
  import PeriodSelector from "$lib/components/period-selector.svelte";
  import { kopDokumen, judulBagian, temaTabel, footerHalaman, rupiahPdf, PDF_WARNA, MARGIN_X } from "$lib/pdf/pdf-style";
  import * as Dialog from "$lib/components/ui/dialog";
  import * as Table from "$lib/components/ui/table";
  import * as Select from "$lib/components/ui/select/index.js";
  import { Button } from "$lib/components/ui/button";
  import { Input } from "$lib/components/ui/input";
  import StatCard from "$lib/components/StatCard.svelte";
  import BanknoteIcon from "@lucide/svelte/icons/banknote";
  import ScissorsIcon from "@lucide/svelte/icons/scissors";
  import ShirtIcon from "@lucide/svelte/icons/shirt";
  import FlameIcon from "@lucide/svelte/icons/flame";
  import PackageIcon from "@lucide/svelte/icons/package";
  import { sisaBelumDibayar } from "$lib/gaji-tercakup";
  import DownloadIcon from "@lucide/svelte/icons/download";
  import PrinterIcon from "@lucide/svelte/icons/printer";
  import CheckIcon from "@lucide/svelte/icons/check";
  import AlertTriangleIcon from "@lucide/svelte/icons/triangle-alert";

  // ── State ──────────────────────────────────────────────────────────
  let dateRange = $state<DateRange>(getPeriodRange("minggu_ini"));
  let data = $state<Awaited<ReturnType<typeof getPenggajianPeriode>>>([]);
  let karyawanList = $state<UserProfile[]>([]);
  let modelBajuList = $state<ModelBaju[]>([]);
  let pembayaranList = $state<Awaited<ReturnType<typeof getPembayaranGajiPeriode>>>([]);
  let tertinggal = $state<Awaited<ReturnType<typeof getUpahTertinggal>>>([]);
  let muatanKe = 0;
  let loading = $state(true);
  let errorMsg = $state<string | null>(null);
  let exportingPdf = $state(false);
  let exportingRekap = $state(false);
  let payrollMode = $state<"produksi" | "reguler">("produksi");

  // Filter tabs
  let activeTab = $state<TipePenggajian | "all">("all");
  let activeDivisi = $state<DivisiProduksi | "all">("all");

  // Dialog cetak
  let cetakDialogOpen = $state(false);
  let selectedKaryawan = $state<(typeof data)[0] | null>(null);
  let regulerDialogOpen = $state(false);
  let selectedReguler = $state<UserProfile | null>(null);
  let nominalReguler = $state("");
  let catatanReguler = $state("");
  let tarifInputs = $state<Array<{ nama_model: string; tarif: string }>>([]);
  let calculatedSalary = $state<ReturnType<typeof hitungGajiKaryawan> | null>(null);

  // Status daftar gaji (sudah dicetak / belum)
  let printedSet = $state<Set<string>>(new Set());

  const DIVISI_CONFIG: Record<DivisiProduksi, { label: string; icon: typeof ScissorsIcon; color: string }> = {
    Cutting: { label: "Cutting", icon: ScissorsIcon, color: "blue" },
    Jahit: { label: "Jahit", icon: ShirtIcon, color: "purple" },
    Steam: { label: "Steam", icon: FlameIcon, color: "orange" },
  };

  const TIPE_LABEL: Record<TipePenggajian, string> = {
    harian: "Harian",
    mingguan: "Mingguan",
    bulanan: "Bulanan",
    tahunan: "Tahunan",
  };
  const TIPE_OPTIONS: TipePenggajian[] = [
    "harian",
    "mingguan",
    "bulanan",
    "tahunan",
  ];
  const DIVISI_OPTIONS: DivisiProduksi[] = ["Cutting", "Jahit", "Steam"];

  // ── Derived ────────────────────────────────────────────────────────
  let karyawanMap = $derived(new Map(karyawanList.map(k => [k.uid, k])));
  let modelHijabList = $state<ModelHijab[]>([]);
  // Tarif per nama model; model baju menang bila nama sama.
  type TarifModel = Partial<Pick<ModelBaju, "tarif_cutting" | "tarif_jahit" | "tarif_steam">>;
  let modelBajuMap = $derived(
    new Map<string, TarifModel>([
      ...modelHijabList.map((m) => [m.nama_hijab, { tarif_cutting: m.tarif_cutting, tarif_jahit: m.tarif_jahit, tarif_steam: m.tarif_steam }] as [string, TarifModel]),
      ...modelBajuList.map((m) => [m.nama_model, m] as [string, TarifModel]),
    ]),
  );

  const PRODUKSI_ROLES = new Set(["kepala_cutting", "kepala_jahit", "kepala_steam"]);
  const DIVISI_ROLE: Record<DivisiProduksi, UserProfile["role"]> = {
    Cutting: "kepala_cutting",
    Jahit: "kepala_jahit",
    Steam: "kepala_steam",
  };

  function isProduksiPayrollRow(row: Awaited<ReturnType<typeof getPenggajianPeriode>>[number], employeeMap: Map<string, UserProfile>): boolean {
    const employee = employeeMap.get(row.uid);
    return !!employee && employee.role === DIVISI_ROLE[row.divisi];
  }

  let karyawanReguler = $derived.by(() =>
    karyawanList
      .filter((k) =>
        k.status_kerja !== "nonaktif" &&
        !PRODUKSI_ROLES.has(k.role) &&
        k.role !== "developer" &&
        k.role !== "owner"
      )
      .sort((a, b) => a.name.localeCompare(b.name)),
  );

  let selectedUid = $state("all");

  // Pilihan di dropdown karyawan mengikuti filter divisi & jenis gaji.
  let daftarPilihan = $derived(
    data.filter((d) => {
      const k = karyawanMap.get(d.uid);
      return (activeTab === "all" || k?.tipe_penggajian === activeTab)
        && (activeDivisi === "all" || d.divisi === activeDivisi);
    }),
  );

  let filteredData = $derived(
    selectedUid === "all" ? daftarPilihan : daftarPilihan.filter((d) => d.uid === selectedUid),
  );

  let stats = $derived.by(() => {
    // Total pekerjaan semua divisi; harus sama dengan jumlah pcs di tiap kartu karyawan.
    const totalPcs = filteredData.reduce((sum, d) => sum + d.total_pcs, 0);
    const totalKaryawan = new Set(filteredData.map(d => d.uid)).size;
    const belumDicetak = filteredData.filter(d => !printedSet.has(d.uid)).length;
    return { totalPcs, totalKaryawan, belumDicetak };
  });

  let regulerStats = $derived.by(() => {
    const totalKaryawan = karyawanReguler.length;
    const totalGaji = karyawanReguler.reduce((sum, k) => sum + (k.gaji_pokok ?? 0), 0);
    const belumDicetak = karyawanReguler.filter((k) => !printedSet.has(k.uid)).length;
    return { totalKaryawan, totalGaji, belumDicetak };
  });

  let periodeLabel = $derived.by(() => {
    if (!dateRange) return "Semua Data";
    const fmt = (d: Date) => d.toLocaleDateString("id-ID", { day: "2-digit", month: "short", year: "numeric" });
    return `${fmt(dateRange.start)} — ${fmt(dateRange.end)}`;
  });

  function belumDibayar(row: (typeof data)[0], bayar = pembayaranList): (typeof data)[0] {
    return sisaBelumDibayar(row, bayar);
  }

  // ── Helpers ────────────────────────────────────────────────────────
  function rupiah(n: number): string {
    return `Rp${Math.round(n).toLocaleString("id-ID")}`;
  }

  function formatDate(dateStr: string): string {
    // Convert "09 Agt 2026 14:30" format to display
    return dateStr;
  }

  async function cekTertinggal(ke: number) {
    tertinggal = [];
    if (!dateRange) return;
    try {
      const rows = await getUpahTertinggal(dateRange.start);
      if (ke === muatanKe) tertinggal = rows;
    } catch (e) {
      console.error(e);
      if (ke === muatanKe) errorMsg = "Gagal memeriksa upah lama yang belum dibayar. Klik Refresh.";
    }
  }

  function rentangKerja(row: (typeof data)[0]): { start: Date; end: Date } {
    const waktu = row.breakdown.flatMap((b) => b.waktu ?? []);
    const start = new Date(waktu.reduce((a, b) => Math.min(a, b)));
    const end = new Date(waktu.reduce((a, b) => Math.max(a, b)));
    start.setHours(0, 0, 0, 0);
    end.setHours(23, 59, 59, 999);
    return { start, end };
  }

  const tglPendek = (d: Date) => d.toLocaleDateString("id-ID", { day: "numeric", month: "short" });

  async function load() {
    // Ganti periode cepat-cepat: hasil muatan lama tidak boleh menimpa yang baru.
    const ke = ++muatanKe;
    loading = true;
    errorMsg = null;
    cekTertinggal(ke);
    try {
      const [penggajian, karyawan, pembayaran, models, hijabList] = await Promise.all([
        getPenggajianPeriode(dateRange),
        getKaryawanList(),
        getPembayaranGajiPeriode(dateRange),
        getModelBajuList(),
        getModelHijabList(false),
      ]);
      if (ke !== muatanKe) return;
      karyawanList = karyawan;
      pembayaranList = pembayaran;
      modelBajuList = models;
      modelHijabList = hijabList;
      const employeeMap = new Map(karyawan.map((k) => [k.uid, k]));
      // Karyawan nonaktif hanya tampil selama upahnya belum lunas.
      data = penggajian.filter((row) =>
        isProduksiPayrollRow(row, employeeMap) &&
        (employeeMap.get(row.uid)?.status_kerja !== "nonaktif" || sisaBelumDibayar(row, pembayaran).total_pcs > 0),
      );

      const paidSet = new Set<string>();
      for (const p of pembayaran) {
        if (p.karyawan_uid) {
          paidSet.add(p.karyawan_uid);
        }
      }
      for (const row of data) {
        if (belumDibayar(row, pembayaran).total_pcs > 0) paidSet.delete(row.uid);
        else paidSet.add(row.uid);
      }
      printedSet = paidSet;
    } catch (e) {
      console.error(e);
      if (ke === muatanKe) errorMsg = "Gagal memuat data penggajian.";
    } finally {
      if (ke === muatanKe) loading = false;
    }
  }

  $effect(() => {
    dateRange;
    load();
  });

  // ── Dialog Cetak ──────────────────────────────────────────────────
  function bukaDialogCetak(baris: (typeof data)[0]) {
    // Masih ada yang belum dibayar: hanya itu yang dihitung. Selain itu cetak ulang semuanya.
    const sisa = belumDibayar(baris);
    const k = sisa.total_pcs > 0 ? sisa : baris;
    selectedKaryawan = k;
    // Inisialisasi tarif inputs dari breakdown (unique per model)
    // Jika model baju memiliki tarif default per divisi, isi sebagai nilai awal
    const uniqueModels = [...new Set(k.breakdown.map(b => b.nama_model))];
    tarifInputs = uniqueModels.map(modelName => {
      const mObj = modelBajuMap.get(modelName);
      let defaultTarif = "";
      if (mObj) {
        if (k.divisi === "Cutting" && mObj.tarif_cutting) defaultTarif = String(mObj.tarif_cutting);
        else if (k.divisi === "Jahit" && mObj.tarif_jahit) defaultTarif = String(mObj.tarif_jahit);
        else if (k.divisi === "Steam" && mObj.tarif_steam) defaultTarif = String(mObj.tarif_steam);
      }
      // Cetak ulang memakai tarif yang benar-benar dibayarkan.
      const dibayar = sisa.total_pcs > 0 ? undefined : pembayaranList
        .find((p) => p.karyawan_uid === k.uid && p.divisi === k.divisi)
        ?.detail_per_model.find((d) => d.nama_model === modelName);
      return {
        nama_model: modelName,
        tarif: dibayar ? String(dibayar.tarif) : defaultTarif,
      };
    });
    calculatedSalary = null;
    cetakDialogOpen = true;
  }

  function bukaDialogReguler(k: UserProfile) {
    selectedReguler = k;
    nominalReguler = String(k.gaji_pokok ?? 0);
    catatanReguler = "";
    regulerDialogOpen = true;
  }

  function hitungTotal() {
    if (!selectedKaryawan) return;
    const tarifList: TarifCetakInput[] = tarifInputs.map(t => ({
      nama_model: t.nama_model,
      tarif_per_pcs: Number(t.tarif) || 0,
    }));
    calculatedSalary = hitungGajiKaryawan(selectedKaryawan, tarifList);
  }

  $effect(() => {
    // Recalculate whenever tarif changes
    tarifInputs;
    if (cetakDialogOpen) {
      hitungTotal();
    }
  });

  // ── Export PDF ─────────────────────────────────────────────────────
  async function exportPdf() {
    if (!selectedKaryawan || !calculatedSalary) return;

    exportingPdf = true;
    try {
      const { jsPDF } = await import("jspdf");
      const autoTable = (await import("jspdf-autotable")).default;

      const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
      const pageWidth = doc.internal.pageSize.getWidth();

      let cursorY = kopDokumen(doc, {
        judul: "Slip Gaji Karyawan",
        keterangan: [`Periode ${periodeLabel}`],
      });

      // Kartu ringkasan: nama, divisi, pcs di kiri; total gaji di kanan
      const kartuLebar = pageWidth - MARGIN_X * 2;
      doc.setFillColor(...PDF_WARNA.indigoSoft);
      doc.roundedRect(MARGIN_X, cursorY, kartuLebar, 26, 2, 2, "F");
      doc.setFont("helvetica", "bold");
      doc.setFontSize(13);
      doc.setTextColor(...PDF_WARNA.ink);
      doc.text(selectedKaryawan.nama, MARGIN_X + 5, cursorY + 9);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(9.5);
      doc.setTextColor(...PDF_WARNA.soft);
      doc.text(
        `${selectedKaryawan.divisi}  ·  ${selectedKaryawan.total_pcs.toLocaleString("id-ID")} pcs  ·  ${selectedKaryawan.jumlah_batch} batch`,
        MARGIN_X + 5,
        cursorY + 16,
      );
      doc.setFontSize(8.5);
      doc.text("Total gaji", pageWidth - MARGIN_X - 5, cursorY + 8, { align: "right" });
      doc.setFont("helvetica", "bold");
      doc.setFontSize(16);
      doc.setTextColor(...PDF_WARNA.indigo);
      doc.text(rupiahPdf(calculatedSalary.total_gaji), pageWidth - MARGIN_X - 5, cursorY + 18, { align: "right" });
      cursorY += 36;

      cursorY = judulBagian(doc, "Rincian pekerjaan per model", cursorY);

      // Tiap model: baris judul model, baris per warna/ukuran, baris subtotal
      const body: any[][] = [];
      for (const d of calculatedSalary.detail_per_model) {
        body.push([
          { content: `${d.nama_model}  (tarif ${rupiahPdf(d.tarif)} / pcs)`, colSpan: 5, styles: { fontStyle: "bold", fillColor: PDF_WARNA.indigoSoft, textColor: PDF_WARNA.indigo } },
        ]);
        for (const w of d.detail_warna_ukuran) {
          body.push([w.nama_warna ?? "-", w.ukuran, String(w.pcs), rupiahPdf(d.tarif), rupiahPdf(w.pcs * d.tarif)]);
        }
        body.push([
          { content: `Subtotal ${d.nama_model}`, colSpan: 2, styles: { fontStyle: "bold", halign: "right" } },
          { content: String(d.total_pcs), styles: { fontStyle: "bold", halign: "center" } },
          "",
          { content: rupiahPdf(d.subtotal), styles: { fontStyle: "bold", halign: "right" } },
        ]);
      }

      const tema = temaTabel();
      autoTable(doc, {
        ...tema,
        startY: cursorY,
        head: [["Warna", "Ukuran", "Pcs", "Tarif / pcs", "Jumlah"]],
        body,
        foot: [[
          { content: "TOTAL GAJI", colSpan: 2, styles: { halign: "right" } },
          { content: String(selectedKaryawan.total_pcs), styles: { halign: "center" } },
          "",
          { content: rupiahPdf(calculatedSalary.total_gaji), styles: { halign: "right" } },
        ]],
        showFoot: "lastPage",
        alternateRowStyles: undefined,
        didParseCell: (data: any) => {
          if (data.section === "head" || data.section === "foot") {
            const rata = [ "left", "center", "center", "right", "right" ][data.column.index];
            data.cell.styles.halign = rata;
          }
        },
        columnStyles: {
          0: { cellWidth: 60 },
          1: { cellWidth: 24, halign: "center" },
          2: { cellWidth: 20, halign: "center" },
          3: { cellWidth: 38, halign: "right" },
          4: { halign: "right" },
        },
      });

      cursorY = ((doc as any).lastAutoTable?.finalY ?? cursorY) + 14;

      // Tanda tangan: dua kotak berdampingan
      if (cursorY > 235) {
        doc.addPage();
        cursorY = 24;
      }
      const kolom = (kartuLebar - 10) / 2;
      const tandaTangan = (x: number, peran: string) => {
        doc.setFont("helvetica", "normal");
        doc.setFontSize(9);
        doc.setTextColor(...PDF_WARNA.soft);
        doc.text(peran, x, cursorY);
        doc.setDrawColor(...PDF_WARNA.garis);
        doc.line(x, cursorY + 24, x + kolom, cursorY + 24);
        doc.text("Nama & tanda tangan", x, cursorY + 29);
      };
      tandaTangan(MARGIN_X, "Dibayar oleh");
      tandaTangan(MARGIN_X + kolom + 10, "Diterima oleh");

      footerHalaman(doc);

      // Simpan status pembayaran ke Firestore agar persisten setelah refresh
      let activeUser: any = null;
      const unsub = currentUser.subscribe(u => (activeUser = u));
      unsub();

      // Cetak ulang hanya mengunduh slip; pembayaran tidak dicatat dua kali.
      if (!printedSet.has(selectedKaryawan.uid)) {
        await simpanPembayaranGaji({
          karyawan_uid: selectedKaryawan.uid,
          karyawan_nama: selectedKaryawan.nama,
          divisi: selectedKaryawan.divisi,
          periode_start: (dateRange?.start ?? new Date(0)).toISOString(),
          periode_end: dateRange ? dateRange.end.toISOString() : new Date().toISOString(),
          total_pcs: selectedKaryawan.total_pcs,
          total_gaji: calculatedSalary.total_gaji,
          detail_per_model: calculatedSalary.detail_per_model.map(d => ({
            nama_model: d.nama_model,
            total_pcs: d.total_pcs,
            tarif: d.tarif,
            subtotal: d.subtotal,
          })),
          created_by_uid: activeUser?.uid,
          created_by_nama: activeUser?.name || activeUser?.email || "Admin",
        }, { waktuKerja: selectedKaryawan.breakdown.flatMap((b) => b.waktu ?? []) });
      }
      kasGajiCache.invalidate();
      doc.save(`gaji-${selectedKaryawan.nama.replace(/\s+/g, '-')}-${tanggalLokal()}.pdf`);

      // Tandai sudah dicetak
      cetakDialogOpen = false;
      await load();
    } catch (e) {
      console.error("Gagal membuat PDF:", e);
      errorMsg = e instanceof Error ? e.message : "Gagal membuat PDF.";
      cetakDialogOpen = false;
    } finally {
      exportingPdf = false;
    }
  }

  async function exportRegulerPdf() {
    if (!selectedReguler) return;
    const nominal = Number(nominalReguler) || 0;
    if (nominal <= 0) {
      errorMsg = "Nominal gaji reguler harus lebih dari 0.";
      return;
    }

    exportingPdf = true;
    try {
      const { jsPDF } = await import("jspdf");
      const autoTable = (await import("jspdf-autotable")).default;
      const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
      const pageWidth = doc.internal.pageSize.getWidth();
      const marginX = 14;

      let y = kopDokumen(doc, {
        judul: "Slip Gaji Karyawan Reguler",
        keterangan: [`Periode ${periodeLabel}`],
      });
      y = judulBagian(doc, "Data penerima", y);

      autoTable(doc, {
        ...temaTabel(),
        startY: y + 1,
        head: [["Komponen", "Keterangan"]],
        body: [
          ["Nama", selectedReguler.name],
          ["Email", selectedReguler.email],
          ["Jabatan", ROLE_LABEL[selectedReguler.role] ?? selectedReguler.role.replaceAll("_", " ")],
          ["Divisi", selectedReguler.divisi || selectedReguler.jabatan || "-"],
          ["Tipe penggajian", selectedReguler.tipe_penggajian ? TIPE_LABEL[selectedReguler.tipe_penggajian] : "Reguler"],
          ["Catatan", catatanReguler || "-"],
        ],
        foot: [["Total gaji", rupiahPdf(nominal)]],
        showFoot: "lastPage",
        alternateRowStyles: undefined,
        columnStyles: { 0: { cellWidth: 50, fontStyle: "bold" } },
      });

      const yTtd = ((doc as any).lastAutoTable?.finalY ?? y) + 16;
      doc.setFont("helvetica", "normal");
      doc.setFontSize(9);
      doc.setTextColor(...PDF_WARNA.soft);
      doc.text("Diterima oleh", pageWidth - marginX - 60, yTtd);
      doc.setDrawColor(...PDF_WARNA.garis);
      doc.line(pageWidth - marginX - 60, yTtd + 24, pageWidth - marginX, yTtd + 24);
      doc.text("Nama & tanda tangan", pageWidth - marginX - 60, yTtd + 29);

      footerHalaman(doc);


      let activeUser: any = null;
      const unsub = currentUser.subscribe(u => (activeUser = u));
      unsub();

      // Cetak ulang hanya mengunduh slip; pembayaran tidak dicatat dua kali.
      if (!printedSet.has(selectedReguler.uid)) {
        await simpanPembayaranGaji({
          karyawan_uid: selectedReguler.uid,
          karyawan_nama: selectedReguler.name,
          divisi: selectedReguler.divisi || selectedReguler.jabatan || "Karyawan Reguler",
          periode_start: dateRange ? dateRange.start.toISOString() : new Date().toISOString(),
          periode_end: dateRange ? dateRange.end.toISOString() : new Date().toISOString(),
          total_pcs: 0,
          total_gaji: nominal,
          detail_per_model: [],
          created_by_uid: activeUser?.uid,
          created_by_nama: activeUser?.name || activeUser?.email || "Admin",
        }, { satuPerBulan: selectedReguler.tipe_penggajian === "bulanan" });
      }
      kasGajiCache.invalidate();
      doc.save(`gaji-reguler-${selectedReguler.name.replace(/\s+/g, "-")}-${tanggalLokal()}.pdf`);

      printedSet.add(selectedReguler.uid);
      printedSet = new Set(printedSet);
      regulerDialogOpen = false;
    } catch (e) {
      console.error("Gagal membuat PDF reguler:", e);
      errorMsg = e instanceof Error ? e.message : "Gagal membuat PDF gaji reguler.";
      regulerDialogOpen = false;
    } finally {
      exportingPdf = false;
    }
  }

  // ── Export PDF Rekap Keseluruhan ───────────────────────────────────
  async function exportRekapKeseluruhanPdf() {
    if (data.length === 0) return;
    exportingRekap = true;
    try {
      const { jsPDF } = await import("jspdf");
      const autoTable = (await import("jspdf-autotable")).default;

      const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
      const pageWidth = doc.internal.pageSize.getWidth();
      const marginX = 14;

      const kopY = kopDokumen(doc, {
        judul: "Rekap Gaji Karyawan Produksi",
        keterangan: [`Periode ${periodeLabel}`],
      });
      const awalTabelY = judulBagian(doc, "Ringkasan per karyawan", kopY) + 1;

      let totalGajiSemua = 0;
      const totalPcsSemua = stats.totalPcs;

      const rows = data.map((d, index) => {
        const k = karyawanMap.get(d.uid);
        const sudahDibayar = printedSet.has(d.uid);
        const bayar = pembayaranList.filter(p => p.karyawan_uid === d.uid && p.divisi === d.divisi);
        const sisa = belumDibayar(d);

        let totalGajiKaryawan = bayar.reduce((sum, p) => sum + p.total_gaji, 0);
        const rincian = bayar
          .flatMap(p => p.detail_per_model ?? [])
          .map(m => `${m.nama_model} (${m.total_pcs} pcs @ ${rupiah(m.tarif)})`);

        if (sisa.total_pcs > 0) {
          // Sisa yang belum dibayar diperkirakan dari tarif default model.
          const tarifList: TarifCetakInput[] = [...new Set(sisa.breakdown.map(b => b.nama_model))].map(modelName => {
            const mObj = modelBajuMap.get(modelName);
            let t = 0;
            if (mObj) {
              if (d.divisi === "Cutting") t = mObj.tarif_cutting ?? 0;
              else if (d.divisi === "Jahit") t = mObj.tarif_jahit ?? 0;
              else if (d.divisi === "Steam") t = mObj.tarif_steam ?? 0;
            }
            return { nama_model: modelName, tarif_per_pcs: t };
          });
          const cal = hitungGajiKaryawan(sisa, tarifList);
          totalGajiKaryawan += cal.total_gaji;
          rincian.push(...cal.detail_per_model
            .map(m => `${m.nama_model} (${m.total_pcs} pcs${m.tarif > 0 ? ` @ ${rupiah(m.tarif)}` : ""})`));
        }
        const rincianTarifStr = rincian.join(", ");

        totalGajiSemua += totalGajiKaryawan;

        return [
          String(index + 1),
          d.nama,
          d.divisi,
          k?.tipe_penggajian ? TIPE_LABEL[k.tipe_penggajian] : "—",
          `${d.total_pcs} pcs`,
          rincianTarifStr || "—",
          rupiah(totalGajiKaryawan),
          sudahDibayar ? "Sudah Dibayar" : bayar.length > 0 ? "Sebagian" : "Belum Dibayar",
        ];
      });

      autoTable(doc, {
        ...temaTabel(),
        startY: awalTabelY,
        head: [["No", "Nama Karyawan", "Divisi", "Tipe", "Total Pcs", "Rincian Pekerjaan & Tarif", "Total Gaji", "Status"]],
        body: rows,
        foot: [
          ["", "TOTAL", "", "", `${totalPcsSemua} pcs`, "", rupiah(totalGajiSemua), `${printedSet.size}/${data.length} Dibayar`],
        ],
        showFoot: "lastPage",
        styles: { ...temaTabel().styles, fontSize: 8 },
        columnStyles: {
          0: { halign: "center", cellWidth: 10 },
          1: { cellWidth: 32 },
          2: { cellWidth: 18 },
          3: { cellWidth: 18 },
          4: { halign: "center", cellWidth: 20 },
          5: { cellWidth: 45 },
          6: { halign: "right", cellWidth: 25 },
          7: { halign: "center", cellWidth: 22 },
        },
      });

      let cursorY = ((doc as any).lastAutoTable?.finalY ?? 100) + 14;

      if (cursorY > 230) {
        doc.addPage();
        cursorY = 18;
      }

      // Area tanda tangan
      doc.setFont("helvetica", "normal");
      doc.setFontSize(9);
      doc.setTextColor(...PDF_WARNA.soft);
      const lebarKolom = 60;
      for (const [x, peran, nama] of [
        [marginX, "Disetujui oleh", "Owner / Manager"],
        [pageWidth - marginX - lebarKolom, "Dibuat oleh", "Keuangan / HR"],
      ] as const) {
        doc.text(peran, x, cursorY + 6);
        doc.setDrawColor(...PDF_WARNA.garis);
        doc.line(x, cursorY + 28, x + lebarKolom, cursorY + 28);
        doc.text(nama, x, cursorY + 33);
      }

      footerHalaman(doc);

      const tanggal = tanggalLokal();
      doc.save(`rekap-gaji-keseluruhan-${tanggal}.pdf`);
    } catch (e) {
      console.error("Gagal membuat PDF rekap:", e);
      errorMsg = "Gagal membuat PDF rekapitulasi gaji.";
    } finally {
      exportingRekap = false;
    }
  }
</script>

{#if !$isKaryawanManager}
  <div class="flex flex-col items-center justify-center gap-3 py-24 text-center">
    <div class="flex h-14 w-14 items-center justify-center rounded-full bg-red-100">
      <svg class="h-7 w-7 text-red-400" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor">
        <path stroke-linecap="round" stroke-linejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 1 0-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 0 0 2.25-2.25v-6.75a2.25 2.25 0 0 0-2.25-2.25H6.75a2.25 2.25 0 0 0-2.25 2.25v6.75a2.25 2.25 0 0 0 2.25 2.25Z" />
      </svg>
    </div>
    <p class="font-semibold text-gray-700">Akses Ditolak</p>
    <p class="text-sm text-gray-400">Halaman ini hanya dapat diakses oleh Owner, HR, atau Developer.</p>
  </div>
{:else}

<!-- ── Header ─────────────────────────────────────────────────────── -->
<div class="mb-5 flex flex-wrap items-start justify-between gap-4">
  <div>
    <h1 class="text-xl font-semibold text-gray-900">Penggajian</h1>
    <p class="mt-0.5 text-sm text-gray-500">
      {payrollMode === "produksi"
        ? `Karyawan produksi berbasis hasil pcs pada periode: ${periodeLabel}`
        : `Karyawan reguler berbasis gaji pokok pada periode: ${periodeLabel}`}
    </p>
  </div>
  <div class="flex items-center gap-2 flex-wrap">
    <Button
      variant="default"
      onclick={exportRekapKeseluruhanPdf}
      disabled={payrollMode !== "produksi" || exportingRekap || data.length === 0}
    >
      <PrinterIcon class="h-4 w-4" />
      {exportingRekap ? "Memproses PDF..." : "Cetak Rekap Gaji Keseluruhan"}
    </Button>
    <PeriodSelector bind:dateRange defaultPeriod="minggu_ini" />
    <Button variant="outline" onclick={() => load()}>
      <svg class="h-3.5 w-3.5 {loading ? 'animate-spin' : ''}" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor">
        <path stroke-linecap="round" stroke-linejoin="round" d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M4.031 9.865a8.25 8.25 0 0 1 13.803-3.7l3.181 3.182m0-4.991v4.99" />
      </svg>
      Refresh
    </Button>
  </div>
</div>

{#if errorMsg}
  <div class="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{errorMsg}</div>
{/if}

{#if payrollMode === "produksi" && tertinggal.length > 0}
  <section class="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-4">
    <h2 class="text-sm font-semibold text-amber-900">Ada pekerjaan lama yang belum masuk slip</h2>
    <p class="mt-0.5 text-sm text-amber-800">Dikerjakan dalam 30 hari sebelum periode ini, tetapi belum dibayar lewat halaman ini.</p>
    <ul class="mt-3 divide-y divide-amber-200">
      {#each tertinggal as row (row.uid + row.divisi)}
        {@const rentang = rentangKerja(row)}
        <li class="flex flex-wrap items-center justify-between gap-2 py-2 text-sm text-amber-900">
          <span><span class="font-semibold">{row.nama}</span> · {row.divisi} · {row.total_pcs.toLocaleString("id-ID")} pcs · {[...new Set([tglPendek(rentang.start), tglPendek(rentang.end)])].join(" – ")}</span>
          <Button variant="outline" size="sm" onclick={() => { dateRange = rentang; selectedUid = "all"; }}>Buka periodenya</Button>
        </li>
      {/each}
    </ul>
  </section>
{/if}

<div class="mb-5 flex flex-wrap gap-2 rounded-xl border border-gray-100 bg-white p-2 shadow-sm sm:w-fit">
  <Button
    variant={payrollMode === "produksi" ? "default" : "ghost"}
    onclick={() => (payrollMode = "produksi")}
  >
    Produksi / Borongan
  </Button>
  <Button
    variant={payrollMode === "reguler" ? "default" : "ghost"}
    onclick={() => (payrollMode = "reguler")}
  >
        Karyawan Reguler
  </Button>
</div>

<!-- ── Stats ──────────────────────────────────────────────────────── -->
<div class="mb-5 grid grid-cols-2 gap-4 sm:grid-cols-3">
  {#if payrollMode === "produksi"}
    <StatCard title="Total Pcs" value={stats.totalPcs} icon={PackageIcon} {loading} footerSubtext="pcs dikerjakan, semua divisi" />
    <StatCard title="Karyawan Produksi" value={stats.totalKaryawan} icon={BanknoteIcon} {loading} footerSubtext="dalam periode ini" />
    <StatCard
      title="Belum Dibayar"
      value={stats.belumDicetak}
      icon={AlertTriangleIcon}
      {loading}
      footerSubtext={stats.belumDicetak > 0 ? "klik cetak untuk bayar" : "semua sudah dibayar"}
      class={stats.belumDicetak > 0 ? "border-amber-100 bg-amber-50" : "border-green-100 bg-green-50"}
      valueClass={stats.belumDicetak > 0 ? "text-amber-600" : "text-green-700"}
    />
  {:else}
    <StatCard title="Karyawan Reguler" value={regulerStats.totalKaryawan} icon={BanknoteIcon} {loading} footerSubtext="karyawan aktif" />
    <StatCard title="Estimasi Gaji" value={rupiah(regulerStats.totalGaji)} icon={PackageIcon} {loading} footerSubtext="dari gaji pokok" />
    <StatCard
      title="Belum Dibayar"
      value={regulerStats.belumDicetak}
      icon={AlertTriangleIcon}
      {loading}
      footerSubtext={regulerStats.belumDicetak > 0 ? "klik bayar untuk proses" : "semua sudah dibayar"}
      class={regulerStats.belumDicetak > 0 ? "border-amber-100 bg-amber-50" : "border-green-100 bg-green-50"}
      valueClass={regulerStats.belumDicetak > 0 ? "text-amber-600" : "text-green-700"}
    />
  {/if}
</div>

<!-- ── Filter Tabs ─────────────────────────────────────────────────── -->
{#if payrollMode === "produksi"}
<div class="mb-4 grid grid-cols-1 gap-3 lg:grid-cols-3">
  <div>
    <p class="mb-1 text-xs font-medium text-gray-500">Divisi</p>
    <Select.Root type="single" value={activeDivisi} onValueChange={(v) => { activeDivisi = (v ?? "all") as typeof activeDivisi; selectedUid = "all"; }}>
      <Select.Trigger class="w-full">{activeDivisi === "all" ? `Semua divisi (${data.length})` : `${DIVISI_CONFIG[activeDivisi].label} (${data.filter((d) => d.divisi === activeDivisi).length})`}</Select.Trigger>
      <Select.Content>
        <Select.Item value="all">Semua divisi ({data.length})</Select.Item>
        {#each DIVISI_OPTIONS as divisi}
          <Select.Item value={divisi}>{DIVISI_CONFIG[divisi].label} ({data.filter((d) => d.divisi === divisi).length})</Select.Item>
        {/each}
      </Select.Content>
    </Select.Root>
  </div>
  <div>
    <p class="mb-1 text-xs font-medium text-gray-500">Jenis gaji</p>
    <Select.Root type="single" value={activeTab} onValueChange={(v) => { activeTab = (v ?? "all") as typeof activeTab; selectedUid = "all"; }}>
      <Select.Trigger class="w-full">{activeTab === "all" ? `Semua jenis (${data.length})` : TIPE_LABEL[activeTab]}</Select.Trigger>
      <Select.Content>
        <Select.Item value="all">Semua jenis ({data.length})</Select.Item>
        {#each TIPE_OPTIONS as tipe}
          <Select.Item value={tipe}>{TIPE_LABEL[tipe]} ({data.filter((d) => karyawanMap.get(d.uid)?.tipe_penggajian === tipe).length})</Select.Item>
        {/each}
      </Select.Content>
    </Select.Root>
  </div>
  <div>
    <p class="mb-1 text-xs font-medium text-gray-500">Karyawan</p>
    <Select.Root type="single" value={selectedUid} onValueChange={(v) => (selectedUid = v ?? "all")}>
      <Select.Trigger class="w-full">{selectedUid === "all" ? `Semua karyawan (${daftarPilihan.length})` : (daftarPilihan.find((d) => d.uid === selectedUid)?.nama ?? "Pilih karyawan")}</Select.Trigger>
      <Select.Content class="max-h-72">
        <Select.Item value="all">Semua karyawan ({daftarPilihan.length})</Select.Item>
        {#each daftarPilihan as d (d.uid)}
          <Select.Item value={d.uid}>{d.nama} · {d.total_pcs} pcs</Select.Item>
        {/each}
      </Select.Content>
    </Select.Root>
  </div>
</div>

<!-- ── Tabel Karyawan ─────────────────────────────────────────────── -->
{#if loading}
  <div class="rounded-xl border border-gray-100 bg-white p-8">
    <div class="space-y-3">
      {#each Array(3) as _}
        <div class="h-12 w-full animate-pulse rounded bg-gray-100"></div>
      {/each}
    </div>
  </div>
{:else if filteredData.length === 0}
  <div class="flex flex-col items-center justify-center gap-3 rounded-xl border border-gray-100 bg-white py-16">
    <div class="flex h-14 w-14 items-center justify-center rounded-full bg-gray-100">
      <BanknoteIcon class="h-7 w-7 text-gray-300" />
    </div>
    <p class="text-sm font-medium text-gray-500">Belum ada karyawan yang menyelesaikan pcs</p>
    <p class="text-xs text-gray-400">pada periode ini</p>
  </div>
{:else}
  <div class="space-y-4">
    {#each filteredData as k}
      {@const karyawan = karyawanMap.get(k.uid)}
      {@const cfg = DIVISI_CONFIG[k.divisi]}
      {@const DivisiIcon = cfg.icon}
      {@const sudahDicetak = printedSet.has(k.uid)}
      <div class="rounded-xl border {sudahDicetak ? 'border-green-200 bg-green-50' : 'border-gray-100 bg-white'} p-4 shadow-sm">
        <div class="flex items-start justify-between gap-4">
          <div class="flex items-center gap-3">
            <div class="flex h-10 w-10 items-center justify-center rounded-full {sudahDicetak ? 'bg-green-100' : 'bg-gray-100'}">
              {#if sudahDicetak}
                <CheckIcon class="h-5 w-5 text-green-600" />
              {:else}
                <DivisiIcon class="h-5 w-5 text-gray-500" />
              {/if}
            </div>
            <div>
              <p class="font-semibold text-gray-800">{k.nama}</p>
              <div class="flex items-center gap-2 mt-0.5 flex-wrap">
                {#if karyawanMap.get(k.uid)?.status_kerja === "nonaktif"}
                  <span class="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-600">Nonaktif</span>
                {/if}
                <span class="rounded-full bg-{cfg.color}-50 px-2 py-0.5 text-xs font-medium text-{cfg.color}-700">
                  {cfg.label}
                </span>
                {#if karyawan?.tipe_penggajian}
                  <span class="rounded-full bg-purple-50 px-2 py-0.5 text-xs font-medium text-purple-700">
                    {TIPE_LABEL[karyawan.tipe_penggajian]}
                  </span>
                {/if}
                {#if sudahDicetak}
                  <span class="rounded-full bg-green-100 px-2 py-0.5 text-xs font-medium text-green-700">
                    Sudah Dibayar
                  </span>
                {:else}
                  <span class="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-700">
                    Belum Dibayar
                  </span>
                {/if}
              </div>
            </div>
          </div>
          <div class="text-right">
            <p class="text-sm font-semibold text-gray-800">{k.total_pcs} pcs</p>
            <p class="text-xs text-gray-500">{k.jumlah_batch} batch</p>
            {#if !printedSet.has(k.uid) && belumDibayar(k).total_pcs < k.total_pcs}
              <p class="text-xs font-medium text-amber-700">{belumDibayar(k).total_pcs} pcs belum dibayar</p>
            {/if}
          </div>
        </div>

        <!-- Breakdown detail per model, warna, ukuran, tanggal -->
        {#if k.breakdown.length > 0}
          <details class="group mt-3 border-t border-gray-100 pt-3">
            <summary class="flex cursor-pointer list-none items-center justify-between text-sm font-medium text-gray-600 hover:text-gray-900">
              <span>Lihat rincian pekerjaan ({k.breakdown.length} baris)</span>
              <ChevronDownIcon class="size-4 shrink-0 transition-transform group-open:rotate-180" />
            </summary>
            <div class="mt-3 max-h-80 overflow-auto">
              <Table.Root>
                <Table.Header>
                  <Table.Row class="bg-gray-50">
                    <Table.Head>Model</Table.Head>
                    <Table.Head>Warna</Table.Head>
                    <Table.Head class="text-center">Ukuran</Table.Head>
                    <Table.Head class="text-center">Pcs</Table.Head>
                    <Table.Head>Tanggal</Table.Head>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {#each k.breakdown as b}
                    <Table.Row>
                      <Table.Cell class="font-medium">{b.nama_model}</Table.Cell>
                      <Table.Cell class="text-gray-600">{b.nama_warna ?? "—"}</Table.Cell>
                      <Table.Cell class="text-center text-gray-600">{b.ukuran}</Table.Cell>
                      <Table.Cell class="text-center font-semibold">{b.pcs}</Table.Cell>
                      <Table.Cell class="text-xs text-gray-500">{formatDate(b.tanggal)}</Table.Cell>
                    </Table.Row>
                  {/each}
                </Table.Body>
              </Table.Root>
            </div>
          </details>
        {/if}

        <!-- Action -->
        <div class="mt-3 flex justify-end">
          <Button onclick={() => bukaDialogCetak(k)} variant={sudahDicetak ? "outline" : "default"}>
            <DownloadIcon class="h-4 w-4" />
            {sudahDicetak ? "Cetak Ulang PDF" : "Cetak & Bayar"}
          </Button>
        </div>
      </div>
    {/each}
  </div>
{/if}

{:else}
{#if loading}
  <div class="rounded-xl border border-gray-100 bg-white p-8">
    <div class="space-y-3">
      {#each Array(3) as _}
        <div class="h-12 w-full animate-pulse rounded bg-gray-100"></div>
      {/each}
    </div>
  </div>
{:else if karyawanReguler.length === 0}
  <div class="flex flex-col items-center justify-center gap-3 rounded-xl border border-gray-100 bg-white py-16">
    <div class="flex h-14 w-14 items-center justify-center rounded-full bg-gray-100">
      <BanknoteIcon class="h-7 w-7 text-gray-300" />
    </div>
    <p class="text-sm font-medium text-gray-500">Belum ada karyawan reguler aktif</p>
    <p class="text-xs text-gray-400">atur role dan gaji pokok dari data karyawan</p>
  </div>
{:else}
  <div class="rounded-xl border border-gray-100 bg-white shadow-sm">
    <Table.Root>
      <Table.Header>
        <Table.Row class="bg-gray-50">
          <Table.Head>Karyawan</Table.Head>
          <Table.Head>Role</Table.Head>
          <Table.Head>Info Kerja</Table.Head>
          <Table.Head>Tipe</Table.Head>
          <Table.Head class="text-right">Gaji Pokok</Table.Head>
          <Table.Head>Status</Table.Head>
          <Table.Head class="text-right">Aksi</Table.Head>
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {#each karyawanReguler as k}
          {@const sudahDicetak = printedSet.has(k.uid)}
          <Table.Row class={sudahDicetak ? "bg-green-50/70" : ""}>
            <Table.Cell>
              <div>
                <p class="font-semibold text-gray-900">{k.name}</p>
                <p class="text-xs text-gray-500">{k.email}</p>
              </div>
            </Table.Cell>
            <Table.Cell>
              <span class="rounded-full bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-700">
                {k.role.replaceAll("_", " ")}
              </span>
            </Table.Cell>
            <Table.Cell class="text-sm text-gray-600">
              {k.divisi || k.jabatan || "-"}
            </Table.Cell>
            <Table.Cell>
              <span class="rounded-full bg-purple-50 px-2 py-0.5 text-xs font-medium text-purple-700">
                {k.tipe_penggajian ? TIPE_LABEL[k.tipe_penggajian] : "Reguler"}
              </span>
            </Table.Cell>
            <Table.Cell class="text-right font-semibold">
              {rupiah(k.gaji_pokok ?? 0)}
            </Table.Cell>
            <Table.Cell>
              {#if sudahDicetak}
                <span class="rounded-full bg-green-100 px-2 py-0.5 text-xs font-medium text-green-700">Sudah Dibayar</span>
              {:else}
                <span class="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-700">Belum Dibayar</span>
              {/if}
            </Table.Cell>
            <Table.Cell class="text-right">
              <Button size="sm" variant={sudahDicetak ? "outline" : "default"} onclick={() => bukaDialogReguler(k)}>
                <DownloadIcon class="h-4 w-4" />
                {sudahDicetak ? "Cetak Ulang" : "Bayar"}
              </Button>
            </Table.Cell>
          </Table.Row>
        {/each}
      </Table.Body>
    </Table.Root>
  </div>
{/if}
{/if}

{/if}

<!-- ── Dialog: Cetak Gaji ─────────────────────────────────────────── -->
<Dialog.Root bind:open={cetakDialogOpen}>
  <Dialog.Content class="max-w-2xl">
    <Dialog.Header>
      <Dialog.Title>
        Cetak Gaji: {selectedKaryawan?.nama}
      </Dialog.Title>
      <Dialog.Description>
        Masukkan tarif per pcs untuk setiap model yang dikerjakan.
      </Dialog.Description>
    </Dialog.Header>

    {#if selectedKaryawan}
      <div class="space-y-4">
        <!-- Info Karyawan -->
        <div class="rounded-lg bg-gray-50 p-3">
          <div class="space-y-2 text-sm">
            <div class="flex justify-between">
              <span class="text-gray-500">Divisi</span>
              <span class="font-medium">{selectedKaryawan.divisi}</span>
            </div>
            <div class="flex justify-between">
              <span class="text-gray-500">Total Pcs</span>
              <span class="font-medium">{selectedKaryawan.total_pcs} pcs</span>
            </div>
            <div class="flex justify-between">
              <span class="text-gray-500">Periode</span>
              <span class="font-medium">{periodeLabel}</span>
            </div>
          </div>
        </div>

        <!-- Detail Pekerjaan -->
        {#if selectedKaryawan.breakdown.length > 0}
          <details class="group">
            <summary class="flex cursor-pointer list-none items-center justify-between text-sm font-medium text-gray-600 hover:text-gray-900">
              <span>Rincian pekerjaan ({selectedKaryawan.breakdown.length} baris)</span>
              <ChevronDownIcon class="size-4 shrink-0 transition-transform group-open:rotate-180" />
            </summary>
            <div class="mt-2 rounded-lg border border-gray-200">
              <Table.Root>
                <Table.Header>
                  <Table.Row class="bg-gray-50">
                    <Table.Head>Model</Table.Head>
                    <Table.Head>Warna</Table.Head>
                    <Table.Head class="text-center">Ukuran</Table.Head>
                    <Table.Head class="text-center">Pcs</Table.Head>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {#each selectedKaryawan.breakdown as b}
                    <Table.Row>
                      <Table.Cell class="text-sm">{b.nama_model}</Table.Cell>
                      <Table.Cell class="text-sm text-gray-600">{b.nama_warna ?? "—"}</Table.Cell>
                      <Table.Cell class="text-center text-sm text-gray-600">{b.ukuran}</Table.Cell>
                      <Table.Cell class="text-center text-sm font-semibold">{b.pcs}</Table.Cell>
                    </Table.Row>
                  {/each}
                </Table.Body>
              </Table.Root>
            </div>
          </details>
        {/if}

        <!-- Input Tarif per Model -->
        <div>
          <p class="text-sm font-semibold text-gray-700 mb-2">Tarif per Model</p>
          <div class="space-y-3">
            {#each tarifInputs as input, i}
              {@const modelData = calculatedSalary?.detail_per_model.find(d => d.nama_model === input.nama_model)}
              <div class="rounded-lg border border-gray-200 p-3">
                <div class="flex justify-between items-center mb-2">
                  <p class="font-medium text-gray-800">{input.nama_model}</p>
                  {#if modelData}
                    <span class="text-sm text-gray-500">{modelData.total_pcs} pcs</span>
                  {/if}
                </div>
                <div class="flex items-center gap-2">
                  <span class="text-sm text-gray-500">Tarif/pcs:</span>
                  <div class="relative flex-1">
                    <span class="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-400">Rp</span>
                    <Input
                      type="number"
                      min="0"
                      bind:value={tarifInputs[i].tarif}
                      placeholder="0"
                      class="pl-8"
                    />
                  </div>
                  {#if modelData && Number(input.tarif) > 0}
                    <span class="text-sm font-medium text-green-600 whitespace-nowrap">
                      = {rupiah(Number(input.tarif) * modelData.total_pcs)}
                    </span>
                  {/if}
                </div>
              </div>
            {/each}
          </div>
        </div>

        <!-- Total -->
        {#if calculatedSalary}
          <div class="rounded-lg border-2 border-green-200 bg-green-50 p-4">
            <div class="flex justify-between items-center">
              <span class="text-lg font-semibold text-gray-800">Total Gaji</span>
              <span class="text-2xl font-bold text-green-700">{rupiah(calculatedSalary.total_gaji)}</span>
            </div>
            {#if tarifInputs.some((t) => !(Number(t.tarif) > 0))}
              <p class="text-xs text-amber-600 mt-1">Isi tarif semua model. Pcs tanpa tarif akan tercatat lunas Rp0.</p>
            {/if}
          </div>
        {/if}
      </div>
    {/if}

    <Dialog.Footer class="gap-2">
      <Button variant="outline" onclick={() => (cetakDialogOpen = false)}>Batal</Button>
      <Button onclick={exportPdf} disabled={exportingPdf || !calculatedSalary || tarifInputs.some((t) => !(Number(t.tarif) > 0))}>
        <DownloadIcon class="h-4 w-4" />
        {exportingPdf ? "Membuat PDF..." : "Cetak & Bayar"}
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<Dialog.Root bind:open={regulerDialogOpen}>
  <Dialog.Content class="max-w-lg">
    <Dialog.Header>
      <Dialog.Title>
        Bayar Gaji Reguler: {selectedReguler?.name}
      </Dialog.Title>
      <Dialog.Description>
        Gaji reguler memakai nominal tetap dari data karyawan dan tidak dihitung dari hasil pcs.
      </Dialog.Description>
    </Dialog.Header>

    {#if selectedReguler}
      <div class="space-y-4">
        <div class="rounded-lg bg-gray-50 p-3 text-sm">
          <div class="flex justify-between gap-4">
            <span class="text-gray-500">Karyawan</span>
            <span class="text-right font-medium">{selectedReguler.name}</span>
          </div>
          <div class="mt-2 flex justify-between gap-4">
            <span class="text-gray-500">Role</span>
            <span class="text-right font-medium">{selectedReguler.role.replaceAll("_", " ")}</span>
          </div>
          <div class="mt-2 flex justify-between gap-4">
            <span class="text-gray-500">Periode</span>
            <span class="text-right font-medium">{periodeLabel}</span>
          </div>
        </div>

        <div>
          <label for="nominal-reguler" class="mb-1 block text-sm font-medium text-gray-700">Nominal Gaji</label>
          <div class="relative">
            <span class="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-400">Rp</span>
            <Input
              id="nominal-reguler"
              type="number"
              min="0"
              bind:value={nominalReguler}
              class="pl-8"
              placeholder="0"
            />
          </div>
        </div>

        <div>
          <label for="catatan-reguler" class="mb-1 block text-sm font-medium text-gray-700">Catatan</label>
          <textarea
            id="catatan-reguler"
            bind:value={catatanReguler}
            rows="3"
            class="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
            placeholder="Opsional"
          ></textarea>
        </div>

        <div class="rounded-lg border border-green-200 bg-green-50 p-4">
          <div class="flex items-center justify-between">
            <span class="font-semibold text-gray-800">Total Dibayar</span>
            <span class="text-xl font-bold text-green-700">{rupiah(Number(nominalReguler) || 0)}</span>
          </div>
        </div>
      </div>
    {/if}

    <Dialog.Footer class="gap-2">
      <Button variant="outline" onclick={() => (regulerDialogOpen = false)}>Batal</Button>
      <Button onclick={exportRegulerPdf} disabled={exportingPdf || (Number(nominalReguler) || 0) <= 0}>
        <DownloadIcon class="h-4 w-4" />
        {exportingPdf ? "Membuat PDF..." : "Cetak & Bayar"}
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
