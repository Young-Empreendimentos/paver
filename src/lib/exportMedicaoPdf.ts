import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';

export interface MedicaoPdfLinha {
  competencia: string; // "Medição inicial" ou "16–31/12/2026"
  periodo: string;     // "Aberta" | "Fechada" | "—"
  empreiteiro: string; // razão social ou "—"
  quinzena: number;    // metragem feita neste período
  acumulado: number;   // acumulado até este período (inclui a inicial)
}

export interface MedicaoPdfServico {
  sistema: string;   // nome do serviço (ex. "Água")
  unidade: string;   // "m" | "m²"
  linhas: MedicaoPdfLinha[];
  totalAcumulado: number;
}

export interface MedicaoPdfData {
  obraNome: string;
  geradoEm: string;
  autor: string;
  servicos: MedicaoPdfServico[];
}

const fmt = (n: number) =>
  n.toLocaleString('pt-BR', { maximumFractionDigits: 1, minimumFractionDigits: 0 });

export function exportMedicaoPdf(d: MedicaoPdfData) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 15;
  let y = margin;

  // ── Título ──
  doc.setFontSize(16);
  doc.setFont('helvetica', 'bold');
  doc.text('Relatório de medições', margin, y);
  y += 8;

  doc.setFontSize(10);
  doc.setFont('helvetica', 'normal');
  doc.text(d.obraNome, margin, y);
  y += 6;
  doc.setFontSize(8);
  doc.setTextColor(120);
  doc.text(`Gerado em ${d.geradoEm}${d.autor ? ` · ${d.autor}` : ''}`, margin, y);
  doc.setTextColor(0);
  y += 8;

  const servicosComDados = d.servicos.filter(s => s.linhas.length > 0);
  if (servicosComDados.length === 0) {
    doc.setFontSize(10);
    doc.setFont('helvetica', 'italic');
    doc.text('Nenhuma medição lançada para esta obra.', margin, y);
  }

  for (const s of servicosComDados) {
    if (y > pageH - 40) { doc.addPage(); y = margin; }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.text(s.sistema, margin, y);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.text(`Acumulado: ${fmt(s.totalAcumulado)} ${s.unidade}`, pageWidth - margin, y, { align: 'right' });
    y += 3;

    autoTable(doc, {
      startY: y,
      margin: { left: margin, right: margin },
      head: [['Medição', 'Situação', 'Empreiteiro', `Na quinzena (${s.unidade})`, `Acumulado (${s.unidade})`]],
      body: s.linhas.map(l => [
        l.competencia,
        l.periodo,
        l.empreiteiro,
        fmt(l.quinzena),
        fmt(l.acumulado),
      ]),
      styles: { fontSize: 8, cellPadding: 1.8 },
      headStyles: { fillColor: [254, 80, 9], textColor: 255, fontStyle: 'bold', fontSize: 8 },
      columnStyles: {
        0: { cellWidth: 36 },
        1: { cellWidth: 22 },
        2: { cellWidth: 'auto' },
        3: { halign: 'right', cellWidth: 30 },
        4: { halign: 'right', cellWidth: 30 },
      },
    });
    y = ((doc as any).lastAutoTable?.finalY || y) + 10;
  }

  const safeName = (d.obraNome || 'obra').replace(/[^\p{L}\p{N}]+/gu, '_').slice(0, 40);
  const dateStr = new Date().toISOString().slice(0, 10);
  doc.save(`Medicoes_${safeName}_${dateStr}.pdf`);
}
