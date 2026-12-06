import { spawn } from 'node:child_process';
import { minimalHelperEnv } from '../../shared/node/helperEnv.js';

export interface MailAccountIdentity {
  readonly accountId: string;
  readonly nativeAccountId: string;
  readonly storeEpoch: string;
  readonly draftsMailboxId?: string;
  readonly trashMailboxId?: string;
}

export type MailAutomationCommand =
  | { readonly kind: 'probe-crosswalk'; readonly account: MailAccountIdentity }
  | {
      readonly kind: 'probe-message';
      readonly account: MailAccountIdentity;
      readonly mailboxId: string;
      readonly messageId: string;
    }
  | {
      readonly kind: 'create';
      readonly account: MailAccountIdentity;
      readonly operationId: string;
      readonly from: string;
      readonly to: readonly string[];
      readonly cc: readonly string[];
      readonly bcc: readonly string[];
      readonly subject: string;
      readonly html: string;
      readonly attachments: readonly { path: string; name: string; sha256: string }[];
      readonly parent: { messageId: string; mailboxId: string; kind: 'reply' | 'reply-all' | 'forward' } | null;
    }
  | {
      readonly kind: 'read';
      readonly account: MailAccountIdentity;
      readonly messageId: string;
      readonly mailboxId: string;
    }
  | {
      readonly kind: 'retire' | 'restore';
      readonly account: MailAccountIdentity;
      readonly operationId: string;
      readonly messageId: string;
      readonly mailboxId: string;
    }
  | {
      readonly kind: 'dispatch';
      readonly account: MailAccountIdentity;
      readonly operationId: string;
      readonly messageId: string;
      readonly mailboxId: string;
      readonly expected: {
        readonly from: string;
        readonly to: readonly string[];
        readonly cc: readonly string[];
        readonly bcc: readonly string[];
        readonly subject: string;
      };
    };

export type MailAutomationResult =
  | {
      readonly kind: 'crosswalk';
      readonly nativeAccountId: string;
      readonly mailboxes: readonly { readonly path: readonly string[]; readonly name: string }[];
      readonly emailAddresses: readonly string[];
      readonly rolePaths: {
        readonly drafts: readonly (readonly string[])[];
        readonly trash: readonly (readonly string[])[];
      };
    }
  | { readonly kind: 'created'; readonly messageId: string; readonly mailboxId: string }
  | { readonly kind: 'moved'; readonly messageId: string; readonly mailboxId: string }
  | {
      readonly kind: 'read-evidence';
      readonly messageId: string;
      readonly mailboxId: string;
      readonly rfcMessageId: string;
      readonly source: string;
      readonly recipientCounts: { readonly to: number; readonly cc: number; readonly bcc: number };
      readonly editorState: 'closed' | 'open' | 'unknown';
    }
  | {
      readonly kind: 'message-probe';
      readonly nativeAccountId: string;
      readonly mailboxPath: readonly string[];
      readonly messageId: string;
      readonly rfcMessageId: string;
    }
  | { readonly kind: 'ok' }
  | { readonly kind: 'dispatch-accepted'; readonly rfcMessageId: string }
  | { readonly kind: 'unknown'; readonly code: string }
  | { readonly kind: 'unavailable'; readonly code: string };

export interface MailChildResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
}
export type MailChildExecutor = (
  argv: readonly string[],
  input: string,
  signal: AbortSignal,
) => Promise<MailChildResult>;

// The native script is selected by this module, never by a renderer or a command payload.
// Live Mail fidelity remains gated until the draft-only native acceptance is recorded.
const FIXED_JXA = String.raw`ObjC.import('Foundation');
function run() {
  var data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  var json = $.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding).js;
  var command = JSON.parse(json);
  if (!['probe-crosswalk','probe-message','create','locate-created','read','retire','restore','dispatch'].includes(command.kind))
    return JSON.stringify({kind:'unavailable',code:'invalid-command'});
  if (command.kind === 'probe-crosswalk') {
    var mail = Application('Mail');
    var accounts = mail.accounts().filter(function(a) { return String(a.id()) === command.account.nativeAccountId; });
    if (accounts.length !== 1) return JSON.stringify({kind:'unavailable',code:'native-account-ambiguous'});
    var result = [], seen = 0;
    function walk(boxes, prefix, depth) {
      if (depth > 8) throw Error('mailbox-depth-limit');
      boxes.forEach(function(box) {
        if (++seen > 512) throw Error('mailbox-count-limit');
        var name = String(box.name());
        if (!name || name.length > 512) throw Error('invalid-mailbox-name');
        var path = prefix.concat([name]);
        result.push({path:path,name:name});
        walk(box.mailboxes(), path, depth + 1);
      });
    }
    walk(accounts[0].mailboxes(), [], 0);
    var emailAddresses = accounts[0].emailAddresses().map(function(x) { return String(x); });
    if (emailAddresses.length > 16) return JSON.stringify({kind:'unavailable',code:'sender-count-limit'});
    function rolePaths(role) {
      var root = mail[role]();
      var held = root.mailboxes();
      if (held.length > 512) throw Error('mailbox-count-limit');
      return held.filter(function(box) {
        try { return String(box.account().id()) === command.account.nativeAccountId; }
        catch (_) { return false; }
      }).map(function(box) {
        var path = [String(box.name())], current = box, depth = 0;
        while (++depth <= 8) {
          var parent;
          try { parent = current.container(); } catch (_) { break; }
          if (!parent || !parent.exists()) break;
          try { if (String(parent.account().id()) !== command.account.nativeAccountId) break; }
          catch (_) { break; }
          path.unshift(String(parent.name())); current = parent;
        }
        if (depth > 8) throw Error('mailbox-depth-limit');
        return path;
      });
    }
    return JSON.stringify({kind:'crosswalk',nativeAccountId:command.account.nativeAccountId,
      mailboxes:result,emailAddresses:emailAddresses,
      rolePaths:{drafts:rolePaths('draftsMailbox'),trash:rolePaths('trashMailbox')}});
  }
  if (command.kind === 'probe-message') {
    var mail = Application('Mail');
    var accounts = mail.accounts().filter(function(a) { return String(a.id()) === command.account.nativeAccountId; });
    if (accounts.length !== 1) return JSON.stringify({kind:'unavailable',code:'native-account-ambiguous'});
    var boxes = accounts[0].mailboxes(), box = null;
    for (var i = 0; i < command.mailboxPath.length; i++) {
      var matches = boxes.filter(function(candidate) { return String(candidate.name()) === command.mailboxPath[i]; });
      if (matches.length !== 1) return JSON.stringify({kind:'unavailable',code:'mailbox-ambiguous'});
      box = matches[0];
      boxes = box.mailboxes();
    }
    if (!box) return JSON.stringify({kind:'unavailable',code:'mailbox-ambiguous'});
    var message = box.messages.byId(Number(command.messageId));
    if (!message.exists()) return JSON.stringify({kind:'unavailable',code:'message-not-found'});
    return JSON.stringify({kind:'message-probe',nativeAccountId:command.account.nativeAccountId,
      mailboxPath:command.mailboxPath,messageId:String(message.id()),rfcMessageId:String(message.messageId())});
  }
  if (command.kind === 'create' || command.kind === 'locate-created') {
    var mail = Application('Mail');
    var accounts = mail.accounts().filter(function(a) { return String(a.id()) === command.account.nativeAccountId; });
    if (accounts.length !== 1) return JSON.stringify({kind:'unavailable',code:'native-account-ambiguous'});
    var configured = accounts[0].emailAddresses().map(function(x) { return String(x).toLowerCase(); });
    var sender = String(command.from).replace(/^.*<([^<>]+)>$/, '$1').toLowerCase();
    if (configured.indexOf(sender) < 0) return JSON.stringify({kind:'unavailable',code:'sender-account-mismatch'});
    function resolve(path) {
      var boxes = accounts[0].mailboxes(), box = null;
      for (var i = 0; i < path.length; i++) {
        var matches = boxes.filter(function(candidate) { return String(candidate.name()) === path[i]; });
        if (matches.length !== 1) return null;
        box = matches[0]; boxes = box.mailboxes();
      }
      return box;
    }
    var drafts = resolve(command.draftsMailboxPath);
    if (!drafts) return JSON.stringify({kind:'unavailable',code:'drafts-mailbox-ambiguous'});
    function heldDraftIds() {
      var held = drafts.messages();
      if (held.length > 512) throw Error('draft-count-limit');
      return held.map(function(item) { return String(item.id()); });
    }
    var before = command.kind === 'locate-created' ? command.beforeDraftIds : heldDraftIds();
    if (command.kind === 'create') {
    var outgoing;
    if (command.parent) {
      var parentBox = resolve(command.parent.mailboxPath);
      if (!parentBox) return JSON.stringify({kind:'unavailable',code:'parent-mailbox-ambiguous'});
      var parent = parentBox.messages.byId(Number(command.parent.messageId));
      if (!parent.exists() || String(parent.id()) !== command.parent.messageId)
        return JSON.stringify({kind:'unavailable',code:'parent-message-not-found'});
      if (command.parent.kind === 'forward') outgoing = mail.forward(parent, {openingWindow:false});
      else outgoing = mail.reply(parent, {openingWindow:false,replyToAll:command.parent.kind === 'reply-all'});
    } else {
      outgoing = mail.OutgoingMessage({subject:command.subject, content:'', visible:false, sender:command.from});
      mail.outgoingMessages.push(outgoing);
    }
    outgoing.visible = false;
    outgoing.sender = command.from;
    outgoing.subject = command.subject;
    if (outgoing.recipients().length > 0) mail.delete(outgoing.recipients());
    if (outgoing.recipients().length !== 0)
      return JSON.stringify({kind:'unknown',code:'native-recipients-not-cleared'});
    function recipients(kind, values, ctor) {
      var list = outgoing[kind];
      values.forEach(function(address) { list.push(ctor({address:address})); });
    }
    recipients('toRecipients', command.to, mail.ToRecipient);
    recipients('ccRecipients', command.cc, mail.CcRecipient);
    recipients('bccRecipients', command.bcc, mail.BccRecipient);
    outgoing.htmlContent = command.html;
    command.attachments.forEach(function(file) {
      outgoing.content.attachments.push(mail.Attachment({fileName:Path(file.path)}));
    });
    // Mail can persist a draft and then reject the outgoing object's response as stale.
    // Enter the effect once; settle only by fresh Drafts identity and later MIME proof.
    try { mail.save(outgoing); } catch (saveResponse) {}
    // Query through a new scripting process: saving invalidates cached outgoing/draft references.
    return JSON.stringify({kind:'create-submitted',beforeDraftIds:before});
    }
    var added = [], matched = [];
    for (var poll = 0; poll < 8; poll++) {
      try { added = heldDraftIds().filter(function(id) { return before.indexOf(id) < 0; }); }
      catch (settlingIds) { if (poll < 7) $.NSThread.sleepForTimeInterval(0.25); continue; }
      matched = added.filter(function(id) {
        try {
        var candidate = drafts.messages.byId(Number(id));
        return candidate.exists() && String(candidate.id()) === id &&
          String(candidate.subject()) === command.subject &&
          String(candidate.sender()).toLowerCase().indexOf(sender) >= 0 &&
          candidate.toRecipients().length === command.to.length &&
          candidate.ccRecipients().length === command.cc.length &&
          candidate.bccRecipients().length === command.bcc.length;
        } catch (settling) { return false; }
      });
      if (matched.length !== 0 || added.length > 1) break;
      if (poll < 7) $.NSThread.sleepForTimeInterval(0.25);
    }
    if (matched.length !== 1 || added.length !== 1 || !/^[1-9][0-9]{0,15}$/.test(matched[0]))
      return JSON.stringify({kind:'unknown',code:'created-id-ambiguous'});
    var id = matched[0];
    return JSON.stringify({kind:'created',messageId:id,mailboxId:command.account.draftsMailboxId});
  }
  if (command.kind === 'read' || command.kind === 'retire' || command.kind === 'restore' || command.kind === 'dispatch') {
    var mail = Application('Mail');
    var accounts = mail.accounts().filter(function(a) { return String(a.id()) === command.account.nativeAccountId; });
    if (accounts.length !== 1) return JSON.stringify({kind:'unavailable',code:'native-account-ambiguous'});
    function resolve(path) {
      var boxes = accounts[0].mailboxes(), box = null;
      for (var i = 0; i < path.length; i++) {
        var matches = boxes.filter(function(candidate) { return String(candidate.name()) === path[i]; });
        if (matches.length !== 1) return null;
        box = matches[0]; boxes = box.mailboxes();
      }
      return box;
    }
    var box = resolve(command.mailboxPath);
    if (!box) return JSON.stringify({kind:'unavailable',code:'mailbox-ambiguous'});
    var message = box.messages.byId(Number(command.messageId));
    if (!message.exists() || String(message.id()) !== command.messageId)
      return JSON.stringify({kind:'unavailable',code:'message-not-found'});
    function senderAddress(value) {
      var text = String(value).trim().toLowerCase();
      var bracketed = text.match(/<([^<>]+)>$/);
      var address = bracketed ? bracketed[1] : text;
      return /^[^\s<>@]+@[^\s<>@]+$/.test(address) ? address : null;
    }
    function visibleEditorState(editors, subject, sender) {
      if (editors.length > 512) return 'unknown';
      var configured;
      try {
        configured = accounts[0].emailAddresses().map(senderAddress);
        if (!configured.length || configured.length > 16 || configured.indexOf(null) >= 0) return 'unknown';
      } catch (_) { return 'unknown'; }
      var exact = false, uncertain = false;
      for (var i = 0; i < editors.length; i++) {
        try {
          if (!editors[i].visible()) continue;
          var editorSender = String(editors[i].sender());
          var address = senderAddress(editorSender);
          if (!address) return 'unknown';
          if (configured.indexOf(address) < 0) continue;
          // Outgoing editors expose no stored-draft identity. Matching account
          // plus changed fields cannot prove this editor belongs to another draft.
          if (String(editors[i].subject()) === subject &&
              editorSender.toLowerCase() === sender.toLowerCase()) exact = true;
          else uncertain = true;
        } catch (_) { return 'unknown'; }
      }
      return uncertain ? 'unknown' : exact ? 'open' : 'closed';
    }
    if (command.kind === 'read') {
      var outgoingEditors = mail.outgoingMessages();
      var editorState = visibleEditorState(outgoingEditors, String(message.subject()), String(message.sender()));
      var source = String(message.source());
      if (source.length > 900000) source = '';
      return JSON.stringify({kind:'read-evidence',
      messageId:command.messageId,mailboxId:command.mailboxId,rfcMessageId:String(message.messageId()),
      source:source,recipientCounts:{to:message.toRecipients().length,
        cc:message.ccRecipients().length,bcc:message.bccRecipients().length},editorState:editorState});
    }
    if (command.kind === 'dispatch') {
      var source = String(message.source());
      if (!source || source.length > 1000000 || String(message.subject()) !== command.expected.subject)
        return JSON.stringify({kind:'unavailable',code:'source-or-subject-mismatch'});
      var rfcMessageId = String(message.messageId());
      var bareRfcMessageId = rfcMessageId.replace(/^<([^<>]+)>$/, '$1');
      if (rfcMessageId.length > 255 || !/^[^\s<>@]+@[^\s<>@]+$/.test(bareRfcMessageId))
        return JSON.stringify({kind:'unavailable',code:'message-id-proof-unavailable'});
      var configured = accounts[0].emailAddresses().map(function(x) { return String(x).toLowerCase(); });
      var sender = String(command.expected.from).replace(/^.*<([^<>]+)>$/, '$1').toLowerCase();
      if (configured.indexOf(sender) < 0) return JSON.stringify({kind:'unavailable',code:'sender-account-mismatch'});
      var before = mail.outgoingMessages();
      if (before.length > 512) return JSON.stringify({kind:'unavailable',code:'outgoing-count-limit'});
      if (visibleEditorState(before, command.expected.subject, command.expected.from) !== 'closed')
        return JSON.stringify({kind:'unavailable',code:'native-editor-present'});
      var ids = before.map(function(x) { return String(x.id()); });
      mail.open(message);
      var added = mail.outgoingMessages().filter(function(x) { return ids.indexOf(String(x.id())) < 0; });
      if (added.length !== 1) return JSON.stringify({kind:'unknown',code:'native-editor-ambiguous'});
      var outgoing = added[0];
      outgoing.visible = false;
      function closeOwn(code) {
        try {
          mail.close(outgoing, {saving:'yes'});
          var held = box.messages.byId(Number(command.messageId));
          if (!held.exists() || String(held.source()) !== source)
            return JSON.stringify({kind:'unknown',code:'native-editor-close-changed-draft'});
          return JSON.stringify({kind:'unavailable',code:code});
        } catch (e) { return JSON.stringify({kind:'unknown',code:'native-editor-close-uncertain'}); }
      }
      function addresses(kind) {
        return outgoing[kind]().map(function(x) { return String(x.address()).toLowerCase(); });
      }
      function same(a, b) { return JSON.stringify(a) === JSON.stringify(b.map(function(x) { return x.toLowerCase(); })); }
      try {
        var storedFiles = message.mailAttachments().map(function(x) { return String(x.name()); }).sort();
        var composeFiles = outgoing.content.attachments().map(function(x) {
          return String(x.fileName()).split('/').pop();
        }).sort();
        if (String(outgoing.subject()) !== command.expected.subject ||
            String(outgoing.sender()).toLowerCase().indexOf(sender) < 0 ||
            String(outgoing.content()) !== String(message.content()) ||
            JSON.stringify(storedFiles) !== JSON.stringify(composeFiles) ||
            !same(addresses('toRecipients'), command.expected.to) ||
            !same(addresses('ccRecipients'), command.expected.cc) ||
            !same(addresses('bccRecipients'), command.expected.bcc))
          return closeOwn('native-editor-content-mismatch');
      } catch (e) { return closeOwn('native-editor-inspection-unavailable'); }
      var accepted = mail.send(outgoing);
      return JSON.stringify(accepted ? {kind:'dispatch-accepted',rfcMessageId:rfcMessageId} :
        {kind:'unknown',code:'send-not-accepted'});
    }
    var destination = resolve(command.destinationPath);
    if (!destination) return JSON.stringify({kind:'unavailable',code:'destination-mailbox-ambiguous'});
    var originalSource = String(message.source());
    var originalRfcMessageId = String(message.messageId());
    if (!originalSource || originalSource.length > 1000000)
      return JSON.stringify({kind:'unavailable',code:'source-proof-unavailable'});
    function destinationIds() {
      var held = destination.messages();
      if (held.length > 512) throw Error('destination-count-limit');
      return held.map(function(item) { return String(item.id()); });
    }
    var destinationBefore = destinationIds();
    mail.move(message, {to:destination});
    var matches = [];
    for (var poll = 0; poll < 8; poll++) {
      var added = destinationIds().filter(function(id) { return destinationBefore.indexOf(id) < 0; });
      matches = added.filter(function(id) {
        var candidate = destination.messages.byId(Number(id));
        return candidate.exists() && String(candidate.id()) === id &&
          String(candidate.messageId()) === originalRfcMessageId &&
          String(candidate.source()) === originalSource;
      });
      if (matches.length !== 0) break;
      if (poll < 7) $.NSThread.sleepForTimeInterval(0.25);
    }
    if (matches.length !== 1 || !/^[1-9][0-9]{0,15}$/.test(matches[0]))
      return JSON.stringify({kind:'unknown',code:'moved-id-unresolved'});
    return JSON.stringify({kind:'moved',messageId:matches[0],mailboxId:command.destinationMailboxId});
  }
  return JSON.stringify({kind:'unavailable',code:'native-fidelity-unverified'});
}`;

const SCRIPT_ARGV = Object.freeze(['/usr/bin/osascript', '-l', 'JavaScript', '-e', FIXED_JXA]);
let queue: Promise<void> = Promise.resolve();

function validIdentity(value: string): boolean {
  return typeof value === 'string' && value.length > 0 && value.length <= 512 && !/[\u0000-\u001f]/.test(value);
}

/** Envelope Index owns the mailbox URL; Mail scripting receives only validated path components. */
export function mailboxPathFromUrl(nativeAccountId: string, mailboxUrl: string): string[] {
  const match = /^[a-z][a-z0-9+.-]*:\/\/([^/]+)\/(.+)$/i.exec(mailboxUrl);
  if (!match) throw new Error('invalid mailbox identity');
  let authority: string;
  let components: string[];
  try {
    authority = decodeURIComponent(match[1]!);
    components = match[2]!.split('/').map((part) => decodeURIComponent(part));
  } catch {
    throw new Error('invalid mailbox identity');
  }
  if (authority !== nativeAccountId) throw new Error('mailbox account mismatch');
  if (
    components.length > 8 ||
    components.some((part) => !validIdentity(part) || part === '.' || part === '..' || /[\\/]/.test(part))
  )
    throw new Error('invalid mailbox identity');
  return components;
}

function validate(command: MailAutomationCommand): void {
  if (
    !validIdentity(command.account.accountId) ||
    !validIdentity(command.account.nativeAccountId) ||
    !validIdentity(command.account.storeEpoch)
  )
    throw new Error('invalid account identity');
  if (
    command.kind !== 'read' &&
    command.kind !== 'probe-crosswalk' &&
    command.kind !== 'probe-message' &&
    !validIdentity(command.operationId)
  )
    throw new Error('invalid operation identity');
  if (
    command.kind !== 'create' &&
    command.kind !== 'probe-crosswalk' &&
    (!validIdentity(command.messageId) || !validIdentity(command.mailboxId))
  )
    throw new Error('invalid message identity');
  if (command.kind === 'probe-message') {
    mailboxPathFromUrl(command.account.nativeAccountId, command.mailboxId);
    if (!/^[1-9][0-9]{0,15}$/.test(command.messageId)) throw new Error('invalid native message id');
  }
  if (command.kind === 'create') {
    if (!command.account.draftsMailboxId) throw new Error('drafts mailbox required');
    mailboxPathFromUrl(command.account.nativeAccountId, command.account.draftsMailboxId);
    if (command.parent && (!validIdentity(command.parent.messageId) || !validIdentity(command.parent.mailboxId)))
      throw new Error('invalid parent identity');
    if (command.attachments.some((file) => !validIdentity(file.path) || !validIdentity(file.sha256)))
      throw new Error('invalid attachment identity');
  }
  if (command.kind === 'retire' || command.kind === 'restore') {
    if (!command.account.draftsMailboxId || !command.account.trashMailboxId) throw new Error('mailbox roles required');
    if (command.kind === 'retire' && command.mailboxId !== command.account.draftsMailboxId)
      throw new Error('retire requires exact Drafts identity');
    if (command.kind === 'restore' && command.mailboxId !== command.account.trashMailboxId)
      throw new Error('restore requires exact Trash identity');
  }
}

/**
 * How Brief starts osascript: piped, and with a minimal environment (gate-dev-switches-at-build-time decision 6),
 * so no API key from the launching shell and no BRIEF_* name reaches it. The locale names stay: osascript uses
 * them to encode text that is not ASCII.
 */
export function mailChildSpawnOptions(env: NodeJS.ProcessEnv = process.env): {
  stdio: ['pipe', 'pipe', 'pipe'];
  windowsHide: true;
  env: NodeJS.ProcessEnv;
} {
  return { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: minimalHelperEnv(env) };
}

export const executeMailChild: MailChildExecutor = (argv, input, signal) =>
  new Promise((resolve, reject) => {
    const child = spawn(argv[0]!, argv.slice(1), mailChildSpawnOptions());
    let stdout = '';
    let stderr = '';
    let settled = false;
    let childTimedOut = false;
    const timeout = setTimeout(() => {
      childTimedOut = true;
      child.kill('SIGKILL');
    }, 22_000);
    const abort = () => child.kill('SIGKILL');
    signal.addEventListener('abort', abort, { once: true });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
      if (stdout.length > 1_000_000) child.kill('SIGKILL');
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
      if (stderr.length > 64_000) child.kill('SIGKILL');
    });
    child.on('error', (error) => {
      if (!settled) {
        settled = true;
        reject(error);
      }
    });
    child.on('close', (exitCode) => {
      clearTimeout(timeout);
      signal.removeEventListener('abort', abort);
      if (!settled) {
        settled = true;
        if (childTimedOut) reject(new Error('child-timeout'));
        else resolve({ stdout, stderr, exitCode });
      }
    });
    child.stdin.end(input);
  });

export function createMailAutomation(
  options: {
    execute?: MailChildExecutor;
    onDiagnostic?: (diagnostic: { exitCode: number | null; stderr: string }) => void;
  } = {},
) {
  const execute = options.execute ?? executeMailChild;
  return {
    async runMailCommand(command: MailAutomationCommand, signal: AbortSignal): Promise<MailAutomationResult> {
      validate(command);
      const previous = queue;
      let release!: () => void;
      queue = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
      const eventAbort = new AbortController();
      let eventTimedOut = false;
      const timeout = setTimeout(() => {
        eventTimedOut = true;
        eventAbort.abort();
      }, 15_000);
      const abort = () => eventAbort.abort();
      signal.addEventListener('abort', abort, { once: true });
      try {
        if (signal.aborted) return { kind: 'unknown', code: 'aborted' };
        const input =
          command.kind === 'probe-message'
            ? { ...command, mailboxPath: mailboxPathFromUrl(command.account.nativeAccountId, command.mailboxId) }
            : command.kind === 'create'
              ? {
                  ...command,
                  draftsMailboxPath: mailboxPathFromUrl(
                    command.account.nativeAccountId,
                    command.account.draftsMailboxId!,
                  ),
                  parent: command.parent
                    ? {
                        ...command.parent,
                        mailboxPath: mailboxPathFromUrl(command.account.nativeAccountId, command.parent.mailboxId),
                      }
                    : null,
                }
              : command.kind === 'read' ||
                  command.kind === 'retire' ||
                  command.kind === 'restore' ||
                  command.kind === 'dispatch'
                ? {
                    ...command,
                    mailboxPath: mailboxPathFromUrl(command.account.nativeAccountId, command.mailboxId),
                    ...(command.kind === 'retire' || command.kind === 'restore'
                      ? {
                          destinationMailboxId:
                            command.kind === 'retire'
                              ? command.account.trashMailboxId
                              : command.account.draftsMailboxId,
                          destinationPath: mailboxPathFromUrl(
                            command.account.nativeAccountId,
                            (command.kind === 'retire'
                              ? command.account.trashMailboxId
                              : command.account.draftsMailboxId)!,
                          ),
                        }
                      : {}),
                  }
                : command;
        let child = await execute(SCRIPT_ARGV, JSON.stringify(input), eventAbort.signal);
        if (child.exitCode !== 0) {
          options.onDiagnostic?.({ exitCode: child.exitCode, stderr: child.stderr.slice(-4096) });
          return { kind: 'unknown', code: eventTimedOut ? 'apple-event-timeout' : 'native-failed' };
        }
        let parsed: unknown = JSON.parse(child.stdout.trim());
        if (
          command.kind === 'create' &&
          parsed &&
          typeof parsed === 'object' &&
          'kind' in parsed &&
          parsed.kind === 'create-submitted'
        ) {
          const before = 'beforeDraftIds' in parsed ? parsed.beforeDraftIds : null;
          if (
            !Array.isArray(before) ||
            before.length > 512 ||
            new Set(before).size !== before.length ||
            before.some((id) => typeof id !== 'string' || !/^[1-9][0-9]{0,15}$/.test(id))
          )
            return { kind: 'unknown', code: 'invalid-native-result' };
          if (eventAbort.signal.aborted)
            return { kind: 'unknown', code: eventTimedOut ? 'apple-event-timeout' : 'aborted' };
          // This second child is strictly read-only. The native Save above is never invoked again.
          child = await execute(
            SCRIPT_ARGV,
            JSON.stringify({ ...input, kind: 'locate-created', beforeDraftIds: before }),
            eventAbort.signal,
          );
          if (child.exitCode !== 0) {
            options.onDiagnostic?.({ exitCode: child.exitCode, stderr: child.stderr.slice(-4096) });
            return { kind: 'unknown', code: eventTimedOut ? 'apple-event-timeout' : 'native-failed' };
          }
          parsed = JSON.parse(child.stdout.trim());
        }
        if (!parsed || typeof parsed !== 'object' || !('kind' in parsed))
          return { kind: 'unknown', code: 'invalid-native-result' };
        const result = parsed as MailAutomationResult;
        if (
          result.kind === 'created' &&
          command.kind === 'create' &&
          /^[1-9][0-9]{0,15}$/.test(result.messageId) &&
          result.mailboxId === command.account.draftsMailboxId
        )
          return result;
        if (
          result.kind === 'moved' &&
          (command.kind === 'retire' || command.kind === 'restore') &&
          /^[1-9][0-9]{0,15}$/.test(result.messageId) &&
          result.mailboxId ===
            (command.kind === 'retire' ? command.account.trashMailboxId : command.account.draftsMailboxId)
        )
          return result;
        if (
          result.kind === 'read-evidence' &&
          command.kind === 'read' &&
          result.messageId === command.messageId &&
          result.mailboxId === command.mailboxId &&
          typeof result.rfcMessageId === 'string' &&
          result.rfcMessageId.length <= 1024 &&
          typeof result.source === 'string' &&
          result.source.length <= 1_000_000 &&
          result.recipientCounts &&
          Number.isSafeInteger(result.recipientCounts.to) &&
          Number.isSafeInteger(result.recipientCounts.cc) &&
          Number.isSafeInteger(result.recipientCounts.bcc) &&
          result.recipientCounts.to >= 0 &&
          result.recipientCounts.cc >= 0 &&
          result.recipientCounts.bcc >= 0 &&
          (result.editorState === 'closed' || result.editorState === 'open' || result.editorState === 'unknown')
        )
          return result;
        if (
          result.kind === 'message-probe' &&
          command.kind === 'probe-message' &&
          result.nativeAccountId === command.account.nativeAccountId &&
          result.messageId === command.messageId &&
          Array.isArray(result.mailboxPath) &&
          JSON.stringify(result.mailboxPath) ===
            JSON.stringify(mailboxPathFromUrl(command.account.nativeAccountId, command.mailboxId)) &&
          typeof result.rfcMessageId === 'string' &&
          result.rfcMessageId.length <= 1024
        )
          return result;
        if (
          result.kind === 'crosswalk' &&
          result.nativeAccountId === command.account.nativeAccountId &&
          Array.isArray(result.mailboxes) &&
          Array.isArray(result.emailAddresses) &&
          result.emailAddresses.length <= 16 &&
          result.emailAddresses.every((address) => typeof address === 'string' && address.length <= 512) &&
          result.rolePaths &&
          (['drafts', 'trash'] as const).every(
            (role) =>
              Array.isArray(result.rolePaths[role]) &&
              result.rolePaths[role].length <= 16 &&
              result.rolePaths[role].every(
                (path) => Array.isArray(path) && path.length > 0 && path.length <= 8 && path.every(validIdentity),
              ),
          ) &&
          result.mailboxes.length <= 512 &&
          result.mailboxes.every(
            (box) =>
              typeof box.name === 'string' &&
              Array.isArray(box.path) &&
              box.path.length <= 8 &&
              box.path.every(validIdentity) &&
              box.name === box.path.at(-1),
          )
        )
          return result;
        if (result.kind === 'ok') return result;
        if (
          result.kind === 'dispatch-accepted' &&
          command.kind === 'dispatch' &&
          typeof result.rfcMessageId === 'string' &&
          result.rfcMessageId.length <= 255 &&
          /^[^\s<>@]+@[^\s<>@]+$/.test(result.rfcMessageId.replace(/^<([^<>]+)>$/, '$1'))
        )
          return result;
        if (result.kind === 'unknown' && typeof result.code === 'string' && result.code.length <= 128) return result;
        if (result.kind === 'unavailable' && typeof result.code === 'string') return result;
        return { kind: 'unknown', code: 'invalid-native-result' };
      } catch (error) {
        return {
          kind: 'unknown',
          code: eventTimedOut
            ? 'apple-event-timeout'
            : error instanceof Error && error.message === 'child-timeout'
              ? 'child-timeout'
              : 'native-uncertain',
        };
      } finally {
        clearTimeout(timeout);
        signal.removeEventListener('abort', abort);
        release();
      }
    },
  };
}
