import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Scale, Loader2, Info } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableHeader, TableBody, TableHead, TableRow, TableCell } from '@/components/ui/table';
import { fetchObras, fetchAvancoCusto, type AvancoCustoItem } from '@/services/api';

// Número BR enxuto
function fmtNum(v: number) {
  const n = Math.round((Number(v) || 0) * 100) / 100;
  const s = n.toFixed(2).replace(/\.?0+$/, '');
  const parts = s.split('.');
  parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return parts.length > 1 ? parts[0] + ',' + parts[1] : parts[0];
}
const fmtPct = (v: number | null) => (v == null ? '—' : fmtNum(Math.round(v * 10) / 10) + '%');
const fmtRs = (v: number | null) => (v == null ? '—' : 'R$ ' + fmtNum(v));

function agrega(itens: AvancoCustoItem[]) {
  let somaAv = 0, n = 0, somaCusto = 0, somaAvCusto = 0, comCusto = 0, comAvanco = 0;
  for (const it of itens) {
    const av = Number(it.avanco_pct) || 0;
    n++; somaAv += av;
    if (av > 0) comAvanco++;
    if (it.custo_orcado != null) {
      comCusto++;
      somaCusto += Number(it.custo_orcado);
      somaAvCusto += av * Number(it.custo_orcado);
    }
  }
  return {
    n, comCusto, comAvanco,
    mediaSimples: n > 0 ? somaAv / n : 0,
    ponderado: somaCusto > 0 ? somaAvCusto / somaCusto : 0,
    custoTotal: somaCusto,
  };
}

export default function AvancoCusto() {
  const [obraSel, setObraSel] = useState('');
  const { data: obras = [] } = useQuery({ queryKey: ['obras'], queryFn: fetchObras });
  const obraAtual = obras.find((o) => o.id === obraSel) ?? obras[0];
  const obraId = obraAtual?.id ?? '';

  const { data: itens = [], isLoading } = useQuery({
    queryKey: ['avanco-custo', obraId],
    queryFn: () => fetchAvancoCusto(obraId),
    enabled: !!obraId,
  });

  const g = useMemo(() => agrega(itens), [itens]);
  const porLote = useMemo(() => {
    const m = new Map<string, AvancoCustoItem[]>();
    for (const it of itens) {
      const k = it.lote || '(sem lote)';
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(it);
    }
    return [...m.entries()]
      .map(([lote, arr]) => ({ lote, ...agrega(arr) }))
      .sort((a, b) => b.custoTotal - a.custoTotal);
  }, [itens]);
  const semCusto = useMemo(() => itens.filter((it) => it.custo_orcado == null), [itens]);
  const linhas = useMemo(
    () => [...itens].sort((a, b) => (Number(b.custo_orcado) || 0) - (Number(a.custo_orcado) || 0)),
    [itens],
  );

  const diff = g.ponderado - g.mediaSimples;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-heading font-bold text-foreground flex items-center gap-2">
          <Scale className="h-6 w-6 text-accent" /> Avanço por Custo
        </h1>
        <p className="text-muted-foreground font-body">
          % de obra concluída <strong>ponderado pelo custo orçado</strong> — os itens mais caros pesam mais, ao
          contrário da média simples. Considera <strong>todos os serviços</strong> da obra. Tela de leitura; não altera nada.
        </p>
      </div>

      <div className="max-w-sm">
        <label className="text-xs text-muted-foreground font-body block mb-1">Obra</label>
        <Select value={obraAtual?.id ?? ''} onValueChange={setObraSel}>
          <SelectTrigger className="font-body"><SelectValue placeholder="Escolha a obra" /></SelectTrigger>
          <SelectContent>
            {obras.map((o) => <SelectItem key={o.id} value={o.id} className="font-body">{o.nome}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>

      {!obraAtual ? (
        <Card><CardContent className="py-12 text-center text-sm text-muted-foreground font-body">Nenhuma obra cadastrada.</CardContent></Card>
      ) : isLoading ? (
        <div className="flex justify-center py-12"><Loader2 className="h-8 w-8 animate-spin text-accent" /></div>
      ) : itens.length === 0 ? (
        <Card><CardContent className="py-12 text-center text-sm text-muted-foreground font-body">Esta obra não tem itens cadastrados.</CardContent></Card>
      ) : (
        <>
          {/* Cards principais */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <Card>
              <CardHeader className="pb-1"><CardTitle className="text-xs font-body text-muted-foreground font-normal">% média simples (hoje)</CardTitle></CardHeader>
              <CardContent><div className="text-3xl font-heading font-bold text-foreground">{fmtPct(g.mediaSimples)}</div></CardContent>
            </Card>
            <Card className="border-accent/40">
              <CardHeader className="pb-1"><CardTitle className="text-xs font-body text-accent font-normal">% ponderado pelo custo</CardTitle></CardHeader>
              <CardContent>
                <div className="text-3xl font-heading font-bold text-accent">{fmtPct(g.ponderado)}</div>
                {Math.abs(diff) >= 0.05 && (
                  <div className={`text-xs font-body mt-0.5 ${diff >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
                    {diff >= 0 ? '+' : ''}{fmtNum(Math.round(diff * 10) / 10)} pp vs. média simples
                  </div>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-1"><CardTitle className="text-xs font-body text-muted-foreground font-normal">Custo orçado (total)</CardTitle></CardHeader>
              <CardContent><div className="text-2xl font-heading font-bold text-foreground">{fmtRs(g.custoTotal)}</div></CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-1"><CardTitle className="text-xs font-body text-muted-foreground font-normal">Itens</CardTitle></CardHeader>
              <CardContent>
                <div className="text-2xl font-heading font-bold text-foreground">{g.n}</div>
                <div className="text-xs font-body text-muted-foreground mt-0.5">{g.comAvanco} com avanço lançado · {g.comCusto} com custo</div>
              </CardContent>
            </Card>
          </div>

          <div className="flex items-start gap-2 text-xs text-muted-foreground font-body bg-muted/40 rounded-md p-3">
            <Info className="h-4 w-4 shrink-0 mt-0.5" />
            <span>
              O <strong>ponderado</strong> = Σ(avanço do item × custo orçado) ÷ Σ(custo orçado). O custo vem do orçamento
              (já no banco, idêntico ao Sienge) e o avanço vem do <strong>último lançamento no diário</strong> de cada item.
            </span>
          </div>

          {/* Por lote */}
          {porLote.length > 1 && (
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm font-heading">Por lote</CardTitle></CardHeader>
              <CardContent className="p-0 overflow-x-auto">
                <Table>
                  <TableHeader><TableRow>
                    <TableHead className="font-heading">Lote</TableHead>
                    <TableHead className="font-heading text-right">Itens</TableHead>
                    <TableHead className="font-heading text-right">Custo orçado</TableHead>
                    <TableHead className="font-heading text-right">% média</TableHead>
                    <TableHead className="font-heading text-right">% ponderado</TableHead>
                  </TableRow></TableHeader>
                  <TableBody>
                    {porLote.map((l) => (
                      <TableRow key={l.lote}>
                        <TableCell className="font-body">{l.lote}</TableCell>
                        <TableCell className="font-body text-right">{l.n}</TableCell>
                        <TableCell className="font-body text-right">{fmtRs(l.custoTotal)}</TableCell>
                        <TableCell className="font-body text-right">{fmtPct(l.mediaSimples)}</TableCell>
                        <TableCell className="font-body text-right font-semibold text-accent">{fmtPct(l.ponderado)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}

          {/* Itens */}
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm font-heading">Itens (do mais caro ao mais barato)</CardTitle></CardHeader>
            <CardContent className="p-0 overflow-x-auto">
              <Table>
                <TableHeader><TableRow>
                  <TableHead className="font-heading">Código</TableHead>
                  <TableHead className="font-heading">Descrição</TableHead>
                  <TableHead className="font-heading">Lote</TableHead>
                  <TableHead className="font-heading text-right">Custo orçado</TableHead>
                  <TableHead className="font-heading text-right">Peso no custo</TableHead>
                  <TableHead className="font-heading text-right">Avanço</TableHead>
                </TableRow></TableHeader>
                <TableBody>
                  {linhas.map((it) => {
                    const peso = g.custoTotal > 0 && it.custo_orcado != null ? (Number(it.custo_orcado) / g.custoTotal) * 100 : null;
                    const av = Number(it.avanco_pct) || 0;
                    return (
                      <TableRow key={it.eap_item_id}>
                        <TableCell className="font-body text-xs whitespace-nowrap">{it.codigo || '—'}</TableCell>
                        <TableCell className="font-body text-xs">{it.descricao || '—'}</TableCell>
                        <TableCell className="font-body text-xs">{it.lote || '—'}</TableCell>
                        <TableCell className="font-body text-right">{it.custo_orcado == null ? <Badge variant="outline" className="text-[10px]">sem custo</Badge> : fmtRs(Number(it.custo_orcado))}</TableCell>
                        <TableCell className="font-body text-right text-xs text-muted-foreground">{peso == null ? '—' : fmtPct(peso)}</TableCell>
                        <TableCell className="font-body text-right">
                          <span className={`font-semibold ${av >= 100 ? 'text-emerald-600 dark:text-emerald-400' : av > 0 ? 'text-foreground' : 'text-muted-foreground'}`}>{fmtPct(av)}</span>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          {semCusto.length > 0 && (
            <Card className="border-amber-300/50">
              <CardHeader className="pb-2"><CardTitle className="text-sm font-heading text-amber-700 dark:text-amber-400">A conferir — {semCusto.length} item(ns) sem custo no orçamento</CardTitle></CardHeader>
              <CardContent className="text-xs font-body text-muted-foreground space-y-0.5">
                {semCusto.slice(0, 20).map((it) => <div key={it.eap_item_id}>{it.codigo} · {it.descricao}</div>)}
                {semCusto.length > 20 && <div className="pt-1 italic">+ {semCusto.length - 20} item(ns)…</div>}
              </CardContent>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
