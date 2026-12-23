"use client";

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ArrowUp, Loader2, Mic, RotateCcw, Square, Trash2, X } from "lucide-react";
import { cn } from "@/lib/cn";
import { formatLong, todayISO } from "@/lib/date";
import { OEBuddy } from "@/components/ui/OEBuddy";
import { ASSISTANT_NAME, QUICK_PROMPTS, useAssistant, type PendingDelete } from "@/store/assistant";
import { OE_TRIGGER_ID } from "./FloatingAssistant";

/** 모델 답변의 마크다운 강조·제목 기호를 걷어내고 목록 기호만 정리 (본문은 pre-wrap으로 표시) */
function plain(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^(\s*)[*-]\s+/gm, "$1• ");
}

// ───────────────────────────── 음성 입력 (Web Speech API) ─────────────────────────────

type RecognitionLike = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  start: () => void;
  stop: () => void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error?: string }) => void) | null;
};
type RecognitionCtor = new () => RecognitionLike;

function getRecognition(): RecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/** 말한 내용을 입력창에 받아 적음 (자동 전송하지 않음 — 확인 후 보내기) */
function useVoiceInput(onText: (text: string) => void) {
  const [supported] = useState(() => getRecognition() !== null);
  const [listening, setListening] = useState(false);
  const recRef = useRef<RecognitionLike | null>(null);
  const onTextRef = useRef(onText);
  useEffect(() => {
    onTextRef.current = onText;
  }, [onText]);

  useEffect(() => () => recRef.current?.stop(), []);

  const toggle = () => {
    if (listening) {
      recRef.current?.stop();
      return;
    }
    const Ctor = getRecognition();
    if (!Ctor) return;
    const rec = new Ctor();
    rec.lang = "ko-KR";
    rec.interimResults = true;
    rec.continuous = false;
    rec.onresult = (e) => {
      let text = "";
      for (let i = 0; i < e.results.length; i++) text += e.results[i][0].transcript;
      onTextRef.current(text.trim());
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    recRef.current = rec;
    setListening(true);
    rec.start();
  };

  return { supported, listening, toggle };
}

// ───────────────────────────── 대화창 ─────────────────────────────

/**
 * O.E. Buddy 대화창.
 * panel  = PC: 우측 메모 패널 자리를 같은 크기로 교체
 * screen = 모바일: O.E. Buddy 탭 전체 화면
 */
export function AssistantChat({ variant, className }: { variant: "panel" | "screen"; className?: string }) {
  const messages = useAssistant((s) => s.messages);
  const input = useAssistant((s) => s.input);
  const pending = useAssistant((s) => s.pending);
  const setInput = useAssistant((s) => s.setInput);
  const send = useAssistant((s) => s.send);
  const reset = useAssistant((s) => s.reset);
  const setOpen = useAssistant((s) => s.setOpen);
  const pendingDelete = useAssistant((s) => s.pendingDelete);
  const confirmDelete = useAssistant((s) => s.confirmDelete);
  const cancelDelete = useAssistant((s) => s.cancelDelete);

  const inputRef = useRef<HTMLTextAreaElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const screen = variant === "screen";

  // 음성 입력: 시작 시점의 입력값 뒤에 받아 적음
  const baseRef = useRef("");
  const voice = useVoiceInput((text) => setInput([baseRef.current, text].filter(Boolean).join(" ")));

  // PC 패널은 열리면 바로 입력 (모바일은 키보드가 화면을 가리지 않도록 자동 포커스하지 않음)
  useEffect(() => {
    if (!screen) inputRef.current?.focus();
  }, [screen]);

  // 새 메시지·로딩 표시가 생기면 맨 아래로
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, pending, pendingDelete]);

  const submit = (text: string) => {
    if (voice.listening) voice.toggle();
    void send(text);
    if (!screen) inputRef.current?.focus();
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    submit(input);
  };

  const onInputKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit(input);
    }
  };

  /** PC: 대화창을 닫고 원래 메모 패널로 — 다시 나타나는 우측 하단 트리거로 포커스를 돌려줌 */
  const close = () => {
    if (voice.listening) voice.toggle();
    setOpen(false);
    requestAnimationFrame(() => document.getElementById(OE_TRIGGER_ID)?.focus());
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    // PC: Esc → 원래 메모 패널로
    if (!screen && e.key === "Escape" && !e.nativeEvent.isComposing) {
      e.stopPropagation();
      close();
    }
  };

  const empty = messages.length === 0;

  return (
    <section
      aria-label={ASSISTANT_NAME}
      onKeyDown={onKeyDown}
      data-keep-selection
      className={cn(
        "flex min-h-0 min-w-0 flex-col overflow-hidden print:hidden",
        // PC: 세부 메모 패널(GlassPanel)과 같은 곡률·보더·바탕·그림자 → 교체될 때 외곽선이 그대로 이어짐
        screen ? "bg-white" : "rounded-lg border border-white/40 bg-white/70 drop-shadow-xl backdrop-blur-xl",
        className,
      )}
    >
      <header
        className={cn(
          "flex shrink-0 items-center gap-3 border-b border-black/5",
          // 헤더 리듬: 세부 메모 패널 헤더와 같은 여백(px-4 py-3, sm 이상 px-5 py-4)·아이콘 36px
          screen ? "h-14 px-4 pt-[env(safe-area-inset-top)] box-content" : "px-4 py-3 sm:px-5 sm:py-4",
        )}
      >
        <OEBuddy variant="icon" size={36} className="size-9" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[15px] font-semibold text-[#262626]">{ASSISTANT_NAME}</h2>
          <p className="truncate text-xs text-ink-2">{formatLong(todayISO())}</p>
        </div>
        <button
          type="button"
          onClick={reset}
          disabled={pending || empty}
          className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs font-medium text-ink-2 transition-colors hover:bg-black/5 hover:text-[#262626] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#262626]/30 disabled:pointer-events-none disabled:opacity-40"
        >
          <RotateCcw className="size-3.5" />
          초기화
        </button>
        {/* PC: 열려 있는 동안 우측 하단 트리거는 숨기고 닫기는 여기서 (입력창·전송 버튼을 가리지 않도록) */}
        {!screen && (
          <button
            type="button"
            onClick={close}
            aria-label={`${ASSISTANT_NAME} 닫고 메모로 돌아가기`}
            title="닫기 (Esc)"
            className="flex size-8 items-center justify-center rounded-md text-ink-2 transition-colors hover:bg-black/5 hover:text-[#262626] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#262626]/30"
          >
            <X className="size-4" />
          </button>
        )}
      </header>

      <div ref={listRef} className="scroll-thin min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5" aria-live="polite">
        {empty ? (
          <div className="flex flex-col gap-3">
            <p className="text-[13px] leading-relaxed text-ink-2">
              {ASSISTANT_NAME}가 일정 조회·등록, 미완료 일정 이월, 세부 메모 기록을 대화로 처리합니다.
              {voice.supported && " 마이크로 말해도 됩니다."}
            </p>
            <div className={cn("grid gap-2", screen ? "grid-cols-1" : "grid-cols-1 xl:grid-cols-2")}>
              {QUICK_PROMPTS.map((p) => (
                <QuickPrompt key={p} label={p} onClick={() => submit(p)} disabled={pending} />
              ))}
            </div>
          </div>
        ) : (
          <ul className="flex flex-col gap-3">
            {messages.map((m, i) => (
              <li key={i} className={cn("flex", m.role === "user" ? "justify-end" : "justify-start")}>
                <div
                  className={cn(
                    "max-w-[85%] whitespace-pre-wrap break-keep rounded-md px-3 py-2 text-[13px] leading-relaxed [overflow-wrap:anywhere]",
                    m.role === "user"
                      ? "bg-[#262626] text-white"
                      : m.error
                        ? "border border-[#c4271d]/20 bg-[#c4271d]/[0.06] text-[#a8231a]"
                        : "border border-black/[0.06] bg-[#f6f6f6] text-[#262626]",
                  )}
                >
                  {m.role === "assistant" ? plain(m.content) : m.content}
                </div>
              </li>
            ))}
            {pendingDelete && !pending && (
              <li className="flex justify-start">
                <DeleteConfirmCard target={pendingDelete} onConfirm={() => void confirmDelete()} onCancel={cancelDelete} />
              </li>
            )}
            {pending && (
              <li className="flex justify-start">
                <div className="inline-flex items-center gap-2 rounded-md border border-black/[0.06] bg-[#f6f6f6] px-3 py-2 text-[13px] text-ink-2">
                  <Loader2 className="size-3.5 animate-spin" />
                  처리 중
                </div>
              </li>
            )}
          </ul>
        )}
      </div>

      {!empty && (
        <div className="scroll-thin flex shrink-0 gap-2 overflow-x-auto border-t border-black/5 px-4 py-2 sm:px-5">
          {QUICK_PROMPTS.map((p) => (
            <QuickPrompt key={p} label={p} onClick={() => submit(p)} disabled={pending} compact />
          ))}
        </div>
      )}

      <form
        onSubmit={onSubmit}
        className={cn(
          "flex shrink-0 items-end gap-2 border-t border-black/5 px-4 py-3 sm:px-5",
        )}
      >
        <label htmlFor={`assistant-input-${variant}`} className="sr-only">
          메시지
        </label>
        <textarea
          id={`assistant-input-${variant}`}
          ref={inputRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onInputKeyDown}
          rows={1}
          maxLength={4000}
          placeholder={voice.listening ? "듣는 중" : "일정 추가·조회를 입력하세요"}
          className="max-h-32 min-h-10 flex-1 resize-none rounded-md border border-black/10 bg-white px-3 py-2 text-base text-[#262626] outline-none transition-[border-color,box-shadow] [field-sizing:content] placeholder:text-ink-2/70 focus:border-[#262626]/40 focus:ring-2 focus:ring-[#262626]/10 md:text-[13px] md:leading-6"
        />
        {voice.supported && (
          <button
            type="button"
            onClick={() => {
              if (!voice.listening) baseRef.current = input.trim();
              voice.toggle();
            }}
            aria-label={voice.listening ? "음성 입력 중지" : "음성으로 입력"}
            aria-pressed={voice.listening}
            className={cn(
              "flex size-10 shrink-0 items-center justify-center rounded-md border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#262626]/30",
              voice.listening
                ? "border-[#c4271d]/30 bg-[#c4271d]/[0.08] text-[#c4271d]"
                : "border-black/10 bg-white text-ink-2 hover:text-[#262626]",
            )}
          >
            {voice.listening ? <Square className="size-3.5 fill-current" /> : <Mic className="size-4" />}
          </button>
        )}
        <button
          type="submit"
          disabled={pending || !input.trim()}
          aria-label="보내기"
          className="flex size-10 shrink-0 items-center justify-center rounded-md bg-[#262626] text-white transition-[background-color,transform] hover:bg-black active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#262626]/40 focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-30"
        >
          {pending ? <Loader2 className="size-4 animate-spin" /> : <ArrowUp className="size-4" />}
        </button>
      </form>
    </section>
  );
}

function QuickPrompt({
  label,
  onClick,
  disabled,
  compact,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  compact?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "rounded-md border border-black/10 bg-white text-[#262626] transition-colors hover:border-[#262626]/30 hover:bg-[#f6f6f6]",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#262626]/30 disabled:pointer-events-none disabled:opacity-40",
        compact ? "h-8 shrink-0 whitespace-nowrap px-3 text-xs" : "min-h-11 px-3 py-2.5 text-left text-[13px]",
      )}
    >
      {label}
    </button>
  );
}

/** O.E. Buddy 삭제 확인 — 사용자가 직접 '삭제'를 눌러야 서버가 지움 (모델은 스스로 삭제할 수 없음) */
function DeleteConfirmCard({ target, onConfirm, onCancel }: { target: PendingDelete; onConfirm: () => void; onCancel: () => void }) {
  const shown = target.todos.slice(0, 8);
  const rest = target.todos.length - shown.length;
  return (
    <div
      role="group"
      aria-labelledby="assistant-delete-title"
      className="w-full max-w-[85%] rounded-md border border-[#ff3b30]/20 bg-[#ff3b30]/[0.04] px-3 py-3 text-[13px] text-[#262626]"
    >
      <p id="assistant-delete-title" className="flex items-center gap-1.5 font-semibold">
        <Trash2 className="size-3.5 text-[#d70015]" aria-hidden />
        {target.todos.length}건을 삭제할까요?
      </p>
      <ul className="mt-2 flex flex-col gap-1 text-xs text-ink-2">
        {shown.map((t) => (
          <li key={t.id} className="truncate">
            <span className="tabular-nums">
              {t.date}
              {t.start_time ? ` ${t.start_time}` : ""}
            </span>{" "}
            <span className="text-[#262626]">{t.title}</span>
          </li>
        ))}
        {rest > 0 && <li>외 {rest}건</li>}
      </ul>
      <p className="mt-2 text-xs text-ink-2">세부 메모·하위 작업도 함께 지워지며 되돌릴 수 없습니다.</p>
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="h-9 flex-1 rounded-md border border-black/10 bg-white px-3 text-xs font-medium text-[#262626] transition-colors hover:bg-[#f6f6f6] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#262626]/30"
        >
          취소
        </button>
        <button
          type="button"
          onClick={onConfirm}
          className="h-9 flex-1 rounded-md bg-[#d70015] px-3 text-xs font-semibold text-white transition-colors hover:bg-[#b80012] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#d70015]/40 focus-visible:ring-offset-2"
        >
          삭제
        </button>
      </div>
    </div>
  );
}
