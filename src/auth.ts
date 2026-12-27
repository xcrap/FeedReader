import { previousNamespace } from "./legacy";
import { Hono, type Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import * as oidc from "openid-client";
import type { Library } from "./db";

export function allowed(
  claims: Record<string, unknown> | undefined,
  email: string,
) {
  return (
    !!email &&
    typeof claims?.sub === "string" &&
    !!claims.sub &&
    claims.email_verified === true &&
    typeof claims.email === "string" &&
    claims.email.toLowerCase() === email &&
    claims.hd === email.split("@")[1]
  );
}
export const digest = (token: string) =>
  new Bun.CryptoHasher("sha256").update(token).digest("hex");
export type GoogleFetch = NonNullable<
  oidc.DiscoveryRequestOptions[typeof oidc.customFetch]
>;
export function auth(
  lib: Library,
  env: Record<string, string | undefined> = process.env,
  transport?: GoogleFetch,
) {
  const app = new Hono();
  const origin = new URL(env.AUTH_PUBLIC_URL || "http://localhost:3999");
  const email = env.ALLOWED_EMAIL?.trim().toLowerCase() || "";
  const secure = origin.protocol === "https:";
  if (
    (!secure &&
      (env.NODE_ENV === "production" || origin.hostname !== "localhost")) ||
    !/^[^\s@]+@[^\s@]+$/.test(email)
  )
    throw new Error("Check AUTH_PUBLIC_URL and ALLOWED_EMAIL");
  const options = {
    httpOnly: true,
    secure,
    sameSite: "Lax" as const,
    path: "/",
  };
  const prefix = secure ? "__Host-feedreader-" : "feedreader-";
  const previousSession =
    (secure ? "__Host-" : "") + previousNamespace + "-session";
  const session = prefix + "session",
    stateKey = prefix + "state";
  const flows = new Map<
    string,
    { nonce: string; verifier: string; expires: number }
  >();
  const callback = new URL("/auth/google/callback", origin);
  const id = env.GOOGLE_CLIENT_ID,
    secret = env.GOOGLE_CLIENT_SECRET;
  let configuration: Promise<oidc.Configuration> | undefined;
  function google() {
    if (!id || !secret) throw new Error("Google sign in is unavailable");
    return (configuration ??= oidc
      .discovery(
        new URL("https://accounts.google.com"),
        id,
        secret,
        undefined,
        {
          timeout: 10,
          [oidc.customFetch]: transport,
          execute: [oidc.enableNonRepudiationChecks],
        },
      )
      .catch((err) => {
        configuration = undefined;
        throw err;
      }));
  }
  function sessionExpiry(c: Context) {
    const current = getCookie(c, session);
    const token = current ?? getCookie(c, previousSession);
    if (!token) return;
    const expires = lib.db
      .query<{ expires: number }, [string, string, number]>(
        "SELECT expires FROM sessions WHERE hash=? AND identity=? AND expires>?",
      )
      .get(digest(token), email, Date.now())?.expires;
    // Keep the original deadline. A name change must not extend a session.
    if (!current && expires) {
      setCookie(c, session, token, { ...options, expires: new Date(expires) });
      deleteCookie(c, previousSession, options);
    }
    return expires;
  }
  app.use("*", async (c, next) => {
    c.header("Cache-Control", "private, no-store");
    if (
      c.req.method !== "GET" &&
      c.req.method !== "HEAD" &&
      c.req.header("origin") !== origin.origin
    )
      return c.json({ error: "Invalid origin" }, 403);
    await next();
  });
  app.get("/api/me", (c) => {
    const expires = sessionExpiry(c);
    // Older builds let browsers reuse private images for a day, including
    // on devices where the offline worker was never installed. Clear only
    // the HTTP cache, leaving unrelated site settings and cookies alone.
    if (!expires) c.header("Clear-Site-Data", '"cache"');
    return c.json(
      expires ? { email, name: env.DISPLAY_NAME, expires } : { email: null },
    );
  });
  app.post("/auth/google", async (c) => {
    if (!id || !secret) return c.redirect("/?login=setup", 303);
    const now = Date.now();
    for (const [key, flow] of flows) if (flow.expires <= now) flows.delete(key);
    flows.delete(getCookie(c, stateKey) || "");
    if (flows.size >= 500) return c.redirect("/?login=busy", 303);
    try {
      const config = await google();
      const state = oidc.randomState(),
        nonce = oidc.randomNonce(),
        verifier = oidc.randomPKCECodeVerifier();
      const url = oidc.buildAuthorizationUrl(config, {
        redirect_uri: callback.href,
        scope: "openid email",
        state,
        nonce,
        prompt: "select_account",
        code_challenge_method: "S256",
        code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      });
      flows.set(state, { nonce, verifier, expires: now + 600000 });
      setCookie(c, stateKey, state, { ...options, maxAge: 600 });
      return c.redirect(url.href, 303);
    } catch {
      return c.redirect("/?login=failed", 303);
    }
  });
  app.get("/auth/google/callback", async (c) => {
    const state = getCookie(c, stateKey) || "";
    const flow = flows.get(state);
    if (!flow || flow.expires <= Date.now() || state !== c.req.query("state"))
      return c.redirect("/?login=expired", 303);
    flows.delete(state);
    deleteCookie(c, stateKey, options);
    const url = new URL(callback);
    url.search = new URL(c.req.url).search;
    try {
      const tokens = await oidc.authorizationCodeGrant(await google(), url, {
        expectedNonce: flow.nonce,
        expectedState: state,
        pkceCodeVerifier: flow.verifier,
        idTokenExpected: true,
      });
      if (!allowed(tokens.claims(), email))
        return c.redirect("/?login=denied", 303);
      const token = oidc.randomState(),
        seconds = 7 * 86400;
      lib.db
        .query("DELETE FROM sessions WHERE expires<=? OR hash=?")
        .run(
          Date.now(),
          digest(getCookie(c, session) || getCookie(c, previousSession) || ""),
        );
      lib.db
        .query("INSERT INTO sessions VALUES (?,?,?)")
        .run(digest(token), Date.now() + seconds * 1000, email);
      if (getCookie(c, previousSession))
        deleteCookie(c, previousSession, options);
      setCookie(c, session, token, { ...options, maxAge: seconds });
      return c.redirect("/", 303);
    } catch {
      return c.redirect("/?login=failed", 303);
    }
  });
  app.use("/api/*", async (c, next) => {
    if (!sessionExpiry(c)) {
      c.header("Clear-Site-Data", '"cache"');
      return c.json({ error: "Sign in required" }, 401);
    }
    await next();
  });
  app.post("/api/logout", (c) => {
    lib.db
      .query("DELETE FROM sessions WHERE hash=?")
      .run(
        digest(getCookie(c, session) || getCookie(c, previousSession) || ""),
      );
    deleteCookie(c, session, options);
    c.header("Clear-Site-Data", '"cache"');
    if (getCookie(c, previousSession))
      deleteCookie(c, previousSession, options);
    return c.json({ ok: true });
  });
  return app;
}
