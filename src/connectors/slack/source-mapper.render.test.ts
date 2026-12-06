// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { slackText } from './source-mapper';
import { slackBodyToMarkdown } from '../../shared/web/sourceBody/slack';
import { comparableText, renderBody } from '../../shared/web/sourceBody/testing';

const names = { user: () => 'Ana Costa', channel: () => null };
/** A Slack message as the reader shows it: mapped by slackText, then converted for display. */
const show = (mrkdwn: string) => renderBody(slackBodyToMarkdown(slackText(mrkdwn, names)));

describe('a Slack message from mapper to reader', () => {
  for (const typed of ['2 * 3 * 4', 'a ~ b ~ c', '* not bold *']) {
    it(`shows ${JSON.stringify(typed)} as typed`, () => {
      const body = show(typed);
      for (const tag of ['strong', 'em', 'del', 'ul']) expect(body.querySelector(tag), tag).toBeNull();
      expect(comparableText(body.textContent)).toBe(typed);
    });
  }

  it('shows a bold span with a mention in it and a mention after a CJK character with no stray marks', () => {
    expect([...show('*hi <@U1>* ok').querySelectorAll('strong')].map((node) => node.textContent)).toEqual([
      'hi @Ana Costa',
    ]);
    expect(comparableText(show('お疲れ様です<@U1>').textContent)).toBe('お疲れ様です@Ana Costa');
  });
});
