#!/usr/bin/env node
// Builds the Tiny Analyst cards and refreshes the live blocks in README.md.
// Data comes from the GitHub API. No dependencies.

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOGIN = 'parth-soni-10';
const TOKEN = process.env.GITHUB_TOKEN;
const API = 'https://api.github.com';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const NAMES = {
  'Game-Data': 'Game Hours',
  'Irish-Visa-Tracker': 'Irish Visa Tracker',
  'ContentTrackerDashboard': 'Content Tracker',
  'Portfolio-website': 'Portfolio',
  'RBI-Weekly-Data-Dashboard': 'RBI Weekly Dashboard',
  'herbarium-expense-tracker': 'Herbarium',
  'UCD-CSNL-Module_Picker': 'CSNL Module Picker',
  'Attendance-dashboard': 'Attendance Dashboard',
  'terralens': 'TerraLens',
  'TerraLens': 'TerraLens',
};

if (!TOKEN) {
  console.error('GITHUB_TOKEN is required.');
  process.exit(1);
}

const headers = {
  Authorization: `Bearer ${TOKEN}`,
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
  'User-Agent': 'parth-tiny-analyst',
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function request(url, options = {}) {
  let lastError;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const res = await fetch(url, { ...options, headers: { ...headers, ...(options.headers || {}) } });
    const text = await res.text();
    if (res.ok) {
      try {
        return JSON.parse(text);
      } catch {
        throw new Error(`Bad JSON from ${url}: ${text.slice(0, 200)}`);
      }
    }
    lastError = new Error(`${res.status} ${url}: ${text.slice(0, 300)}`);
    const retryable = [403, 429, 500, 502, 503, 504].includes(res.status);
    if (!retryable || attempt === 3) break;
    await sleep(2500 * (attempt + 1));
  }
  throw lastError;
}

const isoDay = (date) => date.toISOString().slice(0, 10);
const fmtDay = (date) => `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
const fmtStamp = (date) =>
  `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}, ${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')} UTC`;
const num = (value) => Number(value).toLocaleString('en-US');

function friendlyName(repo) {
  const short = String(repo).split('/').pop();
  return NAMES[short] || short;
}

function startOfWeekUTC(date) {
  const start = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const offset = (start.getUTCDay() + 6) % 7;
  start.setUTCDate(start.getUTCDate() - offset);
  return start;
}

function timeAgo(then, now) {
  const minutes = Math.max(1, Math.round((now - then) / 60000));
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

function esc(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

async function collect(now) {
  if (!TOKEN) throw new Error('Missing GITHUB_TOKEN');
  const monday = startOfWeekUTC(now);
  const from = new Date(now.getTime() - 364 * 86400000);

  const [calendar, latestCommits, weekCommits, merged, repos] = await Promise.all([
    (async () => {
      const query = `query($login:String!,$from:DateTime!,$to:DateTime!){
        user(login:$login){
          contributionsCollection(from:$from,to:$to){
            contributionCalendar{totalContributions weeks{contributionDays{date contributionCount}}}
          }
        }
      }`;
      const json = await request(`${API}/graphql`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, variables: { login: LOGIN, from: from.toISOString(), to: now.toISOString() } }),
      });
      if (json.errors) throw new Error(`GraphQL: ${JSON.stringify(json.errors)}`);
      const c = json.data?.user?.contributionsCollection?.contributionCalendar;
      if (!c) throw new Error('No contribution calendar in GraphQL response');
      return c;
    })(),
    request(`${API}/search/commits?q=${encodeURIComponent(`author:${LOGIN} is:public -repo:${LOGIN}/${LOGIN}`)}&sort=committer-date&order=desc&per_page=1`),
    request(`${API}/search/commits?q=${encodeURIComponent(`author:${LOGIN} committer-date:>=${isoDay(monday)} is:public -repo:${LOGIN}/${LOGIN}`)}&per_page=1`),
    request(`${API}/search/issues?q=${encodeURIComponent(`is:pr is:merged is:public author:${LOGIN}`)}&sort=updated&order=desc&per_page=30`),
    request(`${API}/users/${LOGIN}/repos?per_page=100&sort=pushed`),
  ]);

  const firstCommit = latestCommits.items?.[0];
  if (!firstCommit) throw new Error('No commits found for ' + LOGIN);
  const lastCommitAt = new Date(firstCommit.commit.committer.date);

  const days = calendar.weeks.flatMap((week) => week.contributionDays);
  let best = 0;
  let run = 0;
  for (const day of days) {
    if (day.contributionCount > 0) {
      run += 1;
      best = Math.max(best, run);
    } else {
      run = 0;
    }
  }
  let cursor = days.length - 1;
  if (cursor >= 0 && days[cursor].contributionCount === 0 && days[cursor].date === isoDay(now)) cursor -= 1;
  let streak = 0;
  while (cursor >= 0 && days[cursor].contributionCount > 0) {
    streak += 1;
    cursor -= 1;
  }

  const hoursSinceCommit = Math.max(0, (now - lastCommitAt) / 3600000);
  const status = hoursSinceCommit <= 24 ? 'shipping' : hoursSinceCommit <= 48 ? 'plotting' : 'sleeping';

  const publicRepos = repos.filter((repo) => !repo.fork && !repo.private && repo.name !== LOGIN);

  const seen = new Set();
  const recentPrs = [];
  for (const item of merged.items || []) {
    const repo = item.repository_url.split('/').slice(-2).join('/');
    if (seen.has(repo)) continue;
    seen.add(repo);
    recentPrs.push({
      number: item.number,
      title: item.title,
      url: item.html_url,
      repo,
      project: friendlyName(repo),
      at: new Date(item.pull_request?.merged_at || item.closed_at),
    });
    if (recentPrs.length === 4) break;
  }

  return {
    now,
    monday,
    lastCommitAt,
    lastCommitRepo: firstCommit.repository.full_name,
    lastCommitDate: lastCommitAt,
    lastProject: friendlyName(firstCommit.repository.full_name),
    hoursSinceCommit,
    status,
    streak,
    best,
    commitsThisWeek: weekCommits.total_count ?? 0,
    mergedPrs: merged.total_count ?? 0,
    totalContributions: calendar.totalContributions ?? 0,
    reposShipped: publicRepos.length,
    recentPrs,
    updatedLabel: fmtStamp(now),
  };
}

const PIXEL = 'shape-rendering="crispEdges"';

function buildSvg(theme, d) {
  const statusColor = d.status === 'shipping' ? theme.green : d.status === 'plotting' ? theme.amber : theme.purple;
  const statusLine =
    d.status === 'shipping'
      ? `last commit ${timeAgo(d.lastCommitAt, d.now)}`
      : d.status === 'plotting'
        ? `quiet · last commit ${timeAgo(d.lastCommitAt, d.now)}`
        : 'no commits in 48 h';
  const nextText = d.lastProject.length > 22 ? d.lastProject.slice(0, 21) + '…' : d.lastProject;
  const nextDate = fmtDay(d.lastCommitDate);
  const weekSub = `since Mon ${d.monday.getUTCDate()} ${MONTHS[d.monday.getUTCMonth()]}`;

  const statRow = (top, label, value, sub, { color = theme.ink, size = 23, dot = false, subBelow = false } = {}) => `
    <text x="568" y="${top + 11}" class="label">${esc(label)}</text>
    ${dot ? `<rect x="568" y="${top + 18}" width="9" height="9" fill="${statusColor}" class="livepix"/>` : ''}
    <text x="${dot ? 583 : 568}" y="${top + 31}" class="value" font-size="${size}" fill="${color}">${esc(value)}</text>
    ${subBelow ? `<text x="568" y="${top + 43}" class="sub" fill="${theme.faint}">${esc(sub)}</text>` : `<text x="908" y="${top + 28}" class="sub" text-anchor="end" fill="${theme.faint}">${esc(sub)}</text>`}
    ${top < 228 ? `<line x1="568" y1="${top + 41}" x2="908" y2="${top + 41}" stroke="${theme.rowLine}" stroke-width="1"/>` : ''}
  `;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="340" viewBox="0 0 960 340" role="img" aria-labelledby="title desc">
  <title id="title">Tiny Analyst card for Parth Soni</title>
  <desc id="desc">A pixel analyst types: hi, i'm parth, data analyst in dublin. Live GitHub stats: ${esc(d.status)}, ${esc(String(d.commitsThisWeek))} commits this week, ${esc(String(d.streak))} day streak, ${esc(String(d.reposShipped))} repos shipped, next ${esc(d.lastProject)}.</desc>
  <style>
    text { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace; }
    .title { font-weight: 800; letter-spacing: 2.4px; }
    .label { font-size: 9.5px; font-weight: 700; letter-spacing: 1.35px; fill: ${theme.muted}; }
    .value { font-weight: 800; letter-spacing: -0.4px; font-variant-numeric: tabular-nums; }
    .sub { font-size: 10px; }
    .live { animation: live 2s ease-in-out infinite; }
    .livepix { animation: live 2s ease-in-out infinite; }
    .cursor { animation: blink 1s steps(1, end) infinite; }
    .steam { animation: steam 3.2s ease-in-out infinite; }
    @keyframes live { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
    @keyframes blink { 0%, 49% { opacity: 1; } 50%, 100% { opacity: 0; } }
    @keyframes steam { 0%, 100% { opacity: 0.15; transform: translateY(0); } 50% { opacity: 0.7; transform: translateY(-3px); } }
    @media (prefers-reduced-motion: reduce) { .live, .livepix, .cursor, .steam { animation: none; } }
  </style>
  <defs>
    <clipPath id="line1"><rect x="122" y="19" width="0" height="24"><animate attributeName="width" values="0;0;130;130;130;0" keyTimes="0;0.06;0.26;0.92;0.96;1" dur="8s" repeatCount="indefinite"/></rect></clipPath>
    <clipPath id="line2"><rect x="122" y="40" width="0" height="24"><animate attributeName="width" values="0;0;205;205;0" keyTimes="0;0.28;0.50;0.92;1" dur="8s" repeatCount="indefinite"/></rect></clipPath>
  </defs>

  <rect x="0.5" y="0.5" width="959" height="339" rx="18" fill="${theme.card}" stroke="${theme.cardBorder}" stroke-width="1"/>

  <!-- header -->
  <g>
    <rect x="32" y="24" width="4" height="10" fill="${theme.accent}"/>
    <rect x="38" y="19" width="4" height="15" fill="${theme.accent}"/>
    <rect x="44" y="28" width="4" height="6" fill="${theme.accent}"/>
    <text x="58" y="29" class="title" font-size="15" fill="${theme.ink}">TINY ANALYST</text>
    <text x="58" y="43" font-size="10.5" fill="${theme.muted}">a small pixel desk, fed by live GitHub data</text>
    <circle cx="676" cy="26" r="3.5" fill="${theme.live}" class="live"/>
    <text x="928" y="29" text-anchor="end" font-size="10" letter-spacing="0.7" fill="${theme.muted}">LIVE · UPDATED ${esc(d.updatedLabel.toUpperCase())}</text>
  </g>

  <!-- pixel scene -->
  <g transform="translate(32,56)">
    <rect x="0" y="0" width="500" height="246" rx="12" fill="${theme.box}" stroke="${theme.boxStroke}" stroke-width="1"/>

    <!-- bubble -->
    <rect x="112" y="16" width="332" height="61" rx="8" fill="#000000" opacity="0.35"/>
    <polygon points="176,73 190,90 206,73" fill="#FFF4DF" stroke="#121722" stroke-width="2" ${PIXEL}/>
    <rect x="108" y="12" width="332" height="61" rx="8" fill="#FFF4DF" stroke="#121722" stroke-width="2"/>
    <text x="122" y="36" font-size="14.5" font-weight="700" fill="#151B26" clip-path="url(#line1)">hi, i'm parth,</text>
    <text x="122" y="57" font-size="14.5" font-weight="700" fill="#151B26" clip-path="url(#line2)">data analyst in dublin</text>
    <rect x="332" y="42" width="7" height="16" fill="#E8590C" class="cursor"/>

    <!-- desk shadow and plant -->
    <rect x="48" y="240" width="444" height="4" fill="#000000" opacity="0.3"/>
    <rect x="58" y="172" width="22" height="22" fill="#B85C38" ${PIXEL}/>
    <rect x="56" y="168" width="26" height="6" fill="#D9774B" ${PIXEL}/>
    <rect x="66" y="160" width="4" height="10" fill="#2F7D4F" ${PIXEL}/>
    <rect x="60" y="150" width="8" height="12" fill="#3FB950" ${PIXEL}/>
    <rect x="70" y="146" width="8" height="14" fill="#2EA043" ${PIXEL}/>
    <rect x="76" y="154" width="8" height="10" fill="#3FB950" ${PIXEL}/>

    <!-- chair -->
    <rect x="108" y="158" width="20" height="42" fill="#243B53" ${PIXEL}/>
    <rect x="112" y="198" width="8" height="36" fill="#1B2D40" ${PIXEL}/>

    <!-- analyst -->
    <rect x="136" y="150" width="92" height="46" fill="#2F9E8F" ${PIXEL}/>
    <rect x="130" y="146" width="104" height="10" fill="#258579" ${PIXEL}/>
    <rect x="164" y="178" width="36" height="10" fill="#258579" ${PIXEL}/>
    <rect x="174" y="158" width="4" height="14" fill="#D9F2EC" ${PIXEL}/>
    <rect x="188" y="158" width="4" height="14" fill="#D9F2EC" ${PIXEL}/>
    <rect x="150" y="98" width="64" height="52" fill="#F1C27D" ${PIXEL}/>
    <rect x="214" y="122" width="6" height="12" fill="#E0AE68" ${PIXEL}/>
    <rect x="144" y="90" width="76" height="18" fill="#2A1B17" ${PIXEL}/>
    <rect x="144" y="108" width="10" height="22" fill="#2A1B17" ${PIXEL}/>
    <rect x="210" y="108" width="10" height="12" fill="#2A1B17" ${PIXEL}/>
    <rect x="154" y="108" width="20" height="6" fill="#2A1B17" ${PIXEL}/>
    <rect x="184" y="108" width="20" height="6" fill="#2A1B17" ${PIXEL}/>
    <rect x="160" y="114" width="22" height="16" fill="none" stroke="#18202C" stroke-width="4" ${PIXEL}/>
    <rect x="188" y="114" width="22" height="16" fill="none" stroke="#18202C" stroke-width="4" ${PIXEL}/>
    <rect x="182" y="120" width="6" height="4" fill="#18202C" ${PIXEL}/>
    <rect x="168" y="120" width="6" height="6" fill="#18202C" ${PIXEL}/>
    <rect x="196" y="120" width="6" height="6" fill="#18202C" ${PIXEL}/>
    <rect x="180" y="134" width="4" height="4" fill="#D9A566" ${PIXEL}/>
    <rect x="176" y="140" width="14" height="4" fill="#9C4A3C" ${PIXEL}/>
    <rect x="174" y="148" width="16" height="8" fill="#E0AE68" ${PIXEL}/>

    <!-- left arm and hand -->
    <rect x="130" y="162" width="32" height="16" fill="#2F9E8F" ${PIXEL}/>
    <rect x="158" y="170" width="46" height="16" fill="#258579" ${PIXEL}/>
    <g>
      <rect x="202" y="172" width="20" height="12" fill="#F1C27D" ${PIXEL}/>
      <animateTransform attributeName="transform" type="translate" values="0 0;0 -3;0 0;0 0" keyTimes="0;0.2;0.4;1" dur="0.8s" repeatCount="indefinite"/>
    </g>
    <!-- right arm and hand -->
    <rect x="222" y="160" width="34" height="16" fill="#2F9E8F" ${PIXEL}/>
    <rect x="248" y="170" width="44" height="16" fill="#258579" ${PIXEL}/>
    <g>
      <rect x="286" y="172" width="20" height="12" fill="#F1C27D" ${PIXEL}/>
      <animateTransform attributeName="transform" type="translate" values="0 0;0 -3;0 0;0 0" keyTimes="0;0.2;0.4;1" dur="0.95s" repeatCount="indefinite"/>
    </g>

    <!-- keyboard -->
    <rect x="204" y="186" width="110" height="10" rx="2" fill="#2A3444" ${PIXEL}/>
    <rect x="210" y="189" width="8" height="4" fill="#4B5B70" ${PIXEL}/>
    <rect x="222" y="189" width="8" height="4" fill="#4B5B70" ${PIXEL}/>
    <rect x="234" y="189" width="8" height="4" fill="#4B5B70" ${PIXEL}/>
    <rect x="246" y="189" width="8" height="4" fill="#4B5B70" ${PIXEL}/>
    <rect x="258" y="189" width="8" height="4" fill="#4B5B70" ${PIXEL}/>
    <rect x="270" y="189" width="8" height="4" fill="#58A6FF" ${PIXEL}/>
    <rect x="282" y="189" width="8" height="4" fill="#4B5B70" ${PIXEL}/>
    <rect x="294" y="189" width="12" height="4" fill="#4B5B70" ${PIXEL}/>

    <!-- mug -->
    <rect x="312" y="178" width="14" height="18" fill="#E8590C" ${PIXEL}/>
    <rect x="312" y="178" width="14" height="4" fill="#FFA657" ${PIXEL}/>
    <rect x="326" y="182" width="6" height="10" fill="none" stroke="#E8590C" stroke-width="2" ${PIXEL}/>
    <g class="steam">
      <rect x="315" y="164" width="3" height="8" fill="#F7E9D7" opacity="0.55" ${PIXEL}/>
      <rect x="321" y="160" width="3" height="10" fill="#F7E9D7" opacity="0.4" ${PIXEL}/>
    </g>

    <!-- monitor -->
    <rect x="388" y="184" width="24" height="12" fill="#2A3444" ${PIXEL}/>
    <rect x="376" y="192" width="48" height="4" fill="#1C2430" ${PIXEL}/>
    <rect x="336" y="112" width="132" height="78" rx="4" fill="#1C2430" stroke="#3A485C" stroke-width="2"/>
    <rect x="346" y="122" width="112" height="58" fill="#0B1B24" ${PIXEL}/>
    <rect x="354" y="130" width="28" height="4" fill="#3FB950" opacity="0.85" ${PIXEL}/>
    <rect x="438" y="130" width="4" height="4" fill="#E8590C" ${PIXEL}/>
    <rect x="430" y="130" width="4" height="4" fill="#58A6FF" ${PIXEL}/>
    <rect x="356" y="158" width="8" height="16" fill="#2F81F7" ${PIXEL}/>
    <rect x="372" y="150" width="8" height="24" fill="#2F81F7" ${PIXEL}/>
    <rect x="388" y="154" width="8" height="20" fill="#2F81F7" ${PIXEL}/>
    <rect x="404" y="142" width="8" height="32" fill="#58A6FF" ${PIXEL}>
      <animate attributeName="height" values="32;38;32" dur="4s" repeatCount="indefinite"/>
      <animate attributeName="y" values="142;136;142" dur="4s" repeatCount="indefinite"/>
    </rect>
    <rect x="420" y="148" width="8" height="26" fill="#2F81F7" ${PIXEL}/>
    <polyline points="356,144 372,136 388,140 404,128 420,132 436,124" fill="none" stroke="#3FB950" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="436" cy="124" r="3" fill="#3FB950">
      <animate attributeName="r" values="3;4.5;3" dur="2s" repeatCount="indefinite"/>
    </circle>
    <rect x="420" y="125" width="28" height="2" fill="#FFFFFF" opacity="0.12"/>

    <!-- desk -->
    <rect x="48" y="196" width="444" height="10" fill="#C98A4B" ${PIXEL}/>
    <rect x="48" y="196" width="444" height="3" fill="#E3A869" ${PIXEL}/>
    <rect x="48" y="206" width="444" height="4" fill="#9A6430" ${PIXEL}/>
    <rect x="58" y="210" width="10" height="32" fill="#8A5A2B" ${PIXEL}/>
    <rect x="472" y="210" width="10" height="32" fill="#8A5A2B" ${PIXEL}/>
    <rect x="376" y="210" width="62" height="22" fill="#A9713C" ${PIXEL}/>
    <rect x="398" y="218" width="18" height="4" fill="#E3A869" ${PIXEL}/>
  </g>

  <!-- live stats -->
  <g>
    <rect x="548" y="56" width="380" height="246" rx="12" fill="${theme.panel}" stroke="${theme.panelBorder}" stroke-width="1"/>
    ${statRow(64, 'STATUS', d.status, statusLine, { color: statusColor, size: 20, dot: true })}
    ${statRow(105, 'COMMITS THIS WEEK', num(d.commitsThisWeek), weekSub)}
    ${statRow(146, 'STREAK', `${d.streak} days`, `best ${d.best} days`)}
    ${statRow(187, 'REPOS SHIPPED', num(d.reposShipped), 'public, original')}
    ${statRow(228, 'NEXT', nextText, `last touched ${nextDate}`, { size: 17, subBelow: true })}
  </g>
</svg>
`;
}

const THEMES = {
  light: {
    card: '#FFFCF6',
    cardBorder: '#E4DAC9',
    box: '#121826',
    boxStroke: '#0B0F18',
    ink: '#1F2328',
    muted: '#6B6257',
    faint: '#8A7F71',
    panel: '#F7F1E7',
    panelBorder: '#E3D8C7',
    rowLine: '#E7DDCC',
    accent: '#E8590C',
    live: '#1A7F37',
    green: '#1A7F37',
    amber: '#9A6700',
    purple: '#6F42C1',
  },
  dark: {
    card: '#11161D',
    cardBorder: '#30363D',
    box: '#070B11',
    boxStroke: '#28303B',
    ink: '#E6EDF3',
    muted: '#9BA7B4',
    faint: '#7D8590',
    panel: '#0C1219',
    panelBorder: '#28303B',
    rowLine: '#222A34',
    accent: '#FFA657',
    live: '#3FB950',
    green: '#3FB950',
    amber: '#D29922',
    purple: '#BC8CFF',
  },
};

function shippedBlock(d) {
  if (!d.recentPrs.length) return '**shipped lately:** no merged pull requests found yet.';
  const links = d.recentPrs
    .map((pr) => `<a href="${esc(pr.url)}">${esc(pr.project)} #${pr.number}</a>`)
    .join(' · ');
  return `**shipped lately:** ${links}`;
}

function statsBlock(d) {
  return `**${num(d.reposShipped)}** public repos · **${num(d.mergedPrs)}** merged PRs · **${num(d.totalContributions)}** contributions in the last 12 months · **${num(d.streak)}-day** current streak`;
}

async function updateReadme(d) {
  const readmePath = path.join(ROOT, 'README.md');
  let readme;
  try {
    readme = await readFile(readmePath, 'utf8');
  } catch {
    return;
  }
  const v = `${d.now.getUTCFullYear()}${String(d.now.getUTCMonth() + 1).padStart(2, '0')}${String(d.now.getUTCDate()).padStart(2, '0')}${String(d.now.getUTCHours()).padStart(2, '0')}${String(d.now.getUTCMinutes()).padStart(2, '0')}`;
  const next = readme
    .replace(/assets\/tiny-analyst-light\.svg(?:\?v=[^"\s>]*)?/g, `assets/tiny-analyst-light.svg?v=${v}`)
    .replace(/assets\/tiny-analyst-dark\.svg(?:\?v=[^"\s>]*)?/g, `assets/tiny-analyst-dark.svg?v=${v}`)
    .replace(/<!-- SHIPPED:START -->[\s\S]*?<!-- SHIPPED:END -->/, `<!-- SHIPPED:START -->\n${shippedBlock(d)}\n<!-- SHIPPED:END -->`)
    .replace(/<!-- STATS:START -->[\s\S]*?<!-- STATS:END -->/, `<!-- STATS:START -->\n${statsBlock(d)}\n<!-- STATS:END -->`);
  if (next !== readme) await writeFile(readmePath, next);
}

async function main() {
  const now = new Date();
  const data = await collect(now);
  const light = buildSvg(THEMES.light, data);
  const dark = buildSvg(THEMES.dark, data);
  await writeFile(path.join(ROOT, 'assets', 'tiny-analyst-light.svg'), light);
  await writeFile(path.join(ROOT, 'assets', 'tiny-analyst-dark.svg'), dark);
  await updateReadme(data);
  console.log(
    JSON.stringify(
      {
        updated: data.updatedLabel,
        status: data.status,
        commitsThisWeek: data.commitsThisWeek,
        streak: data.streak,
        bestStreak: data.best,
        reposShipped: data.reposShipped,
        next: data.lastProject,
        mergedPrs: data.mergedPrs,
        contributions: data.totalContributions,
        recentPrs: data.recentPrs.map((pr) => `${pr.project} #${pr.number}`),
      },
      null,
      2,
    ),
  );
}

main().catch((error) => {
  console.error(error.stack || String(error));
  process.exit(1);
});
