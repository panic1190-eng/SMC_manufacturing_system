import { useEffect, useState, type FormEvent } from 'react'
import {
  clearCloudConfig,
  closeLoginModal,
  openLoginModal,
  publishMasterToCloud,
  pullFromCloud,
  saveCloudConfig,
  signInAdmin,
  signOutAdmin,
  useCloud,
} from '../cloud'
import { Badge, Field, Notice } from '../ui'

export function AdminGuardBanner({ message }: { message: string }) {
  const cloud = useCloud()
  if (cloud.isAdmin) return null
  return (
    <div className="admin-lock-banner noprint">
      <div className="admin-lock-left">
        <span className="admin-lock-ico">🔒</span>
        <div>
          <b>관리자 전용 보호 모드</b>
          <div className="mute" style={{ fontSize: 12.5 }}>{message}</div>
        </div>
      </div>
      <div className="row">
        <button className="btn pri" onClick={() => openLoginModal('login')}>
          🛡️ 관리자 로그인
        </button>
      </div>
    </div>
  )
}

export default function AdminModal() {
  const cloud = useCloud()
  const [tab, setTab] = useState<'login' | 'config'>(cloud.loginModalTab)
  const [adminId, setAdminId] = useState('')
  const [password, setPassword] = useState('')
  const [url, setUrl] = useState(cloud.url)
  const [anonKey, setAnonKey] = useState(cloud.anonKey)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'bad'; text: string } | null>(null)

  useEffect(() => {
    if (cloud.loginModalOpen) {
      setTab(cloud.loginModalTab)
      setUrl(cloud.url)
      setAnonKey(cloud.anonKey)
      setMsg(null)
    }
  }, [cloud.loginModalOpen, cloud.loginModalTab, cloud.url, cloud.anonKey])

  if (!cloud.loginModalOpen) return null

  const onLogin = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setMsg(null)
    try {
      const s = await signInAdmin(adminId, password)
      setPassword('')
      setMsg({
        kind: 'ok',
        text:
          s.mode === 'cloud'
            ? `${s.displayName} 온라인 관리자 인증이 완료되었습니다.`
            : `${s.displayName} 로컬 관리자 인증이 완료되었습니다.`,
      })
      setTimeout(() => closeLoginModal(), 450)
    } catch (err) {
      setMsg({ kind: 'bad', text: (err as Error).message })
    } finally {
      setBusy(false)
    }
  }

  const onSaveCfg = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setMsg(null)
    try {
      await saveCloudConfig(url, anonKey)
      setMsg({ kind: 'ok', text: 'Supabase 클라우드 연결에 성공했습니다! 이제 관리자 ID(master)로 로그인하세요.' })
      setTab('login')
    } catch (err) {
      setMsg({ kind: 'bad', text: (err as Error).message })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop noprint" onClick={closeLoginModal}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <h3>🛡️ 관리자 로그인 · 온라인 클라우드 동기화</h3>
            <p className="mute" style={{ margin: '2px 0 0', fontSize: 12.5 }}>
              인증된 관리자만 처방·원재료·배합지시서 수정 및 파일 업로드를 할 수 있습니다.
            </p>
          </div>
          <button className="btn" onClick={closeLoginModal}>닫기</button>
        </div>

        <div className="seg-tabs" style={{ marginBottom: 14 }}>
          <button className={tab === 'login' ? 'on' : ''} onClick={() => { setTab('login'); setMsg(null) }}>
            🔐 관리자 로그인 {cloud.isAdmin ? '(인증됨)' : ''}
          </button>
          <button className={tab === 'config' ? 'on' : ''} onClick={() => { setTab('config'); setMsg(null) }}>
            ☁️ 클라우드 서버 설정 {cloud.configured ? '(연결됨)' : '(선택)'}
          </button>
        </div>

        {msg && <Notice kind={msg.kind === 'ok' ? 'info' : 'bad'}>{msg.text}</Notice>}
        {!msg && cloud.error && <Notice kind="bad">{cloud.error}</Notice>}

        {tab === 'login' && (
          <>
            {cloud.isAdmin && cloud.session ? (
              <div className="admin-profile-box">
                <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
                  <div>
                    <Badge kind="ok">
                      {cloud.adminMode === 'cloud' ? '🛡️ 온라인 클라우드 관리자 활성' : '🛡️ 로컬 관리자 활성'}
                    </Badge>
                    <h4 style={{ margin: '6px 0 2px' }}>{cloud.session.displayName}</h4>
                    <div className="mute" style={{ fontSize: 12.5 }}>{cloud.session.email}</div>
                  </div>
                  {cloud.configured && (
                    <div style={{ textAlign: 'right', fontSize: 12 }}>
                      <div className="mute">클라우드 리비전</div>
                      <b>Rev.{cloud.revision}</b>
                      {cloud.lastPublishedAt && (
                        <div className="mute" style={{ fontSize: 11 }}>
                          최근 게시: {cloud.lastPublishedAt.slice(0, 16).replace('T', ' ')}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {cloud.adminMode === 'cloud' ? (
                  <Notice kind="info">
                    처방·원재료·배합지시서·기준값을 수정하면 자동으로 온라인 클라우드에 게시되어 모든 작업자 화면에 즉시 반영됩니다.
                  </Notice>
                ) : (
                  <Notice kind="warn">
                    현재 <b>로컬 관리자 모드</b>로 동작 중입니다. 여러 PC·태블릿에서 실시간 공유하려면 <b>「☁️ 클라우드 서버 설정」</b> 탭에서 Supabase를 연결하세요.
                  </Notice>
                )}

                <div className="row" style={{ justifyContent: 'space-between', marginTop: 12 }}>
                  <div className="row">
                    {cloud.adminMode === 'cloud' ? (
                      <>
                        <button
                          className="btn pri"
                          disabled={busy}
                          onClick={async () => {
                            setBusy(true)
                            const ok = await publishMasterToCloud('관리자 수동 게시')
                            setMsg(ok ? { kind: 'ok', text: '현재 마스터 데이터를 온라인에 게시했습니다.' } : { kind: 'bad', text: '게시에 실패했습니다.' })
                            setBusy(false)
                          }}
                        >
                          ☁️ 지금 온라인 게시
                        </button>
                        <button
                          className="btn"
                          disabled={busy}
                          onClick={async () => {
                            setBusy(true)
                            const ok = await pullFromCloud()
                            setMsg(ok ? { kind: 'ok', text: '클라우드 최신 데이터를 불러왔습니다.' } : { kind: 'bad', text: '불러오기에 실패했습니다.' })
                            setBusy(false)
                          }}
                        >
                          🔄 최신 불러오기
                        </button>
                      </>
                    ) : (
                      <button className="btn" onClick={() => setTab('config')}>
                        ☁️ Supabase 온라인 연동하기
                      </button>
                    )}
                  </div>
                  <button
                    className="btn dan"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true)
                      await signOutAdmin()
                      setMsg({ kind: 'ok', text: '로그아웃되어 일반 작업자 모드로 전환되었습니다.' })
                      setBusy(false)
                    }}
                  >
                    로그아웃
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={onLogin}>
                <div style={{ display: 'grid', gap: 10 }}>
                  <Field
                    label="관리자 ID (또는 이메일)"
                    hint={cloud.configured ? 'ID만 입력하면 자동으로 @smc.local 계정으로 Supabase 인증됩니다.' : '관리자 ID를 입력하세요.'}
                  >
                    <input
                      type="text"
                      required
                      autoFocus
                      autoComplete="username"
                      placeholder="master"
                      value={adminId}
                      disabled={busy}
                      onChange={(e) => setAdminId(e.target.value)}
                    />
                  </Field>
                  <Field label="비밀번호">
                    <input
                      type="password"
                      required
                      autoComplete="current-password"
                      placeholder="비밀번호 입력"
                      value={password}
                      disabled={busy}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                  </Field>
                </div>
                <div className="row" style={{ justifyContent: 'space-between', marginTop: 14 }}>
                  <span className="mute" style={{ fontSize: 12 }}>
                    {cloud.configured ? '☁️ Supabase 서버 보안 인증 활성화됨' : '💻 로컬 관리자 인증 (클라우드 미연결)'}
                  </span>
                  <button className="btn pri" type="submit" disabled={busy}>
                    {busy ? '인증 확인 중...' : '🛡️ 관리자 로그인'}
                  </button>
                </div>
              </form>
            )}
          </>
        )}

        {tab === 'config' && (
          <form onSubmit={onSaveCfg}>
            {cloud.fromEnv ? (
              <Notice kind="info">
                <b>Vercel/빌드 환경변수(VITE_SUPABASE_URL)</b>로 전사 클라우드가 자동 연결되어 있습니다. 별도 설정 없이 바로 로그인할 수 있습니다.
              </Notice>
            ) : (
              <Notice kind="info">
                여러 기기에서 실시간으로 데이터를 공유하고 서버 단 RLS 보안을 적용하려면 Supabase Project URL과 Anon Key를 등록하세요.
              </Notice>
            )}

            <div style={{ display: 'grid', gap: 10, marginTop: 10 }}>
              <Field label="Supabase Project URL" hint="예: https://abcdefghijk.supabase.co">
                <input
                  value={url}
                  disabled={cloud.fromEnv || busy}
                  placeholder="https://xxxx.supabase.co"
                  onChange={(e) => setUrl(e.target.value)}
                />
              </Field>
              <Field label="Supabase Anon (Public) Key" hint="RLS 보안이 적용되어 공개 키만으로는 쓰기·업로드가 원천 차단됩니다.">
                <input
                  type="password"
                  value={anonKey}
                  disabled={cloud.fromEnv || busy}
                  placeholder="eyJhbGciOiJIUzI1NiIs..."
                  onChange={(e) => setAnonKey(e.target.value)}
                />
              </Field>
            </div>

            {!cloud.fromEnv && (
              <div className="row" style={{ justifyContent: 'space-between', marginTop: 14 }}>
                {cloud.configured ? (
                  <button
                    type="button"
                    className="btn dan"
                    disabled={busy}
                    onClick={() => {
                      if (confirm('이 브라우저에 저장된 클라우드 연결 정보를 지울까요?')) {
                        clearCloudConfig()
                        setUrl('')
                        setAnonKey('')
                        setMsg({ kind: 'ok', text: '연결 설정이 초기화되었습니다.' })
                      }
                    }}
                  >
                    연결 해제
                  </button>
                ) : <span />}
                <button className="btn pri" type="submit" disabled={busy || !url.trim() || !anonKey.trim()}>
                  {busy ? '연결 확인 중...' : '연결 테스트 및 저장'}
                </button>
              </div>
            )}

            <div className="setup-mini-guide">
              <b>최초 1회 Supabase 구축 요약 (자세한 내용: <code>SUPABASE_SETUP.md</code>)</b>
              <ol>
                <li>Supabase SQL Editor에서 <code>supabase/schema.sql</code> 전체 실행</li>
                <li>Authentication → Users에서 <code>master@smc.local</code> 계정 생성</li>
                <li><code>smc_admins</code> 테이블에 해당 관리자 <code>user_id</code> 등록</li>
                <li>Vercel 환경변수(<code>VITE_SUPABASE_URL</code>, <code>VITE_SUPABASE_ANON_KEY</code>) 설정 시 전 직원 자동 연동</li>
              </ol>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}
