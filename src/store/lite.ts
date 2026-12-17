"use client";

import { useSyncExternalStore } from "react";
import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";

/**
 * 라이트모드(경량 레이아웃): 작은 노트북·좁은 화면에서 헤더와 여백을 줄여 본문 공간을 넓힘. 색 테마와는 무관.
 * 켜지면 Cockpit 루트에 data-lite가 붙고, 각 컴포넌트는 Tailwind `lite:` variant(globals.css)로 모양만 바꿈
 */
export type LitePref = "auto" | "on" | "off";

/** 자동 전환 기준: 이 폭 이하면 라이트모드 (1280·1366px 노트북 포함) */
const LITE_QUERY = "(max-width: 1439.98px)";

type LiteState = {
  /** auto = 화면 폭에 따라 / on·off = 사용자가 직접 고정. 기기에 저장 */
  pref: LitePref;
  setPref: (pref: LitePref) => void;
};

export const useLitePref = create<LiteState>()(
  persist(
    (set) => ({
      pref: "auto",
      setPref: (pref) => set({ pref }),
    }),
    {
      name: "cockpit-lite",
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({ pref: s.pref }),
    },
  ),
);

function subscribe(onChange: () => void) {
  const mql = window.matchMedia(LITE_QUERY);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
}

/** 지금 라이트모드인지 (서버 렌더에서는 false) */
export function useLite() {
  const pref = useLitePref((s) => s.pref);
  const narrow = useSyncExternalStore(
    subscribe,
    () => window.matchMedia(LITE_QUERY).matches,
    () => false,
  );
  return pref === "auto" ? narrow : pref === "on";
}
