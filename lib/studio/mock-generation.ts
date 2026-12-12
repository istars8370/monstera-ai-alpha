import type { Tier } from "@/lib/router";
import { reserveQueuedJob, type StudioJob } from "@/lib/studio/jobs";
import {
  quoteStudioText, parseGenerationPreflight,
  type GenerationPreflightInput, type StudioCreditPriceSnapshot,
} from "@/lib/studio/generation-policy";
import { requireMockStudio } from "@/lib/studio/mock-gate";
import { StudioInputError } from "@/lib/studio/workflow";

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export interface MockJobPriceSnapshot extends StudioCreditPriceSnapshot {
  inputTokenCeiling:number;
  maxTokens:number;
  mockOnly:true;
}
export interface MockSubmission {
  job:StudioJob;
  maximumReservedCredits:number;
  mockOnly:true;
}
export function parseMockSubmission(raw:unknown): GenerationPreflightInput & {requestId:string} {
  const parsed=parseGenerationPreflight(raw);
  const body=raw as Record<string,unknown>;
  if(typeof body.requestId!=="string" || !UUID.test(body.requestId)) {
    throw new StudioInputError(400,"requestId는 유효한 UUID여야 합니다.");
  }
  return {...parsed,requestId:body.requestId};
}
/** This is intentionally inaccessible in production, even when a flag is set. */
export async function submitMockGeneration(
  userId:string,tier:Tier,raw:unknown,
):Promise<MockSubmission> {
  requireMockStudio();
  const input=parseMockSubmission(raw);
  const { preflight, policy } = await quoteStudioText(userId,tier,input);
  const snapshot:MockJobPriceSnapshot={...policy,inputTokenCeiling:preflight.inputTokenCeiling,
    maxTokens:preflight.maxTokens,mockOnly:true};
  // holdCreditsInTransaction re-checks balance and idempotency under a row lock.
  let job:StudioJob;
  try {
    job=await reserveQueuedJob({
      userId,requestId:input.requestId,modality:"text",ttlSeconds:120,model:input.modelId,
      reserved:preflight.maximumReservedCredits,priceSnapshot:JSON.stringify(snapshot),
      prompt:input.prompt,maxTokens:preflight.maxTokens,
    });
  } catch(error) {
    if(error instanceof Error && error.message==="IDEMPOTENCY_KEY_REUSED") {
      throw new StudioInputError(409,"같은 requestId는 다른 모델·금액에 재사용할 수 없습니다.");
    }
    throw error;
  }
  return {job,maximumReservedCredits:preflight.maximumReservedCredits,mockOnly:true};
}
