-- Activity log for grant applications: who did what, and when.
-- Written by the server (service role) only; no client policies.
create table if not exists grant_activity (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null,
  actor_auth_id uuid,
  actor_name text not null,
  actor_role text not null,
  action text not null,
  detail text,
  created_at timestamptz not null default now()
);

create index if not exists grant_activity_application_idx
  on grant_activity (application_id, created_at desc);

alter table grant_activity enable row level security;
