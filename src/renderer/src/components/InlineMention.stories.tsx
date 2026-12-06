import type { Meta, StoryObj } from '@storybook/react-vite';
import { useRef, useState } from 'react';
import type { DraftContact } from '../lib/contactMention';
import { useInlineMention } from './InlineMention';
import { Icon } from './ui/Icon';

/** A field that uses useInlineMention the way the Search and Ask fields do. */
function MentionField({
  multiline,
  initial,
  contact,
}: {
  multiline: boolean;
  initial: string;
  contact: DraftContact;
}): JSX.Element {
  const input = useRef<HTMLInputElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const [value, setValue] = useState(initial);
  const [selected, setSelected] = useState<DraftContact | null>(contact);
  const onChange = (next: string, picked: DraftContact | null): void => {
    setValue(next);
    setSelected(picked);
  };
  const line = useInlineMention({ field: input, value, contact: selected, onChange });
  const question = useInlineMention({ field: area, value, contact: selected, onChange });
  if (multiline) {
    return (
      <form className="ask-composer" style={{ width: 360 }} onSubmit={(event) => event.preventDefault()}>
        <textarea
          ref={area}
          aria-label="Question"
          rows={3}
          value={question.display}
          onChange={question.onChange}
          onSelect={question.onSelect}
          onCopy={question.onCopy}
          onCut={question.onCut}
          onKeyDown={(event) => {
            if (!question.onKeyDown(event)) question.picker.onKeyDown(event);
          }}
        />
        {question.overlay}
        {question.picker.panel}
      </form>
    );
  }
  return (
    <div role="search" className="search-bar" style={{ width: 640 }}>
      <label className="search-bar__control">
        <Icon name="search" />
        <input
          ref={input}
          type="text"
          className="search-bar__input"
          aria-label="Search"
          value={line.display}
          onChange={line.onChange}
          onSelect={line.onSelect}
          onCopy={line.onCopy}
          onCut={line.onCut}
          onKeyDown={(event) => {
            if (!line.onKeyDown(event)) line.picker.onKeyDown(event);
          }}
        />
        {line.overlay}
      </label>
      {line.picker.panel}
    </div>
  );
}

const meta = {
  title: 'Components/Inline Contact mention',
  component: MentionField,
  args: {
    multiline: false,
    initial: 'what did I talk to  about?',
    contact: { contactId: 'preview-contact-maya', label: 'Maya Chen', offset: 19 },
  },
  parameters: { productionOwner: 'src/renderer/src/components/InlineMention.tsx' },
} satisfies Meta<typeof MentionField>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The 34px top-bar field with the chip where `@` was typed. */
export const SearchField: Story = {};

/** The Ask and Assistant question: the chip wraps with the text. */
export const WrappingQuestion: Story = {
  args: {
    multiline: true,
    initial: 'Did  confirm the venue for the Lisbon offsite and the dinner plan?',
    contact: { contactId: 'preview-contact-maya', label: 'Maya Chen', offset: 4 },
  },
};
