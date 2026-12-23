-- ═══════════════════════════════════════════════════════════════════════════
-- 오이앱 RLS·스키마 점검 / 적용 스크립트 (Supabase SQL Editor용)
--
--   [1] 점검(읽기 전용)   : 그대로 실행해도 아무것도 바꾸지 않습니다.
--   [2] 적용(멱등)        : lunch_skips · calendar_sources RLS·기본값·인덱스를 다시 맞춥니다.
--                           여러 번 실행해도 안전합니다. 필요할 때만 [2] 블록을 선택해 실행하세요.
--   [3] 사용자 시뮬레이션 : 특정 사용자 권한으로 조회해 다른 사람 행이 안 보이는지 확인 (rollback으로 끝남)
--
-- 앱 오류 문구의 참조 코드(Mnnn) → supabase/migrations/nnn_*.sql
--   M004 004_details_notes_columns   M006 006_todo_details_fix     M007 007_calendar_sources
--   M008 008_lunch_skips             M009 009_lunch_skips_fix      M010 010_daily_notes_fix
--   M013 013_all_day_events          M014 014_user_categories      M018 018_repeat_quarterly_yearly
--   M019 019_todo_range_weekly_carry M020 020_todo_date_time_overrides
--   M022 022_todo_all_day            M023 023_all_day_events_off_day
-- ═══════════════════════════════════════════════════════════════════════════


-- ───────────────────────────── [1] 점검 ─────────────────────────────

-- 1-1. 앱 테이블 RLS 활성화 여부 → 모든 행 rls_enabled = true 여야 함
select c.relname as table_name,
       c.relrowsecurity as rls_enabled,
       c.relforcerowsecurity as rls_forced
  from pg_class c
 where c.relnamespace = 'public'::regnamespace
   and c.relkind = 'r'
   and c.relname in ('todos', 'todo_details', 'daily_notes', 'lunch_skips', 'calendar_sources',
                     'all_day_events', 'user_categories', 'push_subscriptions',
                     'push_alarm_log', 'auto_schedule_settings', 'weekly_carry_settings')
 order by 1;

-- 1-2. RLS가 꺼진 public 테이블 전체 (결과가 비어 있어야 함)
select relname as rls_disabled_table
  from pg_class
 where relnamespace = 'public'::regnamespace and relkind = 'r' and not relrowsecurity;

-- 1-3. 정책 목록 → 사용자 테이블마다 "auth.uid() = user_id" 조건(qual · with_check)이 있어야 함
select tablename, policyname, roles, cmd, qual, with_check
  from pg_policies
 where schemaname = 'public'
 order by tablename, policyname;

-- 1-4. RLS는 켜져 있지만 정책이 하나도 없는 테이블 (= 아무도 못 읽음. 서버 전용 테이블이면 정상)
select c.relname as no_policy_table
  from pg_class c
 where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relrowsecurity
   and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname);

-- 1-5. anon(비로그인) 권한이 남은 테이블 (결과가 비어 있어야 함)
select table_name, privilege_type
  from information_schema.role_table_grants
 where table_schema = 'public' and grantee = 'anon'
 order by 1, 2;

-- 1-6. user_id 비어 있는 행 (RLS 때문에 누구에게도 보이지 않는 고아 데이터) → 모두 0이어야 함
select 'todos' as t, count(*) from public.todos where user_id is null
union all select 'todo_details', count(*) from public.todo_details where user_id is null
union all select 'daily_notes', count(*) from public.daily_notes where user_id is null
union all select 'lunch_skips', count(*) from public.lunch_skips where user_id is null
union all select 'calendar_sources', count(*) from public.calendar_sources where user_id is null;

-- 1-7. 실제 스키마 확인 (앱은 lunch_skips.date · daily_notes.date만 사용)
--      date 컬럼이 is_nullable = NO 로 있어야 하고, 레거시 skip_date · note_date가 있으면 동기화 트리거가 있어야 함
select table_name, column_name, data_type, is_nullable, column_default
  from information_schema.columns
 where table_schema = 'public'
   and table_name in ('lunch_skips', 'daily_notes', 'calendar_sources')
 order by table_name, ordinal_position;

select event_object_table as table_name, trigger_name, action_timing, event_manipulation
  from information_schema.triggers
 where event_object_schema = 'public' and event_object_table in ('lunch_skips', 'daily_notes', 'calendar_sources')
 order by 1, 2;

-- 1-8. 날짜 unique 인덱스 (없으면 앱은 update → insert로 동작하지만 중복 행이 생길 수 있음)
select tablename, indexname, indexdef
  from pg_indexes
 where schemaname = 'public' and tablename in ('lunch_skips', 'daily_notes', 'calendar_sources')
 order by 1, 2;

-- 1-9. 태그 누락 위험 점검: 사용자별 todos 행 수 (1,000행 이상이면 예전 .limit() 조회에서 잘렸을 수 있음.
--      현재 앱은 1,000행 단위 range 페이지네이션으로 끝까지 읽음)
select user_id, count(*) as todo_rows,
       count(*) filter (where cardinality(tags) > 0) as rows_with_tags
  from public.todos
 group by user_id
 order by todo_rows desc;


-- ───────────────────────────── [2] 적용 (lunch_skips · calendar_sources) ─────────────────────────────
-- 필요할 때만 이 블록을 선택해 실행하세요. 데이터는 지우지 않습니다.

begin;

-- lunch_skips
alter table public.lunch_skips alter column user_id set default auth.uid();
alter table public.lunch_skips enable row level security;
revoke all on public.lunch_skips from anon;
grant select, insert, update, delete on public.lunch_skips to authenticated;
drop policy if exists "lunch_skips: owner only" on public.lunch_skips;
create policy "lunch_skips: owner only" on public.lunch_skips
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
create index if not exists lunch_skips_user_id_idx on public.lunch_skips (user_id);

-- calendar_sources
alter table public.calendar_sources alter column user_id set default auth.uid();
alter table public.calendar_sources enable row level security;
revoke all on public.calendar_sources from anon;
grant select, insert, update, delete on public.calendar_sources to authenticated;
drop policy if exists "calendar_sources: owner only" on public.calendar_sources;
create policy "calendar_sources: owner only" on public.calendar_sources
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
create index if not exists calendar_sources_user_id_idx on public.calendar_sources (user_id);

commit;

notify pgrst, 'reload schema';


-- ───────────────────────────── [3] 사용자 시뮬레이션 ─────────────────────────────
-- '<USER_UUID>'를 Authentication > Users의 실제 사용자 id로 바꿔 실행하세요.
-- 결과의 other_users 값이 모두 0이면 다른 사람 행이 보이지 않는 것입니다. 마지막 rollback으로 아무것도 남지 않습니다.

-- begin;
-- set local role authenticated;
-- select set_config('request.jwt.claims', json_build_object('sub', '<USER_UUID>', 'role', 'authenticated')::text, true);
-- select 'lunch_skips' as t, count(*) as visible, count(*) filter (where user_id <> '<USER_UUID>') as other_users from public.lunch_skips
-- union all
-- select 'calendar_sources', count(*), count(*) filter (where user_id <> '<USER_UUID>') from public.calendar_sources
-- union all
-- select 'todos', count(*), count(*) filter (where user_id <> '<USER_UUID>') from public.todos
-- union all
-- select 'daily_notes', count(*), count(*) filter (where user_id <> '<USER_UUID>') from public.daily_notes;
-- -- 다른 사용자 id로 쓰기 시도 → "new row violates row-level security policy" 오류가 나야 정상
-- -- insert into public.lunch_skips (user_id, date) values ('00000000-0000-0000-0000-000000000000', current_date);
-- rollback;
