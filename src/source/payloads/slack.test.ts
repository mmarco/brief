import { describe, expect, it } from 'vitest';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { slackExternalLink, slackHandle, slackMessageKey, slackProfileKey, validateSlackPayload } from './slack';
import { refusal, variant, type Edit } from './testing';

const TEAM = 'T0FIXTURE';
const party = (userId: string, name: string | null = null): Record<string, unknown> => ({
  userId,
  value: slackHandle(TEAM, userId),
  name,
  bot: false,
});
const ana = party('U1ANA', 'Ana');
const bo = party('W2BO', 'Bo');
const me = party('U0ME');

/** The acceptance fixture as a channel thread reply with files and a reaction. */
const message = variant(fixturePayload('s1', 'slack'), (d) => {
  d.conversationId = 'C1';
  d.nativeKey = slackMessageKey('C1', d.ts);
  d.threadTs = '1700000000.000100';
  d.conversation = { kind: 'channel', name: 'general', members: [ana, bo, me] };
  d.replyCount = 0;
  d.participants = [
    { role: 'sender', self: false, party: ana },
    { role: 'to', self: false, party: bo },
    { role: 'to', self: true, party: me },
  ];
  d.mentionsSelf = true;
  d.subtype = 'thread_broadcast';
  d.editedAt = 150;
  d.attachments = [
    {
      key: 'F1',
      name: 'plan.pdf',
      title: 'Plan',
      mimeType: 'application/pdf',
      size: 4096,
      mode: 'hosted',
      downloadable: true,
      externalUrl: null,
    },
    {
      key: 'F2',
      name: null,
      title: 'Roadmap',
      mimeType: null,
      size: null,
      mode: 'external',
      downloadable: false,
      externalUrl: 'https://docs.example.test/roadmap',
    },
  ];
  d.reactions = [{ emoji: 'tada', count: 3, self: true, users: [me.value, bo.value] }];
});
/** A profile card (D117) of someone seen in an imported conversation. */
const profile = variant(fixturePayload('s1', 'slack'), (d) => {
  for (const field of Object.keys(d))
    if (!['nativeKey', 'context', 'title', 'body', 'bodyFormat', 'bodyStatus', 'source', 'teamId'].includes(field))
      delete d[field];
  Object.assign(d, {
    type: 'profile',
    nativeKey: slackProfileKey('U1ANA'),
    timestamp: null,
    userId: 'U1ANA',
    handle: slackHandle(TEAM, 'U1ANA'),
    realName: 'Ana Lopez',
    displayName: 'ana',
    jobTitle: null,
    email: 'ana@example.test',
    phone: '+14155551234',
    bot: false,
    deactivated: false,
    external: false,
    self: false,
  });
});
const check = (edit: Edit): string | null => refusal(() => validateSlackPayload(variant(message, edit)));
const checkProfile = (edit: Edit): string | null => refusal(() => validateSlackPayload(variant(profile, edit)));

describe('validateSlackPayload', () => {
  it('accepts the acceptance fixture, a channel reply with files and a profile card', () => {
    expect(refusal(() => validateSlackPayload(variant(fixturePayload('s1', 'slack'))))).toBeNull();
    expect(check(() => undefined)).toBeNull();
    expect(checkProfile(() => undefined)).toBeNull();
  });

  it('accepts an outgoing message, and an incoming one in a channel the user never posts to', () => {
    const outgoing: Edit = (d) => {
      d.direction = 'outgoing';
      d.sender = me;
      d.participants = [
        { role: 'sender', self: true, party: me },
        { role: 'to', self: false, party: ana },
      ];
    };
    expect(check(outgoing)).toBeNull();
    expect(check((d) => d.participants.pop())).toBeNull();
  });

  it.each<[string, Edit, string]>([
    ['a workspace id of the wrong shape', (d) => (d.teamId = 'X0FIXTURE'), 'invalid-slack-id'],
    ['a workspace without an id', (d) => (d.teamId = ''), 'empty-key'],
    ['a context other than work', (d) => (d.context = 'personal'), 'slack-context'],
    ['a record of an unknown type', (d) => (d.type = 'file'), 'invalid-slack-type'],
    ['a conversation id of the wrong shape', (d) => (d.conversationId = 'X1'), 'invalid-slack-id'],
    ['a timestamp of the wrong shape', (d) => (d.ts = '1700000000.1'), 'invalid-slack-ts'],
    ['a native key of another message', (d) => (d.nativeKey = slackMessageKey('C2', d.ts)), 'slack-native-key'],
    ['a thread timestamp of the wrong shape', (d) => (d.threadTs = 1700000000.0001), 'invalid-slack-ts'],
    ['a message without a date', (d) => (d.timestamp = null), 'invalid-date'],
    ['a conversation that is not an object', (d) => (d.conversation = 'general'), 'invalid-object'],
    ['a conversation of an unknown kind', (d) => (d.conversation.kind = 'huddle'), 'invalid-slack-conversation'],
    ['a conversation whose name is not text', (d) => (d.conversation.name = null), 'invalid-text'],
    ['conversation members that are not a list', (d) => (d.conversation.members = ana), 'invalid-list'],
    ['a member that is not an object', (d) => (d.conversation.members = ['U1ANA']), 'invalid-object'],
    ['a member id of the wrong shape', (d) => (d.conversation.members[0].userId = 'X1ANA'), 'invalid-slack-id'],
    [
      'a member of another workspace',
      (d) => (d.conversation.members[0].value = slackHandle('T2', 'U1ANA')),
      'invalid-slack-party',
    ],
    ['a member whose name is not text', (d) => (d.conversation.members[0].name = 1), 'invalid-text'],
    [
      'a member that does not say whether it is a bot',
      (d) => delete d.conversation.members[0].bot,
      'invalid-slack-party',
    ],
    ['a negative reply count', (d) => (d.replyCount = -1), 'invalid-slack-replies'],
    ['a reply count given as text', (d) => (d.replyCount = '2'), 'invalid-slack-replies'],
    ['a malformed sender', (d) => (d.sender = { ...ana, value: 'slack:T0FIXTURE:U9' }), 'invalid-slack-party'],
    ['an unknown direction', (d) => (d.direction = 'both'), 'invalid-direction'],
    ['participants that are not a list', (d) => (d.participants = null), 'invalid-list'],
    ['a participant that is not an object', (d) => (d.participants = ['U1ANA']), 'invalid-object'],
    ['a participant in an unknown role', (d) => (d.participants[0].role = 'cc'), 'invalid-role'],
    [
      'a participant that does not say whether it is the user',
      (d) => (d.participants[0].self = null),
      'invalid-participant',
    ],
    ['a participant whose party is malformed', (d) => (d.participants[1].party.bot = 'no'), 'invalid-slack-party'],
    ['the user receiving an outgoing message', (d) => (d.direction = 'outgoing'), 'participant-direction'],
    [
      'the same person twice in one role',
      (d) => (d.participants[1] = { ...d.participants[0] }),
      'duplicate-participant',
    ],
    ['the user twice in one role', (d) => d.participants.push({ ...d.participants[2] }), 'duplicate-participant'],
    ['two senders', (d) => (d.participants[1].role = 'sender'), 'invalid-participants'],
    [
      'an outgoing message without the user',
      (d) => ((d.direction = 'outgoing'), d.participants.pop()),
      'invalid-participants',
    ],
    ['a system flag that is not a boolean', (d) => (d.system = 'no'), 'invalid-slack-message'],
    ['a mention flag that is missing', (d) => delete d.mentionsSelf, 'invalid-slack-message'],
    ['a subtype that is not text', (d) => (d.subtype = 1), 'invalid-text'],
    ['an edit date that is not an integer', (d) => (d.editedAt = 'yesterday'), 'invalid-date'],
    ['files that are not a list', (d) => (d.attachments = null), 'invalid-list'],
    ['a file that is not an object', (d) => (d.attachments = ['F1']), 'invalid-object'],
    ['a file id of the wrong shape', (d) => (d.attachments[0].key = 'G1'), 'invalid-slack-id'],
    ['two files with one id', (d) => (d.attachments[1].key = 'F1'), 'duplicate-attachment-key'],
    ['a file title that is not text', (d) => (d.attachments[0].title = 2), 'invalid-text'],
    ['a file without a mode', (d) => (d.attachments[0].mode = ''), 'empty-key'],
    ['a negative file size', (d) => (d.attachments[0].size = -1), 'invalid-attachment-size'],
    ['a downloadable flag that is not a boolean', (d) => (d.attachments[0].downloadable = null), 'invalid-attachment'],
    [
      'a link on a file Slack hosts',
      (d) => (d.attachments[0].externalUrl = 'https://docs.example.test/a'),
      'invalid-slack-external-link',
    ],
    [
      'a link to a Slack host',
      (d) => (d.attachments[1].externalUrl = 'https://files.slack.com/F2'),
      'invalid-slack-external-link',
    ],
    [
      'a link carrying a Slack token',
      (d) => (d.attachments[1].externalUrl = 'https://docs.example.test/?t=xoxc-1'),
      'invalid-slack-external-link',
    ],
    [
      'a link the URL parser would rewrite',
      (d) => (d.attachments[1].externalUrl = 'https://DOCS.example.test'),
      'invalid-slack-external-link',
    ],
    ['reactions that are not a list', (d) => (d.reactions = {}), 'invalid-list'],
    ['a reaction that is not an object', (d) => (d.reactions = ['tada']), 'invalid-object'],
    ['a reaction without an emoji', (d) => (d.reactions[0].emoji = ''), 'empty-key'],
    ['a reaction with no count', (d) => (d.reactions[0].count = 0), 'invalid-reaction'],
    ['a reaction that does not say whether the user reacted', (d) => delete d.reactions[0].self, 'invalid-reaction'],
    ['reactors that are not a list', (d) => (d.reactions[0].users = me.value), 'invalid-list'],
    ['a reactor that is not a handle', (d) => (d.reactions[0].users = ['U0ME']), 'invalid-reaction'],
    ['a reactor of another workspace', (d) => (d.reactions[0].users = [slackHandle('T2', 'U0ME')]), 'invalid-reaction'],
    ['the same reactor twice', (d) => (d.reactions[0].users = [me.value, me.value]), 'invalid-reaction'],
    ['more reactors than the count', (d) => (d.reactions[0].count = 1), 'invalid-reaction'],
  ])('refuses a message with %s', (_case, edit, code) => {
    expect(check(edit)).toBe(code);
  });

  it.each<[string, Edit, string]>([
    ['a user id of the wrong shape', (d) => (d.userId = 'X1ANA'), 'invalid-slack-id'],
    ['a native key of another user', (d) => (d.nativeKey = slackProfileKey('U2')), 'slack-native-key'],
    ['a handle of another workspace', (d) => (d.handle = slackHandle('T2', 'U1ANA')), 'invalid-slack-handle'],
    ['a real name that is not text', (d) => (d.realName = 1), 'invalid-text'],
    ['an email without an @', (d) => (d.email = 'ana.example.test'), 'invalid-slack-email'],
    ['a phone that is not E.164', (d) => (d.phone = '(415) 555-1234'), 'invalid-slack-phone'],
    ['a deactivated flag that is not a boolean', (d) => (d.deactivated = 'no'), 'invalid-slack-profile'],
    ['a self flag that is missing', (d) => delete d.self, 'invalid-slack-profile'],
    ['a date, which a card never has', (d) => (d.timestamp = 100), 'slack-profile-timestamp'],
  ])('refuses a profile card with %s', (_case, edit, code) => {
    expect(checkProfile(edit)).toBe(code);
  });
});

describe('slackExternalLink', () => {
  it('keeps an https link as the URL parser writes it, and nothing else', () => {
    expect(slackExternalLink('https://docs.example.test/a?b=1')).toBe('https://docs.example.test/a?b=1');
    expect(slackExternalLink('https://DOCS.example.test')).toBe('https://docs.example.test/');
    for (const raw of [
      null,
      '',
      'http://docs.example.test/a',
      'https://someone@docs.example.test/',
      'https://localhost/a',
      'https://slack-edge.com/a',
      'https://x.slack.com/a',
      'https://docs.example.test/?t=xoxp-1',
      'https://docs.example.test/?t=xox%62-1',
      'https://docs.example.test/%E0%A4%A',
      `https://docs.example.test/${'a'.repeat(2048)}`,
      'not a url',
    ])
      expect(slackExternalLink(raw), String(raw)).toBeNull();
  });
});
