-- 시간 미지정 업무 자동 배치: 지난 날짜의 '시간 없는' 일반 업무를 10:00–18:00 타임블록에 나눠 넣음
--
--   - 대상: auto_schedule_settings에 등록(enabled)된 사용자의 반복 없는(one-off) 할 일 중
--           start_time이 비어 있고, 날짜가 오늘(Asia/Seoul)보다 이전이며, excluded_categories(기본 '개인')가 아닌 것
--   - 배치: 그날 이미 시간이 잡힌 일정(반복 일정 포함)과 점심시간(11:30–13:00)을 피해서
--           빈 시간을 15분 단위로 쪼개 고르게 분산. 한 건당 최대 1시간, 빈 시간이 부족하면 짧게(최소 15분)
--   - 실행: 매일 09:00 KST(= 00:00 UTC) Cron → 전날까지 남은 미지정 업무를 배치
--           이미 시간이 있는 항목은 건드리지 않으므로 여러 번 실행해도 안전
--
-- Supabase SQL Editor에서 통째로 실행하세요. 여러 번 실행해도 안전합니다.

begin;

create table if not exists public.auto_schedule_settings (
  user_id             uuid primary key references auth.users (id) on delete cascade,
  enabled             boolean not null default true,
  excluded_categories text[] not null default array['개인'],
  -- 배치 시간대 (분 단위, 기본 10:00–18:00) · 점심시간
  window_start        int not null default 600,
  window_end          int not null default 1080,
  lunch_start         int not null default 690,
  lunch_end           int not null default 780,
  created_at          timestamptz not null default now()
);
alter table public.auto_schedule_settings enable row level security;
revoke all on public.auto_schedule_settings from anon, authenticated;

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
         or (repeat = 'monthly' and extract(day from p_date) = least(
               extract(day from date),
               extract(day from (date_trunc('month', p_date) + interval '1 month - 1 day'))))
       )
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

/** 등록된 모든 사용자의, 오늘(KST) 이전 날짜에 남은 시간 미지정 업무를 배치. 배치한 건수 반환 */
create or replace function public.auto_schedule_untimed()
returns int
language plpgsql security definer set search_path = public as $$
declare
  r     record;
  total int := 0;
  today date := (now() at time zone 'Asia/Seoul')::date;
begin
  for r in
    select distinct t.user_id, t.date
      from public.todos t
      join public.auto_schedule_settings s on s.user_id = t.user_id and s.enabled
     where t.date < today and t.repeat = 'none' and t.start_time is null
       and not (t.category = any (s.excluded_categories))
     order by t.user_id, t.date
  loop
    total := total + public.auto_schedule_day(r.user_id, r.date);
  end loop;
  return total;
end $$;

revoke all on function public.auto_schedule_day(uuid, date) from public, anon, authenticated;
revoke all on function public.auto_schedule_untimed() from public, anon, authenticated;
grant execute on function public.auto_schedule_untimed() to service_role;
grant select, insert, update, delete on public.auto_schedule_settings to service_role;

commit;

-- ───────────── 매일 09:00 KST Cron ─────────────
create extension if not exists pg_cron with schema pg_catalog;

select cron.unschedule(jobid) from cron.job where jobname = 'auto-schedule-untimed';
select cron.schedule('auto-schedule-untimed', '0 0 * * *', $$ select public.auto_schedule_untimed() $$);

notify pgrst, 'reload schema';
