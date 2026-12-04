-- =====================================================================
-- AxisGo · Fluxo de Caixa PROJETADO (MM Company) — REAGENDAMENTO de títulos
-- DELTA: rode DEPOIS de fin-caixa-projetado.sql, no SQL Editor do Supabase da MM.
--
-- Permite ao ADMIN mover a data de vencimento de um título em aberto (ex.: jogar
-- um vencido para 15/12), com motivo + autor. É um OVERRIDE de projeção no nosso
-- sistema — NÃO altera o Bling. Ancorado numa CHAVE DE NEGÓCIO estável, então
-- SOBREVIVE aos re-uploads (a base é apagada/recriada por origem a cada subida).
--
-- Chave (idêntica no app — ver CaixaProjetado.tsx / chaveProj):
--   tipo || '|' || lower(trim(participante)) || '|' || trim(numero) || '|' ||
--   round(valor*100)::bigint || '|' || to_char(vencimento_original,'YYYY-MM-DD')
-- (O Bling não traz CNPJ nem parcela; o vencimento original entra na chave para
--  distinguir ocorrências recorrentes do mesmo participante/valor.)
--
-- Reconciliação é feita no APP (um reagendamento fica "resolvido" quando o título
-- com aquela chave some da base), então aqui não há função de reconciliar.
--
-- Segurança: leitura = autenticado; escrita só ADMIN (via RPCs security definer).
-- =====================================================================

-- 1) Tabela de reagendamentos (campos denormalizados p/ o relatório sobreviver
--    mesmo que o título suma da base num upload futuro) -------------------
create table if not exists public.fin_projetado_reagendamentos (
  chave         text primary key,
  tipo          text,                       -- 'entrada' | 'saida'
  participante  text,
  numero        text,                       -- Nro. documento do Bling
  valor         numeric,
  data_original date,                        -- vencimento do Bling no momento do reagendamento
  data_nova     date not null,               -- para onde a projeção foi movida
  motivo        text,
  usuario       text,                        -- e-mail de quem reagendou
  criado_em     timestamptz default now(),
  atualizado_em timestamptz default now()
);

-- 2) Upsert de um reagendamento (admin) -------------------------------
create or replace function public.fin_projetado_reagendar(
  p_chave text, p_tipo text, p_participante text, p_numero text,
  p_valor numeric, p_data_original date, p_data_nova date, p_motivo text
) returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Apenas administradores.'; end if;
  if p_data_nova is null then raise exception 'data_nova é obrigatória.'; end if;
  insert into public.fin_projetado_reagendamentos
    (chave, tipo, participante, numero, valor, data_original, data_nova, motivo,
     usuario, criado_em, atualizado_em)
  values
    (p_chave, p_tipo, p_participante, p_numero, p_valor, p_data_original, p_data_nova, p_motivo,
     (select email from auth.users where id = auth.uid()), now(), now())
  on conflict (chave) do update set
    tipo = excluded.tipo, participante = excluded.participante, numero = excluded.numero,
    valor = excluded.valor, data_original = excluded.data_original, data_nova = excluded.data_nova,
    motivo = excluded.motivo, usuario = excluded.usuario, atualizado_em = now();
end $$;
revoke all on function public.fin_projetado_reagendar(text, text, text, text, numeric, date, date, text) from public, anon;
grant execute on function public.fin_projetado_reagendar(text, text, text, text, numeric, date, date, text) to authenticated;

-- 3) Desfazer um reagendamento (admin) -------------------------------
create or replace function public.fin_projetado_reagendar_delete(p_chave text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Apenas administradores.'; end if;
  delete from public.fin_projetado_reagendamentos where chave = p_chave;
end $$;
revoke all on function public.fin_projetado_reagendar_delete(text) from public, anon;
grant execute on function public.fin_projetado_reagendar_delete(text) to authenticated;

-- 4) RLS -------------------------------------------------------------
alter table public.fin_projetado_reagendamentos enable row level security;
do $$ begin
  create policy proj_reag_read  on public.fin_projetado_reagendamentos for select to authenticated using (true);
  create policy proj_reag_write on public.fin_projetado_reagendamentos for all    to authenticated using (public.is_admin()) with check (public.is_admin());
exception when duplicate_object then null; end $$;
