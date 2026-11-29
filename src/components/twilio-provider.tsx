"use client";
import * as React from "react";
import Link from "next/link";
import type { Call, Device } from "@twilio/voice-sdk";
import { Mic, MicOff, PhoneOff, PhoneCall } from "lucide-react";
import { getBrowserSupabase } from "@/lib/supabase/client";
import type { AppUser } from "@/lib/types";
import { Button } from "@/components/ui";
import { formatDuration } from "@/lib/utils";

type DeviceState = "idle" | "registering" | "registered" | "error";

interface TwilioCtx {
  user: AppUser;
  deviceState: DeviceState;
  deviceError: string | null;
  activeRecordId: string | null;
  callStatus: "none" | "connecting" | "ringing" | "open";
  muted: boolean;
  talkSec: number;
  wrapUpRecordId: string | null;
  setWrapUpRecordId: (id: string | null) => void;
  /** 通話中に結果登録を済ませた通話（切断後に後処理画面を出さず待機に戻す） */
  markWrapped: (recordId: string) => void;
  connectOutbound: (recordId: string) => Promise<void>;
  hangup: () => void;
  toggleMute: () => void;
}

const Ctx = React.createContext<TwilioCtx | null>(null);

export function useTwilio(): TwilioCtx {
  const v = React.useContext(Ctx);
  if (!v) throw new Error("TwilioProvider が必要です");
  return v;
}

/**
 * Twilio Voice SDK（ブラウザ通話）を全画面で常駐させるプロバイダ。
 * - 人間直接モードの着信・有人切替の着信（recordId 付き）は自動応答
 * - 顧客管理画面からの1クリック発信
 */
export function TwilioProvider({ user, children }: { user: AppUser; children: React.ReactNode }) {
  const deviceRef = React.useRef<Device | null>(null);
  const wrappedRef = React.useRef<Set<string>>(new Set());
  const callRef = React.useRef<Call | null>(null);
  const [deviceState, setDeviceState] = React.useState<DeviceState>("idle");
  const [deviceError, setDeviceError] = React.useState<string | null>(null);
  const [activeRecordId, setActiveRecordId] = React.useState<string | null>(null);
  const [callStatus, setCallStatus] = React.useState<TwilioCtx["callStatus"]>("none");
  const [muted, setMuted] = React.useState(false);
  const [openedAt, setOpenedAt] = React.useState<number | null>(null);
  const [talkSec, setTalkSec] = React.useState(0);
  const [wrapUpRecordId, setWrapUpRecordIdState] = React.useState<string | null>(null);

  React.useEffect(() => {
    try {
      const saved = sessionStorage.getItem("wrapUpRecordId");
      if (saved) setWrapUpRecordIdState(saved);
    } catch {}
  }, []);

  const setWrapUpRecordId = React.useCallback((id: string | null) => {
    setWrapUpRecordIdState(id);
    try {
      if (id) sessionStorage.setItem("wrapUpRecordId", id);
      else sessionStorage.removeItem("wrapUpRecordId");
    } catch {}
  }, []);

  React.useEffect(() => {
    if (!openedAt) return;
    const t = setInterval(() => setTalkSec(Math.floor((Date.now() - openedAt) / 1000)), 1000);
    return () => clearInterval(t);
  }, [openedAt]);

  const setOperatorStatus = React.useCallback(
    async (status: AppUser["status"]) => {
      await getBrowserSupabase().from("users").update({ status }).eq("id", user.id);
    },
    [user.id],
  );

  const bindCall = React.useCallback(
    (call: Call, recordId: string | null) => {
      callRef.current = call;
      setActiveRecordId(recordId);
      setMuted(false);
      call.on("accept", () => {
        setCallStatus("open");
        setOpenedAt(Date.now());
        void setOperatorStatus("talking");
      });
      call.on("ringing", () => setCallStatus("ringing"));
      const finish = () => {
        callRef.current = null;
        setCallStatus("none");
        setOpenedAt(null);
        setTalkSec(0);
        setActiveRecordId(null);
        if (recordId && wrappedRef.current.has(recordId)) {
          wrappedRef.current.delete(recordId);
          void setOperatorStatus("idle");
        } else if (recordId) {
          setWrapUpRecordId(recordId);
        } else {
          void setOperatorStatus("idle");
        }
      };
      call.on("disconnect", finish);
      call.on("cancel", () => {
        callRef.current = null;
        setCallStatus("none");
        setActiveRecordId(null);
        void setOperatorStatus("idle");
      });
      call.on("reject", finish);
      call.on("error", (e: { message?: string }) => setDeviceError(e?.message ?? "通話エラー"));
    },
    [setOperatorStatus, setWrapUpRecordId],
  );

  React.useEffect(() => {
    let disposed = false;
    async function init() {
      setDeviceState("registering");
      try {
        const { Device } = await import("@twilio/voice-sdk");
        const fetchToken = async () => {
          const res = await fetch("/api/twilio/token");
          if (!res.ok) throw new Error("通話トークンの取得に失敗しました");
          return (await res.json()).token as string;
        };
        const device = new Device(await fetchToken(), {
          codecPreferences: ["opus", "pcmu"] as unknown as Call.Codec[],
          closeProtection: "通話中です。ページを離れると通話が切断されます。",
          logLevel: "warn",
        });
        if (disposed) return device.destroy();
        deviceRef.current = device;
        device.on("registered", () => setDeviceState("registered"));
        device.on("unregistered", () => setDeviceState("idle"));
        device.on("error", (e: { message?: string }) => {
          setDeviceError(e?.message ?? "Twilio Device エラー");
          setDeviceState("error");
        });
        device.on("tokenWillExpire", async () => {
          try {
            device.updateToken(await fetchToken());
          } catch {}
        });
        device.on("incoming", (call: Call) => {
          const recordId = call.customParameters.get("recordId") ?? null;
          if (callRef.current) {
            call.reject();
            return;
          }
          bindCall(call, recordId);
          setCallStatus("ringing");
          // 人間直接・有人切替の着信は自動接続
          call.accept();
        });
        await device.register();
      } catch (e) {
        setDeviceError(e instanceof Error ? e.message : String(e));
        setDeviceState("error");
      }
    }
    void init();
    return () => {
      disposed = true;
      deviceRef.current?.destroy();
      deviceRef.current = null;
    };
  }, [bindCall]);

  const connectOutbound = React.useCallback(
    async (recordId: string) => {
      const device = deviceRef.current;
      if (!device) throw new Error("ブラウザ通話の準備ができていません（マイク許可・ネットワークを確認してください）");
      if (callRef.current) throw new Error("通話中です");
      setCallStatus("connecting");
      const call = await device.connect({ params: { recordId } });
      bindCall(call, recordId);
    },
    [bindCall],
  );

  const hangup = React.useCallback(() => {
    callRef.current?.disconnect();
  }, []);

  const toggleMute = React.useCallback(() => {
    const c = callRef.current;
    if (!c) return;
    c.mute(!c.isMuted());
    setMuted(c.isMuted());
  }, []);

  const markWrapped = React.useCallback((recordId: string) => {
    wrappedRef.current.add(recordId);
  }, []);

  const value: TwilioCtx = {
    markWrapped,
    user,
    deviceState,
    deviceError,
    activeRecordId,
    callStatus,
    muted,
    talkSec,
    wrapUpRecordId,
    setWrapUpRecordId,
    connectOutbound,
    hangup,
    toggleMute,
  };

  return (
    <Ctx.Provider value={value}>
      {children}
      <FloatingCallBar />
    </Ctx.Provider>
  );
}

function FloatingCallBar() {
  const t = useTwilio();
  if (t.callStatus === "none" && !t.wrapUpRecordId) return null;
  return (
    <div className="fixed bottom-4 left-1/2 z-50 flex -translate-x-1/2 items-center gap-3 rounded-full bg-slate-900 px-5 py-2 text-sm text-white shadow-xl">
      {t.callStatus !== "none" ? (
        <>
          <PhoneCall className="h-4 w-4 animate-pulse text-emerald-400" />
          <span>{t.callStatus === "open" ? `通話中 ${formatDuration(t.talkSec)}` : t.callStatus === "ringing" ? "呼出中…" : "接続中…"}</span>
          <Button size="sm" variant="secondary" onClick={t.toggleMute}>
            {t.muted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            {t.muted ? "ミュート中" : "ミュート"}
          </Button>
          <Button size="sm" variant="destructive" onClick={t.hangup}>
            <PhoneOff className="h-4 w-4" />
            切断
          </Button>
          <Link href="/operator" className="underline">
            通話画面へ
          </Link>
        </>
      ) : (
        <>
          <span>終話後のステータス登録が未完了です</span>
          <Link href="/operator" className="rounded-full bg-amber-400 px-3 py-1 font-semibold text-slate-900">
            登録する
          </Link>
        </>
      )}
    </div>
  );
}
