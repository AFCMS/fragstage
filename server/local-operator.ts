import type { Context, Next } from "hono";

export async function localOperator(c: Context, next: Next) {
  const url = new URL(c.req.url);
  if (
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    (c.req.method !== "GET" && c.req.method !== "HEAD" && c.req.header("Origin") !== url.origin)
  ) {
    return c.json({ error: "Use the organizer controls from their local web address." }, 403);
  }
  c.header("Cache-Control", "no-store");
  await next();
}
