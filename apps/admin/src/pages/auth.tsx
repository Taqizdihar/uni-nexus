import { useId, useState, type ReactNode } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye, EyeOff, LoaderCircle } from 'lucide-react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { ApiError, api, body, message, type Envelope } from '../lib/api';
import { useAuth } from '../lib/auth';
import { AccountFrame } from '../components/public/account-frame';
import { ErrorState, Spinner } from '../components/ui';

type Mode = 'login' | 'signup';
type AuthValues = {
  full_name?: string;
  username?: string;
  email: string;
  phone?: string;
  password: string;
  confirm_password?: string;
};
type AuthConfig = { allowPublicSignup: boolean };
type SignupResult = { status: 'PENDING'; message: string };

const copy = {
  login: {
    title: 'Masuk ke UNI-NEXUS',
    description: 'Gunakan akun workspace Anda untuk melanjutkan.',
    button: 'Masuk',
  },
  signup: {
    title: 'Buat Akun',
    description: 'Bergabung dengan sistem operasional Uni-Inside',
    button: 'Buat Akun',
  },
};

function AccountField({
  label,
  error,
  children,
}: {
  label: string;
  error?: string;
  children: (attributes: {
    id: string;
    'aria-invalid': boolean;
    'aria-describedby'?: string;
  }) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="account-field">
      <label htmlFor={id}>{label}</label>
      {children({
        id,
        'aria-invalid': !!error,
        'aria-describedby': error ? id + '-error' : undefined,
      })}
      {error && (
        <span className="nexus-field-error" id={id + '-error'}>
          {error}
        </span>
      )}
    </div>
  );
}

export function AuthPage({ mode }: { mode: Mode }) {
  const [showPassword, setShowPassword] = useState(false);
  const { session, loading } = useAuth();
  const client = useQueryClient();
  const navigate = useNavigate();
  const config = useQuery({
    queryKey: ['auth-config'],
    queryFn: async () => (await api<Envelope<AuthConfig>>('/auth/config')).data,
    retry: false,
  });
  // Every field is typed uniformly (matching AuthValues) so mode-specific requirements are
  // enforced with superRefine instead of branching the zod schema's static shape per mode.
  const schema = z
    .object({
      full_name: z.string().trim().max(150).optional(),
      username: z.string().trim().max(30).optional(),
      email: z.string().trim().max(190),
      phone: z.string().trim().max(30).optional(),
      password: z.string().min(1, 'Masukkan kata sandi.').max(72),
      confirm_password: z.string().optional(),
    })
    .superRefine((value, ctx) => {
      if (mode !== 'signup') {
        if (!value.email.trim())
          ctx.addIssue({
            code: 'custom',
            path: ['email'],
            message: 'Masukkan email atau username.',
          });
        return;
      }
      if (!value.full_name || value.full_name.length < 2)
        ctx.addIssue({ code: 'custom', path: ['full_name'], message: 'Masukkan nama lengkap.' });
      if (!value.username || !/^[A-Za-z0-9._-]{3,30}$/.test(value.username))
        ctx.addIssue({
          code: 'custom',
          path: ['username'],
          message: 'Gunakan 3-30 huruf, angka, titik, garis bawah, atau tanda hubung.',
        });
      if (!value.phone || !/^[0-9+()\-.\s]+$/.test(value.phone))
        ctx.addIssue({
          code: 'custom',
          path: ['phone'],
          message: 'Masukkan nomor telepon yang valid.',
        });
      if (!value.email || !z.string().email().safeParse(value.email).success)
        ctx.addIssue({
          code: 'custom',
          path: ['email'],
          message: 'Masukkan alamat email yang valid.',
        });
      if (value.password.length < 12)
        ctx.addIssue({
          code: 'custom',
          path: ['password'],
          message: 'Gunakan setidaknya 12 karakter.',
        });
      if (value.password !== value.confirm_password)
        ctx.addIssue({
          code: 'custom',
          path: ['confirm_password'],
          message: 'Kata sandi tidak cocok.',
        });
    });
  const form = useForm<AuthValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      full_name: '',
      username: '',
      email: '',
      phone: '',
      password: '',
      confirm_password: '',
    },
  });
  const mutation = useMutation({
    mutationFn: (values: AuthValues) => {
      const payload =
        mode === 'login'
          ? { email: values.email, password: values.password }
          : {
              full_name: values.full_name,
              username: values.username,
              email: values.email,
              phone: values.phone,
              password: values.password,
            };
      return api<Envelope<SignupResult> | Envelope<unknown>>('/auth/' + mode, {
        method: 'POST',
        body: body(payload),
      });
    },
    onSuccess: async (response) => {
      if (mode === 'signup') {
        const data = response.data as SignupResult | { user: unknown };
        if ('status' in data && data.status === 'PENDING') {
          navigate('/account-status', {
            state: { code: 'ACCOUNT_PENDING', message: data.message },
          });
          return;
        }
        // The one-time CTO bootstrap claim issues a session immediately instead of a pending status.
        await client.invalidateQueries({ queryKey: ['session'] });
        await client.invalidateQueries({ queryKey: ['online-presence'] });
        navigate('/app', { replace: true });
        return;
      }
      await client.invalidateQueries({ queryKey: ['session'] });
      await client.invalidateQueries({ queryKey: ['online-presence'] });
      navigate('/app', { replace: true });
    },
    onError: (error) => {
      if (
        error instanceof ApiError &&
        ['ACCOUNT_PENDING', 'ACCOUNT_REJECTED', 'ACCOUNT_SUSPENDED'].includes(error.code)
      ) {
        const reason =
          error.details && typeof error.details === 'object' && 'reason' in error.details
            ? String((error.details as { reason?: unknown }).reason ?? '')
            : undefined;
        navigate('/account-status', {
          state: { code: error.code, message: error.message, reason },
        });
      }
    },
  });

  if (loading || config.isPending) return <Spinner label="Menghubungkan ke UNI-NEXUS…" />;
  if (session) return <Navigate to="/app" replace />;
  if (config.data && !config.data.allowPublicSignup && mode === 'signup')
    return <Navigate to="/login" replace />;

  const errors = form.formState.errors;
  return (
    <AccountFrame title={copy[mode].title} description={copy[mode].description}>
      {config.isError ? (
        <ErrorState error={config.error} retry={() => void config.refetch()} />
      ) : (
        <form
          onSubmit={form.handleSubmit((values) => mutation.mutate(values))}
          className="account-form"
          noValidate
        >
          {mode === 'signup' && (
            <>
              <AccountField label="Nama Lengkap" error={errors.full_name?.message}>
                {(attributes) => (
                  <input
                    {...attributes}
                    type="text"
                    autoComplete="name"
                    className="nexus-auth-input"
                    {...form.register('full_name')}
                  />
                )}
              </AccountField>
              <AccountField label="Username" error={errors.username?.message}>
                {(attributes) => (
                  <input
                    {...attributes}
                    type="text"
                    autoComplete="username"
                    className="nexus-auth-input"
                    {...form.register('username')}
                  />
                )}
              </AccountField>
            </>
          )}
          <AccountField
            label={mode === 'login' ? 'Email atau Username' : 'Email'}
            error={errors.email?.message}
          >
            {(attributes) => (
              <input
                {...attributes}
                type={mode === 'login' ? 'text' : 'email'}
                autoComplete={mode === 'login' ? 'username' : 'email'}
                className="nexus-auth-input"
                {...form.register('email')}
              />
            )}
          </AccountField>
          {mode === 'signup' && (
            <AccountField label="Nomor Telepon" error={errors.phone?.message}>
              {(attributes) => (
                <input
                  {...attributes}
                  type="tel"
                  autoComplete="tel"
                  className="nexus-auth-input"
                  {...form.register('phone')}
                />
              )}
            </AccountField>
          )}
          <AccountField label="Kata Sandi" error={errors.password?.message}>
            {(attributes) => (
              <div className="nexus-password-field">
                <input
                  {...attributes}
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  className="nexus-auth-input"
                  {...form.register('password')}
                />
                <button
                  type="button"
                  className="nexus-password-toggle"
                  aria-label={showPassword ? 'Sembunyikan kata sandi' : 'Tampilkan kata sandi'}
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword((visible) => !visible)}
                >
                  {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>
            )}
          </AccountField>
          {mode === 'signup' && (
            <AccountField label="Konfirmasi Kata Sandi" error={errors.confirm_password?.message}>
              {(attributes) => (
                <input
                  {...attributes}
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  className="nexus-auth-input"
                  {...form.register('confirm_password')}
                />
              )}
            </AccountField>
          )}
          {mutation.isError &&
            !(
              mutation.error instanceof ApiError &&
              ['ACCOUNT_PENDING', 'ACCOUNT_REJECTED', 'ACCOUNT_SUSPENDED'].includes(
                mutation.error.code,
              )
            ) && (
              <div className="nexus-form-error" role="alert">
                {message(mutation.error)}
              </div>
            )}
          <button type="submit" className="nexus-auth-submit" disabled={mutation.isPending}>
            {mutation.isPending && <LoaderCircle className="spin" size={16} />}
            {mutation.isPending ? 'Memproses…' : copy[mode].button}
          </button>
        </form>
      )}
      {mode === 'login' && config.data?.allowPublicSignup && (
        <p className="account-frame-footer">
          Belum punya akun? <Link to="/signup">Daftar</Link>
        </p>
      )}
      {mode === 'signup' && (
        <p className="account-frame-footer">
          Sudah punya akun? <Link to="/login">Masuk</Link>
        </p>
      )}
    </AccountFrame>
  );
}
