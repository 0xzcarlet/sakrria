import { homedir } from 'node:os';
import { join } from 'node:path';
export const defaultHome = () => join(homedir(), '.sakuranovel-epub');
