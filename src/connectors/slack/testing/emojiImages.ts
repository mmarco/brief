/**
 * Test-only: custom emoji image bytes (add-slack-custom-emoji-images): one 16×16 PNG and one 2-frame GIF, as base64.
 */
export const FIXTURE_EMOJI = {
  'chef-kiss': {
    base64:
      'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAHUlEQVQ4jWN4FmDznxLMMGrA/9EwsBkNg4BhEQYAuutxH9u34pMAAAAASUVORK5CYII=',
  },
  'party-blob': {
    base64:
      'R0lGODlhAgACAIAAAFCg5vrIPCH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAAAgACAAACBARBEAUAIfkEAAoAAAAsAAAAAAIAAgAAAgQMwzAFADs=',
  },
} as const;
