"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { getProviders, signIn } from "next-auth/react";
import { Field, PrimaryButton } from "@/components/Form";

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [hasError, setHasError] = useState(false);
  const [ssoDenied, setSsoDenied] = useState(false);
  const [hasAuthentik, setHasAuthentik] = useState(false);
  const [ssoLoading, setSsoLoading] = useState(false);

  useEffect(() => {
    const error = new URLSearchParams(window.location.search).get("error");
    if (error) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time URL read on mount
      if (error === "AccessDenied") setSsoDenied(true);
      else setHasError(true);
    }
    getProviders().then((p) => setHasAuthentik(Boolean(p?.authentik)));
    // Back from Authentik restores this page from bfcache with the spinner
    // still on; reset it so the buttons work again.
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) setSsoLoading(false);
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, []);

  async function handleSso() {
    setSsoLoading(true);
    setHasError(false);
    setSsoDenied(false);
    try {
      // Navigates away to Authentik on success; the spinner stays up until then.
      await signIn("authentik", { redirectTo: "/" });
    } catch {
      setSsoLoading(false);
      setHasError(true);
    }
  }

  async function handleSignIn(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setHasError(false);
    const result = await signIn("credentials", {
      email,
      password,
      redirect: false,
    });
    if (result?.error) {
      setLoading(false);
      setHasError(true);
      return;
    }
    // Full page load on purpose: the proxy and Server Components must see the
    // session cookie signIn just set; a client router push can reuse state
    // rendered while signed out.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign("/");
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-page">
      <form
        onSubmit={handleSignIn}
        className="w-full max-w-sm rounded-xl border border-edge bg-component p-8"
      >
        <Image
          src="/logo/wordmark-transparent.svg"
          alt="Folionix"
          width={160}
          height={55}
          priority
          className="mb-6 h-auto w-40"
        />
        {hasError && (
          <p role="alert" className="mb-4 text-sm text-critical">
            Sign-in failed. Check your email and password.
          </p>
        )}
        {ssoDenied && (
          <p role="alert" className="mb-4 text-sm text-critical">
            This Authentik account has no Folionix access.
          </p>
        )}
        <Field label="Email" className="mb-3">
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            autoComplete="email"
            className="w-full rounded-md border border-edge bg-page px-3 py-2 text-sm focus:border-btn"
          />
        </Field>
        <Field label="Password" className="mb-5">
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            autoComplete="current-password"
            className="w-full rounded-md border border-edge bg-page px-3 py-2 text-sm focus:border-btn"
          />
        </Field>
        <PrimaryButton disabled={loading || ssoLoading} className="w-full">
          {loading ? "Signing in…" : "Sign in"}
        </PrimaryButton>
        {hasAuthentik && (
          <button
            type="button"
            onClick={handleSso}
            disabled={loading || ssoLoading}
            aria-busy={ssoLoading}
            className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-md border border-edge px-3 py-2 text-sm hover:border-btn disabled:cursor-not-allowed disabled:opacity-50"
          >
            {ssoLoading && (
              <Loader2 size={14} strokeWidth={1.5} className="animate-spin motion-reduce:animate-none" aria-hidden />
            )}
            {ssoLoading ? "Redirecting to Authentik…" : "Sign in with Authentik"}
          </button>
        )}
      </form>
    </div>
  );
}
