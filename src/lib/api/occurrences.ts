import {
  addDays,
  isDoneOn,
  isFinished,
  isMultiDay,
  isOffDayMarker,
  occursOn,
  offDayRangeMarker,
  OFF_DAY_TAG,
  rangeEnd,
  setOffDayMarkerSource,
  timedOn,
} from "@/lib/date";
import { normalizeTodo, type Todo } from "@/lib/types";
import type { UserDb } from "./db";

type OffDays = ReturnType<typeof offDayRangeMarker>[];
type Occurrence = { date: string; is_completed: boolean; start_time: string | null; end_time: string | null };

export const hm = (t: string | null) => t?.slice(0, 5) ?? null;

/** 사용자가 '휴일'로 지정한 날 (종일 할 일 + 종일 일정). 업무 일정의 회차 계산에 필요 */
export async function loadOffDays(db: UserDb): Promise<OffDays> {
  const [todos, events] = await Promise.all([
    db.all<Record<string, unknown>>("load off-day todos", () =>
      db.select("todos").eq("is_all_day", true).contains("tags", [OFF_DAY_TAG]).order("id"),
    ),
    db.all<{ date: string; end_date: string | null }>("load off-day events", () =>
      db.select("all_day_events", "id, date, end_date").eq("is_off_day", true).order("id"),
    ),
  ]);
  return [...todos.map(normalizeTodo).filter(isOffDayMarker), ...events.map(offDayRangeMarker)];
}

const NONE: OffDays = [];

/**
 * 이 사용자의 휴일을 적용해 fn 실행. lib/date.ts의 휴일 출처는 모듈 전역이라
 * 다른 사용자의 요청과 섞이지 않도록 fn은 반드시 동기 함수여야 하고(await 금지), 끝나면 바로 비움.
 */
export function withOffDays<T>(offDays: OffDays, fn: () => T): T {
  setOffDayMarkerSource("api", () => offDays, (l) => [...l]);
  try {
    return fn();
  } finally {
    setOffDayMarkerSource("api", () => NONE, () => []);
  }
}

/** 범위 안의 회차. withOffDays 안에서 호출할 것 */
export function occurrencesIn(t: Todo, from: string, to: string): Occurrence[] {
  const out: Occurrence[] = [];
  const start = t.date > from ? t.date : from;
  const end = t.repeat === "none" && rangeEnd(t) < to ? rangeEnd(t) : to;
  for (let d = start; d <= end; d = addDays(d, 1)) {
    if (!occursOn(t, d)) continue;
    const timed = timedOn(t, d);
    out.push({ date: d, is_completed: isDoneOn(t, d), start_time: hm(timed.start_time), end_time: hm(timed.end_time) });
  }
  return out;
}

/** 외부에 보여주는 할 일 형태 */
export function toApiTask(t: Todo, occurrences?: Occurrence[]) {
  return {
    id: t.id,
    title: t.title,
    date: t.date,
    end_date: isMultiDay(t) ? t.end_date : null,
    start_time: hm(t.start_time),
    end_time: hm(t.end_time),
    is_all_day: t.is_all_day,
    // 반복 일정은 전체 완료 개념이 없음 → 조회 범위 안의 회차를 모두 끝냈을 때만 true
    is_completed: t.repeat === "none" ? isFinished(t) : !!occurrences?.length && occurrences.every((o) => o.is_completed),
    primary_tag: t.category,
    secondary_tags: t.tags,
    recurrence: t.repeat,
    completed_dates: [...t.completed_dates].sort(),
    skipped_dates: [...t.skipped_dates].sort(),
    created_at: t.created_at,
    updated_at: t.updated_at,
    ...(occurrences ? { occurrences } : {}),
  };
}
export type ApiTask = ReturnType<typeof toApiTask>;
