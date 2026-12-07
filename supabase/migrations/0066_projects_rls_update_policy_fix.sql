-- 0066: Fix the projects RLS UPDATE policy (Item 4 data-isolation backstop).
--
-- WHY THIS EXISTS: artifacts/api-server/src/routes/projects.ts records
-- in-code that "the projects table's RLS UPDATE policy is broken/missing
-- (updates via the user-scoped client silently no-op with 0 rows affected,
-- no error)" — the PATCH handler works around it with the service-role
-- client after an ownership-verified read. In supabase/setup.sql the
-- UPDATE policy as written is:
--     create policy "Users can update own projects"
--       on projects for update
--       using (auth.uid() = user_id);
-- It carries NO WITH CHECK, so the post-update row is unconstrained: a
-- user-scoped UPDATE could move a row to another user_id (the USING
-- clause only gates which rows are visible to the update, not what they
-- become). This file re-creates the policy in setup.sql's intended shape
-- — auth.uid() = user_id for BOTH USING and WITH CHECK — and re-asserts
-- that RLS is enabled on the table.
--
-- SAME DEFECT CLASS, SAME FIX: setup.sql's UPDATE policies for profiles,
-- artist_vaults, generated_clips, project_drafts and generation_history
-- also omit WITH CHECK. They are completed identically below (owner
-- column: profiles.id, the rest user_id). No other setup.sql policy is
-- touched by this file.
--
-- Run once in the Supabase SQL Editor (Dashboard → SQL Editor → paste →
-- Run). Safe to re-run: DROP POLICY IF EXISTS + CREATE POLICY, and
-- ENABLE ROW LEVEL SECURITY is idempotent — the established setup.sql
-- port style.

-- ─────────────────────────── PROJECTS ───────────────────────────

alter table projects enable row level security;

drop policy if exists "Users can update own projects" on projects;

create policy "Users can update own projects"
  on projects for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- ─────────── SIBLING UPDATE POLICIES: WITH CHECK COMPLETION ───────────

alter table profiles enable row level security;

drop policy if exists "Users can update own profile" on profiles;

create policy "Users can update own profile"
  on profiles for update
  using (auth.uid() = id)
  with check (auth.uid() = id);

alter table artist_vaults enable row level security;

drop policy if exists "Users can update own artist vaults" on artist_vaults;

create policy "Users can update own artist vaults"
  on artist_vaults for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

alter table generated_clips enable row level security;

drop policy if exists "Users can update own generated clips" on generated_clips;

create policy "Users can update own generated clips"
  on generated_clips for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

alter table project_drafts enable row level security;

drop policy if exists "Users can update own drafts" on project_drafts;

create policy "Users can update own drafts"
  on project_drafts for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

alter table generation_history enable row level security;

drop policy if exists "Users can update own generation history" on generation_history;

create policy "Users can update own generation history"
  on generation_history for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
