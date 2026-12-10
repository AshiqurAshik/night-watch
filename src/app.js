const express = require('express');

const healthRoutes = require('./routes/health.routes');
const decideRoutes = require('./routes/decide.routes');
const errorMiddleware = require('./middleware/error.middleware');

const app = express();

app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));

// API routes
app.use('/health', healthRoutes);
app.use('/decide', decideRoutes);

// Handle unknown routes
app.use((req, res) => {
  res.status(404).json({
    error: 'NOT_FOUND',
    message: 'Route not found',
  });
});

// Central error handler
app.use(errorMiddleware);

module.exports = app;
