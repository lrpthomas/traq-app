import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ isAuthenticated: false, user: null }) }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ isAuthenticated: false, user: null }) }));
vi.mock('@/contexts/ThemeContext', () => ({ useTheme: () => ({ theme: 'system', setTheme: vi.fn() }) }));
vi.mock('@/components/2026-10-17_backup-controls', () => ({ BackupControls: () => null }));
vi.mock('@/components/sync/2026-10-27_CanopyControls', () => ({ CanopyControls: () => null }));

import SettingsPage from './settings/page';
import SignupPage from './signup/page';

const PUBLISHED_PRIVACY_POLICY = 'https://lrpdm.com/privacy/traq'; // store-release/store-listing.md

afterEach(cleanup);

it('signup links to the published privacy policy and to no page that does not exist', () => {
  const { container } = render(<SignupPage />);
  expect(screen.getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('href', PUBLISHED_PRIVACY_POLICY);
  expect(container.querySelector('a[href="/privacy"], a[href="/terms"]')).toBeNull();
});

it('settings links to the published privacy policy without signing in', async () => {
  render(<SettingsPage />);
  expect(await screen.findByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('href', PUBLISHED_PRIVACY_POLICY);
});
