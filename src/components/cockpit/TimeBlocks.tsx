"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Trash2, Utensils } from "lucide-react";
import { useCockpit } from "@/store/cockpit";
import { useLunch } from "@/store/lunch";
import { useAllDay, coversDate } from "@/store/allDay";
import { clockLabel, isDoneOn, isMultiDay, minutesToTime, occursOn, rangeLabel, timeToMinutes, todayISO, weekdayIndex, timedOn } from "@/lib/date";
import { getKoreanHoliday } from "@/lib/holidays";
import { isTodoDrag, readTodoDrag, readTodoDragDate } from "@/lib/dnd";
import { type Todo } from "@/lib/types";
import { useCategoryStyle } from "@/store/categories";
import { cn } from "@/lib/cn";
import { ConfirmDeleteDialog } from "./ConfirmDeleteDialog";
import { AlarmToggle } from "./AlarmToggle";
import { allDayChipStyle, allDayItemTooltip, useAllDayItemsByDate } from "./AllDayBanner";

/** 표시 범위: 09:00 ~ 20:00 (11칸). 범위 밖 일정은 가장자리에 붙여 표시 */
const DAY_START = 9 * 60;
const DAY_END = 20 * 60;
/** 저장값 23:59 = 하루의 끝 */
const FULL_DAY_END = 24 * 60;
const HOURS = (DAY_END - DAY_START) / 60;
/** 한 시간 칸 높이: 타임블록 영역 높이에 맞춰 11칸이 스크롤 없이 들어가도록 계산 (너무 좁으면 스크롤) */
const MIN_HOUR_PX = 30;
const MAX_HOUR_PX = 64;
const DEFAULT_HOUR_PX = 44;
/** 그리드 위아래 여백: 시간 라벨이 구분선 중앙에 걸쳐 반 줄씩 튀어나오므로 잘리지 않게 확보 */
const GRID_PAD_Y = 8;
const SNAP = 15; // 분 단위 스냅
const DEFAULT_DURATION = 60; // 새로 배치 시 기본 1시간
const EDGE_PX = 6; // 위/아래 가장자리 리사이즈 영역

/** 매일 기본 표시되는 점심시간. 업무 블록과 겹쳐도 이 자리에 고정 */
export const LUNCH = { start: 11 * 60 + 30, end: 13 * 60, label: "점심시간" };
const LUNCH_KEY = "__lunch__";

const snap = (m: number) => Math.round(m / SNAP) * SNAP;
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/** todo의 실제 시작/종료(분). 종료가 없으면 기본 1시간 */
function spanOf(t: Todo): { s: number; e: number } | null {
  const s = timeToMinutes(t.start_time);
  if (s === null) return null;
  const raw = timeToMinutes(t.end_time);
  // 하루의 끝은 23:59로 저장되므로 24:00까지로 해석
  const e = raw !== null && raw >= FULL_DAY_END - 1 ? FULL_DAY_END : raw;
  return { s, e: e !== null && e > s ? e : Math.min(s + DEFAULT_DURATION, FULL_DAY_END) };
}

/** 화면에 그려지는 범위로 맞춤 */
function clampSpan<T extends { s: number; e: number }>(it: T): T {
  return { ...it, s: clamp(it.s, DAY_START, DAY_END - SNAP), e: clamp(it.e, DAY_START + SNAP, DAY_END) };
}

/** s·e: 화면 범위로 맞춘 값 / realS·realE: 실제 시각 (라벨용) */
type Slot = { key: string; todo: Todo | null; s: number; e: number; realS: number; realE: number };
type Block = Slot & { col: number; cols: number };

/**
 * 겹치는 항목끼리 묶어 가로로 나란히 배치. 점심시간도 한 항목으로 참여하므로
 * 점심 구간을 관통하는 업무 블록은 점심과 좌우로 나뉘어 함께 보임 (점심은 밀리지 않음)
 */
function layoutBlocks(items: Slot[]): Block[] {
  const timed = items.map(clampSpan).sort((a, b) => a.s - b.s || b.e - a.e);
  const blocks: Block[] = [];
  let cluster: (Slot & { col: number })[] = [];
  let clusterEnd = -1;
  const flush = () => {
    const cols = Math.max(1, ...cluster.map((c) => c.col + 1));
    cluster.forEach((c) => blocks.push({ ...c, cols }));
    cluster = [];
  };
  for (const item of timed) {
    if (item.s >= clusterEnd && cluster.length) flush();
    const colEnds: number[] = [];
    cluster.forEach((c) => (colEnds[c.col] = Math.max(colEnds[c.col] ?? 0, c.e)));
    let col = colEnds.findIndex((end) => end <= item.s);
    if (col === -1) col = colEnds.length;
    cluster.push({ ...item, col });
    clusterEnd = Math.max(clusterEnd, item.e);
  }
  if (cluster.length) flush();
  return blocks;
}

type DragState = {
  id: string;
  todo: Todo;
  mode: "move" | "top" | "bottom";
  startY: number;
  startScroll: number;
  origS: number;
  origE: number;
  s: number;
  e: number;
  moved: boolean;
};

export function TimeBlocks({
  todos,
  date,
  onPickSlot,
  showCheck = false,
  className,
}: {
  todos: Todo[];
  date: string;
  onPickSlot: (start: string) => void;
  /** 블록 왼쪽 완료 체크 (모바일: 목록 없이 타임블록만 보여줄 때) */
  showCheck?: boolean;
  className?: string;
}) {
  const styleOf = useCategoryStyle();
  const toggleDone = useCockpit((s) => s.toggleDone);
  const selectedTodoId = useCockpit((s) => s.selectedTodoId);
  const selectTodo = useCockpit((s) => s.selectTodo);
  const scheduleTodo = useCockpit((s) => s.scheduleTodo);
  const setError = useCockpit((s) => s.setError);
  const lunchSkipped = useLunch((s) => !!s.skipped[date]);
  const skipLunch = useLunch((s) => s.skip);
  const restoreLunch = useLunch((s) => s.restore);
  // 자동 예외: 주말(토·일)·공휴일(대체공휴일 포함)이거나 종일 일정(연차·휴가 등)이 있는 날은 점심시간 블록을 만들지 않음
  const hasAllDay = useAllDay((s) => s.events.some((e) => coversDate(e, date)));
  const holiday = getKoreanHoliday(date);
  const lunchAutoOff: "weekend" | "holiday" | "allDay" | null =
    weekdayIndex(date) >= 5 ? "weekend" : holiday ? "holiday" : hasAllDay ? "allDay" : null;
  const lunchHidden = lunchSkipped || lunchAutoOff !== null;
  // 종일 줄: 종일 일정(직접 등록·외부 캘린더) + 시간 없는 기간 업무
  const allDayItems = useAllDayItemsByDate()(date);
  const untimedRanges = todos.filter((t) => isMultiDay(t) && !t.start_time);

  const scrollRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Todo | null>(null);
  const [hourPx, setHourPx] = useState(DEFAULT_HOUR_PX);
  const minToPx = (m: number) => ((m - DAY_START) / 60) * hourPx;

  // 영역 높이에 맞춰 시간 칸 높이를 다시 계산 → 09:00~20:00 전체가 한 화면에
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const fit = () => {
      const avail = el.clientHeight - GRID_PAD_Y * 2;
      setHourPx(clamp(Math.floor(avail / HOURS), MIN_HOUR_PX, MAX_HOUR_PX));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const [nowMin, setNowMin] = useState(() => {
    const d = new Date();
    return d.getHours() * 60 + d.getMinutes();
  });

  useEffect(() => {
    const id = setInterval(() => {
      const d = new Date();
      setNowMin(d.getHours() * 60 + d.getMinutes());
    }, 60_000);
    return () => clearInterval(id);
  }, []);

  const blocks = useMemo(() => {
    const items: Slot[] = todos.flatMap((t) => {
      if (drag && drag.id === t.id) return [{ key: t.id, todo: t, s: drag.s, e: drag.e, realS: drag.s, realE: drag.e }];
      const span = spanOf(t);
      return span ? [{ key: t.id, todo: t, ...span, realS: span.s, realE: span.e }] : [];
    });
    // 점심시간: 항상 11:30–13:00 고정. 당일 삭제·주말·공휴일·종일 일정이 있는 날은 없음
    if (!lunchHidden) {
      items.push({ key: LUNCH_KEY, todo: null, s: LUNCH.start, e: LUNCH.end, realS: LUNCH.start, realE: LUNCH.end });
    }
    return layoutBlocks(items);
  }, [todos, drag, lunchHidden]);

  async function toggleLunch(skip: boolean) {
    const err = await (skip ? skipLunch(date) : restoreLunch(date));
    if (err) setError(`점심시간을 ${skip ? "삭제" : "복원"}하지 못했습니다: ${err}`);
  }

  const isToday = date === todayISO();
  const totalMinutes = blocks.reduce((sum, b) => sum + (b.todo ? b.e - b.s : 0), 0);

  // 날짜가 바뀌면 첫 일정(또는 현재 시각) 근처로 스크롤
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    // 한 화면에 다 들어가면 스크롤할 것이 없음 (높이가 부족한 화면에서만 의미 있음)
    const first = blocks.find((b) => b.todo)?.s;
    const target = first ?? (isToday ? nowMin : DAY_START);
    el.scrollTo({ top: Math.max(minToPx(target) - hourPx, 0), behavior: "smooth" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date]);

  /** 화면 좌표 → 타임라인 분 */
  function minuteAt(clientY: number) {
    const rect = gridRef.current!.getBoundingClientRect();
    return DAY_START + ((clientY - rect.top) / hourPx) * 60;
  }

  /** 시간 변경 저장: 단일 일정은 같은 id를 UPDATE, 반복 일정은 범위 선택 창 (취소하면 원래 자리) */
  function commit(todo: Todo, s: number, e: number) {
    void scheduleTodo(todo, date, { start_time: minutesToTime(s), end_time: minutesToTime(e) });
  }

  // ── 목록에서 끌어다 놓기 (HTML5 DnD) ──
  function onDragOver(e: React.DragEvent) {
    if (!isTodoDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setDropAt(clamp(snap(minuteAt(e.clientY) - SNAP), DAY_START, DAY_END - DEFAULT_DURATION));
  }

  function onDrop(e: React.DragEvent) {
    const id = readTodoDrag(e);
    setDropAt(null);
    if (!id) return;
    e.preventDefault();
    const { todos: all, overdue } = useCockpit.getState();
    const todo = all.find((t) => t.id === id) ?? overdue.find((t) => t.id === id);
    if (!todo) return;
    // 기간 업무를 기간 안의 날짜에 놓으면 날짜는 그대로 두고 그 날짜의 시간만 지정
    const keepDate = isMultiDay(todo) && date >= todo.date && occursOn(todo, date);
    // 이미 시간이 있으면 길이 유지(표시 범위보다 길면 범위에 맞춤), 새로 배치하면 기본 1시간
    const span = spanOf(keepDate ? timedOn(todo, date) : todo);
    const dur = Math.min(span ? span.e - span.s : DEFAULT_DURATION, DAY_END - DAY_START);
    const s = clamp(snap(minuteAt(e.clientY) - SNAP), DAY_START, DAY_END - dur);
    // 새 항목·임시 id를 만들지 않고 기존 todo.id의 시간(이월 항목이면 날짜까지)만 UPDATE
    // 단일 일정의 기준 날짜는 원래 날짜 → 지난 미완료 항목은 시간 지정과 함께 이 날짜로 이동
    const occDate = keepDate ? date : todo.repeat === "none" ? todo.date : (readTodoDragDate(e) ?? date);
    void scheduleTodo(todo, occDate, {
      ...(keepDate ? {} : { date }),
      start_time: minutesToTime(s),
      end_time: minutesToTime(s + dur),
    });
    if (todo.repeat === "none") selectTodo(id);
  }

  // ── 블록 이동/리사이즈 (Pointer Events) ──
  function onBlockPointerDown(e: React.PointerEvent<HTMLDivElement>, b: Block) {
    if (e.button !== 0 || !b.todo) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const y = e.clientY - rect.top;
    const mode = y < EDGE_PX ? "top" : rect.height - y < EDGE_PX ? "bottom" : "move";
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({
      id: b.todo.id,
      todo: b.todo,
      mode,
      startY: e.clientY,
      startScroll: scrollRef.current?.scrollTop ?? 0,
      origS: b.s,
      origE: b.e,
      s: b.s,
      e: b.e,
      moved: false,
    });
  }

  function onBlockPointerMove(e: React.PointerEvent) {
    if (!drag) return;
    const scroller = scrollRef.current!;
    // 가장자리 근처에서 자동 스크롤
    const r = scroller.getBoundingClientRect();
    if (e.clientY < r.top + 36) scroller.scrollTop -= 12;
    else if (e.clientY > r.bottom - 36) scroller.scrollTop += 12;

    const dy = e.clientY - drag.startY + (scroller.scrollTop - drag.startScroll);
    const delta = snap((dy / hourPx) * 60);
    const dur = drag.origE - drag.origS;
    let { s, e: end } = drag;
    if (drag.mode === "move") {
      s = clamp(drag.origS + delta, DAY_START, DAY_END - dur);
      end = s + dur;
    } else if (drag.mode === "top") {
      s = clamp(drag.origS + delta, DAY_START, drag.origE - SNAP);
    } else {
      end = clamp(drag.origE + delta, drag.origS + SNAP, DAY_END);
    }
    const moved = drag.moved || Math.abs(dy) > 3;
    if (s !== drag.s || end !== drag.e || moved !== drag.moved) setDrag({ ...drag, s, e: end, moved });
  }

  function onBlockPointerUp() {
    if (!drag) return;
    if (!drag.moved) {
      selectTodo(selectedTodoId === drag.id ? null : drag.id);
    } else if (drag.s !== drag.origS || drag.e !== drag.origE) {
      commit(drag.todo, drag.s, drag.e);
    }
    setDrag(null);
  }

  function onBlockKeyDown(e: React.KeyboardEvent, b: Block) {
    if (e.target !== e.currentTarget || !b.todo) return;
    if (e.key === "Delete") {
      e.preventDefault();
      setPendingDelete(b.todo);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      selectTodo(selectedTodoId === b.todo.id ? null : b.todo.id);
    } else if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.altKey) {
      // ↑/↓: 15분 이동, Shift+↑/↓: 길이 조절
      e.preventDefault();
      const d = e.key === "ArrowUp" ? -SNAP : SNAP;
      if (e.shiftKey) commit(b.todo, b.s, clamp(b.e + d, b.s + SNAP, DAY_END));
      else {
        const s = clamp(b.s + d, DAY_START, DAY_END - (b.e - b.s));
        commit(b.todo, s, s + (b.e - b.s));
      }
    }
  }

  const hours = Array.from({ length: HOURS }, (_, i) => DAY_START / 60 + i);

  return (
    <div data-tour="timeblock" className={cn("flex min-h-0 min-w-0 flex-col", className)}>
      <div className="flex items-center justify-between gap-2 px-4 pb-1 pt-3 text-xs text-ink-2 sm:px-5">
        <span className="min-w-0 truncate font-medium">
          타임블록<span className="hidden lg:inline"> · 목록에서 끌어다 놓기</span>
        </span>
        <span className="flex shrink-0 items-center gap-2 whitespace-nowrap tabular-nums">
          <AlarmToggle />
          {/* 점심시간 토글: 켜짐 = 선명한 아이콘 / 당일 삭제 = 반투명 + 사선 */}
          {/* 주말·공휴일·종일 일정 날은 자동으로 꺼짐 (토글 비활성) */}
          <button
            type="button"
            onClick={() => void toggleLunch(!lunchSkipped)}
            disabled={lunchAutoOff !== null}
            aria-pressed={!lunchHidden}
            aria-label={lunchSkipped ? "오늘 점심시간 복원" : "오늘 점심시간 삭제"}
            title={
              lunchAutoOff
                ? `점심시간 자동 제외 · ${lunchAutoOff === "weekend" ? "주말" : lunchAutoOff === "holiday" ? `공휴일(${holiday})` : "종일 일정이 있는 날"}`
                : lunchSkipped
                  ? `점심시간 꺼짐 · 클릭하면 복원 (${clockLabel(LUNCH.start)}–${clockLabel(LUNCH.end)})`
                  : "점심시간 켜짐 · 클릭하면 이 날짜만 삭제"
            }
            className={cn(
              "relative flex size-6 items-center justify-center rounded-md outline-none transition-[background-color,color,opacity] duration-150",
              "focus-visible:ring-2 focus-visible:ring-[#ff9500]/50 active:scale-95 motion-reduce:active:scale-100 disabled:cursor-default disabled:active:scale-100",
              lunchHidden
                ? "text-ink-2 opacity-45 hover:bg-black/5 hover:opacity-80 disabled:hover:bg-transparent disabled:hover:opacity-45"
                : "bg-[#ff9500]/12 text-[#b86b00] hover:bg-[#ff9500]/20",
            )}
          >
            <Utensils className="size-3.5" />
            {/* 꺼짐 표시 사선 */}
            <span
              aria-hidden
              className={cn(
                "pointer-events-none absolute h-[1.5px] w-[18px] rotate-[-45deg] rounded-full bg-current transition-opacity duration-150",
                lunchHidden ? "opacity-100" : "opacity-0",
              )}
            />
          </button>
          배분 {Math.floor(totalMinutes / 60)}시간 {totalMinutes % 60}분
        </span>
      </div>
      {allDayItems.length + untimedRanges.length > 0 && (
        <div className="flex min-w-0 items-center gap-1 overflow-x-auto px-3 pb-1.5 scroll-thin" aria-label="종일">
          <span className="w-10 shrink-0 pr-1 text-right text-[10px] font-medium text-ink-2">종일</span>
          {allDayItems.map((it) => (
            <span
              key={it.key}
              title={allDayItemTooltip(it)}
              className="flex h-6 max-w-[180px] shrink-0 items-center gap-1 rounded-md border px-2 text-[11px] font-semibold"
              style={allDayChipStyle(it.color)}
            >
              {it.emoji && <span aria-hidden>{it.emoji}</span>}
              <span className="truncate">{it.title}</span>
            </span>
          ))}
          {untimedRanges.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => selectTodo(selectedTodoId === t.id ? null : t.id)}
              title={`${t.title} · ${rangeLabel(t)} · 목록에서 끌어다 놓으면 시간 지정`}
              className={cn(
                "flex h-6 max-w-[200px] shrink-0 items-center gap-1 rounded-md border border-l-[3px] px-2 text-[11px] font-semibold",
                styleOf(t.category).block,
                isDoneOn(t, date) && "opacity-50 line-through",
                selectedTodoId === t.id && "ring-2 ring-apple-blue/50",
              )}
            >
              <span className="truncate">{t.title}</span>
              <span className="shrink-0 font-medium tabular-nums opacity-70">{rangeLabel(t)}</span>
            </button>
          ))}
        </div>
      )}
      <div
        ref={scrollRef}
        onDragOver={onDragOver}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropAt(null);
        }}
        onDrop={onDrop}
        // 상하 여백(GRID_PAD_Y): 라벨이 구분선 중앙에 걸치므로 09:00·20:00 라벨이 잘리지 않게 확보
        className={cn("relative min-h-0 flex-1 overflow-y-auto px-3 scroll-thin", drag && "select-none")}
        style={{ paddingTop: GRID_PAD_Y, paddingBottom: GRID_PAD_Y }}
      >
        <div ref={gridRef} className="relative" style={{ height: hours.length * hourPx }}>
          {hours.map((h, i) => (
            <button
              key={h}
              type="button"
              onClick={() => onPickSlot(clockLabel(h * 60))}
              data-deselect
              className="group absolute inset-x-0 block text-left"
              style={{ top: i * hourPx, height: hourPx }}
              title={`${clockLabel(h * 60)}에 할 일 추가`}
            >
              <HourLabel minutes={h * 60} />
              <span className="absolute inset-y-0 left-12 right-0 border-t border-black/[0.06] transition-colors group-hover:bg-apple-blue/[0.04]" />
            </button>
          ))}
          {/* 마지막 경계: 20:00 구분선 + 라벨 */}
          <div className="pointer-events-none absolute inset-x-0" style={{ top: hours.length * hourPx }} aria-hidden>
            <HourLabel minutes={DAY_END} />
            <span className="absolute left-12 right-0 top-0 border-t border-black/[0.06]" />
          </div>

          <div className="pointer-events-none absolute bottom-0 left-12 right-1 top-0">
            {/* 드롭 미리보기 */}
            {dropAt !== null && (
              <div
                className="absolute inset-x-0 z-20 rounded-md border-2 border-dashed border-apple-blue/60 bg-apple-blue/10 px-2.5 py-0.5 text-xs font-semibold tabular-nums text-apple-blue"
                style={{ top: minToPx(dropAt), height: (DEFAULT_DURATION / 60) * hourPx }}
              >
                {clockLabel(dropAt)}–{clockLabel(dropAt + DEFAULT_DURATION)}
              </div>
            )}

            {blocks.map((b) => {
              const height = minToPx(b.e) - minToPx(b.s);
              // 겹치는 항목은 좌우로 나눠 배치 (점심시간 포함) → 서로 가리지 않고 각각 클릭·드래그 가능
              const position = {
                top: minToPx(b.s) + 1,
                height: Math.max(height - 2, 18),
                left: `calc(${(b.col / b.cols) * 100}% + 2px)`,
                width: `calc(${100 / b.cols}% - 4px)`,
              };

              if (!b.todo) {
                // 점심시간: 11:30–13:00 고정 (업무 블록과 겹쳐도 밀리지 않음). 당일 삭제한 날은 그리지 않음
                return (
                  <div
                    key={b.key}
                    className={cn(
                      "group/lunch pointer-events-auto absolute z-10 flex min-w-0 items-start gap-1 overflow-hidden whitespace-nowrap rounded-md border border-dashed border-[#ff9500]/40 py-1 pl-2 pr-6 text-[11px] font-medium text-[#b86b00]",
                    )}
                    style={{
                      ...position,
                      backgroundImage:
                        "repeating-linear-gradient(135deg, rgb(255 149 0 / 0.08) 0 8px, rgb(255 149 0 / 0.03) 8px 16px)",
                    }}
                    title={`${LUNCH.label} ${clockLabel(LUNCH.start)}–${clockLabel(LUNCH.end)}`}
                  >
                    <Utensils className="mt-px size-3 shrink-0" />
                    <span className="min-w-0 truncate">
                      {LUNCH.label}
                      {b.cols === 1 && (
                        <span className="ml-1.5 tabular-nums opacity-70">
                          {clockLabel(LUNCH.start)}–{clockLabel(LUNCH.end)}
                        </span>
                      )}
                    </span>
                    {/* 당일 점심시간 삭제 (기본 설정은 유지) */}
                    <button
                      type="button"
                      onClick={() => void toggleLunch(true)}
                      aria-label="오늘 점심시간 삭제"
                      title="이 날짜의 점심시간만 삭제 (다른 날은 그대로)"
                      className={cn(
                        "pointer-events-auto absolute right-1 top-1 flex size-5 cursor-pointer items-center justify-center rounded-md bg-white/80 text-ink-2 shadow-sm outline-none",
                        "opacity-0 transition-[opacity,background-color,color] duration-150 group-hover/lunch:opacity-100 [@media(hover:none)]:opacity-100",
                        "hover:bg-[#ff3b30] hover:text-white focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-[#ff3b30]/50",
                      )}
                    >
                      <Trash2 className="size-3" />
                    </button>
                  </div>
                );
              }

              const todo = b.todo;
              const done = isDoneOn(todo, date);
              const selected = todo.id === selectedTodoId;
              const active = drag?.id === todo.id;
              return (
                <div
                  key={b.key}
                  role="button"
                  tabIndex={0}
                  aria-label={`${todo.title} ${clockLabel(b.realS)}–${clockLabel(b.realE)} · 드래그로 이동, 가장자리로 길이 조절`}
                  onPointerDown={(e) => onBlockPointerDown(e, b)}
                  onPointerMove={onBlockPointerMove}
                  onPointerUp={onBlockPointerUp}
                  onPointerCancel={() => setDrag(null)}
                  onKeyDown={(e) => onBlockKeyDown(e, b)}
                  className={cn(
                    "group pointer-events-auto absolute touch-none overflow-hidden rounded-md border-l-[3px] px-2 py-0.5 text-left outline-none",
                    "transition-[box-shadow,background-color] duration-150 hover:shadow-md focus-visible:ring-2 focus-visible:ring-apple-blue/50",
                    active ? "z-30 cursor-grabbing shadow-lg" : "z-20 cursor-grab",
                    done ? "border-apple-mint bg-apple-mint/15 text-[#00857f]" : styleOf(todo.category).block,
                    selected && "ring-2 ring-apple-blue/60 shadow-md",
                  )}
                  style={position}
                >
                  {/* 리사이즈 핸들 */}
                  <span className="absolute inset-x-0 top-0 h-[6px] cursor-ns-resize" />
                  <span className="absolute inset-x-0 bottom-0 flex h-[6px] cursor-ns-resize justify-center">
                    <span className="mt-0.5 h-[3px] w-6 rounded-full bg-current opacity-0 transition-opacity group-hover:opacity-40" />
                  </span>

                  {/* 과업 삭제 (드래그 시작과 분리하기 위해 포인터 이벤트 전파 차단) */}
                  {!active && (
                    <button
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        setPendingDelete(todo);
                      }}
                      aria-label={`${todo.title} 과업 삭제`}
                      title="과업 삭제 (Delete)"
                      className={cn(
                        "absolute right-1 top-0.5 z-10 flex size-5 cursor-pointer items-center justify-center rounded-md bg-white/80 text-ink-2 shadow-sm outline-none",
                        "opacity-0 transition-[opacity,background-color,color] duration-150 group-hover:opacity-100 group-focus-within:opacity-100",
                        "[@media(hover:none)]:opacity-100",
                        "hover:bg-[#ff3b30] hover:text-white focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-[#ff3b30]/50",
                        selected && "opacity-100",
                      )}
                    >
                      <Trash2 className="size-3" />
                    </button>
                  )}

                  {/* 완료 체크: 탭하면 즉시 토글 (드래그·편집 열기와 분리) */}
                  {showCheck && (
                    <button
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        void toggleDone(todo, date);
                      }}
                      aria-label={done ? `${todo.title} 완료 취소` : `${todo.title} 완료`}
                      aria-pressed={done}
                      className="absolute left-0 top-0 z-10 flex h-full max-h-9 w-8 items-start justify-center pt-1 outline-none"
                    >
                      <span
                        className={cn(
                          "flex size-4 items-center justify-center rounded-full border-[1.5px] bg-white/70",
                          done ? "border-apple-mint bg-apple-mint" : "border-current opacity-70",
                        )}
                      >
                        <Check className={cn("size-3 text-white", !done && "opacity-0")} strokeWidth={3} />
                      </span>
                    </button>
                  )}
                  <div className={cn("truncate pr-5 text-xs font-semibold leading-snug", showCheck && "pl-5", done && "line-through")}>
                    <span className="mr-1 opacity-70">[{todo.category}]</span>
                    {todo.title}
                  </div>
                  {height > 32 && (
                    <div className={cn("truncate text-[11px] leading-snug tabular-nums opacity-80", showCheck && "pl-5")}>
                      {clockLabel(b.realS)}–{clockLabel(b.realE)}
                      {active && ` · ${b.e - b.s}분`}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {isToday && nowMin >= DAY_START && nowMin <= DAY_END && (
            <div
              className="pointer-events-none absolute left-10 right-0 z-40 flex items-center"
              style={{ top: minToPx(nowMin) }}
            >
              <span className="size-2 -translate-x-1 rounded-full bg-[#ff3b30]" />
              <span className="h-px flex-1 bg-[#ff3b30]" />
            </div>
          )}
        </div>
      </div>
      <ConfirmDeleteDialog todo={pendingDelete} onClose={() => setPendingDelete(null)} />
    </div>
  );
}

/** 시간 라벨: 부모 상단(= 해당 시각 구분선)에 텍스트 수직 중앙을 맞춤 */
function HourLabel({ minutes }: { minutes: number }) {
  return (
    <span className="absolute left-0 top-0 w-12 -translate-y-1/2 pr-2 text-right text-[11px] leading-none tabular-nums text-ink-2/80">
      {clockLabel(minutes)}
    </span>
  );
}
