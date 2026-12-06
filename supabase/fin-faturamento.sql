-- =====================================================================
-- AxisGo · FATURAMENTO por Produto (Kanudos) — fonte Omie
-- Rodar no SQL Editor do Supabase da KANUDOS, DEPOIS do schema.sql
-- (usa public.is_admin()). Base ÚNICA (relatório "Faturamento por Produto",
-- situação Autorizado). Cada upload substitui TODA a base.
--
-- Modelagem (confirmada):
--   • Receita Bruta (faturamento) = Total da Nota Fiscal (total_nf).
--   • Receita Líquida = total_nf − (icms + pis + cofins + ipi + icms_st).
--   • imp_fed/imp_est/imp_mun (IBPT, aproximados) são INFORMATIVOS — não deduzem.
--
-- Segurança: leitura = autenticado; escrita só ADMIN (via RPC security definer).
-- =====================================================================

create table if not exists public.fin_faturamento (
  id              bigint generated always as identity primary key,
  produto_codigo  text,
  produto_nome    text,
  data_emissao    date,
  total_mercadoria numeric,
  desconto        numeric,
  icms_st         numeric,
  frete           numeric,
  seguro          numeric,
  outras          numeric,
  ipi             numeric,
  total_nf        numeric,
  imp_fed         numeric,   -- IBPT aproximado (informativo)
  imp_est         numeric,   -- IBPT aproximado (informativo)
  imp_mun         numeric,   -- IBPT aproximado (informativo)
  icms            numeric,
  pis             numeric,
  cofins          numeric,
  fcp             numeric,
  fcp_st          numeric,
  icms_deson      numeric,
  carregado_em    timestamptz default now()
);
create index if not exists ix_fat_data    on public.fin_faturamento (data_emissao);
create index if not exists ix_fat_produto on public.fin_faturamento (produto_codigo);

-- Substitui TODA a base (base única, não é por tipo). Apaga tudo e insere o arquivo.
create or replace function public.fin_faturamento_replace(p_rows jsonb)
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if not public.is_admin() then raise exception 'Apenas administradores.'; end if;

  delete from public.fin_faturamento where id is not null;  -- WHERE obrigatório (Supabase bloqueia DELETE sem WHERE)

  insert into public.fin_faturamento
    (produto_codigo, produto_nome, data_emissao, total_mercadoria, desconto, icms_st, frete, seguro,
     outras, ipi, total_nf, imp_fed, imp_est, imp_mun, icms, pis, cofins, fcp, fcp_st, icms_deson)
  select
     r->>'produto_codigo', r->>'produto_nome', nullif(r->>'data_emissao','')::date,
     nullif(r->>'total_mercadoria','')::numeric, nullif(r->>'desconto','')::numeric, nullif(r->>'icms_st','')::numeric,
     nullif(r->>'frete','')::numeric, nullif(r->>'seguro','')::numeric, nullif(r->>'outras','')::numeric,
     nullif(r->>'ipi','')::numeric, nullif(r->>'total_nf','')::numeric,
     nullif(r->>'imp_fed','')::numeric, nullif(r->>'imp_est','')::numeric, nullif(r->>'imp_mun','')::numeric,
     nullif(r->>'icms','')::numeric, nullif(r->>'pis','')::numeric, nullif(r->>'cofins','')::numeric,
     nullif(r->>'fcp','')::numeric, nullif(r->>'fcp_st','')::numeric, nullif(r->>'icms_deson','')::numeric
  from jsonb_array_elements(p_rows) as r;

  get diagnostics n = row_count;
  return n;
end $$;

-- RLS
alter table public.fin_faturamento enable row level security;
do $$ begin
  create policy fat_read  on public.fin_faturamento for select to authenticated using (true);
  create policy fat_write on public.fin_faturamento for all    to authenticated using (public.is_admin()) with check (public.is_admin());
exception when duplicate_object then null; end $$;
