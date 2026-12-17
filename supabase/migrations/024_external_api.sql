-- 외부 연동 REST API(/api/v1) 지원
--
--   1) todos.updated_at       : 증분 동기화(updated_since)·충돌 방지(expected_updated_at) 기준.
--                               운영 DB에 이 컬럼이 빠져 있어 여기서 보장 (기존 행은 실행 시각으로 채워짐)
--   2) daily_notes_touch      : 메모 수정 시 updated_at 갱신 보장
--   3) api_keys               : 사용자별 API 키. 원문은 저장하지 않고 SHA-256 해시만 저장
--   4) api_authenticate()     : 키 확인 + 분당 호출 수 제한을 한 번의 원자적 UPDATE로 처리
--   5) todo_deletions         : 할 일 삭제 로그(웹·API·Buddy 삭제 모두). 동기화용 삭제 알림 + 90일 복구용 스냅샷
--
-- api_keys·todo_deletions·api_authenticate는 서버(service_role)만 접근할 수 있습니다.
-- 기존 행을 지우거나 고치지 않습니다. Supabase SQL Editor에서 통째로 실행하세요. 여러 번 실행해도 안전합니다.

begin;

-- ───────────── 1·2) updated_at ─────────────
alter table public.todos add column if not exists updated_at timestamptz not null default now();

create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

drop trigger if exists todos_touch on public.todos;
create trigger todos_touch before update on public.todos
  for each row execute function public.touch_updated_at();

drop trigger if exists daily_notes_touch on public.daily_notes;
create trigger daily_notes_touch before update on public.daily_notes
  for each row execute function public.touch_updated_at();

create index if not exists todos_user_updated_idx on public.todos (user_id, updated_at, id);

-- ───────────── 3) API 키 ─────────────
create table if not exists public.api_keys (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references auth.users (id) on delete cascade,
  name          text not null check (char_length(btrim(name)) between 1 and 60),
  -- 목록 표시용 앞부분 (예: oe_live_a1b2c3)
  key_prefix    text not null,
  -- SHA-256(원문) 16진수
  key_hash      text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  created_at    timestamptz not null default now(),
  last_used_at  timestamptz,
  revoked_at    timestamptz,
  -- 분당 호출 수 제한 (고정 60초 창)
  window_start  timestamptz not null default now(),
  window_count  int not null default 0
);
create index if not exists api_keys_user_idx on public.api_keys (user_id, created_at desc);

alter table public.api_keys enable row level security;
revoke all on public.api_keys from public, anon, authenticated;
grant select, insert, update, delete on public.api_keys to service_role;

-- ───────────── 4) 키 확인 + 호출 제한 ─────────────
/** 유효한 키면 1행, 없거나 폐기된 키면 0행 */
create or replace function public.api_authenticate(p_key_hash text, p_limit int)
returns table (key_id uuid, owner_id uuid, allowed boolean, remaining int, reset_at timestamptz, server_time timestamptz)
language sql volatile security invoker set search_path = public as $$
  update public.api_keys k
     set window_start = case when k.window_start <= now() - interval '60 seconds' then now() else k.window_start end,
         window_count = case when k.window_start <= now() - interval '60 seconds' then 1
                             else least(k.window_count, p_limit) + 1 end,
         last_used_at = now()
   where k.key_hash = p_key_hash and k.revoked_at is null
  returning k.id, k.user_id, k.window_count <= p_limit, greatest(p_limit - k.window_count, 0),
            k.window_start + interval '60 seconds', now();
$$;
revoke all on function public.api_authenticate(text, int) from public, anon, authenticated;
grant execute on function public.api_authenticate(text, int) to service_role;

-- ───────────── 5) 삭제 로그 ─────────────
create table if not exists public.todo_deletions (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users (id) on delete cascade,
  todo_id    uuid not null,
  deleted_at timestamptz not null default now(),
  -- 삭제 직전의 todos 행 + 상세(세부 메모·하위 작업)
  snapshot   jsonb not null
);
create index if not exists todo_deletions_user_idx on public.todo_deletions (user_id, deleted_at);

alter table public.todo_deletions enable row level security;
revoke all on public.todo_deletions from public, anon, authenticated;
grant select, insert, update, delete on public.todo_deletions to service_role;

create or replace function public.todos_log_deletion()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_details jsonb;
begin
  -- 계정 삭제로 함께 지워지는 경우에는 남기지 않음
  if not exists (select 1 from auth.users u where u.id = old.user_id) then
    return old;
  end if;
  select to_jsonb(d) into v_details from public.todo_details d where d.todo_id = old.id limit 1;
  insert into public.todo_deletions (user_id, todo_id, snapshot)
  values (old.user_id, old.id, jsonb_build_object('todo', to_jsonb(old), 'details', v_details));
  -- 90일 지난 기록 정리
  delete from public.todo_deletions where user_id = old.user_id and deleted_at < now() - interval '90 days';
  return old;
exception when others then
  -- 로그 실패가 사용자의 삭제를 막지 않도록
  raise warning 'todo_deletions 기록 실패: %', sqlerrm;
  return old;
end $$;
revoke all on function public.todos_log_deletion() from public, anon, authenticated;

drop trigger if exists todos_log_deletion on public.todos;
create trigger todos_log_deletion before delete on public.todos
  for each row execute function public.todos_log_deletion();

-- ───────────── 서버(service_role)가 API에서 쓰는 기존 테이블 권한 ─────────────
grant select, insert, update, delete on public.todos, public.todo_details, public.daily_notes to service_role;
grant select on public.user_categories, public.all_day_events to service_role;

commit;

notify pgrst, 'reload schema';
