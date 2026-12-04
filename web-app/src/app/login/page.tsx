"use client";

import React, { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ShieldCheck, Mail, Lock, Eye, EyeOff, AlertCircle } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";

function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const redirect = searchParams.get("redirect") || "/dashboard";

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const supabase = createClient();
      const { data, error: authError } = await supabase.auth.signInWithPassword({
        email: email.trim().toLowerCase(),
        password,
      });

      if (authError) {
        setError(authError.message || "Invalid email or password.");
        setLoading(false);
        return;
      }

      if (data.user) {
        // Successful login
        router.push(redirect);
        router.refresh();
      }
    } catch {
      setError("Unable to reach authentication server. Please try again.");
      setLoading(false);
    }
  }

  return (
    <div className="flex min-h-screen flex-col lg:flex-row bg-transparent text-[#2D1B14]">
      {/* Left Enterprise Graphite Glass Panel */}
      <div className="relative overflow-hidden flex flex-col justify-between bg-[linear-gradient(155deg,rgba(253,247,238,0.85),rgba(241,226,204,0.72))] backdrop-blur-2xl border-b lg:border-b-0 lg:border-r border-[rgba(111,78,55,0.18)] px-8 py-10 lg:w-[44%] lg:px-14 lg:py-14">
        {/* Subtle Brand Background Watermark */}
        <div className="pointer-events-none absolute -bottom-16 -right-16 opacity-5 select-none">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/tsrbuilders-transparent.png"
            alt=""
            className="h-96 w-96 object-contain"
          />
        </div>
        <div className="flex items-center gap-3">
          {/* Natural transparent logo artwork without colored container */}
          <div className="flex h-12 w-12 items-center justify-center">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/tsrbuilders-transparent.png"
              alt="TSR Builders"
              className="h-full w-full object-contain filter drop-shadow-[0_2px_10px_rgba(111,78,55,0.25)]"
            />
          </div>
          <div>
            <div className="text-base font-bold tracking-wider text-[#2D1B14]">TSR BUILDERS</div>
            <div className="text-xs text-[#6F4E37]">
              Construction Operations Platform
            </div>
          </div>
        </div>

        <div className="my-10 lg:my-0">
          <div className="inline-flex items-center gap-2 rounded-full border border-[#6D28D9]/25 bg-[#6D28D9]/12 px-3 py-1 text-xs font-medium text-[#5B21B6]">
            <ShieldCheck className="h-3.5 w-3.5" />
            TSR Builders · Field & Office Hub
          </div>
          <h1 className="mt-5 text-2xl font-bold leading-tight tracking-tight text-[#2D1B14] sm:text-3xl">
            Building with clarity across every TSR Builders site.
          </h1>
          <p className="mt-3 max-w-md text-sm leading-relaxed text-[#5D4037]">
            Dedicated operations portal for TSR Builders administrators, project
            managers, and site supervisors to coordinate daily workforce
            attendance, site progress, material stock, and dispatches.
          </p>
        </div>

        <div className="hidden border-t border-[rgba(111,78,55,0.15)] pt-6 text-xs text-[#7A5C4B] lg:block">
          TSR Builders · Internal Engineering & Operations Portal
        </div>
      </div>

      {/* Right Sign-In Glass Form */}
      <div className="flex flex-1 items-center justify-center bg-transparent px-6 py-12">
        <div className="w-full max-w-md rounded-2xl border border-[rgba(111,78,55,0.18)] bg-[linear-gradient(145deg,rgba(255,253,249,0.86),rgba(248,239,225,0.74))] p-7 shadow-[0_24px_64px_rgba(45,27,20,0.14),inset_0_1px_0_rgba(255,255,255,0.92)] backdrop-blur-2xl sm:p-8">
          <div className="mb-6">
            <h2 className="text-xl font-bold tracking-tight text-[#2D1B14]">Sign in</h2>
            <p className="mt-1 text-sm text-[#5D4037]">
              Use your assigned TSR Builders credentials to continue.
            </p>
          </div>

          {error && (
            <div
              role="alert"
              className="mb-5 flex items-start gap-2.5 rounded-xl border border-red-600/25 bg-red-50/90 px-3.5 py-3 text-xs font-medium text-[#7F1D1D]"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#DC2626]" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <label
                htmlFor="email"
                className="block text-xs font-medium text-[#5D4037]"
              >
                Email Address
              </label>
              <div className="relative">
                <Mail className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#8C6D5A]" />
                <input
                  id="email"
                  type="email"
                  autoComplete="email"
                  required
                  disabled={loading}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@tsrbuilders.com"
                  className="flex h-10 w-full rounded-xl border border-[rgba(111,78,55,0.22)] bg-[rgba(255,252,247,0.78)] pr-3 pl-9 text-sm text-[#2D1B14] placeholder:text-[#8C6D5A] focus:border-[#6D28D9] focus:bg-[rgba(255,253,249,0.96)] focus:outline-none focus:ring-2 focus:ring-[#6D28D9]/20 disabled:opacity-50"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="password"
                className="block text-xs font-medium text-[#5D4037]"
              >
                Password
              </label>
              <div className="relative">
                <Lock className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#8C6D5A]" />
                <input
                  id="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  required
                  disabled={loading}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  className="flex h-10 w-full rounded-xl border border-[rgba(111,78,55,0.22)] bg-[rgba(255,252,247,0.78)] pr-10 pl-9 text-sm text-[#2D1B14] placeholder:text-[#8C6D5A] focus:border-[#6D28D9] focus:bg-[rgba(255,253,249,0.96)] focus:outline-none focus:ring-2 focus:ring-[#6D28D9]/20 disabled:opacity-50"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded-lg p-1 text-[#8C6D5A] hover:bg-[#6D28D9]/10 hover:text-[#5B21B6] cursor-pointer"
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>
            </div>

            <Button
              type="submit"
              loading={loading}
              className="mt-2 w-full"
              size="lg"
            >
              Sign In
            </Button>
          </form>

          <p className="mt-6 text-center text-xs text-[#8C6D5A]">
            Access is provisioned by your TSR Builders administrator.
          </p>
        </div>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-[#FAF3E8]">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-[#6F4E37]/20 border-t-[#6D28D9]" />
        </div>
      }
    >
      <LoginForm />
    </Suspense>
  );
}
