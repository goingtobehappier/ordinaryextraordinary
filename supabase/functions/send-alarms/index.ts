// 타임테이블 백그라운드 알림 발송 (Supabase Edge Function · Deno)
//
// 매분 Supabase Cron(pg_cron → pg_net)이 호출 → 각 기기의 시간대 기준으로
//   - 시작 5분 전: 제목 "✨ [업무명]", 본문 "⏰ 14:00 – 15:00 · 5분 후 시작" + "🏷️ 미팅 · #태그"
//   - 시작 시각  : 제목 "⏰ [업무명]", 본문 "⏰ 14:00 – 15:00 · 지금 시작" + "🏷️ 미팅 · #태그"
//   (브랜드 문구 없이 이모지 + 일정 제목만. 앱 안 알림 lib/alarm.ts formatAlarm과 같은 형식)
//   - 매일 10:00 · 14:00: 오늘 미완료 + 시간 미지정 할 일 리마인드
//       제목 "📌 [리마인드] 오늘 챙겨야 할 일 N건", 본문 "할 일1, 할 일2 외 N건" (0건이면 발송 안 함)
// 을 Web Push로 보냄. 서비스 워커(public/sw.js)가 받아 OS 알림으로 표시 → 탭을 닫아도 도착.
//
// 필요한 시크릿 (supabase secrets set ...):
//   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT(mailto:주소), ALARM_CRON_SECRET
// SUPABASE_URL · SUPABASE_SERVICE_ROLE_KEY는 Supabase가 자동 제공.
// 배포: supabase functions deploy send-alarms --no-verify-jwt   (x-cron-secret 헤더로 인증)

import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";
import { isHoliday, isWeekendOrHoliday } from "../_shared/holidays.ts";

/** 앱(TaskReminders)과 같은 기준 */
const LEAD_MIN = 5;
const START_GRACE_MIN = 2;
const LOG_KEEP_DAYS = 3;

/** 시간 미지정 할 일 리마인드 시각 (기기 시간대 기준 = 한국 기기는 KST) */
const DIGEST_SLOTS = [10 * 60, 14 * 60];
/** Cron이 몇 분 밀려도 놓치지 않도록 허용하는 지연 (발송 기록으로 1회만) */
const DIGEST_GRACE_MIN = 10;
/** 본문에 이름을 보여 줄 최대 개수 (나머지는 "외 N건") */
const DIGEST_NAMES = 2;

/** 알림 시각 요소 (public/icons) */
const ICON = "/icons/icon-192.png"; // 브랜드 로고
const BADGE = "/icons/badge-96.png"; // 상태바 미니 아이콘 (흰색 실루엣 · 투명 배경)
const VIBRATE = [100, 50, 100, 50, 200];
/** 기본 태그는 알림에서 생략 */
const DEFAULT_TAG = "기타업무";

type Repeat = "none" | "daily" | "weekdays" | "weekly" | "monthly" | "quarterly" | "yearly";
type Todo = {
  id: string;
  user_id: string;
  title: string;
  category: string;
  tags: string[];
  date: string;
  /** 기간 업무 종료일 (019). null = 하루짜리 */
  end_date: string | null;
  start_time: string | null;
  end_time: string | null;
  repeat: Repeat;
  completed_dates: string[];
  /** '이번 일정만 변경'으로 분리된 회차 (018) */
  skipped_dates: string[];
  /** 기간 업무의 날짜별 시간 (020). 키가 없는 날짜는 start_time·end_time */
  date_time_overrides: Record<string, { start_time: string | null; end_time: string | null }>;
  /** 종일 일정 (022) */
  is_all_day: boolean;
};
type Sub = { endpoint: string; user_id: string; p256dh: string; auth: string; tz: string };
type Alarm = {
  userId: string;
  tz: string;
  key: string;
  title: string;
  body: string;
  tag: string;
  phase: "pre" | "start" | "digest";
};

const env = (k: string) => {
  const v = Deno.env.get(k);
  if (!v) throw new Error(`missing env ${k}`);
  return v;
};

// ───────────── 날짜 (app의 lib/date.ts와 같은 규칙, 시간대 영향 없도록 UTC 연산) ─────────────
const REPEATS: Repeat[] = ["none", "daily", "weekdays", "weekly", "monthly", "quarterly", "yearly"];
const utc = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};
const weekdayIndex = (iso: string) => (utc(iso).getUTCDay() + 6) % 7;
/** 다음 날 (UTC 자정 기준 날짜 연산이라 시간대 밀림 없음) */
const nextDay = (iso: string) => {
  const d = utc(iso);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

/** 매월·분기·매년: 시작일 기준 step개월마다 같은 일자 (없는 날짜는 말일) */
function occursEveryMonths(anchor: string, iso: string, step: number): boolean {
  const a = utc(anchor);
  const d = utc(iso);
  const diff = (d.getUTCFullYear() - a.getUTCFullYear()) * 12 + (d.getUTCMonth() - a.getUTCMonth());
  if (diff < 0 || diff % step !== 0) return false;
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  return d.getUTCDate() === Math.min(a.getUTCDate(), lastDay);
}

/** 완료 여부: 하루짜리 단일 업무는 원래 날짜, 기간 업무·반복 일정은 그 날짜(날짜별 개별 완료) */
function isDone(t: Todo, iso: string): boolean {
  const multiDay = t.repeat === "none" && !!t.end_date && t.end_date > t.date;
  return t.completed_dates.includes(t.repeat === "none" && !multiDay ? t.date : iso);
}

/** 영업일(토·일 + 공휴일·대체공휴일 제외) 기준으로만 생성·노출·알림하는 업무 일정 (1차 태그 고정 슬롯 '업무') */
const WORK_CATEGORY = "업무";
const isWeekend = (iso: string) => weekdayIndex(iso) >= 5;
/** 휴무일이 이어질 수 있는 최대 일수 (설·추석 연휴, 사용자 지정 장기 휴가 + 주말 여유) */
const MAX_OFF_RUN = 45;
/** 사용자 지정 휴일: 이 2차 태그가 붙은 종일 일정의 날짜에는 업무 일정 알림을 보내지 않음 (앱 lib/date.ts OFF_DAY_TAG) */
const OFF_DAY_TAG = "휴일";
const isOffDayMarker = (t: Todo) => t.is_all_day && t.tags.includes(OFF_DAY_TAG);
/** 요청마다 새로 채우는 사용자별 '휴일' 종일 일정과 날짜별 판별 캐시 */
let offDayMarkers = new Map<string, Todo[]>();
const userOffCache = new Map<string, boolean>();
function isUserOffDay(userId: string, iso: string): boolean {
  const list = offDayMarkers.get(userId);
  if (!list?.length) return false;
  const key = `${userId}|${iso}`;
  let v = userOffCache.get(key);
  if (v === undefined) {
    v = list.some((m) => occursOn(m, iso));
    userOffCache.set(key, v);
  }
  return v;
}
const addDaysUtc = (iso: string, n: number) => {
  const d = utc(iso);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

function occursOn(t: Todo, iso: string): boolean {
  if (iso < t.date) return false;
  // '휴일' 표시 일정 자체는 업무 규칙을 받지 않음 (순환 방지)
  const work = t.category === WORK_CATEGORY && !isOffDayMarker(t);
  /** 업무 일정이 쉬는 날: 토·일, 공휴일·대체공휴일, 사용자 지정 '휴일' */
  const nonWorking = (d: string) => isWeekendOrHoliday(d) || isUserOffDay(t.user_id, d);
  if (t.repeat === "none") {
    // 업무 기간 일정은 중간 휴무일(주말·공휴일) 제외 (사용자가 고른 시작일·종료일은 그대로)
    const end = t.end_date && t.end_date > t.date ? t.end_date : t.date;
    if (iso > end) return false;
    return !work || iso === t.date || iso === end || !nonWorking(iso);
  }
  if (t.skipped_dates.includes(iso)) return false;
  if (work && (t.repeat === "monthly" || t.repeat === "quarterly" || t.repeat === "yearly")) {
    // 휴무일에 걸린 회차는 다음 영업일로
    if (iso === t.date) return true;
    if (nonWorking(iso)) return false;
    const step = t.repeat === "quarterly" ? 3 : t.repeat === "yearly" ? 12 : 1;
    const hit = (d: string) => d > t.date && occursEveryMonths(t.date, d, step);
    if (hit(iso)) return true;
    for (let d = addDaysUtc(iso, -1), i = 0; i < MAX_OFF_RUN && nonWorking(d); d = addDaysUtc(d, -1), i++) {
      if (hit(d)) return true;
    }
    return false;
  }
  if (t.repeat === "daily") return !work || iso === t.date || !nonWorking(iso);
  if (work && t.repeat === "weekly" && iso !== t.date && !isWeekend(t.date) && (isHoliday(iso) || isUserOffDay(t.user_id, iso))) {
    return false;
  }
  // 평일 반복: 앱과 같이 휴무일 제외 (시작일은 그대로)
  if (t.repeat === "weekdays") return iso === t.date || !isWeekendOrHoliday(iso);
  if (t.repeat === "weekly") return weekdayIndex(iso) === weekdayIndex(t.date);
  if (t.repeat === "quarterly") return occursEveryMonths(t.date, iso, 3);
  if (t.repeat === "yearly") return occursEveryMonths(t.date, iso, 12);
  return occursEveryMonths(t.date, iso, 1);
}

const toMin = (t: string | null) => {
  if (!t) return null;
  const [h, m] = t.split(":").map(Number);
  return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null;
};
const hhmm = (t: string | null) => (t ? t.slice(0, 5) : "");
/** 저장값 23:59 → 24:00 표기 */
const endLabel = (t: string | null) => ((toMin(t) ?? 0) >= 23 * 60 + 59 ? "24:00" : hhmm(t));

/** 시간대별 현재 날짜(YYYY-MM-DD)와 분 */
function localNow(tz: string, now: Date): { date: string; min: number } {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(now);
  } catch {
    return localNow("Asia/Seoul", now);
  }
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, min: Number(get("hour")) * 60 + Number(get("minute")) };
}

function normalize(r: Record<string, unknown>): Todo {
  const row = r as Partial<Todo> & { due_date?: string | null; created_at?: string };
  return {
    id: String(row.id),
    user_id: String(row.user_id),
    title: row.title ?? "",
    category: typeof row.category === "string" ? row.category : "",
    tags: Array.isArray(row.tags) ? row.tags.filter((t): t is string => typeof t === "string") : [],
    date: String(row.date ?? row.due_date ?? row.created_at ?? "").slice(0, 10),
    end_date: typeof row.end_date === "string" && row.repeat === "none" ? row.end_date.slice(0, 10) : null,
    start_time: row.start_time ?? null,
    end_time: row.end_time ?? null,
    repeat: REPEATS.includes(row.repeat as Repeat) ? (row.repeat as Repeat) : "none",
    completed_dates: Array.isArray(row.completed_dates) ? row.completed_dates : [],
    skipped_dates: Array.isArray(row.skipped_dates) ? row.skipped_dates : [],
    date_time_overrides:
      row.date_time_overrides && typeof row.date_time_overrides === "object" && !Array.isArray(row.date_time_overrides)
        ? row.date_time_overrides
        : {},
    is_all_day: row.is_all_day === true,
  };
}

/** 그 날짜에 적용되는 시간 (기간 업무의 날짜별 시간 우선) */
function timedOn(t: Todo, iso: string): Todo {
  const o = t.repeat === "none" && t.end_date && t.end_date > t.date ? t.date_time_overrides[iso] : undefined;
  if (!o || typeof o !== "object") return t;
  const start = typeof o.start_time === "string" && o.start_time ? o.start_time : null;
  return { ...t, start_time: start, end_time: start && typeof o.end_time === "string" && o.end_time ? o.end_time : null };
}

/** 알림 문구: 제목 = 이모지 + 일정 제목 / 본문 = ⏰ 시간 · 상태 + 🏷️ 카테고리 · #태그 */
function formatAlarm(t: Todo, phase: "pre" | "start", minutesLeft: number) {
  const time = `${hhmm(t.start_time)}${t.end_time ? ` – ${endLabel(t.end_time)}` : ""}`;
  const status = phase === "start" ? "지금 시작" : `${minutesLeft}분 후 시작`;
  const tags = t.tags.filter((tag) => tag !== DEFAULT_TAG).map((tag) => `#${tag}`);
  const meta = [t.category, ...tags].filter(Boolean).join(" · ");
  return {
    title: `${phase === "start" ? "⏰" : "✨"} ${t.title}`,
    body: `⏰ ${time} · ${status}${meta ? `\n🏷️ ${meta}` : ""}`,
  };
}

/** 시간 미지정 리마인드 문구: "📌 [리마인드] 오늘 챙겨야 할 일 N건" / "할 일1, 할 일2 외 N건" */
function formatDigest(items: Todo[]) {
  const names = items.slice(0, DIGEST_NAMES).map((t) => t.title).join(", ");
  const rest = items.length - DIGEST_NAMES;
  return {
    title: `📌 [리마인드] 오늘 챙겨야 할 일 ${items.length}건`,
    body: rest > 0 ? `${names} 외 ${rest}건` : names,
  };
}

/** 지금이 리마인드 시각(허용 지연 포함)이면 그 슬롯(분), 아니면 null */
const digestSlot = (min: number) => DIGEST_SLOTS.find((s) => min >= s && min < s + DIGEST_GRACE_MIN) ?? null;

Deno.serve(async (req) => {
  if (req.headers.get("x-cron-secret") !== env("ALARM_CRON_SECRET")) {
    return new Response("unauthorized", { status: 401 });
  }
  const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
  webpush.setVapidDetails(env("VAPID_SUBJECT"), env("VAPID_PUBLIC_KEY"), env("VAPID_PRIVATE_KEY"));

  const now = new Date();
  // 오래된 발송 기록 정리
  await db.from("push_alarm_log").delete().lt("sent_at", new Date(now.getTime() - LOG_KEEP_DAYS * 86_400_000).toISOString());

  const { data: subRows, error: subErr } = await db.from("push_subscriptions").select("endpoint,user_id,p256dh,auth,tz");
  if (subErr) return Response.json({ error: subErr.message }, { status: 500 });
  const subs = (subRows ?? []) as Sub[];
  if (!subs.length) return Response.json({ sent: 0 });

  // 사용자·시간대 그룹 (같은 시간대 기기 여러 대 → 알림 1건을 모두에게)
  const groups = new Map<string, { userId: string; tz: string; subs: Sub[] }>();
  for (const s of subs) {
    const g = groups.get(`${s.user_id}|${s.tz}`) ?? { userId: s.user_id, tz: s.tz, subs: [] };
    g.subs.push(s);
    groups.set(`${s.user_id}|${s.tz}`, g);
  }

  const userIds = [...new Set(subs.map((s) => s.user_id))];
  const todays = [...groups.values()].map((g) => localNow(g.tz, now).date).sort();
  // 리마인드 시각에만 시간 미지정 할 일까지 조회 (그 외에는 시간 지정 일정만 → 매분 조회량 최소화)
  const anyDigest = [...groups.values()].some((g) => digestSlot(localNow(g.tz, now).min) !== null);
  let todoQuery = db.from("todos").select("*").in("user_id", userIds);
  // 기간 업무는 기본 시간이 없어도 날짜별 시간이 있을 수 있으므로 함께 조회
  if (!anyDigest) todoQuery = todoQuery.or("start_time.not.is.null,end_date.not.is.null");
  const { data: todoRows, error: todoErr } = await todoQuery
    // 자정 직후(00:00~00:04) 일정의 '5분 전' 알림을 전날 밤에 보내려면 내일 일정도 필요
    .lte("date", nextDay(todays[todays.length - 1]))
    .or(`repeat.neq.none,date.gte.${todays[0]},end_date.gte.${todays[0]}`);
  if (todoErr) return Response.json({ error: todoErr.message }, { status: 500 });
  const todos = (todoRows ?? []).map(normalize);

  // 사용자 지정 '휴일' 종일 일정 (시간이 없어 위 조회에서 빠질 수 있으므로 따로). 매월 회차를 다음 영업일로 미루는
  // 판별이 앞쪽 연속 휴무일을 거슬러 보므로 그만큼 이전 기간까지
  const offFrom = addDaysUtc(todays[0], -MAX_OFF_RUN - 1);
  const { data: offRows, error: offErr } = await db
    .from("todos")
    .select("*")
    .in("user_id", userIds)
    .eq("is_all_day", true)
    .contains("tags", [OFF_DAY_TAG])
    .lte("date", nextDay(todays[todays.length - 1]))
    .or(`repeat.neq.none,date.gte.${offFrom},end_date.gte.${offFrom}`);
  // 휴일 조회 실패(022 미적용 등)는 알림 자체를 막지 않음: 주말·공휴일 규칙만으로 계속
  if (offErr) console.warn("off-day markers:", offErr.message);
  offDayMarkers = new Map();
  userOffCache.clear();
  for (const m of (offRows ?? []).map(normalize)) {
    offDayMarkers.set(m.user_id, [...(offDayMarkers.get(m.user_id) ?? []), m]);
  }

  // '휴일'을 켠 종일 일정(all_day_events.is_off_day, 023). 기간(date ~ end_date)의 매일이 휴일
  const { data: evRows, error: evErr } = await db
    .from("all_day_events")
    .select("id,user_id,title,date,end_date")
    .in("user_id", userIds)
    .eq("is_off_day", true)
    .lte("date", nextDay(todays[todays.length - 1]))
    .or(`end_date.gte.${offFrom},and(end_date.is.null,date.gte.${offFrom})`);
  // 023 미적용 등으로 실패해도 알림은 계속 (주말·공휴일·휴일 태그 규칙만으로)
  if (evErr) console.warn("off-day all_day_events:", evErr.message);
  for (const e of (evRows ?? []) as { id: string; user_id: string; title: string; date: string; end_date: string | null }[]) {
    const m = normalize({ ...e, category: "", tags: [OFF_DAY_TAG], repeat: "none", is_all_day: true });
    offDayMarkers.set(m.user_id, [...(offDayMarkers.get(m.user_id) ?? []), m]);
  }

  // 지금 울려야 할 알림
  const due: Alarm[] = [];
  for (const g of groups.values()) {
    const { date, min } = localNow(g.tz, now);

    // 10:00 · 14:00 리마인드: 오늘 해당 + 미완료 + 시간 미지정 (0건이면 발송 안 함)
    const slot = digestSlot(min);
    if (slot !== null) {
      const unscheduled = todos.filter(
        (t) => t.user_id === g.userId && occursOn(t, date) && !timedOn(t, date).start_time && !isDone(t, date),
      );
      if (unscheduled.length) {
        // 날짜·슬롯·시간대별 1회 (발송 기록으로 Cron 중복 호출·지연 허용 구간에도 한 번만)
        const key = `digest|${date}|${slot}|${g.tz}`;
        due.push({ userId: g.userId, tz: g.tz, key, tag: key, phase: "digest", ...formatDigest(unscheduled) });
      }
    }

    // 오늘 일정 + (23:55 이후면) 내일 00:00~00:04 시작 일정의 미리 알림. 내일 일정은 시작 분에 +1440
    const days: { day: string; offset: number }[] = [{ day: date, offset: 0 }];
    if (min >= 24 * 60 - LEAD_MIN) days.push({ day: nextDay(date), offset: 24 * 60 });
    for (const { day, offset } of days) {
      for (const raw of todos) {
        if (raw.user_id !== g.userId || !occursOn(raw, day) || isDone(raw, day)) continue;
        const t = timedOn(raw, day);
        const startMin = toMin(t.start_time);
        if (startMin === null) continue; // 시간 미지정은 위 리마인드에서 처리
        const start = startMin + offset;
        const phase = min >= start && min <= start + START_GRACE_MIN ? "start" : min >= start - LEAD_MIN && min < start ? "pre" : null;
        if (!phase) continue;
        // 태그는 앱과 같게 → 앱이 열려 있어 먼저 띄웠어도 같은 알림이 교체될 뿐 중복 팝업 없음
        const base = `${t.id}|${day}|${hhmm(t.start_time)}`;
        due.push({
          userId: g.userId,
          tz: g.tz,
          // 발송 기록 키에 시간대 포함: 시간대가 다른 기기도 각자 현지 시각에 받도록 (같은 시간대 기기끼리는 1회)
          key: `${base}|${phase}|${g.tz}`,
          tag: `${base}|${phase}`,
          phase,
          ...formatAlarm(t, phase, start - min),
        });
        // 늦게 감지된 정각 알림이면 미리 알림은 건너뜀
        if (phase === "start") {
          await db
            .from("push_alarm_log")
            .upsert({ user_id: g.userId, alarm_key: `${base}|pre|${g.tz}` }, { onConflict: "user_id,alarm_key", ignoreDuplicates: true });
        }
      }
    }
  }
  if (!due.length) return Response.json({ sent: 0 });

  // 발송 기록을 먼저 남겨(on conflict do nothing) 새로 들어간 것만 발송 → Cron 중복 호출에도 1회만
  const { data: claimed, error: logErr } = await db
    .from("push_alarm_log")
    .upsert(
      due.map((a) => ({ user_id: a.userId, alarm_key: a.key })),
      { onConflict: "user_id,alarm_key", ignoreDuplicates: true },
    )
    .select("user_id,alarm_key");
  if (logErr) return Response.json({ error: logErr.message }, { status: 500 });
  const fresh = new Set((claimed ?? []).map((r) => `${r.user_id}|${r.alarm_key}`));

  let sent = 0;
  const gone: string[] = [];
  const jobs: Promise<void>[] = [];
  for (const a of due) {
    if (!fresh.has(`${a.userId}|${a.key}`)) continue;
    const payload = JSON.stringify({
      title: a.title,
      body: a.body,
      tag: a.tag,
      url: "/",
      phase: a.phase,
      icon: ICON,
      badge: BADGE,
      vibrate: VIBRATE,
    });
    for (const s of groups.get(`${a.userId}|${a.tz}`)!.subs) {
      jobs.push(
        webpush
          .sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, {
            TTL: a.phase === "digest" ? 1800 : a.phase === "start" ? 600 : 300,
            urgency: "high",
            topic: a.tag.replace(/[^A-Za-z0-9_-]/g, "").slice(-32),
          })
          .then(() => {
            sent++;
          })
          .catch((e: { statusCode?: number; body?: string }) => {
            // 만료·해지된 구독은 정리
            if (e.statusCode === 404 || e.statusCode === 410) gone.push(s.endpoint);
            else console.error("push failed", e.statusCode, e.body);
          }),
      );
    }
  }
  await Promise.all(jobs);
  if (gone.length) await db.from("push_subscriptions").delete().in("endpoint", gone);

  return Response.json({ sent, expired: gone.length });
});
