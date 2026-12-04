import React from "react";
import { redirect } from "next/navigation";
import { createServerSupabaseClient } from "@/lib/supabase/server";

const AUTHORIZED_SUPERVISOR_MANAGER_ID =
  "4dd95aa4-5795-4e1a-9295-c8ab61f7fd10";

export default async function SupervisorManagementLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const { data: profile, error: profileError } = await supabase
    .from("user_profiles")
    .select("id, role, status")
    .eq("id", user.id)
    .maybeSingle();

  if (profileError || !profile || profile.status !== "active") {
    redirect("/dashboard");
  }

  if (profile.role === "admin" || profile.role === "projectManager") {
    return <>{children}</>;
  }

  redirect("/dashboard");
}
