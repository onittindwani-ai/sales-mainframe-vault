const winston = require('winston');

const logger = winston.createLogger({
  level: 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.json()
  ),
  transports: [
    new winston.transports.Console({
      format: winston.format.simple(), // Easier to read in console
    }),
    new winston.transports.File({ filename: 'scraper.log' }),
  ],
});

module.exports = logger;
