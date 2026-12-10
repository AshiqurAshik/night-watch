
CREATE TABLE sessions (
    session_id VARCHAR(100) PRIMARY KEY,
    status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
    night_start TIMESTAMPTZ NOT NULL,
    night_end TIMESTAMPTZ NOT NULL,
    hold_capacity_per_hour INTEGER NOT NULL,
    gap_timeout_ms INTEGER NOT NULL,
    last_processed_seq INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE accounts (
    session_id VARCHAR(100) NOT NULL,
    account_id VARCHAR(100) NOT NULL,
    customer_id VARCHAR(100) NOT NULL,
    opening_balance NUMERIC(18, 2) NOT NULL,
    balance NUMERIC(18, 2) NOT NULL,
    is_frozen BOOLEAN NOT NULL DEFAULT FALSE,

    PRIMARY KEY (session_id, account_id),

    FOREIGN KEY (session_id)
        REFERENCES sessions(session_id)
);

CREATE TABLE events (
    session_id VARCHAR(100) NOT NULL,
    seq INTEGER NOT NULL,
    event_type VARCHAR(50) NOT NULL,
    event_ts TIMESTAMPTZ,
    received_at TIMESTAMPTZ,
    payload JSONB NOT NULL,
    processing_status VARCHAR(30) DEFAULT 'PENDING',
    http_status INTEGER,
    response JSONB,

    PRIMARY KEY (session_id, seq),

    FOREIGN KEY (session_id)
        REFERENCES sessions(session_id)
);

CREATE TABLE rulesets (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    session_id VARCHAR(100) NOT NULL,
    version VARCHAR(100) NOT NULL,
    raw_rules JSONB NOT NULL,
    compiled_rules JSONB,
    is_active BOOLEAN DEFAULT FALSE,
    compilation_success BOOLEAN DEFAULT FALSE,

    FOREIGN KEY (session_id)
        REFERENCES sessions(session_id),

    UNIQUE (session_id, version)
);

CREATE TABLE holds (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    session_id VARCHAR(100) NOT NULL,
    ref_seq INTEGER NOT NULL,
    account_id VARCHAR(100) NOT NULL,
    amount NUMERIC(18, 2) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'OPEN',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    resolved_at TIMESTAMPTZ,

    FOREIGN KEY (session_id, account_id)
        REFERENCES accounts(session_id, account_id),

    FOREIGN KEY (session_id, ref_seq)
        REFERENCES events(session_id, seq),

    UNIQUE (session_id, ref_seq)
);

CREATE TABLE ledger_entries (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    session_id VARCHAR(100) NOT NULL,
    account_id VARCHAR(100) NOT NULL,
    ref_seq INTEGER NOT NULL,
    entry_type VARCHAR(30) NOT NULL,
    amount NUMERIC(18, 2) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW(),

    FOREIGN KEY (session_id, account_id)
        REFERENCES accounts(session_id, account_id)
);

CREATE TABLE fraudulent_payees (
    session_id VARCHAR(100) NOT NULL,
    payee_account_id VARCHAR(100) NOT NULL,
    confirmed_at TIMESTAMPTZ DEFAULT NOW(),

    PRIMARY KEY (session_id, payee_account_id),

    FOREIGN KEY (session_id)
        REFERENCES sessions(session_id)
);
