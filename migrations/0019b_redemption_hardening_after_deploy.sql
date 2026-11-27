-- 0019b_redemption_hardening_after_deploy.sql — PART D of 4 (triggers). PASTE AFTER THE NEW CODE IS LIVE.
-- Order: A -> B (one statement at a time) -> C -> deploy the S1 code and check it -> D (this file).
-- RE-RUNNABLE: every statement is CREATE TRIGGER IF NOT EXISTS. Paste the whole file into D1 Studio.
-- Do NOT paste this before the S1 code is deployed: the previous code inserts open portals without
-- requires_approval = 1 / captcha_required = 1, and these triggers would reject that.
-- The functions never create triggers (functions/_lib/redemption-schema.js); only this file does.
-- Never use `wrangler d1 ... --remote` or `migrations apply` for this project.

-- M4 (open portal) approval can never be switched off. Only watches requires_approval and type, so
-- status-only updates (pause / resume / close) are never affected.
CREATE TRIGGER IF NOT EXISTS trg_portal_open_approval_ins
BEFORE INSERT ON redemption_portals
WHEN NEW.type = 'OPEN_PORTAL' AND NEW.requires_approval <> 1
BEGIN SELECT RAISE(ABORT, 'OPEN_PORTAL_REQUIRES_APPROVAL'); END;

CREATE TRIGGER IF NOT EXISTS trg_portal_open_approval_upd
BEFORE UPDATE OF requires_approval, type ON redemption_portals
WHEN NEW.type = 'OPEN_PORTAL' AND NEW.requires_approval <> 1
BEGIN SELECT RAISE(ABORT, 'OPEN_PORTAL_REQUIRES_APPROVAL'); END;

-- Captcha is only checked the FIRST time an open portal goes live. PAUSED -> ACTIVE, TEST -> ACTIVE,
-- ACTIVE -> PAUSED and any -> CLOSED are not checked, so a portal that is already live with
-- captcha_required = 0 can still be paused and resumed.
CREATE TRIGGER IF NOT EXISTS trg_portal_open_captcha_ins
BEFORE INSERT ON redemption_portals
WHEN NEW.type = 'OPEN_PORTAL' AND NEW.status IN ('ACTIVE', 'TEST') AND NEW.captcha_required <> 1
BEGIN SELECT RAISE(ABORT, 'OPEN_PORTAL_REQUIRES_CAPTCHA'); END;

CREATE TRIGGER IF NOT EXISTS trg_portal_open_captcha_upd
BEFORE UPDATE OF status ON redemption_portals
WHEN NEW.type = 'OPEN_PORTAL' AND OLD.status = 'DRAFT' AND NEW.status IN ('ACTIVE', 'TEST') AND NEW.captcha_required <> 1
BEGIN SELECT RAISE(ABORT, 'OPEN_PORTAL_REQUIRES_CAPTCHA'); END;

-- audit_log is append-only. The one allowed UPDATE fills an empty client_id (the S2 backfill);
-- every other column must stay identical. DELETE is never allowed.
CREATE TRIGGER IF NOT EXISTS trg_audit_no_update
BEFORE UPDATE ON audit_log
WHEN NOT (
  OLD.client_id IS NULL AND NEW.client_id IS NOT NULL
  AND NEW.id IS OLD.id AND NEW.at IS OLD.at AND NEW.actor_kind IS OLD.actor_kind
  AND NEW.actor_id IS OLD.actor_id AND NEW.entity IS OLD.entity AND NEW.entity_id IS OLD.entity_id
  AND NEW.action IS OLD.action AND NEW.before_json IS OLD.before_json
  AND NEW.after_json IS OLD.after_json AND NEW.ip_hash IS OLD.ip_hash AND NEW.note IS OLD.note
)
BEGIN SELECT RAISE(ABORT, 'AUDIT_LOG_APPEND_ONLY'); END;

CREATE TRIGGER IF NOT EXISTS trg_audit_no_delete
BEFORE DELETE ON audit_log
BEGIN SELECT RAISE(ABORT, 'AUDIT_LOG_APPEND_ONLY'); END;

-- VERIFICATION (read-only). found must equal expected.
SELECT 'D triggers' AS check_name, COUNT(*) AS found, 6 AS expected
  FROM sqlite_master
  WHERE type = 'trigger' AND name IN ('trg_portal_open_approval_ins', 'trg_portal_open_approval_upd',
    'trg_portal_open_captcha_ins', 'trg_portal_open_captcha_upd', 'trg_audit_no_update', 'trg_audit_no_delete');

-- ROLLBACK: paste this BEFORE rolling the code back (A, B and C never need a rollback).
--   DROP TRIGGER IF EXISTS trg_portal_open_approval_ins;
--   DROP TRIGGER IF EXISTS trg_portal_open_approval_upd;
--   DROP TRIGGER IF EXISTS trg_portal_open_captcha_ins;
--   DROP TRIGGER IF EXISTS trg_portal_open_captcha_upd;
--   DROP TRIGGER IF EXISTS trg_audit_no_update;
--   DROP TRIGGER IF EXISTS trg_audit_no_delete;
