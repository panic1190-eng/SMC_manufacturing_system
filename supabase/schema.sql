-- ============================================================================
-- SMC 기술·생산관리 시스템 — Supabase 온라인 동기화 & 관리자 전용 보안 스키마
-- 실행 위치: Supabase Dashboard > SQL Editor > New Query > 전체 붙여넣기 후 Run
-- ============================================================================

-- 1. 관리자 계정 화이트리스트 테이블
--    Supabase Auth에 가입된 사용자 중 이 테이블에 등록된 계정만
--    마스터 데이터 수정 및 배합지시서 발행/수정/업로드 권한을 가집니다.
create table if not exists public.smc_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text not null unique,
  display_name text not null default '관리자',
  role text not null default 'admin',
  created_at timestamptz not null default now()
);

alter table public.smc_admins enable row level security;

-- 본인 관리자 여부 조회만 허용 (클라이언트에서 관리자 목록 수정/추가 절대 불가)
drop policy if exists "smc_admins_self_select" on public.smc_admins;
create policy "smc_admins_self_select"
  on public.smc_admins
  for select
  to authenticated
  using (auth.uid() = user_id);

-- 2. 관리자 검증 함수 (RLS 정책에서 공통 사용)
create or replace function public.is_smc_admin()
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1
    from public.smc_admins
    where user_id = auth.uid()
  );
$$;

-- 3. 마스터 데이터 테이블 (원재료 · 제품 · 처방 · 설비기준 · 발행 배합지시서 · 기준값)
create table if not exists public.smc_master_data (
  id text primary key default 'main',
  payload jsonb not null,
  revision bigint not null default 1,
  updated_at timestamptz not null default now(),
  updated_by text not null default ''
);

alter table public.smc_master_data enable row level security;

-- 모든 작업자(비로그인 포함) 조회 허용
drop policy if exists "smc_master_read_all" on public.smc_master_data;
create policy "smc_master_read_all"
  on public.smc_master_data
  for select
  to anon, authenticated
  using (true);

-- 오직 등록된 관리자만 저장/수정/삭제 가능
drop policy if exists "smc_master_admin_insert" on public.smc_master_data;
create policy "smc_master_admin_insert"
  on public.smc_master_data
  for insert
  to authenticated
  with check (public.is_smc_admin());

drop policy if exists "smc_master_admin_update" on public.smc_master_data;
create policy "smc_master_admin_update"
  on public.smc_master_data
  for update
  to authenticated
  using (public.is_smc_admin())
  with check (public.is_smc_admin());

drop policy if exists "smc_master_admin_delete" on public.smc_master_data;
create policy "smc_master_admin_delete"
  on public.smc_master_data
  for delete
  to authenticated
  using (public.is_smc_admin());

-- 4. 배합지시서 파일함 테이블 (PDF · 이미지 · 엑셀 메타데이터)
create table if not exists public.smc_mix_sheets (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  mix_no text not null default '',
  recipe_name text not null default '',
  work_date text not null default '',
  batches numeric not null default 1,
  note text not null default '',
  file_name text not null,
  file_type text not null,
  file_size bigint not null default 0,
  storage_path text not null,
  is_pinned boolean not null default false,
  uploaded_by text not null default '',
  uploaded_at timestamptz not null default now()
);

alter table public.smc_mix_sheets enable row level security;

drop policy if exists "smc_mix_sheets_read_all" on public.smc_mix_sheets;
create policy "smc_mix_sheets_read_all"
  on public.smc_mix_sheets
  for select
  to anon, authenticated
  using (true);

drop policy if exists "smc_mix_sheets_admin_insert" on public.smc_mix_sheets;
create policy "smc_mix_sheets_admin_insert"
  on public.smc_mix_sheets
  for insert
  to authenticated
  with check (public.is_smc_admin());

drop policy if exists "smc_mix_sheets_admin_update" on public.smc_mix_sheets;
create policy "smc_mix_sheets_admin_update"
  on public.smc_mix_sheets
  for update
  to authenticated
  using (public.is_smc_admin())
  with check (public.is_smc_admin());

drop policy if exists "smc_mix_sheets_admin_delete" on public.smc_mix_sheets;
create policy "smc_mix_sheets_admin_delete"
  on public.smc_mix_sheets
  for delete
  to authenticated
  using (public.is_smc_admin());

-- 5. 현장 작업자 실적 테이블 (배합 투입량·서명, 생산일지, 로트 출고 기록)
--    작업자는 마스터 데이터나 배합지시서 원본을 절대 수정할 수 없으며,
--    오직 현장 실행 실적만 기록·갱신할 수 있습니다 (삭제는 관리자만 가능).
create table if not exists public.smc_field_records (
  id text primary key,
  record_type text not null check (record_type in ('mix_exec', 'prod_run', 'sheet_lot')),
  payload jsonb not null,
  worker text not null default '',
  updated_at timestamptz not null default now()
);

alter table public.smc_field_records enable row level security;

drop policy if exists "smc_field_read_all" on public.smc_field_records;
create policy "smc_field_read_all"
  on public.smc_field_records
  for select
  to anon, authenticated
  using (true);

drop policy if exists "smc_field_worker_insert" on public.smc_field_records;
create policy "smc_field_worker_insert"
  on public.smc_field_records
  for insert
  to anon, authenticated
  with check (record_type in ('mix_exec', 'prod_run', 'sheet_lot'));

drop policy if exists "smc_field_worker_update" on public.smc_field_records;
create policy "smc_field_worker_update"
  on public.smc_field_records
  for update
  to anon, authenticated
  using (record_type in ('mix_exec', 'prod_run', 'sheet_lot'))
  with check (record_type in ('mix_exec', 'prod_run', 'sheet_lot'));

drop policy if exists "smc_field_admin_delete" on public.smc_field_records;
create policy "smc_field_admin_delete"
  on public.smc_field_records
  for delete
  to authenticated
  using (public.is_smc_admin());

-- 6. 배합지시서 파일 스토리지 버킷 (mix-sheets)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'mix-sheets',
  'mix-sheets',
  true,
  20971520, -- 20 MB
  array[
    'application/pdf',
    'image/png',
    'image/jpeg',
    'image/webp',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-excel',
    'text/csv',
    'application/octet-stream'
  ]
)
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- 스토리지 RLS: 누구나 열람/다운로드 가능, 업로드·수정·삭제는 등록된 관리자만 가능
drop policy if exists "mix_sheets_public_read" on storage.objects;
create policy "mix_sheets_public_read"
  on storage.objects
  for select
  to anon, authenticated
  using (bucket_id = 'mix-sheets');

drop policy if exists "mix_sheets_admin_insert" on storage.objects;
create policy "mix_sheets_admin_insert"
  on storage.objects
  for insert
  to authenticated
  with check (bucket_id = 'mix-sheets' and public.is_smc_admin());

drop policy if exists "mix_sheets_admin_update" on storage.objects;
create policy "mix_sheets_admin_update"
  on storage.objects
  for update
  to authenticated
  using (bucket_id = 'mix-sheets' and public.is_smc_admin())
  with check (bucket_id = 'mix-sheets' and public.is_smc_admin());

drop policy if exists "mix_sheets_admin_delete" on storage.objects;
create policy "mix_sheets_admin_delete"
  on storage.objects
  for delete
  to authenticated
  using (bucket_id = 'mix-sheets' and public.is_smc_admin());

-- ============================================================================
-- [마지막 단계] 관리자 계정 등록 예시 (로그인 화면에서 ID 'master' 입력 시 자동으로 master@smc.local 매핑)
-- 1) Supabase Dashboard > Authentication > Users > Add user 로
--    Email: master@smc.local / 원하시는 비밀번호 생성 ("Auto Confirm User" 체크)
--    (Authentication > Providers > Email에서 "Enable Signups"를 꺼두시면 더욱 안전합니다)
-- 2) 아래 SQL을 실행하여 해당 계정을 관리자로 등록하세요:
--
-- insert into public.smc_admins (user_id, email, display_name)
-- select id, email, '관리자 (master)'
-- from auth.users
-- where email = 'master@smc.local'
-- on conflict (user_id) do update set display_name = excluded.display_name;
-- ============================================================================
