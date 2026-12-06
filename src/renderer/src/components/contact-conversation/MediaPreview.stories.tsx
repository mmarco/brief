import type { Meta } from '@storybook/react-vite';
import { MediaPreview } from './MediaPreview';
export default { title: 'Components/contact-conversation/MediaPreview' } satisfies Meta;
export const Document = {
  render: () => (
    <MediaPreview
      href="/content/preview-gmail-roadmap"
      onOpen={() => {}}
      thumbnails={undefined}
      facts={{
        coverage: 'complete',
        attachments: [
          {
            kind: 'document',
            filename: 'Quarterly plan.pdf',
            mimeType: 'application/pdf',
            declaredSize: 430080,
            availability: 'available',
          },
        ],
      }}
    />
  ),
};
