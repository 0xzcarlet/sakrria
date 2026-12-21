import { AppError } from '../../shared/errors.js';

/** A page was fetched, but the source parser could not accept its contents. */
export class PageParseError extends AppError {
  constructor(
    message: string,
    exitCode: number,
    public readonly stage: 'series' | 'chapter',
  ) {
    super(message, exitCode);
  }
}
