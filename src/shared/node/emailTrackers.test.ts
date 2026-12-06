import { describe, expect, it } from 'vitest';
import { isEmailTracker } from './emailTrackers';

/** native-email-rendering D4: open-tracking images Brief never requests, and real content it must keep loading. */
describe('isEmailTracker', () => {
  it.each([
    'https://info.key.com/pub/as?_ri_=X0Gzc2X%3DCQjk&_ei_=EZsV',
    'https://u123.ct.sendgrid.net/wf/open?upn=abc',
    'https://example.us4.list-manage.com/track/open.php?u=1&id=2',
    'https://mandrillapp.com/track/open.php?u=1',
    'https://eotrx.substackcdn.com/o/0d48ce3dbba3fb11/p.gif',
    'https://email.mg-d0.substack.com/o/eJxskMtuwyAURL8m7GLx9GPBt6',
    'https://sli.businessinsider.com/imp?s=1092449&e=x',
    'https://cl.exct.net/open.aspx?ffcb10-fec',
    'https://track.hubspot.com/__ptq.gif?a=1',
    'https://mailtrack.io/trace/mail/abc.png',
    'https://t.yesware.com/t/abc/open.gif',
    'https://www.google-analytics.com/collect?v=1&t=event',
  ])('blocks %s', (url) => {
    expect(isEmailTracker(url)).toBe(true);
  });

  it.each([
    'https://info.key.com/assets/responsysimages/kyb1/contentlibrary/creditcard/2020/07_july/kb_nav_logo.png',
    'https://m.media-amazon.com/images/G/01/outbound/OutboundTemplates/Amazon_logo_US.png',
    'https://substackcdn.com/image/fetch/$s_!Rt8r!,w_40,h_40/https%3A%2F%2Fsubstack.com%2Favatar.png',
    'https://secure.img1-fg.wfcdn.com/im/12345678/resize-h400-w400%5Ecompr-r85/1.jpg',
    'https://library.iterable.com/1234/hero.gif',
    'https://www.businessinsider.com/public/assets/logo.png',
    'https://ar.rdcpix.com/abc/photo.jpg',
    'https://media.licdn.com/dms/image/v2/abc/profile.jpg',
    'https://static.chasecdn.com/content/logo.png',
    'https://www.key.com/pub/assets/banner.png',
    'https://cdn.example.com/open-house/photo.jpg',
    'not a url',
  ])('keeps %s', (url) => {
    expect(isEmailTracker(url)).toBe(false);
  });
});
