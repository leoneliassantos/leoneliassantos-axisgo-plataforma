-- =====================================================================
-- AxisGo · Operações — Cobrança: qtd e valor unitário COBRADOS (conferência)
-- DELTA: rode no SQL Editor do Supabase da MM (onde roda Operações).
--
-- Compliance de pagamento: além do nosso (qtd × valor unit), o usuário passa a
-- lançar a QUANTIDADE e o VALOR UNITÁRIO que o fornecedor pôs no relatório de
-- fechamento dele. O "Valor cobrado" passa a ser automático = qtd × valor unit
-- cobrados (continua gravado em *_valor_cobrado para compatibilidade/histórico).
-- =====================================================================

alter table public.op_produtos
  add column if not exists oficina_qtd_cobrada numeric,
  add column if not exists oficina_valor_unit_cobrado numeric(16, 2);

alter table public.op_produto_logo
  add column if not exists qtd_cobrada numeric,
  add column if not exists valor_unit_cobrado numeric(16, 2);
