import { NextResponse } from "next/server";
import twilio from "twilio";
import { requireUser } from "@/lib/auth";

export const dynamic = "force-dynamic";

/** オペレーター用 Twilio Voice SDK アクセストークン（identity = users.id） */
export async function GET() {
  const auth = await requireUser();
  if ("response" in auth) return auth.response;
  const { AccessToken } = twilio.jwt;
  const token = new AccessToken(process.env.TWILIO_ACCOUNT_SID!, process.env.TWILIO_API_KEY!, process.env.TWILIO_API_SECRET!, {
    identity: auth.user.id,
    ttl: 3600,
  });
  token.addGrant(
    new AccessToken.VoiceGrant({
      outgoingApplicationSid: process.env.TWILIO_TWIML_APP_SID,
      incomingAllow: true,
    }),
  );
  return NextResponse.json({ token: token.toJwt(), identity: auth.user.id, ttl: 3600 });
}
