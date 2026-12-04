-- Agent Hub MVP schema (PostgreSQL 14+)
-- すべての検証データは架空。実データは投入しない。

create table app_users (
  id uuid primary key default gen_random_uuid(),
  login text not null unique,
  name text not null,
  role text not null check (role in ('admin', 'developer', 'approver', 'security', 'auditor', 'user')),
  department text not null,
  password_salt text not null,
  password_hash text not null,
  is_demo boolean not null default true,
  created_at timestamptz not null default now()
);

create table sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references app_users(id) on delete cascade,
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index sessions_user_idx on sessions (user_id);
create index sessions_expires_idx on sessions (expires_at);

create table tools (
  key text primary key,
  name text not null,
  operation text not null,
  level int not null check (level between 0 and 4),
  approved boolean not null default true,
  description text not null default ''
);

create table knowledge_sources (
  key text primary key,
  name text not null,
  level int not null check (level between 0 and 4),
  pii boolean not null default false,
  approved boolean not null default true
);

create table ai_models (
  key text primary key,
  name text not null,
  approved boolean not null default true
);

create sequence agent_code_seq start 1;
create sequence request_no_seq start 1;
create sequence lease_no_seq start 1;

create table agents (
  id uuid primary key default gen_random_uuid(),
  agent_id text unique,
  name text not null,
  purpose text not null,
  template_key text not null,
  department text not null,
  owner_name text not null,
  deputy_name text not null,
  user_scope text not null check (user_scope in ('dept', 'hq', 'company')),
  model_key text not null references ai_models(key),
  instructions text not null default '',
  prohibitions text not null default '',
  risk_level int not null default 0 check (risk_level between 0 and 4),
  status text not null default 'draft' check (status in ('draft', 'in_review', 'rejected', 'published', 'suspended', 'retired')),
  version int not null default 1,
  content_hash text,
  created_by uuid references app_users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  submitted_at timestamptz,
  published_at timestamptz,
  suspended_at timestamptz,
  retired_at timestamptz
);
create index agents_status_idx on agents (status);
create index agents_level_idx on agents (risk_level);
create index agents_updated_idx on agents (updated_at desc);

create table agent_tools (
  agent_id uuid not null references agents(id) on delete cascade,
  tool_key text not null references tools(key),
  primary key (agent_id, tool_key)
);

create table agent_knowledge (
  agent_id uuid not null references agents(id) on delete cascade,
  knowledge_key text not null references knowledge_sources(key),
  primary key (agent_id, knowledge_key)
);

create table agent_guards (
  agent_id uuid not null references agents(id) on delete cascade,
  guard_key text not null check (guard_key in ('pii', 'inj', 'cite', 'human', 'rate')),
  enabled boolean not null default true,
  primary key (agent_id, guard_key)
);

create table review_steps (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references agents(id) on delete cascade,
  agent_version int not null,
  step_key text not null check (step_key in ('auto_check', 'security', 'trial', 'business', 'final', 'publish')),
  seq int not null,
  status text not null default 'waiting' check (status in ('waiting', 'current', 'approved', 'rejected', 'skipped')),
  assignee_role text not null,
  required_approvals int not null default 1,
  due_days int not null default 0,
  due_at timestamptz,
  started_at timestamptz,
  decided_at timestamptz,
  comment text,
  unique (agent_id, agent_version, step_key)
);
create index review_steps_agent_idx on review_steps (agent_id, agent_version, seq);

create table review_decisions (
  id uuid primary key default gen_random_uuid(),
  step_id uuid not null references review_steps(id) on delete cascade,
  actor_id uuid not null references app_users(id),
  actor_name text not null,
  actor_role text not null,
  decision text not null check (decision in ('approved', 'rejected')),
  comment text not null default '',
  created_at timestamptz not null default now()
);
create index review_decisions_step_idx on review_decisions (step_id);

create table sandbox_tests (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references agents(id) on delete cascade,
  agent_version int not null,
  test_key text not null,
  label text not null,
  severity text not null check (severity in ('critical', 'normal')),
  passed boolean not null,
  detail text not null default '',
  created_at timestamptz not null default now()
);
create index sandbox_tests_agent_idx on sandbox_tests (agent_id, agent_version);

create table auto_checks (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references agents(id) on delete cascade,
  agent_version int not null,
  check_key text not null,
  label text not null,
  status text not null check (status in ('pass', 'warn', 'fail')),
  detail text not null default '',
  created_at timestamptz not null default now()
);
create index auto_checks_agent_idx on auto_checks (agent_id, agent_version);

create table usage_requests (
  id uuid primary key default gen_random_uuid(),
  request_no text unique,
  agent_id uuid not null references agents(id) on delete cascade,
  requester_id uuid not null references app_users(id),
  requester_name text not null,
  department text not null,
  purpose text not null,
  period_start date not null,
  period_end date not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'returned', 'cancelled')),
  approver_id uuid references app_users(id),
  approver_name text,
  comment text,
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  returned_at timestamptz
);
create index usage_requests_status_idx on usage_requests (status);
create index usage_requests_agent_idx on usage_requests (agent_id);

create table leases (
  id uuid primary key default gen_random_uuid(),
  lease_no text unique,
  agent_id uuid not null references agents(id) on delete cascade,
  request_id uuid references usage_requests(id) on delete set null,
  department text not null,
  key_hash text not null,
  key_prefix text not null,
  issued_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  status text not null default 'active' check (status in ('active', 'expired', 'revoked', 'returned'))
);
create index leases_agent_idx on leases (agent_id);
create index leases_status_idx on leases (status);

create table audit_logs (
  seq bigserial primary key,
  at timestamptz not null default now(),
  actor_id uuid,
  actor_name text not null,
  actor_role text not null,
  action text not null,
  target_type text not null,
  target_id text not null,
  detail jsonb not null default '{}'::jsonb,
  prev_hash text not null,
  hash text not null
);
create index audit_logs_target_idx on audit_logs (target_type, target_id);
create index audit_logs_at_idx on audit_logs (at desc);
