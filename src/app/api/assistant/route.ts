import { createHmac, timingSafeEqual } from "node:crypto";
import { ApiError, GoogleGenAI, type Content, type GenerateContentResponse, type Part } from "@google/genai";
import { createClient as createSupabaseClient, type SupabaseClient } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import {
  DELETE_LIMIT,
  MUTATING_TOOLS,
  TOOL_DECLARATIONS,
  executeConfirmedDelete,
  runTool,
  type ToolContext,
} from "@/lib/assistant/tools";
import { createClient } from "@/lib/supabase/server";

/** 도구 호출 왕복이 여러 번 일어날 수 있어 기본보다 넉넉히 */
export const maxDuration = 60;

/**
 * 기본 모델. GEMINI_MODEL 환경변수로 바꿀 수 있음.
 * gemini-2.5-flash는 2026-11 지원 중단(deprecated)되어 신규 키에서는 404를 돌려주므로,
 * 404(모델 없음)면 FALLBACK_MODEL로 한 번 다시 시도함.
 */
const PRIMARY_MODEL = process.env.GEMINI_MODEL?.trim() || "gemini-2.5-flash";
const FALLBACK_MODEL = "gemini-3.5-flash-lite";
const TZ = "Asia/Seoul";
/** 한 요청에서 허용하는 모델↔도구 왕복 횟수 */
const MAX_TOOL_ROUNDS = 6;
const MAX_HISTORY = 20;
const MAX_MESSAGE_LEN = 4000;

/** 실패 단계 — 클라이언트가 어디서 실패했는지 표시하는 데 사용 */
type Stage = "config" | "auth" | "request" | "gemini" | "server";

type ChatMessage = { role: "user" | "assistant"; content: string };
type ActionLog = { tool: string; args: Record<string, unknown>; result: Record<string, unknown> };

const fail = (stage: Stage, message: string, status: number, extra?: Record<string, unknown>, headers?: HeadersInit) =>
  NextResponse.json({ error: message, stage, ...extra }, { status, headers });

// ───────────────────────────── 호출 횟수 제한 ─────────────────────────────

/**
 * 사용자별 호출 제한 (Gemini 비용·남용 방지). 서버 인스턴스 메모리 기준이라
 * 서버리스 인스턴스가 여러 개면 인스턴스마다 따로 센다(대략적 상한). 엄격한 전역 제한은 Upstash 등 외부 저장소 필요.
 */
const RATE_LIMITS = [
  { windowMs: 60_000, max: 10, label: "1분" },
  { windowMs: 24 * 60 * 60_000, max: 300, label: "하루" },
] as const;
const RATE_MAX_USERS = 5_000;
const hits = new Map<string, number[]>();

/** 허용되면 null, 초과면 다시 시도까지 남은 초 */
function rateLimit(userId: string, now = Date.now()): { retryAfter: number; label: string } | null {
  const longest = RATE_LIMITS[RATE_LIMITS.length - 1].windowMs;
  const list = (hits.get(userId) ?? []).filter((t) => now - t < longest);
  for (const { windowMs, max, label } of RATE_LIMITS) {
    const inWindow = list.filter((t) => now - t < windowMs);
    if (inWindow.length >= max) {
      hits.set(userId, list);
      return { retryAfter: Math.max(1, Math.ceil((inWindow[0] + windowMs - now) / 1000)), label };
    }
  }
  list.push(now);
  if (!hits.has(userId) && hits.size >= RATE_MAX_USERS) hits.delete(hits.keys().next().value!);
  hits.set(userId, list);
  return null;
}

// ───────────────────────────── 삭제 확인 토큰 ─────────────────────────────

/**
 * 삭제는 모델이 아니라 사용자가 화면의 확인 버튼을 눌렀을 때만 실행.
 * delete_todos 결과로 (사용자, 대상 id, 만료) 서명 토큰을 만들어 내려주고, 확인 요청에서 검증 후 삭제.
 * 서명 키는 서버 전용 비밀값(ASSISTANT_CONFIRM_SECRET, 없으면 GEMINI_API_KEY에서 파생)이라 클라이언트가 위조할 수 없음.
 */
const CONFIRM_TTL_MS = 10 * 60_000;
type PendingDelete = { token: string; todos: { id: string; title: string; date: string; start_time: string | null }[] };

const confirmKey = (apiKey: string) =>
  createHmac("sha256", process.env.ASSISTANT_CONFIRM_SECRET?.trim() || apiKey).update("oe-assistant-delete-confirm-v1").digest();

function signDelete(key: Buffer, userId: string, ids: string[], now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ u: userId, ids: [...ids].sort(), exp: now + CONFIRM_TTL_MS })).toString("base64url");
  const sig = createHmac("sha256", key).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

function verifyDelete(key: Buffer, userId: string, token: unknown): string[] | null {
  if (typeof token !== "string" || token.length > 8_000) return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const expected = createHmac("sha256", key).update(payload).digest();
  const given = Buffer.from(sig, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { u?: unknown; ids?: unknown; exp?: unknown };
    if (data.u !== userId || typeof data.exp !== "number" || data.exp < Date.now() || !Array.isArray(data.ids)) return null;
    const ids = data.ids.filter((v): v is string => typeof v === "string").slice(0, DELETE_LIMIT);
    return ids.length ? ids : null;
  } catch {
    return null;
  }
}

/** 이번 요청에서 모델이 확정한 삭제 대상 (여러 번 호출됐으면 마지막 것) */
function pendingDeleteOf(actions: ActionLog[], key: Buffer, userId: string): PendingDelete | undefined {
  const last = [...actions].reverse().find((a) => a.tool === "delete_todos" && a.result.needsConfirmation === true);
  const todos = (last?.result.todos ?? []) as PendingDelete["todos"];
  if (!todos.length) return undefined;
  return { token: signDelete(key, userId, todos.map((t) => t.id)), todos };
}

// ───────────────────────────── 날짜 (KST) ─────────────────────────────

function kstToday(): string {
  // en-CA 형식은 YYYY-MM-DD
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

/** YYYY-MM-DD에 n일 더하기 (시간대 영향 없도록 UTC 기준 계산) */
function shift(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];
const weekday = (iso: string) => WEEKDAYS[new Date(`${iso}T00:00:00Z`).getUTCDay()];

function systemPrompt(today: string): string {
  const dow = new Date(`${today}T00:00:00Z`).getUTCDay();
  const monday = shift(today, dow === 0 ? -6 : 1 - dow);
  const yesterday = shift(today, -1);
  const tomorrow = shift(today, 1);
  return [
    "너는 사용자의 업무 일지·일정 관리 앱 '세컨드 브레인'의 업무 버디 'O.E. Buddy'다. 자신을 소개할 때는 O.E. Buddy라고 한다.",
    `오늘은 ${today} (${weekday(today)}요일), 시간대는 한국 표준시(KST, Asia/Seoul)다.`,
    `참고 날짜: 어제 ${yesterday}(${weekday(yesterday)}), 내일 ${tomorrow}(${weekday(tomorrow)}), 이번 주 월요일 ${monday}, 1년 전 오늘 ${shift(today, -365)}.`,
    "",
    "규칙:",
    "- 답변은 간결하고 실무적인 한국어로 한다. 불필요한 인사·장황한 설명은 생략한다.",
    "- '내일', '다음 주 화요일' 같은 상대 날짜는 위 기준으로 YYYY-MM-DD로 바꿔 도구에 넘긴다. 시간은 24시간 HH:MM.",
    "",
    "할 수 있는 일 (앱 화면에서 가능한 일정 조작을 모두 직접 실행한다. '앱에서 직접 하세요'라고 미루지 않는다):",
    "- 조회·검색: search_todos (id·완료 여부·세부 메모 포함)",
    "- 등록: create_todos (날짜·시간·세부 메모까지 한 번에)",
    "- 수정: update_todos — 제목 변경, 날짜 이동(newDate), 시간 지정·변경(start_time/end_time), 시간 해제(clearTime → 시간 미지정 할 일), 완료 체크·해제(done), 1차 태그(category)·2차 태그(tags/addTags/removeTags), 반복 설정(repeat)",
    "- 미완료 일정 일괄 이월: carry_over_todos",
    "- 세부 메모: update_todo_memo — 이어 쓰기(append, 기본) / 전체 교체(replace) / 비우기(clear)",
    "- 삭제 요청: delete_todos (세부 메모·하위 작업 포함). 실제 삭제는 사용자가 화면의 '삭제' 확인 버튼을 눌러야 실행된다",
    "",
    "절대 규칙:",
    "- 사용자가 요청한 작업만 정확히 실행한다. 요청과 다른 대체 동작을 임의로 하지 않는다. 예: 삭제 요청에 날짜 이동·완료 처리, 시간 변경 요청에 날짜 변경, 메모 수정 요청에 일정 삭제 — 모두 금지. 요청대로 할 수 없으면 실행하지 말고 이유를 짧게 알린 뒤 사용자에게 묻는다.",
    "- 수정할 때는 사용자가 말한 속성만 넣는다. 말하지 않은 속성(시간·태그·날짜 등)은 건드리지 않는다.",
    "- 수정·삭제 대상은 id로 지정한다. id를 모르면 먼저 search_todos로 찾고, 후보가 여러 개라 특정되지 않으면 실행하지 말고 후보를 보여 묻는다.",
    "- 삭제 안전장치: delete_todos는 건수와 관계없이 아무것도 지우지 않고 확인 목록만 만든다(needsConfirmation). 결과를 받으면 삭제할 목록(날짜·시간·제목)을 나열하고 '아래 삭제 버튼을 누르면 삭제됩니다'라고 안내한다. '삭제했습니다'라고 말하지 않는다. 대상이 모호하면 delete_todos를 호출하지 말고 먼저 후보를 보여 묻는다.",
    "- 반복 일정의 완료 체크는 해당 날짜(occurrenceDate)에만 기록된다. 반복 일정을 삭제하면 모든 반복이 함께 사라지므로, 삭제 안내 때 '반복 일정 전체가 삭제된다'는 점을 함께 알린다.",
    "",
    "세부 메모 (세컨드 브레인의 유일한 기록 창구):",
    "- 업무 재료(참고 자료·진행 내용)와 회고·사용 도구·노하우를 모두 일정의 '세부 메모'에 기록하고 조회한다.",
    "  · '메모 남겨줘/추가해줘', '회고 남겨줘/정리해줘', '사용 도구 기록해줘' → update_todo_memo mode=append (기존 내용 아래에 추가).",
    "  · '메모 고쳐줘/덮어써줘/이걸로 바꿔줘' → mode=replace. '메모 지워줘/비워줘' → mode=clear.",
    "  · 회고는 '[회고 YYYY-MM-DD] 잘된 점·막힌 점·다음에 할 일', 사용 도구는 '사용 도구: A, B'처럼 머리말을 붙여 짧게 쓴다.",
    "  · 조회: search_todos 결과의 memo에 과거 업무 재료와 회고가 들어 있다. 유사 업무·작년 레퍼런스를 물으면 memo 내용을 근거로 핵심만 요약한다. legacy_retrospective·legacy_used_tools가 있으면 예전 기록이므로 함께 참고한다.",
    "  · 여러 일정의 회고를 한 번에 요청받으면 search_todos로 대상을 확인한 뒤 일정마다 update_todo_memo를 호출한다.",
    "- 저장 후에는 '세부 메모에 기록했습니다'처럼 위치를 밝히고, 어느 일정(날짜·제목)에 무엇을 했는지 한두 줄로 알린다.",
    "",
    "기타:",
    "- 일정 등록(create_todos) 시 1차·2차 태그는 사용자가 직접 말한 경우에만 넣는다. 추측해서 넣지 않는다(서버가 과거 이력으로 자동 지정). 결과의 tagSource가 exact/keyword면 '과거 이력 기준 태그 적용', default면 '기본 태그 적용'이라고 짧게 알린다.",
    "- 데이터는 추측하지 말고 도구로 확인한다. 도구 결과에 없는 일정은 만들어 말하지 않는다.",
    "- 도구가 후보 여러 개(needsChoice)나 오류를 돌려주면 사용자에게 짧게 확인을 요청한다.",
    "- 작업을 마치면 무엇을 했는지(건수, 날짜)를 한두 줄로 요약한다. 일정 목록은 날짜·시간·제목 위주로 짧게 나열한다.",
  ].join("\n");
}

// ───────────────────────────── 인증 ─────────────────────────────

type AuthResult = { ok: true; supabase: SupabaseClient; userId: string } | { ok: false; reason: string };

/**
 * 로그인 사용자 기준 Supabase 클라이언트.
 * Authorization: Bearer <access_token>을 먼저 쓰고, 없거나 만료됐으면 세션 쿠키로 인증 → RLS(auth.uid() = user_id) 통과.
 */
async function authenticate(request: NextRequest): Promise<AuthResult> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return { ok: false, reason: "Supabase 환경변수(NEXT_PUBLIC_SUPABASE_URL/ANON_KEY)가 없습니다." };

  const header = request.headers.get("authorization") ?? "";
  const token = /^bearer\s+/i.test(header) ? header.replace(/^bearer\s+/i, "").trim() : "";
  const reasons: string[] = [];

  if (token) {
    const supabase = createSupabaseClient(url, anonKey, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    const { data, error } = await supabase.auth.getUser(token);
    if (data.user) return { ok: true, supabase, userId: data.user.id };
    reasons.push(`Bearer 토큰 검증 실패: ${error?.message ?? "사용자 없음"}`);
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.getUser();
  if (data.user) return { ok: true, supabase, userId: data.user.id };
  reasons.push(`세션 쿠키 검증 실패: ${error?.message ?? "세션 없음"}`);

  return { ok: false, reason: reasons.join(" / ") };
}

// ───────────────────────────── 요청 파싱 ─────────────────────────────

function parseMessages(body: unknown): ChatMessage[] | null {
  const b = (body ?? {}) as { messages?: unknown; message?: unknown };
  const raw: unknown[] = Array.isArray(b.messages)
    ? b.messages
    : typeof b.message === "string"
      ? [{ role: "user", content: b.message }]
      : [];

  const messages = raw
    .map((m) => (m ?? {}) as Partial<ChatMessage>)
    .filter(
      (m): m is ChatMessage =>
        (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && !!m.content.trim(),
    )
    .slice(-MAX_HISTORY)
    .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_MESSAGE_LEN) }));

  // Gemini는 대화가 user 턴으로 시작해야 함 → 앞쪽 assistant 메시지 제거
  while (messages.length && messages[0].role !== "user") messages.shift();
  return messages.length && messages[messages.length - 1].role === "user" ? messages : null;
}

const hasChanges = (actions: ActionLog[]) => actions.some((a) => MUTATING_TOOLS.has(a.tool) && !a.result.error);

// ───────────────────────────── Gemini 오류 ─────────────────────────────

/** ApiError.message는 보통 응답 JSON 문자열 → 사람이 읽을 메시지만 추출 */
function geminiErrorDetail(e: unknown): { status: number | null; message: string } {
  const status = e instanceof ApiError ? e.status : null;
  const raw = e instanceof Error ? e.message : String(e);
  let message = raw;
  try {
    const parsed = JSON.parse(raw.slice(raw.indexOf("{"))) as { error?: { message?: string; status?: string } };
    if (parsed.error?.message) message = [parsed.error.status, parsed.error.message].filter(Boolean).join(": ");
  } catch {
    // JSON이 아니면 원문 사용
  }
  return { status, message: message.slice(0, 600) };
}

const isModelNotFound = (e: unknown) => e instanceof ApiError && e.status === 404;

// ───────────────────────────── 핸들러 ─────────────────────────────

/**
 * POST /api/assistant
 * body: { messages: [{ role: "user" | "assistant", content: string }] }  (또는 { message: string })
 * 성공: { reply: string, actions: [{ tool, args, result }], changed: boolean, model: string }
 *   changed가 true면 일정 데이터가 바뀐 것이므로 클라이언트에서 목록을 다시 불러오면 됨.
 * 실패: { error: 상세 메시지, stage: "config" | "auth" | "request" | "gemini" | "server", ... }
 */
export async function POST(request: NextRequest) {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return fail("config", "GEMINI_API_KEY 환경변수가 설정되지 않았습니다. 배포 환경변수를 확인해 주세요.", 500);

  let auth: AuthResult;
  try {
    auth = await authenticate(request);
  } catch (e) {
    console.error("[assistant] auth failed", e);
    return fail("auth", `인증 처리 중 오류: ${e instanceof Error ? e.message : String(e)}`, 500);
  }
  if (!auth.ok) {
    console.warn("[assistant] unauthorized:", auth.reason);
    return fail("auth", `로그인이 필요합니다. (${auth.reason})`, 401);
  }

  const limited = rateLimit(auth.userId);
  if (limited) {
    return fail(
      "request",
      `${limited.label} 호출 한도를 넘었습니다. ${limited.retryAfter}초 후 다시 시도해 주세요.`,
      429,
      undefined,
      { "Retry-After": String(limited.retryAfter) },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return fail("request", "요청 본문(JSON)이 올바르지 않습니다.", 400);
  }

  const today = kstToday();
  const ctx: ToolContext = { supabase: auth.supabase, userId: auth.userId, today };
  const signKey = confirmKey(apiKey);

  // 사용자가 화면의 '삭제' 확인 버튼을 누른 요청 → 모델을 거치지 않고 서명된 대상만 삭제
  const confirmToken = (body as { confirmDelete?: unknown } | null)?.confirmDelete;
  if (confirmToken !== undefined) {
    const ids = verifyDelete(signKey, auth.userId, confirmToken);
    if (!ids) return fail("request", "삭제 확인이 만료되었거나 올바르지 않습니다. 다시 요청해 주세요.", 400);
    const result = await executeConfirmedDelete(ids, ctx);
    const actions: ActionLog[] = [{ tool: "delete_todos", args: { todoIds: ids }, result }];
    if (result.error) {
      return fail("server", `삭제하지 못했습니다: ${String(result.error)}`, 500, { actions, changed: false });
    }
    const done = (result.todos ?? []) as PendingDelete["todos"];
    const lines = done.map((t) => `• ${t.date}${t.start_time ? ` ${t.start_time}` : ""} ${t.title}`);
    return NextResponse.json({ reply: [`${done.length}건을 삭제했습니다.`, ...lines].join("\n"), actions, changed: true, model: null });
  }

  const messages = parseMessages(body);
  if (!messages) return fail("request", "messages 마지막 항목은 사용자 메시지여야 합니다.", 400);

  const ai = new GoogleGenAI({ apiKey });
  let model = PRIMARY_MODEL;

  const contents: Content[] = messages.map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }],
  }));
  const actions: ActionLog[] = [];

  /** 모델 호출. 기본 모델이 404(지원 중단·접근 불가)면 대체 모델로 한 번 재시도 */
  const generate = async (): Promise<GenerateContentResponse> => {
    const call = (m: string) =>
      ai.models.generateContent({
        model: m,
        contents,
        // temperature 등 샘플링 파라미터는 Gemini 3 이후 무시·거부되므로 보내지 않음
        config: {
          systemInstruction: systemPrompt(today),
          tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
        },
      });
    try {
      return await call(model);
    } catch (e) {
      if (!isModelNotFound(e) || model === FALLBACK_MODEL) throw e;
      console.warn(`[assistant] model ${model} unavailable (404) → retry with ${FALLBACK_MODEL}`, geminiErrorDetail(e).message);
      model = FALLBACK_MODEL;
      return await call(model);
    }
  };

  try {
    for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
      const res = await generate();

      const calls = res.functionCalls ?? [];
      if (!calls.length || round === MAX_TOOL_ROUNDS) {
        const blocked = res.promptFeedback?.blockReason;
        const finish = res.candidates?.[0]?.finishReason;
        const reply =
          res.text?.trim() ||
          (calls.length
            ? "요청이 복잡해 처리를 마치지 못했습니다. 나눠서 다시 요청해 주세요."
            : blocked
              ? `응답이 차단되었습니다. (${blocked})`
              : `응답을 생성하지 못했습니다.${finish ? ` (${finish})` : ""}`);
        const pendingDelete = pendingDeleteOf(actions, signKey, auth.userId);
        return NextResponse.json({ reply, actions, changed: hasChanges(actions), model, ...(pendingDelete ? { pendingDelete } : {}) });
      }

      // 모델의 함수 호출 턴을 그대로 기록 (thought signature 보존 — Gemini 3 이후 필수)
      contents.push(res.candidates?.[0]?.content ?? { role: "model", parts: calls.map((fc) => ({ functionCall: fc })) });

      // 등록 → 회고처럼 앞 결과에 의존할 수 있어 순서대로 실행
      const responses: Part[] = [];
      for (const fc of calls) {
        const name = fc.name ?? "";
        const args = (fc.args ?? {}) as Record<string, unknown>;
        const result = await runTool(name, args, ctx);
        actions.push({ tool: name, args, result });
        responses.push({ functionResponse: { id: fc.id, name, response: result } });
      }
      contents.push({ role: "user", parts: responses });
    }
  } catch (e) {
    const { status, message } = geminiErrorDetail(e);
    console.error(`[assistant] gemini request failed (model=${model}, status=${status ?? "-"})`, e instanceof Error ? e.stack : e);
    const hint =
      status === 400 && /api key/i.test(message)
        ? " — GEMINI_API_KEY가 올바른지 확인해 주세요."
        : status === 403
          ? " — API 키 권한 또는 프로젝트 설정을 확인해 주세요."
          : status === 404
            ? " — 모델을 사용할 수 없습니다. GEMINI_MODEL 환경변수로 다른 모델을 지정해 보세요."
            : status === 429
              ? " — 호출 한도를 초과했습니다. 잠시 후 다시 시도해 주세요."
              : "";
    // 모델 응답 실패와 DB 오류(도구 결과)를 구분해 표시
    const toolErrors = actions.filter((a) => a.result.error).map((a) => `${a.tool}: ${String(a.result.error)}`);
    const isGemini = e instanceof ApiError;
    return fail(
      isGemini ? "gemini" : "server",
      `${isGemini ? "Gemini 호출 실패" : "서버 처리 오류"}${status ? ` (${status})` : ""} [${model}]: ${message}${hint}`,
      502,
      { actions, changed: hasChanges(actions), model, toolErrors },
    );
  }

  return fail("server", "응답을 생성하지 못했습니다.", 500);
}
