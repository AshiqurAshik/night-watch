const express = require('express');
const router = express.Router();

const validateRequest = require('../middleware/validation.middleware');
const decideController = require('../controllers/decide.controller');

router.post('/', validateRequest, decideController.processDecision);

module.exports = router;