-- DXF limpo por obra+serviço para a página Medição (mapa por serviço).
-- Não altera paver_plantas (planta geral do Relatório Fotográfico segue intacta).

create table if not exists paver.paver_medicao_plantas (
  id uuid primary key default gen_random_uuid(),
  obra_id uuid not null references paver.paver_obras(id) on delete cascade,
  sistema text not null,            -- agua | cloacal | pluvial | meio_fio | pavimentacao
  nome text,
  imagem_url text not null,         -- DXF limpo no storage (bucket paver-fotos)
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (obra_id, sistema)
);

alter table paver.paver_medicao_plantas enable row level security;

drop policy if exists paver_medicao_plantas_select on paver.paver_medicao_plantas;
create policy paver_medicao_plantas_select on paver.paver_medicao_plantas
  for select to authenticated
  using (public.paver_has_role(auth.uid(),'admin') or public.paver_has_role(auth.uid(),'engenharia'));

drop policy if exists paver_medicao_plantas_rw on paver.paver_medicao_plantas;
create policy paver_medicao_plantas_rw on paver.paver_medicao_plantas
  for all to authenticated
  using (public.paver_has_role(auth.uid(),'admin') or public.paver_has_role(auth.uid(),'engenharia'))
  with check (public.paver_has_role(auth.uid(),'admin') or public.paver_has_role(auth.uid(),'engenharia'));

grant select, insert, update, delete on paver.paver_medicao_plantas to authenticated, service_role;
