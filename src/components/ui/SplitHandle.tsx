"use client";

import type { ComponentProps } from "react";
import { cn } from "@/lib/cn";

/**
 * 상하 분할 구분선(핸들). useVerticalSplit().handleProps를 그대로 펼쳐 씀
 * - row-resize 커서, 호버·드래그·키보드 포커스 때 핸들 바 강조
 * - touch-action: none → 터치로 끌어도 페이지가 스크롤되지 않음
 * - line: 패널 안 분할이면 가운데 가는 구분선도 함께 그림
 */
export function SplitHandle({
  className,
  line = false,
  label = "패널 높이 조절",
  ...props
}: ComponentProps<"div"> & { line?: boolean; label?: string }) {
  return (
    <div
      aria-label={label}
      // 끌어도 선택된 과업이 해제되지 않도록 (Cockpit 선택 해제 규칙)
      data-keep-selection
      title={`${label} · 더블클릭하면 기본 비율로`}
      className={cn(
        "group/split relative flex shrink-0 cursor-row-resize touch-none select-none items-center justify-center outline-none print:hidden",
        className,
      )}
      {...props}
    >
      {line && <span aria-hidden className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-black/5" />}
      <span
        aria-hidden
        className={cn(
          "relative h-1 w-10 rounded-full bg-black/10 transition-colors duration-150",
          "group-hover/split:bg-apple-blue/60 group-focus-visible/split:bg-apple-blue group-data-[dragging]/split:bg-apple-blue",
        )}
      />
    </div>
  );
}
