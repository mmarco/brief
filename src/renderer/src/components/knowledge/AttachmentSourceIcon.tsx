import { SOURCE_DESCRIPTORS, type SourceKind } from '../../../../shared/web/sourceDescriptors';
import { SourceLogo } from '../ui/SourceLogo';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../ui/tooltip';

export function AttachmentSourceIcon({ source, account }: { source: SourceKind; account?: string | null | undefined }) {
  const label = [SOURCE_DESCRIPTORS[source].displayName, account].filter(Boolean).join(' · ');
  return (
    <TooltipProvider delayDuration={300}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="attachment-source-icon" role="img" aria-label={label} tabIndex={0}>
            <span aria-hidden="true">
              <SourceLogo source={source} size={14} />
            </span>
          </span>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
