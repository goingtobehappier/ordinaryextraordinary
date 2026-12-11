export type Repeat = "none" | "daily" | "weekdays" | "weekly" | "monthly" | "quarterly" | "yearly";

/**
 * 1차 태그 (필수, 단일 선택). 항상 6개 슬롯 고정.
 * 1~5번 슬롯은 사용자가 이름을 바꿀 수 있고(user_categories), 6번 '업무'는 영구 고정.
 * 색상·의미(마감 집계 등)는 이름이 아니라 슬롯 위치에 묶임.
 */
export const CATEGORY_COUNT = 6;
export const DEFAULT_CATEGORIES = ["일정", "미팅", "보고", "마감", "회의", "업무"] as const;
export type Category = string;
/** 6번 슬롯(0-based 5) — 잠금 */
export const WORK_SLOT = 5;
export const DEFAULT_CATEGORY: Category = DEFAULT_CATEGORIES[WORK_SLOT];
/** 마감 집계(주간·월간 마감 표시)에 쓰이는 슬롯 — 기본 이름 '마감' */
export const DEADLINE_SLOT = 3;

export type CategoryStyle = { badge: string; block: string; dot: string; text: string };

/** 슬롯별 색상 (badge: 목록용, block: 타임블록용, dot: 캘린더용) */
export const SLOT_STYLES: CategoryStyle[] = [
  { badge: "bg-[#007aff]/12 text-[#0062cc]", block: "border-[#007aff] bg-[#007aff]/15 text-[#0057b8]", dot: "bg-[#007aff]", text: "text-[#0062cc]" },
  { badge: "bg-[#af52de]/12 text-[#8e3bb8]", block: "border-[#af52de] bg-[#af52de]/15 text-[#7f2fa8]", dot: "bg-[#af52de]", text: "text-[#8e3bb8]" },
  { badge: "bg-[#ff9500]/14 text-[#b86b00]", block: "border-[#ff9500] bg-[#ff9500]/15 text-[#a35f00]", dot: "bg-[#ff9500]", text: "text-[#b86b00]" },
  { badge: "bg-[#ff3b30]/12 text-[#d1281e]", block: "border-[#ff3b30] bg-[#ff3b30]/14 text-[#c4271d]", dot: "bg-[#ff3b30]", text: "text-[#d1281e]" },
  { badge: "bg-[#5856d6]/12 text-[#4644b8]", block: "border-[#5856d6] bg-[#5856d6]/15 text-[#3f3da8]", dot: "bg-[#5856d6]", text: "text-[#4644b8]" },
  { badge: "bg-[#00c7be]/14 text-[#00857f]", block: "border-[#00c7be] bg-[#00c7be]/15 text-[#007a74]", dot: "bg-[#00c7be]", text: "text-[#00857f]" },
];
/** 현재 이름 목록에 없는 값(동기화 전 잔여 데이터 등) */
const UNKNOWN_STYLE: CategoryStyle = {
  badge: "bg-black/5 text-ink-2",
  block: "border-[#8e8e93] bg-[#8e8e93]/15 text-[#555]",
  dot: "bg-[#8e8e93]",
  text: "text-ink-2",
};

export function categoryStyle(labels: readonly string[], c: Category): CategoryStyle {
  const i = labels.indexOf(c);
  return i >= 0 ? SLOT_STYLES[i] : UNKNOWN_STYLE;
}

export type Todo = {
  id: string;
  user_id: string;
  title: string;
  category: Category;
  date: string; // YYYY-MM-DD
  /** 기간 업무의 종료일(포함, YYYY-MM-DD). null = 하루짜리. 반복 없는 업무에만 적용 (019 마이그레이션) */
  end_date: string | null;
  start_time: string | null; // HH:MM[:SS]
  end_time: string | null;
  tags: string[];
  repeat: Repeat;
  completed_dates: string[];
  /** 반복 일정에서 제외한 회차 (이번 일정만 변경 → 단일 일정으로 분리된 날짜). 018 마이그레이션 */
  skipped_dates: string[];
  /**
   * 기간 업무의 날짜별 시간 (020 마이그레이션). { "YYYY-MM-DD": { start_time, end_time } }
   * 키가 없는 날짜는 start_time·end_time(기본 시간)을 따름. start_time null = 그날은 시간 미지정
   */
  date_time_overrides: TimeOverrides;
  /** 종일 일정 (022 마이그레이션). true면 start_time·end_time·날짜별 시간이 항상 비어 있음 */
  is_all_day: boolean;
  created_at: string;
  updated_at: string;
  // 세컨드 브레인 (016_second_brain_columns)
  ai_tags?: string[];
  used_tools?: string[];
  retrospective_memo?: string | null;
};

export type TimeOverride = { start_time: string | null; end_time: string | null };
export type TimeOverrides = Record<string, TimeOverride>;

/** DB의 JSONB 값을 정리: 날짜 키 + 시간 문자열(또는 null)만 남김 */
function normalizeOverrides(raw: unknown): TimeOverrides {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: TimeOverrides = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(k) || !v || typeof v !== "object") continue;
    const o = v as Record<string, unknown>;
    const start = typeof o.start_time === "string" && o.start_time ? o.start_time : null;
    const end = start && typeof o.end_time === "string" && o.end_time ? o.end_time : null;
    out[k] = { start_time: start, end_time: end };
  }
  return out;
}

export const DEFAULT_TAG = "기타업무";

export const REPEATS: Repeat[] = ["none", "daily", "weekdays", "weekly", "monthly", "quarterly", "yearly"];

/** DB 행을 앱 형태로 정규화 (컬럼 누락·null이어도 안전하게) */
export function normalizeTodo(row: Record<string, unknown>): Todo {
  const r = row as Partial<Todo> & { due_date?: string | null };
  const date = (r.date ?? r.due_date ?? r.created_at ?? "").slice(0, 10);
  const repeat: Repeat = REPEATS.includes(r.repeat as Repeat) ? (r.repeat as Repeat) : "none";
  return {
    ...(r as Todo),
    category: typeof r.category === "string" && r.category.trim() ? r.category : DEFAULT_CATEGORY,
    date,
    end_date: repeat === "none" && typeof r.end_date === "string" && r.end_date.slice(0, 10) > date ? r.end_date.slice(0, 10) : null,
    // 태그는 필수: 비어 있는 기존 데이터는 기본 태그로 표시
    tags: Array.isArray(r.tags) && r.tags.length ? r.tags : [DEFAULT_TAG],
    repeat,
    completed_dates: Array.isArray(r.completed_dates) ? r.completed_dates : [],
    skipped_dates: Array.isArray(r.skipped_dates) ? r.skipped_dates : [],
    date_time_overrides: normalizeOverrides(r.date_time_overrides),
    is_all_day: r.is_all_day === true,
  };
}

/** 월간 달력에서 연결 바(Span Bar)로 그리는 1차 태그 (종일 일정만) */
export const SPAN_BAR_CATEGORY = "개인";

export type Subtask = { id: string; text: string; done: boolean };

export type TodoDetail = {
  todo_id: string;
  user_id: string;
  memo: string;
  subtasks: Subtask[];
  updated_at: string;
};

export type DailyNote = {
  id: string;
  user_id: string;
  date: string;
  content: string;
  updated_at: string;
};

export type CockpitUser = {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
};

export const REPEAT_LABEL: Record<Repeat, string> = {
  none: "반복 없음",
  daily: "매일",
  weekdays: "평일",
  weekly: "매주",
  monthly: "매월",
  quarterly: "분기(3개월)",
  yearly: "매년",
};
