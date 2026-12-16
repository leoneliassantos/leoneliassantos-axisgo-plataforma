-- =====================================================================
-- AxisGo · Fluxo de Caixa — base ORÇADA (previsto), p/ o comparativo Real × Orçado
-- Tabela espelho de public.fluxo_caixa + RPC de substituição. Rodar no SQL
-- Editor DEPOIS do schema.sql e do fluxo-caixa.sql (usa public.is_admin()).
--
-- Segurança:
--   • Qualquer usuário AUTENTICADO pode LER.
--   • Apenas ADMIN pode ESCREVER (subir a base orçada).
-- =====================================================================

create table if not exists public.fluxo_caixa_orcado (
  id         bigint generated always as identity primary key,
  tipo       text not null check (tipo in ('ENTRADA', 'SAÍDA')),
  descricao  text,
  categoria  text,
  valor      numeric(16, 2) not null default 0,
  data       date not null,
  created_at timestamptz not null default now()
);

create index if not exists fluxo_caixa_orcado_data_idx on public.fluxo_caixa_orcado (data);

alter table public.fluxo_caixa_orcado enable row level security;

drop policy if exists "fco_leitura_autenticado" on public.fluxo_caixa_orcado;
create policy "fco_leitura_autenticado"
  on public.fluxo_caixa_orcado for select
  to authenticated
  using (true);

drop policy if exists "fco_escrita_admin" on public.fluxo_caixa_orcado;
create policy "fco_escrita_admin"
  on public.fluxo_caixa_orcado for all
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- Substituição atômica da base orçada (botão "Atualizar base orçada").
create or replace function public.fluxo_caixa_orcado_replace(p_rows jsonb)
returns integer
language plpgsql
security definer set search_path = public
as $$
declare
  n integer;
begin
  if not public.is_admin() then
    raise exception 'Apenas administradores podem atualizar a base.';
  end if;

  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then
    raise exception 'Envio vazio: nenhum lançamento para gravar. A base atual foi preservada.';
  end if;

  truncate table public.fluxo_caixa_orcado restart identity;

  insert into public.fluxo_caixa_orcado (tipo, descricao, categoria, valor, data)
  select x.tipo, x.descricao, x.categoria, x.valor, x.data
  from jsonb_to_recordset(p_rows)
    as x(tipo text, descricao text, categoria text, valor numeric, data date);

  get diagnostics n = row_count;
  return n;
end;
$$;

revoke all on function public.fluxo_caixa_orcado_replace(jsonb) from public, anon;
grant execute on function public.fluxo_caixa_orcado_replace(jsonb) to authenticated;

-- Pronto. A base orçada é carregada pelo módulo (admin → aba Real × Orçado → "Atualizar base orçada").
