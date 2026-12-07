"use client";

import { useCockpit } from "@/store/cockpit";
import { formatLong, isDoneOn, rangeEnd, rangeLabel, weekdayIndex } from "@/lib/date";
import { startTodoDrag, startTodoEndDrag } from "@/lib/dnd";
import type { Todo } from "@/lib/types";
import { useCategoryStyle } from "@/store/categories";
import { cn } from "@/lib/cn";

/** 기간 업무를 먼저(시작일 → 생성순) 고정 순서로: 칸마다 같은 줄에 이어지도록 */
export const byRangeOrder = (a: Todo, b: Todo) =>
  a.date.localeCompare(b.date) || rangeEnd(b).localeCompare(rangeEnd(a)) || a.created_at.localeCompare(b.created_at);

/**
 * 주간 카드·월간 칸 안의 기간 업무 막대. 날짜 칸을 가로질러 이어진 것처럼 보이도록
 * 시작일·종료일이 아닌 쪽은 칸 안쪽 여백까지 늘리고(bleed) 모서리를 직각으로 둠.
 * 제목은 시작일과 매주 월요일 칸에만 표시.
 * - 본문 끌기: 기간 전체 이동 (길이 유지) / 종료일 칸 오른쪽 손잡이 끌기: 종료일 변경
 */
export function RangeBar({
  todo,
  iso,
  bleedLeft,
  bleedRight,
  inverted = false,
}: {
  todo: Todo;
  iso: string;
  /** 시작일이 아닐 때 왼쪽으로 늘릴 음수 여백 클래스 (칸의 안쪽 여백과 같게) */
  bleedLeft: string;
  bleedRight: string;
  /** 파란 선택 카드 위 (흰 글씨) */
  inverted?: boolean;
}) {
  const styleOf = useCategoryStyle();
  const selectedDate = useCockpit((s) => s.selectedDate);
  const selectedTodoId = useCockpit((s) => s.selectedTodoId);
  const setSelectedDate = useCockpit((s) => s.setSelectedDate);
  const selectTodo = useCockpit((s) => s.selectTodo);

  const isStart = iso === todo.date;
  const isEnd = iso === rangeEnd(todo);
  const showTitle = isStart || weekdayIndex(iso) === 0;
  const done = isDoneOn(todo, iso);
  const selected = selectedTodoId === todo.id;
  const style = styleOf(todo.category);

  return (
    <div
      draggable
      onDragStart={(e) => {
        e.stopPropagation();
        startTodoDrag(e, todo, iso);
      }}
      onClick={(e) => {
        e.stopPropagation();
        if (selected && iso === selectedDate) {
          selectTodo(null);
          return;
        }
        if (iso !== selectedDate) setSelectedDate(iso);
        selectTodo(todo.id);
      }}
      role="button"
      tabIndex={-1}
      title={`${todo.title} · ${rangeLabel(todo)} (${formatLong(todo.date)} 시작) · 끌어서 기간 이동${isEnd ? " · 오른쪽 끝을 끌어 종료일 변경" : ""}`}
      className={cn(
        "group/range relative flex h-[18px] min-w-0 cursor-grab items-center gap-1 border-y text-[10px] font-semibold leading-none sm:text-[11px]",
        inverted ? "border-white/30 bg-white/20 text-white" : style.block,
        isStart ? "rounded-l-md border-l-[3px] pl-1" : cn(bleedLeft, "pl-1"),
        isEnd ? "rounded-r-md border-r pr-3" : cn(bleedRight, "pr-1"),
        done && "opacity-50",
        selected && !inverted && "ring-2 ring-apple-blue/50 ring-inset",
      )}
    >
      {showTitle ? (
        <span className={cn("min-w-0 truncate", done && "line-through")}>{todo.title}</span>
      ) : (
        <span className="sr-only">{todo.title} (계속)</span>
      )}
      {isEnd && <EndHandle todo={todo} inverted={inverted} />}
    </div>
  );
}

/** 종료일 손잡이: 다른 날짜 칸으로 끌어 놓으면 그 날짜까지 기간 설정 (반복 없는 업무만) */
export function EndHandle({ todo, inverted = false, className }: { todo: Todo; inverted?: boolean; className?: string }) {
  if (todo.repeat !== "none") return null;
  return (
    <span
      draggable
      onDragStart={(e) => startTodoEndDrag(e, todo)}
      onClick={(e) => e.stopPropagation()}
      title="끌어서 종료일 변경 (기간 설정)"
      aria-hidden
      className={cn(
        "absolute inset-y-0 right-0 flex w-2.5 cursor-ew-resize items-center justify-center rounded-r-md",
        "opacity-0 transition-opacity group-hover/range:opacity-100 group-hover/item:opacity-100 [@media(hover:none)]:hidden",
        className,
      )}
    >
      <span className={cn("h-2.5 w-[3px] rounded-full", inverted ? "bg-white/80" : "bg-current opacity-60")} />
    </span>
  );
}
