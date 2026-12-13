import http from "node:http";

const session = { access_token: "fixture-access", refresh_token: "fixture-refresh", expires_in: 3600 };
const account = { id: "17000000-0000-4000-8000-000000000001", email: "test@example.invalid" };
const verifierChallenges = new Set();
http.createServer(async (request, response) => {
  const url = new URL(request.url, "http://127.0.0.1");
  const origin = request.headers.origin;
  if (origin === process.env.TEST_FRONTEND_ORIGIN) {
    response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  }
  const finish = (code, value) => {
    response.writeHead(code, { "Content-Type": "application/json" });
    response.end(JSON.stringify(value));
  };
  if (request.method === "OPTIONS" || url.pathname === "/health") return finish(200, {});
  if (url.pathname === "/api/v1/workspaces") return finish(200, { items: [] });
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
  const validToken = request.headers.authorization === "Bearer fixture-access";
  if (url.pathname === "/auth/v1/signup" && body.email === account.email &&
      body.password && body.code_challenge_method === "s256" && body.code_challenge) return finish(200, account);
  if (url.pathname === "/auth/v1/recover" && body.code_challenge && url.searchParams.get("redirect_to")?.includes("/reset-password")) {
    verifierChallenges.add(body.code_challenge);
    return finish(200, {});
  }
  if (url.pathname === "/auth/v1/token") {
    const grant = url.searchParams.get("grant_type");
    if (grant === "password" && body.email === account.email && body.password === "example-test-password") return finish(200, session);
    if (grant === "pkce" && body.auth_code === "fixture-code" && body.code_verifier) {
      const { createHash } = await import("node:crypto");
      if (verifierChallenges.delete(createHash("sha256").update(body.code_verifier).digest("base64url"))) return finish(200, session);
    }
    return finish(401, {});
  }
  if (url.pathname === "/auth/v1/user") return finish(validToken ? 200 : 401, account);
  if (url.pathname === "/auth/v1/logout") return finish(validToken ? 200 : 401, {});
  finish(404, {});
}).listen(Number(process.env.PLAYWRIGHT_AUTH_PORT || 3101), "127.0.0.1");
