-- =====================================================================
-- AxisGo · Módulo ORÇAMENTO (FP&A) — Kanudos · AUDITORIA DE PREMISSAS
-- Rode no SQL Editor do Supabase da KANUDOS, DEPOIS de fin-orcamento.sql.
--
-- Fase 3: registra QUEM/QUANDO alterou cada premissa tributária e o
-- de→para (valor antigo → novo). Uma linha de log por premissa que mudou
-- (diff granular — ver memory regras-negocio-auditavel-nao-hardcode).
--
-- Segurança: leitura = autenticado; escrita só ADMIN (via RPC security
-- definer, mesmo padrão de fin_orcamento_salvar).
-- =====================================================================

-- 1) Log de alterações de premissas -----------------------------------
create table if not exists public.fin_orcamento_premissa_log (
  id          bigint generated always as identity primary key,
  versao_id   bigint not null references public.fin_orcamento_versoes(id) on delete cascade,
  chave       text not null,
  label       text,
  grupo       text,
  valor_de    numeric(18,6),
  valor_para  numeric(18,6),
  alterado_por text,
  alterado_em  timestamptz default now()
);
create index if not exists ix_orc_prem_log_versao on public.fin_orcamento_premissa_log (versao_id, alterado_em desc);

-- 2) Registrar um lote de alterações (diff) ---------------------------
--    p_itens = array de { chave, label, grupo, valor_de, valor_para }.
--    Só grava as premissas que realmente mudaram (o front manda o diff).
--    Carimba alterado_por (email do usuário logado) e alterado_em = now().
create or replace function public.fin_orcamento_premissa_log_registrar(
  p_versao_id bigint, p_itens jsonb
) returns integer language plpgsql security definer set search_path = public as $$
declare v_email text; v_n integer;
begin
  if not public.is_admin() then raise exception 'Apenas administradores.'; end if;
  if p_versao_id is null then raise exception 'versao_id é obrigatório.'; end if;
  if p_itens is null or jsonb_array_length(p_itens) = 0 then return 0; end if;

  select email into v_email from auth.users where id = auth.uid();

  insert into public.fin_orcamento_premissa_log (versao_id, chave, label, grupo, valor_de, valor_para, alterado_por)
  select p_versao_id, r->>'chave', r->>'label', r->>'grupo',
         nullif(r->>'valor_de','')::numeric, nullif(r->>'valor_para','')::numeric, v_email
  from jsonb_array_elements(p_itens) as r
  where coalesce(nullif(r->>'valor_de','')::numeric, 0) <> coalesce(nullif(r->>'valor_para','')::numeric, 0);

  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- 3) RLS ---------------------------------------------------------------
alter table public.fin_orcamento_premissa_log enable row level security;
do $$ begin
  create policy orc_prem_log_read  on public.fin_orcamento_premissa_log for select to authenticated using (true);
  create policy orc_prem_log_write on public.fin_orcamento_premissa_log for all to authenticated using (public.is_admin()) with check (public.is_admin());
exception when duplicate_object then null; end $$;
