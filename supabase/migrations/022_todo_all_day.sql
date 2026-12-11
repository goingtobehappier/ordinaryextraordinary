-- 할 일 종일 일정 플래그 (All-day Todo)
--
-- todos.is_all_day: true면 특정 시간이 없는 종일 일정
--   - 종일 일정은 start_time·end_time이 항상 비어 있고, 기간 업무의 날짜별 시간(date_time_overrides)도 쓰지 않음
--     → 트리거가 저장 시점마다 강제 (앱 밖에서 시간을 넣어도 종일 상태와 충돌하지 않음)
--   - 시간 미지정 자동 배치(017·018 auto_schedule_day)가 시간을 넣으려 해도 트리거가 비워 두므로
--     종일 일정에는 HH:MM이 강제되지 않음
--   - 사용자가 시간을 지정해 종일을 해제할 때는 앱이 is_all_day = false와 시간을 함께 보냄
--   - 기간 업무(end_date)·날짜별 완료(completed_dates)·반복 규칙과는 독립 컬럼이라 기존 데이터에 영향 없음
--
-- Supabase SQL Editor에서 통째로 실행하세요. 여러 번 실행해도 안전합니다.

begin;

alter table public.todos
  add column if not exists is_all_day boolean not null default false;

-- 이름 순서상 todos_keep_range(019)·todos_shift_*(020·021)보다 먼저 실행됨
create or replace function public.todos_all_day_clear_time()
returns trigger
language plpgsql as $$
begin
  if new.is_all_day is null then
    new.is_all_day := false;
  end if;
  if new.is_all_day then
    new.start_time := null;
    new.end_time := null;
    new.date_time_overrides := '{}'::jsonb;
  end if;
  return new;
end $$;

drop trigger if exists todos_all_day_clear_time on public.todos;
create trigger todos_all_day_clear_time before insert or update on public.todos
  for each row execute function public.todos_all_day_clear_time();

commit;

notify pgrst, 'reload schema';
