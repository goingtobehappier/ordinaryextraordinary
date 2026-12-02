#!/usr/bin/env node
// 백그라운드 알림(send-alarms) 1회 설정 스크립트
//
// 사용법 (프로젝트 루트):
//   npx supabase login                                  ← 처음 한 번 (브라우저 로그인)
//   node scripts/setup-push.mjs --email you@example.com  ← VAPID 연락 이메일
//
// 하는 일
//   1) VAPID 키 · Cron 시크릿 생성 → .env.push.local 에 보관 (gitignore 대상, 다시 실행하면 재사용)
//   2) .env.local 에 NEXT_PUBLIC_VAPID_PUBLIC_KEY 추가/갱신
//   3) Supabase Edge Function 시크릿 등록 + send-alarms 배포
//   4) SQL Editor에 붙여 넣을 .env.push-setup.sql 생성 (011 마이그레이션 + Vault 시크릿)
//   옵션: --skip-deploy (1·2·4만)

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const p = (f) => resolve(root, f);
const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const skipDeploy = args.includes("--skip-deploy");

function readEnv(file) {
  if (!existsSync(file)) return {};
  const out = {};
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return out;
}

function upsertEnv(file, key, value) {
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  const re = new RegExp(`^${key}=.*$`, "m");
  const next = re.test(text)
    ? text.replace(re, `${key}=${value}`)
    : `${text}${text && !text.endsWith("\n") ? "\n" : ""}${key}=${value}\n`;
  writeFileSync(file, next);
}

function run(cmd, cmdArgs, { capture = false } = {}) {
  const r = spawnSync(cmd, cmdArgs, {
    cwd: root,
    shell: process.platform === "win32",
    stdio: capture ? ["inherit", "pipe", "inherit"] : "inherit",
    encoding: "utf8",
  });
  if (r.status !== 0) {
    console.error(`\n✗ 실패: ${cmd} ${cmdArgs[0]} ${cmdArgs[1] ?? ""}`);
    process.exit(r.status ?? 1);
  }
  return r.stdout;
}

// ── 0. 프로젝트 정보
const local = readEnv(p(".env.local"));
const url = local.NEXT_PUBLIC_SUPABASE_URL;
const ref = url?.match(/^https:\/\/([^.]+)\.supabase\.co/)?.[1];
if (!ref) {
  console.error("✗ .env.local 의 NEXT_PUBLIC_SUPABASE_URL 에서 project-ref를 찾지 못했습니다.");
  process.exit(1);
}

// ── 1. 키 · 시크릿 (있으면 재사용: 키가 바뀌면 기존 기기 구독이 모두 무효가 됨)
const secretsFile = p(".env.push.local");
const saved = readEnv(secretsFile);
const email = arg("--email") ?? saved.VAPID_SUBJECT?.replace(/^mailto:/, "");
if (!email && !skipDeploy) {
  console.error("✗ --email <연락 이메일> 이 필요합니다 (푸시 서버가 VAPID subject로 요구).");
  process.exit(1);
}

let { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, ALARM_CRON_SECRET } = saved;
if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) {
  console.log("• VAPID 키 생성 중…");
  const out = run("npx", ["--yes", "web-push@3.6.7", "generate-vapid-keys", "--json"], { capture: true });
  const keys = JSON.parse(out.slice(out.indexOf("{")));
  VAPID_PUBLIC_KEY = keys.publicKey;
  VAPID_PRIVATE_KEY = keys.privateKey;
}
ALARM_CRON_SECRET ||= randomBytes(32).toString("hex");
const VAPID_SUBJECT = email ? `mailto:${email}` : saved.VAPID_SUBJECT ?? "";

writeFileSync(
  secretsFile,
  [
    "# send-alarms 시크릿 (커밋 금지 · scripts/setup-push.mjs 가 생성)",
    `VAPID_PUBLIC_KEY=${VAPID_PUBLIC_KEY}`,
    `VAPID_PRIVATE_KEY=${VAPID_PRIVATE_KEY}`,
    `VAPID_SUBJECT=${VAPID_SUBJECT}`,
    `ALARM_CRON_SECRET=${ALARM_CRON_SECRET}`,
    "",
  ].join("\n"),
);
console.log("✓ .env.push.local 저장");

// ── 2. 웹앱 환경 변수
upsertEnv(p(".env.local"), "NEXT_PUBLIC_VAPID_PUBLIC_KEY", VAPID_PUBLIC_KEY);
console.log("✓ .env.local 에 NEXT_PUBLIC_VAPID_PUBLIC_KEY 반영");

// ── 3. Edge Function 시크릿 + 배포
if (!skipDeploy) {
  console.log(`• Supabase(${ref}) 시크릿 등록…`);
  run("npx", [
    "--yes", "supabase", "secrets", "set", "--project-ref", ref, "--yes",
    `VAPID_PUBLIC_KEY=${VAPID_PUBLIC_KEY}`,
    `VAPID_PRIVATE_KEY=${VAPID_PRIVATE_KEY}`,
    `VAPID_SUBJECT=${VAPID_SUBJECT}`,
    `ALARM_CRON_SECRET=${ALARM_CRON_SECRET}`,
  ]);
  console.log("• send-alarms 배포…");
  run("npx", ["--yes", "supabase", "functions", "deploy", "send-alarms", "--project-ref", ref, "--no-verify-jwt", "--use-api", "--yes"]);
  console.log("✓ Edge Function 배포 완료");
}

// ── 4. SQL Editor용 파일 (여러 번 실행해도 안전)
const q = (s) => `'${s.replace(/'/g, "''")}'`;
const vaultSql = `
-- ───────────── Vault 시크릿 (있으면 갱신, 없으면 생성) ─────────────
do $$
declare v_id uuid;
begin
  select id into v_id from vault.secrets where name = 'project_url';
  if v_id is null then perform vault.create_secret(${q(`https://${ref}.supabase.co`)}, 'project_url');
  else perform vault.update_secret(v_id, ${q(`https://${ref}.supabase.co`)}); end if;

  select id into v_id from vault.secrets where name = 'alarm_cron_secret';
  if v_id is null then perform vault.create_secret(${q(ALARM_CRON_SECRET)}, 'alarm_cron_secret');
  else perform vault.update_secret(v_id, ${q(ALARM_CRON_SECRET)}); end if;
end $$;
`;
const sqlFile = p(".env.push-setup.sql");
writeFileSync(
  sqlFile,
  `-- scripts/setup-push.mjs 가 생성 · 시크릿 포함(커밋 금지)\n-- Supabase Dashboard → SQL Editor 에 통째로 붙여 넣고 Run\n\n` +
    readFileSync(p("supabase/migrations/011_push_alarms.sql"), "utf8") +
    "\n" +
    vaultSql,
);

console.log(`
✓ 완료. 남은 단계:
  1) Supabase Dashboard → SQL Editor 에서 .env.push-setup.sql 내용을 붙여 넣고 Run
  2) 배포 환경(Vercel 등)에 환경 변수 추가 후 재배포:
       NEXT_PUBLIC_VAPID_PUBLIC_KEY=${VAPID_PUBLIC_KEY}
  3) 로컬은 dev 서버 재시작 → 타임블록 툴바에서 알림 켜기 (기기마다 1회)
  확인: SQL  select * from cron.job_run_details order by start_time desc limit 5;
`);
