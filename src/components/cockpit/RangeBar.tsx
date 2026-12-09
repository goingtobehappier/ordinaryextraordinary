"use client";

import { startTodoEndDrag } from "@/lib/dnd";
import type { Todo } from "@/lib/types";
import { cn } from "@/lib/cn";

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
        "opacity-0 transition-opacity group-hover/item:opacity-100 [@media(hover:none)]:hidden",
        className,
      )}
    >
      <span className={cn("h-2.5 w-[3px] rounded-full", inverted ? "bg-white/80" : "bg-current opacity-60")} />
    </span>
  );
}
