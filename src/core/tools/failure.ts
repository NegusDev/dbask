import type { ToolFailureReason } from '../../audit/audit-log.js';

const CONNECTION_FAILURE =
  /\b(ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ECONNRESET)\b|connection terminated|timeout expired while connecting|connect timeout|server closed the connection unexpectedly|password authentication failed|access denied for user|connection is insecure|no pg_hba\.conf entry/i;

/** True when an error means the database itself is unreachable or rejected the login, so retrying or asking the model will not help. */
export function isConnectionFailure(message: string | undefined): boolean {
  return message !== undefined && CONNECTION_FAILURE.test(message);
}

/** Sorts a database error message into a coarse reason for the audit log. */
export function classifyDatabaseFailure(message: string | undefined): ToolFailureReason {
  if (isConnectionFailure(message)) return 'connection';
  if (message !== undefined && /timed out|timeout/i.test(message)) return 'timeout';
  return 'database';
}
