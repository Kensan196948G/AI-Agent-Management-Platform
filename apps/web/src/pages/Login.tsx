import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ROLE_DESCRIPTION, ROLE_LABEL, type Role } from '@agenthub/shared';
import { api, ApiError, type DemoUser } from '../api';
import { useAuth } from '../auth';

const OUTAGE_MESSAGE = '現在、サーバーが停止しています。復旧すると自動で再開します。しばらくしてから再読み込みしてください。';
/** 停止中に、復旧したかを確かめる間隔。 */
const OUTAGE_RETRY_MS = 30_000;

/**
 * API が使えない状態（Worker の UPSTREAM 応答、中継のエラー、DB 停止などのサーバー側の 5xx、通信の失敗）か。
 * 主WebUI（db-bridge.js）と同じく、5xx は停止として扱い、復旧を待って自動で再開する。
 */
function isOutage(err: unknown): boolean {
  if (err instanceof ApiError) return err.code === 'UPSTREAM' || err.status >= 500;
  // ApiError 以外は fetch 自体の失敗（ネットワーク断・接続拒否）。
  return true;
}

export function LoginPage() {
  const { user, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation() as { state?: { from?: string } };
  const [demoUsers, setDemoUsers] = useState<DemoUser[]>([]);
  // 本番（API の APP_MODE=production）では共通PINの案内とデモの説明を出さない。
  // null は未確定（読込中・取得失敗）。demo === true と確定したときだけ共通PINの案内を出す。
  const [demo, setDemo] = useState<boolean | null>(null);
  const [hint, setHint] = useState('');
  const [selected, setSelected] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [outage, setOutage] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    const load = () => {
      api
        .demoUsers()
        .then((result) => {
          if (cancelled) return;
          setOutage(false);
          setDemoUsers(result.users);
          setSelected(result.users[0]?.login ?? '');
          setError(result.users.length ? null : '利用可能なアカウントがありません。管理者にお問い合わせください。');
          setDemo(result.demo === true);
          setHint(result.hint ?? '');
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          if (isOutage(err)) {
            // サーバー停止中は案内を出し、間隔をあけて復旧を確かめる（復旧したら案内を消して続ける）。
            setOutage(true);
            timer = window.setTimeout(load, OUTAGE_RETRY_MS);
            return;
          }
          setError(err instanceof Error ? err.message : String(err));
        });
    };
    load();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);

  /** 主WebUI（/）から来た場合は、ログイン後に主WebUIへ戻す。戻り先は固定値だけを受け付ける。 */
  const returnToMain = new URLSearchParams(window.location.search).get('return') === 'main';
  const goNext = () => {
    if (returnToMain) window.location.assign('/');
    else navigate(location.state?.from ?? '/', { replace: true });
  };

  useEffect(() => {
    if (user) goNext();
  }, [user]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selected || busy || pin.length !== 4) return;
    setError(null);
    setBusy(true);
    try {
      await login(selected, pin);
      goNext();
    } catch (err) {
      if (isOutage(err)) setError(OUTAGE_MESSAGE);
      else if (err instanceof ApiError) setError(err.message);
      else setError('ログインに失敗しました。通信状態を確認してください。');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login">
      <section className="login-hero">
        <div className="logo-row">
          <div className="logo" aria-hidden="true">
            A
          </div>
          <div>
            <div style={{ fontWeight: 800, color: '#fff' }}>Agent Hub</div>
            <div style={{ fontSize: 11.5, color: '#93c5fd' }}>AIエージェント統合管理基盤</div>
          </div>
        </div>
        <h1>作る・配る・縛る・見張る・止めるを、ひとつの台帳で。</h1>
        <p>
          エージェントの作成から段階審査、公開、貸出、緊急停止までを一貫して管理する個人向けMVPです。
          すべての操作は監査ログに残り、貸出鍵は利用終了日まで有効です。
        </p>
        <ul>
          <li>工房の7ステップと自動チェック7項目</li>
          <li>リスクレベルL0〜L4に応じた段階審査（L4は2名承認）</li>
          <li>承認後に申請者本人が貸出鍵を受け取ります</li>
          <li>1体・版・全体の緊急停止と鍵の失効</li>
        </ul>
        {demo === true ? (
          <p style={{ marginTop: 10, fontSize: 11.5, color: '#7f93b2' }}>
            この画面はデモです。表示される利用者・エージェント・申請はすべて架空のデータで、実際の社内情報は含みません。
          </p>
        ) : null}
      </section>

      <section className="login-panel">
        <form className="login-card" onSubmit={submit} aria-label="ログイン">
          <div className="between" style={{ marginBottom: 4 }}>
            <h2>ログイン</h2>
            {demo === true ? <span className="badge amber">DEMO</span> : null}
          </div>
          {outage ? (
            <div className="alert warn" role="alert" aria-live="assertive" data-testid="outage">
              <span className="ico" aria-hidden="true">!</span>
              <span>{OUTAGE_MESSAGE}</span>
            </div>
          ) : null}
          {demo === true ? (
            <p className="small muted">
              ロールを選び、デモ用PINを入力してください。PINは全ユーザー共通で <b>1234</b> です（架空の利用者・架空のデータ）。
            </p>
          ) : (
            <p className="small muted">アカウントを選び、配布されたPINを入力してください。</p>
          )}

          <div className="user-grid" role="radiogroup" aria-label="ロールの選択">
            {demoUsers.map((item) => {
              const on = selected === item.login;
              return (
                <button
                  type="button"
                  key={item.login}
                  role="radio"
                  aria-checked={on}
                  className={`user-card ${on ? 'on' : ''}`}
                  onClick={() => {
                    setSelected(item.login);
                    setError(null);
                  }}
                >
                  <span className="av" aria-hidden="true">
                    {item.name.replace(/\s+/g, '').slice(0, 2)}
                  </span>
                  <span>
                    <b>{item.name}</b>
                    <small>
                      {ROLE_LABEL[item.role as Role]} / {item.department}
                    </small>
                  </span>
                </button>
              );
            })}
            {demoUsers.length === 0 && !error && !outage ? <div className="loading-line"><span className="spinner" /> 利用者を読み込み中...</div> : null}
          </div>

          {demoUsers.length > 0 ? (
            <p className="note" style={{ marginTop: -4 }}>
              {ROLE_DESCRIPTION[selected as Role] ?? ''}
            </p>
          ) : null}

          <div className="pin-row" style={{ marginTop: 8 }}>
            <div className={`field ${error ? 'invalid' : ''}`} style={{ marginBottom: 0 }}>
              <label htmlFor="pin">PIN（4桁）</label>
              <input
                id="pin"
                disabled={!selected}
                type="password"
                className="input pin-input"
                inputMode="numeric"
                autoComplete="off"
                maxLength={4}
                value={pin}
                onChange={(event) => {
                  setPin(event.target.value.replace(/\D/g, '').slice(0, 4));
                  setError(null);
                }}
                aria-describedby={error ? 'login-error' : 'pin-hint'}
                required
              />
            </div>
            <button type="submit" className="btn primary" disabled={!selected || busy || pin.length !== 4}>
              {busy ? 'ログイン中...' : 'ログイン'}
            </button>
          </div>
          <div id="pin-hint" className="hint">
            {demo === true ? 'デモ用PIN: 1234。実運用ではMicrosoft Entra IDに置き換えます。' : hint}
          </div>
          {error ? (
            <div id="login-error" className="alert critical" role="alert" style={{ marginTop: 10 }}>
              <span className="ico" aria-hidden="true">!</span>
              <span>{error}</span>
            </div>
          ) : null}
        </form>
      </section>
    </div>
  );
}
