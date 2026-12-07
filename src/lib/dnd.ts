import type { DragEvent } from "react";
import type { Todo } from "./types";

/** 할 일 드래그 데이터 (목록 → 타임라인 / 주간·월간 날짜 칸) */
export const TODO_DRAG_TYPE = "application/x-cockpit-todo";
/** 끌기 시작한 회차 날짜 (반복 일정의 '이번 일정만' 처리에 필요) */
const TODO_DRAG_DATE_TYPE = "application/x-cockpit-todo-date";

export function startTodoDrag(e: DragEvent, todo: Todo, fromDate?: string) {
  e.dataTransfer.setData(TODO_DRAG_TYPE, todo.id);
  if (fromDate) e.dataTransfer.setData(TODO_DRAG_DATE_TYPE, fromDate);
  e.dataTransfer.setData("text/plain", todo.title);
  e.dataTransfer.effectAllowed = "move";
}

export function isTodoDrag(e: DragEvent) {
  return e.dataTransfer.types.includes(TODO_DRAG_TYPE);
}

export function readTodoDrag(e: DragEvent): string | null {
  return e.dataTransfer.getData(TODO_DRAG_TYPE) || null;
}

export function readTodoDragDate(e: DragEvent): string | null {
  return e.dataTransfer.getData(TODO_DRAG_DATE_TYPE) || null;
}

/** 기간 업무의 종료일 끌기 (월간·주간 칸에 놓으면 그 날짜까지로 기간 설정) */
export const TODO_END_DRAG_TYPE = "application/x-cockpit-todo-end";

export function startTodoEndDrag(e: DragEvent, todo: Todo) {
  e.stopPropagation();
  e.dataTransfer.setData(TODO_END_DRAG_TYPE, todo.id);
  e.dataTransfer.setData("text/plain", `${todo.title} 종료일`);
  e.dataTransfer.effectAllowed = "move";
}

export function isTodoEndDrag(e: DragEvent) {
  return e.dataTransfer.types.includes(TODO_END_DRAG_TYPE);
}

export function readTodoEndDrag(e: DragEvent): string | null {
  return e.dataTransfer.getData(TODO_END_DRAG_TYPE) || null;
}
