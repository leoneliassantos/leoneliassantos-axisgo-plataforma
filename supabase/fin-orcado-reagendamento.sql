-- =====================================================================
-- AxisGo · Fluxo de Caixa ORÇADO (Kanudos) — REAGENDAMENTO de títulos
-- DELTA: rode DEPOIS de fin-orcado.sql, no SQL Editor do Supabase da KANUDOS.
--
-- Permite ao ADMIN mover a data de projeção de um título em aberto (ex.: jogar
-- um vencido para 10/12), com motivo + autor, gerando um relatório para depois
-- atualizar o Omie. O reagendamento é ancorado numa CHAVE DE NEGÓCIO estável,
-- então SOBREVIVE aos re-uploads (fin_orcado_replace apaga/recria os títulos).
--
-- Chave (idêntica no app — ver CaixaOrcado.tsx / chaveNegocio):
--   tipo || '|' || lower(trim(cnpj_cpf)) || '|' || trim(documento) || '|' ||
--   trim(numero) || '|' || trim(parcela)
--
-- Segurança: leitura = autenticado; escrita só ADMIN (via as RPCs security definer).
-- =====================================================================

-- 1) Tabela de reagendamentos (campos denormalizados p/ o relatório sobreviver
--    mesmo que o título suma da base num upload futuro) -------------------
create table if not exists public.fin_orcado_reagendamentos (
  chave         text primary key,
  tipo          text,                       -- 'entrada' | 'saida'
  razao_social  text,
  documento     text,
  numero        text,
  parcela       text,
  valor         numeric,
  data_original date,                        -- data do Omie no momento do reagendamento
  data_nova     date not null,               -- para onde a projeção foi movida
  motivo        text,
  usuario       text,                        -- e-mail de quem reagendou
  criado_em     timestamptz default now(),
  atualizado_em timestamptz default now(),
  aplicado      boolean default false        -- true = o Omie já foi atualizado (reconciliado)
);

-- 2) Upsert de um reagendamento (admin) -------------------------------
create or replace function public.fin_orcado_reagendar(
  p_chave text, p_tipo text, p_razao text, p_documento text, p_numero text,
  p_parcela text, p_valor numeric, p_data_original date, p_data_nova date, p_motivo text
) returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Apenas administradores.'; end if;
  if p_data_nova is null then raise exception 'data_nova é obrigatória.'; end if;
  insert into public.fin_orcado_reagendamentos
    (chave, tipo, razao_social, documento, numero, parcela, valor, data_original, data_nova, motivo,
     usuario, criado_em, atualizado_em, aplicado)
  values
    (p_chave, p_tipo, p_razao, p_documento, p_numero, p_parcela, p_valor, p_data_original, p_data_nova, p_motivo,
     (select email from auth.users where id = auth.uid()), now(), now(), false)
  on conflict (chave) do update set
    tipo = excluded.tipo, razao_social = excluded.razao_social, documento = excluded.documento,
    numero = excluded.numero, parcela = excluded.parcela, valor = excluded.valor,
    data_original = excluded.data_original, data_nova = excluded.data_nova, motivo = excluded.motivo,
    usuario = excluded.usuario, atualizado_em = now(), aplicado = false;
end $$;

-- 3) Desfazer um reagendamento (admin) -------------------------------
create or replace function public.fin_orcado_reagendar_delete(p_chave text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Apenas administradores.'; end if;
  delete from public.fin_orcado_reagendamentos where chave = p_chave;
end $$;

-- 4) Reconciliação com o Omie ----------------------------------------
--    Marca aplicado = (existe título com a mesma chave cuja previsão/vencimento
--    já é a data nova). Recalcula nos DOIS sentidos e só toca o que mudou de
--    status → idempotente. Chamada após cada upload. Não checa is_admin: só
--    deriva um flag de verdade a partir da própria base (sem entrada do usuário).
create or replace function public.fin_orcado_reconciliar()
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  with calc as (
    select r.chave,
           exists (
             select 1 from public.fin_orcado_titulos t
             where (t.tipo || '|' || lower(trim(coalesce(t.cnpj_cpf,''))) || '|' ||
                    trim(coalesce(t.documento,'')) || '|' || trim(coalesce(t.numero,'')) || '|' ||
                    trim(coalesce(t.parcela,''))) = r.chave
               and coalesce(t.previsao, t.vencimento) = r.data_nova
           ) as match
    from public.fin_orcado_reagendamentos r
  )
  update public.fin_orcado_reagendamentos r
     set aplicado = calc.match, atualizado_em = now()
    from calc
   where calc.chave = r.chave
     and r.aplicado is distinct from calc.match;
  get diagnostics n = row_count;
  return n;
end $$;

-- 5) RLS -------------------------------------------------------------
alter table public.fin_orcado_reagendamentos enable row level security;
do $$ begin
  create policy orcado_reag_read  on public.fin_orcado_reagendamentos for select to authenticated using (true);
  create policy orcado_reag_write on public.fin_orcado_reagendamentos for all    to authenticated using (public.is_admin()) with check (public.is_admin());
exception when duplicate_object then null; end $$;
