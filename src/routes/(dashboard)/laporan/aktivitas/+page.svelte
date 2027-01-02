<script lang="ts">
  import {
    collection,
    collectionGroup,
    documentId,
    getDocs,
    limit,
    orderBy,
    query,
    Timestamp,
    where,
    writeBatch,
    type DocumentData,
    type Query,
    type QueryDocumentSnapshot,
  } from "firebase/firestore";
  import { untrack } from "svelte";
  import { db } from "$lib/firebase/config";
  import { liveDocs, segarkan } from "$lib/firebase/live";
  import { getPeriodRange, type DateRange } from "$lib/period";
  import PeriodSelector from "$lib/components/period-selector.svelte";
  import { Button } from "$lib/components/ui/button";
  import { Input } from "$lib/components/ui/input";
  import * as Table from "$lib/components/ui/table";
  import RefreshCwIcon from "@lucide/svelte/icons/refresh-cw";
  import DownloadIcon from "@lucide/svelte/icons/download";
  import TrashIcon from "@lucide/svelte/icons/trash-2";
  import SearchIcon from "@lucide/svelte/icons/search";
  import ChevronLeftIcon from "@lucide/svelte/icons/chevron-left";
  import ChevronRightIcon from "@lucide/svelte/icons/chevron-right";
  import { canonicalUkuran, type BatchProduksi } from "$lib/types";
  import { kodeBatch } from "$lib/kode-batch";

  type ActivityCategory =
    | "produksi"
    | "steam"
    | "stok_jadi"
    | "stok_kain"
    | "stok_hijab"
    | "barang_keluar"
    | "keuangan"
    | "gaji"
    | "reject";

  type ActivityRow = {
    id: string;
    source: string;
    timeMs: number;
    tanggal: Date | null;
    userUid: string;
    userName: string;
    category: ActivityCategory;
    action: string;
    detail: string;
    reference: string;
    /** Untuk catatan lama yang tidak menyimpan pelaku: pakai pembuat order batch ini. */
    batchId?: string;
  };

  const CATEGORY_OPTIONS: Array<{ value: "semua" | ActivityCategory; label: string }> = [
    { value: "semua", label: "Semua Kategori" },
    { value: "produksi", label: "Produksi" },
    { value: "steam", label: "Steam" },
    { value: "stok_jadi", label: "Stok Barang Jadi" },
    { value: "stok_kain", label: "Stok Kain" },
    { value: "stok_hijab", label: "Stok Hijab" },
    { value: "barang_keluar", label: "Barang Keluar" },
    { value: "keuangan", label: "Keuangan" },
    { value: "gaji", label: "Gaji" },
    { value: "reject", label: "Reject" },
  ];

  const CORRECT_PASSWORD = "Yokijatiperkasa30!";

  let dateRange = $state<DateRange>(getPeriodRange("hari_ini"));
  let allRows = $state<ActivityRow[]>([]);
  let loading = $state(true);
  let flushing = $state(false);
  let errorMsg = $state<string | null>(null);
  let flushMsg = $state<string | null>(null);
  let searchQuery = $state("");
  let userFilter = $state("semua");
  let categoryFilter = $state<"semua" | ActivityCategory>("semua");
  let flushPassword = $state("");
  let flushConfirm = $state(false);
  let activityPage = $state(1);
  const ACTIVITY_PAGE_SIZE = 50;
  // Batas per sumber, supaya periode panjang tidak menghabiskan kuota baca harian.
  const BATAS_PER_SUMBER = 1000;
  let terpotong = $state(false);
  let muatanKe = 0;

  function toDate(value: any): Date | null {
    if (!value) return null;
    if (value instanceof Date) return value;
    if (typeof value.toDate === "function") return value.toDate();
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  function inRange(date: Date | null): boolean {
    if (!dateRange || !date) return true;
    return date >= dateRange.start && date <= dateRange.end;
  }

  function formatDateTime(date: Date | null): string {
    if (!date) return "-";
    return date.toLocaleString("id-ID", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  function rupiah(value: number): string {
    return new Intl.NumberFormat("id-ID", {
      style: "currency",
      currency: "IDR",
      maximumFractionDigits: 0,
    }).format(Math.round(value || 0));
  }

  function escapeHtml(value: unknown): string {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function categoryLabel(category: ActivityCategory): string {
    return CATEGORY_OPTIONS.find((item) => item.value === category)?.label ?? category;
  }

  function statusLabel(status?: string): string {
    const labels: Record<string, string> = {
      PENDING_KAIN: "Menunggu kain",
      PENDING_CUTTING: "Menunggu cutting",
      CUTTING_IN_PROGRESS: "Mulai cutting",
      CUTTING_DONE: "Cutting selesai",
      JAHIT_IN_PROGRESS: "Mulai jahit",
      JAHIT_DONE: "Jahit selesai",
      STEAM_IN_PROGRESS: "Mulai steam",
      STEAM_DONE: "Steam selesai",
      COMPLETED: "Selesai produksi",
    };
    return status ? labels[status] ?? status : "-";
  }

  function stockActionLabel(tipe?: string): string {
    const labels: Record<string, string> = {
      masuk_produksi: "Masuk dari produksi",
      masuk_restock: "Restock barang jadi",
      masuk_stok_awal: "Stok awal barang jadi",
      masuk_retur: "Barang retur masuk",
      masuk_lainnya: "Penambahan stok lainnya",
      masuk_scan: "Scan barang masuk",
      batal_scan_masuk: "Batal scan barang masuk",
      kurangi_manual: "Kurangi manual",
      set_manual: "Set stok manual",
      barang_keluar: "Barang keluar",
      batal_keluar: "Batal barang keluar",
      reject_diperbaiki: "Reject diperbaiki",
      hasil_produksi: "Hasil produksi",
      stok_awal: "Stok awal",
      restock: "Restock",
      pemakaian_produksi: "Pakai kain produksi",
    };
    return tipe ? labels[tipe] ?? tipe.replaceAll("_", " ") : "-";
  }

  function detailUkuranText(value: any): string {
    if (!Array.isArray(value) || value.length === 0) return "";
    return value
      .map((item) => {
        const ukuran = item.ukuran ? canonicalUkuran(String(item.ukuran)) : "-";
        const pcs = item.jumlah_pcs ?? item.pcs ?? item.jumlah ?? 0;
        return `${ukuran} ${pcs} pcs`;
      })
      .join(", ");
  }

  function rowId(source: string, snap: QueryDocumentSnapshot<DocumentData>): string {
    return `${source}:${snap.ref.path}`;
  }

  /** Hanya periode yang dipilih, terbaru dulu. Membaca semua riwayat = ±20.000 dokumen sekali buka. */
  function dateQuery(base: Query<DocumentData>, field: string): Query<DocumentData> {
    const rentang = dateRange
      ? [where(field, ">=", Timestamp.fromDate(dateRange.start)), where(field, "<=", Timestamp.fromDate(dateRange.end))]
      : [];
    return query(base, ...rentang, orderBy(field, "desc"), limit(BATAS_PER_SUMBER));
  }

  async function bacaSumber(base: Query<DocumentData>, field: string) {
    try {
      return await getDocs(dateQuery(base, field));
    } catch (e: any) {
      // shortcut: project tanpa indeks collectionGroup (firestore.indexes.json) membaca semua lalu
      // disaring di browser; pasang indeksnya kalau datanya sudah ribuan.
      if (e?.code !== "failed-precondition") throw e;
      return getDocs(base);
    }
  }

  function makeUserName(data: any, uidKeys: string[], nameKeys: string[]): { uid: string; name: string } {
    const uid = uidKeys.map((key) => data[key]).find(Boolean) ?? "";
    const name = nameKeys.map((key) => data[key]).find(Boolean) ?? uid;
    return { uid: String(uid || "-"), name: String(name || "Sistem") };
  }

  function normalizeRiwayatProses(snap: QueryDocumentSnapshot<DocumentData>): ActivityRow {
    const data = snap.data();
    const tanggal = toDate(data.timestamp ?? data.createdAt ?? data.updatedAt);
    const user = makeUserName(data, ["updated_by_uid", "dicatat_oleh_uid"], ["updated_by_nama", "dicatat_oleh_nama"]);
    const berhasil = Number(data.pcs_berhasil ?? data.jumlah_berhasil ?? 0);
    const reject = Number(data.pcs_reject ?? data.jumlah_reject ?? 0);
    const detail = [
      detailUkuranText(data.detail_ukuran),
      berhasil ? `${berhasil} pcs berhasil` : "",
      reject ? `${reject} pcs reject` : "",
      data.catatan ? `"${data.catatan}"` : "",
    ].filter(Boolean).join(" - ");
    return {
      id: rowId("riwayat_proses", snap),
      source: "riwayat_proses",
      timeMs: tanggal?.getTime() ?? 0,
      tanggal,
      userUid: user.uid,
      userName: user.name,
      category: "produksi",
      action: data.status_dari
        ? `${statusLabel(data.status_dari)} → ${statusLabel(data.status_ke)}`
        : statusLabel(data.status_ke),
      detail: detail || "Perubahan proses produksi",
      reference: snap.ref.parent.parent?.id ? `Batch ${snap.ref.parent.parent.id}` : snap.id,
    };
  }

  function normalizePekerjaanSteam(snap: QueryDocumentSnapshot<DocumentData>): ActivityRow {
    const data = snap.data();
    const tanggal = toDate(data.timestamp);
    return {
      id: rowId("pekerjaan_steam", snap),
      source: "pekerjaan_steam",
      timeMs: tanggal?.getTime() ?? 0,
      tanggal,
      userUid: String(data.uid ?? "-"),
      userName: String(data.nama ?? data.uid ?? "-"),
      category: "steam",
      action: "Catat pekerjaan steam",
      detail: `${data.nama_model ?? "-"}${data.nama_warna ? ` - ${data.nama_warna}` : ""} ${data.ukuran ? canonicalUkuran(String(data.ukuran)) : ""}: ${data.pcs ?? 0} pcs${data.catatan ? ` - ${data.catatan}` : ""}`,
      reference: snap.id,
    };
  }

  function normalizeRiwayatBarangJadi(snap: QueryDocumentSnapshot<DocumentData>): ActivityRow {
    const data = snap.data();
    const tanggal = toDate(data.timestamp ?? data.createdAt ?? data.updatedAt);
    const user = makeUserName(data, ["dicatat_oleh_uid"], ["dicatat_oleh_nama"]);
    const jumlah = Number(data.jumlah ?? 0);
    return {
      id: rowId("riwayat_barang_jadi", snap),
      source: "riwayat_barang_jadi",
      timeMs: tanggal?.getTime() ?? 0,
      tanggal,
      userUid: user.uid,
      userName: user.name,
      category: "stok_jadi",
      action: stockActionLabel(data.tipe),
      detail: `${data.nama_model ?? "-"}${data.nama_warna ? ` - ${data.nama_warna}` : ""} ${data.ukuran ? canonicalUkuran(String(data.ukuran)) : ""}: ${jumlah > 0 ? "+" : ""}${jumlah} pcs (${data.stok_sebelum ?? 0} → ${data.stok_sesudah ?? 0})${data.catatan ? ` - ${data.catatan}` : ""}`,
      reference: data.batch_id ? `Batch ${data.batch_id}` : snap.id,
    };
  }

  function normalizeStokKainHistory(snap: QueryDocumentSnapshot<DocumentData>): ActivityRow {
    const data = snap.data();
    const tanggal = toDate(data.timestamp ?? data.createdAt ?? data.updatedAt);
    const user = makeUserName(data, ["dicatat_oleh_uid", "dibuat_oleh_uid"], ["dicatat_oleh_nama", "dibuat_oleh_nama"]);
    // Grup "riwayat" berisi riwayat kain dan hijab; bedakan dari koleksi induknya.
    const hijab = snap.ref.parent.parent?.parent.id === "stok_hijab";
    return {
      id: rowId("stok_kain_riwayat", snap),
      source: "stok_kain_riwayat",
      timeMs: tanggal?.getTime() ?? 0,
      tanggal,
      userUid: user.uid,
      userName: user.name,
      category: hijab ? "stok_hijab" : "stok_kain",
      action: stockActionLabel(data.tipe),
      detail: `${data.nama_kain ?? data.nama_model ?? (hijab ? "Hijab" : "Kain")}${data.nama_warna ? ` - ${data.nama_warna}` : ""}: ${data.jumlah ?? 0} ${data.satuan ?? (hijab ? "pcs" : "yard")} (${data.stok_sebelum ?? 0} → ${data.stok_sesudah ?? 0})${data.supplier ? ` - supplier ${data.supplier}` : ""}${data.catatan ? ` - ${data.catatan}` : ""}`,
      batchId: user.uid === "-" ? data.batch_id : undefined,
      reference: snap.ref.parent.parent?.id ? `${hijab ? "Hijab" : "Kain"} ${snap.ref.parent.parent.id}` : snap.id,
    };
  }

  function normalizeBarangKeluar(snap: QueryDocumentSnapshot<DocumentData>): ActivityRow {
    const data = snap.data();
    const tanggal = toDate(data.tanggal_keluar ?? data.createdAt ?? data.updatedAt);
    const items = Array.isArray(data.items) ? data.items : [];
    const label = items.length > 1 ? `${items.length} item` : data.nama_model ?? "Barang keluar";
    return {
      id: rowId("barang_keluar", snap),
      source: "barang_keluar",
      timeMs: tanggal?.getTime() ?? 0,
      tanggal,
      userUid: String(data.dicatat_oleh ?? "-"),
      userName: String(data.dicatat_oleh_nama ?? data.dicatat_oleh ?? "Admin"),
      category: "barang_keluar",
      action: "Catat barang keluar",
      detail: `${label} ke ${data.tujuan ?? "-"}${data.nama_reseller ? ` / ${data.nama_reseller}` : ""}: ${data.total_pcs ?? 0} pcs, pending ${data.total_pending_pcs ?? 0}${data.keterangan ? ` - ${data.keterangan}` : ""}`,
      reference: snap.id,
    };
  }

  function normalizeTransaksiKeuangan(snap: QueryDocumentSnapshot<DocumentData>): ActivityRow {
    const data = snap.data();
    // Waktu dicatat, bukan tanggal transaksi: transaksi bisa dicatat mundur.
    const tanggal = toDate(data.createdAt);
    const user = makeUserName(data, ["dibuat_oleh_uid"], ["dibuat_oleh_nama"]);
    return {
      id: rowId("transaksi_keuangan", snap),
      source: "transaksi_keuangan",
      timeMs: tanggal?.getTime() ?? 0,
      tanggal,
      userUid: user.uid,
      userName: user.name,
      category: "keuangan",
      action: `${data.tipe === "pemasukan" ? "Pemasukan" : "Pengeluaran"} ${String(data.kategori ?? "").replaceAll("_", " ")}`,
      detail: `${data.deskripsi ?? "-"}: ${rupiah(Number(data.nominal ?? 0))}${data.metode ? ` via ${data.metode}` : ""}${data.catatan ? ` - ${data.catatan}` : ""}`,
      reference: data.referensi ?? snap.id,
    };
  }

  function normalizePembayaranGaji(snap: QueryDocumentSnapshot<DocumentData>): ActivityRow {
    const data = snap.data();
    const tanggal = toDate(data.created_at ?? data.createdAt ?? data.updatedAt);
    const user = makeUserName(data, ["created_by_uid"], ["created_by_nama"]);
    return {
      id: rowId("pembayaran_gaji", snap),
      source: "pembayaran_gaji",
      timeMs: tanggal?.getTime() ?? 0,
      tanggal,
      userUid: user.uid,
      userName: user.name,
      category: "gaji",
      action: "Pembayaran gaji",
      detail: `${data.karyawan_nama ?? data.karyawan_uid ?? "-"} (${data.divisi ?? "-"}): ${rupiah(Number(data.total_gaji ?? 0))}${data.total_pcs ? `, ${data.total_pcs} pcs` : ""}`,
      reference: [data.periode_start, data.periode_end].map((v) => (v ? new Date(v).toLocaleDateString("id-ID", { day: "2-digit", month: "short", year: "numeric" }) : "-")).join(" s/d "),
    };
  }

  function normalizeReject(snap: QueryDocumentSnapshot<DocumentData>): ActivityRow {
    const data = snap.data();
    const tanggal = toDate(data.createdAt ?? data.updatedAt ?? data.timestamp);
    const user = makeUserName(data, ["dicatat_oleh_uid"], ["dicatat_oleh_nama"]);
    return {
      id: rowId("reject_items", snap),
      source: "reject_items",
      timeMs: tanggal?.getTime() ?? 0,
      tanggal,
      userUid: user.uid,
      userName: user.name,
      category: "reject",
      action: `Reject ${data.status ?? ""}`.trim(),
      detail: `${data.nama_model ?? "-"}${data.nama_warna ? ` - ${data.nama_warna}` : ""} ${data.ukuran ? canonicalUkuran(String(data.ukuran)) : ""}: ${data.jumlah ?? 0} pcs, diperbaiki ${data.jumlah_diperbaiki ?? 0}, scrap ${data.jumlah_gagal ?? 0}${data.catatan ? ` - ${data.catatan}` : ""}`,
      reference: data.batch_id ? `Batch ${data.batch_id}` : snap.id,
    };
  }

  function normalizeRejectResolution(snap: QueryDocumentSnapshot<DocumentData>): ActivityRow {
    const data = snap.data();
    const tanggal = toDate(data.timestamp ?? data.createdAt ?? data.updatedAt);
    const user = makeUserName(data, ["dicatat_oleh_uid"], ["dicatat_oleh_nama"]);
    return {
      id: rowId("riwayat_resolusi", snap),
      source: "riwayat_resolusi",
      timeMs: tanggal?.getTime() ?? 0,
      tanggal,
      userUid: user.uid,
      userName: user.name,
      category: "reject",
      action: data.aksi === "tidak_bisa_diperbaiki" ? "Reject scrap" : "Reject diperbaiki",
      detail: `${data.jumlah ?? 0} pcs${data.catatan ? ` - ${data.catatan}` : ""}`,
      reference: snap.ref.parent.parent?.id ? `Reject ${snap.ref.parent.parent.id}` : snap.id,
    };
  }

  /** Hanya batch yang disebut di daftar; Firestore membatasi 30 id per query. */
  async function bacaBatch(ids: string[]) {
    const potongan = Array.from({ length: Math.ceil(ids.length / 30) }, (_, i) => ids.slice(i * 30, (i + 1) * 30));
    const snaps = await Promise.all(
      potongan.map((id) => getDocs(query(collection(db, "batch_produksi"), where(documentId(), "in", id)))),
    );
    return snaps.flatMap((snap) => snap.docs);
  }

  /** Ganti ID dokumen dan UID dengan ID batch / nama yang bisa dibaca orang. */
  async function bacaNama(rows: ActivityRow[]): Promise<ActivityRow[]> {
    const [kainSnap, userSnap, rejectSnap, hijabSnap] = await Promise.all(
      ["stok_kain", "users", "reject_items", "stok_hijab"].map((nama) => liveDocs(collection(db, nama))),
    );
    const batchIds = new Set<string>(rejectSnap.docs.map((d) => d.data().batch_id).filter(Boolean));
    for (const row of rows) {
      if (row.reference.startsWith("Batch ")) batchIds.add(row.reference.slice(6));
      if (row.batchId) batchIds.add(row.batchId);
    }
    const batchDocs = await bacaBatch([...batchIds]);
    const batch = new Map(batchDocs.map((d) => [d.id, kodeBatch({ id: d.id, ...d.data() } as BatchProduksi)]));
    const pembuat = new Map(batchDocs.map((d) => [d.id, String(d.data().dibuat_oleh ?? "")]));
    const kain = new Map(kainSnap.docs.map((d) => [d.id, [d.data().nama_kain, d.data().nama_warna].filter(Boolean).join(" ")]));
    const user = new Map(userSnap.docs.map((d) => [d.id, String(d.data().name ?? "")]));
    const email = new Map(userSnap.docs.map((d) => [String(d.data().email ?? ""), String(d.data().name ?? "")]));
    const reject = new Map(rejectSnap.docs.map((d) => [d.id, batch.get(d.data().batch_id)]));
    const hijab = new Map(hijabSnap.docs.map((d) => [d.id, [d.data().nama_hijab, d.data().nama_warna].filter(Boolean).join(" ")]));
    const sumber = { Batch: batch, Kain: kain, Hijab: hijab, Reject: reject } as const;

    return rows.map((row) => {
      const cocok = row.reference.match(/^(Batch|Kain|Hijab|Reject) (\S+)$/);
      const nama = cocok ? sumber[cocok[1] as keyof typeof sumber].get(cocok[2]) : undefined;
      // ID acak Firestore tidak berarti apa-apa bagi pembaca.
      const reference = cocok
        ? nama ? `${cocok[1] === "Reject" ? "Batch" : cocok[1]} ${nama}` : ""
        :
          // Penanda internal (mis. stok_kain:<id>) juga disembunyikan.
          /^((stok_kain|stok_hijab|tutup_buku):)?[A-Za-z0-9]{20}$/.test(row.reference) ? "" : row.reference;
      const pembuatUid = row.batchId ? pembuat.get(row.batchId) : undefined;
      const pelaku = pembuatUid || row.userName;
      return {
        ...row,
        reference,
        userUid: pembuatUid || row.userUid,
        userName: user.get(pelaku) || email.get(pelaku) || row.userName,
      };
    });
  }

  async function readRows(): Promise<{ rows: ActivityRow[]; terpotong: boolean }> {
    const sumber: Array<[Query<DocumentData>, string, (snap: QueryDocumentSnapshot<DocumentData>) => ActivityRow]> = [
      [collectionGroup(db, "riwayat_proses"), "timestamp", normalizeRiwayatProses],
      [collection(db, "pekerjaan_steam"), "timestamp", normalizePekerjaanSteam],
      [collection(db, "riwayat_barang_jadi"), "timestamp", normalizeRiwayatBarangJadi],
      [collectionGroup(db, "riwayat"), "timestamp", normalizeStokKainHistory],
      [collection(db, "barang_keluar"), "tanggal_keluar", normalizeBarangKeluar],
      [collection(db, "transaksi_keuangan"), "createdAt", normalizeTransaksiKeuangan],
      [collection(db, "pembayaran_gaji"), "created_at", normalizePembayaranGaji],
      [collection(db, "reject_items"), "createdAt", normalizeReject],
      [collectionGroup(db, "riwayat_resolusi"), "timestamp", normalizeRejectResolution],
    ];
    const snaps = await Promise.all(sumber.map(([base, field]) => bacaSumber(base, field)));
    return {
      rows: snaps.flatMap((snap, i) => snap.docs.map(sumber[i][2])).sort((a, b) => b.timeMs - a.timeMs),
      terpotong: snaps.some((snap) => snap.size >= BATAS_PER_SUMBER),
    };
  }

  async function load() {
    // Ganti periode cepat-cepat: hasil muatan lama tidak boleh menimpa yang baru.
    const ke = ++muatanKe;
    loading = true;
    errorMsg = null;
    try {
      const hasil = await readRows();
      const rows = await bacaNama(hasil.rows);
      if (ke !== muatanKe) return;
      allRows = rows;
      terpotong = hasil.terpotong;
    } catch (e: any) {
      if (ke === muatanKe) errorMsg = e?.message ?? "Gagal memuat aktivitas akun.";
    } finally {
      if (ke === muatanKe) loading = false;
    }
  }

  function refresh() {
    segarkan();
    load();
  }

  const rowsInPeriod = $derived(allRows.filter((row) => inRange(row.tanggal)));
  const userOptions = $derived.by(() => {
    const map = new Map<string, string>();
    for (const row of rowsInPeriod) {
      map.set(row.userUid || row.userName, row.userName);
    }
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  });
  const filteredRows = $derived.by(() => {
    const q = searchQuery.trim().toLowerCase();
    return rowsInPeriod.filter((row) => {
      const userOk = userFilter === "semua" || row.userUid === userFilter || row.userName === userFilter;
      const categoryOk = categoryFilter === "semua" || row.category === categoryFilter;
      const queryOk =
        !q ||
        [row.userName, row.action, row.detail, row.reference, categoryLabel(row.category)]
          .join(" ")
          .toLowerCase()
          .includes(q);
      return userOk && categoryOk && queryOk;
    });
  });

  const activityTotalPages = $derived(Math.max(1, Math.ceil(filteredRows.length / ACTIVITY_PAGE_SIZE)));
  const visibleRows = $derived(filteredRows.slice((activityPage - 1) * ACTIVITY_PAGE_SIZE, activityPage * ACTIVITY_PAGE_SIZE));

  const activeUserCount = $derived(new Set(filteredRows.map((row) => row.userUid || row.userName)).size);
  const activeCategoryCount = $derived(new Set(filteredRows.map((row) => row.category)).size);
  const lastActivity = $derived(filteredRows[0]?.tanggal ?? null);
  const categoryCounts = $derived.by(() =>
    CATEGORY_OPTIONS.filter((item) => item.value !== "semua")
      .map((item) => ({
        label: item.label,
        value: filteredRows.filter((row) => row.category === item.value).length,
      }))
      .filter((item) => item.value > 0),
  );

  async function deleteDocsByQuery(snapPromise: Promise<Awaited<ReturnType<typeof getDocs>>>) {
    const snap = await snapPromise;
    for (let i = 0; i < snap.docs.length; i += 499) {
      const batch = writeBatch(db);
      snap.docs.slice(i, i + 499).forEach((docSnap) => batch.delete(docSnap.ref));
      await batch.commit();
    }
    return snap.docs.length;
  }

  async function flushActivity() {
    if (flushPassword !== CORRECT_PASSWORD || !flushConfirm) return;
    flushing = true;
    flushMsg = null;
    errorMsg = null;
    try {
      const counts = await Promise.all([
        deleteDocsByQuery(getDocs(collection(db, "riwayat_barang_jadi"))),
        deleteDocsByQuery(getDocs(collectionGroup(db, "riwayat"))),
        // riwayat_proses dan riwayat_resolusi tidak dihapus: upah dihitung dari keduanya.
      ]);
      flushMsg = `Flush selesai. ${counts.reduce((sum, n) => sum + n, 0)} log aktivitas dihapus. Data transaksi bisnis tetap aman.`;
      flushPassword = "";
      flushConfirm = false;
      await load();
    } catch (e: any) {
      errorMsg = e?.message ?? "Gagal flush aktivitas.";
    } finally {
      flushing = false;
    }
  }

  function printReport() {
    const rowsHtml = filteredRows
      .map(
        (row, index) => `
          <tr>
            <td>${index + 1}</td>
            <td>${escapeHtml(formatDateTime(row.tanggal))}</td>
            <td>${escapeHtml(row.userName)}</td>
            <td>${escapeHtml(categoryLabel(row.category))}</td>
            <td>${escapeHtml(row.action)}</td>
            <td>${escapeHtml(row.detail)}</td>
            <td>${escapeHtml(row.reference)}</td>
          </tr>
        `,
      )
      .join("");
    const html = `
      <!doctype html>
      <html>
        <head>
          <title>Laporan Aktivitas Akun</title>
          <style>
            @page { size: A4 landscape; margin: 10mm; }
            body { font-family: Arial, sans-serif; color: #111827; margin: 20px; }
            h1 { font-size: 18px; margin: 0; }
            .muted { color: #6b7280; font-size: 12px; margin-top: 4px; }
            .summary { display: flex; gap: 18px; margin: 14px 0; font-size: 12px; font-weight: 700; }
            table { width: 100%; border-collapse: collapse; font-size: 10.5px; }
            th { background: #111827; color: #fff; text-align: left; }
            th, td { border: 1px solid #e5e7eb; padding: 6px; vertical-align: top; }
          </style>
        </head>
        <body>
          <h1>Zarqa - Laporan Aktivitas Akun</h1>
          <div class="muted">Dicetak ${escapeHtml(new Date().toLocaleString("id-ID"))}</div>
          <div class="summary">
            <div>Aktivitas: ${filteredRows.length}</div>
            <div>User: ${activeUserCount}</div>
            <div>Kategori: ${activeCategoryCount}</div>
            <div>Terakhir: ${escapeHtml(formatDateTime(lastActivity))}</div>
          </div>
          <table>
            <thead>
              <tr><th>No</th><th>Waktu</th><th>User</th><th>Kategori</th><th>Aktivitas</th><th>Detail</th><th>Referensi</th></tr>
            </thead>
            <tbody>${rowsHtml || '<tr><td colspan="7">Tidak ada aktivitas.</td></tr>'}</tbody>
          </table>
        </body>
      </html>
    `;
    const win = window.open("", "_blank", "width=1100,height=700");
    if (!win) return;
    win.document.write(html);
    win.document.close();
    win.focus();
    win.print();
  }

  $effect(() => {
    searchQuery;
    userFilter;
    categoryFilter;
    dateRange;
    activityPage = 1;
  });

  // Teks, bukan objek: PeriodSelector mengirim objek baru untuk periode yang sama.
  const kunciPeriode = $derived(dateRange ? `${dateRange.start.getTime()}-${dateRange.end.getTime()}` : "semua");

  $effect(() => {
    kunciPeriode;
    untrack(load);
  });
</script>

<svelte:head><title>Aktivitas Akun - Zarqa ERP</title></svelte:head>

<div class="min-w-0 max-w-full space-y-5 overflow-x-hidden">
  <div class="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
    <div>
      <p class="text-sm text-gray-400">Laporan</p>
      <h1 class="text-2xl font-semibold text-gray-900">Aktivitas Akun</h1>
      <p class="text-gray-500">Audit kegiatan user dari proses produksi, stok, penjualan, keuangan, reject, dan gaji.</p>
    </div>
    <div class="flex flex-wrap gap-2">
      <PeriodSelector bind:dateRange defaultPeriod="hari_ini" />
      <Button variant="outline" onclick={refresh} disabled={loading}>
        <RefreshCwIcon class="h-4 w-4" />
        Refresh
      </Button>
      <Button onclick={printReport} disabled={filteredRows.length === 0}>
        <DownloadIcon class="h-4 w-4" />
        Cetak Laporan
      </Button>
    </div>
  </div>

  {#if errorMsg}
    <div class="rounded-lg border border-red-100 bg-red-50 px-4 py-3 text-sm text-red-700">{errorMsg}</div>
  {/if}
  {#if terpotong}
    <div class="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
      Periode ini terlalu banyak datanya. Yang tampil hanya {BATAS_PER_SUMBER.toLocaleString("id-ID")} catatan terbaru dari tiap jenis. Pilih periode lebih pendek untuk melihat lengkap.
    </div>
  {/if}
  {#if flushMsg}
    <div class="rounded-lg border border-green-100 bg-green-50 px-4 py-3 text-sm text-green-700">{flushMsg}</div>
  {/if}

  <div class="grid gap-3 md:grid-cols-4">
    <div class="rounded-lg border bg-white p-4 shadow-sm">
      <p class="text-sm text-gray-500">Total Aktivitas</p>
      <p class="mt-2 text-3xl font-semibold text-gray-900">{filteredRows.length}</p>
    </div>
    <div class="rounded-lg border bg-white p-4 shadow-sm">
      <p class="text-sm text-gray-500">User Aktif</p>
      <p class="mt-2 text-3xl font-semibold text-blue-700">{activeUserCount}</p>
    </div>
    <div class="rounded-lg border bg-white p-4 shadow-sm">
      <p class="text-sm text-gray-500">Kategori</p>
      <p class="mt-2 text-3xl font-semibold text-teal-700">{activeCategoryCount}</p>
    </div>
    <div class="rounded-lg border bg-white p-4 shadow-sm">
      <p class="text-sm text-gray-500">Aktivitas Terakhir</p>
      <p class="mt-2 text-lg font-semibold text-gray-900">{formatDateTime(lastActivity)}</p>
    </div>
  </div>

  <section class="rounded-lg border bg-white p-4 shadow-sm">
    <div class="grid gap-3 lg:grid-cols-[1fr_220px_220px]">
      <div class="relative">
        <SearchIcon class="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
        <Input bind:value={searchQuery} class="pl-9" placeholder="Cari aktivitas, detail, referensi..." />
      </div>
      <select bind:value={userFilter} class="h-10 rounded-md border border-gray-200 bg-white px-3 text-sm text-gray-700 shadow-xs">
        <option value="semua">Semua User</option>
        {#each userOptions as [uid, name] (uid)}
          <option value={uid}>{name}</option>
        {/each}
      </select>
      <select bind:value={categoryFilter} class="h-10 rounded-md border border-gray-200 bg-white px-3 text-sm text-gray-700 shadow-xs">
        {#each CATEGORY_OPTIONS as item (item.value)}
          <option value={item.value}>{item.label}</option>
        {/each}
      </select>
    </div>
    {#if categoryCounts.length}
      <div class="mt-4 flex flex-wrap gap-2">
        {#each categoryCounts as item (item.label)}
          <span class="rounded-full border bg-gray-50 px-3 py-1 text-xs font-medium text-gray-600">{item.label}: {item.value}</span>
        {/each}
      </div>
    {/if}
  </section>

  <section class="overflow-hidden rounded-lg border bg-white shadow-sm">
    <div class="flex items-center justify-between border-b px-4 py-3">
      <div>
        <h2 class="font-semibold text-gray-900">Daftar Aktivitas</h2>
        <p class="text-sm text-gray-500">Menampilkan aktivitas sesuai filter aktif.</p>
      </div>
      {#if loading}
        <span class="text-sm text-gray-400">Memuat...</span>
      {:else}
        <span class="rounded-full bg-gray-100 px-3 py-1 text-sm font-semibold text-gray-700">{filteredRows.length} aktivitas</span>
      {/if}
    </div>
    <div class="hidden min-w-0 max-w-full overflow-hidden md:block">
      <Table.Root class="w-full">
        <Table.Header>
          <Table.Row>
            <Table.Head class="w-32">Waktu</Table.Head>
            <Table.Head class="w-40">User</Table.Head>
            <Table.Head class="w-48">Aktivitas</Table.Head>
            <Table.Head>Detail</Table.Head>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {#if filteredRows.length === 0}
            <Table.Row>
              <Table.Cell colspan={4} class="h-28 text-center text-gray-400">
                {loading ? "Memuat aktivitas..." : "Tidak ada aktivitas pada filter ini."}
              </Table.Cell>
            </Table.Row>
          {:else}
            {#each visibleRows as row (row.id)}
              <Table.Row>
                <Table.Cell class="align-top text-sm text-gray-600">{formatDateTime(row.tanggal)}</Table.Cell>
                <Table.Cell class="align-top font-medium break-words text-gray-900">{row.userName}</Table.Cell>
                <Table.Cell class="align-top">
                  <p class="font-medium text-gray-900">{row.action}</p>
                  <span class="mt-1 inline-block rounded-full bg-gray-100 px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap text-gray-700">
                    {categoryLabel(row.category)}
                  </span>
                </Table.Cell>
                <Table.Cell class="align-top break-words whitespace-normal">
                  <p class="text-sm text-gray-700">{row.detail}</p>
                  {#if row.reference}<p class="mt-1 text-xs text-gray-400">{row.reference}</p>{/if}
                </Table.Cell>
              </Table.Row>
            {/each}
          {/if}
        </Table.Body>
      </Table.Root>
    </div>
    <div class="space-y-3 p-3 md:hidden">
      {#if filteredRows.length === 0}
        <div class="rounded-lg border border-dashed p-6 text-center text-sm text-gray-400">
          {loading ? "Memuat aktivitas..." : "Tidak ada aktivitas pada filter ini."}
        </div>
      {:else}
        {#each visibleRows as row (row.id)}
          <article class="min-w-0 rounded-lg border border-gray-100 bg-gray-50/60 p-3">
            <div class="flex min-w-0 items-start justify-between gap-3">
              <div class="min-w-0">
                <p class="break-words text-sm font-semibold text-gray-900">{row.action}</p>
                <p class="mt-1 break-words text-xs text-gray-500">{row.userName} · {formatDateTime(row.tanggal)}</p>
              </div>
              <span class="shrink-0 rounded-full bg-gray-100 px-2 py-1 text-[11px] font-semibold text-gray-700">
                {categoryLabel(row.category)}
              </span>
            </div>
            <dl class="mt-3 space-y-2 border-t border-gray-200 pt-3 text-xs">
              <div>
                <dt class="text-gray-400">Detail</dt>
                <dd class="break-words text-gray-700">{row.detail}</dd>
              </div>
              {#if row.reference}
              <div>
                <dt class="text-gray-400">Referensi</dt>
                <dd class="break-all text-gray-500">{row.reference}</dd>
              </div>
              {/if}
            </dl>
          </article>
        {/each}
      {/if}
    </div>
    {#if filteredRows.length > 0 && activityTotalPages > 1}
      <div class="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3 text-xs text-gray-500">
        <span>Menampilkan {(activityPage - 1) * ACTIVITY_PAGE_SIZE + 1}-{Math.min(activityPage * ACTIVITY_PAGE_SIZE, filteredRows.length)} dari {filteredRows.length} aktivitas</span>
        <div class="flex items-center gap-2">
          <Button variant="outline" size="sm" disabled={activityPage === 1} onclick={() => (activityPage -= 1)}><ChevronLeftIcon class="h-3.5 w-3.5" /> Sebelumnya</Button>
          <span>Halaman {activityPage} / {activityTotalPages}</span>
          <Button variant="outline" size="sm" disabled={activityPage === activityTotalPages} onclick={() => (activityPage += 1)}>Berikutnya <ChevronRightIcon class="h-3.5 w-3.5" /></Button>
        </div>
      </div>
    {/if}
  </section>

  <section class="rounded-lg border border-red-100 bg-red-50 p-4 shadow-sm">
    <div class="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
      <div class="max-w-2xl">
        <h2 class="font-semibold text-red-900">Flush Aktivitas</h2>
        <p class="mt-1 text-sm text-red-700">
          Menghapus log stok barang jadi, stok kain, dan stok hijab. Riwayat proses produksi dan perbaikan reject tidak dihapus karena dipakai menghitung gaji. Data inti seperti barang keluar, transaksi keuangan, pembayaran gaji, stok, model, dan akun juga tidak dihapus.
        </p>
      </div>
      <div class="grid gap-2 sm:min-w-[360px]">
        <label class="flex items-center gap-2 text-sm font-medium text-red-800">
          <input type="checkbox" bind:checked={flushConfirm} class="h-4 w-4 rounded border-red-300" />
          Saya paham log aktivitas akan dihapus permanen
        </label>
        <div class="flex gap-2">
          <Input type="password" bind:value={flushPassword} placeholder="Password flush" class="bg-white" />
          <Button variant="destructive" onclick={flushActivity} disabled={flushing || !flushConfirm || flushPassword !== CORRECT_PASSWORD}>
            <TrashIcon class="h-4 w-4" />
            {flushing ? "Flush..." : "Flush"}
          </Button>
        </div>
      </div>
    </div>
  </section>
</div>
