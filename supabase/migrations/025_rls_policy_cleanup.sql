-- ═══════════════════════════════════════════════════════════════════════════
-- 025 RLS 정책 정리
--   운영 DB 반영 완료: 2026-12-23 (rollback 테스트 통과 후 commit)
--   2) calendar_sources·lunch_skips·daily_memos의 "OR user_id IS NULL" 정책 제거
--      (anon·로그인 사용자가 user_id 없는 행을 넣고 읽을 수 있던 구멍)
--   3) newsletters 잠금: 앱 미사용·0행 → RLS 켜고 정책 없음 + anon·authenticated 권한 회수 (service_role만)
--   4) 같은 조건의 중복 정책 정리: 테이블마다 소유자 일치 정책 1개 (public 정책 27 → 9)
--   검증: 사용자 8명(anon 포함) × 9개 테이블의 보이는 행 수가 변경 전후 동일, 앱 저장 경로 정상
--   전제: anon·authenticated는 대부분 테이블에 전체 권한(arwdDxtm)이 있어 RLS 정책이 유일한 보호막
--   백업: backup.policies_20261223 (기존 정책 27개), backup.table_acl_20261223 (테이블 권한)
--   재실행하면 백업 테이블이 이미 있어 실패하고 전부 롤백됨(안전).
-- ═══════════════════════════════════════════════════════════════════════════

begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- 0) 현재 정책·권한 백업 (복원용)
create table backup.policies_20261223 as
  select schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
    from pg_policies where schemaname = 'public';
create table backup.table_acl_20261223 as
  select relname, relacl::text as acl, relrowsecurity
    from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r';

-- [2] OR user_id IS NULL 정책 제거 (같은 테이블의 ALL 정책이 auth.uid() = user_id로 계속 보호)
drop policy "Users can view their own calendar sources"   on public.calendar_sources;
drop policy "Users can insert their own calendar sources" on public.calendar_sources;
drop policy "Users can update their own calendar sources" on public.calendar_sources;
drop policy "Users can delete their own calendar sources" on public.calendar_sources;

drop policy "Users can view their own lunch skips"   on public.lunch_skips;
drop policy "Users can insert their own lunch skips" on public.lunch_skips;
drop policy "Users can delete their own lunch skips" on public.lunch_skips;

drop policy "Users can view their own memos"          on public.daily_memos;
drop policy "Users can insert/update their own memos" on public.daily_memos;
drop policy "Users can update their own memos"        on public.daily_memos;

-- [3] newsletters 잠금 (앱 미사용): RLS 켜고 정책 없음 + 클라이언트 역할 권한 회수
--     service_role(서버·Edge Function)은 RLS를 우회하므로 서버 쪽 사용은 그대로 가능
alter table public.newsletters enable row level security;
revoke all on public.newsletters from anon, authenticated;

-- [4] 같은 조건의 중복 정책 정리 (테이블마다 ALL 정책 1개만 남김)
drop policy "Users can view their own all-day events"   on public.all_day_events;
drop policy "Users can insert their own all-day events" on public.all_day_events;
drop policy "Users can update their own all-day events" on public.all_day_events;
drop policy "Users can delete their own all-day events" on public.all_day_events;

drop policy "Users can access their own daily notes"  on public.daily_notes;
drop policy "Users can access their own todo details" on public.todo_details;
drop policy "Users can access their own todos"        on public.todos;
-- user_categories: anon 권한이 없어 public 역할 정책과 authenticated 정책의 효과가 같음 → authenticated 쪽만 유지
drop policy "Users can manage their own user_categories" on public.user_categories;

-- 검증: 대상 테이블마다 정책 1개, 조건은 소유자 일치만
do $$
declare r record; bad text := '';
begin
  for r in
    select t.tbl, count(p.policyname) n,
           bool_and(coalesce(p.qual, '') ~ '^\(\(?( SELECT )?auth\.uid\(\)( AS uid\))? = user_id\)$') ok
      from unnest(array['all_day_events','calendar_sources','daily_memos','daily_notes','lunch_skips',
                        'todos','todo_details','user_categories','push_subscriptions']) t(tbl)
      left join pg_policies p on p.schemaname = 'public' and p.tablename = t.tbl
     group by t.tbl
  loop
    if r.n <> 1 or not r.ok then bad := bad || format('%s(n=%s ok=%s) ', r.tbl, r.n, r.ok); end if;
  end loop;
  if bad <> '' then raise exception '정책 검증 실패: %', bad; end if;
  if exists (select 1 from pg_policies where schemaname = 'public' and (qual ilike '%user_id IS NULL%' or with_check ilike '%user_id IS NULL%')) then
    raise exception 'user_id IS NULL 조건이 남아 있음';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.newsletters'::regclass) then
    raise exception 'newsletters RLS 꺼짐';
  end if;
end $$;

commit;
notify pgrst, 'reload schema';
