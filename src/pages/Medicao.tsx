import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import DxfParser from 'dxf-parser';
import { Loader2, ZoomIn, ZoomOut, RotateCcw, Trash2, Undo2, Check, X, Ruler, Layers, Eye, EyeOff, Maximize2, Plus, Lock, Unlock, FileText, CalendarClock } from 'lucide-react';
import { parseDxfToSvg, DxfSvgData, DxfLayer } from '@/lib/dxfRenderer';
import { preencherArea } from '@/lib/boundaryFill';
import {
  fetchObras,
  fetchPlantas,
  fetchMedicoes,
  createMedicao,
  deleteMedicao,
  updateMedicaoStatus,
  updateMedicaoEmpreiteiro,
  fetchMedicaoPlantas,
  upsertMedicaoPlanta,
  uploadFile,
  fetchPeriodos,
  criarNovaMedicao,
  fecharPeriodo,
  reabrirPeriodo,
  updatePeriodoEmpreiteiro,
  deletePeriodo,
  fetchEmpreiteiros,
  fetchEmpreiteiroObras,
  Medicao,
  MedicaoSistema,
  MedicaoStatus,
  MedicaoPonto,
  MedicaoPeriodo,
} from '@/services/api';
import { exportMedicaoPdf, MedicaoPdfServico, MedicaoPdfLinha } from '@/lib/exportMedicaoPdf';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

// ------- catálogos -------
const SISTEMAS: { id: MedicaoSistema; nome: string; tipo: 'linha' | 'area' }[] = [
  { id: 'agua', nome: 'Água', tipo: 'linha' },
  { id: 'cloacal', nome: 'Cloacal (esgoto)', tipo: 'linha' },
  { id: 'pluvial', nome: 'Pluvial (chuva)', tipo: 'linha' },
  { id: 'meio_fio', nome: 'Meio-fio', tipo: 'linha' },
  { id: 'pavimentacao', nome: 'Pavimentação (paver)', tipo: 'area' },
];

// catálogo p/ cor/nome (inclui ids antigos p/ compatibilidade com registros já salvos)
const STATUS: { id: MedicaoStatus; nome: string; cor: string }[] = [
  { id: 'feito_pago', nome: 'Feito', cor: '#16a34a' },
  { id: 'feito_medir', nome: 'Feito', cor: '#16a34a' },
  { id: 'feito_diferente', nome: 'Feito diferente do projeto', cor: '#a855f7' },
  { id: 'pendente', nome: 'Pendente', cor: '#eab308' },
  { id: 'nao_fazer', nome: 'Não será feito assim', cor: '#ef4444' },
];

// só estas podem ser marcadas — "pendente" é simplesmente o que ainda não foi pintado
const STATUS_MARCAR: { id: MedicaoStatus; nome: string; cor: string }[] = [
  { id: 'feito_pago', nome: 'Feito', cor: '#16a34a' },
  { id: 'feito_diferente', nome: 'Feito diferente do projeto', cor: '#a855f7' },
  { id: 'nao_fazer', nome: 'Não será feito assim', cor: '#ef4444' },
];

const statusCor = (s: MedicaoStatus) => STATUS.find(x => x.id === s)?.cor || '#888';
const statusNome = (s: MedicaoStatus) => STATUS.find(x => x.id === s)?.nome || s;

// cada serviço usa um mapa-base limpo (geometria pré-processada em /public/geo)
const KIND_OF: Record<MedicaoSistema, 'base' | 'cloacal' | 'pluvial' | 'agua'> = {
  agua: 'agua',
  cloacal: 'cloacal',
  pluvial: 'pluvial',
  meio_fio: 'base',
  pavimentacao: 'base',
};
type Geo = {
  viewBox: { minX: number; minY: number; width: number; height: number };
  polylines: { c: string; p: number[][] }[];
};

const escalaKey = (plantaId: string) => `paver_medicao_escala_${plantaId}`;

export default function Medicao() {
  const { user, hasRole } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const isAdmin = hasRole('admin');

  const [obraId, setObraId] = useState<string>('');
  const [sistema, setSistema] = useState<MedicaoSistema>('agua');
  const [statusSel, setStatusSel] = useState<MedicaoStatus>('feito_pago');

  // DXF
  const [dxfData, setDxfData] = useState<DxfSvgData | null>(null);
  const [layers, setLayers] = useState<DxfLayer[]>([]);
  const [showLegenda, setShowLegenda] = useState(true);
  const [loadingDxf, setLoadingDxf] = useState(false);
  const [dxfError, setDxfError] = useState<string | null>(null);

  // view
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const [panStart, setPanStart] = useState({ x: 0, y: 0 });
  const [dragPtIdx, setDragPtIdx] = useState<number | null>(null); // vértice sendo arrastado
  const justDraggedRef = useRef(false); // suprime o clique logo após arrastar um ponto
  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });
  const svgContainerRef = useRef<HTMLDivElement>(null);
  const fittedRef = useRef<HTMLDivElement>(null);

  // desenho em andamento (em % 0-100 do viewport ajustado)
  const [pontos, setPontos] = useState<{ x: number; y: number }[]>([]);
  const [escala, setEscala] = useState<number>(1); // metros por unidade do DXF
  const [uploadingDxf, setUploadingDxf] = useState(false);
  const [snapTarget, setSnapTarget] = useState<{ x: number; y: number } | null>(null);
  const [hoverPct, setHoverPct] = useState<{ x: number; y: number } | null>(null);
  const [snapOn, setSnapOn] = useState(true);
  const [seguirBorda, setSeguirBorda] = useState(false);
  const [distInput, setDistInput] = useState('');
  // qual vértice do projeto (polilinha, índice) foi o último ponto marcado — pra seguir a borda
  const lastBaseSnapRef = useRef<{ pl: number; i: number } | null>(null);
  // histórico de ações NESTA sessão p/ o Ctrl+Z: 'criar' (desfaz = apaga) e 'excluir' (desfaz = recria)
  const undoStackRef = useRef<Array<
    | { tipo: 'criar'; id: string }
    | { tipo: 'excluir'; dados: Parameters<typeof createMedicao>[0] }
  >>([]);
  // ferramenta ativa: desenhar traço, preencher área (balde) ou desenhar linha auxiliar
  const [tool, setTool] = useState<'desenho' | 'preencher' | 'aux' | 'offset' | 'linha' | 'selecionar'>('desenho');
  const [hoverLinha, setHoverLinha] = useState<{ x: number; y: number }[] | null>(null); // linha do projeto sob o cursor (modo Selecionar linha)
  const [selId, setSelId] = useState<string | null>(null); // traço (medição) selecionado — liga mapa <-> lista de feitos
  const [hoverMedId, setHoverMedId] = useState<string | null>(null); // traço sob o cursor no modo Selecionar
  const selRowRef = useRef<HTMLDivElement | null>(null); // p/ rolar até a linha selecionada na lista
  const [auxSegs, setAuxSegs] = useState<{ x: number; y: number }[][]>([]); // linhas auxiliares salvas (%)
  const [auxDraft, setAuxDraft] = useState<{ x: number; y: number }[]>([]); // linha auxiliar em andamento (%)
  const [ortho, setOrtho] = useState(false); // trava H/V no desenho da linha auxiliar (igual AutoCAD); snap tem prioridade
  // --- apresentação / filtro (pro Eduardo ver o avanço) ---
  const [statusVisivel, setStatusVisivel] = useState<Record<string, boolean>>({ feito_pago: true, feito_diferente: true, nao_fazer: true });
  const [destacarRede, setDestacarRede] = useState(false); // escurece lotes e realça a rede do serviço
  const [apresentar, setApresentar] = useState(false); // modo tela cheia
  // --- medições quinzenais ---
  const [periodoDestaque, setPeriodoDestaque] = useState<string | null>(null); // visualizar só uma quinzena no mapa
  const [relatorioAberto, setRelatorioAberto] = useState(false);
  const [criandoMedicao, setCriandoMedicao] = useState(false);
  const statusKey = (s: MedicaoStatus) => (s === 'feito_medir' ? 'feito_pago' : s);
  const statusVisivelDe = (s: MedicaoStatus) => statusVisivel[statusKey(s)] ?? true;

  const tipoAtual = SISTEMAS.find(s => s.id === sistema)?.tipo || 'linha';

  // ------- dados -------
  const { data: obras = [] } = useQuery({ queryKey: ['obras'], queryFn: fetchObras });

  const { data: plantas = [] } = useQuery({
    queryKey: ['plantas', obraId],
    queryFn: () => fetchPlantas(obraId),
    enabled: !!obraId,
  });
  const planta = plantas[0]; // planta geral (fallback)

  const { data: medicaoPlantas = [] } = useQuery({
    queryKey: ['medicao-plantas', obraId],
    queryFn: () => fetchMedicaoPlantas(obraId),
    enabled: !!obraId,
  });
  const medicaoPlanta = medicaoPlantas.find(p => p.sistema === sistema);

  // mapa-base limpo (geometria pré-processada por serviço)
  const kind = KIND_OF[sistema];
  const { data: geo = null } = useQuery({
    queryKey: ['medicao-geo', obraId, kind],
    queryFn: async (): Promise<Geo | null> => {
      // água tenta o mapa próprio e, se não houver, cai na base do loteamento
      const candidatos = kind === 'agua' ? ['agua', 'base'] : [kind];
      for (const k of candidatos) {
        // cache: 'no-cache' => revalida com o servidor (ETag). Sem isso o navegador
        // servia o geo antigo do cache HTTP por ~10min, parecendo que "nao atualizou".
        const r = await fetch(`${import.meta.env.BASE_URL}geo/${obraId}_${k}.json`, { cache: 'no-cache' });
        if (r.ok) return (await r.json()) as Geo;
      }
      return null;
    },
    enabled: !!obraId,
    staleTime: Infinity,
  });

  // DXF do serviço (se houver), senão a planta geral da obra — só usado se não houver geo
  const dxfUrl = medicaoPlanta?.imagem_url || planta?.imagem_url || '';
  const plantaId = planta?.id || null;

  const { data: medicoes = [] } = useQuery({
    queryKey: ['medicoes', obraId, sistema],
    queryFn: () => fetchMedicoes(obraId, sistema),
    enabled: !!obraId,
  });

  // medições quinzenais (períodos) deste obra+serviço — a mais nova primeiro
  const { data: periodos = [] } = useQuery({
    queryKey: ['medicao-periodos', obraId, sistema],
    queryFn: () => fetchPeriodos(obraId, sistema),
    enabled: !!obraId,
  });
  const periodoAberto = useMemo(() => periodos.find(p => p.status === 'aberta') || null, [periodos]);
  const periodoById = useMemo(
    () => Object.fromEntries(periodos.map(p => [p.id, p])) as Record<string, MedicaoPeriodo>,
    [periodos],
  );

  // empreiteiros (p/ vincular a quem executou) — prioriza os vinculados à obra
  const { data: empreiteiros = [] } = useQuery({ queryKey: ['empreiteiros'], queryFn: fetchEmpreiteiros });
  const { data: empreiteiroObras = [] } = useQuery({ queryKey: ['empreiteiro-obras'], queryFn: fetchEmpreiteiroObras });
  const empreiteirosObra = useMemo(() => {
    const ativos = empreiteiros.filter(e => e.ativo);
    const ids = new Set(empreiteiroObras.filter(e => e.obra_id === obraId).map(e => e.empreiteiro_id));
    const vinc = ativos.filter(e => ids.has(e.id));
    return vinc.length ? vinc : ativos;
  }, [empreiteiros, empreiteiroObras, obraId]);
  const empreiteiroNome = useMemo(
    () => (id: string | null | undefined) => (id ? empreiteiros.find(e => e.id === id)?.razao_social ?? '—' : '—'),
    [empreiteiros],
  );

  // um traço está "travado" (só leitura) se pertence a uma medição já fechada
  const tracoTravado = (m: Medicao) =>
    !!m.periodo_id && periodoById[m.periodo_id]?.status === 'fechada';

  // metragem feita por período (o que foi feito naquela quinzena) — exclui "não será feito"
  const metragemPorPeriodo = useMemo(() => {
    const map: Record<string, number> = {};
    for (const m of medicoes) {
      if (!m.periodo_id || m.status === 'nao_fazer') continue;
      map[m.periodo_id] = (map[m.periodo_id] || 0) + (Number(m.comprimento) || 0);
    }
    return map;
  }, [medicoes]);

  // relatório da obra inteira (todos os serviços) — só busca quando o modal abre
  const { data: relatorioRaw } = useQuery({
    queryKey: ['medicao-relatorio', obraId],
    queryFn: async () => {
      const [meds, pers] = await Promise.all([fetchMedicoes(obraId), fetchPeriodos(obraId)]);
      return { meds, pers };
    },
    enabled: !!obraId && relatorioAberto,
  });
  const relatorioServicos: MedicaoPdfServico[] = useMemo(() => {
    if (!relatorioRaw) return [];
    const { meds, pers } = relatorioRaw;
    const feita = (m: Medicao) => (m.status === 'nao_fazer' ? 0 : Number(m.comprimento) || 0);
    return SISTEMAS.map(s => {
      const un = s.tipo === 'area' ? 'm²' : 'm';
      const medsS = meds.filter(m => m.sistema === s.id);
      const persS = pers
        .filter(p => p.sistema === s.id)
        .slice()
        .sort((a, b) => a.created_at.localeCompare(b.created_at)); // asc p/ acumular no tempo
      const linhas: MedicaoPdfLinha[] = [];
      let acum = 0;
      const inicial = medsS.filter(m => !m.periodo_id).reduce((t, m) => t + feita(m), 0);
      if (inicial > 0) {
        acum += inicial;
        linhas.push({ competencia: 'Medição inicial', periodo: '—', empreiteiro: '—', quinzena: inicial, acumulado: acum });
      }
      for (const p of persS) {
        const q = medsS.filter(m => m.periodo_id === p.id).reduce((t, m) => t + feita(m), 0);
        acum += q;
        linhas.push({
          competencia: p.competencia,
          periodo: p.status === 'aberta' ? 'Aberta' : 'Fechada',
          empreiteiro: empreiteiroNome(p.empreiteiro_id),
          quinzena: q,
          acumulado: acum,
        });
      }
      return { sistema: s.nome, unidade: un, linhas, totalAcumulado: acum };
    });
  }, [relatorioRaw, empreiteiroNome]);

  // seleciona a 1a obra automaticamente
  useEffect(() => {
    if (!obraId && obras.length > 0) setObraId(obras[0].id);
  }, [obras, obraId]);

  // escala por obra (persistida no navegador) — mesma origem de DXF p/ todos os serviços
  useEffect(() => {
    if (!obraId) return;
    const saved = localStorage.getItem(escalaKey(obraId));
    setEscala(saved ? Number(saved) || 1 : 1);
  }, [obraId]);

  const salvarEscala = (v: number) => {
    setEscala(v);
    if (obraId && v > 0) localStorage.setItem(escalaKey(obraId), String(v));
  };

  const visibleLayerNames = useMemo(
    () => new Set(layers.filter(l => l.visible).map(l => l.name)),
    [layers],
  );
  const toggleLayer = (name: string) =>
    setLayers(prev => prev.map(l => (l.name === name ? { ...l, visible: !l.visible } : l)));
  const toggleAllLayers = (visible: boolean) =>
    setLayers(prev => prev.map(l => ({ ...l, visible })));

  // ------- carregar + parsear DXF -------
  useEffect(() => {
    let cancelled = false;
    if (geo) {
      // usa a geometria limpa; não precisa do DXF
      setDxfData(null);
      setLayers([]);
      setDxfError(null);
      return;
    }
    if (!dxfUrl) {
      setDxfData(null);
      return;
    }
    async function loadDxf() {
      setLoadingDxf(true);
      setDxfError(null);
      try {
        const response = await fetch(dxfUrl);
        const text = await response.text();
        const parser = new DxfParser();
        const dxf = parser.parseSync(text);
        if (!dxf) throw new Error('Falha ao interpretar o arquivo DXF');
        const svgData = parseDxfToSvg(dxf);
        if (!cancelled) {
          setDxfData(svgData);
          setLayers(svgData.layers);
        }
      } catch (err: any) {
        if (!cancelled) setDxfError(err.message || 'Erro ao carregar DXF');
      } finally {
        if (!cancelled) setLoadingDxf(false);
      }
    }
    loadDxf();
    return () => {
      cancelled = true;
    };
  }, [dxfUrl, geo]);

  // tamanho do container
  useEffect(() => {
    const node = svgContainerRef.current;
    if (!node) return;
    const update = () => setContainerSize({ width: node.clientWidth, height: node.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, [dxfData, geo, obraId, sistema]);

  // limpa desenho ao trocar sistema/obra
  useEffect(() => {
    setPontos([]);
  }, [sistema, obraId]);

  // zera a referência de "seguir borda" quando não há mais pontos
  useEffect(() => {
    if (pontos.length === 0) lastBaseSnapRef.current = null;
  }, [pontos.length]);

  // ------- pan / zoom -------
  const handleMouseDown = useCallback(
    (e: React.MouseEvent) => {
      justDraggedRef.current = false;
      // pan: botão do meio/direito ou Alt
      if (e.button === 1 || e.button === 2 || e.altKey) {
        e.preventDefault();
        setIsPanning(true);
        setPanStart({ x: e.clientX - pan.x, y: e.clientY - pan.y });
        return;
      }
      // arrastar um vértice existente (botão esquerdo, modo Desenhar)
      if (e.button === 0 && tool === 'desenho' && pontos.length > 0) {
        const p = clientToPct(e);
        if (p) {
          const { rw, rh } = rectWH();
          let hit = -1;
          let bd = 16 * 16;
          for (let i = 0; i < pontos.length; i++) {
            const d = distPx2(p, pontos[i], rw, rh);
            if (d < bd) { bd = d; hit = i; }
          }
          if (hit >= 0) {
            e.preventDefault();
            setDragPtIdx(hit);
            justDraggedRef.current = true;
          }
        }
      }
    },
    [pan, pontos, tool], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const clientToPct = (e: React.MouseEvent) => {
    const target = fittedRef.current;
    if (!target) return null;
    const rect = target.getBoundingClientRect();
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom)
      return null;
    return { x: ((e.clientX - rect.left) / rect.width) * 100, y: ((e.clientY - rect.top) / rect.height) * 100 };
  };

  // dimensões atuais (px) da área do mapa, pra medir distâncias de snap em px de tela reais
  const rectWH = () => {
    const rect = fittedRef.current?.getBoundingClientRect();
    return { rw: rect?.width || 1, rh: rect?.height || 1 };
  };
  // distância² em PX DE TELA entre dois pontos dados em % (x usa largura, y usa altura)
  const distPx2 = (
    a: { x: number; y: number },
    b: { x: number; y: number },
    rw: number,
    rh: number,
  ) => {
    const dx = ((a.x - b.x) / 100) * rw;
    const dy = ((a.y - b.y) / 100) * rh;
    return dx * dx + dy * dy;
  };

  // acha o ponto mais próximo dentro de um raio em px de tela
  const closestWithin = (
    p: { x: number; y: number },
    lista: { x: number; y: number }[],
    rPx: number,
    rw: number,
    rh: number,
  ) => {
    let best: { x: number; y: number } | null = null;
    let bd = rPx * rPx;
    for (const s of lista) {
      const dd = distPx2(s, p, rw, rh);
      if (dd < bd) {
        bd = dd;
        best = s;
      }
    }
    return best;
  };

  // ponto mais próximo SOBRE as linhas do projeto (projeção no segmento) — "nearest" do AutoCAD,
  // pra grudar em qualquer lugar da linha, não só nos vértices
  const nearestOnEdges = (p: { x: number; y: number }, rw: number, rh: number, rPx: number) => {
    let best: { x: number; y: number } | null = null;
    let bd = rPx * rPx;
    const px = (p.x / 100) * rw;
    const py = (p.y / 100) * rh;
    for (const arr of geoPolysPct) {
      for (let i = 0; i + 1 < arr.length; i++) {
        const ax = (arr[i].x / 100) * rw;
        const ay = (arr[i].y / 100) * rh;
        const bx = (arr[i + 1].x / 100) * rw;
        const by = (arr[i + 1].y / 100) * rh;
        const vx = bx - ax;
        const vy = by - ay;
        const len2 = vx * vx + vy * vy;
        if (len2 < 1e-9) continue;
        let t = ((px - ax) * vx + (py - ay) * vy) / len2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const qx = ax + t * vx;
        const qy = ay + t * vy;
        const dd = (qx - px) * (qx - px) + (qy - py) * (qy - py);
        if (dd < bd) {
          bd = dd;
          best = { x: (qx / rw) * 100, y: (qy / rh) * 100 };
        }
      }
    }
    return best;
  };

  // polilinha mais próxima do clique (projeção em segmentos), considerando as linhas
  // do projeto E as auxiliares — independente do snap. Usado pelo OFFSET.
  const nearestPolylinePts = (p: { x: number; y: number }, rPx: number) => {
    const { rw, rh } = rectWH();
    const px = (p.x / 100) * rw;
    const py = (p.y / 100) * rh;
    let best: { x: number; y: number }[] | null = null;
    let bd = rPx * rPx;
    const considerar = (arr: { x: number; y: number }[]) => {
      for (let i = 0; i + 1 < arr.length; i++) {
        const ax = (arr[i].x / 100) * rw, ay = (arr[i].y / 100) * rh;
        const bx = (arr[i + 1].x / 100) * rw, by = (arr[i + 1].y / 100) * rh;
        const vx = bx - ax, vy = by - ay;
        const len2 = vx * vx + vy * vy;
        if (len2 < 1e-9) continue;
        let t = ((px - ax) * vx + (py - ay) * vy) / len2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const qx = ax + t * vx, qy = ay + t * vy;
        const dd = (qx - px) * (qx - px) + (qy - py) * (qy - py);
        if (dd < bd) { bd = dd; best = arr; }
      }
    };
    for (const arr of geoPolysPct) considerar(arr);
    for (const arr of auxSegs) considerar(arr); // offset também em cima de linha auxiliar
    return best;
  };

  // ponto dentro de um polígono (ray casting), em coords %
  const pontoDentro = (p: { x: number; y: number }, poly: { x: number; y: number }[]) => {
    let dentro = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i].x, yi = poly[i].y, xj = poly[j].x, yj = poly[j].y;
      if (((yi > p.y) !== (yj > p.y)) && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi) dentro = !dentro;
    }
    return dentro;
  };

  // acha o traço (medição) mais próximo do clique — p/ selecionar e achar na lista
  const medicaoMaisProxima = (p: { x: number; y: number }, rPx: number) => {
    const { rw, rh } = rectWH();
    const px = (p.x / 100) * rw, py = (p.y / 100) * rh;
    let bestId: string | null = null;
    let bd = rPx * rPx;
    for (const m of medicoes) {
      if (!statusVisivelDe(m.status)) continue; // só o que está visível no mapa
      const pts = (m.pontos || []).map(dxfParaPct);
      if (pts.length < 2) continue;
      // clicou dentro de uma área pintada -> seleciona (último desenhado ganha)
      if (m.tipo === 'area' && pts.length >= 3 && pontoDentro(p, pts)) { bd = 0; bestId = m.id; continue; }
      const n = pts.length;
      const segs = m.tipo === 'area' ? n : n - 1; // área fecha o contorno
      for (let i = 0; i < segs; i++) {
        const a = pts[i], b = pts[(i + 1) % n];
        const ax = (a.x / 100) * rw, ay = (a.y / 100) * rh;
        const bx = (b.x / 100) * rw, by = (b.y / 100) * rh;
        const vx = bx - ax, vy = by - ay;
        const len2 = vx * vx + vy * vy;
        if (len2 < 1e-9) continue;
        let t = ((px - ax) * vx + (py - ay) * vy) / len2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const qx = ax + t * vx, qy = ay + t * vy;
        const dd = (qx - px) * (qx - px) + (qy - py) * (qy - py);
        if (dd < bd) { bd = dd; bestId = m.id; }
      }
    }
    return bestId;
  };

  // snap unificado: 1) seus pontos, 2) vértice do projeto (se bem perto, p/ cantos),
  // 3) na linha do projeto (nearest), 4) vértice como último recurso.
  // Retorna o ponto e, se for um vértice do projeto, a polilinha/índice (pra seguir a borda).
  const computeSnap = (p: { x: number; y: number }) => {
    const nada = { pt: null as { x: number; y: number } | null, vertex: null as { x: number; y: number; pl: number; i: number } | null };
    if (!snapOn) return nada;
    const { rw, rh } = rectWH();
    const u = closestWithin(p, userSnapPoints, 24, rw, rh);
    if (u) return { pt: u, vertex: null };
    const v = nearestBaseSnap(p);
    if (v && distPx2(v, p, rw, rh) <= 10 * 10) return { pt: { x: v.x, y: v.y }, vertex: v };
    const e = nearestOnEdges(p, rw, rh, 16);
    if (e) return { pt: e, vertex: null };
    if (v) return { pt: { x: v.x, y: v.y }, vertex: v };
    return nada;
  };

  const nearestSnap = (p: { x: number; y: number }) => computeSnap(p).pt;

  // snap SÓ na geometria do projeto (ignora os pontos da própria medição) — pro arraste
  // de vértices não colar num vizinho do mesmo polígono
  const snapParaArraste = (p: { x: number; y: number }) => {
    if (!snapOn) return p;
    const { rw, rh } = rectWH();
    const v = nearestBaseSnap(p);
    if (v && distPx2(v, p, rw, rh) <= 10 * 10) return { x: v.x, y: v.y };
    const e = nearestOnEdges(p, rw, rh, 16);
    if (e) return e;
    if (v) return { x: v.x, y: v.y };
    return p;
  };

  // acha o vértice do projeto mais próximo, com a polilinha e o índice (pra seguir a borda)
  const nearestBaseSnap = (p: { x: number; y: number }) => {
    if (!snapOn) return null;
    const { rw, rh } = rectWH();
    let best: { x: number; y: number; pl: number; i: number } | null = null;
    let bd = 16 * 16;
    for (let pl = 0; pl < geoPolysPct.length; pl++) {
      const arr = geoPolysPct[pl];
      for (let i = 0; i < arr.length; i++) {
        const dd = distPx2(arr[i], p, rw, rh);
        if (dd < bd) {
          bd = dd;
          best = { x: arr[i].x, y: arr[i].y, pl, i };
        }
      }
    }
    return best;
  };

  // vértices da polilinha ENTRE os índices i e j (exclusivos), pelo caminho mais curto
  const caminhoNaBorda = (plIdx: number, i: number, j: number) => {
    const arr = geoPolysPct[plIdx];
    if (!arr || i === j) return [] as { x: number; y: number }[];
    const n = arr.length;
    const fechada = n > 2 && Math.hypot(arr[0].x - arr[n - 1].x, arr[0].y - arr[n - 1].y) < 0.01;
    const out: { x: number; y: number }[] = [];
    const MAX = 2000; // trava de segurança
    if (fechada) {
      const ring = n - 1; // ignora o vértice duplicado do fechamento
      const fwd = ((j - i) % ring + ring) % ring;
      const bwd = ring - fwd;
      if (Math.min(fwd, bwd) > MAX) return [];
      if (fwd <= bwd) {
        for (let k = 1; k < fwd; k++) out.push(arr[(i + k) % ring]);
      } else {
        for (let k = 1; k < bwd; k++) out.push(arr[((i - k) % ring + ring) % ring]);
      }
    } else {
      if (Math.abs(j - i) > MAX) return [];
      if (i < j) for (let k = i + 1; k < j; k++) out.push(arr[k]);
      else for (let k = i - 1; k > j; k--) out.push(arr[k]);
    }
    return out;
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (isPanning) {
      setPan({ x: e.clientX - panStart.x, y: e.clientY - panStart.y });
      return;
    }
    const p = clientToPct(e);
    // arrastando um vértice: move o ponto pro cursor (grudando só na geometria do projeto)
    if (dragPtIdx !== null && p) {
      const snapped = snapParaArraste(p);
      setPontos(prev => prev.map((pt, i) => (i === dragPtIdx ? snapped : pt)));
      setSnapTarget(snapOn ? snapped : null);
      setHoverPct(p);
      return;
    }
    setHoverPct(p);
    // modo "Colorir ao selecionar": destaca a linha do projeto sob o cursor (pra ver qual é)
    if (tool === 'linha') {
      setHoverLinha(p ? nearestPolylinePts(p, 22) : null);
      setSnapTarget(null);
      return;
    }
    // modo "Selecionar": destaca o traço feito sob o cursor (pra achar na lista)
    if (tool === 'selecionar') {
      setHoverMedId(p ? medicaoMaisProxima(p, 20) : null);
      setSnapTarget(null);
      return;
    }
    setSnapTarget(p ? nearestSnap(p) : null);
  };
  const handleMouseUp = useCallback(() => {
    setIsPanning(false);
    setDragPtIdx(null);
  }, []);
  const handleWheel = useCallback((e: React.WheelEvent) => {
    e.preventDefault();
    const delta = e.deltaY > 0 ? 0.9 : 1.1;
    setZoom(z => Math.min(200, Math.max(0.1, z * delta)));
  }, []);
  const resetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  // (handleSvgClick é definido mais abaixo, após salvarTraco)

  // ------- geometria / medida -------
  const viewBox = geo?.viewBox ?? dxfData?.viewBox;

  // converte um ponto em % para coordenadas reais do DXF
  const pctParaDxf = useCallback(
    (p: { x: number; y: number }): MedicaoPonto => {
      if (!viewBox) return { x: 0, y: 0 };
      return {
        x: viewBox.minX + (p.x / 100) * viewBox.width,
        y: viewBox.minY + (p.y / 100) * viewBox.height,
      };
    },
    [viewBox],
  );

  // comprimento (m) ou área (m²) de uma lista de pontos em coords DXF
  const medirDxf = useCallback(
    (pts: MedicaoPonto[], tipo: 'linha' | 'area'): number => {
      if (pts.length < 2) return 0;
      if (tipo === 'area') {
        // shoelace
        let a = 0;
        for (let i = 0; i < pts.length; i++) {
          const j = (i + 1) % pts.length;
          a += pts[i].x * pts[j].y - pts[j].x * pts[i].y;
        }
        return (Math.abs(a) / 2) * escala * escala;
      }
      let len = 0;
      for (let i = 1; i < pts.length; i++) {
        len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
      }
      return len * escala;
    },
    [escala],
  );

  const medidaAtual = useMemo(
    () => medirDxf(pontos.map(pctParaDxf), tipoAtual),
    [pontos, pctParaDxf, medirDxf, tipoAtual],
  );

  // converte uma medição salva (coords DXF) de volta para % (pra desenhar)
  const dxfParaPct = useCallback(
    (p: MedicaoPonto) => {
      if (!viewBox || viewBox.width === 0 || viewBox.height === 0) return { x: 0, y: 0 };
      return {
        x: ((p.x - viewBox.minX) / viewBox.width) * 100,
        y: ((p.y - viewBox.minY) / viewBox.height) * 100,
      };
    },
    [viewBox],
  );

  // polilinhas do projeto em % (cada uma é um array de vértices) — pra seguir a borda nas curvas
  const geoPolysPct = useMemo(() => {
    if (!viewBox) return [] as { x: number; y: number }[][];
    const polys: { x: number; y: number }[][] = [];
    if (geo) {
      for (const pl of geo.polylines) polys.push(pl.p.map(([x, y]) => dxfParaPct({ x, y })));
      return polys;
    }
    if (dxfData) {
      const re = /[ML]\s*(-?[\d.]+)[,\s]+(-?[\d.]+)/g;
      for (const paths of dxfData.pathsByLayer.values()) {
        for (const d of paths) {
          const pts: { x: number; y: number }[] = [];
          let m: RegExpExecArray | null;
          re.lastIndex = 0;
          while ((m = re.exec(d)) !== null) {
            pts.push(dxfParaPct({ x: parseFloat(m[1]), y: parseFloat(m[2]) }));
          }
          if (pts.length) polys.push(pts);
        }
      }
    }
    return polys;
  }, [geo, dxfData, viewBox, dxfParaPct]);

  // lista plana dos vértices do projeto (em %), pra "colar" o clique igual ao AutoCAD
  const snapPoints = useMemo(
    () => geoPolysPct.flat(),
    [geoPolysPct],
  );

  // pontos de snap das SUAS linhas (medições já salvas + traço em andamento), em %
  const userSnapPoints = useMemo(() => {
    const pts: { x: number; y: number }[] = [];
    for (const m of medicoes) for (const pt of m.pontos || []) pts.push(dxfParaPct(pt));
    for (const p of pontos) pts.push(p); // o traço atual já está em %
    return pts;
  }, [medicoes, pontos, dxfParaPct]);

  // ------- salvar / excluir -------
  const salvarTraco = async (pts: { x: number; y: number }[], tipo: 'linha' | 'area') => {
    const minPts = tipo === 'area' ? 3 : 2;
    if (pts.length < minPts) {
      toast({
        title: 'Traço incompleto',
        description: `Marque pelo menos ${minPts} pontos.`,
        variant: 'destructive',
      });
      return;
    }
    if (!obraId) return;
    try {
      const pontosDxf = pts.map(pctParaDxf);
      const novo = await createMedicao({
        obra_id: obraId,
        planta_id: plantaId,
        sistema,
        status: statusSel,
        tipo,
        pontos: pontosDxf,
        comprimento: medirDxf(pontosDxf, tipo),
        periodo_id: periodoAberto?.id ?? null,            // entra na medição quinzenal aberta (se houver)
        empreiteiro_id: periodoAberto?.empreiteiro_id ?? null, // quem executou (empreiteiro da medição)
        created_by: user?.id ?? null,
      });
      if (novo?.id) {
        undoStackRef.current.push({ tipo: 'criar', id: novo.id }); // p/ o Ctrl+Z
        setSelId(novo.id); // destaca o número dele na lista de feitos
      }
      queryClient.invalidateQueries({ queryKey: ['medicoes', obraId, sistema] });
      queryClient.invalidateQueries({ queryKey: ['medicao-periodos', obraId, sistema] });
      setPontos([]);
      toast({ title: tipo === 'area' ? 'Área pintada' : 'Traço salvo' });
    } catch (err: any) {
      toast({ title: 'Erro ao salvar', description: err.message, variant: 'destructive' });
    }
  };

  // botão "Salvar traço": salva aberto (linha) ou, se for serviço de área, como área
  const finalizarTraco = () => salvarTraco(pontos, tipoAtual);

  const desfazerPonto = () => {
    lastBaseSnapRef.current = null;
    setPontos(p => p.slice(0, -1));
  };

  // converte % -> coords geo (iguais às do viewBox/polylines)
  const pctParaGeo = (p: { x: number; y: number }): [number, number] => {
    const g = pctParaDxf(p);
    return [g.x, g.y];
  };

  // ORTHO: trava o ponto em H ou V em relação ao anterior (em coords reais, não distorce)
  const aplicarOrtho = (lastPct: { x: number; y: number }, alvoPct: { x: number; y: number }) => {
    const last = pctParaDxf(lastPct);
    const cur = pctParaDxf(alvoPct);
    const dx = Math.abs(cur.x - last.x);
    const dy = Math.abs(cur.y - last.y);
    return dxfParaPct(dx >= dy ? { x: cur.x, y: last.y } : { x: last.x, y: cur.y });
  };

  // BALDE: clica dentro de um espaço fechado -> acha o contorno (projeto + linhas aux) e pinta
  const preencherNoClique = (raw: { x: number; y: number }) => {
    if (!geo || !viewBox) {
      toast({ title: 'Preencher precisa do mapa limpo', description: 'Esta obra ainda não tem geometria.', variant: 'destructive' });
      return;
    }
    const click = pctParaDxf(raw);
    const paredes = geo.polylines.map(pl => pl.p);
    const aux = [...auxSegs, ...(auxDraft.length >= 2 ? [auxDraft] : [])].map(seg => seg.map(pctParaGeo));
    const res = preencherArea({ polylines: paredes, aux, viewBox, click: { x: click.x, y: click.y } });
    if (!res.ok) {
      toast({
        title: res.motivo === 'aberto' ? 'Área não fechada' : 'Nada pra preencher aqui',
        description:
          res.motivo === 'aberto'
            ? 'O espaço tem abertura. Use a ferramenta "Linha aux" pra fechar o vão e tente de novo.'
            : 'Clique dentro de um espaço cercado por linhas.',
        variant: 'destructive',
      });
      return;
    }
    const outlinePct = res.outline.map(([x, y]) => dxfParaPct({ x, y }));
    // NÃO salva direto: carrega como prévia editável (arraste os pontos) e deixa o
    // usuário conferir. Vira "Feito" só ao clicar em "Fechar e pintar" / Salvar.
    setPontos(outlinePct);
    lastBaseSnapRef.current = null;
    setTool('desenho');
    toast({ title: 'Área detectada', description: 'Arraste os pontos pra ajustar e clique em "Fechar e pintar".' });
  };

  // clique na planta: usa o vértice com snap (igual AutoCAD); fecha e pinta só ao clicar EM CIMA do 1º ponto
  const handleSvgClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (isPanning) return;
    // acabou de arrastar um vértice → não trata como clique (não adiciona ponto)
    if (justDraggedRef.current) { justDraggedRef.current = false; return; }
    const raw = clientToPct(e);
    if (!raw) return;

    // BALDE (preencher área): 1 clique dentro do espaço
    if (tool === 'preencher') {
      preencherNoClique(raw);
      return;
    }

    // LINHA AUXILIAR: acumula pontos (com snap) numa linha temporária.
    // osnap tem PRIORIDADE: se grudou num vértice/linha, vai pra lá (conecta);
    // o ORTHO (trava H/V) só age quando o cursor está solto, longe de tudo.
    if (tool === 'aux') {
      const snap = computeSnap(raw);
      let ps = snap.pt ?? raw;
      if (ortho && auxDraft.length > 0 && !snap.pt) ps = aplicarOrtho(auxDraft[auxDraft.length - 1], raw);
      setAuxDraft(prev => [...prev, ps]);
      return;
    }

    // OFFSET: cria uma paralela à linha clicada, do lado do cursor
    if (tool === 'offset') {
      offsetNoClique(raw);
      return;
    }

    // SELECIONAR LINHA: marca a linha do projeto inteira (todos os pontos dela) de uma vez
    if (tool === 'linha') {
      const sel = nearestPolylinePts(raw, 22);
      if (!sel || sel.length < 2) {
        toast({ title: 'Clique em cima de uma linha do projeto', variant: 'destructive' });
        return;
      }
      salvarTraco(sel, 'linha');
      return;
    }

    // SELECIONAR: clica num traço feito p/ achar o número dele na lista (e poder excluir)
    if (tool === 'selecionar') {
      const id = medicaoMaisProxima(raw, 20);
      setSelId(id);
      if (!id) toast({ title: 'Clique em cima de um traço feito' });
      return;
    }

    // snap unificado (seus pontos / vértice / na linha do projeto)
    const { rw, rh } = rectWH();
    const snap = computeSnap(raw);
    const p = snap.pt ?? raw;
    const baseHit = snap.vertex; // só preenchido quando o snap caiu num vértice do projeto

    // só fecha se o clique cair praticamente sobre o 1º ponto (tolerância ~14px de tela)
    if (pontos.length >= 3 && distPx2(p, pontos[0], rw, rh) < 14 * 14) {
      salvarTraco(pontos, 'area'); // fechou o contorno → pinta a área
      return;
    }

    // seguir a borda: se este ponto e o anterior caíram na MESMA linha do projeto,
    // preenche os vértices da curva entre eles (acompanha o arco, não corta)
    let intermediarios: { x: number; y: number }[] = [];
    if (
      seguirBorda &&
      baseHit &&
      pontos.length > 0 &&
      lastBaseSnapRef.current &&
      lastBaseSnapRef.current.pl === baseHit.pl
    ) {
      intermediarios = caminhoNaBorda(baseHit.pl, lastBaseSnapRef.current.i, baseHit.i);
    }

    lastBaseSnapRef.current = baseHit ? { pl: baseHit.pl, i: baseHit.i } : null;
    setPontos(prev => [...prev, ...intermediarios, p]);
  };

  // linhas auxiliares (pra fechar vãos antes de preencher)
  const finalizarAux = () => {
    setAuxSegs(prev => (auxDraft.length >= 2 ? [...prev, auxDraft] : prev));
    setAuxDraft([]);
  };
  const limparAux = () => {
    setAuxSegs([]);
    setAuxDraft([]);
  };

  // OFFSET: cria uma linha auxiliar paralela a uma linha do projeto, a uma distância (em metros),
  // do lado onde está o cursor. Usa o campo "Dist".
  const offsetNoClique = (raw: { x: number; y: number }) => {
    const dMeters = parseFloat(distInput.replace(',', '.'));
    if (!dMeters || dMeters <= 0) {
      toast({ title: 'Informe a distância', description: 'Digite a distância (m) no campo "Dist" antes de dar o offset.', variant: 'destructive' });
      return;
    }
    const linha = nearestPolylinePts(raw, 24);
    if (!linha) {
      toast({ title: 'Clique em cima de uma linha', description: 'Aponte uma linha do projeto ou uma linha auxiliar.', variant: 'destructive' });
      return;
    }
    const d = dMeters / (escala || 1); // metros -> unidades geo
    const pts = linha.map(pctParaGeo); // [[x,y],...] em coords geo
    if (pts.length < 2) return;
    const cursor = pctParaDxf(raw);

    const segNormal = (a: number[], b: number[]) => {
      const tx = b[0] - a[0], ty = b[1] - a[1];
      const l = Math.hypot(tx, ty) || 1;
      return [-ty / l, tx / l];
    };

    // lado (qual direção): sinal pela aresta mais próxima do clique
    let nearSeg = 0, nearD = Infinity;
    for (let i = 0; i + 1 < pts.length; i++) {
      const ax = pts[i][0], ay = pts[i][1], bx = pts[i + 1][0], by = pts[i + 1][1];
      const vx = bx - ax, vy = by - ay; const len2 = vx * vx + vy * vy || 1;
      let t = ((cursor.x - ax) * vx + (cursor.y - ay) * vy) / len2; t = Math.max(0, Math.min(1, t));
      const qx = ax + t * vx, qy = ay + t * vy;
      const dd = (qx - cursor.x) ** 2 + (qy - cursor.y) ** 2;
      if (dd < nearD) { nearD = dd; nearSeg = i; }
    }
    const nn = segNormal(pts[nearSeg], pts[nearSeg + 1]);
    const lado = Math.sign(nn[0] * (cursor.x - pts[nearSeg][0]) + nn[1] * (cursor.y - pts[nearSeg][1])) || 1;

    // OFFSET DE VERDADE: desloca cada segmento perpendicularmente por d, depois junta
    // os segmentos vizinhos pela interseção (miter) -> distância constante, fica nivelado.
    type Seg = { a: number[]; b: number[]; dir: number[] };
    const offs: Seg[] = [];
    for (let i = 0; i + 1 < pts.length; i++) {
      const n = segNormal(pts[i], pts[i + 1]);
      const ox = n[0] * d * lado, oy = n[1] * d * lado;
      offs.push({
        a: [pts[i][0] + ox, pts[i][1] + oy],
        b: [pts[i + 1][0] + ox, pts[i + 1][1] + oy],
        dir: [pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]],
      });
    }
    const intersecta = (p1: number[], d1: number[], p2: number[], d2: number[]) => {
      const den = d1[0] * d2[1] - d1[1] * d2[0];
      if (Math.abs(den) < 1e-9) return null; // paralelos
      const t = ((p2[0] - p1[0]) * d2[1] - (p2[1] - p1[1]) * d2[0]) / den;
      return [p1[0] + t * d1[0], p1[1] + t * d1[1]];
    };
    const geoOut: number[][] = [offs[0].a];
    for (let j = 1; j < offs.length; j++) {
      const ip = intersecta(offs[j - 1].a, offs[j - 1].dir, offs[j].a, offs[j].dir);
      geoOut.push(ip ?? offs[j].a);
    }
    geoOut.push(offs[offs.length - 1].b);

    const paralela = geoOut.map(g => dxfParaPct({ x: g[0], y: g[1] }));
    setAuxSegs(prev => [...prev, paralela]);
    toast({ title: 'Linha paralela criada', description: `Offset de ${fmt(dMeters)} m — já entra no preencher.` });
  };

  // comando de distância: a direção vem dos 2 ÚLTIMOS pontos clicados; o valor digitado
  // vira o comprimento EXATO desse último trecho (move o último ponto mantendo a direção).
  // Com só 1 ponto, usa a direção do cursor como alternativa.
  const aplicarDistancia = () => {
    const dMeters = parseFloat(distInput.replace(',', '.'));
    if (!dMeters || dMeters <= 0 || escala <= 0 || pontos.length === 0) return;
    const distDxf = dMeters / escala; // metros → unidades do DXF

    if (pontos.length >= 2) {
      // direção pelos 2 últimos pontos; ajusta o último para o comprimento exato
      const aDxf = pctParaDxf(pontos[pontos.length - 2]);
      const bDxf = pctParaDxf(pontos[pontos.length - 1]);
      let vx = bDxf.x - aDxf.x;
      let vy = bDxf.y - aDxf.y;
      const vlen = Math.hypot(vx, vy);
      if (vlen < 1e-9) return;
      vx /= vlen;
      vy /= vlen;
      const np = dxfParaPct({ x: aDxf.x + vx * distDxf, y: aDxf.y + vy * distDxf });
      setPontos(prev => [...prev.slice(0, -1), np]);
      setDistInput('');
      return;
    }

    // 1 ponto só: direção pelo cursor (alternativa)
    const dir = snapTarget ?? hoverPct;
    if (!dir) return;
    const lastDxf = pctParaDxf(pontos[pontos.length - 1]);
    const dirDxf = pctParaDxf(dir);
    let vx = dirDxf.x - lastDxf.x;
    let vy = dirDxf.y - lastDxf.y;
    const vlen = Math.hypot(vx, vy);
    if (vlen < 1e-9) return;
    vx /= vlen;
    vy /= vlen;
    const np = dxfParaPct({ x: lastDxf.x + vx * distDxf, y: lastDxf.y + vy * distDxf });
    setPontos(prev => [...prev, np]);
    setDistInput('');
  };

  // atalhos de teclado (estilo AutoCAD): Esc cancela, Backspace apaga último, Enter finaliza
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      // na apresentação, Esc sai do modo tela cheia
      if (apresentar) {
        if (e.key === 'Escape') { setApresentar(false); }
        return;
      }
      // Ctrl+Z / Cmd+Z: desfaz a última coisa feita (ponto em andamento ou último traço salvo)
      if (!typing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        desfazerUltimo();
        return;
      }
      // ferramenta linha auxiliar tem seus próprios atalhos
      if (tool === 'aux') {
        if (e.key === 'Escape') setAuxDraft([]);
        else if (!typing && e.key === 'Backspace') { e.preventDefault(); setAuxDraft(p => p.slice(0, -1)); }
        else if (!typing && e.key === 'Enter') finalizarAux();
        return;
      }
      if (e.key === 'Escape') {
        setPontos([]);
        setDistInput('');
      } else if (!typing && e.key === 'Backspace') {
        e.preventDefault();
        desfazerPonto();
      } else if (!typing && e.key === 'Enter') {
        if (pontos.length >= (tipoAtual === 'area' ? 3 : 2)) salvarTraco(pontos, tipoAtual);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pontos, tipoAtual, tool, auxDraft, obraId, sistema, apresentar]); // eslint-disable-line react-hooks/exhaustive-deps

  const excluir = async (id: string) => {
    // guarda os dados antes de apagar, p/ o Ctrl+Z poder recriar
    const m = medicoes.find(x => x.id === id);
    if (
      m && tracoTravado(m) &&
      !window.confirm('Este traço faz parte de uma medição já fechada. Excluir mesmo assim? (Ctrl+Z desfaz)')
    ) {
      return;
    }
    try {
      await deleteMedicao(id);
      if (m) {
        undoStackRef.current.push({
          tipo: 'excluir',
          dados: {
            obra_id: m.obra_id,
            planta_id: m.planta_id,
            sistema: m.sistema,
            status: m.status,
            tipo: m.tipo,
            pontos: m.pontos,
            comprimento: m.comprimento,
            descricao: m.descricao ?? null,
            periodo_id: m.periodo_id ?? null,
            empreiteiro_id: m.empreiteiro_id ?? null,
            created_by: m.created_by ?? null,
          },
        });
      }
      if (selId === id) setSelId(null);
      queryClient.invalidateQueries({ queryKey: ['medicoes', obraId, sistema] });
      queryClient.invalidateQueries({ queryKey: ['medicao-periodos', obraId, sistema] });
      toast({ title: 'Traço removido', description: 'Ctrl+Z traz de volta.' });
    } catch (err: any) {
      toast({ title: 'Erro', description: err.message, variant: 'destructive' });
    }
  };

  // Ctrl+Z: desfaz a última ação — 1) ponto em andamento, 2) linha aux em andamento,
  // 3) última ação no banco desta sessão: se foi criar, apaga; se foi excluir, recria.
  const desfazerUltimo = async () => {
    if (pontos.length > 0) { desfazerPonto(); return; }
    if (auxDraft.length > 0) { setAuxDraft(p => p.slice(0, -1)); return; }
    const acao = undoStackRef.current.pop();
    if (!acao) { toast({ title: 'Nada para desfazer' }); return; }
    try {
      if (acao.tipo === 'criar') {
        await deleteMedicao(acao.id);
        toast({ title: 'Desfeito', description: 'Último traço removido.' });
      } else {
        await createMedicao(acao.dados);
        toast({ title: 'Desfeito', description: 'Exclusão desfeita — traço de volta.' });
      }
      queryClient.invalidateQueries({ queryKey: ['medicoes', obraId, sistema] });
      queryClient.invalidateQueries({ queryKey: ['medicao-periodos', obraId, sistema] });
    } catch (err: any) {
      undoStackRef.current.push(acao); // falhou → devolve pra pilha
      toast({ title: 'Erro ao desfazer', description: err.message, variant: 'destructive' });
    }
  };

  // troca de obra/serviço zera o histórico de desfazer e a seleção (só vale na visão atual)
  useEffect(() => { undoStackRef.current = []; setSelId(null); setHoverMedId(null); setPeriodoDestaque(null); }, [obraId, sistema]);

  // rola a lista de feitos até o traço selecionado
  useEffect(() => { if (selId) selRowRef.current?.scrollIntoView({ block: 'nearest' }); }, [selId]);

  const mudarStatus = async (id: string, s: MedicaoStatus) => {
    const m = medicoes.find(x => x.id === id);
    if (
      m && tracoTravado(m) &&
      !window.confirm('Este traço faz parte de uma medição já fechada. Alterar mesmo assim?')
    ) {
      return;
    }
    try {
      await updateMedicaoStatus(id, s);
      queryClient.invalidateQueries({ queryKey: ['medicoes', obraId, sistema] });
      queryClient.invalidateQueries({ queryKey: ['medicao-periodos', obraId, sistema] });
    } catch (err: any) {
      toast({ title: 'Erro', description: err.message, variant: 'destructive' });
    }
  };

  // ------- medições quinzenais: abrir / fechar / reabrir / empreiteiro -------
  const EMP_NENHUM = '__sem__';
  const invalidarPeriodos = () => {
    queryClient.invalidateQueries({ queryKey: ['medicao-periodos', obraId, sistema] });
    queryClient.invalidateQueries({ queryKey: ['medicao-relatorio', obraId] });
  };

  const novaMedicao = async () => {
    if (!obraId) return;
    setCriandoMedicao(true);
    try {
      const nova = await criarNovaMedicao({
        obra_id: obraId,
        sistema,
        created_by: user?.id ?? null,
        empreiteiro_id: periodoAberto?.empreiteiro_id ?? null, // herda o empreiteiro da medição anterior
      });
      invalidarPeriodos();
      setPeriodoDestaque(null);
      toast({
        title: 'Nova medição aberta',
        description: periodoAberto
          ? `Quinzena ${nova.competencia}. A medição anterior foi fechada.`
          : `Quinzena ${nova.competencia}. A partir de agora o que você marcar entra nesta medição.`,
      });
    } catch (err: any) {
      toast({ title: 'Erro ao abrir medição', description: err.message, variant: 'destructive' });
    } finally {
      setCriandoMedicao(false);
    }
  };

  const fecharMedicao = async (id: string) => {
    try {
      await fecharPeriodo(id, user?.id ?? null);
      invalidarPeriodos();
      toast({ title: 'Medição fechada', description: 'Ela ficou só leitura. Use "Reabrir" se precisar ajustar.' });
    } catch (err: any) {
      toast({ title: 'Erro', description: err.message, variant: 'destructive' });
    }
  };

  const reabrirMedicao = async (id: string) => {
    try {
      await reabrirPeriodo(id);
      invalidarPeriodos();
      toast({ title: 'Medição reaberta' });
    } catch {
      toast({
        title: 'Não foi possível reabrir',
        description: 'Já existe uma medição aberta neste serviço. Feche-a antes de reabrir esta.',
        variant: 'destructive',
      });
    }
  };

  const mudarEmpreiteiroPeriodo = async (id: string, empId: string | null) => {
    try {
      await updatePeriodoEmpreiteiro(id, empId);
      invalidarPeriodos();
    } catch (err: any) {
      toast({ title: 'Erro', description: err.message, variant: 'destructive' });
    }
  };

  const excluirPeriodo = async (p: MedicaoPeriodo) => {
    const feito = metragemPorPeriodo[p.id] || 0;
    const aviso =
      feito > 0
        ? `Excluir a medição ${p.competencia}? Os traços dela (${fmt(feito)} ${unidade}) voltam para a "medição inicial" — não somem do mapa.`
        : `Excluir a medição ${p.competencia}?`;
    if (!window.confirm(aviso)) return;
    try {
      await deletePeriodo(p.id);
      if (periodoDestaque === p.id) setPeriodoDestaque(null);
      invalidarPeriodos();
      queryClient.invalidateQueries({ queryKey: ['medicoes', obraId, sistema] });
      toast({ title: 'Medição excluída' });
    } catch (err: any) {
      toast({ title: 'Erro', description: err.message, variant: 'destructive' });
    }
  };

  const handleUploadDxf = async (file: File | undefined) => {
    if (!file || !obraId) return;
    setUploadingDxf(true);
    try {
      const path = `medicao-plantas/${obraId}/${sistema}_${Date.now()}_${file.name}`;
      const url = await uploadFile('paver-fotos', path, file);
      await upsertMedicaoPlanta({
        obra_id: obraId,
        sistema,
        nome: file.name,
        imagem_url: url,
        created_by: user?.id ?? null,
      });
      queryClient.invalidateQueries({ queryKey: ['medicao-plantas', obraId] });
      toast({ title: 'Planta do serviço atualizada' });
    } catch (err: any) {
      toast({ title: 'Erro no upload', description: err.message, variant: 'destructive' });
    } finally {
      setUploadingDxf(false);
    }
  };

  // ------- totais por status (feito* é somado como "Feito") -------
  const totais = useMemo(() => {
    const map: Record<MedicaoStatus, number> = {
      feito_pago: 0,
      feito_medir: 0,
      feito_diferente: 0,
      pendente: 0,
      nao_fazer: 0,
    };
    for (const m of medicoes) {
      const chave = m.status === 'feito_medir' ? 'feito_pago' : m.status;
      map[chave as MedicaoStatus] = (map[chave as MedicaoStatus] || 0) + (Number(m.comprimento) || 0);
    }
    return map;
  }, [medicoes]);

  const unidade = tipoAtual === 'area' ? 'm²' : 'm';
  const fmt = (n: number) =>
    n.toLocaleString('pt-BR', { maximumFractionDigits: 1, minimumFractionDigits: 0 });

  // ------- viewport ajustado (mantém proporção do DXF) -------
  const aspectRatio = viewBox && viewBox.width > 0 && viewBox.height > 0 ? viewBox.width / viewBox.height : 1;
  const fittedViewport = (() => {
    const { width, height } = containerSize;
    if (!width || !height) return null;
    const containerRatio = width / height;
    if (containerRatio > aspectRatio) {
      const fittedWidth = height * aspectRatio;
      return { width: fittedWidth, height, left: (width - fittedWidth) / 2, top: 0 };
    }
    const fittedHeight = width / aspectRatio;
    return { width, height: fittedHeight, left: 0, top: (height - fittedHeight) / 2 };
  })();

  const pointsStr = (pts: { x: number; y: number }[]) =>
    pts.map(p => `${p.x},${p.y}`).join(' ');

  // raio dos pontos ~constante em px na tela (contra-escala o zoom e o tamanho do viewport)
  const ptRadius =
    fittedViewport && fittedViewport.width
      ? (1.6 * 100) / fittedViewport.width / Math.max(zoom, 0.01)
      : 0.25;
  // espessura do traço da base ~constante em px (fino, não engrossa no zoom)
  const baseSW = 0.8 / Math.max(zoom, 0.05);
  const sw = (px: number) => px / Math.max(zoom, 0.05); // helper p/ traços da medição

  return (
    <div
      className={
        apresentar
          ? 'fixed inset-0 z-50 flex min-h-0 flex-col gap-2 bg-[#0d0d0d] p-3'
          : 'flex h-[calc(100vh-3rem)] min-h-0 flex-col gap-2'
      }
    >
      {/* barra superior: compacta, cabe tudo numa linha só */}
      <div className={`flex flex-wrap items-center gap-1.5 shrink-0 ${apresentar ? 'text-white' : ''}`}>
        <h1 className={`mr-0.5 text-sm font-heading font-bold ${apresentar ? 'text-white' : ''}`}>
          {apresentar ? 'Avanço da obra' : 'Medição'}
        </h1>

        <Select value={obraId} onValueChange={setObraId}>
          <SelectTrigger className={`h-8 w-40 text-xs ${apresentar ? 'border-white/30 bg-white/5 text-white' : ''}`}>
            <SelectValue placeholder="Obra" />
          </SelectTrigger>
          <SelectContent>
            {obras.map(o => (
              <SelectItem key={o.id} value={o.id}>
                {o.nome}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select value={sistema} onValueChange={v => setSistema(v as MedicaoSistema)}>
          <SelectTrigger className={`h-8 w-36 text-xs ${apresentar ? 'border-white/30 bg-white/5 text-white' : ''}`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {SISTEMAS.map(s => (
              <SelectItem key={s.id} value={s.id}>
                {s.nome}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {/* medição quinzenal: indicador + empreiteiro + nova + relatório */}
        {!apresentar && obraId && (geo || dxfData) && (
          <div className="flex items-center gap-1.5">
            {periodoAberto ? (
              <>
                <span
                  className="flex h-8 items-center gap-1.5 whitespace-nowrap rounded-md border bg-muted/50 px-2 text-xs font-medium"
                  title={`Medição aberta — quinzena ${periodoAberto.competencia}. O que você marcar entra nela.`}
                >
                  <span className="h-2 w-2 rounded-full" style={{ backgroundColor: '#16a34a' }} />
                  Medição {periodoAberto.competencia}
                </span>
                <Select
                  value={periodoAberto.empreiteiro_id ?? EMP_NENHUM}
                  onValueChange={v => mudarEmpreiteiroPeriodo(periodoAberto.id, v === EMP_NENHUM ? null : v)}
                >
                  <SelectTrigger className="h-8 w-40 text-xs" title="Empreiteiro que está executando esta medição">
                    <SelectValue placeholder="Empreiteiro" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={EMP_NENHUM}>Sem empreiteiro</SelectItem>
                    {empreiteirosObra.map(e => (
                      <SelectItem key={e.id} value={e.id}>{e.razao_social}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </>
            ) : (
              <span className="px-1 text-xs text-muted-foreground">Sem medição aberta</span>
            )}
            <Button
              variant="outline"
              size="sm"
              className="h-8 text-xs"
              disabled={criandoMedicao || !obraId}
              onClick={novaMedicao}
              title="Abre uma nova medição na quinzena atual (dia 1–15 / 16–fim) e fecha a anterior"
            >
              {criandoMedicao ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Plus className="mr-1 h-3.5 w-3.5" />}
              Nova medição
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-8 text-xs"
              disabled={!obraId}
              onClick={() => setRelatorioAberto(true)}
              title="Relatório de medições por quinzena e empreiteiro"
            >
              <FileText className="mr-1 h-3.5 w-3.5" />
              Relatório
            </Button>
          </div>
        )}

        {/* escala em popover (ícone) */}
        {!apresentar && (
        <Popover>
          <PopoverTrigger asChild>
            <Button variant="outline" size="icon" className="h-8 w-8" title="Escala (m por unidade do DXF)">
              <Ruler className="h-4 w-4" />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-64">
            <Label className="text-xs">Escala — metros por unidade do DXF</Label>
            <Input
              type="number"
              step="0.001"
              value={escala}
              onChange={e => salvarEscala(Number(e.target.value))}
              className="mt-1"
            />
            <p className="mt-1 text-[11px] text-muted-foreground">
              Calibra a conversão p/ metros e m². Ex.: 1 = 1 unidade do desenho equivale a 1 m.
            </p>
          </PopoverContent>
        </Popover>
        )}

        {!apresentar && isAdmin && !geo && (
          <>
            <Button
              variant="outline"
              size="sm"
              className="h-8 text-xs"
              disabled={uploadingDxf || !obraId}
              onClick={() => document.getElementById('dxf-upload-input')?.click()}
            >
              {uploadingDxf ? (
                <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
              ) : (
                <Layers className="mr-1 h-3.5 w-3.5" />
              )}
              {medicaoPlanta ? 'Trocar DXF' : 'Enviar DXF'}
            </Button>
            <input
              id="dxf-upload-input"
              type="file"
              accept=".dxf"
              className="hidden"
              onChange={e => {
                handleUploadDxf(e.target.files?.[0]);
                e.currentTarget.value = '';
              }}
            />
          </>
        )}

        {/* totais + filtro (clicar no chip mostra/esconde aquele status no mapa) */}
        <div className="ml-auto flex items-center gap-1">
          {!apresentar && (() => {
            const foco = periodoDestaque ? periodoById[periodoDestaque] : periodoAberto;
            if (!foco) return null;
            const q = metragemPorPeriodo[foco.id] || 0;
            return (
              <span
                className="flex items-center gap-1.5 whitespace-nowrap rounded-md border border-dashed px-1.5 py-1 text-xs"
                title={`Feito na medição ${foco.competencia}`}
              >
                <CalendarClock className="h-3.5 w-3.5 text-muted-foreground" />
                <span className="hidden sm:inline">{periodoDestaque ? 'Nesta medição' : 'Nesta quinzena'}</span>
                <span className="font-semibold">{fmt(q)} {unidade}</span>
              </span>
            );
          })()}
          {STATUS_MARCAR.map(s => {
            const on = statusVisivel[s.id] ?? true;
            return (
              <button
                key={s.id}
                onClick={() => setStatusVisivel(v => ({ ...v, [s.id]: !on }))}
                className={`flex items-center gap-1.5 whitespace-nowrap rounded-md border px-1.5 py-1 text-xs font-body transition ${
                  apresentar ? 'border-white/25 text-white' : ''
                } ${on ? '' : 'opacity-35 line-through'}`}
                title={on ? `Ocultar "${s.nome}" no mapa` : `Mostrar "${s.nome}" no mapa`}
              >
                <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: s.cor }} />
                <span className="hidden sm:inline">{s.nome}</span>
                <span className="font-semibold">
                  {fmt(totais[s.id])} {unidade}
                </span>
              </button>
            );
          })}

          {/* Destacar rede: toggle só dentro da apresentação (liga/desliga o realce) */}
          {apresentar && (
            <button
              onClick={() => setDestacarRede(v => !v)}
              className={`whitespace-nowrap rounded-md border px-2 py-1 text-xs transition ${
                destacarRede
                  ? 'bg-accent text-accent-foreground border-accent'
                  : 'border-white/25 text-white hover:bg-white/10'
              }`}
              title="Escurece os lotes e realça a rede do serviço + o que foi feito"
            >
              Destacar rede
            </button>
          )}

          <Button
            variant={apresentar ? 'secondary' : 'default'}
            size="sm"
            className="h-8"
            onClick={() =>
              setApresentar(a => {
                const n = !a;
                setDestacarRede(n); // entra na apresentação já com o realce ligado
                return n;
              })
            }
            title="Ver em tela cheia (apresentação)"
          >
            {apresentar ? <X className="mr-1 h-4 w-4" /> : <Maximize2 className="mr-1 h-4 w-4" />}
            {apresentar ? 'Sair' : 'Apresentar'}
          </Button>
        </div>
      </div>

      {/* canvas */}
      {!obraId ? (
        <p className="text-sm text-muted-foreground">Selecione uma obra.</p>
      ) : !geo && loadingDxf ? (
        <div className="flex flex-col items-center justify-center gap-3 py-12">
          <Loader2 className="h-8 w-8 animate-spin text-accent" />
          <p className="text-sm font-body text-muted-foreground">Carregando planta...</p>
        </div>
      ) : !geo && (dxfError || !dxfData) ? (
        <p className="py-8 text-center text-sm text-destructive font-body">
          {dxfError || 'Esta obra ainda não tem mapa para este serviço.'}
        </p>
      ) : (
        <>
          {/* barra de ferramentas — acima do mapa (área de cima), compacta */}
          {!apresentar && (
          <div className="mx-auto flex shrink-0 flex-wrap items-center justify-center gap-1 rounded-lg border border-border bg-[#1e1e1e] px-2 py-1 text-white shadow-md">
            {/* seletor de ferramenta */}
            {([
              ['desenho', 'Desenhar', 'Traçar linha/área ponto a ponto'],
              ['linha', 'Colorir ao selecionar', 'Clica numa linha do projeto e colore ela inteira (alinhado, pega todos os pontos)'],
              ['selecionar', 'Selecionar', 'Clica num traço feito p/ achar o número dele na lista abaixo e poder excluir'],
              ['preencher', 'Preencher', 'Clica dentro de um espaço fechado e pinta a área (acha o contorno sozinho)'],
              ['aux', 'Linha aux', 'Desenhar linhas de apoio p/ fechar vãos antes de preencher (Enter finaliza)'],
              ['offset', 'Offset', 'Clica numa linha do projeto p/ criar uma paralela na distância do campo Dist'],
            ] as const).map(([id, label, tip]) => (
              <button
                key={id}
                onClick={() => { setTool(id); setPontos([]); setAuxDraft([]); setHoverLinha(null); setHoverMedId(null); lastBaseSnapRef.current = null; }}
                className={`rounded-md px-2 py-1 text-xs font-medium transition ${tool === id ? 'bg-white text-black' : 'bg-white/10 hover:bg-white/20'}`}
                title={tip}
              >
                {label}
              </button>
            ))}

            <div className="mx-0.5 h-5 w-px bg-white/20" />

            {/* status aplicado ao que for pintado */}
            {STATUS_MARCAR.map(s => (
              <button
                key={s.id}
                onClick={() => setStatusSel(s.id)}
                className={`flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium transition ${
                  statusSel === s.id ? 'ring-2 ring-white ring-offset-1 ring-offset-black/60' : 'opacity-75 hover:opacity-100'
                }`}
                style={{ backgroundColor: s.cor }}
                title={`Marcar como ${s.nome}`}
              >
                <span className="h-2 w-2 rounded-full bg-white/90" />
                {s.nome}
              </button>
            ))}

            <div className="mx-0.5 h-5 w-px bg-white/20" />

            {/* Dist: usado no desenho (comando de distância) e no offset (distância da paralela) */}
            {(tool === 'desenho' || tool === 'offset') && (
              <div
                className="flex items-center gap-1"
                title={tool === 'offset' ? 'Distância (m) da linha paralela' : 'Com 1+ pontos, digite a distância (m) e Enter p/ fixar o trecho'}
              >
                <span className="text-[11px] text-white/70">Dist</span>
                <Input
                  type="number"
                  step="0.1"
                  value={distInput}
                  onChange={e => setDistInput(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && tool === 'desenho') {
                      e.preventDefault();
                      aplicarDistancia();
                    }
                  }}
                  placeholder="m"
                  className="h-7 w-16 border-white/20 bg-white/10 text-white placeholder:text-white/40"
                  disabled={tool === 'desenho' && pontos.length === 0}
                />
              </div>
            )}

            {(tool === 'desenho' || tool === 'aux') && (
              <button
                onClick={() => setSnapOn(v => !v)}
                className={`rounded-md px-2 py-1 text-xs transition ${snapOn ? 'bg-white text-black' : 'bg-white/10 hover:bg-white/20'}`}
                title="Grudar nos vértices (igual AutoCAD)"
              >
                Snap {snapOn ? 'on' : 'off'}
              </button>
            )}

            {/* DESENHO */}
            {tool === 'desenho' && (
              <>
                <button
                  onClick={() => setSeguirBorda(v => !v)}
                  className={`rounded-md px-2 py-1 text-xs transition ${seguirBorda ? 'bg-white text-black' : 'bg-white/10 hover:bg-white/20'}`}
                  title="Acompanhar a curva do projeto entre 2 pontos na mesma linha (não corta a rótula)"
                >
                  Seguir borda {seguirBorda ? 'on' : 'off'}
                </button>
                <button
                  onClick={desfazerPonto}
                  disabled={pontos.length === 0}
                  className="rounded-md bg-white/10 p-1.5 hover:bg-white/20 disabled:opacity-30"
                  title="Desfazer último ponto (Backspace)"
                >
                  <Undo2 className="h-3.5 w-3.5" />
                </button>
                <button
                  onClick={() => setPontos([])}
                  disabled={pontos.length === 0}
                  className="rounded-md bg-white/10 p-1.5 hover:bg-white/20 disabled:opacity-30"
                  title="Cancelar (Esc)"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
                <button
                  onClick={() => salvarTraco(pontos, 'area')}
                  disabled={pontos.length < 3}
                  className="flex items-center gap-1 rounded-md bg-white/15 px-2 py-1 text-xs hover:bg-white/25 disabled:opacity-30"
                  title="Fechar o contorno e pintar a área"
                >
                  <Check className="h-3.5 w-3.5" /> Fechar e pintar
                </button>
                <button
                  onClick={finalizarTraco}
                  disabled={pontos.length < (tipoAtual === 'area' ? 3 : 2)}
                  className="flex items-center gap-1 rounded-md bg-emerald-500 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-400 disabled:opacity-30"
                  title="Salvar o traço"
                >
                  <Check className="h-3.5 w-3.5" /> Salvar
                </button>
                {pontos.length > 0 && (
                  <span className="ml-1 text-[11px] text-white/80">
                    {pontos.length} pt · <strong>{fmt(medidaAtual)} {unidade}</strong>
                  </span>
                )}
              </>
            )}

            {/* LINHA AUXILIAR */}
            {tool === 'aux' && (
              <>
                <button
                  onClick={() => setOrtho(v => !v)}
                  className={`rounded-md px-2 py-1 text-xs transition ${ortho ? 'bg-white text-black' : 'bg-white/10 hover:bg-white/20'}`}
                  title="Ortho: trava a linha em horizontal/vertical (igual AutoCAD)"
                >
                  Ortho {ortho ? 'on' : 'off'}
                </button>
                <button
                  onClick={() => setAuxDraft(p => p.slice(0, -1))}
                  disabled={auxDraft.length === 0}
                  className="rounded-md bg-white/10 p-1.5 hover:bg-white/20 disabled:opacity-30"
                  title="Desfazer último ponto (Backspace)"
                >
                  <Undo2 className="h-3.5 w-3.5" />
                </button>
                <button
                  onClick={finalizarAux}
                  disabled={auxDraft.length < 2}
                  className="flex items-center gap-1 rounded-md bg-emerald-500 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-400 disabled:opacity-30"
                  title="Finalizar esta linha auxiliar (Enter)"
                >
                  <Check className="h-3.5 w-3.5" /> Finalizar linha
                </button>
                <span className="ml-1 text-[11px] text-white/70">clique p/ adicionar pontos</span>
              </>
            )}

            {/* PREENCHER / OFFSET: dica */}
            {tool === 'preencher' && (
              <span className="ml-1 text-[11px] text-white/80">clique dentro de um espaço fechado p/ pintar</span>
            )}
            {tool === 'offset' && (
              <span className="ml-1 text-[11px] text-white/80">clique numa linha; a paralela sai do lado do cursor</span>
            )}
            {tool === 'linha' && (
              <span className="ml-1 text-[11px] text-white/80">passe o mouse pra ver a linha e clique pra marcar ela inteira</span>
            )}
            {tool === 'selecionar' && (
              <span className="ml-1 text-[11px] text-white/80">clique num traço feito pra achar o número dele na lista abaixo</span>
            )}

            {/* limpar linhas auxiliares (sempre que houver) */}
            {(auxSegs.length > 0 || auxDraft.length > 0) && (
              <button
                onClick={limparAux}
                className="rounded-md bg-amber-500/80 px-2 py-1 text-xs text-black hover:bg-amber-400"
                title="Apagar todas as linhas auxiliares"
              >
                Limpar aux ({auxSegs.length})
              </button>
            )}
          </div>
          )}

          <div
            ref={svgContainerRef}
            className="relative min-h-0 flex-1 overflow-hidden rounded-lg border border-border bg-[#1e1e1e]"
            style={{ minHeight: '280px' }}
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onMouseUp={handleMouseUp}
            onMouseLeave={() => {
              handleMouseUp();
              setSnapTarget(null);
              setHoverPct(null);
            }}
            onWheel={handleWheel}
            onContextMenu={e => e.preventDefault()}
          >

          {/* zoom (overlay no canto do mapa) */}
          <div className="absolute bottom-2 left-2 z-10 flex items-center gap-0.5 rounded-md border border-white/15 bg-black/40 p-0.5 backdrop-blur">
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-white hover:bg-white/10"
              onClick={() => setZoom(z => Math.max(0.1, z / 1.4))}
              title="Diminuir zoom"
            >
              <ZoomOut className="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-white hover:bg-white/10"
              onClick={() => setZoom(z => Math.min(200, z * 1.4))}
              title="Aumentar zoom"
            >
              <ZoomIn className="h-4 w-4" />
            </Button>
            {(zoom !== 1 || pan.x !== 0 || pan.y !== 0) && (
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7 text-white hover:bg-white/10"
                onClick={resetView}
                title="Resetar enquadramento"
              >
                <RotateCcw className="h-4 w-4" />
              </Button>
            )}
          </div>

          {/* legenda / camadas */}
          {showLegenda && layers.length > 0 && (
            <div className="absolute right-2 top-2 z-10 w-56 rounded-md border bg-background/95 p-2 shadow-sm backdrop-blur">
              <div className="mb-1 flex items-center justify-between">
                <span className="text-xs font-heading font-semibold">Camadas do projeto</span>
                <div className="flex gap-1">
                  <Button variant="ghost" size="sm" className="h-6 px-1 text-[10px]" onClick={() => toggleAllLayers(true)}>
                    <Eye className="mr-0.5 h-3 w-3" /> Todas
                  </Button>
                  <Button variant="ghost" size="sm" className="h-6 px-1 text-[10px]" onClick={() => toggleAllLayers(false)}>
                    <EyeOff className="mr-0.5 h-3 w-3" /> Nenhuma
                  </Button>
                </div>
              </div>
              <ScrollArea className="max-h-[40vh]">
                <div className="space-y-0.5 pr-2">
                  {layers.map(layer => (
                    <label
                      key={layer.name}
                      className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 hover:bg-muted/50"
                    >
                      <Checkbox
                        checked={layer.visible}
                        onCheckedChange={() => toggleLayer(layer.name)}
                        className="h-3.5 w-3.5"
                      />
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full border border-border"
                        style={{ backgroundColor: layer.color }}
                      />
                      <span className="flex-1 truncate text-[11px] font-body">{layer.name}</span>
                    </label>
                  ))}
                </div>
              </ScrollArea>
            </div>
          )}
          <div
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              transformOrigin: 'center center',
              width: '100%',
              height: '100%',
              position: 'relative',
            }}
          >
            <div
              className={`relative h-full w-full ${isPanning ? 'cursor-grabbing' : 'cursor-crosshair'}`}
              onClick={handleSvgClick}
            >
              {fittedViewport && viewBox && (
                <div
                  ref={fittedRef}
                  className="absolute overflow-hidden"
                  style={{
                    left: fittedViewport.left,
                    top: fittedViewport.top,
                    width: fittedViewport.width,
                    height: fittedViewport.height,
                  }}
                >
                  {/* base (geometria limpa, ou DXF como fallback) */}
                  <svg
                    viewBox={`${viewBox.minX} ${viewBox.minY} ${viewBox.width} ${viewBox.height}`}
                    className="block h-full w-full"
                    preserveAspectRatio="none"
                  >
                    {geo
                      ? geo.polylines.map((pl, i) => {
                          const ehBase = pl.c === '#111111';
                          // destacar rede: escurece os lotes e engrossa/realça a rede do serviço
                          const cor = ehBase ? (destacarRede ? '#39393d' : '#d4d4d4') : pl.c;
                          const w = !ehBase && destacarRede ? baseSW * 2.4 : baseSW;
                          return (
                            <polyline
                              key={i}
                              points={pl.p.map(([x, y]) => `${x},${y}`).join(' ')}
                              fill="none"
                              stroke={cor}
                              strokeWidth={w}
                              strokeLinejoin="round"
                              vectorEffect="non-scaling-stroke"
                            />
                          );
                        })
                      : dxfData &&
                        Array.from(dxfData.pathsByLayer.entries()).map(([layerName, paths]) => {
                          if (!visibleLayerNames.has(layerName)) return null;
                          const cor = layers.find(l => l.name === layerName)?.color || '#888';
                          return (
                            <g key={layerName}>
                              {paths.map((d, i) => (
                                <path
                                  key={i}
                                  d={d}
                                  fill="none"
                                  stroke={cor}
                                  strokeWidth={baseSW}
                                  vectorEffect="non-scaling-stroke"
                                />
                              ))}
                            </g>
                          );
                        })}
                  </svg>

                  {/* overlay das medições (em %, 0-100) */}
                  <svg
                    viewBox="0 0 100 100"
                    className="pointer-events-none absolute inset-0 block h-full w-full"
                    preserveAspectRatio="none"
                  >
                    {medicoes.map(m => {
                      if (!statusVisivelDe(m.status)) return null; // filtro de status
                      const pts = (m.pontos || []).map(dxfParaPct);
                      if (pts.length < 2) return null;
                      const cor = statusCor(m.status);
                      // ao visualizar uma quinzena, escurece o que não é dela
                      const dim = periodoDestaque ? m.periodo_id !== periodoDestaque : false;
                      const fopBase = apresentar ? 0.55 : 0.35; // mais forte na apresentação
                      const fop = dim ? 0.08 : fopBase;
                      const sop = dim ? 0.12 : 1;
                      if (m.tipo === 'area') {
                        return (
                          <polygon
                            key={m.id}
                            points={pointsStr(pts)}
                            fill={cor}
                            fillOpacity={fop}
                            stroke={cor}
                            strokeOpacity={sop}
                            strokeWidth={sw(apresentar ? 1.4 : 0.8)}
                            vectorEffect="non-scaling-stroke"
                          />
                        );
                      }
                      return (
                        <polyline
                          key={m.id}
                          points={pointsStr(pts)}
                          fill="none"
                          stroke={cor}
                          strokeOpacity={sop}
                          strokeWidth={sw(apresentar ? 2.2 : 1)}
                          vectorEffect="non-scaling-stroke"
                        />
                      );
                    })}

                    {/* destaque do traço selecionado (branco, forte) e do que está sob o cursor (branco, leve) */}
                    {([['sel', selId], ['hov', hoverMedId]] as const).map(([k, id]) => {
                      if (!id) return null;
                      if (k === 'hov' && id === selId) return null; // não duplica
                      const m = medicoes.find(x => x.id === id);
                      if (!m || !statusVisivelDe(m.status)) return null;
                      const pts = (m.pontos || []).map(dxfParaPct);
                      if (pts.length < 2) return null;
                      const forte = k === 'sel';
                      const common = {
                        points: pointsStr(pts),
                        fill: 'none' as const,
                        stroke: '#ffffff',
                        strokeOpacity: forte ? 0.95 : 0.6,
                        strokeLinejoin: 'round' as const,
                        strokeLinecap: 'round' as const,
                        vectorEffect: 'non-scaling-stroke' as const,
                      };
                      return m.tipo === 'area' ? (
                        <polygon key={`hl-${k}`} {...common} strokeWidth={sw(forte ? 2.8 : 1.8)} />
                      ) : (
                        <polyline key={`hl-${k}`} {...common} strokeWidth={sw(forte ? 3.4 : 2.2)} />
                      );
                    })}

                    {/* linhas auxiliares (apoio p/ preencher) — laranja tracejado */}
                    {auxSegs.map((seg, i) =>
                      seg.length >= 2 ? (
                        <polyline
                          key={`aux-${i}`}
                          points={pointsStr(seg)}
                          fill="none"
                          stroke="#f59e0b"
                          strokeWidth={sw(0.9)}
                          strokeDasharray={`${sw(1.2)} ${sw(0.8)}`}
                          vectorEffect="non-scaling-stroke"
                        />
                      ) : null,
                    )}
                    {auxDraft.length >= 2 && (
                      <polyline
                        points={pointsStr(auxDraft)}
                        fill="none"
                        stroke="#fbbf24"
                        strokeWidth={sw(0.9)}
                        strokeDasharray={`${sw(1.2)} ${sw(0.8)}`}
                        vectorEffect="non-scaling-stroke"
                      />
                    )}
                    {tool === 'aux' && auxDraft.length > 0 && (snapTarget ?? hoverPct) && (() => {
                      const last = auxDraft[auxDraft.length - 1];
                      // snap tem prioridade; ortho só quando o cursor está solto
                      const fim = snapTarget
                        ? snapTarget
                        : ortho
                          ? aplicarOrtho(last, hoverPct!)
                          : hoverPct!;
                      return (
                        <line
                          x1={last.x}
                          y1={last.y}
                          x2={fim.x}
                          y2={fim.y}
                          stroke="#fbbf24"
                          strokeWidth={sw(0.7)}
                          strokeDasharray={`${sw(0.7)} ${sw(0.7)}`}
                          vectorEffect="non-scaling-stroke"
                        />
                      );
                    })()}
                    {auxDraft.map((p, i) => (
                      <rect
                        key={`auxp-${i}`}
                        x={p.x - ptRadius}
                        y={p.y - ptRadius}
                        width={ptRadius * 2}
                        height={ptRadius * 2}
                        fill="#fbbf24"
                        vectorEffect="non-scaling-stroke"
                      />
                    ))}

                    {/* SELECIONAR LINHA: destaca a linha do projeto sob o cursor */}
                    {tool === 'linha' && hoverLinha && hoverLinha.length >= 2 && (
                      <polyline
                        points={pointsStr(hoverLinha)}
                        fill="none"
                        stroke={statusCor(statusSel)}
                        strokeWidth={sw(3)}
                        strokeOpacity={0.9}
                        strokeLinejoin="round"
                        vectorEffect="non-scaling-stroke"
                      />
                    )}

                    {/* traço em andamento */}
                    {/* prévia da área (aparece quando há 3+ pontos — mostra o que vai pintar ao fechar) */}
                    {pontos.length >= 3 && (
                      <polygon
                        points={pointsStr(pontos)}
                        fill={statusCor(statusSel)}
                        fillOpacity={0.25}
                        stroke="none"
                      />
                    )}
                    {pontos.length > 0 && (
                      <polyline
                        points={pointsStr(pontos)}
                        fill="none"
                        stroke={statusCor(statusSel)}
                        strokeWidth={sw(1)}
                        strokeDasharray={`${sw(0.9)} ${sw(0.9)}`}
                        vectorEffect="non-scaling-stroke"
                      />
                    )}
                    {/* linha-guia do último ponto até o cursor (com snap) */}
                    {pontos.length > 0 && (snapTarget ?? hoverPct) && (
                      <line
                        x1={pontos[pontos.length - 1].x}
                        y1={pontos[pontos.length - 1].y}
                        x2={(snapTarget ?? hoverPct)!.x}
                        y2={(snapTarget ?? hoverPct)!.y}
                        stroke={statusCor(statusSel)}
                        strokeWidth={sw(0.8)}
                        strokeDasharray={`${sw(0.7)} ${sw(0.7)}`}
                        vectorEffect="non-scaling-stroke"
                      />
                    )}
                    {/* marcador de snap (quadrado verde, igual AutoCAD) */}
                    {snapTarget && (
                      <rect
                        x={snapTarget.x - ptRadius * 2.2}
                        y={snapTarget.y - ptRadius * 2.2}
                        width={ptRadius * 4.4}
                        height={ptRadius * 4.4}
                        fill="#22c55e"
                        fillOpacity={0.2}
                        stroke="#22c55e"
                        strokeWidth={sw(1.4)}
                        vectorEffect="non-scaling-stroke"
                      />
                    )}
                    {pontos.map((p, i) => (
                      <circle
                        key={i}
                        cx={p.x}
                        cy={p.y}
                        r={dragPtIdx === i ? ptRadius * 2.4 : ptRadius * 1.6}
                        fill={statusCor(statusSel)}
                        stroke="#ffffff"
                        strokeWidth={sw(0.8)}
                        vectorEffect="non-scaling-stroke"
                      />
                    ))}
                    {/* 1º ponto destacado como alvo pra fechar o contorno */}
                    {pontos.length >= 3 && (
                      <circle
                        cx={pontos[0].x}
                        cy={pontos[0].y}
                        r={ptRadius * 2.2}
                        fill="none"
                        stroke={statusCor(statusSel)}
                        strokeWidth={sw(0.8)}
                        vectorEffect="non-scaling-stroke"
                      />
                    )}
                  </svg>

                  {/* rótulo de metros ao lado do cursor, em tempo real (igual dynamic input do AutoCAD) */}
                  {pontos.length > 0 &&
                    (snapTarget ?? hoverPct) &&
                    (() => {
                      const c = (snapTarget ?? hoverPct)!;
                      const last = pontos[pontos.length - 1];
                      const len = medirDxf([pctParaDxf(last), pctParaDxf(c)], 'linha');
                      return (
                        <div
                          className="pointer-events-none absolute z-10 whitespace-nowrap rounded bg-black/75 px-1 py-px text-[10px] font-semibold leading-none text-white"
                          style={{
                            left: `${c.x}%`,
                            top: `${c.y}%`,
                            // contra-escala o zoom do container -> tamanho fixo na tela, colado no cursor
                            transform: `translate(10px, 8px) scale(${1 / Math.max(zoom, 0.05)})`,
                            transformOrigin: 'left top',
                          }}
                        >
                          {fmt(len)} m
                        </div>
                      );
                    })()}
                </div>
              )}
            </div>
          </div>
        </div>
        </>
      )}

      {/* medições quinzenais (histórico) */}
      {!apresentar && periodos.length > 0 && (
        <Card className="shrink-0">
          <CardContent className="p-2">
            <div className="mb-1 flex items-center justify-between">
              <p className="text-xs font-heading font-semibold">Medições quinzenais ({periodos.length})</p>
              {periodoDestaque && (
                <button className="text-[11px] text-accent underline" onClick={() => setPeriodoDestaque(null)}>
                  ver todas no mapa
                </button>
              )}
            </div>
            <ScrollArea className="h-24">
              <div className="space-y-1 pr-2">
                {periodos.map(p => {
                  const foco = periodoDestaque === p.id;
                  const q = metragemPorPeriodo[p.id] || 0;
                  return (
                    <div
                      key={p.id}
                      className={`flex items-center gap-2 rounded px-2 py-1 text-xs ${
                        foco ? 'bg-accent/15 ring-1 ring-accent' : 'hover:bg-muted/50'
                      }`}
                    >
                      <Badge variant={p.status === 'aberta' ? 'default' : 'secondary'} className="shrink-0">
                        {p.status === 'aberta' ? 'Aberta' : 'Fechada'}
                      </Badge>
                      <span className="w-28 font-medium">{p.competencia}</span>
                      <span className="w-20 font-semibold">{fmt(q)} {unidade}</span>
                      <Select
                        value={p.empreiteiro_id ?? EMP_NENHUM}
                        onValueChange={v => mudarEmpreiteiroPeriodo(p.id, v === EMP_NENHUM ? null : v)}
                      >
                        <SelectTrigger className="h-7 w-44 text-xs"><SelectValue placeholder="Empreiteiro" /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value={EMP_NENHUM}>Sem empreiteiro</SelectItem>
                          {empreiteirosObra.map(e => (
                            <SelectItem key={e.id} value={e.id}>{e.razao_social}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="ml-auto h-7 w-7"
                        onClick={() => setPeriodoDestaque(foco ? null : p.id)}
                        title="Ver só esta medição no mapa"
                      >
                        {foco ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      </Button>
                      {p.status === 'aberta' ? (
                        <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => fecharMedicao(p.id)} title="Fechar (travar) esta medição">
                          <Lock className="h-3.5 w-3.5" />
                        </Button>
                      ) : (
                        <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => reabrirMedicao(p.id)} title="Reabrir esta medição para editar">
                          <Unlock className="h-3.5 w-3.5" />
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 text-destructive"
                        onClick={() => excluirPeriodo(p)}
                        title="Excluir esta medição (os traços voltam p/ a medição inicial, não somem do mapa)"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  );
                })}
              </div>
            </ScrollArea>
          </CardContent>
        </Card>
      )}

      {/* lista de traços (escondida na apresentação) */}
      {!apresentar && medicoes.length > 0 && (
        <Card className="shrink-0">
          <CardContent className="p-2">
            <p className="mb-1 text-xs font-heading font-semibold">
              Traços deste sistema ({medicoes.length})
            </p>
            <ScrollArea className="h-24">
              <div className="space-y-1 pr-2">
                {medicoes.map((m, idx) => {
                  const sel = m.id === selId;
                  const travado = tracoTravado(m);
                  return (
                  <div
                    key={m.id}
                    ref={sel ? selRowRef : undefined}
                    onClick={() => setSelId(m.id)}
                    className={`flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-xs ${
                      sel ? 'bg-accent/15 ring-1 ring-accent' : 'hover:bg-muted/50'
                    }`}
                  >
                    <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: statusCor(m.status) }} />
                    <span className={`w-6 ${sel ? 'font-bold text-accent' : 'text-muted-foreground'}`}>#{idx + 1}</span>
                    <span className="w-24 font-semibold">
                      {fmt(Number(m.comprimento) || 0)} {m.tipo === 'area' ? 'm²' : 'm'}
                    </span>
                    {travado && (
                      <Lock className="h-3 w-3 shrink-0 text-muted-foreground" aria-label="Medição fechada (pede confirmação para editar)" />
                    )}
                    <Select value={m.status} onValueChange={v => mudarStatus(m.id, v as MedicaoStatus)}>
                      <SelectTrigger className="h-7 w-44 text-xs">
                        <SelectValue placeholder={statusNome(m.status)} />
                      </SelectTrigger>
                      <SelectContent>
                        {STATUS_MARCAR.map(s => (
                          <SelectItem key={s.id} value={s.id} className="text-xs">
                            {s.nome}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="ml-auto h-7 w-7 text-destructive"
                      onClick={e => { e.stopPropagation(); excluir(m.id); }}
                      title={travado ? 'Excluir traço (medição fechada — pede confirmação)' : 'Excluir traço'}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                  );
                })}
              </div>
            </ScrollArea>
          </CardContent>
        </Card>
      )}

      {/* relatório de medições (por quinzena e empreiteiro) */}
      <Dialog open={relatorioAberto} onOpenChange={setRelatorioAberto}>
        <DialogContent className="max-h-[85vh] max-w-3xl overflow-auto">
          <DialogHeader>
            <DialogTitle>Relatório de medições</DialogTitle>
            <DialogDescription>
              {obras.find(o => o.id === obraId)?.nome} — por quinzena e empreiteiro. Metragem feita (exclui "não será feito assim").
            </DialogDescription>
          </DialogHeader>
          {!relatorioRaw ? (
            <div className="flex items-center justify-center py-10">
              <Loader2 className="h-6 w-6 animate-spin text-accent" />
            </div>
          ) : relatorioServicos.every(s => s.linhas.length === 0) ? (
            <p className="py-8 text-center text-sm text-muted-foreground">Nenhuma medição lançada nesta obra.</p>
          ) : (
            <div className="space-y-5">
              {relatorioServicos.filter(s => s.linhas.length > 0).map(s => (
                <div key={s.sistema}>
                  <div className="mb-1 flex items-baseline justify-between">
                    <h3 className="text-sm font-heading font-semibold">{s.sistema}</h3>
                    <span className="text-xs text-muted-foreground">
                      Acumulado: <strong>{fmt(s.totalAcumulado)} {s.unidade}</strong>
                    </span>
                  </div>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Medição</TableHead>
                        <TableHead>Situação</TableHead>
                        <TableHead>Empreiteiro</TableHead>
                        <TableHead className="text-right">Na quinzena</TableHead>
                        <TableHead className="text-right">Acumulado</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {s.linhas.map((l, i) => (
                        <TableRow key={i}>
                          <TableCell className="font-medium">{l.competencia}</TableCell>
                          <TableCell>{l.periodo}</TableCell>
                          <TableCell>{l.empreiteiro}</TableCell>
                          <TableCell className="text-right">{fmt(l.quinzena)} {s.unidade}</TableCell>
                          <TableCell className="text-right">{fmt(l.acumulado)} {s.unidade}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              ))}
            </div>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setRelatorioAberto(false)}>Fechar</Button>
            <Button
              disabled={!relatorioRaw || relatorioServicos.every(s => s.linhas.length === 0)}
              onClick={() =>
                exportMedicaoPdf({
                  obraNome: obras.find(o => o.id === obraId)?.nome ?? 'Obra',
                  geradoEm: new Date().toLocaleString('pt-BR'),
                  autor: '',
                  servicos: relatorioServicos,
                })
              }
            >
              <FileText className="mr-1 h-4 w-4" /> Exportar PDF
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
