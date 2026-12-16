-- Avanço por Custo passa a considerar TODOS os serviços da obra (sem filtro de tag),
-- conforme o spec original ("atividades ponderadas pelo custo orçado").
-- Custo vem do Sienge (paver_custo_orcado) com fallback para o orçamento antigo
-- (paver_orcamento_itens) quando faltar ou estiver zerado.
CREATE OR REPLACE FUNCTION paver.paver_avanco_custo(p_obra uuid)
 RETURNS TABLE(eap_item_id uuid, codigo text, descricao text, lote text, pacote text, unidade text, quantidade numeric, custo_orcado numeric, avanco_pct numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'paver', 'public'
AS $function$
  with ultimo as (
    select distinct on (da.eap_item_id) da.eap_item_id, da.avanco_percentual
    from paver.paver_diario_atividades da
    join paver.paver_diarios d on d.id = da.diario_id
    where d.obra_id = p_obra
    order by da.eap_item_id, d.data desc, da.created_at desc
  ),
  custo_novo as (
    select codigo, preco_total
    from paver.paver_custo_orcado
    where obra_id = p_obra
  ),
  custo_antigo as (
    select codigo, max(preco_total) as preco_total
    from paver.paver_orcamento_itens
    where obra_id = p_obra
    group by codigo
  )
  select
    e.id, e.codigo, e.descricao, e.lote, e.pacote, e.unidade, e.quantidade,
    coalesce(nullif(cn.preco_total, 0), nullif(ca.preco_total, 0)) as custo_orcado,
    least(coalesce(u.avanco_percentual, 0), 100) as avanco_pct
  from paver.paver_eap_items e
  left join ultimo u on u.eap_item_id = e.id
  left join custo_novo cn on cn.codigo = e.codigo
  left join custo_antigo ca on ca.codigo = e.codigo
  where e.obra_id = p_obra
  order by e.codigo;
$function$;
