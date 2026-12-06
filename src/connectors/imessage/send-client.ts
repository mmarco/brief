import { ImsgClient, ImsgRpcError } from './imsg-client';

export type ImessageNativeTarget = { kind: 'direct'; address: string } | { kind: 'conversation'; guid: string };

export type ImessageNativePart =
  | { kind: 'text'; target: ImessageNativeTarget; service: 'imessage' | 'sms'; text: string }
  | { kind: 'file'; target: ImessageNativeTarget; service: 'imessage' | 'sms'; filePath: string };

export interface ImessageNativeOutcome {
  accepted: true;
  nativeRowId: number | null;
  nativeGuid: string | null;
}

export interface ImessageSendPort {
  request(method: string, params: unknown): Promise<unknown>;
  kill(): Promise<void>;
  start?(): void;
  readonly childPid?: number | undefined;
}

/**
 * macOS refused the helper's Apple event to Messages (`errAEEventNotPermitted`, -1743), so Messages never ran the
 * request. The pinned imsg v0.8.1 retries that refusal through `/usr/bin/osascript`, whose refused run fails with
 * `<range>: execution error: <message> (-1743)`; imsg answers the RPC with an internal error (-32603) whose `data` is
 * `AppleScript failed: ` and that line (docs/sources/imessage.md, "Automation denial"). Only that exact shape, with
 * -1743 as osascript's final error number, is a denial: anything else after handoff stays uncertain.
 */
const AUTOMATION_DENIED_DATA = /^AppleScript failed: (?:\d+:\d+: )?execution error: [^\r\n]* \(-1743\)$/;
const MAX_DENIAL_DATA = 1024;

export function classifySendFailure(output: unknown): 'automation-denied' | 'unknown' {
  if (!(output instanceof ImsgRpcError) || output.rpcCode !== -32603) return 'unknown';
  const data = output.rpcData;
  if (typeof data !== 'string' || data.length > MAX_DENIAL_DATA) return 'unknown';
  return AUTOMATION_DENIED_DATA.test(data) ? 'automation-denied' : 'unknown';
}

/** The proven non-execution of {@link classifySendFailure}; it carries no helper text. */
export class ImessageAutomationDeniedError extends Error {
  constructor() {
    super('imessage-automation-denied');
    this.name = 'ImessageAutomationDeniedError';
  }
}

/** One client is used for one authorized part. It never retries or changes transport. */
export class ImessageSendClient {
  constructor(private readonly port: ImessageSendPort) {}

  /** Spawn before request handoff so the durable child barrier can bind its PID. */
  start(): number | undefined {
    this.port.start?.();
    return this.port.childPid;
  }

  async sendPart(part: ImessageNativePart): Promise<ImessageNativeOutcome> {
    const target = part.target.kind === 'direct' ? part.target.address : part.target.guid;
    const content = part.kind === 'text' ? part.text : part.filePath;
    if (!target || !content || !['imessage', 'sms'].includes(part.service))
      throw new Error('imessage-send-invalid-part');
    const params = {
      ...(part.target.kind === 'direct' ? { to: part.target.address } : { chat_guid: part.target.guid }),
      ...(part.kind === 'text' ? { text: part.text } : { file: part.filePath }),
      service: part.service,
      transport: 'applescript',
    };
    const response = await this.port.request('send', params).catch((error: unknown) => {
      if (classifySendFailure(error) === 'automation-denied') throw new ImessageAutomationDeniedError();
      throw error;
    });
    if (!response || typeof response !== 'object' || !('ok' in response) || response.ok !== true)
      throw new Error('imessage-send-invalid-acknowledgement');
    const rowId = 'id' in response ? response.id : null;
    const guid = 'guid' in response ? response.guid : null;
    if (rowId !== null && (!Number.isSafeInteger(rowId) || (rowId as number) <= 0))
      throw new Error('imessage-send-invalid-acknowledgement');
    if (guid !== null && (typeof guid !== 'string' || guid.length === 0))
      throw new Error('imessage-send-invalid-acknowledgement');
    return { accepted: true, nativeRowId: rowId as number | null, nativeGuid: guid as string | null };
  }

  async close(): Promise<void> {
    await this.port.kill();
  }
}

export function createImessageSendClient(input: { binaryPath: string; dbPath: string }): ImessageSendClient {
  const port = new ImsgClient({
    binaryPath: input.binaryPath,
    dbPath: input.dbPath,
    capabilities: ['send'],
    respawn: false,
    requestTimeoutMs: 60_000,
    processGroup: true,
  });
  return new ImessageSendClient(port);
}
