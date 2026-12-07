import type { Doc } from "./secrets.js";

/**
 * A second corpus, written after the value checks were tuned on the first and
 * never tuned against. Its numbers are the honest estimate. The test records
 * what it scores and does not demand a perfect one.
 */
const s = (...parts: string[]): { secret: string } => ({ secret: parts.join("") });

export const HELD_OUT_SECRETS: Doc[] = [
  { name: "terraform tfvars", pieces: [
    "db_password = \"", s("Vq3#nL8zR2wK"), "\"\nregion = \"us-east-1\"\n",
    "datadog_api_key = \"", s("3f8a1c9e7b2d4f6a0c5e8b1d9a7f2c4e"), "\"\n",
  ] },
  { name: "docker login transcript", pieces: [
    "$ echo ", s("ghp", "_Wm4Xq8Zt2Lp6Rn9Kv3Yc7Bd1Fh5Jg0Ns4Aej"), " | docker login ghcr.io -u bot --password-stdin\nLogin Succeeded\n",
  ] },
  { name: "rails credentials dump", pieces: [
    "secret_key_base: ", s("a7c3e9f1b5d2468e0c9a7b3f1d5e2c8a4b6f0e9d1c3a5b7e"), "\n",
    "aws:\n  access_key_id: ", s("AKIA", "R4NDQ8ZT2LP6MW9K"), "\n",
  ] },
  { name: "mysql url in a log", pieces: [
    "connecting to mysql://reporting:", s("h8Kq2Vn5Tz9x"), "@10.0.3.12:3306/reports\n",
  ] },
  { name: "slack app token", pieces: [
    "SLACK_APP_TOKEN=", s("xapp", "-1-A04Q8ZT2LP6-5839201746-q8Zt4Lm2Vz7Rn3Kp"), "\n",
  ] },
  { name: "basic auth in python", pieces: [
    "requests.get(url, headers={\"Authorization\": \"Basic ", s("c3ZjOlEzdlo5bUs0eFQ3cA=="), "\"})\n",
  ] },
  { name: "session token in json", pieces: [
    "{\"sessionToken\":\"", s("Fq9Lm2Xz7Vr4Kt8Nw3Bc"), "\",\"expires\":3600}\n",
  ] },
  { name: "passphrase in yaml", pieces: [
    "signing:\n  key_password: ", s("m4Rk!9vQ2zT"), "\n",
  ] },
  // Written with the local-host rule and not tuned against: random passwords
  // a local box still has to keep hidden.
  { name: "generated passwords on loopback", pieces: [
    "MONGO_URL=mongodb://root:", s("V7x", "Kq2mZ9tLw4Rn8Bc3"), "@127.0.0.1:27017/admin\n",
    "amqp://svc:", s("aG9kL2", "xQ7vZ4mN8pR3tW6y"), "@rabbitmq:5672/\n",
  ] },
];

export const HELD_OUT_BAIT: { name: string; text: string }[] = [
  { name: "go and java", text: [
    "type Config struct { APIKey string `env:\"API_KEY\"`; Password string }",
    "cfg.Password = os.Getenv(\"DB_PASSWORD\")",
    "private String apiKey;",
    "@Value(\"${app.secret}\") private String secret;",
    "String password = System.getenv(\"PASSWORD\");",
    "if err := validatePassword(password); err != nil {",
  ].join("\n") },
  { name: "helm and github actions", text: [
    "      - run: npm publish",
    "        env:",
    "          NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}",
    "auth:",
    "  existingSecret: \"\"",
    "  password: \"\"",
    "  secretKeys:",
    "    adminPasswordKey: postgres-password",
  ].join("\n") },
  { name: "sql and migrations", text: [
    "ALTER TABLE users ADD COLUMN password_hash text NOT NULL;",
    "UPDATE api_keys SET secret_hash = $1 WHERE id = $2",
    "CREATE INDEX api_keys_prefix ON api_keys (prefix);",
    "password_updated_at: 2026-11-30T10:00:00Z",
  ].join("\n") },
  { name: "agent tool output", text: [
    "src/auth/password.ts:12: export function hashPassword(password: string): Promise<string> {",
    "test/fixtures/users.json:3:   \"password\": \"correct-horse-battery-staple\",",
    "README.md:40: Set `MEMOAR_API_KEY=<key from settings>` before running.",
    "Found 3 matches for `secret` in 2 files.",
    "access_key_id: AKIA****************",
    "client_secret_expires_at: 0",
  ].join("\n") },
  { name: "urls", text: [
    "git clone https://github.com/acme/api.git",
    "postgres://readonly@replica.internal/app",
    "redis://default:${REDIS_PASSWORD}@redis:6379",
    "amqp://user:pass@rabbit:5672",
    "https://registry.npmjs.org/:_authToken=${NPM_TOKEN}",
  ].join("\n") },
  { name: "local urls", text: [
    "mysql://wp:wordpress1@mysql:3306/wp",
    "mongodb://admin:mongo2024@0.0.0.0:27017",
    "redis://:localredis@host.docker.internal:6379",
    "amqp://app:rabbitpw@[::1]:5672",
    "postgres://ci:ci_pass_42@127.0.0.2/ci",
    "postgres://dev:Devpass2025!@localhost/dev",
  ].join("\n") },
];
