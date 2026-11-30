#!/usr/bin/env node
/**
 * TickTick CSV 백업 → Supabase todos / todo_details 일괄 마이그레이션 (1회성 도구)
 *
 *   node scripts/migrate-ticktick.mjs <backup.csv>                 # dry-run: 변환 리포트만 (DB 쓰기 없음)
 *   node scripts/migrate-ticktick.mjs <backup.csv> --out preview.json
 *   node scripts/migrate-ticktick.mjs <backup.csv> --apply         # 실제 삽입
 *
 * --apply 에 필요한 환경변수 (.env.local, 커밋 금지):
 *   NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, MIGRATE_USER_EMAIL
 *
 * 안전장치
 *  - 대상 계정의 user_categories에 '개인' 1차 태그가 없으면 중단 (개인 항목이 미분류로 숨지 않도록)
 *  - 이미 DB에 있는 (제목, 날짜, 시작시각) 조합은 건너뜀 → 다시 실행해도 중복 삽입 없음
 *  - id를 미리 만들어 todos → todo_details 순서로 넣고, 메모 삽입 실패 시 해당 묶음의 todos를 되돌림
 *  - 삽입 후 DB에서 다시 세어 기대 건수와 비교
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

// ───────────────────────────── 설정 ─────────────────────────────
const TZ_OFFSET_MIN = 9 * 60; // 백업 전체가 Asia/Seoul
const CHUNK = 200;
const MAX_TAGS = 4;

/** TickTick 목록 이름(이모지 제거·소문자) → 원본 구분. 목록에 없으면 제외 */
const LIST_KIND = {
  업무할일: "work_task",
  업무일정: "work_event",
  개인할일: "personal_task",
  개인일정: "personal_event",
  routine: "routine",
};

/**
 * 2차 맥락 태그 규칙. 위에서부터 처음 맞는 규칙 하나를 붙인다 (검사 대상: 제목 + TickTick 원본 태그).
 * 업무할일·업무일정이 같은 체계를 쓰도록 하나로 둔다.
 */
const WORK_RULES = [
  ["팀 회의", /주간회의|팀\s?회의/],
  ["이사회/공시", /이사회|주주총회|주총|공시|평가보상|평보위|의사록|해외법인관리운영위/],
  ["리스크/컴플라이언스", /리스크|컴플라이언스|윤리|내부회계|감사|보안|개인정보|도용/],
  ["계약/법무", /계약|법무|법률|법인 선임|규정|특허|지식재산|IP\s?위원회|등기|용역|위임장/i],
  ["근태/복지", /예방접종|연차|반차|휴가/],
  // 외부 인사(회계법인·임원 등)와의 회식은 사내행사가 아니라 네트워킹
  ["식사/네트워킹", /(회식|송년회).*(회계사|회계법인|삼정|전무|상무)|(회계사|회계법인|삼정|전무|상무).*(회식|송년회)/],
  ["사내행사", /송년회|송별회|환영회|쫑파티|창립기념|백숙데이|청모|워크샵|워크숍|회식/],
  ["식사/네트워킹", /석식|저녁|점심|중식|식사|티타임|만나는|방문/],
  ["예산/재무", /매출|예산|환율|회계|결산|세무|법인카드|비용|현금|정산|실적|자금|수익|원가|영업이익|재무/],
  ["경영기획", /경영계획|경영설명회|사업계획|전략|신규사업|신사업|성과|kpi|해외법인|직책자|NEXT|기업검토|기업평가|AI\s?Native|IBC|전시|인사제도|인사설명회|CEO|대표이사/i],
  ["홍보", /홍보|뉴스레터|송년사|신년사|인사말/],
  ["교육", /교육|lms|학습|설명회/i],
  ["팀 회의", /회의|미팅|미팀|면담|리뷰/],
  ["문서/보고", /보고|자료|작성|품의|상신|문서|메일|송부|초안|정리/],
];
const WORK_FALLBACK = "업무지원";

const PERSONAL_RULES = [
  ["경조사", /생일|결혼식|청첩장|돌잔치|집들이|경조사|화환|송별/],
  ["건강", /병원|치과|교정|검진|이비인후과|안과|소아과|예방접종|한약|양압기|상비약|운동|런닝|러닝|가민런|RUN|위고비|건강/],
  ["여행", /여행|서울랜드|캠핑|숙소|호텔|체크인|항공|e-SIM|이심|출국|짐싸기|챙기기|시티투어|벚꽃|봉은사|동묘|유니버셜|KTX|놀러/i],
  // 가족·아이 일정 (실명 대신 일반 키워드: 아이 수업·학교 행사, '○○네' 가족 모임)
  ["가정", /아들|딸|엄마|아빠|가족|처남|할머니|학부모|우리데이|발레|키즈카페|운동회|방과후|학원|승급심사|콩쿨|그림잔치|상담|편지|친구들|[가-힣]+네(?=[\s_가랑이]|$)/],
  ["자기계발", /재경관리사|재무회계|전산세무|전산회계|경영정보시각화|공부|인강|강의|듀오링고|말해보카|영어|이력서|신문|뉴스레터|일기쓰기|영어일기|계획|일정 점검|원서접수|챕터|수강|독서|자기계발|한자/],
  ["모임", /쫑파티|모임|먹으러|점심|석식|안부|미팅|체험/],
  ["취미", /블로그|브런치|글쓰기|소설|에세이|웹소설|전자책|댄스|롱보드|클래식|만화|관람|굿즈|팝업|래플|토이스토리|피규어|콘텐츠|앱|개발|프로젝트|아카데미|원데이|박람회/],
  ["가정", /청소|장보기|김장|주말농장|텃밭|가계부|연말정산|자동차|리콜|한샘|당근|반품|민방위|크리스마스|연휴|구매|주문|출력|택배/],
];
const PERSONAL_FALLBACK = "생활";

/** TickTick 원본 태그 정리 */
const TAG_RENAME = { 루틴: "routine" };
const DROP_IF_OTHERS = new Set(["기타등등"]);

// ───────────────────────────── CSV ─────────────────────────────
/** RFC4180 파서 (따옴표 안 줄바꿈·"" 이스케이프 지원) */
function parseCSV(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function readBackup(file) {
  const text = readFileSync(file, "utf8").replace(/^﻿/, "");
  const start = text.indexOf('"Folder Name"');
  if (start < 0) throw new Error('TickTick 백업 헤더("Folder Name")를 찾을 수 없습니다.');
  const [header, ...body] = parseCSV(text.slice(start));
  return body
    .filter((r) => r.length > 1)
    .map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ""])));
}

// ───────────────────────────── 변환 ─────────────────────────────
const pad = (n) => String(n).padStart(2, "0");

/** "2026-11-29T15:00:00+0000" → KST { date, time, ms } */
function toKST(stamp) {
  if (!stamp) return null;
  const ms = Date.parse(stamp.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  if (Number.isNaN(ms)) return null;
  const d = new Date(ms + TZ_OFFSET_MIN * 60_000);
  return {
    date: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`,
    time: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`,
    ms,
  };
}

const weekdayOf = (iso) => ["SU", "MO", "TU", "WE", "TH", "FR", "SA"][new Date(`${iso}T00:00:00Z`).getUTCDay()];

/**
 * RRULE → 앱 repeat ('none'|'daily'|'weekdays'|'weekly'|'monthly').
 * 앱으로 표현할 수 없거나 이미 끝난 반복은 'none' + 메모에 원래 규칙을 남긴다.
 */
function mapRepeat(rule, date, completed) {
  if (!rule) return { repeat: "none" };
  const p = Object.fromEntries(rule.split(";").map((kv) => kv.split("=")));
  const interval = Number(p.INTERVAL ?? 1);
  const note = `TickTick 반복 규칙: ${rule}`;
  const until = p.UNTIL ? `${p.UNTIL.slice(0, 4)}-${p.UNTIL.slice(4, 6)}-${p.UNTIL.slice(6, 8)}` : null;
  // 앱에는 반복 종료일이 없어, 끝난 반복을 그대로 넣으면 무한 반복이 된다 → 단건
  if (completed) return { repeat: "none", note: `${note} (종료된 반복)` };
  if (until) return { repeat: "none", note: `${note} (종료일 ${until} — 앱에 종료일이 없어 단건으로 이전)` };
  if (interval !== 1 || p.TT_WORKDAY || p.BYSETPOS) return { repeat: "none", note: `${note} (앱 미지원 — 단건으로 이전)` };

  if (p.FREQ === "DAILY") return { repeat: "daily" };
  if (p.FREQ === "WEEKLY") {
    const days = (p.BYDAY ?? weekdayOf(date)).split(",").sort().join(",");
    if (days === "FR,MO,TH,TU,WE") return { repeat: "weekdays" };
    if (days === weekdayOf(date)) return { repeat: "weekly" };
  }
  if (p.FREQ === "MONTHLY" && !p.BYDAY && Number(p.BYMONTHDAY ?? date.slice(8)) === Number(date.slice(8))) {
    return { repeat: "monthly" };
  }
  return { repeat: "none", note: `${note} (앱 미지원 — 단건으로 이전)` };
}

/** 줄바꿈 통일(TickTick은 \r 단독도 씀) + 마크다운 이스케이프(\( \_ 등) 제거 */
const cleanContent = (s) => s.replace(/\r\n?/g, "\n").replace(/\\([\\()_*[\]#.!-])/g, "$1").trim();

function splitTags(raw) {
  const tags = raw
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => TAG_RENAME[t] ?? t);
  return tags.length > 1 ? tags.filter((t) => !DROP_IF_OTHERS.has(t)) : tags;
}

function classify(rules, fallback, text) {
  for (const [tag, re] of rules) if (re.test(text)) return { tag, rule: re.source };
  return { tag: fallback, rule: "fallback" };
}

function listKind(name) {
  const key = name.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
  return LIST_KIND[key] ?? null;
}

function convert(rows) {
  const byTaskId = new Map(rows.map((r) => [r.taskId, r]));
  const repeatedTitles = new Set(rows.filter((r) => r.Repeat).map((r) => normTitle(r.Title)));
  const out = [];
  const skipped = [];

  for (const r of rows) {
    const kind = listKind(r["List Name"]);
    if (!kind) {
      skipped.push({ reason: `목록 제외 (${r["List Name"]})`, title: r.Title });
      continue;
    }
    if (r.Status === "-1") {
      skipped.push({ reason: "포기(Abandoned) 상태", title: r.Title });
      continue;
    }

    const title = r.Title.replace(/\s+/g, " ").trim().slice(0, 300);
    const start = toKST(r["Start Date"]) ?? toKST(r["Due Date"]);
    const due = toKST(r["Due Date"]);
    const day = start ?? toKST(r["Completed Time"]) ?? toKST(r["Created Time"]);
    const completed = r.Status === "2";
    const memo = [];

    // 날짜·시간 (KST)
    const allDay = !start || r["Is All Day"] === "true" || (r["Is All Day"] === "" && start.time === "00:00");
    const date = day.date;
    let start_time = null;
    let end_time = null;
    if (!allDay) {
      start_time = start.time;
      if (due && due.ms > start.ms) {
        if (due.date === start.date) end_time = due.time;
        else memo.push(`기간: ${start.date} ${start.time} ~ ${due.date} ${due.time}`);
      }
    } else if (start && due && due.date > start.date) {
      memo.push(`기간: ${start.date} ~ ${due.date}`);
    }
    if (!start) memo.push("TickTick에 날짜가 없어 완료일(없으면 생성일)로 배치");

    // 1·2차 태그
    const isWork = kind === "work_task" || kind === "work_event";
    const category = isWork ? "업무" : "개인";
    const orig = splitTags(r.Tags);
    const text = `${title} ${orig.join(" ")}`;
    const ctx = isWork ? classify(WORK_RULES, WORK_FALLBACK, text) : classify(PERSONAL_RULES, PERSONAL_FALLBACK, text);
    // '계약/법무' 같은 맥락은 태그 하나씩으로 나눠 저장 (계약, 법무)
    const head = [...(kind === "routine" ? ["routine"] : []), ...ctx.tag.split("/")];
    const tags = [...new Set([...head, ...orig])].slice(0, MAX_TAGS + 1);

    // 반복
    const rep = mapRepeat(r.Repeat, date, completed);
    if (rep.note) memo.push(rep.note);

    // 상위 할 일 (TickTick 하위 작업은 날짜·완료 여부가 따로 있어 독립 항목으로 이전)
    if (r.parentId && byTaskId.has(r.parentId)) memo.push(`상위 할 일: ${byTaskId.get(r.parentId).Title.trim()}`);

    // 본문 / 체크리스트 항목(▪ ▫) → 하위 작업
    const subtasks = [];
    let content = cleanContent(r.Content);
    if (r.Kind === "CHECKLIST") {
      const lines = content.split("\n");
      for (const l of lines) {
        const s = l.trim();
        if (/^[▪▫]/.test(s)) subtasks.push({ id: randomUUID(), text: s.replace(/^[▪▫]\s*/, ""), done: completed });
      }
      content = lines.filter((l) => !/^[▪▫]/.test(l.trim())).join("\n").trim();
    }
    if (content) memo.unshift(content);

    const created = toKST(r["Created Time"]);
    out.push({
      // 반복에서 생긴 항목(자기 자신 또는 같은 제목의 다른 행에 반복 규칙이 있음)은 미래 중복 검사에서 제외
      source: { taskId: r.taskId, list: r["List Name"], kind, context: ctx.tag, rule: ctx.rule, priority: r.Priority, recurring: Boolean(r.Repeat) || repeatedTitles.has(normTitle(title)) },
      todo: {
        id: randomUUID(),
        title,
        category,
        date,
        start_time,
        end_time,
        tags,
        repeat: rep.repeat,
        completed_dates: completed ? [date] : [],
        ...(created ? { created_at: new Date(created.ms).toISOString() } : {}),
      },
      detail: memo.length || subtasks.length ? { memo: memo.join("\n\n"), subtasks } : null,
    });
  }
  return { out, skipped };
}

// ───────────────────────────── 리포트 ─────────────────────────────
const KIND_LABEL = { work_task: "업무할일", work_event: "업무일정", personal_task: "개인할일", personal_event: "개인일정", routine: "routine" };

function report(rows, { out, skipped }) {
  const count = (arr, key) =>
    Object.entries(arr.reduce((m, x) => ((m[key(x)] = (m[key(x)] ?? 0) + 1), m), {})).sort((a, b) => b[1] - a[1]);
  const block = (label, entries) => console.log(`\n  ${label}\n${entries.map(([k, n]) => `    ${String(n).padStart(5)}  ${k}`).join("\n")}`);

  console.log("\n══════════ TickTick → ordinaryextraordinary 변환 리포트 ══════════");
  console.log(`  원본 행 ${rows.length}  →  변환 ${out.length}  /  제외 ${skipped.length}`);
  block("제외 사유", count(skipped, (s) => s.reason));
  block("원본 구분", count(out, (x) => KIND_LABEL[x.source.kind]));
  block("1차 태그", count(out, (x) => x.todo.category));
  for (const k of Object.keys(KIND_LABEL)) {
    const part = out.filter((x) => x.source.kind === k);
    if (part.length) block(`2차 맥락 태그 — ${KIND_LABEL[k]}`, count(part, (x) => x.source.context));
  }
  block("반복", count(out, (x) => x.todo.repeat));
  const done = out.filter((x) => x.todo.completed_dates.length).length;
  console.log(`\n  완료 ${done} / 미완료 ${out.length - done}`);
  console.log(`  시간 지정 ${out.filter((x) => x.todo.start_time).length} (종료시각 ${out.filter((x) => x.todo.end_time).length}) / 종일 ${out.filter((x) => !x.todo.start_time).length}`);
  console.log(`  메모 ${out.filter((x) => x.detail?.memo).length}건 / 체크리스트 ${out.filter((x) => x.detail?.subtasks.length).length}건`);
  const dates = out.map((x) => x.todo.date).sort();
  console.log(`  날짜 범위 ${dates[0]} ~ ${dates.at(-1)}`);
  const future = out.filter((x) => x.todo.date >= FUTURE_FROM);
  const fmt = (arr) => arr.map((x) => `\n    - ${x.todo.date} ${x.todo.title}`).join("");
  console.log(`\n  ${FUTURE_FROM.slice(0, 4)}년 이후 ${future.length}건`);
  console.log(`   반복에서 생긴 항목 — 그대로 삽입:${fmt(future.filter((x) => x.source.recurring))}`);
  console.log(`   단건 일정 — --apply 시 앱에 같은 제목이 있으면 제외:${fmt(future.filter((x) => !x.source.recurring))}`);
}

// ───────────────────────────── 삽입 ─────────────────────────────
function loadEnv(file) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

async function findUser(db, email) {
  for (let page = 1; page < 100; page++) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw error;
    const u = data.users.find((x) => x.email?.toLowerCase() === email.toLowerCase());
    if (u) return u;
    if (data.users.length < 1000) return null;
  }
  return null;
}

async function fetchAll(query) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await query().range(from, from + 999);
    if (error) throw error;
    rows.push(...data);
    if (data.length < 1000) return rows;
  }
}

const keyOf = (t) => `${t.title}\u0000${t.date}\u0000${(t.start_time ?? "").slice(0, 5)}`;
/** 공백·대소문자 차이를 무시한 제목 비교용 */
const normTitle = (s) => s.replace(/\s+/g, "").toLowerCase();
/** 이 날짜 이후 단건 일정은 제목 기준으로 앱 기존 일정과 중복 검사 */
const FUTURE_FROM = "2027-01-01";

async function apply(items) {
  const { createClient } = await import("@supabase/supabase-js");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const email = process.env.MIGRATE_USER_EMAIL;
  if (!url || !key || !email) throw new Error("NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, MIGRATE_USER_EMAIL이 필요합니다.");
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

  const user = await findUser(db, email);
  if (!user) throw new Error("MIGRATE_USER_EMAIL에 해당하는 사용자를 찾지 못했습니다.");
  const userId = user.id;

  const { data: cat, error: catErr } = await db.from("user_categories").select("labels").eq("user_id", userId).maybeSingle();
  if (catErr) throw catErr;
  const labels = cat?.labels ?? [];
  if (!labels.includes("개인")) {
    throw new Error(`1차 태그에 '개인'이 없습니다 (현재: ${labels.join(", ") || "기본값"}). 앱 태그 설정에서 먼저 바꿔 주세요.`);
  }

  // 기존 데이터와 중복 제거 (같은 키가 DB에 n개 있으면 n개까지 건너뜀)
  const existing = await fetchAll(() => db.from("todos").select("title, date, start_time").eq("user_id", userId).order("id"));
  const seen = new Map();
  for (const t of existing) seen.set(keyOf(t), (seen.get(keyOf(t)) ?? 0) + 1);
  // FUTURE_FROM 이후 단건 일정: 앱에 시간·날짜를 달리 넣었을 수 있어 제목만 같아도 이미 있는 것으로 본다
  const futureTitles = new Set(existing.filter((t) => t.date >= FUTURE_FROM).map((t) => normTitle(t.title)));
  const todo = [];
  let dup = 0;
  const futureDup = [];
  for (const it of items) {
    const k = keyOf(it.todo);
    if (seen.get(k) > 0) {
      seen.set(k, seen.get(k) - 1);
      dup++;
    } else if (it.todo.date >= FUTURE_FROM && !it.source.recurring && futureTitles.has(normTitle(it.todo.title))) {
      futureDup.push(`${it.todo.date} ${it.todo.title}`);
    } else todo.push(it);
  }
  console.log(`\n  대상 계정 기존 todos ${existing.length}건 / 이미 있어 건너뜀 ${dup}건 / 새로 넣을 항목 ${todo.length}건`);
  console.log(`  ${FUTURE_FROM.slice(0, 4)}년 이후 단건 일정 중 앱에 이미 있어 제외 ${futureDup.length}건${futureDup.length ? `\n    - ${futureDup.join("\n    - ")}` : ""}`);

  let inserted = 0;
  let details = 0;
  const failed = [];
  for (let i = 0; i < todo.length; i += CHUNK) {
    const part = todo.slice(i, i + CHUNK);
    const { error } = await db.from("todos").insert(part.map((x) => ({ ...x.todo, user_id: userId })));
    if (error) {
      failed.push({ chunk: i / CHUNK, error: error.message });
      continue;
    }
    const det = part.filter((x) => x.detail).map((x) => ({ todo_id: x.todo.id, user_id: userId, ...x.detail }));
    if (det.length) {
      const { error: dErr } = await db.from("todo_details").insert(det);
      if (dErr) {
        await db.from("todos").delete().in("id", part.map((x) => x.todo.id));
        failed.push({ chunk: i / CHUNK, error: `todo_details: ${dErr.message}` });
        continue;
      }
    }
    inserted += part.length;
    details += det.length;
    process.stdout.write(`\r  삽입 ${inserted}/${todo.length}`);
  }
  console.log("");

  // 검증: 넣은 id를 DB에서 다시 센다
  const ids = todo.map((x) => x.todo.id);
  let found = 0;
  let foundDetails = 0;
  for (let i = 0; i < ids.length; i += 200) {
    const slice = ids.slice(i, i + 200);
    const { count, error: e1 } = await db.from("todos").select("id", { count: "exact", head: true }).in("id", slice);
    const { count: dc, error: e2 } = await db.from("todo_details").select("todo_id", { count: "exact", head: true }).in("todo_id", slice);
    if (e1 || e2) throw e1 ?? e2;
    found += count ?? 0;
    foundDetails += dc ?? 0;
  }
  const { count: after } = await db.from("todos").select("id", { count: "exact", head: true }).eq("user_id", userId);
  console.log("\n══════════ 삽입 결과 ══════════");
  console.log(`  todos        삽입 ${inserted} / DB 확인 ${found}`);
  console.log(`  todo_details 삽입 ${details} / DB 확인 ${foundDetails}`);
  console.log(`  계정 전체 todos ${existing.length} → ${after}`);
  if (failed.length) console.log("  실패 묶음:", failed);
  if (failed.length || found !== inserted || foundDetails !== details) process.exitCode = 1;
}

// ───────────────────────────── main ─────────────────────────────
const args = process.argv.slice(2);
const outIdx = args.indexOf("--out");
const file = args.find((a, i) => !a.startsWith("--") && (outIdx < 0 || i !== outIdx + 1));
if (!file) {
  console.error("사용법: node scripts/migrate-ticktick.mjs <TickTick-backup.csv> [--apply] [--out preview.json]");
  process.exit(1);
}
const rows = readBackup(file);
const result = convert(rows);
report(rows, result);
if (outIdx >= 0) {
  writeFileSync(args[outIdx + 1], JSON.stringify(result, null, 2));
  console.log(`  미리보기 저장: ${args[outIdx + 1]}`);
}
if (args.includes("--apply")) {
  loadEnv(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".env.local"));
  await apply(result.out);
} else {
  console.log("\n  dry-run 입니다 (DB 쓰기 없음). 실제 삽입은 --apply 를 붙여 실행하세요.");
}
