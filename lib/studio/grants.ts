// Compatibility exports for the existing Studio grant tests and callers.
export {
  claimDailyGrant,
  claimDailyGrantInTransaction,
  grantForTier,
} from "@/lib/wallet-grants";
export type {
  DailyGrant,
  DailyGrantResult,
  WalletGrantTier,
} from "@/lib/wallet-grants";
