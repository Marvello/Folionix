import { NextResponse, type NextRequest } from "next/server";
import { auth } from "@/lib/auth";
import { contentSecurityPolicy, isHttps } from "@/lib/csp";

export async function proxy(request: NextRequest) {
  const session = await auth();
  const path = request.nextUrl.pathname;
  // /api/weekly-reviews and /mcp are token-guarded in the route itself (bearer),
  // not by the session gate — the /aireview loop and MCP clients call them headlessly.
  const isPublic =
    path.startsWith("/login") ||
    path.startsWith("/api/auth") ||
    path.startsWith("/api/weekly-reviews") ||
    path === "/mcp" ||
    path === "/api/health";

  if (!session && !isPublic) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    return NextResponse.redirect(url);
  }

  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const csp = contentSecurityPolicy(nonce, isHttps(request.headers, request.nextUrl.protocol));
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", csp);
  return response;
}

export const config = {
  // Everything goes through the gate except Next's build assets and the public
  // brand files the login page needs. (A generic image-suffix exclusion would
  // let any route ending in .png skip auth.)
  matcher: ["/((?!_next/static|_next/image|favicon\\.ico$|icon\\.svg$|logo/).*)"],
};
