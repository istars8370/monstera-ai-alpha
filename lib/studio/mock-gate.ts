import { localMockDatabaseConfig } from "@/db/local-mock-config";
import { StudioInputError } from "@/lib/studio/workflow";

export function mockStudioEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return localMockDatabaseConfig(env) !== null;
}

export function requireMockStudio(env: NodeJS.ProcessEnv = process.env): void {
  if (!mockStudioEnabled(env)) {
    throw new StudioInputError(501, "Mock 생성은 명시적으로 허용된 비운영 로컬 DB에서만 가능합니다.");
  }
}
