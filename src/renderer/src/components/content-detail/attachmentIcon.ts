const icons: Readonly<Record<string, string>> = {
  image: 'image',
  video: 'movie',
  audio: 'audio_file',
  archive: 'folder_zip',
  note: 'sticky_note_2',
};

/** An attachment type or MIME type, including types without a local decoder. */
export function attachmentIcon(type: string | null | undefined): string {
  const kind = type?.split('/')[0];
  return (kind && icons[kind]) || 'description';
}
