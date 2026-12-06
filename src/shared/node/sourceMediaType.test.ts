import { expect, it } from 'vitest';
import { sourceMediaType } from './sourceFileType';
it('maps browser candidates without converting or admitting active documents', () => {
  expect(sourceMediaType('image/png', null)).toEqual({ kind: 'image', mimeType: 'image/png' });
  expect(sourceMediaType('VIDEO/MP4; codecs=avc1', null)).toEqual({ kind: 'video', mimeType: 'video/mp4' });
  expect(sourceMediaType(null, 'public.png')).toEqual({ kind: 'image', mimeType: 'image/png' });
  expect(sourceMediaType('application/octet-stream', null, 'png')).toEqual({ kind: 'image', mimeType: 'image/png' });
  for (const mime of ['image/svg+xml', 'text/html', 'application/pdf', 'image/heic', 'image/tiff'])
    expect(sourceMediaType(mime, 'public.png', 'png')).toBeNull();
  expect(sourceMediaType(null, 'public.image')).toBeNull();
});
