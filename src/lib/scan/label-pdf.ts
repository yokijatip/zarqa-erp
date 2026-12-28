import { jsPDF } from 'jspdf';
import type { KodeBarang } from '$lib/types';
import { code128 } from './code128';

export type UkuranLabel = { lebar: number; tinggi: number };

// Printer label 203 dpi mencetak 8 titik per mm. Lebar garis harus kelipatan titik supaya rapi.
const TITIK = 0.125;
const ZONA_KOSONG = 10; // modul kosong wajib di kiri dan kanan barcode

/** Lebar 1 modul barcode dalam mm; di bawah 2 titik (0,25 mm) sulit dibaca scanner. */
export function lebarModul(kode: string, lebarLabel: number): number {
  const modul = code128(kode).reduce((a, b) => a + b, 0) + ZONA_KOSONG * 2;
  return Math.min(3, Math.floor(lebarLabel / modul / TITIK)) * TITIK;
}

export function buatPdfLabel(daftar: { kode: KodeBarang; jumlah: number }[], ukuran: UkuranLabel): jsPDF {
  const { lebar, tinggi } = ukuran;
  const orientation = lebar >= tinggi ? 'landscape' : 'portrait';
  const pdf = new jsPDF({ unit: 'mm', format: [lebar, tinggi], orientation, compress: true });
  const tengah = lebar / 2;
  let pertama = true;

  for (const { kode, jumlah } of daftar) {
    const garis = code128(kode.id);
    const modul = lebarModul(kode.id, lebar);
    if (modul < TITIK * 2) throw new Error(`Label ${(lebar / 10).toLocaleString('id-ID')} cm terlalu sempit untuk kode ${kode.id}`);
    const keterangan = [kode.nama_warna, kode.ukuran && `Uk. ${kode.ukuran}`].filter(Boolean).join('   ');

    for (let i = 0; i < jumlah; i++) {
      if (!pertama) pdf.addPage([lebar, tinggi], orientation);
      pertama = false;
      pdf.setFont('helvetica', 'bold').setFontSize(10);
      pdf.text(pdf.splitTextToSize(kode.nama_model, lebar - 4)[0], tengah, tinggi * 0.16, { align: 'center' });
      pdf.setFontSize(9);
      pdf.text(pdf.splitTextToSize(keterangan || ' ', lebar - 4)[0], tengah, tinggi * 0.3, { align: 'center' });
      let x = tengah - (garis.reduce((a, b) => a + b, 0) * modul) / 2;
      garis.forEach((n, urutan) => {
        if (urutan % 2 === 0) pdf.rect(x, tinggi * 0.37, n * modul, tinggi * 0.43, 'F');
        x += n * modul;
      });
      pdf.setFontSize(9);
      pdf.text(kode.id, tengah, tinggi * 0.93, { align: 'center' });
    }
  }
  return pdf;
}
