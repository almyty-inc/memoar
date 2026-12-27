import { describe, expect, it } from 'vitest';
import { dispositionFileName } from './client-sessions';

describe('the file name of a download', () => {
  it('prefers the UTF-8 form and falls back to the quoted one', () => {
    expect(dispositionFileName(`attachment; filename="_.pdf"; filename*=UTF-8''%E6%97%A5.pdf`)).toBe('日.pdf');
    expect(dispositionFileName('attachment; filename="plain.txt"')).toBe('plain.txt');
    expect(dispositionFileName(`attachment; filename="ok.txt"; filename*=UTF-8''%E6%97`)).toBe('ok.txt');
    expect(dispositionFileName(null)).toBeNull();
    expect(dispositionFileName('inline')).toBeNull();
  });
});
