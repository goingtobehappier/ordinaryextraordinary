-- 기간 업무의 날짜별 시간 (Per-date Time Override)
--
-- todos.date_time_overrides: { "YYYY-MM-DD": { "start_time": "HH:MM", "end_time": "HH:MM" } }
--   - 기간 업무(시작일~종료일)에서 특정 날짜의 시간만 따로 정한 값. 키가 없는 날짜는 start_time·end_time을 따름
--   - start_time이 null이면 그날은 시간 미지정
--   - 시작일(date)만 바뀌고 date_time_overrides를 함께 보내지 않은 UPDATE(금요일 자동 이관 등)는
--     트리거가 키(날짜)를 같은 일수만큼 옮김
--   - 기간 밖 날짜의 값은 지우고, 하루짜리·반복 일정이 되면 비움
--
-- Supabase SQL Editor에서 통째로 실행하세요. 여러 번 실행해도 안전합니다.

begin;

alter table public.todos
  add column if not exists date_time_overrides jsonb not null default '{}'::jsonb;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'todos_date_time_overrides_object') then
    alter table public.todos
      add constraint todos_date_time_overrides_object check (jsonb_typeof(date_time_overrides) = 'object');
  end if;
end $$;

-- todos_keep_range(019) 다음에 실행되도록 이름 순서(keep < shift)를 맞춤 → end_date가 정리된 뒤 계산
create or replace function public.todos_shift_time_overrides()
returns trigger
language plpgsql as $$
declare
  delta int;
  src jsonb;
begin
  if new.date_time_overrides is null or jsonb_typeof(new.date_time_overrides) <> 'object' then
    new.date_time_overrides := '{}'::jsonb;
  end if;

  -- 하루짜리·반복 일정에는 날짜별 시간이 없음
  if new.end_date is null or new.repeat <> 'none' then
    new.date_time_overrides := '{}'::jsonb;
    return new;
  end if;

  src := new.date_time_overrides;
  delta := 0;
  if tg_op = 'UPDATE'
     and new.date is distinct from old.date
     and new.date_time_overrides is not distinct from old.date_time_overrides then
    delta := new.date - old.date;
  end if;

  if src = '{}'::jsonb then
    return new;
  end if;

  -- 날짜 키 옮기기(delta) + 기간 밖·형식이 잘못된 키 제거
  -- (형식 검사를 CASE 안에 두어 잘못된 키에서 날짜 변환 오류가 나지 않게 함)
  select coalesce(jsonb_object_agg(to_char(d.day, 'YYYY-MM-DD'), d.value), '{}'::jsonb)
    into new.date_time_overrides
    from (
      select (case when k.key ~ '^\d{4}-\d{2}-\d{2}$' then k.key::date end) + delta as day, k.value
        from jsonb_each(src) as k
    ) as d
   where d.day between new.date and new.end_date;

  return new;
end $$;

drop trigger if exists todos_shift_time_overrides on public.todos;
create trigger todos_shift_time_overrides
  before insert or update on public.todos
  for each row execute function public.todos_shift_time_overrides();

commit;

-- PostgREST 스키마 캐시 갱신 (새 컬럼을 바로 쓸 수 있도록)
notify pgrst, 'reload schema';
