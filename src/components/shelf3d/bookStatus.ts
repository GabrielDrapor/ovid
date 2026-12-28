import type { Book } from './types';

// Missing artwork alone doesn't gate reading. Both shelves use generated art.
export function isBookImportPending(book: Book): boolean {
  return book.status === 'processing';
}

export function needsTranslationDrive(book: Book): boolean {
  return isBookImportPending(book) && !book.language_pair?.endsWith('-none');
}

export function bookFailureKey(book: Book) {
  return book.language_pair?.endsWith('-none')
    ? 'importFailed'
    : 'translationFailed';
}
