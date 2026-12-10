const { ACK_RESPONSE, REASON_CODES } = require('../../utils/constants');

function buildAckResponse() {
  return {
    decision: ACK_RESPONSE.decision,
    reason_codes: [...ACK_RESPONSE.reason_codes],
    matched_rules: [...ACK_RESPONSE.matched_rules],
    actions: [...ACK_RESPONSE.actions],
  };
}

function buildDecisionResponse({
  decision,
  reason_codes,
  matched_rules,
  actions,
  balance_after,
  facts,
  explanation,
}) {
  const response = {
    decision,
    reason_codes: reason_codes && reason_codes.length > 0 ? reason_codes : [REASON_CODES.NONE],
    matched_rules: matched_rules || [],
    actions: actions || [],
    balance_after,
  };

  if (facts !== undefined) {
    response.facts = facts;
  }

  response.explanation = explanation || '';
  return response;
}

module.exports = {
  buildAckResponse,
  buildDecisionResponse,
};
