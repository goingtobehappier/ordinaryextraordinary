"use client";

import {
  useCallback,
  useEffect,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react";

/**
 * 상하 분할 패널 공통 리사이즈 훅
 * - 비율(위 패널 높이 / 두 패널 높이 합)을 패널 위치별 localStorage 키에 저장 → 새로고침 후에도 유지
 * - 포인터 이벤트 기반이라 마우스·터치·펜 모두 동작, 드래그 중 본문 텍스트 선택 차단
 * - 더블클릭 = 기본 비율로 초기화, 키보드(↑↓ / Home·End)로도 조절
 * - 위·아래 패널 모두 최소 높이(px)를 지켜 한쪽이 찌그러져 조작 불능이 되지 않음
 */

const SPLIT_EVENT = "oe:split-change";
const KEY_STEP = 0.05;

function readRatio(key: string): number | null {
  try {
    const raw = localStorage.getItem(key);
    if (raw == null) return null;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 && n < 1 ? n : null;
  } catch {
    return null;
  }
}

function writeRatio(key: string, ratio: number | null) {
  try {
    if (ratio == null) localStorage.removeItem(key);
    else localStorage.setItem(key, ratio.toFixed(4));
  } catch {
    // 저장소를 쓸 수 없어도(사생활 보호 모드 등) 이번 세션에서는 그대로 동작
  }
  window.dispatchEvent(new Event(SPLIT_EVENT));
}

function subscribe(onChange: () => void) {
  window.addEventListener(SPLIT_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(SPLIT_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

export type VerticalSplitOptions = {
  /** localStorage 키 (패널 위치마다 다르게) */
  storageKey: string;
  /** 기본 비율(위 패널 몫, 0~1). 더블클릭 시 이 값으로 초기화 */
  defaultRatio?: number;
  /** 위 패널 최소 높이(px) */
  minTop?: number;
  /** 아래 패널 최소 높이(px) */
  minBottom?: number;
  /** 구분선(핸들) 행 높이(px) */
  handleSize?: number;
};

export function useVerticalSplit({
  storageKey,
  defaultRatio = 0.5,
  minTop = 96,
  minBottom = 96,
  handleSize = 12,
}: VerticalSplitOptions) {
  // 콜백 ref: 보기 전환으로 컨테이너가 나중에 붙어도 높이 추적을 시작
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const bindContainer = setContainer;
  const stored = useSyncExternalStore(
    subscribe,
    () => readRatio(storageKey),
    () => null,
  );
  /** 드래그 중 실시간 비율 (놓을 때 저장) */
  const [live, setLive] = useState<number | null>(null);
  const [height, setHeight] = useState(0);
  const dragging = live != null;

  // 컨테이너 높이 추적: 창 크기가 바뀌어도 최소 높이를 지키도록 비율을 다시 맞춤
  useEffect(() => {
    if (!container || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([entry]) => setHeight(entry.contentRect.height));
    ro.observe(container);
    return () => ro.disconnect();
  }, [container]);

  /** 위 패널 비율을 최소 높이 범위 안으로 */
  const clampRatio = useCallback(
    (r: number, total: number) => {
      const avail = total - handleSize;
      if (avail <= 0) return r;
      if (avail < minTop + minBottom) return minTop / (minTop + minBottom);
      return Math.min(Math.max(r, minTop / avail), 1 - minBottom / avail);
    },
    [handleSize, minTop, minBottom],
  );

  const ratio = clampRatio(live ?? stored ?? defaultRatio, height);
  const topPx = Math.max(0, (height - handleSize) * ratio);

  const ratioAt = useCallback(
    (clientY: number, offset: number) => {
      if (!container) return null;
      const rect = container.getBoundingClientRect();
      const avail = rect.height - handleSize;
      if (avail <= 0) return null;
      return clampRatio((clientY - rect.top - offset) / avail, rect.height);
    },
    [clampRatio, handleSize, container],
  );

  // 드래그 중: 본문 텍스트 선택 차단 + 화면 어디서든 row-resize 커서 (끝나거나 언마운트되면 복구)
  useEffect(() => {
    if (!dragging) return;
    const body = document.body.style;
    body.setProperty("user-select", "none");
    body.setProperty("-webkit-user-select", "none");
    body.setProperty("cursor", "row-resize");
    return () => {
      body.removeProperty("user-select");
      body.removeProperty("-webkit-user-select");
      body.removeProperty("cursor");
    };
  }, [dragging]);

  /** 포인터를 핸들에 붙잡아(capture) 끝날 때까지 추적 — 마우스·터치·펜 공통 */
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    const id = e.pointerId;
    // 핸들을 잡은 지점을 유지해 드래그 시작 시 튀지 않도록
    const offset = e.clientY - el.getBoundingClientRect().top;
    let last = ratio;
    let done = false;
    window.getSelection()?.removeAllRanges();
    el.setPointerCapture(id);
    setLive(ratio);

    const move = (ev: globalThis.PointerEvent) => {
      if (ev.pointerId !== id) return;
      const next = ratioAt(ev.clientY, offset);
      if (next == null) return;
      last = next;
      setLive(next);
    };
    const end = (ev: globalThis.PointerEvent) => {
      if (ev.pointerId !== id || done) return;
      done = true;
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", end);
      el.removeEventListener("pointercancel", end);
      el.removeEventListener("lostpointercapture", end);
      if (el.hasPointerCapture(id)) el.releasePointerCapture(id);
      setLive(null);
      writeRatio(storageKey, last);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
    el.addEventListener("lostpointercapture", end);
  };

  const reset = () => writeRatio(storageKey, null);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    let next: number | null = null;
    if (e.key === "ArrowUp") next = ratio - KEY_STEP;
    else if (e.key === "ArrowDown") next = ratio + KEY_STEP;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = 1;
    else if (e.key === "Enter") {
      e.preventDefault();
      reset();
      return;
    }
    if (next == null) return;
    e.preventDefault();
    writeRatio(storageKey, clampRatio(next, container?.getBoundingClientRect().height ?? height));
  };

  /** grid-template-rows 값: 위 패널 · 핸들 · 아래 패널 (CSS에서도 최소 높이를 한 번 더 보장) */
  const rows =
    `minmax(min(${minTop}px, 45%), ${ratio.toFixed(4)}fr) ${handleSize}px ` +
    `minmax(min(${minBottom}px, 45%), ${(1 - ratio).toFixed(4)}fr)`;

  return {
    bindContainer,
    ratio,
    /** 위 패널의 현재 높이(px) — 비율 대신 최대 높이로 쓰는 경우 */
    topPx,
    dragging,
    /** 컨테이너 style에 넣으면 `[grid-template-rows:var(--split-rows)]`로 적용 */
    style: { "--split-rows": rows } as CSSProperties,
    reset,
    handleProps: {
      role: "separator" as const,
      tabIndex: 0,
      "aria-orientation": "horizontal" as const,
      "aria-valuemin": 0,
      "aria-valuemax": 100,
      "aria-valuenow": Math.round(ratio * 100),
      onPointerDown,
      onDoubleClick: reset,
      onKeyDown,
      "data-dragging": dragging || undefined,
      style: { height: handleSize },
    },
  };
}
