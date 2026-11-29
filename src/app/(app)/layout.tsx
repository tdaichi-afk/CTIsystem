import { redirect } from "next/navigation";
import { getAuthState } from "@/lib/auth";
import { TwilioProvider } from "@/components/twilio-provider";
import { Sidebar } from "@/components/sidebar";
import { ToastProvider } from "@/components/ui";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const state = await getAuthState();
  if (!state.ok) redirect(`/login?reason=${state.reason}`);
  return (
    <ToastProvider>
      <TwilioProvider user={state.user}>
        <div className="flex min-h-screen">
          <Sidebar />
          <main className="min-w-0 flex-1 p-6 pb-24">{children}</main>
        </div>
      </TwilioProvider>
    </ToastProvider>
  );
}
