const pool = require('../config/database');

async function checkHealth(req, res, next) {
  try {
    await pool.query('SELECT 1');

    return res.status(200).json({
      status: 'ok',
    });
  } catch (error) {
    next(error);
  }
}

module.exports = {
  checkHealth,
};