import { nativeMailProbeIdentity } from './native-mail-probe-identity';
import { renderEmailMarkdown } from '../src/shared/node/emailMarkup';
import { mkdtemp, mkdir, writeFile, readFile, realpath, lstat } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { join, dirname, basename, isAbsolute, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { defaultMailIndexPath } from '../src/connectors/apple-mail/path';
import { defaultEnvelopeIndexOpener } from '../src/connectors/apple-mail/envelope-index';
import { executeMailChild } from '../src/connectors/apple-mail/mail-automation';
import { readExactMail } from '../src/connectors/apple-mail/source-reader';
import { buildEmlxIndex, mailVersionRootFromIndexPath, unframeEmlx } from '../src/connectors/apple-mail/emlx';
import { inspectSavedMailSource } from '../src/connectors/apple-mail/mail-mime-proof';

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const actions = {
  '--open-owned-eml': 'open',
  '--import-owned-mbox': 'import',
  '--inspect-owned-import': 'inspect',
  '--move-owned-import': 'move',
  '--open-owned-stored': 'open-stored',
  '--clean-empty-import': 'clean-empty-import',
  '--clean-empty-import-by-name': 'clean-empty-import-by-name',
  '--inspect-native-objects': 'objects',
  '--construct-owned-mime': 'construct',
  '--construct-owned-mime-as': 'construct-as',
  '--duplicate-owned-outgoing': 'duplicate',
  '--redirect-owned-import': 'redirect',
  '--redirect-owned-trash-as': 'redirect-as',
  '--forward-owned-trash-as': 'forward-as',
  '--forward-owned-trash-settled-as': 'forward-settled-as',
} as const;

/** Exact owned Trash source only; caller data never becomes AppleScript source. */
export function buildNativeRedirectAppleScriptArgs(command: Record<string, unknown>): string[] {
  const current = command.current as Record<string, unknown> | undefined;
  const ids = command.beforeOutgoingIds;
  if (
    typeof command.nativeAccountId !== 'string' ||
    !/^[A-Za-z0-9-]{1,100}$/.test(command.nativeAccountId) ||
    typeof command.from !== 'string' ||
    !/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(command.from) ||
    typeof command.marker !== 'string' ||
    !/^BRIEF-OWNED-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(command.marker) ||
    !current ||
    current.accountKey !== command.nativeAccountId ||
    current.mailboxId !== `imap://${command.nativeAccountId}/Deleted%20Messages` ||
    typeof current.messageId !== 'string' ||
    !/^[0-9]{1,15}$/.test(current.messageId) ||
    typeof current.source !== 'string' ||
    current.source.length > 100_000 ||
    !current.source.includes(command.marker) ||
    !Array.isArray(ids) ||
    ids.length > 512 ||
    new Set(ids).size !== ids.length ||
    ids.some((id: unknown) => typeof id !== 'string' || !/^[0-9]{1,15}$/.test(id))
  )
    throw new Error('owned-redirect-as-command-required');
  return [
    command.nativeAccountId,
    command.from,
    current.messageId,
    current.source,
    command.marker,
    String(ids.length),
    ...ids,
  ];
}

export const fixedNativeRedirectAppleScript = `on run argv
  set nativeAccount to item 1 of argv
  set fromAddress to item 2 of argv
  set targetId to (item 3 of argv) as integer
  set exactSource to item 4 of argv
  set marker to item 5 of argv
  set expectedCount to (item 6 of argv) as integer
  set expectedIds to {}
  if (count of argv) is not (6 + expectedCount) then error "outgoing baseline malformed"
  repeat with i from 7 to count of argv
    set end of expectedIds to (item i of argv) as integer
  end repeat
  with timeout of 15 seconds
    tell application id "com.apple.mail"
      set accountsFound to every account whose id is nativeAccount
      if (count of accountsFound) is not 1 then error "native account ambiguous"
      set boundAccount to item 1 of accountsFound
      if email addresses of boundAccount does not contain fromAddress then error "native sender changed"
      set boxes to mailboxes of boundAccount
      if (count of boxes) > 128 then error "mailbox bound exceeded"
      set hits to {}
      repeat with box in boxes
        set hits to hits & (every message of box whose id is targetId)
      end repeat
      if (count of hits) is not 1 then error "owned source ambiguous"
      set sourceMessage to item 1 of hits
      if source of sourceMessage is not exactSource then error "owned source changed"
      if subject of sourceMessage is not ("Brief native MIME probe " & marker) then error "owned subject changed"
      if (count of to recipients of sourceMessage) is not 0 then error "unexpected source recipients"
      if (count of cc recipients of sourceMessage) is not 0 then error "unexpected source recipients"
      if (count of bcc recipients of sourceMessage) is not 0 then error "unexpected source recipients"
      set beforeIds to id of every outgoing message
      if (count of beforeIds) is not expectedCount then error "outgoing baseline changed"
      repeat with priorId in beforeIds
        if expectedIds does not contain (contents of priorId) then error "outgoing baseline changed"
      end repeat
      set beforeWindows to count of windows
      set ownedMessage to redirect sourceMessage without opening window
      set nativeId to id of ownedMessage
      set afterIds to id of every outgoing message
      if beforeIds contains nativeId then error "redirect identity unproved"
      if (count of afterIds) is not (expectedCount + 1) then error "redirect count unproved"
      repeat with priorId in beforeIds
        if afterIds does not contain (contents of priorId) then error "redirect baseline lost"
      end repeat
      if afterIds does not contain nativeId then error "redirect identity missing"
      if subject of ownedMessage is not ("Brief native MIME probe " & marker) then error "redirect subject changed"
      set actualSender to sender of ownedMessage
      if actualSender is not fromAddress and actualSender does not end with ("<" & fromAddress & ">") then error "redirect sender changed"
      if (count of to recipients of ownedMessage) is not 0 then error "unexpected redirect recipients"
      if (count of cc recipients of ownedMessage) is not 0 then error "unexpected redirect recipients"
      if (count of bcc recipients of ownedMessage) is not 0 then error "unexpected redirect recipients"
      set actualVisible to missing value
      set bodyPresent to false
      set fileCount to -1
      set diagnosticError to 0
      set windowDelta to -1
      try
        set actualVisible to visible of ownedMessage
        set windowDelta to (count of windows) - beforeWindows
        set bodyPresent to (content of ownedMessage as text) contains marker
        set fileCount to count of attachments of content of ownedMessage
      on error errorText number errorNumber
        set diagnosticError to errorNumber
      end try
      close ownedMessage saving no
      set closedOwned to (id of every outgoing message) does not contain nativeId
      return "owned-native-redirect-as|id=" & nativeId & "|visible=" & actualVisible & "|windowDelta=" & windowDelta & "|body=" & bodyPresent & "|files=" & fileCount & "|readError=" & diagnosticError & "|closed=" & closedOwned
    end tell
  end timeout
end run`;

// Only fixed command/expected-subject substitutions; manifest data remains in argv.
export const fixedNativeForwardAppleScript = fixedNativeRedirectAppleScript
  .replace('redirect sourceMessage without opening window', 'forward sourceMessage without opening window')
  .replace(
    'if subject of ownedMessage is not ("Brief native MIME probe " & marker)',
    'if subject of ownedMessage is not ("Fwd: Brief native MIME probe " & marker)',
  )
  .replace('owned-native-redirect-as|', 'owned-native-forward-as|');

export const fixedNativeSettledForwardAppleScript = fixedNativeForwardAppleScript
  .replace(
    'set actualVisible to visible of ownedMessage',
    'delay 5\n        set actualVisible to visible of ownedMessage',
  )
  .replace('owned-native-forward-as|', 'owned-native-forward-settled-as|');

export function parseNativeMimeProbeArgs(
  args: readonly string[],
): { kind: 'prepare' } | { kind: (typeof actions)[keyof typeof actions]; path: string } {
  if (args.length === 1 && args[0] === '--prepare-only') return { kind: 'prepare' };
  const kind = Object.hasOwn(actions, args[0] ?? '') ? actions[args[0] as keyof typeof actions] : undefined;
  if (args.length === 3 && args[1] === '--manifest' && isAbsolute(args[2]!) && kind) return { kind, path: args[2]! };
  throw new Error('explicit-owned-native-mime-probe-required');
}

/** Recipient-free research sample; it performs no Mail, filesystem or network operation. */
export function buildNativeMimeSample(marker: string, from: string) {
  if (!/^BRIEF-OWNED-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(marker))
    throw new Error('exact-owned-marker-required');
  if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(from)) throw new Error('canonical-from-required');
  const rendered = renderEmailMarkdown(
    [
      marker,
      '',
      '# Heading',
      '',
      '**Bold**, *italic*, ~~strike~~, [link](https://example.com/path), café 🦊',
      '',
      '- One',
      '  - Nested',
      '- Two',
      '',
      '3. Three',
      '',
      '> Quoted text',
      '>',
      '> > Nested quote',
      '',
      '`inline code`',
      '',
      '```',
      'code block',
      'second line',
      '```',
      '',
      '| A | B |',
      '| --- | --- |',
      '| C | D |',
      '',
      '---',
    ].join('\n'),
  );
  if (rendered.kind !== 'ok') throw new Error('unsupported-owned-sample');
  const attachment = Buffer.from(`${marker}\nOwned attachment bytes: café 🦊\n`);
  const attachmentName = 'owned-attachment.txt';
  const token = marker.slice('BRIEF-OWNED-'.length);
  const rfcMessageId = `<${token}@brief-owned.invalid>`;
  const mixed = `brief-mixed-${token}`,
    alternative = `brief-alternative-${token}`;
  const encoded = (value: string | Buffer) =>
    Buffer.from(value)
      .toString('base64')
      .match(/.{1,76}/g)!
      .join('\r\n');
  const mime = Buffer.from(
    [
      `From: ${from}`,
      `Subject: Brief native MIME probe ${marker}`,
      `Message-ID: ${rfcMessageId}`,
      'Date: Sun, 18 Oct 2026 12:00:00 +0000',
      'MIME-Version: 1.0',
      `Content-Type: multipart/mixed; boundary="${mixed}"`,
      '',
      `--${mixed}`,
      `Content-Type: multipart/alternative; boundary="${alternative}"`,
      '',
      `--${alternative}`,
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      encoded(rendered.text),
      `--${alternative}`,
      'Content-Type: text/html; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      encoded(rendered.html),
      `--${alternative}--`,
      `--${mixed}`,
      `Content-Type: text/plain; name="${attachmentName}"`,
      `Content-Disposition: attachment; filename="${attachmentName}"`,
      'Content-Transfer-Encoding: base64',
      '',
      encoded(attachment),
      `--${mixed}--`,
      '',
    ].join('\r\n'),
  );
  return { mime, html: rendered.html, text: rendered.text, attachment, attachmentName, rfcMessageId };
}

export const fixedNativeProbe = String.raw`ObjC.import('Foundation');
function run() {
  var data=$.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  var command=JSON.parse($.NSString.alloc.initWithDataEncoding(data,$.NSUTF8StringEncoding).js);
  if (['open','import','move','open-stored','clean-empty-import','objects','construct','duplicate','redirect'].indexOf(command.kind)<0) throw Error('invalid-probe');
  var mail=Application('Mail');
  var accounts=mail.accounts().filter(function(a){return String(a.id())===command.nativeAccountId;});
  if(accounts.length!==1 || accounts[0].emailAddresses().map(String).indexOf(command.from)<0) throw Error('native-account-changed');
  if(command.kind==='objects') {
    var outgoingIds=mail.outgoingMessages().map(function(x){return String(x.id());});
    if(outgoingIds.length>512) throw Error('outgoing-limit');
    var roots=mail.mailboxes().filter(function(b){return String(b.name())==='Import';});
    return JSON.stringify({kind:'owned-native-object-inventory',
      nativeAccountId:command.nativeAccountId,from:command.from,marker:command.marker,outgoingIds:outgoingIds,
      importRoots:roots.map(function(root){var count=null;try{count=root.messages().length;}catch(e){}
        return {name:String(root.name()),messageCount:count,children:root.mailboxes().map(function(b){return {name:String(b.name()),messageCount:b.messages().length};})};}),
      outgoing:mail.outgoingMessages().filter(function(x){return String(x.subject())==='Brief native MIME probe '+command.marker;}).map(function(x){return {id:String(x.id()),visible:x.visible(),subject:String(x.subject()),sender:String(x.sender()),to:x.toRecipients().length,cc:x.ccRecipients().length,bcc:x.bccRecipients().length};})});
  }
  if(command.kind==='clean-empty-import') {
    var roots=mail.mailboxes().filter(function(b){return String(b.name())==='Import';});
    if(roots.length!==1) throw Error('owned-import-root-ambiguous');
    var children=roots[0].mailboxes().filter(function(b){return String(b.name())==='owned';});
    if(children.length!==1 || children[0].messages().length!==0 || children[0].mailboxes().length!==0)
      throw Error('owned-import-not-empty');
    mail.delete(children[0]);
    if(roots[0].messages().length===0 && roots[0].mailboxes().length===0) mail.delete(roots[0]);
    return JSON.stringify({kind:'owned-empty-import-cleaned'});
  }
  var before=mail.outgoingMessages().map(function(x){return String(x.id());});
  if(before.length>512) throw Error('outgoing-limit');
  if(command.kind==='construct') {
    var outgoing=mail.make({new:'outgoing message',withData:$.NSData.dataWithContentsOfFile(command.path),
      withProperties:{sender:command.from,subject:'Brief native MIME probe '+command.marker,visible:false}});
    var id=String(outgoing.id());
    if(before.indexOf(id)>=0 || String(outgoing.subject())!=='Brief native MIME probe '+command.marker ||
       String(outgoing.sender()).indexOf(command.from)<0 || outgoing.toRecipients().length || outgoing.ccRecipients().length || outgoing.bccRecipients().length)
      throw Error('constructed-ownership-unproved');
    var observed={kind:'owned-mime-construction',id:id};
    try {observed.bodyContainsMarker=String(outgoing.content()).indexOf(command.marker)>=0;
      observed.literalMime=String(outgoing.content()).indexOf('MIME-Version:')>=0;
      observed.attachmentCount=outgoing.content.attachments().length;
    } catch(e) {observed.readError=String(e);}
    mail.close(outgoing,{saving:'no'});
    return JSON.stringify(observed);
  }
  if(command.kind==='open') mail.open(Path(command.path));
  else if(command.kind==='import') mail.importMailMailbox({at:Path(command.path)});
  else {
    var current=command.current;
    var url=String(current.mailboxId);
    var prefix='imap://'+command.nativeAccountId+'/';
    var parent;
    if(url.indexOf(prefix)===0) parent=accounts[0];
    else {
      prefix='local://'+current.accountKey+'/';
      if(url.indexOf(prefix)!==0) throw Error('mailbox-authority-mismatch');
      parent=mail;
    }
    url.slice(prefix.length).split('/').forEach(function(part){
      var matches=parent.mailboxes().filter(function(b){return String(b.name())===decodeURIComponent(part);});
      if(matches.length!==1) throw Error('mailbox-ambiguous');
      parent=matches[0];
    });
    var message=parent.messages.byId(Number(current.messageId));
    if(!message.exists() || String(message.source())!==current.source ||
       String(message.subject())!=='Brief native MIME probe '+command.marker ||
       message.toRecipients().length || message.ccRecipients().length || message.bccRecipients().length)
      throw Error('owned-message-changed');
    if(command.kind==='redirect') {
      if(!Array.isArray(command.beforeOutgoingIds) ||
        JSON.stringify(before.slice().sort())!==JSON.stringify(command.beforeOutgoingIds.slice().sort()))
        throw Error('outgoing-baseline-changed');
      var copy=mail.redirect(message,{openingWindow:false});
      var nativeId=String(copy.id());
      var created=mail.outgoingMessages().filter(function(x){return before.indexOf(String(x.id()))<0;});
      var sender=String(copy.sender());
      if(created.length!==1 || String(created[0].id())!==nativeId || before.indexOf(nativeId)>=0 ||
        String(copy.subject())!=='Brief native MIME probe '+command.marker ||
        (sender!==command.from && sender.slice(-command.from.length-2)!=='<'+command.from+'>') ||
        copy.toRecipients().length || copy.ccRecipients().length || copy.bccRecipients().length)
        throw Error('redirect-ownership-unproved');
      var proof={kind:'owned-native-redirect',id:nativeId,visible:copy.visible()};
      try {
        proof.bodyContainsMarker=String(copy.content()).indexOf(command.marker)>=0;
        proof.attachmentCount=copy.content.attachments().length;
        // Mail declares html content write-only. Its expected read failure must not hide the other diagnostics.
        proof.htmlContent=String(copy.htmlContent());
      } catch(e) { proof.readError=String(e); }
      finally { mail.close(copy,{saving:'no'}); }
      proof.closedWithoutSaving=!mail.outgoingMessages().some(function(x){return String(x.id())===nativeId;});
      return JSON.stringify(proof);
    }
    else if(command.kind==='duplicate') {
      mail.duplicate(message,{to:mail.outgoingMessages});
      var created=mail.outgoingMessages().filter(function(x){return before.indexOf(String(x.id()))<0;});
      if(created.length!==1) throw Error('duplicate-result-ambiguous');
      var copy=created[0];
      if(String(copy.subject())!=='Brief native MIME probe '+command.marker || String(copy.sender()).indexOf(command.from)<0 ||
        copy.toRecipients().length || copy.ccRecipients().length || copy.bccRecipients().length) throw Error('duplicate-ownership-unproved');
      var proof={kind:'owned-native-duplicate',id:String(copy.id()),visible:copy.visible(),bodyContainsMarker:String(copy.content()).indexOf(command.marker)>=0};
      mail.close(copy,{saving:'no'});
      return JSON.stringify(proof);
    }
    else if(command.kind==='open-stored') mail.open(message);
    else {
      if(url.indexOf('local://')!==0) throw Error('import-only-move');
      var targets=accounts[0].mailboxes().filter(function(b){return String(b.name())==='Drafts';});
      if(targets.length!==1) throw Error('draft-mailbox-ambiguous');
      mail.move(message,{to:targets[0]});
    }
  }
  var added=mail.outgoingMessages().filter(function(x){return before.indexOf(String(x.id()))<0;});
  return JSON.stringify({kind:'owned-native-mime-result',action:command.kind,
    newOutgoing:added.map(function(x){return {id:String(x.id()),visible:x.visible(),subject:String(x.subject()),
      to:x.toRecipients().length,cc:x.ccRecipients().length,bcc:x.bccRecipients().length};}),
    windowCount:mail.windows().length});
}`;

async function nativeEffect(directory: string, kind: string, command: Record<string, unknown>) {
  if (kind === 'redirect' || kind === 'redirect-as' || kind === 'forward-as' || kind === 'forward-settled-as') {
    const before = await executeMailChild(
      ['/usr/bin/osascript', '-l', 'JavaScript', '-e', fixedNativeProbe],
      JSON.stringify({ ...command, kind: 'objects' }),
      new AbortController().signal,
    );
    await writeFile(join(directory, `${kind}-preflight.json`), JSON.stringify(before), { mode: 0o600, flag: 'wx' });
    if (before.exitCode !== 0) throw new Error('redirect-preflight-failed');
    const inventory = JSON.parse(before.stdout);
    if (
      inventory.kind !== 'owned-native-object-inventory' ||
      inventory.nativeAccountId !== command.nativeAccountId ||
      inventory.from !== command.from ||
      inventory.marker !== command.marker ||
      !Array.isArray(inventory.outgoingIds) ||
      inventory.outgoingIds.length > 512 ||
      inventory.outgoingIds.some((id: unknown) => typeof id !== 'string' || !/^[0-9]+$/.test(id)) ||
      new Set(inventory.outgoingIds).size !== inventory.outgoingIds.length
    )
      throw new Error('redirect-preflight-unproved');
    command = { ...command, beforeOutgoingIds: inventory.outgoingIds };
  }
  if (kind !== 'objects')
    await writeFile(
      join(directory, `${kind}-intent.json`),
      JSON.stringify({
        kind,
        at: Date.now(),
        ...(kind === 'redirect' || kind === 'redirect-as' || kind === 'forward-as' || kind === 'forward-settled-as'
          ? {
              marker: command.marker,
              nativeAccountId: command.nativeAccountId,
              beforeOutgoingIds: command.beforeOutgoingIds,
              current: command.current,
            }
          : {}),
      }),
      {
        mode: 0o600,
        flag: 'wx',
      },
    );
  const cleanupScript = `tell application id "com.apple.mail"
    set roots to every mailbox whose name is "Import"
    if (count of roots) is not 1 then error "owned import root ambiguous"
    set targetBox to mailbox "owned" of mailbox "Import"
    if (count of messages of targetBox) is not 0 then error "owned import not empty"
    if (count of mailboxes of targetBox) is not 0 then error "owned import has children"
    delete targetBox
    return "owned-empty-import-leaf-cleaned"
  end tell`;
  const constructScript = `on run argv
    set sourcePath to item 1 of argv
    set marker to item 2 of argv
    set fromAddress to item 3 of argv
    set nativeAccount to item 4 of argv
    set mimeData to read POSIX file sourcePath as «class utf8»
    tell application id "com.apple.mail"
      set selectedAccounts to every account whose id is nativeAccount
      if (count of selectedAccounts) is not 1 then error "native account ambiguous"
      if email addresses of item 1 of selectedAccounts does not contain fromAddress then error "native sender changed"
      set beforeIds to id of every outgoing message
      set ownedMessage to make new outgoing message with data mimeData with properties {sender:fromAddress, subject:("Brief native MIME probe " & marker), visible:false}
      set nativeId to id of ownedMessage
      if beforeIds contains nativeId then error "not a new owned object"
      if (count of to recipients of ownedMessage) is not 0 then error "unexpected recipients"
      if (count of cc recipients of ownedMessage) is not 0 then error "unexpected recipients"
      if (count of bcc recipients of ownedMessage) is not 0 then error "unexpected recipients"
      set nativeText to content of ownedMessage as text
      set bodyPresent to nativeText contains marker
      set literalMime to nativeText contains "MIME-Version:"
      set fileCount to count of attachments of content of ownedMessage
      close ownedMessage saving no
      return "owned-mime-construction|" & nativeId & "|body=" & bodyPresent & "|literalMime=" & literalMime & "|files=" & fileCount
    end tell
  end run`;
  const result = await executeMailChild(
    kind === 'redirect-as' || kind === 'forward-as' || kind === 'forward-settled-as'
      ? [
          '/usr/bin/osascript',
          '-e',
          kind === 'redirect-as'
            ? fixedNativeRedirectAppleScript
            : kind === 'forward-as'
              ? fixedNativeForwardAppleScript
              : fixedNativeSettledForwardAppleScript,
          ...buildNativeRedirectAppleScriptArgs(command),
        ]
      : kind === 'construct-as'
        ? [
            '/usr/bin/osascript',
            '-e',
            constructScript,
            String(command.path),
            String(command.marker),
            String(command.from),
            String(command.nativeAccountId),
          ]
        : kind === 'clean-empty-import-by-name'
          ? ['/usr/bin/osascript', '-e', cleanupScript]
          : ['/usr/bin/osascript', '-l', 'JavaScript', '-e', fixedNativeProbe],
    JSON.stringify(command),
    new AbortController().signal,
  );
  await writeFile(join(directory, `${kind}-result.json`), JSON.stringify(result), {
    mode: 0o600,
    ...(kind !== 'objects' ? { flag: 'wx' } : {}),
  });
  let reportedStdout = result.stdout;
  if (kind === 'redirect' && result.exitCode === 0) {
    const proof = JSON.parse(result.stdout);
    const { htmlContent, ...metadata } = proof;
    reportedStdout = JSON.stringify({
      ...metadata,
      htmlLength: typeof htmlContent === 'string' ? htmlContent.length : null,
      htmlExact: htmlContent === buildNativeMimeSample(String(command.marker), String(command.from)).html,
    });
  }
  process.stdout.write(
    JSON.stringify({
      kind: 'owned-native-mime-child',
      exitCode: result.exitCode,
      stdout: reportedStdout,
      stderr: result.stderr,
    }) + '\n',
  );
}

export async function runProbe(args: readonly string[]) {
  const action = parseNativeMimeProbeArgs(args);
  const { nativeAccountId, from } = nativeMailProbeIdentity(process.env);
  if (action.kind === 'prepare') {
    const directory = await realpath(await mkdtemp(join(tmpdir(), 'brief-native-mail-mime-')));
    const marker = `BRIEF-OWNED-${randomUUID()}`;
    const sample = buildNativeMimeSample(marker, from);
    const db = defaultEnvelopeIndexOpener(defaultMailIndexPath(homedir()));
    let mailboxes: { id: number; url: string }[], drafts: { id: number }[];
    try {
      mailboxes = db.prepare('SELECT ROWID id,url FROM mailboxes ORDER BY ROWID LIMIT 513').all() as typeof mailboxes;
      drafts = db
        .prepare(
          'SELECT m.ROWID id FROM messages m JOIN mailboxes b ON b.ROWID=m.mailbox WHERE b.url=? ORDER BY m.ROWID DESC LIMIT 513',
        )
        .all(`imap://${nativeAccountId}/Drafts`) as typeof drafts;
      if (mailboxes.length > 512 || drafts.length > 512) throw new Error('bounded-inventory-limit');
    } finally {
      db.close();
    }
    await mkdir(join(directory, 'owned.mbox'), { mode: 0o700 });
    await writeFile(join(directory, 'owned.eml'), sample.mime, { mode: 0o600, flag: 'wx' });
    await writeFile(
      join(directory, 'owned.mbox', 'mbox'),
      Buffer.concat([Buffer.from(`From ${from} Sun Oct 18 12:00:00 2026\n`), sample.mime, Buffer.from('\n')]),
      { mode: 0o600, flag: 'wx' },
    );
    await writeFile(
      join(directory, 'manifest.json'),
      JSON.stringify({
        kind: 'brief-owned-native-mime-probe',
        directory,
        marker,
        nativeAccountId,
        from,
        sourceSha256: digest(sample.mime),
        attachmentSha256: digest(sample.attachment),
        rfcMessageId: sample.rfcMessageId,
        mailboxes,
        drafts: drafts.map((x) => x.id),
      }),
      { mode: 0o600, flag: 'wx' },
    );
    const prepared = {
      kind: 'owned-native-mime-prepared',
      directory,
      mailboxCount: mailboxes.length,
      draftCount: drafts.length,
    };
    process.stdout.write(JSON.stringify(prepared) + '\n');
    return prepared;
  }
  const directory = dirname(action.path);
  if (
    dirname(directory) !== (await realpath(tmpdir())) ||
    !basename(directory).startsWith('brief-native-mail-mime-') ||
    basename(action.path) !== 'manifest.json' ||
    (await realpath(directory)) !== directory
  )
    throw new Error('owned-profile-required');
  for (const path of [
    directory,
    action.path,
    join(directory, 'owned.eml'),
    join(directory, 'owned.mbox'),
    join(directory, 'owned.mbox', 'mbox'),
  ]) {
    const stat = await lstat(path);
    if (
      stat.isSymbolicLink() ||
      stat.uid !== process.getuid?.() ||
      (stat.mode & 0o077) !== 0 ||
      (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1 || stat.size > 100_000))
    )
      throw new Error('unsafe-owned-file');
  }
  const manifest = JSON.parse(await readFile(action.path, 'utf8'));
  if (
    manifest.kind !== 'brief-owned-native-mime-probe' ||
    manifest.directory !== directory ||
    manifest.nativeAccountId !== nativeAccountId ||
    manifest.from !== from
  )
    throw new Error('owned-manifest-mismatch');
  const sample = buildNativeMimeSample(manifest.marker, from);
  if (
    digest(await readFile(join(directory, 'owned.eml'))) !== digest(sample.mime) ||
    manifest.sourceSha256 !== digest(sample.mime) ||
    manifest.rfcMessageId !== sample.rfcMessageId ||
    manifest.attachmentSha256 !== digest(sample.attachment)
  )
    throw new Error('owned-source-changed');
  const expectedMbox = Buffer.concat([
    Buffer.from(`From ${from} Sun Oct 18 12:00:00 2026\n`),
    sample.mime,
    Buffer.from('\n'),
  ]);
  if (!(await readFile(join(directory, 'owned.mbox', 'mbox'))).equals(expectedMbox))
    throw new Error('owned-mbox-changed');
  if (action.kind === 'objects') {
    await nativeEffect(directory, action.kind, { kind: action.kind, nativeAccountId, from, marker: manifest.marker });
    return;
  }
  if (action.kind === 'clean-empty-import' || action.kind === 'clean-empty-import-by-name') {
    const db = defaultEnvelopeIndexOpener(defaultMailIndexPath(homedir()));
    try {
      const current = db
        .prepare(
          'SELECT m.ROWID id FROM messages m JOIN mailboxes b ON b.ROWID=m.mailbox WHERE b.url=? ORDER BY m.ROWID DESC LIMIT 513',
        )
        .all(`imap://${nativeAccountId}/Drafts`) as { id: number }[];
      if (JSON.stringify(current.map((x) => x.id)) !== JSON.stringify(manifest.drafts))
        throw new Error('draft-cleanup-incomplete');
      const boxes = db.prepare('SELECT ROWID id,url FROM mailboxes ORDER BY ROWID LIMIT 513').all() as {
        id: number;
        url: string;
      }[];
      const added = boxes.filter(
        (b) => !manifest.mailboxes.some((old: { id: number; url: string }) => old.id === b.id && old.url === b.url),
      );
      if (
        boxes.length > 512 ||
        added.length !== 1 ||
        !/^local:\/\/[^/]+\/Import\/owned$/.test(added[0]!.url) ||
        db.prepare('SELECT 1 FROM messages WHERE mailbox=? LIMIT 1').get(added[0]!.id)
      )
        throw new Error('owned-empty-import-not-proven');
    } finally {
      db.close();
    }
    await nativeEffect(directory, action.kind, { kind: action.kind, nativeAccountId, from });
    return;
  }
  if (
    action.kind === 'inspect' ||
    action.kind === 'move' ||
    action.kind === 'open-stored' ||
    action.kind === 'duplicate' ||
    action.kind === 'redirect' ||
    action.kind === 'redirect-as' ||
    action.kind === 'forward-as' ||
    action.kind === 'forward-settled-as'
  ) {
    // Only an exact previously observed source may be used after Mail rotates its RFC identity.
    const previousPath = join(directory, 'inspection.json');
    let trackedHashes: string[] = [];
    if (action.kind === 'duplicate') {
      const stat = await lstat(previousPath);
      if (
        !stat.isFile() ||
        stat.isSymbolicLink() ||
        stat.nlink !== 1 ||
        stat.uid !== process.getuid?.() ||
        stat.mode & 0o077 ||
        stat.size > 100_000
      )
        throw new Error('unsafe-owned-inspection');
      const previous = JSON.parse(await readFile(previousPath, 'utf8'));
      trackedHashes = previous.candidates
        .filter(
          (x: { fileExact: boolean; markerInBody: boolean; sourceSha256: string }) =>
            x.fileExact && x.markerInBody && /^[a-f0-9]{64}$/.test(x.sourceSha256),
        )
        .map((x: { sourceSha256: string }) => x.sourceSha256);
      if (trackedHashes.length !== 1) throw new Error('tracked-owned-source-required');
    }
    const path = defaultMailIndexPath(homedir()),
      db = defaultEnvelopeIndexOpener(path);
    const root = mailVersionRootFromIndexPath(path);
    try {
      const mailboxes = db.prepare('SELECT ROWID id,url FROM mailboxes ORDER BY ROWID LIMIT 513').all() as {
        id: number;
        url: string;
      }[];
      if (mailboxes.length > 512 || !Array.isArray(manifest.mailboxes)) throw new Error('bounded-inventory-limit');
      const added = mailboxes.filter(
        (box) =>
          !manifest.mailboxes.some((old: { id: number; url: string }) => old.id === box.id && old.url === box.url),
      );
      if (added.length > 8) throw new Error('ambiguous-import');
      const owned = [];
      const candidates = [];
      const draftBox = mailboxes.find((box) => box.url === `imap://${nativeAccountId}/Drafts`);
      const trashBox = mailboxes.find((box) => box.url === `imap://${nativeAccountId}/Deleted%20Messages`);
      const currentDrafts = draftBox
        ? (db
            .prepare('SELECT ROWID id FROM messages WHERE mailbox=? ORDER BY ROWID DESC LIMIT 513')
            .all(draftBox.id) as { id: number }[])
        : [];
      for (const box of [...added, ...(draftBox ? [draftBox] : []), ...(trashBox ? [trashBox] : [])]) {
        const ids = db
          .prepare('SELECT ROWID id FROM messages WHERE mailbox=? ORDER BY ROWID DESC LIMIT 513')
          .all(box.id) as { id: number }[];
        if (ids.length > 512) throw new Error('message-count-limit');
        const index = buildEmlxIndex({ mailRoot: root, mailboxUrls: [box.url], strictPermissions: true });
        for (const { id } of ids) {
          if (manifest.drafts.includes(id)) continue;
          const row = readExactMail(db, id);
          if (
            !row ||
            row.subject !== `Brief native MIME probe ${manifest.marker}` ||
            row.participants.some((p) => ['to', 'cc', 'bcc'].includes(p.role))
          )
            continue;
          const location = index.lookup(id);
          if (!location || location.partial) throw new Error('owned-import-source-unavailable');
          const mime = await inspectSavedMailSource(root, relative(root, location.path), new AbortController().signal);
          const candidate = {
            messageId: String(id),
            mailboxId: box.url,
            accountKey: row.accountKey,
            sourceSha256: mime.kind === 'verified' ? mime.sourceSha256 : null,
            htmlExact: mime.kind === 'verified' && mime.body === sample.html,
            fileExact:
              mime.kind === 'verified' &&
              mime.attachments.length === 1 &&
              mime.attachments[0]?.sha256 === digest(sample.attachment),
            sourcePath: location.path,
            rfcMessageId: row.rfcMessageId,
            markerInBody: mime.kind === 'verified' && mime.body.includes(manifest.marker),
          };
          candidates.push(candidate);
          if (row.rfcMessageId === sample.rfcMessageId) owned.push(candidate);
        }
      }
      const result = {
        kind: 'owned-native-mime-inspection',
        originalDraftsRestored: JSON.stringify(currentDrafts.map((x) => x.id)) === JSON.stringify(manifest.drafts),
        addedMailboxes: added,
        owned,
        candidates,
      };
      await writeFile(join(directory, 'inspection.json'), JSON.stringify(result), { mode: 0o600 });
      process.stdout.write(JSON.stringify(result) + '\n');
      if (action.kind !== 'inspect') {
        const selected =
          action.kind === 'duplicate'
            ? candidates.filter(
                (x) =>
                  x.fileExact &&
                  x.markerInBody &&
                  x.accountKey === nativeAccountId &&
                  trackedHashes.includes(x.sourceSha256 ?? ''),
              )
            : owned.filter((x) => x.htmlExact && x.fileExact);
        if (selected.length !== 1) throw new Error('owned-import-not-exact');
        const current = selected[0]!;
        const frame = unframeEmlx(await readFile(current.sourcePath));
        if (frame.truncated || digest(frame.rfc822) !== current.sourceSha256)
          throw new Error('owned-import-source-changed');
        await nativeEffect(directory, action.kind, {
          kind: action.kind,
          nativeAccountId,
          from,
          marker: manifest.marker,
          current: { ...current, source: frame.rfc822.toString('utf8') },
        });
      }
    } finally {
      db.close();
    }
    return;
  }
  // Journal before the single effect. Unknown outcomes are inspected; never automatically repeated.
  await nativeEffect(directory, action.kind, {
    kind: action.kind,
    path: join(
      directory,
      action.kind === 'open' || action.kind === 'construct' || action.kind === 'construct-as'
        ? 'owned.eml'
        : 'owned.mbox',
    ),
    nativeAccountId,
    from,
    marker: manifest.marker,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await runProbe(process.argv.slice(2));
