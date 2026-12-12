import { getPool } from "@/db/pool";
import type { PoolClient } from "@neondatabase/serverless";

export type WalletGrantTier = "free" | "creator" | "studio";
export interface DailyGrant {
  text: number;
  image: number;
  video: number;
}
export type DailyGrantResult = {
  status: "granted" | "already_granted";
  day: string;
  amounts: DailyGrant;
};

const ZERO_GRANT: DailyGrant = { text: 0, image: 0, video: 0 };
const MAX_CREDIT_BALANCE = 2147483647;

function configuredAmount(raw: string | undefined): number {
  if (raw === undefined || raw === "") return 0;
  if (!/^(?:0|[1-9][0-9]*)$/.test(raw)) throw new Error("INVALID_DAILY_GRANT_CONFIG");
  const amount = Number(raw);
  if (!Number.isSafeInteger(amount) || amount > 1_000_000) throw new Error("INVALID_DAILY_GRANT_CONFIG");
  return amount;
}
export function grantForTier(tier: WalletGrantTier, env: NodeJS.ProcessEnv = process.env): DailyGrant {
  const prefix = "MONSTERA_DAILY_GRANT_" + tier.toUpperCase();
  const legacyText = env[prefix];
  const studioText = env[prefix + "_TEXT"];
  if (legacyText !== undefined && studioText !== undefined && legacyText !== studioText) {
    throw new Error("CONFLICTING_TEXT_GRANT_CONFIG");
  }
  return {
    // Keep main's unsuffixed text grant as canonical; accept the old Studio key during migration.
    text: configuredAmount(legacyText ?? studioText),
    image: configuredAmount(env[prefix + "_IMAGE"]),
    video: configuredAmount(env[prefix + "_VIDEO"]),
  };
}

export async function claimDailyGrantInTransaction(
  client: PoolClient,
  userId: string,
  tier: WalletGrantTier,
  now = new Date(),
  amounts = grantForTier(tier),
): Promise<DailyGrantResult> {
  if (!Number.isFinite(now.getTime())) throw new Error("INVALID_GRANT_DAY");
  const day = now.toISOString().slice(0, 10);
  if (amounts.text === 0 && amounts.image === 0 && amounts.video === 0) {
    return { status: "granted", day, amounts: ZERO_GRANT };
  }

  const inserted = await client.query<{ user_id: string }>(
    `INSERT INTO wallet_grants (user_id, day, text_granted, image_granted, video_granted)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (user_id, day) DO NOTHING RETURNING user_id`,
    [userId, day, amounts.text, amounts.image, amounts.video],
  );
  if (!inserted.rowCount) {
    return { status: "already_granted", day, amounts: ZERO_GRANT };
  }
  if (inserted.rowCount !== 1) throw new Error("WALLET_GRANT_INVARIANT_BROKEN");

  const updated = await client.query(
    `UPDATE credits SET balance = balance + $1, image_balance = image_balance + $2,
       video_balance = video_balance + $3, updated_at = now()
     WHERE user_id = $4
       AND balance <= ${MAX_CREDIT_BALANCE} - $1
       AND image_balance <= ${MAX_CREDIT_BALANCE} - $2
       AND video_balance <= ${MAX_CREDIT_BALANCE} - $3`,
    [amounts.text, amounts.image, amounts.video, userId],
  );
  if (updated.rowCount !== 1) throw new Error("CREDIT_INVARIANT_BROKEN");

  const marked = await client.query(
    "UPDATE users SET last_grant_day = $1 WHERE id = $2",
    [day, userId],
  );
  if (marked.rowCount !== 1) throw new Error("USER_INVARIANT_BROKEN");
  return { status: "granted", day, amounts };
}

export async function claimDailyGrant(
  userId: string,
  tier: WalletGrantTier,
  now = new Date(),
): Promise<DailyGrantResult> {
  const amounts = grantForTier(tier);
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const result = await claimDailyGrantInTransaction(client, userId, tier, now, amounts);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
