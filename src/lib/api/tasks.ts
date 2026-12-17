import { z } from "zod";
import { addDays, daysBetween, occursOn, pruneOverrides, remapCompleted, shiftOverrides, spanDates } from "@/lib/date";
import { DEFAULT_TAG, normalizeTodo, type Repeat, type TimeOverrides, type Todo } from "@/lib/types";
import { CAS_RETRIES, conflict, sameInstant } from "./conflict";
import type { UserDb } from "./db";
import { dbError, invalid, notFound } from "./errors";
import { hm, loadOffDays, occurrencesIn, toApiTask, withOffDays, type ApiTask } from "./occurrences";
import { MAX_RANGE_DAYS, type taskCreate, type taskPatch, type TaskQuery } from "./schemas";

type Row = Record<string, unknown>;

/** 커밋이 늦은 트랜잭션을 놓치지 않도록 다음 동기화 기준 시각을 조금 앞당김 (중복 수신은 무해) */
const SYNC_OVERLAP_MS = 60_000;
/** 삭제 로그 보관 기간 (024 마이그레이션과 동일) */
const DELETION_LOG_DAYS = 90;

// ───────────────────────────── 조회 ─────────────────────────────

/** k: 정렬 키, i: id, s: 첫 페이지의 synced_at */
const cursorSchema = z.object({ k: z.string(), i: z.string(), s: z.string() });
type Cursor = z.infer<typeof cursorSchema>;

const encodeCursor = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString("base64url");
function decodeCursor(raw: string): Cursor {
  try {
    return cursorSchema.parse(JSON.parse(Buffer.from(raw, "base64url").toString()));
  } catch {
    throw invalid("cursor: 올바르지 않은 값입니다.");
  }
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export async function listTasks(db: UserDb, query: TaskQuery, now: string) {
  const { from, to, updated_since: since, limit } = query;
  const cursor = query.cursor ? decodeCursor(query.cursor) : null;

  const [rows, offDays] = await Promise.all([
    db.all<Row>("list tasks", () => {
      let q = db.select("todos");
      if (from) q = q.or(`repeat.neq.none,date.gte.${from},end_date.gte.${from}`);
      if (to) q = q.lte("date", to);
      if (query.primary_tag) q = q.eq("category", query.primary_tag);
      if (since) q = q.gte("updated_at", since);
      return q.order("id");
    }),
    from && to ? loadOffDays(db) : [],
  ]);

  let tasks: ApiTask[] = withOffDays(offDays, () =>
    rows.map(normalizeTodo).flatMap((t) => {
      if (!from || !to) return [toApiTask(t)];
      const occurrences = occurrencesIn(t, from, to);
      return occurrences.length ? [toApiTask(t, occurrences)] : [];
    }),
  );
  if (query.completed) tasks = tasks.filter((t) => String(t.is_completed) === query.completed);
  const tag = query.secondary_tag?.trim().replace(/^#+/, "");
  if (tag) tasks = tasks.filter((t) => t.secondary_tags.includes(tag));
  const term = query.q?.trim().replace(/^#+/, "").toLowerCase();
  if (term) {
    tasks = tasks.filter((t) => [t.title, t.primary_tag, ...t.secondary_tags].some((v) => v.toLowerCase().includes(term)));
  }

  // 증분 동기화는 바뀐 순서, 그 외에는 날짜·시간 순서 (시간 없는 일정은 뒤로)
  // 커서가 건수가 아닌 (정렬 키, id)라서 페이지를 넘기는 중에 데이터가 바뀌어도 누락되지 않음
  const keyOf = (t: ApiTask) => {
    if (since) return t.updated_at;
    const first = t.occurrences?.[0] ?? t;
    return `${first.date}T${first.start_time ?? "~"}`;
  };
  const sorted = tasks.map((t) => ({ k: keyOf(t), t })).sort((a, b) => cmp(a.k, b.k) || cmp(a.t.id, b.t.id));
  const rest = cursor ? sorted.filter((x) => (cmp(x.k, cursor.k) || cmp(x.t.id, cursor.i)) > 0) : sorted;
  const page = rest.slice(0, limit);
  const last = page.at(-1);
  const syncedAt = cursor?.s ?? new Date(Date.parse(now) - SYNC_OVERLAP_MS).toISOString();

  return {
    data: page.map((x) => x.t),
    total: sorted.length,
    next_cursor: last && rest.length > limit ? encodeCursor({ k: last.k, i: last.t.id, s: syncedAt }) : null,
    synced_at: syncedAt,
    ...(since
      ? {
          // 삭제 목록은 첫 페이지에만
          deleted: cursor ? [] : await deletedSince(db, since),
          deletions_complete: Date.parse(now) - Date.parse(since) < DELETION_LOG_DAYS * 86_400_000,
        }
      : {}),
  };
}

async function deletedSince(db: UserDb, since: string) {
  const rows = await db.all<{ todo_id: string; deleted_at: string }>("list deletions", () =>
    db.select("todo_deletions", "id, todo_id, deleted_at").gte("deleted_at", since).order("deleted_at").order("id"),
  );
  return rows.map((r) => ({ id: r.todo_id, deleted_at: r.deleted_at }));
}

async function loadTodo(db: UserDb, id: string): Promise<Todo> {
  const { data, error } = await db.select("todos").eq("id", id).maybeSingle();
  if (error) throw dbError("load task", error);
  if (!data) throw notFound("해당 id의 할 일을 찾을 수 없습니다.");
  return normalizeTodo(data as unknown as Row);
}

// ───────────────────────────── 공통 검증 ─────────────────────────────

function checkPrimaryTag(labels: string[], tag: string | undefined) {
  if (tag !== undefined && !labels.includes(tag)) {
    throw invalid(`primary_tag: 사용할 수 없는 1차 태그입니다. 가능한 값: ${labels.join(", ")}`);
  }
}

/** 종료일 검증. 시작일과 같으면 하루짜리(null) */
function checkEndDate(date: string, end: string | null, repeat: Repeat): string | null {
  if (!end) return null;
  if (repeat !== "none") throw invalid("end_date: 반복 일정에는 종료일을 지정할 수 없습니다.");
  if (end < date) throw invalid("end_date: 시작일(date)보다 빠를 수 없습니다.");
  if (daysBetween(date, end) >= MAX_RANGE_DAYS) throw invalid(`end_date: 기간은 최대 ${MAX_RANGE_DAYS}일입니다.`);
  return end === date ? null : end;
}

function checkTimes(start: string | null, end: string | null) {
  if (end && !start) throw invalid("end_time: start_time 없이 지정할 수 없습니다.");
  if (start && end && end <= start) throw invalid("end_time: start_time보다 늦어야 합니다.");
}

const ALL_DAY_TIME = "is_all_day: 종일 일정에는 시간을 지정할 수 없습니다.";

// ───────────────────────────── 생성 ─────────────────────────────

export async function createTask(db: UserDb, input: z.output<typeof taskCreate>): Promise<ApiTask> {
  const repeat = input.recurrence ?? "none";
  const end_date = checkEndDate(input.date, input.end_date ?? null, repeat);
  const start_time = input.start_time ?? null;
  const end_time = input.end_time ?? null;
  const is_all_day = input.is_all_day ?? false;
  if (is_all_day && (start_time || end_time)) throw invalid(ALL_DAY_TIME);
  checkTimes(start_time, end_time);
  if (input.is_completed && repeat !== "none") {
    throw invalid("is_completed: 반복 일정은 생성 후 PATCH의 occurrence_date로 회차별 완료 처리해 주세요.");
  }

  const labels = await db.primaryTags();
  checkPrimaryTag(labels, input.primary_tag);
  let { primary_tag: category, secondary_tags: tags } = input;
  if (!category || !tags) {
    const inferred = await db.inferTags(input.title, labels);
    category ??= inferred.category;
    tags ??= inferred.tags;
  }
  if (!tags.length) tags = [DEFAULT_TAG];

  const row = { title: input.title, date: input.date, end_date, start_time, end_time, is_all_day, repeat, category, tags };
  const offDays = input.is_completed ? await loadOffDays(db) : [];
  const completed_dates = input.is_completed ? withOffDays(offDays, () => spanDates(normalizeTodo(row))) : [];

  const { data, error } = await db.insert("todos", { ...row, completed_dates }).select("*").single();
  if (error) throw dbError("create task", error);
  return toApiTask(normalizeTodo(data));
}

// ───────────────────────────── 수정 ─────────────────────────────

type Patch = z.output<typeof taskPatch>;
type TodoUpdate = Partial<
  Pick<
    Todo,
    | "title"
    | "category"
    | "tags"
    | "repeat"
    | "date"
    | "end_date"
    | "start_time"
    | "end_time"
    | "is_all_day"
    | "completed_dates"
    | "date_time_overrides"
  >
>;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** 현재 값 + 요청 → 저장할 값 (바뀐 것만). withOffDays 안에서 호출할 것 */
function buildUpdate(cur: Todo, p: Patch): TodoUpdate {
  const u: TodoUpdate = {};
  if (p.title !== undefined) u.title = p.title;
  if (p.primary_tag !== undefined) u.category = p.primary_tag;
  if (p.secondary_tags !== undefined) u.tags = p.secondary_tags.length ? p.secondary_tags : [DEFAULT_TAG];

  // 날짜·기간·반복 (웹 앱의 moveTodoToDate·setTodoRange와 같은 규칙)
  const repeat = p.recurrence ?? cur.repeat;
  const date = p.date ?? cur.date;
  const delta = daysBetween(cur.date, date);
  let end_date: string | null = null;
  if (p.end_date !== undefined) end_date = checkEndDate(date, p.end_date, repeat);
  else if (repeat === "none" && cur.end_date) end_date = addDays(cur.end_date, delta);

  let completed = cur.completed_dates;
  let overrides = cur.date_time_overrides;
  if (repeat !== "none") {
    overrides = {};
  } else if (cur.repeat !== "none") {
    completed = completed.filter((d) => d >= date && d <= (end_date ?? date));
  } else if (date !== cur.date || end_date !== cur.end_date) {
    const moved = !!end_date && !!cur.end_date && daysBetween(cur.end_date, end_date) === delta;
    completed = remapCompleted(cur, date, end_date);
    overrides = pruneOverrides(moved ? shiftOverrides(overrides, delta) : overrides, date, end_date);
  }

  // 시간·종일: 종일 일정에 시간을 넣으면 종일 해제, 시작 시간을 지우면 종료 시간도 지움
  const curStart = hm(cur.start_time);
  const curEnd = hm(cur.end_time);
  const is_all_day = p.is_all_day ?? (cur.is_all_day && !p.start_time);
  let start = p.start_time !== undefined ? p.start_time : curStart;
  let end = p.end_time !== undefined ? p.end_time : p.start_time === null ? null : curEnd;
  if (is_all_day) {
    if (p.start_time || p.end_time) throw invalid(ALL_DAY_TIME);
    start = end = null;
    overrides = {};
  }
  checkTimes(start, end);

  if (p.is_completed !== undefined) {
    const next = normalizeTodo({ ...cur, ...u, repeat, date, end_date, is_all_day });
    const on = p.occurrence_date;
    if (repeat !== "none" && !on) throw invalid("occurrence_date: 반복 일정의 완료 처리에는 회차 날짜가 필요합니다.");
    if (on && !occursOn(next, on)) throw invalid("occurrence_date: 그 날짜에는 이 할 일이 없습니다.");
    if (p.is_completed) completed = [...new Set([...completed, ...(on ? [on] : spanDates(next))])].sort();
    else completed = on ? completed.filter((d) => d !== on) : [];
  }

  if (repeat !== cur.repeat) u.repeat = repeat;
  if (date !== cur.date) u.date = date;
  if (end_date !== cur.end_date) u.end_date = end_date;
  if (start !== curStart) u.start_time = start;
  if (end !== curEnd) u.end_time = end;
  if (is_all_day !== cur.is_all_day) u.is_all_day = is_all_day;
  if (!same(completed, cur.completed_dates)) u.completed_dates = completed;
  if (!same(overrides, cur.date_time_overrides)) u.date_time_overrides = overrides;

  // 기간 업무의 시작일이 바뀌면 최종 값을 모두 명시 → driftFrom이 트리거 결과와 비교
  if (u.date && cur.end_date) Object.assign(u, { end_date, completed_dates: completed, date_time_overrides: overrides });
  return u;
}

/** updated_at이 그대로일 때만 저장. 그 사이 바뀌었으면 null */
async function casUpdate(db: UserDb, cur: Todo, patch: TodoUpdate): Promise<Todo | null> {
  const { data, error } = await db
    .update("todos", patch)
    .eq("id", cur.id)
    .eq("updated_at", cur.updated_at)
    .select("*")
    .maybeSingle();
  if (error) throw dbError("update task", error);
  return data ? normalizeTodo(data) : null;
}

/**
 * 시작일이 바뀔 때 DB 트리거(019~021)는 이전과 값이 같은 종료일·완료 기록·날짜별 시간을 '보내지 않은 것'으로 보고
 * 같은 일수만큼 옮긴다. 시작일만 바꾸고 종료일은 그대로 두려는 요청이면 저장 결과가 달라지므로 그 차이를 돌려줌.
 */
function driftFrom(saved: Todo, wanted: TodoUpdate): TodoUpdate | null {
  const fix: TodoUpdate = {};
  const times = (m: TimeOverrides) =>
    Object.entries(m)
      .sort(([a], [b]) => cmp(a, b))
      .map(([d, v]) => [d, hm(v.start_time), hm(v.end_time)]);
  if (wanted.end_date !== undefined && saved.end_date !== wanted.end_date) fix.end_date = wanted.end_date;
  if (wanted.completed_dates && !same([...saved.completed_dates].sort(), [...wanted.completed_dates].sort())) {
    fix.completed_dates = wanted.completed_dates;
  }
  if (wanted.date_time_overrides && !same(times(saved.date_time_overrides), times(wanted.date_time_overrides))) {
    fix.date_time_overrides = wanted.date_time_overrides;
  }
  return Object.keys(fix).length ? fix : null;
}

export async function updateTask(db: UserDb, id: string, patch: Patch): Promise<ApiTask> {
  if (patch.primary_tag) checkPrimaryTag(await db.primaryTags(), patch.primary_tag);
  const offDays = patch.is_completed !== undefined ? await loadOffDays(db) : [];

  for (let i = 0; i < CAS_RETRIES; i++) {
    const cur = await loadTodo(db, id);
    if (patch.expected_updated_at && !sameInstant(patch.expected_updated_at, cur.updated_at)) throw conflict(toApiTask(cur));
    const update = withOffDays(offDays, () => buildUpdate(cur, patch));
    if (!Object.keys(update).length) return toApiTask(cur);
    const saved = await casUpdate(db, cur, update);
    if (!saved) continue; // 읽고 쓰는 사이 바뀜 → 최신 값으로 다시 (expected가 있으면 다음 차례에 409)
    const fix = update.date && cur.end_date ? driftFrom(saved, update) : null;
    if (!fix) return toApiTask(saved);
    // 여기서 또 바뀌었다면 그 변경이 더 최신이므로 덮어쓰지 않음
    return toApiTask((await casUpdate(db, saved, fix)) ?? (await loadTodo(db, id)));
  }
  throw conflict(toApiTask(await loadTodo(db, id)));
}

// ───────────────────────────── 삭제 ─────────────────────────────

export async function deleteTask(db: UserDb, id: string, expected?: string) {
  const cur = await loadTodo(db, id);
  if (expected && !sameInstant(expected, cur.updated_at)) throw conflict(toApiTask(cur));
  const remove = () => {
    const q = db.remove("todos").eq("id", id);
    return (expected ? q.eq("updated_at", cur.updated_at) : q).select("id");
  };
  let r = await remove();
  // 레거시 DB: todo_details FK에 on delete cascade가 없으면 상세를 먼저 지우고 재시도 (웹 앱과 동일)
  if (r.error?.code === "23503") {
    const d = await db.remove("todo_details").eq("todo_id", id);
    if (d.error) throw dbError("delete task details", d.error);
    r = await remove();
  }
  if (r.error) throw dbError("delete task", r.error);
  // 0건: 그 사이 지워졌으면 loadTodo가 404, 바뀌었으면 409
  if (!r.data.length) throw conflict(toApiTask(await loadTodo(db, id)));
  return { id, deleted: true };
}
