-- =====================================================================
-- AxisGo · Cobrança — Conciliação e Fechamento (Oficina e Logomarca)
-- Rodar no SQL Editor do Supabase da MM. Aditivo e idempotente
-- (usa IF NOT EXISTS) — pode rodar mais de uma vez sem efeito colateral.
--
-- Guarda, em cada item de oficina (op_produtos) e cada aplicação de
-- logomarca (op_produto_logo), o status do fechamento + a conciliação:
--   status         : 'aberto' (padrão) | 'em_analise' | 'fechado'
--   valor_cobrado  : valor que o fornecedor está cobrando (digitado na conciliação)
--   conciliado_por / conciliado_em : quem enviou p/ análise e quando
--   fechado_por    / fechado_em     : quem fez o fechamento oficial e quando
-- (conciliado_por/fechado_por guardam o NOME de exibição — rastro operacional.)
-- =====================================================================

-- 1) Oficina (colunas em op_produtos, prefixo oficina_) -----------------
alter table public.op_produtos
  add column if not exists oficina_status         text        not null default 'aberto',
  add column if not exists oficina_valor_cobrado  numeric,
  add column if not exists oficina_conciliado_por text,
  add column if not exists oficina_conciliado_em  timestamptz,
  add column if not exists oficina_fechado_por    text,
  add column if not exists oficina_fechado_em     timestamptz;

-- 2) Logomarca (colunas em op_produto_logo) ----------------------------
alter table public.op_produto_logo
  add column if not exists status         text        not null default 'aberto',
  add column if not exists valor_cobrado  numeric,
  add column if not exists conciliado_por text,
  add column if not exists conciliado_em  timestamptz,
  add column if not exists fechado_por    text,
  add column if not exists fechado_em     timestamptz;

-- 3) Garante escrita nas colunas novas (caso o projeto use GRANT por coluna).
--    Inofensivo se já houver GRANT amplo na tabela.
grant update (
  oficina_status, oficina_valor_cobrado,
  oficina_conciliado_por, oficina_conciliado_em,
  oficina_fechado_por, oficina_fechado_em
) on public.op_produtos to authenticated;

grant update (
  status, valor_cobrado,
  conciliado_por, conciliado_em,
  fechado_por, fechado_em
) on public.op_produto_logo to authenticated;
