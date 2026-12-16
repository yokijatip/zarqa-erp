// Menyalin ganti nama/kode warna ke data yang menyimpan salinan warna.
// Fungsi murni: mengembalikan objek yang sama kalau tidak ada yang berubah.

export type GantiWarna = { id: string; namaLama: string; nama: string; hex: string };

export function kunciWarna(nama: string): string {
  return nama.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
}

export function gantiWarna<T>(nilai: T, g: GantiWarna): T {
  if (Array.isArray(nilai)) {
    const hasil = nilai.map((v) => gantiWarna(v, g));
    return (hasil.some((v, i) => v !== nilai[i]) ? hasil : nilai) as T;
  }
  // Timestamp dkk. bukan objek polos, jangan dibongkar.
  if (!nilai || typeof nilai !== 'object' || Object.getPrototypeOf(nilai) !== Object.prototype) return nilai;

  const asal = nilai as Record<string, unknown>;
  const namaLama = g.namaLama.trim().toLowerCase();
  const cocok = asal.warna_id
    ? asal.warna_id === g.id
    : typeof asal.nama_warna === 'string' && asal.nama_warna.trim().toLowerCase() === namaLama;

  let berubah = false;
  const hasil: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(asal)) {
    let next = gantiWarna(value, g);
    if (cocok && key === 'nama_warna') next = g.nama;
    // Salinan nama kain di batch berbentuk "Toyobo (Hitam)".
    const akhiran = ` (${g.namaLama})`;
    if (key === 'nama_kain' && typeof next === 'string' && next.endsWith(akhiran)) {
      next = `${next.slice(0, -akhiran.length)} (${g.nama})`;
    }
    if (cocok && (key === 'kode_hex_warna' || key === 'kode_hex')) next = g.hex;
    // Data lama memetakan stok hijab per nama warna, bukan per id.
    if (key === 'stok_hijab_per_warna' && next && typeof next === 'object') {
      const peta = next as Record<string, unknown>;
      const lama = kunciWarna(g.namaLama);
      const baru = kunciWarna(g.nama);
      if (lama !== baru && lama in peta) {
        const { [lama]: stok, ...sisa } = peta;
        next = { ...sisa, [baru]: stok };
      }
    }
    if (next !== value) berubah = true;
    hasil[key] = next;
  }
  return (berubah ? hasil : nilai) as T;
}

/** ID dokumen stok baju berakhiran nama warna; ikut dipindah supaya nama lama bisa dipakai lagi. */
export function idStokBaru(id: string, g: GantiWarna): string {
  const lama = `__${kunciWarna(g.namaLama)}`;
  const baru = `__${kunciWarna(g.nama)}`;
  return id.endsWith(lama) ? id.slice(0, -lama.length) + baru : id;
}
