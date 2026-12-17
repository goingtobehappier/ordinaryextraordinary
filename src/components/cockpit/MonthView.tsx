"use client";

import { useState } from "react";
import { Check, ChevronLeft, ChevronRight, Flag, Loader2 } from "lucide-react";
import { useCockpit } from "@/store/cockpit";
import {
  WEEKDAY_KO,
  addDays,
  formatLong,
  isDoneOn,
  isMultiDay,
  monthGrid,
  occursOn,
  parseISODate,
  rangeLabel,
  shortTime,
  timeToMinutes,
  timedOn,
  toISODate,
  todayISO,
} from "@/lib/date";
import { startTodoDrag } from "@/lib/dnd";
import { DEADLINE_SLOT, type Todo } from "@/lib/types";
import { useCategoryLabels, useCategoryStyle } from "@/store/categories";
import { cn } from "@/lib/cn";
import { getKoreanHoliday } from "@/lib/holidays";
import { HolidayBadge } from "./HolidayBadge";
import { HideCompletedToggle } from "./HideCompletedToggle";
import { GlassButton, GlassPanel } from "@/components/ui/Glass";
import { isDateDrop, useDropToDate } from "./WeekBar";
import { allDayChipStyle, allDayItemTooltip, useAllDayItemsByDate, type AllDayItem } from "./AllDayBanner";
import { coversDate, useAllDay, type AllDayEvent } from "@/store/allDay";
import { EndHandle } from "./RangeBar";
import { CategoryFilterChips, useActiveCategoryFilter } from "./CategoryFilterChips";
import { ExternalEventRow, useExternalEventsByDate, useSourceColors } from "./ExternalEvents";

const MAX_ITEMS = 3;
/** 한 주 행에 쌓는 연결 바 최대 줄 수 (넘치는 바는 그 날짜의 '+N건 더보기'에 합산) */
const MAX_LANES = 3;

/**
 * 월간 연결 바 하나의 원본: 종일로 보이는 모든 일정
 * - 종일 할 일(is_all_day): 1차 태그 무관. 기간·반복 일정은 할 일 하나 = 바 하나,
 *   같은 제목·같은 1차 태그의 하루짜리 종일 할 일이 이어진 날짜에 있으면 하나의 바로 이음
 * - 직접 등록한 종일 일정(연차·휴가 등 all_day_events, 시작일~종료일)
 * - 외부 캘린더의 종일 일정 (같은 캘린더·같은 제목이 이어진 날짜면 하나의 바)
 * 시간 지정 일정은 대상이 아님 (칸 목록에 시간과 함께 표시)
 */
type SpanSource = {
  key: string;
  title: string;
  emoji: string | null;
  /** 할 일 하나로 된 바: 완료 체크·종료일 손잡이 표시 */
  todo: Todo | null;
  /** 그 날짜의 할 일 (할 일 바만). 클릭·끌기는 포인터 아래 날짜의 할 일에 적용 */
  todoOn: ((iso: string) => Todo | undefined) | null;
  /** 할 일이 아닌 종일 일정의 색 (할 일은 1차 태그 색) */
  color: string | null;
  category: string | null;
  on: (iso: string) => boolean;
  doneOn: (iso: string) => boolean;
  /** 같은 위치·길이일 때 줄 배치 순서 */
  order: string;
  tooltip: string;
  /** 직접 등록한 종일 일정(all_day_events) 바: 누르면 수정 모달 */
  event?: AllDayEvent | null;
};

/** 한 주 행 안의 연결 바 조각 */
type SpanSegment = {
  source: SpanSource;
  /** 주 행 안의 시작·끝 칸 (0~6, 포함) */
  start: number;
  end: number;
  lane: number;
  /** 앞 주 행에서 이어져 들어옴 / 다음 주 행으로 이어짐 (해당 끝은 둥글지 않게) */
  fromPrev: boolean;
  toNext: boolean;
  /** 조각 안의 모든 날짜가 완료 */
  done: boolean;
};

/**
 * 한 주 행(7칸)의 연결 바 조각과 줄(lane) 배치.
 * 같은 원본이 연속으로 보이는 날짜를 하나의 조각으로 묶고, 주 행 경계에서는 나눠서 다음 행 첫 칸부터 이어 그림.
 * 줄 배치: 먼저 시작 → 긴 조각 → 원본 순서대로 빈 줄에 채움 (겹치는 조각은 다른 줄)
 */
function layoutWeekSpans(week: string[], sources: SpanSource[]) {
  const raw: Omit<SpanSegment, "lane">[] = [];
  for (const source of sources) {
    let start = -1;
    for (let c = 0; c <= week.length; c++) {
      const on = c < week.length && source.on(week[c]);
      if (on && start < 0) start = c;
      if (!on && start >= 0) {
        const end = c - 1;
        raw.push({
          source,
          start,
          end,
          fromPrev: start === 0 && source.on(addDays(week[0], -1)),
          toNext: end === week.length - 1 && source.on(addDays(week[week.length - 1], 1)),
          done: week.slice(start, end + 1).every((iso) => source.doneOn(iso)),
        });
        start = -1;
      }
    }
  }
  raw.sort((a, b) => a.start - b.start || b.end - b.start - (a.end - a.start) || a.source.order.localeCompare(b.source.order));
  const laneEnds: number[] = [];
  const segments: SpanSegment[] = raw.map((seg) => {
    let lane = laneEnds.findIndex((end) => end < seg.start);
    if (lane < 0) lane = laneEnds.length;
    laneEnds[lane] = seg.end;
    return { ...seg, lane };
  });
  return { segments, laneCount: Math.min(laneEnds.length, MAX_LANES) };
}

/** 종일 할 일 → 바 원본. 하루짜리 단일 종일 할 일은 같은 제목·1차 태그끼리 묶어 이어진 날짜를 한 바로 */
function todoSpanSources(allDayTodos: Todo[], visibleOn: (t: Todo, iso: string) => boolean): SpanSource[] {
  const groups = new Map<string, Todo[]>();
  const out: SpanSource[] = [];
  const single = (t: Todo): SpanSource => ({
    key: `todo:${t.id}`,
    title: t.title,
    emoji: null,
    todo: t,
    todoOn: (iso) => (visibleOn(t, iso) ? t : undefined),
    color: null,
    category: t.category,
    on: (iso) => visibleOn(t, iso),
    doneOn: (iso) => isDoneOn(t, iso),
    order: `1${t.created_at}`,
    tooltip: `${t.title} · 종일${isMultiDay(t) ? ` · ${rangeLabel(t)}` : ""}`,
  });
  for (const t of allDayTodos) {
    if (t.repeat !== "none" || isMultiDay(t)) {
      out.push(single(t));
      continue;
    }
    const k = `${t.category}\u0000${t.title.trim()}`;
    const list = groups.get(k);
    if (list) list.push(t);
    else groups.set(k, [t]);
  }
  for (const [k, members] of groups) {
    if (members.length === 1) {
      out.push(single(members[0]));
      continue;
    }
    const todoOn = (iso: string) => members.find((t) => visibleOn(t, iso));
    const first = members.reduce((a, b) => (a.created_at <= b.created_at ? a : b));
    out.push({
      key: `todos:${k}`,
      title: first.title,
      emoji: null,
      todo: null,
      todoOn,
      color: null,
      category: first.category,
      on: (iso) => !!todoOn(iso),
      doneOn: (iso) => {
        const t = todoOn(iso);
        return !!t && isDoneOn(t, iso);
      },
      order: `1${first.created_at}`,
      tooltip: `${first.title} · 종일 연속 일정`,
    });
  }
  return out;
}

/** 직접 등록한 종일 일정 + 외부 캘린더 종일 일정 → 바 원본 (달력에 보이는 날짜 기준) */
function allDaySpanSources(days: string[], itemsOn: (iso: string) => AllDayItem[]): SpanSource[] {
  const groups = new Map<string, { item: AllDayItem; dates: Set<string> }>();
  for (const iso of days) {
    for (const item of itemsOn(iso)) {
      const k = item.event ? `ev:${item.event.id}` : `ext:${item.source ?? ""}:${item.color}:${item.title}`;
      const g = groups.get(k);
      if (g) g.dates.add(iso);
      else groups.set(k, { item, dates: new Set([iso]) });
    }
  }
  return [...groups].map(([k, { item, dates }]) => {
    const event = item.event;
    return {
      key: k,
      title: item.title,
      emoji: item.emoji,
      todo: null,
      todoOn: null,
      color: item.color,
      category: null,
      // 직접 등록 일정은 달력 범위 밖 날짜(주 행 경계 이어짐 판단)도 기간으로 계산
      on: event ? (iso: string) => coversDate(event, iso) : (iso: string) => dates.has(iso),
      doneOn: () => false,
      order: `0${event?.created_at ?? ""}${item.title}`,
      tooltip: `${allDayItemTooltip(item)}${event?.is_off_day ? " · 휴일(업무 일정 제외)" : ""}${event ? " · 눌러서 수정" : ""}`,
      event,
    };
  });
}

/** 여러 칸에 걸친 바에서 포인터 아래의 날짜 (칸 사이 간격은 무시하고 너비를 칸 수로 나눔) */
function dateAtPointer(e: React.MouseEvent<HTMLElement>, week: string[], seg: SpanSegment): string {
  const rect = e.currentTarget.getBoundingClientRect();
  const span = seg.end - seg.start + 1;
  const offset = rect.width > 0 ? Math.floor(((e.clientX - rect.left) / rect.width) * span) : 0;
  return week[seg.start + Math.min(span - 1, Math.max(0, offset))];
}

/**
 * 월간 보기: 클릭 = 날짜 선택(우측 과업 리스트·노트 연동, 선택 유지), 더블클릭 = 일간 보기로 열기
 * onPickDate가 있으면(모바일 월간 탭) 클릭·Enter 모두 날짜를 고른 뒤 onPickDate 호출 (일간 보기 전환 없음)
 *
 * 레이아웃: 주 행마다 [날짜 머리 | 연결 바 줄 × N | 칸 본문] 그리드.
 * 날짜 칸 배경(클릭·드롭 대상)은 모든 줄에 걸쳐 깔리고, 머리·본문은 그 위에 겹쳐 그림(빈 곳 클릭은 배경으로 통과).
 * 연결 바는 같은 행의 칸을 가로질러 grid-column span으로 배치 → 칸 사이 간격까지 끊김 없이 이어짐
 */
export function MonthView({ onPickDate, className }: { onPickDate?: (iso: string) => void; className?: string } = {}) {
  const styleOf = useCategoryStyle();
  const labels = useCategoryLabels();
  const deadlineLabel = labels[DEADLINE_SLOT];
  // 1차 태그 필터: 비어 있으면 전체. 이름이 바뀌면 스토어에서 함께 바뀌고, 현재 이름에 없는 값은 무시
  const storedFilter = useCockpit((s) => s.monthCategories);
  const toggleFilter = useCockpit((s) => s.toggleMonthCategory);
  const clearFilter = useCockpit((s) => s.clearMonthCategories);
  const filter = useActiveCategoryFilter(storedFilter);
  const filtering = filter.length > 0;
  const selectedDate = useCockpit((s) => s.selectedDate);
  const setSelectedDate = useCockpit((s) => s.setSelectedDate);
  const goToday = useCockpit((s) => s.goToday);
  const selectTodo = useCockpit((s) => s.selectTodo);
  const selectedTodoId = useCockpit((s) => s.selectedTodoId);
  const setView = useCockpit((s) => s.setView);
  const todos = useCockpit((s) => s.todos);
  const toggleDone = useCockpit((s) => s.toggleDone);
  const hideCompleted = useCockpit((s) => s.hideCompleted);
  const loading = useCockpit((s) => s.loading);
  const dropToDate = useDropToDate();
  const [dragOver, setDragOver] = useState<string | null>(null);
  const externalOn = useExternalEventsByDate();
  const sourceColors = useSourceColors();
  const allDayOn = useAllDayItemsByDate();

  const cur = parseISODate(selectedDate);
  const month = cur.getMonth();
  const days = monthGrid(selectedDate);
  const weeks = Array.from({ length: days.length / 7 }, (_, w) => days.slice(w * 7, w * 7 + 7));
  const today = todayISO();

  const shiftMonth = (n: number) => {
    const d = new Date(cur.getFullYear(), cur.getMonth() + n, 1);
    setSelectedDate(toISODate(d));
  };

  const matchesFilter = (t: Todo) => !filtering || filter.includes(t.category);
  // 연결 바 대상: 필터·완료 숨김을 칸 목록과 같은 기준으로 적용 (완료 숨김이면 완료한 날짜에서 바가 끊김)
  const spanVisibleOn = (t: Todo, iso: string) => occursOn(t, iso) && !(hideCompleted && isDoneOn(t, iso));
  const spanSources = [
    // 연차·휴가·외부 종일 일정은 태그가 없어 1차 태그 필터와 무관하게 표시 (기존 종일 칩과 같은 기준)
    ...allDaySpanSources(days, allDayOn),
    ...todoSpanSources(
      todos.filter((t) => t.is_all_day && matchesFilter(t)),
      spanVisibleOn,
    ),
  ];

  /** 날짜 선택 (모바일 월간 탭은 onPickDate로 일정 화면 열기) */
  const openAllDayEditor = useAllDay((s) => s.openEditor);
  const pickDate = (iso: string) => {
    if (iso !== selectedDate) setSelectedDate(iso);
    onPickDate?.(iso);
  };
  const openDay = (iso: string) => {
    if (onPickDate) return;
    setSelectedDate(iso);
    setView("day");
  };
  /** 일정 선택. 같은 날짜에서 이미 선택된 일정을 다시 누르면 선택 해제(상세 닫힘) */
  const pickTodo = (t: Todo, iso: string) => {
    if (onPickDate) {
      pickDate(iso);
      return;
    }
    if (iso === selectedDate && selectedTodoId === t.id) {
      selectTodo(null);
      return;
    }
    setSelectedDate(iso);
    selectTodo(t.id);
  };

  /** 날짜 칸의 클릭·드롭 처리. 배경 + 그 위에 겹친 머리·본문(안의 일정 항목에서 올라온 이벤트)에 함께 붙임 */
  const cellEvents = (iso: string) => ({
    onClick: () => pickDate(iso),
    onDoubleClick: () => openDay(iso),
    onDragOver: (e: React.DragEvent) => {
      if (!isDateDrop(e)) return;
      e.preventDefault();
      setDragOver(iso);
    },
    onDragLeave: () => setDragOver((d) => (d === iso ? null : d)),
    onDrop: (e: React.DragEvent) => {
      setDragOver(null);
      dropToDate(e, iso);
    },
  });

  return (
    <GlassPanel className={cn("flex h-[560px] min-h-0 min-w-0 flex-col overflow-hidden sm:h-[640px] lg:h-auto lg:flex-1", className)}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-black/5 px-4 py-3 sm:px-6 sm:py-3.5 lite:px-3 lite:py-1.5 lite:md:flex-nowrap">
        <h2 className="shrink-0 whitespace-nowrap text-[17px] font-semibold tracking-[-0.01em] sm:text-[19px] lite:text-[15px]">
          {cur.getFullYear()}년 {month + 1}월
        </h2>
        <div className="flex shrink-0">
          <GlassButton className="px-1.5" onClick={() => shiftMonth(-1)} aria-label="이전 달">
            <ChevronLeft className="size-4" />
          </GlassButton>
          <GlassButton className="px-1.5" onClick={() => shiftMonth(1)} aria-label="다음 달">
            <ChevronRight className="size-4" />
          </GlassButton>
        </div>
        <GlassButton className="shrink-0 whitespace-nowrap text-xs" onClick={goToday}>
          오늘
        </GlassButton>
        {/* 1차 태그 필터 (토글 · 다중 선택). 좁은 화면에서는 가로 스크롤 */}
        <CategoryFilterChips value={filter} onToggle={toggleFilter} onClear={clearFilter} />
        {loading && <Loader2 className="size-4 shrink-0 animate-spin text-ink-2" />}
        <HideCompletedToggle className="ml-auto 2xl:ml-0" />
        <span className="ml-auto hidden min-w-0 truncate text-xs text-ink-2 2xl:block" title="클릭: 날짜 선택 · 더블클릭: 일간 보기 · 끌어서 날짜 이동 · 오른쪽 끝을 끌어 기간 설정">
          클릭: 날짜 선택 · 더블클릭: 일간 보기 · 끌어서 날짜 이동 · 오른쪽 끝을 끌어 기간 설정
        </span>
      </div>

      <div className="grid grid-cols-7 border-b border-black/5 px-1.5 pt-2 sm:px-3 lite:px-1.5 lite:pt-1">
        {WEEKDAY_KO.map((w, i) => (
          <div key={w} className={cn("px-1 pb-1.5 lite:pb-0.5 text-center text-xs font-medium sm:px-2 sm:text-left", i >= 5 ? "text-[#ff3b30]/80" : "text-ink-2")}>
            {w}
          </div>
        ))}
      </div>

      <div className="grid min-h-0 flex-1 grid-rows-6 gap-1 p-1.5 sm:gap-1.5 sm:p-3 lite:gap-1 lite:p-1.5">
        {weeks.map((week) => {
          const { segments, laneCount } = layoutWeekSpans(week, spanSources);
          const shownSegments = segments.filter((s) => s.lane < MAX_LANES);
          // 줄이 넘쳐 그리지 못한 바는 해당 날짜의 '+N건'에 합산
          const overflowOn = (col: number) => segments.filter((s) => s.lane >= MAX_LANES && s.start <= col && s.end >= col).length;
          // 바 줄만큼 칸 목록 줄 수를 줄여 칸 높이를 넘지 않게 (최소 1줄)
          const itemCap = Math.max(1, MAX_ITEMS - laneCount);
          // 머리(auto) · 바 줄(모바일 6px / sm 이상 18px) · 본문(남은 높이)
          const rows = laneCount
            ? `auto repeat(${laneCount}, var(--lane)) minmax(0, 1fr)`
            : "auto minmax(0, 1fr)";
          const bodyRow = laneCount + 2;
          return (
            <div
              key={week[0]}
              className="grid min-h-0 grid-cols-7 gap-x-1 [--lane:6px] sm:gap-x-1.5 sm:[--lane:18px]"
              style={{ gridTemplateRows: rows }}
            >
              {week.map((iso, col) => {
                // 기간 업무도 날짜마다 일반 일정처럼 한 줄로: 그 날짜의 시간(날짜별 시간 우선)으로 시간순 정렬
                const dayItems = todos.filter((t) => occursOn(t, iso) && matchesFilter(t)).map((t) => timedOn(t, iso));
                // 완료 숨김(기본): 좁은 칸에는 남은 일만. 마감 표시는 원래도 미완료 기준
                const shownAll = hideCompleted ? dayItems.filter((t) => !isDoneOn(t, iso)) : dayItems;
                // 종일 일정은 연결 바로 그리므로 칸 목록에서 제외 (날짜마다 제목이 중복되지 않게)
                const items = shownAll
                  .filter((t) => !t.is_all_day)
                  .sort(
                    (a, b) =>
                      (timeToMinutes(a.start_time) ?? 9999) - (timeToMinutes(b.start_time) ?? 9999) ||
                      a.created_at.localeCompare(b.created_at),
                  );
                const inMonth = parseISODate(iso).getMonth() === month;
                const selected = iso === selectedDate;
                const holiday = getKoreanHoliday(iso);
                const due = items.filter((t) => t.category === deadlineLabel && !isDoneOn(t, iso)).length;
                // 외부 일정은 할 일 다음 남는 칸에 표시, 넘치는 건수는 '더보기'에 합산
                // 태그 필터 중에는 태그가 없는 외부 캘린더 일정은 숨김
                // 종일 외부 일정은 날짜 옆 종일 칩으로 표시하므로 제외
                const external = filtering ? [] : externalOn(iso).filter((e) => !e.allDay);
                const externalShown = external.slice(0, Math.max(0, itemCap - items.length));
                const hidden =
                  items.length + external.length - Math.min(items.length, itemCap) - externalShown.length + overflowOn(col);
                const total = shownAll.length + external.length;
                const events = cellEvents(iso);
                return [
                  // 칸 배경: 클릭·더블클릭·키보드·드롭 대상 (머리~본문 전체 높이)
                  <div
                    key={`${iso}-bg`}
                    role="button"
                    tabIndex={0}
                    {...events}
                    aria-pressed={selected}
                    aria-label={`${formatLong(iso)}${holiday ? ` ${holiday}` : ""}, 일정 ${total}건${onPickDate ? " — 눌러서 일정 보기" : ""}`}
                    onKeyDown={(e) => {
                      if (e.key !== "Enter" && !(onPickDate && e.key === " ")) return;
                      e.preventDefault();
                      setSelectedDate(iso);
                      if (onPickDate) onPickDate(iso);
                      else setView("day");
                    }}
                    style={{ gridColumn: col + 1, gridRow: "1 / -1" }}
                    className={cn(
                      "relative z-0 min-h-0 min-w-0 cursor-pointer rounded-md border outline-none transition-[background-color,border-color,box-shadow]",
                      "focus-visible:ring-2 focus-visible:ring-apple-blue/40",
                      selected ? "border-apple-blue/50 bg-apple-blue/[0.07]" : "border-white/50 bg-white/40 hover:bg-white/70",
                      !inMonth && "opacity-45",
                      dragOver === iso && "ring-2 ring-apple-mint",
                    )}
                  />,
                  // 날짜 머리
                  <div
                    key={`${iso}-head`}
                    {...events}
                    style={{ gridColumn: col + 1, gridRow: 1 }}
                    className={cn(
                      "pointer-events-none relative z-[1] flex min-w-0 flex-wrap items-center gap-1 px-1.5 pb-1 pt-1 max-sm:justify-center sm:px-2 sm:pt-1.5 lite:pb-0 lite:pt-0.5",
                      !inMonth && "opacity-45",
                    )}
                  >
                    <span
                      className={cn(
                        "flex size-6 shrink-0 items-center justify-center rounded-md text-[13px] font-semibold tabular-nums",
                        iso === today ? "bg-apple-blue text-white" : col >= 5 || holiday ? "text-[#ff3b30]/80" : "text-ink",
                      )}
                    >
                      {parseISODate(iso).getDate()}
                    </span>
                    {/* 공휴일 명칭: 모바일은 칸이 좁아 숫자 색으로만 표시 */}
                    {holiday && <HolidayBadge name={holiday} className="hidden sm:inline" />}
                    {due > 0 && (
                      <span className="flex shrink-0 items-center gap-0.5 rounded-md bg-[#ff3b30] px-1 text-[10px] font-bold text-white">
                        <Flag className="size-2.5" />
                        {due}
                      </span>
                    )}
                    {total > 0 && <span className="ml-auto hidden text-[10px] tabular-nums text-ink-2 sm:inline">{total}</span>}
                  </div>,
                  // 칸 본문 (일정 항목만 포인터를 받고, 빈 곳은 배경으로 통과)
                  <div
                    key={`${iso}-body`}
                    {...events}
                    style={{ gridColumn: col + 1, gridRow: bodyRow }}
                    className={cn(
                      "pointer-events-none relative z-[1] flex min-h-0 min-w-0 flex-col overflow-hidden px-1 pb-1 sm:px-1.5 sm:pb-1.5",
                      laneCount > 0 && "pt-0.5",
                      !inMonth && "opacity-45",
                    )}
                  >
                    {/* 모바일: 칸이 좁아 제목 대신 색상 점으로 개수 표시 (외부 일정은 네모 점) */}
                    {(items.length + external.length > 0 || hidden > 0) && (
                      <div
                        className="flex flex-wrap items-center justify-center gap-0.5 sm:hidden"
                        aria-label={`할 일 ${items.length}건${external.length ? `, 외부 일정 ${external.length}건` : ""}`}
                      >
                        {items.slice(0, itemCap).map((t) => (
                          <span key={t.id} className={cn("size-1.5 rounded-full", styleOf(t.category).dot, isDoneOn(t, iso) && "opacity-40")} />
                        ))}
                        {externalShown.map((e) => (
                          <span key={e.id} className="size-1.5 rounded-[2px]" style={{ background: sourceColors.get(e.sourceId) ?? "#8e44ad" }} />
                        ))}
                        {hidden > 0 && <span className="text-[9px] leading-none text-ink-2">+{hidden}</span>}
                      </div>
                    )}
                    <ul className="hidden min-h-0 min-w-0 space-y-0.5 sm:block">
                      {items.slice(0, itemCap).map((t) => (
                        <li
                          key={t.id}
                          draggable
                          onDragStart={(e) => startTodoDrag(e, t, iso)}
                          onClick={(e) => {
                            e.stopPropagation();
                            pickTodo(t, iso);
                          }}
                          title={`${t.title}${
                            isMultiDay(t)
                              ? ` · 기간 ${rangeLabel(t)} · 끌어서 기간 이동`
                              : t.repeat === "none"
                                ? " · 오른쪽 끝을 다른 날짜로 끌면 기간 설정"
                                : ""
                          }`}
                          className={cn(
                            "group/item pointer-events-auto relative flex min-w-0 cursor-pointer items-center gap-1 truncate rounded-md px-1 py-px text-[11px] hover:bg-white/80",
                            selectedTodoId === t.id && iso === selectedDate && "bg-white/80 ring-1 ring-apple-blue/40",
                          )}
                        >
                          <span className={cn("size-1.5 shrink-0 rounded-full", styleOf(t.category).dot)} />
                          {t.start_time && <span className="shrink-0 font-semibold tabular-nums">{shortTime(t.start_time)}</span>}
                          <span className={cn("truncate", isDoneOn(t, iso) && "text-ink-2 line-through")}>{t.title}</span>
                          <EndHandle todo={t} className={styleOf(t.category).text} />
                        </li>
                      ))}
                      {externalShown.map((e) => (
                        <li key={e.id} className="px-1 py-px">
                          <ExternalEventRow event={e} color={sourceColors.get(e.sourceId)} />
                        </li>
                      ))}
                      {hidden > 0 && <li className="truncate px-1 text-[10px] text-ink-2">+{hidden}건 더보기</li>}
                    </ul>
                  </div>,
                ];
              })}

              {/* 종일 일정 연결 바: 칸 사이 간격까지 덮도록 grid-column span으로 한 줄, 주 행이 바뀌면 다음 행 첫 칸에서 이어짐 */}
              {shownSegments.map((seg) => {
                const src = seg.source;
                const todoAt = (iso: string) => src.todoOn?.(iso);
                const isTodoBar = !!src.todoOn;
                const isSelected =
                  isTodoBar && week.slice(seg.start, seg.end + 1).some((iso) => todoAt(iso)?.id === selectedTodoId);
                const span = seg.end - seg.start + 1;
                const label = `${src.tooltip}${seg.fromPrev ? " · 지난주에서 이어짐" : ""}${seg.toNext ? " · 다음 주로 이어짐" : ""}`;
                /** 포인터 아래 날짜의 할 일을 선택. 직접 등록한 종일 일정은 날짜 선택 + 수정 모달, 외부 일정은 날짜 선택 */
                const activate = (iso: string) => {
                  const t = todoAt(iso);
                  if (t) pickTodo(t, iso);
                  else {
                    pickDate(iso);
                    if (src.event) openAllDayEditor(iso, src.event);
                  }
                };
                return (
                  <div
                    key={`${src.key}-${seg.start}`}
                    role="button"
                    tabIndex={0}
                    draggable={isTodoBar}
                    title={label}
                    aria-label={label}
                    aria-pressed={isTodoBar ? isSelected : undefined}
                    style={{
                      gridColumn: `${seg.start + 1} / span ${span}`,
                      gridRow: seg.lane + 2,
                      ...(src.color ? allDayChipStyle(src.color) : null),
                    }}
                    onDragStart={(e) => {
                      const iso = dateAtPointer(e, week, seg);
                      const t = todoAt(iso);
                      if (t) startTodoDrag(e, t, iso);
                      else e.preventDefault();
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      activate(dateAtPointer(e, week, seg));
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      openDay(dateAtPointer(e, week, seg));
                    }}
                    onKeyDown={(e) => {
                      if (e.key !== "Enter" && e.key !== " ") return;
                      e.preventDefault();
                      activate(week[seg.start]);
                    }}
                    // 바 위로 끌어 놓아도 포인터 아래 날짜 칸으로 이동
                    onDragOver={(e) => {
                      if (!isDateDrop(e)) return;
                      e.preventDefault();
                      setDragOver(dateAtPointer(e, week, seg));
                    }}
                    onDragLeave={() => setDragOver(null)}
                    onDrop={(e) => {
                      const iso = dateAtPointer(e, week, seg);
                      setDragOver(null);
                      dropToDate(e, iso);
                    }}
                    className={cn(
                      "group/item relative z-10 flex h-[calc(var(--lane)-2px)] min-w-0 cursor-pointer items-center self-center overflow-hidden border outline-none",
                      "transition-[box-shadow,filter] hover:brightness-[0.97] focus-visible:ring-2 focus-visible:ring-apple-blue/50",
                      src.category !== null && styleOf(src.category).block,
                      // 이어지는 끝은 칸 경계 밖까지 붙이고 각지게, 실제 시작·끝만 안쪽으로 둥글게
                      seg.fromPrev ? "-ml-px rounded-l-none border-l-0" : "ml-1 rounded-l-md border-l-[3px]",
                      seg.toNext ? "-mr-px rounded-r-none border-r-0" : "mr-1 rounded-r-md",
                      isSelected && "ring-2 ring-apple-blue/50",
                      seg.done && "opacity-60",
                    )}
                  >
                    {/* 완료 체크: 할 일 하나로 된 바에만. 바 안 왼쪽 끝에 고정 (클릭 영역이 어긋나지 않음)
                        기간 일정은 이 조각의 마지막 날 기준 → 기간 끝이 아니면 확인 창, 끝이면 바로 기간 전체 완료 */}
                    {src.todo && (
                      <button
                        type="button"
                        draggable={false}
                        onClick={(e) => {
                          e.stopPropagation();
                          void toggleDone(src.todo!, week[seg.end]);
                        }}
                        onDoubleClick={(e) => e.stopPropagation()}
                        aria-label={seg.done ? `${src.title} 완료 취소` : `${src.title} 완료`}
                        title={seg.done ? "완료 취소" : isMultiDay(src.todo) ? "기간 전체 완료" : "완료"}
                        className={cn(
                          "ml-0.5 hidden size-3 shrink-0 items-center justify-center rounded-full border outline-none sm:flex",
                          "focus-visible:ring-2 focus-visible:ring-apple-blue/50",
                          seg.done ? "border-apple-mint bg-apple-mint" : "border-current bg-white/70 hover:bg-white",
                        )}
                      >
                        <Check className={cn("size-2 text-white", !seg.done && "opacity-0")} strokeWidth={3.5} />
                      </button>
                    )}
                    <span
                      className={cn(
                        "hidden min-w-0 truncate px-1 text-[11px] font-semibold leading-none sm:block",
                        seg.done && "line-through",
                      )}
                    >
                      {src.emoji && <span aria-hidden className="mr-0.5">{src.emoji}</span>}
                      {src.title}
                    </span>
                    {src.todo && !seg.toNext && <EndHandle todo={src.todo} className={styleOf(src.todo.category).text} />}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </GlassPanel>
  );
}
