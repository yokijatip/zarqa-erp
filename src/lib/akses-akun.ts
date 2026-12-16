// Alasan akun tidak boleh masuk. Aturannya sama dengan `alasanAksesDitolak` di repo Android.

type AkunAkses = {
  role: string;
  status_kerja?: string;
  tipe_akun?: string;
  tanggal_expired?: { toDate(): Date } | null;
};

export function alasanAksesDitolak(akun: AkunAkses, sekarang = new Date()): string | null {
  // Developer selalu bisa masuk supaya akun yang salah dinonaktifkan masih bisa dipulihkan.
  if (akun.role === 'developer') return null;
  if (akun.status_kerja === 'nonaktif') return 'Akun ini sudah dinonaktifkan. Hubungi admin.';
  if (akun.tipe_akun === 'temporary' && akun.tanggal_expired) {
    // Berlaku sampai akhir tanggal expired.
    const batas = akun.tanggal_expired.toDate();
    batas.setHours(23, 59, 59, 999);
    if (sekarang > batas) return 'Masa berlaku akun ini sudah habis. Hubungi admin.';
  }
  return null;
}
