/**
 * Lê um número digitado no padrão brasileiro (ponto = milhar, vírgula = decimal),
 * mas também aceita o padrão com ponto decimal. Retorna null se vazio/inválido.
 *
 *  "1.275"      -> 1275      (ponto de milhar — 3 dígitos depois)
 *  "1.275,50"   -> 1275.5    (milhar + decimal)
 *  "1.000.000"  -> 1000000   (vários pontos = milhar)
 *  "3,53"       -> 3.53      (vírgula = decimal)
 *  "3.53"       -> 3.53      (ponto decimal, <3 dígitos depois)
 *  "1275"       -> 1275
 */
export function parseNumBR(s: string | number | null | undefined): number | null {
  if (s == null) return null;
  if (typeof s === 'number') return Number.isFinite(s) ? s : null;
  let t = String(s).trim();
  if (!t) return null;
  if (t.includes(',')) {
    // vírgula é o decimal; pontos são separadores de milhar
    t = t.replace(/\./g, '').replace(',', '.');
  } else {
    const dots = (t.match(/\./g) || []).length;
    if (dots > 1) {
      t = t.replace(/\./g, ''); // vários pontos = milhar
    } else if (dots === 1) {
      const depois = t.split('.')[1] || '';
      if (/^\d{3}$/.test(depois)) t = t.replace(/\./g, ''); // "1.275" -> milhar
      // senão mantém o ponto como decimal ("3.53")
    }
  }
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}
