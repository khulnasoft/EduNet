import { describe, expect, it, beforeAll } from 'vitest';
import {
  base32Decode,
  base32Encode,
  classifyMfaCode,
  decryptSecret,
  encryptSecret,
  generateRecoveryCodes,
  generateTotpSecret,
  otpauthUrl,
  sha256Hex,
  totpCode,
  verifyTotp,
} from './mfa';

// RFC 6238 test secret "12345678901234567890" as base32.
const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

beforeAll(() => {
  process.env.JWT_SECRET = 'mfa-test-secret-with-entropy-32chars';
});

describe('base32', () => {
  it('round-trips arbitrary bytes', () => {
    const bytes = Buffer.from('hello edunet!');
    expect(base32Decode(base32Encode(bytes))).toEqual(bytes);
  });

  it('decodes the RFC 4648 example', () => {
    expect(base32Decode('MZXW6YTBOI').toString()).toBe('foobar');
  });
});

describe('totp (RFC 6238 vectors, 6-digit truncation)', () => {
  const vectors: [number, string][] = [
    [59_000, '287082'], // 94287082 % 10^6
    [1_111_111_109_000, '081804'], // 07081804 % 10^6
    [1_234_567_890_000, '005924'], // 89005924 % 10^6
    [2_000_000_000_000, '279037'], // 69279037 % 10^6
    [20_000_000_000_000, '353130'], // 65353130 % 10^6
  ];

  it.each(vectors)('produces the expected code at T=%d', (time, expected) => {
    expect(totpCode(RFC_SECRET, time)).toBe(expected);
  });

  it('verifies current and adjacent-period codes', () => {
    const now = 1_234_567_890_000;
    const code = totpCode(RFC_SECRET, now);
    expect(verifyTotp(RFC_SECRET, code, now)).toBe(true);
    // Previous period code still verifies within the drift window.
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, now - 30_000), now)).toBe(true);
    expect(verifyTotp(RFC_SECRET, '000000', now)).toBe(false);
    expect(verifyTotp(RFC_SECRET, '12 34 56', now)).toBe(false);
    expect(verifyTotp(RFC_SECRET, 'abcdef', now)).toBe(false);
  });
});

describe('secret encryption', () => {
  it('encrypts and decrypts round-trip', () => {
    const secret = generateTotpSecret();
    const stored = encryptSecret(secret);
    expect(stored).not.toContain(secret);
    expect(decryptSecret(stored)).toBe(secret);
  });

  it('produces different ciphertexts for the same plaintext', () => {
    expect(encryptSecret('same')).not.toBe(encryptSecret('same'));
  });
});

describe('recovery codes', () => {
  it('generates formatted codes with matching hashes', () => {
    const { codes, hashes } = generateRecoveryCodes();
    expect(codes).toHaveLength(8);
    expect(hashes).toHaveLength(8);
    for (const code of codes) expect(code).toMatch(/^[0-9A-F]{4}(-[0-9A-F]{4}){3}$/);
    expect(hashes[0]).toBe(sha256Hex(codes[0]));
  });
});

describe('classifyMfaCode', () => {
  it('accepts a valid TOTP', () => {
    const now = 2_000_000_000_000;
    const result = classifyMfaCode(
      { secretBase32: RFC_SECRET, recoveryHashes: [] },
      totpCode(RFC_SECRET, now),
      now,
    );
    expect(result).toEqual({ kind: 'totp' });
  });

  it('accepts a recovery code case-insensitively and reports its hash', () => {
    const { codes, hashes } = generateRecoveryCodes(1);
    const result = classifyMfaCode(
      { secretBase32: RFC_SECRET, recoveryHashes: hashes },
      codes[0]!.toLowerCase(),
    );
    expect(result).toEqual({ kind: 'recovery', hash: hashes[0] });
  });

  it('rejects unknown codes', () => {
    expect(
      classifyMfaCode({ secretBase32: RFC_SECRET, recoveryHashes: [] }, '999999'),
    ).toBeNull();
    expect(
      classifyMfaCode({ secretBase32: RFC_SECRET, recoveryHashes: [] }, 'XXXX-XXXX-XXXX-XXXX'),
    ).toBeNull();
  });
});

describe('otpauthUrl', () => {
  it('builds a standards-shaped provisioning URL', () => {
    const url = otpauthUrl('JBSWY3DPEHPK3PXP', 'user@example.com');
    expect(url).toContain('otpauth://totp/');
    expect(url).toContain('secret=JBSWY3DPEHPK3PXP');
    expect(url).toContain('issuer=EduNet');
    expect(url).toContain('digits=6');
  });
});
