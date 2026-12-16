"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { OEBuddy } from "./OEBuddy";
import { seasonThemeOn, type SeasonTheme } from "./seasonThemes";

/** 탭이 다시 보이거나 창에 포커스가 돌아올 때 날짜를 다시 확인 (자정·월이 바뀐 경우 대비) */
function subscribe(onChange: () => void) {
  document.addEventListener("visibilitychange", onChange);
  window.addEventListener("focus", onChange);
  return () => {
    document.removeEventListener("visibilitychange", onChange);
    window.removeEventListener("focus", onChange);
  };
}

/** 서버 렌더에서는 기본 캐릭터 → 하이드레이션 후 클라이언트 로컬 날짜로 판단 (서버 시간대와 어긋나지 않게) */
function useSeasonTheme() {
  return useSyncExternalStore(
    subscribe,
    () => seasonThemeOn(),
    () => null,
  );
}

type Props = { size: number; priority?: boolean; className?: string; imageClassName?: string };

/** 이번 달 시즌 소품을 걸친 전신 O.E. Buddy. 차지하는 자리는 소품 없는 OEBuddy와 같음 */
export function SeasonalBuddy(props: Props) {
  return <ThemedBuddy theme={useSeasonTheme()} {...props} />;
}

export function ThemedBuddy({ theme, size, priority, className, imageClassName }: Props & { theme: SeasonTheme | null }) {
  return (
    <span className={cn("relative block w-fit shrink-0", className)}>
      {theme?.back && <Prop>{theme.back}</Prop>}
      <OEBuddy variant="full" size={size} priority={priority} className={cn("relative", imageClassName)} />
      {theme?.front && <Prop>{theme.front}</Prop>}
    </span>
  );
}

/** 이미지와 같은 좌표계의 장식 층. 레이아웃에 영향을 주지 않고, 클릭·스크린리더 대상이 아님 */
function Prop({ children }: { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 512 525"
      aria-hidden
      focusable="false"
      className="pointer-events-none absolute inset-0 size-full overflow-visible drop-shadow-[0_1px_1.5px_rgb(0_0_0/0.18)]"
    >
      {children}
    </svg>
  );
}
