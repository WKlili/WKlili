import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fetchContributionCalendar, normalizeCalendar, renderSkyline } from './contribution-skyline.mjs';

function calendarFor(counts, start = '2025-12-04') {
  const ms = Date.parse(start + 'T00:00:00Z');
  const weeks = [];
  for (let i = 0; i < counts.length; i += 1) {
    const day = new Date(ms + i * 86_400_000);
    if (i === 0 || day.getUTCDay() === 0) weeks.push({ contributionDays: [] });
    weeks.at(-1).contributionDays.push({
      date: day.toISOString().slice(0, 10),
      contributionCount: counts[i],
    });
  }
  return { weeks, totalContributions: counts.reduce((sum, n) => sum + n, 0) };
}

test('normalizes one year and uses actual daily counts', () => {
  const counts = Array.from({ length: 365 }, (_, i) => i % 9 === 0 ? 3 : i % 5 === 0 ? 1 : 0);
  const calendar = calendarFor(counts);
  const data = normalizeCalendar(calendar);
  assert.equal(data.days.length, 365);
  assert.equal(data.weeks, 53);
  assert.equal(data.total, calendar.totalContributions);
  assert.equal(data.activeDays, counts.filter(Boolean).length);
  assert.equal(data.days[0].date, '2025-12-04');
  assert.equal(data.days[364].date, '2026-12-03');
});

test('renders exact daily contributions, both themes and accessible reduced motion', () => {
  const counts = Array.from({ length: 365 }, (_, i) => i % 18 === 0 ? 6 : i % 10 === 0 ? 2 : 0);
  const calendar = calendarFor(counts);
  const sum = counts.reduce((a, b) => a + b, 0);
  const active = counts.filter(Boolean).length;
  const light = renderSkyline(calendar, { username: 'Nemo' });
  const dark = renderSkyline(calendar, { theme: 'dark', username: 'Nemo' });
  assert.equal(light, renderSkyline(calendar, { username: 'Nemo' }));
  assert.notEqual(light, dark);
  for (const svg of [light, dark]) {
    assert.match(svg, /<svg[^>]*width="900" height="270"/);
    assert.ok(svg.includes(sum + ' contributions on ' + active + ' active days'));
    assert.ok(svg.includes('Dec 4, 2025 – Dec 3, 2026'));
    assert.equal((svg.match(/<g class="bar"/g) || []).length, active);
    assert.equal((svg.match(/<g(?: class="bar"[^>]*)?><title>\d{4}-\d{2}-\d{2}:/g) || []).length, 365);
    assert.match(svg, /@media\(prefers-reduced-motion:reduce\)/);
    assert.match(svg, /@keyframes rise/);
    assert.match(svg, /@keyframes scan/);
    assert.match(svg, /aria-labelledby="skyline-title skyline-desc"/);
    assert.doesNotMatch(svg, /<script\b|\bonload=|\bhref=|<foreignObject|<image\b/);
    assert.match(svg, /2025-12-04: 6 contributions/);
  }
});

test('sparse and empty activity remain sparse; no days are invented', () => {
  const sparse = renderSkyline(calendarFor([0, 1, 0]));
  assert.match(sparse, /1 contributions on 1 active days/);
  assert.equal((sparse.match(/<g class="bar"/g) || []).length, 1);
  assert.equal((sparse.match(/<g(?: class="bar"[^>]*)?><title>\d{4}-\d{2}-\d{2}:/g) || []).length, 3);
  const empty = renderSkyline(calendarFor([0, 0, 0]));
  assert.match(empty, /0 contributions on 0 active days/);
  assert.doesNotMatch(empty, /<g class="bar"/);
});

test('rejects invalid inputs and escapes XML text', () => {
  assert.throws(() => normalizeCalendar(), /Expected/);
  assert.throws(() => normalizeCalendar(calendarFor([])), /Expected/);
  assert.throws(() => normalizeCalendar(calendarFor([-1])), /non-negative/);
  assert.throws(() => normalizeCalendar(calendarFor([1.5])), /non-negative/);
  const invalidDate = calendarFor([1]);
  invalidDate.weeks[0].contributionDays[0].date = '2026-02-30';
  assert.throws(() => normalizeCalendar(invalidDate), /Invalid contribution date/);
  const duplicate = calendarFor([1]);
  duplicate.weeks[0].contributionDays.push(duplicate.weeks[0].contributionDays[0]);
  assert.throws(() => normalizeCalendar(duplicate), /Duplicate contribution day/);
  assert.throws(() => normalizeCalendar(calendarFor(Array(380).fill(0))), /exceeds one year/);
  assert.throws(() => renderSkyline(calendarFor([0]), { theme: 'rainbow' }), /Theme/);
  const escaped = renderSkyline(calendarFor([1]), { username: '<&">\'' });
  assert.match(escaped, /&lt;&amp;&quot;&gt;&apos;/);
});

test('GraphQL fetch requests only aggregate date and counts, using a token without storing it', async () => {
  const calendar = calendarFor([0, 2, 0]);
  let requested = false;
  const returned = await fetchContributionCalendar({
    token: 'mock-token',
    username: 'WKlili',
    async fetchImpl(url, request) {
      requested = true;
      assert.equal(url, 'https://api.github.com/graphql');
      assert.equal(request.method, 'POST');
      assert.equal(request.headers.Authorization, 'Bearer mock-token');
      const { query, variables } = JSON.parse(request.body);
      assert.deepEqual(variables, { login: 'WKlili' });
      assert.match(query, /contributionCalendar/);
      assert.match(query, /contributionDays \{ date contributionCount contributionLevel \}/);
      assert.doesNotMatch(query, /repositories|commits|pullRequests|issues|private/i);
      return { ok: true, json: async () => ({ data: { user: { contributionsCollection: { contributionCalendar: calendar } } } }) };
    },
  });
  assert.ok(requested);
  assert.deepEqual(returned, calendar);
});

test('fetch rejects missing credentials and failed GraphQL responses', async () => {
  await assert.rejects(fetchContributionCalendar({ username: 'WKlili' }), /GITHUB_TOKEN/);
  await assert.rejects(fetchContributionCalendar({ token: 'fake', username: '<bad>' }), /GITHUB_USER/);
  await assert.rejects(fetchContributionCalendar({ token: 'fake', username: 'WKlili', fetchImpl: async () => ({ ok: false, status: 403 }) }), /HTTP 403/);
  await assert.rejects(fetchContributionCalendar({ token: 'fake', username: 'WKlili', fetchImpl: async () => ({ ok: true, json: async () => ({ errors: [{ message: 'secret' }] }) }) }), /could not retrieve/);
});
