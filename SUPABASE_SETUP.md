# SMC 기술·생산관리 시스템 — 온라인 관리자 모드 (Supabase) 설정 가이드

이 가이드를 따라 **약 3분**만 설정하면, **인증된 관리자만** 온라인에서 처방·원재료·배합지시서를 수정하고 PDF/이미지/엑셀 배합지시서를 업로드할 수 있으며, 현장 작업자(PC·태블릿·스마트폰)는 별도 로그인 없이 최신 데이터를 실시간으로 조회·인쇄하고 투입량 서명 및 생산일지만 기록할 수 있습니다.

---

## 1단계: Supabase 무료 프로젝트 생성
1. [Supabase](https://supabase.com/)에 로그인 후 **New Project** 클릭
2. 프로젝트 이름(예: `smc-manufacturing-system`), DB 비밀번호, 리전(**Northeast Asia (Seoul)** 권장) 선택 후 생성

---

## 2단계: 데이터베이스 테이블 및 관리자 전용 보안 규칙(RLS) 적용
1. Supabase 좌측 메뉴에서 **SQL Editor** → **New query** 클릭
2. 이 프로젝트의 `supabase/schema.sql` 파일 내용을 전체 복사하여 붙여넣고 **Run** 실행
   - `smc_admins` (관리자 화이트리스트)
   - `smc_master_data` (처방·원재료·배합지시서·설정 온라인 DB — **관리자만 쓰기 허용**)
   - `smc_mix_sheets` + Storage 버킷 `mix-sheets` (배합지시서 PDF/이미지/엑셀 파일 — **관리자만 업로드/삭제 허용**)
   - `smc_field_records` (현장 작업자 투입량 서명·생산일지·로트 기록)

---

## 3단계: 관리자 계정 생성 및 권한 부여 (로그인 ID: `master`)
1. Supabase 좌측 메뉴 **Authentication** → **Users** → **Add user** → **Create new user**
2. **Email**에 `master@smc.local`, **Password**에 관리자 비밀번호 입력 후 **Auto Confirm User** 체크하여 생성
   - 로그인 화면에서는 **`master`**만 입력하면 자동으로 `master@smc.local`로 인증됩니다.
   - *(보안 팁)* **Authentication → Sign In / Providers → Email**에서 **Allow new users to sign up**을 꺼두면 외부인이 임의로 가입할 수 없습니다.
3. 다시 **SQL Editor**에서 아래 SQL을 실행해 해당 계정을 관리자로 등록합니다:
   ```sql
   insert into public.smc_admins (user_id, email, display_name)
   select id, email, '관리자 (master)'
   from auth.users
   where email = 'master@smc.local'
   on conflict (user_id) do update set display_name = excluded.display_name;
   ```

---

## 4단계: 앱에 Supabase 연결하기 (2가지 방법)

### 방법 A (권장): Vercel 환경변수에 등록 — 전사 자동 연결
1. Supabase **Project Settings → API**에서 아래 두 값 복사:
   - **Project URL** (`https://xxxx.supabase.co`)
   - **anon / public** key
2. **Vercel 대시보드** → `smc-manufacturing-system` 프로젝트 → **Settings → Environment Variables**에 추가:
   - `VITE_SUPABASE_URL` = Project URL
   - `VITE_SUPABASE_ANON_KEY` = anon public key
3. Vercel에서 **Redeploy** (또는 `deploy.ps1` 실행)하면, 앞으로 모든 작업자가 사이트에 접속하는 즉시 자동으로 클라우드에 연결됩니다!
   - GitHub Pages에서도 동일하게 쓰려면 GitHub 저장소 **Settings → Secrets and variables → Actions**에 위 두 값을 추가하고 빌드 workflow의 `env:`에 전달할 수 있습니다.

### 방법 B (즉시 테스트 / 단독 HTML 파일용): 화면에서 직접 입력
1. 앱 상단 우측 **`🔒 관리자 로그인`** 버튼 클릭 → **`☁️ 클라우드 서버 설정`** 탭 선택
2. Project URL과 Anon Key를 붙여넣고 **연결 테스트 및 저장** 클릭
3. **`🔐 관리자 로그인`** 탭에서 3단계에서 만든 관리자 이메일·비밀번호로 로그인!
