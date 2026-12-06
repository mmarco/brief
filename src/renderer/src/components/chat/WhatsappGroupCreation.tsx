import { Button } from '../ui/button';
export function WhatsappGroupCreation({
  name,
  members,
  busy,
  onCreate,
}: {
  name: string;
  members: string[];
  busy: boolean;
  onCreate: () => void;
}): JSX.Element {
  return (
    <section className="chat-group-creation" aria-label="WhatsApp group preparation">
      <h3>Create group: {name}</h3>
      <p>{members.length} selected members</p>
      <p>
        Creating the group is a separate WhatsApp action. Review the resulting membership before sending its first
        message.
      </p>
      <Button disabled={busy} onClick={onCreate}>
        Create group
      </Button>
    </section>
  );
}
