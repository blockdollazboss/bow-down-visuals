-- 0067: RLS backstop for every Supabase table created after setup.sql
-- (Item 4 data-isolation backstop).
--
-- WHY THIS EXISTS: supabase/setup.sql enables RLS on exactly 9 tables.
-- The port files that followed it (0054–0065) created more tables and
-- added NO policies at all, so those tables have no database-level
-- isolation backstop: any anon/authenticated PostgREST access would be
-- governed by "RLS disabled" (fully open to the anon key) if a table
-- was created without RLS, and route code is the only barrier.
--
-- ACCESS FACT (verified per route file at the base tree): every table
-- below is reached ONLY through getSupabaseAdmin() (the service-role
-- client, which bypasses RLS by design). The frontend's only direct
-- Supabase table read is `profiles` (AuthContext). Enabling RLS here
-- therefore changes nothing for today's server paths; it denies direct
-- anon/authenticated access except where an owner/public policy below
-- expressly allows it — the backstop Item 4 was missing.
--
-- WAIVERS: tables with no per-user rows (or no auth.uid()-expressible
-- owner) get RLS enabled with NO policies — deny-all for anon and
-- authenticated, service role unaffected — and an explicit waiver with
-- its reason recorded in supabase/RLS_WAIVERS.md. No table is left as a
-- silent gap: every table created in 0054–0065 (plus wheel_spins, which
-- setup.sql itself created without enabling RLS) appears below or in
-- the waiver record.
--
-- Run once in the Supabase SQL Editor (Dashboard → SQL Editor → paste →
-- Run). Safe to re-run: DROP POLICY IF EXISTS + CREATE POLICY, and
-- ENABLE ROW LEVEL SECURITY is idempotent — the established setup.sql
-- port style. NOTE the TEXT owner columns (NFC + jewelry lines store
-- user_id as TEXT): their policies compare auth.uid()::text = user_id.

-- ─────────────────────────── WHEEL SPINS ───────────────────────────
-- Created by setup.sql AND 0054_bonus_columns; neither enabled RLS.

alter table wheel_spins enable row level security;

drop policy if exists "Users can read own wheel spins"   on wheel_spins;
drop policy if exists "Users can create own wheel spins" on wheel_spins;

create policy "Users can read own wheel spins"
  on wheel_spins for select
  using (auth.uid() = user_id);

create policy "Users can create own wheel spins"
  on wheel_spins for insert
  with check (auth.uid() = user_id);

-- ─────────────────────────── NFC (0057) ───────────────────────────

alter table nfc_profiles enable row level security;

drop policy if exists "Users can read own nfc profiles"   on nfc_profiles;
drop policy if exists "Users can create own nfc profiles" on nfc_profiles;
drop policy if exists "Users can update own nfc profiles" on nfc_profiles;
drop policy if exists "Users can delete own nfc profiles" on nfc_profiles;

create policy "Users can read own nfc profiles"
  on nfc_profiles for select
  using (auth.uid()::text = user_id);

create policy "Users can create own nfc profiles"
  on nfc_profiles for insert
  with check (auth.uid()::text = user_id);

create policy "Users can update own nfc profiles"
  on nfc_profiles for update
  using (auth.uid()::text = user_id)
  with check (auth.uid()::text = user_id);

create policy "Users can delete own nfc profiles"
  on nfc_profiles for delete
  using (auth.uid()::text = user_id);

-- Public tap reads (/c/:slug) go through the API's service-role client,
-- never direct PostgREST — so there is deliberately NO public policy.

alter table nfc_card_orders enable row level security;

drop policy if exists "Users can read own nfc card orders"   on nfc_card_orders;
drop policy if exists "Users can create own nfc card orders" on nfc_card_orders;

create policy "Users can read own nfc card orders"
  on nfc_card_orders for select
  using (auth.uid()::text = user_id);

create policy "Users can create own nfc card orders"
  on nfc_card_orders for insert
  with check (auth.uid()::text = user_id);

-- Order status changes are admin-only (service role) — no UPDATE policy.

alter table nfc_order_cards enable row level security;

drop policy if exists "Users can read own nfc order cards" on nfc_order_cards;

create policy "Users can read own nfc order cards"
  on nfc_order_cards for select
  using (exists (
    select 1 from nfc_card_orders o
    where o.id = nfc_order_cards.order_id
      and o.user_id = auth.uid()::text
  ));

-- Cards are minted by the service role at order time — no INSERT policy.

-- ─────────────────────── JEWELRY ORDERS (0058) ───────────────────────

alter table jewelry_orders enable row level security;

drop policy if exists "Users can read own jewelry orders"   on jewelry_orders;
drop policy if exists "Users can create own jewelry orders" on jewelry_orders;

create policy "Users can read own jewelry orders"
  on jewelry_orders for select
  using (auth.uid()::text = user_id);

create policy "Users can create own jewelry orders"
  on jewelry_orders for insert
  with check (auth.uid()::text = user_id);

-- Order status changes are admin-only (service role) — no UPDATE policy.

-- ─────────────────────── REFERRALS (0059) ───────────────────────

alter table referral_codes enable row level security;

drop policy if exists "Users can read own referral codes"   on referral_codes;
drop policy if exists "Users can create own referral codes" on referral_codes;

create policy "Users can read own referral codes"
  on referral_codes for select
  using (auth.uid() = user_id);

create policy "Users can create own referral codes"
  on referral_codes for insert
  with check (auth.uid() = user_id);

-- Code → user resolution for share links is service-role (og-preview);
-- there is deliberately NO public SELECT policy (it would list all codes).

alter table referrals enable row level security;

drop policy if exists "Users can read own referrals" on referrals;

create policy "Users can read own referrals"
  on referrals for select
  using (auth.uid() = referrer_user_id or auth.uid() = referee_user_id);

-- Referral rows are written by the service role (signup attribution,
-- webhook payouts) — no INSERT/UPDATE/DELETE policy.

alter table referral_payouts enable row level security;

drop policy if exists "Users can read own referral payouts" on referral_payouts;

create policy "Users can read own referral payouts"
  on referral_payouts for select
  using (exists (
    select 1 from referrals r
    where r.id = referral_payouts.referral_id
      and (r.referrer_user_id = auth.uid() or r.referee_user_id = auth.uid())
  ));

alter table referral_milestones enable row level security;

drop policy if exists "Users can read own referral milestones" on referral_milestones;

create policy "Users can read own referral milestones"
  on referral_milestones for select
  using (auth.uid() = referrer_user_id);

alter table referral_contest_prizes enable row level security;

drop policy if exists "Users can read own referral contest prizes" on referral_contest_prizes;

create policy "Users can read own referral contest prizes"
  on referral_contest_prizes for select
  using (auth.uid() = referrer_user_id);

-- ───────────────────── CREATOR PROFILES (0059) ─────────────────────
-- Public-by-design: profile pages are served by slug and the table
-- carries its own is_public flag — the public policy mirrors it.

alter table creator_profiles enable row level security;

drop policy if exists "Anyone can read public creator profiles" on creator_profiles;
drop policy if exists "Users can read own creator profile"      on creator_profiles;
drop policy if exists "Users can create own creator profile"    on creator_profiles;
drop policy if exists "Users can update own creator profile"    on creator_profiles;
drop policy if exists "Users can delete own creator profile"    on creator_profiles;

create policy "Anyone can read public creator profiles"
  on creator_profiles for select
  using (is_public = true);

create policy "Users can read own creator profile"
  on creator_profiles for select
  using (auth.uid() = user_id);

create policy "Users can create own creator profile"
  on creator_profiles for insert
  with check (auth.uid() = user_id);

create policy "Users can update own creator profile"
  on creator_profiles for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy "Users can delete own creator profile"
  on creator_profiles for delete
  using (auth.uid() = user_id);

-- ─────────── WAIVER TABLES: RLS ON, NO POLICIES (DENY-ALL) ───────────
-- Reasons are recorded in supabase/RLS_WAIVERS.md. Enabling RLS with no
-- policy denies every anon/authenticated request; the service role
-- (which all of today's routes use) bypasses RLS and is unaffected.

-- data_migrations (0054): migration bookkeeping, no user data.
alter table data_migrations enable row level security;

-- referral_contests (0059): global contest definitions, no per-user rows.
alter table referral_contests enable row level security;

-- bow_challenge_config (0060): singleton admin config, no user data.
alter table bow_challenge_config enable row level security;

-- bow_race_months (0060): site-wide monthly counter, one row per month.
alter table bow_race_months enable row level security;

-- waitlist_invites (0061): email-keyed PII — no auth.uid() owner exists
-- to scope a policy by; only the service-role API path may touch it.
alter table waitlist_invites enable row level security;
