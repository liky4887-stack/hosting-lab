-- Apply only after rig-app-access-postgres.sql and explicit database approval.
-- The owner enrollment database principal must be separate from the staff runtime principal.
BEGIN;
ALTER TABLE rig_access.auth_audit ADD COLUMN operator text;
ALTER TABLE rig_access.auth_audit DROP CONSTRAINT auth_audit_event_check;
ALTER TABLE rig_access.auth_audit ADD CONSTRAINT auth_audit_event_check CHECK (
  (event IN ('login','logout') AND operator IS NULL)
  OR (event = 'enroll' AND operator IS NOT NULL AND char_length(operator) BETWEEN 1 AND 140)
);
COMMIT;
