// Values required by the validated server environment when unit tests import
// modules that use the Salesforce field map. Never use real secrets in tests.
process.env.NODE_ENV = "test";
process.env.APP_URL = "http://localhost:3000";
process.env.AUTH_SESSION_SECRET = "test-session-secret-at-least-32-characters";
process.env.TOKEN_ENCRYPTION_KEY = "dGVzdC1lbmNyeXB0aW9uLWtleS1mb3ItdW5pdC10ZXN0cw==";
process.env.DATABASE_URL = "postgresql://postgres:postgres@localhost:5432/campaign_manager?schema=public";
