    let handle: FileHandle | undefined;

    try {
      handle = await open(full, 'a', 0o600);
      // Windows lets a directory be opened; a log must be a regular file.
      if (!(await handle.stat()).isFile()) throw new Error('it is not a regular file');
      return new JsonlAuditLog(handle, full);
    } catch (error) {
      await handle?.close().catch(() => undefined);
      const reason = error instanceof Error ? error.message : String(error);
      throw new AuditLogError(`Cannot write the audit log ${full}: ${reason}`, { cause: error });
    }
  }

import { randomUUID } from 'node:crypto';
import { open, type FileHandle } from 'node:fs/promises';
import { resolve } from 'node:path';

/** @experimental May change in any release. */
export type AuditInterface = 'cli' | 'sdk' | 'mcp';

/**
 * What a failed tool call was refused or stopped for.
 *
 * @experimental May change in any release.
 */
export type ToolFailureReason =
  | 'validation'
  | 'access_policy'
  | 'invalid_input'
  | 'connection'
  | 'timeout'
  | 'database'
  | 'audit';

interface AuditEventBase {
  /** Event format version. */
  v: 1;
  ts: string;
  /** One value per dbask process or SDK context. */
  session: string;
  interface: AuditInterface;
  /** Set on events that belong to one `Agent.ask()` call. */
  question_id?: string;
}

export type AuditEventBody =
  | { type: 'question'; question: string }
  | { type: 'answer'; steps: number; tool_calls: number; incomplete: boolean; duration_ms: number }
  | { type: 'tool_start'; call: string; tool: string; input: Record<string, unknown> }
  | {
      type: 'tool_end';
      call: string;
      tool: string;
      outcome: 'ok' | 'rejected' | 'error';
      reason?: ToolFailureReason;
      error?: string;
      row_count?: number;
      truncated?: boolean;
      duration_ms: number;
    };

/**
 * One line of the audit log.
 *
 * @experimental May change in any release.
 */
export type AuditEvent = AuditEventBase & AuditEventBody;

/**
 * Where audit events go. `record` must reject when the event could not be stored:
 * dbask treats that as "do not proceed".
 *
 * @experimental May change in any release.
 */
export interface AuditSink {
  record(event: AuditEvent): Promise<void>;
  close?(): Promise<void>;
}

/**
 * Carried on the tool context. Omit it to record nothing.
 *
 * @experimental May change in any release.
 */
export interface AuditContext {
  sink: AuditSink;
  interface: AuditInterface;
  session: string;
  questionId?: string;
}

/**
 * Raised when something must stop because the audit log cannot be written.
 *
 * @experimental May change in any release.
 */
export class AuditLogError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'AuditLogError';
  }
}

/**
 * Builds the context to put on `ToolContext.audit`.
 *
 * @experimental May change in any release.
 */
export function createAuditContext(sink: AuditSink, auditInterface: AuditInterface): AuditContext {
  return { sink, interface: auditInterface, session: shortId('s') };
}

export function shortId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
}

/** Stamps an event body with the fields every line carries. */
export function stamp(audit: AuditContext, body: AuditEventBody): AuditEvent {
  return {
    v: 1,
    ts: new Date().toISOString(),
    session: audit.session,
    interface: audit.interface,
    ...(audit.questionId ? { question_id: audit.questionId } : {}),
    ...body,
  };
}

const MAX_FIELD_CHARS = 20_000;

/** Keeps one pathological value from making a line huge. */
export function clip(value: string): string {
  return value.length > MAX_FIELD_CHARS ? `${value.slice(0, MAX_FIELD_CHARS)}...[cut]` : value;
}

/**
 * Appends one JSON object per line to a file. The file is created with mode 0600.
 * Each write is flushed to disk before `record` resolves, so a full disk or a
 * lost mount shows up as a rejection at the call that hit it. Lines are written
 * in the order `record` is called, even when calls overlap.
 *
 * @experimental May change in any release.
 */
export class JsonlAuditLog implements AuditSink {
  private queue: Promise<void> = Promise.resolve();
  private closed = false;

  private constructor(
    private readonly handle: FileHandle,
    readonly path: string,
  ) {}

  /** Opens the file for appending. Fails now if it cannot be written, so a bad path is found at startup. */
  static async open(path: string): Promise<JsonlAuditLog> {
    const full = resolve(path);

    try {
      return new JsonlAuditLog(await open(full, 'a', 0o600), full);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new AuditLogError(`Cannot write the audit log ${full}: ${reason}`, { cause: error });
    }
  }

  record(event: AuditEvent): Promise<void> {
    const line = `${JSON.stringify(event)}\n`;

    const write = this.queue.then(async () => {
      if (this.closed) throw new AuditLogError(`The audit log ${this.path} is closed.`);
      try {
        await this.handle.appendFile(line, 'utf8');
        await this.handle.datasync();
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new AuditLogError(`Cannot write the audit log ${this.path}: ${reason}`, { cause: error });
      }
    });

    // One failed write must not poison the lines queued behind it.
    this.queue = write.catch(() => undefined);
    return write;
  }

  async close(): Promise<void> {
    await this.queue;
    if (this.closed) return;
    this.closed = true;
    await this.handle.close();
  }
}

/**
 * Opens the audit log named by `DBASK_AUDIT_LOG`, or returns undefined when it is not set.
 * A path that cannot be written stops the caller: a log someone asked for must not silently not exist.
 */
export async function openAuditLogFromEnv(
  env: NodeJS.ProcessEnv,
  auditInterface: AuditInterface,
): Promise<AuditContext | undefined> {
  const path = env.DBASK_AUDIT_LOG?.trim();
  if (!path) return undefined;

  return createAuditContext(await JsonlAuditLog.open(path), auditInterface);
}
