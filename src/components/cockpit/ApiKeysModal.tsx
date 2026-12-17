"use client";

import { useEffect, useState } from "react";
import { Check, CircleAlert, Copy, KeyRound, Loader2, Plus, Trash2, X } from "lucide-react";
import { GlassButton, GlassInput } from "@/components/ui/Glass";
import { useApiKeys, type ApiKeyView } from "@/store/apiKeys";

/** /api/keys 호출. 실패하면 사용자에게 보여줄 문구로 throw */
async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { cache: "no-store", ...init });
  } catch {
    throw new Error("네트워크에 연결할 수 없습니다.");
  }
  // 세션이 만료되면 proxy가 /login으로 보냄
  if (res.redirected) throw new Error("로그인 세션이 만료되었습니다. 새로고침 후 다시 시도해 주세요.");
  const body = (await res.json().catch(() => null)) as { data?: T; error?: { message: string } } | null;
  if (!res.ok || !body) throw new Error(body?.error?.message ?? `요청을 처리하지 못했습니다. (${res.status})`);
  return body.data as T;
}

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const day = (iso: string) => new Date(iso).toLocaleDateString("ko-KR", { year: "numeric", month: "numeric", day: "numeric" });

/** 외부 연동용 API 키 발급 · 복사(최초 1회) · 폐기 */
export function ApiKeysModal() {
  const setOpen = useApiKeys((s) => s.setModalOpen);
  const [keys, setKeys] = useState<ApiKeyView[] | null>(null);
  const [name, setName] = useState("");
  const [issued, setIssued] = useState<{ id: string; key: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    call<ApiKeyView[]>("/api/keys").then(
      (data) => !cancelled && setKeys(data),
      (e) => !cancelled && setMessage(messageOf(e)),
    );
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setOpen]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setMessage(null);
    try {
      await action();
    } catch (e) {
      setMessage(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  function issue(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || busy) return;
    void run(async () => {
      const { key, ...view } = await call<ApiKeyView & { key: string }>("/api/keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      setIssued({ id: view.id, key });
      setCopied(false);
      setKeys((prev) => [view, ...(prev ?? [])]);
      setName("");
    });
  }

  const revoke = (id: string) =>
    run(async () => {
      await call(`/api/keys/${id}`, { method: "DELETE" });
      setKeys((prev) => prev?.filter((k) => k.id !== id) ?? null);
      setConfirmId(null);
      if (issued?.id === id) setIssued(null);
    });

  async function copy() {
    if (!issued) return;
    try {
      await navigator.clipboard.writeText(issued.key);
      setCopied(true);
    } catch {
      setMessage("자동으로 복사하지 못했습니다. 키를 직접 선택해 복사해 주세요.");
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/15 backdrop-blur-sm print:hidden"
      // 발급한 키를 아직 복사하지 않았으면 바깥 클릭으로 실수로 닫히지 않게
      onMouseDown={(e) => e.target === e.currentTarget && (!issued || copied) && setOpen(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="api-keys-title"
        className="max-h-[90dvh] w-[min(520px,calc(100vw-24px))] overflow-y-auto rounded-lg border border-white/40 bg-white/85 p-4 shadow-2xl backdrop-blur-2xl sm:p-6 scroll-thin"
      >
        <div className="mb-5 flex items-center gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-md bg-black/5">
            <KeyRound className="size-5 text-ink-2" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 id="api-keys-title" className="text-[17px] font-semibold">
              API 연동
            </h2>
            <p className="break-keep text-xs text-ink-2">
              키를 가진 서비스는 내 일정과 메모를 읽고 수정할 수 있습니다.{" "}
              <a href="/api/v1/openapi.json" target="_blank" rel="noreferrer" className="text-[#0062cc] underline underline-offset-2">
                API 문서
              </a>
            </p>
          </div>
          <button onClick={() => setOpen(false)} className="rounded-md p-1 text-ink-2 hover:bg-black/5" aria-label="닫기">
            <X className="size-5" />
          </button>
        </div>

        {issued && (
          <div role="status" className="mb-4 rounded-md border border-black/10 bg-white p-3 sm:p-4">
            <p className="mb-2 break-keep text-sm font-medium">새 키를 복사해 두세요. 이 창을 닫으면 다시 볼 수 없습니다.</p>
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 select-all break-all rounded-md bg-black/5 px-3 py-2 font-mono text-xs">{issued.key}</code>
              <GlassButton variant="primary" onClick={() => void copy()} className="h-9 shrink-0">
                {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
                {copied ? "복사됨" : "복사"}
              </GlassButton>
            </div>
          </div>
        )}

        <form onSubmit={issue} className="flex items-end gap-2">
          <label className="block min-w-0 flex-1">
            <span className="mb-1 block text-xs font-medium text-ink-2">키 이름</span>
            <GlassInput
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="예: 업무 비서"
              maxLength={60}
              autoComplete="off"
              className="h-9 w-full"
              autoFocus
            />
          </label>
          <GlassButton type="submit" variant="primary" disabled={!name.trim() || busy} className="h-9 shrink-0 px-4">
            {busy ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
            키 발급
          </GlassButton>
        </form>

        {message && (
          <p role="alert" className="mt-3 flex items-start gap-2 rounded-md bg-[#ff3b30]/[0.08] px-3 py-2 text-xs text-[#c4271d]">
            <CircleAlert className="size-4 shrink-0" />
            <span className="break-keep">{message}</span>
          </p>
        )}

        <h3 className="mb-2 mt-6 text-sm font-semibold">사용 중인 키</h3>
        {!keys?.length ? (
          <p className="rounded-md bg-black/[0.03] px-3 py-4 text-center text-xs text-ink-2">
            {keys ? "아직 발급한 키가 없습니다." : message ? "목록을 불러오지 못했습니다." : "불러오는 중"}
          </p>
        ) : (
          <ul className="space-y-2">
            {keys.map((k) => (
              <li key={k.id} className="flex min-h-14 items-center gap-2 rounded-md border border-black/5 bg-white/60 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{k.name}</div>
                  <div className="truncate text-xs text-ink-2">
                    <span className="font-mono">{k.masked_key}</span>
                    {` · ${day(k.created_at)} 발급 · ${k.last_used_at ? `${day(k.last_used_at)} 사용` : "사용 전"}`}
                  </div>
                </div>
                {confirmId === k.id ? (
                  <div className="flex shrink-0 items-center">
                    <GlassButton onClick={() => setConfirmId(null)} className="px-2">
                      취소
                    </GlassButton>
                    <GlassButton onClick={() => void revoke(k.id)} disabled={busy} className="px-2 text-[#c4271d] hover:bg-[#ff3b30]/10 hover:text-[#c4271d]">
                      폐기하기
                    </GlassButton>
                  </div>
                ) : (
                  <GlassButton onClick={() => setConfirmId(k.id)} className="shrink-0 px-2" aria-label={`${k.name} 키 폐기`} title="폐기">
                    <Trash2 className="size-4" />
                  </GlassButton>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
