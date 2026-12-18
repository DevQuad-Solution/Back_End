import { CorsOptions } from 'cors';

// Set ALLOWED_ORIGINS on Render as a comma separated list, for example:
// https://app.slashit.com.ng,https://admin.slashit.com.ng,https://attendant.slashit.com.ng
const fromEnv = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);

const allowedOrigins: string[] = [
  'http://localhost:5173',
  'http://localhost:5174',
  'http://localhost:5175',
  ...fromEnv,
];

const corsOptions: CorsOptions = {
  origin: (origin, callback) => {
    // No origin: server to server calls, webhooks, curl
    if (!origin) return callback(null, true);
    if (allowedOrigins.includes(origin)) return callback(null, true);
    return callback(new Error('Not allowed by CORS'));
  },
  credentials: true,
  optionsSuccessStatus: 200,
  methods: ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
};

export default corsOptions;
