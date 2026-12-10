"use client";

import type { ComponentProps } from "react";
import { cn } from "@/lib/cn";

/**
 * 분할 구분선(핸들). useSplit / useVerticalSplit / useHorizontalSplit 의 handleProps를 그대로 펼쳐 씀
 * - aria-orientation으로 방향 판별: horizontal(상하 분할) = row-resize, vertical(좌우 분할) = col-resize
 * - 호버·드래그·키보드 포커스 때 핸들 바 강조
 * - touch-action: none → 터치로 끌어도 페이지가 스크롤되지 않음
 * - line: 패널 안 분할이면 가운데 가는 구분선도 함께 그림
 */
export function SplitHandle({
  className,
  line = false,
  label,
  ...props
}: ComponentProps<"div"> & { line?: boolean; label?: string }) {
  const cols = props["aria-orientation"] === "vertical";
  const text = label ?? (cols ? "패널 너비 조절" : "패널 높이 조절");
  return (
    <div
      aria-label={text}
      // 끌어도 선택된 과업이 해제되지 않도록 (Cockpit 선택 해제 규칙)
      data-keep-selection
      title={`${text} · 더블클릭하면 기본 비율로`}
      className={cn(
        "group/split relative flex shrink-0 touch-none select-none items-center justify-center outline-none print:hidden",
        cols ? "cursor-col-resize self-stretch" : "cursor-row-resize",
        className,
      )}
      {...props}
    >
      {line && (
        <span
          aria-hidden
          className={cn(
            "absolute bg-black/5",
            cols ? "inset-y-0 left-1/2 w-px -translate-x-1/2" : "inset-x-0 top-1/2 h-px -translate-y-1/2",
          )}
        />
      )}
      <span
        aria-hidden
        className={cn(
          "relative rounded-full bg-black/10 transition-colors duration-150",
          cols ? "h-10 w-1" : "h-1 w-10",
          "group-hover/split:bg-apple-blue/60 group-focus-visible/split:bg-apple-blue group-data-[dragging]/split:bg-apple-blue",
        )}
      />
    </div>
  );
}
