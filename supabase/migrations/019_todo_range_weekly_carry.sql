-- 기간 업무(시작일~종료일) + 금요일 잔여 업무 자동 이관
--
-- 1) todos.end_date: 반복 없는 업무의 종료일(포함). null이면 하루짜리 업무
--    - 날짜(date)만 바뀌고 end_date를 함께 보내지 않은 UPDATE(드래그 이동·O.E. Buddy 이월 등)는
--      트리거가 같은 일수만큼 end_date도 옮겨 기간 길이를 유지
--    - 종료일이 시작일 이하이거나 반복 일정이면 null로 정리
--
-- 2) 금요일 자동 이관: 매주 금요일 23:50 KST에 이번 주(월~금) 미완료 단일 업무를 다음 주 월요일로 이동
--    - 대상: weekly_carry_settings에 등록(enabled)된 사용자
--    - 제외: 1차 태그(category)가 excluded_categories(기본 '개인')인 업무, 반복 일정, 완료한 업무,
--            종료일이 토·일요일까지 걸친 기간 업무
--    - 시간(start_time·end_time)은 그대로 유지, 기간 업무는 길이를 유지한 채 이동
--    - 여러 번 실행해도 안전 (이미 옮긴 업무는 이번 주 범위 밖)
--
-- Supabase SQL Editor에서 통째로 실행하세요. 여러 번 실행해도 안전합니다.

begin;

-- ───────────── 1) 기간 업무 ─────────────
alter table public.todos add column if not exists end_date date;

create or replace function public.todos_keep_range()
returns trigger
language plpgsql as $$
begin
  if tg_op = 'UPDATE'
     and new.date is distinct from old.date
     and new.end_date is not distinct from old.end_date
     and old.end_date is not null then
    new.end_date := old.end_date + (new.date - old.date);
  end if;
  if new.end_date is not null and (new.end_date <= new.date or new.repeat <> 'none') then
    new.end_date := null;
  end if;
  return new;
end $$;

drop trigger if exists todos_keep_range on public.todos;
create trigger todos_keep_range
  before insert or update on public.todos
  for each row execute function public.todos_keep_range();

create index if not exists todos_user_end_date_idx on public.todos (user_id, end_date) where end_date is not null;

-- ───────────── 2) 금요일 잔여 업무 이관 ─────────────
create table if not exists public.weekly_carry_settings (
  user_id             uuid primary key references auth.users (id) on delete cascade,
  enabled             boolean not null default true,
  excluded_categories text[] not null default array['개인'],
  created_at          timestamptz not null default now()
);
alter table public.weekly_carry_settings enable row level security;
revoke all on public.weekly_carry_settings from anon, authenticated;

-- 자동 배치(017)를 쓰는 사용자는 이관도 기본으로 켬
insert into public.weekly_carry_settings (user_id)
select user_id from public.auto_schedule_settings
on conflict (user_id) do nothing;

/**
 * p_friday가 속한 주(월~금)의 미완료 업무 태그 업무를 다음 주 월요일로 이동. 옮긴 건수 반환.
 * p_friday를 비우면 오늘(KST) 기준 가장 최근 금요일
 */
create or replace function public.carry_over_friday(p_friday date default null)
returns int
language plpgsql security definer set search_path = public as $$
declare
  today    date := (now() at time zone 'Asia/Seoul')::date;
  v_friday date;
  v_monday date;
  v_next   date;
  moved    int;
begin
  v_friday := coalesce(p_friday, today - ((extract(isodow from today)::int - 5 + 7) % 7));
  v_monday := v_friday - 4;
  v_next   := v_friday + 3;

  with targets as (
    select t.id
      from public.todos t
      join public.weekly_carry_settings s on s.user_id = t.user_id and s.enabled
     where t.repeat = 'none'
       and t.date between v_monday and v_friday
       and coalesce(t.end_date, t.date) <= v_friday
       and not (t.date = any (coalesce(t.completed_dates, '{}')))
       and not (t.category = any (s.excluded_categories))
  )
  update public.todos t
     set date = v_next,
         end_date = case when t.end_date is null then null else t.end_date + (v_next - t.date) end,
         completed_dates = '{}'
    from targets
   where t.id = targets.id;

  get diagnostics moved = row_count;
  return moved;
end $$;

revoke all on function public.carry_over_friday(date) from public, anon, authenticated;
grant execute on function public.carry_over_friday(date) to service_role;
grant select, insert, update, delete on public.weekly_carry_settings to service_role;

commit;

-- ───────────── 매주 금요일 23:50 KST (= 금요일 14:50 UTC) Cron ─────────────
create extension if not exists pg_cron with schema pg_catalog;

select cron.unschedule(jobid) from cron.job where jobname = 'carry-over-friday';
select cron.schedule('carry-over-friday', '50 14 * * 5', $$ select public.carry_over_friday() $$);

notify pgrst, 'reload schema';

-- 사용자 직접 등록 (자동 배치를 쓰지 않는 경우):
--   insert into public.weekly_carry_settings (user_id) values ('<내 user id>') on conflict do nothing;
-- 수동 실행 / 확인:
--   select public.carry_over_friday();
--   select * from cron.job_run_details where jobid = (select jobid from cron.job where jobname = 'carry-over-friday') order by start_time desc limit 5;
