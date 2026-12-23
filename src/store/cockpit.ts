"use client";

import { create } from "zustand";
import { dbSetupMessage } from "@/lib/dbSetup";
import { persist, createJSONStorage } from "zustand/middleware";
import { createClient } from "@/lib/supabase/client";
import {
  addDays,
  startOfWeek,
  addMonths,
  daysBetween,
  isAllDaySpan,
  isDoneOn,
  isMultiDay,
  isOverdue,
  occurrenceDate,
  remapCompleted,
  occursOn,
  spanDates,
  pruneOverrides,
  rangeEnd,
  isOffDayMarker,
  setOffDayMarkerSource,
  shiftOverrides,
  timedOn,
  todayISO,
} from "@/lib/date";
import { fetchAllPages } from "@/lib/fetchAll";
import { loadTodoDetail, saveTodoDetail } from "@/lib/todoDetails";
import {
  DEFAULT_TAG,
  normalizeTodo,
  type Category,
  type Repeat,
  type Todo,
} from "@/lib/types";

// ───────────────────────────── 단축키 ─────────────────────────────
export type ShortcutAction =
  | "newTodo"
  | "focusNote"
  | "focusSearch"
  | "prevDay"
  | "nextDay"
  | "goToday"
  | "viewDay"
  | "viewWeek"
  | "viewMonth"
  | "viewSummary"
  | "closeDetail"
  | "openShortcuts";

export const SHORTCUT_META: Record<ShortcutAction, string> = {
  newTodo: "새 할 일 추가",
  focusNote: "데일리 노트 포커스",
  focusSearch: "검색창 포커스",
  prevDay: "이전 날짜",
  nextDay: "다음 날짜",
  goToday: "오늘로 이동",
  viewDay: "일간 보기",
  viewWeek: "주간 보기",
  viewMonth: "월간 보기",
  viewSummary: "요약 보기",
  closeDetail: "상세 패널 닫기",
  openShortcuts: "단축키 설정 열기",
};

export const DEFAULT_SHORTCUTS: Record<ShortcutAction, string> = {
  newTodo: "N",
  focusNote: "Alt+M",
  focusSearch: "Alt+K",
  prevDay: "Alt+ArrowLeft",
  nextDay: "Alt+ArrowRight",
  goToday: "Alt+T",
  viewDay: "Alt+1",
  viewWeek: "Alt+2",
  viewMonth: "Alt+3",
  viewSummary: "Alt+4",
  closeDetail: "Alt+W",
  openShortcuts: "Alt+/",
};

// ───────────────────────────── 상태 ─────────────────────────────
export { DEFAULT_TAG };

export type ViewMode = "day" | "week" | "month";
/** 중앙 영역 화면: 일반 보기 + 검색 결과 / 요약 전용 뷰 */
export type MainView = ViewMode | "search" | "summary";

/** 중앙 전체를 쓰는 특수 뷰 (상세는 모달로 편집) */
export const isFullView = (v: MainView): v is "search" | "summary" => v === "search" || v === "summary";

export type DateRange = { start: string; end: string };

const orderRange = (r: DateRange): DateRange => (r.start <= r.end ? r : { start: r.end, end: r.start });

/** 기본 조회 기간(검색·요약): 올해 1월 1일 ~ 오늘 */
export function defaultSearchRange(): DateRange {
  const today = todayISO();
  return { start: `${today.slice(0, 4)}-01-01`, end: today };
}

/** 태그 필수 규칙: 공백 제거 후 비어 있으면 기본 태그 */
const requireTags = (tags: string[]) => {
  const clean = tags.map((t) => t.trim()).filter(Boolean);
  return clean.length ? clean : [DEFAULT_TAG];
};

/** 최근 사용순 목록 앞에 새로 쓰인 태그를 올림 */
const bumpRecent = (recent: string[], used: string[]) =>
  used.length ? [...new Set([...used, ...recent])] : recent;

const mergeTags = (base: string[], add: string[]) =>
  add.every((t) => base.includes(t)) ? base : Array.from(new Set([...base, ...add])).sort((a, b) => a.localeCompare(b, "ko"));

/** 로드된 todos + 기존 이동 필요 목록에서 이동 필요 항목을 다시 계산 */
const recomputeOverdue = (overdue: Todo[], todos: Todo[]) => {
  const byId = new Map<string, Todo>();
  [...overdue, ...todos].forEach((t) => byId.set(t.id, t));
  // todos 쪽이 최신 상태이므로 덮어씀
  todos.forEach((t) => byId.set(t.id, t));
  return [...byId.values()].filter((t) => isOverdue(t)).sort((a, b) => a.date.localeCompare(b.date));
};

export type NewTodoInput = {
  title: string;
  category: Category;
  date: string;
  /** 기간 업무의 종료일 (선택, 반복 없는 업무만) */
  end_date?: string | null;
  start_time: string | null;
  end_time: string | null;
  tags: string[];
  repeat: Repeat;
  /** 종일 일정 (true면 시간 없이 저장) */
  is_all_day?: boolean;
};

export type TodoPatch = Partial<
  Pick<
    Todo,
    | "title"
    | "category"
    | "date"
    | "end_date"
    | "start_time"
    | "end_time"
    | "tags"
    | "repeat"
    | "completed_dates"
    | "skipped_dates"
    | "date_time_overrides"
    | "is_all_day"
    | "ai_tags"
    | "used_tools"
    | "retrospective_memo"
  >
>;

/** 일정 이동·시간 변경 (지정한 값만 바뀜) */
export type ScheduleChange = { date?: string; start_time?: string | null; end_time?: string | null };
/** 반복 일정 변경 범위: 이번 회차만 / 모든 반복 일정 */
export type RepeatScope = "this" | "all";
/** 종일 기간 일정 중간 날짜 종료 확인 대기 */
export type EndPrompt = { todo: Todo; date: string };
/** 반복 일정 변경 범위 선택 대기 중인 요청 */
export type RepeatPrompt = { todo: Todo; occDate: string; change: ScheduleChange };

/** 날짜를 옮길 때 완료·제외 기록도 같은 일수만큼 함께 옮기는 반복 (회차 날짜가 시작일 기준으로 정해지는 규칙) */
const SHIFT_HISTORY_REPEATS: Repeat[] = ["weekly", "monthly", "quarterly", "yearly"];

/** DB에 저장된 적 없는 임시 id (uuid가 아님) → 서버 요청 없이 로컬에서만 처리 */
const isPersistedId = (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

/** 스키마가 앱보다 오래돼 실패한 경우 실행할 마이그레이션 안내 */
function describeTodoError(e: { code?: string; message: string }): string {
  if (e.code === "23514" && /repeat/i.test(e.message)) {
    return dbSetupMessage("분기·매년 반복", "M018");
  }
  if ((e.code === "PGRST204" || e.code === "42703") && /end_date/.test(e.message)) {
    return dbSetupMessage("기간 업무", "M019");
  }
  if ((e.code === "PGRST204" || e.code === "42703") && /date_time_overrides/.test(e.message)) {
    return dbSetupMessage("기간 업무 날짜별 시간", "M020");
  }
  if ((e.code === "PGRST204" || e.code === "42703") && /is_all_day/.test(e.message)) {
    return dbSetupMessage("종일 일정", "M022");
  }
  if ((e.code === "PGRST204" || e.code === "42703") && /skipped_dates/.test(e.message)) {
    return dbSetupMessage("이번 일정만 변경", "M018");
  }
  return e.message;
}

/**
 * 이 기기에서 삭제한 할 일 id. 상세 패널의 늦은 메모 저장(언마운트 flush 등)이
 * 이미 지운 과업에 저장을 시도해 '저장 실패' 알림을 띄우지 않도록 확인용으로 씀
 */
const deletedIds = new Set<string>();

/**
 * 종일 ↔ 시간 지정 상태를 한 패치 안에서 일관되게 맞춤
 * - 종일로 바꾸면 시간·날짜별 시간을 비움 (HH:MM이 남지 않게)
 * - 종일 일정에 시간을 넣으면(타임블록 드롭·상세 패널 시간 입력) 종일을 해제
 * 종일 컬럼은 실제로 바뀔 때만 보냄 → 022 마이그레이션 전 DB에서도 기존 저장이 그대로 동작
 */
function withAllDayRule(todo: Todo | undefined, patch: TodoPatch): TodoPatch {
  if (patch.is_all_day === true) {
    const next: TodoPatch = { ...patch, start_time: null, end_time: null };
    if (todo && Object.keys(todo.date_time_overrides).length) next.date_time_overrides = {};
    return next;
  }
  if (patch.is_all_day === undefined && todo?.is_all_day) {
    const timed =
      !!patch.start_time || Object.values(patch.date_time_overrides ?? {}).some((o) => !!o.start_time);
    if (timed) return { ...patch, is_all_day: false };
  }
  return patch;
}
export const isTodoDeleted = (id: string) => deletedIds.has(id);

type CockpitState = {
  /** 로그인 사용자 id — 모든 조회/저장에 user_id로 명시 (RLS와 이중 보호) */
  userId: string | null;
  view: MainView;
  /** 검색 뷰를 닫으면 돌아갈 보기 */
  prevView: ViewMode;
  searchRange: DateRange;
  summaryRange: DateRange;
  /** 데이터 변경 카운터 (검색 결과 등 외부 목록 재조회용) */
  rev: number;
  selectedDate: string;
  /**
   * 상단 7일 스트립의 기준일(첫째 날). 스트립 = weekStart ~ weekStart + 6일.
   * 기본은 오늘이 보이는 7일. 선택한 날짜가 스트립 밖으로 나가면 weekMode 규칙으로 다시 계산
   * (저장하지 않음 → 새로고침 시 오늘 기준)
   */
  weekStart: string;
  /** 7일 스트립 표시 기준 (기기에 저장) */
  weekMode: WeekMode;
  selectedTodoId: string | null;
  activeTags: string[];
  activeCategories: Category[];
  /** 월간 보기 상단 1차 태그 필터 (비어 있으면 전체) */
  monthCategories: Category[];
  /** 요약 보기 1차 태그 필터 (비어 있으면 전체) */
  summaryCategories: Category[];
  searchQuery: string;
  shortcuts: Record<ShortcutAction, string>;
  shortcutsOpen: boolean;
  /** 주간·월간 달력 칸에서 완료 항목 숨김 (기본 켜짐) */
  hideCompleted: boolean;
  /** 반복 일정 이동 시 범위 선택 대기 (RepeatScopeDialog가 표시) */
  repeatPrompt: RepeatPrompt | null;
  /** 종일 기간 일정을 마지막 날이 아닌 날짜에서 완료하려 할 때 확인 대기 (AllDayEndDialog가 표시) */
  endPrompt: EndPrompt | null;

  todos: Todo[];
  overdue: Todo[];
  allTags: string[];
  /** 2차 태그 최근 사용순 (할 일 생성/등록 시각 기준, 최신이 앞) */
  recentTags: string[];
  loadedRange: string | null;
  loading: boolean;
  error: string | null;

  setUserId: (id: string | null) => void;
  setView: (view: ViewMode) => void;
  openSearch: () => void;
  openSummary: () => void;
  /** 검색/요약 뷰를 닫고 이전 보기로 */
  closeFullView: () => void;
  /** 홈(로고): 주간 보기 · 오늘 날짜로 초기화하고 상세·검색·단축키 창을 닫음 */
  goHome: () => void;
  setSearchRange: (range: DateRange) => void;
  setSummaryRange: (range: DateRange) => void;
  /** 스토어 밖에서 저장한 데이터(상세 메모·데일리 노트) 변경 알림 */
  bumpRev: () => void;
  /** 로드 범위 밖의 할 일(검색 결과 등)을 상세 패널에서 열 수 있도록 추가 */
  ensureTodo: (todo: Todo) => void;
  setSelectedDate: (date: string) => void;
  shiftDate: (days: number) => void;
  /** 7일 스트립을 7일 단위로 이전/다음 (선택 날짜도 같은 칸 위치 그대로 함께 이동) */
  shiftWeek: (weeks: number) => void;
  /** 오늘로: 오늘을 선택하고 스트립도 오늘이 보이는 7일로 (표시 기준 유지) */
  goToday: () => void;
  /** 7일 스트립 표시 기준 전환 (선택 날짜는 그대로, 새 스트립에도 항상 보임) */
  setWeekMode: (mode: WeekMode) => void;
  selectTodo: (id: string | null) => void;
  toggleTag: (tag: string) => void;
  toggleCategory: (c: Category) => void;
  toggleMonthCategory: (c: Category) => void;
  clearMonthCategories: () => void;
  toggleSummaryCategory: (c: Category) => void;
  clearSummaryCategories: () => void;
  /** 일간·주간 1차 태그 필터만 해제 (2차 태그 필터는 유지) */
  clearCategories: () => void;
  clearTags: () => void;
  setSearchQuery: (q: string) => void;
  setShortcut: (action: ShortcutAction, combo: string) => void;
  resetShortcuts: () => void;
  setShortcutsOpen: (open: boolean) => void;
  setError: (msg: string | null) => void;
  setHideCompleted: (hide: boolean) => void;

  loadRange: (start: string, end: string, force?: boolean) => Promise<void>;
  loadOverdue: () => Promise<void>;
  loadAllTags: () => Promise<void>;
  addTodo: (input: NewTodoInput) => Promise<Todo | null>;
  /** 낙관적 반영 후 저장. 실패하면 해당 항목만 되돌리고 false */
  updateTodo: (id: string, patch: TodoPatch) => Promise<boolean>;
  /** extra: 날짜와 함께 바꿀 값 (예: 타임블록에 놓을 때 시작·종료 시각) */
  moveTodoToDate: (todo: Todo, date: string, extra?: TodoPatch) => Promise<void>;
  deleteTodo: (id: string) => Promise<void>;
  /** 단일 업무의 기간 설정: 시작일·종료일(포함). 종료일이 시작일 이하·null이면 하루짜리 */
  setTodoRange: (todo: Todo, start: string, end: string | null) => Promise<boolean>;
  /**
   * 일정 날짜·시간 변경의 단일 진입점 (타임블록 드래그·리사이즈, 목록/달력 드롭, 상세 패널 시간 수정).
   * 단일 일정은 기존 id의 행만 UPDATE (복제 없음), 반복 일정은 범위 선택 창을 띄움.
   * occDate: 변경을 시작한 회차 날짜
   */
  scheduleTodo: (todo: Todo, occDate: string, change: ScheduleChange) => Promise<void>;
  /** 범위 선택 창의 결과 처리 (null = 취소: 아무것도 바꾸지 않음) */
  resolveRepeatPrompt: (scope: RepeatScope | null) => Promise<void>;
  rescheduleRepeat: (todo: Todo, occDate: string, change: ScheduleChange, scope: RepeatScope) => Promise<void>;
  /**
   * 완료 토글. 종일 기간 일정은 기간 전체를 함께 완료/취소하며,
   * 마지막 날이 아닌 날짜에서 완료하면 확인 창(endPrompt)을 먼저 띄움 (confirmed = 확인 후 호출)
   */
  toggleDone: (todo: Todo, date: string, confirmed?: boolean) => Promise<void>;
  /** 종일 기간 일정 종료 확인 결과 (false = 취소: 아무것도 바꾸지 않음) */
  resolveEndPrompt: (ok: boolean) => Promise<void>;
  /**
   * 반복 일정의 한 회차만 건너뛰기: 마스터 행의 skipped_dates에 회차 날짜를 기록 (규칙·다른 회차는 그대로).
   * 성공하면 true. 해당 날짜에 발생하지 않는 회차거나 단일 일정이면 아무것도 하지 않고 false
   */
  skipOccurrence: (todo: Todo, occDate: string) => Promise<boolean>;
  clearError: () => void;

  /** Realtime: 다른 기기에서 추가·수정된 할 일을 반영 (로드 범위 밖이면 목록에서 제외) */
  applyRemoteTodo: (row: Record<string, unknown>) => void;
  /** Realtime: 다른 기기에서 삭제된 할 일을 제거 */
  removeRemoteTodo: (id: string) => void;
  /** 재연결·앱 복귀 시 놓친 변경을 다시 불러옴 */
  resync: () => Promise<void>;
};

/**
 * 이 기기에서 저장 중인 할 일 id별 요청 수.
 * 저장 중에는 앞선 저장의 Realtime 메아리가 낙관적 상태를 되돌리지 않도록 원격 반영을 건너뜀
 * (마지막 저장의 메아리는 요청이 끝난 뒤 도착해 최종 상태로 맞춰짐).
 */
const pendingWrites = new Map<string, number>();
const beginWrite = (id: string) => pendingWrites.set(id, (pendingWrites.get(id) ?? 0) + 1);
const endWrite = (id: string) => {
  const n = (pendingWrites.get(id) ?? 1) - 1;
  if (n > 0) pendingWrites.set(id, n);
  else pendingWrites.delete(id);
};

/** 로드된 범위(loadRange 조건과 동일)에 포함되는 할 일인지 */
const inLoadedRange = (t: Todo, loadedRange: string | null) => {
  if (!loadedRange) return false;
  const [start, end] = loadedRange.split("_");
  return t.repeat === "none" ? rangeEnd(t) >= start && t.date <= end : t.date <= end;
};

/** DB에 end_date 컬럼이 있는지 (019 마이그레이션 전이면 조회 조건에서 빼고 다시 시도) */
let rangeColumn = true;
const isMissingEndDate = (e: { code?: string; message: string } | null) =>
  !!e && /end_date/.test(e.message) && (e.code === "42703" || e.code === "PGRST204" || e.code === "PGRST100" || /column/i.test(e.message));

const supabase = () => createClient();

/** 7일 스트립 일수 */
export const WEEK_WINDOW_DAYS = 7;
/** date가 기준일 start부터 7일(start ~ start + 6) 안에 있는지 */
export const inWeekWindow = (start: string, date: string) =>
  date >= start && date <= addDays(start, WEEK_WINDOW_DAYS - 1);

/** 7일 스트립 표시 기준: rolling = 기준일(기본 오늘)부터 7일 / calendar = 기준일이 속한 주 월~일 */
export type WeekMode = "rolling" | "calendar";
/** 표시 기준에 따라 date가 보이는 7일의 첫째 날 */
export const weekStartFor = (mode: WeekMode, date: string) => (mode === "calendar" ? startOfWeek(date) : date);

// ───────────────────────── 캘린더 조회 캐시 ─────────────────────────
/** 기준 날짜 앞뒤로 미리 불러올 개월 수 */
const WINDOW_MONTHS = 2;
/** 한 번의 구간 조회에서 받을 최대 건수 (서버 max-rows에 잘리지 않도록 페이지로 나눠 받음) */
const RANGE_LIMIT = 20000;
const RANGE_PAGE = 1000;
/** 태그 목록 조회: Supabase 기본 max rows와 같은 1,000행 단위, 안전 상한 100,000행 */
const TAG_PAGE = 1000;
const TAG_SCAN_LIMIT = 100_000;
/** 캐시를 이어 붙였을 때 이 일수를 넘으면 새 구간으로 교체 (메모리·Realtime 처리량 제한) */
const MAX_CACHE_DAYS = 400;

const parseRange = (key: string | null): DateRange | null => {
  if (!key) return null;
  const [start, end] = key.split("_");
  return { start, end };
};
const rangeKey = (r: DateRange) => `${r.start}_${r.end}`;
const minISO = (a: string, b: string) => (a < b ? a : b);
const maxISO = (a: string, b: string) => (a > b ? a : b);
const spanDays = (r: DateRange) => (Date.parse(r.end) - Date.parse(r.start)) / 86_400_000;

/** 화면 정렬 기준 (시작 시각 → 생성 시각, 시간 없는 일정은 뒤로) */
const byStartThenCreated = (a: Todo, b: Todo) =>
  (a.start_time ?? "~").localeCompare(b.start_time ?? "~") || a.created_at.localeCompare(b.created_at);

/**
 * 구간 조회.
 * - withRepeatBefore: 구간 시작 전에 시작한 반복 일정도 포함 (캐시를 새로 만들 때만 필요.
 *   이어 붙이는 구간에서는 이미 받은 범위에 들어 있음)
 */
async function fetchTodosRange(userId: string, r: DateRange, withRepeatBefore: boolean) {
  const parts = [`and(date.gte.${r.start},date.lte.${r.end})`];
  if (withRepeatBefore) parts.push(`and(repeat.neq.none,date.lt.${r.start})`);
  // 구간 앞에서 시작해 구간 안까지 이어지는 기간 업무
  if (rangeColumn) parts.push(`and(date.lt.${r.start},end_date.gte.${r.start})`);
  const filter = parts.join(",");
  const res = await fetchAllPages(
    (from, to) =>
      supabase()
        .from("todos")
        .select("*")
        .eq("user_id", userId)
        .or(filter)
        .order("date", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to),
    { pageSize: RANGE_PAGE, max: RANGE_LIMIT },
  );
  if (rangeColumn && isMissingEndDate(res.error)) {
    rangeColumn = false;
    return fetchTodosRange(userId, r, withRepeatBefore);
  }
  return { todos: res.data.map(normalizeTodo), error: res.error, truncated: res.truncated };
}

/** 동시에 진행 중인 구간 조회 수 (loading 표시용) */
let inflight = 0;
/** 캐시를 통째로 교체할 때마다 증가 — 교체 전에 출발한 이어 붙이기 응답은 버림 */
let cacheGen = 0;

export const useCockpit = create<CockpitState>()(
  persist(
    (set, get) => {
      /** 로그인 사용자 id (없으면 null → 요청하지 않음) */
      const uid = () => get().userId;
      return {
      userId: null,
      view: "week",
      prevView: "week",
      searchRange: defaultSearchRange(),
      summaryRange: defaultSearchRange(),
      rev: 0,
      selectedDate: todayISO(),
      weekStart: todayISO(),
      weekMode: "rolling",
      selectedTodoId: null,
      activeTags: [],
      activeCategories: [],
      monthCategories: [],
      summaryCategories: [],
      searchQuery: "",
      shortcuts: DEFAULT_SHORTCUTS,
      shortcutsOpen: false,
      hideCompleted: true,
      repeatPrompt: null,
      endPrompt: null,

      todos: [],
      overdue: [],
      allTags: [],
      recentTags: [],
      loadedRange: null,
      loading: false,
      error: null,

      setUserId: (id) => set({ userId: id }),
      setView: (view) => set({ view, prevView: view }),
      openSearch: () =>
        set((s) => ({ view: "search", prevView: isFullView(s.view) ? s.prevView : s.view, selectedTodoId: null })),
      openSummary: () =>
        set((s) => ({ view: "summary", prevView: isFullView(s.view) ? s.prevView : s.view, selectedTodoId: null })),
      closeFullView: () => set((s) => ({ view: s.prevView, selectedTodoId: null })),
      goHome: () =>
        set((s) => ({
          view: "week",
          prevView: "week",
          selectedDate: todayISO(),
          weekStart: weekStartFor(s.weekMode, todayISO()),
          selectedTodoId: null,
          searchQuery: "",
          shortcutsOpen: false,
        })),
      // 시작일이 종료일보다 늦으면 서로 맞춤
      setSearchRange: (range) => set({ searchRange: orderRange(range) }),
      setSummaryRange: (range) => set({ summaryRange: orderRange(range) }),
      bumpRev: () => set((s) => ({ rev: s.rev + 1 })),
      ensureTodo: (todo) =>
        set((s) => (s.todos.some((t) => t.id === todo.id) ? s : { todos: [...s.todos, todo] })),
      // 스트립 안의 날짜를 고르면 스트립은 그대로, 밖의 날짜(월간·검색·하루 이동 등)를 고르면
      // 그 날짜부터 7일(오늘부터) 또는 그 날짜가 속한 주(월~일)
      setSelectedDate: (date) =>
        set((s) => ({
          selectedDate: date,
          selectedTodoId: null,
          weekStart: inWeekWindow(s.weekStart, date) ? s.weekStart : weekStartFor(s.weekMode, date),
        })),
      shiftDate: (days) => get().setSelectedDate(addDays(get().selectedDate, days)),
      shiftWeek: (weeks) =>
        set((s) => ({
          weekStart: addDays(s.weekStart, 7 * weeks),
          // 선택이 스트립 밖에 있던 예외 상황에서도 새 스트립 안에 들어오도록 첫째 날로
          selectedDate: inWeekWindow(s.weekStart, s.selectedDate)
            ? addDays(s.selectedDate, 7 * weeks)
            : addDays(s.weekStart, 7 * weeks),
          selectedTodoId: null,
        })),
      goToday: () => {
        const today = todayISO();
        set((s) => ({ selectedDate: today, weekStart: weekStartFor(s.weekMode, today), selectedTodoId: null }));
      },
      setWeekMode: (mode) =>
        set((s) => {
          if (s.weekMode === mode) return s;
          const today = todayISO();
          // '오늘부터'로 바꿀 때 선택 날짜가 오늘부터 7일 안이면 오늘 기준, 아니면(다른 주를 보던 중) 선택 날짜 기준
          const base = mode === "rolling" && inWeekWindow(today, s.selectedDate) ? today : s.selectedDate;
          return { weekMode: mode, weekStart: weekStartFor(mode, base) };
        }),
      selectTodo: (id) => set({ selectedTodoId: id }),
      toggleTag: (tag) =>
        set((s) => ({
          activeTags: s.activeTags.includes(tag)
            ? s.activeTags.filter((t) => t !== tag)
            : [...s.activeTags, tag],
        })),
      toggleCategory: (c) =>
        set((s) => ({
          activeCategories: s.activeCategories.includes(c)
            ? s.activeCategories.filter((x) => x !== c)
            : [...s.activeCategories, c],
        })),
      toggleMonthCategory: (c) =>
        set((s) => ({
          monthCategories: s.monthCategories.includes(c)
            ? s.monthCategories.filter((x) => x !== c)
            : [...s.monthCategories, c],
        })),
      clearMonthCategories: () => set({ monthCategories: [] }),
      toggleSummaryCategory: (c) =>
        set((s) => ({
          summaryCategories: s.summaryCategories.includes(c)
            ? s.summaryCategories.filter((x) => x !== c)
            : [...s.summaryCategories, c],
        })),
      clearSummaryCategories: () => set({ summaryCategories: [] }),
      clearCategories: () => set({ activeCategories: [] }),
      clearTags: () => set({ activeTags: [], activeCategories: [] }),
      setSearchQuery: (q) => set({ searchQuery: q }),
      setShortcut: (action, combo) =>
        set((s) => ({ shortcuts: { ...s.shortcuts, [action]: combo } })),
      resetShortcuts: () => set({ shortcuts: DEFAULT_SHORTCUTS }),
      setShortcutsOpen: (open) => set({ shortcutsOpen: open }),
      setError: (msg) => set({ error: msg }),
      setHideCompleted: (hide) => set({ hideCompleted: hide }),

      loadRange: async (start, end, force = false) => {
        const userId = uid();
        if (!userId) return;
        // 필요한 구간: 보이는 범위 + 기준 날짜(selectedDate) 앞뒤 2개월.
        // 월 단위로 맞춰서 같은 달 안에서 날짜를 옮길 때는 재조회하지 않음
        const monthStart = `${get().selectedDate.slice(0, 7)}-01`;
        const want: DateRange = {
          start: minISO(start, addMonths(monthStart, -WINDOW_MONTHS)),
          end: maxISO(end, addDays(addMonths(monthStart, WINDOW_MONTHS + 1), -1)),
        };
        const loaded = parseRange(get().loadedRange);
        // 이미 캐시에 다 들어 있으면 재요청하지 않음
        if (!force && loaded && loaded.start <= want.start && loaded.end >= want.end) return;

        // 기존 캐시와 맞닿거나 겹치면 빠진 구간만 받아 병합, 아니면(멀리 점프·강제 새로고침) 교체
        const union = loaded && { start: minISO(loaded.start, want.start), end: maxISO(loaded.end, want.end) };
        const touches = !!loaded && want.start <= addDays(loaded.end, 1) && want.end >= addDays(loaded.start, -1);
        const fits = !!union && touches && spanDays(union) <= MAX_CACHE_DAYS;
        const extend = !force && fits;
        // 강제 새로고침(재연결 등)은 지금까지 받은 범위 전체를 다시 받음
        const target = fits ? union! : want;
        const gen = extend ? cacheGen : ++cacheGen;
        inflight++;
        set({ loading: true, loadedRange: rangeKey(target) });

        let results: Awaited<ReturnType<typeof fetchTodosRange>>[];
        if (extend) {
          const gaps: DateRange[] = [];
          if (want.start < loaded!.start) gaps.push({ start: want.start, end: addDays(loaded!.start, -1) });
          if (want.end > loaded!.end) gaps.push({ start: addDays(loaded!.end, 1), end: want.end });
          results = await Promise.all(gaps.map((g) => fetchTodosRange(userId, g, false)));
        } else {
          results = [await fetchTodosRange(userId, target, true)];
        }
        inflight--;

        if (gen !== cacheGen || uid() !== userId) {
          if (!inflight) set({ loading: false });
          return; // 그 사이 캐시가 교체됨 (더 최근 요청이 있음)
        }
        const failed = results.find((r) => r.error);
        if (failed) {
          // 빠진 구간이 생기지 않도록 캐시 범위를 무효화 → 다음 이동 때 새로 받음
          set({ loading: inflight > 0, loadedRange: null, error: failed.error!.message });
          return;
        }
        if (results.some((r) => r.truncated)) {
          set({ error: `한 번에 불러올 수 있는 일정 수(${RANGE_LIMIT.toLocaleString()}건)를 넘어 일부만 표시됩니다.` });
        }

        const fetched = results.flatMap((r) => r.todos);
        set((s) => {
          const byId = new Map<string, Todo>();
          if (extend) s.todos.forEach((t) => byId.set(t.id, t));
          // 서버 값으로 갱신. 저장 중인 항목은 낙관적 상태(로컬 값)를 유지
          for (const t of fetched) if (!pendingWrites.has(t.id) || !byId.has(t.id)) byId.set(t.id, t);
          const todos = [...byId.values()].sort(byStartThenCreated);
          return { loading: inflight > 0, todos, overdue: recomputeOverdue(s.overdue, todos) };
        });
      },

      loadOverdue: async () => {
        const userId = uid();
        if (!userId) return;
        const { data, error } = await supabase()
          .from("todos")
          .select("*")
          .eq("user_id", userId)
          .eq("repeat", "none")
          .lt("date", todayISO())
          // 최근 날짜부터 받아야 완료된 옛 기록에 밀려 최근 미완료가 잘리지 않음 (표시 순서는 recomputeOverdue가 정렬)
          .order("date", { ascending: false })
          .limit(1000);
        if (error) return;
        set((s) => ({ overdue: recomputeOverdue((data ?? []).map(normalizeTodo), s.todos) }));
      },

      loadAllTags: async () => {
        // 태그 콤보박스용: 내 할 일 전체에서 사용된 태그
        const userId = uid();
        if (!userId) return;
        // .limit()만 쓰면 Supabase max rows(기본 1,000행)에서 조용히 잘려 오래된 태그가 빠짐
        // → range()로 1,000행씩 끝까지 받음 (고유 키 id까지 정렬해 페이지 경계 중복·누락 방지)
        const { data, error } = await fetchAllPages<{ tags: string[] | null }>(
          (from, to) =>
            supabase()
              .from("todos")
              .select("tags")
              .eq("user_id", userId)
              .order("created_at", { ascending: false })
              .order("id", { ascending: false })
              .range(from, to),
          { pageSize: TAG_PAGE, max: TAG_SCAN_LIMIT },
        );
        if (error && !data.length) return;
        // 최신 할 일부터 순회 → 처음 등장한 순서가 곧 최근 사용순
        const tags = data.flatMap((r) => r.tags ?? []);
        set((s) => ({
          allTags: mergeTags(s.allTags, [DEFAULT_TAG, ...tags]),
          recentTags: bumpRecent([...new Set(tags)], s.recentTags),
        }));
      },

      addTodo: async (input) => {
        const userId = uid();
        if (!userId) {
          set({ error: "로그인이 필요합니다." });
          return null;
        }
        // 종료일이 없으면 컬럼을 보내지 않음 (019 마이그레이션 전 DB에서도 추가 가능)
        const { end_date, is_all_day, ...rest } = input;
        const ranged = end_date && end_date > input.date && input.repeat === "none" ? { ...rest, end_date } : rest;
        // 종일 일정: 시간 없이 저장. 종일이 아니면 컬럼을 보내지 않음 (022 마이그레이션 전 DB에서도 추가 가능)
        const row = is_all_day ? { ...ranged, start_time: null, end_time: null, is_all_day: true } : ranged;
        const { data, error } = await supabase()
          .from("todos")
          .insert({ ...row, user_id: userId, tags: requireTags(input.tags) })
          .select()
          .single();
        if (error) {
          set({ error: describeTodoError(error) });
          return null;
        }
        const todo = normalizeTodo(data);
        set((s) => ({
          todos: [...s.todos, todo],
          rev: s.rev + 1,
          allTags: mergeTags(s.allTags, todo.tags),
          recentTags: bumpRecent(s.recentTags, todo.tags),
        }));
        return todo;
      },

      updateTodo: async (id, rawPatch) => {
        const tagged = rawPatch.tags ? { ...rawPatch, tags: requireTags(rawPatch.tags) } : rawPatch;
        const prev = get().todos;
        const prevTodo = prev.find((t) => t.id === id);
        const patch = withAllDayRule(prevTodo ?? get().overdue.find((t) => t.id === id), tagged);
        const prevOver = get().overdue.find((t) => t.id === id);
        const apply = (t: Todo) => (t.id === id ? { ...t, ...patch } : t);
        // 이 할 일에 새로 등록된 태그만 최근 사용으로 올림
        const before = prev.find((t) => t.id === id)?.tags ?? [];
        const newlyAdded = patch.tags?.filter((t) => !before.includes(t)) ?? [];
        const todos = prev.map(apply);
        set((s) => ({
          todos,
          overdue: recomputeOverdue(s.overdue.map(apply), todos),
          allTags: patch.tags ? mergeTags(s.allTags, patch.tags) : s.allTags,
          recentTags: bumpRecent(s.recentTags, newlyAdded),
        }));
        // 아직 서버에 없는 임시 항목은 로컬 반영만
        if (!isPersistedId(id)) return true;
        beginWrite(id);
        const { error } = await supabase().from("todos").update(patch).eq("id", id).eq("user_id", uid() ?? "");
        endWrite(id);
        if (error) {
          // 이 항목만 저장 전 상태로 되돌림 (그 사이 바뀐 다른 항목은 유지)
          set((s) => {
            const todos = prevTodo ? s.todos.map((t) => (t.id === id ? prevTodo : t)) : s.todos;
            const overdue = [...s.overdue.filter((t) => t.id !== id), ...(prevOver ? [prevOver] : [])];
            return {
              todos,
              overdue: recomputeOverdue(overdue, todos),
              error: `저장하지 못해 원래대로 되돌렸습니다: ${describeTodoError(error)}`,
            };
          });
          return false;
        }
        set((s) => ({ rev: s.rev + 1 }));
        return true;
      },

      moveTodoToDate: async (todo, date, extra) => {
        if (todo.date === date) {
          if (extra) await get().updateTodo(todo.id, extra);
          return;
        }
        if (todo.repeat !== "none") {
          set({ error: "반복 일정은 상세 패널에서 시작일·반복을 변경하세요." });
          return;
        }
        // 목록에 없던(이동 필요 목록에서 온) 항목도 화면에 보이도록 추가
        if (!get().todos.some((t) => t.id === todo.id)) set((s) => ({ todos: [...s.todos, todo] }));
        // 기간 업무는 길이를 유지한 채 함께 이동
        const delta = daysBetween(todo.date, date);
        const shift: TodoPatch =
          todo.end_date && extra?.end_date === undefined ? { end_date: addDays(todo.end_date, delta) } : {};
        // 날짜별 시간도 같은 일수만큼 옮김 (있을 때만 보냄 → 020 마이그레이션 전 DB에서도 이동 가능)
        if (Object.keys(todo.date_time_overrides).length && extra?.date_time_overrides === undefined) {
          shift.date_time_overrides = shiftOverrides(todo.date_time_overrides, delta);
        }
        // 완료 기록: 하루짜리는 새 날짜로, 기간 업무는 날짜별 완료를 같은 일수만큼 옮김
        const newEnd = extra?.end_date !== undefined ? extra.end_date : todo.end_date ? addDays(todo.end_date, delta) : null;
        await get().updateTodo(todo.id, {
          ...shift,
          ...extra,
          date,
          completed_dates: remapCompleted(todo, date, newEnd),
        });
      },

      setTodoRange: async (todo, start, end) => {
        if (todo.repeat !== "none") {
          set({ error: "반복 일정은 기간을 지정할 수 없습니다. 반복을 '반복 없음'으로 바꾼 뒤 설정하세요." });
          return false;
        }
        const end_date = end && end > start ? end : null;
        if (start === todo.date && end_date === todo.end_date) return true;
        const patch: TodoPatch = { end_date };
        // 날짜별 시간: 길이를 유지한 이동이면 함께 옮기고, 기간이 줄면 범위 밖 날짜는 버림
        if (Object.keys(todo.date_time_overrides).length) {
          const delta = daysBetween(todo.date, start);
          const sameLength = !!end_date && !!todo.end_date && daysBetween(todo.end_date, end_date) === delta;
          const moved = sameLength ? shiftOverrides(todo.date_time_overrides, delta) : todo.date_time_overrides;
          patch.date_time_overrides = pruneOverrides(moved, start, end_date);
        }
        if (start !== todo.date) patch.date = start;
        // 날짜별 완료 기록도 새 기간에 맞춤 (이동이면 옮기고, 기간 밖 날짜는 버림)
        const completed_dates = remapCompleted(todo, start, end_date);
        if (completed_dates.join() !== todo.completed_dates.join()) patch.completed_dates = completed_dates;
        if (!get().todos.some((t) => t.id === todo.id)) set((s) => ({ todos: [...s.todos, todo] }));
        return get().updateTodo(todo.id, patch);
      },

      deleteTodo: async (id) => {
        const prevTodo = get().todos.find((t) => t.id === id);
        const prevOver = get().overdue.find((t) => t.id === id);
        // 목록·타임블록(같은 todos에서 파생)·이동 필요 목록·선택 상태를 한 번에 제거
        deletedIds.add(id);
        set((s) => ({
          todos: s.todos.filter((t) => t.id !== id),
          overdue: s.overdue.filter((t) => t.id !== id),
          selectedTodoId: s.selectedTodoId === id ? null : s.selectedTodoId,
          repeatPrompt: s.repeatPrompt?.todo.id === id ? null : s.repeatPrompt,
        }));
        // 서버에 저장된 적 없는 임시 id: 로컬 제거로 끝 (요청·오류 없음)
        if (!isPersistedId(id)) {
          set((s) => ({ rev: s.rev + 1 }));
          return;
        }

        const userId = uid() ?? "";
        const sb = supabase();
        const removeTodo = () => sb.from("todos").delete().eq("id", id).eq("user_id", userId).select("id");
        beginWrite(id);
        let res = await removeTodo();
        // 레거시 DB: todo_details FK에 on delete cascade가 없으면 세부 메모 때문에 막힘 → 메모를 먼저 지우고 재시도
        if (res.error?.code === "23503") {
          await sb.from("todo_details").delete().eq("todo_id", id);
          res = await removeTodo();
        }
        let gone = !res.error && !!res.data?.length;
        // 0건 삭제: RLS 거부이거나 이미 지워진 항목(다른 기기·Realtime). 실제로 남아 있는지 확인
        if (!res.error && !gone) {
          const check = await sb.from("todos").select("id").eq("id", id).maybeSingle();
          gone = !check.error && !check.data;
        }
        endWrite(id);

        if (gone) {
          set((s) => ({ rev: s.rev + 1 }));
          return;
        }
        deletedIds.delete(id);
        set((s) => {
          const todos =
            prevTodo && !s.todos.some((t) => t.id === id) ? [...s.todos, prevTodo].sort(byStartThenCreated) : s.todos;
          return {
            todos,
            overdue: recomputeOverdue([...s.overdue, ...(prevOver ? [prevOver] : [])], todos),
            error: `과업을 삭제하지 못했습니다: ${res.error ? describeTodoError(res.error) : "권한을 확인해 주세요."}`,
          };
        });
      },

      scheduleTodo: async (todo, occDate, change) => {
        // 기간 업무의 시간 변경: 기간 전체가 아니라 조작한 그 날짜의 시간만 따로 저장
        const latest = get().todos.find((t) => t.id === todo.id) ?? todo;
        const timeOnly = change.date === undefined || change.date === occDate;
        if (latest.repeat === "none" && isMultiDay(latest) && timeOnly && occursOn(latest, occDate)) {
          const cur = timedOn(latest, occDate);
          const start = change.start_time !== undefined ? change.start_time : cur.start_time;
          const end = start ? (change.end_time !== undefined ? change.end_time : cur.end_time) : null;
          // DB 값은 HH:MM:SS일 수 있으므로 HH:MM으로 비교
          const hm = (t: string | null) => t?.slice(0, 5) ?? null;
          if (hm(start) === hm(cur.start_time) && hm(end) === hm(cur.end_time)) return;
          const overrides = { ...latest.date_time_overrides };
          // 기본 시간과 같아지면 따로 저장할 필요 없음
          if (hm(start) === hm(latest.start_time) && hm(end) === hm(latest.end_time)) delete overrides[occDate];
          else overrides[occDate] = { start_time: start, end_time: end };
          await get().updateTodo(latest.id, { date_time_overrides: overrides });
          return;
        }
        const startChanged = change.start_time !== undefined && change.start_time !== todo.start_time;
        const endChanged = change.end_time !== undefined && change.end_time !== todo.end_time;
        const dateChanged = change.date !== undefined && change.date !== occDate;
        if (!startChanged && !endChanged && !dateChanged) return;
        const times: TodoPatch = {};
        if (change.start_time !== undefined) times.start_time = change.start_time;
        if (change.end_time !== undefined) times.end_time = change.end_time;

        if (todo.repeat === "none") {
          // 단일 일정: 기존 id 행의 시간·날짜 필드만 UPDATE (새 행·임시 id를 만들지 않음)
          if (change.date && change.date !== todo.date) await get().moveTodoToDate(todo, change.date, times);
          else await get().updateTodo(todo.id, times);
          return;
        }
        // 반복 일정: 실제 회차에서 시작한 변경이면 범위를 묻고, 아니면(검색 결과 등) 규칙 전체에 적용
        if (!occursOn(todo, occDate)) {
          await get().rescheduleRepeat(todo, occDate, change, "all");
          return;
        }
        set({ repeatPrompt: { todo, occDate, change } });
      },

      resolveRepeatPrompt: async (scope) => {
        const req = get().repeatPrompt;
        set({ repeatPrompt: null });
        // 취소: 저장 전이므로 화면은 원래 위치 그대로
        if (!req || !scope) return;
        // 창이 떠 있는 동안 바뀌었을 수 있으므로 최신 값 기준
        const latest = get().todos.find((t) => t.id === req.todo.id) ?? req.todo;
        await get().rescheduleRepeat(latest, req.occDate, req.change, scope);
      },

      rescheduleRepeat: async (todo, occDate, change, scope) => {
        const userId = uid();
        if (!userId) return;
        const start_time = change.start_time !== undefined ? change.start_time : todo.start_time;
        const end_time = change.end_time !== undefined ? change.end_time : todo.end_time;
        const newDate = change.date ?? occDate;

        if (scope === "all") {
          // 모든 반복 일정: 마스터 행의 시간(날짜를 옮기면 시작일·요일/일자까지)을 함께 변경
          const patch: TodoPatch = { start_time, end_time };
          const delta = daysBetween(occDate, newDate);
          if (delta) {
            patch.date = addDays(todo.date, delta);
            if (SHIFT_HISTORY_REPEATS.includes(todo.repeat)) {
              patch.completed_dates = todo.completed_dates.map((d) => addDays(d, delta));
              patch.skipped_dates = todo.skipped_dates.map((d) => addDays(d, delta));
            }
          }
          await get().updateTodo(todo.id, patch);
          return;
        }

        // 이번 일정만: 이 회차를 단일 일정으로 분리(INSERT)하고, 마스터에는 이 날짜를 제외로 기록
        const wasDone = todo.completed_dates.includes(occDate);
        const sb = supabase();
        const { data, error } = await sb
          .from("todos")
          .insert({
            user_id: userId,
            title: todo.title,
            category: todo.category,
            tags: requireTags(todo.tags),
            date: newDate,
            start_time,
            end_time,
            // 종일 반복 일정의 날짜만 옮긴 회차는 종일 유지 (시간을 정했으면 시간 지정 일정)
            ...(todo.is_all_day && !start_time ? { is_all_day: true } : {}),
            repeat: "none",
            completed_dates: wasDone ? [newDate] : [],
          })
          .select()
          .single();
        if (error) {
          set({ error: `이번 일정을 분리하지 못했습니다: ${describeTodoError(error)}` });
          return;
        }
        const single = normalizeTodo(data);
        set((s) => ({ todos: [...s.todos.filter((t) => t.id !== single.id), single].sort(byStartThenCreated) }));

        const ok = await get().updateTodo(todo.id, {
          skipped_dates: [...new Set([...todo.skipped_dates, occDate])],
          completed_dates: todo.completed_dates.filter((d) => d !== occDate),
        });
        if (!ok) {
          // 제외 기록에 실패하면 같은 회차가 둘로 보이므로 분리한 일정을 되돌림
          await sb.from("todos").delete().eq("id", single.id).eq("user_id", userId);
          set((s) => ({ todos: s.todos.filter((t) => t.id !== single.id) }));
          return;
        }
        // 세부 메모·하위 작업은 분리한 회차에도 복사 (실패해도 일정 분리는 유지)
        const detail = await loadTodoDetail(sb, todo.id);
        if (detail.ok && (detail.data.memo || detail.data.subtasks.length)) {
          await saveTodoDetail(sb, single.id, detail.data, userId);
        }
        set((s) => ({
          rev: s.rev + 1,
          selectedTodoId: s.selectedTodoId === todo.id ? single.id : s.selectedTodoId,
        }));
      },

      toggleDone: async (todo, date, confirmed = false) => {
        // 이동 필요 목록에서만 불러온(캐시 밖) 항목도 완료 후 상세 패널에서 계속 보이도록 추가
        if (!get().todos.some((t) => t.id === todo.id)) set((s) => ({ todos: [...s.todos, todo] }));
        // 종일 기간 일정: 기간 전체를 하나의 일정으로 완료/취소
        if (isAllDaySpan(todo)) {
          const key = occurrenceDate(todo, date);
          if (isDoneOn(todo, key)) {
            const span = new Set(spanDates(todo));
            await get().updateTodo(todo.id, { completed_dates: todo.completed_dates.filter((d) => !span.has(d)) });
            return;
          }
          // 마지막 날이 아니면 실수로 통째로 끝내지 않도록 먼저 확인
          if (key !== rangeEnd(todo) && !confirmed) {
            set({ endPrompt: { todo, date: key } });
            return;
          }
          await get().updateTodo(todo.id, {
            completed_dates: [...new Set([...todo.completed_dates, ...spanDates(todo)])].sort(),
          });
          return;
        }
        // 하루짜리 단일 업무는 원래 날짜에, 기간 업무는 체크한 그 날짜에만 기록 (날짜별 개별 완료)
        const key = occurrenceDate(todo, date);
        const completed_dates = isDoneOn(todo, key)
          ? todo.completed_dates.filter((d) => d !== key)
          : [...todo.completed_dates, key];
        await get().updateTodo(todo.id, { completed_dates });
      },

      resolveEndPrompt: async (ok) => {
        const req = get().endPrompt;
        set({ endPrompt: null });
        if (!req || !ok) return;
        // 창이 떠 있는 동안 바뀌었을 수 있으므로 최신 값 기준
        const latest = get().todos.find((t) => t.id === req.todo.id) ?? req.todo;
        await get().toggleDone(latest, req.date, true);
      },

      skipOccurrence: async (todo, occDate) => {
        if (todo.repeat === "none" || !occursOn(todo, occDate)) return false;
        const ok = await get().updateTodo(todo.id, {
          skipped_dates: [...new Set([...todo.skipped_dates, occDate])].sort(),
          // 건너뛴 회차의 완료 기록은 남기지 않음
          completed_dates: todo.completed_dates.filter((d) => d !== occDate),
        });
        if (ok) set((s) => ({ selectedTodoId: s.selectedTodoId === todo.id ? null : s.selectedTodoId }));
        return ok;
      },

      clearError: () => set({ error: null }),

      applyRemoteTodo: (row) => {
        const todo = normalizeTodo(row);
        // 이 기기에서 방금 삭제한 항목의 늦은 UPDATE 메아리로 되살아나지 않도록
        if (!todo.id || todo.user_id !== uid() || pendingWrites.has(todo.id) || deletedIds.has(todo.id)) return;
        set((s) => {
          const exists = s.todos.some((t) => t.id === todo.id);
          const todos = inLoadedRange(todo, s.loadedRange)
            ? exists
              ? s.todos.map((t) => (t.id === todo.id ? todo : t))
              : [...s.todos, todo]
            : s.todos.filter((t) => t.id !== todo.id);
          return {
            todos,
            overdue: recomputeOverdue(
              [...s.overdue.filter((t) => t.id !== todo.id), ...(isOverdue(todo) ? [todo] : [])],
              todos,
            ),
            rev: s.rev + 1,
            allTags: mergeTags(s.allTags, todo.tags),
          };
        });
      },

      removeRemoteTodo: (id) => {
        // DELETE 이벤트는 user_id로 걸러지지 않으므로(기본키만 전달) 화면에 있는 항목만 처리
        const s0 = get();
        if (pendingWrites.has(id) || !(s0.todos.some((t) => t.id === id) || s0.overdue.some((t) => t.id === id))) return;
        set((s) => ({
          todos: s.todos.filter((t) => t.id !== id),
          overdue: s.overdue.filter((t) => t.id !== id),
          selectedTodoId: s.selectedTodoId === id ? null : s.selectedTodoId,
          rev: s.rev + 1,
        }));
      },

      resync: async () => {
        const range = get().loadedRange;
        if (range) {
          const [start, end] = range.split("_");
          await get().loadRange(start, end, true);
        }
        await get().loadOverdue();
        set((s) => ({ rev: s.rev + 1 }));
      },
      };
    },
    {
      name: "cockpit-prefs",
      storage: createJSONStorage(() => localStorage),
      version: 1,
      // v0 → v1: '새 할 일' 기본 단축키 Alt+N → N (사용자가 바꾼 값은 유지)
      migrate: (persisted, version) => {
        const p = (persisted ?? {}) as Partial<CockpitState>;
        if (version < 1 && p.shortcuts?.newTodo === "Alt+N") {
          p.shortcuts = { ...p.shortcuts, newTodo: "N" };
        }
        return p as CockpitState;
      },
      // 사용자 환경설정만 저장 (데이터는 Supabase가 원본)
      partialize: (s) => ({
        shortcuts: s.shortcuts,
        hideCompleted: s.hideCompleted,
        weekMode: s.weekMode,
        activeTags: s.activeTags,
        activeCategories: s.activeCategories,
        monthCategories: s.monthCategories,
        summaryCategories: s.summaryCategories,
        // 검색 뷰는 저장하지 않고 원래 보기로 복원
        view: isFullView(s.view) ? s.prevView : s.view,
        prevView: s.prevView,
      }),
      merge: (persisted, current) => {
        const p = persisted as Partial<CockpitState> | undefined;
        const weekMode: WeekMode = p?.weekMode === "calendar" ? "calendar" : "rolling";
        return {
          ...current,
          ...p,
          weekMode,
          weekStart: weekStartFor(weekMode, current.selectedDate),
          shortcuts: { ...DEFAULT_SHORTCUTS, ...(p?.shortcuts ?? {}) },
        };
      },
    },
  ),
);

// 사용자가 '휴일'로 지정한 종일 일정 → 업무 일정 제외 날짜. 지금 불러온 할 일 목록을 기준으로 판별 (occursOn이 사용)
setOffDayMarkerSource("todos", () => useCockpit.getState().todos, (list) => list.filter(isOffDayMarker));
