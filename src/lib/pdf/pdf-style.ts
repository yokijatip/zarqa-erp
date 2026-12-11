// Gaya dokumen PDF bersama (semua export memakai kop, tabel, dan footer yang sama).
import type { jsPDF } from 'jspdf';

export type RGB = [number, number, number];

export const PDF_WARNA = {
  indigo: [29, 43, 83] as RGB,
  indigoSoft: [230, 233, 244] as RGB,
  ink: [28, 34, 51] as RGB,
  soft: [86, 93, 112] as RGB,
  garis: [221, 213, 194] as RGB,
  krem: [246, 241, 230] as RGB,
  baris: [252, 250, 245] as RGB,
  baik: [47, 125, 79] as RGB,
  buruk: [179, 56, 44] as RGB,
};

export const MARGIN_X = 14;

export function rupiahPdf(n: number): string {
  const v = Math.round(n || 0);
  return `${v < 0 ? '-' : ''}Rp ${Math.abs(v).toLocaleString('id-ID')}`;
}

export function tanggalCetak(): string {
  return new Date().toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' });
}

/**
 * Kop dokumen: pita indigo berisi nama usaha, lalu judul dan keterangan.
 * Mengembalikan posisi Y (mm) tempat isi dokumen boleh mulai.
 */
export function kopDokumen(
  doc: jsPDF,
  opts: { judul: string; keterangan?: string[] },
): number {
  const lebar = doc.internal.pageSize.getWidth();
  doc.setFillColor(...PDF_WARNA.indigo);
  doc.rect(0, 0, lebar, 16, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(255, 255, 255);
  doc.text('Zarqa', MARGIN_X, 10.5);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text('Moeslim Fashion', MARGIN_X + 17, 10.5);
  doc.text(`Dicetak ${tanggalCetak()}`, lebar - MARGIN_X, 10.5, { align: 'right' });

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.setTextColor(...PDF_WARNA.ink);
  doc.text(opts.judul, MARGIN_X, 27);

  let y = 27;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(...PDF_WARNA.soft);
  for (const baris of opts.keterangan ?? []) {
    y += 5.5;
    doc.text(baris, MARGIN_X, y);
  }
  y += 5;
  doc.setDrawColor(...PDF_WARNA.garis);
  doc.setLineWidth(0.3);
  doc.line(MARGIN_X, y, lebar - MARGIN_X, y);
  return y + 6;
}

/** Judul bagian kecil di atas tabel. */
export function judulBagian(doc: jsPDF, teks: string, y: number): number {
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(...PDF_WARNA.indigo);
  doc.text(teks, MARGIN_X, y);
  return y + 3;
}

/** Opsi dasar autoTable: kepala indigo, garis tipis krem, baris selang-seling lembut. */
export function temaTabel() {
  return {
    theme: 'grid' as const,
    margin: { left: MARGIN_X, right: MARGIN_X, bottom: 16 },
    styles: {
      font: 'helvetica',
      fontSize: 8.5,
      cellPadding: 2.2,
      textColor: PDF_WARNA.ink,
      lineColor: PDF_WARNA.garis,
      lineWidth: 0.1,
    },
    headStyles: { fillColor: PDF_WARNA.indigo, textColor: [255, 255, 255] as RGB, fontStyle: 'bold' as const },
    footStyles: { fillColor: PDF_WARNA.indigoSoft, textColor: PDF_WARNA.indigo, fontStyle: 'bold' as const },
    alternateRowStyles: { fillColor: PDF_WARNA.baris },
  };
}

/** Footer di setiap halaman: garis, nama sistem, nomor halaman. */
export function footerHalaman(doc: jsPDF): void {
  const total = doc.getNumberOfPages();
  const lebar = doc.internal.pageSize.getWidth();
  const tinggi = doc.internal.pageSize.getHeight();
  for (let i = 1; i <= total; i++) {
    doc.setPage(i);
    doc.setDrawColor(...PDF_WARNA.garis);
    doc.setLineWidth(0.2);
    doc.line(MARGIN_X, tinggi - 11, lebar - MARGIN_X, tinggi - 11);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(...PDF_WARNA.soft);
    doc.text('Zarqa ERP', MARGIN_X, tinggi - 6.5);
    doc.text(`Halaman ${i} dari ${total}`, lebar - MARGIN_X, tinggi - 6.5, { align: 'right' });
  }
}
