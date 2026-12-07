# Supabase RLS waivers — post-setup.sql tables

Record for Item 4 (data isolation): every Supabase table created after
`setup.sql` either carries row-level security with owner-scoped policies
in `migrations/0067_rls_backstop_post_setup_tables.sql`, or appears in
this waiver record with its reason. **No silent gaps.**

A waiver here does **not** mean "unprotected": each waived table has RLS
**enabled with no policies** in 0067, which denies all anon and
authenticated PostgREST access outright. The API's service-role client
(which is how every route reaches these tables today) bypasses RLS by
design and is unaffected. A waiver only records why no *owner-scoped*
policy exists for the table.

| Table | Source | Waiver reason |
|---|---|---|
| `data_migrations` | 0054_visual_bucs_hundreds | Migration bookkeeping (name + applied_at). No user data exists to scope. |
| `referral_contests` | 0059_referral_tables | Global contest definitions (one row per contest month). No per-user rows; leaderboards are computed and served by the API via the service role. |
| `bow_challenge_config` | 0060_bow_race | Singleton admin configuration (id = 1). No user data; admin reads/writes go through the service role. |
| `bow_race_months` | 0060_bow_race | Site-wide monthly race counter, one row per calendar month. `winner_user_id` is an outcome the API publishes, not a per-user record a caller owns. |
| `waitlist_invites` | 0061_waitlist_invites | Invite attribution keyed by **email** (`inviter_email` / `invitee_email`), not by `auth.uid()` — an owner policy cannot be expressed. Deny-all direct access is strictly stronger than any policy here; only `routes/waitlist.ts` (service role) touches the table. |

Tables **not** waived (RLS + policies in 0067): `wheel_spins`,
`nfc_profiles`, `nfc_card_orders`, `nfc_order_cards`, `jewelry_orders`,
`referral_codes`, `referrals`, `referral_payouts`, `referral_milestones`,
`referral_contest_prizes`, `creator_profiles`.

Tables already covered before 0067 (no waiver needed): the 9 setup.sql
tables (`profiles`, `projects`, `artist_vaults`, `waitlist`,
`generated_clips`, `project_drafts`, `credit_usage`, `generation_history`,
`stripe_payments`) — the projects UPDATE policy is repaired in
`migrations/0066_projects_rls_update_policy_fix.sql`.
