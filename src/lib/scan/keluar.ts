// Aturan scan barang keluar. Fungsi murni; tulis Firestore ada di firebase/scan-barang.ts.
import type { BarangKeluarItem, DetailKeluar, KodeBarang, ModelBaju, ModelHijab, SumberProduksi, VarianPenjualan } from '../types';
import { defaultVarianPenjualan, getAddOnPenjualan } from '../types';
import { hargaCustomVarianUntukUkuran, hargaProduksiUntukUkuran } from '../sales/penjualan';
import { namaBarang } from './kode';

export type BarisScan = {
  id: string;
  waktu: number;
  kode: string;
  status: 'ok' | 'gagal' | 'batal';
  judul: string;
  detail?: string;
  hex?: string;
  /** Kosong kalau kodenya tidak dikenal. */
  jenis?: 'baju' | 'hijab';
  tujuan?: string;
  data?: unknown;
};

/** Yang disimpan di baris scan keluar, supaya bisa dijadikan set atau dibatalkan. */
export type DataKeluar = { doc_id: string; barang: KodeBarang; hijab?: KodeBarang; item: BarangKeluarItem };

/**
 * Baju yang boleh dipasangi hijab: harus scan tepat sebelumnya (baris terbaru di depan).
 * Scan baju yang gagal memutus pasangan, supaya hijab tidak menempel ke baju yang salah.
 */
export function bajuUntukHijab(rows: BarisScan[], tujuan: string): BarisScan | null {
  const terakhir = rows.find((r) => r.status !== 'batal' && !(r.status === 'gagal' && r.jenis === 'hijab'));
  if (!terakhir || terakhir.status !== 'ok' || terakhir.jenis !== 'baju' || terakhir.tujuan !== tujuan) return null;
  return (terakhir.data as DataKeluar).hijab ? null : terakhir;
}

// ── Menyusun item 1 pcs ──────────────────────────────────────────

function warnaItem(kode: KodeBarang) {
  return {
    ...(kode.warna_id ? { warna_id: kode.warna_id } : {}),
    ...(kode.nama_warna ? { nama_warna: kode.nama_warna } : {}),
    ...(kode.kode_hex_warna ? { kode_hex_warna: kode.kode_hex_warna } : {}),
  };
}

function itemVarian(kode: KodeBarang, model: ModelBaju, varian: VarianPenjualan, hargaProduksi: number): BarangKeluarItem {
  return {
    model_id: model.id,
    stok_model_id: kode.model_id,
    nama_model: model.nama_model,
    varian_id: varian.id,
    nama_varian: varian.nama_varian,
    komponen_varian: varian.komponen,
    ...warnaItem(kode),
    detail_keluar: [{ ukuran: kode.ukuran!, jumlah_pcs: 1, harga_produksi: hargaProduksi }],
    total_pcs: 1,
    status: 'keluar',
  };
}

export function itemBaju(kode: KodeBarang, models: ModelBaju[]): BarangKeluarItem {
  const model = models.find((m) => m.id === kode.model_id);
  if (!model) throw new Error(`Model ${kode.nama_model} sudah tidak ada`);
  return itemVarian(kode, model, defaultVarianPenjualan(model.id, model.nama_model), hargaProduksiUntukUkuran(model, kode.ukuran!));
}

export function itemHijab(kode: KodeBarang, hijabs: ModelHijab[]): BarangKeluarItem {
  const model = hijabs.find((m) => m.id === kode.model_id);
  return {
    jenis_produk: 'hijab',
    model_id: kode.model_id,
    model_hijab_id: kode.model_id,
    stok_hijab_id: kode.stok_hijab_id,
    nama_model: kode.nama_model,
    nama_hijab: kode.nama_model,
    ...warnaItem(kode),
    detail_keluar: [],
    harga_jual_per_pcs: model?.harga_jual ?? 0,
    harga_produksi_per_pcs: model?.harga_produksi ?? 0,
    total_pcs: 1,
    status: 'keluar',
  };
}

/** Set = varian penjualan yang isinya baju ini + 1 hijab dengan model yang di-scan. */
export function itemSet(baju: KodeBarang, hijab: KodeBarang, models: ModelBaju[], hijabs: ModelHijab[]): BarangKeluarItem {
  const samaHijab = (k: VarianPenjualan['komponen'][number]) =>
    k.model_hijab_id
      ? k.model_hijab_id === hijab.model_id
      : k.stok_hijab_id === hijab.stok_hijab_id || k.nama.trim().toLowerCase() === hijab.nama_model.trim().toLowerCase();
  const cari = (daftar: ModelBaju[]) =>
    daftar.flatMap((model) =>
      getAddOnPenjualan(model)
        .filter((varian) => {
          // shortcut: hanya set berisi tepat 1 hijab; set berisi 2+ aksesori dicatat manual sampai dibutuhkan.
          const aksesori = varian.komponen.filter((k) => k.tipe === 'aksesori' && k.jumlah > 0);
          return aksesori.length === 1 && aksesori[0].jumlah === 1 && samaHijab(aksesori[0]);
        })
        .map((varian) => ({ model, varian })),
    );
  const induk = models.find((m) => m.id === baju.model_id);
  if (!induk) throw new Error(`Model ${baju.nama_model} sudah tidak ada`);
  let cocok = cari([induk]);
  // Set juga bisa dibuat sebagai model tersendiri yang menumpang stok baju ini.
  if (cocok.length === 0) cocok = cari(models.filter((m) => m.aktif && m.id !== induk.id && m.stok_model_id === induk.id));
  if (cocok.length === 0) throw new Error(`${baju.nama_model} tidak punya varian set dengan ${hijab.nama_model}`);
  if (cocok.length > 1) throw new Error(`${baju.nama_model} punya ${cocok.length} varian set dengan ${hijab.nama_model}. Catat manual di Barang Keluar`);

  const { model, varian } = cocok[0];
  const hpp =
    hargaCustomVarianUntukUkuran(varian, 'produksi', baju.ukuran!) ??
    hargaProduksiUntukUkuran(induk, baju.ukuran!) + (hijabs.find((m) => m.id === hijab.model_id)?.harga_produksi ?? 0);
  // Stok hijab dikunci ke yang di-scan, bukan ke pemetaan warna di master.
  const komponen = varian.komponen.map((k) => {
    if (k.tipe !== 'aksesori' || k.jumlah <= 0) return k;
    const { stok_hijab_per_warna: _, ...sisa } = k;
    return { ...sisa, ref_id: hijab.stok_hijab_id, stok_hijab_id: hijab.stok_hijab_id, model_hijab_id: hijab.model_id, kelola_stok: true };
  });
  return itemVarian(baju, model, { ...varian, komponen }, hpp);
}

export function namaItem(data: Pick<DataKeluar, 'barang' | 'hijab'>): string {
  return namaBarang(data.barang) + (data.hijab ? ` + ${namaBarang(data.hijab)}` : '');
}

// ── Menggabung ke satu catatan harian ────────────────────────────

const stokHijabItem = (item: BarangKeluarItem): string | undefined =>
  item.stok_hijab_id ?? item.komponen_varian?.find((k) => k.tipe === 'aksesori' && k.jumlah > 0)?.stok_hijab_id;

function samaBarang(a: BarangKeluarItem, b: BarangKeluarItem): boolean {
  return a.status !== 'pending'
    && (a.jenis_produk ?? 'baju') === (b.jenis_produk ?? 'baju')
    && a.model_id === b.model_id
    && (a.varian_id ?? '') === (b.varian_id ?? '')
    && (a.nama_warna ?? '') === (b.nama_warna ?? '')
    && stokHijabItem(a) === stokHijabItem(b)
    && (a.biaya_admin_persen ?? 0) === (b.biaya_admin_persen ?? 0)
    && a.harga_jual_per_pcs === b.harga_jual_per_pcs
    && a.harga_produksi_per_pcs === b.harga_produksi_per_pcs;
}

const samaHarga = (a: DetailKeluar, b: DetailKeluar) =>
  a.harga_jual === b.harga_jual && a.harga_jual_bersih === b.harga_jual_bersih && a.harga_produksi === b.harga_produksi;

type GabungLot = (lama: SumberProduksi[] | undefined, lot: SumberProduksi) => SumberProduksi[];

/** Tambah 1 pcs. Harga yang berubah di tengah hari menjadi baris baru, bukan menimpa yang lama. */
export function tambahPcs(items: BarangKeluarItem[], satu: BarangKeluarItem, gabungLot: GabungLot): BarangKeluarItem[] {
  const detail = satu.detail_keluar[0];
  const index = items.findIndex((item) => {
    if (!samaBarang(item, satu)) return false;
    const ada = detail && item.detail_keluar.find((d) => d.ukuran === detail.ukuran);
    return !ada || samaHarga(ada, detail);
  });
  if (index < 0) return [...items, satu];
  return items.map((item, i) => {
    if (i !== index) return item;
    const ada = detail && item.detail_keluar.some((d) => d.ukuran === detail.ukuran);
    return {
      ...item,
      total_pcs: item.total_pcs + 1,
      detail_keluar: !detail ? item.detail_keluar : !ada ? [...item.detail_keluar, detail] : item.detail_keluar.map((d) =>
        d.ukuran !== detail.ukuran ? d : {
          ...d,
          jumlah_pcs: d.jumlah_pcs + 1,
          sumber: (detail.sumber ?? []).reduce(gabungLot, d.sumber ?? []),
        }),
    };
  });
}

/** Ambil kembali 1 pcs, beserta lot produksinya kalau ada. */
export function kurangiPcs(items: BarangKeluarItem[], satu: BarangKeluarItem): { items: BarangKeluarItem[]; lot?: SumberProduksi } {
  const detail = satu.detail_keluar[0];
  const index = items.findIndex((item) =>
    samaBarang(item, satu) && (!detail || item.detail_keluar.some((d) => d.ukuran === detail.ukuran && samaHarga(d, detail))));
  if (index < 0) throw new Error('Scan ini sudah dibatalkan atau diubah di menu Barang Keluar');

  let lot: SumberProduksi | undefined;
  const hasil = items.map((item, i) => {
    if (i !== index) return item;
    const detailBaru = item.detail_keluar.map((d) => {
      if (!detail || d.ukuran !== detail.ukuran) return d;
      const jumlah_pcs = d.jumlah_pcs - 1;
      const sumber = [...(d.sumber ?? [])];
      // Stok tanpa data lot tidak ikut tercatat di `sumber`, jadi lot bisa lebih sedikit dari pcs.
      if (sumber.reduce((sum, s) => sum + (s.jumlah_pcs ?? 0), 0) > jumlah_pcs) {
        const akhir = sumber.pop()!;
        lot = { ...akhir, jumlah_pcs: 1 };
        if (akhir.jumlah_pcs > 1) sumber.push({ ...akhir, jumlah_pcs: akhir.jumlah_pcs - 1 });
      }
      return { ...d, jumlah_pcs, sumber };
    }).filter((d) => d.jumlah_pcs > 0);
    return { ...item, total_pcs: item.total_pcs - 1, detail_keluar: detailBaru };
  }).filter((item) => item.total_pcs > 0);
  return { items: hasil, lot };
}

/** Perubahan stok akibat mengganti `hapus` dengan `tambah` (mis. baju saja menjadi set). */
export function selisihStok(hapus?: BarangKeluarItem, tambah?: BarangKeluarItem): { baju: number; hijab: Map<string, number> } {
  const hijab = new Map<string, number>();
  let baju = 0;
  for (const [item, tanda] of [[hapus, 1], [tambah, -1]] as const) {
    if (!item) continue;
    if (item.jenis_produk !== 'hijab') baju += tanda;
    const id = stokHijabItem(item);
    if (id) hijab.set(id, (hijab.get(id) ?? 0) + tanda);
  }
  return { baju, hijab };
}
