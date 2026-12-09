'use client';

import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@edunet/auth';
import { Button, Input, Card, CardHeader, CardContent } from '@edunet/ui';
import { apiUrl } from '@/lib/api-url';

interface MfaSetup {
  secret: string;
  otpauthUrl: string;
}

export default function SettingsPage() {
  const { token, isLoading } = useAuth();
  const [status, setStatus] = useState<{ enabled: boolean } | null>(null);
  const [setup, setSetup] = useState<MfaSetup | null>(null);
  const [code, setCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const headers = useCallback(
    () => ({
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    }),
    [token],
  );

  useEffect(() => {
    if (!token || isLoading) return;
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch(apiUrl('/api/auth/mfa/status'), {
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
        });
        if (response.ok && !cancelled) {
          setStatus((await response.json()) as { enabled: boolean });
        }
      } catch {
        if (!cancelled) setError('Unable to load security settings.');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, isLoading]);

  const refreshStatus = async () => {
    const response = await fetch(apiUrl('/api/auth/mfa/status'), { headers: headers() });
    if (response.ok) setStatus((await response.json()) as { enabled: boolean });
  };

  const startSetup = async () => {
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const response = await fetch(apiUrl('/api/auth/mfa/setup'), {
        method: 'POST',
        headers: headers(),
      });
      if (!response.ok) throw new Error('Unable to start MFA setup.');
      setSetup((await response.json()) as MfaSetup);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start MFA setup.');
    } finally {
      setBusy(false);
    }
  };

  const enable = async () => {
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const response = await fetch(apiUrl('/api/auth/mfa/enable'), {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ code }),
      });
      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error || 'Invalid code.');
      }
      const data = (await response.json()) as { recoveryCodes: string[] };
      setRecoveryCodes(data.recoveryCodes);
      setSetup(null);
      setCode('');
      await refreshStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to enable MFA.');
    } finally {
      setBusy(false);
    }
  };

  const disable = async () => {
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const response = await fetch(apiUrl('/api/auth/mfa/disable'), {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ code }),
      });
      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error || 'Invalid code.');
      }
      setCode('');
      setNotice('MFA disabled.');
      await refreshStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to disable MFA.');
    } finally {
      setBusy(false);
    }
  };

  if (isLoading || !token) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <p className="text-gray-600">Loading…</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 py-10">
      <div className="mx-auto max-w-2xl px-4">
        <h1 className="text-2xl font-bold mb-6">Settings</h1>
        <Card>
          <CardHeader>
            <h2 className="text-xl font-semibold">Two-factor authentication</h2>
            <p className="text-gray-600">
              Protect your account with a time-based one-time password (TOTP).
            </p>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm">
              Status:{' '}
              <span className={status?.enabled ? 'text-green-700 font-medium' : 'text-gray-600'}>
                {status ? (status.enabled ? 'Enabled' : 'Disabled') : 'Loading…'}
              </span>
            </p>

            {!status?.enabled && !setup && (
              <Button variant="primary" onClick={startSetup} isLoading={busy}>
                Enable MFA
              </Button>
            )}

            {setup && (
              <div className="space-y-4 rounded border border-gray-200 p-4">
                <p className="text-sm text-gray-700">
                  Add this secret to your authenticator app, or open the provisioning URL:
                </p>
                <code className="block break-all rounded bg-gray-100 p-2 text-sm">
                  {setup.secret}
                </code>
                <code className="block break-all rounded bg-gray-100 p-2 text-xs text-gray-600">
                  {setup.otpauthUrl}
                </code>
                <Input
                  label="Verification code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="123456"
                />
                <div className="flex gap-2">
                  <Button variant="primary" onClick={enable} isLoading={busy} disabled={!code}>
                    Verify and enable
                  </Button>
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setSetup(null);
                      setCode('');
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            )}

            {recoveryCodes && (
              <div className="space-y-2 rounded border border-amber-300 bg-amber-50 p-4">
                <p className="text-sm font-medium text-amber-900">
                  Save these recovery codes now — they will not be shown again.
                </p>
                <ul className="grid grid-cols-2 gap-1 font-mono text-sm">
                  {recoveryCodes.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
                <Button variant="secondary" onClick={() => setRecoveryCodes(null)}>
                  I saved them
                </Button>
              </div>
            )}

            {status?.enabled && !recoveryCodes && (
              <div className="space-y-3 rounded border border-gray-200 p-4">
                <p className="text-sm text-gray-700">
                  Enter a current authentication or recovery code to disable MFA.
                </p>
                <Input
                  label="Authentication code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="123456 or recovery code"
                />
                <Button variant="secondary" onClick={disable} isLoading={busy} disabled={!code}>
                  Disable MFA
                </Button>
              </div>
            )}

            {error && <div className="text-red-600 text-sm">{error}</div>}
            {notice && <div className="text-green-700 text-sm">{notice}</div>}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
