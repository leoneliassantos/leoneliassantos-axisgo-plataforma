-- =====================================================================
-- AxisGo · Módulo ORÇAMENTO (FP&A) — Kanudos
-- Rode no SQL Editor do Supabase da KANUDOS.
--
-- Guarda VERSÕES orçamentárias. Cada versão = uma base operacional
-- (linhas mensais) + premissas tributárias. Os 5 cenários (Lucro Presumido,
-- Simples Puro, Simples Híbrido Com/Sem, LP Reforma) são CALCULADOS no app
-- (orcamentoMotor.ts) a partir da base + premissas — não ficam no banco.
--
-- Segurança: leitura = autenticado; escrita só ADMIN (via RPCs security definer).
-- =====================================================================

-- 1) Versões -----------------------------------------------------------
create table if not exists public.fin_orcamento_versoes (
  id            bigint generated always as identity primary key,
  nome          text not null,
  ano           integer not null,
  descricao     text,
  criado_por    text,
  criado_em     timestamptz default now(),
  atualizado_em timestamptz default now()
);

-- 2) Linhas da base operacional (valores MENSAIS) ---------------------
--    linha_chave ∈ {receita, devolucoes, outros_custos, despesas_ga,
--    financeiro, capex}; mes 1..12. Receita/MP/comissão/folha/impostos
--    são paramétricos (calculados pelo motor) e NÃO vivem aqui, exceto
--    'receita' que é o driver de topo.
create table if not exists public.fin_orcamento_linhas (
  id          bigint generated always as identity primary key,
  versao_id   bigint not null references public.fin_orcamento_versoes(id) on delete cascade,
  bloco       text,
  grupo       text,
  linha_chave text not null,
  label       text,
  ordem       integer default 0,
  mes         integer not null check (mes between 1 and 12),
  valor       numeric(16,2) default 0,
  quantidade  numeric(12,2) default 1,   -- qtd de pessoas por cargo (folha); benefícios usam na distribuição
  meta        jsonb                      -- config do benefício: {unidade, desconto_pct, aplicaveis[]}
);
create index if not exists ix_orc_linhas_versao on public.fin_orcamento_linhas (versao_id);
-- instâncias que já tinham a tabela ganham as colunas novas (retrocompatível):
alter table public.fin_orcamento_linhas add column if not exists quantidade numeric(12,2) default 1;
alter table public.fin_orcamento_linhas add column if not exists meta jsonb;

-- 3) Premissas tributárias por versão ---------------------------------
create table if not exists public.fin_orcamento_premissas (
  id        bigint generated always as identity primary key,
  versao_id bigint not null references public.fin_orcamento_versoes(id) on delete cascade,
  chave     text not null,
  valor     numeric(18,6) default 0,
  label     text,
  grupo     text,
  unique (versao_id, chave)
);
create index if not exists ix_orc_premissas_versao on public.fin_orcamento_premissas (versao_id);

-- 4) Salvar versão (create-or-update) + repor linhas/premissas --------
--    p_versao_id null → cria nova versão; senão atualiza a existente.
--    Repõe (apaga+insere) as linhas e premissas da versão. Retorna o id.
create or replace function public.fin_orcamento_salvar(
  p_versao_id bigint, p_nome text, p_ano integer, p_descricao text,
  p_linhas jsonb, p_premissas jsonb
) returns bigint language plpgsql security definer set search_path = public as $$
declare v_id bigint;
begin
  if not public.is_admin() then raise exception 'Apenas administradores.'; end if;

  if p_versao_id is null then
    insert into public.fin_orcamento_versoes (nome, ano, descricao, criado_por)
    values (p_nome, p_ano, p_descricao, (select email from auth.users where id = auth.uid()))
    returning id into v_id;
  else
    update public.fin_orcamento_versoes
       set nome = p_nome, ano = p_ano, descricao = p_descricao, atualizado_em = now()
     where id = p_versao_id
    returning id into v_id;
    if v_id is null then raise exception 'Versão % não encontrada.', p_versao_id; end if;
  end if;

  delete from public.fin_orcamento_linhas    where versao_id = v_id;
  delete from public.fin_orcamento_premissas where versao_id = v_id;

  insert into public.fin_orcamento_linhas (versao_id, bloco, grupo, linha_chave, label, ordem, mes, valor, quantidade, meta)
  select v_id, r->>'bloco', r->>'grupo', r->>'linha_chave', r->>'label',
         coalesce((r->>'ordem')::int, 0), (r->>'mes')::int, coalesce((r->>'valor')::numeric, 0),
         coalesce((r->>'quantidade')::numeric, 1), (r->'meta')
  from jsonb_array_elements(p_linhas) as r;

  insert into public.fin_orcamento_premissas (versao_id, chave, valor, label, grupo)
  select v_id, r->>'chave', coalesce((r->>'valor')::numeric, 0), r->>'label', r->>'grupo'
  from jsonb_array_elements(p_premissas) as r;

  return v_id;
end $$;

-- 5) Excluir versão ----------------------------------------------------
create or replace function public.fin_orcamento_versao_delete(p_versao_id bigint)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Apenas administradores.'; end if;
  delete from public.fin_orcamento_versoes where id = p_versao_id;  -- cascata apaga linhas/premissas
end $$;

-- 6) RLS ---------------------------------------------------------------
alter table public.fin_orcamento_versoes   enable row level security;
alter table public.fin_orcamento_linhas    enable row level security;
alter table public.fin_orcamento_premissas enable row level security;
do $$ begin
  create policy orc_versoes_read   on public.fin_orcamento_versoes   for select to authenticated using (true);
  create policy orc_linhas_read    on public.fin_orcamento_linhas    for select to authenticated using (true);
  create policy orc_premissas_read on public.fin_orcamento_premissas for select to authenticated using (true);
  create policy orc_versoes_write   on public.fin_orcamento_versoes   for all to authenticated using (public.is_admin()) with check (public.is_admin());
  create policy orc_linhas_write    on public.fin_orcamento_linhas    for all to authenticated using (public.is_admin()) with check (public.is_admin());
  create policy orc_premissas_write on public.fin_orcamento_premissas for all to authenticated using (public.is_admin()) with check (public.is_admin());
exception when duplicate_object then null; end $$;
