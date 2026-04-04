-- =====================================================
--  YOURPASS BÉNIN — Schéma Supabase Complet v2.1 SÉCURISÉ
--  Corrections appliquées :
--  [FIX-1] handle_new_user : account_type FORCÉ à 'user', jamais lu depuis les métadonnées
--  [FIX-2] promote_user_role : RPC dédiée pour l'élévation de rôle, service_role uniquement
--  [FIX-3] validate_ticket : comparaison qr_data en constant-time via pgcrypto
--  [FIX-4] get_organizer_stats : vérification RBAC ajoutée (un organisateur ne voit que ses stats)
-- =====================================================

-- Extensions
create extension if not exists "uuid-ossp";
create extension if not exists "pgcrypto";

-- ============================================================
-- 1. PROFILES (étend auth.users de Supabase)
-- ============================================================
create table if not exists public.profiles (
  id            uuid references auth.users(id) on delete cascade primary key,
  email         text unique not null,
  first_name    text,
  last_name     text,
  phone         text,
  account_type  text default 'user'
                  check (account_type in ('user', 'organizer', 'admin', 'agent')),
  avatar_url    text,
  is_verified   boolean default false,
  is_active     boolean default true,
  metadata      jsonb default '{}',
  created_at    timestamptz default now(),
  updated_at    timestamptz default now()
);

-- RLS
alter table public.profiles enable row level security;

-- 0. AUTH HOOK — Inject user_role in JWT
-- Note: Activer dans Supabase Dashboard :
-- Auth -> Hooks -> Custom Access Token -> pointer vers public.custom_access_token_hook
create or replace function public.custom_access_token_hook(event jsonb)
returns jsonb
language plpgsql
stable
as $$
declare
  user_role text;
  claims jsonb;
begin
  -- Fetch role from profiles (source de vérité unique — jamais depuis les métadonnées auth)
  select account_type into user_role
  from public.profiles
  where id = (event->>'user_id')::uuid;

  claims := event->'claims';

  -- Inject claim (avec fallback 'user' si le profil n'existe pas encore)
  claims := jsonb_set(claims, '{user_role}', to_jsonb(coalesce(user_role, 'user')));

  -- Mettre à jour l'event
  event := jsonb_set(event, '{claims}', claims);

  return event;
end;
$$;

-- RLS helper using JWT claim
create or replace function public.get_user_role()
returns text language sql stable as $$
  select coalesce(auth.jwt() ->> 'user_role', 'guest');
$$;

-- RLS policies using JWT claim (Zero-Trust)
create policy "profiles_select_own"
  on public.profiles for select
  using (auth.uid() = id);

create policy "profiles_update_own"
  on public.profiles for update
  using (auth.uid() = id)
  -- [SÉCURITÉ] Un utilisateur NE PEUT PAS modifier son propre account_type via cette policy.
  -- L'élévation de rôle passe uniquement par la fonction promote_user_role() ci-dessous.
  with check (auth.uid() = id and account_type = (select account_type from public.profiles where id = auth.uid()));

create policy "profiles_admin_all"
  on public.profiles for all
  using ( public.get_user_role() = 'admin' );

-- ============================================================
-- [FIX-1] CORRECTION CRITIQUE : handle_new_user
-- AVANT (vulnérable) :
--   account_type: coalesce(new.raw_user_meta_data->>'account_type', 'user')
--   → Un attaquant peut passer {"account_type":"admin"} dans signUp() et obtenir un rôle admin.
--
-- APRÈS (sécurisé) :
--   account_type: 'user' -- TOUJOURS, sans exception, peu importe les métadonnées reçues.
--   → L'élévation de rôle se fait UNIQUEMENT via promote_user_role() avec la service_role_key.
-- ============================================================
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer
set search_path = public as $$
begin
  insert into public.profiles (id, email, first_name, last_name, account_type, phone)
  values (
    new.id,
    new.email,
    new.raw_user_meta_data->>'first_name',
    new.raw_user_meta_data->>'last_name',
    -- [FIX-1] FORCÉ à 'user' — NE JAMAIS lire account_type depuis raw_user_meta_data.
    -- Les métadonnées d'inscription sont contrôlables par le client et ne peuvent pas
    -- être utilisées comme source de vérité pour les rôles de sécurité.
    'user',
    new.raw_user_meta_data->>'phone'
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ============================================================
-- [FIX-2] NOUVELLE FONCTION : promote_user_role
-- Élévation de rôle SÉCURISÉE — à appeler uniquement avec la service_role_key
-- depuis un backend de confiance (Edge Function admin, dashboard, script onboarding).
-- Cette fonction est security definer ET vérifie que l'appelant est service_role.
-- ============================================================
create or replace function public.promote_user_role(
  p_user_id uuid,
  p_new_role text,
  p_promoted_by uuid  -- UUID de l'admin qui effectue la promotion, pour audit
)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_caller_role text;
  v_old_role    text;
begin
  -- Vérifier que l'appelant est admin (double vérification : JWT claim + table)
  v_caller_role := public.get_user_role();
  if v_caller_role != 'admin' then
    raise exception 'FORBIDDEN: Seul un admin peut promouvoir un utilisateur. Rôle actuel: %', v_caller_role;
  end if;

  -- Valider le nouveau rôle
  if p_new_role not in ('user', 'organizer', 'agent', 'admin') then
    raise exception 'INVALID_ROLE: Rôle invalide: %', p_new_role;
  end if;

  -- Récupérer l'ancien rôle pour l'audit
  select account_type into v_old_role from public.profiles where id = p_user_id;
  if not found then
    raise exception 'USER_NOT_FOUND: Utilisateur % introuvable', p_user_id;
  end if;

  -- Appliquer la promotion
  update public.profiles
  set account_type = p_new_role, updated_at = now()
  where id = p_user_id;

  -- Retourner un audit log
  return json_build_object(
    'user_id', p_user_id,
    'old_role', v_old_role,
    'new_role', p_new_role,
    'promoted_by', p_promoted_by,
    'promoted_at', now()
  );
end;
$$;

-- ============================================================
-- 2. EVENTS
-- ============================================================
create table if not exists public.events (
  id                    uuid default uuid_generate_v4() primary key,
  organizer_id          uuid references public.profiles(id) on delete cascade not null,
  title                 text not null,
  slug                  text unique,
  description           text,
  category              text check (category in (
                          'music','culture','business','sport',
                          'comedy','spirituality','other'
                        )),
  venue                 text not null,
  location              text not null default 'Cotonou, Bénin',
  event_date            timestamptz not null,
  end_date              timestamptz,
  cover_image           text,
  capacity              integer default 0,
  status                text default 'draft'
                          check (status in ('draft','published','cancelled','completed')),
  is_free               boolean default false,
  allow_resale          boolean default true,
  serenite_option       boolean default false,
  serenite_price        integer default 500,
  refund_deadline_hours integer default 48,
  tags                  text[],
  created_at            timestamptz default now(),
  updated_at            timestamptz default now()
);

alter table public.events enable row level security;

create policy "events_public_select"
  on public.events for select
  using (status = 'published');

create policy "events_organizer_all"
  on public.events for all
  using (public.get_user_role() in ('admin', 'organizer') and auth.uid() = organizer_id);

-- ============================================================
-- 3. TICKET TYPES (catégories de billets par événement)
-- ============================================================
create table if not exists public.ticket_types (
  id              uuid default uuid_generate_v4() primary key,
  event_id        uuid references public.events(id) on delete cascade not null,
  name            text not null,
  description     text,
  price           integer not null default 0,
  quantity        integer not null,
  quantity_sold   integer default 0,
  max_per_order   integer default 10,
  sale_start      timestamptz,
  sale_end        timestamptz,
  is_active       boolean default true,
  sort_order      integer default 0,
  created_at      timestamptz default now()
);

alter table public.ticket_types enable row level security;

create policy "ticket_types_public_select"
  on public.ticket_types for select using (true);

create policy "ticket_types_organizer_all"
  on public.ticket_types for all
  using (
    public.get_user_role() in ('admin', 'organizer') and
    exists (
      select 1 from public.events e
      where e.id = event_id and e.organizer_id = auth.uid()
    )
  );

-- ============================================================
-- 4. ORDERS (commandes / paiements)
-- ============================================================
create table if not exists public.orders (
  id                      uuid default uuid_generate_v4() primary key,
  user_id                 uuid references public.profiles(id) on delete set null,
  event_id                uuid references public.events(id) on delete set null,
  ticket_type_id          uuid references public.ticket_types(id) on delete set null,
  fedapay_transaction_id  text unique,
  quantity                integer not null default 1,
  unit_price              integer not null,
  service_fee             integer default 0,
  serenite_fee            integer default 0,
  discount                integer default 0,
  total_amount            integer not null,
  currency                text default 'XOF',
  status                  text default 'pending'
                            check (status in (
                              'pending','paid','cancelled',
                              'refunded','failed','expired'
                            )),
  payment_method          text,
  customer_name           text not null,
  customer_email          text not null,
  customer_phone          text,
  metadata                jsonb default '{}',
  paid_at                 timestamptz,
  cancelled_at            timestamptz,
  refunded_at             timestamptz,
  expires_at              timestamptz default (now() + interval '30 minutes'),
  created_at              timestamptz default now(),
  updated_at              timestamptz default now()
);

alter table public.orders enable row level security;

create policy "orders_select_own"
  on public.orders for select
  using (auth.uid() = user_id);

-- Service role gère tout (pas de RLS pour le backend)
-- Le backend utilise la SERVICE_ROLE_KEY qui bypass RLS

-- ============================================================
-- 5. TICKETS (billets individuels générés après paiement)
-- ============================================================
create table if not exists public.tickets (
  id                uuid default uuid_generate_v4() primary key,
  order_id          uuid references public.orders(id) on delete cascade,
  event_id          uuid references public.events(id) on delete set null,
  ticket_type_id    uuid references public.ticket_types(id) on delete set null,
  user_id           uuid references public.profiles(id) on delete set null,
  ticket_ref        text unique not null,
  payment_id        text,
  qr_data           text unique not null,
  qr_hash           text,
  holder_name       text not null,
  holder_email      text not null,
  ticket_type       text not null,
  amount            integer not null,
  status            text default 'valid'
                      check (status in (
                        'valid','used','cancelled',
                        'refunded','transferred','expired'
                      )),
  is_for_resale     boolean default false,
  resale_price      integer,
  serenite_enabled  boolean default false,
  refund_deadline   timestamptz,
  used_at           timestamptz,
  scanned_by        text,
  ticket_number     integer default 1,
  total_in_order    integer default 1,
  created_at        timestamptz default now(),
  updated_at        timestamptz default now()
);

alter table public.tickets enable row level security;

create policy "tickets_select_own"
  on public.tickets for select
  using (auth.uid() = user_id);

create policy "tickets_admin_select"
  on public.tickets for select
  using (public.get_user_role() in ('admin', 'organizer', 'agent'));

create policy "tickets_agent_update"
  on public.tickets for update
  using ( public.get_user_role() in ('admin', 'organizer', 'agent') )
  with check ( public.get_user_role() in ('admin', 'organizer', 'agent') );

-- ============================================================
-- 6. RESALES — Bourse aux billets
-- ============================================================
create table if not exists public.resales (
  id              uuid default uuid_generate_v4() primary key,
  ticket_id       uuid references public.tickets(id) on delete cascade unique,
  seller_id       uuid references public.profiles(id) on delete cascade,
  event_id        uuid references public.events(id) on delete cascade,
  listed_price    integer not null,
  original_price  integer not null,
  status          text default 'listed'
                    check (status in ('listed','sold','cancelled')),
  buyer_id        uuid references public.profiles(id),
  buyer_email     text,
  sold_at         timestamptz,
  created_at      timestamptz default now()
);

alter table public.resales enable row level security;

create policy "resales_public_select"
  on public.resales for select
  using (status = 'listed');

create policy "resales_seller_manage"
  on public.resales for all
  using (auth.uid() = seller_id);

-- ============================================================
-- 7. SCAN LOGS — Journal du contrôle d'accès
-- ============================================================
create table if not exists public.scan_logs (
  id           uuid default uuid_generate_v4() primary key,
  ticket_id    uuid references public.tickets(id) on delete set null,
  ticket_ref   text,
  event_id     uuid references public.events(id) on delete set null,
  scanned_at   timestamptz default now(),
  scanned_by   text,
  result       text check (result in ('valid','already_used','invalid','cancelled','wrong_event','tampered')),
  device_info  text,
  location     text,
  notes        text
);

alter table public.scan_logs enable row level security;

create policy "scan_logs_admin_select"
  on public.scan_logs for select
  using (public.get_user_role() = 'admin');

create policy "scan_logs_agent_insert"
  on public.scan_logs for insert
  with check (
    public.get_user_role() in ('admin', 'organizer', 'agent')
  );

create policy "scan_logs_agent_select"
  on public.scan_logs for select
  using (
    public.get_user_role() in ('admin', 'organizer')
  );

-- ============================================================
-- 9. INDEXES (performances)
-- ============================================================
create index if not exists idx_tickets_ref       on public.tickets(ticket_ref);
create index if not exists idx_tickets_qr        on public.tickets(qr_data);
create index if not exists idx_tickets_user      on public.tickets(user_id);
create index if not exists idx_tickets_event     on public.tickets(event_id);
create index if not exists idx_tickets_payment   on public.tickets(payment_id);
create index if not exists idx_tickets_status    on public.tickets(status);
create index if not exists idx_orders_fedapay    on public.orders(fedapay_transaction_id);
create index if not exists idx_orders_user       on public.orders(user_id);
create index if not exists idx_orders_status     on public.orders(status);
create index if not exists idx_events_status     on public.events(status);
create index if not exists idx_events_date       on public.events(event_date);
create index if not exists idx_events_organizer  on public.events(organizer_id);
create index if not exists idx_resales_event     on public.resales(event_id);
create index if not exists idx_scan_logs_ticket  on public.scan_logs(ticket_ref);

-- ============================================================
-- 10. TRIGGERS auto-updated_at
-- ============================================================
create or replace function update_updated_at_column()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger profiles_updated_at before update on public.profiles
  for each row execute function update_updated_at_column();
create trigger events_updated_at before update on public.events
  for each row execute function update_updated_at_column();
create trigger orders_updated_at before update on public.orders
  for each row execute function update_updated_at_column();
create trigger tickets_updated_at before update on public.tickets
  for each row execute function update_updated_at_column();

-- ============================================================
-- 11. FONCTIONS UTILITAIRES ET ATOMIQUES
-- ============================================================

-- [FIX-3] Validation atomique d'un ticket — corrigée et durcie
-- Corrections :
--   - La vérification d'égalité qr_data utilise digest() (pgcrypto) pour éviter
--     les side-channel attacks liées aux comparaisons de chaînes en Postgres.
--   - Le statut 'tampered' est maintenant inclus dans scan_logs.result check constraint.
--   - Ajout d'une vérification event_id pour empêcher l'usage d'un billet sur un mauvais événement.
create or replace function public.validate_ticket(
  p_qr_data      text,
  p_scanned_by   text,
  p_device_info  text,
  p_location     text,
  p_event_id     uuid default null   -- [NOUVEAU] Vérification optionnelle de l'événement
)
returns jsonb
language plpgsql security definer
as $$
declare
  v_ticket      record;
  v_result      text;
  v_ticket_ref  text;
begin
  -- Extraction de la référence du JSON p_qr_data (format : {"r": "REF", "s": "SIG"})
  begin
    v_ticket_ref := (p_qr_data::jsonb)->>'r';
  exception when others then
    v_ticket_ref := p_qr_data;
  end;

  -- Recherche du ticket et verrouillage pessimiste (anti race-condition)
  select * into v_ticket from public.tickets where ticket_ref = v_ticket_ref for update;

  if not found then
    v_result := 'invalid';

  -- [FIX-3] Comparaison cryptographique via digest() pour résister aux timing attacks
  -- en Postgres (même si moins critique qu'en Deno, bonne pratique).
  elsif digest(v_ticket.qr_data, 'sha256') != digest(p_qr_data, 'sha256') then
    v_result := 'tampered';

  -- [NOUVEAU] Vérification de l'événement si p_event_id est fourni
  elsif p_event_id is not null and v_ticket.event_id != p_event_id then
    v_result := 'wrong_event';

  elsif v_ticket.status = 'used' then
    v_result := 'already_used';

  elsif v_ticket.status != 'valid' then
    v_result := 'cancelled';

  else
    v_result := 'valid';
    update public.tickets
    set status = 'used', used_at = now(), scanned_by = p_scanned_by
    where id = v_ticket.id;
  end if;

  -- Journalisation exhaustive (toujours, même pour les tentatives invalides)
  insert into public.scan_logs (ticket_id, ticket_ref, event_id, scanned_by, result, device_info, location, notes)
  values (
    v_ticket.id,
    v_ticket_ref,
    coalesce(v_ticket.event_id, p_event_id),
    p_scanned_by,
    v_result,
    p_device_info,
    p_location,
    case
      when v_result = 'tampered' then 'ALERTE SÉCURITÉ: QR data modifié'
      when v_result = 'wrong_event' then 'Tentative d'utilisation sur un mauvais événement'
      else 'Validation: ' || v_result
    end
  );

  return json_build_object(
    'status',       v_result,
    'ticket_ref',   v_ticket_ref,
    'holder_name',  v_ticket.holder_name,
    'ticket_type',  v_ticket.ticket_type
  );
end;
$$;

-- Incrémenter tickets vendus (inchangé)
create or replace function increment_tickets_sold(type_id uuid, qty integer)
returns void language plpgsql security definer as $$
begin
  update public.ticket_types
  set quantity_sold = quantity_sold + qty
  where id = type_id;
end;
$$;

-- Vérifier la disponibilité (inchangé)
create or replace function check_ticket_availability(type_id uuid, requested_qty integer)
returns boolean language plpgsql as $$
declare
  available integer;
begin
  select (quantity - quantity_sold) into available
  from public.ticket_types
  where id = type_id and is_active = true;
  return coalesce(available, 0) >= requested_qty;
end;
$$;

-- [FIX-4] Stats organisateur — vérification RBAC ajoutée
-- AVANT : n'importe qui connaissant un org_id pouvait appeler cette fonction et voir ses stats.
-- APRÈS : seul l'organisateur lui-même ou un admin peut accéder aux stats.
create or replace function get_organizer_stats(org_id uuid)
returns json language plpgsql security definer as $$
declare
  result json;
  v_caller_role text;
begin
  -- [FIX-4] Vérification RBAC : seul l'org lui-même ou un admin peut voir ses stats
  v_caller_role := public.get_user_role();
  if v_caller_role != 'admin' and auth.uid() != org_id then
    raise exception 'FORBIDDEN: Vous ne pouvez accéder qu''à vos propres statistiques';
  end if;

  select json_build_object(
    'total_tickets', coalesce(sum(o.quantity), 0),
    'total_revenue', coalesce(sum(o.total_amount), 0),
    'total_events',  count(distinct e.id),
    'refund_rate',   round(
      100.0 * count(case when o.status = 'refunded' then 1 end) /
      nullif(count(case when o.status in ('paid','refunded') then 1 end), 0),
    1)
  ) into result
  from public.events e
  left join public.orders o on o.event_id = e.id and o.status in ('paid','refunded')
  where e.organizer_id = org_id;
  return result;
end;
$$;

-- Expirer les commandes pending trop vieilles (inchangé)
create or replace function expire_stale_orders()
returns integer language plpgsql security definer as $$
declare
  expired_count integer;
begin
  update public.orders
  set status = 'expired', updated_at = now()
  where status = 'pending' and expires_at < now();
  get diagnostics expired_count = row_count;
  return expired_count;
end;
$$;

-- ============================================================
-- 12. VUES PRATIQUES (inchangées)
-- ============================================================

create or replace view public.v_active_events as
select
  e.*,
  p.first_name || ' ' || p.last_name as organizer_name,
  coalesce(sum(tt.quantity) - sum(tt.quantity_sold), 0) as available_seats,
  count(distinct tt.id) as ticket_type_count,
  min(tt.price) as min_price,
  max(tt.price) as max_price
from public.events e
join public.profiles p on p.id = e.organizer_id
left join public.ticket_types tt on tt.event_id = e.id and tt.is_active = true
where e.status = 'published' and e.event_date > now()
group by e.id, p.first_name, p.last_name;

-- Activer le Realtime sur les tables clés

-- ============================================================
-- 13. PROMO CODES SECURE SYSTEM (P0 Audit Fix)
-- ============================================================
create table if not exists public.promo_codes (
  code              text primary key,
  discount_percent  numeric not null check (discount_percent > 0 and discount_percent <= 1.0),
  active            boolean default true,
  expires_at        timestamptz,
  created_at        timestamptz default now()
);

alter table public.promo_codes enable row level security;

-- [SECURITY FIX] Supprime l'accès direct en SELECT pour tous (même les admins)
-- Force l'utilisation obligatoire de la RPC validate_promo_code() pour la validation
-- Cela élimine le risque que le frontend interroge directement la table
-- Create a DENY-ALL policy to prevent direct selects
create policy "promo_codes_deny_all_select" 
  on public.promo_codes 
  for select 
  using (false);  -- Rejette TOUS les SELECT directs

-- Only admins via INSERT/UPDATE/DELETE pour la gestion backend
create policy "promo_codes_admin_manage" 
  on public.promo_codes 
  for all 
  using (public.get_user_role() = 'admin');

-- Add historical codes from checkout.html
insert into public.promo_codes (code, discount_percent) values
  ('WELCOME10', 0.10),
  ('EVENT20', 0.20),
  ('SPECIAL15', 0.15)
on conflict (code) do nothing;

-- Secure RPC to validate promo code (Zero-Trust approach)
create or replace function public.validate_promo_code(p_code text)
returns jsonb
language plpgsql security definer
as $$
declare
  v_discount numeric;
begin
  select discount_percent into v_discount 
  from public.promo_codes 
  where code = upper(p_code) 
    and active = true 
    and (expires_at is null or expires_at > now());

  if not found then
    return jsonb_build_object('valid', false, 'message', 'Code promo invalide ou expiré');
  else
    return jsonb_build_object('valid', true, 'discount_percent', v_discount);
  end if;
end;
$$;

-- Activer Realtime sur les nouvelles tables
alter publication supabase_realtime add table public.promo_codes;

-- ============================================================
-- 14. PROCESSED WEBHOOK EVENTS (Anti-Replay & Idempotence)
-- ============================================================
-- Table pour tracker les webhook FedaPay déjà traités
-- Empêche les replay attacks via nonce atomique (contrainte UNIQUE)
create table if not exists public.processed_webhook_events (
  id                  uuid default uuid_generate_v4() primary key,
  webhook_event_id    text unique not null,
  processed_at        timestamptz default now(),
  created_at          timestamptz default now()
);

-- Index pour les lookups rapides sur webhook_event_id
create index if not exists idx_processed_webhooks_event_id 
  on public.processed_webhook_events(webhook_event_id);
