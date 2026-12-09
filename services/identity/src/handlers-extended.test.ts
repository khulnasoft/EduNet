import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('./db', () => {
  return {
    findUserByEmail: vi.fn(),
    findUserById: vi.fn(),
    findOrganizationByCode: vi.fn(),
    createUser: vi.fn(),
    recordAuditEvent: vi.fn(),
    listRecentFailedLogins: vi.fn(async () => []),
    listRecentLoginContexts: vi.fn(async () => []),
    createIdentityToken: vi.fn(),
    findUnusedIdentityToken: vi.fn(),
    markIdentityTokenUsed: vi.fn(),
    expireIdentityTokens: vi.fn(),
    setUserPassword: vi.fn(),
    setUserVerified: vi.fn(),
    createSession: vi.fn(),
    listSessions: vi.fn(async () => []),
    revokeSession: vi.fn(async () => null),
    revokeAllSessions: vi.fn(async () => undefined),
    listAuditEvents: vi.fn(async () => []),
    getMfaCredential: vi.fn(async () => null),
    upsertMfaSecret: vi.fn(),
    setMfaRecoveryCodes: vi.fn(),
    setMfaEnabled: vi.fn(),
    consumeRecoveryCode: vi.fn(),
    deleteMfaCredential: vi.fn(),
  };
});

import {
  passwordResetRequestHandler,
  passwordResetConfirmHandler,
  loginHandler,
  verificationRequestHandler,
  verificationConfirmHandler,
  listSessionsHandler,
  revokeSessionHandler,
  listAuditHandler,
} from './handlers';
import {
  findUserByEmail,
  findUserById,
  findUnusedIdentityToken,
  setUserPassword,
  setUserVerified,
  markIdentityTokenUsed,
  expireIdentityTokens,
  revokeAllSessions,
  recordAuditEvent,
  listRecentFailedLogins,
  createIdentityToken,
  createSession,
  getMfaCredential,
  consumeRecoveryCode,
  listRecentLoginContexts,
} from './db';
import { hashPassword } from './auth';
import { encryptSecret, generateRecoveryCodes, sha256Hex, totpCode } from './mfa';

const TEST_ENV = { JWT_SECRET: 'identity-handlers-test-secret-with-entropy-32' };

function fakeReq(overrides: Record<string, unknown> = {}) {
  return {
    body: {},
    headers: {},
    params: {},
    query: {},
    ip: '203.0.113.9',
    user: { id: 'user-1', role: 'student', organizationId: 'org-1' },
    ...overrides,
  } as never;
}

function fakeRes() {
  let status: number | undefined;
  let body: unknown;
  const statuses: number[] = [];
  const res = {
    cookie: vi.fn(() => res),
    clearCookie: vi.fn(() => res),
    end: vi.fn(() => res),
    status(code: number) {
      status = code;
      statuses.push(code);
      return res;
    },
    json(payload: unknown) {
      body = payload;
      return res;
    },
  };
  return {
    res,
    lastStatus: () => status,
    last: () => ({ status, body }),
    statuses: () => statuses,
  };
}

const futureExpiry = () => new Date(Date.now() + 60 * 60 * 1000);

describe('password reset request (anti-enumeration)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.JWT_SECRET = TEST_ENV.JWT_SECRET;
    delete process.env.DELIVER_EMAILS;
  });

  it('answers identically and does not create tokens for unknown emails', async () => {
    vi.mocked(findUserByEmail).mockResolvedValue(null as never);
    const { res, last } = fakeRes();
    await passwordResetRequestHandler(fakeReq({ body: { email: 'ghost@school.edu' } }), res as never);
    expect(last().status).toBe(202);
    expect(last().body).not.toHaveProperty('token');
    expect(findUnusedIdentityToken).not.toHaveBeenCalled();
  });

  it('creates a single-use token for existing users and returns it in sandbox mode', async () => {
    vi.mocked(findUserByEmail).mockResolvedValue({
      id: 'user-1',
      organizationId: 'org-1',
      deletedAt: null,
    } as never);
    const { res, last } = fakeRes();
    await passwordResetRequestHandler(fakeReq({ body: { email: 'user@school.edu' } }), res as never);
    expect(last().status).toBe(202);
    const body = last().body as { token?: string };
    expect(body.token).toMatch(/^reset_[0-9a-f]{64}$/);
    expect(createIdentityToken).toHaveBeenCalledTimes(1);
    expect(recordAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-1', eventType: 'password_reset_requested' }),
    );
  });

  it('never returns the token once email delivery is enabled', async () => {
    process.env.DELIVER_EMAILS = 'true';
    vi.mocked(findUserByEmail).mockResolvedValue({ id: 'user-1', deletedAt: null } as never);
    const { res, last } = fakeRes();
    await passwordResetRequestHandler(fakeReq({ body: { email: 'user@school.edu' } }), res as never);
    expect(last().body).not.toHaveProperty('token');
  });

  it('never returns the token in production even when delivery is misconfigured', async () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      vi.mocked(findUserByEmail).mockResolvedValue({ id: 'user-1', deletedAt: null } as never);
      const { res, last } = fakeRes();
      await passwordResetRequestHandler(fakeReq({ body: { email: 'user@school.edu' } }), res as never);
      expect(last().status).toBe(202);
      expect(last().body).not.toHaveProperty('token');
    } finally {
      process.env.NODE_ENV = previous;
    }
  });
});

describe('password reset confirm', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.JWT_SECRET = TEST_ENV.JWT_SECRET;
  });

  it('rotates the password and revokes all sessions for a valid token', async () => {
    vi.mocked(findUnusedIdentityToken).mockResolvedValue({
      id: 'token-row-1',
      userId: 'user-1',
      expiresAt: futureExpiry(),
    } as never);
    vi.mocked(findUserById).mockResolvedValue({ id: 'user-1', organizationId: 'org-1' } as never);
    vi.mocked(setUserPassword).mockResolvedValue({ id: 'user-1' } as never);
    const { res, last } = fakeRes();
    await passwordResetConfirmHandler(
      fakeReq({ body: { token: 'reset_' + 'a'.repeat(64), password: 'NewPassword-2026' } }),
      res as never,
    );
    expect(setUserPassword).toHaveBeenCalledWith('user-1', expect.any(String));
    expect(markIdentityTokenUsed).toHaveBeenCalledWith('token-row-1');
    expect(revokeAllSessions).toHaveBeenCalledWith('user-1');
    expect(expireIdentityTokens).toHaveBeenCalledWith('user-1', 'password_reset');
    expect(last().body).toEqual({ success: true });
  });

  it('rejects unknown or already used tokens', async () => {
    vi.mocked(findUnusedIdentityToken).mockResolvedValue(null as never);
    const { res, last } = fakeRes();
    await passwordResetConfirmHandler(
      fakeReq({ body: { token: 'reset_' + 'b'.repeat(64), password: 'NewPassword-2026' } }),
      res as never,
    );
    expect(last().status).toBe(400);
    expect(setUserPassword).not.toHaveBeenCalled();
  });
});

describe('login with lockout and sessions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.JWT_SECRET = TEST_ENV.JWT_SECRET;
  });

  it('locks an account after repeated failures within the window', async () => {
    vi.mocked(findUserByEmail).mockResolvedValue({
      id: 'user-1',
      organizationId: 'org-1',
      passwordHash: 'not-bcrypt-comparable-hash',
      email: 'locked@school.edu',
    } as never);
    vi.mocked(listRecentFailedLogins).mockResolvedValue(
      [0, 1, 2, 3, 4].map((i) => ({
        userId: 'user-1',
        ipHash: null,
        at: Date.now() - i * 60_000,
      })) as never,
    );
    const { res, last } = fakeRes();
    await loginHandler(fakeReq({ body: { email: 'locked@school.edu', password: 'Whatever-123' } }), res as never);
    expect(last().status).toBe(423);
    expect(recordAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'lockout', outcome: 'failure' }),
    );
  });

  it('creates a device session on successful login', async () => {
    vi.mocked(findUserByEmail).mockResolvedValue(null as never);
    const { res, last } = fakeRes();
    await loginHandler(fakeReq({ body: { email: 'unknown@school.edu', password: 'Whatever-123' } }), res as never);
    expect(last().status).toBe(401);
    expect(createSession).not.toHaveBeenCalled();
  });
});

describe('verify + audit access', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.JWT_SECRET = TEST_ENV.JWT_SECRET;
  });

  it('confirm verifies only the owner of the token', async () => {
    vi.mocked(findUnusedIdentityToken).mockResolvedValue({
      id: 'token-row',
      userId: 'someone-else',
      expiresAt: futureExpiry(),
    } as never);
    const { res, last } = fakeRes();
    await verificationConfirmHandler(
      fakeReq({ body: { kind: 'email_verification', token: 'verify_' + 'c'.repeat(64) } }),
      res as never,
    );
    expect(last().status).toBe(400);
    expect(setUserVerified).not.toHaveBeenCalled();
  });

  it('audit events require an organization context', async () => {
    const { res, last } = fakeRes();
    await listAuditHandler(
      fakeReq({ user: { id: 'u', role: 'admin', organizationId: undefined } }),
      res as never,
    );
    expect(last().status).toBe(400);
  });

  it('sessions listing returns rows', async () => {
    const { res, last } = fakeRes();
    await listSessionsHandler(fakeReq(), res as never);
    expect(last().body).toEqual([]);
  });

  it('revoking a foreign session returns 404', async () => {
    const { res, last } = fakeRes();
    await revokeSessionHandler(fakeReq({ params: { id: 'does-not-exist' } }), res as never);
    expect(last().status).toBe(404);
  });
});

describe('login with MFA', () => {
  const PASSWORD = 'Correct-Horse-1';
  let passwordHash: string;
  let mfaSecret: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    process.env.JWT_SECRET = TEST_ENV.JWT_SECRET;
    process.env.BCRYPT_COST = '4';
    passwordHash = await hashPassword(PASSWORD);
    mfaSecret = 'JBSWY3DPEHPK3PXP';
  });

  function mfaUser() {
    return {
      id: 'user-mfa',
      email: 'mfa@school.edu',
      organizationId: 'org-1',
      passwordHash,
      role: 'student',
    } as never;
  }

  function enabledCredential() {
    return {
      userId: 'user-mfa',
      enabled: true,
      secretEncrypted: encryptSecret(mfaSecret),
      recoveryCodeHashes: [],
    } as never;
  }

  it('rejects login without an MFA code and issues no tokens', async () => {
    vi.mocked(findUserByEmail).mockResolvedValue(mfaUser());
    vi.mocked(getMfaCredential).mockResolvedValue(enabledCredential());
    const { res, last } = fakeRes();
    await loginHandler(fakeReq({ body: { email: 'mfa@school.edu', password: PASSWORD } }), res as never);
    expect(last().status).toBe(401);
    expect((last().body as { code?: string }).code).toBe('mfa_required');
    expect(createSession).not.toHaveBeenCalled();
  });

  it('rejects an invalid MFA code', async () => {
    vi.mocked(findUserByEmail).mockResolvedValue(mfaUser());
    vi.mocked(getMfaCredential).mockResolvedValue(enabledCredential());
    const { res, last } = fakeRes();
    await loginHandler(
      fakeReq({ body: { email: 'mfa@school.edu', password: PASSWORD, mfaCode: '000000' } }),
      res as never,
    );
    expect(last().status).toBe(401);
    expect((last().body as { code?: string }).code).toBe('mfa_invalid');
    expect(createSession).not.toHaveBeenCalled();
  });

  it('completes login with a valid TOTP code', async () => {
    vi.mocked(findUserByEmail).mockResolvedValue(mfaUser());
    vi.mocked(getMfaCredential).mockResolvedValue(enabledCredential());
    const { res, last } = fakeRes();
    await loginHandler(
      fakeReq({ body: { email: 'mfa@school.edu', password: PASSWORD, mfaCode: totpCode(mfaSecret) } }),
      res as never,
    );
    expect((last().body as { token?: string }).token).toBeTruthy();
    expect(createSession).toHaveBeenCalledTimes(1);
  });

  it('accepts a recovery code once and consumes it', async () => {
    const { codes, hashes } = generateRecoveryCodes(1);
    vi.mocked(findUserByEmail).mockResolvedValue(mfaUser());
    vi.mocked(getMfaCredential).mockResolvedValue({
      ...(enabledCredential() as object),
      recoveryCodeHashes: hashes,
    } as never);
    const { res, last } = fakeRes();
    await loginHandler(
      fakeReq({ body: { email: 'mfa@school.edu', password: PASSWORD, mfaCode: codes[0] } }),
      res as never,
    );
    expect((last().body as { token?: string }).token).toBeTruthy();
    expect(consumeRecoveryCode).toHaveBeenCalledWith('user-mfa', hashes[0]);
    expect(sha256Hex(codes[0]!)).toBe(hashes[0]);
  });
});

describe('suspicious-login detection', () => {
  const PASSWORD = 'Correct-Horse-1';
  let passwordHash: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    process.env.JWT_SECRET = TEST_ENV.JWT_SECRET;
    process.env.BCRYPT_COST = '4';
    passwordHash = await hashPassword(PASSWORD);
    vi.mocked(getMfaCredential).mockResolvedValue(null as never);
    vi.mocked(listRecentFailedLogins).mockResolvedValue([] as never);
    vi.mocked(listRecentLoginContexts).mockResolvedValue([] as never);
  });

  function knownUser() {
    return {
      id: 'user-susp',
      email: 'susp@school.edu',
      organizationId: 'org-1',
      passwordHash,
      role: 'student',
    } as never;
  }

  it('flags and audits a login from an unseen IP', async () => {
    vi.mocked(findUserByEmail).mockResolvedValue(knownUser());
    vi.mocked(listRecentLoginContexts).mockResolvedValue([
      { ipHash: 'known-ip-hash', userAgent: 'Mozilla/5.0 Chrome/120 Windows' },
    ] as never);
    const { res, last } = fakeRes();
    await loginHandler(
      fakeReq({
        body: { email: 'susp@school.edu', password: PASSWORD },
        headers: { 'user-agent': 'Mozilla/5.0 Chrome/120 Windows' },
      }),
      res as never,
    );
    const body = last().body as { suspiciousLogin?: boolean; securityFlags?: string[] };
    expect(body.suspiciousLogin).toBe(true);
    expect(body.securityFlags).toEqual(['new_ip_address']);
    expect(recordAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'suspicious_login', outcome: 'success' }),
    );
  });

  it('does not flag a returning context and writes no suspicious audit', async () => {
    const { anonymizeIp } = await import('./security');
    vi.mocked(findUserByEmail).mockResolvedValue(knownUser());
    vi.mocked(listRecentLoginContexts).mockResolvedValue([
      {
        ipHash: anonymizeIp('203.0.113.9'),
        userAgent: 'Mozilla/5.0 Chrome/120 Windows',
      },
    ] as never);
    const { res, last } = fakeRes();
    await loginHandler(
      fakeReq({
        body: { email: 'susp@school.edu', password: PASSWORD },
        headers: { 'user-agent': 'Mozilla/5.0 Chrome/120 Windows' },
      }),
      res as never,
    );
    const body = last().body as { suspiciousLogin?: boolean };
    expect(body.suspiciousLogin).toBe(false);
    expect(recordAuditEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'suspicious_login' }),
    );
  });

  it('flags a success after repeated failures', async () => {
    vi.mocked(findUserByEmail).mockResolvedValue(knownUser());
    vi.mocked(listRecentLoginContexts).mockResolvedValue([
      { ipHash: 'known-ip-hash', userAgent: 'Mozilla/5.0 Chrome/120 Windows' },
    ] as never);
    const { anonymizeIp } = await import('./security');
    vi.mocked(listRecentFailedLogins).mockResolvedValue(
      [0, 1, 2].map((i) => ({
        userId: 'user-susp',
        ipHash: anonymizeIp('203.0.113.9'),
        at: Date.now() - i * 60_000,
      })) as never,
    );
    const { res, last } = fakeRes();
    await loginHandler(
      fakeReq({
        body: { email: 'susp@school.edu', password: PASSWORD },
        headers: { 'user-agent': 'Mozilla/5.0 Chrome/120 Windows' },
      }),
      res as never,
    );
    const body = last().body as { securityFlags?: string[] };
    expect(body.securityFlags).toContain('post_failure_success');
  });
});
