// A dependency-free, self-hosted SVG of GitHub's actual contribution calendar.
// Only dates and aggregate counts are fetched; no repository details are queried.
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const DAY_MS = 86_400_000;
const WIDTH = 900;
const HEIGHT = 270;
const LEVELS = ['NONE', 'FIRST_QUARTILE', 'SECOND_QUARTILE', 'THIRD_QUARTILE', 'FOURTH_QUARTILE'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const THEMES = {
  light: {
    text: '#24292f', muted: '#57606a', faint: '#afb8c1', rule: '#d8dee4',
    accent: '#4f8261', scan: '#895186',
    // Each tuple contains the top, front and side face. Zero is a neutral tile.
    faces: [
      ['#ebedf0', '#dcdfe3', '#d0d5db'],
      ['#b8d5c0', '#8fb79e', '#78a78a'],
      ['#86b59c', '#628e78', '#507964'],
      ['#72977c', '#50745a', '#42644e'],
      ['#8971a7', '#6d578b', '#594574'],
    ],
  },
  dark: {
    text: '#e6edf3', muted: '#8b949e', faint: '#59636e', rule: '#30363d',
    accent: '#9bc8aa', scan: '#d8a0d2',
    faces: [
      ['#161b22', '#11161c', '#0e1319'],
      ['#3c6554', '#2c4e41', '#253e35'],
      ['#639882', '#477660', '#385e4a'],
      ['#87b69a', '#5d8f71', '#48765b'],
      ['#b69bcf', '#8d72ac', '#755d94'],
    ],
  },
};

const escapeXml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]);
const numberText = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const n = (value) => Number(value.toFixed(2));
const coords = (points) => points.map(([x, y]) => `${n(x)},${n(y)}`).join(' ');
const isoDate = (timestamp) => new Date(timestamp).toISOString().slice(0, 10);

function parseDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new TypeError('Contribution day must contain an ISO calendar date.');
  }
  const time = Date.parse(`${value}T00:00:00Z`);
  if (!Number.isFinite(time) || isoDate(time) !== value) {
    throw new TypeError(`Invalid contribution date: ${value}`);
  }
  return time;
}

function dateLabel(timestamp) {
  const d = new Date(timestamp);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

function fallbackLevel(count) {
  return count === 0 ? 0 : count < 3 ? 1 : count < 8 ? 2 : count < 16 ? 3 : 4;
}

/** Validate and normalize the GraphQL response without inventing missing days. */
export function normalizeCalendar(calendar) {
  if (!calendar || !Array.isArray(calendar.weeks) || !calendar.weeks.length || calendar.weeks.length > 60) {
    throw new TypeError('Expected a GitHub contribution calendar with up to 60 weeks.');
  }
  const days = [];
  const seen = new Set();
  for (const week of calendar.weeks) {
    if (!week || !Array.isArray(week.contributionDays) || week.contributionDays.length > 7) {
      throw new TypeError('Invalid contribution week.');
    }
    for (const day of week.contributionDays) {
      const time = parseDate(day?.date);
      const count = day?.contributionCount;
      if (!Number.isSafeInteger(count) || count < 0) {
        throw new TypeError('Contribution count must be a non-negative safe integer.');
      }
      if (seen.has(time)) throw new TypeError(`Duplicate contribution day: ${day.date}`);
      seen.add(time);
      const providedLevel = LEVELS.indexOf(day.contributionLevel);
      // Zero remains zero even if GitHub's level is absent or inconsistent.
      const level = count === 0 ? 0 : providedLevel > 0 ? providedLevel : fallbackLevel(count);
      days.push({ date: day.date, time, count, level });
    }
  }
  if (!days.length) throw new TypeError('Contribution calendar contains no dates.');
  days.sort((a, b) => a.time - b.time);
  const first = days[0].time;
  const last = days.at(-1).time;
  if (last - first >= DAY_MS * 371) throw new RangeError('Contribution calendar exceeds one year.');
  const startWeek = first - new Date(first).getUTCDay() * DAY_MS;
  const weeks = Math.floor((last - startWeek) / (DAY_MS * 7)) + 1;
  const total = days.reduce((sum, day) => sum + day.count, 0);
  if (!Number.isSafeInteger(total)) throw new RangeError('Contribution total exceeds the safe integer range.');
  return {
    days: days.map((day) => ({
      ...day,
      week: Math.floor((day.time - startWeek) / (DAY_MS * 7)),
      weekday: new Date(day.time).getUTCDay(),
    })),
    weeks,
    first,
    last,
    // Calculate all displayed summary counts from the same returned daily data.
    total,
    activeDays: days.filter(({ count }) => count > 0).length,
  };
}

/**
 * Render a compact axonometric skyline. The logarithmic height mapping is fixed,
 * deterministic and labelled: sparse activity stays sparse. The SVG has no
 * scripts, external resources or trackers.
 */
export function renderSkyline(calendar, { theme = 'light', username = '' } = {}) {
  const colors = THEMES[theme];
  if (!colors) throw new TypeError('Theme must be light or dark.');
  const data = normalizeCalendar(calendar);
  const dayX = -6.1;
  const dayY = 7.6;
  const weekY = 0.77;
  const weekX = Math.min(15.35, (WIDTH - 82 - Math.abs(dayX) * 6) / data.weeks);
  const ax = weekX * 0.84;
  const ay = weekY * 0.84;
  const bx = dayX * 0.80;
  const by = dayY * 0.80;
  const originX = 35 + Math.abs(dayX) * 6;
  const originY = 134;
  const projected = (week, weekday) => [originX + weekX * week + dayX * weekday, originY + weekY * week + dayY * weekday];
  const title = username ? `${username} — contribution skyline` : 'Contribution skyline';
  const dateRange = `${dateLabel(data.first)} – ${dateLabel(data.last)}`;
  const description = `${numberText(data.total)} contributions on ${numberText(data.activeDays)} active days, ${dateRange}. Daily column heights are logarithmically scaled.`;
  const css = `
    text{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif}
    .title{font-size:14px;font-weight:700;letter-spacing:1.9px;fill:${colors.text}}
    .caption{font-size:11px;fill:${colors.muted}}
    .metric{font-size:22px;font-weight:600;fill:${colors.text};font-variant-numeric:tabular-nums}
    .metric-label{font-size:10px;letter-spacing:.65px;fill:${colors.muted}}
    .month{font-size:10px;fill:${colors.muted}}
    .bar{transform-box:fill-box;transform-origin:center bottom;animation:rise .75s cubic-bezier(.22,.72,.28,1) both;animation-delay:var(--delay)}
    .scan{animation:scan 12s ease-in-out infinite;pointer-events:none}
    @keyframes rise{from{transform:scaleY(.1);opacity:.75}to{transform:scaleY(1);opacity:1}}
    @keyframes scan{0%,20%{transform:translateX(-160px);opacity:0}30%{opacity:1}80%{transform:translateX(950px);opacity:1}85%,100%{transform:translateX(950px);opacity:0}}
    @media(prefers-reduced-motion:reduce){.bar{animation:none;transform:none;opacity:1}.scan{display:none;animation:none}}
  `.trim();

  const gridBounds = [
    projected(0, 0),
    projected(data.weeks, 0),
    projected(data.weeks, 7),
    projected(0, 7),
  ];
  const cells = data.days.map((day) => {
    const [x, baseY] = projected(day.week, day.weekday);
    return { ...day, x, baseY };
  }).sort((a, b) => a.baseY - b.baseY || a.x - b.x);

  const bars = cells.map(({ x, baseY, count, level, date, week }) => {
    // Fixed mapping: 1 event is 14px; heavier days rise logarithmically.
    // The cap protects the compact canvas, and exact counts remain in each title.
    const height = count === 0 ? 1.65 : 3 + Math.min(72, 11 * Math.log2(count + 1));
    const p0 = [x, baseY - height];
    const p1 = [x + ax, baseY + ay - height];
    const p2 = [x + ax + bx, baseY + ay + by - height];
    const p3 = [x + bx, baseY + by - height];
    const floor2 = [p2[0], p2[1] + height];
    const floor3 = [p3[0], p3[1] + height];
    const floor1 = [p1[0], p1[1] + height];
    const [top, front, side] = colors.faces[level];
    const attrs = count > 0 ? ` class="bar" style="--delay:${n(0.04 + week * .014)}s"` : '';
    const countLabel = `${date}: ${numberText(count)} ${count === 1 ? 'contribution' : 'contributions'}`;
    return `<g${attrs}><title>${escapeXml(countLabel)}</title><polygon points="${coords([p3,p2,floor2,floor3])}" fill="${front}"/><polygon points="${coords([p1,p2,floor2,floor1])}" fill="${side}"/><polygon points="${coords([p0,p1,p2,p3])}" fill="${top}"/></g>`;
  }).join('');

  const seenMonths = new Set();
  let previousLabelX = -Infinity;
  const monthLabels = [];
  for (const day of data.days) {
    const d = new Date(day.time);
    const monthKey = `${d.getUTCFullYear()}-${d.getUTCMonth()}`;
    if (seenMonths.has(monthKey)) continue;
    seenMonths.add(monthKey);
    const [x0, y0] = projected(day.week, 6);
    const x = x0 + ax / 2;
    // Avoid duplicate/overlapping labels on the first/last partial month.
    if (x - previousLabelX < 36) continue;
    previousLabelX = x;
    monthLabels.push(`<text class="month" x="${n(x)}" y="${n(y0 + 20)}" text-anchor="middle">${MONTHS[d.getUTCMonth()]}</text>`);
  }

  const legend = colors.faces.map(([fill], i) => `<rect x="${700 + i * 12}" y="253" width="9" height="9" rx="1.3" fill="${fill}"/>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}" role="img" aria-labelledby="skyline-title skyline-desc">
<title id="skyline-title">${escapeXml(title)}</title>
<desc id="skyline-desc">${escapeXml(description)}</desc>
<style>${css}</style>
<defs>
  <linearGradient id="scan-gradient" x1="0" x2="1" y1="0" y2="0"><stop offset="0%" stop-color="${colors.scan}" stop-opacity="0"/><stop offset="50%" stop-color="${colors.scan}" stop-opacity=".11"/><stop offset="100%" stop-color="${colors.scan}" stop-opacity="0"/></linearGradient>
  <clipPath id="calendar-plane"><polygon points="${coords(gridBounds)}"/></clipPath>
</defs>
<rect x="32" y="20" width="3" height="18" rx="1.5" fill="${colors.accent}"/>
<text class="title" x="43" y="31">CONTRIBUTION SKYLINE</text>
<text class="caption" x="43" y="49">${escapeXml(dateRange)}</text>
<text class="metric" x="716" y="31" text-anchor="end">${numberText(data.total)}</text>
<text class="metric-label" x="716" y="48" text-anchor="end">CONTRIBUTIONS</text>
<path d="M735 16V48" stroke="${colors.rule}"/>
<text class="metric" x="867" y="31" text-anchor="end">${numberText(data.activeDays)}</text>
<text class="metric-label" x="867" y="48" text-anchor="end">ACTIVE DAYS</text>
<path d="M32 63H868" stroke="${colors.rule}" stroke-width=".75"/>
<g aria-hidden="true">${bars}</g>
<g clip-path="url(#calendar-plane)" aria-hidden="true"><rect class="scan" x="0" y="64" width="115" height="175" fill="url(#scan-gradient)"/></g>
<g aria-hidden="true">${monthLabels.join('')}</g>
<text class="caption" x="35" y="261">Daily activity · logarithmic height scale</text>
<text class="caption" x="690" y="261" text-anchor="end">Less</text>${legend}<text class="caption" x="765" y="261">More</text>
</svg>\n`;
}

/** The repository's Actions token can read the user's public contribution calendar. */
export async function fetchContributionCalendar({ token, username, fetchImpl = globalThis.fetch }) {
  if (typeof token !== 'string' || !token.trim()) throw new Error('GITHUB_TOKEN is required.');
  if (typeof username !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(username)) {
    throw new Error('GITHUB_USER must be a GitHub username.');
  }
  const response = await fetchImpl('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/vnd.github+json',
    },
    body: JSON.stringify({
      query: `query ContributionSkyline($login: String!) {
        user(login: $login) {
          contributionsCollection {
            contributionCalendar {
              totalContributions
              weeks { contributionDays { date contributionCount contributionLevel } }
            }
          }
        }
      }`,
      variables: { login: username },
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`GitHub GraphQL request failed (HTTP ${response.status}).`);
  const result = await response.json();
  if (Array.isArray(result.errors) && result.errors.length) throw new Error('GitHub GraphQL could not retrieve the contribution calendar.');
  const calendar = result.data?.user?.contributionsCollection?.contributionCalendar;
  normalizeCalendar(calendar);
  return calendar;
}

export async function main(env = process.env) {
  const username = env.GITHUB_USER || env.GITHUB_REPOSITORY_OWNER;
  const calendar = await fetchContributionCalendar({ token: env.GITHUB_TOKEN, username });
  await mkdir(resolve('dist'), { recursive: true });
  await Promise.all([
    writeFile(resolve('dist/contribution-skyline.svg'), renderSkyline(calendar, { theme: 'light', username })),
    writeFile(resolve('dist/contribution-skyline-dark.svg'), renderSkyline(calendar, { theme: 'dark', username })),
  ]);
  const data = normalizeCalendar(calendar);
  console.log(`Generated contribution skyline for ${isoDate(data.first)} through ${isoDate(data.last)} (${data.total} contributions).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
