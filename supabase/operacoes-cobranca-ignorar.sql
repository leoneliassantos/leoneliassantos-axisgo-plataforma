-- =====================================================================
-- AxisGo · Operações — "Ignorar" item da Cobrança (Oficina / Logomarca)
-- DELTA: rode no SQL Editor do Supabase da MM (onde roda Operações).
--
-- Permite tirar da Cobrança itens antigos/legados que não devem ser cobrados
-- (limpeza antes da virada 2027), de forma REVERSÍVEL (a flag pode voltar a
-- false pela tela "Ignorados"). Não apaga nada do pedido/produção.
-- =====================================================================

alter table public.op_produtos
  add column if not exists oficina_cobranca_ignorada boolean not null default false;

alter table public.op_produto_logo
  add column if not exists cobranca_ignorada boolean not null default false;
