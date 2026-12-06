import { SourceLogo } from '../ui/SourceLogo';
const slack = new URL('../../assets/source-logos/chat-slack.webp', import.meta.url).href;
const teams = new URL('../../assets/source-logos/chat-teams.webp', import.meta.url).href;
export function ChatSourceLogo({
  source,
  size = 16,
  channel = false,
}: {
  source: string;
  size?: number;
  channel?: boolean;
}): JSX.Element {
  return source === 'slack' || source === 'teams' ? (
    <span
      className={`chat-source-logo${channel ? ' chat-channel-source' : ''}`}
      role="img"
      aria-label={source === 'slack' ? 'Slack' : 'MS Teams'}
    >
      <img src={source === 'slack' ? slack : teams} alt="" width={size} height={size} />
    </span>
  ) : (
    <SourceLogo source={source} size={size} className={channel ? 'chat-channel-source' : ''} />
  );
}
