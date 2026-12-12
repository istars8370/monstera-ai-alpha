import { NextRequest } from "next/server";
import { POST as grantWalletCredits } from "@/app/api/credits/grant/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Studio shares main's wallet-verified idempotency gate and credit grant transaction.
export async function POST(request: NextRequest): Promise<Response> {
  return grantWalletCredits(request);
}
