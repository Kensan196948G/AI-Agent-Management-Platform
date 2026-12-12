-- 既存行は保持。旧セッションは本人の照合情報がないため本番で再ログインが必要。
alter table usage_requests add column requester_subject text;
create table resume_requests (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references agents(id),
  requested_by uuid not null references app_users(id),
  reason text not null check (length(trim(reason)) between 5 and 500),
  created_at timestamptz not null default now(),
  status text not null default 'pending' check (status in ('pending','approved','rejected','cancelled')),
  reviewed_by uuid references app_users(id),
  reviewer_subject text,
  reviewed_at timestamptz,
  decided_by uuid references app_users(id),
  decided_at timestamptz,
  comment text
);
create unique index resume_requests_open_idx on resume_requests(agent_id) where status='pending';
