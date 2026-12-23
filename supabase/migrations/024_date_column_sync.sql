-- ═══════════════════════════════════════════════════════════════════════════
-- 024 daily_notes.note_date / lunch_skips.skip_date ↔ date 정합화
--   운영 DB 반영 완료: 2026-12-23 (rollback 테스트 통과 후 commit)
--   배경: 앱(e5ea31f)은 date만 저장하는데 구 컬럼 note_date·skip_date가 NOT NULL이고 동기화 트리거가 없어
--         메모·점심시간 저장이 23502로 실패했고, daily_notes (user_id, date) unique가 없어 upsert가 42P10으로 실패함
--         (기존 이름 daily_notes_user_date_key를 (user_id, note_date) 인덱스가 쓰고 있어 예전 마이그레이션이 건너뜀)
--   조치: 구 컬럼 유지 + date 기준 동기화 트리거, date NOT NULL, daily_notes_user_id_date_key 생성
--   백업: backup.daily_notes_20261223, backup.lunch_skips_20261223
--   [1]은 읽기 전용 점검. 적용 블록은 재실행하면 백업 테이블이 이미 있어 실패하고 전부 롤백됨(안전).
-- ═══════════════════════════════════════════════════════════════════════════


-- ───────────── [1] 현황 조회 (읽기 전용) ─────────────

-- 1-a. date NULL 행 수, 구 컬럼과 date 값이 다른 행 수
select 'daily_notes' as t,
       count(*)                                                          as total,
       count(*) filter (where date is null)                              as date_null,
       count(*) filter (where date is not null and date <> note_date)    as mismatch
  from public.daily_notes
union all
select 'lunch_skips',
       count(*),
       count(*) filter (where date is null),
       count(*) filter (where date is not null and date <> skip_date)
  from public.lunch_skips;

-- 1-b. 값이 다른 행 상세 (자동 수정하지 않음. 어느 쪽이 맞는지 직접 판단)
select 'daily_notes' as t, id, user_id, note_date as legacy, date, updated_at as ts
  from public.daily_notes where date is not null and date <> note_date
union all
select 'lunch_skips', id, user_id, skip_date, date, created_at
  from public.lunch_skips where date is not null and date <> skip_date
 order by 1, 3, 4;

-- 1-c. 백필하면 (user_id, date)가 다른 행과 겹치는 행 수 → 0 이어야 [2]가 전부 채움
select 'daily_notes' as t, count(*) as would_collide
  from public.daily_notes a
 where a.date is null
   and exists (select 1 from public.daily_notes b
                where b.user_id = a.user_id and b.date = a.note_date and b.id <> a.id)
union all
select 'lunch_skips', count(*)
  from public.lunch_skips a
 where a.date is null
   and exists (select 1 from public.lunch_skips b
                where b.user_id = a.user_id and b.date = a.skip_date and b.id <> a.id);

-- 1-d. 백필 후 (user_id, date) 중복 그룹 수 → 0 이어야 [4] unique 인덱스 생성 가능
select 'daily_notes' as t, count(*) as dup_groups
  from (select 1 from public.daily_notes
         group by user_id, coalesce(date, note_date) having count(*) > 1) d
union all
select 'lunch_skips', count(*)
  from (select 1 from public.lunch_skips
         group by user_id, coalesce(date, skip_date) having count(*) > 1) d;

-- 1-e. (user_id, date) unique 인덱스 존재 여부 (이름이 아니라 정의로 확인)
select t.relname as table_name, i.relname as index_name, pg_get_indexdef(ix.indexrelid) as indexdef
  from pg_index ix
  join pg_class i on i.oid = ix.indexrelid
  join pg_class t on t.oid = ix.indrelid
 where t.relnamespace = 'public'::regnamespace
   and t.relname in ('daily_notes', 'lunch_skips')
   and ix.indisunique
 order by 1, 2;


-- ───────────── [2]~[4] 적용 (한 트랜잭션) ─────────────

begin;
set local lock_timeout = '5s';        -- 앱이 잡은 잠금 때문에 오래 대기하지 않도록
set local statement_timeout = '60s';

-- 0) 백업: API로 노출되지 않는 스키마에 복사 (public에 만들면 RLS 없는 테이블이 노출됨)
create schema if not exists backup;
revoke all on schema backup from anon, authenticated;
create table backup.daily_notes_20261223 as table public.daily_notes;
create table backup.lunch_skips_20261223 as table public.lunch_skips;

-- [2] 백필: date가 NULL인 행에 구 컬럼 값 채우기 (겹치는 행은 건너뜀)
update public.daily_notes a
   set date = a.note_date
 where a.date is null
   and not exists (select 1 from public.daily_notes b
                    where b.user_id = a.user_id and b.date = a.note_date and b.id <> a.id);

update public.lunch_skips a
   set date = a.skip_date
 where a.date is null
   and not exists (select 1 from public.lunch_skips b
                    where b.user_id = a.user_id and b.date = a.skip_date and b.id <> a.id);

-- [3] 저장 실패 방지 — 권장안 A: 구 컬럼 유지 + 동기화 트리거
--     BEFORE 트리거가 NOT NULL 검사보다 먼저 실행되므로, 앱이 date만 보내도 구 컬럼이 채워짐.
--     date가 기준값. date 없이 구 컬럼만 오면(예전 클라이언트) date로 옮김.
create or replace function public.daily_notes_sync_note_date()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.date is null then new.date := new.note_date; end if;
  new.note_date := new.date;
  return new;
end $$;

drop trigger if exists daily_notes_sync_note_date on public.daily_notes;
create trigger daily_notes_sync_note_date
  before insert or update on public.daily_notes
  for each row execute function public.daily_notes_sync_note_date();

create or replace function public.lunch_skips_sync_skip_date()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.date is null then new.date := new.skip_date; end if;
  new.skip_date := new.date;
  return new;
end $$;

drop trigger if exists lunch_skips_sync_skip_date on public.lunch_skips;
create trigger lunch_skips_sync_skip_date
  before insert or update on public.lunch_skips
  for each row execute function public.lunch_skips_sync_skip_date();

-- 백필로 다 채워졌을 때만 date NOT NULL (남은 NULL이 있으면 트랜잭션 전체 중단)
do $$
declare n_notes bigint; n_lunch bigint;
begin
  select count(*) into n_notes from public.daily_notes where date is null;
  select count(*) into n_lunch from public.lunch_skips where date is null;
  if n_notes > 0 or n_lunch > 0 then
    raise exception 'date NULL 잔존: daily_notes %, lunch_skips % → [1]-c 겹침 행부터 정리', n_notes, n_lunch;
  end if;
end $$;
alter table public.daily_notes alter column date set not null;
alter table public.lunch_skips alter column date set not null;

--     대안 B (A 대신 쓸 때만): NOT NULL 해제. 구 컬럼은 이후 비어 있게 됨.
--     alter table public.daily_notes alter column note_date drop not null;
--     alter table public.lunch_skips alter column skip_date drop not null;

-- [4] (user_id, date) unique 인덱스
--     daily_notes: 없음. 기존 이름 daily_notes_user_date_key는 (user_id, note_date)가 쓰고 있어서
--                  예전 마이그레이션의 "create unique index if not exists daily_notes_user_date_key"가
--                  조용히 건너뛰어졌음 → 다른 이름으로 생성
--     lunch_skips: lunch_skips_user_date_alt_key (user_id, date) 이미 있음 → if not exists로 건너뜀
create unique index if not exists daily_notes_user_id_date_key on public.daily_notes (user_id, date);
create unique index if not exists lunch_skips_user_date_alt_key on public.lunch_skips (user_id, date);

-- 확인 (트랜잭션 안에서)
select 'daily_notes' as t, count(*) filter (where date is null) as date_null,
       count(*) filter (where date <> note_date) as mismatch from public.daily_notes
union all
select 'lunch_skips', count(*) filter (where date is null),
       count(*) filter (where date <> skip_date) from public.lunch_skips;

select event_object_table, trigger_name from information_schema.triggers
 where event_object_schema = 'public' and event_object_table in ('daily_notes', 'lunch_skips');

commit;
notify pgrst, 'reload schema';
