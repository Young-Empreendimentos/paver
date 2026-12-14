-- Tabela nova para o custo orçado vindo do Sienge (CSV "Emissão de Custo por Nível"),
-- sem tocar no orçamento/EAP existente (paver_orcamento_itens).
create table if not exists paver.paver_custo_orcado (
  id uuid primary key default gen_random_uuid(),
  obra_id uuid not null references paver.paver_obras(id) on delete cascade,
  codigo text not null,
  descricao text,
  quantidade numeric,
  unidade text,
  preco_total numeric,
  versao text,
  fonte text default 'sienge-csv',
  importado_em timestamptz not null default now(),
  unique (obra_id, codigo)
);

alter table paver.paver_custo_orcado enable row level security;

drop policy if exists custo_orcado_select on paver.paver_custo_orcado;
create policy custo_orcado_select on paver.paver_custo_orcado
  for select to authenticated
  using (paver.paver_has_role(auth.uid(), 'admin') or paver.paver_has_role(auth.uid(), 'engenharia'));

drop policy if exists custo_orcado_admin_write on paver.paver_custo_orcado;
create policy custo_orcado_admin_write on paver.paver_custo_orcado
  for all to authenticated
  using (paver.paver_has_role(auth.uid(), 'admin'))
  with check (paver.paver_has_role(auth.uid(), 'admin'));

grant select, insert, update, delete on paver.paver_custo_orcado to authenticated, service_role;
