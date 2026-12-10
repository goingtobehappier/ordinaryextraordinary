-- 기간 업무의 날짜별 개별 완료 (Per-date Completion)
--
-- 기존: 기간 업무(시작일~종료일)는 어느 날짜에서 체크해도 시작일(date)에 완료를 기록 → 기간 전체가 완료로 보임
-- 변경: 기간 업무는 체크한 그 날짜만 todos.completed_dates에 기록. 컬럼은 001에서 이미 있음
--   - 하루짜리 단일 일정: 지금처럼 date에 기록
--   - 반복 일정: 지금처럼 회차 날짜에 기록
--   - 기간 업무 전체 완료(이동 필요·금요일 이관 제외 기준) = 종료일(end_date)이 완료
--
-- 주의: 운영 DB의 completed_dates는 text[] ('YYYY-MM-DD' 문자열 배열)
--   → date 값과 비교할 때는 to_char(..., 'YYYY-MM-DD')로 문자열로 바꿔 비교하고,
--     날짜 계산이 필요하면 요소를 ::date로 바꿔 계산한 뒤 다시 문자열로 저장
--
-- 1) 시작일(date)만 바뀌고 completed_dates를 함께 보내지 않은 UPDATE(금요일 이관 등)는
--    날짜별 완료를 같은 일수만큼 옮기고, 기간 밖 날짜는 지움
-- 2) 레거시 is_completed: 기간 업무는 종료일 완료 여부
-- 3) 금요일 자동 이관: 기간 업무는 종료일이 완료되지 않았으면 이관 대상
-- 4) 기존 데이터 변환(1회만): 시작일에만 완료가 찍힌 기간 업무
--    → 시작일부터 어제(KST)까지(종료일을 넘지 않음, 최소 시작일)를 날짜별 완료로 펼침
--
-- Supabase SQL Editor에서 통째로 실행하세요. 여러 번 실행해도 안전합니다.

begin;

-- ───────────── 1) 날짜별 완료 옮기기·정리 ─────────────
-- todos_keep_range(019) 다음, todos_shift_time_overrides(020)·todos_sync_legacy 전에 실행되도록 이름 순서를 맞춤
create or replace function public.todos_shift_completed_dates()
returns trigger
language plpgsql as $$
declare
  delta int := 0;
begin
  if new.completed_dates is null then
    new.completed_dates := '{}';
  end if;

  -- 기간 업무에만 적용 (하루짜리·반복 일정은 기존 규칙 그대로)
  if new.repeat <> 'none' or new.end_date is null then
    return new;
  end if;

  if tg_op = 'UPDATE'
     and old.end_date is not null
     and new.date is distinct from old.date
     and new.completed_dates is not distinct from old.completed_dates then
    delta := new.date - old.date;
  end if;

  -- text[] → date로 바꿔 옮기고, 기간 안의 날짜만 'YYYY-MM-DD' 문자열로 다시 저장
  select coalesce(array_agg(distinct to_char(x.d, 'YYYY-MM-DD')
                            order by to_char(x.d, 'YYYY-MM-DD')), '{}'::text[])
    into new.completed_dates
    from (
      select c::date + delta as d
        from unnest(new.completed_dates::text[]) as c
       where c ~ '^\d{4}-\d{2}-\d{2}$'
    ) as x
   where x.d between new.date and new.end_date;

  return new;
end $$;

drop trigger if exists todos_shift_completed_dates on public.todos;
create trigger todos_shift_completed_dates
  before insert or update on public.todos
  for each row execute function public.todos_shift_completed_dates();

-- ───────────── 2) 레거시 is_completed ─────────────
create or replace function public.todos_sync_legacy()
returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    -- 앱은 due_date를 보내지 않음(null) → 외부에서 due_date만 넣은 경우에만 적용
    if new.due_date is not null then
      new.date := new.due_date::date;
    end if;
  elsif new.due_date is distinct from old.due_date and new.date is not distinct from old.date then
    -- due_date만 고친 경우
    if new.due_date is not null then
      new.date := new.due_date::date;
    end if;
  end if;

  new.due_date     := new.date;
  -- 기간 업무는 종료일이 완료되어야 전체 완료
  new.is_completed := coalesce(
    to_char(coalesce(new.end_date, new.date), 'YYYY-MM-DD') = any (new.completed_dates::text[]),
    false);
  new.updated_at   := now();
  return new;
end $$;

-- ───────────── 3) 금요일 자동 이관: 기간 업무는 종료일 완료 기준 ─────────────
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
       and not (to_char(coalesce(t.end_date, t.date), 'YYYY-MM-DD')
                = any (coalesce(t.completed_dates::text[], '{}'::text[])))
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

-- ───────────── 4) 기존 데이터 변환 (1회만) ─────────────
do $$
declare
  kst_yesterday date := (now() at time zone 'Asia/Seoul')::date - 1;
begin
  if coalesce(col_description('public.todos'::regclass,
       (select attnum from pg_attribute where attrelid = 'public.todos'::regclass and attname = 'completed_dates')), '')
     like '%per-date-v1%' then
    return;
  end if;

  update public.todos t
     set completed_dates = (
       select coalesce(array_agg(to_char(g, 'YYYY-MM-DD') order by g), '{}'::text[])
         from generate_series(t.date, greatest(t.date, least(t.end_date, kst_yesterday)), interval '1 day') as g
     )
   where t.repeat = 'none'
     and t.end_date is not null
     and t.end_date > t.date
     and t.completed_dates::text[] = array[to_char(t.date, 'YYYY-MM-DD')];

  comment on column public.todos.completed_dates is
    '완료한 날짜 목록(YYYY-MM-DD). 하루짜리 = date, 반복 = 회차 날짜, 기간 업무 = 체크한 각 날짜 (per-date-v1)';
end $$;

commit;

-- PostgREST 스키마 캐시 갱신
notify pgrst, 'reload schema';
