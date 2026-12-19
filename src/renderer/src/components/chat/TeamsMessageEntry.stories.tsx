import type { Meta } from '@storybook/react-vite';
import { TeamsFilePreview } from './TeamsMessageEntry';

// The Teams entry of the shared message toolbar renders in the ChatMessageView stories (TeamsPost). This file keeps
// the held image preview of a Teams file, which opens through a main-owned media grant.
const image =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#e8e4dc"/></svg>',
  );

export default {
  title: 'Components/Chat/Teams file preview',
  component: TeamsFilePreview,
  args: { name: 'whiteboard.png', open: async () => ({ url: image, grantId: 'preview-grant' }) },
  parameters: { briefHandlers: { releaseContentMedia: () => undefined } },
} satisfies Meta<typeof TeamsFilePreview>;

/** The Preview button of a held Teams image. Activating it opens the image in a dialog. */
export const HeldImage = {};

/** A file whose preview Teams no longer grants: the button reports the preview as unavailable. */
export const Unavailable = {
  args: {
    open: async () => {
      throw Error('teams-file-unavailable');
    },
  },
};
