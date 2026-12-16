// Menentukan apakah suatu pekerjaan sudah ikut dibayar pada pembayaran gaji sebelumnya.

export type PembayaranPeriode = {
  periode_start: string;
  periode_end: string;
  created_at?: { toDate?: () => Date } | null;
};

export function tercakupPembayaran(waktu: number, p: PembayaranPeriode): boolean {
  // Data lama periode "Semua" disimpan dengan awal = akhir = saat dibayar.
  const awal = p.periode_start === p.periode_end ? 0 : Date.parse(p.periode_start);
  // Pekerjaan yang dicatat setelah pembayaran belum ikut dibayar.
  const dibuat = p.created_at?.toDate?.().getTime() ?? Infinity;
  return waktu >= awal && waktu <= Math.min(Date.parse(p.periode_end), dibuat);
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
