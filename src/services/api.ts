import { supabase } from '@/integrations/supabase/client';
import { paverDb } from '@/integrations/supabase/paver';

/**
 * Busca TODAS as linhas de uma tabela paginando de 1000 em 1000.
 * ⚠️ O PostgREST/Supabase corta em 1000 linhas por consulta por padrão. Sem paginar,
 * ao passar de 1000 os registros mais novos somem SILENCIOSAMENTE (quebrou a produção
 * do diário em set/out quando paver_diario_atividades passou de 1000). Use SEMPRE que
 * precisar de "todos" de uma tabela que pode crescer.
 */
async function fetchAllPaged<T = any>(table: string, refine?: (q: any) => any): Promise<T[]> {
  const PAGE = 1000;
  const all: T[] = [];
  for (let from = 0; ; from += PAGE) {
    let q: any = paverDb.from(table as any).select('*');
    if (refine) q = refine(q);
    q = q.order('id', { ascending: true }).range(from, from + PAGE - 1);
    const { data, error } = await q;
    if (error) throw error;
    const batch = (data || []) as T[];
    all.push(...batch);
    if (batch.length < PAGE) break;
  }
  return all;
}

export interface Obra {
  id: string;
  nome: string;
  endereco?: string;
  cidade?: string;
  estado?: string;
  status: 'em_andamento' | 'concluida' | 'pausada' | 'cancelada';
  data_inicio?: string;
  data_previsao?: string;
  responsavel_id?: string;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface EapItem {
  id: string;
  obra_id: string;
  parent_id?: string;
  codigo?: string;
  descricao: string;
  pacote?: string;
  lote?: string;
  classificacao_adicional?: string;
  tipo: 'agrupador' | 'item';
  unidade?: string;
  quantidade?: number;
  predecessoras?: string[];
  sucessoras?: string[];
  avanco_base?: number;
  avanco_previsto?: number;
  avanco_realizado?: number;
  /** Soma de quantidade_dia dos diários (quantidade executada), calculada ao vivo. */
  executado?: number;
  ordem?: number;
  data_inicio_prevista?: string;
  data_fim_prevista?: string;
  data_inicio_real?: string;
  data_fim_real?: string;
  tag_id?: string | null;
  created_at: string;
}

export interface DiarioObra {
  id: string;
  obra_id: string;
  data: string;
  clima: string;
  clima_manha: string;
  clima_tarde: string;
  temperatura_min?: number;
  temperatura_max?: number;
  mao_de_obra: string;
  atividades: string;
  observacoes?: string;
  fotos?: string[];
  created_by: string;
  created_at: string;
}

// === OBRAS ===
export async function fetchObras() {
  const { data, error } = await paverDb
    .from('paver_obras')
    .select('*')
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data as Obra[];
}

// === AVANÇO PONDERADO PELO CUSTO (tela nova, read-only) ===
export interface AvancoCustoItem {
  eap_item_id: string;
  codigo: string | null;
  descricao: string | null;
  lote: string | null;
  pacote: string | null;
  unidade: string | null;
  quantidade: number | null;
  custo_orcado: number | null;   // preço orçado do item (do orçamento Sienge, já no banco)
  avanco_pct: number | null;     // último avanço lançado no diário (0–100)
}

/** Itens COM tag da obra, com custo orçado + avanço atual. Base do % ponderado pelo custo. */
export async function fetchAvancoCusto(obraId: string): Promise<AvancoCustoItem[]> {
  const { data, error } = await (supabase as any)
    .schema('paver')
    .rpc('paver_avanco_custo', { p_obra: obraId });
  if (error) throw error;
  return (data || []) as AvancoCustoItem[];
}

export async function fetchObra(id: string) {
  const { data, error } = await paverDb
    .from('paver_obras')
    .select('*')
    .eq('id', id)
    .maybeSingle();
  if (error) throw error;
  return data as Obra | null;
}

export async function createObra(obra: Omit<Obra, 'id' | 'created_at' | 'updated_at'>) {
  const { data, error } = await paverDb
    .from('paver_obras')
    .insert(obra)
    .select()
    .single();
  if (error) throw error;
  return data as Obra;
}

export async function updateObra(id: string, updates: Partial<Obra>) {
  const { data, error } = await paverDb
    .from('paver_obras')
    .update({ ...updates, updated_at: new Date().toISOString() })
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data as Obra;
}

export async function deleteObra(id: string) {
  const { error } = await paverDb.from('paver_obras').delete().eq('id', id);
  if (error) throw error;
}

// === EAP ===

async function enrichWithComputedAvanco(items: EapItem[], obraId?: string): Promise<EapItem[]> {
  const itemsOnly = items.filter(i => i.tipo === 'item');
  if (itemsOnly.length === 0) return items;

  const { data: sums } = await supabase.rpc('get_eap_avanco_sums', {
    p_obra_id: obraId ?? null,
  });

  const sumMap = new Map<string, number>();
  for (const row of (sums || [])) {
    sumMap.set(row.eap_item_id, Number(row.sum_quantidade_dia) || 0);
  }

  return items.map(item => {
    if (item.tipo !== 'item') return item;
    const totalQtd = item.quantidade || 0;
    const sumQtdDia = sumMap.get(item.id) || 0;
    const avanco = totalQtd > 0
      ? Math.min(100, Math.round((sumQtdDia / totalQtd) * 10000) / 100)
      : 0;
    return { ...item, avanco_realizado: avanco, executado: sumQtdDia };
  });
}

export async function fetchEapItems(obraId: string) {
  const { data, error } = await paverDb
    .from('paver_eap_items')
    .select('*')
    .eq('obra_id', obraId)
    .order('ordem', { ascending: true });
  if (error) throw error;
  return enrichWithComputedAvanco(data as EapItem[], obraId);
}

export async function fetchAllEapItems() {
  // Pagina (983 itens hoje, perto do corte de 1000) — ver fetchAllPaged.
  const data = await fetchAllPaged<EapItem>('paver_eap_items', (q) => q.eq('tipo', 'item'));
  return enrichWithComputedAvanco(data as EapItem[]);
}

export async function insertEapItems(items: Omit<EapItem, 'id' | 'created_at'>[]) {
  const { data, error } = await paverDb
    .from('paver_eap_items')
    .insert(items)
    .select();
  if (error) throw error;
  return data as EapItem[];
}

export async function deleteEapItemsByObra(obraId: string) {
  const { error } = await paverDb.from('paver_eap_items').delete().eq('obra_id', obraId);
  if (error) throw error;
}

// === DIÁRIO DE OBRA ===
export async function fetchDiarios(obraId: string) {
  const { data, error } = await paverDb
    .from('paver_diarios')
    .select('*')
    .eq('obra_id', obraId)
    .order('data', { ascending: false });
  if (error) throw error;
  return data as DiarioObra[];
}

export async function fetchAllDiarios() {
  const { data, error } = await paverDb
    .from('paver_diarios')
    .select('*')
    .order('data', { ascending: false });
  if (error) throw error;
  return data as DiarioObra[];
}

export async function fetchDiariosThisMonth() {
  const now = new Date();
  const firstDay = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().split('T')[0];
  const { data, error } = await paverDb
    .from('paver_diarios')
    .select('*')
    .gte('data', firstDay);
  if (error) throw error;
  return data as DiarioObra[];
}

export async function createDiario(diario: Omit<DiarioObra, 'id' | 'created_at'>) {
  const { data, error } = await paverDb
    .from('paver_diarios')
    .insert(diario)
    .select()
    .single();
  if (error) throw error;
  return data as DiarioObra;
}

export async function updateDiario(id: string, updates: Partial<DiarioObra>) {
  const { data, error } = await paverDb
    .from('paver_diarios')
    .update(updates)
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data as DiarioObra;
}

export async function deleteDiario(id: string) {
  // 1. Get all atividades for this diário before deleting
  const { data: atividades } = await paverDb
    .from('paver_diario_atividades')
    .select('eap_item_id')
    .eq('diario_id', id);

  const affectedItemIds = [...new Set((atividades || []).map((a: any) => a.eap_item_id))];

  // 2. Delete the diário (cascades to paver_diario_atividades)
  const { error } = await paverDb.from('paver_diarios').delete().eq('id', id);
  if (error) throw error;

  // 3. Update data_inicio_real / data_fim_real for affected items (avanco_realizado is computed dynamically)
  for (const itemId of affectedItemIds) {
    const { data: eapItem } = await paverDb
      .from('paver_eap_items')
      .select('quantidade')
      .eq('id', itemId)
      .single();

    const { data: remaining } = await paverDb
      .from('paver_diario_atividades')
      .select('quantidade_dia')
      .eq('eap_item_id', itemId);

    const totalQtd = eapItem?.quantidade || 0;
    const sumQtdDia = (remaining || []).reduce((sum: number, r: any) => sum + (r.quantidade_dia || 0), 0);
    const newAvanco = totalQtd > 0
      ? Math.min(100, Math.round((sumQtdDia / totalQtd) * 10000) / 100)
      : 0;

    const updateFields: Record<string, any> = {};

    if (sumQtdDia === 0) {
      updateFields.data_inicio_real = null;
      updateFields.data_fim_real = null;
    } else if (newAvanco < 100) {
      updateFields.data_fim_real = null;
    }

    if (Object.keys(updateFields).length > 0) {
      await paverDb.from('paver_eap_items').update(updateFields).eq('id', itemId);
    }
  }
}

// === PROFILES & ROLES (admin) ===
export interface UserWithRole {
  id: string;
  full_name?: string;
  email?: string;
  roles: string[];
  ativo: boolean;
}

export async function fetchAllUsers(): Promise<UserWithRole[]> {
  const { data: profiles, error: pErr } = await paverDb
    .from('paver_profiles')
    .select('id, full_name, ativo');
  if (pErr) throw pErr;

  const { data: roles, error: rErr } = await paverDb
    .from('paver_user_roles')
    .select('user_id, role');
  if (rErr) throw rErr;

  const userIds = (profiles || []).map((p: any) => p.id);
  let emailMap: Record<string, string> = {};
  if (userIds.length > 0) {
    const { data: emailData } = await supabase.rpc('get_user_emails', { user_ids: userIds });
    if (emailData) {
      emailMap = Object.fromEntries((emailData as any[]).map(e => [e.id, e.email]));
    }
  }

  return (profiles || []).map((p: any) => ({
    id: p.id,
    full_name: p.full_name,
    email: emailMap[p.id] || '',
    ativo: p.ativo ?? true,
    roles: (roles || []).filter((r: any) => r.user_id === p.id).map((r: any) => r.role),
  }));
}

export async function toggleUserAtivo(userId: string, ativo: boolean) {
  const { error } = await paverDb
    .from('paver_profiles')
    .update({ ativo } as any)
    .eq('id', userId);
  if (error) throw error;
}

export async function updateProfileName(userId: string, name: string) {
  const { error } = await paverDb
    .from('paver_profiles')
    .update({ full_name: name } as any)
    .eq('id', userId);
  if (error) throw error;
}

export async function assignRole(userId: string, role: string) {
  const { error } = await paverDb
    .from('paver_user_roles')
    .insert({ user_id: userId, role: role as any });
  if (error) throw error;
}

// Libera o acesso de uma conta auth.users JÁ existente (ex.: quem entrou via Google).
// Resolve e-mail -> id no servidor, cria o perfil no Paver e atribui a role.
export async function authorizeUserByEmail(email: string, role: string) {
  const { data, error } = await supabase.rpc('paver_authorize_user' as any, {
    p_email: email,
    p_role: role,
  } as any);
  if (error) throw error;
  return data;
}

// === SOLICITAÇÕES DE ACESSO ===
export interface AccessRequest {
  id: string;
  user_id: string;
  email?: string;
  full_name?: string;
  status: string;
  requested_at: string;
}

// Registra automaticamente o pedido de acesso do usuário logado sem role (idempotente).
export async function registrarSolicitacaoAcesso() {
  const { error } = await supabase.rpc('paver_registrar_solicitacao_acesso' as any);
  if (error) throw error;
}

export async function fetchSolicitacoesPendentes(): Promise<AccessRequest[]> {
  const { data, error } = await paverDb
    .from('paver_solicitacao_acesso' as any)
    .select('id, user_id, email, full_name, status, requested_at')
    .eq('status', 'pending')
    .order('requested_at', { ascending: true });
  if (error) throw error;
  return (data as unknown as AccessRequest[]) ?? [];
}

export async function aprovarSolicitacao(id: string, role: string) {
  const { error } = await supabase.rpc('paver_aprovar_solicitacao' as any, { p_id: id, p_role: role } as any);
  if (error) throw error;
}

export async function recusarSolicitacao(id: string) {
  const { error } = await supabase.rpc('paver_recusar_solicitacao' as any, { p_id: id } as any);
  if (error) throw error;
}

export async function removeRole(userId: string, role: string) {
  const { error } = await paverDb
    .from('paver_user_roles')
    .delete()
    .eq('user_id', userId)
    .eq('role', role as any);
  if (error) throw error;
}

// === RELATÓRIO FOTOGRÁFICO ===
export interface PlantaObra {
  id: string;
  obra_id: string;
  nome: string;
  imagem_url: string;
  created_at: string;
}

export interface FotoLocalizada {
  id: string;
  planta_id: string;
  obra_id: string;
  foto_url: string;
  descricao?: string;
  pos_x: number;
  pos_y: number;
  pacote?: string;
  tipo_servico?: string;
  diario_id?: string;
  created_by: string;
  created_at: string;
}

export async function fetchPlantas(obraId: string) {
  const { data, error } = await paverDb
    .from('paver_plantas')
    .select('*')
    .eq('obra_id', obraId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data as PlantaObra[];
}

export async function createPlanta(planta: Omit<PlantaObra, 'id' | 'created_at'>) {
  const { data, error } = await paverDb
    .from('paver_plantas')
    .insert(planta)
    .select()
    .single();
  if (error) throw error;
  return data as PlantaObra;
}

export async function deletePlanta(id: string) {
  const { error } = await paverDb.from('paver_plantas').delete().eq('id', id);
  if (error) throw error;
}

export async function fetchFotosLocalizadas(plantaId: string) {
  const { data, error } = await paverDb
    .from('paver_fotos_localizadas')
    .select('*')
    .eq('planta_id', plantaId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data as FotoLocalizada[];
}

export async function fetchAllFotosLocalizadas() {
  const { data, error } = await paverDb
    .from('paver_fotos_localizadas')
    .select('*')
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data as FotoLocalizada[];
}

export async function createFotoLocalizada(foto: Omit<FotoLocalizada, 'id' | 'created_at'>) {
  const { data, error } = await paverDb
    .from('paver_fotos_localizadas')
    .insert(foto)
    .select()
    .single();
  if (error) throw error;
  return data as FotoLocalizada;
}

export async function deleteFotoLocalizada(id: string) {
  const { error } = await paverDb.from('paver_fotos_localizadas').delete().eq('id', id);
  if (error) throw error;
}

// ======================= Medições visuais (as-built por sistema) =======================
export type MedicaoSistema = 'agua' | 'cloacal' | 'pluvial' | 'meio_fio' | 'pavimentacao';
export type MedicaoStatus =
  | 'feito_pago'
  | 'feito_medir'
  | 'pendente'
  | 'nao_fazer'
  | 'feito_diferente';
export interface MedicaoPonto { x: number; y: number; }
export interface Medicao {
  id: string;
  obra_id: string;
  planta_id: string | null;
  sistema: MedicaoSistema;
  status: MedicaoStatus;
  tipo: 'linha' | 'area';
  pontos: MedicaoPonto[];
  comprimento: number | null;
  descricao?: string | null;
  periodo_id?: string | null;      // a qual medição quinzenal este traço pertence (null = inicial)
  empreiteiro_id?: string | null;  // quem executou este trecho (override do empreiteiro do período)
  deleted_at?: string | null;      // soft delete: se preenchido, está escondido (recuperável)
  created_by?: string | null;
  created_at: string;
}

export async function fetchMedicoes(obraId: string, sistema?: MedicaoSistema) {
  // só os visíveis: deleted_at = null (soft delete, ver deleteMedicao)
  let q = paverDb.from('paver_medicoes' as any).select('*').eq('obra_id', obraId).is('deleted_at', null);
  if (sistema) q = q.eq('sistema', sistema);
  const { data, error } = await q.order('created_at', { ascending: true });
  if (error) throw error;
  return data as unknown as Medicao[];
}

export async function createMedicao(m: Omit<Medicao, 'id' | 'created_at'>) {
  const { data, error } = await paverDb.from('paver_medicoes' as any).insert(m as any).select().single();
  if (error) throw error;
  return data as unknown as Medicao;
}

export async function updateMedicaoStatus(id: string, status: MedicaoStatus) {
  const { error } = await paverDb.from('paver_medicoes' as any).update({ status } as any).eq('id', id);
  if (error) throw error;
}

/**
 * SOFT DELETE: não apaga do banco — marca `deleted_at` e some da tela. Fica guardado
 * p/ recuperação (restoreMedicao / SQL) caso alguém exclua algo que não devia.
 */
export async function deleteMedicao(id: string) {
  const { error } = await paverDb
    .from('paver_medicoes' as any)
    .update({ deleted_at: new Date().toISOString() } as any)
    .eq('id', id);
  if (error) throw error;
}

/** Restaura um traço excluído (desfaz o soft delete). */
export async function restoreMedicao(id: string) {
  const { error } = await paverDb
    .from('paver_medicoes' as any)
    .update({ deleted_at: null } as any)
    .eq('id', id);
  if (error) throw error;
}

export async function updateMedicaoEmpreiteiro(id: string, empreiteiro_id: string | null) {
  const { error } = await paverDb.from('paver_medicoes' as any)
    .update({ empreiteiro_id } as any).eq('id', id);
  if (error) throw error;
}

// ======================= Medições quinzenais (período = "a medição") =======================
// Uma medição por obra+serviço por quinzena; soma à anterior; a anterior trava ao abrir a nova.
export interface MedicaoPeriodo {
  id: string;
  obra_id: string;
  sistema: MedicaoSistema;
  competencia: string;       // rótulo humano, ex. "16–31/12/2026"
  data_inicio: string;       // 'YYYY-MM-DD'
  data_fim: string;          // 'YYYY-MM-DD'
  status: 'aberta' | 'fechada';
  empreiteiro_id: string | null;
  created_by: string | null;
  created_at: string;
  closed_at: string | null;
  closed_by: string | null;
  deleted_at?: string | null; // soft delete
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Quinzena vigente (dia 1–15 = 1ª; 16–fim = 2ª), igual ao Controle de SST. */
export function quinzenaDe(d: Date = new Date()): { competencia: string; data_inicio: string; data_fim: string } {
  const ano = d.getFullYear();
  const mes = d.getMonth(); // 0-based
  const dia = d.getDate();
  const primeira = dia <= 15;
  const diaIni = primeira ? 1 : 16;
  const diaFim = primeira ? 15 : new Date(ano, mes + 1, 0).getDate();
  const mm = pad2(mes + 1);
  return {
    competencia: `${pad2(diaIni)}–${pad2(diaFim)}/${mm}/${ano}`,
    data_inicio: `${ano}-${mm}-${pad2(diaIni)}`,
    data_fim: `${ano}-${mm}-${pad2(diaFim)}`,
  };
}

export async function fetchPeriodos(obraId: string, sistema?: MedicaoSistema) {
  let q = paverDb.from('paver_medicao_periodos' as any).select('*').eq('obra_id', obraId).is('deleted_at', null);
  if (sistema) q = q.eq('sistema', sistema);
  const { data, error } = await q.order('created_at', { ascending: false });
  if (error) throw error;
  return data as unknown as MedicaoPeriodo[];
}

export async function fetchPeriodoAberto(obraId: string, sistema: MedicaoSistema) {
  const { data, error } = await paverDb
    .from('paver_medicao_periodos' as any)
    .select('*')
    .eq('obra_id', obraId)
    .eq('sistema', sistema)
    .eq('status', 'aberta')
    .is('deleted_at', null)
    .maybeSingle();
  if (error) throw error;
  return (data as unknown as MedicaoPeriodo) || null;
}

/** Abre uma nova medição na quinzena vigente; fecha (trava) a anterior do mesmo obra+serviço. */
export async function criarNovaMedicao(args: {
  obra_id: string;
  sistema: MedicaoSistema;
  created_by: string | null;
  empreiteiro_id?: string | null;
}): Promise<MedicaoPeriodo> {
  const aberta = await fetchPeriodoAberto(args.obra_id, args.sistema);
  if (aberta) await fecharPeriodo(aberta.id, args.created_by);
  const q = quinzenaDe();
  const { data, error } = await paverDb
    .from('paver_medicao_periodos' as any)
    .insert({
      obra_id: args.obra_id,
      sistema: args.sistema,
      competencia: q.competencia,
      data_inicio: q.data_inicio,
      data_fim: q.data_fim,
      status: 'aberta',
      empreiteiro_id: args.empreiteiro_id ?? null,
      created_by: args.created_by,
    } as any)
    .select()
    .single();
  if (error) throw error;
  return data as unknown as MedicaoPeriodo;
}

export async function fecharPeriodo(id: string, closed_by: string | null) {
  const { error } = await paverDb
    .from('paver_medicao_periodos' as any)
    .update({ status: 'fechada', closed_at: new Date().toISOString(), closed_by } as any)
    .eq('id', id);
  if (error) throw error;
}

/** Reabre uma medição fechada. Falha se já houver outra aberta no mesmo obra+serviço (índice único). */
export async function reabrirPeriodo(id: string) {
  const { error } = await paverDb
    .from('paver_medicao_periodos' as any)
    .update({ status: 'aberta', closed_at: null, closed_by: null } as any)
    .eq('id', id);
  if (error) throw error;
}

export async function updatePeriodoEmpreiteiro(id: string, empreiteiro_id: string | null) {
  const { error } = await paverDb
    .from('paver_medicao_periodos' as any)
    .update({ empreiteiro_id } as any)
    .eq('id', id);
  if (error) throw error;
}

/**
 * SOFT DELETE da medição (período): some da lista mas fica no banco (recuperável).
 * Os traços mantêm o vínculo (periodo_id) e seguem no mapa/acumulado; se o período
 * for restaurado, eles reaparecem na medição certinha.
 */
export async function deletePeriodo(id: string) {
  const { error } = await paverDb
    .from('paver_medicao_periodos' as any)
    .update({ deleted_at: new Date().toISOString() } as any)
    .eq('id', id);
  if (error) throw error;
}

// DXF limpo por obra+sistema (mapa de medição). Fallback: planta geral da obra.
export interface MedicaoPlanta {
  id: string;
  obra_id: string;
  sistema: MedicaoSistema;
  nome: string | null;
  imagem_url: string;
  created_at: string;
}

export async function fetchMedicaoPlantas(obraId: string) {
  const { data, error } = await paverDb
    .from('paver_medicao_plantas' as any)
    .select('*')
    .eq('obra_id', obraId);
  if (error) throw error;
  return data as unknown as MedicaoPlanta[];
}

export async function upsertMedicaoPlanta(p: {
  obra_id: string;
  sistema: MedicaoSistema;
  nome: string | null;
  imagem_url: string;
  created_by: string | null;
}) {
  const { error } = await paverDb
    .from('paver_medicao_plantas' as any)
    .upsert(p as any, { onConflict: 'obra_id,sistema' });
  if (error) throw error;
}

export async function uploadFile(bucket: string, path: string, file: File) {
  const { data, error } = await supabase.storage.from(bucket).upload(path, file, {
    cacheControl: '3600',
    upsert: false,
  });
  if (error) throw error;
  const { data: urlData } = supabase.storage.from(bucket).getPublicUrl(data.path);
  return urlData.publicUrl;
}

// === Empreiteiros / Empregados (cadastro) ===
// Bucket PRIVADO: guardamos o path e exibimos via URL assinada (getSignedUrl).
export const EMPREITEIROS_BUCKET = 'paver-empreiteiros';

/** Sobe para um bucket privado e retorna o PATH (não a URL pública). */
export async function uploadPrivateFile(bucket: string, path: string, file: File) {
  const { data, error } = await supabase.storage.from(bucket).upload(path, file, {
    cacheControl: '3600',
    upsert: true,
  });
  if (error) throw error;
  return data.path;
}

/** Gera uma URL temporária (assinada) para exibir/baixar um arquivo privado. */
export async function getSignedUrl(bucket: string, path: string, expiresIn = 300) {
  const { data, error } = await supabase.storage.from(bucket).createSignedUrl(path, expiresIn);
  if (error) throw error;
  return data.signedUrl;
}

export async function removeStorageFile(bucket: string, path: string) {
  const { error } = await supabase.storage.from(bucket).remove([path]);
  if (error) throw error;
}

export interface Empreiteiro {
  id: string;
  razao_social: string;
  cnpj?: string | null;
  contrato_path?: string | null;
  contrato_nome?: string | null;
  ativo: boolean;
  created_by: string;
  created_at: string;
}

export interface Empregado {
  id: string;
  empreiteiro_id: string | null; // null = diarista (sem empreiteiro/CNPJ)
  nome_completo: string;
  cpf?: string | null;
  rg?: string | null;
  telefone?: string | null;
  foto_path?: string | null;
  documento_path?: string | null;
  ativo: boolean;
  is_mei?: boolean; // funcionário MEI (ajusta os documentos SST exigidos)
  created_by: string;
  created_at: string;
}

export async function fetchEmpreiteiros() {
  const { data, error } = await paverDb
    .from('paver_empreiteiros' as any)
    .select('*')
    .order('razao_social', { ascending: true });
  if (error) throw error;
  return (data || []) as unknown as Empreiteiro[];
}

export async function createEmpreiteiro(e: Omit<Empreiteiro, 'id' | 'created_at'>) {
  const { data, error } = await paverDb
    .from('paver_empreiteiros' as any)
    .insert(e as any)
    .select()
    .single();
  if (error) throw error;
  return data as unknown as Empreiteiro;
}

export async function updateEmpreiteiro(id: string, updates: Partial<Empreiteiro>) {
  const { data, error } = await paverDb
    .from('paver_empreiteiros' as any)
    .update(updates as any)
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data as unknown as Empreiteiro;
}

export async function deleteEmpreiteiro(id: string) {
  const { error } = await paverDb.from('paver_empreiteiros' as any).delete().eq('id', id);
  if (error) throw error;
}

export async function fetchAllEmpregados() {
  const { data, error } = await paverDb
    .from('paver_empregados' as any)
    .select('*')
    .order('nome_completo', { ascending: true });
  if (error) throw error;
  return (data || []) as unknown as Empregado[];
}

export async function createEmpregado(e: Omit<Empregado, 'id' | 'created_at'>) {
  const { data, error } = await paverDb
    .from('paver_empregados' as any)
    .insert(e as any)
    .select()
    .single();
  if (error) throw error;
  return data as unknown as Empregado;
}

export async function updateEmpregado(id: string, updates: Partial<Empregado>) {
  const { data, error } = await paverDb
    .from('paver_empregados' as any)
    .update(updates as any)
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data as unknown as Empregado;
}

export async function deleteEmpregado(id: string) {
  const { error } = await paverDb.from('paver_empregados' as any).delete().eq('id', id);
  if (error) throw error;
}

// Vínculo empregado ↔ diário (Fase 2)
export interface DiarioEmpregadoLink {
  empregado_id: string;
  paver_empregados: { nome_completo: string; empreiteiro_id: string | null; foto_path: string | null } | null;
}

export async function fetchDiarioEmpregados(diarioId: string) {
  const { data, error } = await paverDb
    .from('paver_diario_empregados' as any)
    .select('empregado_id, paver_empregados(nome_completo, empreiteiro_id, foto_path)')
    .eq('diario_id', diarioId);
  if (error) throw error;
  return (data || []) as unknown as DiarioEmpregadoLink[];
}

export async function insertDiarioEmpregados(diarioId: string, empregadoIds: string[]) {
  if (empregadoIds.length === 0) return;
  const { error } = await paverDb
    .from('paver_diario_empregados' as any)
    .insert(empregadoIds.map(id => ({ diario_id: diarioId, empregado_id: id })) as any);
  if (error) throw error;
}

// Arquivos (vários) por empreiteiro
export interface EmpreiteiroArquivo {
  id: string;
  empreiteiro_id: string;
  nome: string;
  path: string;
  created_by: string;
  created_at: string;
}

export async function fetchAllEmpreiteiroArquivos() {
  const { data, error } = await paverDb
    .from('paver_empreiteiro_arquivos' as any)
    .select('*')
    .order('created_at', { ascending: true });
  if (error) throw error;
  return (data || []) as unknown as EmpreiteiroArquivo[];
}

export async function addEmpreiteiroArquivo(a: Omit<EmpreiteiroArquivo, 'id' | 'created_at'>) {
  const { data, error } = await paverDb
    .from('paver_empreiteiro_arquivos' as any)
    .insert(a as any)
    .select()
    .single();
  if (error) throw error;
  return data as unknown as EmpreiteiroArquivo;
}

export async function deleteEmpreiteiroArquivo(id: string) {
  const { error } = await paverDb.from('paver_empreiteiro_arquivos' as any).delete().eq('id', id);
  if (error) throw error;
}

// Em quais obras cada empreiteiro aparece (many-to-many)
export async function fetchEmpreiteiroObras() {
  const { data, error } = await paverDb.from('paver_empreiteiro_obras' as any).select('*');
  if (error) throw error;
  return (data || []) as unknown as { empreiteiro_id: string; obra_id: string }[];
}

export async function setEmpreiteiroObras(empreiteiroId: string, obraIds: string[]) {
  const del = await paverDb.from('paver_empreiteiro_obras' as any).delete().eq('empreiteiro_id', empreiteiroId);
  if (del.error) throw del.error;
  if (obraIds.length > 0) {
    const { error } = await paverDb
      .from('paver_empreiteiro_obras' as any)
      .insert(obraIds.map(o => ({ empreiteiro_id: empreiteiroId, obra_id: o })) as any);
    if (error) throw error;
  }
}

// =====================================================================
// SST — controle de documentos de empreiteiros
// =====================================================================
export type SstEscopo = 'empresa' | 'pessoa';
export type SstFrequencia = 'fixo' | 'toda_medicao' | 'medicao_dia_1' | 'medicao_dia_16';
export type SstStatusValor = 'pendente' | 'aprovado' | 'nao_se_aplica';

export interface SstDocumento {
  id: string;
  nome: string;
  escopo: SstEscopo;
  frequencia: SstFrequencia;
  obrigatorio: boolean;
  dispensa_mei: boolean;
  exclusivo_mei: boolean;
  ordem: number;
  ativo: boolean;
  vigencia_inicio?: string | null; // 'YYYY-MM-DD' — exigido só a partir desta medição (null = desde sempre)
  created_by?: string | null;
  created_at: string;
}

export interface SstStatus {
  id: string;
  documento_id: string;
  empreiteiro_id: string | null;
  empregado_id: string | null;
  medicao: string | null; // 'YYYY-MM-DD' (dia 1 ou 16) — null em doc fixo
  status: SstStatusValor;
  arquivo_path: string | null;
  arquivo_nome: string | null;
  link_url: string | null;
  observacao: string | null;
  updated_by?: string | null;
  updated_at: string;
  created_at: string;
}

// ---------- Catálogo (tela SST → Configurações) ----------
export async function fetchSstDocumentos(incluirInativos = false) {
  let q: any = paverDb
    .from('paver_sst_documentos' as any)
    .select('*')
    .order('escopo', { ascending: true })
    .order('frequencia', { ascending: true })
    .order('ordem', { ascending: true });
  if (!incluirInativos) q = q.eq('ativo', true);
  const { data, error } = await q;
  if (error) throw error;
  return (data || []) as unknown as SstDocumento[];
}

export async function createSstDocumento(d: Omit<SstDocumento, 'id' | 'created_at'>) {
  const { data, error } = await paverDb
    .from('paver_sst_documentos' as any)
    .insert(d as any)
    .select()
    .single();
  if (error) throw error;
  return data as unknown as SstDocumento;
}

export async function updateSstDocumento(id: string, updates: Partial<SstDocumento>) {
  const { data, error } = await paverDb
    .from('paver_sst_documentos' as any)
    .update(updates as any)
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data as unknown as SstDocumento;
}

export async function deleteSstDocumento(id: string) {
  const { error } = await paverDb.from('paver_sst_documentos' as any).delete().eq('id', id);
  if (error) throw error;
}

// ---------- Status / entregas ----------
/** Status de uma empresa (docs de empresa + docs de pessoa dos seus funcionários, que gravam o empreiteiro_id). */
export async function fetchSstStatusDaEmpresa(empreiteiroId: string) {
  return fetchAllPaged<SstStatus>('paver_sst_status', (q) => q.eq('empreiteiro_id', empreiteiroId));
}

/** Status de várias empresas de uma vez (painel por obra). */
export async function fetchSstStatusDeEmpresas(empreiteiroIds: string[]) {
  if (empreiteiroIds.length === 0) return [];
  return fetchAllPaged<SstStatus>('paver_sst_status', (q) => q.in('empreiteiro_id', empreiteiroIds));
}

/** Conjunto dos documento_id que já têm histórico (≥1 linha de status). Usado p/ proteger a exclusão. */
export async function fetchSstDocumentosComHistorico(): Promise<Set<string>> {
  const rows = await fetchAllPaged<SstStatus>('paver_sst_status');
  return new Set(rows.map((r) => r.documento_id));
}

export interface SstStatusKey {
  documento_id: string;
  empreiteiro_id?: string | null;
  empregado_id?: string | null;
  medicao?: string | null;
}
export interface SstStatusChange {
  status?: SstStatusValor;
  arquivo_path?: string | null;
  arquivo_nome?: string | null;
  link_url?: string | null;
  observacao?: string | null;
}

/**
 * Cria ou atualiza a linha de status de um documento para uma entidade/medição.
 * Faz find-or-create (o índice único usa coalesce → não dá p/ usar upsert do PostgREST).
 */
export async function setSstStatus(key: SstStatusKey, changes: SstStatusChange, userId: string) {
  const empreiteiro_id = key.empreiteiro_id ?? null;
  const empregado_id = key.empregado_id ?? null;
  const medicao = key.medicao ?? null;

  let sel: any = paverDb.from('paver_sst_status' as any).select('id').eq('documento_id', key.documento_id);
  sel = empreiteiro_id ? sel.eq('empreiteiro_id', empreiteiro_id) : sel.is('empreiteiro_id', null);
  sel = empregado_id ? sel.eq('empregado_id', empregado_id) : sel.is('empregado_id', null);
  sel = medicao ? sel.eq('medicao', medicao) : sel.is('medicao', null);
  const { data: existing, error: selErr } = await sel.maybeSingle();
  if (selErr) throw selErr;

  if (existing) {
    const { data, error } = await paverDb
      .from('paver_sst_status' as any)
      .update({ ...changes, updated_by: userId, updated_at: new Date().toISOString() } as any)
      .eq('id', (existing as any).id)
      .select()
      .single();
    if (error) throw error;
    return data as unknown as SstStatus;
  }

  const { data, error } = await paverDb
    .from('paver_sst_status' as any)
    .insert({
      documento_id: key.documento_id,
      empreiteiro_id,
      empregado_id,
      medicao,
      status: changes.status ?? 'pendente',
      arquivo_path: changes.arquivo_path ?? null,
      arquivo_nome: changes.arquivo_nome ?? null,
      link_url: changes.link_url ?? null,
      observacao: changes.observacao ?? null,
      updated_by: userId,
    } as any)
    .select()
    .single();
  if (error) throw error;
  return data as unknown as SstStatus;
}

/** IDs dos funcionários que apareceram em diários da obra a partir de `desdeISO` (YYYY-MM-DD). */
export async function fetchEmpregadosQueTrabalharam(obraId: string, desdeISO: string, ateISO?: string): Promise<Set<string>> {
  const diarios = await fetchAllPaged<{ id: string }>('paver_diarios', (q) => {
    let qq = q.eq('obra_id', obraId).gte('data', desdeISO);
    if (ateISO) qq = qq.lte('data', ateISO);
    return qq;
  });
  const ids = diarios.map((d) => d.id);
  if (ids.length === 0) return new Set();
  const links = await fetchAllPaged<{ empregado_id: string }>('paver_diario_empregados', (q) =>
    q.in('diario_id', ids));
  return new Set(links.map((l) => l.empregado_id));
}

/** IDs dos funcionários que apareceram em QUALQUER diário (todas as obras) na janela [desdeISO, ateISO]. */
export async function fetchEmpregadosQueTrabalharamGeral(desdeISO: string, ateISO?: string): Promise<Set<string>> {
  const diarios = await fetchAllPaged<{ id: string }>('paver_diarios', (q) => {
    let qq = q.gte('data', desdeISO);
    if (ateISO) qq = qq.lte('data', ateISO);
    return qq;
  });
  const ids = diarios.map((d) => d.id);
  if (ids.length === 0) return new Set();
  const links = await fetchAllPaged<{ empregado_id: string }>('paver_diario_empregados', (q) =>
    q.in('diario_id', ids));
  return new Set(links.map((l) => l.empregado_id));
}

// ======================= Estoque de materiais (pauta #39, item 2) =======================
export interface EstoqueItem {
  id: string;
  nome: string;
  categoria: string | null;
  unidade: string;
  bitola: string | null;
  armado: boolean | null;
  ordem: number;
  ativo: boolean;
  created_at: string;
}

export type EstoqueTipoMov = 'entrada' | 'saida';

export interface EstoqueMovimento {
  id: string;
  obra_id: string;
  item_id: string;
  diario_id: string | null;
  nota_id?: string | null;
  tipo: EstoqueTipoMov;
  quantidade: number;
  valor_unitario?: number | null;
  data: string; // YYYY-MM-DD
  observacao: string | null;
  created_by: string | null;
  created_at: string;
}

export interface EstoqueNota {
  id: string;
  obra_id: string;
  arquivo_path: string | null;
  numero: string | null;
  fornecedor: string | null;
  data_emissao: string | null;
  valor_total: number | null;
  status: string;
  observacao: string | null;
  created_by: string | null;
  created_at: string;
}

/** Produtos/itens extraídos de uma NF pela IA (edge function estoque-extrair-nf). */
export interface NfExtraida {
  numero: string | null;
  fornecedor: string | null;
  data_emissao: string | null;
  valor_total: number | null;
  itens: { descricao: string; quantidade: number; unidade: string; valor_unitario: number | null }[];
  error?: string;
}

export interface EstoqueInventario {
  id: string;
  obra_id: string;
  competencia: string; // YYYY-MM-DD (1º dia do mês)
  observacao: string | null;
  aplicado_em?: string | null; // quando ajustou o saldo pro físico contado
  created_by: string | null;
  created_at: string;
}

export interface EstoqueInventarioItem {
  id: string;
  inventario_id: string;
  item_id: string;
  saldo_sistema: number;
  saldo_fisico: number | null;
  foto_path: string | null;
  observacao: string | null;
  created_at: string;
}

// ---------- Catálogo de itens (/estoque/config) ----------
export async function fetchEstoqueItens(incluirInativos = false) {
  let q: any = paverDb
    .from('paver_estoque_itens' as any)
    .select('*')
    .order('ordem', { ascending: true })
    .order('nome', { ascending: true });
  if (!incluirInativos) q = q.eq('ativo', true);
  const { data, error } = await q;
  if (error) throw error;
  return (data || []) as unknown as EstoqueItem[];
}
export async function createEstoqueItem(d: Omit<EstoqueItem, 'id' | 'created_at'>) {
  const { data, error } = await paverDb.from('paver_estoque_itens' as any).insert(d as any).select().single();
  if (error) throw error;
  return data as unknown as EstoqueItem;
}
export async function updateEstoqueItem(id: string, updates: Partial<EstoqueItem>) {
  const { data, error } = await paverDb.from('paver_estoque_itens' as any).update(updates as any).eq('id', id).select().single();
  if (error) throw error;
  return data as unknown as EstoqueItem;
}
export async function deleteEstoqueItem(id: string) {
  const { error } = await paverDb.from('paver_estoque_itens' as any).delete().eq('id', id);
  if (error) throw error;
}

// ---------- Movimentos (entrada/saída — lançados no diário) ----------
export async function fetchEstoqueMovimentos(obraId: string) {
  return fetchAllPaged<EstoqueMovimento>('paver_estoque_movimentos', (q) => q.eq('obra_id', obraId));
}
export async function insertEstoqueMovimentos(rows: Omit<EstoqueMovimento, 'id' | 'created_at'>[]) {
  if (rows.length === 0) return;
  const { error } = await paverDb.from('paver_estoque_movimentos' as any).insert(rows as any);
  if (error) throw error;
}

/** Saldo atual por item (entradas − saídas) na obra. Map item_id -> saldo. */
export async function fetchEstoqueSaldo(obraId: string): Promise<Map<string, number>> {
  const movs = await fetchEstoqueMovimentos(obraId);
  const m = new Map<string, number>();
  for (const mv of movs) {
    const delta = (mv.tipo === 'entrada' ? 1 : -1) * (Number(mv.quantidade) || 0);
    m.set(mv.item_id, (m.get(mv.item_id) || 0) + delta);
  }
  return m;
}

// ---------- Inventário mensal ----------
export async function fetchInventarios(obraId: string) {
  const { data, error } = await paverDb
    .from('paver_estoque_inventarios' as any)
    .select('*')
    .eq('obra_id', obraId)
    .order('competencia', { ascending: false });
  if (error) throw error;
  return (data || []) as unknown as EstoqueInventario[];
}
export async function createInventario(obraId: string, competencia: string, userId: string, observacao?: string | null) {
  const { data, error } = await paverDb
    .from('paver_estoque_inventarios' as any)
    .insert({ obra_id: obraId, competencia, observacao: observacao ?? null, created_by: userId } as any)
    .select().single();
  if (error) throw error;
  return data as unknown as EstoqueInventario;
}
export async function deleteInventario(id: string) {
  const { error } = await paverDb.from('paver_estoque_inventarios' as any).delete().eq('id', id);
  if (error) throw error;
}
export async function fetchInventarioItens(inventarioId: string) {
  const { data, error } = await paverDb
    .from('paver_estoque_inventario_itens' as any)
    .select('*')
    .eq('inventario_id', inventarioId);
  if (error) throw error;
  return (data || []) as unknown as EstoqueInventarioItem[];
}
export async function insertInventarioItens(rows: Omit<EstoqueInventarioItem, 'id' | 'created_at'>[]) {
  if (rows.length === 0) return;
  const { error } = await paverDb.from('paver_estoque_inventario_itens' as any).insert(rows as any);
  if (error) throw error;
}
export async function updateInventarioItem(id: string, updates: Partial<EstoqueInventarioItem>) {
  const { data, error } = await paverDb.from('paver_estoque_inventario_itens' as any).update(updates as any).eq('id', id).select().single();
  if (error) throw error;
  return data as unknown as EstoqueInventarioItem;
}

/**
 * Aplica o inventário: ajusta o SALDO do sistema pra bater com o físico contado.
 * Pra cada item contado (saldo_fisico != null) com diferença, cria um movimento de
 * acerto (entrada se faltava, saída se sobrava). Serve de inventário inicial também.
 * Retorna quantos acertos foram feitos.
 */
export async function aplicarInventario(inventarioId: string, obraId: string, userId: string): Promise<number> {
  const [linhas, saldo] = await Promise.all([fetchInventarioItens(inventarioId), fetchEstoqueSaldo(obraId)]);
  const hoje = new Date().toISOString().slice(0, 10);
  const rows = linhas
    .filter((li) => li.saldo_fisico != null)
    .map((li) => ({ li, delta: Number(li.saldo_fisico) - (saldo.get(li.item_id) || 0) }))
    .filter(({ delta }) => Math.round(delta * 100) !== 0)
    .map(({ li, delta }) => ({
      obra_id: obraId, item_id: li.item_id, diario_id: null, nota_id: null,
      tipo: (delta > 0 ? 'entrada' : 'saida') as EstoqueTipoMov, quantidade: Math.abs(delta),
      valor_unitario: null, data: hoje, observacao: 'Ajuste de inventário', created_by: userId,
    }));
  if (rows.length > 0) await insertEstoqueMovimentos(rows);
  const { error } = await paverDb.from('paver_estoque_inventarios' as any).update({ aplicado_em: new Date().toISOString() } as any).eq('id', inventarioId);
  if (error) throw error;
  // Avisa no bot (Google Chat) — best effort, não falha o apply
  try { await supabase.functions.invoke('estoque-inventario-aviso', { body: { inventario_id: inventarioId } }); } catch { /* ignora */ }
  return rows.length;
}

// ---------- NF de produtos → entradas (edge function estoque-extrair-nf) ----------
const NF_PREFIX = 'estoque/nf';
const slugNf = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w.-]+/g, '_');

/** Upload do PDF da NF no bucket privado; retorna o path. */
export async function uploadNfPdf(obraId: string, file: File): Promise<string> {
  const path = `${NF_PREFIX}/${obraId}/${Date.now()}_${slugNf(file.name)}`;
  return uploadPrivateFile(EMPREITEIROS_BUCKET, path, file);
}

/** Chama a IA p/ extrair os produtos da NF (recebe o path do PDF no bucket). */
export async function extrairNf(path: string): Promise<NfExtraida> {
  const { data, error } = await supabase.functions.invoke('estoque-extrair-nf', { body: { path } });
  if (error) throw error;
  const d = data as NfExtraida;
  if (d?.error) throw new Error(d.error);
  return d;
}

export async function createEstoqueNota(d: Omit<EstoqueNota, 'id' | 'created_at'>) {
  const { data, error } = await paverDb.from('paver_estoque_notas' as any).insert(d as any).select().single();
  if (error) throw error;
  return data as unknown as EstoqueNota;
}
export async function fetchEstoqueNotas(obraId: string) {
  const { data, error } = await paverDb.from('paver_estoque_notas' as any).select('*').eq('obra_id', obraId).order('created_at', { ascending: false });
  if (error) throw error;
  return (data || []) as unknown as EstoqueNota[];
}

/** Mapa lembrado: descrição da NF (normalizada) -> item_id do catálogo. */
export const normalizaDescNf = (s: string) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
export async function fetchEstoqueNfMapa(): Promise<Map<string, string>> {
  const { data, error } = await paverDb.from('paver_estoque_nf_mapa' as any).select('descricao_nf,item_id');
  if (error) throw error;
  const m = new Map<string, string>();
  for (const r of (data || []) as any[]) m.set(r.descricao_nf, r.item_id);
  return m;
}

/**
 * Lança ENTRADAS de estoque. Documento é OPCIONAL: se houver PDF/recibo anexado
 * ou algum dado (nº/fornecedor/emissão), cria a nota e liga as entradas a ela;
 * senão lança só as entradas (manual). Memoriza o vínculo descrição→item.
 */
export async function lancarEntradaEstoque(params: {
  obraId: string;
  userId: string;
  data: string;
  arquivoPath?: string | null;
  numero?: string | null;
  fornecedor?: string | null;
  dataEmissao?: string | null;
  valorTotal?: number | null;
  linhas: { item_id: string; descricao_nf?: string; quantidade: number; valor_unitario?: number | null }[];
}): Promise<void> {
  const linhasOk = params.linhas.filter((l) => l.item_id && Number(l.quantidade) > 0);
  if (linhasOk.length === 0) return;
  const temDoc = !!(params.arquivoPath || params.numero || params.fornecedor || params.dataEmissao || params.valorTotal != null);
  let notaId: string | null = null;
  if (temDoc) {
    const nota = await createEstoqueNota({
      obra_id: params.obraId, arquivo_path: params.arquivoPath ?? null, numero: params.numero ?? null,
      fornecedor: params.fornecedor ?? null, data_emissao: params.dataEmissao ?? null, valor_total: params.valorTotal ?? null,
      status: 'importada', observacao: null, created_by: params.userId,
    });
    notaId = nota.id;
  }
  const rows = linhasOk.map((l) => ({
    obra_id: params.obraId, item_id: l.item_id, diario_id: null, nota_id: notaId,
    tipo: 'entrada' as const, quantidade: Number(l.quantidade),
    valor_unitario: l.valor_unitario == null ? null : Number(l.valor_unitario),
    data: params.data,
    observacao: params.numero ? `NF ${params.numero}` : (temDoc ? 'Documento anexado' : 'Entrada manual'),
    created_by: params.userId,
  }));
  await insertEstoqueMovimentos(rows);
  const mapaRows = linhasOk.filter((l) => l.descricao_nf).map((l) => ({ descricao_nf: normalizaDescNf(l.descricao_nf!), item_id: l.item_id }));
  if (mapaRows.length > 0) {
    await paverDb.from('paver_estoque_nf_mapa' as any).upsert(mapaRows as any, { onConflict: 'descricao_nf' }).then(() => {}, () => {});
  }
}
