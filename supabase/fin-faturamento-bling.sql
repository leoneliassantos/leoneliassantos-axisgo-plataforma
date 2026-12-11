-- =====================================================================
-- AxisGo · Faturamento (MM Company) — Notas Fiscais emitidas (Bling)
-- Rodar no SQL Editor do Supabase da MM. Usa public.is_admin() (schema.sql).
--
-- Duas empresas (uma base por empresa, subida separadamente):
--   empresa = 'rpa'      (aba MM-COMPANY no Bling)
--   empresa = 'simples'  (aba MM-UNIFORMES no Bling)
-- Cada upload substitui SÓ a empresa daquele arquivo.
--
-- Segurança: leitura = autenticado; escrita = admin (checado na tela também).
-- =====================================================================

create table if not exists public.fin_faturamento_nf (
  id            bigint generated always as identity primary key,
  empresa       text not null,                 -- 'simples' | 'rpa'
  numero        text,                          -- número da NF
  data_emissao  date,
  cliente       text,
  situacao      text,                          -- como veio no Bling (ex.: 'Emitida DANFE')
  valor         numeric(16, 2) not null default 0,
  created_at    timestamptz not null default now()
);
create index if not exists fin_fat_nf_empresa_idx on public.fin_faturamento_nf (empresa);
create index if not exists fin_fat_nf_data_idx on public.fin_faturamento_nf (data_emissao);

alter table public.fin_faturamento_nf enable row level security;
drop policy if exists "fin_fat_nf_leitura" on public.fin_faturamento_nf;
create policy "fin_fat_nf_leitura" on public.fin_faturamento_nf
  for select to authenticated using (true);
drop policy if exists "fin_fat_nf_escrita" on public.fin_faturamento_nf;
create policy "fin_fat_nf_escrita" on public.fin_faturamento_nf
  for all to authenticated using (public.is_admin()) with check (public.is_admin());
