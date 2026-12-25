const allowedOrigins = new Set((process.env.CORS_ORIGINS || '')
  .split(',').map(origin => origin.trim()).filter(Boolean));

function allowsOrigin(origin) {
  return !origin || allowedOrigins.has(origin);
}

const corsOptions = {
  origin: (origin, callback) => callback(null, allowsOrigin(origin)),
  credentials: true,
};

module.exports = { allowsOrigin, corsOptions };
