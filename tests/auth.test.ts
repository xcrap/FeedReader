import { describe, expect, test, setSystemTime } from "bun:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { openLibrary } from "../src/db";
import { reader } from "../src/app";
import type { GoogleFetch } from "../src/auth";

const issuer = "https://accounts.google.com";
const origin = "https://reader.example.org";
const email = "reader@example.org";
const config = {
  AUTH_PUBLIC_URL: origin,
  ALLOWED_EMAIL: email,
  GOOGLE_CLIENT_ID: "test-client",
  GOOGLE_CLIENT_SECRET: "test-only",
  NODE_ENV: "production",
};
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
const cookie = (r: Response) =>
  r.headers.get("set-cookie")?.split(";")[0] || "";
async function fixture(
  changes: Record<string, unknown> = {},
  badSignature = false,
) {
  let nonce = "",
    challenge = "",
    verifierOK = false;
  const provider: GoogleFetch = async (input, init) => {
    const path = new URL(input).pathname;
    if (path === "/.well-known/openid-configuration")
      return Response.json({
        issuer,
        authorization_endpoint: issuer + "/authorize",
        token_endpoint: issuer + "/token",
        jwks_uri: issuer + "/keys",
        id_token_signing_alg_values_supported: ["RS256"],
      });
    if (path === "/keys")
      return Response.json({
        keys: [
          {
            ...keys.publicKey.export({ format: "jwk" }),
            kid: "test",
            alg: "RS256",
            use: "sig",
          },
        ],
      });
    if (path !== "/token") throw new Error("Unexpected request");
    const params = new URLSearchParams(String(init?.body));
    verifierOK =
      createHash("sha256")
        .update(params.get("code_verifier") || "")
        .digest("base64url") === challenge;
    const iat = Math.floor(Date.now() / 1000);
    const claims = {
      email,
      email_verified: true,
      hd: "example.org",
      iss: issuer,
      aud: config.GOOGLE_CLIENT_ID,
      iat,
      exp: iat + 300,
      nonce,
      sub: "test-user",
      ...changes,
    };
    const payload =
      encode({ alg: "RS256", kid: "test" }) + "." + encode(claims);
    const signature = badSignature
      ? Buffer.alloc(256)
      : sign("sha256", Buffer.from(payload), keys.privateKey);
    return Response.json({
      token_type: "Bearer",
      access_token: "test-only",
      id_token: payload + "." + signature.toString("base64url"),
    });
  };
  const lib = openLibrary(":memory:");
  const { app } = reader(lib, config, provider);
  const start = await app.request("/auth/google", {
    method: "POST",
    headers: { origin },
  });
  const params = new URL(start.headers.get("location")!).searchParams;
  nonce = params.get("nonce")!;
  challenge = params.get("code_challenge")!;
  expect(params.get("scope")).toBe("openid email");
  expect(params.get("redirect_uri")).toBe(origin + "/auth/google/callback");
  expect(params.get("code_challenge_method")).toBe("S256");
  expect(nonce).toBeTruthy();
  const finish = (state = params.get("state")!) =>
    app.request("/auth/google/callback?code=test&state=" + state, {
      headers: { cookie: cookie(start) },
    });
  return { app, lib, finish, verified: () => verifierOK };
}

describe("Google sign in", () => {
  test("accepts only a valid single use flow and revokes sessions on logout", async () => {
    const { app, lib, finish, verified } = await fixture();
    expect((await finish("incorrect")).headers.get("location")).toBe(
      "/?login=expired",
    );
    const response = await finish();
    expect(verified()).toBeTrue();
    expect(response.headers.get("location")).toBe("/");
    const header = response.headers
      .getSetCookie()
      .find((s) => s.startsWith("__Host-feedreader-session="))!;
    for (const attr of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/"])
      expect(header).toContain(attr);
    const headers = { cookie: header.split(";")[0]!, origin };
    expect((await finish()).headers.get("location")).toBe("/?login=expired");
    expect((await app.request("/api/library", { headers })).status).toBe(200);
    expect(
      (
        await app.request("/api/logout", {
          method: "POST",
          headers: { ...headers, origin: "https://other.example.org" },
        })
      ).status,
    ).toBe(403);
    expect(
      (await app.request("/api/logout", { method: "POST", headers })).status,
    ).toBe(200);
    expect((await app.request("/api/library", { headers })).status).toBe(401);
    lib.db.close();
  });
  test("cookie and stored session expire exactly seven days after login", async () => {
    const { app, lib, finish } = await fixture();
    const start = Date.now();
    try {
      setSystemTime(start);
      const response = await finish();
      const session = response.headers
        .getSetCookie()
        .find((s) => s.startsWith("__Host-feedreader-session="))!;
      expect(session).toContain("Max-Age=604800");
      const headers = { cookie: session.split(";")[0]! };
      const expiry = start + 604800000;
      expect(lib.db.query("SELECT expires FROM sessions").get()).toEqual({
        expires: expiry,
      });
      setSystemTime(expiry - 1000);
      expect((await app.request("/api/library", { headers })).status).toBe(200);
      setSystemTime(expiry);
      expect((await app.request("/api/library", { headers })).status).toBe(401);
    } finally {
      setSystemTime();
      lib.db.close();
    }
  });
  test("same origin form posts keep their origin and reject a missing origin", async () => {
    const lib = openLibrary(":memory:");
    const { app } = reader(lib, config);
    expect((await app.request("/")).headers.get("referrer-policy")).toBe(
      "same-origin",
    );
    expect((await app.request("/auth/google", { method: "POST" })).status).toBe(
      403,
    );
    lib.db.close();
  });
  for (const [label, claims] of Object.entries({
    "another account": { email: "someone@example.org" },
    "unverified address": { email_verified: false },
    "different Workspace": { hd: "other.example.org" },
    "missing Workspace": { hd: undefined },
    "wrong audience": { aud: "another-client" },
    "wrong nonce": { nonce: "different" },
    "invalid signature": {},
  })) {
    test("rejects " + label, async () => {
      const { finish, lib } = await fixture(
        claims,
        label === "invalid signature",
      );
      const r = await finish();
      expect(r.headers.get("location")).toMatch(/login=(failed|denied)/);
      expect(lib.db.query("SELECT * FROM sessions").all()).toHaveLength(0);
      lib.db.close();
    });
  }
  test("a guest cannot read private data or change subscriptions", async () => {
    const lib = openLibrary(":memory:");
    const { app } = reader(lib, {
      AUTH_PUBLIC_URL: origin,
      ALLOWED_EMAIL: email,
    });
    for (const path of [
      "library",
      "status?feeds=0",
      "export",
      "articles/1",
      "images/1",
      "images/1?size=card&v=1",
      "icons/1",
    ]) {
      expect((await app.request("/api/" + path)).status).toBe(401);
    }
    for (const path of ["feeds", "refresh", "import"]) {
      expect(
        (
          await app.request("/api/" + path, {
            method: "POST",
            headers: { origin },
          })
        ).status,
      ).toBe(401);
    }
    expect(await (await app.request("/api/me")).json()).toEqual({
      email: null,
    });
    expect(
      (
        await app.request("/auth/google", {
          method: "POST",
          headers: { origin },
        })
      ).headers.get("location"),
    ).toBe("/?login=setup");
    lib.db.close();
  });
});
