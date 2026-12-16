-- Medições visuais (as-built por sistema): traços por cima da planta do projeto,
-- coloridos por status. Apenas os 5 sistemas medidos (agua, cloacal, pluvial,
-- meio_fio, pavimentacao). Não altera nada existente.

create table if not exists paver.paver_medicoes (
  id uuid primary key default gen_random_uuid(),
  obra_id uuid not null references paver.paver_obras(id) on delete cascade,
  planta_id uuid references paver.paver_plantas(id) on delete set null,
  sistema text not null,              -- agua | cloacal | pluvial | meio_fio | pavimentacao
  status text not null,               -- feito_pago | feito_medir | pendente | nao_fazer
  tipo text not null default 'linha', -- linha | area
  pontos jsonb not null,              -- [{"x":n,"y":n}, ...] em coordenadas do DXF
  comprimento numeric,                -- metros (ou m2), já aplicando a escala
  descricao text,
  created_by uuid,
  created_at timestamptz not null default now()
);

alter table paver.paver_medicoes enable row level security;

drop policy if exists paver_medicoes_select on paver.paver_medicoes;
create policy paver_medicoes_select on paver.paver_medicoes
  for select to authenticated
  using (public.paver_has_role(auth.uid(),'admin') or public.paver_has_role(auth.uid(),'engenharia'));

drop policy if exists paver_medicoes_rw on paver.paver_medicoes;
create policy paver_medicoes_rw on paver.paver_medicoes
  for all to authenticated
  using (public.paver_has_role(auth.uid(),'admin') or public.paver_has_role(auth.uid(),'engenharia'))
  with check (public.paver_has_role(auth.uid(),'admin') or public.paver_has_role(auth.uid(),'engenharia'));

grant select, insert, update, delete on paver.paver_medicoes to authenticated, service_role;
