-- 종일 일정(all_day_events)의 '휴일' 지정
--
-- all_day_events.is_off_day: true면 그 기간(date ~ end_date)의 매일이 업무 일정 제외일
--   - 1차 태그 '업무' 일정이 주말·공휴일처럼 이 날짜에는 생성·노출되지 않고, send-alarms 푸시 알림도 가지 않음
--   - 개인·일반 일정과 종일 일정 칩 자체는 그대로 표시
--   - 기본값 false라 기존 행(연차·휴가 등)의 동작은 바뀌지 않음. 필요한 일정만 모달에서 '휴일'을 켜면 됨
--
-- Supabase SQL Editor에서 통째로 실행하세요. 여러 번 실행해도 안전합니다.

begin;

alter table public.all_day_events
  add column if not exists is_off_day boolean not null default false;

-- send-alarms가 사용자별 휴일만 골라 읽음
create index if not exists all_day_events_off_day_idx
  on public.all_day_events (user_id, date)
  where is_off_day;

commit;

notify pgrst, 'reload schema';
