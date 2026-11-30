// Per-request nonce CSP (Next applies the nonce to its own scripts; the root
// layout reads x-nonce for the window.__ENV script). Styles stay
// 'unsafe-inline': React style={} attributes can't carry a nonce, and style
// injection is far lower risk than script. Images allow any https host for
// news thumbnails (rendered with referrerPolicy="no-referrer").
// SSO sign-in is a form POST that redirects to the IdP — form-action must allow
// it. Parsed once: a malformed issuer must not throw on every request (that
// would 500 every route, /api/health included).
const idpOrigin = (() => {
  const issuer = process.env.AUTH_AUTHENTIK_ISSUER;
  if (!issuer) return "";
  try {
    return ` ${new URL(issuer).origin}`;
  } catch {
    console.warn(`[proxy] AUTH_AUTHENTIK_ISSUER is not a valid URL; leaving it out of the CSP`);
    return "";
  }
})();

// https as the browser sees it: the Cloudflare tunnel / ingress terminates TLS
// and forwards plain http with x-forwarded-proto. Only an https page may ask for
// upgrade-insecure-requests — on http://<lan-ip>:3000 it would rewrite the
// page's own assets to https and the page would load without JS/CSS.
export function isHttps(headers: Headers, urlProtocol: string): boolean {
  const forwarded = headers.get("x-forwarded-proto")?.split(",")[0].trim();
  return (forwarded ?? urlProtocol.replace(":", "")) === "https";
}

export function contentSecurityPolicy(nonce: string, https: boolean): string {
  const dev = process.env.NODE_ENV === "development";
  const idp = idpOrigin;
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    `form-action 'self'${idp}`,
    "frame-ancestors 'none'",
    ...(https && !dev ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
}
