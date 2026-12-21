// Pins the SHAPE of .github/workflows/review.yml: the properties that make it
// safe to call from other repositories. Text-level on purpose (no YAML
// dependency): it catches the regressions that matter, not every possible one.
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const text = readFileSync(new URL('../.github/workflows/review.yml', import.meta.url), 'utf8');

/** The bodies of every `run: |` block (and single-line `run:`). Shell comment lines inside them are included. */
function runBodies(source: string): string[] {
  const lines = source.split('\n');
  const bodies: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)run:\s*(.*)$/.exec(lines[i] as string);
    if (m === null) continue;
    const indent = (m[1] as string).length;
    const body: string[] = [];
    if ((m[2] as string) !== '|' && (m[2] as string) !== '>-' && (m[2] as string) !== '>') {
      body.push(m[2] as string);
    }
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j] as string;
      if (line.trim() !== '' && line.length - line.trimStart().length <= indent) break;
      body.push(line);
    }
    bodies.push(body.join('\n'));
  }
  return bodies;
}

describe('review.yml shape', () => {
  it('has run: blocks to check', () => {
    expect(runBodies(text).length).toBeGreaterThan(3);
  });

  it('never expands a github.event value inside run:', () => {
    for (const body of runBodies(text)) {
      expect(body).not.toMatch(/\$\{\{\s*github\.event/);
    }
  });

  it('never expands any ${{ }} inside run:', () => {
    for (const body of runBodies(text)) {
      expect(body).not.toContain('${{');
    }
  });

  it('routes the title and body through env:', () => {
    expect(text).toMatch(/PR_TITLE: \$\{\{ github\.event\.pull_request\.title \}\}/);
    expect(text).toMatch(/PR_BODY: \$\{\{ github\.event\.pull_request\.body \}\}/);
  });

  it('pins the reviewer exactly, once', () => {
    expect(text.match(/@verevoir\/review@\d+\.\d+\.\d+/g)).toEqual(['@verevoir/review@0.3.5']);
    expect(text).toContain("REVIEWER_PACKAGE: '@verevoir/review@0.3.5'");
  });

  it('installs the reviewer with no scripts, no save, no lockfile, under --prefix', () => {
    const install = runBodies(text).find((b) => b.includes('npm install'));
    expect(install).toBeDefined();
    expect(install).toContain('--ignore-scripts');
    expect(install).toContain('--no-save');
    expect(install).toContain('--no-package-lock');
    expect(install).toContain('--prefix "${RUNNER_TEMP}/aigency-review"');
  });

  it('has exactly one npm step for each reviewer, and each installs under --prefix', () => {
    const npmSteps = text
      .split(/\n {6}- /)
      .slice(1)
      .filter((s) => runBodies(s).some((b) => /\bnpm\b/.test(b)));
    expect(npmSteps).toHaveLength(2);
    expect(
      npmSteps.filter((s) => s.includes("if: inputs.reviewer == 'aigency-review'\n")),
    ).toHaveLength(1);
    expect(npmSteps.filter((s) => s.includes("if: inputs.reviewer == 'harness'\n"))).toHaveLength(
      1,
    );
    for (const step of npmSteps) expect(runBodies(step)[0]).toContain('--prefix');
  });

  it('runs the install and the reviewer with cwd outside the PR checkout', () => {
    const steps = text.split(/\n {6}- /).slice(1);
    for (const marker of [
      'npm install',
      'npm ci',
      'aigency-review/node_modules/.bin/aigency-review',
    ]) {
      const step = steps.find((s) => s.includes(marker));
      expect(step, marker).toBeDefined();
      expect(step).toMatch(/\n {8}working-directory: \$\{\{ runner\.temp \}\}\n/);
      expect(step).not.toMatch(/working-directory:.*(github\.workspace|GITHUB_WORKSPACE)/);
    }
    // No step may point its cwd at the workspace.
    expect(text).not.toMatch(/working-directory:.*workspace/i);
  });

  it('pins every third-party action to a 40-hex commit SHA', () => {
    const uses = [...text.matchAll(/^\s*(?:- )?uses:\s*(\S+)/gm)].map((m) => m[1] as string);
    expect(uses.length).toBeGreaterThanOrEqual(3);
    for (const u of uses) {
      if (u.startsWith('./')) continue;
      const ref = u.split('@')[1];
      expect(ref, u).toMatch(/^[0-9a-f]{40}$/);
    }
  });

  it('has a 20 minute timeout', () => {
    expect(text).toMatch(/^ {4}timeout-minutes: 20$/m);
  });

  it('declares exactly contents: read and checks: read', () => {
    const block = /^ {4}permissions:\n((?: {6}.+\n)+)/m.exec(text);
    expect(block).not.toBeNull();
    const entries = (block?.[1] ?? '')
      .split('\n')
      .map((l) => l.replace(/#.*$/, '').trim())
      .filter((l) => l !== '');
    expect(entries.sort()).toEqual(['checks: read', 'contents: read']);
  });

  it('appends the deliberate-omission line to the checks file, last', () => {
    const body = runBodies(text).find((b) => b.includes('check-runs'));
    expect(body).toBeDefined();
    const line =
      'Omitted deliberately: review checks are not listed here, because this file is input to a review.';
    expect(body).toContain(`echo "${line}"`);
    // Order: the gh api write (`> checks.txt`) comes first, then the omission
    // line's append (`>> checks.txt`) after it, and no write follows that.
    const script = body as string;
    const writes = [...script.matchAll(/(>>?) "\$\{RUNNER_TEMP\}\/checks\.txt"/g)];
    expect(writes.map((w) => w[1])).toEqual(['>', '>>']);
    const ghWrite = (writes[0]?.index ?? -1) as number;
    const omissionWrite = (writes[1]?.index ?? -1) as number;
    expect(script.indexOf('check-runs')).toBeLessThan(ghWrite);
    expect(script.indexOf(line)).toBeGreaterThan(ghWrite);
    expect(script.indexOf(line)).toBeLessThan(omissionWrite);
  });

  it('filters only the review checks themselves, with an anchored pattern', () => {
    expect(text).toContain(
      'test("^(review|review / review|antagonistic[- ]review.*|review \\\\(.*\\\\))$"; "i")',
    );
    expect(text).not.toContain('test("review"; "i")');
  });

  it('a COPY of the filter regex (tied to the workflow by the text pin above) matches review checks and spares unrelated ones', () => {
    // The regex jq receives, after YAML/shell/jq unescaping.
    const re = /^(review|review \/ review|antagonistic[- ]review.*|review \(.*\))$/i;
    for (const name of [
      'review',
      'review / review',
      'antagonistic-review',
      'review (correctness)',
      'Antagonistic review',
    ]) {
      expect(re.test(name), name).toBe(true);
    }
    for (const name of ['verify', 'preview-deploy', 'code review lint']) {
      expect(re.test(name), name).toBe(false);
    }
  });

  it('lists the checks file in the job summary under its heading', () => {
    expect(text).toContain('### Checks given to the reviewer');
    expect(text).toContain('cat "${RUNNER_TEMP}/checks.txt"');
  });

  it('also prints the checks file to the job log, inside a group', () => {
    const body = runBodies(text).find((b) => b.includes('### Checks given to the reviewer'));
    expect(body).toBeDefined();
    const script = body as string;
    const start = script.indexOf('::group::Checks given to the reviewer');
    const end = script.indexOf('::endgroup::');
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(script.slice(start, end)).toContain('cat "${RUNNER_TEMP}/checks.txt"');
  });

  it('header words SHA pinning as a requirement ("should") and says the PR tree is only read', () => {
    // Whitespace-insensitive, and comment markers ignored, so a rewrap is safe.
    const flat = text.replace(/\n\s*#/g, ' ').replace(/\s+/g, ' ');
    expect(flat).toContain('Callers should pin this workflow');
    expect(flat).not.toContain('Callers pin this workflow');
    expect(flat).toContain("The pull request's tree is only READ");
    expect(flat).not.toContain('nothing from the pull request');
  });

  it('Note a missing report uses -s; Take the verdict treats anything but a positive Rejected as could-not-run', () => {
    const steps = text.split(/\n {6}- /).slice(1);
    const note = steps.find((s) => s.includes('Note a missing report'));
    const verdict = steps.find((s) => s.includes('Take the verdict'));
    expect(note).toBeDefined();
    expect(verdict).toBeDefined();
    expect(note).toContain('[ ! -s "${RUNNER_TEMP}/review.md" ]');
    expect(verdict).toContain('[ -s "${RUNNER_TEMP}/review.md" ]');
    expect(verdict).not.toContain('-f ');
    expect(verdict).toContain('could not run');
  });

  it('Take the verdict reports did-not-approve only for a positive Rejected heading', () => {
    const steps = text.split(/\n {6}- /).slice(1);
    const verdict = steps.find((s) => s.includes('Take the verdict')) as string;
    expect(verdict).toBeDefined();
    const script = verdict
      .split('\n')
      .filter((l) => !l.trim().startsWith('#'))
      .join('\n');
    expect(script).toMatch(
      /if \[ -s "\$\{RUNNER_TEMP\}\/review\.md" \] && grep -q '\^## Review: Rejected' /,
    );
    // The positive branch says "did not approve"; the else branch (anything
    // else, including Could not run, empty, unrecognised) says "could not run".
    const thenPart = script.slice(script.indexOf('then'), script.indexOf('else'));
    const elsePart = script.slice(script.indexOf('else'));
    expect(thenPart).toContain('did not approve');
    expect(thenPart).not.toContain('could not run');
    expect(elsePart).toContain('could not run');
    expect(elsePart).not.toContain('did not approve');
    // Every path exits 1.
    expect(script).toMatch(/fi\n\s+exit 1/);
    // No negative match on the Could not run heading any more.
    expect(script).not.toContain('Could not run');
  });

  it('passes the derived-lens inputs to the CLI', () => {
    expect(text).toContain('--practices');
    expect(text).toContain('corpus/practices');
    expect(text).toContain('--checks-file');
    expect(text).toContain('--description-file');
    expect(text).toContain('--context-root "${GITHUB_WORKSPACE}"');
  });

  it('stays callable by existing callers', () => {
    expect(text).toMatch(/governance-ref:/);
    expect(text).toMatch(/\bmodel:/);
    // Each secret's own block, so one secret's `required: true` can't satisfy another.
    const secretBlock = (name: string): string =>
      new RegExp(`^ {6}${name}:\\n((?: {8}.*\\n)+)`, 'm').exec(text)?.[1] ?? '';
    expect(secretBlock('anthropic-api-key')).toMatch(/^ {8}required: true$/m);
    expect(secretBlock('governance-token')).toMatch(/^ {8}required: true$/m);
    expect(text).toMatch(/governance-token:/);
    expect(text).toMatch(/guardrails-ref:/);
    expect(text).not.toContain('corpus-token');
  });

  it('fails fast on an empty governance-token, through env:, naming "repository secret"', () => {
    const steps = text.split(/\n {6}- /).slice(1);
    const step = steps.find((s) => s.includes('Confirm the key is available'));
    expect(step).toBeDefined();
    expect(step).toMatch(/\n {10}GOVERNANCE_TOKEN: \$\{\{ secrets\.governance-token \}\}\n/);
    expect(step).toContain('[ -z "${GOVERNANCE_TOKEN}" ]');
    expect(step).toContain('governance-token is empty');
    expect(step).toContain('repository secret');
    // The value is never printed.
    expect(step).not.toMatch(/echo[^\n]*\$\{?GOVERNANCE_TOKEN[^\n]*\n/);
    expect(step).not.toContain('${#GOVERNANCE_TOKEN');
  });

  it('reads the guardrails corpus with governance-token', () => {
    const step = /repository: verevoir\/aigency-guardrails\n(?: {10}.+\n)+/.exec(text);
    expect(step).not.toBeNull();
    expect(step?.[0]).toContain('token: ${{ secrets.governance-token }}');
  });
});

describe('review-pr.yml wiring', () => {
  const caller = readFileSync(
    new URL('../.github/workflows/review-pr.yml', import.meta.url),
    'utf8',
  );

  it('passes secrets.GOVERNANCE_TOKEN, not GITHUB_TOKEN, as governance-token', () => {
    expect(caller).toMatch(/^ {6}governance-token: \$\{\{ secrets\.GOVERNANCE_TOKEN \}\}$/m);
    expect(caller).not.toMatch(/governance-token: \$\{\{ secrets\.GITHUB_TOKEN/);
  });

  it('calls review.yml from main, not from the PR commit', () => {
    expect(caller).toMatch(
      /^ {4}uses: verevoir\/aigency-governance\/\.github\/workflows\/review\.yml@main$/m,
    );
    expect(caller).not.toContain('./.github/workflows/review.yml');
  });

  it('passes no governance-ref and no PR-derived head expression', () => {
    const code = caller
      .split('\n')
      .filter((l) => !l.trim().startsWith('#'))
      .join('\n');
    expect(code).not.toMatch(/^\s*with:/m);
    expect(code).not.toContain('governance-ref');
    expect(code).not.toContain('github.event.pull_request.head');
  });

  it('grants every permission review.yml requests, at the same or higher level', () => {
    const rank: Record<string, number> = { none: 0, read: 1, write: 2 };
    const parse = (source: string, indent: number): Record<string, string> => {
      const pad = ' '.repeat(indent);
      const re = new RegExp(`^${pad}permissions:\\n((?:${pad}  .+\\n)+)`, 'm');
      const block = re.exec(source);
      const out: Record<string, string> = {};
      for (const line of (block?.[1] ?? '').split('\n')) {
        const m = /^\s*([a-z-]+):\s*([a-z]+)\s*(?:#.*)?$/.exec(line);
        if (m !== null) out[m[1] as string] = m[2] as string;
      }
      return out;
    };
    const required = parse(text, 4);
    const granted = parse(caller, 4);
    expect(Object.keys(required).length).toBeGreaterThan(0);
    const missing = Object.entries(required)
      .filter(([name, level]) => (rank[granted[name] ?? 'none'] ?? 0) < (rank[level] ?? 0))
      .map(([name, level]) => `${name}: ${level} (caller grants ${granted[name] ?? 'nothing'})`);
    expect(missing, `review-pr.yml's review job is missing: ${missing.join(', ')}`).toEqual([]);
  });
});

describe('review.yml: the candidate reviewer (reviewer: harness)', () => {
  const steps = text.split(/\n {6}- /).slice(1);
  const stepNamed = (name: string): string => {
    const found = steps.filter((s) => s.startsWith(`name: ${name}\n`));
    expect(found, name).toHaveLength(1);
    return found[0] as string;
  };
  /** The run: body of one step, comment lines dropped. */
  const scriptOf = (step: string): string =>
    (runBodies(step)[0] ?? '')
      .split('\n')
      .filter((l) => !l.trim().startsWith('#'))
      .join('\n');
  const pin = '36a4f0f43000074b5d9ca260c0e88166195c5257';

  it('pins the candidate at one full commit SHA, stated once', () => {
    expect(text.split(pin)).toHaveLength(2);
    expect(text).toMatch(new RegExp(`^ {2}HARNESS_COMMIT: ${pin}$`, 'm'));
    expect(text).toMatch(/^ {2}HARNESS_REPOSITORY: verevoir\/harness$/m);
    // The short form appears only inside the one full SHA.
    expect(text.split('36a4f0f')).toHaveLength(2);
    // Every other 40-hex string in the file is an action's pin on a uses: line.
    for (const line of text.split('\n')) {
      if (!/\b[0-9a-f]{40}\b/.test(line) || line.includes(pin)) continue;
      expect(line).toMatch(/^\s*(?:- )?uses:/);
    }
  });

  it('declares the reviewer input with its default, and the first step accepts exactly its two values', () => {
    const block = /^ {6}reviewer:\n((?: {8}.*\n)+)/m.exec(text)?.[1] ?? '';
    expect(block).toMatch(/^ {8}type: string$/m);
    expect(block).toMatch(/^ {8}required: false$/m);
    expect(block).toMatch(/^ {8}default: aigency-review$/m);
    const confirm = stepNamed('Confirm the key is available before doing anything expensive');
    expect(confirm).toMatch(/\n {10}REVIEWER: \$\{\{ inputs\.reviewer \}\}\n/);
    const script = scriptOf(confirm);
    expect(script).toMatch(/case "\$\{REVIEWER\}" in\n\s+aigency-review\) ;;\n\s+harness\)/);
    expect(script).toMatch(
      /\*\)\n\s+echo "::error title=Review::The reviewer input must be aigency-review or harness\."\n\s+exit 1/,
    );
    // The existing checks still come first.
    expect(script.indexOf('ANTHROPIC_API_KEY}')).toBeLessThan(script.indexOf('case '));
    expect(script.indexOf('GOVERNANCE_TOKEN}')).toBeLessThan(script.indexOf('case '));
  });

  describe('the first step: which reviewer, and its token', () => {
    const script = scriptOf(
      stepNamed('Confirm the key is available before doing anything expensive'),
    );
    const run = (env: Record<string, string>) =>
      spawnSync('bash', ['-e', '-c', script], {
        env: {
          PATH: process.env['PATH'] ?? '',
          ANTHROPIC_API_KEY: 'k',
          GOVERNANCE_TOKEN: 't',
          ...env,
        },
        encoding: 'utf8',
      });

    it.each([
      ['with no harness-token', ''],
      ['with a harness-token', 'h'],
    ])('accepts the default reviewer, aigency-review, %s', (_, token) => {
      expect(run({ REVIEWER: 'aigency-review', HARNESS_TOKEN: token }).status).toBe(0);
    });

    it('accepts harness when harness-token is set', () => {
      expect(run({ REVIEWER: 'harness', HARNESS_TOKEN: 'h' }).status).toBe(0);
    });

    it('refuses harness when harness-token is empty, naming the secret', () => {
      const r = run({ REVIEWER: 'harness', HARNESS_TOKEN: '' });
      expect(r.status).toBe(1);
      expect(r.stdout).toContain('harness-token is empty');
    });

    it.each(['', 'Harness', 'harness ', 'aigency', 'both'])(
      'refuses the reviewer value %j, naming the two it accepts',
      (bad) => {
        const r = run({ REVIEWER: bad, HARNESS_TOKEN: 'h' });
        expect(r.status).toBe(1);
        expect(r.stdout).toContain('must be aigency-review or harness');
      },
    );

    it.each(['harness', 'aigency-review', 'both'])(
      'never prints harness-token (reviewer %j)',
      (reviewer) => {
        const r = run({ REVIEWER: reviewer, HARNESS_TOKEN: 'SECRET-VALUE' });
        expect(r.stdout + r.stderr).not.toContain('SECRET-VALUE');
      },
    );
  });

  it('declares harness-token as optional, checks it by its own name and never prints it', () => {
    const block = /^ {6}harness-token:\n((?: {8}.*\n)+)/m.exec(text)?.[1] ?? '';
    expect(block).toMatch(/^ {8}required: false$/m);
    expect(block).toContain('contents:read on');
    const confirm = stepNamed('Confirm the key is available before doing anything expensive');
    expect(confirm).toMatch(/\n {10}HARNESS_TOKEN: \$\{\{ secrets\.harness-token \}\}\n/);
    expect(confirm).toContain('[ -z "${HARNESS_TOKEN}" ]');
    expect(confirm).not.toMatch(/echo[^\n]*\$\{?HARNESS_TOKEN[^\n]*\n/);
    expect(confirm).not.toContain('${#HARNESS_TOKEN');
    // The candidate is never fetched with the corpus token.
    expect(stepNamed('Fetch the candidate')).not.toContain('governance-token');
  });

  it('gates every step to one reviewer by exact equality, and the default path keeps its steps', () => {
    const conds = [...text.matchAll(/inputs\.reviewer\s*(==|!=)\s*'([^']*)'/g)];
    expect(conds.length).toBeGreaterThan(0);
    for (const c of conds) {
      expect(c[1]).toBe('==');
      expect(['aigency-review', 'harness']).toContain(c[2]);
    }
    for (const name of [
      'Install the reviewer',
      'Record what is judging and against what',
      'Review',
      'Note a missing report',
      'Take the verdict',
    ]) {
      expect(stepNamed(name), name).toMatch(/\n {8}if: .*inputs\.reviewer == 'aigency-review'/);
    }
    for (const name of [
      "Remove setup-node's problem matchers for the candidate",
      'Fetch the candidate',
      'Install the candidate',
      'Record what is judging and against what, for the candidate',
      'Review with the candidate',
      "Publish the candidate's report",
      "Take the candidate's verdict",
    ]) {
      expect(stepNamed(name), name).toMatch(/\n {8}if: .*inputs\.reviewer == 'harness'/);
    }
    const nodes = steps.filter((s) => s.startsWith('uses: actions/setup-node@'));
    expect(nodes).toHaveLength(2);
    expect(nodes[0]).toMatch(
      /\n {8}if: inputs\.reviewer == 'aigency-review'\n[\s\S]*node-version: 22\n/,
    );
    expect(nodes[1]).toMatch(/\n {8}if: inputs\.reviewer == 'harness'\n[\s\S]*node-version: 24\n/);
    // Steps shared by both paths stay ungated by reviewer.
    for (const name of [
      'Work out what changed',
      'Fetch the practices corpus',
      'Collect the other checks',
    ]) {
      expect(stepNamed(name), name).not.toContain('inputs.reviewer ==');
    }
  });

  it('removes the problem matchers after Node 24 is set up, and no action runs after that', () => {
    const remove = steps.findIndex((s) =>
      s.startsWith("name: Remove setup-node's problem matchers for the candidate\n"),
    );
    const node24 = steps.findIndex(
      (s) => s.startsWith('uses: actions/setup-node@') && s.includes('node-version: 24'),
    );
    expect(remove).toBeGreaterThan(node24);
    for (const owner of ['tsc', 'eslint-stylish', 'eslint-compact']) {
      expect(steps[remove]).toContain(`echo "::remove-matcher owner=${owner}::"`);
    }
    for (const s of steps.slice(remove + 1)) {
      expect(s).not.toMatch(/^(?:name: [^\n]*\n\s*)?uses:|\n {8}uses:/);
    }
    for (const name of [
      'Fetch the candidate',
      'Install the candidate',
      'Review with the candidate',
    ]) {
      expect(steps.indexOf(stepNamed(name)), name).toBeGreaterThan(remove);
    }
  });

  it('fetches the candidate into RUNNER_TEMP, never the workspace, by the pin, with no credential persisted', () => {
    const step = stepNamed('Fetch the candidate');
    expect(step).toMatch(/\n {8}working-directory: \$\{\{ runner\.temp \}\}\n/);
    // Not actions/checkout (which can only write under the workspace), and no path:.
    expect(step).not.toMatch(/uses:|\bpath:/);
    expect(text).not.toMatch(/repository: verevoir\/harness/);
    const script = scriptOf(step);
    expect(script).toContain('dir="${RUNNER_TEMP}/harness"');
    expect(script).toContain('fetch --quiet --depth 1 --no-tags origin "${HARNESS_COMMIT}"');
    expect(script).toContain('[ "${got}" != "${HARNESS_COMMIT}" ]');
    expect(script).toContain('remote add origin "https://github.com/${HARNESS_REPOSITORY}.git"');
    // The token is in env: only, read by a helper given in env:, never in the
    // script, a URL, or any config file written.
    expect(step).toMatch(/\n {10}HARNESS_TOKEN: \$\{\{ secrets\.harness-token \}\}\n/);
    expect(script).not.toContain('HARNESS_TOKEN');
    expect(script).not.toMatch(/git[^\n]*\bconfig\b/);
    expect(script).not.toMatch(/https:\/\/[^\n"]*@/);
    expect(step).toMatch(
      /\n {10}GIT_CONFIG_KEY_0: credential\.helper\n {10}GIT_CONFIG_VALUE_0: ''\n/,
    );
    expect(step).toMatch(/\n {10}GIT_TERMINAL_PROMPT: '0'\n/);
    // Wherever the candidate's folder is named, it is under RUNNER_TEMP.
    for (const m of text.matchAll(/[^\s"(]*\/harness(?:[/"\s]|$)/g)) {
      const at = m.index ?? 0;
      const lineStart = text.lastIndexOf('\n', at) + 1;
      const line = text.slice(lineStart, text.indexOf('\n', at));
      if (/^\s*#/.test(line) || /verevoir\/harness/.test(line)) continue;
      expect(m[0], line).toMatch(/^\$\{RUNNER_TEMP\}\/harness/);
    }
    expect(text).not.toMatch(/(GITHUB_WORKSPACE|github\.workspace)[^\n]*harness/);
  });

  it('installs the candidate from its own lockfile and builds it, each under --prefix in RUNNER_TEMP', () => {
    const step = stepNamed('Install the candidate');
    expect(step).toMatch(/\n {8}working-directory: \$\{\{ runner\.temp \}\}\n/);
    expect(
      scriptOf(step)
        .trim()
        .split('\n')
        .map((l) => l.trim()),
    ).toEqual([
      'npm ci --ignore-scripts --prefix "${RUNNER_TEMP}/harness"',
      'npm run build --prefix "${RUNNER_TEMP}/harness"',
    ]);
  });

  it('runs the default install with no branch on the reviewer', () => {
    const script = scriptOf(stepNamed('Install the reviewer'));
    expect(script).not.toContain('REVIEWER}');
    expect(script.replace(/\s*\\\n\s*/g, ' ').trim()).toBe(
      'npm install --no-save --no-package-lock --ignore-scripts --prefix "${RUNNER_TEMP}/aigency-review" "${REVIEWER_PACKAGE}"',
    );
  });

  it('calls harness review with --no-graph, every required flag, from RUNNER_TEMP, inside a stop-commands bracket', () => {
    const step = stepNamed('Review with the candidate');
    expect(step).toMatch(/\n {8}id: harness_review\n/);
    expect(step).toMatch(/\n {8}continue-on-error: true\n/);
    expect(step).toMatch(/\n {8}working-directory: \$\{\{ runner\.temp \}\}\n/);
    for (const env of [
      'ANTHROPIC_API_KEY: ${{ secrets.anthropic-api-key }}',
      'MODEL_INPUT: ${{ inputs.model }}',
      'PR_TITLE: ${{ github.event.pull_request.title }}',
      'PR_BODY: ${{ github.event.pull_request.body }}',
      'PR_NUMBER: ${{ github.event.pull_request.number }}',
    ]) {
      expect(step).toContain(`\n          ${env}\n`);
    }
    const script = scriptOf(step);
    const call = script.slice(
      script.indexOf('node "${RUNNER_TEMP}/harness/dist/src/bin.js" review'),
    );
    expect(call.length).toBeLessThan(script.length);
    for (const flag of [
      '--no-graph',
      '--name "${name}"',
      '--title "${PR_TITLE}"',
      '--description "${RUNNER_TEMP}/harness-description.md"',
      '--checks "${RUNNER_TEMP}/checks.txt"',
      '--practices "${GITHUB_WORKSPACE}/.aigency-guardrails/corpus/practices"',
      '--report "${RUNNER_TEMP}/',
      '--markdown "${RUNNER_TEMP}/harness-review.md"',
      '--diff "${RUNNER_TEMP}/review.diff"',
    ]) {
      expect(call, flag).toContain(flag);
    }
    // The model, on the route that uses ANTHROPIC_API_KEY.
    expect(script).toContain(
      'export HARNESS_MODEL_REASONING="anthropic:${MODEL_INPUT:-${HARNESS_DEFAULT_MODEL}}"',
    );
    expect(text).toMatch(/^ {2}HARNESS_DEFAULT_MODEL: claude-opus-5-5$/m);
    // Workflow commands suspended around the candidate, with a fresh token.
    const stop = script.indexOf('echo "::stop-commands::${stop_token}"');
    const node = script.indexOf('node "${RUNNER_TEMP}/harness/dist/src/bin.js"');
    const resume = script.indexOf('echo "::${stop_token}::"');
    expect(script).toContain('stop_token="$(openssl rand -hex 32)"');
    expect(stop).toBeGreaterThan(-1);
    expect(node).toBeGreaterThan(stop);
    expect(resume).toBeGreaterThan(node);
    expect(script.slice(node, resume)).toContain('2>&1 || status=$?');
    expect(script.slice(resume)).toContain('> "${RUNNER_TEMP}/harness-review.exit"');
  });

  it('always writes the description, an empty body as an empty file', () => {
    const script = scriptOf(stepNamed('Review with the candidate'));
    const line = `printf '%s' "\${PR_BODY}" > "\${RUNNER_TEMP}/harness-description.md"`;
    expect(script.split('\n')[0]?.trim()).toBe(line);
    const dir = mkdtempSync(join(tmpdir(), 'review-yml-'));
    try {
      for (const body of ['', 'text\nwith `$(lines)` and ${HOME}']) {
        const r = spawnSync('bash', ['-e', '-c', line], {
          env: { PATH: process.env['PATH'] ?? '', RUNNER_TEMP: dir, PR_BODY: body },
        });
        expect(r.status).toBe(0);
        expect(readFileSync(join(dir, 'harness-description.md'), 'utf8')).toBe(body);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // The candidate takes 195 characters of a conversation name, and each lens's is
  // `<name>.ask1/<lens>`; 29 is kept for the lens tag (the longest today is 13).
  const NAME_MAX = 195 - '.ask1/'.length - 29;

  it("caps the review name at 160, the candidate's 195 less `.ask1/` and 29 for a lens tag", () => {
    expect(NAME_MAX).toBe(160);
    expect(NAME_MAX + '.ask1/'.length + 'failure-modes'.length).toBeLessThanOrEqual(195);
    const script = scriptOf(stepNamed('Review with the candidate'));
    expect(script).toContain(`[[ "\${name}" =~ ^[A-Za-z0-9._:#@+-]{1,${NAME_MAX}}$ ]]`);
    expect(stepNamed('Review with the candidate')).toContain("the candidate's 195");
  });

  it('makes a review name from repository, PR, run id and attempt that fits the candidate rule and is new per attempt', () => {
    const script = scriptOf(stepNamed('Review with the candidate'));
    const nameLine = script
      .split('\n')
      .find((l) => l.trim().startsWith('name='))
      ?.trim() as string;
    for (const v of ['GITHUB_REPOSITORY', 'PR_NUMBER', 'GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT']) {
      expect(nameLine, v).toContain(`\${${v}`);
    }
    const nameOf = (attempt: string) =>
      spawnSync('bash', ['-e', '-c', `${nameLine}; printf '%s' "$name"`], {
        env: {
          PATH: process.env['PATH'] ?? '',
          GITHUB_REPOSITORY: 'an-org/a.repo_name-1',
          PR_NUMBER: '35',
          GITHUB_RUN_ID: '12345678901',
          GITHUB_RUN_ATTEMPT: attempt,
        },
        encoding: 'utf8',
      }).stdout;
    const first = nameOf('1');
    // The candidate's alphabet, no `/`, 1 to NAME_MAX.
    expect(first).toMatch(new RegExp(`^[A-Za-z0-9._:#@+-]{1,${NAME_MAX}}$`));
    expect(first).not.toContain('/');
    expect(nameOf('2')).not.toBe(first);
  });

  it('publishes the Markdown report to the job summary file only, never to the log', () => {
    const script = scriptOf(stepNamed("Publish the candidate's report"));
    expect(script).toMatch(
      /\{\n\s+cat "\$\{RUNNER_TEMP\}\/harness-review\.md"\n\s+echo ""\n\s+\} >> "\$\{GITHUB_STEP_SUMMARY\}"/,
    );
    const dir = mkdtempSync(join(tmpdir(), 'review-yml-'));
    try {
      const summary = join(dir, 'summary.md');
      const report = '## Review: Rejected\n\n    ::error::forged\n    ::add-mask::x\n';
      writeFileSync(join(dir, 'harness-review.md'), report);
      const r = spawnSync('bash', ['-e', '-c', script], {
        env: { PATH: process.env['PATH'] ?? '', RUNNER_TEMP: dir, GITHUB_STEP_SUMMARY: summary },
        encoding: 'utf8',
      });
      expect(r.status).toBe(0);
      expect(r.stdout).toBe('');
      expect(readFileSync(summary, 'utf8')).toBe(`${report}\n`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('says in the job summary, and not the log, that there is no report when the candidate wrote none', () => {
    const script = scriptOf(stepNamed("Publish the candidate's report"));
    const dir = mkdtempSync(join(tmpdir(), 'review-yml-'));
    try {
      const summary = join(dir, 'summary.md');
      for (const report of [null, '']) {
        rmSync(summary, { force: true });
        if (report !== null) writeFileSync(join(dir, 'harness-review.md'), report);
        const r = spawnSync('bash', ['-e', '-c', script], {
          env: { PATH: process.env['PATH'] ?? '', RUNNER_TEMP: dir, GITHUB_STEP_SUMMARY: summary },
          encoding: 'utf8',
        });
        expect(r.status, JSON.stringify(report)).toBe(0);
        expect(r.stdout).toBe('');
        expect(readFileSync(summary, 'utf8')).toBe(
          'The review produced no report: it failed before writing one.\nThe failing step above says why.\n',
        );
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('records the candidate commit read back from its checkout, and the corpus commit', () => {
    const script = scriptOf(
      stepNamed('Record what is judging and against what, for the candidate'),
    );
    expect(script).toContain('harness_sha="$(git -C "${RUNNER_TEMP}/harness" rev-parse HEAD)"');
    expect(script).toContain(
      'corpus_sha="$(git -C "${GITHUB_WORKSPACE}/.aigency-guardrails" rev-parse HEAD)"',
    );
    expect(script).toContain('${HARNESS_REPOSITORY}@${harness_sha}');
    expect(script).toContain('verevoir/aigency-guardrails@${corpus_sha}');
    expect(script).toMatch(/\} >> "\$\{GITHUB_STEP_SUMMARY\}"/);
  });

  describe("Take the candidate's verdict: approved, rejected, could not run", () => {
    const script = scriptOf(stepNamed("Take the candidate's verdict"));
    const verdictIn = (dir: string) => {
      const r = spawnSync('bash', ['-e', '-c', script], {
        env: { PATH: process.env['PATH'] ?? '', RUNNER_TEMP: dir },
        encoding: 'utf8',
      });
      const said = r.stdout.includes('did not approve')
        ? 'rejected'
        : r.stdout.includes('could not run')
          ? 'could-not-run'
          : 'approved';
      return { status: r.status, said, stdout: r.stdout };
    };
    const verdict = (exit: string | null, report: string | null) => {
      const dir = mkdtempSync(join(tmpdir(), 'review-yml-'));
      try {
        if (exit !== null) writeFileSync(join(dir, 'harness-review.exit'), `${exit}\n`);
        if (report !== null) writeFileSync(join(dir, 'harness-review.md'), report);
        return verdictIn(dir);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };

    it("runs whatever the review step's outcome, since exit 0 alone is not trusted", () => {
      const step = stepNamed("Take the candidate's verdict");
      expect(step).toContain(
        "steps.harness_review.outcome != '' && steps.harness_review.outcome != 'skipped'",
      );
    });

    it('is green only for exit 0 with an Approved first line', () => {
      expect(verdict('0', '## Review: Approved\n\nbody\n')).toMatchObject({
        status: 0,
        said: 'approved',
      });
    });

    it('is did-not-approve only for exit 10 with a Rejected first line', () => {
      expect(verdict('10', '## Review: Rejected\n\nbody\n')).toMatchObject({
        status: 1,
        said: 'rejected',
      });
    });

    const NO_EXIT = 'recorded no exit code';
    const NO_REPORT = 'wrote no report';
    const SAYS_WHY = 'The report says why, in the job summary.';
    const DISAGREE = 'disagree, so neither is taken';
    it.each<[string | null, string | null, string]>([
      ['11', '## Review: Could not run\n', SAYS_WHY],
      ['0', '## Review: Rejected\n', DISAGREE],
      ['10', '## Review: Approved\n', DISAGREE],
      ['0', '## Review: Could not run\n', DISAGREE],
      ['0', '', `exited 0 and ${NO_REPORT}`],
      ['0', null, `exited 0 and ${NO_REPORT}`],
      ['10', '', `exited 10 and ${NO_REPORT}`],
      ['10', null, `exited 10 and ${NO_REPORT}`],
      [null, '## Review: Approved\n', NO_EXIT],
      [null, null, NO_EXIT],
      ['3', '## Review: Rejected\n', DISAGREE],
      ['64', null, `exited 64 and ${NO_REPORT}`],
      ['70', null, `exited 70 and ${NO_REPORT}`],
      ['10', 'preamble\n## Review: Rejected\n', DISAGREE],
      ['0', ' ## Review: Approved\n', DISAGREE],
      ['0', '## Review: Approved and more\n', DISAGREE],
      ['', '## Review: Approved\n', NO_EXIT],
    ])('is could-not-run for exit %j with report %j, and says so as: %s', (exit, report, why) => {
      const v = verdict(exit, report);
      expect(v).toMatchObject({ status: 1, said: 'could-not-run' });
      expect(v.stdout).toContain(why);
    });

    it('points to the report only when there is one', () => {
      for (const [exit, report] of [
        [null, null],
        ['64', null],
        ['0', ''],
      ] as const) {
        expect(verdict(exit, report).stdout, JSON.stringify([exit, report])).not.toContain(
          'report says why',
        );
      }
    });
  });

  describe('Review with the candidate, run with a stand-in for node', () => {
    const step = stepNamed('Review with the candidate');
    const script = scriptOf(step);
    /** A folder with a fake `node` (and, if given, a fake `openssl`) first on PATH. */
    const runReview = (
      opts: { exit?: number; report?: string; repository?: string; openssl?: string } = {},
    ) => {
      const dir = mkdtempSync(join(tmpdir(), 'review-yml-'));
      const bin = join(dir, 'bin');
      mkdirSync(bin);
      // Writes the --markdown file, prints a last line with NO newline, and exits as told.
      writeFileSync(
        join(bin, 'node'),
        `#!/bin/bash
touch "$RUNNER_TEMP/node-ran"
while [ $# -gt 0 ]; do
  if [ "$1" = --markdown ] && [ -n "$STUB_REPORT" ]; then printf '%s' "$STUB_REPORT" > "$2"; fi
  shift
done
printf 'candidate output with no newline'
exit "$STUB_EXIT"
`,
      );
      chmodSync(join(bin, 'node'), 0o755);
      if (opts.openssl !== undefined) {
        writeFileSync(join(bin, 'openssl'), `#!/bin/bash\n${opts.openssl}\n`);
        chmodSync(join(bin, 'openssl'), 0o755);
      }
      const r = spawnSync('bash', ['-e', '-c', script], {
        env: {
          PATH: `${bin}:${process.env['PATH'] ?? ''}`,
          RUNNER_TEMP: dir,
          GITHUB_WORKSPACE: join(dir, 'ws'),
          GITHUB_REPOSITORY: opts.repository ?? 'an-org/a-repo',
          GITHUB_RUN_ID: '12345678901',
          GITHUB_RUN_ATTEMPT: '1',
          PR_NUMBER: '35',
          PR_TITLE: 't',
          PR_BODY: 'b',
          MODEL_INPUT: '',
          HARNESS_DEFAULT_MODEL: 'm',
          STUB_EXIT: String(opts.exit ?? 0),
          STUB_REPORT: opts.report ?? '',
        },
        encoding: 'utf8',
      });
      return { r, dir, nodeRan: existsSync(join(dir, 'node-ran')) };
    };

    it("has a step timeout below the job's, so the publish and verdict steps still run", () => {
      const m = /\n {8}timeout-minutes: (\d+)\n/.exec(step);
      expect(m).not.toBeNull();
      expect(Number(m?.[1])).toBeLessThan(20);
    });

    it('refuses a review name that breaks the name rule, before the candidate runs', () => {
      const { r, dir, nodeRan } = runReview({ repository: `an-org/${'a'.repeat(160)}` });
      try {
        expect(r.status).toBe(1);
        expect(r.stdout).toContain("does not fit the candidate's name rule");
        expect(nodeRan).toBe(false);
        expect(existsSync(join(dir, 'harness-review.exit'))).toBe(false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it.each([
      ['fails', 'exit 1'],
      ['prints nothing', 'exit 0'],
    ])('refuses to run the candidate when openssl %s, so there is no stop token', (_, body) => {
      const { r, dir, nodeRan } = runReview({ openssl: body });
      try {
        expect(r.status).toBe(1);
        expect(r.stdout).toContain('Could not generate a stop-commands token');
        expect(r.stdout).not.toContain('::stop-commands::');
        expect(nodeRan).toBe(false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('starts the resume line on a line of its own, whatever the candidate printed last', () => {
      const { r, dir, nodeRan } = runReview();
      try {
        expect(nodeRan).toBe(true);
        const token = /^::stop-commands::([0-9a-f]{64})$/m.exec(r.stdout)?.[1];
        expect(token).toBeDefined();
        expect(r.stdout.split('\n')).toContain(`::${token}::`);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it.each<[number, string, string]>([
      [0, 'approved', '## Review: Approved\n'],
      [10, 'rejected', '## Review: Rejected\n'],
      [11, 'could-not-run', '## Review: Could not run\n'],
      [3, 'could-not-run', ''],
    ])(
      'hands the candidate exit %j to the verdict step, which, with the report, says %s',
      (exit, said, report) => {
        const { r, dir } = runReview({ exit, report });
        try {
          expect(r.status).toBe(exit);
          expect(readFileSync(join(dir, 'harness-review.exit'), 'utf8')).toBe(`${exit}\n`);
          const verdictScript = scriptOf(stepNamed("Take the candidate's verdict"));
          const v = spawnSync('bash', ['-e', '-c', verdictScript], {
            env: { PATH: process.env['PATH'] ?? '', RUNNER_TEMP: dir },
            encoding: 'utf8',
          });
          const got = v.stdout.includes('did not approve')
            ? 'rejected'
            : v.stdout.includes('could not run')
              ? 'could-not-run'
              : 'approved';
          expect(got).toBe(said);
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      },
    );
  });
});

describe('review-pr.yml keeps the default reviewer', () => {
  const caller = readFileSync(
    new URL('../.github/workflows/review-pr.yml', import.meta.url),
    'utf8',
  );
  it('passes no reviewer input and no harness-token', () => {
    const code = caller
      .split('\n')
      .filter((l) => !l.trim().startsWith('#'))
      .join('\n');
    expect(code).not.toMatch(/\breviewer:/);
    expect(code).not.toContain('harness-token');
  });
});
