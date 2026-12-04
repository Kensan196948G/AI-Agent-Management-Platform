import { useEffect, useMemo, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import type { Role } from '@agenthub/shared';
import { ROLE_LABEL } from '@agenthub/shared';
import { useAuth } from '../auth';
import { Icon } from './Icon';
import { initials } from '../format';

interface NavItem {
  to: string;
  label: string;
  icon: string;
  roles: Role[];
  end?: boolean;
}

const ALL: Role[] = ['admin', 'developer', 'security', 'approver', 'user', 'auditor'];

const NAV_GROUPS: Array<{ group: string; items: NavItem[] }> = [
  {
    group: '概要',
    items: [{ to: '/', label: 'ダッシュボード', icon: 'dashboard', roles: ALL, end: true }],
  },
  {
    group: 'エージェント',
    items: [
      { to: '/catalog', label: 'カタログ', icon: 'catalog', roles: ALL },
      { to: '/workshop', label: '工房', icon: 'workshop', roles: ['developer', 'admin'] },
      { to: '/review', label: '審査・最終承認', icon: 'review', roles: ['security', 'approver', 'user', 'admin'] },
      { to: '/requests', label: '受払・承認', icon: 'requests', roles: ['admin', 'approver', 'user', 'developer', 'security'] },
    ],
  },
  {
    group: '統制',
    items: [
      { to: '/kill-switch', label: '緊急停止', icon: 'stop', roles: ['admin', 'security'] },
      { to: '/audit', label: '監査ログ', icon: 'audit', roles: ['admin', 'security', 'auditor'] },
    ],
  },
];

function titleFor(pathname: string): { title: string; subtitle: string } {
  if (pathname === '/') return { title: 'ダッシュボード', subtitle: 'S01 / 全体の状態と自分の番' };
  if (pathname.startsWith('/catalog')) return { title: 'エージェントカタログ', subtitle: 'S02 / 審査済みエージェントの検索と利用申請' };
  if (pathname === '/workshop/new') return { title: '新規エージェント', subtitle: 'S03 / 工房の7ステップ' };
  if (pathname.startsWith('/workshop/')) return { title: 'エージェント詳細', subtitle: 'S03 / 工房' };
  if (pathname.startsWith('/workshop')) return { title: 'エージェント工房', subtitle: 'S03 / 作成・テスト・提出' };
  if (pathname.startsWith('/review/')) return { title: '審査の詳細', subtitle: 'S04 / 段階審査と最終承認' };
  if (pathname.startsWith('/review')) return { title: '審査・最終承認', subtitle: 'S04 / あなたの番' };
  if (pathname.startsWith('/requests')) return { title: '受払・承認', subtitle: 'S05 / 利用申請と鍵の貸出' };
  if (pathname.startsWith('/kill-switch')) return { title: '緊急停止', subtitle: 'S09 / 停止と再開' };
  if (pathname.startsWith('/audit')) return { title: '監査ログ・レポート', subtitle: 'S10 / 証跡と改ざん検知' };
  return { title: 'Agent Hub', subtitle: 'AIエージェント統合管理基盤' };
}

function useTheme(): [string, () => void] {
  const [theme, setTheme] = useState(() => localStorage.getItem('agenthub-theme') ?? 'light');
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('agenthub-theme', theme);
  }, [theme]);
  return [theme, () => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'))];
}

export function Layout() {
  const { user, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [theme, toggleTheme] = useTheme();
  const header = useMemo(() => titleFor(location.pathname), [location.pathname]);

  if (!user) return null;

  const groups = NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => item.roles.includes(user.role)),
  })).filter((group) => group.items.length > 0);

  const onLogout = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  return (
    <div className="app">
      <aside className="side">
        <div className="brand">
          <div className="logo" aria-hidden="true">
            A
          </div>
          <div>
            <b>Agent Hub</b>
            <small>AIエージェント統合管理基盤</small>
          </div>
        </div>
        <nav className="nav" aria-label="メインナビゲーション">
          {groups.map((group) => (
            <div key={group.group}>
              <div className="ng">{group.group}</div>
              {group.items.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  className={({ isActive }) => `ni ${isActive ? 'on' : ''}`}
                >
                  <span className="ico">
                    <Icon name={item.icon} size={17} />
                  </span>
                  <span>{item.label}</span>
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <div className="side-foot">
          <div className="gw">
            <i aria-hidden="true" /> Gateway online
          </div>
          <div className="meta">
            <span>policy v1</span>
            <span>デモデータ</span>
          </div>
        </div>
      </aside>

      <div className="main">
        <div className="banner-pc">この管理画面はPC（幅1024px以上）向けです。PCで開いてください。</div>
        <header className="top">
          <div className="ttl">
            <div className="tic" aria-hidden="true">
              <Icon name="shield" size={18} />
            </div>
            <div>
              <h1>{header.title}</h1>
              <small>{header.subtitle}</small>
            </div>
          </div>
          <div className="sp" />
          <span className="demo-tag">DEMO / 架空データ</span>
          <div className="role-chip" title={`${user.name}（${ROLE_LABEL[user.role]}）`}>
            <span className="av" aria-hidden="true">
              {initials(user.name)}
            </span>
            <span>
              {user.name}
              <span className="muted"> / {ROLE_LABEL[user.role]}</span>
            </span>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label={theme === 'light' ? 'ダークテーマに切り替え' : 'ライトテーマに切り替え'}
            onClick={toggleTheme}
          >
            <Icon name={theme === 'light' ? 'moon' : 'sun'} size={16} />
          </button>
          <button type="button" className="icon-btn" aria-label="ログアウト" onClick={onLogout}>
            <Icon name="logout" size={16} />
          </button>
        </header>
        <main className="content">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
