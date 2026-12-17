"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Menu, type LucideIcon } from "lucide-react";
import { useLitePref, type LitePref } from "@/store/lite";
import { cn } from "@/lib/cn";
import type { CockpitUser } from "@/lib/types";
import { GlassButton } from "@/components/ui/Glass";

export type HeaderMenuItem = {
  label: string;
  icon: LucideIcon;
  onSelect: () => void;
  disabled?: boolean;
  hint?: ReactNode;
};

const LITE_OPTIONS: { id: LitePref; label: string; title: string }[] = [
  { id: "auto", label: "자동", title: "화면 폭이 좁으면 라이트모드로 자동 전환" },
  { id: "on", label: "켜기", title: "항상 라이트모드" },
  { id: "off", label: "끄기", title: "항상 기본 레이아웃" },
];

/** 라이트모드 헤더의 메뉴: 보조 버튼(캘린더 연동·단축키·튜토리얼·로그아웃)과 라이트모드 설정을 모아 둠 */
export function HeaderMenu({ user, items }: { user: CockpitUser; items: HeaderMenuItem[] }) {
  const [open, setOpen] = useState(false);
  const pref = useLitePref((s) => s.pref);
  const setPref = useLitePref((s) => s.setPref);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  return (
    <div
      ref={wrapRef}
      className="relative shrink-0"
      data-keep-selection
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        // 메뉴만 닫고 선택 해제(ESC)는 막음
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }}
      onBlur={(e) => {
        // Tab으로 메뉴 밖으로 나가면 닫음
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <GlassButton
        ref={triggerRef}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label="메뉴"
        title="메뉴 (캘린더 연동 · 단축키 · 라이트모드 · 로그아웃)"
        className="size-8 p-0"
      >
        <Menu className="size-4" />
      </GlassButton>
      {open && (
        <div className="absolute right-0 top-10 z-40 w-60 rounded-lg border border-black/10 bg-white p-1.5 shadow-lg">
          <div className="min-w-0 px-2 pb-2 pt-1 leading-tight">
            <div className="truncate text-sm font-semibold">{user.name}</div>
            <div className="truncate text-xs text-ink-2">{user.email}</div>
          </div>
          <div className="border-y border-black/5 px-2 py-2">
            <div className="mb-1.5 text-xs text-ink-2">라이트모드</div>
            <div role="group" aria-label="라이트모드" className="flex rounded-md bg-black/5 p-0.5">
              {LITE_OPTIONS.map(({ id, label, title }) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={pref === id}
                  title={title}
                  onClick={() => setPref(id)}
                  className={cn(
                    "flex-1 rounded-md py-1 text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-apple-blue/50",
                    pref === id ? "bg-white text-ink shadow-sm" : "text-ink-2 hover:text-ink",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="pt-1">
            {items.map(({ label, icon: Icon, onSelect, disabled, hint }) => (
              <button
                key={label}
                type="button"
                disabled={disabled}
                onClick={() => {
                  setOpen(false);
                  onSelect();
                }}
                className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm outline-none transition-colors hover:bg-black/5 focus-visible:ring-2 focus-visible:ring-apple-blue/50 disabled:opacity-40"
              >
                <Icon className="size-4 shrink-0 text-ink-2" />
                <span className="flex-1">{label}</span>
                {hint}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
