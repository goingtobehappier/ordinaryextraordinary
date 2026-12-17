"use client";

import { useState } from "react";
import { ChevronLeft, ChevronRight, Flag } from "lucide-react";
import { WEEK_WINDOW_DAYS, useCockpit, type WeekMode } from "@/store/cockpit";
import { WEEKDAY_KO, addDays, daysBetween, isDoneOn, isMultiDay, occursOn, parseISODate, shortTime, timeToMinutes, todayISO, timedOn, weekdayIndex } from "@/lib/date";
import { isTodoDrag, isTodoEndDrag, readTodoDrag, readTodoDragDate, readTodoEndDrag } from "@/lib/dnd";
import { DEADLINE_SLOT, type Todo } from "@/lib/types";
import { useCategoryLabels, useCategoryStyle } from "@/store/categories";
import { CategoryFilterChips, useActiveCategoryFilter } from "./CategoryFilterChips";
import { cn } from "@/lib/cn";
import { useLite } from "@/store/lite";
import { getKoreanHoliday } from "@/lib/holidays";
import { HolidayBadge } from "./HolidayBadge";
import { HideCompletedToggle } from "./HideCompletedToggle";
import { GlassButton, GlassPanel } from "@/components/ui/Glass";
import { ExternalEventRow, useExternalEventsByDate, useSourceColors } from "./ExternalEvents";
import { AllDaySummary, useAllDayItemsByDate } from "./AllDayBanner";

const byTime = (a: Todo, b: Todo) =>
  (timeToMinutes(a.start_time) ?? 9999) - (timeToMinutes(b.start_time) ?? 9999) ||
  a.created_at.localeCompare(b.created_at);

/** 할 일 본문 또는 기간 업무의 종료일 핸들을 끌고 있는지 (주간·월간 칸 drop 대상) */
export const isDateDrop = (e: React.DragEvent) => isTodoDrag(e) || isTodoEndDrag(e);

/**
 * 드롭된 할 일을 해당 날짜로 이동 (목록·이동 필요 목록 어디서 왔든).
 * 단일 일정은 같은 id의 날짜만 UPDATE, 반복 일정은 끌어온 회차 기준으로 범위 선택 창.
 * 기간 업무: 본문은 끌어온 날짜와의 차이만큼 기간 전체를 옮기고, 종료일 핸들은 종료일만 바꿈
 */
export function useDropToDate() {
  const scheduleTodo = useCockpit((s) => s.scheduleTodo);
  const setTodoRange = useCockpit((s) => s.setTodoRange);
  return (e: React.DragEvent, iso: string) => {
    const { todos, overdue, selectedDate } = useCockpit.getState();
    const find = (id: string) => todos.find((t) => t.id === id) ?? overdue.find((t) => t.id === id);
    const endId = readTodoEndDrag(e);
    if (endId) {
      e.preventDefault();
      const todo = find(endId);
      if (todo) void setTodoRange(todo, todo.date, iso);
      return;
    }
    const id = readTodoDrag(e);
    if (!id) return;
    e.preventDefault();
    const todo = find(id);
    if (!todo) return;
    const from = readTodoDragDate(e);
    if (todo.repeat === "none") {
      // 기간 업무의 둘째 날 이후를 끌었으면 그 차이만큼만 시작일을 옮김 (길이 유지)
      const target = isMultiDay(todo) && from ? addDays(todo.date, daysBetween(from, iso)) : iso;
      void scheduleTodo(todo, todo.date, { date: target });
      return;
    }
    void scheduleTodo(todo, from ?? selectedDate, { date: iso });
  };
}

const WEEK_MODES: { id: WeekMode; label: string; title: string }[] = [
  { id: "rolling", label: "오늘부터", title: "오늘부터 7일 보기" },
  { id: "calendar", label: "월~일", title: "월요일부터 일요일까지 한 주 보기" },
];

/** 7일 스트립 표시 기준 전환 (오늘부터 7일 ↔ 월~일 고정 주간). 설정은 기기에 저장 */
function WeekModeToggle() {
  const mode = useCockpit((s) => s.weekMode);
  const setMode = useCockpit((s) => s.setWeekMode);
  return (
    <div role="group" aria-label="주간 표시 기준" className="flex shrink-0 rounded-md bg-black/5 p-0.5">
      {WEEK_MODES.map(({ id, label, title }) => (
        <button
          key={id}
          type="button"
          aria-pressed={mode === id}
          onClick={() => setMode(id)}
          title={title}
          className={cn(
            "whitespace-nowrap rounded-md px-2 py-1 text-xs font-medium outline-none transition-colors duration-150",
            "focus-visible:ring-2 focus-visible:ring-apple-blue/50",
            mode === id ? "bg-white text-ink shadow-sm" : "text-ink-2 hover:text-ink",
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export function WeekBar() {
  const styleOf = useCategoryStyle();
  const deadlineLabel = useCategoryLabels()[DEADLINE_SLOT];
  const selectedDate = useCockpit((s) => s.selectedDate);
  const setSelectedDate = useCockpit((s) => s.setSelectedDate);
  const weekStart = useCockpit((s) => s.weekStart);
  const shiftWeek = useCockpit((s) => s.shiftWeek);
  const goToday = useCockpit((s) => s.goToday);
  const fixedWeek = useCockpit((s) => s.weekMode) === "calendar";
  const stepLabel = fixedWeek ? "주" : "7일";
  const todos = useCockpit((s) => s.todos);
  const dropToDate = useDropToDate();
  const [dragOver, setDragOver] = useState<string | null>(null);
  const externalOn = useExternalEventsByDate();
  const sourceColors = useSourceColors();
  const allDayOn = useAllDayItemsByDate();
  // 1차 태그 필터 — 일간·주간 공용(activeCategories): 주간 카드와 아래 목록·타임블록이 함께 걸러짐
  const storedFilter = useCockpit((s) => s.activeCategories);
  const toggleFilter = useCockpit((s) => s.toggleCategory);
  const clearFilter = useCockpit((s) => s.clearCategories);
  const filter = useActiveCategoryFilter(storedFilter);
  const filtering = filter.length > 0;
  const hideCompleted = useCockpit((s) => s.hideCompleted);
  const lite = useLite();

  // weekStart부터 연속 7일 — 표시 기준(오늘부터 / 월~일)에 맞는 첫째 날은 스토어가 계산
  const days = Array.from({ length: WEEK_WINDOW_DAYS }, (_, i) => addDays(weekStart, i));
  const today = todayISO();
  const first = parseISODate(days[0]);
  const last = parseISODate(days[days.length - 1]);
  // 7일이 달(해)을 넘으면 "2026년 12월 – 2027년 1월"처럼 끝 달까지 표기
  const rangeTitle =
    first.getMonth() === last.getMonth() && first.getFullYear() === last.getFullYear()
      ? `${first.getFullYear()}년 ${first.getMonth() + 1}월`
      : first.getFullYear() === last.getFullYear()
        ? `${first.getFullYear()}년 ${first.getMonth() + 1}월 – ${last.getMonth() + 1}월`
        : `${first.getFullYear()}년 ${first.getMonth() + 1}월 – ${last.getFullYear()}년 ${last.getMonth() + 1}월`;

  // 기간 업무도 날짜마다 일반 일정처럼 한 줄로: 그 날짜의 시간(날짜별 시간 우선)으로 시간순 정렬
  const perDay = days.map((iso) => ({ iso, items: todos
      .filter((t) => occursOn(t, iso) && (!filtering || filter.includes(t.category)))
      .map((t) => timedOn(t, iso))
      .sort(byTime) }));

  return (
    <GlassPanel className="relative z-20 flex min-w-0 shrink-0 flex-col gap-3 px-2.5 pb-3 pt-3 sm:px-4 sm:pb-4 lite:gap-1.5 lite:px-2 lite:py-1.5">
      {/* 월 · 주 이동 · 오늘 · 표시 기준 · 1차 태그 필터 (좁은 화면에서는 줄바꿈) */}
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-2 pl-1 text-xs lite:gap-y-1 lite:md:flex-nowrap">
        <span className="shrink-0 whitespace-nowrap text-[15px] font-semibold tracking-[-0.01em]">{rangeTitle}</span>
        {/* 7일 단위 이동 (하루 이동은 단축키 Alt+←/→ — 스트립 밖으로 나가면 표시 기준에 맞춰 새 7일) */}
        <div className="flex shrink-0 items-center">
          <GlassButton className="px-1.5 py-1" onClick={() => shiftWeek(-1)} aria-label={`이전 ${stepLabel}`} title={`이전 ${stepLabel}`}>
            <ChevronLeft className="size-4" />
          </GlassButton>
          <GlassButton className="px-1.5 py-1" onClick={() => shiftWeek(1)} aria-label={`다음 ${stepLabel}`} title={`다음 ${stepLabel}`}>
            <ChevronRight className="size-4" />
          </GlassButton>
        </div>
        <GlassButton className="shrink-0 whitespace-nowrap py-1 text-xs" onClick={goToday} title={fixedWeek ? "오늘이 있는 주 보기" : "오늘부터 7일 보기"}>
          오늘
        </GlassButton>
        <WeekModeToggle />

        {/* 1차 태그 필터 — 남는 폭을 쓰고, 좁은 화면에서는 아랫줄 전체 폭 + 가로 스크롤 */}
        <span aria-hidden className="mx-1 hidden h-4 w-px shrink-0 bg-black/10 sm:block" />
        <CategoryFilterChips value={filter} onToggle={toggleFilter} onClear={clearFilter} className="max-sm:w-full lite:md:flex-1" />
        <HideCompletedToggle className="ml-auto max-sm:hidden" />

      </div>

      <div className="grid grid-cols-7 gap-1 sm:gap-1.5 md:gap-2.5 lite:gap-1">
        {perDay.map(({ iso, items }) => {
          const done = items.filter((t) => isDoneOn(t, iso)).length;
          const dueCount = items.filter((t) => t.category === deadlineLabel && !isDoneOn(t, iso)).length;
          // 칸에 보이는 일정: 완료 숨김이 켜져 있으면 남은 일만 (진행률은 전체 기준)
          const timedItems = items.filter((t) => t.start_time && !(hideCompleted && isDoneOn(t, iso)));
          const shownCount = hideCompleted ? items.length - done : items.length;
          // 태그 필터 중에는 태그가 없는 외부 캘린더 일정은 숨김
          // 종일 외부 일정(성탄절 등)은 종일 칩으로 표시
          const external = filtering ? [] : externalOn(iso).filter((e) => !e.allDay);
          const allDay = allDayOn(iso);
          // 종일 칩이 있으면 일정 줄을 줄여 카드 높이 유지
          const rows = Math.max(0, (lite ? 1 : 2) - (allDay.length ? 1 : 0));
          // 할 일을 먼저 채우고 남는 칸에 외부 일정
          const externalShown = external.slice(0, Math.max(0, rows - Math.min(timedItems.length, rows)));
          const selected = iso === selectedDate;
          const isToday = iso === today;
          const holiday = getKoreanHoliday(iso);
          // 칸 순서가 아니라 실제 요일로 주말 판단 (기준일이 어느 요일이든)
          const dow = weekdayIndex(iso);
          const weekend = dow >= 5 || holiday !== null;
          return (
            <button
              key={iso}
              onClick={() => setSelectedDate(iso)}
              onDragOver={(e) => {
                if (!isDateDrop(e)) return;
                e.preventDefault();
                setDragOver(iso);
              }}
              onDragLeave={() => setDragOver((d) => (d === iso ? null : d))}
              onDrop={(e) => {
                setDragOver(null);
                dropToDate(e, iso);
              }}
              aria-pressed={selected}
              className={cn(
                // 모바일: 요일·날짜·진행률만 표시하는 컴팩트 카드 / 태블릿 이상: 지정 시간 일정까지
                "group relative flex h-[84px] min-w-0 flex-col overflow-hidden rounded-md border px-1.5 py-1.5 text-left sm:px-2 md:h-[118px] md:px-3 md:py-2",
                // 라이트모드: 카드를 낮춰 아래 목록·타임블록 공간 확보 (일정 줄도 한 줄 줄임)
                "lite:h-[72px] lite:py-1 lite:md:h-[88px] lite:md:px-2",
                "transition-[background-color,box-shadow,transform,border-color] duration-200 active:scale-[0.98]",
                selected
                  ? "border-transparent bg-apple-blue text-white shadow-lg shadow-apple-blue/30 lite:shadow-none"
                  : "border-white/50 bg-white/50 hover:bg-white/80",
                dragOver === iso && "ring-2 ring-apple-mint ring-offset-2",
              )}
            >
              <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 md:flex-nowrap">
                <span
                  className={cn(
                    "shrink-0 text-xs font-medium",
                    selected ? "text-white/80" : weekend ? "text-[#ff3b30]/80" : "text-ink-2",
                  )}
                >
                  {WEEKDAY_KO[dow]}
                </span>
                <span
                  className={cn(
                    "shrink-0 text-[17px] font-semibold leading-none tracking-[-0.02em] md:text-[20px] lite:text-[16px]",
                    !selected && holiday && "text-[#ff3b30]",
                  )}
                >
                  {parseISODate(iso).getDate()}
                </span>
                {holiday && <HolidayBadge name={holiday} inverted={selected} className="hidden md:inline" />}
                {isToday && (
                  <span
                    className={cn(
                      "hidden shrink-0 whitespace-nowrap rounded-md px-1 text-[10px] font-semibold sm:inline",
                      selected ? "bg-white/25 text-white" : "bg-apple-mint/15 text-[#00857f]",
                    )}
                  >
                    오늘
                  </span>
                )}
                {dueCount > 0 && (
                  <span
                    className={cn(
                      "flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-md px-1 text-[10px] font-bold md:ml-auto",
                      selected ? "bg-white text-[#ff3b30]" : "bg-[#ff3b30] text-white",
                    )}
                  >
                    <Flag className="size-2.5" />
                    <span className="hidden lg:inline">마감</span> {dueCount}
                  </span>
                )}
              </div>

              {/* 종일 일정(연차·휴가·외부 캘린더의 성탄절 등): 첫 일정을 칩으로, 나머지는 +N (모바일·PC 공통) */}
              <AllDaySummary items={allDay} inverted={selected} className="mt-1" />

              {/* 지정 시간 일정 (모바일에서는 공간만 차지) */}
              <div className={cn("min-h-0 min-w-0 flex-1 space-y-0.5 overflow-hidden max-md:invisible", allDay.length ? "mt-1" : "mt-1.5")}>
                {timedItems.slice(0, rows).map((t) => (
                  <div key={t.id} className="flex min-w-0 items-center gap-1 truncate text-[11px] leading-tight">
                    <span className={cn("size-1.5 shrink-0 rounded-full", selected ? "bg-white" : styleOf(t.category).dot)} />
                    <span className={cn("font-semibold tabular-nums", selected ? "text-white" : "text-ink")}>{shortTime(t.start_time)}</span>
                    <span className={cn("truncate", selected ? "text-white/85" : "text-ink-2", isDoneOn(t, iso) && "line-through")}>
                      {t.title}
                    </span>
                  </div>
                ))}
                {externalShown.map((e) => (
                  <ExternalEventRow key={e.id} event={e} color={sourceColors.get(e.sourceId)} inverted={selected} />
                ))}
                {external.length > externalShown.length && (
                  <div className={cn("truncate text-[10px]", selected ? "text-white/70" : "text-ink-2")}>
                    외부 일정 {external.length}건
                  </div>
                )}
                {shownCount - Math.min(timedItems.length, rows) > 0 && (
                  <div className={cn("truncate text-[10px]", selected ? "text-white/70" : "text-ink-2")}>
                    {timedItems.length > rows
                      ? `+${shownCount - rows}건`
                      : `시간 미지정 ${shownCount - timedItems.length}건`}
                  </div>
                )}
              </div>

              <div className="flex min-w-0 items-center gap-1 md:gap-1.5">
                <div className={cn("h-1 min-w-0 flex-1 overflow-hidden rounded-full", selected ? "bg-white/25" : "bg-black/5")}>
                  <div
                    className={cn("h-full rounded-full transition-[width] duration-300", selected ? "bg-white" : "bg-apple-mint")}
                    style={{ width: items.length ? `${(done / items.length) * 100}%` : 0 }}
                  />
                </div>
                <span className={cn("shrink-0 text-[10px] tabular-nums", selected ? "text-white/80" : "text-ink-2")}>
                  {items.length ? `${done}/${items.length}` : "–"}
                </span>
              </div>
            </button>
          );
        })}
      </div>
    </GlassPanel>
  );
}

