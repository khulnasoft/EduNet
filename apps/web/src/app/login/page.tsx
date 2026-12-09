'use client';

import { useState } from 'react';
import { useAuth } from '@edunet/auth';
import { Button, Input, Card, CardHeader, CardContent, CardFooter } from '@edunet/ui';

export default function LoginPage() {
  const { login } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [mfaRequired, setMfaRequired] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [isLoading, setIsLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    setIsLoading(true);

    try {
      const result = await login(email, password, mfaCode || undefined);
      if (result?.suspiciousLogin) {
        setNotice(
          'This login was flagged as unusual (new network or device, or repeated failed attempts). If this was not you, change your password and review your sessions in Settings.',
        );
      }
    } catch (err: any) {
      if (err?.code === 'mfa_required' || err?.code === 'mfa_invalid') {
        setMfaRequired(true);
      }
      setError(err.message);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50">
      <Card className="w-full max-w-md">
        <CardHeader>
          <h1 className="text-2xl font-bold text-center">Login to EduNet</h1>
          <p className="text-gray-600 text-center">Enter your credentials to access your account</p>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            <Input
              label="Email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              placeholder="your@email.com"
            />
            <Input
              label="Password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              placeholder="••••••••"
            />
            {mfaRequired && (
              <Input
                label="Authentication code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                value={mfaCode}
                onChange={(e) => setMfaCode(e.target.value)}
                required={mfaRequired}
                placeholder="123456 or recovery code"
              />
            )}
            {error && <div className="text-red-600 text-sm">{error}</div>}
            {notice && <div className="text-amber-700 text-sm">{notice}</div>}
            <Button
              type="submit"
              variant="primary"
              size="lg"
              className="w-full"
              isLoading={isLoading}
            >
              Login
            </Button>
          </form>
        </CardContent>
        <CardFooter className="text-center">
          <p className="text-gray-600">
            Don&apos;t have an account?{' '}
            <a href="/register" className="text-blue-600 hover:underline">
              Register
            </a>
          </p>
        </CardFooter>
      </Card>
    </div>
  );
}
