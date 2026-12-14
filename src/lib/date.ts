import { DEFAULT_CATEGORIES, WORK_SLOT, type Repeat, type TimeOverrides, type Todo } from "./types";
import { isHoliday, isWeekendOrHoliday } from "./holidays";

export { isHoliday, isWeekendOrHoliday };

/** 로컬 타임존 기준 YYYY-MM-DD */
export function toISODate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function parseISODate(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}

export function todayISO(): string {
  return toISODate(new Date());
}

export function addDays(iso: string, n: number): string {
  const d = parseISODate(iso);
  d.setDate(d.getDate() + n);
  return toISODate(d);
}

/** n개월 이동. 대상 월에 같은 일자가 없으면 말일 (1/31 + 1개월 → 2/28) */
export function addMonths(iso: string, n: number): string {
  const d = parseISODate(iso);
  const target = new Date(d.getFullYear(), d.getMonth() + n, 1);
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(d.getDate(), lastDay));
  return toISODate(target);
}

/** 해당 날짜가 속한 주의 월요일 */
export function startOfWeek(iso: string): string {
  const d = parseISODate(iso);
  const dow = (d.getDay() + 6) % 7; // 월=0 … 일=6
  d.setDate(d.getDate() - dow);
  return toISODate(d);
}

export function weekDates(iso: string): string[] {
  const start = startOfWeek(iso);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

export const WEEKDAY_KO = ["월", "화", "수", "목", "금", "토", "일"];

export function weekdayIndex(iso: string): number {
  return (parseISODate(iso).getDay() + 6) % 7;
}

export function formatLong(iso: string): string {
  const d = parseISODate(iso);
  return `${d.getMonth() + 1}월 ${d.getDate()}일 ${WEEKDAY_KO[weekdayIndex(iso)]}요일`;
}

/** "HH:MM[:SS]" → 분 */
export function timeToMinutes(t: string | null): number | null {
  if (!t) return null;
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
}

export function shortTime(t: string | null): string {
  return t ? t.slice(0, 5) : "";
}

/**
 * 월 단위 반복(매월·분기·매년) 발생 여부. 항상 시작일(anchor)에서 직접 계산하므로
 * 말일 보정이 누적되지 않음 (1/31 → 4/30 → 7/31, 2/29 → 2/28 → 다음 윤년 2/29)
 */
function occursEveryMonths(anchor: string, iso: string, step: number): boolean {
  const a = parseISODate(anchor);
  const d = parseISODate(iso);
  const diff = (d.getFullYear() - a.getFullYear()) * 12 + (d.getMonth() - a.getMonth());
  if (diff < 0 || diff % step !== 0) return false;
  const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  return d.getDate() === Math.min(a.getDate(), lastDay);
}

type RangeLike = Pick<Todo, "date" | "repeat"> & { end_date?: string | null };

/** 단일 업무의 마지막 날짜 (기간 업무면 종료일, 아니면 시작일) */
export function rangeEnd(todo: RangeLike): string {
  return todo.repeat === "none" && todo.end_date && todo.end_date > todo.date ? todo.end_date : todo.date;
}

/** 여러 날에 걸친 기간 업무인지 */
export function isMultiDay(todo: RangeLike): boolean {
  return rangeEnd(todo) !== todo.date;
}

/** 기간 업무의 일수 (하루짜리 = 1) */
export function rangeLength(todo: RangeLike): number {
  return daysBetween(todo.date, rangeEnd(todo)) + 1;
}

/** "12/7–12/8" 형태의 기간 표기 */
export function rangeLabel(todo: RangeLike, today = todayISO()): string {
  return `${shortMonthDay(todo.date, today)}–${shortMonthDay(rangeEnd(todo), today)}`;
}

/**
 * 그 날짜에 적용되는 시간으로 바꾼 todo. 기간 업무에서 날짜별로 따로 정한 시간(date_time_overrides)이
 * 있으면 그 시간을, 없으면 기본 시간(start_time·end_time)을 그대로 씀
 */
export function timedOn<T extends Todo>(todo: T, iso: string): T {
  // 종일 일정은 날짜별 시간도 없음
  if (todo.is_all_day) return todo;
  const o = isMultiDay(todo) ? todo.date_time_overrides?.[iso] : undefined;
  if (!o) return todo;
  if (o.start_time === todo.start_time && o.end_time === todo.end_time) return todo;
  return { ...todo, start_time: o.start_time, end_time: o.end_time };
}

/** 날짜별 시간 키를 일수만큼 옮김 (기간 전체를 이동할 때) */
export function shiftOverrides(map: TimeOverrides, delta: number): TimeOverrides {
  if (!delta) return map;
  return Object.fromEntries(Object.entries(map).map(([k, v]) => [addDays(k, delta), v]));
}

/** 기간(start~end) 밖의 날짜별 시간은 버림. 하루짜리가 되면 모두 비움 */
export function pruneOverrides(map: TimeOverrides, start: string, end: string | null): TimeOverrides {
  if (!end || end <= start) return {};
  return Object.fromEntries(Object.entries(map).filter(([k]) => k >= start && k <= end));
}

/** 토·일요일인지 (공휴일은 포함하지 않음) */
export function isWeekend(iso: string): boolean {
  return weekdayIndex(iso) >= 5;
}

/** 영업일(휴무일 제외) 기준으로만 생성·노출·알림하는 업무 일정인지: 1차 태그가 고정 슬롯 '업무'인 항목 */
export function isWorkTodo(todo: { category?: string | null }): boolean {
  return todo.category === DEFAULT_CATEGORIES[WORK_SLOT];
}

/** 사용자 지정 휴일을 나타내는 2차 태그. 종일 일정에 이 태그가 있으면 그 날짜(기간·반복 회차)는 업무 휴무일 */
export const OFF_DAY_TAG = "휴일";

type MarkerLike = RangeLike & { skipped_dates?: string[]; category?: string | null; is_all_day?: boolean; tags?: string[] };

/** '휴일'로 지정한 종일 일정인지 (휴일 표시 자체는 업무 규칙에서 빠지고 항상 그대로 보임) */
export function isOffDayMarker(todo: { is_all_day?: boolean; tags?: readonly string[] | null }): boolean {
  return todo.is_all_day === true && !!todo.tags?.includes(OFF_DAY_TAG);
}

/**
 * 사용자 지정 휴일의 출처들. 앱은 store가 등록함
 *  - "todos": '휴일' 태그가 붙은 종일 할 일
 *  - "allDayEvents": '휴일'을 켠 종일 일정(all_day_events.is_off_day)
 * 각 출처의 목록 배열이 바뀔 때만 다시 계산하고, 날짜별 결과는 캐시
 */
type OffDaySource = { list: () => readonly unknown[]; toMarkers: (list: readonly unknown[]) => MarkerLike[] };
const offDaySources = new Map<string, OffDaySource>();
let markerKeys: (readonly unknown[])[] = [];
let markers: MarkerLike[] = [];
const userOffCache = new Map<string, boolean>();

export function setOffDayMarkerSource<T>(
  name: string,
  list: () => readonly T[],
  toMarkers: (list: readonly T[]) => MarkerLike[],
): void {
  offDaySources.set(name, { list, toMarkers: toMarkers as OffDaySource["toMarkers"] });
  markerKeys = [];
}

/** 사용자가 '휴일'로 지정한 날짜인지 (종일 할 일 + 종일 일정) */
export function isUserOffDay(iso: string): boolean {
  const sources = [...offDaySources.values()];
  const lists = sources.map((s) => s.list());
  if (lists.length !== markerKeys.length || lists.some((l, i) => l !== markerKeys[i])) {
    markerKeys = lists;
    markers = sources.flatMap((s, i) => s.toMarkers(lists[i]));
    userOffCache.clear();
  }
  if (!markers.length) return false;
  let v = userOffCache.get(iso);
  if (v === undefined) {
    v = markers.some((m) => occursOn(m, iso));
    userOffCache.set(iso, v);
  }
  return v;
}

/** 종일 일정(all_day_events)의 휴일 기간 → 휴일 판별용 표시 (date ~ end_date, 반복 없음) */
export function offDayRangeMarker(e: { date: string; end_date: string | null }): MarkerLike {
  return { date: e.date, end_date: e.end_date, repeat: "none", is_all_day: true, tags: [OFF_DAY_TAG] };
}

/** 업무 일정이 쉬는 날: 토·일요일, 공휴일·대체공휴일, 사용자 지정 '휴일' */
export function isNonWorkingDay(iso: string): boolean {
  return isWeekendOrHoliday(iso) || isUserOffDay(iso);
}

/** 휴무일이 이어질 수 있는 최대 일수 (설·추석 연휴, 사용자 지정 장기 휴가 + 주말 여유) */
const MAX_OFF_RUN = 45;

/**
 * 반복 규칙을 고려해 todo가 특정 날짜에 발생하는지 (제외한 회차 skipped_dates는 발생하지 않음)
 *
 * 업무(1차 태그 '업무') 일정은 휴무일(토·일요일 + 공휴일·대체공휴일 + 사용자 지정 '휴일', isNonWorkingDay)을 빼고
 * 영업일 기준으로 생성·노출. 다른 일정은 휴무일에도 그대로
 * - 기간 업무: 기간 중 휴무일은 건너뜀. 사용자가 고른 시작일·종료일은 휴무일이어도 표시(완료 기준일 유지)
 * - 매일: 휴무일 제외 (사용자가 고른 시작일은 그대로)
 * - 매주: 시작일 요일 그대로, 그 요일이 공휴일·사용자 지정 휴일이면 건너뜀 (주말 요일을 직접 골랐다면 사용자 선택을 따름)
 * - 매월·분기·매년: 회차가 휴무일이면 다음 영업일로 미룸
 */
export function occursOn(
  todo: MarkerLike,
  iso: string,
): boolean {
  if (iso < todo.date) return false;
  // '휴일' 표시 일정은 업무 태그여도 휴무일 규칙을 받지 않음 (자기 자신을 지우는 순환 방지)
  const work = isWorkTodo(todo) && !isOffDayMarker(todo);
  const repeat: Repeat = todo.repeat;
  // 단일 업무: 기간 업무면 시작일~종료일 내내 표시 (업무는 중간 휴무일 제외)
  if (repeat === "none") {
    const end = rangeEnd(todo);
    if (iso > end) return false;
    return !work || iso === todo.date || iso === end || !isNonWorkingDay(iso);
  }
  if (todo.skipped_dates?.includes(iso)) return false;
  if (work && (repeat === "monthly" || repeat === "quarterly" || repeat === "yearly")) {
    // 휴무일에 걸린 회차는 다음 영업일로. 시작일 자체는 사용자가 고른 날짜 그대로
    if (iso === todo.date) return true;
    if (isNonWorkingDay(iso)) return false;
    const step = repeat === "quarterly" ? 3 : repeat === "yearly" ? 12 : 1;
    const hit = (d: string) => d > todo.date && occursEveryMonths(todo.date, d, step);
    if (hit(iso)) return true;
    // 바로 앞의 연속 휴무일 중에 회차가 있었으면 오늘(첫 영업일)로 미뤄진 것
    for (let d = addDays(iso, -1), i = 0; i < MAX_OFF_RUN && isNonWorkingDay(d); d = addDays(d, -1), i++) {
      if (hit(d)) return true;
    }
    return false;
  }
  if (repeat === "daily") return !work || iso === todo.date || !isNonWorkingDay(iso);
  if (work && repeat === "weekly" && iso !== todo.date && !isWeekend(todo.date) && (isHoliday(iso) || isUserOffDay(iso))) {
    return false;
  }
  // 평일 반복: 토·일요일과 공휴일·대체공휴일에는 발생하지 않음
  // (사용자가 직접 고른 시작일은 휴무일이어도 그대로 표시)
  if (repeat === "weekdays") return iso === todo.date || !isWeekendOrHoliday(iso);
  if (repeat === "weekly") return weekdayIndex(iso) === weekdayIndex(todo.date);
  // 매월·분기·매년: 같은 일자. 해당 월에 그 일자가 없으면 말일에 발생
  if (repeat === "quarterly") return occursEveryMonths(todo.date, iso, 3);
  if (repeat === "yearly") return occursEveryMonths(todo.date, iso, 12);
  return occursEveryMonths(todo.date, iso, 1);
}

/** 두 날짜 사이 일수 (b - a) */
export function daysBetween(a: string, b: string): number {
  return Math.round((parseISODate(b).getTime() - parseISODate(a).getTime()) / 86_400_000);
}

/**
 * 완료 기록에 쓰는 날짜 키
 * - 반복 일정: 보는 날짜(회차)
 * - 기간 업무: 보는 날짜(날짜별 개별 완료). 기간 밖에서 보면(이월 등) 가장 가까운 기간 안 날짜
 * - 하루짜리 단일 일정: 항상 원래 날짜(todo.date)
 */
export function occurrenceDate(todo: RangeLike, viewDate: string): string {
  if (todo.repeat !== "none") return viewDate;
  const end = rangeEnd(todo);
  if (end === todo.date) return todo.date;
  return viewDate < todo.date ? todo.date : viewDate > end ? end : viewDate;
}

/** 여러 날에 걸친 종일 기간 일정인지 (완료하면 기간 전체가 함께 완료) */
export function isAllDaySpan(todo: Todo): boolean {
  return todo.is_all_day && todo.repeat === "none" && isMultiDay(todo);
}

/** 기간 일정이 실제로 보이는 날짜 목록 (업무 태그는 중간 휴무일 제외 규칙 그대로) */
export function spanDates(todo: Todo): string[] {
  const out: string[] = [];
  const end = rangeEnd(todo);
  for (let d = todo.date; d <= end; d = addDays(d, 1)) if (occursOn(todo, d)) out.push(d);
  return out;
}

/** 특정 날짜 기준 완료 여부. 기간 업무는 그 날짜가 completed_dates에 있어야 완료 */
export function isDoneOn(
  todo: Pick<Todo, "completed_dates" | "date" | "repeat"> & { end_date?: string | null },
  iso: string,
): boolean {
  return todo.completed_dates.includes(occurrenceDate(todo, iso));
}

/** 단일 일정 전체를 끝냈는지: 하루짜리는 그날, 기간 업무는 종료일이 완료되었는지 */
export function isFinished(todo: Pick<Todo, "completed_dates" | "date" | "repeat"> & { end_date?: string | null }): boolean {
  return todo.completed_dates.includes(rangeEnd(todo));
}

/**
 * 기간이 바뀔 때 날짜별 완료 기록을 새 기간에 맞춤
 * - 하루짜리 → 기간/하루짜리: 원래 날짜의 완료를 새 시작일로
 * - 기간 업무: 길이를 유지한 이동이면 같은 일수만큼 옮기고, 새 기간 밖 날짜는 버림
 */
export function remapCompleted(
  todo: Pick<Todo, "completed_dates" | "date" | "repeat"> & { end_date?: string | null },
  start: string,
  end: string | null,
): string[] {
  const newEnd = end && end > start ? end : start;
  if (!isMultiDay(todo)) return todo.completed_dates.includes(todo.date) ? [start] : [];
  const delta = daysBetween(todo.date, start);
  const sameLength = daysBetween(rangeEnd(todo), newEnd) === delta;
  const moved = sameLength && delta ? todo.completed_dates.map((d) => addDays(d, delta)) : todo.completed_dates;
  return [...new Set(moved.filter((d) => d >= start && d <= newEnd))].sort();
}

/** 분 → "HH:MM" (1440분은 하루의 끝 23:59로 표기) */
export function minutesToTime(m: number): string {
  const v = Math.max(0, Math.min(m, 1439));
  return `${String(Math.floor(v / 60)).padStart(2, "0")}:${String(v % 60).padStart(2, "0")}`;
}

/** 하루의 끝은 DB에 23:59로 저장(time 입력이 24:00을 표시하지 못함)하지만 화면에는 24:00으로 */
const DAY_END_STORED = 23 * 60 + 59;

/** 표시용 HH:MM (24시 기준). 하루의 끝(23:59 이상)은 24:00 */
export function clockLabel(m: number): string {
  return m >= DAY_END_STORED ? "24:00" : minutesToTime(m);
}

/** 표시용 종료 시각. 저장값 23:59 → 24:00 */
export function endTimeLabel(t: string | null): string {
  const m = timeToMinutes(t);
  return m === null ? "" : clockLabel(m);
}

/** 월 달력 그리드 (월요일 시작, 6주 = 42일) */
export function monthGrid(iso: string): string[] {
  const d = parseISODate(iso);
  const first = toISODate(new Date(d.getFullYear(), d.getMonth(), 1));
  const start = startOfWeek(first);
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

/** 이동 필요: 지난 날짜의 미완료 단일 일정 (기간 업무는 종료일이 지났고 종료일이 미완료) */
export function isOverdue(
  todo: Pick<Todo, "date" | "repeat" | "completed_dates"> & { end_date?: string | null },
  today = todayISO(),
): boolean {
  return todo.repeat === "none" && rangeEnd(todo) < today && !isFinished(todo);
}

/** 오늘 목록에 함께 보이는 지난 미완료(이월) 항목인지: 보는 날짜가 오늘이고, 원래 날짜가 그 이전인 단일 일정 */
export function isCarryOver(todo: RangeLike, viewDate: string, today = todayISO()): boolean {
  return viewDate === today && todo.repeat === "none" && rangeEnd(todo) < viewDate;
}

/** 짧은 날짜 뱃지 표기: 같은 해 "11/22", 다른 해 "25/11/22" */
export function shortMonthDay(iso: string, today = todayISO()): string {
  const [y, m, d] = iso.split("-").map(Number);
  const md = `${m}/${d}`;
  return iso.slice(0, 4) === today.slice(0, 4) ? md : `${String(y).slice(2)}/${md}`;
}
