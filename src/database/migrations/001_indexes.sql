CREATE INDEX IF NOT EXISTS idx_events_session_status_seq
    ON events (session_id, processing_status, seq);

CREATE INDEX IF NOT EXISTS idx_rulesets_session_active
    ON rulesets (session_id, is_active);

CREATE INDEX IF NOT EXISTS idx_holds_session_status
    ON holds (session_id, status);

CREATE INDEX IF NOT EXISTS idx_ledger_entries_session_account
    ON ledger_entries (session_id, account_id);
