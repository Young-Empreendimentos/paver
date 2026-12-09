import { Fragment, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Boxes, Settings2, Loader2, ArrowDownToLine, ArrowUpFromLine, ClipboardCheck,
  Plus, Camera, ArrowLeft, AlertTriangle, CheckCircle2, Receipt, Upload, Sparkles, Trash2, ChevronRight, ChevronDown,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableHeader, TableBody, TableHead, TableRow, TableCell } from '@/components/ui/table';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/hooks/use-toast';
import {
  fetchObras, fetchEstoqueItens, fetchEstoqueMovimentos, fetchInventarios, fetchInventarioItens,
  createInventario, deleteInventario, insertInventarioItens, updateInventarioItem, aplicarInventario,
  uploadPrivateFile, getSignedUrl, removeStorageFile, EMPREITEIROS_BUCKET,
  uploadNfPdf, extrairNf, fetchEstoqueNfMapa, fetchEstoqueNotas, lancarEntradaEstoque, normalizaDescNf,
  type EstoqueItem, type EstoqueMovimento, type EstoqueInventario, type EstoqueInventarioItem,
} from '@/services/api';
import { parseNumBR } from '@/lib/numBR';

const slug = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w.-]+/g, '_');

const itemLabel = (i: EstoqueItem) =>
  [i.nome, i.bitola, i.armado === true ? 'armado' : i.armado === false ? 'não armado' : null].filter(Boolean).join(' · ');

// Número BR enxuto
function fmtNum(v: number) {
  const n = Math.round((Number(v) || 0) * 100) / 100;
  let s = n.toFixed(2).replace(/\.?0+$/, '');
  const parts = s.split('.');
  parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return parts.length > 1 ? parts[0] + ',' + parts[1] : parts[0];
}

// ---------------- Saldo ----------------
function SaldoTab({ itens, movimentos }: { itens: EstoqueItem[]; movimentos: EstoqueMovimento[] }) {
  // Custo médio PONDERADO das entradas que têm preço (cada compra entra num preço diferente).
  const porItem = useMemo(() => {
    const m = new Map<string, { entrada: number; saida: number; valorEntrada: number; qtdComPreco: number }>();
    for (const mv of movimentos) {
      if (!m.has(mv.item_id)) m.set(mv.item_id, { entrada: 0, saida: 0, valorEntrada: 0, qtdComPreco: 0 });
      const o = m.get(mv.item_id)!;
      const q = Number(mv.quantidade) || 0;
      if (mv.tipo === 'entrada') {
        o.entrada += q;
        if (mv.valor_unitario != null) { o.valorEntrada += q * Number(mv.valor_unitario); o.qtdComPreco += q; }
      } else o.saida += q;
    }
    return m;
  }, [movimentos]);

  const linhas = useMemo(() => itens.map((i) => {
    const o = porItem.get(i.id) || { entrada: 0, saida: 0, valorEntrada: 0, qtdComPreco: 0 };
    const saldo = o.entrada - o.saida;
    const media = o.qtdComPreco > 0 ? o.valorEntrada / o.qtdComPreco : null;
    const valor = media != null ? saldo * media : null;
    return { i, saldo, entrada: o.entrada, saida: o.saida, media, valor };
  }), [itens, porItem]);

  const totalValor = linhas.reduce((s, l) => s + (l.valor && l.valor > 0 ? l.valor : 0), 0);

  if (itens.length === 0) {
    return <Card><CardContent className="py-10 text-center text-sm text-muted-foreground font-body">Nenhum item no catálogo. Configure em <Link to="/estoque/config" className="underline">Itens de estoque</Link>.</CardContent></Card>;
  }

  return (
    <Card>
      <CardContent className="p-0 overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="font-heading">Material</TableHead>
              <TableHead className="font-heading text-right">Entradas</TableHead>
              <TableHead className="font-heading text-right">Saídas</TableHead>
              <TableHead className="font-heading text-right">Saldo</TableHead>
              <TableHead className="font-heading text-right">Custo médio</TableHead>
              <TableHead className="font-heading text-right">Valor em estoque</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {linhas.map(({ i, saldo, entrada, saida, media, valor }) => (
              <TableRow key={i.id}>
                <TableCell className="font-body">{itemLabel(i)} <span className="text-xs text-muted-foreground">({i.unidade})</span></TableCell>
                <TableCell className="font-body text-right text-emerald-700 dark:text-emerald-400">{fmtNum(entrada)}</TableCell>
                <TableCell className="font-body text-right text-amber-700 dark:text-amber-400">{fmtNum(saida)}</TableCell>
                <TableCell className={`font-body text-right font-semibold ${saldo < 0 ? 'text-destructive' : ''}`}>{fmtNum(saldo)}</TableCell>
                <TableCell className="font-body text-right text-xs">{media == null ? '—' : 'R$ ' + fmtNum(media)}</TableCell>
                <TableCell className="font-body text-right">{valor == null ? '—' : 'R$ ' + fmtNum(valor)}</TableCell>
              </TableRow>
            ))}
            {totalValor > 0 && (
              <TableRow className="border-t-2 border-border">
                <TableCell colSpan={5} className="font-body text-right font-semibold">Total em estoque</TableCell>
                <TableCell className="font-body text-right font-semibold">R$ {fmtNum(totalValor)}</TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

// ---------------- Movimentos ----------------
function MovimentosTab({ itens, movimentos }: { itens: EstoqueItem[]; movimentos: EstoqueMovimento[] }) {
  const nomeById = useMemo(() => new Map(itens.map((i) => [i.id, itemLabel(i)])), [itens]);
  const unById = useMemo(() => new Map(itens.map((i) => [i.id, i.unidade])), [itens]);
  const ordenados = useMemo(
    () => [...movimentos].sort((a, b) => (b.data || '').localeCompare(a.data || '') || (b.created_at || '').localeCompare(a.created_at || '')),
    [movimentos],
  );

  if (ordenados.length === 0) {
    return <Card><CardContent className="py-10 text-center text-sm text-muted-foreground font-body">Nenhum movimento ainda. Lance entradas/saídas no Diário de Obra.</CardContent></Card>;
  }

  return (
    <Card>
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="font-heading">Data</TableHead>
              <TableHead className="font-heading">Material</TableHead>
              <TableHead className="font-heading">Tipo</TableHead>
              <TableHead className="font-heading text-right">Qtd</TableHead>
              <TableHead className="font-heading text-right">Valor unit.</TableHead>
              <TableHead className="font-heading">Obs</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {ordenados.map((mv) => (
              <TableRow key={mv.id}>
                <TableCell className="font-body whitespace-nowrap">{(mv.data || '').split('-').reverse().join('/')}</TableCell>
                <TableCell className="font-body">{nomeById.get(mv.item_id) || 'Item'}</TableCell>
                <TableCell>
                  {mv.tipo === 'entrada'
                    ? <Badge className="text-[10px] font-body bg-emerald-100 text-emerald-800 border-emerald-200 hover:bg-emerald-100 dark:bg-emerald-950 dark:text-emerald-300"><ArrowDownToLine className="h-3 w-3 mr-0.5" />Entrada</Badge>
                    : <Badge className="text-[10px] font-body bg-amber-100 text-amber-800 border-amber-200 hover:bg-amber-100 dark:bg-amber-950 dark:text-amber-300"><ArrowUpFromLine className="h-3 w-3 mr-0.5" />Saída</Badge>}
                </TableCell>
                <TableCell className="font-body text-right">{fmtNum(mv.quantidade)} {unById.get(mv.item_id) || ''}</TableCell>
                <TableCell className="font-body text-right text-xs">{mv.valor_unitario == null ? '—' : 'R$ ' + fmtNum(Number(mv.valor_unitario))}</TableCell>
                <TableCell className="font-body text-xs text-muted-foreground">{mv.observacao || '—'}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

// ---------------- Inventário: detalhe (contagem física × sistema) ----------------
function InventarioDetalhe({ inventario, itens, obraNome, onVoltar }: { inventario: EstoqueInventario; itens: EstoqueItem[]; obraNome: string; onVoltar: () => void }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const { user } = useAuth();
  const nomeById = useMemo(() => new Map(itens.map((i) => [i.id, itemLabel(i)])), [itens]);
  const unById = useMemo(() => new Map(itens.map((i) => [i.id, i.unidade])), [itens]);

  const { data: linhas = [], isLoading } = useQuery({
    queryKey: ['inventario-itens', inventario.id],
    queryFn: () => fetchInventarioItens(inventario.id),
  });

  const [busy, setBusy] = useState<string | null>(null);
  const [aplicando, setAplicando] = useState(false);
  const [aplicadoEm, setAplicadoEm] = useState<string | null>(inventario.aplicado_em ?? null);
  const invalidate = () => qc.invalidateQueries({ queryKey: ['inventario-itens', inventario.id] });

  // Aplica o inventário: ajusta o saldo do sistema pra bater com o físico contado.
  const aplicar = async () => {
    const contados = linhas.filter((l) => l.saldo_fisico != null).length;
    if (contados === 0) { toast({ title: 'Conte o físico primeiro', description: 'Preencha o saldo físico de pelo menos um item.', variant: 'destructive' }); return; }
    if (!window.confirm('Aplicar o inventário? O saldo do sistema vai ser ajustado pra bater com o físico contado (gera os acertos de entrada/saída).')) return;
    setAplicando(true);
    try {
      const n = await aplicarInventario(inventario.id, inventario.obra_id, user!.id);
      setAplicadoEm(new Date().toISOString());
      qc.invalidateQueries({ queryKey: ['estoque-movimentos', inventario.obra_id] });
      qc.invalidateQueries({ queryKey: ['inventarios', inventario.obra_id] });
      invalidate();
      toast({ title: 'Inventário aplicado', description: n > 0 ? `${n} acerto(s) lançado(s) no estoque.` : 'Nada a ajustar — já batia.' });
    } catch (e: any) { toast({ title: 'Erro ao aplicar', description: e.message, variant: 'destructive' }); }
    finally { setAplicando(false); }
  };

  const salvarFisico = async (li: EstoqueInventarioItem, valor: string) => {
    setBusy(li.id);
    try {
      await updateInventarioItem(li.id, { saldo_fisico: valor.trim() === '' ? null : parseNumBR(valor) });
      invalidate();
    } catch (e: any) { toast({ title: 'Erro', description: e.message, variant: 'destructive' }); }
    finally { setBusy(null); }
  };
  const salvarObs = async (li: EstoqueInventarioItem, texto: string) => {
    setBusy(li.id);
    try { await updateInventarioItem(li.id, { observacao: texto || null }); invalidate(); }
    catch (e: any) { toast({ title: 'Erro', description: e.message, variant: 'destructive' }); }
    finally { setBusy(null); }
  };
  const enviarFoto = async (li: EstoqueInventarioItem, file: File) => {
    setBusy(li.id);
    try {
      const path = `estoque/inventario/${inventario.id}/${li.item_id}_${Date.now()}_${slug(file.name)}`;
      const stored = await uploadPrivateFile(EMPREITEIROS_BUCKET, path, file);
      if (li.foto_path) { try { await removeStorageFile(EMPREITEIROS_BUCKET, li.foto_path); } catch { /* ignora */ } }
      await updateInventarioItem(li.id, { foto_path: stored });
      invalidate();
      toast({ title: 'Foto anexada' });
    } catch (e: any) { toast({ title: 'Erro ao enviar foto', description: e.message, variant: 'destructive' }); }
    finally { setBusy(null); }
  };
  const abrirFoto = async (path: string) => {
    try { window.open(await getSignedUrl(EMPREITEIROS_BUCKET, path, 300), '_blank', 'noopener'); }
    catch (e: any) { toast({ title: 'Erro ao abrir', description: e.message, variant: 'destructive' }); }
  };

  const mes = (inventario.competencia || '').slice(0, 7).split('-').reverse().join('/');

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="sm" onClick={onVoltar} className="font-body"><ArrowLeft className="h-4 w-4 mr-1" /> Voltar</Button>
        <span className="font-heading text-sm">Inventário · {mes}{obraNome ? ` · ${obraNome}` : ''}</span>
        {aplicadoEm ? (
          <Badge className="ml-auto text-[10px] font-body bg-emerald-100 text-emerald-800 border-emerald-200 hover:bg-emerald-100 dark:bg-emerald-950 dark:text-emerald-300"><CheckCircle2 className="h-3 w-3 mr-0.5" /> Aplicado ao estoque</Badge>
        ) : (
          <Button size="sm" onClick={aplicar} disabled={aplicando} className="ml-auto bg-accent text-accent-foreground hover:bg-accent/90 font-body">
            {aplicando ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <ClipboardCheck className="h-4 w-4 mr-1" />} Aplicar ao estoque
          </Button>
        )}
      </div>
      {isLoading ? (
        <div className="flex justify-center py-12"><Loader2 className="h-8 w-8 animate-spin text-accent" /></div>
      ) : (
        <Card>
          <CardContent className="p-0 overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="font-heading">Material</TableHead>
                  <TableHead className="font-heading text-right">Sistema</TableHead>
                  <TableHead className="font-heading text-right">Físico</TableHead>
                  <TableHead className="font-heading text-right">Diferença</TableHead>
                  <TableHead className="font-heading">Foto</TableHead>
                  <TableHead className="font-heading">Obs</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {linhas.map((li) => {
                  const dif = li.saldo_fisico == null ? null : Number(li.saldo_fisico) - Number(li.saldo_sistema);
                  return (
                    <TableRow key={li.id} className={busy === li.id ? 'opacity-60' : ''}>
                      <TableCell className="font-body">{nomeById.get(li.item_id) || 'Item'} <span className="text-xs text-muted-foreground">({unById.get(li.item_id) || ''})</span></TableCell>
                      <TableCell className="font-body text-right">{fmtNum(Number(li.saldo_sistema))}</TableCell>
                      <TableCell className="text-right">
                        <Input
                          type="text" inputMode="decimal"
                          defaultValue={li.saldo_fisico == null ? '' : String(li.saldo_fisico)}
                          onBlur={(e) => { const v = e.target.value; if (v !== (li.saldo_fisico == null ? '' : String(li.saldo_fisico))) salvarFisico(li, v); }}
                          className="h-8 w-24 text-xs font-body ml-auto" placeholder="—"
                        />
                      </TableCell>
                      <TableCell className="font-body text-right">
                        {dif == null ? <span className="text-muted-foreground">—</span>
                          : dif === 0 ? <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400"><CheckCircle2 className="h-3.5 w-3.5" />0</span>
                          : <span className="inline-flex items-center gap-1 text-destructive font-semibold"><AlertTriangle className="h-3.5 w-3.5" />{dif > 0 ? '+' : ''}{fmtNum(dif)}</span>}
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1">
                          {li.foto_path && <Button variant="ghost" size="sm" className="h-7 text-xs font-body" onClick={() => abrirFoto(li.foto_path!)}>ver</Button>}
                          <label className="inline-flex items-center gap-1 text-xs font-body cursor-pointer text-accent hover:underline">
                            <Camera className="h-3.5 w-3.5" /> {li.foto_path ? 'trocar' : 'foto'}
                            <input type="file" accept="image/*" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) enviarFoto(li, f); e.target.value = ''; }} />
                          </label>
                        </div>
                      </TableCell>
                      <TableCell>
                        <Input
                          defaultValue={li.observacao || ''}
                          onBlur={(e) => { if ((e.target.value || '') !== (li.observacao || '')) salvarObs(li, e.target.value); }}
                          className="h-8 w-40 text-xs font-body" placeholder="—"
                        />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

// ---------------- Inventário: aba (lista + novo) ----------------
function InventarioTab({ obraId, obraNome, itens, saldoMap }: { obraId: string; obraNome: string; itens: EstoqueItem[]; saldoMap: Map<string, number> }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [aberto, setAberto] = useState<EstoqueInventario | null>(null);
  const [criando, setCriando] = useState(false);
  const now = new Date();
  const [mesNovo, setMesNovo] = useState(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`);

  const { data: inventarios = [], isLoading } = useQuery({
    queryKey: ['inventarios', obraId],
    queryFn: () => fetchInventarios(obraId),
  });

  const criarInventario = async () => {
    setCriando(true);
    try {
      const competencia = `${mesNovo}-01`;
      const inv = await createInventario(obraId, competencia, user!.id);
      const rows = itens.map((i) => ({
        inventario_id: inv.id, item_id: i.id,
        saldo_sistema: saldoMap.get(i.id) || 0, saldo_fisico: null, foto_path: null, observacao: null,
      }));
      await insertInventarioItens(rows);
      qc.invalidateQueries({ queryKey: ['inventarios', obraId] });
      toast({ title: 'Inventário criado', description: 'Agora conte o físico de cada item.' });
      setAberto(inv);
    } catch (e: any) { toast({ title: 'Erro', description: e.message, variant: 'destructive' }); }
    finally { setCriando(false); }
  };

  const excluir = async (inv: EstoqueInventario) => {
    if (!window.confirm('Excluir este inventário e suas contagens?')) return;
    try { await deleteInventario(inv.id); qc.invalidateQueries({ queryKey: ['inventarios', obraId] }); }
    catch (e: any) { toast({ title: 'Erro', description: e.message, variant: 'destructive' }); }
  };

  if (aberto) return <InventarioDetalhe inventario={aberto} itens={itens} obraNome={obraNome} onVoltar={() => setAberto(null)} />;

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-1.5 text-sm font-heading"><ClipboardCheck className="h-4 w-4 text-accent" /> Inventário da obra: {obraNome || '—'}</div>
      <Card>
        <CardContent className="p-3 flex flex-wrap items-end gap-2">
          <div>
            <label className="text-xs text-muted-foreground font-body block mb-1">Competência do inventário</label>
            <Input type="month" value={mesNovo} onChange={(e) => setMesNovo(e.target.value)} className="w-[160px] h-9 font-body" />
          </div>
          <Button onClick={criarInventario} disabled={criando || itens.length === 0} className="bg-accent text-accent-foreground hover:bg-accent/90 font-body">
            {criando ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Plus className="h-4 w-4 mr-1" />} Novo inventário
          </Button>
          <p className="text-xs text-muted-foreground font-body">Congela o saldo do sistema por item; você preenche o físico, anexa foto e vê a divergência.</p>
        </CardContent>
      </Card>

      {isLoading ? (
        <div className="flex justify-center py-12"><Loader2 className="h-8 w-8 animate-spin text-accent" /></div>
      ) : inventarios.length === 0 ? (
        <Card><CardContent className="py-10 text-center text-sm text-muted-foreground font-body">Nenhum inventário ainda.</CardContent></Card>
      ) : (
        <div className="grid gap-2">
          {inventarios.map((inv) => (
            <Card key={inv.id}>
              <CardContent className="p-3 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ClipboardCheck className="h-4 w-4 text-accent" />
                  <span className="font-body text-sm font-medium">{(inv.competencia || '').slice(0, 7).split('-').reverse().join('/')}</span>
                  <span className="text-xs text-muted-foreground font-body">criado {new Date(inv.created_at).toLocaleDateString('pt-BR')}</span>
                  {inv.aplicado_em && <Badge className="text-[10px] font-body bg-emerald-100 text-emerald-800 border-emerald-200 hover:bg-emerald-100 dark:bg-emerald-950 dark:text-emerald-300"><CheckCircle2 className="h-3 w-3 mr-0.5" /> Aplicado</Badge>}
                </div>
                <div className="flex items-center gap-1">
                  <Button variant="outline" size="sm" className="font-body" onClick={() => setAberto(inv)}>Abrir</Button>
                  <Button variant="ghost" size="sm" className="font-body text-destructive" onClick={() => excluir(inv)}>Excluir</Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------- Adicionar entrada (manual e/ou NF/recibo em PDF) ----------------
type NfLinha = { descricao: string; unidade: string; quantidade: string; item_id: string; preco: string };

function EntradaTab({ obraId, itens, movimentos }: { obraId: string; itens: EstoqueItem[]; movimentos: EstoqueMovimento[] }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [arquivoPath, setArquivoPath] = useState<string | null>(null);
  const [lendo, setLendo] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [meta, setMeta] = useState({ numero: '', fornecedor: '', data_emissao: '', valor_total: '' });
  const [data, setData] = useState(new Date().toISOString().slice(0, 10));
  const [linhas, setLinhas] = useState<NfLinha[]>([]);
  const [expandedNota, setExpandedNota] = useState<string | null>(null);

  const { data: mapa } = useQuery({ queryKey: ['estoque-nf-mapa'], queryFn: fetchEstoqueNfMapa });
  const { data: notas = [] } = useQuery({ queryKey: ['estoque-notas', obraId], queryFn: () => fetchEstoqueNotas(obraId), enabled: !!obraId });

  const isPdf = !!file && file.type === 'application/pdf';
  const autoItem = (desc: string): string => {
    const d = normalizaDescNf(desc);
    const m = mapa?.get(d);
    if (m && itens.some((i) => i.id === m)) return m;
    const hit = itens.find((i) => i.nome && d.includes(i.nome.toLowerCase()));
    return hit?.id ?? '';
  };

  const lerPdf = async () => {
    if (!file || !isPdf) return;
    setLendo(true);
    try {
      const path = arquivoPath ?? (await uploadNfPdf(obraId, file));
      setArquivoPath(path);
      const ex = await extrairNf(path);
      if (ex.numero || ex.fornecedor || ex.data_emissao || ex.valor_total != null) setMeta({ numero: ex.numero ?? '', fornecedor: ex.fornecedor ?? '', data_emissao: ex.data_emissao ?? '', valor_total: ex.valor_total == null ? '' : String(ex.valor_total) });
      if (ex.data_emissao) setData(ex.data_emissao);
      const novas = (ex.itens ?? []).map((it) => ({ descricao: it.descricao ?? '', unidade: it.unidade ?? '', quantidade: it.quantidade == null ? '' : String(it.quantidade), item_id: autoItem(it.descricao ?? ''), preco: it.valor_unitario == null ? '' : String(it.valor_unitario) }));
      setLinhas((prev) => [...prev, ...novas]);
      toast(novas.length ? { title: `${novas.length} item(ns) lido(s) da NF` } : { title: 'Nenhum produto encontrado', description: 'Confira o PDF ou lance manual.', variant: 'destructive' });
    } catch (e: any) { toast({ title: 'Erro ao ler a NF', description: e.message, variant: 'destructive' }); }
    finally { setLendo(false); }
  };

  const addLinha = () => setLinhas((prev) => [...prev, { descricao: '', unidade: '', quantidade: '', item_id: '', preco: '' }]);
  const setLinha = (idx: number, patch: Partial<NfLinha>) => setLinhas((prev) => prev.map((l, i) => (i === idx ? { ...l, ...patch } : l)));
  const removeLinha = (idx: number) => setLinhas((prev) => prev.filter((_, i) => i !== idx));
  const limpar = () => { setFile(null); setArquivoPath(null); setLinhas([]); setMeta({ numero: '', fornecedor: '', data_emissao: '', valor_total: '' }); setData(new Date().toISOString().slice(0, 10)); };

  const prontas = linhas.filter((l) => l.item_id && (parseNumBR(l.quantidade) || 0) > 0);
  const semItem = linhas.filter((l) => l.quantidade && !l.item_id).length;
  const totalValor = linhas.reduce((s, l) => { const q = parseNumBR(l.quantidade) || 0; const p = parseNumBR(l.preco) || 0; return s + (q > 0 && p > 0 ? q * p : 0); }, 0);

  const salvar = async () => {
    if (prontas.length === 0) { toast({ title: 'Nada para lançar', description: 'Adicione itens e vincule ao catálogo.', variant: 'destructive' }); return; }
    setSalvando(true);
    try {
      let path = arquivoPath;
      if (file && !path) path = await uploadNfPdf(obraId, file); // anexa recibo/imagem no salvar
      await lancarEntradaEstoque({
        obraId, userId: user!.id, data: data || new Date().toISOString().slice(0, 10), arquivoPath: path,
        numero: meta.numero || null, fornecedor: meta.fornecedor || null, dataEmissao: meta.data_emissao || null,
        valorTotal: parseNumBR(meta.valor_total) ?? (totalValor > 0 ? totalValor : null),
        linhas: prontas.map((l) => ({ item_id: l.item_id, descricao_nf: l.descricao || undefined, quantidade: parseNumBR(l.quantidade) || 0, valor_unitario: parseNumBR(l.preco) })),
      });
      qc.invalidateQueries({ queryKey: ['estoque-movimentos', obraId] });
      qc.invalidateQueries({ queryKey: ['estoque-notas', obraId] });
      qc.invalidateQueries({ queryKey: ['estoque-nf-mapa'] });
      toast({ title: 'Entrada lançada', description: `${prontas.length} item(ns) adicionado(s) ao estoque.` });
      limpar();
    } catch (e: any) { toast({ title: 'Erro ao lançar', description: e.message, variant: 'destructive' }); }
    finally { setSalvando(false); }
  };

  return (
    <div className="space-y-4">
      {/* Documento (opcional) — NF, recibo… em cima */}
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm font-heading flex items-center gap-2"><Receipt className="h-4 w-4 text-accent" /> Documento (opcional) — NF, recibo…</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-2 text-sm font-body cursor-pointer rounded-md border border-border px-3 py-2 hover:bg-muted/40">
              <Upload className="h-4 w-4" /> {file ? file.name : 'Anexar documento (PDF ou imagem)'}
              <input type="file" accept="application/pdf,image/*" className="hidden" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setArquivoPath(null); }} />
            </label>
            {isPdf && (
              <Button onClick={lerPdf} disabled={lendo} variant="outline" className="font-body">
                {lendo ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Sparkles className="h-4 w-4 mr-1" />} Ler itens do PDF
              </Button>
            )}
            {file && <Button variant="ghost" onClick={() => { setFile(null); setArquivoPath(null); }} className="font-body text-destructive">Remover</Button>}
          </div>
          <p className="text-xs text-muted-foreground font-body">Sem documento? Pode lançar só com os itens abaixo. Com PDF de NF, use "Ler itens" pra preencher automático — sempre confira.</p>
          <div className="grid gap-3 sm:grid-cols-4">
            <div><label className="text-xs text-muted-foreground font-body block mb-1">Nº documento</label><Input value={meta.numero} onChange={(e) => setMeta({ ...meta, numero: e.target.value })} className="h-9 font-body" placeholder="opcional" /></div>
            <div className="sm:col-span-2"><label className="text-xs text-muted-foreground font-body block mb-1">Fornecedor</label><Input value={meta.fornecedor} onChange={(e) => setMeta({ ...meta, fornecedor: e.target.value })} className="h-9 font-body" placeholder="opcional" /></div>
            <div><label className="text-xs text-muted-foreground font-body block mb-1">Emissão</label><Input type="date" value={meta.data_emissao} onChange={(e) => setMeta({ ...meta, data_emissao: e.target.value })} className="h-9 font-body" /></div>
            <div><label className="text-xs text-muted-foreground font-body block mb-1">Valor total (R$)</label><Input type="text" inputMode="decimal" value={meta.valor_total} onChange={(e) => setMeta({ ...meta, valor_total: e.target.value })} className="h-9 font-body" placeholder="opcional" /></div>
          </div>
        </CardContent>
      </Card>

      {/* Itens da entrada (manual e/ou da leitura) */}
      <Card>
        <CardHeader className="pb-2">
          <div className="flex items-center justify-between gap-2">
            <CardTitle className="text-sm font-heading flex items-center gap-2"><Boxes className="h-4 w-4 text-accent" /> Itens da entrada</CardTitle>
            <Button size="sm" variant="outline" className="font-body" onClick={addLinha}><Plus className="h-4 w-4 mr-1" /> Adicionar item</Button>
          </div>
        </CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="font-heading">Item do catálogo</TableHead>
                <TableHead className="font-heading text-right">Qtd</TableHead>
                <TableHead className="font-heading">Un</TableHead>
                <TableHead className="font-heading text-right">Preço unit.</TableHead>
                <TableHead className="font-heading text-right">Total</TableHead>
                <TableHead className="font-heading">Produto (NF)</TableHead>
                <TableHead></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {linhas.map((l, idx) => {
                const un = itens.find((i) => i.id === l.item_id)?.unidade || l.unidade;
                return (
                  <TableRow key={idx} className={l.quantidade && !l.item_id ? 'bg-amber-50/50 dark:bg-amber-950/10' : ''}>
                    <TableCell>
                      <Select value={l.item_id} onValueChange={(v) => setLinha(idx, { item_id: v })}>
                        <SelectTrigger className="h-8 w-[220px] text-xs font-body"><SelectValue placeholder="— escolher item —" /></SelectTrigger>
                        <SelectContent>{itens.map((i) => <SelectItem key={i.id} value={i.id} className="text-xs font-body">{itemLabel(i)}</SelectItem>)}</SelectContent>
                      </Select>
                    </TableCell>
                    <TableCell className="text-right"><Input type="text" inputMode="decimal" value={l.quantidade} onChange={(e) => setLinha(idx, { quantidade: e.target.value })} className="h-8 w-20 text-xs font-body ml-auto" placeholder="0" /></TableCell>
                    <TableCell className="font-body text-xs">{un || '—'}</TableCell>
                    <TableCell className="text-right"><Input type="text" inputMode="decimal" value={l.preco} onChange={(e) => setLinha(idx, { preco: e.target.value })} className="h-8 w-24 text-xs font-body ml-auto" placeholder="0,00" /></TableCell>
                    <TableCell className="font-body text-xs text-right">{(() => { const q = parseNumBR(l.quantidade) || 0; const p = parseNumBR(l.preco) || 0; return q > 0 && p > 0 ? fmtNum(q * p) : '—'; })()}</TableCell>
                    <TableCell className="font-body text-xs text-muted-foreground max-w-[200px] truncate">{l.descricao || '—'}</TableCell>
                    <TableCell><Button variant="ghost" size="icon" className="h-8 w-8 text-destructive" onClick={() => removeLinha(idx)}><Trash2 className="h-4 w-4" /></Button></TableCell>
                  </TableRow>
                );
              })}
              {linhas.length === 0 && <TableRow><TableCell colSpan={7} className="text-center py-6 text-sm text-muted-foreground font-body">Nenhum item. Clique em "Adicionar item" ou leia um PDF.</TableCell></TableRow>}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <label className="text-xs text-muted-foreground font-body">Data</label>
          <Input type="date" value={data} onChange={(e) => setData(e.target.value)} className="h-9 w-[150px] font-body" />
          <span className="text-xs text-muted-foreground font-body">{prontas.length} p/ lançar{semItem > 0 ? ` · ${semItem} sem item` : ''}{totalValor > 0 ? ` · Total R$ ${fmtNum(totalValor)}` : ''}</span>
        </div>
        <Button onClick={salvar} disabled={salvando || prontas.length === 0} className="bg-accent text-accent-foreground hover:bg-accent/90 font-body">
          {salvando ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <ArrowDownToLine className="h-4 w-4 mr-1" />} Lançar {prontas.length} entrada(s)
        </Button>
      </div>

      {notas.length > 0 && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm font-heading">Documentos anexados <span className="text-xs font-body font-normal text-muted-foreground">— clique para ver os itens</span></CardTitle></CardHeader>
          <CardContent className="p-0 overflow-x-auto">
            <Table>
              <TableHeader><TableRow><TableHead className="w-8"></TableHead><TableHead className="font-heading">Número</TableHead><TableHead className="font-heading">Fornecedor</TableHead><TableHead className="font-heading">Emissão</TableHead><TableHead className="font-heading text-right">Valor</TableHead></TableRow></TableHeader>
              <TableBody>
                {notas.map((n) => {
                  const itensNota = movimentos.filter((m) => m.nota_id === n.id);
                  const aberta = expandedNota === n.id;
                  return (
                    <Fragment key={n.id}>
                      <TableRow className="cursor-pointer hover:bg-muted/30" onClick={() => setExpandedNota(aberta ? null : n.id)}>
                        <TableCell>{aberta ? <ChevronDown className="h-4 w-4 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 text-muted-foreground" />}</TableCell>
                        <TableCell className="font-body">{n.numero || '—'}</TableCell>
                        <TableCell className="font-body text-xs">{n.fornecedor || '—'}</TableCell>
                        <TableCell className="font-body">{n.data_emissao ? n.data_emissao.split('-').reverse().join('/') : '—'}</TableCell>
                        <TableCell className="font-body text-right">{n.valor_total == null ? '—' : 'R$ ' + fmtNum(Number(n.valor_total))}</TableCell>
                      </TableRow>
                      {aberta && (
                        <TableRow>
                          <TableCell colSpan={5} className="bg-muted/20 p-3">
                            {itensNota.length === 0 ? (
                              <p className="text-xs text-muted-foreground font-body">Sem itens vinculados a esta nota.</p>
                            ) : (
                              <div className="space-y-1">
                                <div className="text-xs font-heading text-muted-foreground">O que foi comprado:</div>
                                {itensNota.map((m) => {
                                  const it = itens.find((i) => i.id === m.item_id);
                                  const tot = (Number(m.quantidade) || 0) * (Number(m.valor_unitario) || 0);
                                  return (
                                    <div key={m.id} className="flex flex-wrap items-center gap-x-3 text-xs font-body">
                                      <span className="font-medium">{it ? itemLabel(it) : 'Item'}</span>
                                      <span>{fmtNum(m.quantidade)} {it?.unidade || ''}</span>
                                      {m.valor_unitario != null && <span className="text-muted-foreground">× R$ {fmtNum(Number(m.valor_unitario))}</span>}
                                      {m.valor_unitario != null && <span className="font-semibold">= R$ {fmtNum(tot)}</span>}
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </TableCell>
                        </TableRow>
                      )}
                    </Fragment>
                  );
                })}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

// ---------------- Página ----------------
export default function Estoque() {
  const [obraSel, setObraSel] = useState('');
  const [tab, setTab] = useState<'saldo' | 'entrada' | 'movimentos' | 'inventario'>('saldo');

  const { data: obras = [] } = useQuery({ queryKey: ['obras'], queryFn: fetchObras });
  const { data: itens = [] } = useQuery({ queryKey: ['estoque-itens'], queryFn: () => fetchEstoqueItens(false) });
  const obraAtual = obras.find((o) => o.id === obraSel) ?? obras[0];
  const obraId = obraAtual?.id ?? '';

  const { data: movimentos = [], isLoading: loadingMov } = useQuery({
    queryKey: ['estoque-movimentos', obraId],
    queryFn: () => fetchEstoqueMovimentos(obraId),
    enabled: !!obraId,
  });

  const saldoMap = useMemo(() => {
    const m = new Map<string, number>();
    for (const mv of movimentos) {
      const delta = (mv.tipo === 'entrada' ? 1 : -1) * (Number(mv.quantidade) || 0);
      m.set(mv.item_id, (m.get(mv.item_id) || 0) + delta);
    }
    return m;
  }, [movimentos]);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h1 className="text-2xl font-heading font-bold text-foreground flex items-center gap-2">
            <Boxes className="h-6 w-6 text-accent" /> Controle de Estoque
          </h1>
          <p className="text-muted-foreground font-body">Saldo de materiais na obra, movimentos (lançados no diário) e inventário mensal</p>
        </div>
        <Button asChild variant="outline" className="font-body">
          <Link to="/estoque/config"><Settings2 className="h-4 w-4 mr-2" /> Itens de estoque</Link>
        </Button>
      </div>

      <div className="max-w-sm">
        <label className="text-xs text-muted-foreground font-body block mb-1">Obra (vale pra todas as abas — Saldo, Entrada, Movimentos e Inventário)</label>
        <Select value={obraAtual?.id ?? ''} onValueChange={setObraSel}>
          <SelectTrigger className="font-body"><SelectValue placeholder="Escolha a obra" /></SelectTrigger>
          <SelectContent>
            {obras.map((o) => <SelectItem key={o.id} value={o.id} className="font-body">{o.nome}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>

      {!obraAtual ? (
        <Card><CardContent className="py-12 text-center text-sm text-muted-foreground font-body">Nenhuma obra cadastrada.</CardContent></Card>
      ) : (
        <Tabs value={tab} onValueChange={(v) => setTab(v as typeof tab)}>
          <TabsList>
            <TabsTrigger value="saldo" className="font-body"><Boxes className="h-4 w-4 mr-1.5" /> Saldo</TabsTrigger>
            <TabsTrigger value="entrada" className="font-body"><Plus className="h-4 w-4 mr-1.5" /> Entrada</TabsTrigger>
            <TabsTrigger value="movimentos" className="font-body"><ArrowDownToLine className="h-4 w-4 mr-1.5" /> Movimentos</TabsTrigger>
            <TabsTrigger value="inventario" className="font-body"><ClipboardCheck className="h-4 w-4 mr-1.5" /> Inventário</TabsTrigger>
          </TabsList>

          {loadingMov ? (
            <div className="flex justify-center py-12"><Loader2 className="h-8 w-8 animate-spin text-accent" /></div>
          ) : (
            <>
              <TabsContent value="saldo" className="pt-2"><SaldoTab itens={itens} movimentos={movimentos} /></TabsContent>
              <TabsContent value="entrada" className="pt-2"><EntradaTab obraId={obraId} itens={itens} movimentos={movimentos} /></TabsContent>
              <TabsContent value="movimentos" className="pt-2"><MovimentosTab itens={itens} movimentos={movimentos} /></TabsContent>
              <TabsContent value="inventario" className="pt-2"><InventarioTab obraId={obraId} obraNome={obraAtual?.nome ?? ''} itens={itens} saldoMap={saldoMap} /></TabsContent>
            </>
          )}
        </Tabs>
      )}
    </div>
  );
}
