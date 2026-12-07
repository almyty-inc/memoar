/**
 * Documents with planted secrets, for the precision and recall benchmark.
 *
 * Every secret is fake and is joined from parts at run time, so no file in the
 * repository holds a string a push-protection scanner would flag. A `Doc` is a
 * list of plain text and `{ secret }` pieces. The benchmark knows where each
 * planted secret sits and counts a finding as right when it overlaps one.
 */
export type Piece = string | { secret: string };
export type Doc = { name: string; pieces: Piece[] };

const s = (...parts: string[]): { secret: string } => ({ secret: parts.join("") });

export const SECRET_DOCS: Doc[] = [
  { name: "aws credentials file", pieces: [
    "[default]\naws_access_key_id = ", s("AKIA", "Q7ZT2MNX4RPLW8KD"),
    "\naws_secret_access_key = ", s("wJa9rXUtnF3MI7K", "7MDENGbPxRfiCYz8Lq2Vt4Hn"), "\nregion = eu-central-1\n",
  ] },
  { name: "github tokens in a shell session", pieces: [
    "$ export GH_TOKEN=", s("ghp", "_8hK2mQ9xT4vL7nR3pW6zB1cY5dF0gJ2sA8eU"),
    "\n$ gh auth status\n✓ Logged in to github.com\n$ git remote set-url origin https://x:", s("github_pat", "_11ABCDEF0Q9xT4vL7nR3pW_6zB1cY5dF0gJ2sA8eU4kM7"), "@github.com/acme/api.git\n",
  ] },
  { name: "gitlab and slack in a CI log", pieces: [
    "Using token ", s("glpat", "-Xy7Kq2Lm9Nz4Rt6Vw1Bc"), " for registry\n",
    "SLACK_BOT_TOKEN=", s("xox", "b-2148305116-7395023842-Kq9Xt4Lm2Vz7Rn"), "\n",
    "posting to https://hooks.slack.com/services/", s("T02FKX7Q9/B05MZL2N8/q8Zt4Lm2Vz7Rn3Kp9Xw6Yc1D"), "\n",
  ] },
  { name: "stripe and openai in .env", pieces: [
    "STRIPE_SECRET_KEY=", s("sk", "_live_51Hq8Zt4Lm2Vz7Rn3Kp9Xw6Yc"), "\n",
    "STRIPE_WEBHOOK_SECRET=", s("whsec", "_q8Zt4Lm2Vz7Rn3Kp9Xw6Yc1Dh5F"), "\n",
    "OPENAI_API_KEY=", s("sk", "-proj-Q8zT4lM2vZ7rN3kP9xW6yC1dH5fJ0gL2"), "\n",
    "ANTHROPIC_API_KEY=", s("sk", "-ant-api03-Zq8T4lM2vZ7rN3kP9xW6yC1dH5fJ0gL2sA8eU"), "\n",
  ] },
  { name: "package registry tokens", pieces: [
    "//registry.npmjs.org/:_authToken=", s("npm", "_Q8zT4lM2vZ7rN3kP9xW6yC1dH5fJ0gL2sA8e"), "\n",
    "[pypi]\nusername = __token__\npassword = ", s("pypi", "-AgEIcHlwaS5vcmcCJDQ4", "Zq8T4lM2vZ7rN3kP9xW6yC1dH5fJ0gL2sA8eU4kM7nB3"), "\n",
    "huggingface-cli login --token ", s("hf", "_Zq8T4lM2vZ7rN3kP9xW6yC1dH5fJ0gL2"), "\n",
  ] },
  { name: "google and sendgrid in code", pieces: [
    "const maps = new Client({ key: \"", s("AIza", "SyQ8zT4lM2vZ7rN3kP9xW6yC1dH5fJ0gL2s"), "\" });\n",
    "GOOGLE_CLIENT_SECRET=", s("GOCSPX", "-Q8zT4lM2vZ7rN3kP9xW6yC1dH5f"), "\n",
    "sgMail.setApiKey('", s("SG", ".Q8zT4lM2vZ7rN3kP9xW6yC.", "C1dH5fJ0gL2sA8eU4kM7nB3vX9qR2tY6wE1zA5cD8hJ"), "');\n",
  ] },
  { name: "private keys in a tool result", pieces: [
    "$ cat deploy/id_ed25519\n", s("-----BEGIN OPENSSH ", "PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ\nQyNTUxOQAAACDq8Zt4Lm2Vz7Rn3Kp9Xw6Yc1Dh5F\n-----END OPENSSH PRIVATE KEY-----"), "\n",
    "tls.key: |\n  ", s("-----BEGIN RSA ", "PRIVATE KEY-----\n  MIIEpAIBAAKCAQEAq8Zt4Lm2Vz7Rn3Kp9Xw6Yc1Dh5F\n  -----END RSA PRIVATE KEY-----"), "\n",
  ] },
  { name: "JWTs in a curl session", pieces: [
    "curl -H \"Authorization: Bearer ", s("eyJ", "hbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.", "eyJzdWIiOiI0MiIsImV4cCI6MTk5OTk5OTk5OX0.", "q8Zt4Lm2Vz7Rn3Kp9Xw6Yc1Dh5F"), "\" https://api.acme.test/v1/me\n",
    "Set-Cookie: session=", s("eyJ", "hbGciOiJSUzI1NiJ9.", "eyJ1aWQiOiI3In0.", "Zq8T4lM2vZ7rN3kP9xW6yC1dH5f"), "; HttpOnly\n",
  ] },
  { name: "connection strings with passwords", pieces: [
    "DATABASE_URL=postgres://app:", s("Xk9mP2vQ7rT4"), "@db.prod.internal:5432/app\n",
    "MONGO_URI=mongodb+srv://svc:", s("N7f2kQ9xLw3p"), "@cluster0.acme.mongodb.net/prod\n",
    "REDIS_URL=rediss://default:", s("q8Zt4Lm2Vz7R"), "@cache.acme.internal:6380/0\n",
    "AMQP_URL=amqps://worker:", s("Lm2Vz7Rn3Kp9"), "@mq.acme.internal/vhost\n",
  ] },
  { name: "random passwords on a local box", pieces: [
    "DATABASE_URL=postgres://app:", s("Qz7#Lm2v", "Rn9!Kp4x"), "@localhost:5432/app\n",
    "REDIS_URL=redis://:", s("9f2c7e1b8d6a3f5e", "0c9b2d7a4f1e8c4f"), "@redis:6379/0\n",
  ] },
  { name: "passwords and secrets as values", pieces: [
    "DB_PASSWORD=", s("Tr0ub4dor&3xQ"), "\n",
    "{\"client_secret\": \"", s("q8Z2vN5kL1mR7tY3wX6c"), "\", \"grant_type\": \"client_credentials\"}\n",
    "export JWT_SECRET=", s("4f9a2c7e1b8d6a3f5e0c9b2d7a4f1e8c"), "\n",
    "  password: \"", s("Gh7!kq2#Lm9z"), "\"\n",
    "smtp_password = ", s("vT3nQ8xK2pL7"), "\n",
  ] },
  { name: "authorization headers", pieces: [
    "Authorization: Basic ", s("YWRtaW46UzNjcjN0UGFzcw=="), "\n",
    "-H 'Authorization: Bearer ", s("7Fj2kL9mQ4xR8vT1nB6p"), "'\n",
    "proxy-authorization: ", s("Zt4Lm2Vz7Rn3Kp9X"), "\n",
  ] },
  { name: "kubernetes secret with string data", pieces: [
    "apiVersion: v1\nkind: Secret\nmetadata:\n  name: api-credentials\ntype: Opaque\nstringData:\n  api_key: ", s("9fK3mQ7xT2vL8nR4pW6z"),
    "\n  db_password: ", s("pW6z9fK3mQ7xT2"), "\n",
  ] },
  { name: "azure and twilio", pieces: [
    "DefaultEndpointsProtocol=https;AccountName=acmeprod;AccountKey=", s("q8Zt4Lm2Vz7Rn3Kp9Xw6Yc1Dh5FjK0gL2sA8eU4kM7nB3vX9qR2tY6wE1zA5cD8hJ3fG7kL2mN9pQ4rS6uV1w=="), ";EndpointSuffix=core.windows.net\n",
    "TWILIO_AUTH_TOKEN=", s("9b2d7a4f1e8c4f9a2c7e1b8d6a3f5e0c"), "\n",
  ] },
];
