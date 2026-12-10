async function processDecision(req, res) {
  return res.status(501).json({
    error: 'NOT_IMPLEMENTED',
    message: 'Decision processing is not implemented yet.',
  });
}

module.exports = {
  processDecision,
};
