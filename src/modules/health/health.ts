
/**
 * Typed health response contract.
 *
 * This is a starting point for the TypeScript migration.
 * It does not replace the existing JavaScript server.
 */

export interface HealthResponse {
  status: "ok";
}

export function createHealthResponse(): HealthResponse {
  return { status: "ok" };
}
