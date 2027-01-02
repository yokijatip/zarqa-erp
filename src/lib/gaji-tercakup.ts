// Menentukan apakah suatu pekerjaan sudah ikut dibayar pada pembayaran gaji sebelumnya.

export type PembayaranPeriode = {
  periode_start: string;
  periode_end: string;
  created_at?: { toDate?: () => Date } | null;
  /** Waktu pekerjaan terakhir yang benar-benar ada di slip. Kosong pada slip lama. */
  dihitung_sampai?: string;
};

export function tercakupPembayaran(waktu: number, p: PembayaranPeriode): boolean {
  // Data lama periode "Semua" disimpan dengan awal = akhir = saat dibayar.
  const awal = p.periode_start === p.periode_end ? 0 : Date.parse(p.periode_start);
  // Pekerjaan yang dicatat setelah pembayaran belum ikut dibayar.
  // Pekerjaan yang masuk saat halaman gaji sudah terbuka juga belum: tidak ada di slip.
  const batas = p.dihitung_sampai ? Date.parse(p.dihitung_sampai) : p.created_at?.toDate?.().getTime() ?? Infinity;
  return waktu >= awal && waktu <= Math.min(Date.parse(p.periode_end), batas);
}

/** Catatan berisi pcs yang bukan pekerjaan baru. Aturannya sama dengan `tahapKerja` di Android. */
export function bukanPekerjaan(r: { tipe?: string; status_dari?: string | null; status_ke?: string }): boolean {
  return r.tipe === 'edit_kuantitas'
    // Ditulis Android saat order jahit dibuat dari stok potongan.
    || (r.status_ke === 'CUTTING_DONE' && r.status_dari === 'CUTTING_DONE')
    // Mulai steam mencatat jumlah yang akan dikerjakan; yang dibayar hanya setorannya.
    || (r.status_ke === 'STEAM_IN_PROGRESS' && r.status_dari !== 'STEAM_IN_PROGRESS')
    // Upah jahit sudah dicatat saat JAHIT_DONE, yang bisa terjadi berbulan-bulan sebelum batch ditutup.
    || (r.status_ke === 'COMPLETED' && r.status_dari === 'JAHIT_DONE');
}

/** Sisa pekerjaan satu baris penggajian yang belum ikut pembayaran mana pun. */
export function sisaBelumDibayar<
  R extends {
    uid: string;
    divisi: string;
    total_pcs: number;
    jumlah_batch: number;
    breakdown: Array<{ waktu: number | null; pcs: number; batch_id: string }>;
  },
>(row: R, pembayaran: Array<PembayaranPeriode & { karyawan_uid: string; divisi: string }>): R {
  const milik = pembayaran.filter((p) => p.karyawan_uid === row.uid && p.divisi === row.divisi);
  const breakdown = row.breakdown.filter(
    (b) => !b.waktu || !milik.some((p) => tercakupPembayaran(b.waktu!, p)),
  );
  return {
    ...row,
    breakdown,
    total_pcs: breakdown.reduce((s, b) => s + b.pcs, 0),
    jumlah_batch: new Set(breakdown.map((b) => b.batch_id)).size,
  };
}

/** Bagi `total` pcs menurut perbandingan ukuran. Jumlah hasilnya selalu sama dengan `total`. */
export function bagiPcs(detail: { ukuran: string; jumlah_pcs: number }[], total: number) {
  const semula = detail.reduce((s, d) => s + d.jumlah_pcs, 0);
  let sisa = total;
  return detail.map((d, i) => {
    const jumlah_pcs = i === detail.length - 1 ? sisa : Math.floor((d.jumlah_pcs * total) / semula);
    sisa -= jumlah_pcs;
    return { ukuran: d.ukuran, jumlah_pcs };
  });
}
