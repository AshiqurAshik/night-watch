function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function createMockDb() {
  let state = {
    sessions: [],
    accounts: [],
    events: [],
    rulesets: [],
    holds: [],
    ledger_entries: [],
    fraudulent_payees: [],
    nextRulesetId: 1,
    nextHoldId: 1,
    nextLedgerId: 1,
  };

  let failNextQueryPattern = null;

  function reset() {
    state = {
      sessions: [],
      accounts: [],
      events: [],
      rulesets: [],
      holds: [],
      ledger_entries: [],
      fraudulent_payees: [],
      nextRulesetId: 1,
      nextHoldId: 1,
      nextLedgerId: 1,
    };
    failNextQueryPattern = null;
  }

  function injectQueryError(regex) {
    failNextQueryPattern = regex;
  }

  function executeQuery(targetState, sql, params = []) {
    const q = sql.replace(/\s+/g, ' ').trim();

    if (failNextQueryPattern && failNextQueryPattern.test(q)) {
      failNextQueryPattern = null;
      const err = new Error('Simulated PostgreSQL failure');
      err.code = 'XX000';
      throw err;
    }

    if (q === 'SELECT 1') {
      return { rows: [{ '?column?': 1 }], rowCount: 1 };
    }

    // SESSIONS
    if (q.startsWith('INSERT INTO sessions')) {
      const [session_id, night_start, night_end, hold_capacity_per_hour, gap_timeout_ms] = params;
      if (targetState.sessions.some((s) => s.session_id === session_id)) {
        const err = new Error('duplicate key value violates unique constraint');
        err.code = '23505';
        throw err;
      }
      const row = {
        session_id,
        status: 'ACTIVE',
        night_start,
        night_end,
        hold_capacity_per_hour,
        gap_timeout_ms,
        last_processed_seq: 1,
        created_at: new Date().toISOString(),
      };
      targetState.sessions.push(row);
      return { rows: [clone(row)], rowCount: 1 };
    }

    if (q.startsWith('SELECT * FROM sessions WHERE session_id = $1')) {
      const row = targetState.sessions.find((s) => s.session_id === params[0]);
      return { rows: row ? [clone(row)] : [], rowCount: row ? 1 : 0 };
    }

    if (q.startsWith('UPDATE sessions SET last_processed_seq = $2 WHERE session_id = $1')) {
      const row = targetState.sessions.find((s) => s.session_id === params[0]);
      if (!row) return { rows: [], rowCount: 0 };
      row.last_processed_seq = params[1];
      return { rows: [clone(row)], rowCount: 1 };
    }

    if (q.startsWith("UPDATE sessions SET status = 'ENDED' WHERE session_id = $1")) {
      const row = targetState.sessions.find((s) => s.session_id === params[0]);
      if (!row) return { rows: [], rowCount: 0 };
      row.status = 'ENDED';
      return { rows: [clone(row)], rowCount: 1 };
    }

    // ACCOUNTS
    if (q.startsWith('INSERT INTO accounts')) {
      const [session_id, account_id, customer_id, balance] = params;
      if (
        targetState.accounts.some(
          (a) => a.session_id === session_id && a.account_id === account_id
        )
      ) {
        const err = new Error('duplicate key value violates unique constraint');
        err.code = '23505';
        throw err;
      }
      const row = {
        session_id,
        account_id,
        customer_id,
        opening_balance: balance,
        balance,
        is_frozen: false,
      };
      targetState.accounts.push(row);
      return { rows: [clone(row)], rowCount: 1 };
    }

    if (q.includes('FROM accounts WHERE session_id = $1 AND account_id = $2')) {
      const row = targetState.accounts.find(
        (a) => a.session_id === params[0] && a.account_id === params[1]
      );
      return { rows: row ? [clone(row)] : [], rowCount: row ? 1 : 0 };
    }

    if (q.startsWith('UPDATE accounts SET balance = $3 WHERE session_id = $1 AND account_id = $2')) {
      const row = targetState.accounts.find(
        (a) => a.session_id === params[0] && a.account_id === params[1]
      );
      if (!row) return { rows: [], rowCount: 0 };
      row.balance = params[2];
      return { rows: [{ balance: row.balance }], rowCount: 1 };
    }

    if (q.startsWith('UPDATE accounts SET is_frozen = TRUE')) {
      const row = targetState.accounts.find(
        (a) => a.session_id === params[0] && a.account_id === params[1]
      );
      if (row) row.is_frozen = true;
      return { rows: [], rowCount: row ? 1 : 0 };
    }

    if (q.startsWith('UPDATE accounts SET is_frozen = FALSE')) {
      const row = targetState.accounts.find(
        (a) => a.session_id === params[0] && a.account_id === params[1]
      );
      if (row) row.is_frozen = false;
      return { rows: [], rowCount: row ? 1 : 0 };
    }

    // RULESETS
    if (q.startsWith('UPDATE rulesets SET is_active = FALSE')) {
      for (const r of targetState.rulesets) {
        if (r.session_id === params[0] && r.is_active) {
          r.is_active = false;
        }
      }
      return { rows: [], rowCount: 1 };
    }

    if (q.startsWith('INSERT INTO rulesets')) {
      const isCompiledSuccess = q.includes('TRUE )') || q.includes('$5, TRUE)');
      if (isCompiledSuccess) {
        const [session_id, version, raw_rules, compiled_rules, is_active] = params;
        const existing = targetState.rulesets.find(
          (r) => r.session_id === session_id && r.version === version
        );
        if (existing) {
          existing.raw_rules = JSON.parse(raw_rules);
          existing.compiled_rules = compiled_rules ? JSON.parse(compiled_rules) : null;
          existing.is_active = Boolean(is_active);
          existing.compilation_success = true;
          return { rows: [clone(existing)], rowCount: 1 };
        }
        const row = {
          id: targetState.nextRulesetId++,
          session_id,
          version,
          raw_rules: JSON.parse(raw_rules),
          compiled_rules: compiled_rules ? JSON.parse(compiled_rules) : null,
          is_active: Boolean(is_active),
          compilation_success: true,
        };
        targetState.rulesets.push(row);
        return { rows: [clone(row)], rowCount: 1 };
      } else {
        const [session_id, version, raw_rules] = params;
        const existing = targetState.rulesets.find(
          (r) => r.session_id === session_id && r.version === version
        );
        if (existing) {
          return { rows: [], rowCount: 0 };
        }
        const row = {
          id: targetState.nextRulesetId++,
          session_id,
          version,
          raw_rules: JSON.parse(raw_rules),
          compiled_rules: null,
          is_active: false,
          compilation_success: false,
        };
        targetState.rulesets.push(row);
        return { rows: [clone(row)], rowCount: 1 };
      }
    }

    if (q.startsWith('SELECT * FROM rulesets WHERE session_id = $1 AND is_active = TRUE')) {
      const rows = targetState.rulesets
        .filter((r) => r.session_id === params[0] && r.is_active)
        .sort((a, b) => b.id - a.id);
      return { rows: rows[0] ? [clone(rows[0])] : [], rowCount: rows[0] ? 1 : 0 };
    }

    // EVENTS
    if (q.startsWith('INSERT INTO events')) {
      if (q.includes("'PENDING')")) {
        const [session_id, seq, event_type, event_ts, received_at, payload] = params;
        const exists = targetState.events.some(
          (e) => e.session_id === session_id && e.seq === seq
        );
        if (!exists) {
          targetState.events.push({
            session_id,
            seq,
            event_type,
            event_ts,
            received_at,
            payload: JSON.parse(payload),
            processing_status: 'PENDING',
            http_status: null,
            response: null,
          });
        }
        return { rows: [], rowCount: exists ? 0 : 1 };
      }

      if (q.includes("'GAP_TIMEOUT'")) {
        const [session_id, seq, http_status, response] = params;
        const exists = targetState.events.some(
          (e) => e.session_id === session_id && e.seq === seq
        );
        if (!exists) {
          targetState.events.push({
            session_id,
            seq,
            event_type: 'GAP_TIMEOUT',
            event_ts: null,
            received_at: null,
            payload: {},
            processing_status: 'SKIPPED',
            http_status,
            response: JSON.parse(response),
          });
        }
        return { rows: [], rowCount: exists ? 0 : 1 };
      }

      const [
        session_id,
        seq,
        event_type,
        event_ts,
        received_at,
        payload,
        processing_status,
        http_status,
        response,
      ] = params;
      if (targetState.events.some((e) => e.session_id === session_id && e.seq === seq)) {
        const err = new Error('duplicate key value violates unique constraint');
        err.code = '23505';
        throw err;
      }
      targetState.events.push({
        session_id,
        seq,
        event_type,
        event_ts,
        received_at,
        payload: JSON.parse(payload),
        processing_status,
        http_status,
        response: JSON.parse(response),
      });
      return { rows: [], rowCount: 1 };
    }

    if (q.startsWith("UPDATE events SET processing_status = 'PROCESSED'")) {
      const [session_id, seq, http_status, response] = params;
      const row = targetState.events.find(
        (e) => e.session_id === session_id && e.seq === seq
      );
      if (row) {
        row.processing_status = 'PROCESSED';
        row.http_status = http_status;
        row.response = JSON.parse(response);
      }
      return { rows: [], rowCount: row ? 1 : 0 };
    }

    if (
      q.startsWith('SELECT seq, event_type, payload, processing_status, http_status, response FROM events')
    ) {
      const row = targetState.events.find(
        (e) => e.session_id === params[0] && e.seq === params[1]
      );
      return { rows: row ? [clone(row)] : [], rowCount: row ? 1 : 0 };
    }

    if (
      q.startsWith(
        "SELECT seq, event_type, payload, processing_status FROM events WHERE session_id = $1 AND seq = $2 AND processing_status = 'PENDING'"
      )
    ) {
      const row = targetState.events.find(
        (e) =>
          e.session_id === params[0] &&
          e.seq === params[1] &&
          e.processing_status === 'PENDING'
      );
      return { rows: row ? [clone(row)] : [], rowCount: row ? 1 : 0 };
    }

    if (q.startsWith('SELECT MIN(seq) AS min_seq FROM events')) {
      const seqs = targetState.events
        .filter(
          (e) =>
            e.session_id === params[0] &&
            e.seq > params[1] &&
            e.processing_status === 'PENDING'
        )
        .map((e) => e.seq);
      const minSeq = seqs.length > 0 ? Math.min(...seqs) : null;
      return { rows: [{ min_seq: minSeq }], rowCount: 1 };
    }

    if (q.startsWith('SELECT payload, response FROM events')) {
      const rows = targetState.events
        .filter(
          (e) =>
            e.session_id === params[0] &&
            e.seq < params[1] &&
            e.processing_status === 'PROCESSED' &&
            (e.http_status === null || e.http_status === undefined || e.http_status === 200)
        )
        .sort((a, b) => a.seq - b.seq)
        .map((e) => ({ payload: clone(e.payload), response: clone(e.response) }));
      return { rows, rowCount: rows.length };
    }

    if (q.startsWith('SELECT payload FROM events WHERE session_id = $1 AND seq = $2')) {
      const row = targetState.events.find(
        (e) => e.session_id === params[0] && e.seq === params[1]
      );
      return { rows: row ? [{ payload: clone(row.payload) }] : [], rowCount: row ? 1 : 0 };
    }

    // HOLDS
    if (q.startsWith('SELECT COUNT(*)::int AS cnt FROM holds h')) {
      const [sessionId, eventTs] = params;
      const toDhakaHourKey = (ts) => {
        const d = new Date(new Date(ts).getTime() + 6 * 3600 * 1000);
        return `${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}-${d.getUTCHours()}`;
      };
      const targetHour = toDhakaHourKey(eventTs);
      const cnt = targetState.holds.filter((h) => {
        if (h.session_id !== sessionId) return false;
        const ev = targetState.events.find(
          (e) => e.session_id === sessionId && e.seq === h.ref_seq
        );
        if (!ev || !ev.event_ts) return false;
        return toDhakaHourKey(ev.event_ts) === targetHour;
      }).length;
      return { rows: [{ cnt }], rowCount: 1 };
    }

    if (q.startsWith('INSERT INTO holds')) {
      const [session_id, ref_seq, account_id, amount, created_at] = params;
      const row = {
        id: targetState.nextHoldId++,
        session_id,
        ref_seq,
        account_id,
        amount,
        status: 'OPEN',
        created_at,
        resolved_at: null,
      };
      targetState.holds.push(row);
      return { rows: [clone(row)], rowCount: 1 };
    }

    if (q.startsWith('SELECT * FROM holds WHERE session_id = $1 AND ref_seq = $2')) {
      const row = targetState.holds.find(
        (h) => h.session_id === params[0] && h.ref_seq === params[1]
      );
      return { rows: row ? [clone(row)] : [], rowCount: row ? 1 : 0 };
    }

    if (q.startsWith('UPDATE holds SET status = $3, resolved_at = $4')) {
      const [session_id, ref_seq, status, resolved_at] = params;
      const row = targetState.holds.find(
        (h) => h.session_id === session_id && h.ref_seq === ref_seq
      );
      if (row) {
        row.status = status;
        row.resolved_at = resolved_at;
      }
      return { rows: [], rowCount: row ? 1 : 0 };
    }

    // LEDGER ENTRIES
    if (q.startsWith('INSERT INTO ledger_entries')) {
      const [session_id, account_id, ref_seq, entry_type, amount] = params;
      const row = {
        id: targetState.nextLedgerId++,
        session_id,
        account_id,
        ref_seq,
        entry_type,
        amount,
        created_at: new Date().toISOString(),
      };
      targetState.ledger_entries.push(row);
      return { rows: [clone(row)], rowCount: 1 };
    }

    if (q.startsWith('SELECT * FROM ledger_entries')) {
      const rows = targetState.ledger_entries
        .filter((l) => l.session_id === params[0] && l.account_id === params[1])
        .sort((a, b) => a.id - b.id);
      return { rows: clone(rows), rowCount: rows.length };
    }

    // FRAUDULENT PAYEES
    if (q.startsWith('SELECT payee_account_id FROM fraudulent_payees')) {
      const rows = targetState.fraudulent_payees
        .filter((f) => f.session_id === params[0])
        .map((f) => ({ payee_account_id: f.payee_account_id }));
      return { rows, rowCount: rows.length };
    }

    if (q.startsWith('INSERT INTO fraudulent_payees')) {
      const [session_id, payee_account_id, confirmed_at] = params;
      if (
        !targetState.fraudulent_payees.some(
          (f) => f.session_id === session_id && f.payee_account_id === payee_account_id
        )
      ) {
        targetState.fraudulent_payees.push({
          session_id,
          payee_account_id,
          confirmed_at,
        });
      }
      return { rows: [], rowCount: 1 };
    }

    throw new Error(`MockDB unhandled query: ${q}`);
  }

  const pool = {
    async query(sql, params) {
      return executeQuery(state, sql, params);
    },
    async connect() {
      let inTx = false;
      let txState = null;

      return {
        async query(sql, params) {
          const q = sql.trim().toUpperCase();
          if (q === 'BEGIN') {
            inTx = true;
            txState = clone(state);
            return { rows: [], rowCount: 0 };
          }
          if (q === 'COMMIT') {
            if (inTx && txState) {
              state = txState;
            }
            inTx = false;
            txState = null;
            return { rows: [], rowCount: 0 };
          }
          if (q === 'ROLLBACK') {
            inTx = false;
            txState = null;
            return { rows: [], rowCount: 0 };
          }
          return executeQuery(inTx ? txState : state, sql, params);
        },
        release() {},
      };
    },
    async end() {},
    getState() {
      return clone(state);
    },
    reset,
    injectQueryError,
  };

  return pool;
}

module.exports = {
  createMockDb,
};
