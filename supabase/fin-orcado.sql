-- =====================================================================
-- AxisGo · Fluxo de Caixa ORÇADO (Kanudos) — projeção + vencidos
-- Fonte: Omie (2 bases — Contas a Pagar em aberto / Contas a Receber em aberto).
-- Módulo específico da Kanudos (optIn). Rodar no SQL Editor do Supabase da
-- KANUDOS, DEPOIS do schema.sql (usa public.is_admin()).
--
-- Segurança:
--   • Qualquer usuário AUTENTICADO pode LER.
--   • Apenas ADMIN pode ESCREVER (subir bases / editar de-para / saldo).
-- =====================================================================

-- 1) Saldo de abertura (digitado manualmente pelo admin) ---------------
create table if not exists public.fin_orcado_abertura (
  id            smallint primary key default 1,
  data_base     date   not null,              -- a partir de quando a projeção roda
  saldo         numeric not null default 0,   -- saldo total de abertura (R$)
  atualizado_em timestamptz default now(),
  constraint fin_orcado_abertura_single check (id = 1)
);

-- 2) De-para de categorias (editável — manutenção) --------------------
create table if not exists public.fin_orcado_categoria_map (
  categoria_omie text primary key,   -- Categoria como vem do Omie (col. K)
  macrogrupo     text,               -- Macrogrupo (ex.: "Custos Operacionais", "Despesas com Pessoal")
  categoria      text,               -- Categoria destino (reclassificada)
  observacao     text,
  atualizado_em  timestamptz default now()
);

-- 3) Títulos em aberto (a pagar + a receber unificados) --------------
create table if not exists public.fin_orcado_titulos (
  id             bigint generated always as identity primary key,
  tipo           text not null,      -- 'entrada' (a receber) | 'saida' (a pagar)
  previsao       date,               -- Previsão (col. D) — dia da projeção
  vencimento     date,               -- Vencimento (col. I) — status atrasado
  emissao        date,
  razao_social   text,               -- participante (cliente/fornecedor)
  cnpj_cpf       text,
  tags           text,
  categoria      text,               -- Categoria crua do Omie (liga no de-para)
  conta_corrente text,
  nota_fiscal    text,
  parcela        text,
  documento      text,
  numero         text,
  boleto         text,               -- só a receber
  pedido_venda   text,
  origem         text,
  valor_conta    numeric,
  valor_liquido  numeric,
  valor_aberto   numeric,            -- "A Pagar"(neg) / "A Receber"(pos) — valor do fluxo
  carregado_em   timestamptz default now()
);
create index if not exists ix_orcado_tit_previsao on public.fin_orcado_titulos (previsao);
create index if not exists ix_orcado_tit_tipo     on public.fin_orcado_titulos (tipo);
create index if not exists ix_orcado_tit_categoria on public.fin_orcado_titulos (categoria);

-- 4) Função de substituição por tipo (upload de cada base) ------------
--    Apaga só o tipo informado e insere as novas linhas (replace atômico).
create or replace function public.fin_orcado_replace(p_tipo text, p_rows jsonb)
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if not public.is_admin() then raise exception 'Apenas administradores.'; end if;
  if p_tipo not in ('entrada','saida') then raise exception 'tipo inválido (use entrada/saida).'; end if;

  delete from public.fin_orcado_titulos where tipo = p_tipo;
  -- Base nova = 100% igual ao Omie: descarta também os reagendamentos manuais DESTE lado
  -- (o que foi reagendado na plataforma já foi aplicado no Omie, então a base nova já traz
  -- a data certa — persistir o reagendamento só geraria divergência). Guard p/ instância que
  -- ainda não tenha a tabela de reagendamentos (delta fin-orcado-reagendamento.sql).
  if to_regclass('public.fin_orcado_reagendamentos') is not null then
    delete from public.fin_orcado_reagendamentos where tipo = p_tipo;
  end if;

  insert into public.fin_orcado_titulos
    (tipo, previsao, vencimento, emissao, razao_social, cnpj_cpf, tags, categoria,
     conta_corrente, nota_fiscal, parcela, documento, numero, boleto, pedido_venda,
     origem, valor_conta, valor_liquido, valor_aberto)
  select p_tipo,
     nullif(r->>'previsao','')::date, nullif(r->>'vencimento','')::date, nullif(r->>'emissao','')::date,
     r->>'razao_social', r->>'cnpj_cpf', r->>'tags', r->>'categoria',
     r->>'conta_corrente', r->>'nota_fiscal', r->>'parcela', r->>'documento', r->>'numero',
     r->>'boleto', r->>'pedido_venda', r->>'origem',
     nullif(r->>'valor_conta','')::numeric, nullif(r->>'valor_liquido','')::numeric, nullif(r->>'valor_aberto','')::numeric
  from jsonb_array_elements(p_rows) as r;

  get diagnostics n = row_count;
  return n;
end $$;

-- 5) Upsert de uma linha do de-para (editor de manutenção) -----------
create or replace function public.fin_orcado_map_upsert(p_categoria text, p_macrogrupo text, p_categoria_destino text, p_obs text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Apenas administradores.'; end if;
  insert into public.fin_orcado_categoria_map (categoria_omie, macrogrupo, categoria, observacao, atualizado_em)
  values (p_categoria, p_macrogrupo, p_categoria_destino, p_obs, now())
  on conflict (categoria_omie) do update
    set macrogrupo = excluded.macrogrupo, categoria = excluded.categoria,
        observacao = excluded.observacao, atualizado_em = now();
end $$;

-- 6) RLS -------------------------------------------------------------
alter table public.fin_orcado_abertura      enable row level security;
alter table public.fin_orcado_categoria_map enable row level security;
alter table public.fin_orcado_titulos       enable row level security;

do $$ begin
  -- leitura: qualquer autenticado
  create policy orcado_abertura_read on public.fin_orcado_abertura      for select to authenticated using (true);
  create policy orcado_map_read      on public.fin_orcado_categoria_map for select to authenticated using (true);
  create policy orcado_tit_read      on public.fin_orcado_titulos       for select to authenticated using (true);
  -- escrita direta: só admin (abertura e de-para são editados pela tela; títulos vão pela função)
  create policy orcado_abertura_write on public.fin_orcado_abertura      for all to authenticated using (public.is_admin()) with check (public.is_admin());
  create policy orcado_map_write      on public.fin_orcado_categoria_map for all to authenticated using (public.is_admin()) with check (public.is_admin());
exception when duplicate_object then null; end $$;
