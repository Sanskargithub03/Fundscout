import { describe, it, expect } from 'vitest';
import { officialLink } from '../src/routes/opportunities.js';

describe('official links', () => {
  const base = { is_demo: false, verification: 'verified', application_url: null, submission_route: null, org_website: 'https://funder.example.org/' };
  it('prefers the application page, then the submission route, then the website', () => {
    expect(officialLink({ ...base, application_url: 'https://funder.example.org/apply' })).toBe('https://funder.example.org/apply');
    expect(officialLink({ ...base, submission_route: 'https://funder.example.org/pitch' })).toBe('https://funder.example.org/pitch');
    expect(officialLink(base)).toBe('https://funder.example.org/');
  });
  it('never links demo, unverified, reserved or unsafe addresses', () => {
    expect(officialLink({ ...base, is_demo: true })).toBeNull();
    expect(officialLink({ ...base, verification: 'unconfirmed' })).toBeNull();
    expect(officialLink({ ...base, org_website: 'https://x.invalid/' })).toBeNull();
    expect(officialLink({ ...base, org_website: 'javascript:alert(1)' })).toBeNull();
  });
});
