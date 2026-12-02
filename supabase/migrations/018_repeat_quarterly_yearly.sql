-- 반복 고도화: 분기(3개월)·매년 반복 + '이번 일정만 변경' 예외 회차
--
--   1) todos.repeat CHECK 제약에 'quarterly', 'yearly' 추가
--   2) todos.skipped_dates 컬럼 추가: 반복 일정에서 제외한 회차 날짜 목록
--      ('이번 일정만 변경' → 해당 회차는 단일 일정으로 분리되고, 원래 반복 행에는 이 날짜가 기록됨)
--   3) 자동 배치 함수(017)가 새 반복 규칙과 제외 회차를 인식하도록 갱신
--
-- 반복 일정은 '마스터 1행 + 날짜 계산' 구조를 그대로 유지합니다 (회차별 행을 미리 만들지 않음).
-- Supabase SQL Editor에서 통째로 실행하세요. 여러 번 실행해도 안전합니다.

begin;

-- ── 1) 반복 값 허용 범위 ──
alter table public.todos drop constraint if exists todos_repeat_check;
alter table public.todos add constraint todos_repeat_check
  check (repeat in ('none', 'daily', 'weekdays', 'weekly', 'monthly', 'quarterly', 'yearly'));

-- ── 2) 제외 회차 ──
alter table public.todos add column if not exists skipped_dates date[] not null default '{}';

-- ── 3) 자동 배치: 그날 실제로 발생하는 반복 일정만 '바쁜 시간'으로 계산 ──
/** 한 사용자·한 날짜의 시간 미지정 업무를 배치. 배치한 건수 반환 */
create or replace function public.auto_schedule_day(p_user uuid, p_date date)
returns int
language plpgsql security definer set search_path = public as $$
declare
  s         public.auto_schedule_settings;
  cells     int;            -- 15분 칸 개수
  busy      boolean[];      -- 칸별 사용 여부 (1-based)
  free_idx  int[] := '{}';  -- 빈 칸 번호 목록
  nfree     int;
  n         int;
  k         int;            -- 한 건당 칸 수
  i         int := 0;
  p         int;
  want      int;
  last_end  int := 0;       -- free_idx 기준, 앞 항목이 끝난 위치
  found_p   int;
  kk        int;
  c         int;
  r         record;
  t         record;
  bs        int;
  be        int;
begin
  select * into s from public.auto_schedule_settings where user_id = p_user and enabled;
  if not found then return 0; end if;

  select count(*) into n from public.todos
   where user_id = p_user and date = p_date and repeat = 'none' and start_time is null
     and not (category = any (s.excluded_categories));
  if n = 0 then return 0; end if;

  cells := (s.window_end - s.window_start) / 15;
  busy := array_fill(false, array[cells]);

  -- 점심시간
  for c in 1..cells loop
    if s.window_start + (c - 1) * 15 < s.lunch_end and s.window_start + c * 15 > s.lunch_start then
      busy[c] := true;
    end if;
  end loop;

  -- 그날 이미 시간이 잡힌 일정 (반복 일정은 해당 날짜에 발생하는 것만)
  for t in
    select start_time, end_time from public.todos
     where user_id = p_user and start_time is not null and date <= p_date
       and (
         (repeat = 'none' and date = p_date)
         or repeat = 'daily'
         or (repeat = 'weekdays' and (date = p_date or extract(isodow from p_date) <= 5))
         or (repeat = 'weekly' and extract(isodow from date) = extract(isodow from p_date))
         -- 매월·분기·매년: 시작일 기준 1·3·12개월마다 같은 일자 (없는 날짜는 말일)
         or (repeat in ('monthly', 'quarterly', 'yearly')
             and mod(((extract(year from p_date) - extract(year from date)) * 12
                      + extract(month from p_date) - extract(month from date))::int,
                     case repeat when 'monthly' then 1 when 'quarterly' then 3 else 12 end) = 0
             and extract(day from p_date) = least(
               extract(day from date),
               extract(day from (date_trunc('month', p_date) + interval '1 month - 1 day'))))
       )
       -- '이번 일정만 변경'으로 분리된 회차는 반복 일정에서 제외 (분리된 단일 일정이 따로 잡혀 있음)
       and (repeat = 'none' or not (p_date = any (coalesce(skipped_dates, '{}'))))
  loop
    bs := extract(hour from t.start_time)::int * 60 + extract(minute from t.start_time)::int;
    be := case when t.end_time is null then bs + 60
               else extract(hour from t.end_time)::int * 60 + extract(minute from t.end_time)::int end;
    if be <= bs then be := bs + 60; end if;
    for c in 1..cells loop
      if s.window_start + (c - 1) * 15 < be and s.window_start + c * 15 > bs then
        busy[c] := true;
      end if;
    end loop;
  end loop;

  for c in 1..cells loop
    if not busy[c] then free_idx := free_idx || c; end if;
  end loop;
  nfree := coalesce(array_length(free_idx, 1), 0);

  -- 빈 칸을 건수로 나눈 몫 → 한 건당 길이 (15분~1시간)
  k := greatest(1, least(4, nfree / n));

  for r in
    select id from public.todos
     where user_id = p_user and date = p_date and repeat = 'none' and start_time is null
       and not (category = any (s.excluded_categories))
     order by created_at, id
  loop
    found_p := null;
    kk := k;
    if nfree > 0 then
      -- 고르게 퍼지도록 i번째 항목의 목표 위치, 단 앞 항목과 겹치지 않게
      want := greatest(last_end, (i * nfree) / n);
      while found_p is null and kk >= 1 loop
        p := want;
        while p + kk <= nfree loop
          -- free_idx[p+1 .. p+kk]가 실제 시간상 연속이어야 함 (점심·기존 일정을 가로지르지 않게)
          if free_idx[p + kk] - free_idx[p + 1] = kk - 1 then
            found_p := p;
            exit;
          end if;
          p := p + 1;
        end loop;
        if found_p is null then kk := kk - 1; end if;
      end loop;
    end if;

    if found_p is not null then
      bs := s.window_start + (free_idx[found_p + 1] - 1) * 15;
      be := bs + kk * 15;
      last_end := found_p + kk;
    else
      -- 빈 시간이 모두 찼으면 마지막 15분(17:45–18:00)에 겹쳐 둠
      bs := s.window_end - 15;
      be := s.window_end;
    end if;

    update public.todos
       set start_time = make_time(bs / 60, bs % 60, 0),
           end_time   = make_time(be / 60, be % 60, 0)
     where id = r.id and start_time is null;
    i := i + 1;
  end loop;

  return i;
end $$;

revoke all on function public.auto_schedule_day(uuid, date) from public, anon, authenticated;

commit;

notify pgrst, 'reload schema';
