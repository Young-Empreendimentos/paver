import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ShieldCheck, Settings2, Building2, Users, Loader2, ArrowRight, HardHat, ChevronDown,
  ChevronsDownUp, ChevronsUpDown, Search, Check,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { cn } from '@/lib/utils';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/hooks/use-toast';
import { EmpregadoAvatar } from '@/components/EmpregadoAvatar';
import { SstDocRow } from '@/components/SstDocRow';
import {
  fetchSstDocumentos, fetchEmpreiteiros, fetchAllEmpregados, fetchObras, fetchEmpreiteiroObras,
  fetchSstStatusDaEmpresa, fetchSstStatusDeEmpresas, fetchEmpregadosQueTrabalharam, fetchEmpregadosQueTrabalharamGeral,
  setSstStatus, uploadPrivateFile, getSignedUrl, removeStorageFile, EMPREITEIROS_BUCKET,
  type SstDocumento, type SstStatus, type SstStatusValor, type SstStatusKey,
  type Empreiteiro, type Empregado,
} from '@/services/api';
import {
  type Medicao, type Resumo, medicoesDoMes, docAplicaNaMedicao, isDocMedicao, docPessoaAplica,
  indexStatus, statusValor, sstKey, resumoVazio, contaItem, pctResumo,
} from '@/lib/sst';

const slug = (s: string) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w.-]+/g, '_');

const isPendente = (s: SstStatus | undefined) => (s?.status ?? 'pendente') === 'pendente';

// data 'YYYY-MM-DD' menos N dias → 'YYYY-MM-DD' (janela "últimos N dias" relativa à medição)
const isoMenosDias = (iso: string, dias: number) => {
  const d = new Date(iso + 'T00:00:00');
  d.setDate(d.getDate() - dias);
  return d.toISOString().slice(0, 10);
};

// Documentos de pessoa aplicáveis a um funcionário (com regra MEI e medição)
const pessoaDocsAplicaveis = (docs: SstDocumento[], emp: Empregado, medicao: Medicao) =>
  docs.filter((d) => d.escopo === 'pessoa' && docPessoaAplica(d, !!emp.is_mei) && (d.frequencia === 'fixo' || docAplicaNaMedicao(d, medicao)));

// Resumo completo de um empreiteiro (empresa fixos + mensais + funcionários no filtro)
function resumoEmpreiteiro(
  empId: string, docs: SstDocumento[], empregados: Empregado[], medicao: Medicao, statusMap: Map<string, SstStatus>,
): Resumo {
  const r = resumoVazio();
  for (const d of docs) {
    if (d.escopo !== 'empresa') continue;
    const med = isDocMedicao(d) ? medicao.data : null;
    if (med && !docAplicaNaMedicao(d, medicao)) continue;
    contaItem(r, d, statusValor(statusMap, d.id, empId, null, med));
  }
  for (const emp of empregados) {
    for (const d of pessoaDocsAplicaveis(docs, emp, medicao)) {
      const med = isDocMedicao(d) ? medicao.data : null;
      contaItem(r, d, statusValor(statusMap, d.id, empId, emp.id, med));
    }
  }
  return r;
}

// ---------------- Ações (status / upload) ----------------
function useSstActions() {
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const invalidate = () =>
    qc.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === 'string' && (q.queryKey[0] as string).startsWith('sst-status') });

  const run = async (k: SstStatusKey, fn: () => Promise<void>) => {
    const bk = sstKey(k.documento_id, k.empreiteiro_id ?? null, k.empregado_id ?? null, k.medicao ?? null);
    setBusyKey(bk);
    try { await fn(); invalidate(); }
    catch (e: any) { toast({ title: 'Erro', description: e.message, variant: 'destructive' }); }
    finally { setBusyKey(null); }
  };

  const setStatus = (k: SstStatusKey, valor: SstStatusValor) =>
    run(k, async () => { await setSstStatus(k, { status: valor }, user!.id); });
  const setObs = (k: SstStatusKey, texto: string) =>
    run(k, async () => { await setSstStatus(k, { observacao: texto || null }, user!.id); toast({ title: 'Observação salva' }); });
  const upload = (k: SstStatusKey, file: File) =>
    run(k, async () => {
      const path = `sst/${k.empreiteiro_id ?? 'x'}/${k.empregado_id ?? 'empresa'}/${k.documento_id}/${k.medicao ?? 'fixo'}_${Date.now()}_${slug(file.name)}`;
      const stored = await uploadPrivateFile(EMPREITEIROS_BUCKET, path, file);
      await setSstStatus(k, { arquivo_path: stored, arquivo_nome: file.name }, user!.id);
      toast({ title: 'Arquivo enviado' });
    });
  const openFile = async (path: string) => {
    try { window.open(await getSignedUrl(EMPREITEIROS_BUCKET, path, 300), '_blank', 'noopener'); }
    catch (e: any) { toast({ title: 'Erro ao abrir', description: e.message, variant: 'destructive' }); }
  };
  const removeFile = (k: SstStatusKey, path: string | null) =>
    run(k, async () => {
      if (path) { try { await removeStorageFile(EMPREITEIROS_BUCKET, path); } catch { /* arquivo já pode não existir no storage */ } }
      await setSstStatus(k, { arquivo_path: null, arquivo_nome: null }, user!.id);
      toast({ title: 'Arquivo removido' });
    });

  return { busyKey, setStatus, setObs, upload, openFile, removeFile };
}
type SstActions = ReturnType<typeof useSstActions>;

// ---------------- Resumo ----------------
function ResumoBar({ r }: { r: Resumo }) {
  const pct = pctResumo(r);
  return (
    <div className="flex items-center gap-2 flex-wrap">
      <div className="flex-1 min-w-[90px]"><Progress value={pct} className="h-2" /></div>
      <span className="text-xs font-body font-semibold w-9 text-right">{pct}%</span>
      {r.aprovado > 0 && <Badge className="text-[10px] font-body bg-emerald-100 text-emerald-800 border-emerald-200 hover:bg-emerald-100 dark:bg-emerald-950 dark:text-emerald-300">{r.aprovado} ok</Badge>}
      {r.pendente > 0 && <Badge className="text-[10px] font-body bg-amber-100 text-amber-800 border-amber-200 hover:bg-amber-100 dark:bg-amber-950 dark:text-amber-300">{r.pendente} falta</Badge>}
      {r.naoSeAplica > 0 && <Badge variant="outline" className="text-[10px] font-body">{r.naoSeAplica} N/A</Badge>}
      {r.opcionaisPendentes > 0 && <Badge variant="secondary" className="text-[10px] font-body">{r.opcionaisPendentes} opc.</Badge>}
    </div>
  );
}

// Chip compacto (cabeçalho de funcionário)
function ResumoChip({ r }: { r: Resumo }) {
  if (r.total === 0) return <Badge variant="outline" className="text-[10px] font-body shrink-0">sem docs</Badge>;
  if (r.pendente > 0) return <Badge className="text-[10px] font-body shrink-0 bg-amber-100 text-amber-800 border-amber-200 hover:bg-amber-100 dark:bg-amber-950 dark:text-amber-300">{r.pendente} falta</Badge>;
  return <Badge className="text-[10px] font-body shrink-0 bg-emerald-100 text-emerald-800 border-emerald-200 hover:bg-emerald-100 dark:bg-emerald-950 dark:text-emerald-300">ok</Badge>;
}

function ResumoCard({ titulo, icon, r }: { titulo: string; icon: React.ReactNode; r: Resumo }) {
  return (
    <Card>
      <CardContent className="p-3 space-y-2">
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground font-body">{icon}<span className="truncate">{titulo}</span></div>
        <ResumoBar r={r} />
      </CardContent>
    </Card>
  );
}

// ---------------- Lista de documentos ----------------
function DocList({
  docs, keyOf, statusMap, actions, soPendencias,
}: {
  docs: SstDocumento[];
  keyOf: (doc: SstDocumento) => SstStatusKey;
  statusMap: Map<string, SstStatus>;
  actions: SstActions;
  soPendencias: boolean;
}) {
  const visiveis = soPendencias
    ? docs.filter((d) => {
        const k = keyOf(d);
        return isPendente(statusValor(statusMap, d.id, k.empreiteiro_id ?? null, k.empregado_id ?? null, k.medicao ?? null));
      })
    : docs;

  if (docs.length === 0) return <p className="text-xs text-muted-foreground font-body py-1">Nenhum documento neste grupo.</p>;
  if (visiveis.length === 0) return <p className="text-xs text-emerald-600 dark:text-emerald-400 font-body py-1">Sem pendências aqui ✓</p>;

  return (
    <div>
      {visiveis.map((doc) => {
        const k = keyOf(doc);
        const st = statusValor(statusMap, doc.id, k.empreiteiro_id ?? null, k.empregado_id ?? null, k.medicao ?? null);
        const rk = sstKey(doc.id, k.empreiteiro_id ?? null, k.empregado_id ?? null, k.medicao ?? null);
        return (
          <SstDocRow
            key={rk} doc={doc} status={st} busy={actions.busyKey === rk}
            onStatus={(v) => actions.setStatus(k, v)}
            onUpload={(f) => actions.upload(k, f)}
            onOpenFile={actions.openFile}
            onRemoveFile={(p) => actions.removeFile(k, p)}
            onObservacao={(t) => actions.setObs(k, t)}
          />
        );
      })}
    </div>
  );
}

// ---------------- Funcionário (recolhível) ----------------
function FuncionarioItem({
  emp, pdocs, resumo, keyOf, statusMap, actions, soPendencias, open, onToggle,
}: {
  emp: Empregado;
  pdocs: SstDocumento[];
  resumo: Resumo;
  keyOf: (doc: SstDocumento) => SstStatusKey;
  statusMap: Map<string, SstStatus>;
  actions: SstActions;
  soPendencias: boolean;
  open: boolean;
  onToggle: (open: boolean) => void;
}) {
  const [fixosOpen, setFixosOpen] = useState(false);
  const fixoDocs = pdocs.filter((d) => d.frequencia === 'fixo');
  const medicaoDocs = pdocs.filter((d) => d.frequencia !== 'fixo');
  const mostrarFixos = fixosOpen || soPendencias;

  return (
    <Collapsible open={open} onOpenChange={onToggle}>
      <div className="rounded-md border border-border">
        <CollapsibleTrigger asChild>
          <button type="button" className="w-full flex items-center gap-2 p-2.5 text-left hover:bg-muted/50 rounded-md">
            <ChevronDown className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${open ? '' : '-rotate-90'}`} />
            <EmpregadoAvatar path={emp.foto_path} size={30} />
            <span className="font-body font-medium text-sm truncate">{emp.nome_completo}</span>
            {emp.is_mei && <Badge variant="outline" className="text-[10px] font-body shrink-0">MEI</Badge>}
            {!emp.ativo && <Badge variant="outline" className="text-[10px] font-body shrink-0">inativo</Badge>}
            <div className="ml-auto pl-2"><ResumoChip r={resumo} /></div>
          </button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="px-3 pb-2 border-t border-border">
            {medicaoDocs.length > 0 && (
              <DocList docs={medicaoDocs} keyOf={keyOf} statusMap={statusMap} actions={actions} soPendencias={soPendencias} />
            )}
            {fixoDocs.length > 0 && (
              <Collapsible open={mostrarFixos} onOpenChange={setFixosOpen} className="mt-1">
                <CollapsibleTrigger asChild>
                  <button type="button" className="flex items-center gap-1 py-1.5 text-xs font-body text-muted-foreground hover:text-foreground">
                    <ChevronDown className={`h-3.5 w-3.5 transition-transform ${mostrarFixos ? '' : '-rotate-90'}`} />
                    Documentos de cadastro ({fixoDocs.length})
                  </button>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <DocList docs={fixoDocs} keyOf={keyOf} statusMap={statusMap} actions={actions} soPendencias={soPendencias} />
                </CollapsibleContent>
              </Collapsible>
            )}
            {medicaoDocs.length === 0 && fixoDocs.length === 0 && (
              <p className="text-xs text-muted-foreground font-body py-1">Nenhum documento para este funcionário.</p>
            )}
          </div>
        </CollapsibleContent>
      </div>
    </Collapsible>
  );
}

// ---------------- Painel: Por empresa ----------------
function EmpresaPanel({
  empreiteiro, docs, empregados, medicao, actions, soPendencias,
}: {
  empreiteiro: Empreiteiro;
  docs: SstDocumento[];
  empregados: Empregado[];
  medicao: Medicao;
  actions: SstActions;
  soPendencias: boolean;
}) {
  const { data: statusRows = [], isLoading } = useQuery({
    queryKey: ['sst-status', empreiteiro.id],
    queryFn: () => fetchSstStatusDaEmpresa(empreiteiro.id),
  });
  const statusMap = useMemo(() => indexStatus(statusRows), [statusRows]);

  const empresaFixos = useMemo(() => docs.filter((d) => d.escopo === 'empresa' && d.frequencia === 'fixo'), [docs]);
  const empresaMensais = useMemo(
    () => docs.filter((d) => d.escopo === 'empresa' && isDocMedicao(d) && docAplicaNaMedicao(d, medicao)),
    [docs, medicao],
  );

  const empMed = (d: SstDocumento): SstStatusKey => ({ documento_id: d.id, empreiteiro_id: empreiteiro.id, medicao: isDocMedicao(d) ? medicao.data : null });
  const pessoaKey = (emp: Empregado) => (d: SstDocumento): SstStatusKey => ({
    documento_id: d.id, empreiteiro_id: empreiteiro.id, empregado_id: emp.id, medicao: isDocMedicao(d) ? medicao.data : null,
  });

  // Filtro de funcionários: busca por nome + (ativos / todos / trabalharam recentemente) + "só pendências"
  const [busca, setBusca] = useState('');
  const [filtroFunc, setFiltroFunc] = useState<'ativos' | 'todos' | 'recentes'>('recentes');
  const [periodoDias, setPeriodoDias] = useState(30);
  const empregadosAtivos = useMemo(() => empregados.filter((e) => e.ativo), [empregados]);

  const desdeISO = useMemo(() => isoMenosDias(medicao.data, periodoDias), [medicao.data, periodoDias]);
  const { data: trabSet } = useQuery({
    queryKey: ['sst-trab-geral', desdeISO, medicao.data],
    queryFn: () => fetchEmpregadosQueTrabalharamGeral(desdeISO, medicao.data),
    enabled: filtroFunc === 'recentes',
  });

  const funcView = useMemo(() => {
    let base = filtroFunc === 'todos' ? empregados : empregadosAtivos;
    if (filtroFunc === 'recentes' && trabSet) base = base.filter((e) => trabSet.has(e.id));
    const termo = busca.trim().toLowerCase();
    return base.map((emp) => {
      const pdocs = pessoaDocsAplicaveis(docs, emp, medicao);
      const r = resumoVazio();
      for (const d of pdocs) {
        const med = isDocMedicao(d) ? medicao.data : null;
        contaItem(r, d, statusValor(statusMap, d.id, empreiteiro.id, emp.id, med));
      }
      return { emp, pdocs, r };
    })
      .filter((x) => !termo || x.emp.nome_completo.toLowerCase().includes(termo))
      .filter((x) => !soPendencias || x.r.pendente > 0);
  }, [empregados, empregadosAtivos, filtroFunc, trabSet, busca, docs, medicao, statusMap, empreiteiro.id, soPendencias]);

  const rFixos = useMemo(() => {
    const r = resumoVazio();
    for (const d of empresaFixos) contaItem(r, d, statusValor(statusMap, d.id, empreiteiro.id, null, null));
    return r;
  }, [empresaFixos, statusMap, empreiteiro.id]);
  const rMensais = useMemo(() => {
    const r = resumoVazio();
    for (const d of empresaMensais) contaItem(r, d, statusValor(statusMap, d.id, empreiteiro.id, null, medicao.data));
    return r;
  }, [empresaMensais, statusMap, empreiteiro.id, medicao.data]);
  const rFunc = useMemo(() => {
    const r = resumoVazio();
    for (const emp of empregadosAtivos) for (const d of pessoaDocsAplicaveis(docs, emp, medicao)) {
      const med = isDocMedicao(d) ? medicao.data : null;
      contaItem(r, d, statusValor(statusMap, d.id, empreiteiro.id, emp.id, med));
    }
    return r;
  }, [empregadosAtivos, docs, statusMap, empreiteiro.id, medicao]);

  const [abertos, setAbertos] = useState<Set<string>>(new Set());
  const toggleFunc = (id: string) => setAbertos((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const expandirTodos = () => setAbertos(new Set(funcView.map((x) => x.emp.id)));
  const recolherTodos = () => setAbertos(new Set());

  const [fixosEmpresaOpen, setFixosEmpresaOpen] = useState(false);
  const mostrarFixosEmpresa = fixosEmpresaOpen || soPendencias;

  if (isLoading) return <div className="flex justify-center py-12"><Loader2 className="h-8 w-8 animate-spin text-accent" /></div>;

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <ResumoCard titulo="Documentos da empresa" icon={<Building2 className="h-4 w-4" />} r={rFixos} />
        <ResumoCard titulo={`Mensais · ${medicao.label}`} icon={<ShieldCheck className="h-4 w-4" />} r={rMensais} />
        <ResumoCard titulo={`Funcionários (${empregadosAtivos.length})`} icon={<Users className="h-4 w-4" />} r={rFunc} />
      </div>

      <Card>
        <Collapsible open={mostrarFixosEmpresa} onOpenChange={setFixosEmpresaOpen}>
          <CollapsibleTrigger asChild>
            <button type="button" className="w-full flex items-center gap-2 p-4 text-left hover:bg-muted/50 rounded-md">
              <ChevronDown className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${mostrarFixosEmpresa ? '' : '-rotate-90'}`} />
              <Building2 className="h-4 w-4 text-accent shrink-0" />
              <span className="text-sm font-heading">Documentos da empresa (fixos)</span>
              <div className="ml-auto"><ResumoChip r={rFixos} /></div>
            </button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div className="px-4 pb-3"><DocList docs={empresaFixos} keyOf={empMed} statusMap={statusMap} actions={actions} soPendencias={soPendencias} /></div>
          </CollapsibleContent>
        </Collapsible>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm font-heading flex items-center gap-2"><ShieldCheck className="h-4 w-4 text-accent" /> Documentos mensais — {medicao.label}</CardTitle></CardHeader>
        <CardContent><DocList docs={empresaMensais} keyOf={empMed} statusMap={statusMap} actions={actions} soPendencias={soPendencias} /></CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <div className="flex items-center justify-between gap-2">
            <CardTitle className="text-sm font-heading flex items-center gap-2"><Users className="h-4 w-4 text-accent" /> Funcionários</CardTitle>
            {funcView.length > 0 && (
              <div className="flex items-center gap-1">
                <Button variant="ghost" size="sm" className="h-7 text-xs font-body" onClick={expandirTodos}><ChevronsUpDown className="h-3.5 w-3.5 mr-1" /> Expandir</Button>
                <Button variant="ghost" size="sm" className="h-7 text-xs font-body" onClick={recolherTodos}><ChevronsDownUp className="h-3.5 w-3.5 mr-1" /> Recolher</Button>
              </div>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-2">
          {empregados.length === 0 ? (
            <p className="text-sm text-muted-foreground font-body py-2">Nenhum funcionário cadastrado para este empreiteiro. Cadastre em <Link to="/empreiteiros" className="underline">Empreiteiros</Link>.</p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2 pb-1">
                <div className="relative flex-1 min-w-[160px]">
                  <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                  <Input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar funcionário..." className="pl-8 h-8 text-xs font-body" />
                </div>
                <Select value={filtroFunc} onValueChange={(v) => setFiltroFunc(v as 'ativos' | 'todos' | 'recentes')}>
                  <SelectTrigger className="h-8 w-full sm:w-[215px] text-xs font-body"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ativos" className="text-xs font-body">Só ativos</SelectItem>
                    <SelectItem value="todos" className="text-xs font-body">Todos (com inativos)</SelectItem>
                    <SelectItem value="recentes" className="text-xs font-body">Trabalharam recentemente</SelectItem>
                  </SelectContent>
                </Select>
                {filtroFunc === 'recentes' && (
                  <Select value={String(periodoDias)} onValueChange={(v) => setPeriodoDias(Number(v))}>
                    <SelectTrigger className="h-8 w-full sm:w-[150px] text-xs font-body"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {[7, 15, 30, 60].map((n) => <SelectItem key={n} value={String(n)} className="text-xs font-body">últimos {n} dias</SelectItem>)}
                    </SelectContent>
                  </Select>
                )}
              </div>
              {funcView.length === 0 ? (
                <p className="text-sm font-body py-2 text-muted-foreground">
                  {busca.trim()
                    ? 'Nenhum funcionário com esse nome.'
                    : filtroFunc === 'recentes'
                      ? 'Ninguém trabalhou nesse período.'
                      : soPendencias
                        ? 'Nenhuma pendência nos funcionários ✓'
                        : 'Nenhum funcionário no filtro.'}
                </p>
              ) : funcView.map(({ emp, pdocs, r }) => (
                <FuncionarioItem
                  key={emp.id} emp={emp} pdocs={pdocs} resumo={r} keyOf={pessoaKey(emp)}
                  statusMap={statusMap} actions={actions} soPendencias={soPendencias}
                  open={abertos.has(emp.id)} onToggle={() => toggleFunc(emp.id)}
                />
              ))}
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

// ---------------- Painel: Por obra ----------------
function ObraCard({
  empreiteiro, resumo, nFunc, faltas, onAbrir,
}: {
  empreiteiro: Empreiteiro;
  resumo: Resumo;
  nFunc: number;
  faltas: string[];
  onAbrir: () => void;
}) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex items-start justify-between gap-2">
          <CardTitle className="text-sm font-heading leading-tight">{empreiteiro.razao_social}</CardTitle>
          {!empreiteiro.ativo && <Badge variant="outline" className="text-[10px] shrink-0">inativo</Badge>}
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <ResumoBar r={resumo} />
        <div className="text-xs text-muted-foreground font-body flex items-center gap-1"><Users className="h-3 w-3" /> {nFunc} funcionário(s) no filtro</div>
        {faltas.length > 0 && (
          <p className="text-[11px] text-amber-700 dark:text-amber-400 font-body">
            Falta: {faltas.slice(0, 4).join(', ')}{faltas.length > 4 ? ` +${faltas.length - 4}` : ''}
          </p>
        )}
        <Button size="sm" variant="outline" className="font-body w-full" onClick={onAbrir}>
          Abrir detalhes <ArrowRight className="h-3.5 w-3.5 ml-1" />
        </Button>
      </CardContent>
    </Card>
  );
}

type FiltroFunc = 'todos' | 'ativos' | 'recentes';

function ObraPanel({
  obraId, docs, empreiteiros, empreiteiroObras, allEmpregados, medicao, soPendencias, onAbrir,
}: {
  obraId: string;
  docs: SstDocumento[];
  empreiteiros: Empreiteiro[];
  empreiteiroObras: { empreiteiro_id: string; obra_id: string }[];
  allEmpregados: Empregado[];
  medicao: Medicao;
  soPendencias: boolean;
  onAbrir: (empreiteiroId: string) => void;
}) {
  const [filtroFunc, setFiltroFunc] = useState<FiltroFunc>('recentes');
  const [periodoDias, setPeriodoDias] = useState(30);

  const desdeISO = useMemo(() => isoMenosDias(medicao.data, periodoDias), [medicao.data, periodoDias]);

  const empreiteirosNaObra = useMemo(() => empreiteiros.filter((e) => {
    if (!e.ativo) return false;
    const links = empreiteiroObras.filter((l) => l.empreiteiro_id === e.id);
    return links.length === 0 || links.some((l) => l.obra_id === obraId);
  }), [empreiteiros, empreiteiroObras, obraId]);

  const empIds = empreiteirosNaObra.map((e) => e.id);

  const { data: statusRows = [], isLoading } = useQuery({
    queryKey: ['sst-status-obra', obraId, empIds.join(',')],
    queryFn: () => fetchSstStatusDeEmpresas(empIds),
    enabled: empIds.length > 0,
  });
  const statusMap = useMemo(() => indexStatus(statusRows), [statusRows]);

  const { data: workedSet } = useQuery({
    queryKey: ['sst-obra-recentes', obraId, desdeISO, medicao.data],
    queryFn: () => fetchEmpregadosQueTrabalharam(obraId, desdeISO, medicao.data),
    enabled: filtroFunc === 'recentes',
  });

  const empregadosDoEmp = (empId: string) => {
    let list = allEmpregados.filter((e) => e.empreiteiro_id === empId);
    if (filtroFunc !== 'todos') list = list.filter((e) => e.ativo);
    if (filtroFunc === 'recentes' && workedSet) list = list.filter((e) => workedSet.has(e.id));
    return list;
  };

  const cards = useMemo(() => empreiteirosNaObra.map((e) => {
    const emps = empregadosDoEmp(e.id);
    const resumo = resumoEmpreiteiro(e.id, docs, emps, medicao, statusMap);
    const faltas: string[] = [];
    for (const d of docs) {
      if (d.escopo !== 'empresa' || !d.obrigatorio) continue;
      if (isDocMedicao(d) && !docAplicaNaMedicao(d, medicao)) continue;
      const med = isDocMedicao(d) ? medicao.data : null;
      if (isPendente(statusValor(statusMap, d.id, e.id, null, med))) faltas.push(d.nome);
    }
    return { e, emps, resumo, faltas };
  }), [empreiteirosNaObra, docs, medicao, statusMap, filtroFunc, workedSet]);

  let visiveis = soPendencias ? cards.filter((c) => c.resumo.pendente > 0) : cards;
  // Só mostra empreiteiros que trabalharam na janela (quem não trabalhou some)
  if (filtroFunc === 'recentes') visiveis = visiveis.filter((c) => c.emps.length > 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground font-body">Funcionários:</span>
        <Select value={filtroFunc} onValueChange={(v) => setFiltroFunc(v as FiltroFunc)}>
          <SelectTrigger className="h-9 w-full sm:w-[215px] font-body text-xs"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="todos" className="font-body text-xs">Todos na obra</SelectItem>
            <SelectItem value="ativos" className="font-body text-xs">Só ativos</SelectItem>
            <SelectItem value="recentes" className="font-body text-xs">Trabalharam recentemente</SelectItem>
          </SelectContent>
        </Select>
        {filtroFunc === 'recentes' && (
          <Select value={String(periodoDias)} onValueChange={(v) => setPeriodoDias(Number(v))}>
            <SelectTrigger className="h-9 w-full sm:w-[150px] font-body text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              {[7, 15, 30, 60].map((n) => <SelectItem key={n} value={String(n)} className="font-body text-xs">últimos {n} dias</SelectItem>)}
            </SelectContent>
          </Select>
        )}
      </div>

      {isLoading ? (
        <div className="flex justify-center py-12"><Loader2 className="h-8 w-8 animate-spin text-accent" /></div>
      ) : empreiteirosNaObra.length === 0 ? (
        <Card><CardContent className="py-12 text-center text-sm text-muted-foreground font-body">Nenhum empreiteiro ativo nesta obra.</CardContent></Card>
      ) : visiveis.length === 0 ? (
        <Card><CardContent className="py-12 text-center text-sm text-emerald-600 dark:text-emerald-400 font-body">Nenhum empreiteiro com pendência nesta obra ✓</CardContent></Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {visiveis.map(({ e, emps, resumo, faltas }) => (
            <ObraCard key={e.id} empreiteiro={e} resumo={resumo} nFunc={emps.length} faltas={faltas} onAbrir={() => onAbrir(e.id)} />
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------- Combobox de empreiteiro (busca digitável) ----------------
function EmpreiteiroCombobox({
  empreiteiros, value, onChange,
}: {
  empreiteiros: Empreiteiro[];
  value: string;
  onChange: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const atual = empreiteiros.find((e) => e.id === value);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" role="combobox" aria-expanded={open} className="w-full justify-between font-body">
          <div className="flex items-center gap-2 truncate">
            <Building2 className="h-4 w-4 shrink-0 text-muted-foreground" />
            <span className="truncate">{atual ? atual.razao_social : 'Escolha o empreiteiro'}</span>
          </div>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[--radix-popover-trigger-width] p-0" align="start">
        <Command>
          <CommandInput placeholder="Buscar empreiteiro..." className="font-body" />
          <CommandList>
            <CommandEmpty className="font-body text-xs p-2">Nenhum empreiteiro encontrado.</CommandEmpty>
            <CommandGroup>
              {empreiteiros.map((e) => (
                <CommandItem key={e.id} value={e.razao_social} onSelect={() => { onChange(e.id); setOpen(false); }} className="font-body">
                  <Check className={cn('mr-2 h-4 w-4', value === e.id ? 'opacity-100' : 'opacity-0')} />
                  {e.razao_social}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

// ---------------- Página ----------------
export default function Sst() {
  const actions = useSstActions();
  const [tab, setTab] = useState<'empresa' | 'obra'>('empresa');
  const [soPendencias, setSoPendencias] = useState(false);

  const now = new Date();
  const [mesSel, setMesSel] = useState(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`);
  const [diaSel, setDiaSel] = useState<1 | 16>(now.getDate() < 16 ? 1 : 16);
  const medicao = useMemo<Medicao>(() => {
    const [a, m] = mesSel.split('-').map(Number);
    const ano = Number.isFinite(a) ? a : new Date().getFullYear();
    const mes = Number.isFinite(m) && m >= 1 && m <= 12 ? m : new Date().getMonth() + 1;
    return medicoesDoMes(ano, mes).find((x) => x.dia === diaSel)!;
  }, [mesSel, diaSel]);

  const [empreiteiroSel, setEmpreiteiroSel] = useState<string>('');
  const [obraSel, setObraSel] = useState<string>('');

  const { data: docs = [] } = useQuery({ queryKey: ['sst-documentos'], queryFn: () => fetchSstDocumentos(false) });
  const { data: empreiteiros = [], isLoading: loadingEmp } = useQuery({ queryKey: ['empreiteiros'], queryFn: fetchEmpreiteiros });
  const { data: empregados = [] } = useQuery({ queryKey: ['empregados-all'], queryFn: fetchAllEmpregados });
  const { data: obras = [] } = useQuery({ queryKey: ['obras'], queryFn: fetchObras });
  const { data: empreiteiroObras = [] } = useQuery({ queryKey: ['empreiteiro-obras'], queryFn: fetchEmpreiteiroObras });

  const empreiteirosAtivos = useMemo(() => empreiteiros.filter((e) => e.ativo), [empreiteiros]);
  const empreiteiroAtual = empreiteiros.find((e) => e.id === empreiteiroSel) ?? empreiteirosAtivos[0];
  const obraAtual = obras.find((o) => o.id === obraSel) ?? obras[0];

  const empregadosDoAtual = useMemo(
    () => (empreiteiroAtual ? empregados.filter((e) => e.empreiteiro_id === empreiteiroAtual.id) : []),
    [empreiteiroAtual, empregados],
  );

  const abrirEmpresa = (empreiteiroId: string) => { setEmpreiteiroSel(empreiteiroId); setTab('empresa'); };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h1 className="text-2xl font-heading font-bold text-foreground flex items-center gap-2">
            <ShieldCheck className="h-6 w-6 text-accent" /> Controle de SST
          </h1>
          <p className="text-muted-foreground font-body">Controle de documentos de SST dos empreiteiros e funcionários</p>
        </div>
        <Button asChild variant="outline" className="font-body">
          <Link to="/sst/config"><Settings2 className="h-4 w-4 mr-2" /> Configurações</Link>
        </Button>
      </div>

      {/* Barra de filtros (medição + só pendências) */}
      <Card>
        <CardContent className="p-3 flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-muted-foreground font-body">Medição:</span>
            <Input type="month" value={mesSel} onChange={(e) => setMesSel(e.target.value)} className="w-[150px] font-body h-9" />
            <div className="inline-flex rounded-md border border-border p-0.5">
              <button type="button" onClick={() => setDiaSel(1)} className={`px-3 py-1 text-xs font-body rounded ${diaSel === 1 ? 'bg-accent text-accent-foreground' : 'text-muted-foreground'}`}>Dia 1</button>
              <button type="button" onClick={() => setDiaSel(16)} className={`px-3 py-1 text-xs font-body rounded ${diaSel === 16 ? 'bg-accent text-accent-foreground' : 'text-muted-foreground'}`}>Dia 16</button>
            </div>
          </div>
          <label className="flex items-center gap-2 ml-auto cursor-pointer">
            <Switch checked={soPendencias} onCheckedChange={setSoPendencias} />
            <span className="text-xs font-body">Só pendências</span>
          </label>
        </CardContent>
      </Card>

      <Tabs value={tab} onValueChange={(v) => setTab(v as 'empresa' | 'obra')}>
        <TabsList>
          <TabsTrigger value="empresa" className="font-body"><Building2 className="h-4 w-4 mr-1.5" /> Por empresa</TabsTrigger>
          <TabsTrigger value="obra" className="font-body"><HardHat className="h-4 w-4 mr-1.5" /> Por obra</TabsTrigger>
        </TabsList>

        <TabsContent value="empresa" className="space-y-4 pt-2">
          <div className="max-w-sm">
            <EmpreiteiroCombobox empreiteiros={empreiteirosAtivos} value={empreiteiroAtual?.id ?? ''} onChange={setEmpreiteiroSel} />
          </div>
          {loadingEmp ? (
            <div className="flex justify-center py-12"><Loader2 className="h-8 w-8 animate-spin text-accent" /></div>
          ) : !empreiteiroAtual ? (
            <Card><CardContent className="py-12 text-center text-sm text-muted-foreground font-body">Nenhum empreiteiro cadastrado. Cadastre em <Link to="/empreiteiros" className="underline">Empreiteiros</Link>.</CardContent></Card>
          ) : (
            <EmpresaPanel empreiteiro={empreiteiroAtual} docs={docs} empregados={empregadosDoAtual} medicao={medicao} actions={actions} soPendencias={soPendencias} />
          )}
        </TabsContent>

        <TabsContent value="obra" className="space-y-4 pt-2">
          <div className="max-w-sm">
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
            <ObraPanel
              obraId={obraAtual.id} docs={docs} empreiteiros={empreiteiros} empreiteiroObras={empreiteiroObras}
              allEmpregados={empregados} medicao={medicao} soPendencias={soPendencias} onAbrir={abrirEmpresa}
            />
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
