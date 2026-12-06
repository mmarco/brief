import type { ContentMediaManifest } from '../../../shared/web/contentMedia';
// A local color swatch keeps this example independent of file grants and remote assets.
const image =
  '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="#e9eefd"/><circle cx="320" cy="200" r="98" fill="#2b4c7e"/></svg>';
export const mediaExample: ContentMediaManifest = {
  recordId: 'preview-image',
  accountId: 'preview-gmail',
  source: 'gmail',
  grantId: 'preview-grant',
  revision: 1,
  attachments: [
    {
      id: 'preview-swatch',
      filename: 'Color study.svg',
      kind: 'image',
      mimeType: 'image/svg+xml',
      state: 'downloaded',
      url: 'data:image/svg+xml,' + encodeURIComponent(image),
    },
  ],
};
