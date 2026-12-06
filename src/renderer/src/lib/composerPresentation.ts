/** A view of the existing composer state, never a second draft or send controller. */
export interface ComposerPresentation {
  hasDraft: boolean;
  statusText: string | null;
  blockingError: string | null;
}

export const EMPTY_COMPOSER_PRESENTATION: ComposerPresentation = {
  hasDraft: false,
  statusText: null,
  blockingError: null,
};
