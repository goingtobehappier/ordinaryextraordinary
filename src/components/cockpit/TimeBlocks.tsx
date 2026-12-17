"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Trash2, Utensils } from "lucide-react";
import { useCockpit } from "@/store/cockpit";
import { useLunch } from "@/store/lunch";
import { useAllDay, coversDate } from "@/store/allDay";
import { clockLabel, isDoneOn, isMultiDay, minutesToTime, occursOn, rangeLabel, timeToMinutes, todayISO, weekdayIndex, timedOn } from "@/lib/date";
import { getKoreanHoliday } from "@/lib/holidays";
import { SNAP, buildTimeScale, maxStart, minEnd, nextStart, snap, stepSnap } from "@/lib/timeScale";
import { isTodoDrag, readTodoDrag, readTodoDragDate } from "@/lib/dnd";
import { type Todo } from "@/lib/types";
import { useCategoryStyle } from "@/store/categories";
import { cn } from "@/lib/cn";
import { ConfirmDeleteDialog } from "./ConfirmDeleteDialog";
import { AlarmToggle } from "./AlarmToggle";
import { allDayChipStyle, allDayItemTooltip, useAllDayItemsByDate } from "./AllDayBanner";

/** 표시 범위: 09:00 ~ 22:00 (13칸). 범위 밖 일정은 가장자리에 붙여 표시 */
const DAY_START = 9 * 60;
const DAY_END = 22 * 60;
/** 저장값 23:59 = 하루의 끝 */
const FULL_DAY_END = 24 * 60;
const HOURS = (DAY_END - DAY_START) / 60;
/** 한 시간 칸 높이: 타임블록 영역 높이에 맞춰 13칸이 스크롤 없이 들어가도록 계산 (너무 좁으면 스크롤) */
const MIN_HOUR_PX = 30;
const MAX_HOUR_PX = 64;
const DEFAULT_HOUR_PX = 44;
/** 그리드 위아래 여백: 시간 라벨이 구분선 중앙에 걸쳐 반 줄씩 튀어나오므로 잘리지 않게 확보 */
const GRID_PAD_Y = 8;
const DEFAULT_DURATION = 60; // 새로 배치 시 기본 1시간
const EDGE_PX = 6; // 위/아래 가장자리 리사이즈 영역
/** 짧은 블록에서는 가운데를 이동·클릭용으로 남기도록 가장자리 영역을 줄임 */
const edgeOf = (height: number) => Math.min(EDGE_PX, height / 4);
/** 블록 사이 세로 간격 */
const BLOCK_GAP = 2;
/** 한 줄(11px 글자, 줄 높이 14px)이 잘리지 않는 최소 블록 높이 */
const MIN_BLOCK_PX = 16;
const MIN_PITCH_PX = MIN_BLOCK_PX + BLOCK_GAP;
/** 촘촘한 시간 칸을 늘리는 상한: 5분 간격까지 최소 높이 보장 (더 짧으면 블록을 줄여서라도 포개지 않음) */
const MAX_STRETCHED_HOUR_PX = MIN_PITCH_PX * 12;
/** 이보다 낮으면 여백 없는 한 줄 배치 / 이 이상이면 시간까지 두 줄 */
const COMPACT_BELOW_PX = 22;
const TWO_LINE_PX = 36;

/** 매일 기본 표시되는 점심시간. 업무 블록과 겹쳐도 이 자리에 고정 */
export const LUNCH = { start: 11 * 60 + 30, end: 13 * 60, label: "점심시간" };
const LUNCH_KEY = "__lunch__";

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

/** 화면에 그려지는 범위로 맞춤. 범위를 완전히 벗어난 일정만 가장자리에 붙이고, 안쪽의 짧은 일정은 길이를 그대로 유지 */
function clampSpan<T extends { s: number; e: number }>(it: T): T {
  if (it.e <= DAY_START) return { ...it, s: DAY_START, e: DAY_START + SNAP };
  if (it.s >= DAY_END) return { ...it, s: DAY_END - SNAP, e: DAY_END };
  return { ...it, s: Math.max(it.s, DAY_START), e: Math.min(it.e, DAY_END) };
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

  // 영역 높이에 맞춰 시간 칸 높이를 다시 계산 → 09:00~22:00 전체가 한 화면에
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

  const slots = useMemo(() => {
    const items: Slot[] = todos.flatMap((t) => {
      const span = spanOf(t);
      return span ? [{ key: t.id, todo: t, ...span, realS: span.s, realE: span.e }] : [];
    });
    // 점심시간: 항상 11:30–13:00 고정. 당일 삭제·주말·공휴일·종일 일정이 있는 날은 없음
    if (!lunchHidden) {
      items.push({ key: LUNCH_KEY, todo: null, s: LUNCH.start, e: LUNCH.end, realS: LUNCH.start, realE: LUNCH.end });
    }
    return items;
  }, [todos, lunchHidden]);

  const blocks = useMemo(
    () =>
      layoutBlocks(
        drag ? slots.map((b) => (b.key === drag.id ? { ...b, s: drag.s, e: drag.e, realS: drag.s, realE: drag.e } : b)) : slots,
      ),
    [slots, drag],
  );

  // 시간축은 저장된 시각으로만 계산 → 드래그하는 동안 눈금이 움직이지 않음
  const scale = useMemo(
    () =>
      buildTimeScale({
        blocks: slots.map(clampSpan),
        dayStart: DAY_START,
        dayEnd: DAY_END,
        hourPx,
        minPitchPx: MIN_PITCH_PX,
        maxHourPx: MAX_STRETCHED_HOUR_PX,
      }),
    [slots, hourPx],
  );
  const minToPx = scale.toPx;
  const restingBlocks = drag ? blocks.filter((b) => b.key !== drag.id) : blocks;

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
    return scale.toMinute(clientY - rect.top);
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
    // 놓은 위치가 곧 시작 시각 (17:00 선에 놓으면 17:00)
    setDropAt(clamp(snap(minuteAt(e.clientY)), DAY_START, DAY_END - DEFAULT_DURATION));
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
    const s = clamp(snap(minuteAt(e.clientY)), DAY_START, DAY_END - dur);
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
    const edge = edgeOf(rect.height);
    const mode = y < edge ? "top" : rect.height - y < edge ? "bottom" : "move";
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
    // 칸마다 높이가 다를 수 있으므로 잡은 쪽 끝의 화면 위치를 옮긴 뒤 분으로 환산
    const anchor = drag.mode === "bottom" ? drag.origE : drag.origS;
    const target = snap(scale.toMinute(minToPx(anchor) + dy));
    const orig = { s: drag.origS, e: drag.origE };
    const dur = orig.e - orig.s;
    // 거의 움직이지 않았거나 제자리로 되돌리면 원래 시각 그대로 (눈금에 안 맞는 일정이 클릭만으로 튀지 않게)
    // 끌기 시작한 뒤에는 기준을 1px로: 낮은 시간 칸에서는 5~10분 차이(18:10 → 18:00)가 몇 px뿐이라 정시로 맞추는 이동이 묻히지 않게
    const away = Math.abs(dy) > (drag.moved ? 1 : 3);
    let { s, e: end } = orig;
    if (away && drag.mode === "move") {
      s = clamp(target, DAY_START, DAY_END - dur);
      end = s + dur;
    } else if (away && drag.mode === "top") {
      s = clamp(target, DAY_START, maxStart(orig));
    } else if (away) {
      end = clamp(target, minEnd(orig), DAY_END);
    }
    const moved = drag.moved || away;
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
      // ↑/↓: 15분 눈금으로 이동, Shift+↑/↓: 길이 조절
      e.preventDefault();
      const dir = e.key === "ArrowUp" ? -1 : 1;
      if (e.shiftKey) commit(b.todo, b.s, clamp(stepSnap(b.e, dir), minEnd(b), DAY_END));
      else {
        const s = clamp(stepSnap(b.s, dir), DAY_START, DAY_END - (b.e - b.s));
        commit(b.todo, s, s + (b.e - b.s));
      }
    }
  }

  const hours = Array.from({ length: HOURS }, (_, i) => DAY_START / 60 + i);

  return (
    <div data-tour="timeblock" className={cn("flex min-h-0 min-w-0 flex-col", className)}>
      <div className="flex items-center justify-between gap-2 px-4 pb-1 pt-3 text-xs text-ink-2 sm:px-5 lite:px-3 lite:pb-0 lite:pt-1">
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
        // 상하 여백(GRID_PAD_Y): 라벨이 구분선 중앙에 걸치므로 09:00·22:00 라벨이 잘리지 않게 확보
        className={cn("relative min-h-0 flex-1 overflow-y-auto px-3 scroll-thin lite:pl-1 lite:pr-2", drag && "select-none")}
        style={{ paddingTop: GRID_PAD_Y, paddingBottom: GRID_PAD_Y }}
      >
        <div ref={gridRef} className="relative" style={{ height: scale.offsets[hours.length] }}>
          {hours.map((h, i) => (
            <button
              key={h}
              type="button"
              onClick={() => onPickSlot(clockLabel(h * 60))}
              data-deselect
              className="group absolute inset-x-0 block text-left"
              style={{ top: scale.offsets[i], height: scale.offsets[i + 1] - scale.offsets[i] }}
              title={`${clockLabel(h * 60)}에 할 일 추가`}
            >
              <HourLabel minutes={h * 60} />
              <span className="absolute inset-y-0 left-12 right-0 border-t border-black/[0.06] transition-colors group-hover:bg-apple-blue/[0.04]" />
            </button>
          ))}
          {/* 마지막 경계: 22:00 구분선 + 라벨 */}
          <div className="pointer-events-none absolute inset-x-0" style={{ top: scale.offsets[hours.length] }} aria-hidden>
            <HourLabel minutes={DAY_END} />
            <span className="absolute left-12 right-0 top-0 border-t border-black/[0.06]" />
          </div>

          <div className="pointer-events-none absolute bottom-0 left-12 right-1 top-0">
            {/* 드롭 미리보기 */}
            {dropAt !== null && (
              <div
                className="absolute inset-x-0 z-20 rounded-md border-2 border-dashed border-apple-blue/60 bg-apple-blue/10 px-2.5 py-0.5 text-xs font-semibold tabular-nums text-apple-blue"
                style={{ top: minToPx(dropAt), height: minToPx(dropAt + DEFAULT_DURATION) - minToPx(dropAt) }}
              >
                {clockLabel(dropAt)}–{clockLabel(dropAt + DEFAULT_DURATION)}
              </div>
            )}

            {blocks.map((b) => {
              // 높이 = 실제 길이. 짧으면 한 줄 높이까지 키우되 다음 블록 시작을 넘지 않음 (끄는 중인 블록은 위에 떠 있으므로 제외)
              const top = minToPx(b.s);
              const room = b.key === drag?.id ? Infinity : minToPx(nextStart(b, restingBlocks, DAY_END)) - top - BLOCK_GAP;
              const height = Math.max(minToPx(b.e) - top - BLOCK_GAP, Math.min(MIN_BLOCK_PX, room), 1);
              const compact = height < COMPACT_BELOW_PX;
              const edge = edgeOf(height);
              // 겹치는 항목은 좌우로 나눠 배치 (점심시간 포함) → 서로 가리지 않고 각각 클릭·드래그 가능
              const position = {
                top: top + BLOCK_GAP / 2,
                height,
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
                  title={compact ? `${todo.title}\n${clockLabel(b.realS)}–${clockLabel(b.realE)}` : undefined}
                  onPointerDown={(e) => onBlockPointerDown(e, b)}
                  onPointerMove={onBlockPointerMove}
                  onPointerUp={onBlockPointerUp}
                  onPointerCancel={() => setDrag(null)}
                  onKeyDown={(e) => onBlockKeyDown(e, b)}
                  className={cn(
                    "group pointer-events-auto absolute touch-none overflow-hidden border-l-[3px] px-2 text-left outline-none",
                    "transition-[box-shadow,background-color] duration-150 hover:shadow-md focus-visible:ring-2 focus-visible:ring-apple-blue/50",
                    compact ? "flex items-center rounded-[4px]" : "rounded-md py-0.5",
                    active ? "z-30 cursor-grabbing shadow-lg" : "z-20 cursor-grab",
                    done ? "border-apple-mint bg-apple-mint/15 text-[#00857f]" : styleOf(todo.category).block,
                    selected && "ring-2 ring-apple-blue/60 shadow-md",
                  )}
                  style={position}
                >
                  {/* 리사이즈 핸들 */}
                  <span className="absolute inset-x-0 top-0 cursor-ns-resize" style={{ height: edge }} />
                  <span className="absolute inset-x-0 bottom-0 flex cursor-ns-resize justify-center" style={{ height: edge }}>
                    {/* 짧은 블록에서는 글자를 가리므로 손잡이 표시 생략 (커서로 안내) */}
                    {!compact && (
                      <span className="mt-0.5 h-[3px] w-6 rounded-full bg-current opacity-0 transition-opacity group-hover:opacity-40" />
                    )}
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
                        "absolute right-1 z-10 flex cursor-pointer items-center justify-center bg-white/80 text-ink-2 shadow-sm outline-none",
                        compact ? "inset-y-px w-5 rounded-[3px]" : "top-0.5 size-5 rounded-md",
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
                      className={cn(
                        "absolute left-0 top-0 z-10 flex h-full max-h-9 w-8 justify-center outline-none",
                        compact ? "items-center" : "items-start pt-1",
                      )}
                    >
                      <span
                        className={cn(
                          "flex items-center justify-center rounded-full border-[1.5px] bg-white/70",
                          compact ? "size-3" : "size-4",
                          done ? "border-apple-mint bg-apple-mint" : "border-current opacity-70",
                        )}
                      >
                        <Check className={cn(compact ? "size-2" : "size-3", "text-white", !done && "opacity-0")} strokeWidth={3} />
                      </span>
                    </button>
                  )}
                  <div
                    className={cn(
                      "min-w-0 truncate pr-5 font-semibold",
                      compact ? "text-[11px] leading-[14px]" : "text-xs leading-snug",
                      showCheck && "pl-5",
                      done && "line-through",
                    )}
                  >
                    <span className="mr-1 opacity-70">[{todo.category}]</span>
                    {todo.title}
                  </div>
                  {height >= TWO_LINE_PX && (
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
