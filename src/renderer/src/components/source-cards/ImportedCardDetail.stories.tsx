import type { Meta } from '@storybook/react-vite';
import { AppleCardDetail, GoogleCardDetail } from './ImportedCardDetail';
import { appleCard, googleCard } from '../../../preview/data/sourceCardExamples';

export default { title: 'Components/Source cards/Imported detail', component: AppleCardDetail } satisfies Meta;
export const Apple = { render: () => <AppleCardDetail contactId="preview-contact-maya" selected={appleCard} /> };
export const Google = {
  render: () => <GoogleCardDetail accountLabel="Work" contactId="preview-contact-maya" selected={googleCard} />,
};
