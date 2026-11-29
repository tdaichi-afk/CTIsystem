import type { RealtimeChannel } from "@supabase/supabase-js";
import { db } from "./supabase.js";

/**
 * 通話ごとの Supabase Realtime Broadcast チャンネル（call:<recordId>）。
 * 確定前の文字起こし（interim）を低遅延でオペレーター画面へ配信する。
 */
export class CallBroadcaster {
  private channel: RealtimeChannel;
  private ready = false;

  constructor(recordId: string) {
    this.channel = db.channel(`call:${recordId}`, { config: { broadcast: { ack: false, self: false } } });
    this.channel.subscribe((status) => {
      this.ready = status === "SUBSCRIBED";
    });
  }

  send(event: string, payload: Record<string, unknown>) {
    if (!this.ready) return;
    void this.channel.send({ type: "broadcast", event, payload });
  }

  close() {
    void db.removeChannel(this.channel);
  }
}
