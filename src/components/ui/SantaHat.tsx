"use client";

import { useSyncExternalStore } from "react";

import { cn } from "@/lib/cn";

/** 사용자 로컬 날짜 기준 12월 1일 ~ 12월 25일이면 true (12월 26일부터 자동으로 false) */
export function isSantaSeason(now = new Date()) {
  return now.getMonth() === 11 && now.getDate() <= 25;
}

/** 탭이 다시 보이거나 창에 포커스가 돌아올 때 날짜를 다시 확인 (자정을 넘긴 경우 대비) */
function subscribe(onChange: () => void) {
  document.addEventListener("visibilitychange", onChange);
  window.addEventListener("focus", onChange);
  return () => {
    document.removeEventListener("visibilitychange", onChange);
    window.removeEventListener("focus", onChange);
  };
}

/** 서버 렌더에서는 false → 하이드레이션 후 클라이언트 로컬 날짜로 판단 (서버 시간대와 어긋나지 않게) */
export function useSantaSeason() {
  return useSyncExternalStore(
    subscribe,
    () => isSantaSeason(),
    () => false,
  );
}

/**
 * 산타모자 SVG. 캐릭터 머리 꼭대기에 얹는 장식이라 클릭·스크린리더 대상이 아님.
 * 빨간 몸통이 오른쪽으로 접혀 내려오고 끝에 흰 방울, 아래쪽은 흰 털 테두리.
 */
export function SantaHat({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 40 32"
      aria-hidden
      focusable="false"
      className={cn("pointer-events-none block", className)}
    >
      {/* 빨간 몸통 */}
      <path
        d="M6 24C8 12 16.5 3.5 27 3.5c5 0 8.6 3.3 9.6 8.6l-3.4.6c-1-2.6-2.6-3.6-4.2-2.8 1.8 4 3.3 8.6 4 14.1Z"
        fill="#d8343a"
      />
      {/* 몸통 왼쪽 음영으로 입체감 */}
      <path d="M6 24C8 12 16.5 3.5 27 3.5c-6 2.4-11.5 9.6-13.5 20.5Z" fill="#b9262d" />
      {/* 흰 털 테두리 */}
      <rect x="2" y="20.5" width="36" height="8.5" rx="4.25" fill="#fbfbf9" stroke="#e3e5e2" strokeWidth="0.8" />
      {/* 끝 방울 */}
      <circle cx="35.6" cy="14" r="4" fill="#fbfbf9" stroke="#e3e5e2" strokeWidth="0.8" />
    </svg>
  );
}
