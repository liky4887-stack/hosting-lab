-- Candidate migration for a company-owned private database. Do not run in production until separately approved.
BEGIN;
CREATE SCHEMA rig_access;
REVOKE ALL ON SCHEMA rig_access FROM PUBLIC;
CREATE TABLE rig_access.member_codes (
 tenant text NOT NULL, identity text NOT NULL, scheme text NOT NULL CHECK(scheme='rig-app-code-v1'),
 code_index text NOT NULL CHECK(code_index ~ '^[a-f0-9]{64}$'), salt text NOT NULL CHECK(salt ~ '^[a-f0-9]{32}$'),
 digest text NOT NULL CHECK(digest ~ '^[a-f0-9]{64}$'), revision text NOT NULL CHECK(revision ~ '^[a-f0-9]{32}$'),
 active boolean NOT NULL DEFAULT true, PRIMARY KEY(tenant, identity), UNIQUE(tenant, code_index)
);
CREATE TABLE rig_access.sessions (
 tenant text NOT NULL, session_key text NOT NULL CHECK(session_key ~ '^[a-f0-9]{64}$'), identity text NOT NULL,
 revision text NOT NULL CHECK(revision ~ '^[a-f0-9]{32}$'), expires_at bigint NOT NULL,
 PRIMARY KEY(tenant, session_key), FOREIGN KEY (tenant, identity) REFERENCES rig_access.member_codes (tenant, identity)
);
CREATE INDEX ON rig_access.sessions (expires_at);
CREATE TABLE rig_access.attempt_budget (
 tenant text NOT NULL, role text NOT NULL CHECK(role IN ('source','member')),
 budget_key text NOT NULL CHECK(budget_key ~ '^[a-f0-9]{64}$'), until_ms bigint NOT NULL,
 attempts integer NOT NULL CHECK(attempts>0), PRIMARY KEY(tenant, role, budget_key)
);
CREATE INDEX ON rig_access.attempt_budget (until_ms);
CREATE TABLE rig_access.auth_audit (
 tenant text NOT NULL, event_id bigint GENERATED ALWAYS AS IDENTITY,
 identity text NOT NULL, event text NOT NULL CHECK(event IN ('login','logout')),
 occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(tenant,event_id)
);
REVOKE ALL ON ALL TABLES IN SCHEMA rig_access FROM PUBLIC;
COMMIT;
