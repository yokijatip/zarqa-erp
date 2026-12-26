// Kode barcode per barang fisik: MODEL-WARNA-UKURAN (LUNA-HIT-SM) dan
// HJB-MODEL-WARNA untuk hijab. Singkatannya sama dengan ID batch.
import { canonicalUkuran, type KodeBarang, type ModelBaju, type StokBarangJadi, type StokHijab } from '../types';
import { singkat } from '../kode-batch';

export type VarianFisik = Omit<KodeBarang, 'id' | 'kode_model' | 'kode_warna' | 'createdAt'>;

const kunci = (teks?: string) => (teks ?? '').trim().toLowerCase();

export function kunciVarian(v: VarianFisik): string {
  return v.jenis === 'hijab'
    ? `hijab|${v.stok_hijab_id}`
    : `baju|${v.model_id}|${kunci(v.nama_warna)}|${v.ukuran}`;
}

export function namaBarang(v: Pick<VarianFisik, 'nama_model' | 'nama_warna' | 'ukuran'>): string {
  return [v.nama_model, v.nama_warna, v.ukuran].filter(Boolean).join(' · ');
}

/** Semua barang yang bisa diberi label. Model yang menumpang stok model lain dilewati. */
export function daftarVarian(models: ModelBaju[], stokJadi: StokBarangJadi[], stokHijab: StokHijab[]): VarianFisik[] {
  const hasil = new Map<string, VarianFisik>();
  const tambah = (v: VarianFisik) => {
    if (!hasil.has(kunciVarian(v))) hasil.set(kunciVarian(v), v);
  };
  for (const model of models) {
    if (!model.aktif || (model.stok_model_id && model.stok_model_id !== model.id)) continue;
    const dasar = { jenis: 'baju' as const, model_id: model.id, nama_model: model.nama_model };
    const warnaList = model.warna_tersedia?.length ? model.warna_tersedia : [undefined];
    for (const warna of warnaList) {
      for (const ukuran of model.ukuran_tersedia) {
        tambah({
          ...dasar,
          ...(warna ? { warna_id: warna.warna_id, nama_warna: warna.nama_warna, kode_hex_warna: warna.kode_hex } : {}),
          ukuran: canonicalUkuran(ukuran),
        });
      }
    }
    // Stok lama bisa memakai warna/ukuran yang sudah dilepas dari model.
    for (const stok of stokJadi) {
      if (stok.model_id !== model.id || stok.stok_tersedia <= 0) continue;
      tambah({
        ...dasar,
        ...(stok.nama_warna ? { nama_warna: stok.nama_warna } : {}),
        ...(stok.kode_hex_warna ? { kode_hex_warna: stok.kode_hex_warna } : {}),
        ukuran: canonicalUkuran(stok.ukuran),
      });
    }
  }
  for (const stok of stokHijab) {
    tambah({
      jenis: 'hijab',
      model_id: stok.model_hijab_id ?? stok.id,
      nama_model: stok.nama_hijab,
      ...(stok.warna_id ? { warna_id: stok.warna_id } : {}),
      ...(stok.nama_warna ? { nama_warna: stok.nama_warna } : {}),
      ...(stok.kode_hex_warna ? { kode_hex_warna: stok.kode_hex_warna } : {}),
      stok_hijab_id: stok.id,
    });
  }
  return [...hasil.values()];
}

/** Singkatan yang sudah dipakai barang lain diberi angka: LUNA, LUN2, ..., LU10. */
function singkatanBebas(teks: string, panjang: number, cadangan: string, terpakai: Set<string>): string {
  const dasar = singkat(teks.normalize('NFKD').replace(/[\u0300-\u036f]/g, ''), panjang) || cadangan;
  if (!terpakai.has(dasar)) return dasar;
  for (let n = 2; ; n++) {
    const calon = dasar.slice(0, Math.max(1, panjang - String(n).length)) + n;
    if (!terpakai.has(calon)) return calon;
  }
}

/** Kode untuk varian yang belum punya; varian yang sudah punya kode dilewati. */
export function buatKode(varian: VarianFisik[], ada: KodeBarang[]): KodeBarang[] {
  const punya = new Set(ada.map(kunciVarian));
  const model = new Map(ada.map((k) => [`${k.jenis}|${k.model_id}`, k.kode_model]));
  const warna = new Map(ada.map((k) => [kunci(k.nama_warna), k.kode_warna]));
  const id = new Set(ada.map((k) => k.id));
  const baru: KodeBarang[] = [];

  for (const v of varian) {
    if (punya.has(kunciVarian(v))) continue;
    punya.add(kunciVarian(v));
    const kunciModel = `${v.jenis}|${v.model_id}`;
    if (!model.has(kunciModel)) model.set(kunciModel, singkatanBebas(v.nama_model, 4, 'BRG', new Set(model.values())));
    const kunciWarna = kunci(v.nama_warna);
    if (!warna.has(kunciWarna)) {
      warna.set(kunciWarna, v.nama_warna ? singkatanBebas(v.nama_warna, 3, 'WRN', new Set(warna.values())) : '');
    }
    const kode_model = model.get(kunciModel)!;
    const kode_warna = warna.get(kunciWarna)!;
    const dasar = [v.jenis === 'hijab' ? 'HJB' : '', kode_model, kode_warna, v.ukuran?.replace(/[^A-Z0-9]/gi, '')]
      .filter(Boolean)
      .join('-')
      .toUpperCase();
    let kode = dasar;
    for (let n = 2; id.has(kode); n++) kode = `${dasar}${n}`;
    id.add(kode);
    baru.push({ ...v, id: kode, kode_model, kode_warna });
  }
  return baru;
}
